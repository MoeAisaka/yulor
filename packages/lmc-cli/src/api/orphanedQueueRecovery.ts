/**
 * What a runner that starts on an existing session owes the prompts its
 * predecessor never ran.
 *
 * A runner that takes over a session (cross-machine migration, resume after a
 * crash, reboot or idle detach) skips the history that is already there. That
 * is right for everything a previous runner consumed, and wrong for a prompt
 * that was still waiting: it stayed in the app's queue strip for good, could
 * not be withdrawn, and was never run.
 *
 * Consumption is not guessed. A lifecycle-capable runner writes a durable
 * `queue-released` receipt when it takes a prompt and `queue-withdrawn` when a
 * person takes it back, so a prompt without either was never handed to an
 * engine. This module reads a bounded tail of the history, newest page first,
 * and says which rows to route again.
 */

/** One decrypted history row. */
export type HistoryRow = {
    seq: number;
    localId?: string | null;
    createdAt?: number;
    body: unknown;
};

export type OrphanPlan = {
    /** Rows to route again, oldest first: prompts no runner released, each preceded by its attachments. */
    deliver: HistoryRow[];
    /** Prompts in `deliver`; attachments are not counted. */
    prompts: number;
    /** Keys to retire with a durable receipt instead of running them. */
    withdraw: string[];
    /** More waiting prompts than a predecessor could plausibly have left; nothing is delivered. */
    overflow: boolean;
};

/** More than this many waiting prompts is a damaged history, not a queue. */
export const ORPHAN_RECOVERY_MAX_PROMPTS = 16;
/** Pages of 100 rows read back from the tail before giving up on a boundary. */
export const ORPHAN_RECOVERY_MAX_PAGES = 12;
/**
 * A briefing is written for the runner that posts it. One left behind by an
 * earlier takeover describes a state that has since moved on.
 */
export const STALE_HANDOFF_MS = 10 * 60_000;
/**
 * A prompt sent while no runner was attached carries no queue mark. Only a
 * fresh one is the gap of a takeover in progress; an old one was a person
 * typing into a session nobody was running.
 */
export const FRESH_UNQUEUED_PROMPT_MS = 10 * 60_000;

type Prompt = {
    row: HistoryRow;
    key: string;
    queued: boolean;
    handoff: boolean;
    createdAt: number | undefined;
    /** No engine output follows it in the history. */
    trailing: boolean;
};

function record(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export class OrphanedQueueScan {
    private readonly receipted = new Set<string>();
    private readonly prompts: Prompt[] = [];
    private readonly attachments = new Map<string, HistoryRow[]>();
    private sawEngineOutput = false;
    private boundary = false;

    constructor(private readonly now: number) {}

    /** True once a consumed idle send has been seen: every prompt older than it was drained. */
    get done(): boolean {
        return this.boundary;
    }

    /**
     * Feed one page. Pages must arrive newest first; rows inside a page may be
     * in any order. Rows older than the boundary are ignored.
     */
    add(rows: readonly HistoryRow[]): void {
        const newestFirst = [...rows].sort((a, b) => b.seq - a.seq);
        for (const row of newestFirst) {
            if (this.boundary) return;
            const body = record(row.body);
            if (!body) continue;
            const meta = record(body.meta);
            const content = record(body.content);
            if (body.role === 'agent') {
                const event = content?.type === 'event' ? record(content.data) : null;
                if (event?.type === 'queue-released' && Array.isArray(event.keys)) {
                    for (const key of event.keys) if (typeof key === 'string') this.receipted.add(key);
                } else if (event?.type === 'queue-withdrawn' && typeof event.key === 'string') {
                    this.receipted.add(event.key);
                } else if (!event) {
                    this.sawEngineOutput = true;
                }
                continue;
            }
            const queueKey = text(meta?.queueKey);
            if (body.role === 'session') {
                if (!queueKey) continue;
                const held = this.attachments.get(queueKey) ?? [];
                held.push(row);
                this.attachments.set(queueKey, held);
                continue;
            }
            if (body.role !== 'user' || content?.type !== 'text' || typeof content.text !== 'string') continue;
            const key = queueKey ?? text(body.localKey) ?? text(row.localId);
            const prompt: Prompt | null = key && !meta?.nativeQuestionAnswer ? {
                row,
                key,
                queued: Boolean(queueKey),
                handoff: typeof meta?.displayText === 'string' && meta.displayText.startsWith('[handoff from'),
                createdAt: typeof row.createdAt === 'number' ? row.createdAt : undefined,
                trailing: !this.sawEngineOutput,
            } : null;
            if (prompt) this.prompts.push(prompt);
            // A person only sends without a queue mark while they see the
            // engine idle, and an idle engine has drained its queue: nothing
            // older can still be waiting. The one exception is the gap of a
            // takeover, when no runner was there to see it. Receipts are
            // newer than their prompt, so they have all been read by now.
            if (!queueKey && text(meta?.sentFrom) && !(prompt && this.isTakeoverGap(prompt))) this.boundary = true;
        }
    }

    private age(prompt: Prompt): number {
        return prompt.createdAt === undefined ? Number.POSITIVE_INFINITY : this.now - prompt.createdAt;
    }

    /** Sent while no runner was attached, moments ago, and never answered. */
    private isTakeoverGap(prompt: Prompt): boolean {
        return !prompt.queued && prompt.trailing && !this.receipted.has(prompt.key) && this.age(prompt) <= FRESH_UNQUEUED_PROMPT_MS;
    }

    plan(): OrphanPlan {
        const withdraw: string[] = [];
        const waiting: Prompt[] = [];
        for (const prompt of this.prompts) {
            if (this.receipted.has(prompt.key)) continue;
            if (!prompt.queued) {
                // Unmarked: only the gap of a takeover, never old typing and
                // never something an engine has already answered past.
                if (this.isTakeoverGap(prompt)) waiting.push(prompt);
                continue;
            }
            if (prompt.handoff && this.age(prompt) > STALE_HANDOFF_MS) {
                withdraw.push(prompt.key);
                continue;
            }
            waiting.push(prompt);
        }
        waiting.sort((a, b) => a.row.seq - b.row.seq);
        if (waiting.length > ORPHAN_RECOVERY_MAX_PROMPTS) {
            return { deliver: [], prompts: 0, withdraw, overflow: true };
        }
        const deliver: HistoryRow[] = [];
        for (const prompt of waiting) {
            const held = prompt.queued ? this.attachments.get(prompt.key) : undefined;
            if (held) deliver.push(...[...held].sort((a, b) => a.seq - b.seq));
            deliver.push(prompt.row);
        }
        return { deliver, prompts: waiting.length, withdraw, overflow: false };
    }
}
