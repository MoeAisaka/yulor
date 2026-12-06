import type { Message, ToolCallMessage } from '@/sync/typesMessage';
import { shortToolBaseName } from '@/utils/lmc/orchestrationTools';

export type LiveStepStatus = 'pending' | 'in_progress' | 'done' | 'skipped' | 'failed';

export interface LiveStepItem {
    title: string;
    status: LiveStepStatus;
}

export interface LiveStepChecklist {
    sourceId: string;
    sourceTool: 'update_steps' | 'TodoWrite';
    steps: LiveStepItem[];
    completedCount: number;
    totalCount: number;
    inProgressStep: LiveStepItem | null;
    hasFailed: boolean;
    allTerminal: boolean;
}

function normalizeStepStatus(raw: unknown): LiveStepStatus | null {
    if (typeof raw !== 'string') return null;
    const value = raw.trim().toLowerCase();
    if (value === 'pending' || value === 'todo' || value === 'queued') return 'pending';
    if (value === 'in_progress' || value === 'running' || value === 'active') return 'in_progress';
    if (value === 'done' || value === 'completed' || value === 'complete') return 'done';
    if (value === 'skipped' || value === 'cancelled' || value === 'canceled') return 'skipped';
    if (value === 'failed' || value === 'error') return 'failed';
    return null;
}

function parseStepsFromToolMessage(message: ToolCallMessage): LiveStepChecklist | null {
    const base = shortToolBaseName(message.tool.name);
    if (base !== 'update_steps' && base !== 'TodoWrite') {
        return null;
    }

    const rawItems: unknown[] = [];
    if (base === 'update_steps') {
        const inputSteps = message.tool.input?.steps;
        if (Array.isArray(inputSteps)) {
            rawItems.push(...inputSteps);
        }
    } else {
        const resultTodos = message.tool.result?.newTodos;
        const inputTodos = message.tool.input?.todos;
        if (Array.isArray(resultTodos) && resultTodos.length > 0) {
            rawItems.push(...resultTodos);
        } else if (Array.isArray(inputTodos)) {
            rawItems.push(...inputTodos);
        }
    }

    const steps: LiveStepItem[] = [];
    for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue;
        const record = item as Record<string, unknown>;
        const rawTitle = base === 'update_steps'
            ? record.title
            : (record.status === 'in_progress' && typeof record.activeForm === 'string' && record.activeForm.trim()
                ? record.activeForm
                : record.content ?? record.title);
        const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
        const status = normalizeStepStatus(record.status) ?? 'pending';
        if (!title) continue;
        steps.push({ title, status });
    }

    if (steps.length === 0) {
        return null;
    }

    let completedCount = 0;
    let hasFailed = false;
    let inProgressStep: LiveStepItem | null = null;
    let allTerminal = true;

    for (const step of steps) {
        if (step.status === 'done' || step.status === 'skipped') {
            completedCount += 1;
        } else if (step.status === 'failed') {
            hasFailed = true;
        } else {
            allTerminal = false;
            if (step.status === 'in_progress' && !inProgressStep) {
                inProgressStep = step;
            }
        }
    }

    return {
        sourceId: message.tool.callId || message.id,
        sourceTool: base,
        steps,
        completedCount,
        totalCount: steps.length,
        inProgressStep,
        hasFailed,
        allTerminal,
    };
}

function findLatestChecklistInMessages(
    messages: readonly Message[],
): { checklist: LiveStepChecklist; sawLaterUserMessage: boolean } | null {
    // Messages in Yulor storage are ordered oldest -> newest (or occasionally newest -> oldest
    // in inverted views); check createdAt ordering defensively so we always pick the truly newest.
    const isDescending = messages.length >= 2 && messages[0].createdAt > messages[messages.length - 1].createdAt;
    const ordered = isDescending ? messages : [...messages].reverse();

    let sawLaterUserMessage = false;
    for (const msg of ordered) {
        if (msg.kind === 'user-text') {
            sawLaterUserMessage = true;
            continue;
        }
        if (msg.kind === 'tool-call') {
            if (msg.children && msg.children.length > 0) {
                const nested = findLatestChecklistInMessages(msg.children);
                if (nested) {
                    return {
                        checklist: nested.checklist,
                        sawLaterUserMessage: sawLaterUserMessage || nested.sawLaterUserMessage,
                    };
                }
            }
            const parsed = parseStepsFromToolMessage(msg);
            if (parsed) {
                return { checklist: parsed, sawLaterUserMessage };
            }
        }
    }
    return null;
}

/**
 * Extracts the latest `update_steps` (Antigravity) or `TodoWrite` (Claude Code)
 * checklist snapshot inside a single turn's messages for inline display at the
 * bottom of that turn's execution chain (right above the final answer text).
 * Unlike the old floating dock bar, completed checklists remain visible in the turn.
 */
export function extractTurnStepChecklist(
    messages: readonly Message[],
): LiveStepChecklist | null {
    const found = findLatestChecklistInMessages(messages);
    return found ? found.checklist : null;
}

/**
 * Extracts the latest active `update_steps` (Antigravity) or `TodoWrite` (Claude Code)
 * checklist, returning null once every step is completed/skipped or once a failed
 * checklist has been superseded by a newer user turn.
 */
export function extractLatestLiveStepChecklist(
    messages: readonly Message[],
    options?: { sessionThinking?: boolean },
): LiveStepChecklist | null {
    const found = findLatestChecklistInMessages(messages);
    if (!found) return null;

    const { checklist, sawLaterUserMessage } = found;
    if (checklist.allTerminal && !checklist.hasFailed) {
        return null;
    }
    if (checklist.allTerminal && checklist.hasFailed && sawLaterUserMessage && !options?.sessionThinking) {
        return null;
    }
    return checklist;
}
