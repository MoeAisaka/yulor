import * as React from 'react';
import { AppState, Platform } from 'react-native';
import type { UsageRecord } from 'lmc-wire';
import { apiSocket } from './apiSocket';
import { storage } from './storage';
import { usageQueryRange, type UsagePeriod } from './usageAnalytics';
import type { UsagePoolRef, UsageQueryResult } from './apiUsage';
import { t } from '@/text';

export type UsageQueryScope = 'mine' | 'team';

export type UsageAnalyticsState = {
    records: UsageRecord[];
    sessionAccounts?: Record<string, string>;
    /** Team scope on servers with compute pools: which pool each seen host serves, and every pool. */
    machinePools?: UsageQueryResult['machinePools'];
    pools?: UsagePoolRef[];
    loading: boolean;
    error: string | null;
    collectedSince: number | null;
    updatedAt: number | null;
    now: number;
};

interface CachedAccountUsage {
    accountKey: string;
    scope: UsageQueryScope;
    records: Map<string, UsageRecord>;
    sessionAccounts: Record<string, string>;
    machinePools: NonNullable<UsageQueryResult['machinePools']>;
    pools: UsagePoolRef[] | undefined;
    coveredRanges: Array<{ start: number; end: number; since: number }>;
    collectedSince: number | null;
    updatedAt: number | null;
}

const MAX_CACHED_RECORDS = 120_000;
let cachedOwnerAccountKey: string | null = null;
const scopeCaches = new Map<UsageQueryScope, CachedAccountUsage>();

function currentAccountKey(): string {
    const profile = storage.getState().profile;
    return profile?.id || '__anonymous__';
}

function getAccountCache(scope: UsageQueryScope): CachedAccountUsage {
    const key = currentAccountKey();
    if (cachedOwnerAccountKey !== key) {
        scopeCaches.clear();
        cachedOwnerAccountKey = key;
    }
    let cache = scopeCaches.get(scope);
    if (!cache) {
        cache = {
            accountKey: key,
            scope,
            records: new Map(),
            sessionAccounts: {},
            machinePools: {},
            pools: undefined,
            coveredRanges: [],
            collectedSince: null,
            updatedAt: null,
        };
        scopeCaches.set(scope, cache);
    }
    return cache;
}

const poolState = (cache: CachedAccountUsage): Pick<UsageAnalyticsState, 'machinePools' | 'pools'> =>
    cache.pools ? { machinePools: { ...cache.machinePools }, pools: cache.pools } : {};

/** Reads the pool extras of a team-scope page; null on servers without compute pools. */
export function readUsagePools(page: { pools?: unknown; machinePools?: unknown }): Required<Pick<UsageQueryResult, 'pools' | 'machinePools'>> | null {
    if (!Array.isArray(page.pools)) return null;
    const pools: UsagePoolRef[] = [];
    for (const raw of page.pools as Array<Partial<UsagePoolRef> | null>) {
        if (!raw || typeof raw.id !== 'string' || !raw.id || pools.some((pool) => pool.id === raw.id)) continue;
        pools.push({ id: raw.id, name: typeof raw.name === 'string' && raw.name ? raw.name : raw.id, isDefault: raw.isDefault === true });
    }
    const machinePools: NonNullable<UsageQueryResult['machinePools']> = {};
    if (page.machinePools && typeof page.machinePools === 'object') {
        for (const [machineId, raw] of Object.entries(page.machinePools as Record<string, { poolId?: unknown; poolName?: unknown } | null>)) {
            if (!raw || typeof raw.poolId !== 'string' || !raw.poolId) continue;
            machinePools[machineId] = { poolId: raw.poolId, poolName: typeof raw.poolName === 'string' && raw.poolName ? raw.poolName : raw.poolId };
        }
    }
    return { pools, machinePools };
}

