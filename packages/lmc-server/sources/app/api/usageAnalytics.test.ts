import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { UsageRecordSchema, type UsageRecord } from 'lmc-wire';
const mocks = vi.hoisted(() => ({
    account: { findUnique: vi.fn(), findMany: vi.fn() },
    session: { findFirst: vi.fn(), findMany: vi.fn(), groupBy: vi.fn(), count: vi.fn() },
    machine: { findFirst: vi.fn() },
    lmcDeviceRun: { findFirst: vi.fn(), findMany: vi.fn() },
    lmcResourcePolicy: { findUnique: vi.fn() },
    fileAsset: { findMany: vi.fn() },
    usageReport: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    listAdminNotes: vi.fn(),
    loadFleetLiveConcurrency: vi.fn(),
}));
vi.mock('@/storage/db', () => ({ db: mocks }));
vi.mock('@/storage/inTx', () => ({ inTx: (fn: any) => fn(mocks) }));
vi.mock('@/lmc/access/memberPolicies', () => ({ memberPolicyStore: { listAdminNotes: mocks.listAdminNotes } }));
vi.mock('@/lmc/hostPoolPeers', () => ({ loadFleetLiveConcurrency: mocks.loadFleetLiveConcurrency }));
import {
    recordAccountAiTraffic,
    recordAccountTraffic,
    recordSessionActivitySample,
    recordSessionMemorySample,
    resetUserTelemetryForTests,
} from '@/lmc/access/userTelemetry';
import { mergeUsage, resetUsageAnalyticsCachesForTests, usageAnalyticsHandler, usageAnalyticsRoutes } from './usageAnalytics';
const record: UsageRecord = { key: 'u2:claude:one', sessionId: 's1', machineId: 'm1', engine: 'claude', model: 'claude', occurredAt: 1791158400000, tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 } };
beforeEach(() => { vi.resetAllMocks(); resetUserTelemetryForTests(); resetUsageAnalyticsCachesForTests(); mocks.session.findFirst.mockResolvedValue({ id: 's1' }); mocks.machine.findFirst.mockResolvedValue({ id: 'm1' }); mocks.loadFleetLiveConcurrency.mockResolvedValue({ running: 0, activeSessions: 0 }); });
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

    it('includes adminNote on admin team-breakdown rows for both active and disabled members', async () => {
        const app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (req: any) => { req.userId = 'admin-1'; });
        usageAnalyticsRoutes(app as any);

        mocks.account.findUnique.mockResolvedValueOnce({ role: 'admin', enabled: true });
        mocks.account.findMany.mockResolvedValueOnce([
            { id: 'u-1', username: 'zhouzhenjie', role: 'member', enabled: true },
            { id: 'u-2', username: 'disabled_user', role: 'member', enabled: false },
        ]);
        mocks.usageReport.findMany.mockResolvedValueOnce([]);
        mocks.fileAsset.findMany.mockResolvedValueOnce([]);
        mocks.session.groupBy.mockResolvedValueOnce([]);
        mocks.listAdminNotes.mockReturnValueOnce({ 'u-1': '镇杰', 'u-2': '测试号' });

        const start = record.occurredAt;
        const end = start + 86400_000;
        const res = await app.inject({ method: 'POST', url: '/v2/usage/team-breakdown', payload: { start, end } });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        expect(body.users).toEqual([
            expect.objectContaining({ accountId: 'u-1', username: 'zhouzhenjie', adminNote: '镇杰' }),
            expect.objectContaining({ accountId: 'u-2', username: 'disabled_user', adminNote: '测试号', enabled: false }),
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
            { id: 'admin-1', username: 'Yukina', role: 'admin', enabled: true },
            { id: 'member-1', username: 'zhouzhenjie', role: 'member', enabled: true },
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

        // Active co_admin succeeds, omits accountId filter, and receives sessionAccounts map
        currentActorId = 'coadmin-1';
        const memberRecord: UsageRecord = { ...record, key: 'u2:agy:member', sessionId: 's-member', engine: 'agy', model: 'gemini-4-neon-high' };
        mocks.account.findUnique.mockResolvedValueOnce({ role: 'co_admin', enabled: true });
        mocks.usageReport.findMany.mockResolvedValueOnce([
            { id: 'r1', accountId: 'admin-1', createdAt: rowTime, data: { detail: record } },
            { id: 'r2', accountId: 'member-1', createdAt: rowTime, data: { detail: memberRecord } },
        ]);
        mocks.usageReport.findFirst.mockResolvedValueOnce({ createdAt: new Date(start - 86400_000) });

        const teamRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'team' } });
        expect(teamRes.statusCode).toBe(200);
        const teamBody = teamRes.json();
        expect(teamBody.records).toHaveLength(2);
        expect(teamBody.sessionAccounts).toEqual({ s1: 'admin-1', 's-member': 'member-1' });
        expect(teamBody.collectedSince).toBe(start - 86400_000);
        expect(mocks.usageReport.findMany.mock.calls[0][0].where).not.toHaveProperty('accountId');

        // Personal query for the same co_admin uses isolated collectedSince cache and strictly filters accountId
        mocks.usageReport.findMany.mockResolvedValueOnce([]);
        mocks.usageReport.findFirst.mockResolvedValueOnce({ createdAt: new Date(start) });
        const mineRes = await app.inject({ method: 'POST', url: '/v2/usage/query', payload: { start, end, scope: 'mine' } });
        expect(mineRes.statusCode).toBe(200);
        expect(mineRes.json().collectedSince).toBe(start);
        expect(mineRes.json().sessionAccounts).toBeUndefined();
        expect(mocks.usageReport.findMany.mock.calls[1][0].where).toMatchObject({ accountId: 'coadmin-1' });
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
});
