import { randomUUID } from 'node:crypto';
import {
    AccountQuotaExternalHostConcurrencyListSchema,
    HostConcurrencyKeySchema,
    type AccountQuotaExternalHostConcurrency,
    type AccountQuotaSnapshot,
} from 'lmc-wire';
import { db } from '@/storage/db';
import { getCachedTeamQuotaByMachine } from '@/app/api/quotaHistory';
import { lmcAuth } from '../auth';
import { computeHostKey } from '../hostPoolPeers';
import { accessTransaction } from './transaction';
import { AccessError, SHARED_MACHINE_ENGINES, canExecuteMachine, canExecuteMachineEngine, type AccountRole, type SharedMachineEngine } from './policy';
import { decryptResourceJson } from './resourceCrypto';
import { clusterStore, DEFAULT_CLUSTER_POOL_ID, type ClusterMachineSlotBinding } from './clusterStore';
import { clusterPoolForbidden, clusterPoolLoadOpts, isMachineInAccountPool, poolAllowsFallbackToDefault, resolveAccountClusterPoolAccess } from './clusterPools';
import { marketplaceStore } from '../marketplace/store';
import { loadAccountAudienceContext } from '../marketplace/audienceContext';
import type { AccountAudienceContext } from '../marketplace/types';
import {
    clusterBreakers,
    engineBreakerKey,
    isCandidatePressured,
    shouldRebalanceClusterSession,
    selectClusterHost,
    selectMultiPoolClusterHost,
    HEARTBEAT_FRESH_MS,
    type ClusterCandidate,
    type ClusterEgressStatus,
    type ClusterEngine,
    type ClusterRebalanceReason,
} from './clusterScheduler';
import { advanceClusterLease, readVaultMeta } from './clusterSessionSync';
import { memberPolicyStore, resolveEffectiveMemberPolicy } from './memberPolicies';
import { requireSessionAction } from './execution';
import { resolveSharedRuntimeLaunchModes } from './launchModes';
import { trafficEgressStore, type MachineTrafficEgressBinding, type StoredTrafficEgressProfile } from './trafficEgress';

/**
 * v2.9.0 compute-cluster runtime glue: loads live cluster node state, picks hosts, and rebinds
 * idle cluster sessions across nodes with `leaseEpoch` fencing.
 */

export const EGRESS_FRESH_MS = 180_000;
export const QUOTA_REGION_FRESH_MS = 900_000;
export const PENDING_RUN_GRACE_MS = 120_000;

/**
 * Counts only genuinely live `LmcDeviceRun` rows for `machineIds`:
 * - A run counts as live if its `Session.active === true`, OR it is `pending`/`claimed` updated
 *   within `PENDING_RUN_GRACE_MS` (covering an in-flight launch before session-alive arrives).
 * - Stale rows (`Session.active === false` or missing session, outside the launch grace) are
 *   excluded immediately and lazily reconciled to `state: 'inactive'` (best-effort, guarded by
 *   `updatedAt < now - PENDING_RUN_GRACE_MS`) so dead rows never cause false `machine_full`.
 */
export async function loadLiveDeviceRunCounts(opts: {
    machineIds: readonly string[];
    accountId?: string;
    now?: number;
    reconcileStale?: boolean;
}): Promise<{
    byMachine: Map<string, number>;
    byMachineEngine: Map<string, number>;
    reconciledCount: number;
}> {
    const byMachine = new Map<string, number>();
    const byMachineEngine = new Map<string, number>();
    if (opts.machineIds.length === 0) {
        return { byMachine, byMachineEngine, reconciledCount: 0 };
    }
    const now = opts.now ?? Date.now();
    const canInspectSessions = typeof db.lmcDeviceRun?.findMany === 'function'
        && typeof db.session?.findMany === 'function';

    if (!canInspectSessions) {
        // Legacy test-mock fallback when a unit test only stubs `lmcDeviceRun.groupBy`.
        const rows = await db.lmcDeviceRun.groupBy({
            by: ['machineId', 'engine'],
            where: {
                machineId: { in: [...opts.machineIds] },
                ...(opts.accountId ? { accountId: opts.accountId } : {}),
                state: { in: ['pending', 'claimed', 'active'] },
            },
            _count: { _all: true },
        }).catch(() => [] as Array<{ machineId: string; engine?: string; _count: { _all: number } }>);
        for (const r of rows) {
            byMachine.set(r.machineId, (byMachine.get(r.machineId) ?? 0) + r._count._all);
            if (r.engine) {
                byMachineEngine.set(`${r.machineId}:${r.engine}`, (byMachineEngine.get(`${r.machineId}:${r.engine}`) ?? 0) + r._count._all);
            }
        }
        return { byMachine, byMachineEngine, reconciledCount: 0 };
    }

    const runs = await db.lmcDeviceRun.findMany({
        where: {
            machineId: { in: [...opts.machineIds] },
            ...(opts.accountId ? { accountId: opts.accountId } : {}),
            state: { in: ['pending', 'claimed', 'active'] },
        },
        select: { sessionId: true, machineId: true, engine: true, state: true, updatedAt: true },
    }).catch(() => [] as Array<{ sessionId: string; machineId: string; engine: string; state: string; updatedAt: Date }>);

    if (runs.length === 0) {
        return { byMachine, byMachineEngine, reconciledCount: 0 };
    }

    const sessionIds = Array.from(new Set(runs.map((r) => r.sessionId)));
    let sessionQueryFailed = false;
    const activeSessions = await db.session.findMany({
        where: { id: { in: sessionIds }, active: true },
        select: { id: true },
    }).catch(() => {
        sessionQueryFailed = true;
        return [] as Array<{ id: string }>;
    });
    const activeSet = new Set(activeSessions.map((s) => s.id));

    const staleSessionIds: string[] = [];
    for (const run of runs) {
        const updatedMs = run.updatedAt instanceof Date ? run.updatedAt.getTime() : 0;
        const recentLaunch = (run.state === 'pending' || run.state === 'claimed')
            && updatedMs > 0
            && now - updatedMs < PENDING_RUN_GRACE_MS;
        // When the session lookup fails, fail safe: treat existing runs as live and never mark them inactive.
        const isLive = sessionQueryFailed || activeSet.has(run.sessionId) || recentLaunch;
        if (isLive) {
            byMachine.set(run.machineId, (byMachine.get(run.machineId) ?? 0) + 1);
            byMachineEngine.set(`${run.machineId}:${run.engine}`, (byMachineEngine.get(`${run.machineId}:${run.engine}`) ?? 0) + 1);
        } else if (updatedMs > 0 && now - updatedMs >= PENDING_RUN_GRACE_MS) {
            staleSessionIds.push(run.sessionId);
        }
    }

    let reconciledCount = 0;
    if (!sessionQueryFailed && opts.reconcileStale !== false && staleSessionIds.length > 0 && typeof db.lmcDeviceRun?.updateMany === 'function') {
        const res = await db.lmcDeviceRun.updateMany({
            where: {
                sessionId: { in: staleSessionIds },
                state: { in: ['pending', 'claimed', 'active'] },
                updatedAt: { lt: new Date(now - PENDING_RUN_GRACE_MS) },
            },
            data: { state: 'inactive' },
        }).catch(() => ({ count: 0 }));
        reconciledCount = typeof res?.count === 'number' ? res.count : 0;
    }

    return { byMachine, byMachineEngine, reconciledCount };
}

export interface ClusterNodeEgressEngine {
    status: ClusterEgressStatus;
    latencyMs?: number;
    error?: string;
    label?: string;
}

export interface ClusterNodeEgress {
    overall: 'ok' | 'degraded' | 'unreachable' | 'unknown';
    checkedAt?: number;
    proxyConfigured?: boolean;
    label?: string;
    engines: Partial<Record<ClusterEngine, ClusterNodeEgressEngine>>;
}

export type ClusterSlotDriftStatus = 'ok' | 'warn' | 'blocked' | 'unlocked';
export type ClusterSlotEgressDrift = 'ok' | 'unbound' | 'mismatch' | 'unlocked';
export type ClusterSlotAccountDrift = 'ok' | 'mismatch' | 'missing' | 'unlocked';

export interface ClusterSlotEngineDrift {
    expectedPoolId?: string;
    actualPoolId?: string;
    accountLabel?: string;
    status: ClusterSlotAccountDrift;
    crossEgressCollision?: boolean;
    collisionHosts?: string[];
}

export interface ClusterCrossEgressCollision {
    engine: ClusterEngine;
    subscriptionPoolId: string;
    otherMachineIds: string[];
    otherMachineNames: string[];
    otherEgressLabels: string[];
}

