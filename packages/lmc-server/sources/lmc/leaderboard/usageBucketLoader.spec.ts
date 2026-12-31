import { describe, expect, it, vi } from 'vitest';
import {
    createLeaderboardUsageBucketLoader,
    type RawUsageBucketRow,
} from './usageBucketLoader';

const MIN = 60_000;

function makeRow(input: {
    accountId: string | null;
    channel?: string | null;
    startMs: number;
    endMs?: number;
    requests?: number;
    tokens?: number;
}): RawUsageBucketRow {
    return {
        accountId: input.accountId,
        channel: input.channel ?? 'yulor_web',
        minuteSlot: BigInt(Math.floor(input.startMs / MIN)),
        startMs: BigInt(input.startMs),
        endMs: BigInt(input.endMs ?? input.startMs),
        requests: BigInt(input.requests ?? 1),
        tokens: BigInt(input.tokens ?? 100),
    };
}

describe('createLeaderboardUsageBucketLoader', () => {
    it('keeps at most two distinct positive-turn witnesses per minute without splitting requests', async () => {
        const nowMs = Date.UTC(2026, 5, 15, 12);
        const query = vi.fn().mockResolvedValue([
            { ...makeRow({ accountId: 'a', startMs: nowMs - MIN, requests: 6 }), firstActiveSession: 's1', lastActiveSession: 's3' },
            { ...makeRow({ accountId: 'a', startMs: nowMs, requests: 3 }), firstActiveSession: 's2', lastActiveSession: 's2', workerActive: 1n },
        ]);
        const loader = createLeaderboardUsageBucketLoader({ db: { $queryRawUnsafe: query }, now: () => nowMs });
        const events = await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(events).toMatchObject([{ requests: 6, sessionIds: ['s1', 's3'] }, { requests: 3, sessionIds: ['s2'], workerActive: true }]);
        expect(query.mock.calls[0][0]).toContain('CASE WHEN tokens > 0 THEN NULLIF(sessionId');
    });

    it('loads full buckets once, deduplicates concurrent callers, and slices arbitrary windows', async () => {
        let nowMs = Date.UTC(2026, 5, 15, 12, 0, 0);
        const oldTs = nowMs - 40 * 86_400_000;
        const recentTs = nowMs - 2 * MIN;
        let resolveFirst!: (rows: RawUsageBucketRow[]) => void;
        const query = vi.fn().mockImplementationOnce(() => new Promise<RawUsageBucketRow[]>((r) => { resolveFirst = r; }));
        const loader = createLeaderboardUsageBucketLoader({ db: { $queryRawUnsafe: query }, now: () => nowMs });

        const p1 = loader.loadWindow({ sinceMs: nowMs - 7 * 86_400_000, untilMs: nowMs + 1 });
        const p2 = loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        await Promise.resolve();
        expect(query).toHaveBeenCalledTimes(1);
        expect(query.mock.calls[0][0]).not.toContain('WHERE createdAt >=');

        resolveFirst([
            makeRow({ accountId: 'acct_a', startMs: oldTs, requests: 3, tokens: 300 }),
            makeRow({ accountId: 'acct_a', startMs: recentTs, endMs: recentTs + 25_000, requests: 2, tokens: 500, channel: 'dingtalk_dm' }),
            makeRow({ accountId: null, startMs: recentTs, requests: 1, tokens: 100 }),
        ]);

        const [weekEvents, allEvents] = await Promise.all([p1, p2]);
        expect(weekEvents).toEqual([
            { accountId: 'acct_a', timestampMs: recentTs, endTimestampMs: recentTs + 25_000, requests: 2, tokens: 500, channel: 'dingtalk_dm' },
        ]);
        expect(allEvents).toHaveLength(2);
    });

    it('runs minute-aligned incremental refreshes after throttle interval and replaces overlap slots cleanly', async () => {
        let nowMs = Date.UTC(2026, 5, 15, 12, 0, 30);
        const tOld = nowMs - 2 * 3_600_000;
        const tOverlap = nowMs - 5 * MIN;
        const tNew = nowMs + 10_000;

        const query = vi.fn()
            .mockResolvedValueOnce([
                makeRow({ accountId: 'acct_a', startMs: tOld, requests: 4, tokens: 400 }),
                makeRow({ accountId: 'acct_a', startMs: tOverlap, requests: 1, tokens: 100 }),
            ])
            .mockResolvedValueOnce([
                // Overlap bucket updated with a second request, plus a brand-new minute bucket.
                makeRow({ accountId: 'acct_a', startMs: tOverlap, endMs: tOverlap + 15_000, requests: 2, tokens: 250 }),
                makeRow({ accountId: 'acct_b', startMs: tNew, requests: 1, tokens: 800, channel: 'dingtalk_group' }),
            ]);

        const loader = createLeaderboardUsageBucketLoader({
            db: { $queryRawUnsafe: query },
            now: () => nowMs,
            incrementalMinIntervalMs: 5_000,
            incrementalOverlapMs: 15 * MIN,
        });

        await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(query).toHaveBeenCalledTimes(1);

        // Within throttle interval -> zero SQL queries.
        nowMs += 3_000;
        await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(query).toHaveBeenCalledTimes(1);

        // Past throttle interval -> incremental query with exact minute-aligned Date parameter.
        nowMs += 10_000;
        const events = await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(query).toHaveBeenCalledTimes(2);
        expect(query.mock.calls[1][0]).toContain('WHERE createdAt >= ?');
        const overlapDate = query.mock.calls[1][1] as Date;
        expect(overlapDate instanceof Date).toBe(true);
        expect(overlapDate.getTime() % MIN).toBe(0);

        expect(events).toHaveLength(3);
        expect(events.find((e) => e.timestampMs === tOverlap)).toMatchObject({ requests: 2, tokens: 250, endTimestampMs: tOverlap + 15_000 });
        expect(events.find((e) => e.accountId === 'acct_b')).toMatchObject({ requests: 1, tokens: 800, channel: 'dingtalk_group' });
    });

    it('reconciles in the background after fullReconcileMs without blocking callers and resets on invalidate()', async () => {
        let nowMs = Date.UTC(2026, 5, 15, 12, 0, 0);
        const t0 = nowMs - 60 * MIN;
        let resolveReconcile!: (rows: RawUsageBucketRow[]) => void;

        const query = vi.fn()
            .mockResolvedValueOnce([makeRow({ accountId: 'acct_a', startMs: t0, requests: 1, tokens: 100 })])
            .mockResolvedValueOnce([]) // incremental delta
            .mockImplementationOnce(() => new Promise<RawUsageBucketRow[]>((r) => { resolveReconcile = r; })) // background full reconcile
            .mockResolvedValueOnce([makeRow({ accountId: 'acct_c', startMs: nowMs + 40 * MIN, requests: 5, tokens: 900 })]);

        const loader = createLeaderboardUsageBucketLoader({
            db: { $queryRawUnsafe: query },
            now: () => nowMs,
            fullReconcileMs: 30 * MIN,
        });

        await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });

        // Advance past fullReconcileMs: loadWindow resolves immediately after the delta while background full reconcile stays in flight.
        nowMs += 31 * MIN;
        const immediate = await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(immediate).toHaveLength(1);
        expect(query).toHaveBeenCalledTimes(3);
        expect(query.mock.calls[2][0]).not.toContain('WHERE createdAt >=');

        // Complete background full reconcile (e.g. an old session was deleted).
        resolveReconcile([]);
        await Promise.resolve();
        await Promise.resolve();

        const afterReconcile = await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(afterReconcile).toEqual([]);

        // Explicit invalidate forces a fresh full load on the next call.
        loader.invalidate();
        nowMs += 10 * MIN;
        const reloaded = await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(reloaded).toHaveLength(1);
        expect(reloaded[0].accountId).toBe('acct_c');
    });

    it('does not poison the cache when an initial load fails asynchronously or synchronously', async () => {
        const nowMs = Date.UTC(2026, 5, 15, 12, 0, 0);
        const query = vi.fn()
            .mockImplementationOnce(() => { throw new Error('sync db error'); })
            .mockRejectedValueOnce(new Error('transient db blip'))
            .mockResolvedValueOnce([makeRow({ accountId: 'acct_a', startMs: nowMs - MIN, requests: 2, tokens: 200 })]);

        const loader = createLeaderboardUsageBucketLoader({ db: { $queryRawUnsafe: query }, now: () => nowMs });
        await expect(loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 })).rejects.toThrow('sync db error');
        await expect(loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 })).rejects.toThrow('transient db blip');
        const ok = await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(ok).toHaveLength(1);
        expect(query).toHaveBeenCalledTimes(3);
    });

    it('never serves empty buckets when invalidate() fires during an in-flight full load or delta load', async () => {
        let nowMs = Date.UTC(2026, 5, 15, 12, 0, 0);
        const t1 = nowMs - 2 * MIN;
        const t2 = nowMs - MIN;
        let resolveStaleFull!: (rows: RawUsageBucketRow[]) => void;
        let resolveStaleDelta!: (rows: RawUsageBucketRow[]) => void;

        const query = vi.fn()
            .mockImplementationOnce(() => new Promise<RawUsageBucketRow[]>((r) => { resolveStaleFull = r; }))
            .mockResolvedValueOnce([makeRow({ accountId: 'acct_fresh', startMs: t1, requests: 3, tokens: 300 })])
            .mockImplementationOnce(() => new Promise<RawUsageBucketRow[]>((r) => { resolveStaleDelta = r; }))
            .mockResolvedValueOnce([makeRow({ accountId: 'acct_after_delta_inv', startMs: t2, requests: 4, tokens: 400 })]);

        const loader = createLeaderboardUsageBucketLoader({
            db: { $queryRawUnsafe: query },
            now: () => nowMs,
            incrementalMinIntervalMs: 5_000,
        });

        // Case A: invalidate() fires mid-full-load; both caller 1 (before) and caller 2 (after) must see fresh data.
        const caller1 = loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        await Promise.resolve();
        loader.invalidate();
        const caller2 = loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        resolveStaleFull([makeRow({ accountId: 'acct_deleted', startMs: t1, requests: 1, tokens: 100 })]);

        const [res1, res2] = await Promise.all([caller1, caller2]);
        expect(res1.map((e) => e.accountId)).toEqual(['acct_fresh']);
        expect(res2.map((e) => e.accountId)).toEqual(['acct_fresh']);

        // Case B: invalidate() fires mid-delta-load; caller retries cleanly instead of seeing empty buckets.
        nowMs += 10_000;
        const deltaCaller = loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        await Promise.resolve();
        loader.invalidate();
        resolveStaleDelta([]);

        const resDelta = await deltaCaller;
        expect(resDelta.map((e) => e.accountId)).toEqual(['acct_after_delta_inv']);
        expect(query).toHaveBeenCalledTimes(4);
    });

    it('falls back to warm buckets on a transient delta error and skips redundant warmup when already warm', async () => {
        let nowMs = Date.UTC(2026, 5, 15, 12, 0, 0);
        const t1 = nowMs - 2 * MIN;
        const query = vi.fn()
            .mockResolvedValueOnce([makeRow({ accountId: 'acct_a', startMs: t1, requests: 5, tokens: 500 })])
            .mockRejectedValueOnce(new Error('delta timeout'));

        const loader = createLeaderboardUsageBucketLoader({
            db: { $queryRawUnsafe: query },
            now: () => nowMs,
            incrementalMinIntervalMs: 5_000,
        });

        const first = await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(first).toHaveLength(1);

        // Scheduled warmup after already loaded must be a no-op.
        const cancel = loader.scheduleWarmup(5);
        await new Promise((r) => setTimeout(r, 20));
        cancel();
        expect(query).toHaveBeenCalledTimes(1);

        // Transient delta error serves usable warm buckets instead of failing the request.
        nowMs += 10_000;
        const degraded = await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(degraded).toHaveLength(1);
        expect(degraded[0].accountId).toBe('acct_a');
        expect(query).toHaveBeenCalledTimes(2);
    });

    it('decodes Prisma Decimal-like objects returned by MySQL aggregations', async () => {
        const nowMs = Date.UTC(2026, 5, 15, 12, 0, 0);
        const startMs = nowMs - 2 * MIN;
        const endMs = startMs + 15_000;
        const decimal = (n: number) => ({ toNumber: () => n, toString: () => String(n) });
        const valueOfObj = (n: number) => ({ valueOf: () => n });
        const query = vi.fn().mockResolvedValueOnce([
            {
                accountId: 'acct_dec',
                channel: 'yulor_web',
                minuteSlot: decimal(Math.floor(startMs / MIN)),
                startMs: decimal(startMs),
                endMs: valueOfObj(endMs),
                requests: decimal(7),
                tokens: decimal(987_654),
            },
        ]);
        const loader = createLeaderboardUsageBucketLoader({ db: { $queryRawUnsafe: query }, now: () => nowMs });
        const events = await loader.loadWindow({ sinceMs: null, untilMs: nowMs + 1 });
        expect(events).toEqual([
            { accountId: 'acct_dec', timestampMs: startMs, endTimestampMs: endMs, requests: 7, tokens: 987_654, channel: 'yulor_web' },
        ]);
    });
});
