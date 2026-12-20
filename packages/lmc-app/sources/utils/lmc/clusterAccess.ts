/**
 * Pure rules behind the member "Dynamic compute cluster access" control, shared
 * by the member editor, the onboarding preset and the pending-approval panel.
 */
import type { ClusterMultiPoolMode, MemberClusterAccess, MemberGovernancePolicyPatch, PolicyEngine } from '@/sync/apiAccounts';

export const CLUSTER_ACCESS_ENGINES: readonly PolicyEngine[] = ['claude', 'codex', 'agy'];

export const DISABLED_CLUSTER_ACCESS: MemberClusterAccess = { enabled: false, engines: [] };

export const MAX_MEMBER_EXTRA_POOLS = 16;
export const CLUSTER_MULTI_POOL_MODES: readonly ClusterMultiPoolMode[] = ['primary_first', 'best_fit'];

const CLUSTER_POOL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;

/** A member-level pool override, or null to inherit the pool bound to the member's department. */
export function normalizeClusterPoolOverride(value: unknown): string | null {
    return typeof value === 'string' && CLUSTER_POOL_ID_PATTERN.test(value) ? value : null;
}

export function readMultiPoolMode(value: unknown): ClusterMultiPoolMode | null {
    return CLUSTER_MULTI_POOL_MODES.find((mode) => mode === value) ?? null;
}

/** Pool grants of a policy: only what is set, duplicates and the primary override dropped. */
function poolGrants(raw: MemberClusterAccess | null | undefined): Pick<MemberClusterAccess, 'poolId' | 'extraPoolIds' | 'multiPoolMode'> {
    const poolId = normalizeClusterPoolOverride(raw?.poolId);
    const extraPoolIds = Array.isArray(raw?.extraPoolIds)
        ? [...new Set(raw.extraPoolIds)].filter((id) => normalizeClusterPoolOverride(id) !== null && id !== poolId).slice(0, MAX_MEMBER_EXTRA_POOLS)
        : [];
    const multiPoolMode = readMultiPoolMode(raw?.multiPoolMode);
    return {
        ...(poolId ? { poolId } : {}),
        ...(extraPoolIds.length > 0 ? { extraPoolIds } : {}),
        ...(multiPoolMode ? { multiPoolMode } : {}),
    };
}

/**
 * Mirrors the server: disabled access carries no engines but keeps its pool grants, so switching
 * access off and on again loses nothing (a save replaces the whole stored policy). Engines keep a
 * stable order; the pool fields are present only when set.
 */
export function normalizeClusterAccess(raw: MemberClusterAccess | null | undefined): MemberClusterAccess {
    const enabled = raw?.enabled === true;
    return {
        enabled,
        engines: enabled ? CLUSTER_ACCESS_ENGINES.filter((engine) => raw.engines?.includes(engine)) : [],
        ...poolGrants(raw),
    };
}

/**
 * Sets or clears (null = inherit by department) the member's explicit primary pool. The pool that
 * becomes primary leaves the extra ones; pass what "inherit" resolves to so that one leaves too.
 */
export function setClusterAccessPool(
    current: MemberClusterAccess,
    poolId: string | null,
    inheritedPoolId?: string | null,
): MemberClusterAccess {
    if (!current.enabled) return current;
    const primary = poolId ?? inheritedPoolId ?? null;
    return normalizeClusterAccess({ ...current, poolId, extraPoolIds: current.extraPoolIds?.filter((id) => id !== primary) });
}

/** Grants or revokes one extra pool. The primary pool is never an extra one. */
export function toggleClusterAccessExtraPool(
    current: MemberClusterAccess,
    poolId: string,
    primaryPoolId?: string | null,
): MemberClusterAccess {
    if (!current.enabled) return current;
    const extras = (current.extraPoolIds ?? []).filter((id) => id !== primaryPoolId);
    if (extras.includes(poolId)) return normalizeClusterAccess({ ...current, extraPoolIds: extras.filter((id) => id !== poolId) });
    if (poolId === primaryPoolId || extras.length >= MAX_MEMBER_EXTRA_POOLS) return current;
    return normalizeClusterAccess({ ...current, extraPoolIds: [...extras, poolId] });
}

/** Null follows the cluster default. */
export function setClusterAccessMultiPoolMode(current: MemberClusterAccess, mode: ClusterMultiPoolMode | null): MemberClusterAccess {
    return current.enabled ? normalizeClusterAccess({ ...current, multiPoolMode: mode }) : current;
}

/**
 * What to send when saving. A cleared pool field is sent as an explicit null so the server drops
 * the stored one; a server that never returned a field never sees it.
 */
export function clusterAccessPayload(
    next: MemberClusterAccess,
    previous?: MemberClusterAccess | null,
): MemberClusterAccess {
    const normalized = normalizeClusterAccess(next);
    const before = normalizeClusterAccess(previous);
    return {
        ...normalized,
        ...(before.poolId && !normalized.poolId ? { poolId: null } : {}),
        ...(before.extraPoolIds && !normalized.extraPoolIds ? { extraPoolIds: null } : {}),
        ...(before.multiPoolMode && !normalized.multiPoolMode ? { multiPoolMode: null } : {}),
    };
}

export function setClusterAccessEnabled(current: MemberClusterAccess, enabled: boolean): MemberClusterAccess {
    const normalized = normalizeClusterAccess({ ...current, enabled });
    if (!enabled) return normalized;
    return { ...normalized, engines: normalized.engines.length ? normalized.engines : [...CLUSTER_ACCESS_ENGINES] };
}

/** The last remaining engine cannot be removed; turn cluster access off instead. */
export function toggleClusterAccessEngine(current: MemberClusterAccess, engine: PolicyEngine): MemberClusterAccess {
    if (!current.enabled) return current;
    const has = current.engines.includes(engine);
    if (has && current.engines.length <= 1) return current;
    const next = has ? current.engines.filter((item) => item !== engine) : [...current.engines, engine];
    return normalizeClusterAccess({ ...current, engines: next });
}

export function sameClusterAccess(
    a: MemberClusterAccess | null | undefined,
    b: MemberClusterAccess | null | undefined,
): boolean {
    const left = normalizeClusterAccess(a);
    const right = normalizeClusterAccess(b);
    return left.enabled === right.enabled
        && left.engines.join() === right.engines.join()
        && (left.poolId ?? null) === (right.poolId ?? null)
        && [...(left.extraPoolIds ?? [])].sort().join() === [...(right.extraPoolIds ?? [])].sort().join()
        && (left.multiPoolMode ?? null) === (right.multiPoolMode ?? null);
}

/**
 * Policy to send with an approval. The server replaces the preset policy with
 * the request's policy, so a changed cluster choice must carry the preset's
 * other rules along; an unchanged one is left to the preset.
 */
export function buildApprovalClusterPolicy({
    useDefaultPreset,
    presetPolicy,
    access,
}: {
    useDefaultPreset: boolean;
    presetPolicy: MemberGovernancePolicyPatch | null | undefined;
    access: MemberClusterAccess;
}): MemberGovernancePolicyPatch | undefined {
    if (useDefaultPreset) {
        if (sameClusterAccess(access, presetPolicy?.clusterAccess)) return undefined;
        return { ...presetPolicy, clusterAccess: normalizeClusterAccess(access) };
    }
    return access.enabled ? { clusterAccess: normalizeClusterAccess(access) } : undefined;
}