export interface ClusterNodeSlotBindingEvaluation {
    locked: boolean;
    label?: string;
    enforceDriftGuard: boolean;
    lockedAt?: string;
    currentEgressId: string | null;
    currentEgressName: string | null;
    lockedEgressId: string | null;
    lockedEgressName: string | null;
    egressDrift: ClusterSlotEgressDrift;
    engineDrifts: Partial<Record<ClusterEngine, ClusterSlotEngineDrift>>;
    crossEgressCollisions: ClusterCrossEgressCollision[];
    driftStatus: ClusterSlotDriftStatus;
    driftReasons: string[];
    blockedEngines: ClusterEngine[];
}

export interface ClusterNode {
    machineId: string;
    ownerId: string;
    name: string;
    host?: string;
    hostKey?: string;
    platform: string;
    active: boolean;
    lastActiveAt: number;
    cliAvailability: Partial<Record<ClusterEngine, boolean>>;
    modelCatalogs: Partial<Record<ClusterEngine, unknown>>;
    concurrencyLimits?: { accountLimit: number; machineTotalLimit: number };
    memory?: { totalBytes: number; availableBytes: number };
    cpu?: { cores: number; usagePct: number; load1m?: number };
    pools: Partial<Record<ClusterEngine, { poolId?: string; sevenDayRemainingPct?: number; sevenDayResetsAt?: number; fiveHourRemainingPct?: number; fiveHourResetsAt?: number; activeSessions?: number; busyRequests?: number }>>;
    /** Optional human-readable subscription account labels reported by the host/quota cache. */
    accountLabels?: Partial<Record<ClusterEngine, string>>;
    externalHosts?: AccountQuotaExternalHostConcurrency[];
    egress?: ClusterNodeEgress;
    activeRuns: number;
    tags?: string[];
    /** Compute pool the machine belongs to; absent reads as `default`. */
    clusterPoolId?: string;
    /** Explicit subscription-slot host+egress+account binding lock and live drift evaluation. */
    slotBinding?: ClusterNodeSlotBindingEvaluation;
}

