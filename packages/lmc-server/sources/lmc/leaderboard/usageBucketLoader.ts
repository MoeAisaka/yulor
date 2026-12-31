import type { LeaderboardUsageEvent, LeaderboardWindow } from './board';

/**
 * Incremental SQL 1-minute bucket loader for `UsageReport` leaderboard queries.
 *
 * Why this exists:
 * Fetching hundreds of thousands of full `UsageReport` rows with their ~500-byte JSON `data`
 * column through Prisma blocks V8 and takes 8–13 seconds on mature deployments. Grouping in MySQL
 * into UTC 1-minute buckets preserves scoring parity:
 * - Every `tzOffsetMinutes` is an integer minute, so a UTC 1-minute bucket never crosses local midnight.
 * - `MIN(createdAt)` and `MAX(createdAt)` within a 60s bucket are always well inside the 5-minute
 *   `ACTIVITY_MERGE_GAP_MS` window, so `computeActivity` produces bit-for-bit identical active days
 *   and net active hours.
 * - After one initial all-time bucket load (warmed asynchronously after server boot), subsequent
 *   refreshes only scan a 15-minute minute-aligned overlap window (~2–6 ms), while a periodic
 *   30-minute full reconcile runs silently in the background (so rare backdated or in-place
 *   updates older than 15 minutes converge within 30 minutes).
 */

const MINUTE_MS = 60_000;
const INCREMENTAL_MIN_INTERVAL_MS = 5_000;
const INCREMENTAL_OVERLAP_MS = 15 * MINUTE_MS;
const FULL_RECONCILE_MS = 30 * MINUTE_MS;

export interface RawUsageBucketRow {
    accountId: string | null;
    channel: string | null;
    minuteSlot: unknown;
    startMs: unknown;
    endMs: unknown;
    requests: unknown;
    tokens: unknown;
    workerActive?: unknown;
    firstActiveSession?: string | null;
    lastActiveSession?: string | null;
}

export interface UsageBucketQueryClient {
    $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
}

interface StoredUsageBucket {
    minuteSlot: number;
    event: LeaderboardUsageEvent;
}

const BUCKET_SELECT_PROJECTION = `
    SELECT
        CASE
            WHEN JSON_EXTRACT(data, '$.attribution') IS NOT NULL
                 AND JSON_TYPE(JSON_EXTRACT(data, '$.attribution')) != 'NULL'
                THEN NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(data, '$.attribution.speakerAccountId')), 'null'), '')
            ELSE accountId
        END AS effectiveAccountId,
        sessionId,
        JSON_UNQUOTE(JSON_EXTRACT(data, '$.detail.isWorker')) = 'true' AS isWorker,
        CASE
            WHEN JSON_UNQUOTE(JSON_EXTRACT(data, '$.channel')) IN ('yulor_web', 'dingtalk_dm', 'dingtalk_group')
                THEN JSON_UNQUOTE(JSON_EXTRACT(data, '$.channel'))
            WHEN JSON_EXTRACT(data, '$.attribution') IS NOT NULL
                 AND JSON_TYPE(JSON_EXTRACT(data, '$.attribution')) != 'NULL'
                THEN 'dingtalk_group'
            ELSE 'yulor_web'
        END AS channel,
        TIMESTAMPDIFF(SECOND, '1970-01-01 00:00:00', createdAt) DIV 60 AS minuteSlot,
        TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', createdAt) DIV 1000 AS tsMs,
        CASE
            WHEN JSON_TYPE(JSON_EXTRACT(data, '$.tokens.total')) IN ('INTEGER', 'DOUBLE', 'DECIMAL')
                 AND CAST(JSON_EXTRACT(data, '$.tokens.total') AS DOUBLE) > 0
                THEN CAST(JSON_EXTRACT(data, '$.tokens.total') AS DECIMAL(30, 0))
            ELSE 0
        END AS tokens
    FROM UsageReport
`;

function buildBucketSql(hasSince: boolean): string {
    const innerWhere = hasSince ? 'WHERE createdAt >= ?' : '';
    return `
        SELECT
            effectiveAccountId AS accountId,
            channel,
            minuteSlot,
            MIN(tsMs) AS startMs,
            MAX(tsMs) AS endMs,
            COUNT(*) AS requests,
            MAX(CASE WHEN tokens > 0 AND isWorker AND NULLIF(sessionId, '') IS NOT NULL THEN 1 ELSE 0 END) AS workerActive,
            MIN(CASE WHEN tokens > 0 THEN NULLIF(sessionId, '') END) AS firstActiveSession,
            MAX(CASE WHEN tokens > 0 THEN NULLIF(sessionId, '') END) AS lastActiveSession,
            COALESCE(SUM(tokens), 0) AS tokens
        FROM (
            ${BUCKET_SELECT_PROJECTION}
            ${innerWhere}
        ) AS usage_rows
        WHERE effectiveAccountId IS NOT NULL
        GROUP BY effectiveAccountId, channel, minuteSlot
    `;
}

