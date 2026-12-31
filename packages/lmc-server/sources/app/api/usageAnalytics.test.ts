import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { UsageRecordSchema, type UsageRecord } from 'lmc-wire';
import { externalUsageStore } from '@/lmc/leaderboard/externalUsageStore';
const mocks = vi.hoisted(() => ({
    account: { findUnique: vi.fn(), findMany: vi.fn() },
    session: { findFirst: vi.fn(), findMany: vi.fn(), groupBy: vi.fn(), count: vi.fn() },
    machine: { findFirst: vi.fn(), findMany: vi.fn() },
    lmcDeviceRun: { findFirst: vi.fn(), findMany: vi.fn() },
    lmcResourcePolicy: { findUnique: vi.fn(), findMany: vi.fn() },
    fileAsset: { findMany: vi.fn() },
    usageReport: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    listAdminNotes: vi.fn(),
    loadFleetLiveConcurrency: vi.fn(),
    withResourceKey: vi.fn(),
    decryptResourceJson: vi.fn(),
    getAllExplicitRoles: vi.fn(),
    getMachineMode: vi.fn(),
    resolveAccountDepartments: vi.fn(),
}));
vi.mock('@/storage/db', () => ({ db: mocks }));
vi.mock('@/storage/inTx', () => ({ inTx: (fn: any) => fn(mocks) }));
vi.mock('@/lmc/access/memberPolicies', () => ({ memberPolicyStore: { listAdminNotes: mocks.listAdminNotes } }));
vi.mock('@/lmc/access/dingtalk/departments', () => ({ resolveAccountDepartments: mocks.resolveAccountDepartments }));
vi.mock('@/lmc/hostPoolPeers', () => ({ loadFleetLiveConcurrency: mocks.loadFleetLiveConcurrency }));
vi.mock('@/lmc/auth', () => ({ lmcAuth: { withResourceKey: mocks.withResourceKey } }));
vi.mock('@/lmc/access/resourceCrypto', () => ({ decryptResourceJson: mocks.decryptResourceJson }));
vi.mock('@/lmc/access/machineRoles', () => ({
    machineRoleStore: { getAllExplicitRoles: mocks.getAllExplicitRoles },
    resolveEffectiveMachineRole: (explicit: any, hasGrants: boolean) => explicit || (hasGrants ? 'shared' : 'personal'),
}));
vi.mock('@/lmc/access/clusterStore', () => ({
    DEFAULT_CLUSTER_POOL_ID: 'default',
    DEFAULT_CLUSTER_POOL_NAME: '通用算力池',
    clusterStore: { getMachineMode: mocks.getMachineMode },
}));
import {
    recordAccountAiTraffic,
    recordAccountTraffic,
    recordSessionActivitySample,
    recordSessionMemorySample,
    resetUserTelemetryForTests,
} from '@/lmc/access/userTelemetry';
import {
    BOT_TURN_ATTRIBUTION_GRACE_MS,
    clearActiveBotTurnChannel,
    clearBotTurnAttributionForTest,
    getActiveBotTurnAttribution,
    getActiveBotTurnChannel,
    markBotTurnAttributionEnded,
    markBotTurnChannelEnded,
    setActiveBotTurnAttribution,
    setActiveBotTurnChannel,
} from '@/lmc/access/dingtalk/botTurnAttribution';
import {
    sanitizeUsageAttribution,
    allocateShareTenths,
    buildTeamDepartmentUsage, buildTeamComputePoolUsage,
    mergeUsage,
    resetUsageAnalyticsCachesForTests,
    resolveStoredUsageChannel,
    UNASSIGNED_DEPARTMENT_ID,
    usageAnalyticsHandler,
    usageAnalyticsRoutes,
    type TeamUserUsageRow,
} from './usageAnalytics';
const record: UsageRecord = { key: 'u2:claude:one', sessionId: 's1', machineId: 'm1', engine: 'claude', model: 'claude', occurredAt: 1791158400000, tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 } };
beforeEach(() => {
    vi.resetAllMocks();
    resetUserTelemetryForTests();
    resetUsageAnalyticsCachesForTests();
    mocks.account.findMany.mockResolvedValue([]);
    mocks.usageReport.findMany.mockResolvedValue([]);
    mocks.session.findFirst.mockResolvedValue({ id: 's1' });
    mocks.machine.findFirst.mockResolvedValue({ id: 'm1' });
    mocks.loadFleetLiveConcurrency.mockResolvedValue({ running: 0, activeSessions: 0 });
    mocks.getAllExplicitRoles.mockReturnValue({});
    mocks.getMachineMode.mockReturnValue('pinned');
    mocks.resolveAccountDepartments.mockResolvedValue(new Map());
    mocks.withResourceKey.mockImplementation(async (_tx: any, _res: any, work: any) => work(new Uint8Array(32)));
    mocks.decryptResourceJson.mockImplementation((_key: any, raw: string) => JSON.parse(raw));
});
describe('usage storage contract', () => {
    it('merges Claude fragments monotonically, keeps original time and never mutates Codex deltas', () => {
        const newer = { ...record, occurredAt: record.occurredAt + 1000, tokens: { ...record.tokens, output: 80, input: 0 } };
        const merged = mergeUsage(record, newer);
        expect(merged.tokens.input).toBe(10); expect(merged.tokens.output).toBe(80); expect(merged.occurredAt).toBe(record.occurredAt);
        expect(mergeUsage({ ...record, engine: 'codex' }, newer).tokens.output).toBe(20);
    });
    it('rejects negative/nonfinite counts and engines outside the requested scope', () => {
        expect(UsageRecordSchema.safeParse({ ...record, engine: 'gemini' }).success).toBe(false);
        expect(UsageRecordSchema.safeParse({ ...record, tokens: { ...record.tokens, input: -1 } }).success).toBe(false);
        expect(UsageRecordSchema.safeParse({ ...record, tokens: { ...record.tokens, input: Infinity } }).success).toBe(false);
    });
    it('requires a matching authenticated LMC session and owned machine', async () => {
        let handler: any; const reply = vi.fn();
        usageAnalyticsHandler('owner', { connectionType: 'session-scoped', sessionId: 'different', socket: { on: (_: string, fn: any) => { handler = fn; } } } as any);
        await handler(record, reply); expect(reply).toHaveBeenLastCalledWith({ success: false }); expect(mocks.usageReport.create).not.toHaveBeenCalled();
        usageAnalyticsHandler('owner', { connectionType: 'session-scoped', sessionId: 's1', socket: { on: (_: string, fn: any) => { handler = fn; } } } as any);
        mocks.machine.findFirst.mockResolvedValue(null);
        await handler(record, reply); expect(reply).toHaveBeenLastCalledWith({ success: false });
        mocks.machine.findFirst.mockResolvedValue({ id: 'm1' });
        await handler(record, reply); expect(reply).toHaveBeenLastCalledWith({ success: true });
        expect(mocks.usageReport.create.mock.calls[0][0].data.data.tokens.total).toBe(100);
        expect(mocks.session.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 's1', accountId: 'owner' } }));
    });
    it('queries only owned v2 records with bounded range and stable paging', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (req: any) => { req.userId = 'owner'; });
        usageAnalyticsRoutes(app as any);
        const start = record.occurredAt, end = start + 86400_000;
        const rowTime = new Date(start + 1000);
        // Legacy plain-id cursor fallback
        mocks.usageReport.findMany.mockResolvedValueOnce(Array.from({ length: 5001 }, (_, i) => ({ id: `id-${i}`, createdAt: rowTime, data: { detail: record } })));
        const legacyRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, cursor: 'cursor', updatedSince: start } });
        expect(legacyRes.statusCode).toBe(200);
        expect(legacyRes.json().records).toHaveLength(5000);
        expect(legacyRes.json().nextCursor).toBe('id-4999');
        expect(mocks.usageReport.findMany.mock.calls[0][0].where).toMatchObject({ accountId: 'owner', key: { startsWith: 'u2:' }, sessionId: { not: null }, id: { gt: 'cursor' } });
        // Composite keyset cursor on first page (zero-filesort createdAt+id order) & cached collectedSince
        mocks.usageReport.findMany.mockResolvedValueOnce(Array.from({ length: 5001 }, (_, i) => ({ id: `cid-${i}`, createdAt: rowTime, data: { detail: record } })));
        mocks.usageReport.findFirst.mockResolvedValueOnce({ createdAt: new Date(record.occurredAt) });
        const firstPage = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end } });
        expect(firstPage.statusCode).toBe(200);
        expect(firstPage.json().records).toHaveLength(5000);
        expect(firstPage.json().nextCursor).toBe(`${rowTime.getTime()}|cid-4999`);
        expect(firstPage.json().collectedSince).toBe(record.occurredAt);
        expect(mocks.usageReport.findFirst).toHaveBeenCalledTimes(1);
        // Second page with composite cursor skips redundant findFirst
        mocks.usageReport.findMany.mockResolvedValueOnce([{ id: 'cid-5000', createdAt: rowTime, data: { detail: record } }]);
        const secondPage = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, cursor: `${rowTime.getTime()}|cid-4999` } });
        expect(secondPage.statusCode).toBe(200);
        expect(secondPage.json().records).toHaveLength(1);
        expect(secondPage.json().nextCursor).toBeNull();
        expect(mocks.usageReport.findFirst).toHaveBeenCalledTimes(1);
        expect((await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end: start + 40 * 86400_000 } })).statusCode).toBe(400);
        await app.close();
    });

    it('accepts specialist telemetry only for the machine and session in the authenticated runtime', async () => {
        let handler: any;
        const reply = vi.fn();
        const runtimeScope = { sessionId: 's1', machineId: 'm1', specialistService: true, specialistId: 'sp_12345678' };
        usageAnalyticsHandler('service', { connectionType: 'session-scoped', sessionId: 's1', socket: {
            data: { runtimeScope, authKind: 'session' }, on: (_: string, fn: any) => { handler = fn; },
        } } as any);
        await handler({ ...record, machineId: 'other' }, reply);
        expect(reply).toHaveBeenLastCalledWith({ success: false });
        await handler(record, reply);
        expect(reply).toHaveBeenLastCalledWith({ success: true });
        expect(mocks.usageReport.create).toHaveBeenCalledTimes(1);
    });

    it.each(['all', 'human', 'specialist'])('filters team and overview by %s without adding seats to the denominator', async identityFilter => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (req: any) => { req.userId = 'admin-1'; });
        usageAnalyticsRoutes(app as any);
        mocks.account.findUnique.mockResolvedValue({ role: 'admin', enabled: true });
        mocks.account.findMany.mockImplementation(async ({ where }) => where.username?.startsWith === '__specialist__'
            ? [{ id: 'u2', username: '__specialist__sp_12345678', role: 'member', enabled: true }]
            : [{ id: 'u1', username: null, role: 'member', enabled: true }]);
        mocks.usageReport.findMany.mockResolvedValue(['u1', 'u2'].map((accountId, i) => ({
            id: 'r' + i, accountId, createdAt: new Date(record.occurredAt), sessionId: 's' + i,
            data: { detail: record, cost: { total: i + 1 } },
        })));
        mocks.fileAsset.findMany.mockResolvedValue([]);
        mocks.session.groupBy.mockResolvedValue([]);
        mocks.session.count.mockResolvedValue(2);
        mocks.listAdminNotes.mockReturnValue({});
        const start = record.occurredAt;
        for (const name of ['team-breakdown', 'overview-metrics']) {
            const res = await app.inject({ method: 'POST', url: '/v2/usage/' + name,
                payload: { scope: 'team', start, end: start + 86400_000, identityFilter } });
            expect(res.statusCode).toBe(200);
            const queries = mocks.account.findMany.mock.calls.slice(-2).map(([args]) => args);
            expect(queries.map(q => q.where)).toEqual([
                { OR: [{ username: null }, { NOT: { username: { startsWith: '__specialist__' } } }] },
                { username: { startsWith: '__specialist__' } },
            ]);
            for (const q of queries) expect(q).toMatchObject({ take: 500, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
            expect(res.json()).toMatchObject({ identityFilter, identityBreakdown: {
                human: { activeAccounts: 1, totalTokens: 100 }, specialist: { activeAccounts: 1, totalTokens: 100 },
                combined: { activeAccounts: 2, totalTokens: 200, totalCost: 3 },
            }, tokensPerActiveHuman: identityFilter === 'all' ? 200 : 100,
                costPerActiveHuman: identityFilter === 'all' ? 3 : identityFilter === 'human' ? 1 : 2 });
            if (name === 'team-breakdown') {
                const kinds = res.json().users.map((u: any) => u.identityKind).sort();
                expect(kinds).toEqual(identityFilter === 'all' ? ['human', 'specialist'] : [identityFilter]);
            }
        }
        await app.close();
    });

    it('includes adminNote on admin team-breakdown rows for both active and disabled members', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (req: any) => { req.userId = 'admin-1'; });
        usageAnalyticsRoutes(app as any);

        mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
        mocks.account.findMany.mockResolvedValueOnce([
            { id: 'u-1', username: 'alice', role: 'member', enabled: true },
            { id: 'u-2', username: 'bob', role: 'member', enabled: false },
        ]);
        mocks.usageReport.findMany.mockResolvedValueOnce([]);
        mocks.fileAsset.findMany.mockResolvedValueOnce([]);
        mocks.session.groupBy.mockResolvedValueOnce([]);
        mocks.listAdminNotes.mockReturnValueOnce({ 'u-1': 'Alice', 'u-2': 'Test account' });

        const start = record.occurredAt;
        const end = start + 86400_000;
        const res = await app.inject({ method: 'POST', url: '/v2/usage/team-breakdown', payload: { start, end } });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.users).toEqual([
            expect.objectContaining({ accountId: 'u-1', username: 'alice', adminNote: 'Alice' }),
            expect.objectContaining({ accountId: 'u-2', username: 'bob', adminNote: 'Test account', enabled: false }),
        ]);
        await app.close();
    });

    it('ingests authorized per-session AI outbound traffic, separates attachments from network traffic, and merges measured + historical estimated hours cleanly', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (req: any) => { req.userId = 'admin-1'; });
        usageAnalyticsRoutes(app as any);

        const hourMs = 3600_000;
        const now = Math.floor(Date.now() / hourMs) * hourMs + 5000;
        const prevHour = now - hourMs;

        // Machine uploads measured traffic for owner session (s-owner), authorized shared member session (s-member),
        // and an unauthorized foreign session (s-unauth) which must be silently dropped.
        mocks.machine.findFirst.mockResolvedValueOnce({ id: 'm-1' });
        mocks.session.findMany.mockResolvedValueOnce([
            { id: 's-owner', accountId: 'admin-1' },
            { id: 's-member', accountId: 'member-1' },
            { id: 's-unauth', accountId: 'stranger-1' },
        ]);
        mocks.lmcDeviceRun.findMany.mockResolvedValueOnce([{ sessionId: 's-member', accountId: 'member-1' }]);
        mocks.lmcResourcePolicy.findUnique.mockResolvedValueOnce(null);

        const ingestRes = await app.inject({
            method: 'POST',
            url: '/v2/usage/ai-traffic',
            payload: {
                machineId: 'm-1',
                entries: [
                    { sessionId: 's-owner', provider: 'antigravity', upBytes: 15_000_000, downBytes: 500_000, occurredAt: now },
                    { sessionId: 's-member', provider: 'antigravity', upBytes: 4_000_000, downBytes: 100_000, occurredAt: now },
                    { sessionId: 's-unauth', provider: 'claude', upBytes: 9_000_000, downBytes: 100_000, occurredAt: now },
                ],
            },
        });
        expect(ingestRes.statusCode).toBe(200);
        expect(ingestRes.json()).toEqual({ ok: true, accepted: 2 });

        // Query team-breakdown: member-2 has a 170MB file asset and zero AI traffic -> AI traffic must remain 0 B (attachments kept separate!)
        // admin-1 has measured traffic in `now` hour AND unmeasured historical tokens in `prevHour` -> hybrid!
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
        mocks.account.findMany.mockResolvedValueOnce([
            { id: 'admin-1', username: 'AdminUser', role: 'admin', enabled: true },
            { id: 'member-1', username: 'alice', role: 'member', enabled: true },
            { id: 'member-2', username: 'yuqingzhi', role: 'member', enabled: true },
        ]);
        mocks.fileAsset.findMany.mockResolvedValueOnce([
            { accountId: 'member-2', size: BigInt(170_000_000) },
        ]);
        mocks.session.groupBy.mockResolvedValueOnce([]);
        mocks.usageReport.findMany.mockResolvedValueOnce([
            {
                id: 'r1',
                accountId: 'admin-1',
                sessionId: 's-owner',
                createdAt: new Date(prevHour),
                data: {
                    detail: {
                        key: 'u2:agy:hist',
                        sessionId: 's-owner',
                        machineId: 'm-1',
                        engine: 'agy',
                        model: 'gemini-4-neon',
                        occurredAt: prevHour,
                        tokens: { input: 100_000, output: 10_000, cacheRead: 900_000, cacheWrite: 0 },
                    },
                },
            },
        ]);
        mocks.listAdminNotes.mockReturnValueOnce({});

        const res = await app.inject({
            method: 'POST',
            url: '/v2/usage/team-breakdown',
            payload: { start: prevHour - hourMs, end: now + hourMs },
        });
        expect(res.statusCode).toBe(200);
        const byId = new Map<string, any>(res.json().users.map((u: any) => [u.accountId, u]));

        expect(byId.get('admin-1').traffic).toMatchObject({
            aiUpBytes: 15_000_000,
            aiDownBytes: 500_000,
            aiTotalBytes: 15_500_000,
            aiSource: 'hybrid',
            attachmentBytes: 0,
        });
        expect(byId.get('admin-1').traffic.estimatedAiBytes).toBeGreaterThan(3_500_000);
        expect(byId.get('admin-1').traffic.effectiveAiBytes).toBe(
            byId.get('admin-1').traffic.aiTotalBytes + byId.get('admin-1').traffic.estimatedAiBytes,
        );

        expect(byId.get('member-1').traffic).toMatchObject({
            aiUpBytes: 4_000_000,
            aiDownBytes: 100_000,
            aiTotalBytes: 4_100_000,
            effectiveAiBytes: 4_100_000,
            totalBytes: 4_100_000,
            aiSource: 'measured',
            attachmentBytes: 0,
        });

        // Attachments NEVER inflate network traffic totalBytes!
        expect(byId.get('member-2').traffic).toMatchObject({
            aiTotalBytes: 0,
            effectiveAiBytes: 0,
            totalBytes: 0,
            aiSource: 'none',
            attachmentBytes: 170_000_000,
        });
        await app.close();
    });

    it('returns a strictly self-scoped 72h resource card for GET /v2/usage/me-resource-card with cache + force refresh', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (req: any) => { req.userId = 'member-self'; });
        usageAnalyticsRoutes(app as any);

        const now = Date.now();
        const sameHourTs = Math.floor(now / 3600_000) * 3600_000 + 1_000;
        recordSessionActivitySample({ accountId: 'member-self', sessionId: 's-run', thinking: true, now });
        recordSessionActivitySample({ accountId: 'member-self', sessionId: 's-idle', thinking: false, now });
        recordSessionMemorySample({ accountId: 'member-self', sessionId: 's-run', rssBytes: 256 * 1024 * 1024, now });
        recordAccountAiTraffic({ accountId: 'member-self', provider: 'claude', upBytes: 2_000_000, downBytes: 500_000, occurredAt: sameHourTs });
        recordAccountTraffic({ accountId: 'member-self', rxBytes: 100_000, txBytes: 50_000, countRequest: true, now: sameHourTs });

        // Foreign account telemetry must NEVER leak into member-self's card
        recordSessionActivitySample({ accountId: 'other-user', sessionId: 's-other', thinking: true, now });
        recordSessionMemorySample({ accountId: 'other-user', sessionId: 's-other', rssBytes: 900 * 1024 * 1024, now });
        recordAccountAiTraffic({ accountId: 'other-user', provider: 'openai', upBytes: 99_000_000, downBytes: 99_000_000, occurredAt: sameHourTs });

        mocks.fileAsset.findMany.mockResolvedValueOnce([{ size: 5_000_000 }]);
        mocks.session.groupBy.mockResolvedValueOnce([{ accountId: 'member-self', _count: { _all: 4 } }]);
        mocks.usageReport.findMany.mockResolvedValueOnce([
            {
                id: 'r-self-1',
                createdAt: new Date(sameHourTs),
                data: {
                    detail: {
                        key: 'u2:claude:self-1',
                        sessionId: 's-run',
                        machineId: 'm-1',
                        engine: 'claude',
                        model: 'claude-sonnet',
                        occurredAt: sameHourTs,
                        tokens: { input: 10_000, output: 2_000, cacheRead: 30_000, cacheWrite: 5_000 },
                    },
                },
            },
        ]);

        const res = await app.inject({ method: 'GET', url: '/v2/usage/me-resource-card' });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.windowHours).toBe(72);
        expect(body.tokens).toMatchObject({
            total: 47_000,
            input: 10_000,
            output: 2_000,
            cacheRead: 30_000,
            cacheWrite: 5_000,
            requests: 1,
        });
        expect(body.concurrency).toEqual({
            running: 1,
            residentSessions: 4,
            onlineSessions: 2,
        });
        expect(body.traffic).toMatchObject({
            aiBytes: 2_500_000,
            syncBytes: 150_000,
            totalBytes: 2_650_000,
            attachmentBytes: 5_000_000,
            aiSource: 'measured',
        });
        expect(body.memory).toEqual({
            liveBytes: 256 * 1024 * 1024,
            peakBytes: 256 * 1024 * 1024,
        });
        // Queries strictly filtered by request.userId
        expect(mocks.usageReport.findMany.mock.calls[0][0].where).toMatchObject({ accountId: 'member-self' });
        expect(mocks.fileAsset.findMany.mock.calls[0][0].where).toMatchObject({ accountId: 'member-self' });
        expect(mocks.session.groupBy.mock.calls[0][0].where).toMatchObject({ accountId: 'member-self', active: true });

        // Cached within 15s (does not hit DB again)
        const cachedRes = await app.inject({ method: 'GET', url: '/v2/usage/me-resource-card' });
        expect(cachedRes.statusCode).toBe(200);
        expect(mocks.usageReport.findMany).toHaveBeenCalledTimes(1);

        // force=1 bypasses cache
        mocks.fileAsset.findMany.mockResolvedValueOnce([]);
        mocks.session.groupBy.mockResolvedValueOnce([]);
        mocks.usageReport.findMany.mockResolvedValueOnce([]);
        const forcedRes = await app.inject({ method: 'GET', url: '/v2/usage/me-resource-card?force=1' });
        expect(forcedRes.statusCode).toBe(200);
        expect(mocks.usageReport.findMany).toHaveBeenCalledTimes(2);
        await app.close();
    });

    it('gates POST /v2/usage/query scope=team to active admin/co_admin and isolates collectedSince + returns sessionAccounts', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        let currentActorId = 'member-1';
        app.decorate('authenticate', async (req: any) => { req.userId = currentActorId; });
        usageAnalyticsRoutes(app as any);

        const start = record.occurredAt;
        const end = start + 86400_000;
        const rowTime = new Date(start + 1000);

        // Regular member is rejected with 403
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'member', enabled: true });
        const memberRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team' } });
        expect(memberRes.statusCode).toBe(403);
        expect(mocks.usageReport.findMany).not.toHaveBeenCalled();

        // Disabled admin is also rejected with 403
        currentActorId = 'disabled-admin';
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: false });
        const disabledRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team' } });
        expect(disabledRes.statusCode).toBe(403);

        // Active co_admin succeeds, omits accountId filter, receives member sessionAccounts while masking admin,
        // unknown-role, and metadata-confidential sessions (fail-closed)
        currentActorId = 'coadmin-1';
        const memberRecord: UsageRecord = { ...record, key: 'u2:agy:member', sessionId: 's-member', engine: 'agy', model: 'gemini-4-neon-high' };
        const confMetaRecord: UsageRecord = { ...record, key: 'u2:agy:conf', sessionId: 's-conf-meta', engine: 'agy', model: 'gemini-4-hydrogen' };
        const missingRoleRecord: UsageRecord = { ...record, key: 'u2:codex:ghost', sessionId: 's-ghost', engine: 'codex', model: 'gpt-6.3-astra' };
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'co_admin', enabled: true });
        mocks.usageReport.findMany.mockResolvedValueOnce([
            { id: 'r1', accountId: 'admin-1', createdAt: rowTime, data: { detail: record } },
            { id: 'r2', accountId: 'member-1', createdAt: rowTime, data: { detail: memberRecord } },
            { id: 'r3', accountId: 'member-2', createdAt: rowTime, data: { detail: confMetaRecord } },
            { id: 'r4', accountId: 'deleted-acct', createdAt: rowTime, data: { detail: missingRoleRecord } },
        ]);
        mocks.usageReport.findFirst.mockResolvedValueOnce({ createdAt: new Date(start - 86400_000) });
        mocks.account.findMany.mockResolvedValueOnce([
            { id: 'admin-1', role: 'admin' },
            { id: 'member-1', role: 'member' },
            { id: 'member-2', role: 'member' },
        ]);
        mocks.session.findMany.mockResolvedValueOnce([
            { id: 's1', accountId: 'admin-1', tag: 'regular', metadata: '{}', dataEncryptionKey: Buffer.from('k') },
            { id: 's-member', accountId: 'member-1', tag: 'regular', metadata: '{}', dataEncryptionKey: Buffer.from('k') },
            { id: 's-conf-meta', accountId: 'member-2', tag: 'regular-no-prefix', metadata: JSON.stringify({ confidential: { mode: 'executive' } }), dataEncryptionKey: Buffer.from('k') },
            { id: 's-ghost', accountId: 'deleted-acct', tag: 'regular', metadata: '{}', dataEncryptionKey: Buffer.from('k') },
        ]);

        const teamRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team' } });
        expect(teamRes.statusCode).toBe(200);
        const teamBody = teamRes.json();
        expect(teamBody.records).toHaveLength(4);
        expect(teamBody.records.map((r: any) => r.sessionId)).toEqual(['protected', 's-member', 'protected', 'protected']);
        expect(teamBody.sessionAccounts).toEqual({ 's-member': 'member-1' });
        expect(teamBody.collectedSince).toBe(start - 86400_000);
        expect(mocks.usageReport.findMany.mock.calls[0][0].where).not.toHaveProperty('accountId');

        // Formal executive also gets read-only team usage with strict default-deny masking
        // (hiding admin, missing session row, missing key, and empty metadata)
        currentActorId = 'exec-1';
        const missingRowRec: UsageRecord = { ...record, key: 'u2:agy:miss', sessionId: 's-missing-row', engine: 'agy', model: 'gemini-4-neon' };
        const missingKeyRec: UsageRecord = { ...record, key: 'u2:agy:nokey', sessionId: 's-no-key', engine: 'agy', model: 'gemini-4-neon' };
        const emptyMetaRec: UsageRecord = { ...record, key: 'u2:agy:empty', sessionId: 's-empty-meta', engine: 'agy', model: 'gemini-4-neon' };
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'executive', enabled: true });
        mocks.usageReport.findMany.mockResolvedValueOnce([
            { id: 'r1', accountId: 'admin-1', createdAt: rowTime, data: { detail: record } },
            { id: 'r2', accountId: 'member-1', createdAt: rowTime, data: { detail: memberRecord } },
            { id: 'r5', accountId: 'member-1', createdAt: rowTime, data: { detail: missingRowRec } },
            { id: 'r6', accountId: 'member-1', createdAt: rowTime, data: { detail: missingKeyRec } },
            { id: 'r7', accountId: 'member-1', createdAt: rowTime, data: { detail: emptyMetaRec } },
        ]);
        mocks.account.findMany.mockResolvedValueOnce([
            { id: 'admin-1', role: 'admin' },
            { id: 'member-1', role: 'member' },
        ]);
        mocks.session.findMany.mockResolvedValueOnce([
            { id: 's1', accountId: 'admin-1', tag: 'regular', metadata: '{}', dataEncryptionKey: Buffer.from('k') },
            { id: 's-member', accountId: 'member-1', tag: 'regular', metadata: '{}', dataEncryptionKey: Buffer.from('k') },
            { id: 's-no-key', accountId: 'member-1', tag: 'regular', metadata: '{}', dataEncryptionKey: null },
            { id: 's-empty-meta', accountId: 'member-1', tag: 'regular', metadata: '', dataEncryptionKey: Buffer.from('k') },
        ]);
        const execTeamRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team' } });
        expect(execTeamRes.statusCode).toBe(200);
        expect(execTeamRes.json().records.map((r: any) => r.sessionId)).toEqual(['protected', 's-member', 'protected', 'protected', 'protected']);
        expect(execTeamRes.json().sessionAccounts).toEqual({ 's-member': 'member-1' });

        // Full admin sees all unmasked sessionIds and attribution with zero restrictions
        currentActorId = 'admin-1';
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
        mocks.usageReport.findMany.mockResolvedValueOnce([
            { id: 'r1', accountId: 'admin-1', createdAt: rowTime, data: { detail: record } },
            { id: 'r2', accountId: 'member-1', createdAt: rowTime, data: { detail: memberRecord } },
        ]);
        const adminTeamRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team' } });
        expect(adminTeamRes.statusCode).toBe(200);
        expect(adminTeamRes.json().sessionAccounts).toEqual({ s1: 'admin-1', 's-member': 'member-1' });

        // Personal query for the same co_admin uses isolated collectedSince cache and strictly filters accountId
        currentActorId = 'coadmin-1';
        mocks.usageReport.findMany.mockResolvedValueOnce([]);
        mocks.usageReport.findFirst.mockResolvedValueOnce({ createdAt: new Date(start) });
        const mineRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'mine' } });
        expect(mineRes.statusCode).toBe(200);
        expect(mineRes.json().collectedSince).toBe(start);
        expect(mineRes.json().sessionAccounts).toBeUndefined();
        expect(mocks.usageReport.findMany.mock.calls[3][0].where).toMatchObject({ accountId: 'coadmin-1' });
        await app.close();
    });

    it('returns live concurrency, active/total sessions, and measured AI traffic from POST /v2/usage/overview-metrics with strict scope gating', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        let currentActorId = 'member-1';
        app.decorate('authenticate', async (req: any) => { req.userId = currentActorId; });
        usageAnalyticsRoutes(app as any);

        const now = Date.now();
        const sameHourTs = Math.floor(now / 3600_000) * 3600_000 + 2_000;
        const start = sameHourTs - 3600_000;
        const end = now + 1_000;

        recordSessionActivitySample({ accountId: 'admin-1', sessionId: 's-a1', thinking: true, now });
        recordSessionActivitySample({ accountId: 'member-1', sessionId: 's-m1', thinking: true, now });
        recordSessionActivitySample({ accountId: 'member-1', sessionId: 's-m2', thinking: false, now });
        recordSessionMemorySample({ accountId: 'admin-1', sessionId: 's-a1', rssBytes: 120_000_000, now });
        recordSessionMemorySample({ accountId: 'member-1', sessionId: 's-m1', rssBytes: 80_000_000, now });
        recordAccountAiTraffic({ accountId: 'admin-1', provider: 'antigravity', upBytes: 3_000_000, downBytes: 200_000, occurredAt: sameHourTs });
        recordAccountAiTraffic({ accountId: 'member-1', provider: 'antigravity', upBytes: 1_500_000, downBytes: 100_000, occurredAt: sameHourTs });

        // Regular member blocked from scope='team'
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'member', enabled: true });
        const denied = await app.inject({ method: 'POST', url: '/v2/usage/overview-metrics', payload: { start, end, scope: 'team' } });
        expect(denied.statusCode).toBe(403);

        // Regular member succeeds for scope='mine' (strictly isolated)
        mocks.session.count.mockResolvedValueOnce(12);
        mocks.session.groupBy.mockResolvedValueOnce([{ accountId: 'member-1', _count: { _all: 3 } }]);
        const mineRes = await app.inject({ method: 'POST', url: '/v2/usage/overview-metrics', payload: { start, end, scope: 'mine' } });
        expect(mineRes.statusCode).toBe(200);
        expect(mineRes.json()).toMatchObject({
            scope: 'mine',
            concurrency: { running: 1, activeSessions: 3, totalSessions: 12, onlineSessions: 2 },
            memory: { liveBytes: 80_000_000 },
            traffic: { aiUpBytes: 1_500_000, aiDownBytes: 100_000, aiTotalBytes: 1_600_000 },
        });
        expect(mocks.session.count.mock.calls[0][0].where).toEqual({ accountId: 'member-1' });

        // Admin succeeds for scope='team' (aggregates both accounts)
        currentActorId = 'admin-1';
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
        mocks.account.findMany.mockResolvedValueOnce([{ id: 'admin-1' }, { id: 'member-1' }]);
        mocks.session.count.mockResolvedValueOnce(48);
        mocks.session.groupBy.mockResolvedValueOnce([
            { accountId: 'admin-1', _count: { _all: 5 } },
            { accountId: 'member-1', _count: { _all: 3 } },
        ]);
        const teamRes = await app.inject({ method: 'POST', url: '/v2/usage/overview-metrics', payload: { start, end, scope: 'team' } });
        expect(teamRes.statusCode).toBe(200);
        expect(teamRes.json()).toMatchObject({
            scope: 'team',
            concurrency: { running: 2, activeSessions: 8, totalSessions: 48, onlineSessions: 3 },
            memory: { liveBytes: 200_000_000 },
            traffic: { aiUpBytes: 4_500_000, aiDownBytes: 300_000, aiTotalBytes: 4_800_000 },
        });
        expect(teamRes.json().traffic.measuredAiHours).toEqual([Math.floor(sameHourTs / 3600_000)]);

        // Team scope lifts running & activeSessions to cross-center fleet totals, while mine scope never reads fleet totals.
        mocks.loadFleetLiveConcurrency.mockResolvedValueOnce({ running: 5, activeSessions: 21 });
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
        mocks.account.findMany.mockResolvedValueOnce([{ id: 'admin-1' }, { id: 'member-1' }]);
        mocks.session.count.mockResolvedValueOnce(10);
        mocks.session.groupBy.mockResolvedValueOnce([{ accountId: 'admin-1', _count: { _all: 5 } }]);
        const syncedTeamRes = await app.inject({ method: 'POST', url: '/v2/usage/overview-metrics', payload: { start, end, scope: 'team' } });
        expect(syncedTeamRes.statusCode).toBe(200);
        expect(syncedTeamRes.json().concurrency).toMatchObject({ running: 5, activeSessions: 21, totalSessions: 21 });

        mocks.loadFleetLiveConcurrency.mockClear();
        currentActorId = 'member-1';
        mocks.session.count.mockResolvedValueOnce(12);
        mocks.session.groupBy.mockResolvedValueOnce([{ accountId: 'member-1', _count: { _all: 3 } }]);
        const isolatedMineRes = await app.inject({ method: 'POST', url: '/v2/usage/overview-metrics', payload: { start, end, scope: 'mine' } });
        expect(isolatedMineRes.statusCode).toBe(200);
        expect(mocks.loadFleetLiveConcurrency).not.toHaveBeenCalled();
        expect(isolatedMineRes.json().concurrency).toMatchObject({ running: 1, activeSessions: 3, totalSessions: 12 });
        await app.close();
    });

    it('serves admin-only live per-machine session breakdown and hourly/daily dispatch heatmap', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        let currentActorId = 'member-1';
        app.decorate('authenticate', async (req: any) => { req.userId = currentActorId; });
        usageAnalyticsRoutes(app as any);

        const hourMs = 3600_000;
        const start = Math.floor(Date.now() / hourMs) * hourMs - 3 * hourMs;
        const end = start + 24 * hourMs;

        // Regular member is rejected with 403
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'member', enabled: true });
        const forbiddenRes = await app.inject({ method: 'POST', url: '/v2/usage/machine-dispatch', payload: { start, end } });
        expect(forbiddenRes.statusCode).toBe(403);

        // Admin receives live machine sessions, concurrency caps, and hourly heatmap
        currentActorId = 'admin-1';
        const now = Date.now();
        recordSessionActivitySample({ accountId: 'u-1', sessionId: 'sess-shared', thinking: true, now });
        recordSessionMemorySample({ accountId: 'u-1', sessionId: 'sess-shared', rssBytes: 128_000_000, now });

        mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
        mocks.machine.findMany.mockResolvedValueOnce([
            {
                id: 'm-1',
                accountId: 'admin-1',
                metadata: JSON.stringify({
                    displayName: 'dev-win-01',
                    platform: 'win32',
                    concurrencyLimits: { machineTotal: 12, sharedAccount: 3, owner: 6 },
                }),
                dataEncryptionKey: new Uint8Array([1]),
                active: true,
                lastActiveAt: new Date(now - 5_000),
            },
            {
                id: 'm-2',
                accountId: 'admin-1',
                metadata: JSON.stringify({ host: 'dev-linux-02', platform: 'linux' }),
                dataEncryptionKey: new Uint8Array([2]),
                active: true,
                lastActiveAt: new Date(now - 10_000),
            },
        ]);
        mocks.session.findMany.mockResolvedValueOnce([
            {
                id: 'sess-shared',
                accountId: 'u-1',
                metadata: JSON.stringify({ flavor: 'claude', model: 'claude-sonnet-5-5', machineId: 'm-1', sharedDevice: true }),
                dataEncryptionKey: new Uint8Array([3]),
                active: true,
                createdAt: new Date(now - 600_000),
                lastActiveAt: new Date(now - 1_000),
            },
            {
                id: 'sess-owner',
                accountId: 'admin-1',
                metadata: JSON.stringify({ flavor: 'agy', model: 'gemini-4-neon', machineId: 'm-1' }),
                dataEncryptionKey: new Uint8Array([4]),
                active: true,
                createdAt: new Date(now - 300_000),
                lastActiveAt: new Date(now - 2_000),
            },
        ]);
        mocks.lmcDeviceRun.findMany.mockResolvedValueOnce([
            {
                sessionId: 'sess-shared',
                accountId: 'u-1',
                hostOwnerId: 'admin-1',
                machineId: 'm-1',
                engine: 'claude',
                state: 'active',
                createdAt: new Date(now - 600_000),
                updatedAt: new Date(now - 1_000),
            },
        ]);
        mocks.account.findMany.mockResolvedValueOnce([
            { id: 'admin-1', username: 'admin_owner', firstName: null, lastName: null, role: 'admin' },
            { id: 'u-1', username: 'member_alice', firstName: null, lastName: null, role: 'member' },
        ]);
        mocks.lmcResourcePolicy.findMany.mockResolvedValueOnce([
            { resourceId: 'm-1', grants: [{ accountId: 'u-1' }] },
        ]);
        mocks.listAdminNotes.mockReturnValueOnce({ 'u-1': '爱丽丝' });
        mocks.getMachineMode.mockImplementation((id: string) => (id === 'm-1' ? 'cluster' : 'pinned'));
        mocks.usageReport.findMany.mockResolvedValueOnce([
            {
                id: 'ur-1',
                createdAt: new Date(start + 3600_000 + 1000),
                data: {
                    detail: {
                        ...record,
                        sessionId: 'sess-shared',
                        machineId: 'm-1',
                        occurredAt: start + 3600_000 + 1000,
                        tokens: { input: 500, output: 200, cacheRead: 300, cacheWrite: 0 },
                    },
                },
            },
        ]);

        const okRes = await app.inject({
            method: 'POST',
            url: '/v2/usage/machine-dispatch',
            payload: { start, end, tzOffsetMinutes: -480 },
        });
        expect(okRes.statusCode).toBe(200);
        const body = okRes.json();
        expect(body.granularity).toBe('hour');
        expect(body.slotLabels).toHaveLength(24);
        expect(body.machines).toHaveLength(2);
        expect(body.machines[0]).toMatchObject({
            machineId: 'm-1',
            machineName: 'dev-win-01',
            online: true,
            deviceRole: 'shared',
            clusterMode: 'cluster',
            concurrency: {
                activeTotal: 2,
                activeOwner: 1,
                activeShared: 1,
                running: 1,
                maxMachineTotal: 12,
                maxSharedAccount: 3,
                maxOwner: 6,
            },
            totals: {
                sessions: 2,
                requests: 1,
                tokens: 1000,
            },
        });
        expect(body.machines[0].sessions[0]).toMatchObject({
            sessionId: 'sess-shared',
            username: 'member_alice',
            adminNote: '爱丽丝',
            engine: 'claude',
            model: 'claude-sonnet-5-5',
            thinking: true,
            shared: true,
            dispatchMode: 'cluster',
            liveMemoryBytes: 128_000_000,
        });
        expect(body.machines[0].sessions[1]).toMatchObject({
            sessionId: 'sess-owner',
            username: 'admin_owner',
            engine: 'agy',
            shared: false,
            dispatchMode: 'owner',
        });
        const nonEmptyCells = body.machines[0].heatmap.filter((c: any) => c.requests > 0);
        expect(nonEmptyCells).toHaveLength(1);
        expect(nonEmptyCells[0]).toMatchObject({ sessions: 1, requests: 1, tokens: 1000 });

        // Rejects invalid/overflow dates with 400 and allows co_admin with multi-day granularity (including 33-day unaligned span)
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'co_admin', enabled: true });
        const overflowRes = await app.inject({
            method: 'POST',
            url: '/v2/usage/machine-dispatch',
            payload: { start: 9e15, end: 9e15 + 3600_000 },
        });
        expect(overflowRes.statusCode).toBe(400);

        mocks.account.findUnique.mockResolvedValueOnce({ role: 'co_admin', enabled: true });
        mocks.machine.findMany.mockResolvedValueOnce([]);
        mocks.session.findMany.mockResolvedValueOnce([]);
        mocks.lmcDeviceRun.findMany.mockResolvedValueOnce([]);
        mocks.account.findMany.mockResolvedValueOnce([]);
        mocks.lmcResourcePolicy.findMany.mockResolvedValueOnce([]);
        mocks.listAdminNotes.mockReturnValueOnce({});
        mocks.usageReport.findMany.mockResolvedValueOnce([]);
        const dayStart = Date.UTC(2026, 10, 1, 12, 0, 0);
        const dayEnd = dayStart + 32 * 86400_000;
        const dayRes = await app.inject({
            method: 'POST',
            url: '/v2/usage/machine-dispatch',
            payload: { start: dayStart, end: dayEnd, tzOffsetMinutes: 0 },
        });
        expect(dayRes.statusCode).toBe(200);
        expect(dayRes.json().granularity).toBe('day');
        expect(dayRes.json().slotLabels).toHaveLength(33);
        await app.close();
    });
});

