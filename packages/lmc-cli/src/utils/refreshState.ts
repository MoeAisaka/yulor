import type { Metadata } from '@/api/types';

/** Whether a refresh is somewhere between being asked for and having landed. */
export function isPendingState(state: Metadata['sessionConfigState']): boolean {
    return state === 'queued' || state === 'refreshing' || state === 'verifying';
}

/**
 * Clears orphaned/cancelled refresh metadata without stamping a fresh
 * `sessionConfigUpdatedAt` so the UI returns immediately to `idle` instead of
 * showing a spurious "Refresh complete" banner.
 */
export function clearStaleRefreshMetadata<T extends Partial<Metadata>>(
    metadata: T,
    opts: { clearPendingHandoff?: boolean } = {},
): T {
    return {
        ...metadata,
        sessionConfigState: 'applied',
        sessionConfigError: undefined,
        sessionConfigErrorKind: undefined,
        sessionConfigStage: undefined,
        sessionConfigRequestedAt: undefined,
        sessionConfigUpdatedAt: undefined,
        sessionConfigBackgroundWork: undefined,
        ...(opts.clearPendingHandoff ? { pendingHandoff: undefined } : {}),
    };
}

/**
 * Determines whether a runner exiting should clear pending refresh metadata:
 * - Never clear during an active refresh handoff (`refreshing` belongs to the daemon).
 * - When archiving, any pending refresh or pendingHandoff is permanently orphaned.
 * - On ordinary exit/detach/crash cleanup, only `queued` is strictly in-process
 *   RAM and can never execute after this process dies.
 */
export function shouldClearPendingRefreshOnExit(
    metadata: Partial<Metadata> | null | undefined,
    opts: { refreshHandoff?: boolean; archiveRequested?: boolean; ownershipLost?: boolean } = {},
): boolean {
    if (opts.refreshHandoff || opts.ownershipLost || !metadata) return false;
    if (opts.archiveRequested) {
        return isPendingState(metadata.sessionConfigState) || Boolean(metadata.pendingHandoff);
    }
    return metadata.sessionConfigState === 'queued';
}
