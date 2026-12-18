import { z } from 'zod';

/**
 * Generic Agent Workspace MCP tools shared across Antigravity, Claude Code, and Codex.
 * Covers bidirectional interactive panels, isolated Git worktree lifecycle, and structured plan review.
 */
export const WORKSPACE_TOOL_NAMES = [
    'present_interactive_panel',
    'await_ui_action',
    'manage_worktree',
    'submit_plan',
    'await_plan_review',
    'create_checkpoint',
    'list_checkpoints',
    'diff_checkpoint',
    'restore_checkpoint',
    'post_review_item',
    'list_review_items',
    'resolve_review_item',
    'preview_start',
    'preview_stop',
    'preview_status',
    'preview_inspect',
    'request_terminal_handoff',
    'terminal_read',
    'terminal_send',
    'terminal_close',
    'request_browser_handoff',
    'browser_inspect_diagnostics',
] as const;

export type WorkspaceToolName = typeof WORKSPACE_TOOL_NAMES[number];

/**
 * Workspace tools that spawn processes, write the workspace, drive a terminal or a browser.
 * They are never registered for a group-bot read-only sandbox, never pre-approved outside
 * bypass/yolo, and refused in plan mode. Everything else in WORKSPACE_TOOL_NAMES is read-only or UI.
 */
export const WORKSPACE_MUTATING_TOOL_NAMES = [
    'preview_start',
    'preview_stop',
    'request_terminal_handoff',
    'terminal_send',
    'terminal_close',
    'manage_worktree',
    'create_checkpoint',
    'restore_checkpoint',
    'request_browser_handoff',
    'browser_inspect_diagnostics',
] as const satisfies readonly WorkspaceToolName[];

export type WorkspaceMutatingToolName = typeof WORKSPACE_MUTATING_TOOL_NAMES[number];

export function isWorkspaceMutatingTool(name: string): name is WorkspaceMutatingToolName {
    return (WORKSPACE_MUTATING_TOOL_NAMES as readonly string[]).includes(name);
}

export const presentInteractivePanelSchema = {
    id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/).optional()
        .describe('Stable panel identifier (default: "panel-main"). Reuse the same id to update the pinned panel in place without spamming the chat timeline.'),
    title: z.string().min(1).max(120)
        .describe('Short title displayed in the Web split panel header.'),
    html: z.string().optional()
        .describe('Self-contained HTML document (under 200 KB) rendered in the sandboxed panel. Call window.lmc.submit(action, payload, label?) from button/form handlers to return structured user input to the agent. Required unless mode is "close".'),
    mode: z.enum(['open', 'update', 'close']).optional()
        .describe('open (default): open or replace the panel; update: refresh HTML in place; close: dismiss the panel.'),
    actions_hint: z.string().max(200).optional()
        .describe('Optional one-line hint shown above the panel telling the user what to review or click.'),
};

export const awaitUiActionSchema = {
    panel_id: z.string().min(1).max(48).optional()
        .describe('Optional panel id to match; omit to accept the next submission from any interactive panel in this session.'),
    timeout_seconds: z.number().int().min(5).max(600).optional()
        .describe('Maximum seconds to wait for the user to submit an interactive action (default 120, max 600).'),
};

export const manageWorktreeSchema = {
    action: z.enum(['create', 'list', 'diff', 'merge', 'cleanup'])
        .describe('Git worktree lifecycle operation: create an isolated worktree, list worktrees, inspect diff/status, merge a branch back, or remove a worktree.'),
    repo: z.string().optional()
        .describe('Path inside the target Git repository (defaults to this session cwd).'),
    name: z.string().max(64).optional()
        .describe('Short worktree slug (for create, e.g. "feat-auth"). Defaults to a generated unique slug.'),
    branch: z.string().max(120).optional()
        .describe('Branch name (for create/diff/merge/cleanup). On create defaults to "lmc/wt/<name>".'),
    base_ref: z.string().max(120).optional()
        .describe('Base commit/branch ref (for create/diff/merge; defaults to HEAD or current branch).'),
    worktree_path: z.string().optional()
        .describe('Explicit worktree directory path (for diff/cleanup).'),
    strategy: z.enum(['merge', 'ff-only', 'squash']).optional()
        .describe('Merge strategy for action="merge" (default: "merge").'),
    delete_branch: z.boolean().optional()
        .describe('When cleaning up a worktree, also delete its branch (default: false).'),
    force: z.boolean().optional()
        .describe('Force removal of a dirty worktree or unmerged branch on cleanup (default: false).'),
    skip_setup: z.boolean().optional()
        .describe('Skip automatic yulor.yaml copyFiles/symlinkFiles/scripts.setup after action="create" (default: false).'),
    skip_teardown: z.boolean().optional()
        .describe('Skip yulor.yaml scripts.teardown before action="cleanup" (default: false).'),
    max_chars: z.number().int().min(1000).max(64000).optional()
        .describe('Maximum diff characters returned by action="diff" (default: 24000).'),
};

