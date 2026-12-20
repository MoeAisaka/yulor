/**
 * Pure rules behind department-isolated compute pools: reading the server's pool
 * list defensively, naming, and which departments a pool may still bind. Shared by
 * the Devices pane, the per-host pool selector and the member pool override.
 */
import type {
    ClusterPoolEngineMetrics,
    ClusterPoolHardwareSummary,
    ClusterPoolHealthStatus,
    ClusterPoolSubscriptionSlotView,
    ClusterSlotAccountDrift,
    ClusterSlotDriftStatus,
} from '@/sync/apiCluster';
import { SHARED_MACHINE_ENGINES, type SharedMachineEngine } from './machineEngineGrants';

export const DEFAULT_CLUSTER_POOL_ID = 'default';
export const CLUSTER_POOL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const CLUSTER_POOL_NAME_MAX = 48;
export const CLUSTER_POOL_DEPARTMENT_LIMIT = 64;

export type ClusterPoolView = {
    id: string;
    /** Server name; the default pool is shown under a localized label instead. */
    name: string;
    isDefault: boolean;
    departmentIds: string[];
    /** Null when the server did not report it. */
    machineCount: number | null;
    /** Everything below is live data newer servers add; undefined means "not reported", never zero. */
    allowFallbackToDefault?: boolean;
    machineIds?: string[];
    onlineNodeCount?: number;
    activeRuns?: number;
    /** Primary members; everyone is counted in exactly one pool. */
    memberCount?: number;
    /** Members of other pools also authorized here. Reported by every server that knows multi-pool grants. */
    extraMemberCount?: number;
    departmentNames?: Array<{ deptId: string; name: string; path: string }>;
    engines?: Partial<Record<SharedMachineEngine, ClusterPoolEngineMetrics>>;
    hardware?: ClusterPoolHardwareSummary;
    activeBreakerCount?: number;
    health?: ClusterPoolHealthStatus;
    subscriptionSlots?: ClusterPoolSubscriptionSlotView[];
    /** Hosts with a drifted or shared subscription slot. */
    driftCount?: number;
};

type Raw = Record<string, unknown>;
const isRecord = (value: unknown): value is Raw => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function readClusterPoolId(value: unknown): string | null {
    return typeof value === 'string' && CLUSTER_POOL_ID_RE.test(value) ? value : null;
}

function readDepartmentIds(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const out: string[] = [];
    for (const entry of value) {
        const id = typeof entry === 'string' ? entry.trim() : typeof entry === 'number' ? String(entry) : '';
        if (id && id.length <= 64 && !out.includes(id)) out.push(id);
        if (out.length >= CLUSTER_POOL_DEPARTMENT_LIMIT) break;
    }
    return out;
}

const readCount = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : undefined;
const readPct = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;
const readStrings = (value: unknown): string[] =>
    Array.isArray(value) ? [...new Set(value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0))] : [];

const POOL_HEALTH: readonly ClusterPoolHealthStatus[] = ['healthy', 'degraded', 'offline', 'empty'];

function readPoolEngines(value: unknown): ClusterPoolView['engines'] {
    if (!isRecord(value)) return undefined;
    const out: NonNullable<ClusterPoolView['engines']> = {};
    for (const engine of SHARED_MACHINE_ENGINES) {
        const raw = value[engine];
        if (!isRecord(raw)) continue;
        out[engine] = {
            readyNodes: readCount(raw.readyNodes) ?? 0,
            distinctSubscriptionPools: readCount(raw.distinctSubscriptionPools) ?? 0,
            egressLabels: readStrings(raw.egressLabels),
            avgFiveHourRemainingPct: readPct(raw.avgFiveHourRemainingPct),
            avgSevenDayRemainingPct: readPct(raw.avgSevenDayRemainingPct),
            minFiveHourRemainingPct: readPct(raw.minFiveHourRemainingPct),
            minSevenDayRemainingPct: readPct(raw.minSevenDayRemainingPct),
            trippedNodes: readCount(raw.trippedNodes) ?? 0,
        };
    }
    return out;
}

const SLOT_DRIFT: readonly ClusterSlotDriftStatus[] = ['ok', 'warn', 'blocked', 'unlocked'];
const ACCOUNT_DRIFT: readonly ClusterSlotAccountDrift[] = ['ok', 'mismatch', 'missing', 'unlocked'];
export const readSlotDriftStatus = (value: unknown): ClusterSlotDriftStatus => SLOT_DRIFT.find((item) => item === value) ?? 'unlocked';
export const readAccountDrift = (value: unknown): ClusterSlotAccountDrift => ACCOUNT_DRIFT.find((item) => item === value) ?? 'unlocked';
const readText = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

