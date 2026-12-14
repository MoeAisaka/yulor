export type RefreshMetadata = {
    sessionConfigState?: 'queued' | 'refreshing' | 'verifying' | 'applied' | 'error';
    sessionConfigUpdatedAt?: number;
    sessionConfigRequestedAt?: number;
    sessionConfigBackgroundWork?: string[] | null;
    lifecycleState?: string;
};
export type RefreshSessionState = {
    active?: boolean;
    thinking?: boolean;
    agentState?: { requests?: Record<string, unknown> | null } | null;
};
const REFRESH_SLOW_MS = 30_000;
const REFRESH_STALLED_MS = 90_000;
/** Grace window for a queued refresh whose runner is already offline/dead. */
export const REFRESH_OFFLINE_QUEUED_STALLED_MS = 15_000;
/** Timeout for an active, idle session with no permissions/background work stuck in queued. */
export const REFRESH_IDLE_QUEUED_STALLED_MS = 10 * 60_000;
/** Absolute ceiling for any queued refresh regardless of session signals. */
export const REFRESH_QUEUED_MAX_MS = 2 * 60 * 60_000;

export function isRefreshPending(state: RefreshMetadata['sessionConfigState']) {
    return state === 'queued' || state === 'refreshing' || state === 'verifying';
}
export function refreshProgress(meta: RefreshMetadata, now: number, session?: RefreshSessionState) {
    const pendingState = isRefreshPending(meta.sessionConfigState);
    if (meta.lifecycleState === 'archived' && (pendingState || meta.sessionConfigState === 'error')) {
        return { pending: false, stalled: false, elapsed: 0, slow: false, visible: false };
    }
    const stamp = meta.sessionConfigUpdatedAt ?? meta.sessionConfigRequestedAt;
    const elapsed = stamp ? Math.max(0, now - stamp) : 0;
    const handoffStarted = meta.sessionConfigState === 'refreshing' || meta.sessionConfigState === 'verifying';
    const hasPendingRequests = Boolean(session?.agentState?.requests && Object.keys(session.agentState.requests).length > 0);
    const queuedStalled = meta.sessionConfigState === 'queued' && !!stamp && (
        (session?.active === false && elapsed >= REFRESH_OFFLINE_QUEUED_STALLED_MS)
        || (session?.active === true && !session.thinking && !hasPendingRequests
            && meta.sessionConfigBackgroundWork == null && elapsed >= REFRESH_IDLE_QUEUED_STALLED_MS)
        || elapsed >= REFRESH_QUEUED_MAX_MS
    );
    const stalled = pendingState && ((handoffStarted && !!meta.sessionConfigUpdatedAt && elapsed >= REFRESH_STALLED_MS) || queuedStalled);
    const pending = pendingState && !stalled;
    return {
        pending, stalled, elapsed,
        slow: pending && elapsed >= REFRESH_SLOW_MS,
        visible: pending || stalled || meta.sessionConfigState === 'error' ||
            (meta.sessionConfigState === 'applied' && !!meta.sessionConfigUpdatedAt && elapsed < 10_000),
    };
}

/**
 * What a queued refresh is actually waiting for.
 *
 * Only the runtime knows a real turn boundary, so the app cannot say when the
 * relaunch will happen — but it can say what is in the way, and the three cases
 * are not equally patient. A turn ends on its own; a permission request waits
 * for the person reading the banner, and saying nothing there leaves them
 * watching a counter climb over a prompt only they can clear.
 */
export type RefreshWaitReason = 'permission' | 'thinking' | 'queue';

export function refreshWaitReason(session: {
    thinking?: boolean;
    agentState?: { requests?: Record<string, unknown> | null } | null;
}): RefreshWaitReason {
    const requests = session.agentState?.requests;
    if (requests && Object.keys(requests).length > 0) return 'permission';
    if (session.thinking) return 'thinking';
    return 'queue';
}
