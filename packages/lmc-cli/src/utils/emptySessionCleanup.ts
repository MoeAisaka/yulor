import type { Metadata } from '@/api/types';

export interface EmptySessionExitContext {
    /** True when this runner reconnected/resumed an existing Yulor session rather than creating a fresh one. */
    reconnected?: boolean;
    /** True when exiting to hand off to a refreshed or engine-switched runner. */
    refreshHandoff?: boolean;
    /** True when another live runner took over session ownership. */
    ownershipLost?: boolean;
    /** True once any user prompt, turn, or inherited handoff has occurred during this run. */
    hadUserInteraction?: boolean;
    /** True when Claude native interactive mode minted a local UUID before writing any transcript. */
    nativeUnwritten?: boolean;
}

const REFRESH_PENDING_STATES = new Set(['queued', 'refreshing', 'verifying']);

/**
 * True when a session has zero meaningful conversation content and no
 * recoverable native provider thread, so leaving `lifecycleState: 'running'`
 * after its runner exits would only strand an unresumable empty ghost session.
 */
export function isUnstartedEmptySessionMetadata(
    metadata: Metadata | null | undefined,
    options: { nativeUnwritten?: boolean } = {},
): boolean {
    if (!metadata) return false;
    if (metadata.lifecycleState === 'archived') return false;
    if (metadata.sessionConfigState && REFRESH_PENDING_STATES.has(metadata.sessionConfigState)) return false;
    if (metadata.pendingHandoff) return false;
    if (metadata.orchestration) return false;
    if (metadata.summary?.text?.trim()) return false;
    const lastMeaningfulMessageAt = (metadata as Record<string, unknown>).lastMeaningfulMessageAt;
    if (typeof lastMeaningfulMessageAt === 'number' && lastMeaningfulMessageAt > 0) return false;
    if (metadata.parentSessionId) return false;
    const hasNativeThread = Boolean(
        metadata.codexThreadId
        || metadata.agyConversationId
        || (metadata.claudeSessionId && !options.nativeUnwritten),
    );
    if (hasNativeThread) return false;
    return true;
}

/** True when Claude CLI args request resuming or continuing an existing thread. */
export function hasClaudeResumeArg(args?: readonly string[]): boolean {
    if (!args?.length) return false;
    return args.some((arg) =>
        arg === '--resume'
        || arg === '-r'
        || arg === '--continue'
        || arg === '-c'
        || arg.startsWith('--resume=')
        || arg.startsWith('-r='),
    );
}

/**
 * Decides whether a runner exiting cleanly/abnormally should stamp
 * `lifecycleState: 'archived'` to prevent empty unstarted sessions from
 * lingering as ghost "New chat" rows in the active sidebar.
 */
export function shouldArchiveEmptySessionOnExit(
    metadata: Metadata | null | undefined,
    context: EmptySessionExitContext,
): boolean {
    if (context.reconnected || context.refreshHandoff || context.ownershipLost || context.hadUserInteraction) {
        return false;
    }
    return isUnstartedEmptySessionMetadata(metadata, { nativeUnwritten: context.nativeUnwritten });
}