/** Fast structural guard avoiding per-row Zod overhead across tens of thousands of records on mobile. */
export function coerceUsageRecord(raw: unknown): UsageRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const engine = r.engine;
    if (engine !== 'claude' && engine !== 'codex' && engine !== 'agy') return null;
    if (typeof r.key !== 'string' || typeof r.sessionId !== 'string' || typeof r.machineId !== 'string') return null;
    if (typeof r.occurredAt !== 'number' || !Number.isFinite(r.occurredAt)) return null;
    const tokens = r.tokens as Record<string, unknown> | null | undefined;
    if (!tokens || typeof tokens !== 'object') return null;
    const input = tokens.input, output = tokens.output, cacheRead = tokens.cacheRead, cacheWrite = tokens.cacheWrite;
    if (
        typeof input !== 'number' || !Number.isFinite(input) || input < 0
        || typeof output !== 'number' || !Number.isFinite(output) || output < 0
        || typeof cacheRead !== 'number' || !Number.isFinite(cacheRead) || cacheRead < 0
        || typeof cacheWrite !== 'number' || !Number.isFinite(cacheWrite) || cacheWrite < 0
    ) {
        return null;
    }
    // Keep a known channel; drop an unknown one so it normalizes to the default channel downstream.
    if (r.channel !== undefined && r.channel !== 'yulor_web' && r.channel !== 'dingtalk_dm' && r.channel !== 'dingtalk_group') {
        const { channel: _dropped, ...rest } = r;
        return rest as UsageRecord;
    }
    return raw as UsageRecord;
}

function selectRecordsInRange(records: Map<string, UsageRecord>, start: number, end: number): UsageRecord[] {
    const out: UsageRecord[] = [];
    for (const r of records.values()) {
        if (r.occurredAt >= start && r.occurredAt < end) out.push(r);
    }
    return out;
}

function findCoveringWatermark(cache: CachedAccountUsage, start: number, end: number, now: number): number {
    let bestSince = 0;
    for (const cov of cache.coveredRanges) {
        const coversEnd = cov.end >= end || (Math.abs(now - cov.end) < 6 * 3600_000 && Math.abs(now - end) < 6 * 3600_000);
        if (cov.start <= start && coversEnd && cov.since > 0 && cov.since <= end) {
            if (cov.since > bestSince) bestSince = cov.since;
        }
    }
    return bestSince;
}

function recordCoveredRange(cache: CachedAccountUsage, start: number, end: number, since: number): void {
    const next = cache.coveredRanges.filter((r) => !(r.start >= start && r.end <= end));
    next.push({ start, end, since });
    cache.coveredRanges = next.slice(-12);
}

function pruneCacheIfNeeded(cache: CachedAccountUsage): void {
    if (cache.records.size <= MAX_CACHED_RECORDS) return;
    const cutoff = Date.now() - 45 * 86400_000;
    for (const [k, r] of cache.records) {
        if (r.occurredAt < cutoff) cache.records.delete(k);
    }
}

export function resetUsageAnalyticsCache(): void {
    cachedOwnerAccountKey = null;
    scopeCaches.clear();
}