const FULL_BUCKET_SQL = buildBucketSql(false);
const SINCE_BUCKET_SQL = buildBucketSql(true);

function toSafeNumber(value: unknown): number {
    if (typeof value === 'bigint') return Number(value);
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value === 'string') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : 0;
    }
    if (value !== null && typeof value === 'object') {
        const decimalLike = value as { toNumber?: () => number };
        if (typeof decimalLike.toNumber === 'function') {
            const parsed = decimalLike.toNumber();
            return Number.isFinite(parsed) ? parsed : 0;
        }
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
}

function normalizeRow(row: RawUsageBucketRow): { key: string; bucket: StoredUsageBucket } | null {
    const accountId = typeof row.accountId === 'string' ? row.accountId.trim() : '';
    if (!accountId) return null;
    const channel = row.channel === 'dingtalk_dm' || row.channel === 'dingtalk_group' ? row.channel : 'yulor_web';
    const minuteSlot = Math.floor(toSafeNumber(row.minuteSlot));
    const startMs = Math.floor(toSafeNumber(row.startMs));
    const endMs = Math.max(startMs, Math.floor(toSafeNumber(row.endMs)));
    const requests = Math.max(1, Math.floor(toSafeNumber(row.requests)));
    const tokens = Math.max(0, Math.floor(toSafeNumber(row.tokens)));
    if (startMs <= 0) return null;
    // Two distinct witnesses suffice, without multiplying bucket cardinality or changing activity totals.
    const sessionIds = [...new Set([row.firstActiveSession, row.lastActiveSession]
        .filter((id): id is string => typeof id === 'string' && !!id.trim()))];
    const event: LeaderboardUsageEvent = {
        ...(sessionIds.length ? { sessionIds } : {}),
        ...(sessionIds.length === 1 && toSafeNumber(row.workerActive) === 1 ? { workerActive: true } : {}),
        accountId,
        timestampMs: startMs,
        ...(endMs > startMs ? { endTimestampMs: endMs } : {}),
        requests,
        tokens,
        channel,
    };
    return {
        key: `${minuteSlot}\0${accountId}\0${channel}`,
        bucket: { minuteSlot, event },
    };
}

export interface LeaderboardUsageBucketLoader {
    loadWindow: (window: LeaderboardWindow) => Promise<LeaderboardUsageEvent[]>;
    warmup: () => Promise<void>;
    scheduleWarmup: (delayMs?: number) => () => void;
    invalidate: () => void;
}

