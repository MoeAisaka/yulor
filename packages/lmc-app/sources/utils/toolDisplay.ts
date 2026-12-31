import { ToolCall } from '@/sync/typesMessage';
import { isChineseLanguage, t } from '@/text';
import { shortToolBaseName, unwrapMcpToolCall } from '@/utils/lmc/orchestrationTools';
import { commandInput, commandName } from '@/utils/lmc/toolPreview';
import { stringifyToolCommand } from './toolCommand';

const TERMINAL_TOOL_NAMES = new Set([
    'Bash',
    'CodexBash',
    'GeminiBash',
    'shell',
    'exec',
    'execute',
    'exec_command',
    'run_command',
    'run_terminal_command',
    'write_stdin',
]);

const EDIT_TOOL_NAMES = new Set([
    'Edit',
    'MultiEdit',
    'Write',
    'CodexPatch',
    'GeminiPatch',
    'edit',
    'edit_file',
    'write_file',
    'NotebookEdit',
    'apply_patch',
    'search_replace',
]);

const READ_TOOL_NAMES = new Set([
    'Read',
    'read',
    'NotebookRead',
    'LS',
    'read_file',
    'read_agent_history',
    'view_image',
    'get_provider_usage',
    'get_goal',
    'agent_info',
]);

const SEARCH_TOOL_NAMES = new Set([
    'Grep',
    'Glob',
    'grep',
    'search',
    'WebSearch',
    'list_dir',
    'list_agents',
    'list_projects',
    'list_workspaces',
    'list_workspace_sessions',
    'TaskList',
]);

const WEB_TOOL_NAMES = new Set([
    'WebFetch',
    'search_web',
]);

const TASK_TOOL_NAMES = new Set([
    'Task',
    'Agent',
    'TaskCreate',
    'TaskOutput',
    'TaskStop',
    'TaskUpdate',
    'ScheduleWakeup',
    'CronCreate',
    'CronDelete',
    'CronList',
    'ManageRoutines',
    'manage_routines',
    'Workflow',
    'archive_workspace',
    'create_goal',
    'create_workspace',
    'delegate_to_workspace',
    'followup_task',
    'interrupt_agent',
    'invoke_subagent',
    'manage_subagents',
    'manage_task',
    'schedule',
    'schedule_message',
    'send_message',
    'agent_me',
    'agent_send',
    'spawn_agent',
    'stop_workflow',
    'update_goal',
    'update_plan',
    'update_steps',
    'wait_agent',
    'wait_for_workflow',
    'workflow',
    'workflow_status',
]);

const INTERACTIVE_QUESTION_TOOL_NAMES = new Set([
    'ask_question',
    'AskUserQuestion',
    'request_user_input',
]);

export type ToolSummaryCategory = 'terminal' | 'edit' | 'read' | 'search' | 'web' | 'task' | 'other';

/** Formats `mcp__linear__create_issue` as `MCP: Linear Create Issue`. */
export function formatMCPTitle(toolName: string): string {
    const parts = toolName.replace(/^mcp__/, '').split('__');
    const formattedParts = parts.map(formatSnakeCaseTitle);
    return `MCP: ${formattedParts.join(' ')}`;
}

export function isTerminalToolName(name: string): boolean {
    return TERMINAL_TOOL_NAMES.has(name);
}

/**
 * Patches and attachments identify their own files. A generic tool header
 * repeats that information and wraps the attachment in a second card.
 */
const SELF_HEADING_TOOL_NAMES = new Set(['CodexPatch', 'GeminiPatch', 'file']);

export function shouldRenderToolCardHeader(toolName: string, _platformOS: string): boolean {
    return !SELF_HEADING_TOOL_NAMES.has(toolName);
}

/**
 * Compact mode is deliberately name-agnostic so newly introduced provider
 * tools do not fall back to a half-screen raw JSON card. User attachments and
 * controls that require inline context stay expanded.
 */
export function shouldUseCompactToolRow(
    tool: Pick<ToolCall, 'name' | 'permission'>,
    compactMode: boolean,
): boolean {
    if (!compactMode || tool.name === 'file' || isInteractiveQuestionToolName(tool.name)) {
        return false;
    }

    const isPlanProposal = tool.name === 'ExitPlanMode' || tool.name === 'exit_plan_mode';
    if (isPlanProposal && tool.permission?.status === 'pending') {
        return false;
    }

    return true;
}

export function isInteractiveQuestionToolName(name: string): boolean {
    return INTERACTIVE_QUESTION_TOOL_NAMES.has(name);
}

