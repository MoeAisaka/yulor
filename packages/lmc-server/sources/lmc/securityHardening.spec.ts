import fastify from 'fastify';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { describe, expect, it, vi } from 'vitest';

const mockDb = vi.hoisted(() => ({
    account: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
    },
    userKVStore: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
    },
}));

const mockKvMutate = vi.hoisted(() => vi.fn());

vi.mock('@/storage/db', () => ({ db: mockDb }));
vi.mock('@/app/kv/kvMutate', () => ({ kvMutate: mockKvMutate }));
vi.mock('@/app/kv/kvGet', () => ({ kvGet: vi.fn().mockResolvedValue(null) }));
vi.mock('@/app/kv/kvList', () => ({ kvList: vi.fn().mockResolvedValue([]) }));
vi.mock('@/app/kv/kvBulkGet', () => ({ kvBulkGet: vi.fn().mockResolvedValue([]) }));

import { isProtectedEnvKey } from './marketplace/crypto';
import { isRestrictedMarketplaceUrl } from './marketplace/store';
import { kvRoutes } from '@/app/api/routes/kvRoutes';
import { attachmentRoutes } from '@/app/api/routes/attachmentRoutes';

describe('security hardening regressions', () => {
    it('blocks loopback, link-local, unspecified, and cloud metadata URLs in marketplace SSRF guard', () => {
        const blocked = [
            'http://127.0.0.1:3005/v1/lmc/admin',
            'http://127.0.0.2:8080/mcp',
            'http://localhost:9000/rpc',
            'http://sub.localhost/sse',
            'http://[::1]:3005/mcp',
            'http://[::ffff:127.0.0.1]:3005/',
            'http://[::ffff:7f00:1]:3005/',
            'http://0.0.0.0:3005/',
            'http://[::]:3005/',
            'http://169.254.169.254/latest/meta-data/',
            'http://[::ffff:169.254.169.254]/latest/meta-data/',
            'http://[fe80::1]/',
            'http://[fd00:ec2::254]/latest/meta-data/',
            'http://metadata.google.internal/computeMetadata/v1/',
            'http://metadata.goog/',
            'not-a-valid-url',
        ];
        for (const url of blocked) {
            expect(isRestrictedMarketplaceUrl(url), `expected blocked: ${url}`).toBe(true);
        }

        const allowed = [
            'https://mcp.example.com/sse',
            'https://api.github.com/mcp',
            'http://192.168.0.18:8080/mcp',
        ];
        for (const url of allowed) {
            expect(isRestrictedMarketplaceUrl(url), `expected allowed: ${url}`).toBe(false);
        }
    });

    it('blocks dangerous execution/loader environment variable names case-insensitively', () => {
        const blocked = [
            'PATH',
            'path',
            'PATHEXT',
            'COMSPEC',
            'NODE_OPTIONS',
            'node_options',
            'NODE_EXTRA_CA_CERTS',
            'LD_PRELOAD',
            'LD_LIBRARY_PATH',
            'DYLD_INSERT_LIBRARIES',
            'DYLD_LIBRARY_PATH',
            'PYTHONPATH',
            'PYTHONSTARTUP',
            'RUBYOPT',
            'PERL5OPT',
            'BASH_ENV',
            'GIT_SSH_COMMAND',
            'SSLKEYLOGFILE',
        ];
        for (const key of blocked) {
            expect(isProtectedEnvKey(key), `expected protected: ${key}`).toBe(true);
        }
        expect(isProtectedEnvKey('DINGTALK_APP_KEY')).toBe(false);
        expect(isProtectedEnvKey('CUSTOM_API_TOKEN')).toBe(false);
    });

    it('prevents co_admin from inspecting or mutating full admin routines and enforces runtimeScope on /v1/kv & /v1/kv/bulk', async () => {
        const app = fastify();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);

        let authUserId = 'coadmin-1';
        let authRuntimeScope: any = undefined;
        app.decorate('authenticate', async (request: any) => {
            request.userId = authUserId;
            request.runtimeScope = authRuntimeScope;
        });

        kvRoutes(app.withTypeProvider<ZodTypeProvider>() as any);
        await app.ready();

        // 1. co_admin listing admin routines must NOT see full admin account's routines
        mockDb.account.findUnique.mockResolvedValue({ id: 'coadmin-1', role: 'co_admin', enabled: true });
        mockDb.userKVStore.findMany.mockResolvedValue([
            {
                accountId: 'admin-1',
                value: Buffer.from(JSON.stringify([{
                    id: 'r-admin',
                    title: 'Admin Secret Routine',
                    sessionId: 'sess-admin',
                    prompt: 'secret admin prompt',
                    scheduleKind: 'daily',
                    timeOfDay: '01:15',
                    enabled: true,
                }])),
                version: 1,
                updatedAt: new Date(),
            },
            {
                accountId: 'member-1',
                value: Buffer.from(JSON.stringify([{
                    id: 'r-mem',
                    title: 'Member Routine',
                    sessionId: 'sess-mem',
                    prompt: 'member prompt',
                    scheduleKind: 'daily',
                    timeOfDay: '09:00',
                    enabled: true,
                }])),
                version: 1,
                updatedAt: new Date(),
            },
        ]);
        mockDb.account.findMany.mockResolvedValue([
            { id: 'admin-1', username: 'owner', role: 'admin', enabled: true },
            { id: 'member-1', username: 'alice', role: 'member', enabled: true },
        ]);

        const listRes = await app.inject({ method: 'GET', url: '/v1/lmc/admin/routines' });
        expect(listRes.statusCode).toBe(200);
        const listBody = listRes.json() as any;
        expect(listBody.accounts.map((a: any) => a.accountId)).toEqual(['member-1']);
        expect(JSON.stringify(listBody)).not.toContain('Admin Secret Routine');

        // 2. co_admin attempting to toggle or delete full admin account's routine gets 403
        mockDb.account.findUnique
            .mockResolvedValueOnce({ id: 'coadmin-1', role: 'co_admin', enabled: true })
            .mockResolvedValueOnce({ id: 'admin-1', role: 'admin' });
        const patchRes = await app.inject({
            method: 'PATCH',
            url: '/v1/lmc/admin/routines/admin-1/r-admin',
            payload: { enabled: false },
        });
        expect(patchRes.statusCode).toBe(403);

        mockDb.account.findUnique
            .mockResolvedValueOnce({ id: 'coadmin-1', role: 'co_admin', enabled: true })
            .mockResolvedValueOnce({ id: 'admin-1', role: 'admin' });
        const deleteRes = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/admin/routines/admin-1/r-admin',
        });
        expect(deleteRes.statusCode).toBe(403);
        expect(mockKvMutate).not.toHaveBeenCalled();

        // 3. runtimeScope credential cannot list all KV or bulk-read arbitrary keys
        authUserId = 'member-1';
        authRuntimeScope = { sessionId: 'sess-1' };
        const kvListRes = await app.inject({ method: 'GET', url: '/v1/kv' });
        expect(kvListRes.statusCode).toBe(403);

        const kvBulkRes = await app.inject({
            method: 'POST',
            url: '/v1/kv/bulk',
            payload: { keys: ['lmc:secret-key'] },
        });
        expect(kvBulkRes.statusCode).toBe(403);

        await app.close();
    });

    it('rejects path traversal in attachment sessionId and filename parameters', async () => {
        const app = fastify();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: any) => {
            request.userId = 'user-1';
            request.authKind = 'access';
        });
        attachmentRoutes(app.withTypeProvider<ZodTypeProvider>() as any);
        await app.ready();

        const badSession = await app.inject({
            method: 'POST',
            url: '/v1/sessions/..%2Fetc/attachments/request-upload',
            payload: { filename: 'test.png', size: 128 },
        });
        expect(badSession.statusCode).toBe(400);

        const badFilename = await app.inject({
            method: 'GET',
            url: '/v1/sessions/sess_123/attachments/..%2Fsecret.key',
        });
        expect([400, 404]).toContain(badFilename.statusCode);

        const dotdotFilename = await app.inject({
            method: 'GET',
            url: '/v1/sessions/sess_123/attachments/foo..bar.txt',
        });
        expect([400, 404]).toContain(dotdotFilename.statusCode);

        await app.close();
    });
});
