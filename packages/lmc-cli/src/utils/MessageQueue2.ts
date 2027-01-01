import { randomUUID } from "node:crypto";
import { logger } from "@/ui/logger";
import { extractInboxNote, stripInboxNote } from "@/modules/common/attachmentInbox";

/** `file` is set for a large attachment already written to the session's inbox; `data` is then empty. */
export type PendingAttachment = { data: Uint8Array; mimeType: string; name: string; file?: { path: string; size: number } };

/**
 * How queued prompts are handed to the engine once it is free.
 *
 * `batch` (the default) joins consecutive same-mode prompts into one turn —
 * fewer turns, but one answer covers several questions. `sequential` hands
 * over one prompt per turn so every question gets its own answer.
 */
export type QueueMode = 'batch' | 'sequential';

/**
 * What the app is told about a waiting prompt. The key is the app's own
 * `localKey` when it sent one, so the app can match the entry to the message
 * it already shows; otherwise it is minted here. The preview is a one-line
 * excerpt, not the whole prompt.
 */
export type QueueSnapshotItem = { key: string; preview: string; createdAt: number; editing?: boolean; coalesceKey?: string };

export type QueueInsertOptions = {
    /** Caller-chosen identity, echoed back in snapshots and accepted by removeByKey/promote. */
    key?: string;
    /** Local inbox attachment note preserved separately from editable user text. */
    attachmentNote?: string;
    /** Optional dedup/coalesce identity (e.g. `routine:<id>`); replaces an existing waiting item with the same key instead of stacking duplicates. */
    coalesceKey?: string;
};

const PREVIEW_LENGTH = 120;

function previewOf(message: string): string {
    const flat = stripInboxNote(message).replace(/\s+/g, ' ').trim();
    return flat.length > PREVIEW_LENGTH ? flat.slice(0, PREVIEW_LENGTH - 1) + '…' : flat;
}

export interface QueueItem<T> {
    key: string;
    message: string;
    mode: T;
    modeHash: string;
    isolate?: boolean; // If true, this message must be processed alone
    /** True while the user is editing this queued prompt; pauses auto-send until exited. */
    editing?: boolean;
    /** Decoded image attachments owned by *this* message (per-message ownership). */
    attachments?: PendingAttachment[];
    /** Local inbox file note appended only on delivery so editing text never wipes attached images/files. */
    attachmentNote?: string;
    /** Optional coalesce identity so repeated automated reminders keep at most one waiting copy. */
    coalesceKey?: string;
    createdAt: number;
}

/** A queue item lifted out by `takeByKey`, carrying the position to put it back at. */
export type TakenItem<T> = QueueItem<T> & { index: number };

/**
 * A mode-aware message queue that stores messages with their modes.
 * Returns consistent batches of messages with the same mode.
 */
export class MessageQueue2<T> {
    public queue: QueueItem<T>[] = []; // Made public for testing
    private waiter: ((hasMessages: boolean) => void) | null = null;
    private closed = false;
    private consumptionPaused = false;
    private onMessageHandler: ((message: string, mode: T) => void) | null = null;
    private onChangeHandler: ((snapshot: QueueSnapshotItem[]) => void) | null = null;
    private readonly changeWaiters = new Set<() => void>();
    private onConsumeHandler: ((keys: string[], dequeued?: true) => void) | null = null;
    private onDiscardHandler: ((keys: string[]) => void) | null = null;
    private autoConsumePredicate: ((item: QueueItem<T>) => boolean) | null = null;
    private queueMode: QueueMode = 'batch';
    private executionGuard: ((key: string) => Promise<boolean>) | null = null;
    private admitted = new Set<string>();
    modeHasher: (mode: T) => string;

    constructor(
        modeHasher: (mode: T) => string,
        onMessageHandler: ((message: string, mode: T) => void) | null = null
    ) {
        this.modeHasher = modeHasher;
        this.onMessageHandler = onMessageHandler;
        logger.debug(`[MessageQueue2] Initialized`);
    }

    /**
     * Set a handler that will be called when a message arrives
     */
    setOnMessage(handler: ((message: string, mode: T) => void) | null): void {
        this.onMessageHandler = handler;
    }