export function getToolSummaryCategory(toolName: string): ToolSummaryCategory {
    if (TERMINAL_TOOL_NAMES.has(toolName)) {
        return 'terminal';
    }
    if (EDIT_TOOL_NAMES.has(toolName)) {
        return 'edit';
    }
    if (READ_TOOL_NAMES.has(toolName)) {
        return 'read';
    }
    if (SEARCH_TOOL_NAMES.has(toolName)) {
        return 'search';
    }
    if (WEB_TOOL_NAMES.has(toolName)) {
        return 'web';
    }
    if (TASK_TOOL_NAMES.has(toolName)) {
        return 'task';
    }
    return 'other';
}

export function getToolSummaryDetail(tool: Pick<ToolCall, 'name' | 'input' | 'description'>): string | null {
    const terminalCommand = getTerminalToolCommand(tool);
    if (terminalCommand) {
        return terminalCommand;
    }

    const filePath = tool.input?.file_path ?? tool.input?.target_file;
    if (typeof filePath === 'string' && filePath.trim().length > 0) {
        return filePath.trim();
    }

    const patchFiles = getPatchFiles(tool.input);
    if (patchFiles.length > 0) {
        if (patchFiles.length === 1) {
            return patchFiles[0];
        }
        return `${patchFiles[0]} +${patchFiles.length - 1}`;
    }

    const path = tool.input?.path ?? tool.input?.target_directory;
    if (typeof path === 'string' && path.trim().length > 0) {
        return path.trim();
    }

    const pattern = tool.input?.pattern;
    if (typeof pattern === 'string' && pattern.trim().length > 0) {
        return pattern.trim();
    }

    const url = tool.input?.url;
    if (typeof url === 'string' && url.trim().length > 0) {
        return url.trim();
    }

    return tool.description?.trim() || null;
}

/**
 * A concise, human-readable label for a tool activity row. Prefer a
 * provider-supplied description when it adds information beyond the raw
 * command/path, then fall back to a localized action and its detail.
 */
export function getToolActivityLabel(tool: Pick<ToolCall, 'name' | 'input' | 'description'>): string {
    const summaryDetail = getToolSummaryDetail(tool);
    const detail = isGenericToolDescription(tool.name, summaryDetail) ? null : summaryDetail;
    const providerDescription = getProviderActivityDescription(tool, detail);
    if (providerDescription) {
        return providerDescription;
    }

    const action = getToolActivityAction(getToolSummaryCategory(tool.name), tool.name, tool.input);
    if (!detail || normalizeActivityText(detail) === normalizeActivityText(action)) {
        return action;
    }
    return `${action}: ${detail}`;
}

function isZhLocale(): boolean {
    return typeof isChineseLanguage === 'function' ? isChineseLanguage() : false;
}

const unwrapEncodedScalar = (value: unknown): unknown => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        try { return JSON.parse(trimmed); } catch { return value; }
    }
    return value;
};

const shortText = (value: unknown, max = 40): string => {
    const raw = unwrapEncodedScalar(value);
    const line = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
    const letters = Array.from(line);
    return letters.length > max ? `${letters.slice(0, max - 1).join('').trimEnd()}…` : line;
};

function shortDuration(value: unknown, isZh: boolean): string {
    const raw = unwrapEncodedScalar(value);
    const seconds = Math.round(Number(raw));
    if (raw == null || raw === '' || !Number.isFinite(seconds) || seconds <= 0) return '';
    const [day, hour, minute, second] = isZh ? ['天', '小时', '分钟', '秒'] : ['d', 'h', 'm', 's'];
    const parts: Array<[number, string]> = [
        [Math.floor(seconds / 86_400), day], [Math.floor(seconds / 3600) % 24, hour], [Math.floor(seconds / 60) % 60, minute], [seconds % 60, second],
    ];
    return parts.filter(([amount]) => amount > 0).slice(0, 2).map(([amount, unit]) => `${amount}${unit}`).join(' ');
}

