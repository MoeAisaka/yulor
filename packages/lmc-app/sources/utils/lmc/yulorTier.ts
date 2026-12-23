/**
 * Capability tiers of a member's own setup, derived only from the personal PCs
 * they have bound. Pure logic: no network, no React.
 *
 *  basic: no personal PC bound (cloud chat on shared hosts)
 *  plus : at least one PC reachable over passwordless SSH, not all running Yulor Companion yet
 *  pro  : all bound personal PCs have Yulor Companion installed
 */
import type { LanSshDeviceEntry } from '@/sync/apiAccounts';

export const LATEST_COMPANION_VERSION = '1.10.0';

export type YulorTierId = 'basic' | 'plus' | 'pro';
export type YulorTierUpgradeAction = 'ssh' | 'companion' | 'upgrade_companion' | 'manage';

export const YULOR_TIER_ORDER: readonly YulorTierId[] = ['basic', 'plus', 'pro'];

export interface YulorTierSummary {
    tier: YulorTierId;
    boundDeviceCount: number;
    companionDeviceCount: number;
    outdatedCompanionCount: number;
    nextTier: YulorTierId | null;
    primaryAction: YulorTierUpgradeAction;
}

function compareSemver(a: string, b: string): number {
    const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
    const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

/** A missing version counts as outdated: the component predates version reporting. */
export function isCompanionOutdated(version?: string): boolean {
    if (!version || !version.trim()) return true;
    return compareSemver(version.trim(), LATEST_COMPANION_VERSION) < 0;
}

export function resolveYulorTier(devices: readonly LanSshDeviceEntry[] | null | undefined): YulorTierSummary {
    const bound = devices ?? [];
    const companions = bound.filter((d) => d.companion?.installed === true);
    const outdatedCompanionCount = companions.filter((d) => isCompanionOutdated(d.companion?.version)).length;
    const counts = {
        boundDeviceCount: bound.length,
        companionDeviceCount: companions.length,
        outdatedCompanionCount,
    };
    if (bound.length === 0) {
        return { tier: 'basic', ...counts, nextTier: 'plus', primaryAction: 'ssh' };
    }
    if (companions.length < bound.length) {
        return { tier: 'plus', ...counts, nextTier: 'pro', primaryAction: 'companion' };
    }
    return {
        tier: 'pro',
        ...counts,
        nextTier: null,
        primaryAction: outdatedCompanionCount > 0 ? 'upgrade_companion' : 'manage',
    };
}
