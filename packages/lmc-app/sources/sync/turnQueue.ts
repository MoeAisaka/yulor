import { apiSocket, RpcUnavailableError } from './apiSocket';
import type { Metadata } from './storageTypes';
import { isVersionSupported } from '@/utils/versionUtils';

/**
 * What the composer asks the engine to do with a message sent while it is
 * busy. `queue` is the plain Send; the other two are the explicit buttons.
 * See docs/plans/turn-queue-and-interrupt.md.
 */
export type MessageIntent = 'queue' | 'steer' | 'interrupt';
export type QueueMode = 'batch' | 'sequential';
/** A file sent together with a waiting prompt, joined from message history. */
export type QueuedPromptAttachment = {
    id: string;
    ref: string;
    name: string;
    size?: number;
    isImage: boolean;
    image?: { width: number; height: number; thumbhash?: string };
};
export type QueuedPrompt = {
    key: string;
    preview: string;
    createdAt: number;
    awaitingAgent?: boolean;
    /** True while held in edit mode on the CLI so auto-send is paused until saved or cancelled. */
    editing?: boolean;
    /** Optional coalesce identity published by the CLI (e.g. `routine:<id>`). */
    coalesceKey?: string;
    /** Full sender text joined from message history, never the truncated preview. */
    copyText?: string;
    attachments?: QueuedPromptAttachment[];
};

/** The CLI publishes its queue and answers dequeue / promote. */
export function sessionSupportsTurnQueue(metadata?: Metadata | null): boolean {
    return metadata?.sessionCapabilities?.turnQueue === true;
}

export type SteerState = 'enabled' | 'disabled';

/**
 * Whether a waiting prompt can be handed to the running turn at all.
 *
 * Claude needs an explicitly capable native transport. Older Codex runners
 * already implement this RPC; preserve their existing capability contract.
 */
export function queueSteerState(metadata?: Metadata | null): SteerState {
    if (metadata?.sessionCapabilities?.turnSteer === false) return 'disabled';
    if (metadata?.flavor === 'codex') return 'enabled';
    return metadata?.flavor === 'claude' && metadata.claudeNativeActive === true
        && metadata.sessionCapabilities?.turnSteer === true ? 'enabled' : 'disabled';
}

/** Why the runner would not steer a queued prompt, as something to show a person. */
export function steerFailureKey(reason: string | undefined): 'lmc.queue.steerUnavailable' | 'lmc.queue.steerTooLate' | 'lmc.queue.steerUnconfirmed' | 'lmc.queue.steerUnresponsive' | 'lmc.queue.steerNotNow' | 'lmc.queue.steerAttachments' | 'lmc.queue.steerSettings' | 'lmc.queue.steerCommand' | 'lmc.queue.steerIdle' | 'lmc.queue.steerInterrupting' | 'lmc.queue.steerRefreshing' {
    if (reason === 'unsupported') return 'lmc.queue.steerUnavailable';
    if (reason === 'gone') return 'lmc.queue.steerTooLate';
    if (reason === 'unconfirmed') return 'lmc.queue.steerUnconfirmed';
    if (reason === 'unresponsive') return 'lmc.queue.steerUnresponsive';
    if (reason === 'attachments') return 'lmc.queue.steerAttachments';
    if (reason === 'settings') return 'lmc.queue.steerSettings';
    if (reason === 'command') return 'lmc.queue.steerCommand';
    if (reason === 'idle') return 'lmc.queue.steerIdle';
    if (reason === 'interrupting') return 'lmc.queue.steerInterrupting';
    if (reason === 'refreshing') return 'lmc.queue.steerRefreshing';
    return 'lmc.queue.steerNotNow';
}

/**
 * Withdraw a waiting prompt. False when the engine already took it.
 *
 * `orphan` is for a prompt no runner lists: one left behind by a runner that
 * is gone. There is no queue to remove it from, so the current runner retires
 * it with a receipt alone.
 */
export async function sessionDequeue(sessionId: string, key: string, options?: { orphan?: boolean }): Promise<boolean> {
    const result = await apiSocket.sessionRPC<{ removed: boolean }, { key: string; orphan?: boolean }>(
        sessionId, 'dequeue', options?.orphan ? { key, orphan: true } : { key });
    return result.removed === true;
}

export const MIN_QUEUE_ORPHAN_WITHDRAW_AGENT_VERSION = '1.2.254';
/** A prompt normally waits a moment for its runner. Past this, a person may take it back. */
export const ORPHAN_WITHDRAW_GRACE_MS = 20_000;