export function useUsageAnalytics(period: UsagePeriod, monthOffset = 0, scope: UsageQueryScope = 'mine') {
    const [state, setState] = React.useState<UsageAnalyticsState>(() => {
        const now = Date.now();
        const range = usageQueryRange(period, now, monthOffset);
        const cache = getAccountCache(scope);
        const cached = selectRecordsInRange(cache.records, range.start, range.end);
        return {
            records: cached,
            sessionAccounts: { ...cache.sessionAccounts },
            ...poolState(cache),
            loading: true,
            error: null,
            collectedSince: cache.collectedSince,
            updatedAt: cache.updatedAt,
            now,
        };
    });
    const refreshRef = React.useRef(() => {});
    React.useEffect(() => {
        let disposed = false, busy = false;
        const abort = new AbortController();
        const cache = getAccountCache(scope);
        const initNow = Date.now();
        const initRange = usageQueryRange(period, initNow, monthOffset);
        const initialCached = selectRecordsInRange(cache.records, initRange.start, initRange.end);
        setState({
            records: initialCached,
            sessionAccounts: { ...cache.sessionAccounts },
            ...poolState(cache),
            loading: true,
            error: null,
            collectedSince: cache.collectedSince,
            updatedAt: cache.updatedAt,
            now: initNow,
        });

        const refresh = async (forceFull = false) => {
            if (busy) return;
            busy = true;
            setState((s) => ({ ...s, loading: true, error: null }));
            const now = Date.now();
            const range = usageQueryRange(period, now, monthOffset);
            const activeCache = getAccountCache(scope);
            const since = forceFull ? 0 : findCoveringWatermark(activeCache, range.start, range.end, now);
            try {
                let cursor: string | undefined, snapshotAt: number | undefined;
                let collectedSince: number | null = activeCache.collectedSince;
                let receivedAny = false;
                do {
                    const pageAbort = new AbortController();
                    const cancel = () => pageAbort.abort();
                    abort.signal.addEventListener('abort', cancel, { once: true });
                    const timeout = setTimeout(cancel, 25_000);
                    let response: Response;
                    try {
                        response = await apiSocket.request('/v2/usage/query', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            signal: pageAbort.signal,
                            body: JSON.stringify({
                                ...range,
                                ...(scope === 'team' ? { scope: 'team' } : {}),
                                updatedSince: since || undefined,
                                cursor,
                                snapshotAt,
                            }),
                        });
                    } finally {
                        clearTimeout(timeout);
                        abort.signal.removeEventListener('abort', cancel);
                    }
                    if (!response.ok) {
                        throw new Error(response.status === 404 ? t('lmc.usage.errUsageCenterUpgrade') : t('lmc.usage.errUsageLoadFailed'));
                    }
                    const page = await response.json();
                    if (!Array.isArray(page.records) || !Number.isFinite(page.snapshotAt)) {
                        throw new Error(t('lmc.usage.errUsageInvalid'));
                    }
                    for (const value of page.records) {
                        const record = coerceUsageRecord(value);
                        if (record) {
                            activeCache.records.set(`${record.sessionId}:${record.key}`, record);
                            receivedAny = true;
                        }
                    }
                    if (page.sessionAccounts && typeof page.sessionAccounts === 'object') {
                        for (const [sid, aid] of Object.entries(page.sessionAccounts as Record<string, unknown>)) {
                            if (typeof aid === 'string' && aid) {
                                activeCache.sessionAccounts[sid] = aid;
                            }
                        }
                    }
                    const pagePools = scope === 'team' ? readUsagePools(page) : null;
                    if (pagePools) {
                        activeCache.pools = pagePools.pools;
                        Object.assign(activeCache.machinePools, pagePools.machinePools);
                    }
                    if (page.nextCursor && page.nextCursor === cursor) {
                        throw new Error(t('lmc.usage.errUsagePagination'));
                    }
                    cursor = page.nextCursor ?? undefined;
                    snapshotAt = page.snapshotAt;
                    if (typeof page.collectedSince === 'number' || page.collectedSince === null) {
                        collectedSince = page.collectedSince;
                        if (collectedSince !== null) activeCache.collectedSince = collectedSince;
                    }
                    // Render progressively as each page arrives so 30d/month views populate immediately.
                    if (!disposed && cursor && receivedAny) {
                        setState({
                            records: selectRecordsInRange(activeCache.records, range.start, range.end),
                            sessionAccounts: { ...activeCache.sessionAccounts },
                            ...poolState(activeCache),
                            loading: true,
                            error: null,
                            collectedSince: activeCache.collectedSince,
                            updatedAt: Date.now(),
                            now,
                        });
                    }
                } while (cursor && !disposed);
                if (disposed) return;
                // Overlap covers client/server clock skew and records produced
                // between this request's end time and the server snapshot.
                const nextSince = Math.max(0, Math.min(snapshotAt!, range.end) - 300_000);
                recordCoveredRange(activeCache, range.start, range.end, nextSince);
                pruneCacheIfNeeded(activeCache);
                activeCache.updatedAt = now;
                setState({
                    records: selectRecordsInRange(activeCache.records, range.start, range.end),
                    sessionAccounts: { ...activeCache.sessionAccounts },
                    ...poolState(activeCache),
                    loading: false,
                    error: null,
                    collectedSince: activeCache.collectedSince,
                    updatedAt: now,
                    now,
                });
            } catch (error) {
                if (!disposed) {
                    setState((s) => ({
                        ...s,
                        loading: false,
                        error: error instanceof Error && error.name === 'AbortError'
                            ? t('lmc.usage.errUsageTimeout')
                            : error instanceof Error ? error.message : t('lmc.usage.errUsageGeneric'),
                        now,
                    }));
                }
            } finally {
                busy = false;
            }
        };
        refreshRef.current = () => { void refresh(false); };
        void refresh(false);
        const timer = setInterval(() => { void refresh(false); }, 30_000);
        const visible = () => { if (!document.hidden) void refresh(false); };
        const sub = AppState.addEventListener('change', (nextState) => { if (nextState === 'active') void refresh(false); });
        if (Platform.OS === 'web') document.addEventListener('visibilitychange', visible);
        return () => {
            disposed = true;
            abort.abort();
            clearInterval(timer);
            sub.remove();
            if (Platform.OS === 'web') document.removeEventListener('visibilitychange', visible);
        };
    }, [period, monthOffset, scope]);
    return { ...state, refresh: () => refreshRef.current() };
}
