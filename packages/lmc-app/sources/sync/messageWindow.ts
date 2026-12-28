import { compareDisplayMessages } from './messageDisplayOrder';
import type { NormalizedMessage } from './typesRaw';
import type { AgentState } from './storageTypes';
import type { Message } from './typesMessage';
import { createReducer, reducer, type ReducerState } from './reducer/reducer';
import { resolvePatrolWakeup } from '@/utils/lmc/patrolWakeup';

export type MessageWindowEdge = 'newest' | 'older';
export const WEB_MESSAGE_WINDOW_POLICY = {
    completedTurnsToKeep: 2,
    /** Keep up to this many consecutive trailing routine/self-woken turns so one preceding human anchor stays resident. */
    maxTrailingRoutineTurns: 10,
    /** Cap extra bytes retained beyond `completedTurnsToKeep` when bridging back to the human anchor (the default 2 turns and human anchor stay un-truncated). */
    maxRoutineExtensionBytes: 2 * 1024 * 1024,
} as const;

function isRoutineNormalizedUser(message: NormalizedMessage): boolean {
    if (message.role !== 'user') return false;
    return resolvePatrolWakeup({
        text: message.content.text,
        displayText: message.meta?.displayText,
        meta: message.meta,
    })?.kind === 'routine';
}

function estimateSliceBytes(messages: readonly NormalizedMessage[], start: number, endInclusive: number): number {
    let total = 0;
    for (let i = start; i <= endInclusive; i++) {
        total += estimateNormalizedMessageBytes(messages[i]);
    }
    return total;
}

export function estimateNormalizedMessageBytes(value: unknown): number {
    const seen = new Set<object>();

    const visit = (current: unknown): number => {
        if (current == null) return 4;
        if (typeof current === 'string') return current.length * 2;
        if (typeof current === 'number') return 8;
        if (typeof current === 'boolean') return 4;
        if (typeof current !== 'object') return 0;
        if (seen.has(current)) return 0;
        seen.add(current);
        if (Array.isArray(current)) {
            return 8 + current.reduce((total, item) => total + visit(item), 0);
        }
        return 16 + Object.values(current).reduce((total, item) => total + visit(item), 0);
    };

    return visit(value);
}

function compareChronologically(a: NormalizedMessage, b: NormalizedMessage): number {
    const sequenceDelta = (a.serverSeq ?? Number.POSITIVE_INFINITY) - (b.serverSeq ?? Number.POSITIVE_INFINITY);
    if (Number.isFinite(sequenceDelta) && sequenceDelta !== 0) return sequenceDelta;
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.id.localeCompare(b.id);
}

/** Keep two completed turns plus any active turn; never truncate payloads.
 * Realtime progress and manual history loads do not evict anything. Only a
 * newly observed main-turn completion advances the resident-history boundary.
 */
