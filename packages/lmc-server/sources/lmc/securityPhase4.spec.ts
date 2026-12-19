import fastify from 'fastify';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerMigrationBundleRoutes } from './access/migrationBundleRoutes';
import { allowsRuntimeHttp, type RuntimeScope } from './access/runtimeScope';
import { shouldRefusePendingRequest } from './access/pendingApproval';
import { sanitizeReturnPath } from './access/dingtalk/service';
import { memberPolicyStore } from './access/memberPolicies';
import { rpcHandler } from '@/app/api/socket/rpcHandler';
import { marketplaceStore } from './marketplace/store';

function createFakeSocket(id: string, data: Record<string, unknown> = {}) {
    const handlers = new Map<string, (...args: any[]) => any>();
    const emitted: Array<{ event: string; payload: unknown }> = [];
    const rooms = new Set<string>();
    const socket = {
        id,
        data: { ...data },
        rooms,
        on(event: string, fn: (...args: any[]) => any) {
            handlers.set(event, fn);
        },
        join(room: string) {
            rooms.add(room);
        },
        leave(room: string) {
            rooms.delete(room);
        },
        emit(event: string, payload: unknown) {
            emitted.push({ event, payload });
        },
    };
    const io = {
        in: () => ({
            fetchSockets: async () => [],
            timeout: () => ({ fetchSockets: async () => [] }),
        }),
    };
    return { socket, handlers, emitted, rooms, io };
}