describe('department usage accounting (v2.10.50)', () => {
    const dept = (top: [string, string], leaf: [string, string] = top) => ({
        primaryDeptId: leaf[0], topDeptId: top[0], topDeptName: top[1], leafDeptId: leaf[0], leafDeptName: leaf[1],
        deptPath: top[0] === leaf[0] ? top[1] : `${top[1]} / ${leaf[1]}`, ancestorIds: top[0] === leaf[0] ? [top[0]] : [leaf[0], top[0]],
    });
    const ENG: [string, string] = ['100', 'Engineering'];
    const user = (accountId: string, tokens: number, department: ReturnType<typeof dept> | null, over: { requests?: number; aiBytes?: number; engine?: string } = {}): TeamUserUsageRow => ({
        accountId,
        username: accountId,
        department,
        role: 'member',
        enabled: true,
        totals: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: tokens, requests: over.requests ?? (tokens > 0 ? 2 : 0), sessions: tokens > 0 ? 1 : 0 },
        engines: tokens > 0 ? { [over.engine ?? 'claude']: { tokens, requests: over.requests ?? 2 } } : {},
        channels: {
            yulor_web: { tokens, requests: over.requests ?? (tokens > 0 ? 2 : 0) },
            dingtalk_dm: { tokens: 0, requests: 0 },
            dingtalk_group: { tokens: 0, requests: 0 },
        },
        models: tokens > 0 ? [{ model: 'model-a', engine: over.engine ?? 'claude', tokens, requests: over.requests ?? 2 }] : [],
        hourlyActivity: [],
        frequency: { requestsPerHour: 0, peakRequestsPerHour: 0, requestsLastHour: 0 },
        memory: { activeSessions: 0, liveMemoryBytes: 0, peakMemoryBytes: 0 },
        traffic: { effectiveAiBytes: over.aiBytes ?? tokens * 4 } as TeamUserUsageRow['traffic'],
    });
    const sumTotals = (rows: ReadonlyArray<{ totals: TeamUserUsageRow['totals'] }>) => rows.reduce((acc, row) => {
        for (const key of Object.keys(acc) as Array<keyof TeamUserUsageRow['totals']>) acc[key] += row.totals[key];
        return acc;
    }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, requests: 0, sessions: 0 });
    const tenths = (value: number) => Math.round(value * 10);

    it('splits shares by largest remainder so the parts always add up exactly', () => {
        expect(allocateShareTenths([1, 1, 1], 1000)).toEqual([334, 333, 333]);
        expect(allocateShareTenths([1, 2, 3, 0], 1000).reduce((a, b) => a + b, 0)).toBe(1000);
        expect(allocateShareTenths([0, 0], 1000)).toEqual([0, 0]);
        expect(allocateShareTenths([5], 0)).toEqual([0]);
        expect(allocateShareTenths([-3, 7], 1000)).toEqual([0, 1000]);
        for (const weights of [[1, 1, 1, 1, 1, 1, 1], [9973, 13, 7, 3], [1, 999_999_999], [123, 456, 789, 1011, 1213]]) {
            const parts = allocateShareTenths(weights, 1000);
            expect(parts.reduce((a, b) => a + b, 0), String(weights)).toBe(1000);
            expect(parts.every((part) => Number.isInteger(part) && part >= 0)).toBe(true);
        }
    });

    it('counts only humans in department, leaf and compute-pool headcounts while retaining all traffic and tokens', () => {
        const users = [user('human', 10, dept(ENG)), { ...user('svc', 20, dept(ENG)), identityKind: 'specialist' as const }];
        const top = buildTeamDepartmentUsage(users)[0];
        const pool = buildTeamComputePoolUsage(users, undefined, [], {})[0];
        for (const bucket of [top, top.subDepartments[0], pool]) {
            expect(bucket).toMatchObject({ memberCount: 1, activeMemberCount: 1, accountIds: ['human'],
                totals: { totalTokens: 30 }, aiTrafficBytes: 120 });
        }
    });

    it('rolls every account up into exactly one top-level and one leaf row, with an unassigned bucket', () => {
        const users = [
            user('eng-direct', 100, dept(ENG)),
            user('platform-1', 200, dept(ENG, ['110', 'Platform']), { engine: 'codex' }),
            user('platform-2', 33, dept(ENG, ['110', 'Platform'])),
            user('runtime-idle', 0, dept(ENG, ['111', 'Runtime'])),
            user('design-1', 333, dept(['200', 'Design'])),
            user('nobody-1', 334, null),
            user('nobody-idle', 0, null),
        ];
        const rows = buildTeamDepartmentUsage(users);
        // Assigned departments by usage, the unassigned bucket always last.
        expect(rows.map((row) => [row.deptId, row.name, row.isUnassigned ?? false])).toEqual([
            ['100', 'Engineering', false], ['200', 'Design', false], [UNASSIGNED_DEPARTMENT_ID, '未分配部门', true],
        ]);
        const [eng, design, unassigned] = rows;
        expect(eng).toMatchObject({ memberCount: 4, activeMemberCount: 3, aiTrafficBytes: 333 * 4, accountIds: ['eng-direct', 'platform-1', 'platform-2', 'runtime-idle'] });
        expect(eng.totals).toMatchObject({ totalTokens: 333, requests: 6, sessions: 3 });
        expect(eng.engines).toEqual({ claude: { tokens: 133, requests: 4 }, codex: { tokens: 200, requests: 2 } });
        expect(eng.models).toEqual([{ model: 'model-a', engine: 'codex', tokens: 200, requests: 2 }, { model: 'model-a', engine: 'claude', tokens: 133, requests: 4 }]);
        expect(eng.subDepartments.map((sub) => [sub.deptId, sub.name, sub.deptPath, sub.memberCount, sub.activeMemberCount, sub.totals.totalTokens, sub.accountIds])).toEqual([
            ['110', 'Platform', 'Engineering / Platform', 2, 2, 233, ['platform-1', 'platform-2']],
            // Members sitting directly in the top-level department get a sub-row of their own.
            ['100', 'Engineering', 'Engineering', 1, 1, 100, ['eng-direct']],
            ['111', 'Runtime', 'Engineering / Runtime', 1, 0, 0, ['runtime-idle']],
        ]);
        expect(design).toMatchObject({ memberCount: 1, activeMemberCount: 1 });
        expect(unassigned).toMatchObject({ memberCount: 2, activeMemberCount: 1, subDepartments: [], accountIds: ['nobody-1', 'nobody-idle'] });

        // Zero double counting: department totals, members and traffic add up to the team's.
        expect(sumTotals(rows)).toEqual(sumTotals(users));
        expect(rows.reduce((acc, row) => acc + row.memberCount, 0)).toBe(users.length);
        expect(rows.flatMap((row) => row.accountIds).sort()).toEqual(users.map((u) => u.accountId).sort());
        expect(rows.reduce((acc, row) => acc + row.aiTrafficBytes, 0)).toBe(users.reduce((acc, u) => acc + u.traffic.effectiveAiBytes, 0));
        for (const row of rows.filter((r) => !r.isUnassigned)) {
            expect(sumTotals(row.subDepartments), row.name).toEqual(row.totals);
            expect(row.subDepartments.flatMap((sub) => sub.accountIds).sort(), row.name).toEqual([...row.accountIds].sort());
        }
        // Shares: exactly 100.0 across departments (333 / 333 / 334 tokens), each with one decimal,
        // and each department's sub-rows add up to that department's share.
        expect(rows.map((row) => row.sharePct)).toEqual([33.3, 33.3, 33.4]);
        expect(rows.reduce((acc, row) => acc + tenths(row.sharePct), 0)).toBe(1000);
        expect(eng.subDepartments.reduce((acc, sub) => acc + tenths(sub.sharePct), 0)).toBe(tenths(eng.sharePct));
        expect(design.subDepartments.map((sub) => sub.sharePct)).toEqual([33.3]);
    });

    it('keeps shares at exactly 100.0 for awkward splits and at zero for an idle team', () => {
        for (const weights of [[1, 1, 1], [7, 11, 13, 17, 19, 23], [1, 2, 3, 4, 5, 6, 7, 8, 9]]) {
            const users = weights.map((tokens, index) => user(`u-${index}`, tokens, index === 0 ? null : dept([`${100 + index}`, `Dept ${index}`])));
            const rows = buildTeamDepartmentUsage(users);
            expect(rows.reduce((acc, row) => acc + tenths(row.sharePct), 0), String(weights)).toBe(1000);
            expect(rows.every((row) => tenths(row.sharePct) / 10 === row.sharePct && row.sharePct >= 0 && row.sharePct <= 100)).toBe(true);
        }
        const idle = buildTeamDepartmentUsage([user('a', 0, dept(ENG)), user('b', 0, null)]);
        expect(idle.map((row) => [row.deptId, row.sharePct, row.activeMemberCount])).toEqual([['100', 0, 0], [UNASSIGNED_DEPARTMENT_ID, 0, 0]]);
        expect(buildTeamDepartmentUsage([])).toEqual([]);
    });

    it('uses the untruncated per-account model usage when it is given', () => {
        const users = [user('a', 100, dept(ENG)), user('b', 50, dept(ENG))];
        const full = new Map([
            ['a', [{ model: 'big', engine: 'claude', tokens: 90, requests: 1 }, { model: 'small', engine: 'claude', tokens: 10, requests: 1 }]],
            ['b', [{ model: 'small', engine: 'claude', tokens: 50, requests: 2 }]],
        ]);
        expect(buildTeamDepartmentUsage(users, full)[0].models).toEqual([
            { model: 'big', engine: 'claude', tokens: 90, requests: 1 },
            { model: 'small', engine: 'claude', tokens: 60, requests: 3 },
        ]);
    });

    it('returns each member\'s department and the rollup from the team breakdown route', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (req: any) => { req.userId = 'admin-1'; });
        usageAnalyticsRoutes(app as any);
        const start = record.occurredAt - 3600_000;
        const end = start + 86400_000;
        const report = (id: string, accountId: string, input: number) => ({
            id, accountId, sessionId: `s-${accountId}`, createdAt: new Date(record.occurredAt),
            data: { detail: { ...record, key: id, tokens: { input, output: 0, cacheRead: 0, cacheWrite: 0 } } },
        });
        const prime = () => {
            mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
            mocks.account.findMany.mockResolvedValueOnce([
                { id: 'u-eng', username: 'eng_user', role: 'member', enabled: true },
                { id: 'u-design', username: 'design_user', role: 'member', enabled: true },
                { id: 'u-none', username: 'unbound_user', role: 'member', enabled: true },
            ]);
            mocks.usageReport.findMany.mockResolvedValueOnce([report('r1', 'u-eng', 600), report('r2', 'u-design', 300), report('r3', 'u-none', 100)]);
            mocks.fileAsset.findMany.mockResolvedValueOnce([]);
            mocks.session.groupBy.mockResolvedValueOnce([]);
            mocks.listAdminNotes.mockReturnValueOnce({});
        };
        prime();
        mocks.resolveAccountDepartments.mockResolvedValueOnce(new Map<string, TeamUserUsageRow['department']>([
            ['u-eng', dept(ENG, ['110', 'Platform'])],
            ['u-design', { ...dept(['200', 'Design']), overridden: true }],
            ['u-none', null],
        ]));
        const res = await app.inject({ method: 'POST', url: '/v2/usage/team-breakdown', payload: { start, end } });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(mocks.resolveAccountDepartments).toHaveBeenCalledWith(['u-eng', 'u-design', 'u-none']);
        expect(body.users.map((u: any) => [u.accountId, u.department?.deptPath ?? null, u.department?.overridden ?? false])).toEqual([
            ['u-eng', 'Engineering / Platform', false], ['u-design', 'Design', true], ['u-none', null, false],
        ]);
        expect(body.departments.map((d: any) => [d.deptId, d.name, d.totals.totalTokens, d.sharePct, d.accountIds])).toEqual([
            ['100', 'Engineering', 600, 60, ['u-eng']],
            ['200', 'Design', 300, 30, ['u-design']],
            [UNASSIGNED_DEPARTMENT_ID, '未分配部门', 100, 10, ['u-none']],
        ]);
        expect(body.departments[0].subDepartments).toEqual([expect.objectContaining({ deptId: '110', name: 'Platform', deptPath: 'Engineering / Platform', sharePct: 60, accountIds: ['u-eng'] })]);
        expect(body.departments.reduce((acc: number, d: any) => acc + d.totals.totalTokens, 0)).toBe(body.users.reduce((acc: number, u: any) => acc + u.totals.totalTokens, 0));

        // The organisation structure being unreadable never breaks usage: everyone is unassigned.
        prime();
        mocks.resolveAccountDepartments.mockRejectedValueOnce(new Error('database unavailable'));
        const degraded = (await app.inject({ method: 'POST', url: '/v2/usage/team-breakdown', payload: { start, end } })).json();
        expect(degraded.users.every((u: any) => u.department === null)).toBe(true);
        expect(degraded.departments.map((d: any) => [d.deptId, d.memberCount, d.sharePct])).toEqual([[UNASSIGNED_DEPARTMENT_ID, 3, 100]]);
        await app.close();
    });
});