export function createLeaderboardUsageBucketLoader(deps: {
    db: UsageBucketQueryClient;
    now?: () => number;
    fullReconcileMs?: number;
    incrementalMinIntervalMs?: number;
    incrementalOverlapMs?: number;
}): LeaderboardUsageBucketLoader {
    const now = deps.now ?? (() => Date.now());
    const fullReconcileMs = deps.fullReconcileMs ?? FULL_RECONCILE_MS;
    const incrementalMinIntervalMs = deps.incrementalMinIntervalMs ?? INCREMENTAL_MIN_INTERVAL_MS;
    const incrementalOverlapMs = deps.incrementalOverlapMs ?? INCREMENTAL_OVERLAP_MS;

    let buckets = new Map<string, StoredUsageBucket>();
    let loadedFullAt: number | null = null;
    let lastIncrementalAt: number | null = null;
    let generation = 0;
    let inFlightFull: Promise<void> | null = null;
    let inFlightDelta: Promise<void> | null = null;

    const runFullLoad = (): Promise<void> => {
        if (inFlightFull) return inFlightFull;
        const startGeneration = generation;
        const queryStartedAt = now();
        let task!: Promise<void>;
        task = (async () => {
            // Yield once so `inFlightFull = task` completes before invoking `$queryRawUnsafe`;
            // guarantees `finally` clears `inFlightFull` even on synchronous throws.
            await Promise.resolve();
            try {
                const rows = await deps.db.$queryRawUnsafe<RawUsageBucketRow[]>(FULL_BUCKET_SQL);
                const next = new Map<string, StoredUsageBucket>();
                for (const row of rows) {
                    const parsed = normalizeRow(row);
                    if (parsed) next.set(parsed.key, parsed.bucket);
                }
                if (generation !== startGeneration) return;
                if (lastIncrementalAt !== null && lastIncrementalAt > queryStartedAt) {
                    const recentFloorSlot = Math.floor(queryStartedAt / MINUTE_MS);
                    for (const [key, entry] of buckets) {
                        if (entry.minuteSlot >= recentFloorSlot) next.set(key, entry);
                    }
                }
                buckets = next;
                loadedFullAt = queryStartedAt;
                if (lastIncrementalAt === null || lastIncrementalAt < queryStartedAt) {
                    lastIncrementalAt = queryStartedAt;
                }
            } finally {
                if (inFlightFull === task) inFlightFull = null;
            }
        })();
        inFlightFull = task;
        return task;
    };

    const runIncrementalLoad = (sinceWatermarkMs: number): Promise<void> => {
        if (inFlightDelta) return inFlightDelta;
        const startGeneration = generation;
        const queryStartedAt = now();
        const overlapMinute = Math.max(0, Math.floor((sinceWatermarkMs - incrementalOverlapMs) / MINUTE_MS));
        const overlapDate = new Date(overlapMinute * MINUTE_MS);
        let task!: Promise<void>;
        task = (async () => {
            await Promise.resolve();
            try {
                const rows = await deps.db.$queryRawUnsafe<RawUsageBucketRow[]>(SINCE_BUCKET_SQL, overlapDate);
                if (generation !== startGeneration) return;
                for (const [key, entry] of buckets) {
                    if (entry.minuteSlot >= overlapMinute) buckets.delete(key);
                }
                for (const row of rows) {
                    const parsed = normalizeRow(row);
                    if (parsed && parsed.bucket.minuteSlot >= overlapMinute) {
                        buckets.set(parsed.key, parsed.bucket);
                    }
                }
                lastIncrementalAt = queryStartedAt;
            } finally {
                if (inFlightDelta === task) inFlightDelta = null;
            }
        })();
        inFlightDelta = task;
        return task;
    };

    const ensureFresh = async (): Promise<void> => {
        const MAX_INVALIDATION_RETRIES = 3;
        for (let attempt = 0; attempt < MAX_INVALIDATION_RETRIES; attempt += 1) {
            const currentNow = now();
            if (loadedFullAt === null) {
                await runFullLoad();
                if (loadedFullAt !== null) return;
                // `invalidate()` fired while `runFullLoad` was in flight; retry cleanly instead of serving empty buckets.
                continue;
            }
            if (lastIncrementalAt === null || currentNow - lastIncrementalAt >= incrementalMinIntervalMs) {
                try {
                    await runIncrementalLoad(lastIncrementalAt ?? loadedFullAt);
                } catch {
                    // Keep usable warm buckets when a transient delta query fails; retry if cache was invalidated meanwhile.
                    if (loadedFullAt === null) continue;
                    return;
                }
                if (loadedFullAt === null) continue;
            }
            // Trigger a silent background full reconcile once every fullReconcileMs without blocking callers.
            if (loadedFullAt !== null && currentNow - loadedFullAt >= fullReconcileMs && !inFlightFull) {
                void runFullLoad().catch(() => {
                    // Keep existing buckets usable if a background reconcile fails transiently.
                });
            }
            return;
        }
        throw new Error('Leaderboard usage cache invalidated repeatedly during load');
    };

    const sliceWindow = (window: LeaderboardWindow): LeaderboardUsageEvent[] => {
        const out: LeaderboardUsageEvent[] = [];
        const since = window.sinceMs;
        const until = window.untilMs;
        for (const { event } of buckets.values()) {
            const end = event.endTimestampMs ?? event.timestampMs;
            if (event.timestampMs >= until) continue;
            if (since !== null && end < since) continue;
            out.push(event);
        }
        return out;
    };

    const warmup = async (): Promise<void> => {
        if (loadedFullAt === null) {
            await runFullLoad();
        }
    };

    const scheduleWarmup = (delayMs = 3_000): (() => void) => {
        const timer = setTimeout(() => {
            void warmup().catch(() => {
                // Best-effort boot/post-invalidate warmup; next request will retry cleanly if DB wasn't ready yet.
            });
        }, delayMs);
        timer.unref?.();
        return () => clearTimeout(timer);
    };

    return {
        async loadWindow(window: LeaderboardWindow): Promise<LeaderboardUsageEvent[]> {
            await ensureFresh();
            return sliceWindow(window);
        },

        warmup,
        scheduleWarmup,

        invalidate(): void {
            generation += 1;
            inFlightFull = null;
            inFlightDelta = null;
            buckets = new Map();
            loadedFullAt = null;
            lastIncrementalAt = null;
        },
    };
}

let activeUsageCacheInvalidator: (() => void) | null = null;

export function setLeaderboardUsageCacheInvalidator(fn: (() => void) | null): void {
    activeUsageCacheInvalidator = fn;
}

export function invalidateLeaderboardUsageCache(): void {
    activeUsageCacheInvalidator?.();
}
