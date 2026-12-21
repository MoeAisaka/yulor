/**
 * Finds the agent's browser work in a transcript and folds each uninterrupted stretch of it into
 * one run, which the chat shows as a single preview card. Pure: no React, no requests.
 */
import type { Message, ToolCall, ToolCallMessage } from '@/sync/typesMessage';
import { shortToolBaseName, unwrapMcpToolCall } from '@/utils/lmc/orchestrationTools';

/** `yulor`: the session's own isolated browser, which can be watched and taken over. `chrome`: the person's Chrome. */
export type BrowserKind = 'yulor' | 'chrome';

const YULOR_TOOLS = new Set([
    'new_page', 'navigate_page', 'click', 'fill', 'fill_form', 'hover', 'drag', 'press_key', 'wait_for', 'take_screenshot', 'take_snapshot',
    'evaluate_script', 'handle_dialog', 'select_page', 'list_pages', 'resize_page', 'close_page',
]);
const CHROME_TOOLS = new Set(['browser_open', 'browser_eval', 'browser_cdp', 'browser_tabs', 'browser_cookies', 'browser_status', 'browser_close', 'browser_pin', 'browser_unpin']);
/** On the platform's own server, whichever of its names a CLI uses. */
const PLATFORM_TOOLS = new Set(['request_browser_handoff', 'browser_inspect_diagnostics']);
const PLATFORM_SERVERS = new Set(['lmc', 'happy', 'yulor']);