export const submitPlanSectionSchema = z.object({
    id: z.string().min(1).max(48).optional().describe('Stable step/section identifier (auto-assigned if omitted).'),
    title: z.string().min(1).max(160).describe('Concise step or section title.'),
    detail: z.string().max(4000).optional().describe('Implementation details, rules, or rationale for this step.'),
    files: z.array(z.string().max(260)).max(30).optional().describe('Files expected to be modified or created in this step.'),
    risk: z.enum(['low', 'medium', 'high']).optional().describe('Estimated risk level of this step.'),
});

export const submitPlanSchema = {
    id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/).optional()
        .describe('Stable plan identifier (default: "plan-main"). Reusing the same id increments its version number.'),
    title: z.string().min(1).max(160).describe('Title of the proposed implementation or review plan.'),
    summary: z.string().min(1).max(2000).describe('High-level goal, scope, and design summary.'),
    sections: z.array(submitPlanSectionSchema).min(1).max(40)
        .describe('Ordered list of concrete steps/sections that the user can annotate individually in the Web Plan Review pane.'),
    verification: z.array(z.string().max(400)).max(20).optional()
        .describe('Explicit acceptance and verification checks to run before completion.'),
};

export const awaitPlanReviewSchema = {
    plan_id: z.string().min(1).max(48).optional()
        .describe('Optional plan id to match (defaults to the currently active plan).'),
    timeout_seconds: z.number().int().min(5).max(600).optional()
        .describe('Maximum seconds to wait for user approval or inline annotations (default 180, max 600).'),
};

export const createCheckpointSchema = {
    label: z.string().min(1).max(120).optional()
        .describe('Human-readable label describing the state before an edit or refactor (e.g. "Before auth refactor").'),
    reason: z.string().max(240).optional()
        .describe('Optional short note explaining why this checkpoint was created.'),
};

export const listCheckpointsSchema = {
    limit: z.number().int().min(1).max(50).optional()
        .describe('Maximum checkpoints to return (default 20, max 50), newest first.'),
};

export const diffCheckpointSchema = {
    id: z.string().min(1).max(64)
        .describe('Checkpoint id returned by create_checkpoint or list_checkpoints.'),
    max_chars: z.number().int().min(1000).max(64000).optional()
        .describe('Maximum unified diff characters to return (default 24000).'),
};

export const restoreCheckpointSchema = {
    id: z.string().min(1).max(64)
        .describe('Checkpoint id to rewind workspace files back to.'),
    backup_current: z.boolean().optional()
        .describe('Automatically save a safety backup checkpoint of the current working tree before rewinding (default true).'),
};

export const postReviewItemSchema = {
    title: z.string().min(1).max(160)
        .describe('Concise title shown in the user\'s cross-session Review Queue inbox.'),
    summary: z.string().min(1).max(2000)
        .describe('What changed, what needs a human decision, and any key caveats or test receipts.'),
    kind: z.enum(['plan', 'diff', 'routine', 'alert', 'approval']).optional()
        .describe('Item category (default: "approval").'),
    priority: z.enum(['low', 'normal', 'high']).optional()
        .describe('Priority badge (default: "normal").'),
    session_id: z.string().min(1).max(128).optional()
        .describe('Target session id to jump to when clicked (defaults to the current session).'),
    action_hint: z.string().max(240).optional()
        .describe('Short suggested next action shown as a subtle footer hint.'),
};

