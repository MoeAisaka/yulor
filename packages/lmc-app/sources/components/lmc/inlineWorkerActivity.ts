import type { Message } from '@/sync/typesMessage';
import { isMailDelivery } from '@/sync/orchestrationTasks';
import { unwrapMcpToolCall } from '@/utils/lmc/orchestrationTools';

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
const READ_TOOL_RE = /(?:^|[_:/.-])(read|read_file|view|view_file|view_file_outline|view_code_item|cat|open|inspect|list_dir|ls)$/i;
const COMMAND_TOOL_RE = /(?:^|[_:/.-])(bash|shell|run_command|execute|terminal|exec_command|cmd)$/i;
const SEARCH_TOOL_RE = /(?:^|[_:/.-])(search|grep|grep_search|find|find_by_name|glob|rg|ripgrep|search_web|web_search)$/i;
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
            const unwrapped = unwrapMcpToolCall(msg.tool.name, msg.tool.input);
            const effectiveName = unwrapped.wrapped ? unwrapped.name : msg.tool.name;
            const effectiveInput = unwrapped.wrapped ? unwrapped.input : msg.tool.input;
            const cleanName = shortToolName(effectiveName);
            if (INTERNAL_ORCHESTRATION_TOOL_RE.test(effectiveName)) continue;
            if (EDIT_TOOL_RE.test(cleanName)) editedFiles += 1;
            if (COMMAND_TOOL_RE.test(cleanName)) commandsRun += 1;
            tools.push({
                id: msg.id,
                name: cleanName,
                state: msg.tool.state,
                detail: summarizeToolInput(cleanName, effectiveInput),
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

export function formatWorkerCompactToolCount(
    counts: { total: number },
    isZh: boolean,
): string | null {
    if (counts.total <= 0) return null;
    return isZh
        ? `${counts.total} 工具`
        : `${counts.total} tool${counts.total === 1 ? '' : 's'}`;
}

export function formatWorkerElapsed(ms: number, isZh: boolean): string {
    const safeSec = Math.max(0, Math.floor(ms / 1000));
    if (safeSec < 60) return isZh ? `${safeSec}秒` : `${safeSec}s`;
    const mins = Math.floor(safeSec / 60);
    const secs = safeSec % 60;
    if (mins < 60) {
        return isZh
            ? (secs > 0 ? `${mins}分${secs}秒` : `${mins}分`)
            : (secs > 0 ? `${mins}m${secs}s` : `${mins}m`);
    }
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return isZh
        ? (remMins > 0 ? `${hours}时${remMins}分` : `${hours}小时`)
        : (remMins > 0 ? `${hours}h${remMins}m` : `${hours}h`);
}

export interface WorkerDeskIdentity {
    dutyLabel: string;
    monogram: string;
    accent: string;
    accentSoft: string;
    accentBorder: string;
}

interface RolePalette {
    light: { accent: string; accentSoft: string; accentBorder: string };
    dark: { accent: string; accentSoft: string; accentBorder: string };
}

const ROLE_PALETTES = {
    blue: {
        light: { accent: '#2563EB', accentSoft: 'rgba(37, 99, 235, 0.11)', accentBorder: 'rgba(37, 99, 235, 0.28)' },
        dark: { accent: '#60A5FA', accentSoft: 'rgba(96, 165, 250, 0.16)', accentBorder: 'rgba(96, 165, 250, 0.34)' },
    },
    emerald: {
        light: { accent: '#059669', accentSoft: 'rgba(5, 150, 105, 0.11)', accentBorder: 'rgba(5, 150, 105, 0.28)' },
        dark: { accent: '#34D399', accentSoft: 'rgba(52, 211, 153, 0.16)', accentBorder: 'rgba(52, 211, 153, 0.34)' },
    },
    violet: {
        light: { accent: '#7C3AED', accentSoft: 'rgba(124, 58, 237, 0.11)', accentBorder: 'rgba(124, 58, 237, 0.28)' },
        dark: { accent: '#A78BFA', accentSoft: 'rgba(167, 139, 250, 0.16)', accentBorder: 'rgba(167, 139, 250, 0.34)' },
    },
    teal: {
        light: { accent: '#0D9488', accentSoft: 'rgba(13, 148, 136, 0.11)', accentBorder: 'rgba(13, 148, 136, 0.28)' },
        dark: { accent: '#2DD4BF', accentSoft: 'rgba(45, 212, 191, 0.16)', accentBorder: 'rgba(45, 212, 191, 0.34)' },
    },
    indigo: {
        light: { accent: '#4F46E5', accentSoft: 'rgba(79, 70, 229, 0.11)', accentBorder: 'rgba(79, 70, 229, 0.28)' },
        dark: { accent: '#818CF8', accentSoft: 'rgba(129, 140, 248, 0.16)', accentBorder: 'rgba(129, 140, 248, 0.34)' },
    },
    sky: {
        light: { accent: '#0284C7', accentSoft: 'rgba(2, 132, 199, 0.11)', accentBorder: 'rgba(2, 132, 199, 0.28)' },
        dark: { accent: '#38BDF8', accentSoft: 'rgba(56, 189, 248, 0.16)', accentBorder: 'rgba(56, 189, 248, 0.34)' },
    },
} as const satisfies Record<string, RolePalette>;

const FALLBACK_PALETTES: readonly RolePalette[] = [
    ROLE_PALETTES.blue,
    ROLE_PALETTES.indigo,
    ROLE_PALETTES.teal,
    ROLE_PALETTES.emerald,
    ROLE_PALETTES.violet,
    ROLE_PALETTES.sky,
];

const REVIEW_ROLE_RE = /评审|复核|审计|审查|质检|验收|(?:^|[^a-z])(review|audit|qa|verify)(?:$|[^a-z])/i;
const RELEASE_VISUAL_ROLE_RE = /开源|发布|部署|视觉|同步|运维|(?:^|[^a-z])(release|deploy|sync|visual|ops|open[- ]?source)(?:$|[^a-z])/i;
const BACKEND_ROLE_RE = /后端|服务|接口|数据库|sql|(?:^|[^a-z])(cli|backend|server|api|daemon|infra)(?:$|[^a-z])/i;
const FRONTEND_ROLE_RE = /前端|界面|样式|组件|页面|交互|(?:^|[^a-z])(ui|frontend|react|css|web|design)(?:$|[^a-z])/i;

function matchSemanticPalette(text: string): RolePalette | null {
    const trimmed = text.trim();
    if (!trimmed) return null;
    if (REVIEW_ROLE_RE.test(trimmed)) return ROLE_PALETTES.violet;
    if (RELEASE_VISUAL_ROLE_RE.test(trimmed)) return ROLE_PALETTES.teal;
    if (BACKEND_ROLE_RE.test(trimmed)) return ROLE_PALETTES.emerald;
    if (FRONTEND_ROLE_RE.test(trimmed)) return ROLE_PALETTES.blue;
    return null;
}

function stripOuterBrackets(raw: string): string {
    return raw.trim().replace(/^[【\[\(（]+/, '').replace(/[】\]\)）]+$/, '').trim();
}

function extractDutyLabel(workerLabel: string, bindingDuty?: string | null): string {
    if (typeof bindingDuty === 'string') {
        const cleanDuty = stripOuterBrackets(bindingDuty);
        if (cleanDuty) return cleanDuty;
    }
    const trimmedLabel = workerLabel.trim();
    const bracketMatch = trimmedLabel.match(/^[【\[]([^】\]]+)[】\]]/);
    if (bracketMatch?.[1]?.trim()) {
        return bracketMatch[1].trim();
    }
    const cleanedLabel = stripOuterBrackets(trimmedLabel);
    return cleanedLabel || 'Worker';
}

function extractMonogram(dutyLabel: string, workerLabel: string): string {
    const candidates = [dutyLabel, stripOuterBrackets(workerLabel)];
    for (const candidate of candidates) {
        const chars = Array.from(candidate);
        const letterOrDigit = chars.find((ch) => /[\p{L}\p{N}]/u.test(ch));
        if (letterOrDigit) {
            return /^[a-z]$/.test(letterOrDigit) ? letterOrDigit.toUpperCase() : letterOrDigit;
        }
        const visible = chars.find((ch) => !/[\s【】\[\]\(\)（）]/.test(ch));
        if (visible) return visible;
    }
    return 'W';
}

function hashSeed(input: string): number {
    let hash = 2166136261;
    for (let i = 0; i < input.length; i += 1) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
    }
    return hash;
}