describe('per-speaker attribution of shared robot sessions (v2.10.50)', () => {
    const ENG_PLATFORM = { primaryDeptId: '110', topDeptId: '100', topDeptName: 'Engineering', leafDeptId: '110', leafDeptName: 'Platform', deptPath: 'Engineering / Platform', ancestorIds: ['110', '100'] };
    const DESIGN = { primaryDeptId: '200', topDeptId: '200', topDeptName: 'Design', leafDeptId: '200', leafDeptName: 'Design', deptPath: 'Design', ancestorIds: ['200'] };
    const tenths = (value: number) => Math.round(value * 10);
    beforeEach(() => clearBotTurnAttributionForTest());

    it('tracks the running turn, keeps it for the 30 s grace period and is superseded by the next turn', () => {
        const t0 = 1_000_000;
        expect(getActiveBotTurnAttribution('s1', t0)).toBeNull();
        setActiveBotTurnAttribution('s1', { speakerAccountId: 'u-1', speakerStaffId: 'staff-1', speakerName: 'Alice', department: ENG_PLATFORM });
        expect(getActiveBotTurnAttribution('s1', t0 + 10 * 60_000)?.speakerAccountId).toBe('u-1'); // a long turn stays attributed
        expect(getActiveBotTurnAttribution('other', t0)).toBeNull();
        markBotTurnAttributionEnded('s1', t0);
        markBotTurnAttributionEnded('s1', t0 + 20_000); // ending twice never extends the window
        expect(getActiveBotTurnAttribution('s1', t0 + BOT_TURN_ATTRIBUTION_GRACE_MS)?.speakerStaffId).toBe('staff-1');
        // The next speaker takes over at once, even inside the previous turn's grace period.
        setActiveBotTurnAttribution('s1', { speakerAccountId: null, speakerStaffId: 'staff-2', speakerName: null, department: null });
        expect(getActiveBotTurnAttribution('s1', t0 + 1_000)).toEqual({ speakerAccountId: null, speakerStaffId: 'staff-2', speakerName: null, department: null });
        markBotTurnAttributionEnded('s1', t0 + 2_000);
        expect(getActiveBotTurnAttribution('s1', t0 + 2_000 + BOT_TURN_ATTRIBUTION_GRACE_MS + 1)).toBeNull();
        expect(getActiveBotTurnAttribution('s1', t0)).toBeNull(); // gone for good once expired
    });

    it('accepts only well-formed attributions', () => {
        expect(sanitizeUsageAttribution(null)).toBeNull();
        expect(sanitizeUsageAttribution({ speakerAccountId: 'u-1' })).toBeNull(); // no speaker
        expect(sanitizeUsageAttribution({ speakerStaffId: 'staff-1', speakerAccountId: null, speakerName: null, department: null })).toEqual({ speakerStaffId: 'staff-1', department: null });
        expect(sanitizeUsageAttribution({ speakerStaffId: 'staff-1', speakerAccountId: '../x', speakerName: 'a\nb', department: { topDeptId: '100' }, extra: 1 })).toEqual({ speakerStaffId: 'staff-1', department: null });
        expect(sanitizeUsageAttribution({ speakerStaffId: 'staff-1', speakerAccountId: 'u-1', speakerName: 'Alice', department: { ...ENG_PLATFORM, ancestorIds: ['110', 5, '100'], junk: true } }))
            .toEqual({ speakerAccountId: 'u-1', speakerStaffId: 'staff-1', speakerName: 'Alice', department: ENG_PLATFORM });
    });

    it('stores the speaker of the running turn on usage-report-v2, and nothing outside a turn', async () => {
        let handler: any;
        const reply = vi.fn();
        usageAnalyticsHandler('host-admin', { connectionType: 'session-scoped', sessionId: 's1', socket: { on: (_: string, fn: any) => { handler = fn; } } } as any);
        const send = async (key: string, output: number, previous: unknown = null) => {
            mocks.usageReport.findUnique.mockResolvedValueOnce(previous);
            await handler({ ...record, key, tokens: { ...record.tokens, output } }, reply);
            expect(reply).toHaveBeenLastCalledWith({ success: true });
        };
        // No turn running: an ordinary report.
        await send('u2:claude:plain', 20);
        expect('attribution' in mocks.usageReport.create.mock.calls[0][0].data.data).toBe(false);

        // A bound speaker's turn.
        setActiveBotTurnAttribution('s1', { speakerAccountId: 'u-eng', speakerStaffId: 'staff-1', speakerName: 'Alice', department: ENG_PLATFORM });
        await send('u2:claude:bound', 20);
        expect(mocks.usageReport.create.mock.calls[1][0].data).toMatchObject({ accountId: 'host-admin', sessionId: 's1' });
        expect(mocks.usageReport.create.mock.calls[1][0].data.data.attribution).toEqual({ speakerAccountId: 'u-eng', speakerStaffId: 'staff-1', speakerName: 'Alice', department: ENG_PLATFORM });

        // An unbound employee's turn: no account id at all; a packet right after the turn still counts.
        setActiveBotTurnAttribution('s1', { speakerAccountId: null, speakerStaffId: 'staff-guest', speakerName: 'Bob', department: DESIGN });
        markBotTurnAttributionEnded('s1');
        await send('u2:claude:guest', 20);
        const guest = mocks.usageReport.create.mock.calls[2][0].data.data;
        expect(guest.attribution).toEqual({ speakerStaffId: 'staff-guest', speakerName: 'Bob', department: DESIGN });
        // A later fragment of that same report keeps its first speaker, even though someone else is speaking now.
        setActiveBotTurnAttribution('s1', { speakerAccountId: 'u-other', speakerStaffId: 'staff-3', speakerName: null, department: null });
        await send('u2:claude:guest', 90, { id: 'row-guest', data: guest });
        expect(mocks.usageReport.update.mock.calls[0][0].data.data.attribution).toEqual({ speakerStaffId: 'staff-guest', speakerName: 'Bob', department: DESIGN });
        // Another session is never affected.
        expect(getActiveBotTurnAttribution('s2')).toBeNull();
    });

    it('charges group usage to the speaker or the speaker\'s department, never to the hosting admin', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (req: any) => { req.userId = 'host-admin'; });
        usageAnalyticsRoutes(app as any);
        const start = record.occurredAt - 3600_000;
        const end = start + 86400_000;
        const report = (id: string, input: number, attribution?: unknown) => ({
            id, accountId: 'host-admin', sessionId: 's-group', createdAt: new Date(record.occurredAt),
            data: { detail: { ...record, key: id, sessionId: 's-group', tokens: { input, output: 0, cacheRead: 0, cacheWrite: 0 } }, ...(attribution ? { attribution } : {}) },
        });
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
        mocks.account.findMany.mockResolvedValueOnce([
            { id: 'host-admin', username: 'root_admin', role: 'admin', enabled: true },
            { id: 'u-eng', username: 'alice', role: 'member', enabled: true },
            { id: 'u-idle', username: 'bob', role: 'member', enabled: true },
        ]);
        mocks.usageReport.findMany.mockResolvedValueOnce([
            report('own', 100), // the admin's own work
            report('bound', 400, { speakerAccountId: 'u-eng', speakerStaffId: 'staff-1', speakerName: 'Alice', department: ENG_PLATFORM }),
            report('guest-design', 300, { speakerStaffId: 'staff-guest', speakerName: 'Carol', department: DESIGN }),
            report('guest-eng', 150, { speakerStaffId: 'staff-guest-2', department: ENG_PLATFORM }),
            report('guest-nodept', 30, { speakerStaffId: 'staff-guest-3', department: null }),
            report('former', 20, { speakerAccountId: 'u-deleted', speakerStaffId: 'staff-4', department: DESIGN }), // account no longer in the team
        ]);
        mocks.fileAsset.findMany.mockResolvedValueOnce([]);
        mocks.session.groupBy.mockResolvedValueOnce([]);
        mocks.listAdminNotes.mockReturnValueOnce({});
        mocks.resolveAccountDepartments.mockResolvedValueOnce(new Map<string, TeamUserUsageRow['department']>([
            ['host-admin', null], ['u-eng', ENG_PLATFORM], ['u-idle', DESIGN],
        ]));
        const body = (await app.inject({ method: 'POST', url: '/v2/usage/team-breakdown', payload: { start, end } })).json();
        const users = Object.fromEntries(body.users.map((u: any) => [u.accountId, u]));
        // The host keeps only its own 100 tokens; the bound speaker gets theirs, with engines, models and hours.
        expect(users['host-admin'].totals).toMatchObject({ totalTokens: 100, requests: 1 });
        expect(users['u-eng'].totals).toMatchObject({ totalTokens: 400, requests: 1, sessions: 1 });
        expect(users['u-eng'].engines).toEqual({ claude: { tokens: 400, requests: 1 } });
        expect(users['u-eng'].models).toEqual([{ model: 'claude', engine: 'claude', tokens: 400, requests: 1 }]);
        expect(users['u-eng'].hourlyActivity.reduce((acc: number, h: any) => acc + h.tokens, 0)).toBe(400);
        expect(users['u-eng'].traffic.estimatedAiBytes).toBeGreaterThan(0);
        expect(users['u-idle'].totals.totalTokens).toBe(0);
        expect(body.users.reduce((acc: number, u: any) => acc + u.totals.totalTokens, 0)).toBe(500);

        const depts = Object.fromEntries(body.departments.map((d: any) => [d.deptId, d]));
        // Engineering: the bound speaker (400) + an unbound colleague of the same department (150).
        expect(depts['100']).toMatchObject({ memberCount: 1, activeMemberCount: 1, accountIds: ['u-eng'], guestTotals: expect.objectContaining({ totalTokens: 150, requests: 1 }) });
        expect(depts['100'].totals).toMatchObject({ totalTokens: 550, requests: 2 });
        expect(depts['100'].subDepartments).toEqual([expect.objectContaining({ deptId: '110', deptPath: 'Engineering / Platform', memberCount: 1, accountIds: ['u-eng'], totals: expect.objectContaining({ totalTokens: 550 }) })]);
        // Design: only guests (300 unbound + 20 from an account that left the team); its one member used nothing.
        expect(depts['200']).toMatchObject({ memberCount: 1, activeMemberCount: 0, accountIds: ['u-idle'], guestTotals: expect.objectContaining({ totalTokens: 320, requests: 2 }) });
        expect(depts['200'].totals.totalTokens).toBe(320);
        expect(depts['200'].engines).toEqual({ claude: { tokens: 320, requests: 2 } });
        expect(depts['200'].aiTrafficBytes).toBeGreaterThan(0);
        // Unassigned: the department-less admin's own 100 + a guest without a department (30).
        expect(depts[UNASSIGNED_DEPARTMENT_ID]).toMatchObject({ isUnassigned: true, accountIds: ['host-admin'], guestTotals: expect.objectContaining({ totalTokens: 30 }) });
        expect(depts[UNASSIGNED_DEPARTMENT_ID].totals.totalTokens).toBe(130);

        // Every token of every report is in exactly one department, and the shares add up to exactly 100.0.
        expect(body.departments.reduce((acc: number, d: any) => acc + d.totals.totalTokens, 0)).toBe(1000);
        expect(body.departments.map((d: any) => [d.deptId, d.sharePct])).toEqual([['100', 55], ['200', 32], [UNASSIGNED_DEPARTMENT_ID, 13]]);
        expect(body.departments.reduce((acc: number, d: any) => acc + tenths(d.sharePct), 0)).toBe(1000);
        for (const d of body.departments.filter((row: any) => !row.isUnassigned)) {
            expect(d.subDepartments.reduce((acc: number, sub: any) => acc + tenths(sub.sharePct), 0)).toBe(tenths(d.sharePct));
            expect(d.subDepartments.reduce((acc: number, sub: any) => acc + sub.totals.totalTokens, 0)).toBe(d.totals.totalTokens);
        }
        await app.close();
    });

    it('rolls guests into departments that have no member at all, keeping 100.0', () => {
        const rows = buildTeamDepartmentUsage([], undefined, [
            { department: DESIGN, totals: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 1, requests: 1, sessions: 1 }, engines: { agy: { tokens: 1, requests: 1 } }, models: [{ model: 'm', engine: 'agy', tokens: 1, requests: 1 }], aiTrafficBytes: 4 },
            { department: ENG_PLATFORM, totals: { input: 2, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 2, requests: 1, sessions: 1 }, engines: { agy: { tokens: 2, requests: 1 } }, models: [], aiTrafficBytes: 8 },
            { department: null, totals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, requests: 0, sessions: 0 }, engines: {}, models: [], aiTrafficBytes: 0 },
        ]);
        expect(rows.map((row) => [row.deptId, row.memberCount, row.totals.totalTokens, row.sharePct, row.guestTotals?.totalTokens])).toEqual([
            ['100', 0, 2, 66.7, 2], ['200', 0, 1, 33.3, 1], [UNASSIGNED_DEPARTMENT_ID, 0, 0, 0, 0],
        ]);
        expect(rows[0].subDepartments).toEqual([expect.objectContaining({ deptId: '110', memberCount: 0, accountIds: [], sharePct: 66.7 })]);
        expect(rows.reduce((acc, row) => acc + tenths(row.sharePct), 0)).toBe(1000);
    });
});

