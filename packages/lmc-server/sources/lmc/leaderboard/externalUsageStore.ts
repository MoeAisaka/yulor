import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AccessError } from '../access/policy';
import type { LeaderboardUsageEvent, LeaderboardWindow } from './board';

/**
 * Optional pre-bucketed external usage events pushed by an administrator's federation tooling
 * so a member's multi-instance activity merges seamlessly into one leaderboard entry across
 * week/month/all windows without double-counting active days or overlapping active hours.
 *
 * Stored at `DATA_DIR/lmc-leaderboard-external-usage.json`, written atomically with mode 0600.
 */

const SAFE_ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,191}$/;
export const SAFE_EXTERNAL_SOURCE_KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_SOURCES = 32;
const MAX_BUCKETS_PER_SOURCE = 250_000;
const MAX_BUCKET_SPAN_MS = 24 * 3_600_000;
const MAX_TIMESTAMP_MS = 9_000_000_000_000;
const MAX_LIVE_TELEMETRY_ACCOUNTS = 256;
const CHANNELS = ['yulor_web', 'dingtalk_dm', 'dingtalk_group'] as const;

export const ExternalUsageBucketInputSchema = z.object({
    accountId: z.string().regex(SAFE_ACCOUNT_ID_RE),
    startMs: z.number().int().min(0).max(MAX_TIMESTAMP_MS),
    endMs: z.number().int().min(0).max(MAX_TIMESTAMP_MS).optional(),
    requests: z.number().int().min(1).max(1_000_000),
    tokens: z.number().int().min(0).max(100_000_000_000),
    channel: z.enum(CHANNELS).default('yulor_web'),
}).strict().refine((b) => b.endMs === undefined || (b.endMs >= b.startMs && b.endMs - b.startMs <= MAX_BUCKET_SPAN_MS), {
    message: 'endMs must be >= startMs and within 24 hours of startMs',
});

export const ExternalLiveTelemetryAccountSchema = z.object({
    running: z.number().int().min(0).max(1_000).default(0),
    active: z.number().int().min(0).max(10_000).default(0),
}).strict();

export const ExternalLiveTelemetryInputSchema = z.object({
    capturedAt: z.number().int().min(0).max(MAX_TIMESTAMP_MS),
    runningConcurrency: z.number().int().min(0).max(10_000).default(0),
    activeSessions: z.number().int().min(0).max(100_000).default(0),
    traffic1hBytes: z.number().int().min(0).max(10_000_000_000_000).default(0),
    traffic24hBytes: z.number().int().min(0).max(100_000_000_000_000).default(0),
    byAccount: z.record(z.string().regex(SAFE_ACCOUNT_ID_RE), ExternalLiveTelemetryAccountSchema)
        .refine((rec) => Object.keys(rec).length <= MAX_LIVE_TELEMETRY_ACCOUNTS, {
            message: `byAccount must contain at most ${MAX_LIVE_TELEMETRY_ACCOUNTS} entries`,
        })
        .optional(),
}).strict();

export const ExternalUsagePushInputSchema = z.object({
    sourceKey: z.string().regex(SAFE_EXTERNAL_SOURCE_KEY_RE),
    /** true (default): replaces every stored bucket for this sourceKey. false: upserts by (accountId, channel, startMs). */
    replace: z.boolean().optional(),
    buckets: z.array(ExternalUsageBucketInputSchema).max(MAX_BUCKETS_PER_SOURCE),
    /** Optional near-real-time concurrency & traffic snapshot for this external center (expires automatically via TTL). */
    liveTelemetry: ExternalLiveTelemetryInputSchema.optional(),
}).strict();

export type ExternalUsagePushInput = z.infer<typeof ExternalUsagePushInputSchema>;

export interface StoredExternalLiveTelemetry {
    capturedAt: number;
    runningConcurrency: number;
    activeSessions: number;
    traffic1hBytes: number;
    traffic24hBytes: number;
    byAccount: Record<string, { running: number; active: number }>;
}

export interface StoredExternalUsageBucket {
    accountId: string;
    startMs: number;
    endMs: number;
    requests: number;
    tokens: number;
    channel: (typeof CHANNELS)[number];
}

