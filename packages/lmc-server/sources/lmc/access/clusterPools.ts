import { clusterStore, DEFAULT_CLUSTER_POOL_ID, type ClusterMultiPoolMode } from './clusterStore';
import { memberPolicyStore, type MemberClusterAccess } from './memberPolicies';
import { AccessError } from './policy';
import { prismaDepartmentStore, resolveAccountDepartments, type AccountDepartmentInfo, type DepartmentStore } from './dingtalk/departments';

/**
 * v2.10.50 department-isolated compute pools & v2.10.80 multi-pool member grants:
 *
 *   admin (`role === 'admin'` ONLY) -> unrestricted (every pool; co_admin is a member here)
 *   primaryPoolId:
 *     1. member-level `clusterAccess.poolId`, when that pool still exists
 *     2. first department, leaf to top, that is bound to a custom pool
 *     3. `default`
 *   extraPoolIds:
 *     admin-granted additional existing pools (deduped, excluding primaryPoolId)
 *   allowedPoolIds:
 *     `null` for unrestricted admins; otherwise `[primaryPoolId, ...extraPoolIds]`
 *
 * Every cluster path (node loading, machine authorisation, dispatch, rebind, drain, the robot and
 * the overview) asks here, so a member never sees or lands on a machine outside their authorized pools.
 * A lookup failure is thrown, never answered with `default`: falling back would spill a
 * department's members into the shared pool.
 */

export interface AccountClusterPoolAccess {
    /** True ONLY for full `admin` (transcendent over all pools). `co_admin` is bounded like members. */
    unrestricted: boolean;
    /** Primary compute pool for attribution, headcount, and Tier-1 scheduling (`null` for unrestricted admin). */
    primaryPoolId: string | null;
    /** Ordered additional pools explicitly granted by an administrator (existing pools only, never repeating primaryPoolId). */
    extraPoolIds: string[];
    /** All explicitly authorized pools (`null` for unrestricted admin; otherwise `[primaryPoolId, ...extraPoolIds]`). */
    allowedPoolIds: string[] | null;
    /** Effective multi-pool routing mode for this account. */
    routingMode: ClusterMultiPoolMode;
    /** Whether `routingMode` comes from a member override or the cluster global setting. */
    routingModeSource: 'member' | 'cluster_default';
}

function safeClusterAccess(accountId: string): MemberClusterAccess {
    return typeof memberPolicyStore?.getClusterAccess === 'function'
        ? memberPolicyStore.getClusterAccess(accountId)
        : { enabled: false, engines: [] };
}

function safeClusterDefaultMultiPoolMode(): ClusterMultiPoolMode {
    const mode = typeof clusterStore?.getSettings === 'function'
        ? clusterStore.getSettings().multiPoolRoutingMode
        : 'primary_first';
    return mode === 'best_fit' ? 'best_fit' : 'primary_first';
}

function resolveExistingExtraPools(rawExtra: readonly string[] | null | undefined, primaryPoolId: string): string[] {
    if (!Array.isArray(rawExtra) || rawExtra.length === 0) return [];
    const poolExists = (id: string) => (typeof clusterStore?.poolExists === 'function' ? clusterStore.poolExists(id) : false);
    const out: string[] = [];
    for (const id of rawExtra) {
        if (typeof id !== 'string' || !id || id === primaryPoolId || out.includes(id)) continue;
        if (poolExists(id)) out.push(id);
    }
    return out;
}

/** Primary pool of a non-admin account, from data the caller already has (no I/O). */
export function resolvePoolFromDepartment(
    accountId: string,
    department: AccountDepartmentInfo | null,
    departmentPools: ReadonlyMap<string, string> = clusterStore.departmentPoolIndex(),
): string {
    const override = safeClusterAccess(accountId).poolId;
    if (override && clusterStore.poolExists(override)) return override;
    for (const deptId of department?.ancestorIds ?? []) {
        const poolId = departmentPools.get(deptId);
        if (poolId) return poolId;
    }
    return DEFAULT_CLUSTER_POOL_ID;
}

/** Full multi-pool access for an account from already-loaded department data (no I/O). */
export function resolvePoolAccessFromDepartment(
    accountId: string,
    role: string,
    department: AccountDepartmentInfo | null,
    departmentPools: ReadonlyMap<string, string> = clusterStore.departmentPoolIndex(),
): AccountClusterPoolAccess {
    const defaultMode = safeClusterDefaultMultiPoolMode();
    if (role === 'admin') {
        return {
            unrestricted: true,
            primaryPoolId: null,
            extraPoolIds: [],
            allowedPoolIds: null,
            routingMode: defaultMode,
            routingModeSource: 'cluster_default',
        };
    }
    const access = safeClusterAccess(accountId);
    const primaryPoolId = resolvePoolFromDepartment(accountId, department, departmentPools);
    const extraPoolIds = resolveExistingExtraPools(access.extraPoolIds, primaryPoolId);
    const memberMode = access.multiPoolMode === 'best_fit' || access.multiPoolMode === 'primary_first'
        ? access.multiPoolMode
        : null;
    return {
        unrestricted: false,
        primaryPoolId,
        extraPoolIds,
        allowedPoolIds: [primaryPoolId, ...extraPoolIds],
        routingMode: memberMode ?? defaultMode,
        routingModeSource: memberMode ? 'member' : 'cluster_default',
    };
}

