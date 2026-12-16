import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

/**
 * Persistent & live per-user server telemetry collector:
 * - Tracks live & peak per-account session RSS memory reported via session-alive heartbeats
 * - Tracks per-account real measured outbound AI provider traffic (Claude / OpenAI / Antigravity)
 *   AND Yulor center sync traffic in disk-persisted hourly buckets (survives restarts, strictly
 *   scoped to any requested [start, end) range up to 45 days).
 */

export type AiTrafficProvider = 'claude' | 'openai' | 'antigravity';
export const AI_TRAFFIC_PROVIDERS: readonly AiTrafficProvider[] = ['claude', 'openai', 'antigravity'];

export interface LiveSessionMemorySample {
    sessionId: string;
    accountId: string;
    machineId?: string | null;
    rssBytes: number;
    updatedAt: number;
}

export interface LiveSessionActivitySample {
    sessionId: string;
    accountId: string;
    thinking: boolean;
    thinkingSince: number | null;
    updatedAt: number;
}

export interface UserTelemetrySnapshot {
    accountId: string;
    activeSessionCount: number;
    onlineSessionCount: number;
    runningConcurrency: number;
    liveMemoryBytes: number;
    peakMemoryBytes: number;
    rxBytes: number;
    txBytes: number;
    liveRequestCount: number;
    requestsLastHour: number;
    peakRequestsPerHour: number;
}

export interface HourlyAccountTrafficBucket {
    aiUpBytes: number;
    aiDownBytes: number;
    aiByProvider: Partial<Record<AiTrafficProvider, { up: number; down: number }>>;
    syncRxBytes: number;
    syncTxBytes: number;
    requests: number;
}

export interface AccountTrafficRangeSummary {
    aiUpBytes: number;
    aiDownBytes: number;
    aiTotalBytes: number;
    aiByProvider: Record<string, { up: number; down: number }>;
    measuredAiHours: Set<number>;
    syncRxBytes: number;
    syncTxBytes: number;
    requests: number;
    peakRequestsPerHour: number;
}

interface StoredTrafficLedgerFile {
    schemaVersion: 1;
    accounts: Record<string, Record<string, HourlyAccountTrafficBucket>>;
}

const SESSION_MEMORY_TTL_MS = 120_000;
const REQUEST_WINDOW_MS = 24 * 3600_000;
const MAX_TIMESTAMPS_PER_USER = 5000;
const TRAFFIC_RETENTION_HOURS = 45 * 24;
const FLUSH_DEBOUNCE_MS = 10_000;
const MAX_SINGLE_TRAFFIC_DELTA = 100 * 1024 * 1024 * 1024; // 100 GB sanity bound

interface AccountTelemetryBucket {
    peakMemoryBytes: number;
    rxBytes: number;
    txBytes: number;
    totalRequests: number;
    requestTimestamps: number[];
}

const sessionMemory = new Map<string, LiveSessionMemorySample>();
const sessionActivity = new Map<string, LiveSessionActivitySample>();
const accountBuckets = new Map<string, AccountTelemetryBucket>();
const hourlyLedger = new Map<string, Map<number, HourlyAccountTrafficBucket>>();

let loadedLedgerPath: string | null = null;
let ledgerDirty = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function resolveLedgerPath(): string | null {
    const explicitDataDir = process.env.DATA_DIR?.trim();
    const isTest = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    if (isTest && !explicitDataDir) return null;
    return join(explicitDataDir || './data', 'lmc-account-traffic.json');
}

function safeNonNegInt(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
    return Math.round(value);
}

function emptyHourlyBucket(): HourlyAccountTrafficBucket {
    return {
        aiUpBytes: 0,
        aiDownBytes: 0,
        aiByProvider: {},
        syncRxBytes: 0,
        syncTxBytes: 0,
        requests: 0,
    };
}

function sanitizeStoredBucket(raw: unknown): HourlyAccountTrafficBucket | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const bucket = emptyHourlyBucket();
    bucket.aiUpBytes = safeNonNegInt(r.aiUpBytes);
    bucket.aiDownBytes = safeNonNegInt(r.aiDownBytes);
    bucket.syncRxBytes = safeNonNegInt(r.syncRxBytes);
    bucket.syncTxBytes = safeNonNegInt(r.syncTxBytes);
    bucket.requests = safeNonNegInt(r.requests);
    if (r.aiByProvider && typeof r.aiByProvider === 'object') {
        for (const p of AI_TRAFFIC_PROVIDERS) {
            const entry = (r.aiByProvider as Record<string, unknown>)[p];
            if (entry && typeof entry === 'object') {
                const up = safeNonNegInt((entry as Record<string, unknown>).up);
                const down = safeNonNegInt((entry as Record<string, unknown>).down);
                if (up > 0 || down > 0) {
                    bucket.aiByProvider[p] = { up, down };
                }
            }
        }
    }
    if (
        bucket.aiUpBytes === 0
        && bucket.aiDownBytes === 0
        && bucket.syncRxBytes === 0
        && bucket.syncTxBytes === 0
        && bucket.requests === 0
    ) {
        return null;
    }
    return bucket;
}

