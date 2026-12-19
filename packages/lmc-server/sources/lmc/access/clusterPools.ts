import { clusterStore, DEFAULT_CLUSTER_POOL_ID } from './clusterStore';
import { memberPolicyStore } from './memberPolicies';
import { AccessError } from './policy';
import { prismaDepartmentStore, resolveAccountDepartments, type AccountDepartmentInfo, type DepartmentStore } from './dingtalk/departments';

/**
 * v2.10.50 department-isolated compute pools: which pool an account runs in.
 *
 *   admin                         -> null (every pool)
 *   member-level `clusterAccess.poolId`, when that pool still exists
 *   first department, leaf to top, that is bound to a custom pool
 *   `default`
 *
 * Every cluster path (node loading, machine authorisation, dispatch, rebind, drain, the robot and
 * the overview) asks here, so a member never sees or lands on a machine of another pool.
 * A lookup failure is thrown, never answered with `default`: falling back would spill a
 * department's members into the shared pool.
 */

/** Pool of a non-admin account, from data the caller already has (no I/O). */
export function resolvePoolFromDepartment(
    accountId: string,
    department: AccountDepartmentInfo | null,
    departmentPools: ReadonlyMap<string, string> = clusterStore.departmentPoolIndex(),
): string {
    const override = memberPolicyStore.getClusterAccess(accountId).poolId;
    if (override && clusterStore.poolExists(override)) return override;
    for (const deptId of department?.ancestorIds ?? []) {
        const poolId = departmentPools.get(deptId);
        if (poolId) return poolId;
    }
    return DEFAULT_CLUSTER_POOL_ID;
}

export async function resolveAccountClusterPoolId(
    accountId: string,
    role: string,
    store?: DepartmentStore,
): Promise<string | null> {
    if (role === 'admin') return null;
    const override = memberPolicyStore.getClusterAccess(accountId).poolId;
    if (override && clusterStore.poolExists(override)) return override;
    const departmentPools = clusterStore.departmentPoolIndex();
    // Nothing is bound to a department: skip the database entirely.
    if (departmentPools.size === 0) return DEFAULT_CLUSTER_POOL_ID;
    const department = (await resolveAccountDepartments([accountId], store ?? prismaDepartmentStore())).get(accountId) ?? null;
    return resolvePoolFromDepartment(accountId, department, departmentPools);
}

/** Batch form for lists (members page, usage): admins map to null. */
export async function resolveAccountClusterPoolIds(
    accounts: ReadonlyArray<{ id: string; role: string }>,
    departments: ReadonlyMap<string, AccountDepartmentInfo | null>,
): Promise<Map<string, string | null>> {
    const departmentPools = clusterStore.departmentPoolIndex();
    const out = new Map<string, string | null>();
    for (const account of accounts) {
        out.set(account.id, account.role === 'admin' ? null : resolvePoolFromDepartment(account.id, departments.get(account.id) ?? null, departmentPools));
    }
    return out;
}

export type ClusterPoolAttributionSource = 'admin' | 'override' | 'department' | 'default';

/** Pool + attribution source for an account from data the caller already has (no I/O). */
export function resolvePoolAttributionFromDepartment(
    accountId: string,
    role: string,
    department: AccountDepartmentInfo | null,
    departmentPools: ReadonlyMap<string, string> = clusterStore.departmentPoolIndex(),
): { poolId: string; source: ClusterPoolAttributionSource } {
    const override = typeof memberPolicyStore?.getClusterAccess === 'function'
        ? memberPolicyStore.getClusterAccess(accountId).poolId
        : undefined;
    const poolExists = (id: string) => (typeof clusterStore?.poolExists === 'function' ? clusterStore.poolExists(id) : false);
    if (role === 'admin') {
        if (override && poolExists(override)) return { poolId: override, source: 'override' };
        for (const deptId of department?.ancestorIds ?? []) {
            const poolId = departmentPools.get(deptId);
            if (poolId) return { poolId, source: 'department' };
        }
        return { poolId: DEFAULT_CLUSTER_POOL_ID, source: 'admin' };
    }
    if (override && poolExists(override)) return { poolId: override, source: 'override' };
    for (const deptId of department?.ancestorIds ?? []) {
        const poolId = departmentPools.get(deptId);
        if (poolId) return { poolId, source: 'department' };
    }
    return { poolId: DEFAULT_CLUSTER_POOL_ID, source: 'default' };
}

/** True when a custom pool explicitly allows emergency overflow onto `default` pool nodes. */
export function poolAllowsFallbackToDefault(poolId: string | null): boolean {
    if (!poolId || poolId === DEFAULT_CLUSTER_POOL_ID) return false;
    return clusterStore.getPool(poolId)?.allowFallbackToDefault === true;
}

/** True when a machine of `machinePoolId` may serve an account resolved to `accountPoolId` (null = admin). */
export function isMachineInAccountPool(
    machineId: string,
    accountPoolId: string | null,
    opts?: { allowFallback?: boolean },
): boolean {
    if (accountPoolId === null) return true;
    const machinePoolId = clusterStore.getMachinePoolId(machineId);
    if (machinePoolId === accountPoolId) return true;
    if (opts?.allowFallback && machinePoolId === DEFAULT_CLUSTER_POOL_ID && poolAllowsFallbackToDefault(accountPoolId)) {
        return true;
    }
    return false;
}

export function clusterPoolForbidden(): AccessError {
    return new AccessError(403, 'cluster_pool_forbidden', '目标节点不在你所属的算力池内，无法切换到该节点');
}