export const listReviewItemsSchema = {
    status: z.enum(['open', 'approved', 'dismissed', 'all']).optional()
        .describe('Filter review items by status (default: "open").'),
    limit: z.number().int().min(1).max(50).optional()
        .describe('Maximum items to return (default 20).'),
};

export const resolveReviewItemSchema = {
    id: z.string().min(1).max(64)
        .describe('Review item id to approve or dismiss.'),
    status: z.enum(['approved', 'dismissed'])
        .describe('Resolution state.'),
    note: z.string().max(1000).optional()
        .describe('Optional resolution comment.'),
};

export const previewStartSchema = {
    id: z.string().min(1).max(48).optional()
        .describe('Stable preview id (default: "preview-main").'),
    title: z.string().min(1).max(120).optional()
        .describe('Display title shown in the Web Live Preview tab.'),
    url: z.string().max(500).optional()
        .describe('Target preview URL (e.g. "http://127.0.0.1:3000"). Either url or port is required.'),
    port: z.number().int().min(1).max(65535).optional()
        .describe('Localhost port shortcut (expanded to http://127.0.0.1:<port>/).'),
    command: z.string().max(500).optional()
        .describe('Optional dev server command to launch and manage for the lifetime of the preview (e.g. "npm run dev").'),
    cwd: z.string().max(500).optional()
        .describe('Optional working directory for command (defaults to session cwd).'),
    viewport: z.enum(['desktop', 'mobile']).optional()
        .describe('Initial preview viewport preset (default: "desktop").'),
};

export const previewStopSchema = {
    id: z.string().min(1).max(48).optional()
        .describe('Preview id to stop (omit to stop all previews in this session).'),
};

export const previewStatusSchema = {};

export const previewInspectSchema = {
    id: z.string().min(1).max(48).optional()
        .describe('Preview id to inspect (defaults to active preview).'),
    path: z.string().max(300).optional()
        .describe('Optional route path relative to the preview base URL (e.g. "/settings").'),
    viewport: z.enum(['desktop', 'mobile']).optional()
        .describe('Viewport preset for capture ("desktop" 1280x800 or "mobile" 390x844).'),
    include_screenshot: z.boolean().optional()
        .describe('Include base64 JPEG visual capture when headless Chromium is available (default false in MCP text response to save tokens; Web UI requests screenshots automatically).'),
    include_elements: z.boolean().optional()
        .describe('Collect visible interactive DOM element selectors and bounding boxes (default true).'),
    include_logs: z.boolean().optional()
        .describe('Include recent managed dev server logs (default true).'),
};

export const requestTerminalHandoffSchema = {
    id: z.string().min(1).max(48).optional()
        .describe('Stable terminal id (auto-generated if omitted).'),
    title: z.string().min(1).max(120).optional()
        .describe('Title displayed in the Web Shared Terminal tab.'),
    command: z.string().max(500).optional()
        .describe('Optional command to run inside the interactive PTY (omit for an interactive login shell).'),
    cwd: z.string().max(500).optional()
        .describe('Working directory for the terminal (defaults to session cwd).'),
    reason: z.string().max(400).optional()
        .describe('Why human interaction is requested (e.g. "Complete browser/CLI OAuth or 2FA login, then click Hand back to Agent").'),
    cols: z.number().int().min(40).max(240).optional()
        .describe('Initial PTY column width (default 100).'),
    rows: z.number().int().min(10).max(80).optional()
        .describe('Initial PTY row height (default 28).'),
    wait_for_handoff: z.boolean().optional()
        .describe('If true, pause until the user clicks "Hand back to Agent" in the Web terminal (default true).'),
    timeout_seconds: z.number().int().min(5).max(600).optional()
        .describe('Maximum seconds to wait when wait_for_handoff is true (default 180, max 600).'),
};

export const terminalReadSchema = {
    terminal_id: z.string().min(1).max(48).optional()
        .describe('Terminal id (defaults to active terminal in this session).'),
    tail_lines: z.number().int().min(10).max(400).optional()
        .describe('Number of trailing ANSI-stripped output lines to return (default 80).'),
};

export const terminalSendSchema = {
    terminal_id: z.string().min(1).max(48).optional()
        .describe('Terminal id (defaults to active terminal).'),
    input: z.string().min(1).max(4000)
        .describe('Text or control sequence to send to the interactive PTY (append "\\n" to press Enter, or "\\u0003" for Ctrl+C).'),
};

