import { logger } from '@/ui/logger';
import type { AgentState, Metadata } from '@/api/types';
import { parseEnvelope } from '@/modules/orchestration/envelope';
import type { MessageQueue2, QueueItem, QueueSnapshotItem, TakenItem } from './MessageQueue2';
import { isQueueMode, readOrphanFlag, readQueueKey, readQueueMode } from './queueControlRequest';

/**
 * The slice of ApiSessionClient the queue needs: publishing what is waiting,
 * persisting the consumption mode, and taking the two queue RPCs.
 */
export type QueueSessionClient = {
    claimSharedCommand?(key: string): Promise<boolean>;
    updateAgentState(handler: (state: AgentState) => AgentState): void;
    updateMetadata(handler: (metadata: Metadata) => Metadata): void;
    sendSessionEvent(event: { type: 'message'; message: string } | { type: 'queue-withdrawn'; key: string } | { type: 'queue-released'; keys: string[]; dequeued?: true } | { type: 'queue-updated'; key: string; text: string }): void;
    rpcHandlerManager: {
        registerHandler<TRequest = any, TResponse = any>(method: string, handler: (data: TRequest) => Promise<TResponse> | TResponse): void;
    };
};

/** Keys this process handed to its engine, so a late withdrawal cannot hide a prompt that ran. */
const RELEASED_KEYS_KEPT = 512;
const releasedKeys = new WeakMap<object, Set<string>>();

function rememberReleased(queue: object, keys: string[]): void {
    let seen = releasedKeys.get(queue);
    if (!seen) releasedKeys.set(queue, seen = new Set());
    for (const key of keys) {
        seen.delete(key);
        seen.add(key);
    }
    while (seen.size > RELEASED_KEYS_KEPT) seen.delete(seen.values().next().value!);
}

/**
 * Mirror the queue into agentState so the app can show the strip. Called
 * once per engine process, right after the queue is created: it also adopts
 * the persisted consumption mode and clears any queue a previous process
 * left behind in agentState.
 */
export function attachQueuePublisher<T>(queue: MessageQueue2<T>, client: QueueSessionClient, persistedMode: unknown): void {
    if (client.claimSharedCommand) queue.setExecutionGuard(key => client.claimSharedCommand!(key));
    if (isQueueMode(persistedMode)) queue.setQueueMode(persistedMode);
    const publish = (snapshot: QueueSnapshotItem[]) => {
        client.updateAgentState((state) => ({ ...state, queue: snapshot.length > 0 ? snapshot : undefined }));
    };
    queue.setOnChange(publish);
    queue.setLifecycleHandlers(
        // Only a new batch changes turn ownership. Steering, inline consumption
        // and discarded deliveries also retire keys but do not start a turn.
        (keys, dequeued) => {
            client.sendSessionEvent({ type: 'queue-released', keys, ...(dequeued ? { dequeued } : {}) });
            rememberReleased(queue, keys);
        },
        keys => keys.forEach(key => client.sendSessionEvent({ type: 'queue-withdrawn', key })),
    );
    publish(queue.snapshot());
}

/**
 * `configure-session` with only `{ queueMode }`: switch how queued prompts
 * are consumed and remember it on the session. True when the request was
 * that shape and has been handled.
 */
export function applyQueueModeRequest<T>(request: unknown, queue: MessageQueue2<T>, client: QueueSessionClient): boolean {
    const mode = readQueueMode(request);
    if (!mode) return false;
    queue.setQueueMode(mode);
    client.updateMetadata((metadata) => ({ ...metadata, queueMode: mode }));
    logger.debug(`[queue] mode set to ${mode}`);
    return true;
}

/**
 * The three RPCs behind the strip's buttons — sending is only ever queueing,
 * and what to do with a queued prompt is decided here, on the prompt itself.
 *
 * `dequeue { key }` withdraws one. `promote { key }` moves it to the front and,
 * when the engine is busy, interrupts the current turn so it runs next.
 * `steer { key }` hands it to the turn already running, without stopping it.
 * All three answer with what actually happened: a key that is no longer
 * waiting was already handed to the engine.
 */
