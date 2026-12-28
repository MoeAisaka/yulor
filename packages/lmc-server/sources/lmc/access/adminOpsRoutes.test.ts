import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';

const mocks = vi.hoisted(() => ({
    accountFindUnique: vi.fn(),
    accountFindMany: vi.fn(),
    machineFindUnique: vi.fn(),
    deviceRunFindMany: vi.fn(),
    deviceRunFindUnique: vi.fn(),
    deviceRunUpdate: vi.fn(),
    deviceRunUpdateMany: vi.fn(),
    sessionFindMany: vi.fn(),
    sessionFindUnique: vi.fn(),
    sessionUpdate: vi.fn(),
    sessionUpdateMany: vi.fn(),
    auditCreate: vi.fn(),
    withResourceKey: vi.fn(),
    decryptResourceJson: vi.fn(),
    encryptResourceJson: vi.fn(),
    sharedActionTarget: vi.fn(),
    dispatchSharedDeviceRun: vi.fn(),
    requireMachineExecution: vi.fn(),
    policyList: vi.fn(),
    getLiveSessionRuntimeState: vi.fn(),
    clearSessionUpdates: vi.fn(),
    emitEphemeral: vi.fn(),
    emitUpdate: vi.fn(),
    allocateUserSeq: vi.fn(),
    queryRaw: vi.fn(),
}));

vi.mock('@/storage/db', () => ({
    db: {
        $queryRaw: mocks.queryRaw,
        $transaction: async (fn: any) => fn({
            lmcDeviceRun: { update: mocks.deviceRunUpdate },
            lmcAccessAudit: { create: mocks.auditCreate },
        }),
        account: { findUnique: mocks.accountFindUnique, findMany: mocks.accountFindMany },
        machine: { findUnique: mocks.machineFindUnique },
        lmcDeviceRun: {
            findMany: mocks.deviceRunFindMany,
            findUnique: mocks.deviceRunFindUnique,
            update: mocks.deviceRunUpdate,
            updateMany: mocks.deviceRunUpdateMany,
        },
        session: {
            findMany: mocks.sessionFindMany,
            findUnique: mocks.sessionFindUnique,
            update: mocks.sessionUpdate,
            updateMany: mocks.sessionUpdateMany,
        },
        lmcAccessAudit: { create: mocks.auditCreate },
    },
}));

vi.mock('../auth', () => ({
    lmcAuth: { withResourceKey: mocks.withResourceKey },
}));
vi.mock('./transaction', () => ({
    accessTransaction: async (fn: any) => fn({
        lmcDeviceRun: { update: mocks.deviceRunUpdate },
        lmcAccessAudit: { create: mocks.auditCreate },
    }),
}));
vi.mock('./resourceCrypto', () => ({
    decryptResourceJson: mocks.decryptResourceJson,
    encryptResourceJson: mocks.encryptResourceJson,
}));
vi.mock('./execution', () => ({
    sharedActionTarget: mocks.sharedActionTarget,
}));
vi.mock('./deviceRuns', () => ({
    dispatchSharedDeviceRun: mocks.dispatchSharedDeviceRun,
    requireMachineExecution: mocks.requireMachineExecution,
}));
vi.mock('./memberPolicies', () => ({
    memberPolicyStore: { list: mocks.policyList },
}));
vi.mock('./userTelemetry', () => ({
    getLiveSessionRuntimeState: mocks.getLiveSessionRuntimeState,
}));
vi.mock('@/app/presence/sessionCache', () => ({
    activityCache: { clearSessionUpdates: mocks.clearSessionUpdates },
}));
vi.mock('@/app/events/eventRouter', () => ({
    buildSessionActivityEphemeral: vi.fn(() => ({ type: 'activity' })),
    buildUpdateSessionUpdate: vi.fn((sessionId: string, seq: number, id: string, metadata?: unknown) => ({
        id,
        seq,
        body: { t: 'update-session', id: sessionId, metadata },
    })),
    eventRouter: { emitEphemeral: mocks.emitEphemeral, emitUpdate: mocks.emitUpdate },
}));
vi.mock('@/storage/seq', () => ({
    allocateUserSeq: mocks.allocateUserSeq,
}));
vi.mock('@/utils/log', () => ({ log: vi.fn() }));

