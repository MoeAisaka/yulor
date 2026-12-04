import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { randomBytes } from 'node:crypto';
import {
    decryptPersonalRpcJson,
    encryptPersonalRpcJson,
    registerPersonalLanSshRoutes,
} from './lanSshRoutes';

describe('Personal Edition LAN SSH and /v1/lmc/accounts/me routes', () => {
    const ORIGIN = 'https://yulor.example.test';
    const dataKey = new Uint8Array(randomBytes(32));
    const ownerKey = new Uint8Array(105);

    function buildApp(opts?: {
        machineAccountId?: string;
        machineHasKey?: boolean;
        rpcResponder?: (method: string, decryptedParams: any) => any;
    }) {
        const emitWithAck = vi.fn(async (_event: 'rpc-request', req: { method: string; params: string }) => {
            const plain = decryptPersonalRpcJson(dataKey, req.params);
            const result = opts?.rpcResponder
                ? opts.rpcResponder(req.method, plain)
                : { ok: true, echo: plain };
            return encryptPersonalRpcJson(dataKey, result);
        });
        const app = Fastify();
        registerPersonalLanSshRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => {
                if (token === 'owner-web') return { userId: 'acct_owner', kind: 'web' };
                if (token === 'owner-device') return { userId: 'acct_owner', kind: 'device' };
                if (token === 'other-web') return { userId: 'acct_other', kind: 'web' };
                return null;
            },
            findAccount: async (userId) => {
                if (userId === 'acct_owner') return { id: 'acct_owner', username: 'owner', enabled: true };
                if (userId === 'acct_other') return { id: 'acct_other', username: 'other', enabled: true };
                return null;
            },
            findMachine: async (machineId) => {
                if (machineId !== 'mach-1') return null;
                return {
                    id: 'mach-1',
                    accountId: opts?.machineAccountId ?? 'acct_owner',
                    dataEncryptionKey: opts?.machineHasKey === false ? null : ownerKey,
                };
            },
            withMachineKey: async (_accountId, _ownerKey, work) => work(dataKey),
            findMachineSocket: async () => ({
                timeout: () => ({ emitWithAck }),
            }),
        });
        return { app, emitWithAck };
    }

    it('returns personal edition capabilities on GET /v1/lmc/accounts/me for web tokens only', async () => {
        const { app } = buildApp();

        const ok = await app.inject({
            method: 'GET',
            url: '/v1/lmc/accounts/me',
            headers: { authorization: 'Bearer owner-web' },
        });
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toEqual({
            account: { id: 'acct_owner', username: 'owner', role: 'admin', enabled: true },
            capabilities: {
                version: 3,
                edition: 'personal',
                fileSharing: false,
                sessionSharing: false,
                sharedExecution: false,
                deviceSharing: false,
                modelIdentity: 'device',
            },
        });

        const deviceRejected = await app.inject({
            method: 'GET',
            url: '/v1/lmc/accounts/me',
            headers: { authorization: 'Bearer owner-device' },
        });
        expect(deviceRejected.statusCode).toBe(401);
        await app.close();
    });

    it('sends encrypted personal-ssh RPC for status, test-and-save, and remove while rejecting non-owners and invalid input', async () => {
        const received: Array<{ method: string; params: any }> = [];
        const { app } = buildApp({
            rpcResponder: (method, params) => {
                received.push({ method, params });
                if (params.action === 'status') return { publicKey: 'ssh-ed25519 AAAA', devices: [] };
                if (params.action === 'test-and-save') return { ok: true, alias: params.alias };
                if (params.action === 'remove') return { removed: true, alias: params.alias };
                return { error: 'unexpected' };
            },
        });

        // GET status (web and device tokens both allowed)
        const statusRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/machines/mach-1/ssh',
            headers: { authorization: 'Bearer owner-web' },
        });
        expect(statusRes.statusCode).toBe(200);
        expect(statusRes.json()).toEqual({ publicKey: 'ssh-ed25519 AAAA', devices: [] });

        // POST test-and-save (device token)
        const testRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/machines/mach-1/ssh/test',
            headers: { authorization: 'Bearer owner-device', origin: ORIGIN },
            payload: { alias: 'work-pc', host: '192.168.1.50', port: 22, username: 'alice', os: 'linux' },
        });
        expect(testRes.statusCode).toBe(200);
        expect(testRes.json()).toEqual({ ok: true, alias: 'work-pc' });

        // DELETE remove
        const delRes = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/machines/mach-1/ssh/work-pc',
            headers: { authorization: 'Bearer owner-web', origin: ORIGIN },
        });
        expect(delRes.statusCode).toBe(200);
        expect(delRes.json()).toEqual({ removed: true, alias: 'work-pc' });

        expect(received).toEqual([
            { method: 'mach-1:personal-ssh', params: { action: 'status' } },
            {
                method: 'mach-1:personal-ssh',
                params: { action: 'test-and-save', alias: 'work-pc', host: '192.168.1.50', port: 22, username: 'alice', os: 'linux' },
            },
            { method: 'mach-1:personal-ssh', params: { action: 'remove', alias: 'work-pc' } },
        ]);

        // Strict body validation rejects unknown fields and bad aliases
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/machines/mach-1/ssh/test',
            headers: { authorization: 'Bearer owner-web', origin: ORIGIN },
            payload: { alias: 'work-pc', host: '192.168.1.50', username: 'alice', extraField: true },
        })).statusCode).toBe(400);

        // Cross-owner access rejected with 403
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/machines/mach-1/ssh',
            headers: { authorization: 'Bearer other-web' },
        })).statusCode).toBe(403);

        // Wrong origin rejected with 403
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/machines/mach-1/ssh',
            headers: { authorization: 'Bearer owner-web', origin: 'https://evil.example' },
        })).statusCode).toBe(403);

        await app.close();
    });

    it('returns 409 legacy_machine when machine lacks dataEncryptionKey', async () => {
        const { app } = buildApp({ machineHasKey: false });
        const res = await app.inject({
            method: 'GET',
            url: '/v1/lmc/machines/mach-1/ssh',
            headers: { authorization: 'Bearer owner-web' },
        });
        expect(res.statusCode).toBe(409);
        expect(res.json().code).toBe('legacy_machine');
        await app.close();
    });
});
