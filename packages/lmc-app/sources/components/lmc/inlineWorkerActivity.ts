import type { Message } from '@/sync/typesMessage';
import { isMailDelivery } from '@/sync/orchestrationTasks';

export interface WorkerReasoningItem {
    id: string;
    text: string;
    createdAt: number;
}

export interface WorkerToolSummaryItem {
    id: string;
    name: string;
    state: 'running' | 'completed' | 'error';
    detail?: string;
}

export interface WorkerReplyItem {
    id: string;
    text: string;
    createdAt: number;
}

export interface WorkerTaskActivitySlice {
    reasoning: WorkerReasoningItem[];
    tools: WorkerToolSummaryItem[];
    replies: WorkerReplyItem[];
    toolCounts: {
        total: number;
        editedFiles: number;
        commandsRun: number;
    };
    firstActivityAt: number | null;
    lastActivityAt: number | null;
}

const EDIT_TOOL_RE = /(?:^|[_:/.-])(edit|multiedit|write|write_file|edit_file|replace_file_content|multi_replace_file_content|apply_patch|patch|codexpatch|geminiedit)$/i;
const COMMAND_TOOL_RE = /(?:^|[_:/.-])(bash|shell|run_command|execute|terminal|exec_command|cmd)$/i;
const INTERNAL_ORCHESTRATION_TOOL_RE = /(?:^|__)report_task$/i;

function shortToolName(raw: string): string {
    const idx = raw.lastIndexOf('__');
    return idx >= 0 ? raw.slice(idx + 2) : raw;
}

function summarizeToolInput(name: string, input: unknown): string | undefined {
    if (!input || typeof input !== 'object') return undefined;
    const obj = input as Record<string, unknown>;
    const path = obj.file_path ?? obj.path ?? obj.Path ?? obj.TargetFile ?? obj.target_file;
    if (typeof path === 'string' && path.trim()) {
        const parts = path.trim().split(/[\\/]/);
        return parts[parts.length - 1] || path.trim();
    }
    const cmd = obj.command ?? obj.CommandLine ?? obj.cmd;
    if (typeof cmd === 'string' && cmd.trim()) {
        const firstLine = cmd.trim().split('\n')[0] ?? '';
        return firstLine.length > 64 ? `${firstLine.slice(0, 61)}…` : firstLine;
    }
    const query = obj.pattern ?? obj.query ?? obj.Query;
    if (typeof query === 'string' && query.trim()) {
        return query.trim().length > 48 ? `${query.trim().slice(0, 45)}…` : query.trim();
    }
    return undefined;
}

/**
 * Extract the real-time read-only activity slice of a worker session belonging
 * to a single dispatched task window (`[dispatchAt - 10s, nextDispatchAt)`).
 */
export function sliceWorkerMessagesForTask(
    messages: readonly Message[],
    dispatchAt: number,
    nextDispatchAt?: number,
): WorkerTaskActivitySlice {
    const startBound = dispatchAt > 0 ? dispatchAt - 10_000 : 0;
    const endBound = typeof nextDispatchAt === 'number' && nextDispatchAt > startBound
        ? nextDispatchAt
        : Number.POSITIVE_INFINITY;

    const reasoning: WorkerReasoningItem[] = [];
    const tools: WorkerToolSummaryItem[] = [];
    const replies: WorkerReplyItem[] = [];
    let editedFiles = 0;
    let commandsRun = 0;
    let firstActivityAt: number | null = null;
    let lastActivityAt: number | null = null;

    const sorted = [...messages].sort((a, b) => a.createdAt - b.createdAt);
    for (const msg of sorted) {
        if (msg.createdAt < startBound || msg.createdAt >= endBound) continue;

        if (msg.kind === 'user-text') {
            // Skip incoming hub mail framing so the inline display only shows worker activity.
            if (isMailDelivery(msg.text)) continue;
            continue;
        }

        if (msg.kind === 'agent-text') {
            const text = msg.text.trim();
            if (!text) continue;
            if (firstActivityAt === null) firstActivityAt = msg.createdAt;
            lastActivityAt = msg.createdAt;
            if (msg.isThinking) {
                reasoning.push({ id: msg.id, text, createdAt: msg.createdAt });
            } else {
                replies.push({ id: msg.id, text, createdAt: msg.createdAt });
            }
            continue;
        }

        if (msg.kind === 'tool-call' && msg.tool) {
            if (firstActivityAt === null) firstActivityAt = msg.createdAt;
            lastActivityAt = Math.max(lastActivityAt ?? 0, msg.tool.completedAt ?? msg.createdAt);
            const cleanName = shortToolName(msg.tool.name);
            if (INTERNAL_ORCHESTRATION_TOOL_RE.test(msg.tool.name)) continue;
            if (EDIT_TOOL_RE.test(cleanName)) editedFiles += 1;
            if (COMMAND_TOOL_RE.test(cleanName)) commandsRun += 1;
            tools.push({
                id: msg.id,
                name: cleanName,
                state: msg.tool.state,
                detail: summarizeToolInput(cleanName, msg.tool.input),
            });
        }
    }

    return {
        reasoning,
        tools,
        replies,
        toolCounts: {
            total: tools.length,
            editedFiles,
            commandsRun,
        },
        firstActivityAt,
        lastActivityAt,
    };
}

export function formatWorkerToolSummary(
    counts: { total: number; editedFiles: number; commandsRun: number },
    isZh: boolean,
): string | null {
    if (counts.total === 0) return null;
    if (isZh) {
        const parts = [`已使用 ${counts.total} 个工具`];
        if (counts.editedFiles > 0) parts.push(`已编辑 ${counts.editedFiles} 个文件`);
        if (counts.commandsRun > 0) parts.push(`已运行 ${counts.commandsRun} 条命令`);
        if (parts.length === 1) return parts[0];
        if (parts.length === 2) return `${parts[0]}并${parts[1]}`;
        return `${parts[0]}、${parts[1]}并${parts[2]}`;
    }
    const parts = [`${counts.total} tool${counts.total === 1 ? '' : 's'}`];
    if (counts.editedFiles > 0) parts.push(`${counts.editedFiles} edit${counts.editedFiles === 1 ? '' : 's'}`);
    if (counts.commandsRun > 0) parts.push(`${counts.commandsRun} cmd${counts.commandsRun === 1 ? '' : 's'}`);
    return parts.join(' · ');
}

export function formatWorkerElapsed(ms: number, isZh: boolean): string {
    const safeSec = Math.max(0, Math.floor(ms / 1000));
    if (safeSec < 60) return isZh ? `${safeSec} 秒` : `${safeSec}s`;
    const mins = Math.floor(safeSec / 60);
    const secs = safeSec % 60;
    if (mins < 60) {
        return isZh
            ? (secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分钟`)
            : (secs > 0 ? `${mins}m ${secs}s` : `${mins}m`);
    }
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return isZh ? `${hours} 小时 ${remMins} 分` : `${hours}h ${remMins}m`;
}