export function mergeAndSelectMessageWindow(
    existing: readonly NormalizedMessage[],
    incoming: readonly NormalizedMessage[],
    _edge: MessageWindowEdge,
): {
    messages: NormalizedMessage[];
    estimatedBytes: number;
    evictedIds: string[];
    compactedIds: string[];
    windowStartSeq?: number;
} {
    const mergedById = new Map(existing.map(message => [message.id, message]));
    for (const message of incoming) mergedById.set(message.id, message);
    const merged = [...mergedById.values()].sort(compareChronologically);
    const existingIds = new Set(existing.map(message => message.id));
    const latestExisting = [...existing].sort(compareChronologically).at(-1);
    const completed: number[] = [];
    const completedTurnIds = new Set<string>();
    let hasContent = false;
    let newCompletion = false;
    for (let index = 0; index < merged.length; index++) {
        const message = merged[index];
        if (message.isSidechain) continue;
        if (message.role === 'event' && message.content.type === 'ready') {
            if (!hasContent || (message.turnId && completedTurnIds.has(message.turnId))) continue;
            completed.push(index);
            if (message.turnId) completedTurnIds.add(message.turnId);
            hasContent = false;
            if (!existingIds.has(message.id) && (!latestExisting || compareChronologically(message, latestExisting) > 0)) newCompletion = true;
        } else if (message.role === 'user' || (message.role === 'agent' && message.content.length > 0)) {
            hasContent = true;
        }
    }
    // Build queue tracking once so both routine-turn classification and early-queued
    // prompt retention share the exact same release/withdrawal view.
    const withdrawnKeys = new Set<string>();
    const firstReleaseIndex = new Map<string, number>();
    const userByQueueKey = new Map<string, NormalizedMessage>();
    let lastIdleUserIndex = -1;
    if (newCompletion && completed.length > WEB_MESSAGE_WINDOW_POLICY.completedTurnsToKeep) {
        for (let index = 0; index < merged.length; index++) {
            const message = merged[index];
            if (message.role === 'user') {
                if (!message.meta?.queueKey && message.meta?.sentFrom) {
                    lastIdleUserIndex = index;
                }
                if (!message.isSidechain) {
                    if (message.meta?.queueKey) userByQueueKey.set(message.meta.queueKey, message);
                    if (message.localId) userByQueueKey.set(message.localId, message);
                    userByQueueKey.set(message.id, message);
                }
            }
            if (message.isSidechain || message.role !== 'event') continue;
            if (message.content.type === 'queue-withdrawn') {
                withdrawnKeys.add(message.content.key);
            } else if (message.content.type === 'queue-released') {
                for (const key of message.content.keys) {
                    if (!firstReleaseIndex.has(key)) firstReleaseIndex.set(key, index);
                }
            }
        }
    }

    type CompletedTurnKind = 'human' | 'routine' | 'promptless';
    const classifyCompletedTurn = (turnIndex: number): CompletedTurnKind => {
        const start = turnIndex === 0 ? 0 : completed[turnIndex - 1] + 1;
        const end = completed[turnIndex];
        let userCount = 0;
        for (let index = start; index <= end; index++) {
            const message = merged[index];
            if (message.isSidechain) continue;
            if (message.role === 'user') {
                const qk = message.meta?.queueKey;
                if (qk) {
                    if (withdrawnKeys.has(qk)) continue;
                    const relIdx = firstReleaseIndex.get(qk);
                    if (relIdx === undefined || relIdx < start || relIdx > end) continue;
                }
                if (!isRoutineNormalizedUser(message)) return 'human';
                userCount += 1;
            } else if (message.role === 'event' && message.content.type === 'queue-released') {
                for (const key of message.content.keys) {
                    if (withdrawnKeys.has(key)) continue;
                    const releasedUser = userByQueueKey.get(key);
                    if (!releasedUser || !isRoutineNormalizedUser(releasedUser)) return 'human';
                    userCount += 1;
                }
            }
        }
        return userCount > 0 ? 'routine' : 'promptless';
    };

    let cutoff = 0;
    if (newCompletion && completed.length > WEB_MESSAGE_WINDOW_POLICY.completedTurnsToKeep) {
        let firstKeptTurn = completed.length - WEB_MESSAGE_WINDOW_POLICY.completedTurnsToKeep;
        let allDefaultKeptBridgeable = true;
        let sawRoutine = false;
        for (let t = firstKeptTurn; t < completed.length; t++) {
            const kind = classifyCompletedTurn(t);
            if (kind === 'human') {
                allDefaultKeptBridgeable = false;
                break;
            }
            if (kind === 'routine') sawRoutine = true;
        }
        if (allDefaultKeptBridgeable) {
            let candidate = firstKeptTurn - 1;
            let bridgedCount = completed.length - firstKeptTurn;
            let extraBridgedBytes = 0;
            let foundAnchor = -1;
            while (candidate >= 0) {
                const kind = classifyCompletedTurn(candidate);
                if (kind === 'human') {
                    foundAnchor = candidate;
                    break;
                }
                // A promptless head turn (turnIndex === 0) may simply be a truncated human turn
                // whose prompt fell outside the initial page; keep it as the anchor when trailing
                // routine turns follow it, while letting purely promptless histories evict normally.
                if (kind === 'promptless' && candidate === 0) {
                    if (sawRoutine) foundAnchor = 0;
                    break;
                }
                if (bridgedCount >= WEB_MESSAGE_WINDOW_POLICY.maxTrailingRoutineTurns) break;
                const turnStart = candidate === 0 ? 0 : completed[candidate - 1] + 1;
                const turnBytes = estimateSliceBytes(merged, turnStart, completed[candidate]);
                if (extraBridgedBytes + turnBytes > WEB_MESSAGE_WINDOW_POLICY.maxRoutineExtensionBytes) break;
                extraBridgedBytes += turnBytes;
                bridgedCount += 1;
                if (kind === 'routine') sawRoutine = true;
                candidate -= 1;
            }
            if (foundAnchor >= 0) {
                firstKeptTurn = foundAnchor;
            }
        }
        cutoff = firstKeptTurn > 0 ? completed[firstKeptTurn - 1] + 1 : 0;
    }

    const contiguous = merged.slice(cutoff);
    let windowStartSeq: number | undefined;
    for (const message of contiguous) {
        if (message.serverSeq !== undefined && (windowStartSeq === undefined || message.serverSeq < windowStartSeq)) {
            windowStartSeq = message.serverSeq;
        }
    }
    if (cutoff === 0) {
        return {
            messages: contiguous,
            estimatedBytes: contiguous.reduce((total, message) => total + estimateNormalizedMessageBytes(message), 0),
            evictedIds: [],
            compactedIds: [],
            windowStartSeq,
        };
    }

    // Queued prompts (and their paired attachments) carry an earlier serverSeq
    // than the turn where `queue-released` actually consumes them. Keep any
    // pre-cutoff prompt/attachment whose first durable release sits inside the
    // retained window, or that is still waiting to be released.
    const retainedEarly: NormalizedMessage[] = [];
    const evictedIds: string[] = [];
    for (let index = 0; index < cutoff; index++) {
        const message = merged[index];
        const key = message.meta?.queueKey ?? (message.role === 'user' ? message.localId ?? message.id : undefined);
        const releaseIndex = key ? firstReleaseIndex.get(key) : undefined;
        const keepForRetainedTurn = Boolean(key && !withdrawnKeys.has(key) && (
            releaseIndex !== undefined
                ? releaseIndex >= cutoff
                : Boolean(message.meta?.queueKey) && index > lastIdleUserIndex
        ));
        if (keepForRetainedTurn) {
            retainedEarly.push(message);
        } else {
            evictedIds.push(message.id);
        }
    }

    const messages = retainedEarly.length > 0 ? [...retainedEarly, ...contiguous] : contiguous;
    return {
        messages,
        estimatedBytes: messages.reduce((total, message) => total + estimateNormalizedMessageBytes(message), 0),
        evictedIds,
        compactedIds: [],
        windowStartSeq,
    };
}