export function registerQueueControlHandlers<T>(
    client: QueueSessionClient,
    queue: MessageQueue2<T>,
    opts: {
        isBusy: () => boolean;
        interrupt: () => Promise<void>;
        /** Wake push-driven consumers after a queued item moves to the front. */
        wake?: () => void;
        /**
         * Hand one waiting prompt to the running turn. Absent on engines that
         * cannot, which answer `unsupported` rather than quietly
         * doing something else. The item is already out of the queue when this
         * runs; returning `restore: false` keeps it out — used when delivery
         * could not be disproved and resending might duplicate it.
         */
        steer?: (item: TakenItem<T>) => Promise<{ steered: boolean; reason?: string; restore?: boolean }>;
    },
): QueueControls {
    client.rpcHandlerManager.registerHandler('dequeue', async (request: unknown) => {
        const key = readQueueKey(request);
        if (!key) throw new Error('dequeue needs { key }');
        if (!queue.snapshot().some(item => item.key === key)) {
            // A prompt a previous runner left behind is in no queue, so there
            // is nothing to remove and, until now, no way to take it back: it
            // sat in the strip for good. The receipt alone retires it. Never
            // for a key this process ran — that prompt is in the transcript.
            if (!readOrphanFlag(request) || releasedKeys.get(queue)?.has(key)) return { removed: false };
            client.sendSessionEvent({ type: 'queue-withdrawn', key });
            return { removed: true, orphan: true };
        }
        // Enqueue the durable receipt before publishing removal. No await here:
        // the consumer cannot take this key between the check and the removal.
        client.sendSessionEvent({ type: 'queue-withdrawn', key });
        const removed = queue.removeByKey(key);
        // Withdrawing the head can make the next prompt deliverable.
        if (removed) opts.wake?.();
        return { removed };
    });
    client.rpcHandlerManager.registerHandler('promote', async (request: unknown) => {
        const key = readQueueKey(request);
        if (!key) throw new Error('promote needs { key }');
        if (queue.snapshot().some(item => item.key === key && item.editing)) {
            return { promoted: false, interrupted: false };
        }
        const promoted = queue.promote(key);
        if (!promoted) return { promoted: false, interrupted: false };
        opts.wake?.();
        if (!opts.isBusy()) return { promoted: true, interrupted: false };
        await opts.interrupt();
        return { promoted: true, interrupted: true };
    });
    client.rpcHandlerManager.registerHandler('queue-hold', async (request: unknown) => {
        const key = readQueueKey(request);
        if (!key) throw new Error('queue-hold needs { key }');
        const held = queue.holdForEdit(key);
        return { held };
    });
    client.rpcHandlerManager.registerHandler('queue-edit', async (request: unknown) => {
        const key = readQueueKey(request);
        if (!key) throw new Error('queue-edit needs { key, text }');
        const rawText = request && typeof request === 'object' ? (request as Record<string, unknown>).text : undefined;
        if (typeof rawText !== 'string') {
            throw new Error('queue-edit needs non-empty { text }');
        }
        if (!queue.snapshot().some(item => item.key === key)) return { updated: false };
        if (!rawText.trim() && !queue.hasAttachments(key)) {
            throw new Error('queue-edit needs non-empty { text }');
        }
        // Emit durable edit receipt before releasing the hold so transcript
        // projection matches the updated prompt once it is later consumed.
        client.sendSessionEvent({ type: 'queue-updated', key, text: rawText });
        const updated = queue.updateMessageByKey(key, rawText);
        if (updated) opts.wake?.();
        return { updated };
    });
    client.rpcHandlerManager.registerHandler('queue-release', async (request: unknown) => {
        const key = readQueueKey(request);
        if (!key) throw new Error('queue-release needs { key }');
        const released = queue.releaseEdit(key);
        if (released) opts.wake?.();
        return { released };
    });
    // `steer { key }`: put a waiting prompt into the turn already running,
    // without stopping it. Every refusal names itself, because the app shows
    // the reason rather than a generic failure — and an engine that cannot
    // steer at all must not look like one that merely declined this time.
    const steerQueued = async (key: string): Promise<{ steered: boolean; reason?: string }> => {
        if (!opts.steer) return { steered: false, reason: 'unsupported' };
        if (!opts.isBusy()) return { steered: false, reason: 'idle' };
        if (queue.snapshot().some(item => item.key === key && item.editing)) return { steered: false, reason: 'editing' };
        // A shared prompt never joins another person's active turn.
        if (key.startsWith('lmc-shared:')) return { steered: false, reason: 'shared-sequential' };
        const taken = queue.takeByKey(key);
        if (!taken) return { steered: false, reason: 'gone' };
        let outcome: { steered: boolean; reason?: string; restore?: boolean };
        try {
            outcome = await opts.steer(taken);
        } catch (error) {
            logger.debug('[queue] steer handler failed', error);
            queue.restore(taken);
            return { steered: false, reason: 'refused' };
        }
        if (!outcome.steered && outcome.restore !== false) queue.restore(taken);
        else client.sendSessionEvent({ type: 'queue-released', keys: [key] });
        return { steered: outcome.steered, ...(outcome.reason ? { reason: outcome.reason } : {}) };
    };
    client.rpcHandlerManager.registerHandler('steer', async (request: unknown) => {
        const key = readQueueKey(request);
        if (!key) throw new Error('steer needs { key }');
        return steerQueued(key);
    });
    return { steer: steerQueued };
}