function ensureLedgerLoaded(): void {
    const targetPath = resolveLedgerPath();
    if (targetPath === loadedLedgerPath) return;
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    hourlyLedger.clear();
    ledgerDirty = false;
    loadedLedgerPath = targetPath;
    if (!targetPath || !existsSync(targetPath)) return;
    try {
        const raw = JSON.parse(readFileSync(targetPath, 'utf8')) as Partial<StoredTrafficLedgerFile>;
        if (!raw || typeof raw !== 'object' || !raw.accounts || typeof raw.accounts !== 'object') return;
        for (const [accountId, hoursObj] of Object.entries(raw.accounts)) {
            if (!accountId || !hoursObj || typeof hoursObj !== 'object') continue;
            const accountMap = new Map<number, HourlyAccountTrafficBucket>();
            for (const [hourStr, rawBucket] of Object.entries(hoursObj)) {
                const hourEpoch = Number(hourStr);
                if (!Number.isInteger(hourEpoch) || hourEpoch <= 0) continue;
                const clean = sanitizeStoredBucket(rawBucket);
                if (clean) accountMap.set(hourEpoch, clean);
            }
            if (accountMap.size > 0) {
                hourlyLedger.set(accountId, accountMap);
            }
        }
    } catch {
        // Corrupt or unreadable ledger degrades gracefully to empty in-memory buckets.
    }
}

function pruneOldHourlyBuckets(now: number): void {
    const minHour = Math.floor(now / 3600_000) - TRAFFIC_RETENTION_HOURS;
    for (const [accountId, hours] of hourlyLedger) {
        for (const hourEpoch of hours.keys()) {
            if (hourEpoch < minHour) {
                hours.delete(hourEpoch);
            }
        }
        if (hours.size === 0) {
            hourlyLedger.delete(accountId);
        }
    }
}

export function flushUserTrafficLedger(now = Date.now()): void {
    ensureLedgerLoaded();
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    const targetPath = loadedLedgerPath;
    if (!targetPath || !ledgerDirty) return;
    pruneOldHourlyBuckets(now);

    const accounts: StoredTrafficLedgerFile['accounts'] = {};
    for (const [accountId, hours] of hourlyLedger) {
        const serializedHours: Record<string, HourlyAccountTrafficBucket> = {};
        for (const [hourEpoch, bucket] of hours) {
            serializedHours[String(hourEpoch)] = bucket;
        }
        if (Object.keys(serializedHours).length > 0) {
            accounts[accountId] = serializedHours;
        }
    }
    const payload: StoredTrafficLedgerFile = { schemaVersion: 1, accounts };
    const tmp = `${targetPath}.${randomUUID()}.tmp`;
    try {
        mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
        writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, targetPath);
        ledgerDirty = false;
    } catch {
        // Best-effort disk write; keep dirty so next flush retries.
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch { /* ignore */ }
        }
    }
}

function scheduleLedgerFlush(): void {
    ledgerDirty = true;
    if (!loadedLedgerPath || flushTimer) return;
    flushTimer = setTimeout(() => {
        flushTimer = null;
        flushUserTrafficLedger();
    }, FLUSH_DEBOUNCE_MS);
    flushTimer.unref?.();
}

function getHourlyBucket(accountId: string, now: number): HourlyAccountTrafficBucket {
    ensureLedgerLoaded();
    const hourEpoch = Math.floor(now / 3600_000);
    let accountMap = hourlyLedger.get(accountId);
    if (!accountMap) {
        accountMap = new Map();
        hourlyLedger.set(accountId, accountMap);
    }
    let bucket = accountMap.get(hourEpoch);
    if (!bucket) {
        bucket = emptyHourlyBucket();
        accountMap.set(hourEpoch, bucket);
    }
    return bucket;
}

function getBucket(accountId: string): AccountTelemetryBucket {
    let b = accountBuckets.get(accountId);
    if (!b) {
        b = {
            peakMemoryBytes: 0,
            rxBytes: 0,
            txBytes: 0,
            totalRequests: 0,
            requestTimestamps: [],
        };
        accountBuckets.set(accountId, b);
    }
    return b;
}

