import { apiSocket } from './apiSocket';
import { sync } from './sync';

export interface InteractiveActionSubmission {
    panelId: string;
    action: string;
    label?: string;
    payload: unknown;
}

export interface PlanAnnotationInput {
    id: string;
    targetId: string;
    targetTitle?: string;
    comment: string;
    createdAt: number;
}

export interface WorktreeStatusSnapshot {
    isGitRepo: boolean;
    isWorktree: boolean;
    repoRoot?: string;
    worktreePath?: string;
    branch?: string;
    mainBranch?: string;
    headSha?: string;
    dirtyCount?: number;
    ahead?: number;
    behind?: number;
}

export interface WorkspaceCheckpointSummary {
    id: string;
    label: string;
    reason?: string;
    mode: 'git' | 'fs';
    createdAt: number;
    rootPath: string;
    headSha?: string;
    branch?: string;
    fileCount: number;
    changedSummary: string[];
    autoBackup?: boolean;
}

/**
 * Extracts a standalone single-hunk unified patch (preserving file headers `diff --git` / `---` / `+++`)
 * for passing to `git apply -R --unidiff-zero`. Returns null when the hunk index is out of range.
 */
export function extractSingleHunkPatch(fullPatch: string, hunkIndex: number): string | null {
    if (!fullPatch || hunkIndex < 0) return null;
    const normalized = fullPatch.replace(/\r\n/g, '\n');
    const lines = normalized.split('\n');
    const hunkStarts: number[] = [];
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith('@@ ')) {
            hunkStarts.push(i);
        }
    }
    if (hunkIndex >= hunkStarts.length) return null;
    const headerLines = lines.slice(0, hunkStarts[0]);
    const start = hunkStarts[hunkIndex];
    const end = hunkIndex + 1 < hunkStarts.length ? hunkStarts[hunkIndex + 1] : lines.length;
    const bodyLines = lines.slice(start, end);
    // Drop trailing empty split element when patch ended with newline
    while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === '') {
        bodyLines.pop();
    }
    if (headerLines.length === 0 || bodyLines.length === 0) return null;
    return `${[...headerLines, ...bodyLines].join('\n')}\n`;
}

export function formatInteractiveActionMessage(input: InteractiveActionSubmission): string {
    const header = `[ui-action panel=${input.panelId} action=${input.action}${input.label ? ` label="${input.label}"` : ''}]`;
    if (input.payload === null || input.payload === undefined) return header;
    let body: string;
    try {
        body = JSON.stringify(input.payload, null, 2);
    } catch {
        body = String(input.payload);
    }
    return `${header}\n\`\`\`json\n${body}\n\`\`\``;
}

export function formatPlanReviewMessage(input: {
    planId: string;
    version: number;
    decision: 'approved' | 'changes_requested';
    note?: string;
    annotations: PlanAnnotationInput[];
}): string {
    const lines: string[] = [
        `[plan-review id=${input.planId} v${input.version} decision=${input.decision}]`,
        input.decision === 'approved'
            ? '已批准该方案，请按计划开始执行。'
            : '请先根据以下逐段批注修订方案后再执行：',
    ];
    if (input.note?.trim()) {
        lines.push(`总体说明：${input.note.trim()}`);
    }
    if (input.annotations.length > 0) {
        lines.push('批注清单：');
        for (const a of input.annotations) {
            const target = a.targetTitle ? `${a.targetId} (${a.targetTitle})` : a.targetId;
            lines.push(`- [${target}] ${a.comment.trim()}`);
        }
    }
    return lines.join('\n');
}

export async function fetchInteractivePanelHtml(sessionId: string, panelId?: string): Promise<string | null> {
    try {
        const res = await apiSocket.sessionRPC<
            { ok?: boolean; panel?: { html?: string } },
            { id?: string }
        >(sessionId, 'interactive-panel-get', panelId ? { id: panelId } : {});
        if (res?.ok && typeof res.panel?.html === 'string') return res.panel.html;
    } catch {}
    return null;
}

/**
 * Deliver a user-confirmed action from an interactive `lmc-ui` panel back to the agent:
 * - If the agent is actively blocked in `await_ui_action`, resolves it directly via E2E sessionRPC;
 * - Otherwise sends a structured follow-up turn message so an idle agent wakes up and acts on it.
 */