import { registerAdminOpsRoutes, resolveAdminSessionTitle } from './adminOpsRoutes';

function buildApp(auth: { userId: string; runtimeScope?: { sessionId: string; machineId: string }; authKind?: string }) {
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate('authenticate', async (request: any) => {
        request.userId = auth.userId;
        if (auth.runtimeScope) request.runtimeScope = auth.runtimeScope;
        if (auth.authKind) request.authKind = auth.authKind;
    });
    registerAdminOpsRoutes(app as any);
    return app;
}

describe('Admin Ops Control Plane Routes', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.withResourceKey.mockImplementation(async (_tx: any, _cfg: any, fn: any) => fn(new Uint8Array(32)));
        mocks.encryptResourceJson.mockReturnValue('enc');
        mocks.auditCreate.mockResolvedValue({});
        mocks.deviceRunUpdateMany.mockResolvedValue({ count: 1 });
        mocks.policyList.mockReturnValue({});
        mocks.sessionUpdateMany.mockResolvedValue({ count: 1 });
        mocks.allocateUserSeq.mockResolvedValue(42);
    });

    it('rejects regular member accounts and runtimeScope tokens with 403 across all admin ops routes', async () => {
        mocks.accountFindUnique.mockResolvedValue({ id: 'member-1', role: 'member', enabled: true });
        const memberApp = buildApp({ userId: 'member-1' });
        expect((await memberApp.inject({ method: 'GET', url: '/v1/lmc/admin/machines/m1/sessions' })).statusCode).toBe(403);
        expect((await memberApp.inject({ method: 'POST', url: '/v1/lmc/admin/machines/m1/refresh-stale-sessions', payload: {} })).statusCode).toBe(403);
        expect((await memberApp.inject({ method: 'POST', url: '/v1/lmc/admin/sessions/s1/refresh', payload: {} })).statusCode).toBe(403);
        expect((await memberApp.inject({ method: 'POST', url: '/v1/lmc/admin/sessions/s1/archive' })).statusCode).toBe(403);
        expect((await memberApp.inject({ method: 'GET', url: '/v1/lmc/admin/server-health' })).statusCode).toBe(403);

        // Executive role is non-admin (read-only insights & Reading Room only): rejected from all admin ops routes
        mocks.accountFindUnique.mockResolvedValue({ id: 'exec-1', role: 'executive', enabled: true });
        const execApp = buildApp({ userId: 'exec-1' });
        expect((await execApp.inject({ method: 'GET', url: '/v1/lmc/admin/machines/m1/sessions' })).statusCode).toBe(403);
        expect((await execApp.inject({ method: 'POST', url: '/v1/lmc/admin/sessions/s1/refresh', payload: {} })).statusCode).toBe(403);
        expect((await execApp.inject({ method: 'POST', url: '/v1/lmc/admin/sessions/s1/archive' })).statusCode).toBe(403);
        expect((await execApp.inject({ method: 'GET', url: '/v1/lmc/admin/server-health' })).statusCode).toBe(403);

        const scopedApp = buildApp({ userId: 'admin-1', runtimeScope: { sessionId: 's1', machineId: 'm1' } });
        expect((await scopedApp.inject({ method: 'GET', url: '/v1/lmc/admin/machines/m1/sessions' })).statusCode).toBe(403);
        expect((await scopedApp.inject({ method: 'GET', url: '/v1/lmc/admin/server-health' })).statusCode).toBe(403);

        const sessionKindApp = buildApp({ userId: 'admin-1', authKind: 'session' });
        expect((await sessionKindApp.inject({ method: 'GET', url: '/v1/lmc/admin/server-health' })).statusCode).toBe(403);
        const { parseCgroupInactiveFileBytes } = await import('./serverHealth');
        expect(parseCgroupInactiveFileBytes('anon 1024\ninactive_file 536870912\nactive_file 4096\n')).toBe(536870912);
        expect(parseCgroupInactiveFileBytes('anon 1024\n')).toBe(0);
    });

    it('returns control-plane server health metrics for admin and co_admin without leaking filesystem paths', async () => {
        mocks.queryRaw.mockResolvedValue([{ '1': 1 }]);
        for (const role of ['admin', 'co_admin'] as const) {
            mocks.accountFindUnique.mockResolvedValue({ id: `${role}-1`, role, enabled: true });
            const app = buildApp({ userId: `${role}-1` });
            const res = await app.inject({ method: 'GET', url: '/v1/lmc/admin/server-health' });
            expect(res.statusCode).toBe(200);
            expect(res.headers['cache-control']).toBe('no-store');
            const body = res.json();
            expect(['ok', 'busy', 'tight']).toContain(body.status);
            expect(body.cpu.cores).toBeGreaterThanOrEqual(1);
            expect(body.memory.totalGb).toBeGreaterThan(0);
            expect(body.memory.processRssMb).toBeGreaterThan(0);
            expect(body.database.ok).toBe(true);
            expect(typeof body.database.latencyMs).toBe('number');
            expect(body).not.toHaveProperty('dataDir');
        }
    });

    it('lists machine sessions with stale/busy detection and batch-refreshes only idle stale sessions', async () => {
        mocks.accountFindUnique.mockResolvedValue({ id: 'admin-1', role: 'admin', enabled: true });
        mocks.machineFindUnique.mockResolvedValue({
            id: 'm1',
            accountId: 'admin-1',
            active: true,
            metadata: 'enc-machine-meta',
            daemonState: 'enc-daemon-state',
            dataEncryptionKey: Buffer.from('k'),
        });
        mocks.deviceRunFindMany.mockResolvedValue([
            { sessionId: 's-shared-stale', accountId: 'member-1', engine: 'agy', state: 'active' },
            { sessionId: 's-shared-busy', accountId: 'member-2', engine: 'codex', state: 'active' },
        ]);
        mocks.sessionFindMany
            .mockResolvedValueOnce([
                {
                    id: 's-owner-fresh',
                    accountId: 'admin-1',
                    active: true,
                    metadata: 'enc-owner-fresh',
                    dataEncryptionKey: Buffer.from('k'),
                    lastActiveAt: new Date('2026-12-08T14:00:00Z'),
                    createdAt: new Date('2026-12-08T10:00:00Z'),
                },
            ])
            .mockResolvedValueOnce([
                {
                    id: 's-shared-stale',
                    accountId: 'member-1',
                    active: true,
                    metadata: 'enc-shared-stale',
                    dataEncryptionKey: Buffer.from('k'),
                    lastActiveAt: new Date('2026-12-08T13:00:00Z'),
                    createdAt: new Date('2026-12-08T09:00:00Z'),
                },
                {
                    id: 's-shared-busy',
                    accountId: 'member-2',
                    active: true,
                    metadata: 'enc-shared-busy',
                    dataEncryptionKey: Buffer.from('k'),
                    lastActiveAt: new Date('2026-12-08T14:30:00Z'),
                    createdAt: new Date('2026-12-08T09:00:00Z'),
                },
            ]);
        mocks.accountFindMany.mockResolvedValue([
            { id: 'admin-1', username: 'owner', role: 'admin', enabled: true },
            { id: 'member-1', username: 'alice', role: 'member', enabled: true },
            { id: 'member-2', username: 'bob', role: 'member', enabled: true },
        ]);
        mocks.decryptResourceJson.mockImplementation((_k: any, ct: string) => {
            if (ct === 'enc-machine-meta') return { host: 'win-workstation', happyCliVersion: '1.2.230' };
            if (ct === 'enc-daemon-state') return { resources: { sessions: { 's-shared-stale': { rssBytes: 512_000_000 } } } };
            if (ct === 'enc-owner-fresh') return { machineId: 'm1', version: '1.2.230', flavor: 'agy' };
            if (ct === 'enc-shared-stale') return { machineId: 'm1', version: '1.2.229', flavor: 'agy' };
            if (ct === 'enc-shared-busy') return { machineId: 'm1', version: '1.2.229', flavor: 'codex' };
            return null;
        });
        mocks.getLiveSessionRuntimeState.mockImplementation((sid: string) => ({
            thinking: sid === 's-shared-busy',
            online: true,
            rssBytes: sid === 's-shared-busy' ? 900_000_000 : 0,
        }));

        const app = buildApp({ userId: 'admin-1' });
        const listRes = await app.inject({ method: 'GET', url: '/v1/lmc/admin/machines/m1/sessions' });
        expect(listRes.statusCode).toBe(200);
        const body = listRes.json();
        expect(body.machineVersion).toBe('1.2.230');
        expect(body.totalActive).toBe(3);
        expect(body.staleCount).toBe(2);
        expect(body.busyCount).toBe(1);

        // Now test batch refresh: should refresh ONLY s-shared-stale, skip s-shared-busy (busy) and s-owner-fresh (current)
        mocks.sessionFindMany
            .mockResolvedValueOnce([
                {
                    id: 's-owner-fresh',
                    accountId: 'admin-1',
                    active: true,
                    metadata: 'enc-owner-fresh',
                    dataEncryptionKey: Buffer.from('k'),
                    lastActiveAt: new Date('2026-12-08T14:00:00Z'),
                    createdAt: new Date('2026-12-08T10:00:00Z'),
                },
            ])
            .mockResolvedValueOnce([
                {
                    id: 's-shared-stale',
                    accountId: 'member-1',
                    active: true,
                    metadata: 'enc-shared-stale',
                    dataEncryptionKey: Buffer.from('k'),
                    lastActiveAt: new Date('2026-12-08T13:00:00Z'),
                    createdAt: new Date('2026-12-08T09:00:00Z'),
                },
                {
                    id: 's-shared-busy',
                    accountId: 'member-2',
                    active: true,
                    metadata: 'enc-shared-busy',
                    dataEncryptionKey: Buffer.from('k'),
                    lastActiveAt: new Date('2026-12-08T14:30:00Z'),
                    createdAt: new Date('2026-12-08T09:00:00Z'),
                },
            ]);
        mocks.sessionFindUnique.mockResolvedValue({
            id: 's-shared-stale',
            accountId: 'member-1',
            active: true,
            dataEncryptionKey: Buffer.from('k'),
        });
        mocks.deviceRunFindUnique.mockResolvedValue({
            sessionId: 's-shared-stale',
            accountId: 'member-1',
            machineId: 'm1',
            hostOwnerId: 'admin-1',
            engine: 'agy',
            state: 'active',
            updatedAt: new Date(Date.now() - 300_000),
        });
        mocks.requireMachineExecution.mockResolvedValue({ machine: { accountId: 'admin-1' }, version: 1 });
        mocks.sharedActionTarget.mockRejectedValue(new Error('offline'));
        mocks.dispatchSharedDeviceRun.mockResolvedValue(undefined);

        const batchRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/admin/machines/m1/refresh-stale-sessions',
            payload: { scope: 'all', onlyStale: true, includeBusy: false },
        });
        expect(batchRes.statusCode).toBe(200);
        const batchBody = batchRes.json();
        expect(batchBody.refreshed).toBe(1);
        expect(batchBody.skippedBusy).toBe(1);
        expect(batchBody.skippedCurrent).toBe(1);
        expect(mocks.dispatchSharedDeviceRun).toHaveBeenCalledWith('s-shared-stale', { refresh: true });
    });

    it('archives any member session safely and writes audit log', async () => {
        mocks.accountFindUnique.mockResolvedValue({ id: 'admin-1', role: 'admin', enabled: true });
        mocks.sessionFindUnique.mockResolvedValue({
            id: 's-member-idle',
            accountId: 'member-1',
            active: true,
            dataEncryptionKey: Buffer.from('k'),
        });
        mocks.sharedActionTarget.mockRejectedValue(new Error('already offline'));
        mocks.sessionUpdate.mockResolvedValue({ id: 's-member-idle', active: false });

        const app = buildApp({ userId: 'admin-1' });
        const res = await app.inject({ method: 'POST', url: '/v1/lmc/admin/sessions/s-member-idle/archive' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ ok: true, sessionId: 's-member-idle' });
        expect(mocks.sessionUpdate).toHaveBeenCalled();
        expect(mocks.clearSessionUpdates).toHaveBeenCalledWith('s-member-idle');
        expect(mocks.emitEphemeral).toHaveBeenCalled();
        expect(mocks.auditCreate).toHaveBeenCalled();
    });

    it('clears orphaned queued refresh and claudeNativeActive metadata during admin archive', async () => {
        mocks.accountFindUnique.mockResolvedValue({ id: 'admin-1', role: 'admin', enabled: true });
        mocks.sessionFindUnique.mockResolvedValue({
            id: 's-stuck',
            accountId: 'member-1',
            active: false,
            metadata: 'enc-stuck',
            metadataVersion: 7,
            dataEncryptionKey: Buffer.from('k'),
        });
        mocks.decryptResourceJson.mockReturnValue({
            flavor: 'claude',
            lifecycleState: 'running',
            claudeNativeActive: true,
            sessionConfigState: 'queued',
            sessionConfigError: '等原生回合或提示处理完成',
            sessionConfigRequestedAt: 1000,
            sessionConfigUpdatedAt: 1000,
            pendingHandoff: { from: 'Claude Code', source: 'compiled', briefing: 'x' },
        });
        mocks.sharedActionTarget.mockRejectedValue(new Error('offline'));
        mocks.sessionUpdate.mockResolvedValue({ id: 's-stuck', active: false });

        const app = buildApp({ userId: 'admin-1' });
        const res = await app.inject({ method: 'POST', url: '/v1/lmc/admin/sessions/s-stuck/archive' });
        expect(res.statusCode).toBe(200);
        expect(mocks.encryptResourceJson).toHaveBeenCalled();
        const writtenMeta = mocks.encryptResourceJson.mock.calls.at(-1)?.[1];
        expect(writtenMeta).toMatchObject({
            lifecycleState: 'archived',
            claudeNativeActive: false,
            sessionConfigState: 'applied',
        });
        expect(writtenMeta.sessionConfigError).toBeUndefined();
        expect(writtenMeta.sessionConfigRequestedAt).toBeUndefined();
        expect(writtenMeta.sessionConfigUpdatedAt).toBeUndefined();
        expect(writtenMeta.pendingHandoff).toBeUndefined();
        expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({
            where: { id: 's-stuck', metadataVersion: 7 },
            data: { metadata: 'enc', metadataVersion: 8 },
        });
    });

    it('resolves admin session title prioritizing owner metadata.customName over summary.text and name', () => {
        expect(resolveAdminSessionTitle({
            customName: '成员自定义名',
            summary: { text: 'AI 自动标题' },
            name: '初始名',
        })).toEqual({ title: '成员自定义名', isCustomTitle: true });

        expect(resolveAdminSessionTitle({
            customName: '   ',
            summary: { text: 'AI 自动标题' },
            name: '初始名',
        })).toEqual({ title: 'AI 自动标题', isCustomTitle: false });

        expect(resolveAdminSessionTitle({
            name: '初始名',
        })).toEqual({ title: '初始名', isCustomTitle: false });

        expect(resolveAdminSessionTitle(null)).toEqual({ title: null, isCustomTitle: false });
    });
});
