/**
 * Pure rules behind department-isolated compute pools: reading the server's pool
 * list defensively, naming, and which departments a pool may still bind. Shared by
 * the Devices pane, the per-host pool selector and the member pool override.
 */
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