const SCHEDULE_TOOLS = new Set(['schedule', 'ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'manage_task']);

/** Waiting and waking in plain words. The prompt a timer carries stays out of the title. */
function getScheduleToolLabel(base: string, input: unknown, isZh: boolean): string | null {
    const args = input && typeof input === 'object' ? input as Record<string, unknown> : {};
    const say = (zh: string, en: string, detail = '') => (detail ? `${isZh ? zh : en} · ${detail}` : isZh ? zh : en);
    const action = shortText(args.Action ?? args.action, 32).toLowerCase();
    const stopVal = unwrapEncodedScalar(args.stop);
    const isStop = stopVal === true || (typeof stopVal === 'string' && stopVal.trim().toLowerCase() === 'true');
    switch (base) {
        case 'schedule':
        case 'ScheduleWakeup': {
            if (isStop) return say('结束循环唤醒', 'Stop waking up');
            const cron = shortText(args.CronExpression ?? args.cronExpression ?? args.cron);
            if (cron) return say('设置循环唤醒', 'Wake up on a schedule', cron);
            const wait = shortDuration(args.DurationSeconds ?? args.durationSeconds ?? args.delaySeconds, isZh);
            return wait ? say('休眠等待', 'Sleep', wait) : say('设置定时唤醒', 'Set a wakeup');
        }
        case 'CronCreate': return say('创建定时任务', 'Create scheduled task', shortText(args.cron ?? args.CronExpression ?? args.cronExpression));
        case 'CronDelete': return say('删除定时任务', 'Delete scheduled task');
        case 'CronList': return say('查看定时任务', 'List scheduled tasks');
        case 'manage_task':
            if (action === 'kill' || action === 'cancel') return say('停止后台任务', 'Stop background task');
            if (action === 'list') return say('查看后台任务', 'List background tasks');
            if (action === 'status') return say('查看后台任务进度', 'Check background task');
            return say('管理后台任务', 'Manage background task');
        case 'manage_routines':
        case 'ManageRoutines': {
            const title = shortText(args.title);
            switch (action) {
                case 'list': return say('查看定时巡检', 'List routines');
                case 'delete': return say('删除定时巡检', 'Delete routine', title);
                case 'run_now': return say('立即运行巡检', 'Run routine now', title);
                case 'toggle': return args.enabled === false ? say('停用定时巡检', 'Turn off routine', title)
                    : args.enabled === true ? say('启用定时巡检', 'Turn on routine', title) : say('切换定时巡检', 'Toggle routine', title);
                case 'upsert':
                    if (args.last_summary && !args.prompt && !title) return say('记录巡检结果', 'Record routine result');
                    return args.id ? say('更新定时巡检', 'Update routine', title) : say('创建定时巡检', 'Create routine', title);
                default: return say('管理定时巡检', 'Manage routines', title);
            }
        }
        default: return null;
    }
}

function getKnownShortToolLabel(toolName: string, input?: unknown): string | null {
    const base = shortToolBaseName(toolName);
    const isZh = isZhLocale();
    if (base === 'update_steps') {
        return isZh ? '更新任务进度' : 'Update steps';
    }
    if (base === 'spawn_worker') {
        const rawDuty = input && typeof input === 'object' && typeof (input as Record<string, unknown>).duty === 'string'
            ? ((input as Record<string, unknown>).duty as string).replace(/^[【\[\(（]+|[】\]\)）]+$/g, '').trim()
            : '';
        if (isZh) return rawDuty ? `准备工位 · ${rawDuty}` : '准备工位';
        return rawDuty ? `Prepare worker · ${rawDuty}` : 'Prepare worker';
    }
    if (base === 'await_report') {
        return isZh ? '等待节点回报' : 'Await worker report';
    }
    if (base === 'review_report') {
        return isZh ? '验收节点汇报' : 'Review worker report';
    }
    if (base === 'team_liaison') {
        const args = input && typeof input === 'object' ? input as Record<string, unknown> : {};
        const action = shortText(args.action, 32).toLowerCase();
        const subject = shortText(args.subject, 28);
        const say = (zh: string, en: string, detail = '') => (detail ? `${isZh ? zh : en} · ${detail}` : isZh ? zh : en);
        switch (action) {
            case 'ask': return say('同事互联 · 询问', 'Colleague liaison · Ask', subject);
            case 'coordinate': return say('同事互联 · 协同', 'Colleague liaison · Coordinate', subject);
            case 'reply': return say('同事互联 · 回复', 'Colleague liaison · Reply');
            case 'escalate_to_owner': return say('同事互联 · 转交本人确认', 'Colleague liaison · Ask owner');
            case 'directory': return say('查看同事开放目录', 'Browse colleague directory');
            case 'status': return say('查询互联进度', 'Check liaison status');
            case 'inbox': return say('查看互联记录', 'Check liaison inbox');
            case 'prefs': return say('查看互联偏好', 'Check liaison preferences');
            default: return say('同事互联', 'Colleague liaison');
        }
    }
    // `schedule` and the like are the engine's own only by their bare name; some other server's tool may be called that too.
    if (SCHEDULE_TOOLS.has(base) && base !== toolName) return null;
    return getScheduleToolLabel(base, input, isZh);
}

function formatParsedCommands(parsedCmd: unknown): string | null {
    if (!Array.isArray(parsedCmd) || parsedCmd.length === 0) return null;
    const cmds = parsedCmd
        .map((item) => (typeof item?.cmd === 'string' ? item.cmd.trim() : ''))
        .filter((cmd) => cmd.length > 0);
    return cmds.length > 0 ? cmds.join('; ') : null;
}

/** Whether a call runs a command. Its description may repeat the arguments in words, so collapsed rows never quote it. */
export function isCommandTool(tool: Pick<ToolCall, 'name' | 'input'>): boolean {
    const { name, input } = unwrapMcpToolCall(tool.name, tool.input);
    return isTerminalToolName(tool.name)
        || isTerminalToolName(shortToolBaseName(name))
        || commandInput(input) != null
        || formatParsedCommands(input?.parsed_cmd) != null;
}

function getCommand(tool: Pick<ToolCall, 'name' | 'input'>): string | null {
    const direct = getTerminalToolCommand(tool);
    if (direct) return direct;
    const unwrapped = unwrapMcpToolCall(tool.name, tool.input).input;
    return stringifyToolCommand(commandInput(unwrapped)) ?? formatParsedCommands(unwrapped?.parsed_cmd);
}

/**
 * The label of a collapsed row. A command may carry a password or a key, so only its program is named and the
 * details hold the rest. While the user is asked to allow it, the command itself is what they have to see.
 */
export function getCollapsedToolLabel(tool: Pick<ToolCall, 'name' | 'input' | 'description' | 'permission'>): string {
    if (!isCommandTool(tool)) return getToolActivityLabel(tool);
    const action = getToolActivityAction(getToolSummaryCategory(tool.name), tool.name, tool.input);
    const command = getCommand(tool);
    if (tool.permission?.status === 'pending') {
        if (command) return `${action}: ${command}`;
        const unwrappedBase = shortToolBaseName(unwrapMcpToolCall(tool.name, tool.input).name);
        return unwrappedBase === 'write_stdin' ? getToolActivityLabel(tool) : action;
    }
    const program = commandName(command);
    return program ? `${action} · ${program}` : action;
}

/** Timeline titles deliberately exclude raw arguments, paths and output. */
export function getTimelineToolLabel(tool: Pick<ToolCall, 'name' | 'input' | 'description'>): string {
    if (tool.name === 'call_mcp_tool') {
        const unwrapped = unwrapMcpToolCall(tool.name, tool.input);
        if (unwrapped.wrapped && unwrapped.name) {
            const knownMcpLabel = getKnownShortToolLabel(unwrapped.name, unwrapped.input);
            if (knownMcpLabel) {
                return knownMcpLabel;
            }
            return unwrapped.serverName
                ? `MCP: ${unwrapped.serverName} · ${unwrapped.name}`
                : `MCP: ${unwrapped.name}`;
        }
    }
    const directKnownLabel = getKnownShortToolLabel(tool.name, tool.input);
    if (directKnownLabel) {
        return directKnownLabel;
    }
    const category = getToolSummaryCategory(tool.name);
    const runsCommand = isCommandTool(tool);
    const detail = getToolSummaryDetail({ ...tool, description: null });
    for (const description of runsCommand ? [] : [tool.input?.description, tool.description]) {
        if (typeof description !== 'string') continue;
        const label = getProviderActivityDescription({ ...tool, description }, detail);
        // Only short prose supplied by the provider is a trustworthy purpose.
        if (label && label.length <= 64 && !/[\n\r`/\\;|<>{}=]/u.test(label)
            && !/^(?:ran|running|executed?|执行了?)\s*\d*\s*(?:commands?|个?命令)[:：]/iu.test(label)
            && !label.includes(' --')) return label;
    }
    let target: string | null = null;
    if (runsCommand) {
        target = commandName(getCommand(tool)) || null;
    } else if (category === 'read' || category === 'edit') {
        const path = tool.input?.file_path ?? tool.input?.target_file ?? tool.input?.path ?? getPatchFiles(tool.input)[0];
        if (typeof path === 'string') target = path.trim().split(/[\\/]/u).filter(Boolean).pop() ?? null;
    } else if (category === 'web') {
        try { target = new URL(tool.input?.url).hostname; } catch { /* No reliable host. */ }
    }
    const action = category === 'other' || category === 'task'
        ? getToolActivityAction(category, tool.name, tool.input)
        : t(`toolGroup.timeline.${category}Action`);
    return target ? `${action} · ${target}` : action;
}

export function getTerminalToolCommand(tool: Pick<ToolCall, 'name' | 'input'>): string | null {
    if (!isTerminalToolName(tool.name)) {
        return null;
    }

    // Prefer the full original command so chained commands are never truncated to the first parsed segment.
    const directCommand = stringifyToolCommand(commandInput(tool.input));
    if (directCommand) {
        return directCommand;
    }

    const parsedCommand = formatParsedCommands(tool.input?.parsed_cmd);
    if (parsedCommand) {
        return parsedCommand;
    }

    const title = tool.input?.toolCall?.title;
    if (typeof title === 'string') {
        const bracketIdx = title.indexOf(' [');
        const command = bracketIdx > 0 ? title.substring(0, bracketIdx) : title;
        const trimmed = command.trim();
        if (trimmed.length > 0) {
            return trimmed;
        }
    }

    return null;
}

function getProviderActivityDescription(
    tool: Pick<ToolCall, 'name' | 'description'>,
    detail: string | null,
): string | null {
    const description = tool.description?.trim();
    if (!description || normalizeActivityText(description) === normalizeActivityText(detail ?? '')) {
        return null;
    }

    const normalizedDescription = normalizeActivityText(description);
    const genericDescriptions = new Set([
        normalizeActivityText(tool.name),
        normalizeActivityText(`Running ${tool.name}`),
        normalizeActivityText(`Running ${formatToolName(tool.name)}`),
        'terminal',
        'bash',
        'run command',
        'running command',
        'search',
        'web search',
        'read',
        'read file',
        'edit',
        'edit file',
        'write',
        'write file',
        'fetch url',
        'task',
    ]);
    if (genericDescriptions.has(normalizedDescription)) {
        return null;
    }

    return description;
}

function getToolActivityAction(category: ToolSummaryCategory, toolName: string, input?: unknown): string {
    const knownLabel = getKnownShortToolLabel(toolName, input);
    if (knownLabel) return knownLabel;
    switch (category) {
        case 'terminal':
            return t('toolGroup.ranCommands', { count: 1 });
        case 'edit':
            return t('toolGroup.editedFiles', { count: 1 });
        case 'read':
            return t('toolGroup.readFiles', { count: 1 });
        case 'search':
            return t('toolGroup.searched', { count: 1 });
        case 'web':
            return t('toolGroup.fetchedUrls', { count: 1 });
        case 'task':
            return toolName === 'Task' || toolName === 'Agent'
                ? t('toolGroup.ranTasks', { count: 1 })
                : formatToolName(toolName);
        default: {
            return toolName.startsWith('mcp__')
                ? formatMCPTitle(toolName)
                : formatToolName(toolName);
        }
    }
}

function normalizeActivityText(value: string): string {
    return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function isGenericToolDescription(toolName: string, value: string | null): boolean {
    if (!value) {
        return false;
    }
    const normalized = normalizeActivityText(value);
    return normalized === normalizeActivityText(toolName)
        || normalized === normalizeActivityText(`Running ${toolName}`)
        || normalized === normalizeActivityText(formatToolName(toolName))
        || normalized === normalizeActivityText(`Running ${formatToolName(toolName)}`);
}

function formatSnakeCaseTitle(value: string): string {
    return value
        .split('_')
        .filter(Boolean)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join(' ');
}

function formatToolName(value: string): string {
    return value
        .replaceAll(/[_-]+/gu, ' ')
        .replaceAll(/([a-z])([A-Z])/gu, '$1 $2')
        .trim()
        .split(/\s+/u)
        .filter(Boolean)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
}

function getPatchFiles(input: any): string[] {
    if (input?.changes && typeof input.changes === 'object' && !Array.isArray(input.changes)) {
        return Object.keys(input.changes);
    }
    if (input?.fileChanges && typeof input.fileChanges === 'object' && !Array.isArray(input.fileChanges)) {
        return Object.keys(input.fileChanges);
    }
    if (Array.isArray(input?.changes)) {
        return input.changes
            .map((change: unknown) => {
                if (!change || typeof change !== 'object' || Array.isArray(change)) {
                    return null;
                }
                const path = (change as { path?: unknown }).path;
                return typeof path === 'string' && path.trim().length > 0 ? path.trim() : null;
            })
            .filter((path: string | null): path is string => path !== null);
    }
    if (Array.isArray(input?.fileChanges)) {
        return input.fileChanges
            .map((change: unknown) => {
                if (!change || typeof change !== 'object' || Array.isArray(change)) {
                    return null;
                }
                const path = (change as { path?: unknown }).path;
                return typeof path === 'string' && path.trim().length > 0 ? path.trim() : null;
            })
            .filter((path: string | null): path is string => path !== null);
    }
    return [];
}