interface StoredExternalUsageSource {
    updatedAt: number;
    updatedBy: string;
    buckets: StoredExternalUsageBucket[];
    liveTelemetry?: StoredExternalLiveTelemetry;
}

interface StoredExternalUsageFile {
    schemaVersion: 1;
    updatedAt: number | null;
    sources: Record<string, StoredExternalUsageSource>;
}

let cachedFile: { path: string; mtimeMs: number; size: number; data: StoredExternalUsageFile } | null = null;

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-leaderboard-external-usage.json');
}

const emptyFile = (): StoredExternalUsageFile => ({ schemaVersion: 1, updatedAt: null, sources: {} });
const safeInt = (value: unknown, min: number, max: number): number =>
    (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.floor(value))) : min);

function normalizeChannel(value: unknown): (typeof CHANNELS)[number] {
    return value === 'dingtalk_dm' || value === 'dingtalk_group' ? value : 'yulor_web';
}

function normalizeBucket(raw: unknown): StoredExternalUsageBucket | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.accountId !== 'string' || !SAFE_ACCOUNT_ID_RE.test(obj.accountId)) return null;
    if (typeof obj.startMs !== 'number' || !Number.isFinite(obj.startMs) || obj.startMs < 0) return null;
    const startMs = safeInt(obj.startMs, 0, MAX_TIMESTAMP_MS);
    const rawEnd = typeof obj.endMs === 'number' && Number.isFinite(obj.endMs) ? Math.floor(obj.endMs) : startMs;
    const endMs = Math.min(MAX_TIMESTAMP_MS, startMs + MAX_BUCKET_SPAN_MS, Math.max(startMs, rawEnd));
    const requests = safeInt(obj.requests, 1, 1_000_000);
    const tokens = safeInt(obj.tokens, 0, 100_000_000_000);
    return {
        accountId: obj.accountId,
        startMs,
        endMs,
        requests,
        tokens,
        channel: normalizeChannel(obj.channel),
    };
}

function normalizeLiveTelemetry(raw: unknown): StoredExternalLiveTelemetry | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.capturedAt !== 'number' || !Number.isFinite(obj.capturedAt) || obj.capturedAt < 0) return undefined;
    const byAccount: Record<string, { running: number; active: number }> = {};
    if (obj.byAccount && typeof obj.byAccount === 'object' && !Array.isArray(obj.byAccount)) {
        let count = 0;
        for (const [acctId, val] of Object.entries(obj.byAccount as Record<string, any>)) {
            if (count >= MAX_LIVE_TELEMETRY_ACCOUNTS) break;
            if (!SAFE_ACCOUNT_ID_RE.test(acctId) || !val || typeof val !== 'object') continue;
            byAccount[acctId] = {
                running: safeInt(val.running, 0, 1_000),
                active: safeInt(val.active, 0, 10_000),
            };
            count += 1;
        }
    }
    return {
        capturedAt: safeInt(obj.capturedAt, 0, MAX_TIMESTAMP_MS),
        runningConcurrency: safeInt(obj.runningConcurrency, 0, 10_000),
        activeSessions: safeInt(obj.activeSessions, 0, 100_000),
        traffic1hBytes: safeInt(obj.traffic1hBytes, 0, 10_000_000_000_000),
        traffic24hBytes: safeInt(obj.traffic24hBytes, 0, 100_000_000_000_000),
        byAccount,
    };
}