    /**
     * Set a handler called after every change to what is waiting — push,
     * unshift, removal, promotion, reset, and each batch handed out. This is
     * how the queue is published to the app.
     */
    setOnChange(handler: ((snapshot: QueueSnapshotItem[]) => void) | null): void {
        this.onChangeHandler = handler;
    }

    /** Wait for a queue edit or closure without claiming the head or replacing the UI listener. */
    waitForChange(signal: AbortSignal): Promise<void> {
        if (this.closed || signal.aborted) return Promise.resolve();
        return new Promise(resolve => {
            const wake = () => {
                this.changeWaiters.delete(wake);
                signal.removeEventListener('abort', wake);
                resolve();
            };
            this.changeWaiters.add(wake);
            signal.addEventListener('abort', wake, { once: true });
        });
    }

    /** Durable UI receipts are enqueued before the queue changes. */
    setLifecycleHandlers(onConsume: (keys: string[], dequeued?: true) => void, onDiscard: (keys: string[]) => void): void {
        this.onConsumeHandler = onConsume;
        this.onDiscardHandler = onDiscard;
    }

    /** Auto-mark matching future arrivals as already consumed in-turn without queuing a duplicate turn. */
    setAutoConsume(predicate: ((item: QueueItem<T>) => boolean) | null): void {
        this.autoConsumePredicate = predicate;
    }

    private hasDeliverableHead(): boolean {
        return !this.consumptionPaused && this.queue.length > 0 && !this.queue[0].editing;
    }

    private notifyWaiterIfDeliverable(): void {
        if (this.waiter && this.hasDeliverableHead()) {
            const waiter = this.waiter;
            this.waiter = null;
            waiter(true);
        }
    }

    /** Native turns may continue without an outer sendTurnAndWait promise. */
    setConsumptionPaused(paused: boolean): void {
        this.consumptionPaused = paused;
        if (!paused) {
            this.notifyWaiterIfDeliverable();
        }
    }

    setQueueMode(mode: QueueMode): void {
        this.queueMode = mode;
    }

    getQueueMode(): QueueMode {
        return this.queueMode;
    }

    setExecutionGuard(guard: (key: string) => Promise<boolean>): void { this.executionGuard = guard; }

    /** Called at the handoff boundary, including native terminal consumers. */
    async authorizeItem(key: string): Promise<boolean> {
        if (!key.startsWith('lmc-shared:') && !this.executionGuard) return true;
        if (this.admitted.has(key)) return true;
        let allowed = false;
        try { allowed = await this.executionGuard?.(key) ?? false; } catch { /* Fail closed when the center cannot be reached. */ }
        if (allowed) {
            if (key.startsWith('lmc-shared:')) this.admitted.add(key);
        } else {
            this.removeByKey(key);
            this.onDiscardHandler?.([key]);
        }
        return allowed;
    }

    /**
     * What is waiting, in order, as the app should see it.
     */
    snapshot(): QueueSnapshotItem[] {
        return this.queue.map((item) => ({
            key: item.key,
            preview: previewOf(item.message),
            createdAt: item.createdAt,
            ...(item.editing ? { editing: true } : {}),
            ...(item.coalesceKey ? { coalesceKey: item.coalesceKey } : {}),
        }));
    }

    /**
     * Push a message to the queue with a mode and an optional list of
     * attachments that travel with this message.
     */
    push(message: string, mode: T, attachments?: PendingAttachment[], options?: QueueInsertOptions): void {
        this.insert('push', message, mode, { isolate: false, attachments, key: options?.key, attachmentNote: options?.attachmentNote, coalesceKey: options?.coalesceKey });
    }

    /**
     * Push a message immediately without batching delay.
     * Does not clear the queue or enforce isolation.
     */
    pushImmediate(message: string, mode: T, options?: QueueInsertOptions): void {
        this.insert('pushImmediate', message, mode, { isolate: false, key: options?.key, attachmentNote: options?.attachmentNote, coalesceKey: options?.coalesceKey });
    }

