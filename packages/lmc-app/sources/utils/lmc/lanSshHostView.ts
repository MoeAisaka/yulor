export interface LanSshHostCandidate {
    id: string;
    active: boolean;
    portable: boolean;
    synced: boolean;
}

/**
 * Regular members in a dynamically scheduled / shared-host center only interact
 * with portable shared hosts whose SSH identity & bound PCs sync universally.
 * Exposing individual backend hostnames and manual egress-host switching adds
 * infrastructure noise with no user-facing meaning.
 *
 * Administrators, single-account owners, and any user with owned personal or
 * non-portable hosts keep the full per-host selector.
 */
export function shouldShowLanSshHostSelector(params: {
    accountLoaded: boolean;
    canManageDevices: boolean;
    ownedMachineCount: number;
    hosts: ReadonlyArray<Pick<LanSshHostCandidate, 'portable'>>;
}): boolean {
    if (params.ownedMachineCount > 0) return true;
    if (params.hosts.some((host) => !host.portable)) return true;
    if (!params.accountLoaded) return false;
    return params.canManageDevices;
}

/**
 * Pick the preferred backend verification host.
 * Prefers online synced portable hosts -> online portable hosts -> any online host
 * -> any portable host -> first available host.
 *
 * When `autoSwitchWhenOffline` is enabled (unified member view where the host
 * selector is hidden), automatically rotates away from an offline selected host
 * whenever another online host is available.
 */
export function pickPreferredLanSshHostId(
    hosts: ReadonlyArray<LanSshHostCandidate>,
    currentHostId: string,
    options?: { autoSwitchWhenOffline?: boolean },
): string {
    if (hosts.length === 0) return '';
    const bestOnline = hosts.find((host) => host.portable && host.active && host.synced)
        ?? hosts.find((host) => host.portable && host.active)
        ?? hosts.find((host) => host.active);
    const existing = currentHostId ? hosts.find((host) => host.id === currentHostId) : undefined;
    if (existing) {
        if (options?.autoSwitchWhenOffline && !existing.active && bestOnline) {
            return bestOnline.id;
        }
        return existing.id;
    }
    return bestOnline?.id ?? hosts.find((host) => host.portable)?.id ?? hosts[0].id;
}

/**
 * Find the next online fallback host (excluding already-failed host IDs) when
 * a member's hidden auto-selected host fails to load SSH status.
 */
export function findFallbackOnlineLanSshHostId(
    hosts: ReadonlyArray<LanSshHostCandidate>,
    failedHostIds: ReadonlySet<string>,
): string {
    const candidates = hosts.filter((host) => host.active && !failedHostIds.has(host.id));
    if (candidates.length === 0) return '';
    return (
        candidates.find((host) => host.portable && host.synced)?.id
        ?? candidates.find((host) => host.portable)?.id
        ?? candidates[0].id
    );
}
