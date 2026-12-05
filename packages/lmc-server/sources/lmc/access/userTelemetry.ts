/**
 * Lightweight live per-user server telemetry collector:
 * - Tracks per-account live session RSS memory reported via session-alive heartbeats
 * - Tracks per-account inbound/outbound payload bytes & API/message request timestamps
 *   for rolling traffic, request frequency, and hourly activity analytics.
 */

export interface LiveSessionMemorySample {
    sessionId: string;
    accountId: string;
    machineId?: string | null;
    rssBytes: number;
    updatedAt: number;
}

export interface UserTelemetrySnapshot {
    accountId: string;
    activeSessionCount: number;
    liveMemoryBytes: number;
    peakMemoryBytes: number;
    rxBytes: number;
    txBytes: number;
    liveRequestCount: number;
    requestsLastHour: number;
    peakRequestsPerHour: number;
}

const SESSION_MEMORY_TTL_MS = 120_000;
const REQUEST_WINDOW_MS = 24 * 3600_000;
const MAX_TIMESTAMPS_PER_USER = 5000;

interface AccountTelemetryBucket {
    peakMemoryBytes: number;
    rxBytes: number;
    txBytes: number;
    totalRequests: number;
    requestTimestamps: number[];
}

const sessionMemory = new Map<string, LiveSessionMemorySample>();
const accountBuckets = new Map<string, AccountTelemetryBucket>();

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
    if (typeof input.rxBytes === 'number' && Number.isFinite(input.rxBytes) && input.rxBytes > 0) {
        bucket.rxBytes += Math.round(input.rxBytes);
    }
    if (typeof input.txBytes === 'number' && Number.isFinite(input.txBytes) && input.txBytes > 0) {
        bucket.txBytes += Math.round(input.txBytes);
    }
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
}

export function getUserTelemetrySnapshot(accountId: string, now = Date.now()): UserTelemetrySnapshot {
    pruneStaleMemory(now);
    let activeSessionCount = 0;
    let liveMemoryBytes = 0;
    for (const sample of sessionMemory.values()) {
        if (sample.accountId === accountId) {
            activeSessionCount += 1;
            liveMemoryBytes += sample.rssBytes;
        }
    }
    const bucket = accountBuckets.get(accountId);
    if (!bucket) {
        return {
            accountId,
            activeSessionCount,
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
        liveMemoryBytes,
        peakMemoryBytes: Math.max(bucket.peakMemoryBytes, liveMemoryBytes),
        rxBytes: bucket.rxBytes,
        txBytes: bucket.txBytes,
        liveRequestCount: bucket.totalRequests,
        requestsLastHour,
        peakRequestsPerHour,
    };
}

export function resetUserTelemetryForTests(): void {
    sessionMemory.clear();
    accountBuckets.clear();
}
