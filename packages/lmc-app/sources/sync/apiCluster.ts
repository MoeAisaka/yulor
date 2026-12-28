/**
 * Typed client for the dynamic compute-cluster API
 * (docs/specs/compute-cluster-rebalance.md, section 4.2).
 */
import {
    accountRequest,
    type AccountRole,
    type ClusterMultiPoolMode,
    type MachineRevocationDrainSummary,
    type SharedMachinesClusterSummary,
} from './apiAccounts';
import type { SharedMachineEngine } from '@/utils/lmc/machineEngineGrants';

export type { ClusterMultiPoolMode } from './apiAccounts';

export type MachineClusterMode = 'pinned' | 'cluster';

export type ClusterSettings = {
    rebalanceIdleSessions: boolean;
    lowQuotaFloorPct: number;
    rebalancePeerMinQuotaPct: number;
    rebalanceScoreDelta: number;
    /** Default for members with extra pools and no mode of their own; absent on older servers. */
    multiPoolRoutingMode?: ClusterMultiPoolMode;
};

export type ClusterSlotDriftStatus = 'ok' | 'warn' | 'blocked' | 'unlocked';
export type ClusterSlotEgressDrift = 'ok' | 'unbound' | 'mismatch' | 'unlocked';
export type ClusterSlotAccountDrift = 'ok' | 'mismatch' | 'missing' | 'unlocked';

export type ClusterSlotEngineDrift = {
    expectedPoolId?: string;
    actualPoolId?: string;
    accountLabel?: string;
    status: ClusterSlotAccountDrift;
    crossEgressCollision?: boolean;
    collisionHosts?: string[];
};

/** One subscription in use behind different egresses at the same time. */
export type ClusterCrossEgressCollision = {
    engine: SharedMachineEngine;
    subscriptionPoolId: string;
    otherMachineIds: string[];
    otherMachineNames: string[];
    otherEgressLabels: string[];
};

/** A host's subscription-slot lock compared with what the host runs right now. */
export type ClusterNodeSlotBindingEvaluation = {
    locked: boolean;
    label?: string;
    enforceDriftGuard: boolean;
    lockedAt?: string;
    currentEgressId: string | null;
    currentEgressName: string | null;
    lockedEgressId: string | null;
    lockedEgressName: string | null;
    egressDrift: ClusterSlotEgressDrift;
    engineDrifts: Partial<Record<SharedMachineEngine, ClusterSlotEngineDrift>>;
    crossEgressCollisions: ClusterCrossEgressCollision[];
    driftStatus: ClusterSlotDriftStatus;
    driftReasons: string[];
    /** Engines the drift guard keeps new sessions away from. */
    blockedEngines: SharedMachineEngine[];
};

/** The stored lock, as the binding endpoints return it. */
export type ClusterMachineSlotBinding = {
    label?: string;
    lockedEgressId?: string;
    expectedAccounts?: Partial<Record<SharedMachineEngine, string>>;
    enforceDriftGuard?: boolean;
    lockedAt?: string;
    lockedBy?: string;
};

/** Omitted fields keep their stored value; null clears them. */
export type ClusterMachineSlotBindingPatch = {
    label?: string | null;
    lockedEgressId?: string | null;
    expectedAccounts?: Partial<Record<SharedMachineEngine, string | null>> | null;
    enforceDriftGuard?: boolean;
    /** Locks the egress and accounts the host runs at this moment. */
    captureCurrent?: boolean;
};

/** One host of a pool as a subscription slot. */
export type ClusterPoolSubscriptionSlotView = {
    machineId: string;
    machineName: string;
    label?: string;
    active: boolean;
    egressId: string | null;
    egressLabel: string | null;
    locked: boolean;
    enforceDriftGuard: boolean;
    driftStatus: ClusterSlotDriftStatus;
    driftReasons: string[];
    engines: Partial<Record<SharedMachineEngine, {
        poolId?: string;
        accountLabel?: string;
        fiveHourRemainingPct?: number | null;
        sevenDayRemainingPct?: number | null;
        status: ClusterSlotAccountDrift;
        crossEgressCollision?: boolean;
    }>>;
};

/**
 * Admins and co-admins also get the cluster nodes, tripped breakers and settings;
 * members get the summary only.
 */
/** One machine node in `GET /v1/lmc/cluster/overview`; `tags` are host network-affinity labels. */
export type ClusterMachineOverview = {
    id?: string;
    machineId?: string;
    name?: string;
    clusterMode?: MachineClusterMode;
    /** Lowercase `a-z0-9_-`, 1..32 chars each, at most 12. */
    tags?: string[];
    /** Compute pool the host serves; servers without pools omit it (`default`). */
    poolId?: string;
    /** Server-side name of that pool; absent on older servers. */
    poolName?: string;
    /** Subscription account names by engine. */
    accountLabels?: Partial<Record<SharedMachineEngine, string>>;
    slotBinding?: ClusterNodeSlotBindingEvaluation;
    [key: string]: unknown;
};

