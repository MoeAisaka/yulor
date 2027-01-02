import * as React from 'react';
import type { Message, ToolCallMessage } from '@/sync/typesMessage';
import {
    parseEnvelope,
    type ReportEnvelope,
    type ReviewStatus,
} from '@/sync/orchestrationEnvelope';
import { isMailDelivery, parseMail } from '@/sync/orchestrationTasks';
import { resolveOrchestrationToolCall, shortToolBaseName, unwrapMcpToolCall } from '@/utils/lmc/orchestrationTools';

export interface WorkerCardReportRecord {
    messageId: string;
    envelope: ReportEnvelope;
    senderId: string | null;
    senderLabel: string | null;
    createdAt: number;
    /** True when recovered from `await_report` tool output rather than a standalone mail message. */
    fromAwaitResult?: boolean;
}

export interface WorkerCardReviewRecord {
    messageId: string;
    verdict: ReviewStatus;
    attempt: number;
    summary?: string;
    reasons?: string;
    assessment?: string;
    createdAt: number;
    state: 'running' | 'completed' | 'error';
}

export interface WorkerCardMessageRecord {
    messageId: string;
    direction: 'in' | 'out';
    body: string;
    senderLabel?: string | null;
    createdAt: number;
}

export interface WorkerCardInteractions {
    dispatchMessageId: string;
    taskId: string;
    attempt: number;
    workerId: string | null;
    dispatchedAt: number;
    nextDispatchAt?: number;
    reports: WorkerCardReportRecord[];
    reviews: WorkerCardReviewRecord[];
    messages: WorkerCardMessageRecord[];
}

export interface HubWorkerCardIndex {
    /** Keyed by the dispatch tool-call message id (`assign_task` / outgoing `[task]`). */
    byDispatchMessageId: Map<string, WorkerCardInteractions>;
    /**
     * Hub transcript message IDs absorbed into a matching `InlineWorkerRunCard`.
     * Absorbed messages should neither render as standalone outer cards nor split
     * assistant turn boundaries.
     */
    absorbedMessageIds: Set<string>;
}

const EMPTY_INDEX: HubWorkerCardIndex = {
    byDispatchMessageId: new Map(),
    absorbedMessageIds: new Set(),
};

const HubWorkerCardIndexContext = React.createContext<HubWorkerCardIndex>(EMPTY_INDEX);

export const HubWorkerCardIndexProvider = HubWorkerCardIndexContext.Provider;

export function useHubWorkerCardIndex(): HubWorkerCardIndex {
    return React.useContext(HubWorkerCardIndexContext);
}

export function useWorkerCardInteractions(dispatchMessageId?: string | null): WorkerCardInteractions | undefined {
    const index = React.useContext(HubWorkerCardIndexContext);
    if (!dispatchMessageId) return undefined;
    return index.byDispatchMessageId.get(dispatchMessageId);
}

function asNonEmptyString(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

export function extractToolResultText(result: unknown): string {
    if (typeof result === 'string') return result;
    if (!result || typeof result !== 'object') return '';
    const obj = result as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.output === 'string') return obj.output;
    if (Array.isArray(obj.content)) {
        return obj.content
            .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
                ? (part as { text: string }).text
                : ''))
            .filter(Boolean)
            .join('\n');
    }
    return '';
}

interface DispatchDescriptor {
    messageId: string;
    taskId: string;
    explicitAttempt: number;
    workerId: string | null;
    createdAt: number;
}

function extractOutgoingTaskDispatch(msg: Message): DispatchDescriptor | null {
    if (msg.kind !== 'tool-call' || !msg.tool) return null;
    const resolved = resolveOrchestrationToolCall(msg.tool.name, msg.tool.input, msg.tool.state);
    if (!resolved) return null;
    const input = resolved.unwrapped.input;

    if (resolved.kind === 'assign_task' && input) {
        const taskId = asNonEmptyString(input.id);
        if (!taskId) return null;
        const explicitAttempt = typeof input.attempt === 'number' && Number.isFinite(input.attempt) && input.attempt > 0
            ? Math.trunc(input.attempt)
            : 0;
        const workerId = asNonEmptyString(input.sessionId) ?? null;
        return { messageId: msg.id, taskId, explicitAttempt, workerId, createdAt: msg.createdAt };
    }

    if (resolved.kind === 'send_to_session' && input && typeof input.text === 'string') {
        const env = parseEnvelope(input.text);
        if (env?.kind === 'task') {
            return {
                messageId: msg.id,
                taskId: env.id,
                explicitAttempt: env.attempt > 0 ? env.attempt : 0,
                workerId: asNonEmptyString(input.sessionId) ?? null,
                createdAt: msg.createdAt,
            };
        }
    }

    return null;
}