export async function submitInteractiveAction(
    sessionId: string,
    input: InteractiveActionSubmission,
): Promise<{ delivered: boolean; channel: 'rpc-awaited' | 'message' }> {
    let awaited = false;
    try {
        const rpc = await apiSocket.sessionRPC<
            { ok?: boolean; awaited?: boolean; error?: string },
            InteractiveActionSubmission
        >(sessionId, 'ui-action-submit', input);
        if (rpc?.ok && rpc.awaited) {
            awaited = true;
        }
    } catch {
        // Older runner or temporarily disconnected RPC: fall back to structured message
    }
    if (awaited) return { delivered: true, channel: 'rpc-awaited' };
    const text = formatInteractiveActionMessage(input);
    const display = input.label
        ? `已提交交互面板操作：${input.label}`
        : `已提交交互面板操作：${input.action}`;
    await sync.sendMessage(sessionId, text, { displayText: display });
    return { delivered: true, channel: 'message' };
}

/**
 * Deliver a structured plan approval or batch inline annotations back to the agent.
 */
export async function submitPlanReview(
    sessionId: string,
    input: {
        planId: string;
        version: number;
        decision: 'approved' | 'changes_requested';
        note?: string;
        annotations: PlanAnnotationInput[];
    },
): Promise<{ delivered: boolean; channel: 'rpc-awaited' | 'message' }> {
    let awaited = false;
    try {
        const rpc = await apiSocket.sessionRPC<
            { ok?: boolean; awaited?: boolean; error?: string },
            typeof input
        >(sessionId, 'plan-submit-review', input);
        if (rpc?.ok && rpc.awaited) {
            awaited = true;
        }
    } catch {}
    if (awaited) return { delivered: true, channel: 'rpc-awaited' };
    const text = formatPlanReviewMessage(input);
    const display = input.decision === 'approved'
        ? `已批准方案 v${input.version}${input.annotations.length ? `（附 ${input.annotations.length} 条批注）` : ''}`
        : `已提交方案 v${input.version} 修订意见（${input.annotations.length} 条批注）`;
    await sync.sendMessage(sessionId, text, { displayText: display });
    return { delivered: true, channel: 'message' };
}

const WORKTREE_STATUS_CACHE_TTL_MS = 15_000;
const worktreeStatusInFlight = new Map<string, Promise<WorktreeStatusSnapshot | null>>();
const worktreeStatusCache = new Map<string, { value: WorktreeStatusSnapshot | null; expiresAt: number }>();
const worktreeStatusGen = new Map<string, number>();
let worktreeStatusGlobalGen = 0;

export function invalidateWorktreeStatusCache(sessionId?: string): void {
    if (sessionId) {
        worktreeStatusGen.set(sessionId, (worktreeStatusGen.get(sessionId) ?? 0) + 1);
        worktreeStatusCache.delete(sessionId);
        worktreeStatusInFlight.delete(sessionId);
    } else {
        worktreeStatusGlobalGen += 1;
        worktreeStatusGen.clear();
        worktreeStatusCache.clear();
        worktreeStatusInFlight.clear();
    }
}

export async function fetchWorktreeStatus(
    sessionId: string,
    opts?: { force?: boolean },
): Promise<WorktreeStatusSnapshot | null> {
    const now = Date.now();
    if (!opts?.force) {
        const cached = worktreeStatusCache.get(sessionId);
        if (cached && now < cached.expiresAt) {
            return cached.value;
        }
        const pending = worktreeStatusInFlight.get(sessionId);
        if (pending) {
            return pending;
        }
    } else {
        worktreeStatusGen.set(sessionId, (worktreeStatusGen.get(sessionId) ?? 0) + 1);
        worktreeStatusCache.delete(sessionId);
    }

    const startGlobalGen = worktreeStatusGlobalGen;
    const startSessionGen = worktreeStatusGen.get(sessionId) ?? 0;

    let req!: Promise<WorktreeStatusSnapshot | null>;
    req = (async (): Promise<WorktreeStatusSnapshot | null> => {
        try {
            const res = await apiSocket.sessionRPC<WorktreeStatusSnapshot, Record<string, never>>(
                sessionId,
                'worktree-status',
                {},
            );
            const normalized = res && typeof res.isGitRepo === 'boolean' ? res : null;
            if (
                normalized !== null
                && worktreeStatusGlobalGen === startGlobalGen
                && (worktreeStatusGen.get(sessionId) ?? 0) === startSessionGen
            ) {
                if (worktreeStatusCache.size >= 128) {
                    const oldestKey = worktreeStatusCache.keys().next().value;
                    if (oldestKey !== undefined) worktreeStatusCache.delete(oldestKey);
                }
                worktreeStatusCache.set(sessionId, {
                    value: normalized,
                    expiresAt: Date.now() + WORKTREE_STATUS_CACHE_TTL_MS,
                });
            }
            return normalized;
        } catch {
            return null;
        } finally {
            if (worktreeStatusInFlight.get(sessionId) === req) {
                worktreeStatusInFlight.delete(sessionId);
            }
        }
    })();

    worktreeStatusInFlight.set(sessionId, req);
    return req;
}