function readSubscriptionSlots(value: readonly unknown[]): ClusterPoolSubscriptionSlotView[] {
    return value.filter(isRecord).flatMap((row) => {
        const machineId = readText(row.machineId);
        if (!machineId) return [];
        const label = readText(row.label);
        const engines: ClusterPoolSubscriptionSlotView['engines'] = {};
        for (const engine of SHARED_MACHINE_ENGINES) {
            const raw = isRecord(row.engines) ? row.engines[engine] : null;
            if (!isRecord(raw)) continue;
            const poolId = readText(raw.poolId);
            const accountLabel = readText(raw.accountLabel);
            engines[engine] = {
                ...(poolId ? { poolId } : {}),
                ...(accountLabel ? { accountLabel } : {}),
                fiveHourRemainingPct: readPct(raw.fiveHourRemainingPct),
                sevenDayRemainingPct: readPct(raw.sevenDayRemainingPct),
                status: readAccountDrift(raw.status),
                ...(raw.crossEgressCollision === true ? { crossEgressCollision: true } : {}),
            };
        }
        return [{
            machineId,
            machineName: readText(row.machineName) ?? machineId.slice(0, 8),
            ...(label ? { label } : {}),
            active: row.active === true,
            egressId: readText(row.egressId),
            egressLabel: readText(row.egressLabel),
            locked: row.locked === true,
            enforceDriftGuard: row.enforceDriftGuard === true,
            driftStatus: readSlotDriftStatus(row.driftStatus),
            driftReasons: readStrings(row.driftReasons),
            engines,
        }];
    });
}

/** Only the live fields the server actually sent, so an older one yields an empty object. */
function readPoolLiveFields(entry: Raw): Partial<ClusterPoolView> {
    const out: Partial<ClusterPoolView> = {};
    if (typeof entry.allowFallbackToDefault === 'boolean') out.allowFallbackToDefault = entry.allowFallbackToDefault;
    for (const key of ['onlineNodeCount', 'activeRuns', 'memberCount', 'extraMemberCount', 'activeBreakerCount', 'driftCount'] as const) {
        const value = readCount(entry[key]);
        if (value !== undefined) out[key] = value;
    }
    if (Array.isArray(entry.departmentNames)) {
        out.departmentNames = entry.departmentNames.filter(isRecord).flatMap((row) => {
            const deptId = typeof row.deptId === 'string' ? row.deptId : '';
            if (!deptId) return [];
            const name = typeof row.name === 'string' && row.name ? row.name : deptId;
            return [{ deptId, name, path: typeof row.path === 'string' && row.path ? row.path : name }];
        });
    }
    const engines = readPoolEngines(entry.engines);
    if (engines) out.engines = engines;
    if (isRecord(entry.hardware)) {
        out.hardware = {
            avgMemoryAvailablePct: readPct(entry.hardware.avgMemoryAvailablePct),
            avgCpuUsagePct: readPct(entry.hardware.avgCpuUsagePct),
            tightNodes: readCount(entry.hardware.tightNodes) ?? 0,
            busyNodes: readCount(entry.hardware.busyNodes) ?? 0,
        };
    }
    const health = POOL_HEALTH.find((status) => status === entry.health);
    if (health) out.health = health;
    if (Array.isArray(entry.subscriptionSlots)) out.subscriptionSlots = readSubscriptionSlots(entry.subscriptionSlots);
    return out;
}

/**
 * The server's pool list as a view model: invalid rows dropped, duplicates merged,
 * and the default pool always first. An empty or missing list stays empty so callers
 * can tell "no pool support" from "only the default pool".
 */
export function normalizeClusterPools(raw: unknown): ClusterPoolView[] {
    if (!Array.isArray(raw)) return [];
    const byId = new Map<string, ClusterPoolView>();
    for (const entry of raw) {
        if (!isRecord(entry)) continue;
        const id = readClusterPoolId(entry.id);
        if (!id || byId.has(id)) continue;
        const isDefault = id === DEFAULT_CLUSTER_POOL_ID;
        const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, CLUSTER_POOL_NAME_MAX) : '';
        const rawCount = typeof entry.clusterMachineCount === 'number' && Number.isFinite(entry.clusterMachineCount)
            ? entry.clusterMachineCount
            : (typeof entry.machineCount === 'number' && Number.isFinite(entry.machineCount) ? entry.machineCount : null);
        const machineCount = rawCount !== null
            ? Math.max(0, Math.round(rawCount))
            : Array.isArray(entry.machineIds) ? entry.machineIds.length : null;
        byId.set(id, {
            id,
            name: name || id,
            isDefault,
            // The default pool takes everyone no custom pool claims; it never binds departments itself.
            departmentIds: isDefault ? [] : readDepartmentIds(entry.departmentIds),
            machineCount,
            ...(Array.isArray(entry.machineIds) ? { machineIds: readStrings(entry.machineIds) } : {}),
            ...readPoolLiveFields(entry),
        });
    }
    if (byId.size === 0) return [];
    const pools = [...byId.values()];
    const fallback = pools.find((pool) => pool.isDefault)
        ?? { id: DEFAULT_CLUSTER_POOL_ID, name: DEFAULT_CLUSTER_POOL_ID, isDefault: true, departmentIds: [], machineCount: null };
    return [fallback, ...pools.filter((pool) => !pool.isDefault)];
}