function findMatchingDispatch(
    dispatches: readonly WorkerCardInteractions[],
    taskId: string,
    attempt: number,
    createdAt: number,
): WorkerCardInteractions | null {
    const candidates = dispatches.filter((d) => d.taskId === taskId);
    if (candidates.length === 0) return null;

    const pickBest = (list: readonly WorkerCardInteractions[]): WorkerCardInteractions => {
        for (let i = list.length - 1; i >= 0; i -= 1) {
            if (list[i].dispatchedAt <= createdAt) return list[i];
        }
        return list[list.length - 1];
    };

    if (attempt > 0) {
        const sameAttempt = candidates.filter((d) => d.attempt === attempt);
        if (sameAttempt.length > 0) {
            return pickBest(sameAttempt);
        }
    }
    return pickBest(candidates);
}

function findDispatchByWorkerWindow(
    dispatches: readonly WorkerCardInteractions[],
    workerId: string,
    createdAt: number,
): WorkerCardInteractions | null {
    for (let i = dispatches.length - 1; i >= 0; i -= 1) {
        const d = dispatches[i];
        if (d.workerId !== workerId) continue;
        if (d.dispatchedAt <= createdAt && (d.nextDispatchAt === undefined || createdAt < d.nextDispatchAt)) {
            return d;
        }
    }
    return null;
}

function parseReportFromAwaitResult(resultText: string): {
    envelope: ReportEnvelope;
    senderId: string | null;
    senderLabel: string | null;
} | null {
    if (!resultText) return null;
    const mailIdx = resultText.search(/^\[(from your worker|from your hub|agent mail from)\s*·?/m);
    if (mailIdx >= 0) {
        const mail = parseMail(resultText.slice(mailIdx));
        if (mail) {
            const env = parseEnvelope(mail.body);
            if (env?.kind === 'report') {
                return { envelope: env, senderId: mail.senderId, senderLabel: mail.who || null };
            }
        }
    }
    const reportIdx = resultText.search(/^\s*\[report\s+/im);
    if (reportIdx >= 0) {
        const env = parseEnvelope(resultText.slice(reportIdx));
        if (env?.kind === 'report') {
            return { envelope: env, senderId: null, senderLabel: null };
        }
    }
    return null;
}

function parseReviewToolCall(msg: ToolCallMessage): {
    taskId: string;
    record: WorkerCardReviewRecord;
} | null {
    const resolved = resolveOrchestrationToolCall(msg.tool.name, msg.tool.input, msg.tool.state);
    if (!resolved || resolved.kind !== 'review_report') return null;
    const input = resolved.unwrapped.input;
    const taskId = asNonEmptyString(input?.id);
    if (!taskId) return null;

    const resultText = extractToolResultText(msg.tool.result);
    const headlineMatch = /^(accepted|rejected)\s+([^\s]+)\s+attempt\s+(\d+)(?:\s*\(([^)]+)\))?/im.exec(resultText);
    const parsedVerdict = headlineMatch?.[1]?.toLowerCase() as ReviewStatus | undefined;
    const inputVerdict = input?.verdict === 'accepted' || input?.verdict === 'rejected'
        ? (input.verdict as ReviewStatus)
        : undefined;
    const verdict = parsedVerdict ?? inputVerdict;
    if (!verdict) return null;
    if (msg.tool.state === 'error' && !parsedVerdict) return null;

    const attempt = headlineMatch?.[3] ? Number(headlineMatch[3]) : 0;
    const assessment = headlineMatch?.[4]?.trim() || undefined;
    const inputReasons = asNonEmptyString(input?.reasons);

    // Extract any extra check notes (skipping headline and boilerplate closing lines).
    let resultDetails = '';
    if (headlineMatch) {
        const afterHeadline = resultText.slice(headlineMatch.index + headlineMatch[0].length).trim();
        const detailLines = afterHeadline
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => (
                l.length > 0
                && l !== 'Closed.'
                && !l.startsWith('assign_task attempt ')
                && !l.startsWith('One return exhausted.')
                && !/^not a git checkout at .+: skipping file\/scope checks$/i.test(l)
            ));
        resultDetails = detailLines.join('\n');
    }

    const reasons = [inputReasons, resultDetails]
        .filter((part): part is string => Boolean(part))
        .filter((part, idx, arr) => idx === 0 || !arr[0].includes(part))
        .join('\n') || undefined;

    return {
        taskId,
        record: {
            messageId: msg.id,
            verdict,
            attempt,
            assessment,
            reasons,
            createdAt: msg.tool.completedAt ?? msg.createdAt,
            state: msg.tool.state,
        },
    };
}