/** Live figures of one engine inside a pool. Quota averages count each subscription once. */
export type ClusterPoolEngineMetrics = {
    readyNodes: number;
    distinctSubscriptionPools: number;
    egressLabels: string[];
    avgFiveHourRemainingPct: number | null;
    avgSevenDayRemainingPct: number | null;
    minFiveHourRemainingPct: number | null;
    minSevenDayRemainingPct: number | null;
    trippedNodes: number;
};

export type ClusterPoolHardwareSummary = {
    avgMemoryAvailablePct: number | null;
    avgCpuUsagePct: number | null;
    tightNodes: number;
    busyNodes: number;
};

export type ClusterPoolHealthStatus = 'healthy' | 'degraded' | 'offline' | 'empty';

/** A named compute pool. `default` always exists and cannot be renamed, bound or deleted. */
export type ClusterPoolOverview = {
    id: string;
    name: string;
    isDefault?: boolean;
    /** DingTalk departments whose members land in this pool. */
    departmentIds: string[];
    machineIds?: string[];
    clusterMachineCount?: number;
    machineCount?: number;
    updatedAt?: string | null;
    /** Members may overflow onto the default pool once every host here is unavailable. */
    allowFallbackToDefault?: boolean;
    /** Live metrics below are absent on older servers. */
    onlineNodeCount?: number;
    activeRuns?: number;
    /** Primary members; everyone is counted in exactly one pool. */
    memberCount?: number;
    /** Members of other pools who are also authorized here. */
    extraMemberCount?: number;
    departmentNames?: Array<{ deptId: string; name: string; path: string }>;
    engines?: Partial<Record<SharedMachineEngine, ClusterPoolEngineMetrics>>;
    hardware?: ClusterPoolHardwareSummary;
    activeBreakerCount?: number;
    health?: ClusterPoolHealthStatus;
    subscriptionSlots?: ClusterPoolSubscriptionSlotView[];
    /** Hosts whose egress or account drifted, or whose subscription runs behind several egresses. */
    driftCount?: number;
};

export type ClusterOverviewResponse = Partial<SharedMachinesClusterSummary> & {
    /** `admin` is the fleet view, which co-administrators get too; see `canEdit` and `actualRole`. */
    role?: 'admin' | 'member';
    /** False for co-administrators; absent on older servers. */
    canEdit?: boolean;
    actualRole?: AccountRole;
    /** Where a co-administrator's own sessions may run. */
    selfPoolAccess?: {
        primaryPoolId: string;
        extraPoolIds: string[];
        allowedPoolIds: string[];
        routingMode: ClusterMultiPoolMode;
    };
    /** Array of {@link ClusterMachineOverview}; read defensively by `normalizeClusterOverview`. */
    nodes?: unknown;
    breakers?: unknown;
    settings?: Partial<ClusterSettings>;
    /** Admins and co-admins: every pool. Read defensively by `normalizeClusterOverview`. */
    pools?: unknown;
    /** Members: the primary pool their sessions are scheduled in. */
    pool?: unknown;
    /** Members: every pool they may run in, as `{ id, name, isPrimary }`. */
    authorizedPools?: unknown;
    multiPoolMode?: ClusterMultiPoolMode;
};

export type ClusterRunRequest = {
    requestId: string;
    engine: SharedMachineEngine;
    title?: string;
    project?: string;
    modelMode?: string;
    effortLevel?: string;
    permissionMode?: string;
    fastMode?: boolean;
    confidential?: boolean;
    hubSessionId?: string;
    preferredMachineId?: string;
    /** Only hosts carrying every one of these tags are eligible. */
    requiredTags?: string[];
    /** Hosts carrying these tags are preferred when several are eligible. */
    preferredTags?: string[];
};

export type ClusterRunResponse = {
    sessionId: string;
    state: string;
    machineId: string;
    machineName?: string;
    leaseEpoch: number;
};

export type ClusterRebalanceResponse = {
    type: 'success';
    sessionId: string;
    machineId: string;
    machineName?: string;
    previousMachineId?: string;
    leaseEpoch: number;
    reason?: string | null;
    /** The target resumed the engine's native conversation instead of a briefing-only handoff. */
    nativeResumed?: boolean;
};

export const fetchClusterOverview = () =>
    accountRequest<ClusterOverviewResponse>('/v1/lmc/cluster/overview');

export const updateMachineClusterMode = (machineId: string, mode: MachineClusterMode) =>
    accountRequest<{ machineId?: string; mode?: MachineClusterMode; drainSummary?: MachineRevocationDrainSummary }>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/cluster-mode',
        { method: 'PUT', signal: AbortSignal.timeout(30_000), body: JSON.stringify({ mode }) },
    );