/** Resolves full multi-pool access for an account (admin -> unrestricted; co_admin & member -> department/override + extraPoolIds). */
export async function resolveAccountClusterPoolAccess(
    accountId: string,
    role: string,
    store?: DepartmentStore,
): Promise<AccountClusterPoolAccess> {
    if (role === 'admin') {
        return resolvePoolAccessFromDepartment(accountId, role, null, new Map());
    }
    const access = safeClusterAccess(accountId);
    const departmentPools = clusterStore.departmentPoolIndex();
    const hasPrimaryOverride = Boolean(access.poolId && clusterStore.poolExists(access.poolId));
    if (hasPrimaryOverride || departmentPools.size === 0) {
        return resolvePoolAccessFromDepartment(accountId, role, null, departmentPools);
    }
    const department = (await resolveAccountDepartments([accountId], store ?? prismaDepartmentStore())).get(accountId) ?? null;
    return resolvePoolAccessFromDepartment(accountId, role, department, departmentPools);
}

/** Batch multi-pool access resolution for member listings & overviews. */
export async function resolveAccountClusterPoolAccessBatch(
    accounts: ReadonlyArray<{ id: string; role: string }>,
    departments: ReadonlyMap<string, AccountDepartmentInfo | null>,
): Promise<Map<string, AccountClusterPoolAccess>> {
    const departmentPools = clusterStore.departmentPoolIndex();
    const out = new Map<string, AccountClusterPoolAccess>();
    for (const account of accounts) {
        out.set(account.id, resolvePoolAccessFromDepartment(account.id, account.role, departments.get(account.id) ?? null, departmentPools));
    }
    return out;
}

export async function resolveAccountClusterPoolId(
    accountId: string,
    role: string,
    store?: DepartmentStore,
): Promise<string | null> {
    const access = await resolveAccountClusterPoolAccess(accountId, role, store);
    return access.primaryPoolId;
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

/** Primary pool + attribution source for an account from data the caller already has (no I/O). */
export function resolvePoolAttributionFromDepartment(
    accountId: string,
    role: string,
    department: AccountDepartmentInfo | null,
    departmentPools: ReadonlyMap<string, string> = clusterStore.departmentPoolIndex(),
): { poolId: string; source: ClusterPoolAttributionSource } {
    const override = safeClusterAccess(accountId).poolId;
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

export type AccountPoolScope = string | readonly string[] | AccountClusterPoolAccess | null;

/**
 * True when a machine of `machinePoolId` may serve an account resolved to `accountPoolScope`
 * (`null` or `unrestricted: true` = full admin).
 */
export function isMachineInAccountPool(
    machineId: string,
    accountPoolScope: AccountPoolScope,
    opts?: { allowFallback?: boolean },
): boolean {
    if (accountPoolScope === null) return true;
    const machinePoolId = clusterStore.getMachinePoolId(machineId);
    if (typeof accountPoolScope === 'string') {
        if (machinePoolId === accountPoolScope) return true;
        if (opts?.allowFallback && machinePoolId === DEFAULT_CLUSTER_POOL_ID && poolAllowsFallbackToDefault(accountPoolScope)) {
            return true;
        }
        return false;
    }
    if (Array.isArray(accountPoolScope)) {
        if (accountPoolScope.includes(machinePoolId)) return true;
        const primaryId = accountPoolScope[0] ?? null;
        if (opts?.allowFallback && machinePoolId === DEFAULT_CLUSTER_POOL_ID && poolAllowsFallbackToDefault(primaryId)) {
            return true;
        }
        return false;
    }
    const access = accountPoolScope as AccountClusterPoolAccess;
    if (access.unrestricted || access.allowedPoolIds === null) return true;
    if (access.allowedPoolIds.includes(machinePoolId)) return true;
    if (opts?.allowFallback && machinePoolId === DEFAULT_CLUSTER_POOL_ID && poolAllowsFallbackToDefault(access.primaryPoolId)) {
        return true;
    }
    return false;
}

export function clusterPoolForbidden(): AccessError {
    return new AccessError(403, 'cluster_pool_forbidden', '目标节点不在你所属的算力池内，无法切换到该节点');
}

/** Converts an AccountClusterPoolAccess into `loadClusterNodes` filter options (single-pool uses `{ poolId }`). */
export function clusterPoolLoadOpts(
    access: AccountClusterPoolAccess | null | undefined,
): { poolId?: string | null; poolIds?: readonly string[] } {
    if (!access || access.unrestricted || !access.allowedPoolIds) return { poolId: null };
    if (access.allowedPoolIds.length === 1) return { poolId: access.allowedPoolIds[0] };
    return { poolIds: access.allowedPoolIds };
}