/** What a runner may do to its own queue without going through the RPC. */
export type QueueControls = {
    /** Hand one waiting prompt to the running turn; the same checks, receipts and refusals as the Steer button. */
    steer(key: string): Promise<{ steered: boolean; reason?: string }>;
};

/** A worker's report waiting in a hub's queue: something to read, not a new job. */
export function isQueuedWorkerReport<T>(item: QueueItem<T>): boolean {
    return parseQueuedWorkerReport(item) !== null;
}

function parseQueuedWorkerReport<T>(item: QueueItem<T>) {
    if (!item.key.startsWith('agent-mail-') && !item.message.trimStart().startsWith('[from your worker ')) return null;
    const env = parseEnvelope(item.message);
    return env?.kind === 'report' ? env : null;
}

export interface QueuedReportConsumer {
    (id: string, attempt: number, dispatchId?: string): number;
    /**
     * Pops a matching queued worker report body if present right now, marking it consumed ONLY
     * when a matching message was actually removed (so a late-arriving mail is never silently dropped).
     */
    takeBody(id: string, attempt: number, dispatchId?: string): string | null;
}

/**
 * Purge unconsumed `[from your worker …]` prompts once the hub has already
 * handled that exact `(id, attempt, dispatchId)` in-turn via `await_report` or
 * `review_report`, preventing stale QueueStrip entries and duplicate turns.
 */
export function bindQueuedReportConsumer<T>(queue: MessageQueue2<T>): QueuedReportConsumer {
    const consumed = new Map<string, { id: string; attempt: number; dispatchId?: string }>();
    const matches = (item: QueueItem<T>, target: { id: string; attempt: number; dispatchId?: string }) => {
        const env = parseQueuedWorkerReport(item);
        if (!env || env.id !== target.id || env.attempt !== target.attempt) return false;
        return !target.dispatchId || !env.fields.dispatch || env.fields.dispatch === target.dispatchId;
    };
    queue.setAutoConsume((item) => {
        for (const target of consumed.values()) {
            if (matches(item, target)) return true;
        }
        return false;
    });
    const rememberConsumed = (id: string, attempt: number, dispatchId?: string) => {
        const recordKey = `${id}\0${attempt}\0${dispatchId ?? ''}`;
        consumed.delete(recordKey);
        consumed.set(recordKey, { id, attempt, dispatchId });
        while (consumed.size > 64) {
            const oldest = consumed.keys().next().value;
            if (oldest === undefined) break;
            consumed.delete(oldest);
        }
    };
    const fn = ((id: string, attempt: number, dispatchId?: string) => {
        rememberConsumed(id, attempt, dispatchId);
        const target = { id, attempt, dispatchId };
        return queue.consumeMessagesWhere((item) => matches(item, target)).length;
    }) as QueuedReportConsumer;
    fn.takeBody = (id: string, attempt: number, dispatchId?: string) => {
        const target = { id, attempt, dispatchId };
        const bodies = queue.consumeMessagesWhere((item) => matches(item, target));
        if (bodies.length === 0) return null;
        rememberConsumed(id, attempt, dispatchId);
        return bodies[bodies.length - 1];
    };
    return fn;
}
