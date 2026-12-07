import { beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { UsageRecordSchema, type UsageRecord } from 'lmc-wire';
const mocks = vi.hoisted(() => ({
    account: { findUnique: vi.fn(), findMany: vi.fn() },
    session: { findFirst: vi.fn(), groupBy: vi.fn() },
    machine: { findFirst: vi.fn() },
    fileAsset: { findMany: vi.fn() },
    usageReport: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    listAdminNotes: vi.fn(),
}));
vi.mock('@/storage/db', () => ({ db: mocks }));
vi.mock('@/storage/inTx', () => ({ inTx: (fn: any) => fn(mocks) }));
vi.mock('@/lmc/access/memberPolicies', () => ({ memberPolicyStore: { listAdminNotes: mocks.listAdminNotes } }));
import { mergeUsage, usageAnalyticsHandler, usageAnalyticsRoutes } from './usageAnalytics';
const record: UsageRecord = { key: 'u2:claude:one', sessionId: 's1', machineId: 'm1', engine: 'claude', model: 'claude', occurredAt: 1791158400000, tokens: { input: 10, output: 20, cacheRead: 30, cacheWrite: 40 } };
beforeEach(() => { vi.resetAllMocks(); mocks.session.findFirst.mockResolvedValue({ id: 's1' }); mocks.machine.findFirst.mockResolvedValue({ id: 'm1' }); });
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
});