function pruneStaleMemory(now: number): void {
    for (const [sid, sample] of sessionMemory) {
        if (now - sample.updatedAt > SESSION_MEMORY_TTL_MS) {
            sessionMemory.delete(sid);
        }
    }
    for (const [sid, sample] of sessionActivity) {
        if (now - sample.updatedAt > SESSION_MEMORY_TTL_MS) {
            sessionActivity.delete(sid);
        }
    }
}

type SessionIdleEvent = {
    sessionId: string;
    accountId?: string;
    reason: 'idle' | 'cleared';
};
type SessionIdleListener = (event: SessionIdleEvent) => void;
const sessionIdleListeners = new Set<SessionIdleListener>();

export function onSessionIdle(listener: SessionIdleListener): () => void {
    sessionIdleListeners.add(listener);
    return () => {
        sessionIdleListeners.delete(listener);
    };
}

function emitSessionIdle(event: SessionIdleEvent): void {
    if (sessionIdleListeners.size === 0) return;
    for (const listener of sessionIdleListeners) {
        try {
            listener(event);
        } catch {
            // Never let a telemetry listener disrupt socket heartbeats or cleanup.
        }
    }
}

export function isSessionCurrentlyThinking(sessionId: string, now = Date.now()): boolean {
    if (!sessionId) return false;
    const sample = sessionActivity.get(sessionId);
    if (!sample) return false;
    if (now - sample.updatedAt > SESSION_MEMORY_TTL_MS) {
        sessionActivity.delete(sessionId);
        return false;
    }
    return sample.thinking === true;
}

/** Returns how long a session has continuously stayed `thinking === true` (0 when idle or stale). */
export function getSessionThinkingDurationMs(sessionId: string, now = Date.now()): number {
    if (!sessionId) return 0;
    const sample = sessionActivity.get(sessionId);
    if (!sample) return 0;
    if (now - sample.updatedAt > SESSION_MEMORY_TTL_MS) {
        sessionActivity.delete(sessionId);
        return 0;
    }
    if (!sample.thinking) return 0;
    const since = sample.thinkingSince ?? sample.updatedAt;
    return Math.max(0, now - since);
}

export function recordSessionActivitySample(input: {
    sessionId: string;
    accountId: string;
    thinking: boolean;
    now?: number;
}): void {
    if (!input.sessionId || !input.accountId) return;
    const now = input.now ?? Date.now();
    const thinking = Boolean(input.thinking);
    const prior = sessionActivity.get(input.sessionId);
    const priorFreshThinking = Boolean(
        prior
        && prior.thinking
        && now - prior.updatedAt <= SESSION_MEMORY_TTL_MS,
    );
    const thinkingSince = thinking
        ? (priorFreshThinking ? (prior!.thinkingSince ?? prior!.updatedAt) : now)
        : null;
    sessionActivity.set(input.sessionId, {
        sessionId: input.sessionId,
        accountId: input.accountId,
        thinking,
        thinkingSince,
        updatedAt: now,
    });
    pruneStaleMemory(now);
    if (!thinking) {
        emitSessionIdle({ sessionId: input.sessionId, accountId: input.accountId, reason: 'idle' });
    }
}

export function clearSessionTelemetrySample(sessionId: string): void {
    if (!sessionId) return;
    const prior = sessionActivity.get(sessionId);
    sessionMemory.delete(sessionId);
    sessionActivity.delete(sessionId);
    emitSessionIdle({ sessionId, accountId: prior?.accountId, reason: 'cleared' });
}

/**
 * Returns live per-session RSS samples owned strictly by `accountId`.
 * Used to enrich shared-machine memory views without exposing other users' sessions.
 */
export function getAccountLiveSessionMemoryMap(
    accountId: string,
    now = Date.now(),
): Record<string, { rssBytes: number; processes: number }> {
    if (!accountId) return {};
    pruneStaleMemory(now);
    const out: Record<string, { rssBytes: number; processes: number }> = {};
    for (const sample of sessionMemory.values()) {
        if (sample.accountId !== accountId) continue;
        if (!Number.isFinite(sample.rssBytes) || sample.rssBytes <= 0) continue;
        out[sample.sessionId] = { rssBytes: sample.rssBytes, processes: 1 };
    }
    return out;
}

