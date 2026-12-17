/**
 * Pure rules behind the member "Dynamic compute cluster access" control, shared
 * by the member editor, the onboarding preset and the pending-approval panel.
 */
import type { MemberClusterAccess, MemberGovernancePolicyPatch, PolicyEngine } from '@/sync/apiAccounts';

export const CLUSTER_ACCESS_ENGINES: readonly PolicyEngine[] = ['claude', 'codex', 'agy'];

export const DISABLED_CLUSTER_ACCESS: MemberClusterAccess = { enabled: false, engines: [] };

const CLUSTER_POOL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;

/** A member-level pool override, or null to inherit the pool bound to the member's department. */
export function normalizeClusterPoolOverride(value: unknown): string | null {
    return typeof value === 'string' && CLUSTER_POOL_ID_PATTERN.test(value) ? value : null;
}

/**
 * Mirrors the server: disabled access carries no engines and no pool override; engines keep a
 * stable order. `poolId` is present only when an explicit override is set.
 */
export function normalizeClusterAccess(raw: MemberClusterAccess | null | undefined): MemberClusterAccess {
    if (!raw || raw.enabled !== true) return { enabled: false, engines: [] };
    const poolId = normalizeClusterPoolOverride(raw.poolId);
    return {
        enabled: true,
        engines: CLUSTER_ACCESS_ENGINES.filter((engine) => raw.engines?.includes(engine)),
        ...(poolId ? { poolId } : {}),
    };
}

/** Sets or clears (null = inherit by department) the member's explicit pool. */
export function setClusterAccessPool(current: MemberClusterAccess, poolId: string | null): MemberClusterAccess {
    if (!current.enabled) return current;
    return normalizeClusterAccess({ enabled: true, engines: current.engines, poolId });
}

/**
 * What to send when saving. A cleared override is sent as an explicit null so the
 * server drops a stored one; servers without pools never see the field.
 */
export function clusterAccessPayload(
    next: MemberClusterAccess,
    previous?: MemberClusterAccess | null,
): MemberClusterAccess {
    const normalized = normalizeClusterAccess(next);
    if (normalized.poolId || !normalizeClusterAccess(previous).poolId) return normalized;
    return { ...normalized, poolId: null };
}

export function setClusterAccessEnabled(current: MemberClusterAccess, enabled: boolean): MemberClusterAccess {
    if (!enabled) return { enabled: false, engines: [] };
    const normalized = normalizeClusterAccess({ enabled: true, engines: current.engines, poolId: current.poolId });
    return { ...normalized, engines: normalized.engines.length ? normalized.engines : [...CLUSTER_ACCESS_ENGINES] };
}

/** The last remaining engine cannot be removed; turn cluster access off instead. */
export function toggleClusterAccessEngine(current: MemberClusterAccess, engine: PolicyEngine): MemberClusterAccess {
    if (!current.enabled) return current;
    const has = current.engines.includes(engine);
    if (has && current.engines.length <= 1) return current;
    const next = has ? current.engines.filter((item) => item !== engine) : [...current.engines, engine];
    return normalizeClusterAccess({ enabled: true, engines: next, poolId: current.poolId });
}

export function sameClusterAccess(
    a: MemberClusterAccess | null | undefined,
    b: MemberClusterAccess | null | undefined,
): boolean {
    const left = normalizeClusterAccess(a);
    const right = normalizeClusterAccess(b);
    return left.enabled === right.enabled
        && left.engines.join() === right.engines.join()
        && (left.poolId ?? null) === (right.poolId ?? null);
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