export interface BrowserToolCall {
    browser: BrowserKind;
    tool: string;
    input: Record<string, unknown>;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
    (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null);

/** The browser tool behind a call from Claude, Codex or Antigravity; null for everything else. */
export function resolveBrowserToolCall(name: string, input: unknown): BrowserToolCall | null {
    // Runs for every tool call of a transcript, so names that cannot match leave early.
    if (typeof name !== 'string' || !/browser|chrome|mcp/i.test(name)) return null;
    let { name: tool, serverName, input: args } = unwrapMcpToolCall(name, input);
    if (name === 'McpTool') {
        // Codex names the server and tool in the arguments.
        const call = asRecord(input);
        if (typeof call?.server !== 'string' || typeof call.tool !== 'string') return null;
        [serverName, tool, args] = [call.server, call.tool, asRecord(call.arguments)];
    }
    tool = shortToolBaseName(tool);
    const server = serverName?.toLowerCase().replace(/_/g, '-') ?? null;
    const found = (browser: BrowserKind): BrowserToolCall => ({ browser, tool, input: args ?? {} });
    if (PLATFORM_TOOLS.has(tool) && (server === null || PLATFORM_SERVERS.has(server))) return found('yulor');
    if (YULOR_TOOLS.has(tool) && server === 'yulor-browser') return found('yulor');
    if (CHROME_TOOLS.has(tool) && (server === null || server === 'chrome-bridge')) return found('chrome');
    return null;
}

/**
 * Whether this call belongs on a browser card. One that waits for permission does not: its buttons
 * have to stay on screen, so it is drawn as an ordinary step until someone answers.
 */
export function isBrowserRunMessage(message: Message): boolean {
    return message.kind === 'tool-call' && Boolean(message.tool)
        && message.tool.permission?.status !== 'pending'
        && resolveBrowserToolCall(message.tool.name, message.tool.input) !== null;
}

/** Host and port of a web address, and nothing else: paths and queries can carry tokens. */
export function cleanBrowserHost(url: unknown): string | null {
    if (typeof url !== 'string') return null;
    try {
        const { protocol, host } = new URL(url.trim());
        return (protocol === 'http:' || protocol === 'https:') && host ? host.replace(/^www\./, '') : null;
    } catch {
        return null;
    }
}

export type BrowserStepStatus = 'running' | 'completed' | 'error' | 'stopped';

function stepStatus(tool: ToolCall): BrowserStepStatus {
    if (tool.permission?.status === 'denied' || tool.permission?.status === 'canceled') return 'stopped';
    return tool.state === 'error' ? 'error' : tool.state === 'completed' ? 'completed' : 'running';
}

/** zh and en, each for a step under way and for one that is done. */
type StepWords = readonly [zhNow: string, zhDone: string, enNow: string, enDone: string];
const same = (zh: string, enNow: string, enDone: string): StepWords => [zh, zh, enNow, enDone];
const STEP_WORDS: Readonly<Record<string, StepWords>> = {
    click: same('点击页面元素', 'Clicking on the page', 'Clicked on the page'),
    fill: same('输入内容', 'Entering text', 'Entered text'),
    fill_form: same('填写表单', 'Filling in a form', 'Filled in a form'),
    hover: same('移动到页面元素', 'Pointing at an element', 'Pointed at an element'),
    drag: same('拖动页面元素', 'Dragging an element', 'Dragged an element'),
    press_key: same('按下按键', 'Pressing a key', 'Pressed a key'),
    wait_for: same('等待页面更新', 'Waiting for the page', 'Waited for the page'),
    take_screenshot: same('截取页面预览', 'Taking a screenshot', 'Took a screenshot'),
    take_snapshot: same('读取页面内容', 'Reading the page', 'Read the page'),
    evaluate_script: same('检查页面状态', 'Checking the page', 'Checked the page'),
    handle_dialog: same('处理页面弹窗', 'Answering a dialog', 'Answered a dialog'),
    select_page: same('切换标签页', 'Switching tabs', 'Switched tabs'),
    list_pages: same('查看标签页', 'Looking at the tabs', 'Looked at the tabs'),
    resize_page: same('调整页面尺寸', 'Resizing the page', 'Resized the page'),
    close_page: same('关闭标签页', 'Closing a tab', 'Closed a tab'),
    browser_eval: same('检查页面状态', 'Checking the page', 'Checked the page'),
    browser_cdp: same('操作页面', 'Working on the page', 'Worked on the page'),
    browser_tabs: same('查看标签页', 'Looking at the tabs', 'Looked at the tabs'),
    browser_cookies: same('读取登录状态', 'Reading the sign-in state', 'Read the sign-in state'),
    browser_status: same('检查浏览器连接', 'Checking the browser', 'Checked the browser'),
    browser_close: same('关闭标签页', 'Closing a tab', 'Closed a tab'),
    browser_pin: same('固定标签页', 'Pinning a tab', 'Pinned a tab'),
    browser_unpin: same('取消固定标签页', 'Unpinning a tab', 'Unpinned a tab'),
    request_browser_handoff: ['等待你接管浏览器', '你已处理浏览器操作', 'Waiting for you in the browser', 'You finished in the browser'],
    browser_inspect_diagnostics: same('检查页面诊断', 'Checking page diagnostics', 'Checked page diagnostics'),
};
const HISTORY_WORDS: Readonly<Record<string, StepWords>> = {
    back: same('返回上一页', 'Going back', 'Went back'),
    forward: same('前进到下一页', 'Going forward', 'Went forward'),
    reload: same('刷新页面', 'Reloading the page', 'Reloaded the page'),
};

/** What a step does, in words. Never what was typed, run or read. `unknown`: it never reported back. */
export function describeBrowserStep(call: BrowserToolCall, status: BrowserStepStatus | 'unknown', zh: boolean): string {
    const now = status !== 'completed';
    const { tool, input } = call;
    let text: string;
    if (tool === 'new_page' || tool === 'navigate_page' || tool === 'browser_open') {
        const history = typeof input.type === 'string' ? HISTORY_WORDS[input.type] : undefined;
        const host = cleanBrowserHost(input.url);
        const where = host ?? (zh ? '网页' : 'a page');
        const space = zh && host ? ' ' : '';
        text = history ? history[(zh ? 0 : 2) + (now ? 0 : 1)]
            : status === 'running' ? (zh ? `正在打开${space}${where}` : `Opening ${where}`)
                : status === 'completed' ? (zh ? `已打开${space}${where}` : `Opened ${where}`)
                    : (zh ? `打开${space}${where}` : `Opening ${where}`);
    } else {
        const words = STEP_WORDS[tool === 'browser_cdp' && input.method === 'Page.captureScreenshot' ? 'take_screenshot' : tool] ?? same('操作浏览器', 'Using the browser', 'Used the browser');
        text = words[(zh ? 0 : 2) + (now ? 0 : 1)];
    }
    if (status === 'error') return zh ? `${text}${/[\w)]$/.test(text) ? ' ' : ''}失败` : `${text} failed`;
    if (status === 'stopped') return zh ? `${text}（已停止）` : `${text} (stopped)`;
    if (status === 'unknown') return zh ? `${text}（未返回结果）` : `${text} (no result)`;
    return text;
}

/** First characters of each format in base64. The declared type alone is not trusted. */
const RASTER_SIGNATURES: Readonly<Record<string, string>> = { 'image/png': 'iVBORw0KGgo', 'image/jpeg': '/9j/', 'image/webp': 'UklGR' };
/** About 6 MB of picture; more would stall the page that draws it. */
const MAX_IMAGE_CHARS = 8_000_000;

/** A data URI for a PNG, JPEG or WebP picture; null for anything else, SVG and remote addresses included. */
export function safeRasterDataUri(data: unknown, mimeType: unknown): string | null {
    if (typeof data !== 'string' || typeof mimeType !== 'string') return null;
    const mime = mimeType.trim().toLowerCase().replace('image/jpg', 'image/jpeg');
    const signature = RASTER_SIGNATURES[mime];
    if (!signature || data.length > MAX_IMAGE_CHARS || !data.startsWith(signature) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return null;
    return `data:${mime};base64,${data}`;
}

function fromDataUri(value: unknown): string | null {
    if (typeof value !== 'string' || !value.startsWith('data:image/')) return null;
    const comma = value.indexOf(',');
    const [mime, ...rest] = value.slice(5, comma).split(';');
    return comma > 0 && rest.includes('base64') ? safeRasterDataUri(value.slice(comma + 1), mime) : null;
}

/** The last picture in a tool result, in the shapes MCP, Claude and Codex use. */
export function extractBrowserScreenshot(result: unknown): string | null {
    let found: string | null = null;
    const visit = (value: unknown, depth: number): void => {
        if (depth > 4 || value === null || value === undefined) return;
        if (typeof value === 'string') {
            const direct = fromDataUri(value);
            if (direct) { found = direct; return; }
            // Results are often passed on as JSON text.
            const text = value.trim();
            if (/^[[{]/.test(text) && text.length <= MAX_IMAGE_CHARS && /image|screenshot/i.test(text.slice(0, 4000))) {
                try { visit(JSON.parse(text), depth + 1); } catch { /* Ordinary text. */ }
            }
            return;
        }
        if (Array.isArray(value)) { for (const part of value) visit(part, depth + 1); return; }
        const part = asRecord(value);
        if (!part) return;
        const source = asRecord(part.source);
        const picture = safeRasterDataUri(part.data, part.mimeType ?? part.mime_type)
            ?? safeRasterDataUri(source?.data, source?.media_type)
            ?? fromDataUri(part.image_url) ?? fromDataUri(asRecord(part.image_url)?.url);
        if (picture) { found = picture; return; }
        for (const key of ['content', 'result', 'output', 'text'] as const) visit(part[key], depth + 1);
    };
    visit(result, 0);
    return found;
}

export interface BrowserRunStep {
    messageId: string;
    call: BrowserToolCall;
    status: BrowserStepStatus;
    createdAt: number;
}

export interface BrowserActivityRun {
    /** The oldest call. It stays the same while the run grows, so its card is never remounted. */
    anchorId: string;
    browser: BrowserKind;
    /** Oldest first. */
    steps: BrowserRunStep[];
    /** Where the browser was last sent. */
    host: string | null;
    screenshot: { uri: string; at: number } | null;
    /** In the turn that is still open, with nothing said or done after its newest browser call. */
    isLatest: boolean;
    /** Also in the open turn, though something else may have followed. */
    inCurrentTurn: boolean;
}

export interface BrowserRunIndex {
    byAnchorId: ReadonlyMap<string, BrowserActivityRun>;
    /** Calls drawn on another call's card. */
    absorbedMessageIds: ReadonlySet<string>;
}

export const EMPTY_BROWSER_RUN_INDEX: BrowserRunIndex = { byAnchorId: new Map(), absorbedMessageIds: new Set() };

const isThinking = (message: Message) => message.kind === 'agent-text' && (message.isThinking === true || message.text.trim().length === 0);

/** Pictures can be large and results do not change, so each is only searched once. */
const screenshots = new WeakMap<object, string | null>();
function screenshotOf(tool: ToolCall): string | null {
    if (tool.state !== 'completed' || tool.result === null || tool.result === undefined) return null;
    if (typeof tool.result !== 'object') return extractBrowserScreenshot(tool.result);
    if (!screenshots.has(tool.result)) screenshots.set(tool.result, extractBrowserScreenshot(tool.result));
    return screenshots.get(tool.result) ?? null;
}

/**
 * One run for all the browser calls of a user turn, however many other tools and notes are between them.
 *
 * @param messages newest first, as the transcript keeps them.
 * @param options.isInvisible messages that draw nothing; they do not count as something following a run.
 * @param options.ignoredIds messages already drawn elsewhere, such as worker mail; they end no turn.
 */
export function buildBrowserRunIndex(
    messages: readonly Message[],
    options: { isInvisible?: (message: Message) => boolean; ignoredIds?: ReadonlySet<string> } = {},
): BrowserRunIndex {
    if (!messages.some(isBrowserRunMessage)) return EMPTY_BROWSER_RUN_INDEX;
    const byAnchorId = new Map<string, BrowserActivityRun>();
    const absorbedMessageIds = new Set<string>();
    let members: ToolCallMessage[] = [];
    let inCurrentTurn = true;
    let somethingFollows = false;
    let isLatest = false;

    const flush = () => {
        if (members.length === 0) return;
        const oldestFirst = [...members].reverse();
        const steps = oldestFirst.map((message): BrowserRunStep => ({
            messageId: message.id,
            call: resolveBrowserToolCall(message.tool.name, message.tool.input)!,
            status: stepStatus(message.tool),
            createdAt: message.createdAt,
        }));
        let host: string | null = null;
        let screenshot: BrowserActivityRun['screenshot'] = null;
        oldestFirst.forEach((message, i) => {
            host = cleanBrowserHost(steps[i].call.input.url) ?? host;
            const uri = screenshotOf(message.tool);
            if (uri) screenshot = { uri, at: message.tool.completedAt ?? message.createdAt };
        });
        const [anchor, ...others] = oldestFirst;
        for (const message of others) absorbedMessageIds.add(message.id);
        byAnchorId.set(anchor.id, {
            anchorId: anchor.id,
            browser: steps.some((step) => step.call.browser === 'yulor') ? 'yulor' : 'chrome',
            steps, host, screenshot, inCurrentTurn, isLatest,
        });
        members = [];
    };

    for (const message of messages) {
        if (message.kind === 'tool-call' && isBrowserRunMessage(message)) {
            // Newest first, so the first member decides whether anything happened after the run.
            if (members.length === 0) isLatest = inCurrentTurn && !somethingFollows;
            members.push(message);
            continue;
        }
        if (options.ignoredIds?.has(message.id) || isThinking(message) || options.isInvisible?.(message)) continue;
        somethingFollows = true;
        if (message.kind !== 'user-text') continue;
        flush();
        inCurrentTurn = false;
    }
    flush();
    return { byAnchorId, absorbedMessageIds };
}
