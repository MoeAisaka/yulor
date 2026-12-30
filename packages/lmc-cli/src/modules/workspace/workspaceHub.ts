import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { INTERACTIVE_BLOCK_MAX_BYTES } from 'lmc-wire';
import type { Metadata } from '@/api/types';
import { configuration } from '@/configuration';
import { shouldEnableSharedLinuxSandbox } from '@/daemon/linuxSandbox';
import { getSharedRuntime } from '@/daemon/sharedRuntime';
import { createHttpKvClient, type KvClient } from '@/modules/yulor/routines';
import {
    createSandboxedSharedGitExec,
    getSessionWorktreeStatus,
    runManageWorktree,
    type ManageWorktreeArgs,
} from './worktreeTools';
import {
    createWorkspaceCheckpoint,
    diffWorkspaceCheckpoint,
    listWorkspaceCheckpoints,
    restoreWorkspaceCheckpoint,
    revertGitFile,
    revertGitHunk,
} from './checkpointTools';
import {
    runListReviewItems,
    runPostReviewItem,
    runResolveReviewItem,
} from './reviewQueueTools';
import {
    createPreviewFeedbackReceipt,
    WorkspacePreviewManager,
    type LivePreviewMeta,
} from './previewTools';
import {
    WorkspaceTerminalManager,
    type ActiveTerminalMeta,
} from './terminalTools';
import {
    WorkspaceBrowserHandoffManager,
    type ActiveBrowserHandoffMeta,
    type BrowserHandoffInputAction,
} from './browserHandoffTools';
import { resolveBrowserCookieSyncAuth } from '@/daemon/browserCookieSync';
import {
    commitStagedChanges,
    createGitPullRequest,
    generateGitCommitDraft,
    previewGitPullRequest,
    pushCurrentBranch,
    stageGitFile,
    stageOrUnstageGitHunk,
    unstageGitFile,
    type GitWorkflowContext,
} from './gitWorkflowHandlers';
import { AttentionNotifier, type AttentionEvent } from '@/modules/attention/attentionEvents';
import type { DeterministicHookRunner } from '@/modules/missions/deterministicHooks';
import type { WorkspaceMutatingToolName } from './workspaceToolSchemas';

export type WorkspaceToolResponse = { text: string; isError: boolean };

export interface InteractivePanelActionReceipt {
    panelId: string;
    action: string;
    label?: string;
    payload: unknown;
    submittedAt: number;
}

export interface SessionInteractivePanelMeta {
    id: string;
    title: string;
    revision: number;
    status: 'open' | 'submitted' | 'closed';
    actionsHint?: string;
    updatedAt: number;
    htmlBytes: number;
    inlineHtml?: string;
    lastAction?: InteractivePanelActionReceipt;
}

export interface SessionPlanSection {
    id: string;
    title: string;
    detail?: string;
    files?: string[];
    risk?: 'low' | 'medium' | 'high';
}

export interface SessionPlanAnnotation {
    id: string;
    targetId: string;
    targetTitle?: string;
    comment: string;
    createdAt: number;
}

export interface SessionActivePlanMeta {
    id: string;
    version: number;
    title: string;
    summary: string;
    sections: SessionPlanSection[];
    verification?: string[];
    status: 'pending_review' | 'approved' | 'changes_requested';
    updatedAt: number;
    reviewNote?: string;
    annotations?: SessionPlanAnnotation[];
    reviewedAt?: number;
}

export interface PlanReviewDecisionReceipt {
    planId: string;
    version: number;
    decision: 'approved' | 'changes_requested';
    note?: string;
    annotations: SessionPlanAnnotation[];
    reviewedAt: number;
}

export interface WorkspaceSessionClientLike {
    sessionId: string;
    getMetadata: () => Metadata | null;
    updateMetadata: (handler: (m: Metadata) => Metadata, opts?: { strict?: boolean }) => Promise<void>;
    rpcHandlerManager?: {
        registerHandler: (method: string, handler: (params: any) => Promise<any>) => void;
    };
}

const INLINE_HTML_LIMIT_BYTES = 12 * 1024;
const MAX_ACTION_PAYLOAD_BYTES = 16 * 1024;

function sanitizePanelId(raw: string | undefined): string {
    const clean = (raw ?? 'panel-main').trim().replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48);
    return clean || 'panel-main';
}

function sanitizePlanId(raw: string | undefined): string {
    const clean = (raw ?? 'plan-main').trim().replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48);
    return clean || 'plan-main';
}

function panelDiskPath(baseDir: string, sessionId: string, panelId: string): string {
    return join(baseDir, 'interactive-panels', sessionId.replace(/[^A-Za-z0-9._-]+/g, '_'), `${panelId}.html`);
}

export interface WorkspaceSessionHub {
    presentInteractivePanel(args: {
        id?: string;
        title: string;
        html?: string;
        mode?: 'open' | 'update' | 'close';
        actions_hint?: string;
    }): Promise<WorkspaceToolResponse>;
    awaitUiAction(args: { panel_id?: string; timeout_seconds?: number }): Promise<WorkspaceToolResponse>;
    manageWorktree(args: ManageWorktreeArgs): Promise<WorkspaceToolResponse>;
    submitPlan(args: {
        id?: string;
        title: string;
        summary: string;
        sections: Array<{ id?: string; title: string; detail?: string; files?: string[]; risk?: 'low' | 'medium' | 'high' }>;
        verification?: string[];
    }): Promise<WorkspaceToolResponse>;
    awaitPlanReview(args: { plan_id?: string; timeout_seconds?: number }): Promise<WorkspaceToolResponse>;
    createCheckpoint(args: { label?: string; reason?: string }): Promise<WorkspaceToolResponse>;
    listCheckpoints(args: { limit?: number }): Promise<WorkspaceToolResponse>;
    diffCheckpoint(args: { id: string; max_chars?: number }): Promise<WorkspaceToolResponse>;
    restoreCheckpoint(args: { id: string; backup_current?: boolean }): Promise<WorkspaceToolResponse>;
    postReviewItem(args: {
        title: string;
        summary: string;
        kind?: 'plan' | 'diff' | 'routine' | 'alert' | 'approval';
        priority?: 'low' | 'normal' | 'high';
        session_id?: string;
        action_hint?: string;
    }): Promise<WorkspaceToolResponse>;
    listReviewItems(args: { status?: 'open' | 'approved' | 'dismissed' | 'all'; limit?: number }): Promise<WorkspaceToolResponse>;
    resolveReviewItem(args: { id: string; status: 'approved' | 'dismissed'; note?: string }): Promise<WorkspaceToolResponse>;
    previewStart(args: {
        id?: string;
        title?: string;
        url?: string;
        port?: number;
        command?: string;
        cwd?: string;
        viewport?: 'desktop' | 'mobile';
    }): Promise<WorkspaceToolResponse>;
    previewStop(args: { id?: string }): Promise<WorkspaceToolResponse>;
    previewStatus(): Promise<WorkspaceToolResponse>;
    previewInspect(args: {
        id?: string;
        path?: string;
        viewport?: 'desktop' | 'mobile';
        include_screenshot?: boolean;
        include_elements?: boolean;
        include_logs?: boolean;
    }): Promise<WorkspaceToolResponse>;
    requestTerminalHandoff(args: {
        id?: string;
        title?: string;
        command?: string;
        cwd?: string;
        reason?: string;
        cols?: number;
        rows?: number;
        wait_for_handoff?: boolean;
        timeout_seconds?: number;
    }): Promise<WorkspaceToolResponse>;
    terminalRead(args: { terminal_id?: string; tail_lines?: number }): Promise<WorkspaceToolResponse>;
    terminalSend(args: { terminal_id?: string; input: string }): Promise<WorkspaceToolResponse>;
    terminalClose(args: { terminal_id?: string }): Promise<WorkspaceToolResponse>;
    requestBrowserHandoff(args: {
        url?: string;
        reason?: string;
        wait_for_handoff?: boolean;
        timeout_seconds?: number;
    }): Promise<WorkspaceToolResponse>;
    browserInspectDiagnostics(args: {
        url?: string;
        wait_ms?: number;
        slow_threshold_ms?: number;
        include_passed_requests?: boolean;
        clear?: boolean;
    }): Promise<WorkspaceToolResponse>;
    /** Called by sessionRPC('ui-action-submit') */
    handleUiActionSubmit(input: {
        panelId?: string;
        action?: string;
        label?: string;
        payload?: unknown;
    }): Promise<{ ok: boolean; awaited: boolean; receipt?: InteractivePanelActionReceipt; error?: string }>;
    /** Called by sessionRPC('interactive-panel-get') */
    handleInteractivePanelGet(input: { id?: string }): Promise<{ ok: boolean; panel?: SessionInteractivePanelMeta & { html?: string }; error?: string }>;
    /** Called by sessionRPC('plan-submit-review') */
    handlePlanSubmitReview(input: {
        planId?: string;
        decision?: 'approved' | 'changes_requested';
        note?: string;
        annotations?: Array<{ id?: string; targetId?: string; targetTitle?: string; comment?: string; createdAt?: number }>;
    }): Promise<{ ok: boolean; awaited: boolean; receipt?: PlanReviewDecisionReceipt; error?: string }>;
    dispose(): void;
}