export async function mergeSessionWorktree(
    sessionId: string,
    strategy: 'merge' | 'ff-only' | 'squash' = 'merge',
): Promise<{ ok: boolean; error?: string; result?: any }> {
    try {
        const res = await apiSocket.sessionRPC<
            { ok: boolean; error?: string; result?: any },
            { strategy: 'merge' | 'ff-only' | 'squash' }
        >(sessionId, 'worktree-merge', { strategy });
        invalidateWorktreeStatusCache(sessionId);
        return res;
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function cleanupSessionWorktree(
    sessionId: string,
    opts: { delete_branch?: boolean; force?: boolean } = {},
): Promise<{ ok: boolean; error?: string; result?: any }> {
    try {
        const res = await apiSocket.sessionRPC<
            { ok: boolean; error?: string; result?: any },
            { delete_branch?: boolean; force?: boolean }
        >(sessionId, 'worktree-cleanup', opts);
        invalidateWorktreeStatusCache(sessionId);
        return res;
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function listSessionCheckpoints(
    sessionId: string,
    limit = 30,
): Promise<{ ok: boolean; checkpoints: WorkspaceCheckpointSummary[]; error?: string }> {
    try {
        const res = await apiSocket.sessionRPC<
            { ok?: boolean; checkpoints?: WorkspaceCheckpointSummary[]; error?: string },
            { limit: number }
        >(sessionId, 'checkpoint-list', { limit });
        return {
            ok: Boolean(res?.ok),
            checkpoints: Array.isArray(res?.checkpoints) ? res.checkpoints : [],
            error: res?.error,
        };
    } catch (error) {
        return { ok: false, checkpoints: [], error: error instanceof Error ? error.message : String(error) };
    }
}

export async function createSessionCheckpoint(
    sessionId: string,
    label?: string,
    reason?: string,
): Promise<{ ok: boolean; checkpoint?: WorkspaceCheckpointSummary; error?: string }> {
    try {
        return await apiSocket.sessionRPC<
            { ok: boolean; checkpoint?: WorkspaceCheckpointSummary; error?: string },
            { label?: string; reason?: string }
        >(sessionId, 'checkpoint-create', {
            ...(label?.trim() ? { label: label.trim() } : {}),
            ...(reason?.trim() ? { reason: reason.trim() } : {}),
        });
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function diffSessionCheckpoint(
    sessionId: string,
    id: string,
    maxChars = 24_000,
): Promise<{ ok: boolean; stat?: string; diff?: string; truncated?: boolean; error?: string }> {
    try {
        return await apiSocket.sessionRPC<
            { ok: boolean; stat?: string; diff?: string; truncated?: boolean; error?: string },
            { id: string; maxChars: number }
        >(sessionId, 'checkpoint-diff', { id, maxChars });
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function restoreSessionCheckpoint(
    sessionId: string,
    id: string,
    backupCurrent = true,
): Promise<{
    ok: boolean;
    restoredFiles?: number;
    removedFiles?: number;
    backupCheckpoint?: WorkspaceCheckpointSummary;
    error?: string;
}> {
    try {
        return await apiSocket.sessionRPC<
            {
                ok: boolean;
                restoredFiles?: number;
                removedFiles?: number;
                backupCheckpoint?: WorkspaceCheckpointSummary;
                error?: string;
            },
            { id: string; backupCurrent: boolean }
        >(sessionId, 'checkpoint-restore', { id, backupCurrent });
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function revertSessionGitFile(
    sessionId: string,
    path: string,
): Promise<{ ok: boolean; path?: string; action?: 'restored' | 'deleted_untracked'; error?: string }> {
    try {
        return await apiSocket.sessionRPC<
            { ok: boolean; path?: string; action?: 'restored' | 'deleted_untracked'; error?: string },
            { path: string }
        >(sessionId, 'git-revert-file', { path });
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function revertSessionGitHunk(
    sessionId: string,
    path: string,
    patch: string,
): Promise<{ ok: boolean; path?: string; error?: string }> {
    try {
        return await apiSocket.sessionRPC<
            { ok: boolean; path?: string; error?: string },
            { path: string; patch: string }
        >(sessionId, 'git-revert-hunk', { path, patch });
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export interface GitActionBaseResult {
    ok: boolean;
    error?: string;
}

export interface GitCommitDraftResult extends GitActionBaseResult {
    branch?: string;
    isProtectedBranch?: boolean;
    stagedFiles?: string[];
    stagedSummary?: string;
    suggestedMessage?: string;
    truncated?: boolean;
}

export interface GitCommitResult extends GitActionBaseResult {
    commitSha?: string;
    branch?: string;
    summary?: string;
}

export interface GitPushResult extends GitActionBaseResult {
    remote?: string;
    branch?: string;
    output?: string;
    requiresProtectedConfirm?: boolean;
    nonFastForward?: boolean;
}

export interface GitPrPreviewResult extends GitActionBaseResult {
    provider?: 'github' | 'gitlab' | 'generic';
    branch?: string;
    baseBranch?: string;
    remoteUrl?: string;
    canCreateViaGh?: boolean;
    createUrl?: string | null;
    suggestedTitle?: string;
    suggestedBody?: string;
}

export interface GitPrCreateResult extends GitActionBaseResult {
    url?: string;
    provider?: 'github' | 'gitlab' | 'generic';
    fallbackOnly?: boolean;
}

async function gitAction<R extends GitActionBaseResult>(
    sessionId: string,
    method: string,
    params: Record<string, unknown>,
): Promise<R> {
    try {
        return await apiSocket.sessionRPC<R, Record<string, unknown>>(sessionId, method, params);
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) } as R;
    }
}

export const stageSessionGitFile = (sessionId: string, path: string) =>
    gitAction<GitActionBaseResult>(sessionId, 'git-stage-file', { path });
export const unstageSessionGitFile = (sessionId: string, path: string) =>
    gitAction<GitActionBaseResult>(sessionId, 'git-unstage-file', { path });
export const stageSessionGitHunk = (sessionId: string, path: string, patch: string) =>
    gitAction<GitActionBaseResult>(sessionId, 'git-stage-hunk', { path, patch });
export const unstageSessionGitHunk = (sessionId: string, path: string, patch: string) =>
    gitAction<GitActionBaseResult>(sessionId, 'git-unstage-hunk', { path, patch });
export const draftSessionGitCommit = (sessionId: string) =>
    gitAction<GitCommitDraftResult>(sessionId, 'git-commit-draft', {});
export const commitSessionGitChanges = (sessionId: string, message: string, skipHooks = false) =>
    gitAction<GitCommitResult>(sessionId, 'git-commit', { message, skipHooks });
/** Owner-only: intentionally not mapped in apiSocket shared-session actions. */
export const pushSessionGitBranch = (
    sessionId: string,
    opts: { remote?: string; confirmProtectedBranch?: boolean } = {},
) => gitAction<GitPushResult>(sessionId, 'git-push', opts);
export const previewSessionGitPr = (
    sessionId: string,
    opts: { baseBranch?: string; remote?: string } = {},
) => gitAction<GitPrPreviewResult>(sessionId, 'git-pr-preview', opts);
/** Owner-only: intentionally not mapped in apiSocket shared-session actions. */
export const createSessionGitPr = (
    sessionId: string,
    input: { title: string; baseBranch?: string; body?: string; draft?: boolean },
) => gitAction<GitPrCreateResult>(sessionId, 'git-pr-create', input);

export interface PreviewViewportSpec {
    width: number;
    height: number;
    preset: 'desktop' | 'mobile';
}

export interface PreviewElementBoxItem {
    id: string;
    selector: string;
    tag: string;
    text: string;
    role?: string;
    rect: { x: number; y: number; width: number; height: number };
}

export interface PreviewSnapshotPayload {
    ok: boolean;
    id: string;
    title: string;
    url: string;
    mode: 'cdp' | 'http';
    viewport: PreviewViewportSpec;
    capturedAt: number;
    pageTitle?: string;
    httpStatus?: number;
    contentType?: string;
    latencyMs?: number;
    screenshotDataUrl?: string;
    elements: PreviewElementBoxItem[];
    consoleEntries: Array<{ level: 'log' | 'info' | 'warn' | 'error'; text: string; timestamp: number }>;
    networkErrors: Array<{ url: string; method?: string; status?: number; error?: string; timestamp: number }>;
    serverLogs: string[];
    htmlExcerpt?: string;
    error?: string;
}

/**
 * Picks the smallest visible DOM element whose bounding box contains (x, y) in viewport coordinates.
 */
export function findElementAtPoint(
    elements: readonly PreviewElementBoxItem[],
    x: number,
    y: number,
): PreviewElementBoxItem | null {
    let best: PreviewElementBoxItem | null = null;
    let bestArea = Infinity;
    for (const el of elements) {
        const r = el.rect;
        if (x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height) {
            const area = Math.max(1, r.width * r.height);
            if (area < bestArea) {
                bestArea = area;
                best = el;
            }
        }
    }
    return best;
}

export function formatPreviewFeedbackMessage(input: {
    previewId: string;
    url: string;
    comment: string;
    x: number;
    y: number;
    viewport: PreviewViewportSpec;
    element?: PreviewElementBoxItem | null;
}): string {
    const lines = [
        `[preview-feedback id=${input.previewId} url=${input.url} viewport=${input.viewport.preset}(${input.viewport.width}x${input.viewport.height}) point=(${Math.round(input.x)},${Math.round(input.y)})]`,
    ];
    if (input.element) {
        const r = input.element.rect;
        lines.push(
            `目标元素: \`${input.element.selector}\` (<${input.element.tag}>`
            + `${input.element.text ? `, 文本="${input.element.text}"` : ''}`
            + `, 区域=${r.x},${r.y} ${r.width}x${r.height})`,
        );
    }
    lines.push(`修改意见: ${input.comment.trim()}`);
    return lines.join('\n');
}

export async function startSessionPreview(
    sessionId: string,
    params: { url?: string; port?: number; title?: string; command?: string; viewport?: 'desktop' | 'mobile' },
): Promise<{ ok: boolean; preview?: any; reachable?: boolean; error?: string }> {
    try {
        return await apiSocket.sessionRPC(sessionId, 'preview-start', params);
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function inspectSessionPreview(
    sessionId: string,
    params: { id?: string; path?: string; viewport?: 'desktop' | 'mobile'; includeScreenshot?: boolean } = {},
): Promise<PreviewSnapshotPayload> {
    try {
        const res = await apiSocket.sessionRPC<PreviewSnapshotPayload, typeof params>(sessionId, 'preview-inspect', {
            includeScreenshot: true,
            ...params,
        });
        return res;
    } catch (error) {
        return {
            ok: false,
            id: params.id ?? 'preview-main',
            title: 'Live Preview',
            url: '',
            mode: 'http',
            viewport: { width: 1280, height: 800, preset: params.viewport ?? 'desktop' },
            capturedAt: Date.now(),
            elements: [],
            consoleEntries: [],
            networkErrors: [],
            serverLogs: [],
            error: error instanceof Error ? error.message : String(error),
        };
    }
}

export async function stopSessionPreview(sessionId: string, id?: string): Promise<{ ok: boolean; error?: string }> {
    try {
        return await apiSocket.sessionRPC(sessionId, 'preview-stop', id ? { id } : {});
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function sendPreviewVisualFeedback(
    sessionId: string,
    input: {
        previewId: string;
        url: string;
        comment: string;
        x: number;
        y: number;
        viewport: PreviewViewportSpec;
        element?: PreviewElementBoxItem | null;
    },
): Promise<{ ok: boolean }> {
    await apiSocket.sessionRPC(sessionId, 'preview-element-feedback', {
        previewId: input.previewId,
        url: input.url,
        comment: input.comment,
        x: input.x,
        y: input.y,
        viewport: input.viewport,
        ...(input.element ? {
            selector: input.element.selector,
            tag: input.element.tag,
            elementText: input.element.text,
            rect: input.element.rect,
        } : {}),
    }).catch(() => {});

    const text = formatPreviewFeedbackMessage(input);
    const display = input.element
        ? `视觉反馈 (${input.element.selector})：${input.comment.trim()}`
        : `视觉反馈 (${Math.round(input.x)}, ${Math.round(input.y)})：${input.comment.trim()}`;
    await sync.sendMessage(sessionId, text, { displayText: display });
    return { ok: true };
}

export interface AnsiTextSpan {
    text: string;
    color?: string;
    bold?: boolean;
}

const ANSI_COLOR_MAP: Record<number, string> = {
    30: '#6E7681',
    31: '#F85149',
    32: '#3FB950',
    33: '#D29922',
    34: '#58A6FF',
    35: '#BC8CFF',
    36: '#39C5CF',
    37: '#E6EDF3',
    90: '#8B949E',
    91: '#FF7B72',
    92: '#56D364',
    93: '#E3B341',
    94: '#79C0FF',
    95: '#D2A8FF',
    96: '#56D4DD',
    97: '#FFFFFF',
};

/**
 * Parses SGR ANSI color codes into lightweight styled text runs for rendering in RN/Web without external terminal dependencies.
 */
export function parseAnsiSpans(input: string): AnsiTextSpan[] {
    if (!input) return [];
    // Strip OSC and non-SGR CSI escapes first
    const cleaned = input
        .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n');
    const regex = /\u001b\[([0-9;]*)m/g;
    const spans: AnsiTextSpan[] = [];
    let lastIndex = 0;
    let color: string | undefined;
    let bold = false;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(cleaned)) !== null) {
        if (match.index > lastIndex) {
            const text = cleaned.slice(lastIndex, match.index).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
            if (text) spans.push({ text, ...(color ? { color } : {}), ...(bold ? { bold } : {}) });
        }
        const codes = match[1] ? match[1].split(';').map((n) => Number(n)) : [0];
        for (const code of codes) {
            if (code === 0) {
                color = undefined;
                bold = false;
            } else if (code === 1) {
                bold = true;
            } else if (code === 22) {
                bold = false;
            } else if (code === 39) {
                color = undefined;
            } else if (ANSI_COLOR_MAP[code]) {
                color = ANSI_COLOR_MAP[code];
            }
        }
        lastIndex = regex.lastIndex;
    }

    if (lastIndex < cleaned.length) {
        const text = cleaned.slice(lastIndex).replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
        if (text) spans.push({ text, ...(color ? { color } : {}), ...(bold ? { bold } : {}) });
    }
    return spans;
}

export interface SharedTerminalSnapshot {
    id: string;
    title: string;
    status: 'running' | 'awaiting_handoff' | 'exited';
    cwd: string;
    command?: string;
    reason?: string;
    pid?: number;
    exitCode?: number | null;
    cols: number;
    rows: number;
    updatedAt: number;
}

export async function openSessionTerminal(
    sessionId: string,
    params: { id?: string; title?: string; command?: string; cols?: number; rows?: number } = {},
): Promise<{ ok: boolean; terminal?: SharedTerminalSnapshot; error?: string }> {
    try {
        return await apiSocket.sessionRPC(sessionId, 'terminal-open', params);
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function pollSessionTerminal(
    sessionId: string,
    terminalId?: string,
    cursor = 0,
): Promise<{
    ok: boolean;
    terminal?: SharedTerminalSnapshot;
    chunks: Array<{ seq: number; data: string }>;
    cursor: number;
    error?: string;
}> {
    try {
        return await apiSocket.sessionRPC(sessionId, 'terminal-poll', {
            ...(terminalId ? { terminalId } : {}),
            cursor,
        });
    } catch (error) {
        return { ok: false, chunks: [], cursor, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function writeSessionTerminal(
    sessionId: string,
    input: string,
    terminalId?: string,
): Promise<{ ok: boolean; error?: string }> {
    try {
        return await apiSocket.sessionRPC(sessionId, 'terminal-write', {
            ...(terminalId ? { terminalId } : {}),
            input,
        });
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function closeSessionTerminal(
    sessionId: string,
    terminalId?: string,
): Promise<{ ok: boolean; error?: string }> {
    try {
        return await apiSocket.sessionRPC(sessionId, 'terminal-close', terminalId ? { terminalId } : {});
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function completeSessionTerminalHandoff(
    sessionId: string,
    terminalId?: string,
    note?: string,
): Promise<{ ok: boolean; channel: 'rpc-awaited' | 'message'; error?: string }> {
    let awaited = false;
    try {
        const res = await apiSocket.sessionRPC<{ ok?: boolean; awaited?: boolean; error?: string }, { terminalId?: string; note?: string }>(
            sessionId,
            'terminal-handoff-complete',
            { ...(terminalId ? { terminalId } : {}), ...(note?.trim() ? { note: note.trim() } : {}) },
        );
        if (res?.ok && res.awaited) awaited = true;
    } catch {}
    if (awaited) return { ok: true, channel: 'rpc-awaited' };
    const text = `[terminal-handoff-complete${terminalId ? ` id=${terminalId}` : ''}]${note?.trim() ? `\n说明：${note.trim()}` : '\n人工终端操作已完成，请继续执行。'}`;
    await sync.sendMessage(sessionId, text, { displayText: '已将共享终端控制权交还给 Agent' });
    return { ok: true, channel: 'message' };
}

// ============================================================================
// Interactive Remote Browser Handoff (Isolated Per-Account Chrome via CDP)
// ============================================================================

export interface BrowserHandoffTab {
    id: string;
    title: string;
    url: string;
    active: boolean;
}

export interface BrowserHandoffMetaSnapshot {
    id: string;
    status: 'active' | 'awaiting_handoff' | 'completed';
    url: string;
    title: string;
    reason?: string;
    viewport: { width: number; height: number };
    tabCount: number;
    updatedAt: number;
}

export interface BrowserHandoffFramePayload {
    ok: boolean;
    unchanged?: boolean;
    frameHash?: string;
    imageBase64?: string;
    mimeType?: string;
    width?: number;
    height?: number;
    url?: string;
    title?: string;
    tabs?: BrowserHandoffTab[];
    meta?: BrowserHandoffMetaSnapshot | null;
    error?: string;
}

export interface BrowserHandoffStartPayload {
    ok: boolean;
    meta?: BrowserHandoffMetaSnapshot;
    tabs?: BrowserHandoffTab[];
    frame?: {
        imageBase64: string;
        mimeType: string;
        frameHash: string;
        width: number;
        height: number;
    };
    error?: string;
}

export interface InspectedBrowserElement {
    tagName: string;
    id?: string;
    classList: string[];
    selector: string;
    textSnippet?: string;
    testId?: string;
    ariaLabel?: string;
    role?: string;
    componentName?: string;
    outerHtmlSnippet: string;
    rect: { x: number; y: number; width: number; height: number };
    styles: {
        display?: string;
        position?: string;
        width?: string;
        height?: string;
        padding?: string;
        margin?: string;
        gap?: string;
        flexDirection?: string;
        alignItems?: string;
        justifyContent?: string;
        fontSize?: string;
        fontWeight?: string;
        fontFamily?: string;
        color?: string;
        backgroundColor?: string;
        borderRadius?: string;
        border?: string;
    };
}

export interface BrowserHandoffInspectPayload {
    ok: boolean;
    element?: InspectedBrowserElement | null;
    url?: string;
    title?: string;
    viewport?: { width: number; height: number };
    error?: string;
}

export type BrowserHandoffInputAction =
    | { type: 'click' | 'dblclick' | 'mousedown' | 'mouseup' | 'mousemove'; x: number; y: number; button?: 'left' | 'right' | 'middle'; buttons?: number; clickCount?: number }
    | { type: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
    | { type: 'text'; text: string }
    | { type: 'key'; key: string; code?: string; keyCode?: number; modifiers?: number }
    | { type: 'navigate'; url: string }
    | { type: 'back' | 'forward' | 'reload' }
    | { type: 'switchTab'; targetId: string }
    | { type: 'newTab'; url?: string }
    | { type: 'closeTab'; targetId: string };

const daemonFallbackCache = new Map<string, { machineId: string; expiresAt: number }>();

async function callBrowserHandoffRpc<R, A>(
    sessionId: string,
    method: string,
    params: A,
): Promise<R> {
    const cachedDaemon = daemonFallbackCache.get(sessionId);
    if (cachedDaemon && cachedDaemon.expiresAt > Date.now()) {
        try {
            return await apiSocket.machineRPC<R, A>(cachedDaemon.machineId, method, params);
        } catch {
            daemonFallbackCache.delete(sessionId);
        }
    }
    try {
        return await apiSocket.sessionRPC<R, A>(sessionId, method, params);
    } catch (sessionError) {
        const msg = sessionError instanceof Error ? sessionError.message : String(sessionError);
        let session: { shared?: boolean; metadata?: { machineId?: string | null } | null } | undefined;
        try {
            const mod = await import('./storage');
            session = mod.storage.getState().sessions[sessionId];
        } catch {}
        const machineId = session?.metadata?.machineId;
        const canFallbackToDaemon =
            !session?.shared
            && typeof machineId === 'string'
            && machineId.length > 0
            && /RPC method not available/i.test(msg);

        const translateRpcUnavailable = async (): Promise<string> => {
            try {
                const mod = await import('@/text');
                return mod.t('lmc.workspace.browserRpcUnavailable');
            } catch {
                return 'This session runs on an older Agent that does not support the remote browser.';
            }
        };

        if (canFallbackToDaemon) {
            try {
                const res = await apiSocket.machineRPC<R, A>(machineId, method, params);
                daemonFallbackCache.set(sessionId, { machineId, expiresAt: Date.now() + 15_000 });
                return res;
            } catch (daemonError) {
                const daemonMsg = daemonError instanceof Error ? daemonError.message : String(daemonError);
                if (/RPC method not available/i.test(daemonMsg)) {
                    throw new Error(await translateRpcUnavailable());
                }
                throw daemonError;
            }
        }
        if (/RPC method not available/i.test(msg)) {
            throw new Error(await translateRpcUnavailable());
        }
        throw sessionError;
    }
}

export async function startBrowserHandoff(
    sessionId: string,
    params: {
        url?: string;
        reason?: string;
        waitForHandoff?: boolean;
        includeInitialFrame?: boolean;
        format?: 'jpeg' | 'webp';
        quality?: number;
    } = {},
): Promise<BrowserHandoffStartPayload> {
    try {
        return await callBrowserHandoffRpc(sessionId, 'browser-handoff-start', params);
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function fetchBrowserHandoffFrame(
    sessionId: string,
    params: { format?: 'jpeg' | 'webp'; quality?: number; ifNoneMatch?: string; forceRefreshTabs?: boolean } = {},
): Promise<BrowserHandoffFramePayload> {
    try {
        return await callBrowserHandoffRpc(sessionId, 'browser-handoff-frame', params);
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function sendBrowserHandoffInput(
    sessionId: string,
    action: BrowserHandoffInputAction,
): Promise<{ ok: boolean; url?: string; title?: string; tabs?: BrowserHandoffTab[]; error?: string }> {
    try {
        return await callBrowserHandoffRpc(sessionId, 'browser-handoff-input', action);
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function inspectBrowserHandoffElement(
    sessionId: string,
    point: { x: number; y: number },
): Promise<BrowserHandoffInspectPayload> {
    try {
        return await callBrowserHandoffRpc(sessionId, 'browser-handoff-inspect', point);
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function completeBrowserHandoff(
    sessionId: string,
    note?: string,
): Promise<{ ok: boolean; error?: string }> {
    try {
        return await callBrowserHandoffRpc(sessionId, 'browser-handoff-complete', note?.trim() ? { note: note.trim() } : {});
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}

export async function closeBrowserHandoff(
    sessionId: string,
): Promise<{ ok: boolean; error?: string }> {
    try {
        return await callBrowserHandoffRpc(sessionId, 'browser-handoff-close', {});
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}