export function recordSessionMemorySample(input: {
    sessionId: string;
    accountId: string;
    machineId?: string | null;
    rssBytes: number;
    now?: number;
}): void {
    if (!input.sessionId || !input.accountId) return;
    if (!Number.isFinite(input.rssBytes) || input.rssBytes <= 0 || input.rssBytes > 256 * 1024 * 1024 * 1024) return;
    const now = input.now ?? Date.now();
    sessionMemory.set(input.sessionId, {
        sessionId: input.sessionId,
        accountId: input.accountId,
        machineId: input.machineId ?? null,
        rssBytes: Math.round(input.rssBytes),
        updatedAt: now,
    });
    pruneStaleMemory(now);
    let currentSum = 0;
    for (const s of sessionMemory.values()) {
        if (s.accountId === input.accountId) currentSum += s.rssBytes;
    }
    const bucket = getBucket(input.accountId);
    if (currentSum > bucket.peakMemoryBytes) {
        bucket.peakMemoryBytes = currentSum;
    }
}

export function recordAccountTraffic(input: {
    accountId: string;
    rxBytes?: number;
    txBytes?: number;
    countRequest?: boolean;
    now?: number;
}): void {
    if (!input.accountId) return;
    const now = input.now ?? Date.now();
    const bucket = getBucket(input.accountId);
    const rx = typeof input.rxBytes === 'number' && Number.isFinite(input.rxBytes) && input.rxBytes > 0
        ? Math.min(MAX_SINGLE_TRAFFIC_DELTA, Math.round(input.rxBytes))
        : 0;
    const tx = typeof input.txBytes === 'number' && Number.isFinite(input.txBytes) && input.txBytes > 0
        ? Math.min(MAX_SINGLE_TRAFFIC_DELTA, Math.round(input.txBytes))
        : 0;
    if (rx > 0) bucket.rxBytes += rx;
    if (tx > 0) bucket.txBytes += tx;
    if (input.countRequest) {
        bucket.totalRequests += 1;
        bucket.requestTimestamps.push(now);
        const cutoff = now - REQUEST_WINDOW_MS;
        while (bucket.requestTimestamps.length > 0 && bucket.requestTimestamps[0] < cutoff) {
            bucket.requestTimestamps.shift();
        }
        if (bucket.requestTimestamps.length > MAX_TIMESTAMPS_PER_USER) {
            bucket.requestTimestamps.splice(0, bucket.requestTimestamps.length - MAX_TIMESTAMPS_PER_USER);
        }
    }
    if (rx > 0 || tx > 0 || input.countRequest) {
        const hourly = getHourlyBucket(input.accountId, now);
        hourly.syncRxBytes += rx;
        hourly.syncTxBytes += tx;
        if (input.countRequest) hourly.requests += 1;
        scheduleLedgerFlush();
    }
}

/**
 * Record real measured outbound AI provider network bytes (Claude / OpenAI / Antigravity)
 * attributed to a specific member account via their session on a daemon host.
 */
export function recordAccountAiTraffic(input: {
    accountId: string;
    provider: AiTrafficProvider;
    upBytes?: number;
    downBytes?: number;
    occurredAt?: number;
}): void {
    if (!input.accountId) return;
    const up = typeof input.upBytes === 'number' && Number.isFinite(input.upBytes) && input.upBytes > 0
        ? Math.min(MAX_SINGLE_TRAFFIC_DELTA, Math.round(input.upBytes))
        : 0;
    const down = typeof input.downBytes === 'number' && Number.isFinite(input.downBytes) && input.downBytes > 0
        ? Math.min(MAX_SINGLE_TRAFFIC_DELTA, Math.round(input.downBytes))
        : 0;
    if (up === 0 && down === 0) return;

    const occurredAt = typeof input.occurredAt === 'number' && Number.isFinite(input.occurredAt) && input.occurredAt > 946684800000
        ? input.occurredAt
        : Date.now();
    const hourly = getHourlyBucket(input.accountId, occurredAt);
    hourly.aiUpBytes += up;
    hourly.aiDownBytes += down;
    const prov = hourly.aiByProvider[input.provider] ?? { up: 0, down: 0 };
    prov.up += up;
    prov.down += down;
    hourly.aiByProvider[input.provider] = prov;
    scheduleLedgerFlush();
}

/**
 * Query persisted per-account AI outbound & Yulor sync traffic strictly within [startMs, endMs).
 */