/** The default pool carries a server-side name in one language only; show the reader's own. */
export function clusterPoolLabel(pool: Pick<ClusterPoolView, 'id' | 'name'>, defaultLabel: string): string {
    return pool.id === DEFAULT_CLUSTER_POOL_ID ? defaultLabel : pool.name || pool.id;
}

/** Label for a pool id that may no longer exist (a deleted override keeps its id visible). */
export function resolveClusterPoolLabel(
    pools: readonly ClusterPoolView[],
    poolId: string | null | undefined,
    defaultLabel: string,
): string {
    const id = poolId || DEFAULT_CLUSTER_POOL_ID;
    const found = pools.find((pool) => pool.id === id);
    return found ? clusterPoolLabel(found, defaultLabel) : id === DEFAULT_CLUSTER_POOL_ID ? defaultLabel : id;
}

/** True once the server reports cross-pool members, i.e. it accepts multi-pool grants. */
export const supportsMultiPoolGrants = (pools: readonly ClusterPoolView[]): boolean =>
    pools.some((pool) => pool.extraMemberCount !== undefined);

/**
 * The pool a member gets without an override, resolved like the server does: the first of their
 * departments, leaf to top, that a custom pool binds, else the default pool.
 */
export function departmentClusterPoolId(
    pools: readonly ClusterPoolView[],
    department: { ancestorIds?: readonly string[] } | null,
): string {
    for (const deptId of department?.ancestorIds ?? []) {
        const owner = departmentPoolOwner(pools, deptId);
        if (owner) return owner.id;
    }
    return DEFAULT_CLUSTER_POOL_ID;
}

export type ClusterPoolNameProblem = 'empty' | 'too_long' | 'duplicate';

/** Null when the name can be saved; `exceptId` is the pool being renamed. */
export function validateClusterPoolName(
    name: string,
    pools: readonly ClusterPoolView[],
    exceptId?: string,
): ClusterPoolNameProblem | null {
    const trimmed = name.trim();
    if (!trimmed) return 'empty';
    if ([...trimmed].length > CLUSTER_POOL_NAME_MAX) return 'too_long';
    const key = trimmed.toLowerCase();
    return pools.some((pool) => pool.id !== exceptId && !pool.isDefault && pool.name.trim().toLowerCase() === key)
        ? 'duplicate'
        : null;
}

/** The custom pool a department is already bound to, other than `exceptId`. A department binds to at most one pool. */
export function departmentPoolOwner(
    pools: readonly ClusterPoolView[],
    deptId: string,
    exceptId?: string,
): ClusterPoolView | null {
    return pools.find((pool) => pool.id !== exceptId && !pool.isDefault && pool.departmentIds.includes(deptId)) ?? null;
}

/**
 * Adds or removes one department from a pool's draft binding. A department owned by
 * another pool, or one past the limit, leaves the draft unchanged.
 */
export function toggleClusterPoolDepartment(
    current: readonly string[],
    deptId: string,
    pools: readonly ClusterPoolView[],
    poolId: string,
): string[] {
    if (current.includes(deptId)) return current.filter((id) => id !== deptId);
    if (departmentPoolOwner(pools, deptId, poolId)) return [...current];
    if (current.length >= CLUSTER_POOL_DEPARTMENT_LIMIT) return [...current];
    return [...current, deptId];
}

export const sameDepartmentIds = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && [...a].sort().join('\u0000') === [...b].sort().join('\u0000');

/** Hosts per pool, counted from the overview nodes when the pool row carries no count. */
export function countPoolMachines(
    pool: ClusterPoolView,
    nodes: ReadonlyArray<{ poolId: string }>,
): number {
    return pool.machineCount ?? nodes.filter((node) => node.poolId === pool.id).length;
}
