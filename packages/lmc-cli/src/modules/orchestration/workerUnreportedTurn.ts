import { createHash } from 'node:crypto';
import type { Metadata } from '@/api/types';
import { boardOf, boardUpdate } from './board';
import { ENVELOPE_LIMITS, formatReportEnvelope } from './envelope';
import {
    extractTaskTargetFromPrompt,
    selectActiveDispatchedTask,
    type ActiveTaskTarget,
} from './activeTaskTarget';

export interface WorkerUnreportedTurnPort {
    selfId: string;
    metadata: () => Metadata | null;
    updateMetadata: (update: (metadata: Metadata) => Metadata) => Promise<void>;
    sendMail: (sessionId: string, text: string) => Promise<{ ok: true } | { ok: false; error: string }>;
    /** Skip auto-forwarding while another prompt is already queued for the next turn. */
    hasPendingMessages?: () => boolean;
    /** Skip auto-forwarding while the worker holds an active timer/cron waiting to fire. */
    hasActiveScheduledTask?: () => boolean | Promise<boolean>;
    /** Arm the worker auto-archive fallback timer after an auto-forwarded report succeeds. */
    onReportDone?: (taskId?: string) => void;
    /** Optional visible event in the worker transcript explaining the automatic handoff. */
    notifySession?: (message: string) => void;
    now?: () => number;
}

function summarizeAssistantReply(rawText: string | null | undefined): { summary: string; evidence?: string } {
    const cleaned = (rawText ?? '').replace(/\r\n?/g, '\n').trim();
    if (!cleaned) {
        return {
            summary: '[auto-forwarded] Worker completed its turn without calling report_task and produced no plain-text final message. Inspect worker transcript if details are needed.',
        };
    }
    const singleLine = cleaned.replace(/\s+/g, ' ').trim();
    const maxSummaryBody = Math.max(200, ENVELOPE_LIMITS.field - 120);
    const shortBody = singleLine.length > maxSummaryBody
        ? `${singleLine.slice(0, maxSummaryBody - 1).trimEnd()}…`
        : singleLine;
    const summary = `[auto-forwarded · worker finished turn without calling report_task] ${shortBody}`;
    const evidence = cleaned.length > maxSummaryBody
        ? cleaned.slice(0, ENVELOPE_LIMITS.evidence - 64)
        : undefined;
    return { summary, ...(evidence ? { evidence } : {}) };
}

/**
 * Safety net for hub <-> worker orchestration across all three engines (Antigravity,
 * Codex, Claude Code): if a bound worker finishes a normal model turn while leaving
 * a `dispatched` task unreported on its board (e.g. the model replied with its full
 * review/result in plain text and forgot to invoke the `report_task` MCP tool),
 * automatically package the final reply into a standard `[report …]` envelope and
 * deliver it to the hub so the hub wakes immediately instead of stalling indefinitely.
 */