    /**
     * Push a message that must be processed in complete isolation.
     * Clears any pending messages and ensures this message is never batched with others.
     * Used for special commands that require dedicated processing.
     */
    pushIsolateAndClear(message: string, mode: T, attachments?: PendingAttachment[], options?: QueueInsertOptions): void {
        if (this.closed) {
            throw new Error('Cannot push to closed queue');
        }
        logger.debug(`[MessageQueue2] pushIsolateAndClear() clearing ${this.queue.length} pending messages`);
        if (this.queue.length) this.onDiscardHandler?.(this.queue.map(item => item.key));
        // Clear any pending messages to ensure this message is processed in complete isolation
        this.queue = [];
        this.insert('pushIsolateAndClear', message, mode, { isolate: true, attachments, key: options?.key, attachmentNote: options?.attachmentNote, coalesceKey: options?.coalesceKey });
    }

    /**
     * Push a message that must be processed alone without discarding
     * already-queued user prompts.
     */
    pushIsolated(message: string, mode: T, attachments?: PendingAttachment[], options?: QueueInsertOptions): void {
        this.insert('pushIsolated', message, mode, { isolate: true, attachments, key: options?.key, attachmentNote: options?.attachmentNote, coalesceKey: options?.coalesceKey });
    }

    /**
     * Push a message to the beginning of the queue with a mode.
     */
    unshift(message: string, mode: T, attachments?: PendingAttachment[], options?: QueueInsertOptions): void {
        this.insert('unshift', message, mode, { isolate: false, attachments, key: options?.key, attachmentNote: options?.attachmentNote, coalesceKey: options?.coalesceKey, front: true });
    }

    /**
     * Hold a waiting prompt for editing so it will not be auto-sent or swept
     * into a batch while the user edits it. False if already consumed.
     */
    holdForEdit(key: string): boolean {
        const item = this.queue.find((entry) => entry.key === key);
        if (!item) return false;
        if (!item.editing) {
            item.editing = true;
            logger.debug(`[MessageQueue2] holdForEdit(${key})`);
            this.emitChange();
        }
        return true;
    }

    /** True when the waiting entry carries binary attachments or a saved-inbox file note. */
    hasAttachments(key: string): boolean {
        const item = this.queue.find((entry) => entry.key === key);
        if (!item) return false;
        return Boolean((item.attachments?.length ?? 0) > 0 || item.attachmentNote || extractInboxNote(item.message).note);
    }

    /**
     * Save edited text for a waiting prompt and release its edit hold so it
     * re-enters normal queue delivery. Preserves any attached images/files and
     * inbox attachment notes. False if already consumed.
     */
    updateMessageByKey(key: string, message: string): boolean {
        const item = this.queue.find((entry) => entry.key === key);
        if (!item) return false;
        if (!item.attachmentNote) {
            const extracted = extractInboxNote(item.message);
            if (extracted.note) item.attachmentNote = extracted.note;
        }
        item.message = message;
        item.editing = false;
        logger.debug(`[MessageQueue2] updateMessageByKey(${key})`);
        this.emitChange();
        this.notifyWaiterIfDeliverable();
        return true;
    }

    /**
     * Release an edit hold without changing the prompt text, returning the
     * item to normal queue delivery. False if already consumed.
     */
    releaseEdit(key: string): boolean {
        const item = this.queue.find((entry) => entry.key === key);
        if (!item) return false;
        if (item.editing) {
            item.editing = false;
            logger.debug(`[MessageQueue2] releaseEdit(${key})`);
            this.emitChange();
            this.notifyWaiterIfDeliverable();
        }
        return true;
    }

    /**
     * Drop a waiting message. False when nothing with that key is waiting —
     * it may already have been handed to the engine.
     */
    removeByKey(key: string): boolean {
        const index = this.queue.findIndex((item) => item.key === key);
        if (index === -1) return false;
        this.queue.splice(index, 1);
        logger.debug(`[MessageQueue2] removeByKey(${key}). Queue size: ${this.queue.length}`);
        this.emitChange();
        this.notifyWaiterIfDeliverable();
        return true;
    }

    /**
     * Mark matching waiting items as already consumed in-turn (e.g. a worker
     * report reviewed before the turn ended), emitting `queue-released` so the
     * transcript keeps the report card while the strip clears immediately.
     */
    consumeWhere(predicate: (item: QueueItem<T>) => boolean): number {
        return this.consumeMessagesWhere(predicate).length;
    }