describe('server-authoritative usage channel (v2.10.54)', () => {
    const DESIGN = { primaryDeptId: '200', topDeptId: '200', topDeptName: 'Design', leafDeptId: '200', leafDeptName: 'Design', deptPath: 'Design', ancestorIds: ['200'] };
    beforeEach(() => clearBotTurnAttributionForTest());
    const connect = (runtimeScope?: unknown) => {
        let handler: any;
        usageAnalyticsHandler('host', { connectionType: 'session-scoped', sessionId: 's1', socket: { data: runtimeScope ? { runtimeScope } : {}, on: (_: string, fn: any) => { handler = fn; } } } as any);
        return async (body: unknown, previous: unknown = null) => {
            const reply = vi.fn();
            mocks.usageReport.findUnique.mockResolvedValueOnce(previous);
            await handler(body, reply);
            expect(reply).toHaveBeenLastCalledWith({ success: true });
        };
    };
    const lastCreated = () => mocks.usageReport.create.mock.calls.at(-1)![0].data.data;

    it('tracks the robot channel per session with a 30 s grace period, a web clear, and a bounded map', () => {
        const t0 = 1_000_000;
        expect(getActiveBotTurnChannel('s1', t0)).toBeNull();
        setActiveBotTurnChannel('s1', 'dingtalk_dm');
        expect(getActiveBotTurnChannel('s1', t0 + 10 * 60_000)).toBe('dingtalk_dm'); // a long turn stays tracked
        expect(getActiveBotTurnChannel('other', t0)).toBeNull();
        markBotTurnChannelEnded('s1', t0);
        markBotTurnChannelEnded('s1', t0 + 20_000); // ending twice never extends the window
        expect(getActiveBotTurnChannel('s1', t0 + BOT_TURN_ATTRIBUTION_GRACE_MS)).toBe('dingtalk_dm');
        expect(getActiveBotTurnChannel('s1', t0 + BOT_TURN_ATTRIBUTION_GRACE_MS + 1)).toBeNull();
        expect(getActiveBotTurnChannel('s1', t0)).toBeNull(); // gone for good once expired
        // A new turn supersedes; a web message clears it at once, even mid-turn.
        setActiveBotTurnChannel('s1', 'dingtalk_dm');
        setActiveBotTurnChannel('s1', 'dingtalk_group');
        expect(getActiveBotTurnChannel('s1')).toBe('dingtalk_group');
        clearActiveBotTurnChannel('s1');
        expect(getActiveBotTurnChannel('s1')).toBeNull();
        clearActiveBotTurnChannel('never-tracked'); // harmless
        // Bounded: the oldest session is evicted first.
        for (let i = 0; i <= 2_000; i += 1) setActiveBotTurnChannel(`cap-${i}`, 'dingtalk_dm');
        expect(getActiveBotTurnChannel('cap-0')).toBeNull();
        expect(getActiveBotTurnChannel('cap-1')).toBe('dingtalk_dm');
        expect(getActiveBotTurnChannel('cap-2000')).toBe('dingtalk_dm');
        // The test reset clears channels together with speakers.
        setActiveBotTurnAttribution('cap-1', { speakerAccountId: null, speakerStaffId: 'staff-1', speakerName: null, department: null });
        clearBotTurnAttributionForTest();
        expect(getActiveBotTurnChannel('cap-1')).toBeNull();
        expect(getActiveBotTurnAttribution('cap-1')).toBeNull();
    });

    it('ignores a client-supplied channel and stores the server-resolved one', async () => {
        const send = connect();
        await send({ ...record, key: 'u2:claude:spoof', channel: 'dingtalk_group' });
        expect(lastCreated().channel).toBe('yulor_web');
        expect('channel' in lastCreated().detail).toBe(false);
        expect('attribution' in lastCreated()).toBe(false);
    });

    it('resolves the channel from the running robot turn, its grace period, and a web clear', async () => {
        const send = connect();
        setActiveBotTurnChannel('s1', 'dingtalk_dm');
        await send({ ...record, key: 'u2:claude:dm', channel: 'yulor_web' });
        expect(lastCreated().channel).toBe('dingtalk_dm');
        markBotTurnChannelEnded('s1');
        await send({ ...record, key: 'u2:claude:dm-late' });
        expect(lastCreated().channel).toBe('dingtalk_dm'); // inside the grace period
        // The same DM session is used from the web: the web message clears the channel.
        clearActiveBotTurnChannel('s1');
        await send({ ...record, key: 'u2:claude:web' });
        expect(lastCreated().channel).toBe('yulor_web');
        // Group turn without a speaker (personal robot in a group) is still a group turn.
        setActiveBotTurnChannel('s1', 'dingtalk_group');
        await send({ ...record, key: 'u2:claude:group' });
        expect(lastCreated().channel).toBe('dingtalk_group');
        // Another session is never affected.
        expect(getActiveBotTurnChannel('s2')).toBeNull();
    });

    it('falls back to the speaker attribution, then the group credential, else the web', async () => {
        setActiveBotTurnAttribution('s1', { speakerAccountId: null, speakerStaffId: 'staff-guest', speakerName: null, department: DESIGN });
        await connect()({ ...record, key: 'u2:claude:attributed' });
        expect(lastCreated()).toMatchObject({ channel: 'dingtalk_group', attribution: { speakerStaffId: 'staff-guest' } });
        clearBotTurnAttributionForTest();
        await connect({ sessionId: 's1', machineId: 'm1', botMode: 'group' })({ ...record, key: 'u2:claude:group-token' });
        expect(lastCreated().channel).toBe('dingtalk_group');
        await connect({ sessionId: 's1', machineId: 'm1', botMode: 'dm' })({ ...record, key: 'u2:claude:dm-token' });
        expect(lastCreated().channel).toBe('yulor_web');
        await connect({ sessionId: 's1', machineId: 'm1' })({ ...record, key: 'u2:claude:plain-token' });
        expect(lastCreated().channel).toBe('yulor_web');
    });

    it('keeps the first channel of a report on later fragments', async () => {
        const send = connect();
        const previous = { id: 'row-1', data: { detail: record, tokens: { total: 100 }, cost: { total: 0 }, channel: 'dingtalk_dm' } };
        setActiveBotTurnChannel('s1', 'dingtalk_group');
        await send({ ...record, tokens: { ...record.tokens, output: 99 }, channel: 'yulor_web' }, previous);
        const updated = mocks.usageReport.update.mock.calls[0][0].data.data;
        expect(updated.channel).toBe('dingtalk_dm');
        expect(updated.detail.tokens.output).toBe(99);
        expect('channel' in updated.detail).toBe(false);
        // A stored value that is not a channel is never trusted: resolved afresh.
        await send({ ...record, tokens: { ...record.tokens, output: 120 } }, { ...previous, data: { ...previous.data, channel: 'bogus' } });
        expect(mocks.usageReport.update.mock.calls[1][0].data.data.channel).toBe('dingtalk_group');
    });

    it('resolves stored channels for older reports', () => {
        expect(resolveStoredUsageChannel({ channel: 'dingtalk_dm' })).toBe('dingtalk_dm');
        expect(resolveStoredUsageChannel({ channel: 'dingtalk_dm', attribution: { speakerStaffId: 'x' } })).toBe('dingtalk_dm');
        expect(resolveStoredUsageChannel({ attribution: { speakerStaffId: 'x' } })).toBe('dingtalk_group');
        expect(resolveStoredUsageChannel({ channel: 'bogus' })).toBe('yulor_web');
        expect(resolveStoredUsageChannel({})).toBe('yulor_web');
        expect(resolveStoredUsageChannel(null)).toBe('yulor_web');
    });

    it('returns the resolved channel on every /v2/usage/query record', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (req: any) => { req.userId = 'owner'; });
        usageAnalyticsRoutes(app as any);
        const start = record.occurredAt, end = start + 86400_000;
        const rowTime = new Date(start + 1000);
        mocks.usageReport.findMany.mockResolvedValueOnce([
            { id: 'a', createdAt: rowTime, data: { detail: { ...record, key: 'u2:a' }, channel: 'dingtalk_dm' } },
            { id: 'b', createdAt: rowTime, data: { detail: { ...record, key: 'u2:b' }, attribution: { speakerStaffId: 'staff-1' } } },
            { id: 'c', createdAt: rowTime, data: { detail: { ...record, key: 'u2:c' } } },
            { id: 'd', createdAt: rowTime, data: { detail: { ...record, key: 'u2:d', channel: 'dingtalk_group' } } }, // detail never decides
        ]);
        mocks.usageReport.findFirst.mockResolvedValueOnce(null);
        const res = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end } });
        expect(res.statusCode).toBe(200);
        expect(res.json().records.map((r: any) => [r.key, r.channel])).toEqual([
            ['u2:a', 'dingtalk_dm'], ['u2:b', 'dingtalk_group'], ['u2:c', 'yulor_web'], ['u2:d', 'yulor_web'],
        ]);
        for (const r of res.json().records) expect(UsageRecordSchema.safeParse(r).success).toBe(true);
        await app.close();
    });

    it('breaks team usage down by channel on member and department rows, guests included', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (req: any) => { req.userId = 'host'; });
        usageAnalyticsRoutes(app as any);
        const start = record.occurredAt - 3600_000;
        const end = start + 86400_000;
        const report = (id: string, input: number, extra: Record<string, unknown> = {}) => ({
            id, accountId: 'host', sessionId: 's1', createdAt: new Date(record.occurredAt),
            data: { detail: { ...record, key: id, tokens: { input, output: 0, cacheRead: 0, cacheWrite: 0 } }, ...extra },
        });
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
        mocks.account.findMany.mockResolvedValueOnce([
            { id: 'host', username: 'host', role: 'admin', enabled: true },
            { id: 'u-member', username: 'member', role: 'member', enabled: true },
        ]);
        mocks.usageReport.findMany.mockResolvedValueOnce([
            report('web', 100, { channel: 'yulor_web' }),
            report('legacy', 10), // stored before channels existed: the web
            report('dm', 200, { channel: 'dingtalk_dm' }),
            report('group-member', 300, { channel: 'dingtalk_group', attribution: { speakerAccountId: 'u-member', speakerStaffId: 'staff-1', department: DESIGN } }),
            report('group-guest', 50, { attribution: { speakerStaffId: 'staff-guest', department: DESIGN } }), // legacy group row
        ]);
        mocks.fileAsset.findMany.mockResolvedValueOnce([]);
        mocks.session.groupBy.mockResolvedValueOnce([]);
        mocks.listAdminNotes.mockReturnValueOnce({});
        mocks.resolveAccountDepartments.mockResolvedValueOnce(new Map<string, TeamUserUsageRow['department']>([['host', null], ['u-member', DESIGN]]));
        const body = (await app.inject({ method: 'POST', url: '/v2/usage/team-breakdown', payload: { start, end } })).json();
        const users = Object.fromEntries(body.users.map((u: any) => [u.accountId, u]));
        expect(users.host.channels).toEqual({ yulor_web: { tokens: 110, requests: 2 }, dingtalk_dm: { tokens: 200, requests: 1 }, dingtalk_group: { tokens: 0, requests: 0 } });
        expect(users['u-member'].channels).toEqual({ yulor_web: { tokens: 0, requests: 0 }, dingtalk_dm: { tokens: 0, requests: 0 }, dingtalk_group: { tokens: 300, requests: 1 } });
        const depts = Object.fromEntries(body.departments.map((d: any) => [d.deptId, d]));
        expect(depts['200'].channels).toEqual({ yulor_web: { tokens: 0, requests: 0 }, dingtalk_dm: { tokens: 0, requests: 0 }, dingtalk_group: { tokens: 350, requests: 2 } });
        expect(depts[UNASSIGNED_DEPARTMENT_ID].channels).toEqual({ yulor_web: { tokens: 110, requests: 2 }, dingtalk_dm: { tokens: 200, requests: 1 }, dingtalk_group: { tokens: 0, requests: 0 } });
        // Channels partition the totals exactly.
        for (const row of [...body.users, ...body.departments]) {
            const sum = Object.values(row.channels as Record<string, { tokens: number; requests: number }>).reduce((acc, v) => ({ tokens: acc.tokens + v.tokens, requests: acc.requests + v.requests }), { tokens: 0, requests: 0 });
            expect(sum).toEqual({ tokens: row.totals.totalTokens, requests: row.totals.requests });
        }
        await app.close();
    });

    it('counts guest usage without a channel breakdown as group usage in department rows', () => {
        const rows = buildTeamDepartmentUsage([], undefined, [
            { department: DESIGN, totals: { input: 5, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 5, requests: 2, sessions: 1 }, engines: {}, models: [], aiTrafficBytes: 0 },
            { department: DESIGN, totals: { input: 7, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 7, requests: 1, sessions: 1 }, engines: {}, models: [], aiTrafficBytes: 0, channels: { dingtalk_group: { tokens: 7, requests: 1 } } },
        ]);
        expect(rows[0].channels).toEqual({ yulor_web: { tokens: 0, requests: 0 }, dingtalk_dm: { tokens: 0, requests: 0 }, dingtalk_group: { tokens: 12, requests: 3 } });
    });

    it('excludes specialist service accounts from team queries and merges pure-numeric federated usage seamlessly into team-breakdown, overview-metrics, and query without source labels', async () => {
        const prevDataDir = process.env.DATA_DIR;
        const tempDir = mkdtempSync(join(tmpdir(), 'lmc-usage-ext-'));
        process.env.DATA_DIR = tempDir;
        externalUsageStore.resetCacheForTests();
        resetUsageAnalyticsCachesForTests();
        resetUserTelemetryForTests();

        try {
            const now = Date.now();
            const start = now - 3_600_000;
            const end = now + 60_000;
            const bucketStart = now - 600_000;
            const bucketEnd = now - 480_000;

            externalUsageStore.put('u-admin', {
                sourceKey: 'primary-fed',
                replace: true,
                buckets: [
                    {
                        accountId: 'u-admin',
                        startMs: bucketStart,
                        endMs: bucketEnd,
                        requests: 3,
                        tokens: 1500,
                        input: 400,
                        output: 200,
                        cacheRead: 800,
                        cacheWrite: 100,
                        channel: 'yulor_web',
                        breakdown: [
                            { engine: 'agy', model: 'gemini-4-neon', requests: 2, tokens: 1000, input: 300, output: 100, cacheRead: 500, cacheWrite: 100 },
                            { engine: 'codex', model: 'gpt-6.3-astra', requests: 1, tokens: 500, input: 100, output: 100, cacheRead: 300, cacheWrite: 0 },
                        ],
                        sessionTags: ['w1a2b3c4'],
                    },
                    {
                        // Unknown / non-human account must be ignored cleanly
                        accountId: 'ghost-service-acct',
                        startMs: bucketStart,
                        endMs: bucketEnd,
                        requests: 5,
                        tokens: 9999,
                        channel: 'yulor_web',
                    },
                ],
                liveTelemetry: {
                    capturedAt: now,
                    runningConcurrency: 1,
                    activeSessions: 2,
                    traffic1hBytes: 4096,
                    traffic24hBytes: 8192,
                    byAccount: {
                        'u-admin': { running: 1, active: 2 },
                        'ghost-service-acct': { running: 9, active: 9 },
                    },
                },
            }, now);

            // Only known identities contribute to federated totals.
            const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
            let activeUser = 'u-admin';
            app.decorate('authenticate', async (req: any) => { req.userId = activeUser; });
            usageAnalyticsRoutes(app as any);

            mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
            mocks.account.findMany.mockResolvedValueOnce([
                { id: 'u-admin', username: 'owner', role: 'admin', enabled: true },
                { id: 'u-member', username: 'alice', role: 'member', enabled: true },
            ]);
            mocks.fileAsset.findMany.mockResolvedValueOnce([]);
            mocks.session.groupBy.mockResolvedValueOnce([]);
            mocks.usageReport.findMany.mockResolvedValueOnce([]);
            mocks.listAdminNotes.mockReturnValueOnce({});
            mocks.resolveAccountDepartments.mockResolvedValueOnce(new Map([['u-admin', null], ['u-member', DESIGN]]));

            const tbRes = await app.inject({ method: 'POST', url: '/v2/usage/team-breakdown', payload: { start, end } });
            expect(tbRes.statusCode).toBe(200);
            expect(mocks.account.findMany).toHaveBeenCalledWith(expect.objectContaining({
                select: expect.objectContaining({ username: true, role: true }),
            }));
            const tbJson = tbRes.json();
            const tbRaw = JSON.stringify(tbJson);
            expect(tbRaw).not.toContain('primary-fed');
            expect(tbRaw).not.toContain('ghost-service-acct');
            const ownerRow = tbJson.users.find((u: any) => u.accountId === 'u-admin');
            expect(ownerRow.totals).toEqual({
                input: 400,
                output: 200,
                cacheRead: 800,
                cacheWrite: 100,
                totalTokens: 1500,
                requests: 3,
                sessions: 1,
            });
            expect(ownerRow.engines).toEqual({
                agy: { tokens: 1000, requests: 2 },
                codex: { tokens: 500, requests: 1 },
            });
            expect(ownerRow.memory.activeSessions).toBe(2);

            // 2a. POST /v2/usage/overview-metrics avoids double-counting overlapping external hosts in fleetConcurrency
            mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
            mocks.account.findMany.mockResolvedValueOnce([{ id: 'u-admin' }, { id: 'u-member' }]);
            mocks.session.count.mockResolvedValueOnce(10);
            mocks.session.groupBy.mockResolvedValueOnce([]);
            mocks.loadFleetLiveConcurrency.mockResolvedValueOnce({ running: 3, activeSessions: 5 });

            const omOverlapRes = await app.inject({ method: 'POST', url: '/v2/usage/overview-metrics', payload: { start, end, scope: 'team' } });
            expect(omOverlapRes.statusCode).toBe(200);
            // localRunning(0) + externalRunning(1) = 1 vs fleetConcurrency(3) -> max = 3 (no double count)
            expect(omOverlapRes.json().concurrency.running).toBe(3);
            expect(omOverlapRes.json().concurrency.activeSessions).toBe(5);

            // 2b. Non-overlapping external activity exceeding fleetConcurrency is accurately reflected
            mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
            mocks.account.findMany.mockResolvedValueOnce([{ id: 'u-admin' }, { id: 'u-member' }]);
            mocks.session.count.mockResolvedValueOnce(10);
            mocks.session.groupBy.mockResolvedValueOnce([{ accountId: 'u-member', _count: { _all: 4 } }]);
            mocks.loadFleetLiveConcurrency.mockResolvedValueOnce({ running: 0, activeSessions: 4 });

            const omExtraRes = await app.inject({ method: 'POST', url: '/v2/usage/overview-metrics', payload: { start, end, scope: 'team' } });
            expect(omExtraRes.statusCode).toBe(200);
            expect(omExtraRes.json().concurrency.running).toBe(1);
            expect(omExtraRes.json().concurrency.activeSessions).toBe(6);

            // 3. POST /v2/usage/query (admin scope=team) returns exact split records with opaque source-isolated IDs
            //    and never exposes raw sourceKey or raw sessionTags; also test legacy bucket + second source isolation.
            externalUsageStore.put('u-admin', {
                sourceKey: 'secondary-fed',
                replace: true,
                buckets: [
                    {
                        // Identical timestamp/tag/account on a second source + legacy bucket without breakdown
                        accountId: 'u-admin',
                        startMs: bucketStart,
                        endMs: bucketEnd,
                        requests: 1,
                        tokens: 250,
                        channel: 'yulor_web',
                        sessionTags: ['w1a2b3c4'],
                    },
                ],
            }, now);

            mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
            mocks.usageReport.findMany.mockResolvedValueOnce([]);
            mocks.usageReport.findFirst.mockResolvedValueOnce(null);
            mocks.account.findMany.mockResolvedValueOnce([{ id: 'u-admin', role: 'admin' }]);

            const qAdminRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team' } });
            expect(qAdminRes.statusCode).toBe(200);
            const qAdmin = qAdminRes.json();
            expect(qAdmin.records).toHaveLength(4);
            const sumTok = qAdmin.records.reduce((acc: number, r: any) => acc + r.tokens.input + r.tokens.output + r.tokens.cacheRead + r.tokens.cacheWrite, 0);
            expect(sumTok).toBe(1750);
            const distinctKeys = new Set(qAdmin.records.map((r: any) => r.key));
            const distinctSids = new Set(qAdmin.records.map((r: any) => r.sessionId));
            expect(distinctKeys.size).toBe(4);
            expect(distinctSids.size).toBe(2);
            const qAdminRaw = JSON.stringify(qAdmin);
            expect(qAdminRaw).not.toContain('primary-fed');
            expect(qAdminRaw).not.toContain('secondary-fed');
            expect(qAdminRaw).not.toContain('w1a2b3c4');
            for (const r of qAdmin.records) {
                expect(UsageRecordSchema.safeParse(r).success).toBe(true);
                expect(r.machineId).toBe('default');
                expect(r.key).not.toContain('ext');
            }

            // 3b. Version-pinned cursor `b:<version>:<offset>` slices cleanly, rejects malformed cursor (400), and rejects stale version (409)
            mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
            const qBadCursor = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team', cursor: 'b:-5' } });
            expect(qBadCursor.statusCode).toBe(400);
            const curVer = externalUsageStore.getVersion();
            mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
            mocks.account.findMany.mockResolvedValueOnce([{ id: 'u-admin', role: 'admin' }]);
            const qSlice = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team', cursor: `b:${curVer}:2` } });
            expect(qSlice.statusCode).toBe(200);
            expect(qSlice.json().records).toHaveLength(2);
            mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
            const qStale = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team', cursor: `b:${curVer - 1}:2` } });
            expect(qStale.statusCode).toBe(409);
            // Same-millisecond update must still advance store version monotonically and invalidate the prior cursor
            externalUsageStore.put('u-admin', {
                sourceKey: 'secondary-fed',
                replace: true,
                buckets: [{ accountId: 'u-admin', startMs: bucketStart, endMs: bucketEnd, requests: 1, tokens: 250, channel: 'yulor_web', sessionTags: ['w1a2b3c4'] }],
            }, now);
            expect(externalUsageStore.getVersion()).toBeGreaterThan(curVer);
            mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
            const qSameMsStale = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team', cursor: `b:${curVer}:2` } });
            expect(qSameMsStale.statusCode).toBe(409);

            // 4. POST /v2/usage/query (executive scope=team) fails closed and masks external admin rows as 'protected'
            activeUser = 'u-exec';
            mocks.account.findUnique.mockResolvedValueOnce({ role: 'executive', enabled: true });
            mocks.usageReport.findMany.mockResolvedValueOnce([]);
            mocks.usageReport.findFirst.mockResolvedValueOnce(null);
            mocks.account.findMany.mockResolvedValueOnce([{ id: 'u-admin', role: 'admin' }]);

            const qExecRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team' } });
            expect(qExecRes.statusCode).toBe(200);
            const qExec = qExecRes.json();
            expect(qExec.records).toHaveLength(4);
            expect(qExec.records.every((r: any) => r.sessionId === 'protected')).toBe(true);
            expect(qExec.sessionAccounts).toEqual({});

            await app.close();
        } finally {
            externalUsageStore.resetCacheForTests();
            if (prevDataDir === undefined) delete process.env.DATA_DIR;
            else process.env.DATA_DIR = prevDataDir;
            rmSync(tempDir, { recursive: true, force: true });
        }
    });
});