export const terminalCloseSchema = {
    terminal_id: z.string().min(1).max(48).optional()
        .describe('Terminal id to terminate and close (omit to close all terminals in this session).'),
};

export const requestBrowserHandoffSchema = {
    url: z.string().max(2048).optional()
        .describe('Optional http/https URL to open in the user\'s isolated persistent browser before handing control over.'),
    reason: z.string().max(300).optional()
        .describe('Short human-facing reason shown in the Web remote browser banner (e.g. "Please scan QR code or sign in to continue").'),
    wait_for_handoff: z.boolean().optional()
        .describe('If true (default), pause until the user finishes signing in and clicks "Hand back to Agent".'),
    timeout_seconds: z.number().int().min(15).max(900).optional()
        .describe('Synchronous wait slice in seconds when wait_for_handoff is true (default 45, capped at 50 per MCP call to prevent client RPC timeouts; browser stays open in awaiting_handoff state if user is still signing in).'),
};

export const browserInspectDiagnosticsSchema = {
    url: z.string().max(2048).optional()
        .describe('Optional http/https URL to navigate to in the user\'s isolated persistent browser before collecting diagnostics.'),
    wait_ms: z.number().int().min(0).max(15000).optional()
        .describe('Optional settle wait in milliseconds after attaching/navigating (default: 1500 when url is provided, 250 otherwise; max 15000).'),
    slow_threshold_ms: z.number().int().min(100).max(60000).optional()
        .describe('Latency threshold in ms to flag slow network requests (default 1500).'),
    include_passed_requests: z.boolean().optional()
        .describe('Include recent successful (2xx/3xx) requests in addition to failed and slow requests (default false).'),
    clear: z.boolean().optional()
        .describe('Clear buffered console/network diagnostics after returning this snapshot (default false).'),
};

export const WORKSPACE_TOOL_DEFS: Record<
    WorkspaceToolName,
    { title: string; description: string; inputSchema: Record<string, z.ZodTypeAny> }