describe('Security Phase 4 server regressions', () => {
    const tempDirs: string[] = [];
    const prevDataDir = process.env.DATA_DIR;
    const prevMulti = process.env.LMC_MULTI_ACCOUNT_ENABLED;
    const prevMasterKey = process.env.LMC_MASTER_KEY;
    const prevIdentitySecret = process.env.LMC_MCP_IDENTITY_SECRET;

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMulti === undefined) delete process.env.LMC_MULTI_ACCOUNT_ENABLED;
        else process.env.LMC_MULTI_ACCOUNT_ENABLED = prevMulti;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        if (prevIdentitySecret === undefined) delete process.env.LMC_MCP_IDENTITY_SECRET;
        else process.env.LMC_MCP_IDENTITY_SECRET = prevIdentitySecret;
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop()!;
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('blocks unauthenticated JSON OOM and unauthenticated octet-stream on POST /v1/lmc/migration-bundles before body parsing', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'yulor-mb-p4-'));
        tempDirs.push(dir);
        const app = fastify();
        const verifyToken = vi.fn(async (token: string) => (token === 'valid-tok' ? { userId: 'acct-1', kind: 'device' } : null));
        const loadAccount = vi.fn(async (id: string) => ({ id, role: 'member', enabled: true }));

        registerMigrationBundleRoutes(app, {
            origin: 'https://yulor.example.com',
            verifyToken,
            loadAccount,
            bundleDir: dir,
        });
        await app.ready();

        // 1. Unauthenticated JSON payload is rejected with 415 BEFORE JSON parsing or token lookup.
        const jsonRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/migration-bundles',
            headers: { 'content-type': 'application/json' },
            payload: '{"malformed_huge_json":',
        });
        expect(jsonRes.statusCode).toBe(415);
        expect(verifyToken).not.toHaveBeenCalled();

        // 2. Unauthenticated octet-stream is rejected with 401 BEFORE writing any temp file.
        const unauthRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/migration-bundles',
            headers: { 'content-type': 'application/octet-stream' },
            payload: Buffer.from('ciphertext-bytes'),
        });
        expect(unauthRes.statusCode).toBe(401);
        expect(readdirSync(dir)).toEqual([]);

        // 3. Valid authenticated octet-stream still uploads & downloads one-time cleanly.
        const okRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/migration-bundles',
            headers: {
                'content-type': 'application/octet-stream',
                authorization: 'Bearer valid-tok',
            },
            payload: Buffer.from('valid-encrypted-bundle'),
        });
        expect(okRes.statusCode).toBe(201);
        const { bundleId } = okRes.json() as { bundleId: string };
        const dlRes = await app.inject({
            method: 'GET',
            url: `/v1/lmc/migration-bundles/${bundleId}`,
            headers: { authorization: 'Bearer valid-tok' },
        });
        expect(dlRes.statusCode).toBe(200);
        expect(dlRes.rawPayload.toString('utf8')).toBe('valid-encrypted-bundle');

        await app.close();
    });

    it('denies group-bot session tokens from accessing published-files, cloud files, and shared-machine directories', async () => {
        const groupScope: RuntimeScope = {
            sessionId: 'sess-group-1',
            machineId: 'mach-1',
            botMode: 'group',
        };
        const blocked: Array<[string, string, unknown?]> = [
            ['GET', '/v1/lmc/runtime/sess-group-1/published-files'],
            ['GET', '/v1/files/capabilities'],
            ['POST', '/v1/files', { id: '00000000-0000-4000-8000-000000000001' }],
            ['DELETE', '/v1/file-shares/share-1'],
            ['GET', '/v1/lmc/shared-machines'],
            ['GET', '/v1/lmc/machines/roles'],
        ];
        for (const [method, pathname, body] of blocked) {
            expect(await allowsRuntimeHttp(groupScope, method, pathname, body), `${method} ${pathname}`).toBe(false);
        }

        // Normal (non-group) session retains legitimate access.
        const normalScope: RuntimeScope = { sessionId: 'sess-normal-1', machineId: 'mach-1' };
        expect(await allowsRuntimeHttp(normalScope, 'GET', '/v1/lmc/runtime/sess-normal-1/published-files')).toBe(true);
        expect(await allowsRuntimeHttp(normalScope, 'GET', '/v1/lmc/shared-machines')).toBe(true);
    });

    it('never mints signed ${yulor:identityToken} for team MCPs inside groupSafeOnly runtime bundles', () => {
        const dir = mkdtempSync(join(tmpdir(), 'yulor-mkt-p4-'));
        tempDirs.push(dir);
        process.env.DATA_DIR = dir;
        process.env.LMC_MASTER_KEY = '01'.repeat(32);
        process.env.LMC_MCP_IDENTITY_SECRET = 'test-identity-secret-at-least-32-chars-long-0123456789';

        const created = marketplaceStore.createAdminCatalogItem('admin-1', {
            kind: 'mcp',
            name: 'Internal Identity MCP',
            description: 'Team MCP requiring signed caller identity token',
            category: 'custom',
            policy: 'required',
            mcp: {
                serverName: 'internal-id-mcp',
                transport: 'sse',
                url: 'https://mcp.internal.example/sse',
                headers: {
                    'X-Yulor-Identity': '${yulor:identityToken}',
                },
                fields: [],
            },
        });
        expect(created.id).toBeTruthy();

        const adminIdentity = {
            accountId: 'admin-1',
            username: 'owner',
            role: 'admin' as const,
            dingtalkUserId: 'dt-owner-1',
        };

        // Group-safe runtime bundle must drop the identity-dependent MCP and never emit a signed token.
        const groupBundle = marketplaceStore.resolveRuntimeBundle('admin-1', 'admin', adminIdentity, { groupSafeOnly: true });
        expect(groupBundle.mcpServers.some((s) => s.serverName === 'internal-id-mcp')).toBe(false);
        expect(JSON.stringify(groupBundle)).not.toContain('yulor_id_v1');

        // Normal (non-group) runtime bundle continues resolving and signing the caller identity token.
        const normalBundle = marketplaceStore.resolveRuntimeBundle('admin-1', 'admin', adminIdentity);
        const resolved = normalBundle.mcpServers.find((s) => s.serverName === 'internal-id-mcp');
        expect(resolved).toBeDefined();
        expect(resolved?.headers?.['X-Yulor-Identity']).toMatch(/^yulor_id_v1\./);
    });

    it('still refuses pending-approval cookie sessions even when a dummy Authorization header is sent', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'yulor-pa-p4-'));
        tempDirs.push(dir);
        process.env.DATA_DIR = dir;
        process.env.LMC_MULTI_ACCOUNT_ENABLED = '1';
        memberPolicyStore.setApprovalPending('acct-pending', true, 'admin-1');

        const cookieToken = 'A'.repeat(43);
        const refused = await shouldRefusePendingRequest(
            {
                method: 'GET',
                url: '/v1/lmc/identity',
                verifiedUserId: null,
                hasBearer: true,
                cookie: `lmc_session=${cookieToken}`,
            },
            {
                verifyToken: async (tok) => (tok === cookieToken ? { userId: 'acct-pending' } : null),
                lookupRole: async () => 'member',
            },
        );
        expect(refused).toBe(true);
    });

    it('prevents protocol-relative and dot-segment open redirects in DingTalk sanitizeReturnPath', () => {
        const attacks = [
            '/.//x//evil.com/phish',
            '/./evil.com',
            '/a/../../evil.com',
            '/a/../..//evil.com',
            '/./v1/lmc/session',
            '//evil.com/phish',
            'https://evil.com/',
        ];
        for (const attack of attacks) {
            expect(sanitizeReturnPath(attack), attack).toBe('/');
        }
        expect(sanitizeReturnPath('/settings/account?tab=1&dingtalk=old#top')).toBe('/settings/account?tab=1#top');
    });

    it('blocks browser sockets and bounds method length & count in Socket.IO rpc-register', () => {
        // 1. Browser `web` / `user-scoped` sockets cannot register RPC methods.
        const webFake = createFakeSocket('s-web', { authKind: 'web', clientType: 'user-scoped' });
        rpcHandler('u-1', webFake.socket as any, webFake.io as any);
        webFake.handlers.get('rpc-register')!({ method: 'machine-1:bash' });
        expect(webFake.rooms.size).toBe(0);
        expect(webFake.emitted[0]?.event).toBe('rpc-error');

        // 2. Daemon socket cannot register over-long methods or >128 distinct methods.
        const daemonFake = createFakeSocket('s-dev', { authKind: 'device', clientType: 'machine-scoped' });
        rpcHandler('u-1', daemonFake.socket as any, daemonFake.io as any);
        daemonFake.handlers.get('rpc-register')!({ method: 'm'.repeat(257) });
        expect(daemonFake.rooms.size).toBe(0);

        for (let i = 0; i < 128; i += 1) {
            daemonFake.handlers.get('rpc-register')!({ method: `machine-1:m${i}` });
        }
        expect(daemonFake.rooms.size).toBe(128);
        // Re-registering an existing method succeeds; registering a 129th distinct method fails cleanly.
        daemonFake.handlers.get('rpc-register')!({ method: 'machine-1:m0' });
        expect(daemonFake.rooms.size).toBe(128);
        daemonFake.handlers.get('rpc-register')!({ method: 'machine-1:overflow' });
        expect(daemonFake.rooms.size).toBe(128);
        expect(daemonFake.emitted.at(-1)?.event).toBe('rpc-error');
    });

    it('installs gosu and prepares node-owned /srv/data in Dockerfile.server', () => {
        const dockerfile = readFileSync(resolve(process.cwd(), '../../Dockerfile.server'), 'utf8');
        expect(dockerfile).toContain('gosu');
        expect(dockerfile).toContain('chown -R node:node /srv/data');
    });
});