    /**
     * Same as `consumeWhere`, returning the exact message bodies removed from
     * the queue so callers like `await_report` never lose the full report text
     * even after many intervening tool calls or context compaction.
     */
    consumeMessagesWhere(predicate: (item: QueueItem<T>) => boolean): string[] {
        const matched = this.queue.filter(predicate);
        if (matched.length === 0) return [];
        const keys = matched.map((item) => item.key);
        const messages = matched.map((item) => item.message);
        this.onConsumeHandler?.(keys);
        const drop = new Set(keys);
        this.queue = this.queue.filter((item) => !drop.has(item.key));
        logger.debug(`[MessageQueue2] consumeWhere() consumed ${keys.length} item(s). Queue size: ${this.queue.length}`);
        this.emitChange();
        return messages;
    }

    /**
     * Lift a waiting message out of the queue, remembering where it sat.
     *
     * For work that may not succeed — handing a queued prompt to a running
     * turn — take it out, try, and `restore` it unchanged if the engine
     * refuses. Null when nothing with that key is waiting.
     */
    takeByKey(key: string): TakenItem<T> | null {
        const index = this.queue.findIndex((item) => item.key === key);
        if (index === -1) return null;
        const [item] = this.queue.splice(index, 1);
        logger.debug(`[MessageQueue2] takeByKey(${key}) from position ${index}`);
        this.emitChange();
        return { ...item, index };
    }

    /** Put a taken message back where it was. */
    restore(taken: TakenItem<T>): void {
        const { index, ...item } = taken;
        this.queue.splice(Math.min(index, this.queue.length), 0, item);
        logger.debug(`[MessageQueue2] restore(${item.key}) at position ${index}`);
        this.emitChange();
    }

    /**
     * Move a waiting message to the front so it goes next. False when the
     * key is not waiting.
     */
    promote(key: string): boolean {
        const index = this.queue.findIndex((item) => item.key === key);
        if (index === -1) return false;
        if (index > 0) {
            const [item] = this.queue.splice(index, 1);
            this.queue.unshift(item);
        }
        logger.debug(`[MessageQueue2] promote(${key}) from position ${index}`);
        this.emitChange();
        return true;
    }

    /**
     * Reset the queue - clears all messages and resets to empty state
     */
    reset(): void {
        logger.debug(`[MessageQueue2] reset() called. Clearing ${this.queue.length} messages`);
        const hadItems = this.queue.length > 0;
        if (hadItems) this.onDiscardHandler?.(this.queue.map(item => item.key));
        this.queue = [];
        this.closed = false;

        // Clear waiter without calling it since we're not closing
        this.waiter = null;
        if (hadItems) this.emitChange();
    }

    /**
     * Close the queue - no more messages can be pushed
     */
    close(): void {
        logger.debug(`[MessageQueue2] close() called`);
        this.closed = true;
        for (const wake of this.changeWaiters) wake();

        // Notify any waiting caller
        if (this.waiter) {
            const waiter = this.waiter;
            this.waiter = null;
            waiter(false);
        }
    }

    /**
     * Check if the queue is closed
     */
    isClosed(): boolean {
        return this.closed;
    }

    /**
     * Get the current queue size
     */
    size(): number {
        return this.queue.length;
    }

    /**
     * Wait for messages and return all messages with the same mode as a single string
     * Returns { message: string, mode: T } or null if aborted/closed
     */
    async waitForMessagesAndGetAsString(abortSignal?: AbortSignal): Promise<{ message: string, mode: T, isolate: boolean, hash: string, attachments?: PendingAttachment[], isRoutineTurn?: boolean } | null> {
        while (true) {
            if (abortSignal?.aborted) return null;
            const head = this.queue[0];
            if (head && !this.consumptionPaused && !head.editing) {
                if (!(await this.authorizeItem(head.key)) || this.queue[0] !== head) continue;
                // Native continuation or edit hold can start while shared admission is in flight.
                if (abortSignal?.aborted) return null;
                if (this.consumptionPaused || head.editing) continue;
                return this.collectBatch();
            }
            if (this.closed || !(await this.waitForMessages(abortSignal))) return null;
        }
    }