function readFile(): StoredExternalUsageFile {
    const filePath = storePath();
    if (!existsSync(filePath)) {
        cachedFile = null;
        return emptyFile();
    }
    try {
        const st = statSync(filePath);
        if (cachedFile && cachedFile.path === filePath && cachedFile.mtimeMs === st.mtimeMs && cachedFile.size === st.size) {
            return cachedFile.data;
        }
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!raw || typeof raw !== 'object') return emptyFile();
        const sources: Record<string, StoredExternalUsageSource> = {};
        if (raw.sources && typeof raw.sources === 'object' && !Array.isArray(raw.sources)) {
            for (const [key, src] of Object.entries(raw.sources as Record<string, any>)) {
                if (!SAFE_EXTERNAL_SOURCE_KEY_RE.test(key) || !src || typeof src !== 'object') continue;
                const rawBuckets = Array.isArray(src.buckets) ? src.buckets : [];
                const buckets: StoredExternalUsageBucket[] = [];
                for (const item of rawBuckets) {
                    const norm = normalizeBucket(item);
                    if (norm) buckets.push(norm);
                    if (buckets.length >= MAX_BUCKETS_PER_SOURCE) break;
                }
                const liveTelemetry = normalizeLiveTelemetry(src.liveTelemetry);
                sources[key] = {
                    updatedAt: safeInt(src.updatedAt, 0, MAX_TIMESTAMP_MS),
                    updatedBy: typeof src.updatedBy === 'string' && SAFE_ACCOUNT_ID_RE.test(src.updatedBy) ? src.updatedBy : 'admin',
                    buckets,
                    ...(liveTelemetry ? { liveTelemetry } : {}),
                };
            }
        }
        const parsed: StoredExternalUsageFile = {
            schemaVersion: 1,
            updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? Math.floor(raw.updatedAt) : null,
            sources,
        };
        cachedFile = { path: filePath, mtimeMs: st.mtimeMs, size: st.size, data: parsed };
        return parsed;
    } catch {
        cachedFile = null;
        return emptyFile();
    }
}

function writeFile(state: StoredExternalUsageFile): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
        const st = statSync(filePath);
        cachedFile = { path: filePath, mtimeMs: st.mtimeMs, size: st.size, data: state };
    } catch (error) {
        cachedFile = null;
        try { unlinkSync(tmp); } catch {}
        throw error;
    }
}

function bucketSlotKey(b: StoredExternalUsageBucket): string {
    return `${b.accountId}\0${b.channel}\0${b.startMs}`;
}