/**
 * Structural equality over the plain-data object graphs the reducer emits.
 * Used to keep the previous derived Message object (and with it every row
 * component's memo identity) when a full rebuild reproduces identical content.
 */
export function derivedMessagesEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== typeof b) return false;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false;
        for (let index = 0; index < a.length; index++) {
            if (!derivedMessagesEqual(a[index], b[index])) return false;
        }
        return true;
    }
    const aKeys = Object.keys(a as Record<string, unknown>);
    const bKeys = Object.keys(b as Record<string, unknown>);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
        if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
        if (!derivedMessagesEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false;
    }
    return true;
}

export function rebuildDerivedMessageWindow(
    sourceMessages: readonly NormalizedMessage[],
    agentState?: AgentState | null,
): {
    reducerState: ReducerState;
    messages: Message[];
    messagesMap: Record<string, Message>;
    todos: ReturnType<typeof reducer>['todos'];
    hasReadyEvent: boolean;
} {
    const reducerState = createReducer();
    // Only ever called after older messages were evicted or compacted away.
    reducerState.windowTruncated = true;
    const reducerResult = reducer(reducerState, [...sourceMessages].sort(compareChronologically), agentState);
    const messagesMap: Record<string, Message> = {};
    for (const message of reducerResult.messages) {
        messagesMap[message.id] = message;
    }
    return {
        reducerState,
        messages: Object.values(messagesMap).sort(compareDisplayMessages),
        messagesMap,
        todos: reducerResult.todos,
        hasReadyEvent: reducerResult.hasReadyEvent === true,
    };
}