function rec(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function num(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

const SAFE_POOL_ID_RE = /^[A-Za-z0-9._-]{1,191}$/;

function parseTimestampMs(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        return value > 1e9 && value < 1e11 ? Math.round(value * 1000) : Math.round(value);
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = Date.parse(value.trim());
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return undefined;
}

/** Extracts 7d/5h remaining % and reset timestamps from either `AccountQuotaWindow` (`remaining`) or `UsageLimits` (`utilization` = % used). */
function windowsRemaining(raw: unknown): { sevenDayRemainingPct?: number; sevenDayResetsAt?: number; fiveHourRemainingPct?: number; fiveHourResetsAt?: number } {
    const obj = rec(raw);
    const out: { sevenDayRemainingPct?: number; sevenDayResetsAt?: number; fiveHourRemainingPct?: number; fiveHourResetsAt?: number } = {};
    const collect = (windows: unknown[]) => {
        for (const w of windows) {
            const win = rec(w);
            if (!win) continue;
            if (win.id === 'seven_day' && out.sevenDayResetsAt === undefined) {
                const resets = parseTimestampMs(win.resetsAt ?? win.resets_at);
                if (resets !== undefined) out.sevenDayResetsAt = resets;
            }
            if (win.id === 'five_hour' && out.fiveHourResetsAt === undefined) {
                const resets = parseTimestampMs(win.resetsAt ?? win.resets_at);
                if (resets !== undefined) out.fiveHourResetsAt = resets;
            }
            const rem = num(win.remaining);
            const used = num(win.utilization);
            const pct = rem !== undefined
                ? Math.max(0, Math.min(100, rem))
                : (used !== undefined ? Math.max(0, Math.min(100, 100 - used)) : undefined);
            if (pct === undefined) continue;
            if (win.id === 'seven_day' && out.sevenDayRemainingPct === undefined) out.sevenDayRemainingPct = pct;
            if (win.id === 'five_hour' && out.fiveHourRemainingPct === undefined) out.fiveHourRemainingPct = pct;
        }
    };
    if (Array.isArray(obj?.windows)) collect(obj!.windows as unknown[]);
    // Antigravity snapshots organize primary windows under `groups[].id === 'gemini'` (or first group);
    // fall back per field so a top-level partial window does not shadow the group's complementary window.
    if (
        (out.sevenDayRemainingPct === undefined
            || out.sevenDayResetsAt === undefined
            || out.fiveHourRemainingPct === undefined
            || out.fiveHourResetsAt === undefined)
        && Array.isArray(obj?.groups)
    ) {
        const groups = obj!.groups as unknown[];
        const geminiGroup = groups.find((g) => rec(g)?.id === 'gemini') ?? groups[0];
        const gObj = rec(geminiGroup);
        if (Array.isArray(gObj?.windows)) collect(gObj!.windows as unknown[]);
    }
    return out;
}

/** Extracts remaining % and reset timestamps per engine from a live `AccountQuotaSnapshot`. */
function snapshotQuotaByEngine(snapshot: AccountQuotaSnapshot | null | undefined): Partial<Record<ClusterEngine, { poolId?: string; sevenDayRemainingPct?: number; sevenDayResetsAt?: number; fiveHourRemainingPct?: number; fiveHourResetsAt?: number }>> {
    const out: Partial<Record<ClusterEngine, { poolId?: string; sevenDayRemainingPct?: number; sevenDayResetsAt?: number; fiveHourRemainingPct?: number; fiveHourResetsAt?: number }>> = {};
    if (!snapshot || !Array.isArray(snapshot.providers)) return out;
    for (const provider of snapshot.providers) {
        const eng = provider?.engine;
        if (eng !== 'claude' && eng !== 'codex' && eng !== 'agy') continue;
        const win = windowsRemaining(provider);
        const rawPool = (provider as { poolId?: unknown }).poolId;
        const poolId = typeof rawPool === 'string' && SAFE_POOL_ID_RE.test(rawPool) ? rawPool : undefined;
        if (poolId || win.sevenDayRemainingPct !== undefined || win.sevenDayResetsAt !== undefined || win.fiveHourRemainingPct !== undefined || win.fiveHourResetsAt !== undefined) {
            out[eng] = {
                ...(poolId ? { poolId } : {}),
                ...(win.sevenDayRemainingPct !== undefined ? { sevenDayRemainingPct: win.sevenDayRemainingPct } : {}),
                ...(win.sevenDayResetsAt !== undefined ? { sevenDayResetsAt: win.sevenDayResetsAt } : {}),
                ...(win.fiveHourRemainingPct !== undefined ? { fiveHourRemainingPct: win.fiveHourRemainingPct } : {}),
                ...(win.fiveHourResetsAt !== undefined ? { fiveHourResetsAt: win.fiveHourResetsAt } : {}),
            };
        }
    }
    return out;
}

/** Tolerant parser merging host `daemonState.clusterPools`, `metadata.cliAccounts[engine].poolId`, and live quota snapshots. */
export function parseClusterPools(
    daemonState: unknown,
    metadata?: unknown,
    liveQuotaSnapshot?: AccountQuotaSnapshot | null,
): ClusterNode['pools'] {
    const state = rec(daemonState);
    const meta = rec(metadata);
    const cliAccounts = rec(meta?.cliAccounts);
    const pools: ClusterNode['pools'] = {};
    const cluster = rec(state?.clusterPools);
    const quota = rec(state?.accountQuota);
    const liveByEngine = snapshotQuotaByEngine(liveQuotaSnapshot);
    for (const eng of SHARED_MACHINE_ENGINES) {
        const entry = rec(cluster?.[eng]);
        const cliSlot = rec(cliAccounts?.[eng]);
        const fromWindows = windowsRemaining(quota?.[eng]);
        const fromLive = liveByEngine[eng];
        const rawPool = entry?.poolId ?? cliSlot?.poolId ?? fromLive?.poolId;
        const poolId = typeof rawPool === 'string' && SAFE_POOL_ID_RE.test(rawPool) ? rawPool : undefined;
        const seven = num(entry?.sevenDayRemainingPct) ?? fromLive?.sevenDayRemainingPct ?? fromWindows.sevenDayRemainingPct;
        const sevenResetsAt = parseTimestampMs(entry?.sevenDayResetsAt) ?? fromLive?.sevenDayResetsAt ?? fromWindows.sevenDayResetsAt;
        const five = num(entry?.fiveHourRemainingPct) ?? fromLive?.fiveHourRemainingPct ?? fromWindows.fiveHourRemainingPct;
        const fiveResetsAt = parseTimestampMs(entry?.fiveHourResetsAt) ?? fromLive?.fiveHourResetsAt ?? fromWindows.fiveHourResetsAt;
        const activeSessions = num(entry?.activeSessions);
        const busyRequests = num(entry?.busyRequests);
        if (poolId || seven !== undefined || sevenResetsAt !== undefined || five !== undefined || fiveResetsAt !== undefined || activeSessions !== undefined || busyRequests !== undefined) {
            pools[eng] = {
                ...(poolId ? { poolId } : {}),
                ...(seven !== undefined ? { sevenDayRemainingPct: seven } : {}),
                ...(sevenResetsAt !== undefined ? { sevenDayResetsAt: sevenResetsAt } : {}),
                ...(five !== undefined ? { fiveHourRemainingPct: five } : {}),
                ...(fiveResetsAt !== undefined ? { fiveHourResetsAt: fiveResetsAt } : {}),
                ...(activeSessions !== undefined ? { activeSessions } : {}),
                ...(busyRequests !== undefined ? { busyRequests } : {}),
            };
        }
    }
    return pools;
}

/** Extracts physical hostKey, cross-center host active total, and sibling-center remote pool hosts from daemonState. */
export function parseClusterHostLoad(daemonState: unknown, metadata?: unknown): {
    hostKey?: string;
    hostActiveTotal?: number;
    externalHosts?: AccountQuotaExternalHostConcurrency[];
} {
    const state = rec(daemonState);
    const meta = rec(metadata);
    const cluster = rec(state?.clusterPools);

    let hostKey: string | undefined;
    if (typeof cluster?.hostKey === 'string' && HostConcurrencyKeySchema.safeParse(cluster.hostKey).success) {
        hostKey = cluster.hostKey;
    } else if (typeof meta?.platform === 'string' && meta.platform.trim() && typeof meta?.host === 'string' && meta.host.trim()) {
        hostKey = computeHostKey(meta.platform, meta.host);
    }

    const rawTotal = num(cluster?.hostActiveTotal);
    const hostActiveTotal = rawTotal !== undefined && Number.isInteger(rawTotal) && rawTotal >= 0
        ? Math.min(10_000, rawTotal)
        : undefined;

    const parsedExternal = AccountQuotaExternalHostConcurrencyListSchema.safeParse(cluster?.externalHosts);
    const externalHosts = parsedExternal.success && parsedExternal.data.length > 0 ? parsedExternal.data : undefined;

    return {
        ...(hostKey ? { hostKey } : {}),
        ...(hostActiveTotal !== undefined ? { hostActiveTotal } : {}),
        ...(externalHosts ? { externalHosts } : {}),
    };
}

const SAFE_EGRESS_ERROR_RE = /^[A-Za-z0-9._-]{1,64}$/;
const VALID_EGRESS_STATUS = new Set<ClusterEgressStatus>(['ok', 'degraded', 'unreachable', 'region_restricted', 'unknown']);

/**
 * Fuses live daemon egress probe (`daemonState.egressHealth`), live quota snapshot region flags,
 * and bound Traffic Egress apply status into a normalized per-engine egress view.
 * Tolerant of legacy agents that do not publish `egressHealth` (returns `'unknown'`).
 */
export function parseClusterEgress(opts: {
    daemonState: unknown;
    metadata?: unknown;
    liveQuotaSnapshot?: AccountQuotaSnapshot | null;
    trafficBinding?: MachineTrafficEgressBinding | null;
    trafficProfile?: StoredTrafficEgressProfile | null;
    cliAvailability?: Partial<Record<ClusterEngine, boolean>>;
    now?: number;
}): ClusterNodeEgress {
    const now = opts.now ?? Date.now();
    const state = rec(opts.daemonState);
    const meta = rec(opts.metadata);
    const cliAccounts = rec(meta?.cliAccounts);
    const rawHealth = rec(state?.egressHealth);
    const checkedAt = num(rawHealth?.checkedAt);
    const probeFresh = checkedAt !== undefined && now - checkedAt <= EGRESS_FRESH_MS && checkedAt <= now + 60_000;
    const rawEngines = probeFresh ? rec(rawHealth?.engines) : null;
    const proxyConfigured = probeFresh && typeof rawHealth?.proxyConfigured === 'boolean' ? rawHealth.proxyConfigured : undefined;

    const quotaRegionBlocked = new Set<ClusterEngine>();
    const quotaLabelByEngine: Partial<Record<ClusterEngine, string>> = {};
    if (opts.liveQuotaSnapshot && Array.isArray(opts.liveQuotaSnapshot.providers)) {
        for (const provider of opts.liveQuotaSnapshot.providers) {
            const eng = provider?.engine;
            if (eng !== 'claude' && eng !== 'codex' && eng !== 'agy') continue;
            if (typeof provider.egressLabel === 'string' && provider.egressLabel.trim()) {
                quotaLabelByEngine[eng] = provider.egressLabel.trim().slice(0, 48);
            }
            const capturedAt = typeof provider.capturedAt === 'number' ? provider.capturedAt : 0;
            if (provider.status === 'region_restricted' && capturedAt > 0 && now - capturedAt <= QUOTA_REGION_FRESH_MS) {
                quotaRegionBlocked.add(eng);
            }
        }
    }

    const hostLabel = opts.trafficProfile?.name?.trim() || undefined;
    const bindingFailed = opts.trafficBinding?.lastApplyStatus === 'failed';
    const engines: Partial<Record<ClusterEngine, ClusterNodeEgressEngine>> = {};

    for (const eng of SHARED_MACHINE_ENGINES) {
        const cliSlot = rec(cliAccounts?.[eng]);
        const engLabel = hostLabel
            ?? (typeof cliSlot?.egress === 'string' && cliSlot.egress.trim() ? cliSlot.egress.trim().slice(0, 48) : undefined)
            ?? quotaLabelByEngine[eng];
        const sample = rec(rawEngines?.[eng]);
        const rawStatus = typeof sample?.status === 'string' && VALID_EGRESS_STATUS.has(sample.status as ClusterEgressStatus)
            ? sample.status as ClusterEgressStatus
            : null;
        const latencyMs = num(sample?.latencyMs);
        const rawErr = typeof sample?.error === 'string' && SAFE_EGRESS_ERROR_RE.test(sample.error) ? sample.error : undefined;

        let status: ClusterEgressStatus = 'unknown';
        let error: string | undefined;
        if (quotaRegionBlocked.has(eng)) {
            status = 'region_restricted';
            error = 'quota_region_restricted';
        } else if (rawStatus && rawStatus !== 'unknown') {
            status = rawStatus;
            error = rawErr;
        } else if (bindingFailed) {
            status = 'degraded';
            error = 'egress_apply_failed';
        }

        engines[eng] = {
            status,
            ...(latencyMs !== undefined && latencyMs >= 0 ? { latencyMs: Math.round(latencyMs) } : {}),
            ...(error ? { error } : {}),
            ...(engLabel ? { label: engLabel } : {}),
        };
    }

    const activeEngines = SHARED_MACHINE_ENGINES.filter((eng) => opts.cliAvailability ? opts.cliAvailability[eng] === true : true);
    const scope = activeEngines.length > 0 ? activeEngines : [...SHARED_MACHINE_ENGINES];
    const statuses = scope.map((eng) => engines[eng]?.status ?? 'unknown');
    const hardDown = statuses.filter((s) => s === 'unreachable' || s === 'region_restricted');
    let overall: ClusterNodeEgress['overall'] = 'unknown';
    if (hardDown.length === statuses.length && statuses.length > 0) overall = 'unreachable';
    else if (hardDown.length > 0 || statuses.includes('degraded')) overall = 'degraded';
    else if (statuses.includes('ok')) overall = 'ok';

    const derivedLabel = hostLabel
        ?? Object.values(engines).map((e) => e?.label).find((l): l is string => Boolean(l));

    return {
        overall,
        ...(probeFresh && checkedAt !== undefined ? { checkedAt } : {}),
        ...(proxyConfigured !== undefined ? { proxyConfigured } : {}),
        ...(derivedLabel ? { label: derivedLabel } : {}),
        engines,
    };
}

function parseClusterAccountLabels(
    metadata: Record<string, unknown>,
    liveQuota?: AccountQuotaSnapshot | null,
): Partial<Record<ClusterEngine, string>> {
    const out: Partial<Record<ClusterEngine, string>> = {};
    const cliAccounts = rec(metadata.cliAccounts);
    for (const eng of SHARED_MACHINE_ENGINES) {
        const cliSlot = rec(cliAccounts?.[eng]);
        const fromMeta = typeof cliSlot?.label === 'string' && cliSlot.label.trim() ? cliSlot.label.trim().slice(0, 64) : undefined;
        if (fromMeta) out[eng] = fromMeta;
    }
    if (liveQuota && Array.isArray(liveQuota.providers)) {
        for (const provider of liveQuota.providers) {
            if (!provider || (provider.engine !== 'claude' && provider.engine !== 'codex' && provider.engine !== 'agy')) continue;
            if (out[provider.engine]) continue;
            const rawLabel = (provider as { accountLabel?: unknown }).accountLabel;
            if (typeof rawLabel === 'string' && rawLabel.trim()) {
                out[provider.engine] = rawLabel.trim().slice(0, 64);
            }
        }
    }
    return out;
}

/**
 * Evaluates subscription-slot host+egress+account binding locks and cross-egress account collisions
 * across a list of cluster nodes. Pure and deterministic so tests and live routes share one source of truth.
 */
export function evaluateClusterSlotBindings(
    nodes: readonly ClusterNode[],
    slotBindingsByMachine: Readonly<Record<string, ClusterMachineSlotBinding>>,
    trafficBindings: Readonly<Record<string, MachineTrafficEgressBinding>>,
    trafficProfilesById: ReadonlyMap<string, StoredTrafficEgressProfile>,
): Map<string, ClusterNodeSlotBindingEvaluation> {
    // Shared egress-key derivation used identically for peer indexing and self comparison
    // so bound vs unbound hosts sharing the same egress name never false-positive collide.
    const resolveEngineEgressIdentity = (
        node: ClusterNode,
        eng: ClusterEngine,
        binding: MachineTrafficEgressBinding | null,
        profile: StoredTrafficEgressProfile | null,
    ): { key: string; label: string } => {
        const label = profile?.name?.trim()
            || node.egress?.engines[eng]?.label?.trim()
            || node.egress?.label?.trim()
            || '';
        const key = label
            ? `label:${label.toLowerCase()}`
            : binding?.egressId
                ? `egress:${binding.egressId}`
                : '';
        return { key, label: label || binding?.egressId || '' };
    };

    type SlotHostRef = { machineId: string; machineName: string; egressKey: string; egressLabel: string };
    const activeBySub = new Map<string, SlotHostRef[]>();
    for (const node of nodes) {
        if (!node.active) continue;
        const binding = trafficBindings[node.machineId] ?? null;
        const profile = binding ? (trafficProfilesById.get(binding.egressId) ?? null) : null;
        for (const eng of SHARED_MACHINE_ENGINES) {
            if (!node.cliAvailability[eng]) continue;
            const subPoolId = node.pools[eng]?.poolId;
            if (!subPoolId) continue;
            const { key: egressKey, label: egressLabel } = resolveEngineEgressIdentity(node, eng, binding, profile);
            if (!egressKey) continue;
            const key = `${eng}:${subPoolId}`;
            const list = activeBySub.get(key) ?? [];
            list.push({
                machineId: node.machineId,
                machineName: node.name,
                egressKey,
                egressLabel: egressLabel || egressKey,
            });
            activeBySub.set(key, list);
        }
    }

    const out = new Map<string, ClusterNodeSlotBindingEvaluation>();
    for (const node of nodes) {
        const cfg = slotBindingsByMachine[node.machineId] ?? null;
        const trafficBinding = trafficBindings[node.machineId] ?? null;
        const currentProfile = trafficBinding ? (trafficProfilesById.get(trafficBinding.egressId) ?? null) : null;
        const currentEgressId = trafficBinding?.egressId ?? null;
        const currentEgressName = currentProfile?.name ?? node.egress?.label ?? null;
        const lockedEgressId = cfg?.lockedEgressId ?? null;
        const lockedEgressName = lockedEgressId ? (trafficProfilesById.get(lockedEgressId)?.name ?? lockedEgressId) : null;
        const expectedAccounts = cfg?.expectedAccounts ?? {};
        const locked = Boolean(lockedEgressId || Object.keys(expectedAccounts).length > 0);
        const enforceDriftGuard = cfg?.enforceDriftGuard === true;

        let egressDrift: ClusterSlotEgressDrift = 'unlocked';
        if (lockedEgressId) {
            if (!currentEgressId) egressDrift = 'unbound';
            else if (currentEgressId !== lockedEgressId) egressDrift = 'mismatch';
            else egressDrift = 'ok';
        }

        const driftReasons: string[] = [];
        if (egressDrift === 'unbound') driftReasons.push('egress_unbound');
        else if (egressDrift === 'mismatch') driftReasons.push('egress_mismatch');

        const engineDrifts: Partial<Record<ClusterEngine, ClusterSlotEngineDrift>> = {};
        const crossEgressCollisions: ClusterCrossEgressCollision[] = [];
        const blockedEngineSet = new Set<ClusterEngine>();

        if (enforceDriftGuard && (egressDrift === 'unbound' || egressDrift === 'mismatch')) {
            for (const eng of SHARED_MACHINE_ENGINES) blockedEngineSet.add(eng);
        }

        for (const eng of SHARED_MACHINE_ENGINES) {
            const expectedPoolId = expectedAccounts[eng];
            const actualPoolId = node.pools[eng]?.poolId;
            const accountLabel = node.accountLabels?.[eng];
            let status: ClusterSlotAccountDrift = 'unlocked';
            if (expectedPoolId) {
                if (!actualPoolId) {
                    status = 'missing';
                } else if (actualPoolId !== expectedPoolId) {
                    status = 'mismatch';
                    driftReasons.push(`account_mismatch:${eng}`);
                    if (enforceDriftGuard) blockedEngineSet.add(eng);
                } else {
                    status = 'ok';
                }
            }

            let crossCollision = false;
            let collisionHosts: string[] | undefined;
            const { key: selfEgressKey } = resolveEngineEgressIdentity(node, eng, trafficBinding, currentProfile);
            if (node.active && actualPoolId && selfEgressKey) {
                const peers = activeBySub.get(`${eng}:${actualPoolId}`) ?? [];
                const conflicting = peers.filter((p) => p.machineId !== node.machineId && p.egressKey !== selfEgressKey);
                if (conflicting.length > 0) {
                    crossCollision = true;
                    collisionHosts = conflicting.map((c) => c.machineName);
                    crossEgressCollisions.push({
                        engine: eng,
                        subscriptionPoolId: actualPoolId,
                        otherMachineIds: conflicting.map((c) => c.machineId),
                        otherMachineNames: conflicting.map((c) => c.machineName),
                        otherEgressLabels: Array.from(new Set(conflicting.map((c) => c.egressLabel))),
                    });
                    driftReasons.push(`cross_egress_collision:${eng}`);
                }
            }

            if (expectedPoolId || actualPoolId || accountLabel || crossCollision) {
                engineDrifts[eng] = {
                    ...(expectedPoolId ? { expectedPoolId } : {}),
                    ...(actualPoolId ? { actualPoolId } : {}),
                    ...(accountLabel ? { accountLabel } : {}),
                    status,
                    ...(crossCollision ? { crossEgressCollision: true, collisionHosts } : {}),
                };
            }
        }

        const hasHardDrift = egressDrift === 'unbound'
            || egressDrift === 'mismatch'
            || Object.values(engineDrifts).some((d) => d?.status === 'mismatch');
        const hasWarn = hasHardDrift
            || crossEgressCollisions.length > 0
            || Object.values(engineDrifts).some((d) => d?.status === 'missing');
        const driftStatus: ClusterSlotDriftStatus = blockedEngineSet.size > 0
            ? 'blocked'
            : hasWarn
                ? 'warn'
                : locked
                    ? 'ok'
                    : 'unlocked';

        out.set(node.machineId, {
            locked,
            ...(cfg?.label ? { label: cfg.label } : {}),
            enforceDriftGuard,
            ...(cfg?.lockedAt ? { lockedAt: cfg.lockedAt } : {}),
            currentEgressId,
            currentEgressName,
            lockedEgressId,
            lockedEgressName,
            egressDrift,
            engineDrifts,
            crossEgressCollisions,
            driftStatus,
            driftReasons: Array.from(new Set(driftReasons)),
            blockedEngines: Array.from(blockedEngineSet),
        });
    }
    return out;
}

/**
 * Loads `cluster`-mode machines owned by enabled admins, with decrypted live state.
 * - `poolIds` (non-null array) keeps machines in any of those compute pools.
 * - `poolId` (string) keeps machines in that single compute pool.
 * - `null` / omitted loads every pool (admins and system-wide monitors).
 */
export async function loadClusterNodes(opts: { poolId?: string | null; poolIds?: readonly string[] | null; reconcileStale?: boolean } = {}): Promise<ClusterNode[]> {
    const poolIdsByMachine = clusterStore.listMachinePoolIds();
    const filterPoolSet = Array.isArray(opts.poolIds)
        ? new Set(opts.poolIds)
        : typeof opts.poolId === 'string'
            ? new Set([opts.poolId])
            : null;
    const ids = filterPoolSet
        ? clusterStore.listClusterMachineIds().filter((id) => filterPoolSet.has(poolIdsByMachine[id] ?? DEFAULT_CLUSTER_POOL_ID))
        : clusterStore.listClusterMachineIds();
    if (ids.length === 0) return [];
    const machines = await db.machine.findMany({ where: { id: { in: ids }, dataEncryptionKey: { not: null } } });
    const owners = await db.account.findMany({
        where: { id: { in: Array.from(new Set(machines.map((m) => m.accountId))) }, role: 'admin', enabled: true },
        select: { id: true },
    });
    const adminOwners = new Set(owners.map((o) => o.id));
    const { byMachine: runsByMachine, byMachineEngine: runsByMachineEngine } = await loadLiveDeviceRunCounts({
        machineIds: ids,
        reconcileStale: opts.reconcileStale,
    });
    const cachedQuotaByMachine = getCachedTeamQuotaByMachine();
    const trafficBindings = trafficEgressStore.getAllBindings();
    const trafficProfilesById = new Map(trafficEgressStore.listEgresses().map((p) => [p.id, p]));
    const slotBindingsByMachine = clusterStore.listMachineSlotBindings(ids);
    const nodes: ClusterNode[] = [];
    for (const machine of machines) {
        if (!adminOwners.has(machine.accountId)) continue;
        let metadata: Record<string, unknown> = {};
        let daemonState: unknown = null;
        try {
            const decrypted = await db.$transaction(tx => lmcAuth.withResourceKey(
                tx,
                { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                key => {
                    const meta = decryptResourceJson(key, machine.metadata) as Record<string, unknown>;
                    let state: unknown = null;
                    if (machine.daemonState) {
                        try {
                            state = decryptResourceJson(key, machine.daemonState);
                        } catch {
                            state = null;
                        }
                    }
                    return { meta, state };
                },
            ));
            metadata = rec(decrypted.meta) ?? {};
            daemonState = decrypted.state;
        } catch {
            continue;
        }
        const availability = rec(metadata.cliAvailability);
        const catalogs = rec(metadata.modelCatalogs);
        const cliAvailability: ClusterNode['cliAvailability'] = {};
        const modelCatalogs: ClusterNode['modelCatalogs'] = {};
        for (const eng of SHARED_MACHINE_ENGINES) {
            cliAvailability[eng] = availability && typeof availability[eng] === 'boolean'
                ? availability[eng] === true
                : Boolean(catalogs?.[eng]);
            if (catalogs?.[eng] !== undefined) modelCatalogs[eng] = catalogs[eng];
        }
        const limits = rec(metadata.concurrencyLimits);
        const validLimit = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 200;
        const resources = rec(rec(daemonState)?.resources);
        const memory = rec(resources?.memory);
        const totalBytes = num(memory?.totalBytes) ?? 0;
        const availableBytes = num(memory?.availableBytes) ?? -1;
        const cpuRaw = rec(resources?.cpu);
        const cpuCores = num(cpuRaw?.cores), cpuUsage = num(cpuRaw?.usagePct), cpuLoad = num(cpuRaw?.load1m);
        const host = typeof metadata.host === 'string' && metadata.host.trim() ? metadata.host.trim() : undefined;
        const displayName = typeof metadata.displayName === 'string' && metadata.displayName.trim() ? metadata.displayName.trim() : undefined;
        const liveQuota = cachedQuotaByMachine.get(machine.id) ?? null;
        const binding = trafficBindings[machine.id] ?? null;
        const profile = binding ? (trafficProfilesById.get(binding.egressId) ?? null) : null;
        const parsedEgress = parseClusterEgress({
            daemonState,
            metadata,
            liveQuotaSnapshot: liveQuota,
            trafficBinding: binding,
            trafficProfile: profile,
            cliAvailability,
        });
        // Auto-heal an earlier session-raised `egress_unreachable` breaker once a newer daemon probe confirms `ok`.
        if (parsedEgress.checkedAt !== undefined) {
            for (const eng of SHARED_MACHINE_ENGINES) {
                if (parsedEgress.engines[eng]?.status === 'ok') {
                    clusterBreakers.clearIfOlderThan(engineBreakerKey(machine.id, eng), parsedEgress.checkedAt, ['egress_unreachable']);
                }
            }
        }
        const parsedPools = parseClusterPools(daemonState, metadata, liveQuota);
        const accountLabels = parseClusterAccountLabels(metadata, liveQuota);
        const hostLoad = parseClusterHostLoad(daemonState, metadata);
        const poolLiveSum = SHARED_MACHINE_ENGINES.reduce((sum, eng) => sum + (parsedPools[eng]?.activeSessions ?? 0), 0);
        const activeRuns = Math.max(
            runsByMachine.get(machine.id) ?? 0,
            hostLoad.hostActiveTotal ?? 0,
            poolLiveSum,
        );
        nodes.push({
            machineId: machine.id,
            ownerId: machine.accountId,
            name: displayName ?? host ?? machine.id.slice(0, 8),
            ...(host ? { host } : {}),
            ...(hostLoad.hostKey ? { hostKey: hostLoad.hostKey } : {}),
            platform: typeof metadata.platform === 'string' ? metadata.platform : '',
            active: machine.active && Date.now() - machine.lastActiveAt.getTime() < HEARTBEAT_FRESH_MS,
            lastActiveAt: machine.lastActiveAt.getTime(),
            cliAvailability,
            modelCatalogs,
            ...(limits && validLimit(limits.sharedAccount) && validLimit(limits.machineTotal)
                ? { concurrencyLimits: { accountLimit: limits.sharedAccount, machineTotalLimit: limits.machineTotal } }
                : {}),
            ...(totalBytes > 0 && availableBytes >= 0 ? { memory: { totalBytes, availableBytes } } : {}),
            ...(cpuCores !== undefined && cpuUsage !== undefined ? { cpu: { cores: cpuCores, usagePct: cpuUsage, ...(cpuLoad !== undefined ? { load1m: cpuLoad } : {}) } } : {}),
            pools: parsedPools,
            ...(Object.keys(accountLabels).length > 0 ? { accountLabels } : {}),
            ...(hostLoad.externalHosts ? { externalHosts: hostLoad.externalHosts } : {}),
            egress: parsedEgress,
            activeRuns,
            tags: clusterStore.getMachineTags(machine.id),
            clusterPoolId: poolIdsByMachine[machine.id] ?? clusterStore.getMachinePoolId(machine.id),
        });
    }
    // Backfill per-host activeSessions from center DB runs for legacy agents that do not publish clusterPools.
    for (const node of nodes) {
        for (const eng of SHARED_MACHINE_ENGINES) {
            const pool = node.pools[eng];
            if (!pool || pool.activeSessions !== undefined) continue;
            pool.activeSessions = runsByMachineEngine.get(`${node.machineId}:${eng}`) ?? 0;
        }
    }
    const slotEvals = evaluateClusterSlotBindings(nodes, slotBindingsByMachine, trafficBindings, trafficProfilesById);
    for (const node of nodes) {
        const evalResult = slotEvals.get(node.machineId);
        if (evalResult) node.slotBinding = evalResult;
    }
    return nodes.sort((a, b) => a.machineId.localeCompare(b.machineId));
}

function catalogIds(raw: unknown): string[] | null {
    const list = Array.isArray(raw) ? raw : Array.isArray(rec(raw)?.models) ? rec(raw)!.models as unknown[] : null;
    if (!list) return null;
    const ids = list
        .map((m) => (typeof m === 'string' ? m : typeof rec(m)?.id === 'string' ? rec(m)!.id as string : null))
        .filter((m): m is string => Boolean(m));
    return ids.length > 0 ? ids : null;
}

/** Aggregates pool-wide concurrency across direct cluster nodes and deduplicated sibling-center external hosts. */
export interface ClusterPoolLoadBreakdown {
    directActiveSessions: number;
    directBusyRequests: number;
    externalActiveSessions: number;
    externalBusyRequests: number;
    activeSessions: number;
    busyRequests: number;
}

export function aggregateClusterPoolLoadBreakdown(
    nodes: readonly ClusterNode[],
    engine: ClusterEngine,
): Map<string, ClusterPoolLoadBreakdown> {
    const directHostKeys = new Set<string>();
    const totals = new Map<string, {
        directActive: number;
        directBusy: number;
        externalActive: number;
        externalBusy: number;
        seenExternal: Set<string>;
    }>();

    for (const n of nodes) {
        if (!n.active) continue;
        if (n.hostKey) directHostKeys.add(n.hostKey);
        const pool = n.pools[engine];
        if (!pool?.poolId) continue;
        const acc = totals.get(pool.poolId) ?? {
            directActive: 0,
            directBusy: 0,
            externalActive: 0,
            externalBusy: 0,
            seenExternal: new Set<string>(),
        };
        acc.directActive += pool.activeSessions ?? 0;
        acc.directBusy += pool.busyRequests ?? 0;
        totals.set(pool.poolId, acc);
    }

    for (const n of nodes) {
        if (!n.active || !n.externalHosts?.length) continue;
        for (const ext of n.externalHosts) {
            if (directHostKeys.has(ext.hostKey)) continue;
            for (const c of ext.counts) {
                if (c.engine !== engine || !c.poolId) continue;
                const acc = totals.get(c.poolId);
                if (!acc || acc.seenExternal.has(ext.hostKey)) continue;
                acc.seenExternal.add(ext.hostKey);
                acc.externalActive += c.live;
                acc.externalBusy += c.busy;
            }
        }
    }

    const out = new Map<string, ClusterPoolLoadBreakdown>();
    for (const [poolId, acc] of totals.entries()) {
        const directActiveSessions = Math.min(10_000, acc.directActive);
        const directBusyRequests = Math.min(10_000, acc.directBusy);
        const externalActiveSessions = Math.min(10_000, acc.externalActive);
        const externalBusyRequests = Math.min(10_000, acc.externalBusy);
        out.set(poolId, {
            directActiveSessions,
            directBusyRequests,
            externalActiveSessions,
            externalBusyRequests,
            activeSessions: Math.min(10_000, directActiveSessions + externalActiveSessions),
            busyRequests: Math.min(10_000, directBusyRequests + externalBusyRequests),
        });
    }
    return out;
}

export function aggregateClusterPoolLoad(
    nodes: readonly ClusterNode[],
    engine: ClusterEngine,
): Map<string, { activeSessions: number; busyRequests: number }> {
    const out = new Map<string, { activeSessions: number; busyRequests: number }>();
    for (const [poolId, b] of aggregateClusterPoolLoadBreakdown(nodes, engine).entries()) {
        out.set(poolId, { activeSessions: b.activeSessions, busyRequests: b.busyRequests });
    }
    return out;
}

/** Converts nodes into scheduler candidates for `engine` from the perspective of `accountId`. */
export async function buildClusterCandidates(nodes: readonly ClusterNode[], engine: ClusterEngine, accountId: string): Promise<ClusterCandidate[]> {
    const machineIds = nodes.map((n) => n.machineId);
    const [{ byMachine }, policies] = await Promise.all([
        loadLiveDeviceRunCounts({
            machineIds,
            accountId,
            reconcileStale: false,
        }),
        machineIds.length > 0 && typeof db.lmcResourcePolicy?.findMany === 'function'
            ? db.lmcResourcePolicy.findMany({
                where: { kind: 'machine', resourceId: { in: machineIds } },
                include: { grants: { where: { accountId } } },
            }).catch(() => [])
            : Promise.resolve([]),
    ]);
    const policyByMachine = new Map<string, { ownerAccountId: string; actions: string[] }>();
    for (const p of policies as Array<{ resourceId?: string; ownerAccountId?: string; grants?: Array<{ actions?: unknown }> }>) {
        if (!p?.resourceId || !p?.ownerAccountId) continue;
        const rawActions = Array.isArray(p.grants?.[0]?.actions) ? (p.grants![0].actions as string[]) : [];
        policyByMachine.set(p.resourceId, { ownerAccountId: p.ownerAccountId, actions: rawActions });
    }
    const poolTotals = aggregateClusterPoolLoad(nodes, engine);
    return nodes.map((n) => {
        const pool = n.pools[engine];
        const poolAgg = pool?.poolId ? poolTotals.get(pool.poolId) : undefined;
        const policy = policyByMachine.get(n.machineId);
        const isOwner = n.ownerId === accountId;
        const hasExplicitGrant = Boolean(
            !isOwner
            && policy
            && policy.ownerAccountId === n.ownerId
            && policy.actions.includes('read')
            && canExecuteMachine(policy.actions),
        );
        const engineForbidden = hasExplicitGrant && !canExecuteMachineEngine(policy!.actions, engine);
        return {
            machineId: n.machineId,
            mode: 'cluster' as const,
            active: n.active,
            cliAvailability: n.cliAvailability,
            poolId: pool?.poolId ?? null,
            quota: {
                sevenDayRemainingPct: pool?.sevenDayRemainingPct ?? null,
                sevenDayResetsAt: pool?.sevenDayResetsAt ?? null,
                fiveHourRemainingPct: pool?.fiveHourRemainingPct ?? null,
                fiveHourResetsAt: pool?.fiveHourResetsAt ?? null,
            },
            poolActiveSessions: poolAgg?.activeSessions ?? pool?.activeSessions ?? 0,
            poolBusyRequests: poolAgg?.busyRequests ?? pool?.busyRequests ?? 0,
            machineActiveSessions: n.activeRuns,
            activeMachineTotal: n.activeRuns,
            maxMachineTotal: n.concurrencyLimits?.machineTotalLimit ?? 0,
            activeAccountOnMachine: byMachine.get(n.machineId) ?? 0,
            maxSharedAccount: n.concurrencyLimits?.accountLimit ?? 0,
            memory: n.memory ?? null,
            cpu: n.cpu ?? null,
            egress: n.egress?.engines[engine] ?? null,
            modelCatalog: catalogIds(n.modelCatalogs[engine]),
            tags: n.tags ?? [],
            clusterPoolId: n.clusterPoolId ?? DEFAULT_CLUSTER_POOL_ID,
            bindingDriftBlocked: Boolean(n.slotBinding?.blockedEngines.includes(engine)),
            ...(engineForbidden ? { engineForbidden: true } : {}),
        };
    });
}

/** Collects host affinity tags preferred by the account's currently enabled Marketplace MCPs. */
export function resolveAccountPreferredClusterTags(
    accountId: string,
    role: AccountRole,
    audienceCtx?: AccountAudienceContext | null,
): string[] {
    try {
        const view = marketplaceStore.getView(accountId, role, audienceCtx);
        const tags = new Set<string>();
        for (const item of view.items) {
            if (item.kind !== 'mcp' || !item.enabled) continue;
            const reqTags = item.mcp?.requiredHostTags;
            if (!Array.isArray(reqTags)) continue;
            for (const tag of reqTags) {
                const clean = tag.trim().toLowerCase();
                if (clean) tags.add(clean);
            }
        }
        return Array.from(tags);
    } catch {
        return [];
    }
}

/** Engines `accountId` may use across the cluster (admin: all; member: clusterAccess; else none). */
export async function resolveClusterAllowedEngines(accountId: string): Promise<SharedMachineEngine[]> {
    const account = await db.account.findUnique({ where: { id: accountId }, select: { enabled: true, role: true } });
    if (!account?.enabled) return [];
    if (account.role === 'admin') return [...SHARED_MACHINE_ENGINES];
    if (memberPolicyStore.isApprovalPending(accountId)) return [];
    const access = resolveEffectiveMemberPolicy(accountId, account.role as AccountRole).clusterAccess;
    return access.enabled ? SHARED_MACHINE_ENGINES.filter((e) => access.engines.includes(e)) : [];
}

export interface ClusterRebindResult {
    sessionId: string;
    machineId: string;
    previousMachineId: string;
    leaseEpoch: number;
    reason: Exclude<ClusterRebalanceReason, null> | 'manual';
}

/**
 * Evaluates and, when warranted, rebinds an idle cluster session to a better node and dispatches it.
 * Returns null when the session should stay on its current host (zero churn).
 * Dispatch failures trip `machine:<id>` (`start_failed`) and fall back to the next ranked node.
 */
export async function rebalanceClusterRun(input: {
    actorId: string;
    sessionId: string;
    force?: boolean;
    targetMachineId?: string;
    dispatch: (sessionId: string) => Promise<void>;
    patchMetadata: (sessionId: string, accountId: string, patch: Record<string, unknown>) => Promise<void>;
    syncPortableSsh?: (accountId: string, targetMachineId: string) => Promise<void>;
}): Promise<ClusterRebindResult | null> {
    const run = await db.lmcDeviceRun.findUnique({ where: { sessionId: input.sessionId } });
    if (!run) return null;
    const engine = run.engine as ClusterEngine;
    const session = await db.session.findUnique({ where: { id: input.sessionId }, select: { active: true, metadata: true, dataEncryptionKey: true, accountId: true } });
    if (!session?.dataEncryptionKey) return null;
    const metadata = await db.$transaction(tx => lmcAuth.withResourceKey(
        tx,
        { accountId: session.accountId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
        key => decryptResourceJson(key, session.metadata),
    )).catch(() => null) as Record<string, unknown> | null;
    const allowed = await resolveClusterAllowedEngines(run.accountId);
    const eligible = metadata?.clusterManaged === true
        || (clusterStore.getMachineMode(run.machineId) === 'cluster' && allowed.includes(engine));
    if (!eligible || !allowed.includes(engine)) {
        if (input.force) throw new AccessError(409, 'not_cluster_session', '该会话不属于动态算力集群');
        return null;
    }
    if (session.active && input.force) {
        throw new AccessError(409, 'session_active', '会话仍在运行，请先停止后再迁移节点');
    }
    if (session.active) return null;

    const runAccount = await db.account.findUnique({ where: { id: run.accountId }, select: { role: true } }).catch(() => null);
    const runAudienceCtx = await loadAccountAudienceContext(run.accountId).catch(() => null);
    const preferredTags = resolveAccountPreferredClusterTags(run.accountId, (runAccount?.role as AccountRole) ?? 'member', runAudienceCtx);
    // The session owner's authorized pool scope bounds every target, whoever asked for the move.
    const ownerPoolAccess = await resolveAccountClusterPoolAccess(run.accountId, runAccount?.role ?? 'member');
    const canFallback = !ownerPoolAccess.unrestricted
        && !ownerPoolAccess.allowedPoolIds?.includes(DEFAULT_CLUSTER_POOL_ID)
        && poolAllowsFallbackToDefault(ownerPoolAccess.primaryPoolId);
    const authorizedNodes = await loadClusterNodes(clusterPoolLoadOpts(ownerPoolAccess));
    let nodes = authorizedNodes;
    const authorizedCandidates = await buildClusterCandidates(authorizedNodes, engine, run.accountId);
    const settings = clusterStore.getSettings();
    const breakers = clusterBreakers.activeKeys();
    const launchMeta = rec(metadata?.sharedLaunch);
    const resolvedLaunchModes = resolveSharedRuntimeLaunchModes(metadata, launchMeta ?? {});
    const sessionModelMode = resolvedLaunchModes.modelMode ?? null;
    const currentMachinePoolId = clusterStore.getMachinePoolId(run.machineId);
    const currentOutsideAuthorizedPools = !ownerPoolAccess.unrestricted
        && !(ownerPoolAccess.allowedPoolIds?.includes(currentMachinePoolId) ?? false);
    const currentOnExtraPool = !ownerPoolAccess.unrestricted
        && ownerPoolAccess.primaryPoolId !== null
        && currentMachinePoolId !== ownerPoolAccess.primaryPoolId
        && ownerPoolAccess.extraPoolIds.includes(currentMachinePoolId);
    let ranked: string[];
    let reason: ClusterRebindResult['reason'];
    if (input.targetMachineId) {
        if (input.targetMachineId === run.machineId) {
            throw new AccessError(409, 'already_on_target', '会话当前已在该节点运行，无需重复迁移');
        }
        const inAuthorizedPools = isMachineInAccountPool(input.targetMachineId, ownerPoolAccess);
        if (!inAuthorizedPools) {
            if (!isMachineInAccountPool(input.targetMachineId, ownerPoolAccess, { allowFallback: true })) {
                throw clusterPoolForbidden();
            }
            // Emergency overflow target (`default`) is ONLY allowed while ALL authorized pools have 0 healthy nodes.
            const authSel = selectMultiPoolClusterHost({
                engine,
                candidates: authorizedCandidates,
                activeBreakers: breakers,
                settings,
                modelMode: sessionModelMode,
                preferredTags,
                primaryPoolId: ownerPoolAccess.primaryPoolId,
                extraPoolIds: ownerPoolAccess.extraPoolIds,
                routingMode: ownerPoolAccess.routingMode,
            });
            if (authSel.orderedRanked.length > 0) {
                throw clusterPoolForbidden();
            }
            const defaultNodes = await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID });
            nodes = [...authorizedNodes, ...defaultNodes.filter((d) => !authorizedNodes.some((p) => p.machineId === d.machineId))];
        }
        const targetNode = nodes.find((n) => n.machineId === input.targetMachineId);
        if (!targetNode) {
            throw new AccessError(404, 'cluster_node_not_found', '目标节点不在动态算力集群中');
        }
        if (!targetNode.active || !targetNode.cliAvailability[engine]) {
            throw new AccessError(409, 'target_unavailable', '目标节点当前离线或未就绪所选引擎');
        }
        if (targetNode.slotBinding?.blockedEngines.includes(engine)) {
            throw new AccessError(409, 'binding_drift_blocked', '目标订阅槽位存在出口或账号指纹漂移，已触发防串号拦断保护');
        }
        const targetEgressStatus = targetNode.egress?.engines[engine]?.status;
        if (targetEgressStatus === 'unreachable' || targetEgressStatus === 'region_restricted') {
            throw new AccessError(409, 'target_egress_unavailable', '目标节点所选引擎的网络出口不可达或地区受限');
        }
        ranked = [input.targetMachineId];
        reason = 'manual';
    } else if (currentOutsideAuthorizedPools) {
        // Historical session sits outside the member's authorized pools (department change, pool
        // revocation, or prior emergency overflow). Automatically migrate back into authorized pools.
        const authSel = selectMultiPoolClusterHost({
            engine,
            candidates: authorizedCandidates,
            activeBreakers: breakers,
            settings,
            modelMode: sessionModelMode,
            preferredTags,
            primaryPoolId: ownerPoolAccess.primaryPoolId,
            extraPoolIds: ownerPoolAccess.extraPoolIds,
            routingMode: ownerPoolAccess.routingMode,
        });
        if (authSel.orderedRanked.length > 0) {
            ranked = authSel.orderedRanked.map((r) => r.machineId);
            reason = 'pool_reassigned';
        } else if (canFallback) {
            const defaultNodes = await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID });
            const defaultCandidates = await buildClusterCandidates(defaultNodes, engine, run.accountId);
            const fallbackDecision = shouldRebalanceClusterSession({ engine, candidates: defaultCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
            if (fallbackDecision.rebalance && fallbackDecision.target) {
                nodes = defaultNodes;
                const sel = selectClusterHost({ engine, candidates: defaultCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
                ranked = [fallbackDecision.target.machineId, ...sel.ranked.map((r) => r.machineId).filter((id) => id !== fallbackDecision.target!.machineId && id !== run.machineId)];
                reason = currentMachinePoolId === DEFAULT_CLUSTER_POOL_ID
                    ? (fallbackDecision.reason ?? 'score_delta')
                    : 'pool_reassigned';
            } else if (input.force) {
                const best = selectClusterHost({ engine, candidates: defaultCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
                const peers = best.ranked.filter((r) => r.machineId !== run.machineId);
                if (peers.length === 0) throw new AccessError(409, 'no_cluster_node', '暂无其他健康的集群节点可迁移');
                nodes = defaultNodes;
                ranked = peers.map((p) => p.machineId);
                reason = 'manual';
            } else {
                return null;
            }
        } else if (input.force) {
            throw new AccessError(409, 'no_cluster_node', '所属算力池内暂无可用的健康节点');
        } else {
            return null;
        }
    } else if (!ownerPoolAccess.unrestricted && ownerPoolAccess.extraPoolIds.length > 0 && ownerPoolAccess.routingMode === 'primary_first') {
        const primaryCandidates = authorizedCandidates.filter((c) => (c.clusterPoolId ?? DEFAULT_CLUSTER_POOL_ID) === ownerPoolAccess.primaryPoolId);
        const extraCandidates = authorizedCandidates.filter((c) => ownerPoolAccess.extraPoolIds.includes(c.clusterPoolId ?? DEFAULT_CLUSTER_POOL_ID));
        const primarySel = selectClusterHost({ engine, candidates: primaryCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
        const candById = new Map(authorizedCandidates.map((c) => [c.machineId, c]));
        const primaryHealthyUnpressured = Boolean(
            primarySel.best
            && !isCandidatePressured(primarySel.best, candById.get(primarySel.best.machineId), settings),
        );
        if (currentOnExtraPool) {
            if (settings.rebalanceIdleSessions && primaryHealthyUnpressured) {
                ranked = primarySel.ranked.map((r) => r.machineId);
                reason = 'pool_reassigned';
            } else {
                const extraDecision = shouldRebalanceClusterSession({ engine, candidates: authorizedCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
                if (extraDecision.rebalance && extraDecision.target) {
                    const sel = selectMultiPoolClusterHost({
                        engine,
                        candidates: authorizedCandidates,
                        activeBreakers: breakers,
                        settings,
                        currentMachineId: run.machineId,
                        modelMode: sessionModelMode,
                        preferredTags,
                        primaryPoolId: ownerPoolAccess.primaryPoolId,
                        extraPoolIds: ownerPoolAccess.extraPoolIds,
                        routingMode: ownerPoolAccess.routingMode,
                    });
                    ranked = [extraDecision.target.machineId, ...sel.orderedRanked.map((r) => r.machineId).filter((id) => id !== extraDecision.target!.machineId && id !== run.machineId)];
                    reason = extraDecision.reason ?? 'score_delta';
                } else if (extraDecision.currentFailure && canFallback) {
                    const defaultNodes = await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID });
                    const defaultCandidates = await buildClusterCandidates(defaultNodes, engine, run.accountId);
                    const fallbackSel = selectClusterHost({ engine, candidates: defaultCandidates, activeBreakers: breakers, settings, modelMode: sessionModelMode, preferredTags });
                    if (fallbackSel.ranked.length > 0) {
                        nodes = defaultNodes;
                        ranked = fallbackSel.ranked.map((r) => r.machineId);
                        reason = 'current_unhealthy';
                    } else if (input.force) {
                        throw new AccessError(409, 'no_cluster_node', '暂无其他健康的集群节点可迁移');
                    } else {
                        return null;
                    }
                } else if (input.force) {
                    const best = selectClusterHost({ engine, candidates: authorizedCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
                    const peers = best.ranked.filter((r) => r.machineId !== run.machineId);
                    if (peers.length === 0) throw new AccessError(409, 'no_cluster_node', '暂无其他健康的集群节点可迁移');
                    ranked = peers.map((p) => p.machineId);
                    reason = 'manual';
                } else {
                    return null;
                }
            }
        } else {
            const primaryDecision = shouldRebalanceClusterSession({ engine, candidates: primaryCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
            if (primaryDecision.rebalance && primaryDecision.target) {
                ranked = [primaryDecision.target.machineId, ...primarySel.ranked.map((r) => r.machineId).filter((id) => id !== primaryDecision.target!.machineId && id !== run.machineId)];
                reason = primaryDecision.reason ?? 'score_delta';
            } else {
                const currentScored = primarySel.ranked.find((r) => r.machineId === run.machineId);
                const currentPressured = Boolean(
                    primaryDecision.currentFailure
                    || (currentScored && isCandidatePressured(currentScored, candById.get(run.machineId), settings)),
                );
                const extraSel = selectClusterHost({ engine, candidates: extraCandidates, activeBreakers: breakers, settings, modelMode: sessionModelMode, preferredTags });
                const extraHealthyUnpressured = Boolean(
                    extraSel.best
                    && !isCandidatePressured(extraSel.best, candById.get(extraSel.best.machineId), settings)
                    && (
                        Boolean(primaryDecision.currentFailure)
                        || !currentScored
                        || currentScored.quotaPct >= settings.lowQuotaFloorPct
                        || extraSel.best.quotaPct >= settings.rebalancePeerMinQuotaPct
                    ),
                );
                if (primaryDecision.currentFailure && extraSel.ranked.length > 0) {
                    ranked = extraSel.ranked.map((r) => r.machineId);
                    reason = 'current_unhealthy';
                } else if (settings.rebalanceIdleSessions && currentPressured && extraHealthyUnpressured) {
                    ranked = extraSel.ranked.map((r) => r.machineId);
                    reason = currentScored && currentScored.quotaPct < settings.lowQuotaFloorPct ? 'quota_pressure' : 'hardware_pressure';
                } else if (primaryDecision.currentFailure && canFallback) {
                    const defaultNodes = await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID });
                    const defaultCandidates = await buildClusterCandidates(defaultNodes, engine, run.accountId);
                    const fallbackSel = selectClusterHost({ engine, candidates: defaultCandidates, activeBreakers: breakers, settings, modelMode: sessionModelMode, preferredTags });
                    if (fallbackSel.ranked.length > 0) {
                        nodes = defaultNodes;
                        ranked = fallbackSel.ranked.map((r) => r.machineId);
                        reason = 'current_unhealthy';
                    } else if (input.force) {
                        throw new AccessError(409, 'no_cluster_node', '暂无其他健康的集群节点可迁移');
                    } else {
                        return null;
                    }
                } else if (input.force) {
                    const best = selectClusterHost({ engine, candidates: authorizedCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
                    const peers = best.ranked.filter((r) => r.machineId !== run.machineId);
                    if (peers.length === 0) throw new AccessError(409, 'no_cluster_node', '暂无其他健康的集群节点可迁移');
                    ranked = peers.map((p) => p.machineId);
                    reason = 'manual';
                } else {
                    return null;
                }
            }
        }
    } else {
        const decision = shouldRebalanceClusterSession({ engine, candidates: authorizedCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
        if (!decision.rebalance || !decision.target) {
            if (decision.currentFailure && canFallback) {
                const defaultNodes = await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID });
                const defaultCandidates = await buildClusterCandidates(defaultNodes, engine, run.accountId);
                const fallbackSel = selectClusterHost({ engine, candidates: defaultCandidates, activeBreakers: breakers, settings, modelMode: sessionModelMode, preferredTags });
                if (fallbackSel.ranked.length > 0) {
                    nodes = defaultNodes;
                    ranked = fallbackSel.ranked.map((r) => r.machineId);
                    reason = 'current_unhealthy';
                } else if (input.force) {
                    throw new AccessError(409, 'no_cluster_node', '暂无其他健康的集群节点可迁移');
                } else {
                    return null;
                }
            } else if (input.force) {
                const best = selectClusterHost({ engine, candidates: authorizedCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
                const peers = best.ranked.filter((r) => r.machineId !== run.machineId);
                if (peers.length === 0) throw new AccessError(409, 'no_cluster_node', '暂无其他健康的集群节点可迁移');
                ranked = peers.map((p) => p.machineId);
                reason = 'manual';
            } else {
                return null;
            }
        } else {
            const sel = selectClusterHost({ engine, candidates: authorizedCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
            ranked = [decision.target.machineId, ...sel.ranked.map((r) => r.machineId).filter((id) => id !== decision.target!.machineId && id !== run.machineId)];
            reason = decision.reason ?? 'score_delta';
        }
    }

    const previousMachineId = run.machineId;
    const previousHostOwnerId = run.hostOwnerId;
    const previousHost = typeof metadata?.host === 'string' ? metadata.host : undefined;
    const previousPath = typeof metadata?.path === 'string' ? metadata.path : undefined;
    const previousRebalancedFrom = metadata?.clusterRebalancedFrom;
    const previousRebalancedAt = metadata?.clusterRebalancedAt;
    const previousRebalanceReason = metadata?.clusterRebalanceReason;
    let lastError: unknown = null;
    let mutated = false;
    let succeeded = false;
    try {
        for (const targetId of ranked.slice(0, 3)) {
            const node = nodes.find((n) => n.machineId === targetId);
            if (!node) continue;
            const vault = (() => {
                try {
                    return readVaultMeta(input.sessionId);
                } catch {
                    return null;
                }
            })();
            const metaEpoch = typeof metadata?.clusterLeaseEpoch === 'number' ? metadata.clusterLeaseEpoch : 0;
            const nextEpoch = Math.max(metaEpoch, vault?.leaseEpoch ?? 0) + 1;
            const rebound = await accessTransaction(async tx => {
                await requireSessionAction(tx, input.actorId, input.sessionId, 'send');
                const fresh = await tx.lmcDeviceRun.findUnique({ where: { sessionId: input.sessionId } });
                if (!fresh || fresh.accountId !== run.accountId) {
                    throw new AccessError(409, 'run_changed', '会话状态已变化，请刷新后重试');
                }
                const target = await tx.machine.findUnique({ where: { id: targetId } });
                if (!target?.dataEncryptionKey) throw new AccessError(409, 'legacy_machine', '目标节点不可用');
                await tx.lmcDeviceRun.update({
                    where: { sessionId: input.sessionId },
                    data: { machineId: targetId, hostOwnerId: target.accountId, state: 'pending', launchId: randomUUID() },
                });
                await tx.lmcAccessAudit.create({
                    data: {
                        actorId: input.actorId,
                        kind: 'session',
                        targetId: input.sessionId,
                        action: 'cluster.session.rebalance',
                        before: { machineId: previousMachineId },
                        after: { machineId: targetId, leaseEpoch: nextEpoch, reason },
                    },
                });
                return true;
            });
            if (!rebound) continue;
            mutated = true;
            // Advance vault leaseEpoch strictly AFTER the DB rebind transaction commits.
            const leaseEpoch = advanceClusterLease(input.sessionId, targetId, nextEpoch);
            await input.patchMetadata(input.sessionId, run.accountId, {
                machineId: targetId,
                host: node.host ?? node.name,
                path: undefined,
                clusterManaged: true,
                clusterLeaseEpoch: leaseEpoch,
                clusterRebalancedFrom: previousMachineId,
                clusterRebalancedAt: Date.now(),
                clusterRebalanceReason: reason,
            }).catch(() => {});
            await input.syncPortableSsh?.(run.accountId, targetId).catch(() => {});
            try {
                await input.dispatch(input.sessionId);
                succeeded = true;
                return { sessionId: input.sessionId, machineId: targetId, previousMachineId, leaseEpoch, reason };
            } catch (error) {
                lastError = error;
                clusterBreakers.record({ kind: 'start_failed', machineId: targetId });
            }
        }
        if (lastError) throw lastError;
        return null;
    } finally {
        if (mutated && !succeeded) {
            // Roll back DB run + metadata (including rebalance pill fields) even if a later attempt's tx threw.
            await db.lmcDeviceRun.updateMany({
                where: { sessionId: input.sessionId },
                data: { machineId: previousMachineId, hostOwnerId: previousHostOwnerId, state: 'inactive', launchId: randomUUID() },
            }).catch(() => {});
            await input.patchMetadata(input.sessionId, run.accountId, {
                machineId: previousMachineId,
                host: previousHost,
                path: previousPath,
                clusterRebalancedFrom: previousRebalancedFrom,
                clusterRebalancedAt: previousRebalancedAt,
                clusterRebalanceReason: previousRebalanceReason,
            }).catch(() => {});
        }
    }
}
