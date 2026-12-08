import type { SessionLifecycle } from '@/sync/sessionLifecycle';
import type { DisplayItem } from '@/hooks/useGroupedMessages';

const ABORTED_BY_USER_RE = /^aborted by user\.?$/i;

export function isAbortedByUserEventMessage(text: string | null | undefined): boolean {
    return typeof text === 'string' && ABORTED_BY_USER_RE.test(text.trim());
}

/**
 * Show a quiet gray footer notice at the bottom of the session transcript when
 * the latest turn ended because the user manually stopped/aborted it.
 * Deduplicates legacy Claude Code `"Aborted by user"` event rows and hides
 * itself once a newer turn starts or a newer follow-up prompt is sent.
 */
export function shouldShowStoppedByUserFooter(params: {
    isCurrentTurnRunning: boolean;
    turnLifecycle?: SessionLifecycle | null;
    latestItem?: DisplayItem | null;
}): boolean {
    if (params.isCurrentTurnRunning) return false;
    const timing = params.turnLifecycle?.timing;
    if (!timing || timing.status !== 'stopped') return false;

    const latest = params.latestItem;
    if (latest?.type === 'message') {
        const msg = latest.message;
        if (
            msg.kind === 'agent-event'
            && msg.event.type === 'message'
            && isAbortedByUserEventMessage(msg.event.message)
        ) {
            return false;
        }
        if (
            msg.kind === 'user-text'
            && typeof timing.endedAt === 'number'
            && timing.endedAt > 0
            && msg.createdAt > timing.endedAt + 1500
        ) {
            return false;
        }
    }

    return true;
}
