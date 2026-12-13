/**
 * Pure rules behind the member "Dynamic compute cluster access" control, shared
 * by the member editor, the onboarding preset and the pending-approval panel.
 */
import type { MemberClusterAccess, MemberGovernancePolicyPatch, PolicyEngine } from '@/sync/apiAccounts';

export const CLUSTER_ACCESS_ENGINES: readonly PolicyEngine[] = ['claude', 'codex', 'agy'];

export const DISABLED_CLUSTER_ACCESS: MemberClusterAccess = { enabled: false, engines: [] };

/** Mirrors the server: disabled access carries no engines; engines keep a stable order. */
export function normalizeClusterAccess(raw: MemberClusterAccess | null | undefined): MemberClusterAccess {
    if (!raw || raw.enabled !== true) return { enabled: false, engines: [] };
    return {
        enabled: true,
        engines: CLUSTER_ACCESS_ENGINES.filter((engine) => raw.engines?.includes(engine)),
    };
}

export function setClusterAccessEnabled(current: MemberClusterAccess, enabled: boolean): MemberClusterAccess {
    if (!enabled) return { enabled: false, engines: [] };
    const engines = normalizeClusterAccess({ enabled: true, engines: current.engines }).engines;
    return { enabled: true, engines: engines.length ? engines : [...CLUSTER_ACCESS_ENGINES] };
}

/** The last remaining engine cannot be removed; turn cluster access off instead. */
export function toggleClusterAccessEngine(current: MemberClusterAccess, engine: PolicyEngine): MemberClusterAccess {
    if (!current.enabled) return current;
    const has = current.engines.includes(engine);
    if (has && current.engines.length <= 1) return current;
    const next = has ? current.engines.filter((item) => item !== engine) : [...current.engines, engine];
    return normalizeClusterAccess({ enabled: true, engines: next });
}

export function sameClusterAccess(
    a: MemberClusterAccess | null | undefined,
    b: MemberClusterAccess | null | undefined,
): boolean {
    const left = normalizeClusterAccess(a);
    const right = normalizeClusterAccess(b);
    return left.enabled === right.enabled && left.engines.join() === right.engines.join();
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
