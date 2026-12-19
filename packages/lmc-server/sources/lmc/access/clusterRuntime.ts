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
import { AccessError, SHARED_MACHINE_ENGINES, type AccountRole, type SharedMachineEngine } from './policy';
import { decryptResourceJson } from './resourceCrypto';
import { clusterStore, DEFAULT_CLUSTER_POOL_ID } from './clusterStore';
import { clusterPoolForbidden, isMachineInAccountPool, poolAllowsFallbackToDefault, resolveAccountClusterPoolId } from './clusterPools';
import { marketplaceStore } from '../marketplace/store';
import {
    clusterBreakers,
    engineBreakerKey,
    shouldRebalanceClusterSession,
    selectClusterHost,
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
    const activeSessions = await db.session.findMany({
        where: { id: { in: sessionIds }, active: true },
        select: { id: true },
    }).catch(() => [] as Array<{ id: string }>);
    const activeSet = new Set(activeSessions.map((s) => s.id));

    const staleSessionIds: string[] = [];
    for (const run of runs) {
        const updatedMs = run.updatedAt instanceof Date ? run.updatedAt.getTime() : 0;
        const recentLaunch = (run.state === 'pending' || run.state === 'claimed')
            && updatedMs > 0
            && now - updatedMs < PENDING_RUN_GRACE_MS;
        const isLive = activeSet.has(run.sessionId) || recentLaunch;
        if (isLive) {
            byMachine.set(run.machineId, (byMachine.get(run.machineId) ?? 0) + 1);
            byMachineEngine.set(`${run.machineId}:${run.engine}`, (byMachineEngine.get(`${run.machineId}:${run.engine}`) ?? 0) + 1);
        } else if (updatedMs > 0 && now - updatedMs >= PENDING_RUN_GRACE_MS) {
            staleSessionIds.push(run.sessionId);
        }
    }

    let reconciledCount = 0;
    if (opts.reconcileStale !== false && staleSessionIds.length > 0 && typeof db.lmcDeviceRun?.updateMany === 'function') {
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
    pools: Partial<Record<ClusterEngine, { poolId?: string; sevenDayRemainingPct?: number; sevenDayResetsAt?: number; fiveHourRemainingPct?: number; activeSessions?: number; busyRequests?: number }>>;
    externalHosts?: AccountQuotaExternalHostConcurrency[];
    egress?: ClusterNodeEgress;
    activeRuns: number;
    tags?: string[];
    /** Compute pool the machine belongs to; absent reads as `default`. */
    clusterPoolId?: string;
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

/** Extracts 7d/5h remaining % and 7d reset timestamp from either `AccountQuotaWindow` (`remaining`) or `UsageLimits` (`utilization` = % used). */
function windowsRemaining(raw: unknown): { sevenDayRemainingPct?: number; sevenDayResetsAt?: number; fiveHourRemainingPct?: number } {
    const obj = rec(raw);
    const out: { sevenDayRemainingPct?: number; sevenDayResetsAt?: number; fiveHourRemainingPct?: number } = {};
    const collect = (windows: unknown[]) => {
        for (const w of windows) {
            const win = rec(w);
            if (!win) continue;
            if (win.id === 'seven_day' && out.sevenDayResetsAt === undefined) {
                const resets = parseTimestampMs(win.resetsAt ?? win.resets_at);
                if (resets !== undefined) out.sevenDayResetsAt = resets;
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
    // Antigravity snapshots organize primary windows under `groups[].id === 'gemini'` (or first group).
    if (out.sevenDayRemainingPct === undefined && out.fiveHourRemainingPct === undefined && Array.isArray(obj?.groups)) {
        const groups = obj!.groups as unknown[];
        const geminiGroup = groups.find((g) => rec(g)?.id === 'gemini') ?? groups[0];
        const gObj = rec(geminiGroup);
        if (Array.isArray(gObj?.windows)) collect(gObj!.windows as unknown[]);
    }
    return out;
}

/** Extracts remaining % and weekly reset timestamp per engine from a live `AccountQuotaSnapshot`. */
function snapshotQuotaByEngine(snapshot: AccountQuotaSnapshot | null | undefined): Partial<Record<ClusterEngine, { poolId?: string; sevenDayRemainingPct?: number; sevenDayResetsAt?: number; fiveHourRemainingPct?: number }>> {
    const out: Partial<Record<ClusterEngine, { poolId?: string; sevenDayRemainingPct?: number; sevenDayResetsAt?: number; fiveHourRemainingPct?: number }>> = {};
    if (!snapshot || !Array.isArray(snapshot.providers)) return out;
    for (const provider of snapshot.providers) {
        const eng = provider?.engine;
        if (eng !== 'claude' && eng !== 'codex' && eng !== 'agy') continue;
        const win = windowsRemaining(provider);
        const rawPool = (provider as { poolId?: unknown }).poolId;
        const poolId = typeof rawPool === 'string' && SAFE_POOL_ID_RE.test(rawPool) ? rawPool : undefined;
        if (poolId || win.sevenDayRemainingPct !== undefined || win.sevenDayResetsAt !== undefined || win.fiveHourRemainingPct !== undefined) {
            out[eng] = {
                ...(poolId ? { poolId } : {}),
                ...(win.sevenDayRemainingPct !== undefined ? { sevenDayRemainingPct: win.sevenDayRemainingPct } : {}),
                ...(win.sevenDayResetsAt !== undefined ? { sevenDayResetsAt: win.sevenDayResetsAt } : {}),
                ...(win.fiveHourRemainingPct !== undefined ? { fiveHourRemainingPct: win.fiveHourRemainingPct } : {}),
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
        const activeSessions = num(entry?.activeSessions);
        const busyRequests = num(entry?.busyRequests);
        if (poolId || seven !== undefined || sevenResetsAt !== undefined || five !== undefined || activeSessions !== undefined || busyRequests !== undefined) {
            pools[eng] = {
                ...(poolId ? { poolId } : {}),
                ...(seven !== undefined ? { sevenDayRemainingPct: seven } : {}),
                ...(sevenResetsAt !== undefined ? { sevenDayResetsAt: sevenResetsAt } : {}),
                ...(five !== undefined ? { fiveHourRemainingPct: five } : {}),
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

/**
 * Loads every `cluster`-mode machine owned by an enabled admin, with decrypted live state.
 * A non-null `poolId` keeps only the machines of that compute pool (what a member may see and
 * run on); `null` / omitted loads every pool (admins and system-wide monitors).
 */
export async function loadClusterNodes(opts: { poolId?: string | null } = {}): Promise<ClusterNode[]> {
    const poolIds = clusterStore.listMachinePoolIds();
    const ids = typeof opts.poolId === 'string'
        ? clusterStore.listClusterMachineIds().filter((id) => poolIds[id] === opts.poolId)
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
    });
    const cachedQuotaByMachine = getCachedTeamQuotaByMachine();
    const trafficBindings = trafficEgressStore.getAllBindings();
    const trafficProfilesById = new Map(trafficEgressStore.listEgresses().map((p) => [p.id, p]));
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
            ...(hostLoad.externalHosts ? { externalHosts: hostLoad.externalHosts } : {}),
            egress: parsedEgress,
            activeRuns,
            tags: clusterStore.getMachineTags(machine.id),
            clusterPoolId: poolIds[machine.id] ?? clusterStore.getMachinePoolId(machine.id),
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
export function aggregateClusterPoolLoad(
    nodes: readonly ClusterNode[],
    engine: ClusterEngine,
): Map<string, { activeSessions: number; busyRequests: number }> {
    const directHostKeys = new Set<string>();
    const totals = new Map<string, { activeSessions: number; busyRequests: number; seenExternal: Set<string> }>();

    for (const n of nodes) {
        if (!n.active) continue;
        if (n.hostKey) directHostKeys.add(n.hostKey);
        const pool = n.pools[engine];
        if (!pool?.poolId) continue;
        const acc = totals.get(pool.poolId) ?? { activeSessions: 0, busyRequests: 0, seenExternal: new Set<string>() };
        acc.activeSessions += pool.activeSessions ?? 0;
        acc.busyRequests += pool.busyRequests ?? 0;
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
                acc.activeSessions += c.live;
                acc.busyRequests += c.busy;
            }
        }
    }

    const out = new Map<string, { activeSessions: number; busyRequests: number }>();
    for (const [poolId, acc] of totals.entries()) {
        out.set(poolId, {
            activeSessions: Math.min(10_000, acc.activeSessions),
            busyRequests: Math.min(10_000, acc.busyRequests),
        });
    }
    return out;
}

/** Converts nodes into scheduler candidates for `engine` from the perspective of `accountId`. */
export async function buildClusterCandidates(nodes: readonly ClusterNode[], engine: ClusterEngine, accountId: string): Promise<ClusterCandidate[]> {
    const { byMachine } = await loadLiveDeviceRunCounts({
        machineIds: nodes.map((n) => n.machineId),
        accountId,
        reconcileStale: false,
    });
    const poolTotals = aggregateClusterPoolLoad(nodes, engine);
    return nodes.map((n) => {
        const pool = n.pools[engine];
        const poolAgg = pool?.poolId ? poolTotals.get(pool.poolId) : undefined;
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
        };
    });
}

/** Collects host affinity tags preferred by the account's currently enabled Marketplace MCPs. */
export function resolveAccountPreferredClusterTags(accountId: string, role: AccountRole): string[] {
    try {
        const view = marketplaceStore.getView(accountId, role);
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
    const preferredTags = resolveAccountPreferredClusterTags(run.accountId, (runAccount?.role as AccountRole) ?? 'member');
    // The session owner's pool bounds every target, whoever asked for the move.
    const ownerPoolId = await resolveAccountClusterPoolId(run.accountId, runAccount?.role ?? 'member');
    const canFallback = poolAllowsFallbackToDefault(ownerPoolId);
    const primaryNodes = await loadClusterNodes({ poolId: ownerPoolId });
    let nodes = primaryNodes;
    const primaryCandidates = await buildClusterCandidates(primaryNodes, engine, run.accountId);
    const settings = clusterStore.getSettings();
    const breakers = clusterBreakers.activeKeys();
    const launchMeta = rec(metadata?.sharedLaunch);
    const resolvedLaunchModes = resolveSharedRuntimeLaunchModes(metadata, launchMeta ?? {});
    const sessionModelMode = resolvedLaunchModes.modelMode ?? null;
    const currentMachinePoolId = clusterStore.getMachinePoolId(run.machineId);
    const currentOutsidePrimaryPool = ownerPoolId !== null && currentMachinePoolId !== ownerPoolId;
    let ranked: string[];
    let reason: ClusterRebindResult['reason'];
    if (input.targetMachineId) {
        if (input.targetMachineId === run.machineId) {
            throw new AccessError(409, 'already_on_target', '会话当前已在该节点运行，无需重复迁移');
        }
        const inPrimaryPool = isMachineInAccountPool(input.targetMachineId, ownerPoolId);
        if (!inPrimaryPool) {
            if (!isMachineInAccountPool(input.targetMachineId, ownerPoolId, { allowFallback: true })) {
                throw clusterPoolForbidden();
            }
            // Emergency overflow target (`default`) is ONLY allowed while primary pool has 0 healthy nodes.
            const primarySel = selectClusterHost({ engine, candidates: primaryCandidates, activeBreakers: breakers, settings, modelMode: sessionModelMode, preferredTags });
            if (primarySel.ranked.length > 0) {
                throw clusterPoolForbidden();
            }
            const defaultNodes = await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID });
            nodes = [...primaryNodes, ...defaultNodes.filter((d) => !primaryNodes.some((p) => p.machineId === d.machineId))];
        }
        const targetNode = nodes.find((n) => n.machineId === input.targetMachineId);
        if (!targetNode) {
            throw new AccessError(404, 'cluster_node_not_found', '目标节点不在动态算力集群中');
        }
        if (!targetNode.active || !targetNode.cliAvailability[engine]) {
            throw new AccessError(409, 'target_unavailable', '目标节点当前离线或未就绪所选引擎');
        }
        const targetEgressStatus = targetNode.egress?.engines[engine]?.status;
        if (targetEgressStatus === 'unreachable' || targetEgressStatus === 'region_restricted') {
            throw new AccessError(409, 'target_egress_unavailable', '目标节点所选引擎的网络出口不可达或地区受限');
        }
        ranked = [input.targetMachineId];
        reason = 'manual';
    } else if (currentOutsidePrimaryPool) {
        // v2.10.72: Historical session sits outside the member's resolved primary pool (department change,
        // pool reassignment, or prior overflow to `default`). Automatically migrate back into the primary
        // pool whenever any healthy node is available there.
        const primarySel = selectClusterHost({ engine, candidates: primaryCandidates, activeBreakers: breakers, settings, modelMode: sessionModelMode, preferredTags });
        if (primarySel.ranked.length > 0) {
            ranked = primarySel.ranked.map((r) => r.machineId);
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
    } else {
        const decision = shouldRebalanceClusterSession({ engine, candidates: primaryCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
        if (!decision.rebalance || !decision.target) {
            // If current primary host is unhealthy and no healthy primary peer exists, overflow to `default` if permitted.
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
                const best = selectClusterHost({ engine, candidates: primaryCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
                const peers = best.ranked.filter((r) => r.machineId !== run.machineId);
                if (peers.length === 0) throw new AccessError(409, 'no_cluster_node', '暂无其他健康的集群节点可迁移');
                ranked = peers.map((p) => p.machineId);
                reason = 'manual';
            } else {
                return null;
            }
        } else {
            const sel = selectClusterHost({ engine, candidates: primaryCandidates, activeBreakers: breakers, settings, currentMachineId: run.machineId, modelMode: sessionModelMode, preferredTags });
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