    private insert(
        origin: string,
        message: string,
        mode: T,
        opts: { isolate: boolean; attachments?: PendingAttachment[]; key?: string; attachmentNote?: string; coalesceKey?: string; front?: boolean },
    ): void {
        if (this.closed) {
            throw new Error(`Cannot ${origin === 'unshift' ? 'unshift' : 'push'} to closed queue`);
        }

        if (opts.key?.startsWith('lmc-shared:') && (this.admitted.has(opts.key) || this.queue.some(item => item.key === opts.key))) return;

        const modeHash = this.modeHasher(mode);
        logger.debug(`[MessageQueue2] ${origin}() called with mode hash: ${modeHash}`);

        let bodyText = message;
        let attachmentNote = opts.attachmentNote || undefined;
        if (!attachmentNote) {
            const extracted = extractInboxNote(message);
            if (extracted.note) {
                bodyText = extracted.text;
                attachmentNote = extracted.note;
            }
        }

        const coalesceKey = typeof opts.coalesceKey === 'string' && opts.coalesceKey.trim()
            ? opts.coalesceKey.trim()
            : undefined;
        const item: QueueItem<T> = {
            key: opts.key ?? randomUUID(),
            message: bodyText,
            mode,
            modeHash,
            isolate: opts.isolate || opts.key?.startsWith('lmc-shared:'),
            attachments: opts.attachments,
            ...(attachmentNote ? { attachmentNote } : {}),
            ...(coalesceKey ? { coalesceKey } : {}),
            createdAt: Date.now(),
        };
        if (this.autoConsumePredicate?.(item)) {
            this.onConsumeHandler?.([item.key]);
            logger.debug(`[MessageQueue2] ${origin}() auto-consumed already-handled item ${item.key}`);
            return;
        }
        if (coalesceKey) {
            const matching = this.queue.filter(entry => entry.coalesceKey === coalesceKey);
            if (matching.length > 0) {
                if (matching.some(entry => entry.editing)) {
                    // Preserve the human's active edit instead of overwriting or stacking a duplicate.
                    if (item.key && !matching.some(entry => entry.key === item.key)) {
                        this.onDiscardHandler?.([item.key]);
                    }
                    logger.debug(`[MessageQueue2] ${origin}() skipped duplicate coalesceKey=${coalesceKey} while entry is being edited`);
                    return;
                }
                const supersededKeys = matching.map(entry => entry.key).filter(key => key !== item.key);
                if (supersededKeys.length > 0) {
                    this.onDiscardHandler?.(supersededKeys);
                }
                const firstIndex = this.queue.findIndex(entry => entry.coalesceKey === coalesceKey);
                const rest = this.queue.filter(entry => entry.coalesceKey !== coalesceKey);
                if (opts.front) {
                    this.queue = [item, ...rest];
                } else {
                    rest.splice(Math.min(firstIndex, rest.length), 0, item);
                    this.queue = rest;
                }
                logger.debug(`[MessageQueue2] ${origin}() coalesced ${supersededKeys.length} waiting item(s) for coalesceKey=${coalesceKey}`);
                if (this.onMessageHandler) {
                    this.onMessageHandler(message, mode);
                }
                this.emitChange();
                if (this.hasDeliverableHead() && this.waiter) {
                    const waiter = this.waiter;
                    this.waiter = null;
                    waiter(true);
                }
                return;
            }
        }
        if (opts.front) {
            this.queue.unshift(item);
        } else {
            this.queue.push(item);
        }

        // Trigger message handler if set
        if (this.onMessageHandler) {
            this.onMessageHandler(message, mode);
        }
        this.emitChange();

        // Keep paused/editing arrivals visible without waking the consumer.
        if (this.hasDeliverableHead() && this.waiter) {
            logger.debug(`[MessageQueue2] Notifying waiter`);
            const waiter = this.waiter;
            this.waiter = null;
            waiter(true);
        }

        logger.debug(`[MessageQueue2] ${origin}() completed. Queue size: ${this.queue.length}`);
    }

    private emitChange(): void {
        for (const wake of this.changeWaiters) wake();
        if (!this.onChangeHandler) return;
        try {
            this.onChangeHandler(this.snapshot());
        } catch (error) {
            logger.debug('[MessageQueue2] onChange handler failed', error);
        }
    }

