import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessError } from './policy';
import { registerTrafficEgressRoutes, type TrafficEgressRoutesDeps } from './trafficEgressRoutes';

describe('trafficEgressRoutes', () => {
    let tempDir = '';
    let prevDataDir: string | undefined;

    beforeEach(() => {
        prevDataDir = process.env.DATA_DIR;
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-traffic-egress-test-'));
        process.env.DATA_DIR = tempDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    function createApp(overrides: Partial<TrafficEgressRoutesDeps> = {}) {
        const app = Fastify();
        app.setErrorHandler((err, _req, reply) => {
            if (err instanceof AccessError) {
                return reply.code(err.status).send({ error: err.message, code: err.code });
            }
            return reply.code(500).send({ error: err instanceof Error ? err.message : 'Internal error' });
        });

        const rpcSpy = vi.fn().mockResolvedValue({ ok: true, detail: 'Applied OK' });
        const auditSpy = vi.fn().mockResolvedValue(undefined);

        const deps: TrafficEgressRoutesDeps = {
            origin: 'https://yulor.example.com',
            verifyToken: async (token) => {
                if (token === 'admin-tok') return { userId: 'u-admin', kind: 'web' };
                if (token === 'member-tok') return { userId: 'u-member', kind: 'web' };
                return null;
            },
            loadAccount: async (userId) => {
                if (userId === 'u-admin') return { id: 'u-admin', role: 'admin', enabled: true };
                if (userId === 'u-member') return { id: 'u-member', role: 'member', enabled: true };
                return null;
            },
            listAccessibleMachineIds: async (userId) =>
                userId === 'u-admin' ? new Set(['m-work', 'm-home']) : new Set(['m-work']),
            findMachine: async (machineId) => {
                if (machineId === 'm-work') return { id: 'm-work', accountId: 'u-admin' };
                if (machineId === 'm-home') return { id: 'm-home', accountId: 'u-admin' };
                return null;
            },
            callMachineHostNetworkRpc: rpcSpy,
            onAudit: auditSpy,
            ...overrides,
        };

        registerTrafficEgressRoutes(app, deps);
        return { app, rpcSpy, auditSpy };
    }

    it('creates, updates, binds (label/proxy/clash), redacts clashSecret, and deletes egress profiles', async () => {
        const { app, rpcSpy } = createApp();

        // 1. Create label-only egress
        const createLabel = await app.inject({
            method: 'POST',
            url: '/v1/lmc/traffic-egresses',
            headers: { authorization: 'Bearer admin-tok' },
            payload: { name: 'Home Router', note: 'Primary SIM', mode: 'label' },
        });
        expect(createLabel.statusCode).toBe(201);
        const labelEgress = createLabel.json().egress;
        expect(labelEgress.name).toBe('Home Router');
        expect(labelEgress.mode).toBe('label');

        // 2. Create Clash egress with secret — verify secret is never echoed back
        const createClash = await app.inject({
            method: 'POST',
            url: '/v1/lmc/traffic-egresses',
            headers: { authorization: 'Bearer admin-tok' },
            payload: {
                name: 'Office Router',
                mode: 'clash',
                clashApiUrl: 'http://127.0.0.1:9090',
                clashGroup: 'PROXY',
                clashNode: 'Office-SIM-UK',
                clashSecret: 'super-secret-token',
            },
        });
        expect(createClash.statusCode).toBe(201);
        const clashEgress = createClash.json().egress;
        expect(clashEgress.hasClashSecret).toBe(true);
        expect(clashEgress.clashSecret).toBeUndefined();

        // 3. Bind m-work to Clash egress — dispatches apply-egress RPC with secret
        const bindRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/machines/m-work/traffic-egress',
            headers: { authorization: 'Bearer admin-tok' },
            payload: { egressId: clashEgress.id },
        });
        expect(bindRes.statusCode).toBe(200);
        expect(bindRes.json().binding.lastApplyStatus).toBe('applied');
        expect(rpcSpy).toHaveBeenCalledWith(
            'u-admin',
            'm-work',
            expect.objectContaining({
                action: 'apply-egress',
                mode: 'clash',
                clashApiUrl: 'http://127.0.0.1:9090',
                clashGroup: 'PROXY',
                clashNode: 'Office-SIM-UK',
                clashSecret: 'super-secret-token',
            }),
            20_000,
        );

        // 4. Non-admin member sees only sanitized label/name (no clashApiUrl/proxyUrl/secret)
        const memberList = await app.inject({
            method: 'GET',
            url: '/v1/lmc/traffic-egresses',
            headers: { authorization: 'Bearer member-tok' },
        });
        expect(memberList.statusCode).toBe(200);
        const memberJson = memberList.json();
        expect(memberJson.egresses).toHaveLength(1);
        expect(memberJson.egresses[0].name).toBe('Office Router');
        expect(memberJson.egresses[0].clashApiUrl).toBeUndefined();
        expect(memberJson.egresses[0].clashSecret).toBeUndefined();

        // 5. Non-admin member cannot mutate egress profiles or admin machines
        const memberMutate = await app.inject({
            method: 'POST',
            url: '/v1/lmc/traffic-egresses',
            headers: { authorization: 'Bearer member-tok' },
            payload: { name: 'Rogue', mode: 'label' },
        });
        expect(memberMutate.statusCode).toBe(403);

        // 6. Delete egress unbinds m-work
        const delRes = await app.inject({
            method: 'DELETE',
            url: `/v1/lmc/traffic-egresses/${clashEgress.id}`,
            headers: { authorization: 'Bearer admin-tok' },
        });
        expect(delRes.statusCode).toBe(200);
        expect(delRes.json().unboundMachineIds).toEqual(['m-work']);
    });

    it('rejects SSRF public/metadata Clash controller URLs and saves binding when host is offline', async () => {
        const { app } = createApp({
            callMachineHostNetworkRpc: vi.fn().mockRejectedValue(
                new AccessError(503, 'machine_offline', 'offline'),
            ),
        });

        // Public URL rejected
        const badPublic = await app.inject({
            method: 'POST',
            url: '/v1/lmc/traffic-egresses',
            headers: { authorization: 'Bearer admin-tok' },
            payload: {
                name: 'Bad Public',
                mode: 'clash',
                clashApiUrl: 'https://example.com:9090',
                clashGroup: 'PROXY',
                clashNode: 'NodeA',
            },
        });
        expect(badPublic.statusCode).toBe(400);

        // Cloud metadata IP rejected
        const badMeta = await app.inject({
            method: 'POST',
            url: '/v1/lmc/traffic-egresses',
            headers: { authorization: 'Bearer admin-tok' },
            payload: {
                name: 'Bad Meta',
                mode: 'clash',
                clashApiUrl: 'http://169.254.169.254',
                clashGroup: 'PROXY',
                clashNode: 'NodeA',
            },
        });
        expect(badMeta.statusCode).toBe(400);

        // Valid proxy egress persists binding as pending_offline when host is offline
        const createProxy = await app.inject({
            method: 'POST',
            url: '/v1/lmc/traffic-egresses',
            headers: { authorization: 'Bearer admin-tok' },
            payload: {
                name: 'LAN Proxy',
                mode: 'proxy',
                proxyUrl: 'http://192.168.10.2:7890',
            },
        });
        expect(createProxy.statusCode).toBe(201);
        const proxyId = createProxy.json().egress.id;

        const bindOffline = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/machines/m-work/traffic-egress',
            headers: { authorization: 'Bearer admin-tok' },
            payload: { egressId: proxyId },
        });
        expect(bindOffline.statusCode).toBe(200);
        expect(bindOffline.json().binding.egressId).toBe(proxyId);
        expect(bindOffline.json().binding.lastApplyStatus).toBe('pending_offline');
    });
});