export function createWorkerUnreportedTurnGuard(port: WorkerUnreportedTurnPort) {
    const reported = new Set<string>();
    const inFlight = new Map<string, Promise<void>>();
    const bootDeliveredIds = new Set<string>();
    let explicitReportInTurn = false;
    let activeTurnTask: ActiveTaskTarget | null = null;
    const queuedTargets = new Set<string>();
    const identity = (task: ActiveTaskTarget) => JSON.stringify([task.id, task.attempt, task.dispatchId]);
    let observedNonTaskTurn = false;

    return {
        /**
         * Called when agent-mail delivers a new `[task ...]` assignment from the hub
         * during this worker process's lifetime.
         */
        noteTaskDelivered(task: ActiveTaskTarget): void {
            if (!task.id) return;
            bootDeliveredIds.add(task.id);
            if (bootDeliveredIds.size > 128) bootDeliveredIds.delete(bootDeliveredIds.values().next().value!);
            // Delivery may be for a queued turn. Only the executing prompt can
            // replace an observed target, even if the board already changed.
            if (!activeTurnTask && !observedNonTaskTurn) activeTurnTask = task;
            else if (!activeTurnTask || identity(task) !== identity(activeTurnTask)) {
                queuedTargets.add(identity(task));
                if (queuedTargets.size > 128) queuedTargets.delete(queuedTargets.values().next().value!);
            }
        },
        /**
         * Called at the start of each worker turn with the prompt text about to execute.
         * Scopes auto-forwarding strictly to the task carried by this turn (and suppresses
         * stale pre-boot board rows when a non-task turn completes).
         */
        observeTurnPrompt(promptText: string | null | undefined): void {
            explicitReportInTurn = false;
            const parsed = extractTaskTargetFromPrompt(promptText);
            if (parsed) {
                bootDeliveredIds.add(parsed.id);
                if (bootDeliveredIds.size > 128) bootDeliveredIds.delete(bootDeliveredIds.values().next().value!);
                queuedTargets.delete(identity(parsed));
                activeTurnTask = parsed;
                observedNonTaskTurn = false;
            } else {
                activeTurnTask = null;
                observedNonTaskTurn = true;
            }
        },
        /**
         * Called whenever the worker explicitly invokes `report_task` during the active turn.
         * Prevents auto-forwarding this turn's final text as a bogus report for unrelated
         * stale/superseded `dispatched` board entries when the turn completes.
         */
        markExplicitReport(): void {
            explicitReportInTurn = true;
        },
        async onTurnCompleted(lastAssistantText?: string | null): Promise<boolean> {
            if (explicitReportInTurn) {
                explicitReportInTurn = false;
                return false;
            }
            const metadata = port.metadata();
            const orchestration = metadata?.orchestration;
            if (orchestration?.role !== 'worker') return false;
            const target = selectActiveDispatchedTask(boardOf(orchestration), {
                activeTask: activeTurnTask,
                observedNonTaskTurn,
                bootDeliveredIds,
            });
            if (!target) return false;
            if (port.hasPendingMessages?.() && (!activeTurnTask || !boardOf(orchestration).some(row =>
                row.state === 'dispatched' && queuedTargets.has(identity(row))))) return false;
            if (port.hasActiveScheduledTask) {
                try {
                    if (await port.hasActiveScheduledTask()) return false;
                } catch {
                    // Fail safe: if schedule check fails, do not prematurely close an active watch.
                    return false;
                }
            }

            const hubId = orchestration.hub.sessionId;
            const { summary, evidence } = summarizeAssistantReply(lastAssistantText);
            const model = metadata?.modelMode && metadata.modelMode !== 'default'
                ? [metadata.modelMode, metadata.effortLevel].filter(Boolean).join(' · ')
                : undefined;

            let forwardedAny = false;
            const entry = target;
            const key = JSON.stringify([hubId, orchestration.hub.boundAt, entry.id, entry.dispatchId, entry.attempt]);
            if (reported.has(key)) return false;
            const prior = inFlight.get(key);
            if (prior) {
                await prior;
                return false;
            }
            const delivery = (async () => {
                // Re-check latest board state in case report_task landed concurrently.
                const current = port.metadata()?.orchestration;
                if (current?.role !== 'worker' || current.hub.sessionId !== hubId
                    || current.hub.boundAt !== orchestration.hub.boundAt || explicitReportInTurn) return;
                const latestOpen = boardOf(current).find(
                    (row) => row.id === entry.id && row.attempt === entry.attempt && row.dispatchId === entry.dispatchId && row.state === 'dispatched',
                );
                if (!latestOpen) return;
                const digest = createHash('sha256')
                    .update(JSON.stringify({ autoForwarded: true, id: entry.id, attempt: entry.attempt, dispatch: entry.dispatchId, summary, evidence }))
                    .digest('hex');
                const text = formatReportEnvelope({
                    id: entry.id,
                    attempt: entry.attempt,
                    status: 'done',
                    fields: {
                        dispatch: entry.dispatchId,
                        digest,
                        summary,
                        ...(model ? { model } : {}),
                        ...(evidence ? { evidence } : {}),
                    },
                });
                const sent = await port.sendMail(hubId, text);
                if (!sent.ok) return;
                reported.add(key);
                if (reported.size > 256) reported.delete(reported.values().next().value!);
                forwardedAny = true;
                const update = boardUpdate(text, hubId, port.now?.() ?? Date.now());
                if (update) {
                    await port.updateMetadata(m => {
                        const o = m.orchestration;
                        return o?.role === 'worker' && o.hub.sessionId === hubId && o.hub.boundAt === orchestration.hub.boundAt
                            && selectActiveDispatchedTask(boardOf(o), { activeTask: entry }) ? update(m) : m;
                    }).catch(() => undefined);
                }
                port.onReportDone?.(entry.id);
                port.notifySession?.(
                    `[orchestration] Worker completed turn without calling report_task; auto-forwarded final response to hub for task ${entry.id}.`,
                );
            })()
                .catch(() => undefined)
                .finally(() => { inFlight.delete(key); });
            inFlight.set(key, delivery);
            await delivery;
            return forwardedAny;
        },
    };
}