    /**
     * Collect a batch of messages with the same mode, respecting isolation requirements
     */
    private collectBatch(): { message: string, mode: T, hash: string, isolate: boolean, attachments?: PendingAttachment[], isRoutineTurn?: boolean } | null {
        if (this.queue.length === 0 || this.queue[0].editing) {
            return null;
        }

        const firstItem = this.queue[0];
        const sameModeMessages: string[] = [];
        const collectedAttachments: PendingAttachment[] = [];
        let isRoutineTurn = false;
        let mode = firstItem.mode;
        let isolate = firstItem.isolate ?? false;
        const targetModeHash = firstItem.modeHash;

        let count = 1;
        if (!firstItem.isolate && this.queueMode !== 'sequential') {
            while (count < this.queue.length && this.queue[count].modeHash === targetModeHash && !this.queue[count].isolate && !this.queue[count].editing) count++;
        }
        // If a receipt cannot be queued, leave the prompts untouched. Removing
        // a snapshot alone is not proof of consumption (steer may be restored).
        this.onConsumeHandler?.(this.queue.slice(0, count).map(item => item.key), true);

        // An isolated message is processed alone; so is every message when the
        // queue is sequential.
        if (firstItem.isolate || this.queueMode === 'sequential') {
            const item = this.queue.shift()!;
            if (item.coalesceKey?.startsWith('routine:')) isRoutineTurn = true;
            sameModeMessages.push(item.message + (item.attachmentNote ?? ''));
            if (item.attachments) collectedAttachments.push(...item.attachments);
            logger.debug(`[MessageQueue2] Collected single message (${firstItem.isolate ? 'isolated' : 'sequential'}) with mode hash: ${targetModeHash}`);
        } else {
            // Collect all messages with the same mode until we hit an isolated or editing message
            while (this.queue.length > 0 &&
                this.queue[0].modeHash === targetModeHash &&
                !this.queue[0].isolate &&
                !this.queue[0].editing) {
                const item = this.queue.shift()!;
                if (item.coalesceKey?.startsWith('routine:')) isRoutineTurn = true;
                sameModeMessages.push(item.message + (item.attachmentNote ?? ''));
                if (item.attachments) collectedAttachments.push(...item.attachments);
            }
            logger.debug(`[MessageQueue2] Collected batch of ${sameModeMessages.length} messages with mode hash: ${targetModeHash}`);
        }
        this.emitChange();

        // Join all messages with newlines
        const combinedMessage = sameModeMessages.join('\n');

        return {
            message: combinedMessage,
            mode,
            hash: targetModeHash,
            isolate,
            attachments: collectedAttachments.length > 0 ? collectedAttachments : undefined,
            ...(isRoutineTurn ? { isRoutineTurn: true } : {}),
        };
    }

    /**
     * Wait for messages to arrive
     */
    private waitForMessages(abortSignal?: AbortSignal): Promise<boolean> {
        return new Promise((resolve) => {
            let abortHandler: (() => void) | null = null;

            // Set up abort handler
            if (abortSignal) {
                abortHandler = () => {
                    logger.debug('[MessageQueue2] Wait aborted');
                    // Clear waiter if it's still set
                    if (this.waiter === waiterFunc) {
                        this.waiter = null;
                    }
                    resolve(false);
                };
                abortSignal.addEventListener('abort', abortHandler);
            }

            const waiterFunc = (hasMessages: boolean) => {
                // Clean up abort handler
                if (abortHandler && abortSignal) {
                    abortSignal.removeEventListener('abort', abortHandler);
                }
                resolve(hasMessages);
            };

            // Check again in case messages arrived, became deliverable, or queue closed while setting up
            if (this.hasDeliverableHead()) {
                if (abortHandler && abortSignal) {
                    abortSignal.removeEventListener('abort', abortHandler);
                }
                resolve(true);
                return;
            }

            if (this.closed || abortSignal?.aborted) {
                if (abortHandler && abortSignal) {
                    abortSignal.removeEventListener('abort', abortHandler);
                }
                resolve(false);
                return;
            }

            // Set the waiter
            this.waiter = waiterFunc;
            logger.debug('[MessageQueue2] Waiting for messages...');
        });
    }
}
