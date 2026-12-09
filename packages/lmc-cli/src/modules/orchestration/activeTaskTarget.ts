import type { BoardEntry } from '@/api/types';
import { parseEnvelope } from './envelope';

export interface ActiveTaskTarget {
    id: string;
    attempt?: number;
    dispatchId?: string;
}

export interface SelectDispatchedTaskOptions {
    /** Task explicitly associated with the current turn prompt or most recent dispatch. */
    activeTask?: ActiveTaskTarget | null;
    /** True when the current turn was started by a non-task prompt (e.g., chat or refresh). */
    observedNonTaskTurn?: boolean;
    /** Task IDs explicitly delivered to this worker process during the current boot. */
    bootDeliveredIds?: ReadonlySet<string>;
}

/**
 * Extract the dispatched task identity from a worker's incoming turn prompt.
 * Handles both raw `[task ...]` envelopes and hub mail wrapped by `formatIncomingMail`
 * or `<yulor-system>...</yulor-system>` system headers.
 */
export function extractTaskTargetFromPrompt(promptText: string | null | undefined): ActiveTaskTarget | null {
    if (!promptText) return null;
    let body = promptText.replace(/\r\n?/g, '\n').trim();
    if (!body) return null;

    // Strip leading `<yulor-system>...</yulor-system>` wrapper if present.
    if (body.startsWith('<yulor-system>')) {
        const endIdx = body.indexOf('</yulor-system>');
        if (endIdx >= 0) {
            body = body.slice(endIdx + '</yulor-system>'.length).trimStart();
        }
    }

    // Direct `[task ...]` envelope near top of prompt.
    const direct = parseEnvelope(body);
    if (direct?.kind === 'task') {
        return {
            id: direct.id,
            attempt: direct.attempt,
            dispatchId: direct.fields.dispatch,
        };
    }

    // Hub mail wrapper from `formatIncomingMail`:
    //   [from your hub · ...]
    //   This is your hub session (...). ...
    //   <blank line>
    //   [task <id> · attempt <n>]
    if (body.startsWith('[from your hub')) {
        const blankSplit = body.indexOf('\n\n');
        if (blankSplit >= 0) {
            const inner = body.slice(blankSplit + 2).trimStart();
            const wrapped = parseEnvelope(inner);
            if (wrapped?.kind === 'task') {
                return {
                    id: wrapped.id,
                    attempt: wrapped.attempt,
                    dispatchId: wrapped.fields.dispatch,
                };
            }
        }
    }

    return null;
}

/**
 * Pick AT MOST ONE `dispatched` board entry that a single worker turn or failure
 * may report on. Prevents a reused worker with stale historical `dispatched` rows
 * from spraying a burst of duplicate `[report ...]` mails on a single turn end or error.
 */
export function selectActiveDispatchedTask(
    board: readonly BoardEntry[],
    opts: SelectDispatchedTaskOptions = {},
): BoardEntry | null {
    const open = board
        .filter((entry) => entry.state === 'dispatched')
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    if (open.length === 0) return null;

    if (opts.activeTask) {
        const target = opts.activeTask;
        const exact = open.find((entry) =>
            entry.id === target.id
            && (target.attempt === undefined || entry.attempt === target.attempt)
            && (!target.dispatchId || !entry.dispatchId || entry.dispatchId === target.dispatchId),
        );
        if (exact) return exact;
        const byId = open.find((entry) => entry.id === target.id);
        // If this turn's task was already reported/closed, never spill onto an unrelated historical row.
        return byId ?? null;
    }

    if (opts.bootDeliveredIds && opts.bootDeliveredIds.size > 0) {
        const deliveredOpen = open.find((entry) => opts.bootDeliveredIds!.has(entry.id));
        if (deliveredOpen) return deliveredOpen;
        if (opts.observedNonTaskTurn) return null;
    }

    // A non-task turn (e.g. manual user chat or post-refresh turn) with zero tasks
    // delivered during this boot must never auto-report stale pre-boot board entries.
    if (opts.observedNonTaskTurn) {
        return null;
    }

    // Fallback when no turn-level prompt tracking was hooked: strictly cap at the
    // single most recently updated open task (never fan out across historical rows).
    return open[0] ?? null;
}