/** Older runners answer an unknown key with `removed: false`, which reads as "already running". */
export function sessionSupportsOrphanWithdraw(metadata?: Metadata | null): boolean {
    const ver = typeof metadata?.version === 'string' ? metadata.version.trim() : '';
    return isVersionSupported(ver, MIN_QUEUE_ORPHAN_WITHDRAW_AGENT_VERSION);
}

/** When this waiting prompt may be withdrawn by receipt, or null if never. */
export function orphanWithdrawableAt(item: QueuedPrompt, supported: boolean): number | null {
    return item.awaitingAgent && supported ? item.createdAt + ORPHAN_WITHDRAW_GRACE_MS : null;
}

/**
 * Move a waiting prompt to the front. When the engine is busy the CLI also
 * interrupts the current turn, so the prompt runs next — the same thing as
 * sending it with intent 'interrupt', without a second transcript entry.
 */
export async function sessionPromoteQueued(sessionId: string, key: string): Promise<{ promoted: boolean; interrupted: boolean }> {
    return apiSocket.sessionRPC<{ promoted: boolean; interrupted: boolean }, { key: string }>(sessionId, 'promote', { key });
}

/**
 * Hand a waiting prompt to the turn already running, leaving it running.
 * The runner names its refusals; `steerFailureKey` turns one into a sentence.
 */
export async function sessionSteerQueued(sessionId: string, key: string): Promise<{ steered: boolean; reason?: string }> {
    return apiSocket.sessionRPC<{ steered: boolean; reason?: string }, { key: string }>(sessionId, 'steer', { key });
}

export const MIN_QUEUE_EDIT_AGENT_VERSION = '1.2.235';

/**
 * Online queued-message edit (`queue-hold` / `queue-edit` / `queue-release`)
 * was introduced in Agent 1.2.235. Checking `metadata.version` up front avoids
 * spinning for the server's 15s reconnect grace window on older long-lived sessions.
 */
export function sessionSupportsQueueEdit(metadata?: Metadata | null): boolean {
    if (!metadata) return true;
    const ver = typeof metadata.version === 'string' ? metadata.version.trim() : '';
    if (!ver) return true;
    return isVersionSupported(ver, MIN_QUEUE_EDIT_AGENT_VERSION);
}

// Keep above the server's 15s `RPC_RECONNECT_GRACE_MS` so genuine missing-method
// responses (`RPC method not available`) surface clearly instead of timing out first.
const QUEUE_EDIT_RPC_TIMEOUT_MS = 18_000;

async function withQueueEditTimeout<T>(promise: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new RpcUnavailableError('device-silent')), QUEUE_EDIT_RPC_TIMEOUT_MS);
            }),
        ]);
    } finally {
        if (timer !== null) clearTimeout(timer);
    }
}

export function isQueueEditUnsupportedError(error: unknown): boolean {
    const msg = String(error instanceof Error ? error.message : error);
    return /not available|method not found|unknown|not registered|unsupported/i.test(msg);
}

/** Hold a waiting prompt for editing so auto-send pauses until released or saved. */
export async function sessionHoldQueued(sessionId: string, key: string): Promise<boolean> {
    const result = await withQueueEditTimeout(
        apiSocket.sessionRPC<{ held: boolean }, { key: string }>(sessionId, 'queue-hold', { key }),
    );
    return result.held === true;
}

/** Save edited text for a waiting prompt and immediately return it to normal queue delivery. */
export async function sessionEditQueued(sessionId: string, key: string, text: string): Promise<boolean> {
    const result = await withQueueEditTimeout(
        apiSocket.sessionRPC<{ updated: boolean }, { key: string; text: string }>(sessionId, 'queue-edit', { key, text }),
    );
    return result.updated === true;
}

/** Exit edit mode without changing the prompt text, returning it to normal queue delivery. */
export async function sessionReleaseQueued(sessionId: string, key: string): Promise<boolean> {
    const result = await withQueueEditTimeout(
        apiSocket.sessionRPC<{ released: boolean }, { key: string }>(sessionId, 'queue-release', { key }),
    );
    return result.released === true;
}

/** Persisted on the session; the CLI reads it back after a relaunch. */
export async function sessionSetQueueMode(sessionId: string, queueMode: QueueMode): Promise<void> {
    const result = await apiSocket.sessionRPC<{ status: string }, { queueMode: QueueMode }>(sessionId, 'configure-session', { queueMode });
    if (result.status !== 'applied') throw new Error(`queue mode not applied: ${result.status}`);
}