/**
 * Indexes all Hub <-> Worker interactions in a Hub session transcript so that
 * incoming `[report ...]` mails, incoming worker freeform mails, outgoing
 * `[review ...]` envelopes, and `review_report` verdicts are attached directly
 * to their matching `InlineWorkerRunCard` rather than spilling into the outer
 * chat stream.
 *
 * Pure and safe for Worker sessions: when no outgoing task dispatches exist in
 * `messages`, returns an empty index with zero absorbed messages.
 */
export function buildHubWorkerCardIndex(messages: readonly Message[]): HubWorkerCardIndex {
    if (messages.length === 0) return EMPTY_INDEX;

    // Input is typically newest-first; reverse first so equal-timestamp ties
    // preserve exact chronological order when sorted ascending.
    const chronological = [...messages].reverse().sort((a, b) => a.createdAt - b.createdAt);

    const dispatches: WorkerCardInteractions[] = [];
    const byDispatchMessageId = new Map<string, WorkerCardInteractions>();
    const attemptCountByTaskId = new Map<string, number>();

    for (const msg of chronological) {
        const desc = extractOutgoingTaskDispatch(msg);
        if (!desc) continue;
        const prevCount = attemptCountByTaskId.get(desc.taskId) ?? 0;
        const attempt = desc.explicitAttempt > 0 ? desc.explicitAttempt : prevCount + 1;
        attemptCountByTaskId.set(desc.taskId, Math.max(prevCount, attempt));

        const entry: WorkerCardInteractions = {
            dispatchMessageId: desc.messageId,
            taskId: desc.taskId,
            attempt,
            workerId: desc.workerId,
            dispatchedAt: desc.createdAt,
            reports: [],
            reviews: [],
            messages: [],
        };
        dispatches.push(entry);
        byDispatchMessageId.set(desc.messageId, entry);
    }

    if (dispatches.length === 0) return EMPTY_INDEX;

    // Populate nextDispatchAt per worker so task windows stay cleanly bounded.
    const lastByWorker = new Map<string, WorkerCardInteractions>();
    for (const dispatch of dispatches) {
        if (!dispatch.workerId) continue;
        const prev = lastByWorker.get(dispatch.workerId);
        if (prev && dispatch.dispatchedAt >= prev.dispatchedAt) {
            prev.nextDispatchAt = dispatch.dispatchedAt;
        }
        lastByWorker.set(dispatch.workerId, dispatch);
    }

    const absorbedMessageIds = new Set<string>();
    const awaitFallbackCandidates: Array<{
        taskId: string;
        record: WorkerCardReportRecord;
    }> = [];

    for (const msg of chronological) {
        // 1) Incoming mail deliveries from workers (`[from your worker …]`).
        if (msg.kind === 'user-text' && isMailDelivery(msg.text)) {
            const mail = parseMail(msg.text);
            if (!mail) continue;
            const env = parseEnvelope(mail.body);
            if (env?.kind === 'report') {
                const target = findMatchingDispatch(dispatches, env.id, env.attempt, msg.createdAt);
                if (target) {
                    target.reports.push({
                        messageId: msg.id,
                        envelope: env,
                        senderId: mail.senderId,
                        senderLabel: mail.who || null,
                        createdAt: msg.createdAt,
                    });
                    absorbedMessageIds.add(msg.id);
                }
                continue;
            }
            if (!env && mail.relation === 'worker' && mail.senderId && mail.body) {
                const target = findDispatchByWorkerWindow(dispatches, mail.senderId, msg.createdAt);
                if (target) {
                    target.messages.push({
                        messageId: msg.id,
                        direction: 'in',
                        body: mail.body,
                        senderLabel: mail.who || null,
                        createdAt: msg.createdAt,
                    });
                    absorbedMessageIds.add(msg.id);
                }
            }
            continue;
        }

        if (msg.kind !== 'tool-call' || !msg.tool) continue;

        const resolved = resolveOrchestrationToolCall(msg.tool.name, msg.tool.input, msg.tool.state);

        // 2) Outgoing `[review ...]` sent via `send_to_session`.
        if (resolved?.kind === 'send_to_session' && typeof resolved.unwrapped.input?.text === 'string') {
            const env = parseEnvelope(resolved.unwrapped.input.text);
            if (env?.kind === 'review') {
                const target = findMatchingDispatch(dispatches, env.id, env.attempt, msg.createdAt);
                if (target) {
                    target.reviews.push({
                        messageId: msg.id,
                        verdict: env.status,
                        attempt: env.attempt,
                        summary: env.fields.summary,
                        reasons: env.fields.reasons,
                        createdAt: msg.tool.completedAt ?? msg.createdAt,
                        state: msg.tool.state,
                    });
                    absorbedMessageIds.add(msg.id);
                }
                continue;
            }
        }

        // 3) Structured `review_report` tool calls.
        if (resolved?.kind === 'review_report') {
            const parsed = parseReviewToolCall(msg);
            if (parsed) {
                const target = findMatchingDispatch(
                    dispatches,
                    parsed.taskId,
                    parsed.record.attempt,
                    msg.createdAt,
                );
                if (target) {
                    target.reviews.push({
                        ...parsed.record,
                        attempt: parsed.record.attempt > 0 ? parsed.record.attempt : target.attempt,
                    });
                }
            }
            continue;
        }

        // 4) Fallback report extraction from completed `await_report` results.
        if (resolved?.kind === 'await_report' && msg.tool.state === 'completed') {
            const resultText = extractToolResultText(msg.tool.result);
            const extracted = parseReportFromAwaitResult(resultText);
            if (extracted) {
                awaitFallbackCandidates.push({
                    taskId: extracted.envelope.id,
                    record: {
                        messageId: msg.id,
                        envelope: extracted.envelope,
                        senderId: extracted.senderId,
                        senderLabel: extracted.senderLabel,
                        createdAt: msg.tool.completedAt ?? msg.createdAt,
                        fromAwaitResult: true,
                    },
                });
            }
            continue;
        }

        // 5) Plain ad-hoc `send_to_session` follow-up messages from Hub to a worker during a task window.
        const unwrapped = unwrapMcpToolCall(msg.tool.name, msg.tool.input);
        if (
            shortToolBaseName(unwrapped.name) === 'send_to_session'
            && unwrapped.input
            && typeof unwrapped.input.sessionId === 'string'
            && typeof unwrapped.input.text === 'string'
            && !parseEnvelope(unwrapped.input.text)
        ) {
            const body = unwrapped.input.text.trim();
            if (body) {
                const target = findDispatchByWorkerWindow(dispatches, unwrapped.input.sessionId.trim(), msg.createdAt);
                if (target) {
                    target.messages.push({
                        messageId: msg.id,
                        direction: 'out',
                        body,
                        createdAt: msg.createdAt,
                    });
                }
            }
        }
    }

    // Apply `await_report` fallbacks only when no direct mail report already populated that attempt.
    for (const candidate of awaitFallbackCandidates) {
        const target = findMatchingDispatch(
            dispatches,
            candidate.taskId,
            candidate.record.envelope.attempt,
            candidate.record.createdAt,
        );
        if (!target) continue;
        const alreadyHasAttempt = target.reports.some(
            (r) => r.envelope.attempt === candidate.record.envelope.attempt,
        );
        if (!alreadyHasAttempt) {
            target.reports.push(candidate.record);
        }
    }

    return {
        byDispatchMessageId,
        absorbedMessageIds,
    };
}