export function queryAccountTrafficRange(
    accountId: string,
    startMs: number,
    endMs: number,
): AccountTrafficRangeSummary {
    ensureLedgerLoaded();
    const startHour = Math.floor(startMs / 3600_000);
    const endHour = Math.floor(Math.max(startMs, endMs - 1) / 3600_000);

    let aiUpBytes = 0;
    let aiDownBytes = 0;
    let syncRxBytes = 0;
    let syncTxBytes = 0;
    let requests = 0;
    let peakRequestsPerHour = 0;
    const aiByProvider: Record<string, { up: number; down: number }> = {};
    const measuredAiHours = new Set<number>();

    const accountMap = hourlyLedger.get(accountId);
    if (accountMap) {
        for (const [hourEpoch, bucket] of accountMap) {
            if (hourEpoch < startHour || hourEpoch > endHour) continue;
            aiUpBytes += bucket.aiUpBytes;
            aiDownBytes += bucket.aiDownBytes;
            syncRxBytes += bucket.syncRxBytes;
            syncTxBytes += bucket.syncTxBytes;
            requests += bucket.requests;
            if (bucket.requests > peakRequestsPerHour) {
                peakRequestsPerHour = bucket.requests;
            }
            if (bucket.aiUpBytes > 0 || bucket.aiDownBytes > 0) {
                measuredAiHours.add(hourEpoch);
            }
            for (const [provider, counts] of Object.entries(bucket.aiByProvider)) {
                if (!counts) continue;
                const agg = aiByProvider[provider] ?? { up: 0, down: 0 };
                agg.up += counts.up;
                agg.down += counts.down;
                aiByProvider[provider] = agg;
            }
        }
    }

    return {
        aiUpBytes,
        aiDownBytes,
        aiTotalBytes: aiUpBytes + aiDownBytes,
        aiByProvider,
        measuredAiHours,
        syncRxBytes,
        syncTxBytes,
        requests,
        peakRequestsPerHour,
    };
}

export function getUserTelemetrySnapshot(accountId: string, now = Date.now()): UserTelemetrySnapshot {
    pruneStaleMemory(now);
    let activeSessionCount = 0;
    let liveMemoryBytes = 0;
    const onlineSessionIds = new Set<string>();
    let runningConcurrency = 0;
    for (const sample of sessionMemory.values()) {
        if (sample.accountId === accountId) {
            activeSessionCount += 1;
            liveMemoryBytes += sample.rssBytes;
            onlineSessionIds.add(sample.sessionId);
        }
    }
    for (const sample of sessionActivity.values()) {
        if (sample.accountId === accountId) {
            onlineSessionIds.add(sample.sessionId);
            if (sample.thinking) {
                runningConcurrency += 1;
            }
        }
    }
    const onlineSessionCount = onlineSessionIds.size;
    const bucket = accountBuckets.get(accountId);
    if (!bucket) {
        return {
            accountId,
            activeSessionCount,
            onlineSessionCount,
            runningConcurrency,
            liveMemoryBytes,
            peakMemoryBytes: liveMemoryBytes,
            rxBytes: 0,
            txBytes: 0,
            liveRequestCount: 0,
            requestsLastHour: 0,
            peakRequestsPerHour: 0,
        };
    }

    const hourAgo = now - 3600_000;
    const cutoff = now - REQUEST_WINDOW_MS;
    const hourlyCounts = new Map<number, number>();
    let requestsLastHour = 0;
    for (const ts of bucket.requestTimestamps) {
        if (ts < cutoff) continue;
        if (ts >= hourAgo) requestsLastHour += 1;
        const hourKey = Math.floor(ts / 3600_000);
        hourlyCounts.set(hourKey, (hourlyCounts.get(hourKey) ?? 0) + 1);
    }
    let peakRequestsPerHour = 0;
    for (const c of hourlyCounts.values()) {
        if (c > peakRequestsPerHour) peakRequestsPerHour = c;
    }

    return {
        accountId,
        activeSessionCount,
        onlineSessionCount,
        runningConcurrency,
        liveMemoryBytes,
        peakMemoryBytes: Math.max(bucket.peakMemoryBytes, liveMemoryBytes),
        rxBytes: bucket.rxBytes,
        txBytes: bucket.txBytes,
        liveRequestCount: bucket.totalRequests,
        requestsLastHour,
        peakRequestsPerHour,
    };
}

export function getLiveSessionRuntimeState(
    sessionId: string,
    now = Date.now(),
): { thinking: boolean; online: boolean; rssBytes: number } {
    const act = sessionActivity.get(sessionId);
    const mem = sessionMemory.get(sessionId);
    const actFresh = Boolean(act && now - act.updatedAt <= SESSION_MEMORY_TTL_MS);
    const memFresh = Boolean(mem && now - mem.updatedAt <= SESSION_MEMORY_TTL_MS);
    return {
        thinking: Boolean(actFresh && act?.thinking),
        online: actFresh || memFresh,
        rssBytes: memFresh && mem ? mem.rssBytes : 0,
    };
}

export function resetUserTelemetryForTests(): void {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    sessionMemory.clear();
    sessionActivity.clear();
    accountBuckets.clear();
    hourlyLedger.clear();
    loadedLedgerPath = null;
    ledgerDirty = false;
}