export const externalUsageStore = {
    resetCacheForTests(): void {
        cachedFile = null;
    },

    /** Aggregates fresh live concurrency & traffic snapshots pushed by external centers within `maxAgeMs`. */
    getFreshLiveTelemetry(
        nowMs = Date.now(),
        maxAgeMs = 10 * 60_000,
    ): {
        runningConcurrency: number;
        activeSessions: number;
        traffic1hBytes: number;
        traffic24hBytes: number;
        byAccount: Record<string, { running: number; active: number }>;
    } {
        const state = readFile();
        let runningConcurrency = 0;
        let activeSessions = 0;
        let traffic1hBytes = 0;
        let traffic24hBytes = 0;
        const byAccount: Record<string, { running: number; active: number }> = {};
        for (const source of Object.values(state.sources)) {
            const live = source.liveTelemetry;
            if (!live) continue;
            if (live.capturedAt > nowMs + 60_000) continue;
            if (nowMs - live.capturedAt > maxAgeMs) continue;
            runningConcurrency += live.runningConcurrency;
            activeSessions += live.activeSessions;
            traffic1hBytes += live.traffic1hBytes;
            traffic24hBytes += live.traffic24hBytes;
            for (const [acctId, stats] of Object.entries(live.byAccount)) {
                const prev = byAccount[acctId];
                if (prev) {
                    prev.running += stats.running;
                    prev.active += stats.active;
                } else {
                    byAccount[acctId] = { running: stats.running, active: stats.active };
                }
            }
        }
        return { runningConcurrency, activeSessions, traffic1hBytes, traffic24hBytes, byAccount };
    },

    listEvents(window: LeaderboardWindow): LeaderboardUsageEvent[] {
        const state = readFile();
        const events: LeaderboardUsageEvent[] = [];
        const since = window.sinceMs;
        const until = window.untilMs;
        for (const source of Object.values(state.sources)) {
            for (const b of source.buckets) {
                if (b.startMs >= until) continue;
                if (since !== null && b.endMs < since) continue;
                const fullSpan = b.endMs - b.startMs;
                if (fullSpan > 0) {
                    const overlapStart = since !== null ? Math.max(b.startMs, since) : b.startMs;
                    const overlapEnd = Math.min(b.endMs, until);
                    if (overlapEnd <= overlapStart) continue;
                    const ratio = (overlapEnd - overlapStart) / fullSpan;
                    const tokens = ratio >= 1 ? b.tokens : Math.round(b.tokens * ratio);
                    const requests = ratio >= 1 ? b.requests : (b.requests > 0 ? Math.max(1, Math.round(b.requests * ratio)) : 0);
                    events.push({
                        accountId: b.accountId,
                        timestampMs: overlapStart,
                        ...(overlapEnd > overlapStart ? { endTimestampMs: overlapEnd } : {}),
                        requests,
                        tokens,
                        channel: b.channel,
                    });
                } else {
                    if (since !== null && b.startMs < since) continue;
                    events.push({
                        accountId: b.accountId,
                        timestampMs: b.startMs,
                        requests: b.requests,
                        tokens: b.tokens,
                        channel: b.channel,
                    });
                }
            }
        }
        return events;
    },

    put(
        actorAccountId: string,
        input: ExternalUsagePushInput,
        nowMs = Date.now(),
    ): { sourceKey: string; buckets: number; updatedAt: number } {
        const current = readFile();
        const sources: Record<string, StoredExternalUsageSource> = { ...current.sources };
        const replace = input.replace ?? true;

        if (!Object.hasOwn(sources, input.sourceKey) && Object.keys(sources).length >= MAX_SOURCES) {
            throw new AccessError(400, 'too_many_sources', `外部用量来源数量已达上限 (${MAX_SOURCES})`);
        }

        const incoming: StoredExternalUsageBucket[] = [];
        for (const item of input.buckets) {
            const norm = normalizeBucket(item);
            if (norm) incoming.push(norm);
        }

        const merged = new Map<string, StoredExternalUsageBucket>();
        if (!replace && sources[input.sourceKey]) {
            for (const prev of sources[input.sourceKey].buckets) {
                merged.set(bucketSlotKey(prev), prev);
            }
        }
        for (const next of incoming) {
            merged.set(bucketSlotKey(next), next);
        }

        const sorted = Array.from(merged.values()).sort((a, b) => a.startMs - b.startMs);
        const bounded = sorted.length > MAX_BUCKETS_PER_SOURCE
            ? sorted.slice(sorted.length - MAX_BUCKETS_PER_SOURCE)
            : sorted;

        if (
            input.liveTelemetry?.byAccount
            && Object.keys(input.liveTelemetry.byAccount).length > MAX_LIVE_TELEMETRY_ACCOUNTS
        ) {
            throw new AccessError(400, 'too_many_telemetry_accounts', `实时遥测账号数超过上限 (${MAX_LIVE_TELEMETRY_ACCOUNTS})`);
        }
        const prevLive = sources[input.sourceKey]?.liveTelemetry;
        const incomingLive = input.liveTelemetry !== undefined
            ? normalizeLiveTelemetry(input.liveTelemetry)
            : prevLive;
        // Enforce monotonic liveTelemetry updates by capturedAt so delayed out-of-order snapshots never overwrite newer state.
        const liveTelemetry = (
            incomingLive
            && prevLive
            && prevLive.capturedAt <= nowMs + 60_000
            && incomingLive.capturedAt < prevLive.capturedAt
        )
            ? prevLive
            : incomingLive;

        if (bounded.length === 0 && !liveTelemetry) {
            delete sources[input.sourceKey];
        } else {
            sources[input.sourceKey] = {
                updatedAt: nowMs,
                updatedBy: actorAccountId,
                buckets: bounded,
                ...(liveTelemetry ? { liveTelemetry } : {}),
            };
        }

        const nextState: StoredExternalUsageFile = {
            schemaVersion: 1,
            updatedAt: nowMs,
            sources,
        };
        writeFile(nextState);
        return { sourceKey: input.sourceKey, buckets: bounded.length, updatedAt: nowMs };
    },

    deleteSource(sourceKey: string, nowMs = Date.now()): { sourceKey: string; removed: boolean; updatedAt: number } {
        const current = readFile();
        if (!Object.hasOwn(current.sources, sourceKey)) {
            return { sourceKey, removed: false, updatedAt: nowMs };
        }
        const sources = { ...current.sources };
        delete sources[sourceKey];
        writeFile({ schemaVersion: 1, updatedAt: nowMs, sources });
        return { sourceKey, removed: true, updatedAt: nowMs };
    },
};
