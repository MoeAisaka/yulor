/**
 * Pure state helpers for immediate send and turn-queue action feedback.
 * Keeps per-row double-click locks, post-RPC settle windows, and optimistic
 * queue rows deterministic and easy to unit-test.
 */
import type { QueuedPrompt } from '@/sync/turnQueue';

export type QueueRowActionKind = 'steer' | 'promote' | 'withdraw' | 'edit' | 'save' | 'cancel';
export type QueueRowActionPhase = 'pending' | 'settling';

export interface QueueRowActionState {
    kind: QueueRowActionKind;
    phase: QueueRowActionPhase;
    startedAt: number;
}

export interface OptimisticQueueEntry {
    id: string;
    preview: string;
    startedAt: number;
    /** Once sendMessage succeeds, keep a brief grace window so the row never blinks before messages/queue sync paints. */
    settledAt?: number;
}

export type ComposerSendFeedbackPhase = 'sending' | 'queueing' | 'sent' | 'queued';

export interface ComposerSendFeedback {
    id: string;
    phase: ComposerSendFeedbackPhase;
    hasAttachments: boolean;
    startedAt: number;
}

export const DEFAULT_QUEUE_SETTLE_TIMEOUT_MS = 6_000;
export const DEFAULT_OPTIMISTIC_MAX_AGE_MS = 15_000;

/** A row stays locked during both the RPC round-trip and the brief post-RPC settle window. */
export function isQueueItemLocked(action: QueueRowActionState | undefined): boolean {
    return Boolean(action);
}

/**
 * Drops action entries whose item has already left the queue, or whose
 * post-RPC settle window exceeded `settleTimeoutMs` so no row can stay locked forever.
 */
export function pruneQueueActionMap(
    current: Readonly<Record<string, QueueRowActionState>>,
    itemKeys: ReadonlySet<string>,
    now: number,
    settleTimeoutMs = DEFAULT_QUEUE_SETTLE_TIMEOUT_MS,
): Record<string, QueueRowActionState> {
    let changed = false;
    const next: Record<string, QueueRowActionState> = {};
    for (const [key, state] of Object.entries(current)) {
        if (!itemKeys.has(key)) {
            changed = true;
            continue;
        }
        if (state.phase === 'settling' && now - state.startedAt >= settleTimeoutMs) {
            changed = true;
            continue;
        }
        next[key] = state;
    }
    return changed ? next : (current as Record<string, QueueRowActionState>);
}

/** Earliest timestamp when a settling entry expires, for scheduling a single cleanup timer. */
export function nextQueueActionExpiryAt(
    current: Readonly<Record<string, QueueRowActionState>>,
    settleTimeoutMs = DEFAULT_QUEUE_SETTLE_TIMEOUT_MS,
): number | null {
    let earliest: number | null = null;
    for (const state of Object.values(current)) {
        if (state.phase !== 'settling') continue;
        const expiry = state.startedAt + settleTimeoutMs;
        if (earliest === null || expiry < earliest) {
            earliest = expiry;
        }
    }
    return earliest;
}

/** Single-line preview for an optimistic queueing row before the real queue entry arrives. */
export function buildOptimisticQueuePreview(
    text: string,
    attachmentCount: number,
    attachmentOnlyLabel: (count: number) => string,
): string {
    const collapsed = text.replace(/\s+/g, ' ').trim();
    if (collapsed) {
        return collapsed.length > 140 ? `${collapsed.slice(0, 139)}…` : collapsed;
    }
    if (attachmentCount > 0) {
        return attachmentOnlyLabel(attachmentCount);
    }
    return '';
}

function normalizeQueueMatchText(value: string | undefined): string {
    if (!value) return '';
    return value.replace(/\s+/g, ' ').trim();
}

/**
 * Filters out optimistic queueing rows that have either aged out or already
 * landed in `realItems`, consuming real items 1-to-1 so duplicate sends stay accurate.
 */
export function filterUnmatchedOptimisticEntries(
    optimistic: readonly OptimisticQueueEntry[],
    realItems: readonly Pick<QueuedPrompt, 'preview' | 'copyText'>[],
    now: number,
    maxAgeMs = DEFAULT_OPTIMISTIC_MAX_AGE_MS,
): OptimisticQueueEntry[] {
    if (optimistic.length === 0) return [];
    const realPool = new Map<string, number>();
    for (const item of realItems) {
        const key = normalizeQueueMatchText(item.preview) || normalizeQueueMatchText(item.copyText);
        if (!key) continue;
        realPool.set(key, (realPool.get(key) ?? 0) + 1);
    }
    const result: OptimisticQueueEntry[] = [];
    for (const entry of optimistic) {
        if (now - entry.startedAt >= maxAgeMs) continue;
        const norm = normalizeQueueMatchText(entry.preview);
        if (norm) {
            const available = realPool.get(norm) ?? 0;
            if (available > 0) {
                realPool.set(norm, available - 1);
                continue;
            }
            // Also match prefix-truncated real previews against longer optimistic previews or vice versa.
            let prefixMatchedKey: string | null = null;
            for (const [realKey, count] of realPool.entries()) {
                if (count <= 0) continue;
                const cleanReal = realKey.replace(/…$/, '');
                const cleanOpt = norm.replace(/…$/, '');
                if (
                    cleanReal.length >= 12
                    && cleanOpt.length >= 12
                    && (cleanReal.startsWith(cleanOpt) || cleanOpt.startsWith(cleanReal))
                ) {
                    prefixMatchedKey = realKey;
                    break;
                }
            }
            if (prefixMatchedKey) {
                realPool.set(prefixMatchedKey, (realPool.get(prefixMatchedKey) ?? 1) - 1);
                continue;
            }
        }
        result.push(entry);
    }
    return result;
}