export function createWorkspaceSessionHub(
    client: WorkspaceSessionClientLike,
    cwd: string,
    options: {
        storageRoot?: string;
        authToken?: string;
        kv?: KvClient;
        sessionTitle?: () => string;
        machineId?: () => string | null;
        scope?: () => string;
        sharedTerminalEnv?: Record<string, string>;
        /** DingTalk group-bot read-only sandbox: every mutating/exec workspace tool is refused. */
        isGroupBot?: boolean;
        /** Live engine permission mode; mutating/exec workspace tools are refused while it is 'plan' or 'read-only'. */
        getPermissionMode?: () => string | undefined;
        /** Optional Autopilot Mission deterministic hook runner (enforces preCommit hooks on mission sessions). */
        missionHookRunner?: DeterministicHookRunner | null;
        /** Bound Autopilot Mission ID when this session is mission-gated. */
        missionId?: string | null;
        /** Optional attention push emitter for blocking plan approvals, handoffs, and review items. */
        notifyAttention?: (event: AttentionEvent) => Promise<unknown> | unknown;
        /** Override delay (ms) before emitting a blocking workspace attention notice; defaults to 5000 ms. */
        attentionDelayMs?: number;
    } = {},
): WorkspaceSessionHub {
    const storageRoot = options.storageRoot ?? configuration.lmcHomeDir;
    const kvClient: KvClient | null = options.kv
        ?? (options.authToken ? createHttpKvClient(options.authToken) : null);
    const readSessionTitle = options.sessionTitle ?? (() => {
        const m = client.getMetadata();
        return m?.summary?.text?.trim() || m?.name?.trim() || '';
    });
    const readMachineId = options.machineId ?? (() => client.getMetadata()?.machineId ?? null);
    const readScope = options.scope ?? (() => 'default');
    const attention = options.notifyAttention && options.isGroupBot !== true
        ? new AttentionNotifier({
            title: () => readSessionTitle() || undefined,
            send: async (event) => options.notifyAttention!(event),
            delayMs: options.attentionDelayMs ?? 5_000,
        })
        : null;
    const panelHtmlMemory = new Map<string, string>();
    const readClientMetadata = () => (typeof client.getMetadata === 'function' ? client.getMetadata() : null);
    const isSharedRestricted = (): boolean => Boolean(readClientMetadata()?.sharedDevice || options.sharedTerminalEnv);
    const previewManager = new WorkspacePreviewManager(cwd, {
        ...(options.sharedTerminalEnv ? { extraEnv: options.sharedTerminalEnv } : {}),
        ...(isSharedRestricted() ? { sharedRestricted: true } : {}),
    });
    const syncTerminalMeta = (meta: ActiveTerminalMeta | null) => {
        if (typeof client.updateMetadata !== 'function') return;
        void client.updateMetadata((m) => ({ ...m, activeTerminal: meta ?? undefined })).catch(() => {});
    };
    const syncPreviewMeta = (meta: LivePreviewMeta | null) => {
        if (typeof client.updateMetadata !== 'function') return;
        void client.updateMetadata((m) => ({ ...m, livePreview: meta ?? undefined })).catch(() => {});
    };
    const syncBrowserMeta = (meta: ActiveBrowserHandoffMeta | null) => {
        if (typeof client.updateMetadata !== 'function') return;
        void client.updateMetadata((m) => ({ ...m, activeBrowserHandoff: meta ?? undefined })).catch(() => {});
    };
    /** Fail-closed gate for mutating/exec tools, checked inside the hub so a stray registration cannot bypass it. */
    const refuseMutating = (tool: WorkspaceMutatingToolName): WorkspaceToolResponse | null => {
        if (options.isGroupBot === true) {
            return { text: `Refused: ${tool} is disabled in the read-only group chat sandbox.`, isError: true };
        }
        let mode: string | undefined;
        try { mode = options.getPermissionMode?.(); } catch { mode = undefined; }
        if (mode === 'plan' || mode === 'read-only') {
            return { text: `Refused: ${tool} is not available in ${mode} mode. Switch to an editing permission mode before starting processes or changing the workspace.`, isError: true };
        }
        return null;
    };
    const sharedConfinedRoot = (() => {
        if (!isSharedRestricted()) return undefined;
        return options.sharedTerminalEnv?.LMC_SHARED_WORKSPACE_ROOT || process.env.LMC_SHARED_WORKSPACE_ROOT || cwd;
    })();
    const sharedEffectiveEnv: NodeJS.ProcessEnv | undefined = isSharedRestricted()
        ? { ...process.env, ...(options.sharedTerminalEnv ?? {}) }
        : undefined;
    const canUseSharedLinuxBwrapWorkspace = (): boolean => {
        if (!isSharedRestricted() || !sharedConfinedRoot || !sharedEffectiveEnv) return false;
        return shouldEnableSharedLinuxSandbox(sharedEffectiveEnv);
    };
    const readActiveMissionId = (): string | undefined => {
        const mid = readClientMetadata()?.missionId;
        return typeof mid === 'string' && mid.trim() ? mid.trim() : undefined;
    };
    // For shared-member sessions, store checkpoint ledgers strictly in host-only
    // `<lmcHomeDir>/shared-checkpoints/<memberAccountId>` (which Linux bwrap masks behind
    // `--tmpfs <lmcHomeDir>`), NEVER inside any member-writable workspace or profile directory.
    const checkpointStorageRoot: string | null = (() => {
        if (!isSharedRestricted()) return storageRoot;
        const safeSeg = /^[A-Za-z0-9._-]+$/;
        const rawAcct = options.sharedTerminalEnv?.LMC_ISOLATED_BROWSER_ACCOUNT_ID?.trim()
            || process.env.LMC_ISOLATED_BROWSER_ACCOUNT_ID?.trim()
            || (() => {
                const profileCandidate = options.sharedTerminalEnv?.CLAUDE_CONFIG_DIR
                    || options.sharedTerminalEnv?.CODEX_HOME
                    || process.env.CLAUDE_CONFIG_DIR
                    || process.env.CODEX_HOME;
                if (!profileCandidate?.trim()) return '';
                const m = /[\\/]shared-profiles[\\/]([^\\/]+)/.exec(profileCandidate.trim());
                return m?.[1] ?? '';
            })();
        if (!rawAcct || rawAcct === '.' || rawAcct === '..' || !safeSeg.test(rawAcct)) {
            return null;
        }
        return join(storageRoot, 'shared-checkpoints', rawAcct);
    })();
    const canUseSharedLinuxBwrapCheckpoints = (): boolean =>
        canUseSharedLinuxBwrapWorkspace() && checkpointStorageRoot !== null;
    const resolveScopedMissionId = (requested?: string): string | undefined => {
        const active = readActiveMissionId();
        if (isSharedRestricted()) return active;
        return requested?.trim() || active;
    };
    const resolveWorktreeGitExec = () =>
        isSharedRestricted() && sharedEffectiveEnv
            ? createSandboxedSharedGitExec(sharedEffectiveEnv)
            : undefined;
    const checkpointSandboxOpts = () =>
        isSharedRestricted() && sharedConfinedRoot && sharedEffectiveEnv
            ? { confinedRoot: sharedConfinedRoot, sharedSandboxEnv: sharedEffectiveEnv }
            : {};
    const terminalManager = new WorkspaceTerminalManager(cwd, {
        ...(sharedConfinedRoot ? {
            confinedRoot: sharedConfinedRoot,
            extraEnv: {
                ...(options.sharedTerminalEnv ?? {}),
                NMEM_IGNORE_HOST_CONFIG: '1',
                NMEM_CONFIG_PATH: os.devNull,
                NMEM_CLI_CONFIG_DIR: os.devNull,
                SSH_AUTH_SOCK: '',
                SSH_AGENT_PID: '',
            },
        } : {}),
        onUpdate: syncTerminalMeta,
    });
    const browserManager = new WorkspaceBrowserHandoffManager(
        () => {
            try {
                const rt = getSharedRuntime();
                if (rt?.accountId) return rt.accountId;
            } catch {}
            return process.env.LMC_ISOLATED_BROWSER_ACCOUNT_ID || '__owner__';
        },
        {
            lmcHomeDir: storageRoot,
            onUpdate: syncBrowserMeta,
            getCookieSyncAuth: () => resolveBrowserCookieSyncAuth(
                () => {
                    if (options.authToken) return options.authToken;
                    try {
                        const rt = getSharedRuntime();
                        if (rt?.token) return rt.token;
                    } catch {}
                    return null;
                },
                {
                    lmcHomeDir: storageRoot,
                    machineId: readMachineId(),
                    tokenKind: 'session',
                    disabled: options.isGroupBot === true,
                },
            ),
        },
    );
    const uiActionWaiters: Array<{
        panelId?: string;
        resolve: (receipt: InteractivePanelActionReceipt) => void;
    }> = [];
    const planReviewWaiters: Array<{
        planId?: string;
        resolve: (receipt: PlanReviewDecisionReceipt) => void;
    }> = [];

    const readCachedHtml = (panelId: string, meta: SessionInteractivePanelMeta | undefined): string | null => {
        if (panelHtmlMemory.has(panelId)) return panelHtmlMemory.get(panelId)!;
        if (meta?.id === panelId && typeof meta.inlineHtml === 'string') return meta.inlineHtml;
        const fp = panelDiskPath(storageRoot, client.sessionId, panelId);
        if (existsSync(fp)) {
            try {
                const html = readFileSync(fp, 'utf8');
                panelHtmlMemory.set(panelId, html);
                return html;
            } catch {}
        }
        return null;
    };

    const hub: WorkspaceSessionHub = {
        async presentInteractivePanel(args) {
            const panelId = sanitizePanelId(args.id);
            const mode = args.mode ?? 'open';
            const now = Date.now();

            if (mode === 'close') {
                await client.updateMetadata((m) => {
                    const prev = (m as any).interactivePanel as SessionInteractivePanelMeta | undefined;
                    if (!prev || prev.id !== panelId) return { ...m, interactivePanel: undefined };
                    return { ...m, interactivePanel: { ...prev, status: 'closed', updatedAt: now } };
                });
                return { text: JSON.stringify({ ok: true, panelId, status: 'closed' }), isError: false };
            }

            const html = typeof args.html === 'string' ? args.html : '';
            if (!html.trim()) {
                return { text: 'present_interactive_panel requires non-empty html unless mode is "close".', isError: true };
            }
            const htmlBytes = Buffer.byteLength(html, 'utf8');
            if (htmlBytes > INTERACTIVE_BLOCK_MAX_BYTES) {
                return {
                    text: `Interactive panel HTML (${htmlBytes} bytes) exceeds limit (${INTERACTIVE_BLOCK_MAX_BYTES} bytes).`,
                    isError: true,
                };
            }

            panelHtmlMemory.set(panelId, html);
            try {
                const fp = panelDiskPath(storageRoot, client.sessionId, panelId);
                mkdirSync(join(fp, '..'), { recursive: true });
                writeFileSync(fp, html, { encoding: 'utf8', mode: 0o600 });
            } catch {}

            let revision = 1;
            await client.updateMetadata((m) => {
                const prev = (m as any).interactivePanel as SessionInteractivePanelMeta | undefined;
                revision = prev && prev.id === panelId ? prev.revision + 1 : 1;
                const nextPanel: SessionInteractivePanelMeta = {
                    id: panelId,
                    title: args.title.trim().slice(0, 120),
                    revision,
                    status: 'open',
                    ...(args.actions_hint?.trim() ? { actionsHint: args.actions_hint.trim().slice(0, 200) } : {}),
                    updatedAt: now,
                    htmlBytes,
                    ...(htmlBytes <= INLINE_HTML_LIMIT_BYTES ? { inlineHtml: html } : {}),
                };
                return { ...m, interactivePanel: nextPanel };
            });

            return {
                text: JSON.stringify({
                    ok: true,
                    panelId,
                    revision,
                    title: args.title.trim(),
                    htmlBytes,
                    hint: 'Panel is live in the user\'s Web workspace. Call await_ui_action if you want to pause for their submission, or finish your turn to let them interact asynchronously.',
                }),
                isError: false,
            };
        },

        async awaitUiAction(args) {
            const timeoutSec = Math.min(600, Math.max(5, args.timeout_seconds ?? 120));
            const targetPanelId = args.panel_id?.trim() || undefined;
            const attentionKey = `ui-action:${targetPanelId ?? 'any'}:${randomUUID()}`;
            attention?.pending(attentionKey, { kind: 'question', what: 'interactive_handoff', coalesce: 'interactive_handoff' });
            const receipt = await new Promise<InteractivePanelActionReceipt | null>((resolve) => {
                const entry = {
                    panelId: targetPanelId,
                    resolve: (r: InteractivePanelActionReceipt) => {
                        clearTimeout(timer);
                        resolve(r);
                    },
                };
                const timer = setTimeout(() => {
                    const idx = uiActionWaiters.indexOf(entry);
                    if (idx >= 0) uiActionWaiters.splice(idx, 1);
                    resolve(null);
                }, timeoutSec * 1000);
                timer.unref?.();
                uiActionWaiters.push(entry);
            });
            attention?.settled(attentionKey);

            if (!receipt) {
                return {
                    text: JSON.stringify({ ok: false, timedOut: true, timeoutSeconds: timeoutSec, message: 'No interactive submission arrived before timeout.' }),
                    isError: false,
                };
            }
            return { text: JSON.stringify({ ok: true, ...receipt }, null, 2), isError: false };
        },

        async handleUiActionSubmit(input) {
            const action = typeof input?.action === 'string' && input.action.trim() ? input.action.trim().slice(0, 80) : '';
            if (!action) return { ok: false, awaited: false, error: 'Missing action name' };
            const payloadRaw = JSON.stringify(input.payload ?? null);
            if (Buffer.byteLength(payloadRaw, 'utf8') > MAX_ACTION_PAYLOAD_BYTES) {
                return { ok: false, awaited: false, error: `Action payload exceeds ${MAX_ACTION_PAYLOAD_BYTES} bytes` };
            }
            const currentMeta = (client.getMetadata() as any)?.interactivePanel as SessionInteractivePanelMeta | undefined;
            const panelId = sanitizePanelId(input.panelId || currentMeta?.id || 'inline');
            const receipt: InteractivePanelActionReceipt = {
                panelId,
                action,
                ...(typeof input.label === 'string' && input.label.trim() ? { label: input.label.trim().slice(0, 140) } : {}),
                payload: input.payload ?? null,
                submittedAt: Date.now(),
            };

            if (currentMeta && currentMeta.id === panelId) {
                await client.updateMetadata((m) => {
                    const p = (m as any).interactivePanel as SessionInteractivePanelMeta | undefined;
                    if (!p || p.id !== panelId) return m;
                    return { ...m, interactivePanel: { ...p, status: 'submitted', updatedAt: receipt.submittedAt, lastAction: receipt } };
                }).catch(() => {});
            }

            let awaited = false;
            const idx = uiActionWaiters.findIndex((w) => !w.panelId || w.panelId === panelId);
            if (idx >= 0) {
                const [waiter] = uiActionWaiters.splice(idx, 1);
                awaited = true;
                waiter.resolve(receipt);
            }
            return { ok: true, awaited, receipt };
        },

        async handleInteractivePanelGet(input) {
            const meta = (client.getMetadata() as any)?.interactivePanel as SessionInteractivePanelMeta | undefined;
            const panelId = sanitizePanelId(input?.id || meta?.id || 'panel-main');
            const html = readCachedHtml(panelId, meta);
            if (!meta && !html) {
                return { ok: false, error: `Interactive panel "${panelId}" not found` };
            }
            return {
                ok: true,
                panel: {
                    ...(meta ?? { id: panelId, title: panelId, revision: 1, status: 'open', updatedAt: Date.now(), htmlBytes: html ? Buffer.byteLength(html, 'utf8') : 0 }),
                    ...(html ? { html } : {}),
                },
            };
        },

        async manageWorktree(args) {
            const refused = refuseMutating('manage_worktree');
            if (refused) return refused;
            if (isSharedRestricted() && !canUseSharedLinuxBwrapWorkspace()) {
                return { text: 'Refused: Git worktree management on shared device sessions requires Linux bwrap isolation.', isError: true };
            }
            return runManageWorktree(cwd, args, resolveWorktreeGitExec(), { confinedRoot: sharedConfinedRoot });
        },

        async submitPlan(args) {
            const planId = sanitizePlanId(args.id);
            const now = Date.now();
            const sections: SessionPlanSection[] = args.sections.map((s, idx) => ({
                id: (s.id?.trim() || `step-${idx + 1}`).slice(0, 48),
                title: s.title.trim().slice(0, 160),
                ...(s.detail?.trim() ? { detail: s.detail.trim().slice(0, 4000) } : {}),
                ...(Array.isArray(s.files) && s.files.length ? { files: s.files.slice(0, 30) } : {}),
                ...(s.risk ? { risk: s.risk } : {}),
            }));
            const verification = Array.isArray(args.verification)
                ? args.verification.map((v) => v.trim()).filter(Boolean).slice(0, 20)
                : undefined;

            let version = 1;
            await client.updateMetadata((m) => {
                const prev = (m as any).activePlan as SessionActivePlanMeta | undefined;
                version = prev && prev.id === planId ? prev.version + 1 : 1;
                const nextPlan: SessionActivePlanMeta = {
                    id: planId,
                    version,
                    title: args.title.trim().slice(0, 160),
                    summary: args.summary.trim().slice(0, 2000),
                    sections,
                    ...(verification?.length ? { verification } : {}),
                    status: 'pending_review',
                    updatedAt: now,
                };
                return { ...m, activePlan: nextPlan };
            });

            attention?.pending(`plan:${planId}`, {
                kind: 'permission',
                what: 'plan_review',
                coalesce: 'plan_review',
                confirm: () => ((client.getMetadata() as any)?.activePlan as SessionActivePlanMeta | undefined)?.status === 'pending_review',
            });

            return {
                text: JSON.stringify({
                    ok: true,
                    planId,
                    version,
                    status: 'pending_review',
                    sectionCount: sections.length,
                    hint: 'Plan published to the Web Plan Review pane. Call await_plan_review to pause for approval/annotations, or end your turn to let the user review asynchronously.',
                }),
                isError: false,
            };
        },

        async awaitPlanReview(args) {
            const timeoutSec = Math.min(600, Math.max(5, args.timeout_seconds ?? 180));
            const targetPlanId = args.plan_id?.trim() || undefined;
            const attentionKey = `plan-await:${targetPlanId ?? 'any'}:${randomUUID()}`;
            attention?.pending(attentionKey, { kind: 'permission', what: 'plan_review', coalesce: 'plan_review' });
            const receipt = await new Promise<PlanReviewDecisionReceipt | null>((resolve) => {
                const entry = {
                    planId: targetPlanId,
                    resolve: (r: PlanReviewDecisionReceipt) => {
                        clearTimeout(timer);
                        resolve(r);
                    },
                };
                const timer = setTimeout(() => {
                    const idx = planReviewWaiters.indexOf(entry);
                    if (idx >= 0) planReviewWaiters.splice(idx, 1);
                    resolve(null);
                }, timeoutSec * 1000);
                timer.unref?.();
                planReviewWaiters.push(entry);
            });
            attention?.settled(attentionKey);

            if (!receipt) {
                return {
                    text: JSON.stringify({ ok: false, timedOut: true, timeoutSeconds: timeoutSec, message: 'No plan review decision arrived before timeout.' }),
                    isError: false,
                };
            }
            return { text: JSON.stringify({ ok: true, ...receipt }, null, 2), isError: false };
        },

        async handlePlanSubmitReview(input) {
            const decision = input?.decision === 'approved' || input?.decision === 'changes_requested'
                ? input.decision
                : null;
            if (!decision) return { ok: false, awaited: false, error: 'Invalid review decision' };
            const currentPlan = (client.getMetadata() as any)?.activePlan as SessionActivePlanMeta | undefined;
            const planId = sanitizePlanId(input.planId || currentPlan?.id || 'plan-main');
            const version = currentPlan?.id === planId ? currentPlan.version : 1;
            const now = Date.now();
            const annotations: SessionPlanAnnotation[] = Array.isArray(input.annotations)
                ? input.annotations
                    .filter((a) => a && typeof a.comment === 'string' && a.comment.trim().length > 0)
                    .slice(0, 50)
                    .map((a) => ({
                        id: typeof a.id === 'string' && a.id.trim() ? a.id.trim().slice(0, 48) : randomUUID().slice(0, 8),
                        targetId: typeof a.targetId === 'string' && a.targetId.trim() ? a.targetId.trim().slice(0, 48) : 'general',
                        ...(typeof a.targetTitle === 'string' && a.targetTitle.trim() ? { targetTitle: a.targetTitle.trim().slice(0, 160) } : {}),
                        comment: a.comment!.trim().slice(0, 2000),
                        createdAt: typeof a.createdAt === 'number' ? a.createdAt : now,
                    }))
                : [];
            const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 2000) : undefined;
            const receipt: PlanReviewDecisionReceipt = {
                planId,
                version,
                decision,
                ...(note ? { note } : {}),
                annotations,
                reviewedAt: now,
            };

            if (currentPlan && currentPlan.id === planId) {
                await client.updateMetadata((m) => {
                    const p = (m as any).activePlan as SessionActivePlanMeta | undefined;
                    if (!p || p.id !== planId) return m;
                    return {
                        ...m,
                        activePlan: {
                            ...p,
                            status: decision,
                            ...(note ? { reviewNote: note } : {}),
                            annotations,
                            reviewedAt: now,
                            updatedAt: now,
                        },
                    };
                }).catch(() => {});
            }

            let awaited = false;
            attention?.settled(`plan:${planId}`);
            const idx = planReviewWaiters.findIndex((w) => !w.planId || w.planId === planId);
            if (idx >= 0) {
                const [waiter] = planReviewWaiters.splice(idx, 1);
                awaited = true;
                waiter.resolve(receipt);
            }
            return { ok: true, awaited, receipt };
        },

        async createCheckpoint(args) {
            const refused = refuseMutating('create_checkpoint');
            if (refused) return refused;
            if ((isSharedRestricted() && !canUseSharedLinuxBwrapCheckpoints()) || !checkpointStorageRoot) {
                return { text: 'Refused: Workspace checkpoints on shared device sessions require Linux bwrap isolation.', isError: true };
            }
            const missionId = readActiveMissionId();
            const res = createWorkspaceCheckpoint(checkpointStorageRoot, client.sessionId, cwd, {
                label: args.label,
                reason: args.reason,
                ...(missionId ? { missionId } : {}),
                ...checkpointSandboxOpts(),
            });
            if (!res.ok) return { text: res.error, isError: true };
            return { text: JSON.stringify({ ok: true, checkpoint: res.checkpoint }, null, 2), isError: false };
        },

        async listCheckpoints(args) {
            if ((isSharedRestricted() && !canUseSharedLinuxBwrapCheckpoints()) || !checkpointStorageRoot) {
                return { text: JSON.stringify({ ok: true, count: 0, checkpoints: [] }, null, 2), isError: false };
            }
            const missionId = readActiveMissionId();
            const checkpoints = listWorkspaceCheckpoints(checkpointStorageRoot, client.sessionId, args.limit ?? 20, {
                ...(missionId ? { missionId } : {}),
            });
            return { text: JSON.stringify({ ok: true, count: checkpoints.length, checkpoints }, null, 2), isError: false };
        },

        async diffCheckpoint(args) {
            if ((isSharedRestricted() && !canUseSharedLinuxBwrapCheckpoints()) || !checkpointStorageRoot) {
                return { text: 'Refused: Workspace checkpoints on shared device sessions require Linux bwrap isolation.', isError: true };
            }
            const missionId = readActiveMissionId();
            const res = diffWorkspaceCheckpoint(checkpointStorageRoot, client.sessionId, cwd, args.id, args.max_chars ?? 24_000, {
                ...(missionId ? { missionId } : {}),
                ...checkpointSandboxOpts(),
            });
            if (!res.ok) return { text: res.error, isError: true };
            return {
                text: JSON.stringify({
                    ok: true,
                    id: res.checkpoint.id,
                    label: res.checkpoint.label,
                    mode: res.checkpoint.mode,
                    stat: res.stat,
                    truncated: res.truncated,
                    diff: res.diff,
                }, null, 2),
                isError: false,
            };
        },

        async restoreCheckpoint(args) {
            const refused = refuseMutating('restore_checkpoint');
            if (refused) return refused;
            if ((isSharedRestricted() && !canUseSharedLinuxBwrapCheckpoints()) || !checkpointStorageRoot) {
                return { text: 'Refused: Restoring workspace checkpoints on shared device sessions requires Linux bwrap isolation.', isError: true };
            }
            const missionId = readActiveMissionId();
            const res = restoreWorkspaceCheckpoint(checkpointStorageRoot, client.sessionId, cwd, args.id, {
                backupCurrent: args.backup_current !== false,
                ...(missionId ? { missionId } : {}),
                ...checkpointSandboxOpts(),
            });
            if (!res.ok) return { text: res.error, isError: true };
            return { text: JSON.stringify(res, null, 2), isError: false };
        },

        async postReviewItem(args) {
            if (!kvClient) {
                return { text: 'Review queue unavailable: session has no account KV connection.', isError: true };
            }
            const res = await runPostReviewItem(
                { kv: kvClient, sessionId: client.sessionId, sessionTitle: readSessionTitle, machineId: readMachineId, scope: readScope },
                args,
            );
            if (!res.isError && (args.kind === 'approval' || args.kind === 'plan')) {
                attention?.pending(`review:${randomUUID()}`, {
                    kind: 'permission',
                    what: 'plan_review',
                    coalesce: 'review_queue',
                });
            }
            return res;
        },

        async listReviewItems(args) {
            if (!kvClient) {
                return { text: 'Review queue unavailable: session has no account KV connection.', isError: true };
            }
            return runListReviewItems(
                { kv: kvClient, sessionId: client.sessionId, sessionTitle: readSessionTitle, machineId: readMachineId, scope: readScope },
                args,
            );
        },

        async resolveReviewItem(args) {
            if (!kvClient) {
                return { text: 'Review queue unavailable: session has no account KV connection.', isError: true };
            }
            return runResolveReviewItem(
                { kv: kvClient, sessionId: client.sessionId, sessionTitle: readSessionTitle, machineId: readMachineId, scope: readScope },
                args,
            );
        },

        async previewStart(args) {
            const refused = refuseMutating('preview_start');
            if (refused) return refused;
            const res = await previewManager.start(args);
            if (!res.ok) return { text: res.error, isError: true };
            syncPreviewMeta(res.preview);
            return {
                text: JSON.stringify({
                    ok: true,
                    preview: res.preview,
                    reachable: res.reachable,
                    hint: 'Preview is live in the Web Live Preview pane. Call preview_inspect to check DOM elements, console errors, and network failures.',
                }, null, 2),
                isError: false,
            };
        },

        async previewStop(args) {
            const refused = refuseMutating('preview_stop');
            if (refused) return refused;
            const res = previewManager.stop(args.id);
            syncPreviewMeta(previewManager.getActive());
            return { text: JSON.stringify(res, null, 2), isError: false };
        },

        async previewStatus() {
            return { text: JSON.stringify({ ok: true, previews: previewManager.list() }, null, 2), isError: false };
        },

        async previewInspect(args) {
            const snap = await previewManager.inspect({
                id: args.id,
                path: args.path,
                viewport: args.viewport,
                includeScreenshot: args.include_screenshot === true,
                includeElements: args.include_elements !== false,
                includeLogs: args.include_logs !== false,
            });
            const active = previewManager.getActive(args.id);
            if (active) syncPreviewMeta(active);
            return {
                text: JSON.stringify(snap, null, 2),
                isError: !snap.ok,
            };
        },

        async requestTerminalHandoff(args) {
            const refused = refuseMutating('request_terminal_handoff');
            if (refused) return refused;
            const opened = terminalManager.open({
                id: args.id,
                title: args.title,
                command: args.command,
                cwd: args.cwd,
                reason: args.reason,
                cols: args.cols,
                rows: args.rows,
                awaitingHandoff: args.wait_for_handoff !== false,
            });
            if (!opened.ok) return { text: opened.error, isError: true };

            if (args.wait_for_handoff === false) {
                return {
                    text: JSON.stringify({
                        ok: true,
                        terminal: opened.terminal,
                        hint: 'Shared terminal is open in the Web workspace. Use terminal_read / terminal_send / terminal_close to interact.',
                    }, null, 2),
                    isError: false,
                };
            }

            const timeoutSec = Math.min(600, Math.max(5, args.timeout_seconds ?? 180));
            const attentionKey = `terminal:${opened.terminal.id}:${randomUUID()}`;
            attention?.pending(attentionKey, { kind: 'question', what: 'interactive_handoff', coalesce: 'interactive_handoff' });
            let receipt;
            try {
                receipt = await terminalManager.awaitHandoff(opened.terminal.id, timeoutSec);
            } finally {
                attention?.settled(attentionKey);
            }
            if (!receipt) {
                return {
                    text: JSON.stringify({
                        ok: false,
                        timedOut: true,
                        terminalId: opened.terminal.id,
                        timeoutSeconds: timeoutSec,
                        tail: terminalManager.readTail(opened.terminal.id, 40).output,
                    }, null, 2),
                    isError: false,
                };
            }
            return { text: JSON.stringify({ ok: true, ...receipt }, null, 2), isError: false };
        },

        async terminalRead(args) {
            const res = terminalManager.readTail(args.terminal_id, args.tail_lines ?? 80);
            if (!res.ok) return { text: res.error || 'Terminal not found', isError: true };
            return { text: JSON.stringify(res, null, 2), isError: false };
        },

        async terminalSend(args) {
            const refused = refuseMutating('terminal_send');
            if (refused) return refused;
            const res = terminalManager.write(args.terminal_id, args.input);
            if (!res.ok) return { text: res.error || 'Failed to write to terminal', isError: true };
            return { text: JSON.stringify(res, null, 2), isError: false };
        },

        async terminalClose(args) {
            const refused = refuseMutating('terminal_close');
            if (refused) return refused;
            const res = terminalManager.close(args.terminal_id);
            return { text: JSON.stringify(res, null, 2), isError: false };
        },

        async requestBrowserHandoff(args) {
            const refused = refuseMutating('request_browser_handoff');
            if (refused) return refused;
            const started = await browserManager.start({
                url: args.url,
                reason: args.reason,
                waitForHandoff: args.wait_for_handoff !== false,
            });
            if (!started.ok) return { text: started.error || 'Failed to start isolated remote browser', isError: true };
            if (args.wait_for_handoff === false) {
                return {
                    text: JSON.stringify({
                        ok: true,
                        browser: started.meta,
                        hint: 'Isolated remote browser is open in the user\'s Web split pane. Cookies will persist in this account\'s isolated Chrome profile.',
                    }, null, 2),
                    isError: false,
                };
            }
            // Keep each synchronous MCP tool call safely below typical 60s MCP client timeouts
            // so the caller never receives a spurious -32001 timeout while the user scans a QR or signs in.
            // The isolated browser remains locked open in awaiting_handoff state when the wait slice elapses.
            const requestedSec = args.timeout_seconds ?? 45;
            const timeoutSec = Math.min(50, Math.max(15, requestedSec));
            const attentionKey = `browser:${randomUUID()}`;
            attention?.pending(attentionKey, { kind: 'question', what: 'interactive_handoff', coalesce: 'interactive_handoff' });
            let receipt;
            try {
                receipt = await browserManager.waitForHandoff(timeoutSec);
            } finally {
                attention?.settled(attentionKey);
            }
            if (!receipt) {
                return {
                    text: JSON.stringify({
                        ok: true,
                        waitingForUser: true,
                        status: 'awaiting_handoff',
                        waitedSeconds: timeoutSec,
                        browser: browserManager.getMeta(),
                        hint: 'The isolated remote browser is still open and awaiting user sign-in in the Web split pane. Briefly ask the user to complete sign-in / QR / 2FA in the right-side browser pane and click "Hand back to Agent" (or reply when ready). Do NOT treat this as an error or close the browser.',
                    }, null, 2),
                    isError: false,
                };
            }
            return {
                text: JSON.stringify({
                    ok: true,
                    ...receipt,
                    hint: 'User completed sign-in in the isolated persistent browser. Continue using yulor-browser tools; session cookies are now saved in this account\'s profile.',
                }, null, 2),
                isError: false,
            };
        },

        async browserInspectDiagnostics(args) {
            const refused = refuseMutating('browser_inspect_diagnostics');
            if (refused) return refused;
            const report = await browserManager.inspectDiagnostics({
                url: args.url,
                waitMs: args.wait_ms,
                slowThresholdMs: args.slow_threshold_ms,
                includePassedRequests: args.include_passed_requests === true,
                clear: args.clear === true,
            });
            return {
                text: JSON.stringify(report, null, 2),
                isError: !report.ok,
            };
        },

        dispose() {
            attention?.stop();
            uiActionWaiters.length = 0;
            planReviewWaiters.length = 0;
            previewManager.dispose();
            terminalManager.dispose();
            browserManager.dispose();
        },
    };

    if (client.rpcHandlerManager) {
        client.rpcHandlerManager.registerHandler('ui-action-submit', (params) => hub.handleUiActionSubmit(params ?? {}));
        client.rpcHandlerManager.registerHandler('interactive-panel-get', (params) => hub.handleInteractivePanelGet(params ?? {}));
        client.rpcHandlerManager.registerHandler('plan-submit-review', (params) => hub.handlePlanSubmitReview(params ?? {}));
        client.rpcHandlerManager.registerHandler('worktree-status', async () => {
            if (isSharedRestricted() && !canUseSharedLinuxBwrapWorkspace()) return { isGitRepo: false, isWorktree: false };
            return getSessionWorktreeStatus(cwd, resolveWorktreeGitExec());
        });
        client.rpcHandlerManager.registerHandler('worktree-merge', async (params: { strategy?: 'merge' | 'ff-only' | 'squash'; base_ref?: string }) => {
            if (isSharedRestricted() && !canUseSharedLinuxBwrapWorkspace()) return { ok: false, error: 'Disabled on shared device sessions without Linux bwrap isolation' };
            const res = await runManageWorktree(cwd, {
                action: 'merge',
                strategy: params?.strategy ?? 'merge',
                ...(params?.base_ref ? { base_ref: params.base_ref } : {}),
            }, resolveWorktreeGitExec(), { confinedRoot: sharedConfinedRoot });
            return res.isError ? { ok: false, error: res.text } : { ok: true, result: JSON.parse(res.text) };
        });
        client.rpcHandlerManager.registerHandler('worktree-cleanup', async (params: { delete_branch?: boolean; force?: boolean }) => {
            if (isSharedRestricted() && !canUseSharedLinuxBwrapWorkspace()) return { ok: false, error: 'Disabled on shared device sessions without Linux bwrap isolation' };
            const res = await runManageWorktree(cwd, {
                action: 'cleanup',
                delete_branch: params?.delete_branch === true,
                force: params?.force === true,
            }, resolveWorktreeGitExec(), { confinedRoot: sharedConfinedRoot });
            return res.isError ? { ok: false, error: res.text } : { ok: true, result: JSON.parse(res.text) };
        });
        client.rpcHandlerManager.registerHandler('checkpoint-list', async (params: { limit?: number; missionId?: string }) => {
            if ((isSharedRestricted() && !canUseSharedLinuxBwrapCheckpoints()) || !checkpointStorageRoot) {
                return { ok: true, checkpoints: [] };
            }
            const missionId = resolveScopedMissionId(params?.missionId);
            return {
                ok: true,
                checkpoints: listWorkspaceCheckpoints(checkpointStorageRoot, client.sessionId, params?.limit ?? 30, {
                    ...(missionId ? { missionId } : {}),
                }),
            };
        });
        /**
         * Execution-side guard for user-initiated workspace write RPCs (from Web/App UI).
         * Always refuses group-bot sessions and enforces shared-device credential boundaries
         * (e.g. disabling git push / PR creation on shared hosts), while deliberately NOT
         * blocking manual user actions when the Agent is in `plan` or `read-only` mode.
         */
        const refuseUserWorkspaceWriteRpc = (action: string, { allowShared = true }: { allowShared?: boolean } = {}): { ok: false; error: string } | null => {
            if (options.isGroupBot === true) {
                return { ok: false, error: `Refused: ${action} is disabled in the read-only group chat sandbox.` };
            }
            if (!allowShared && isSharedRestricted()) {
                return { ok: false, error: `Refused: ${action} is disabled on shared device sessions.` };
            }
            return null;
        };
        const gitWorkflowContext = (): GitWorkflowContext => ({
            cwd,
            sharedRestricted: isSharedRestricted(),
            confinedRoot: sharedConfinedRoot,
            sharedTerminalEnv: options.sharedTerminalEnv,
            untrustedRepo: isSharedRestricted(),
            ...(options.missionHookRunner ? { missionHookRunner: options.missionHookRunner } : {}),
            ...(options.missionId ? { missionId: options.missionId } : {}),
        });
        client.rpcHandlerManager.registerHandler('checkpoint-create', async (params: { label?: string; reason?: string; missionId?: string; pinnedBaseline?: boolean }) => {
            const refused = refuseUserWorkspaceWriteRpc('checkpoint-create', { allowShared: canUseSharedLinuxBwrapCheckpoints() });
            if (refused) return refused;
            if (!checkpointStorageRoot) return { ok: false, error: 'Refused: isolated checkpoint storage unavailable.' };
            const missionId = resolveScopedMissionId(params?.missionId);
            return createWorkspaceCheckpoint(checkpointStorageRoot, client.sessionId, cwd, {
                label: params?.label,
                reason: params?.reason,
                ...(params?.pinnedBaseline === true ? { pinnedBaseline: true } : {}),
                ...(missionId ? { missionId } : {}),
                ...checkpointSandboxOpts(),
            });
        });
        client.rpcHandlerManager.registerHandler('checkpoint-diff', async (params: { id?: string; maxChars?: number; missionId?: string }) => {
            if (!params?.id) return { ok: false, error: 'Missing checkpoint id' };
            if ((isSharedRestricted() && !canUseSharedLinuxBwrapCheckpoints()) || !checkpointStorageRoot) {
                return { ok: false, error: 'Refused: checkpoint diff on shared hosts requires Linux bwrap isolation.' };
            }
            const missionId = resolveScopedMissionId(params?.missionId);
            return diffWorkspaceCheckpoint(checkpointStorageRoot, client.sessionId, cwd, params.id, params?.maxChars ?? 24_000, {
                ...(missionId ? { missionId } : {}),
                ...checkpointSandboxOpts(),
            });
        });
        client.rpcHandlerManager.registerHandler('checkpoint-restore', async (params: { id?: string; backupCurrent?: boolean; missionId?: string }) => {
            const refused = refuseUserWorkspaceWriteRpc('checkpoint-restore', { allowShared: canUseSharedLinuxBwrapCheckpoints() });
            if (refused) return refused;
            if (!checkpointStorageRoot) return { ok: false, error: 'Refused: isolated checkpoint storage unavailable.' };
            if (!params?.id) return { ok: false, error: 'Missing checkpoint id' };
            const missionId = resolveScopedMissionId(params?.missionId);
            return restoreWorkspaceCheckpoint(checkpointStorageRoot, client.sessionId, cwd, params.id, {
                backupCurrent: params?.backupCurrent !== false,
                ...(missionId ? { missionId } : {}),
                ...checkpointSandboxOpts(),
            });
        });
        client.rpcHandlerManager.registerHandler('git-revert-file', async (params: { path?: string }) => {
            const refused = refuseUserWorkspaceWriteRpc('git-revert-file', { allowShared: true });
            if (refused) return refused;
            if (!params?.path) return { ok: false, error: 'Missing file path' };
            return revertGitFile(cwd, params.path, checkpointSandboxOpts());
        });
        client.rpcHandlerManager.registerHandler('git-revert-hunk', async (params: { path?: string; patch?: string }) => {
            const refused = refuseUserWorkspaceWriteRpc('git-revert-hunk', { allowShared: true });
            if (refused) return refused;
            if (!params?.path || !params?.patch) return { ok: false, error: 'Missing path or patch' };
            return revertGitHunk(cwd, params.path, params.patch, checkpointSandboxOpts());
        });
        client.rpcHandlerManager.registerHandler('git-stage-file', async (params: { path?: string }) => {
            const refused = refuseUserWorkspaceWriteRpc('git-stage-file', { allowShared: true });
            if (refused) return refused;
            if (!params?.path) return { ok: false, error: 'Missing file path' };
            return stageGitFile(gitWorkflowContext(), params.path);
        });
        client.rpcHandlerManager.registerHandler('git-unstage-file', async (params: { path?: string }) => {
            const refused = refuseUserWorkspaceWriteRpc('git-unstage-file', { allowShared: true });
            if (refused) return refused;
            if (!params?.path) return { ok: false, error: 'Missing file path' };
            return unstageGitFile(gitWorkflowContext(), params.path);
        });
        client.rpcHandlerManager.registerHandler('git-stage-hunk', async (params: { path?: string; patch?: string }) => {
            const refused = refuseUserWorkspaceWriteRpc('git-stage-hunk', { allowShared: true });
            if (refused) return refused;
            if (!params?.path || !params?.patch) return { ok: false, error: 'Missing path or patch' };
            return stageOrUnstageGitHunk(gitWorkflowContext(), params.path, params.patch, false);
        });
        client.rpcHandlerManager.registerHandler('git-unstage-hunk', async (params: { path?: string; patch?: string }) => {
            const refused = refuseUserWorkspaceWriteRpc('git-unstage-hunk', { allowShared: true });
            if (refused) return refused;
            if (!params?.path || !params?.patch) return { ok: false, error: 'Missing path or patch' };
            return stageOrUnstageGitHunk(gitWorkflowContext(), params.path, params.patch, true);
        });
        client.rpcHandlerManager.registerHandler('git-commit-draft', async () => {
            return generateGitCommitDraft(gitWorkflowContext());
        });
        client.rpcHandlerManager.registerHandler('git-commit', async (params: { message?: string; skipHooks?: boolean }) => {
            const refused = refuseUserWorkspaceWriteRpc('git-commit', { allowShared: true });
            if (refused) return refused;
            return commitStagedChanges(gitWorkflowContext(), {
                message: params?.message ?? '',
                skipHooks: params?.skipHooks === true,
            });
        });
        client.rpcHandlerManager.registerHandler('git-push', async (params: { remote?: string; confirmProtectedBranch?: boolean }) => {
            const refused = refuseUserWorkspaceWriteRpc('git-push', { allowShared: false });
            if (refused) return refused;
            return pushCurrentBranch(gitWorkflowContext(), {
                remote: params?.remote,
                confirmProtectedBranch: params?.confirmProtectedBranch === true,
            });
        });
        client.rpcHandlerManager.registerHandler('git-pr-preview', async (params: { baseBranch?: string; remote?: string }) => {
            return previewGitPullRequest(gitWorkflowContext(), {
                baseBranch: params?.baseBranch,
                remote: params?.remote,
            });
        });
        client.rpcHandlerManager.registerHandler('git-pr-create', async (params: { title?: string; body?: string; baseBranch?: string; draft?: boolean }) => {
            const refused = refuseUserWorkspaceWriteRpc('git-pr-create', { allowShared: false });
            if (refused) return refused;
            return createGitPullRequest(gitWorkflowContext(), {
                title: params?.title ?? '',
                body: params?.body,
                baseBranch: params?.baseBranch,
                draft: params?.draft === true,
            });
        });
        // Live App Preview RPCs
        client.rpcHandlerManager.registerHandler('preview-status', async () => {
            return { ok: true, previews: previewManager.list() };
        });
        client.rpcHandlerManager.registerHandler('preview-start', async (params: {
            id?: string;
            title?: string;
            url?: string;
            port?: number;
            command?: string;
            viewport?: 'desktop' | 'mobile';
        }) => {
            const res = await previewManager.start(params ?? {});
            if (res.ok) syncPreviewMeta(res.preview);
            return res;
        });
        client.rpcHandlerManager.registerHandler('preview-inspect', async (params: {
            id?: string;
            path?: string;
            viewport?: 'desktop' | 'mobile';
            includeScreenshot?: boolean;
            includeElements?: boolean;
            includeLogs?: boolean;
        }) => {
            const snap = await previewManager.inspect({
                id: params?.id,
                path: params?.path,
                viewport: params?.viewport,
                includeScreenshot: params?.includeScreenshot !== false,
                includeElements: params?.includeElements !== false,
                includeLogs: params?.includeLogs !== false,
            });
            const active = previewManager.getActive(params?.id);
            if (active) syncPreviewMeta(active);
            return snap;
        });
        client.rpcHandlerManager.registerHandler('preview-stop', async (params: { id?: string }) => {
            const res = previewManager.stop(params?.id);
            syncPreviewMeta(previewManager.getActive());
            return res;
        });
        client.rpcHandlerManager.registerHandler('preview-element-feedback', async (params: any) => {
            const receipt = createPreviewFeedbackReceipt(params ?? {});
            if (!receipt) return { ok: false, error: 'Missing feedback comment' };
            return { ok: true, receipt };
        });
        // Shared PTY Terminal RPCs (strictly confined to isolated workspace on sharedDevice)
        client.rpcHandlerManager.registerHandler('terminal-open', async (params: {
            id?: string;
            title?: string;
            command?: string;
            cwd?: string;
            cols?: number;
            rows?: number;
        }) => {
            return terminalManager.open(params ?? {});
        });
        client.rpcHandlerManager.registerHandler('terminal-poll', async (params: { terminalId?: string; cursor?: number }) => {
            return terminalManager.poll(params?.terminalId, typeof params?.cursor === 'number' ? params.cursor : 0);
        });
        client.rpcHandlerManager.registerHandler('terminal-write', async (params: { terminalId?: string; input?: string }) => {
            if (typeof params?.input !== 'string') return { ok: false, error: 'Missing input' };
            return terminalManager.write(params.terminalId, params.input);
        });
        client.rpcHandlerManager.registerHandler('terminal-resize', async (params: { terminalId?: string; cols?: number; rows?: number }) => {
            return terminalManager.resize(params?.terminalId, params?.cols ?? 100, params?.rows ?? 28);
        });
        client.rpcHandlerManager.registerHandler('terminal-handoff-complete', async (params: { terminalId?: string; note?: string }) => {
            return terminalManager.completeHandoff(params?.terminalId, params?.note);
        });
        client.rpcHandlerManager.registerHandler('terminal-close', async (params: { terminalId?: string }) => {
            return terminalManager.close(params?.terminalId);
        });
        // Interactive Remote Browser Handoff RPCs (bound strictly to the account's isolated Chrome)
        client.rpcHandlerManager.registerHandler('browser-handoff-start', async (params: {
            url?: string;
            reason?: string;
            waitForHandoff?: boolean;
            includeInitialFrame?: boolean;
            format?: 'jpeg' | 'webp';
            quality?: number;
        }) => {
            return browserManager.start(params ?? {});
        });
        client.rpcHandlerManager.registerHandler('browser-handoff-status', async () => {
            return browserManager.status();
        });
        client.rpcHandlerManager.registerHandler('browser-handoff-frame', async (params: {
            format?: 'jpeg' | 'webp';
            quality?: number;
            ifNoneMatch?: string;
            forceRefreshTabs?: boolean;
        }) => {
            return browserManager.captureFrame(params ?? {});
        });
        client.rpcHandlerManager.registerHandler('browser-handoff-input', async (params: BrowserHandoffInputAction) => {
            if (!params || typeof params !== 'object' || typeof params.type !== 'string') {
                return { ok: false, error: 'Invalid input action' };
            }
            return browserManager.dispatchInput(params);
        });
        client.rpcHandlerManager.registerHandler('browser-handoff-inspect', async (params: { x?: number; y?: number }) => {
            const x = typeof params?.x === 'number' ? params.x : NaN;
            const y = typeof params?.y === 'number' ? params.y : NaN;
            if (!Number.isFinite(x) || !Number.isFinite(y)) {
                return { ok: false, error: 'Invalid inspect coordinates' };
            }
            return browserManager.inspectElementAtPoint(x, y);
        });
        client.rpcHandlerManager.registerHandler('browser-handoff-complete', async (params: { note?: string }) => {
            return browserManager.completeHandoff(params?.note);
        });
        client.rpcHandlerManager.registerHandler('browser-handoff-close', async () => {
            return browserManager.close();
        });
    }

    return hub;
}