> = {
    present_interactive_panel: {
        title: 'Present Or Update Interactive Panel',
        description: 'Open, update in place, or close a live bidirectional interactive HTML panel in the user\'s Web split pane (supporting checklists, forms, comparisons, and approval boards). Inside the HTML, call window.lmc.submit(action, payload, label?) when the user clicks a submit/confirm button so structured selections are returned directly to you.',
        inputSchema: presentInteractivePanelSchema,
    },
    await_ui_action: {
        title: 'Await User Interactive Panel Submission',
        description: 'Wait for the user to click a submission button inside an interactive panel opened via present_interactive_panel (or an inline lmc-ui block). Returns the structured action, label, and JSON payload as soon as the user confirms.',
        inputSchema: awaitUiActionSchema,
    },
    manage_worktree: {
        title: 'Manage Isolated Git Worktrees',
        description: 'Create, list, inspect diff/status, merge, or clean up isolated Git worktrees so parallel tasks or workers never collide on the same working directory. Automatically applies repo-root yulor.yaml (copyFiles, symlinkFiles, scripts.setup / scripts.teardown) when present.',
        inputSchema: manageWorktreeSchema,
    },
    submit_plan: {
        title: 'Submit Structured Plan For Inline Review',
        description: 'Publish or revise a structured implementation plan with steps, touched files, risk levels, and verification checks into the user\'s Web Plan Review panel, where the user can attach inline per-step annotations and either approve execution or request targeted revisions.',
        inputSchema: submitPlanSchema,
    },
    await_plan_review: {
        title: 'Await Structured Plan Review Decision',
        description: 'Wait for the user to approve or request changes (with per-section inline annotations) on the active plan submitted via submit_plan.',
        inputSchema: awaitPlanReviewSchema,
    },
    create_checkpoint: {
        title: 'Create Workspace File Checkpoint',
        description: 'Capture a lossless file-level snapshot of the current workspace (including tracked and untracked files in Git repos without polluting branches or git stash, or a bounded file copy in non-Git directories) so you or the user can inspect diffs or rewind cleanly.',
        inputSchema: createCheckpointSchema,
    },
    list_checkpoints: {
        title: 'List Workspace Checkpoints',
        description: 'List previously recorded workspace checkpoints for this session, newest first.',
        inputSchema: listCheckpointsSchema,
    },
    diff_checkpoint: {
        title: 'Diff Workspace Against Checkpoint',
        description: 'Show a file summary and unified diff comparing a saved checkpoint against the current workspace working tree.',
        inputSchema: diffCheckpointSchema,
    },
    restore_checkpoint: {
        title: 'Restore Workspace Checkpoint',
        description: 'Rewind workspace files back to a previously saved checkpoint without changing the current Git branch or HEAD. By default saves an automatic safety backup checkpoint of the current tree first.',
        inputSchema: restoreCheckpointSchema,
    },
    post_review_item: {
        title: 'Post Item To Cross-Session Review Queue',
        description: 'Publish an actionable approval, diff review, plan review, routine result, or alert to the user\'s global Web Review Queue inbox so async results across sessions and machines surface in one place.',
        inputSchema: postReviewItemSchema,
    },
    list_review_items: {
        title: 'List Cross-Session Review Queue Items',
        description: 'List pending or resolved items in the Review Queue inbox for the current context scope.',
        inputSchema: listReviewItemsSchema,
    },
    resolve_review_item: {
        title: 'Resolve Review Queue Item',
        description: 'Mark a Review Queue inbox item as approved or dismissed with an optional note.',
        inputSchema: resolveReviewItemSchema,
    },
    preview_start: {
        title: 'Start Or Attach Live App Preview',
        description: 'Attach a running localhost dev server (or launch a managed preview command) and surface it in the user\'s Web Live Preview pane with viewport switching, live inspection, and click-to-annotate visual element feedback.',
        inputSchema: previewStartSchema,
    },
    preview_stop: {
        title: 'Stop Live App Preview',
        description: 'Stop a live preview session and terminate its managed dev server process if any.',
        inputSchema: previewStopSchema,
    },
    preview_status: {
        title: 'Get Live App Preview Status',
        description: 'List active live app previews in this session along with their URL, viewport, and error counters.',
        inputSchema: previewStatusSchema,
    },
    preview_inspect: {
        title: 'Inspect Live App Preview DOM, Console & Network',
        description: 'Capture live HTTP status, visible interactive DOM element selectors/bounds, browser console errors, network failures, and recent dev server logs from the active preview.',
        inputSchema: previewInspectSchema,
    },
    request_terminal_handoff: {
        title: 'Open Shared PTY Terminal For Human-Agent Handoff',
        description: 'Open an interactive native PTY terminal shared live with the user\'s Web workspace (ideal for OAuth logins, 2FA, interactive wizards, or manual debugging), optionally waiting until the user hands control back to the agent.',
        inputSchema: requestTerminalHandoffSchema,
    },
    terminal_read: {
        title: 'Read Shared Terminal Output',
        description: 'Read recent ANSI-stripped output and live status from the active shared PTY terminal in this session.',
        inputSchema: terminalReadSchema,
    },
    terminal_send: {
        title: 'Send Input To Shared Terminal',
        description: 'Write commands, responses, or control sequences into the active shared PTY terminal.',
        inputSchema: terminalSendSchema,
    },
    terminal_close: {
        title: 'Close Shared PTY Terminal',
        description: 'Terminate and clean up a shared PTY terminal in this session.',
        inputSchema: terminalCloseSchema,
    },
    request_browser_handoff: {
        title: 'Request Interactive Remote Browser Handoff For Sign-In',
        description: 'Open the user\'s isolated persistent Chrome browser live inside the Yulor Web split pane so the user can directly scan a QR code, enter credentials/2FA, or complete sign-in without ever typing passwords into chat. Cookies persist in that user\'s isolated browser profile.',
        inputSchema: requestBrowserHandoffSchema,
    },
    browser_inspect_diagnostics: {
        title: 'Inspect Isolated Browser Console Errors & Network 4xx/5xx Diagnostics',
        description: 'Capture live QA diagnostics from the user\'s isolated persistent Chrome tab: uncaught JS/console errors, failed HTTP 4xx/5xx or aborted requests, slow API calls (with query secrets stripped), and pass/fail summary. Use after driving flows with yulor-browser for E2E verification.',
        inputSchema: browserInspectDiagnosticsSchema,
    },
};