export function resolveWorkerDeskIdentity(
    workerLabel: string,
    bindingDuty?: string | null,
    dark = false,
): WorkerDeskIdentity {
    const dutyLabel = extractDutyLabel(workerLabel, bindingDuty);
    const monogram = extractMonogram(dutyLabel, workerLabel);
    const matched = matchSemanticPalette(dutyLabel)
        ?? matchSemanticPalette(workerLabel)
        ?? FALLBACK_PALETTES[hashSeed(dutyLabel || workerLabel || 'worker') % FALLBACK_PALETTES.length];
    const tone = dark ? matched.dark : matched.light;
    return {
        dutyLabel,
        monogram,
        accent: tone.accent,
        accentSoft: tone.accentSoft,
        accentBorder: tone.accentBorder,
    };
}

export interface WorkerLiveVoiceInput {
    activity: WorkerTaskActivitySlice;
    isWorking: boolean;
    isStopped?: boolean;
    isArchived: boolean;
    boardState?: string | null;
    goalPreview?: string | null;
    /** Optional report summary / blocked reason to surface on Row 2 once reported. */
    reportSummary?: string | null;
    isZh: boolean;
}

function truncateLine(text: string, maxLen: number): string {
    if (text.length <= maxLen) return text;
    return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function extractCleanFirstLine(raw: string | null | undefined, maxLen = 76): string | null {
    if (!raw) return null;
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('```')) continue;
        const cleaned = trimmed
            .replace(/^#{1,6}\s+/, '')
            .replace(/^>\s+/, '')
            .replace(/^[-*+]\s+/, '')
            .replace(/^\d+\.\s+/, '')
            .replace(/[`*_~]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (cleaned) return truncateLine(cleaned, maxLen);
    }
    return null;
}

function formatRunningToolVoice(tool: WorkerToolSummaryItem, isZh: boolean): string {
    const detail = tool.detail ? truncateLine(tool.detail.trim(), 42) : '';
    if (EDIT_TOOL_RE.test(tool.name)) {
        if (isZh) return detail ? `正在修改 ${detail}…` : '正在修改文件…';
        return detail ? `Editing ${detail}…` : 'Editing files…';
    }
    if (READ_TOOL_RE.test(tool.name)) {
        if (isZh) return detail ? `正在查阅 ${detail}…` : '正在查阅文件…';
        return detail ? `Reading ${detail}…` : 'Reading files…';
    }
    if (COMMAND_TOOL_RE.test(tool.name)) {
        if (isZh) return detail ? `正在运行 ${detail}…` : '正在运行命令…';
        return detail ? `Running ${detail}…` : 'Running command…';
    }
    if (SEARCH_TOOL_RE.test(tool.name)) {
        if (isZh) return detail ? `正在检索 ${detail}…` : '正在检索代码…';
        return detail ? `Searching ${detail}…` : 'Searching codebase…';
    }
    if (isZh) return `正在调用 ${tool.name}${detail ? ` · ${detail}` : ''}…`;
    return `Running ${tool.name}${detail ? ` · ${detail}` : ''}…`;
}

function formatCompletedToolVerb(tool: WorkerToolSummaryItem, isZh: boolean): string {
    const detail = tool.detail ? truncateLine(tool.detail.trim(), 38) : '';
    if (EDIT_TOOL_RE.test(tool.name)) {
        if (isZh) return detail ? `修改 ${detail}` : '文件修改';
        return detail ? `editing ${detail}` : 'file edits';
    }
    if (READ_TOOL_RE.test(tool.name)) {
        if (isZh) return detail ? `查阅 ${detail}` : '文件查阅';
        return detail ? `reading ${detail}` : 'reading files';
    }
    if (COMMAND_TOOL_RE.test(tool.name)) {
        if (isZh) return detail ? `运行 ${detail}` : '命令运行';
        return detail ? `running ${detail}` : 'a command';
    }
    if (SEARCH_TOOL_RE.test(tool.name)) {
        if (isZh) return detail ? `检索 ${detail}` : '代码检索';
        return detail ? `searching ${detail}` : 'searching';
    }
    return `${tool.name}${detail ? ` · ${detail}` : ''}`;
}

function latestCleanReply(activity: WorkerTaskActivitySlice): string | null {
    for (let i = activity.replies.length - 1; i >= 0; i -= 1) {
        const line = extractCleanFirstLine(activity.replies[i]?.text, 76);
        if (line) return line;
    }
    return null;
}

export function formatWorkerLiveVoice({
    activity,
    isWorking,
    isStopped = false,
    isArchived,
    boardState,
    goalPreview,
    reportSummary,
    isZh,
}: WorkerLiveVoiceInput): string {
    if (isWorking) {
        for (let i = activity.tools.length - 1; i >= 0; i -= 1) {
            const tool = activity.tools[i];
            if (tool?.state === 'running') {
                return formatRunningToolVoice(tool, isZh);
            }
        }
        const reply = latestCleanReply(activity);
        if (reply) return reply;
        for (let i = activity.tools.length - 1; i >= 0; i -= 1) {
            const tool = activity.tools[i];
            if (tool?.state === 'completed') {
                const verb = formatCompletedToolVerb(tool, isZh);
                return isZh ? `刚完成 ${verb}，正在推进下一步…` : `Finished ${verb}, moving to the next step…`;
            }
        }
        return isZh ? '工位已就绪，正在理解任务并着手处理…' : 'At the desk — analyzing the task…';
    }

    const cleanReport = extractCleanFirstLine(reportSummary, 76);
    if (cleanReport) {
        if (boardState === 'rejected') {
            return isZh ? `需返工：${truncateLine(cleanReport, 71)}` : `Rework: ${truncateLine(cleanReport, 67)}`;
        }
        if (boardState === 'blocked') {
            return isZh ? `阻塞：${truncateLine(cleanReport, 72)}` : `Blocked: ${truncateLine(cleanReport, 66)}`;
        }
        if (boardState === 'failed') {
            return isZh ? `失败：${truncateLine(cleanReport, 72)}` : `Failed: ${truncateLine(cleanReport, 67)}`;
        }
        return cleanReport;
    }

    if (boardState === 'rejected') {
        return isZh ? '中枢退回，需要按意见调整' : 'Returned for adjustments';
    }
    if (boardState === 'blocked') {
        return isZh ? '执行遇到阻塞，等待处理' : 'Blocked — needs attention';
    }
    if (boardState === 'failed') {
        return isZh ? '任务执行失败，请查看详情' : 'Run failed — inspect details';
    }
    if (boardState === 'accepted') {
        if (isArchived) {
            return isZh ? '任务已完成并验收归档' : 'Completed, accepted, and archived';
        }
        return isZh ? '任务已完成并通过验收' : 'Completed and accepted';
    }
    if (boardState === 'done') {
        if (isArchived) {
            return isZh ? '任务已完成并归档' : 'Completed and archived';
        }
        return isZh ? '已完成交付，等待中枢验收' : 'Ready for Hub review';
    }
    if (isArchived) {
        return isZh ? '工位已归档' : 'Desk archived';
    }
    if (isStopped) {
        return isZh ? '已停止，未提交汇报' : 'Stopped before reporting';
    }

    return isZh ? '已接收任务，等待工位响应…' : 'Task dispatched — waiting for worker…';
}
