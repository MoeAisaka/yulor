export type AccountRole = 'admin' | 'executive' | 'co_admin' | 'member';
export type Actor = { id: string; role: AccountRole; enabled: boolean };

/** Role privilege rank: admin (3) > executive (2) > co_admin (1) > member (0). */
export const ACCOUNT_ROLE_RANK: Record<AccountRole, number> = {
    member: 0,
    co_admin: 1,
    executive: 2,
    admin: 3,
};

/** Full system administrator (account governance, device ownership, session sharing oversight). */
export function isFullAdmin(role: AccountRole | string | null | undefined): boolean {
    return role === 'admin';
}

/** Full admin or executive: unrestricted models, Reading Room access, and cross-member context (non-admin sessions for executive). */
export function isExecutiveRole(role: AccountRole | string | null | undefined): boolean {
    return role === 'admin' || role === 'executive';
}

/** Can manage team Marketplace capabilities (MCP, Skills, Workflows, Pinned Contexts) and moderate team ops (admin / co_admin only; executive is non-admin read-only). */
export function canManageTeamCapabilities(role: AccountRole | string | null | undefined): boolean {
    return role === 'admin' || role === 'co_admin';
}

/** Can view aggregate team usage analytics and read-only quota cards. */
export function canViewTeamAnalytics(role: AccountRole | string | null | undefined): boolean {
    return role === 'admin' || role === 'executive' || role === 'co_admin';
}
export type ResourceKind = 'session' | 'machine' | 'project' | 'file' | 'provider' | 'tool' | 'memory';
export const SHARED_MACHINE_ENGINES = ['agy', 'codex', 'claude'] as const;
export type SharedMachineEngine = (typeof SHARED_MACHINE_ENGINES)[number];
export const resourceActions = {
    session: ['read', 'send', 'stop', 'approve', 'configure'],
    machine: ['read', 'execute', 'execute:agy', 'execute:codex', 'execute:claude'],
    project: ['read', 'write'],
    file: ['read'],
    provider: ['use', 'quota'],
    tool: ['use'],
    memory: ['read', 'write'],
} as const;
export type Grant = { accountId: string; actions: string[] };
export type Policy = { ownerAccountId: string; version: number; adminManaged: boolean; grants: Grant[] };

/**
 * Resolve which CLI engines a machine grant permits.
 * - Explicit `execute:<engine>` tags restrict execution strictly to those engines.
 * - Plain `'execute'` with no `execute:<engine>` tags grants all 3 engines (backward-compatible).
 */
export function resolveAllowedMachineEngines(actions: readonly string[] | null | undefined): SharedMachineEngine[] {
    if (!Array.isArray(actions)) return [];
    const scoped = SHARED_MACHINE_ENGINES.filter((engine) => actions.includes(`execute:${engine}`));
    if (scoped.length > 0) return scoped;
    if (actions.includes('execute')) return [...SHARED_MACHINE_ENGINES];
    return [];
}

export function canExecuteMachine(actions: readonly string[] | null | undefined): boolean {
    return resolveAllowedMachineEngines(actions).length > 0;
}

export function canExecuteMachineEngine(actions: readonly string[] | null | undefined, engine: string): boolean {
    return resolveAllowedMachineEngines(actions).includes(engine as SharedMachineEngine);
}

export type SharedMachineCliAvailability = {
    agy: boolean;
    codex: boolean;
    claude: boolean;
    detectedAt?: number;
};

/**
 * Filter a host machine's `cliAvailability` strictly to the member's authorized engines.
 * Unauthorized engines are always reported as `false`; when a host reports explicit
 * booleans, those are honored so uninstalled CLIs are not advertised; when a legacy host
 * omits `cliAvailability`, authorized `claude`/`codex` default true and `agy` is true
 * when discovered in `modelCatalogs` or explicitly granted via `execute:agy`.
 */
export function buildSharedMachineCliAvailability(
    rawAvailability: Record<string, unknown> | null | undefined,
    rawCatalogs: Record<string, unknown> | null | undefined,
    rawActions: readonly string[] | null | undefined,
    allowedEngines: readonly SharedMachineEngine[],
): SharedMachineCliAvailability | undefined {
    if (allowedEngines.length === 0) return undefined;
    const allowedSet = new Set<SharedMachineEngine>(allowedEngines);
    const hasExplicitAgyGrant = Array.isArray(rawActions) && rawActions.includes('execute:agy');
    const resolveFlag = (eng: SharedMachineEngine): boolean => {
        if (!allowedSet.has(eng)) return false;
        if (rawAvailability && typeof rawAvailability[eng] === 'boolean') {
            return rawAvailability[eng] === true;
        }
        if (eng === 'agy') {
            return Boolean(rawCatalogs?.agy) || hasExplicitAgyGrant;
        }
        return true;
    };
    const detectedAt = rawAvailability && typeof rawAvailability.detectedAt === 'number'
        ? rawAvailability.detectedAt
        : undefined;
    return {
        agy: resolveFlag('agy'),
        codex: resolveFlag('codex'),
        claude: resolveFlag('claude'),
        ...(detectedAt !== undefined ? { detectedAt } : {}),
    };
}

export class AccessError extends Error {
    readonly statusCode: number;
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
        readonly details?: Record<string, unknown>,
    ) {
        super(message);
        this.statusCode = status;
    }
}
export function canManage(actor: Actor, policy: Policy): boolean {
    return actor.enabled && (actor.role === 'admin' || (actor.id === policy.ownerAccountId && !policy.adminManaged));
}
/** Admin is a management role, never an implicit content-reading grant. */
export function canAccess(actor: Actor, policy: Policy, action: string): boolean {
    return actor.enabled && (actor.id === policy.ownerAccountId || policy.grants.some(g => g.accountId === actor.id && g.actions.includes(action)));
}
export function validatePolicyChange(actor: Actor, current: Policy, input: { version: number; adminManaged: boolean; grants: Grant[] }, kind: ResourceKind): void {
    if (!canManage(actor, current)) throw new AccessError(403, 'sharing_forbidden', '没有权限修改此资源的共享');
    if (input.version !== current.version) throw new AccessError(409, 'sharing_conflict', '共享设置已变化，请刷新后重试');
    if (actor.role !== 'admin' && input.adminManaged !== current.adminManaged) throw new AccessError(403, 'admin_required', '只有管理员可以设置管理员管理');
    const members = new Set<string>();
    for (const grant of input.grants) {
        if (members.has(grant.accountId) || grant.accountId === current.ownerAccountId || grant.actions.length === 0 || new Set(grant.actions).size !== grant.actions.length || grant.actions.some(a => !(resourceActions[kind] as readonly string[]).includes(a))) {
            throw new AccessError(400, 'invalid_grants', '共享对象或操作范围无效');
        }
        members.add(grant.accountId);
    }
}
export function validateAccountChange(actor: Actor, target: Actor, patch: { role: AccountRole; enabled: boolean }, enabledAdmins: number): void {
    if (!actor.enabled || actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
    if (target.role === 'admin' && target.enabled && (patch.role !== 'admin' || !patch.enabled) && enabledAdmins <= 1) {
        throw new AccessError(409, 'last_admin', '至少保留一名有效管理员');
    }
}