/** Admin only: replaces a host's network-affinity tags. */
export const updateClusterMachineTags = (machineId: string, tags: string[]) =>
    accountRequest<{ machineId: string; tags: string[]; mode: MachineClusterMode }>(
        '/v1/lmc/cluster/machines/' + encodeURIComponent(machineId) + '/tags',
        { method: 'PUT', signal: AbortSignal.timeout(20_000), body: JSON.stringify({ tags }) },
    );

export const fetchClusterPools = () =>
    accountRequest<{ pools: ClusterPoolOverview[] }>('/v1/lmc/cluster/pools');

/** Admin only. Omit `id` to let the server derive one from the name. */
export const createClusterPool = (payload: { id?: string; name: string; departmentIds?: string[]; allowFallbackToDefault?: boolean }) =>
    accountRequest<{ pool: ClusterPoolOverview }>('/v1/lmc/cluster/pools', {
        method: 'POST',
        body: JSON.stringify(payload),
    });

/** Admin only: rename a pool, replace its bound departments and/or switch its emergency overflow. */
export const updateClusterPool = (poolId: string, patch: { name?: string; departmentIds?: string[]; allowFallbackToDefault?: boolean }) =>
    accountRequest<{ pool: ClusterPoolOverview }>('/v1/lmc/cluster/pools/' + encodeURIComponent(poolId), {
        method: 'PUT',
        body: JSON.stringify(patch),
    });

export type ClusterPoolRebalanceResponse = {
    poolId: string;
    checked: number;
    rebalanced: number;
    skipped: number;
    failed: number;
};

/** Admin only: re-places the pool's idle sessions. Running sessions are never touched. */
export const rebalanceClusterPool = (poolId: string) =>
    accountRequest<ClusterPoolRebalanceResponse>(
        '/v1/lmc/cluster/pools/' + encodeURIComponent(poolId) + '/rebalance',
        { method: 'POST', signal: AbortSignal.timeout(180_000), body: JSON.stringify({}) },
    );

/** Admin only. Hosts in the deleted pool fall back to the default pool. */
export const deleteClusterPool = (poolId: string) =>
    accountRequest<{ deleted: true; reassignedMachineIds: string[] }>(
        '/v1/lmc/cluster/pools/' + encodeURIComponent(poolId),
        { method: 'DELETE', signal: AbortSignal.timeout(30_000) },
    );

/** Admin only: moves one host into a pool. */
export const updateClusterMachinePool = (machineId: string, poolId: string) =>
    accountRequest<{ machineId: string; poolId: string }>(
        '/v1/lmc/cluster/machines/' + encodeURIComponent(machineId) + '/pool',
        { method: 'PUT', signal: AbortSignal.timeout(30_000), body: JSON.stringify({ poolId }) },
    );

/** Admin only: locks a host's subscription slot, or changes parts of the lock. Null when nothing was left to store. */
export const updateClusterMachineBinding = (machineId: string, patch: ClusterMachineSlotBindingPatch) =>
    accountRequest<{ machineId: string; slotBinding: ClusterMachineSlotBinding | null }>(
        '/v1/lmc/cluster/machines/' + encodeURIComponent(machineId) + '/binding',
        { method: 'PUT', signal: AbortSignal.timeout(30_000), body: JSON.stringify(patch) },
    );

/** Admin only: drops the lock, its expected accounts and the drift guard. */
export const clearClusterMachineBinding = (machineId: string) =>
    accountRequest<{ machineId: string; cleared: true }>(
        '/v1/lmc/cluster/machines/' + encodeURIComponent(machineId) + '/binding',
        { method: 'DELETE', signal: AbortSignal.timeout(30_000) },
    );

export const updateClusterSettings = (patch: Partial<ClusterSettings>) =>
    accountRequest<{ settings?: ClusterSettings }>('/v1/lmc/cluster/settings', {
        method: 'PATCH',
        body: JSON.stringify(patch),
    });

/** Omit `key` to clear every tripped breaker. */
export const resetClusterBreakers = (key?: string) =>
    accountRequest<unknown>('/v1/lmc/cluster/breakers/reset', {
        method: 'POST',
        body: JSON.stringify(key ? { key } : {}),
    });

/** The server may fail over across two further nodes before answering. */
export const createClusterSession = (payload: ClusterRunRequest) =>
    accountRequest<ClusterRunResponse>('/v1/lmc/cluster/runs', {
        method: 'POST',
        signal: AbortSignal.timeout(180_000),
        body: JSON.stringify(payload),
    });

export const rebalanceClusterSession = (sessionId: string, targetMachineId?: string) =>
    accountRequest<ClusterRebalanceResponse>('/v1/lmc/runtime/' + encodeURIComponent(sessionId) + '/rebalance', {
        method: 'POST',
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify(targetMachineId ? { targetMachineId } : {}),
    });
