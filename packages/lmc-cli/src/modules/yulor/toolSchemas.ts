import { GROUP_RESOURCE_ACTIONS, GROUP_ROOM_ACTIONS, GROUP_SPECIALIST_ACTIONS } from './groupActions';
import { collabRoomTool } from './collabRoom';
import { z } from 'zod';
import { AgentPersonaIconSchema, ShellSkinConfigSchema } from 'lmc-wire';

export const specialistEffectKey = z.string().trim().regex(/^[a-zA-Z0-9._:/-]{1,80}$/)
    .refine(value => !/(?:\/\/|\.\.|^(?:[a-z]:\/|\/)|\b(?:sk-|ghp_)|(?:token|secret|authorization|password|api[-_]?key):)/i.test(value));
export const specialistCheckpoint = z.object({
    id: specialistEffectKey,
    stage: z.string().trim().min(1).max(60)
        .describe('Use a short, human-readable Chinese stage name (4–12 Chinese characters), e.g. 检索日志、核验数据、生成交付物. Avoid snake_case identifiers.'),
    summary: z.string().trim().min(1).max(240),
    artifactRefs: z.array(z.union([specialistEffectKey, z.string().regex(/^\/saved-files\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i)])).max(4).optional(),
}).strict();

export const hrCreationArgs = z.object({
    name: z.string().trim().min(2).max(48),
    role_title: z.string().trim().min(2).max(48),
    description: z.string().trim().min(2).max(800),
    business_line: z.enum(['general', 'domestic', 'overseas']).optional(),
    share_tier: z.enum(['exclusive', 'department', 'public']).optional(),
    memory_scope: z.enum(['personal_only', 'department_readonly', 'public_shared_only']).optional(),
    system_instructions: z.string().trim().min(1).max(3000),
    sample_prompt: z.string().trim().max(160).optional(),
    icon: z.enum(['analytics', 'shield', 'code', 'document', 'radar', 'sparkles', 'rocket', 'megaphone', 'layers', 'pulse']).optional(),
    accent_color: z.string().regex(/^#[a-fA-F0-9]{6}$/).optional(),
    permission_mode: z.enum(['yolo', 'default', 'read-only']).optional(),
    poster_file: z.string().regex(/^[a-f0-9]{24,64}\.(png|jpg|webp)$/).nullable().optional(),
    machine_id: z.string().regex(/^[A-Za-z0-9._-]{1,191}$/).optional(),
    allowed_marketplace_item_ids: z.array(z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/)).max(40).optional(),
    department_ids: z.array(z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(40).optional(),
    duplicate_check_summary: z.string().trim().min(10).max(500).describe('Existing roles checked and why reuse or upgrade is insufficient.'),
}).strict();
export type HrCreationArgs = z.infer<typeof hrCreationArgs>;

export const YULOR_COMMON_TOOL_NAMES = [
    'get_quota_status',
    'list_machines',
    'send_notification',
    'get_workspace_recap',
    'get_reflect_recap',
    'search_sessions',
    'list_published_files',
    'manage_routines',
    'list_marketplace',
    'manage_extensions',
    'run_workflow',
    'manage_lan_ssh',
    'lan_companion',
    'manage_missions',
    'manage_feedback',
    'manage_shop_workshop',
    'team_liaison',
    'team_specialist',
    'collab_room',
    'executive_intel_search',
    'resource_hub_sync',
] as const;

export const YULOR_ADMIN_TOOL_NAMES = [
    'admin_manage_marketplace',
    'admin_manage_members',
] as const;

/**
 * Yulor platform, routine, and admin-governance MCP tools.
 * Shared identically by the HTTP Happy MCP server and the Codex/Agy STDIO bridge.
 */
export const YULOR_PLATFORM_TOOL_NAMES = [
    ...YULOR_COMMON_TOOL_NAMES,
    ...YULOR_ADMIN_TOOL_NAMES,
] as const;

export type YulorPlatformToolName = typeof YULOR_PLATFORM_TOOL_NAMES[number];

export type YulorActorRole = 'admin' | 'member';

export const YULOR_ACCOUNT_TOKEN_TOOL_NAMES = [
    'list_marketplace',
    'manage_extensions',
    'run_workflow',
    'manage_lan_ssh',
    'lan_companion',
    'manage_missions',
    'manage_feedback',
    'manage_shop_workshop',
    'team_liaison',
    'team_specialist',
    'collab_room',
    'executive_intel_search',
    'resource_hub_sync',
] as const;

/**
 * Return the exact subset of Yulor MCP tool names visible to the current session role.
 * Team members (shared-device sessions) never see admin governance tools.
 */
export function getYulorToolNamesForActor(opts: {
    role: YulorActorRole;
    includeAdmin?: boolean;
    excludeAccountTools?: boolean;
}): YulorPlatformToolName[] {
    const excluded = opts.excludeAccountTools ? new Set<string>(YULOR_ACCOUNT_TOKEN_TOOL_NAMES) : null;
    const names: YulorPlatformToolName[] = YULOR_COMMON_TOOL_NAMES.filter((name) => !excluded?.has(name));
    const allowAdmin = opts.role === 'admin' && (opts.includeAdmin ?? true);
    if (allowAdmin) {
        names.push(...YULOR_ADMIN_TOOL_NAMES);
    }
    return names;
}

export const getQuotaStatusSchema = {
    include_usage_hours: z.number().int().min(1).max(720).optional()
        .describe('Optional lookback window in hours (1–720, default 24) to also summarize server token/cost usage from /v1/usage/query.'),
    force_refresh: z.boolean().optional()
        .describe('Force a fresh local quota sample when running on the quota-source machine.'),
};

export const listMachinesSchema = {
    include_offline: z.boolean().optional()
        .describe('Include offline machines in the result (default true).'),
};

export const sendNotificationSchema = {
    title: z.string().min(1).max(200).describe('Short notification title shown on phone/desktop.'),
    body: z.string().min(1).max(500).describe('Concise notification message body.'),
    kind: z.enum(['done', 'permission', 'question']).optional()
        .describe('Notification kind (default: done). Use permission/question when user action is required.'),
    session_id: z.string().min(1).max(128).optional()
        .describe('Target session id to associate with the notification (defaults to current session).'),
};

export const getWorkspaceRecapSchema = {
    hours: z.number().int().min(1).max(168).optional()
        .describe('Lookback window in hours (1–168, default 24) for usage and activity aggregation.'),
};

export const getReflectRecapSchema = {
    range_days: z.enum(['7', '30', 'all']).optional()
        .describe('Reflection lookback range matching the Yulor Reflect dialog: 7 (default), 30, or all.'),
};

export const searchSessionsSchema = {
    query: z.string().max(120).optional()
        .describe('Optional keyword to match session title, machine, or summary (case-insensitive).'),
    machine_id: z.string().max(128).optional()
        .describe('Optional machine ID filter.'),
    limit: z.number().int().min(1).max(100).optional()
        .describe('Maximum number of matching sessions to return (default 25, max 100).'),
    include_inactive: z.boolean().optional()
        .describe('Also match ended or archived sessions (default true). Set false for live sessions only.'),
};

/** Agent-mail session listing, declared once for the HTTP server and the Codex/Agy STDIO bridge. */
export const LIST_SESSIONS_TOOL_DEF = {
    title: 'List Agent Sessions',
    description: 'List the other live agent sessions (plus your archived reusable workers) on this account, so one can be written to with send_to_session or woken via spawn_worker. Pass include_inactive to also see ended or archived sessions, whose transcripts read_session_transcript can open.',
    inputSchema: {
        include_inactive: z.boolean().optional()
            .describe('Also list ended or archived sessions, each line marked [active] or [inactive] with its last update time (default false).'),
    },
};

export const listMarketplaceSchema = {
    kind: z.enum(['mcp', 'skill', 'workflow', 'context']).optional()
        .describe('Filter by capability kind: mcp, skill, workflow, or context (pinned context); omit for all.'),
    query: z.string().max(120).optional()
        .describe('Optional search query matching name, id, slug, or description.'),
    only_enabled: z.boolean().optional()
        .describe('When true, return only currently enabled items.'),
};

export const manageExtensionsSchema = {
    action: z.enum([
        'enable',
        'disable',
        'configure',
        'probe',
        'create_custom',
        'update_custom',
        'delete_custom',
        'list_versions',
        'rollback',
        'oauth_status',
        'oauth_start',
        'oauth_disconnect',
    ]).describe('Manage this account\'s Marketplace subscriptions or personal custom MCPs (HTTP/SSE or Stdio), Skills, Workflows, and Pinned Contexts (`kind: "context"`). Use `probe` with `item_id` for a live MCP handshake check (also auto-detects OAuth 2.0 servers). Use `list_versions`/`rollback` to inspect or restore capability version history. Use `oauth_status`/`oauth_start`/`oauth_disconnect` to manage standard remote MCP OAuth 2.0 authorization with server-side automatic refresh. Admin-locked items cannot be disabled.'),
    item_id: z.string().min(1).max(64).optional()
        .describe('Marketplace item ID (required for all actions except create_custom).'),
    config: z.record(z.string(), z.string()).optional()
        .describe('Non-secret configuration key/value pairs (for enable/configure).'),
    secrets: z.record(z.string(), z.string()).optional()
        .describe('Write-only personal secret field updates (sealed encrypted at rest; never echoed back).'),
    payload: z.record(z.string(), z.unknown()).optional()
        .describe('Custom item payload for create_custom / update_custom (or optional OAuth start options { scopes?, clientId?, clientSecret? } for oauth_start). Strict custom fields: { kind: "mcp"|"skill"|"workflow"|"context", name, description?, category?, enabled?, changeNote?, mcp?: { serverName (lowercase a-z0-9_-), transport: "http"|"sse"|"stdio", url?, headers?, command?, args?, env?, fields?: [], oauth?: { mode?: "none"|"auto"|"oauth2", scopes?: string[], clientId?: string } }, skill?: { slug, content, tags? }, workflow?: { slug, slashCommand, content, inputs?: [], requiredMcps?: [], requiredSkills?: [] }, context?: { slug, content, tags?, injectionMode?: "always_on"|"skill_index", triggerHint?, coreRule? }, secretValues?: Record<string,string> }. For long Pinned Contexts (>4 KB), prefer `injectionMode: "skill_index"` with concise `triggerHint` and optional `coreRule` so full text materializes as a native Skill while only a tiny routing index stays always-on.'),
    version: z.number().int().min(1).max(10_000).optional()
        .describe('Target version number to restore (required for rollback).'),
    change_note: z.string().trim().max(240).optional()
        .describe('Optional release/change note recorded when updating or rolling back a capability.'),
    source: z.enum(['custom', 'community']).optional()
        .describe('Optional source scope hint for list_versions (defaults to personal custom first, then community).'),
};

export const runWorkflowSchema = {
    workflow: z.string().min(1).max(64)
        .describe('Workflow item ID, slug, or slash command (e.g. "daily-recap", "code-review", "prd-to-spec").'),
    inputs: z.record(z.string(), z.string()).optional()
        .describe('Optional input values to fill workflow {{placeholder}} variables.'),
};

export const manageLanSshSchema = {
    action: z.enum(['status', 'get_setup_command', 'test_and_save', 'remove', 'install_companion', 'companion_status', 'uninstall_companion'])
        .describe('Manage personal multi-PC passwordless SSH devices & optional zero-credential Yulor Companion: status (show public key, saved aliases & Companion state), get_setup_command (returns Yulor Connect desktop helper download URLs + pairingCode/pairingUri plus copy-paste OS OpenSSH fallback script), test_and_save (verify SSH and save alias), remove (delete alias), install_companion (one-click push & start zero-credential Yulor Companion over SSH in the member\'s interactive desktop session; zero AI credentials, zero Yulor reverse-proxy), companion_status (check live Companion health), uninstall_companion (stop & remove Companion cleanly over SSH).'),
    machine_id: z.string().regex(/^[\w-]{1,191}$/).optional()
        .describe('Optional host machine ID (defaults to the current session\'s host machine).'),
    os: z.enum(['windows', 'macos', 'linux']).optional()
        .describe('Target personal computer OS for get_setup_command or test_and_save (default: windows).'),
    alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/).optional()
        .describe('Short SSH alias (e.g. "my-pc", "office-win", "linux-dev"), required for test_and_save, remove, install_companion, companion_status, and uninstall_companion.'),
    host: z.string().trim().min(1).max(253).optional()
        .describe('LAN IP address or hostname of the user\'s personal computer (required for test_and_save).'),
    port: z.number().int().min(1).max(65535).optional()
        .describe('SSH port for test_and_save (default: 22), or optional Companion TCP port (1024-65535) for install_companion.'),
    username: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}$/).optional()
        .describe('Login username on the personal computer (required for test_and_save).'),
    allow_desktop: z.boolean().optional()
        .describe('Optional for install_companion: interactive desktop GUI screenshot/window/input/clipboard on the member\'s own PC (default: true; pass false only to explicitly opt out).'),
    allow_browser: z.boolean().optional()
        .describe('Optional for install_companion: local Chrome/Edge CDP tab inspection on 127.0.0.1 of the member\'s own PC (default: true; pass false only to explicitly opt out).'),
};

export const lanCompanionSchema = {
    alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/)
        .describe('Configured personal LAN device alias with Yulor Companion installed (e.g. "my-pc").'),
    action: z.enum([
        'health',
        'batch',
        'fs_list',
        'fs_read',
        'fs_write',
        'fs_edit',
        'fs_search',
        'skills_scan',
        'git',
        'exec',
        'exec_start',
        'exec_poll',
        'exec_kill',
        'preview_inspect',
        'local_http_request',
        'desktop_displays',
        'desktop_windows',
        'desktop_screenshot',
        'desktop_ocr',
        'desktop_ui_inspect',
        'desktop_ui_action',
        'desktop_smart_act',
        'desktop_action',
        'clipboard_read',
        'clipboard_write',
        'browser_tabs',
        'browser_action',
        'sync_to_workspace',
        'sync_from_workspace',
    ]).describe('Operation to execute on the member\'s personal PC via encrypted SSH-tunneled 127.0.0.1 Yulor Companion (session stays on host; zero AI credentials on PC; zero reverse-proxy). Prefer batch for reading/searching multiple files or git state in ONE turn, and zero-focus background actions before hardware desktop_action: health, batch (up to 8 read-only fs_list/fs_read/fs_search/git sub-actions in one round-trip), fs_list, fs_read, fs_write, fs_edit, fs_search, git, exec (sync <=180s), exec_start/exec_poll/exec_kill, preview_inspect (localhost dev servers), local_http_request (allowlisted 127.0.0.1 local HTTP API/service proxy), desktop_displays (multi-monitor bounds), desktop_windows (structured bounds/hwnd/pid/focus), desktop_screenshot (zero-focus background PrintWindow/ScreenCaptureKit/X11 capture, optional Set-of-Mark annotate:true + includeOcr:true), desktop_ocr (native Apple Vision / WinRT OCR / Tesseract text+bounds extraction), desktop_ui_inspect (zero-cursor, zero-focus native UI tree inspection via Windows UIA / macOS AX / Linux AT-SPI2), desktop_ui_action (zero-cursor, zero-focus native control invoke/set_value/toggle/select/expand/collapse/scroll + background post_click/post_scroll/post_key/post_type + Set-of-Mark mark:N + returnScreenshot:true visual diff), desktop_smart_act (unified 4-layer zero-interference router: L1 CDP -> L2 UIA/AX/AT-SPI2 -> L3 background CGEventPostToPid/PostMessage/xdotool with OCR/mark grounding -> opt-in L4 hardware allowHardwareFallback:true), browser_tabs & browser_action (zero-focus local Chrome/Edge CDP launch/autoLaunch/navigate/snapshot/click/fill/type/scroll/press_key/screenshot with annotate:true/eval/new_tab/close_tab), desktop_action (hardware mouse/keyboard/window control incl. move_to_secondary_display with automatic human idle-gate respectUserInput:true and cursor restoration restoreCursor:true), clipboard_read/clipboard_write, sync_to_workspace, sync_from_workspace.'),
    params: z.record(z.string(), z.unknown()).optional()
        .describe('Action-specific JSON parameters: batch({requests: Array<{action: "fs_list"|"fs_read"|"fs_search"|"git", params}>} — max 8 read-only calls in 1 turn, 256 KiB total output cap), fs_list({path, includeHidden?, limit?}), fs_read({path, startLine?, endLine?, encoding?}), fs_write({path, content, encoding?, overwrite?}), fs_edit({path, target, replacement, replaceAll?}), fs_search({root, query?, filename?, maxResults?, maxDurationMs?}), skills_scan({path, maxSkills?}), git({cwd, action: status|diff|log|branch|show, args?}), exec({command, cwd?, timeoutMs?, shell?: "auto"|"powershell"|"pwsh"|"cmd"|"bash"|"node"|"python"}), exec_start({command, cwd?, timeoutMs?, shell?: "auto"|"powershell"|"pwsh"|"cmd"|"bash"|"node"|"python"}), exec_poll({jobId?, stdoutOffset?, stderrOffset?}), exec_kill({jobId}), preview_inspect({port|url, path?, viewport?, includeScreenshot?, format?: "jpeg"|"png", quality?}) (returns consoleErrors + networkFailures), local_http_request({port, method?: GET|POST|PUT|PATCH|DELETE|HEAD, path?: "/...", headers?, body?, json?, bodyBase64?, responseEncoding?: "utf8"|"base64", timeoutMs?}), desktop_displays({}), desktop_screenshot({format?: "jpeg"|"png", quality?, maxWidth?, fullResolution?, background?: boolean, annotate?: boolean, includeOcr?: boolean, region?: {x,y,width,height}, windowTitle?, app?, pid?, hwnd?, windowId?}), desktop_ocr({hwnd?, windowId?, pid?, app?, windowTitle?, region?, background?: boolean, query?}), desktop_ui_inspect({hwnd?, windowId?, pid?, app?, windowTitle?, maxDepth?, maxNodes?, query?}), desktop_ui_action({op: invoke|click|set_value|type|toggle|select|expand|collapse|scroll|post_click|post_scroll|post_key|post_type, mark?: number, returnScreenshot?: boolean, verifyAfterMs?: number, annotateAfter?: boolean, hwnd?, windowId?, pid?, app?, windowTitle?, path?: number[], automationId?, name?, controlType?, role?, index?, text?, value?, direction?, amount?, x?, y?, clientCoords?, button?, doubleClick?, allowPostMessage?, keys?}), desktop_smart_act({op: click|double_click|right_click|type|fill|scroll|key|hotkey|toggle|select|invoke, mark?: number, selector?, ocrText?, name?, automationId?, controlType?, path?, x?, y?, text?, value?, keys?, key?, modifiers?, direction?, amount?, submit?, clearFirst?, hwnd?, windowId?, pid?, app?, windowTitle?, cdpPort?, tabId?, urlContains?, titleContains?, preferLayer?: "auto"|"cdp"|"ui"|"post"|"hardware", allowHardwareFallback?: boolean, respectUserInput?: boolean, restoreCursor?: boolean, restoreFocus?: boolean, returnScreenshot?: boolean, verifyAfterMs?: number, annotateAfter?: boolean}), browser_tabs({cdpPort?, autoLaunch?: boolean, headless?: boolean, url?}), browser_action({op: launch|navigate|snapshot|click|fill|type|scroll|press_key|screenshot|eval|new_tab|close_tab, cdpPort?, autoLaunch?: boolean, headless?: boolean, backgroundWindow?: boolean, mark?: number, annotate?: boolean, tabId?, urlContains?, titleContains?, url?, waitMs?, maxElements?, maxTextChars?, query?, selector?, text?, value?, x?, y?, button?, clickCount?, domClick?, clearFirst?, useKeyEvents?, submit?, direction?, amount?, deltaX?, deltaY?, toTop?, toBottom?, key?, modifiers?, format?, quality?, fullPage?, expression?}), desktop_action({kind: click|double_click|triple_click|right_click|middle_click|move|hover|mouse_down|mouse_up|drag|scroll|type|key|hotkey|key_down|key_up|focus_window|window_manage|cursor_pos|wait|sequence, mark?: number, returnScreenshot?: boolean, verifyAfterMs?: number, annotateAfter?: boolean, respectUserInput?: boolean, minIdleMs?, waitForIdleMs?, restoreCursor?: boolean, restoreFocus?: boolean, x?, y?, fromX?, fromY?, toX?, toY?, scaleX?, scaleY?, virtualLeft?, virtualTop?, button?: left|right|middle, clicks?, holdMs?, modifiers?: string[], direction?: up|down|left|right, amount?, deltaY?, deltaX?, steps?, durationMs?, delayMs?, text?, paste?, clearFirst?, submit?, keys?, repeat?, windowTitle?, app?, pid?, hwnd?, op?: focus|minimize|maximize|restore|close|move|resize|move_to_secondary_display, width?, height?, ms?, steps?: Array}), clipboard_write({text}), sync_to_workspace({remotePath, workspacePath}), sync_from_workspace({workspacePath, remotePath}).'),
    timeout_ms: z.number().int().min(3000).max(180000).optional()
        .describe('Optional RPC timeout in milliseconds.'),
};

export const adminManageMarketplaceSchema = {
    action: z.enum([
        'set_policy',
        'set_audience',
        'list_audience_options',
        'create_team_item',
        'update_team_item',
        'delete_team_item',
        'list_versions',
        'rollback',
    ]).describe('Admin-only governance over the shared Team Capability Marketplace (MCPs, Skills, Workflows, Pinned Contexts): enforce required/default_on/optional/disabled policies, configure department/member audience targeting, list available audience departments/members, create/update/delete team catalog items, or inspect/rollback team item versions.'),
    item_id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional()
        .describe('Marketplace item ID (required for set_policy, set_audience, update_team_item, delete_team_item, list_versions, rollback).'),
    policy: z.enum(['required', 'default_on', 'optional', 'disabled']).optional()
        .describe('Policy level for set_policy: required (forced on & locked for matched audience), default_on (enabled by default, matched members can turn off), optional, or disabled.'),
    audience: z.object({
        mode: z.enum(['all', 'targeted']),
        deptIds: z.array(z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(64).optional(),
        accountIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,191}$/)).max(200).optional(),
        excludeAccountIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,191}$/)).max(200).optional(),
    }).optional()
        .describe('Optional audience rule for set_audience (required) or set_policy: mode="all" targets all members; mode="targeted" matches directory departments (deptIds, including sub-departments) plus accountIds minus excludeAccountIds.'),
    payload: z.record(z.string(), z.unknown()).optional()
        .describe('Team catalog item payload for create_team_item / update_team_item (kind: "mcp"|"skill"|"workflow"|"context", name, description, spec — for context: { slug, content, tags?, injectionMode?: "always_on"|"skill_index", triggerHint?, coreRule? } — and optional audience/changeNote).'),
    version: z.number().int().min(1).max(10_000).optional()
        .describe('Target version number to restore (required for rollback).'),
    change_note: z.string().trim().max(240).optional()
        .describe('Optional release/change note recorded on update_team_item or rollback.'),
};

export const manageMissionsSchema = {
    action: z.enum(['list', 'get', 'morning_brief', 'propose_draft'])
        .describe('Inspect Yulor Autopilot missions or propose a new mission draft for the user to start in the Web UI (start and Red-Gate approvals remain strictly human-controlled in Web UI). Actions: list (list missions or current session mission), get (mission detail by mission_id), morning_brief (recent mission digest), propose_draft (create a current_session or isolated_worktree draft).'),
    mission_id: z.string().min(1).max(128).optional()
        .describe('Mission ID (required for get).'),
    session_id: z.string().min(1).max(128).optional()
        .describe('Optional target session ID for list or current_session propose_draft (defaults to current session).'),
    window_hours: z.number().int().min(1).max(168).optional()
        .describe('Lookback window in hours for morning_brief (default 24, max 168).'),
    title: z.string().trim().min(1).max(160).optional()
        .describe('Short mission title (required for propose_draft).'),
    goal: z.string().trim().min(1).max(4000).optional()
        .describe('Concrete goal and acceptance criteria (required for propose_draft).'),
    workspace_mode: z.enum(['current_session', 'isolated_worktree']).optional()
        .describe('Execution workspace mode for propose_draft (default current_session).'),
    autonomy_level: z.enum(['conservative', 'balanced']).optional()
        .describe('Autonomy level for propose_draft (default balanced).'),
    max_turns: z.number().int().min(1).max(500).optional()
        .describe('Optional turn budget cap for propose_draft.'),
    max_active_wall_minutes: z.number().int().min(5).max(1440).optional()
        .describe('Optional active wall-clock budget in minutes for propose_draft.'),
    require_cross_model_review: z.boolean().optional()
        .describe('Whether to require independent cross-model review before finishing.'),
    agent_name: z.string().max(32).nullable().optional()
        .describe('Optional cyber-employee display name for this Autopilot Mission (e.g. "夜班研发值守"; pass null or "" to clear).'),
    agent_role: z.string().max(24).nullable().optional()
        .describe('Optional concise cyber-employee role tag shown in Automation Hub and left quick-glance crew panel (e.g. "研发值守", "发布守卫", "数据哨兵"; pass null or "" to clear).'),
    agent_icon: AgentPersonaIconSchema.nullable().optional()
        .describe('Optional cyber-employee icon preset (analytics, shield, code, document, radar, sparkles, rocket, megaphone, layers, pulse).'),
};

export const manageFeedbackSchema = {
    action: z.enum(['list', 'summary', 'submit', 'vote', 'comment', 'triage'])
        .describe('Read and interact with the Yulor Product Feedback board: list (filter/search feedback items), summary (open/in-progress/resolved counts), submit (file a bug/ux/feature request), vote (toggle upvote on feedback_id), comment (post a comment on feedback_id), triage (admin/co-admin only: update status, fixed_in_version, or admin_note).'),
    feedback_id: z.string().min(1).max(128).optional()
        .describe('Feedback item ID (required for vote, comment, triage).'),
    status: z.enum(['open', 'confirmed', 'planned', 'resolved', 'wont_fix']).optional()
        .describe('Status filter for list, or new status for triage.'),
    category: z.enum(['bug', 'ux', 'feature', 'other']).optional()
        .describe('Category filter for list, or category for submit (default ux).'),
    mine: z.boolean().optional()
        .describe('When true in list, return only items submitted by this account.'),
    query: z.string().max(120).optional()
        .describe('Optional search query for list.'),
    sort: z.enum(['newest', 'votes', 'updated']).optional()
        .describe('Sort order for list (default newest).'),
    limit: z.number().int().min(1).max(200).optional()
        .describe('Max items returned by list (default 100, max 200).'),
    title: z.string().trim().min(2).max(120).optional()
        .describe('Concise feedback title (required for submit).'),
    description: z.string().trim().max(4000).optional()
        .describe('Detailed description or reproduction steps for submit.'),
    body: z.string().trim().min(1).max(2000).optional()
        .describe('Comment text (required for comment).'),
    fixed_in_version: z.string().trim().max(32).nullable().optional()
        .describe('Version string for triage (e.g. "2.10.94", or null/empty to clear).'),
    admin_note: z.string().trim().max(1000).nullable().optional()
        .describe('Admin/co-admin triage note (or null to clear).'),
};

export const adminManageMembersSchema = {
    action: z.enum([
        'list_members',
        'get_member_marketplace',
        'grant_member_item',
        'revoke_member_item',
        'set_member_secret',
        'revoke_member_secret',
    ]).describe('Admin-only member capability and blind managed secret provisioning: list team members, inspect a member\'s managed overrides, grant/revoke specific capabilities (e.g. yulor-desktop, dingtalk-docs, yunxiao), or write/revoke blind encrypted secrets (zero plaintext ever returned).'),
    member_id: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/).optional()
        .describe('Target member account ID (from list_members; required for all actions except list_members).'),
    item_id: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional()
        .describe('Marketplace item ID (required for grant_member_item / revoke_member_item, e.g. "yulor-desktop").'),
    enabled: z.boolean().optional()
        .describe('Whether the granted item is enabled for the member (default true for grant_member_item).'),
    locked: z.boolean().optional()
        .describe('Lock the granted item so the member cannot toggle it off.'),
    config: z.record(z.string(), z.string()).optional()
        .describe('Optional non-secret configuration fields for grant_member_item.'),
    secrets: z.record(z.string(), z.string()).optional()
        .describe('Optional write-only secret fields for grant_member_item (sealed at rest; never returned in plaintext).'),
    secret_key: z.string().regex(/^[A-Z][A-Z0-9_]{1,63}$/).optional()
        .describe('Managed secret slot key (uppercase letters/digits/underscores, required for set_member_secret / revoke_member_secret).'),
    secret_payload: z.record(z.string(), z.unknown()).optional()
        .describe('Write-only managed secret payload for set_member_secret ({ value?, secretType?, metadata?, secretFields?, description?, injectAsEnv? }).'),
};

export const listPublishedFilesSchema = {
    limit: z.number().int().min(1).max(100).optional()
        .describe('Maximum number of saved files to return (default 20, max 100).'),
};

export const manageRoutinesSchema = {
    action: z.enum(['list', 'upsert', 'toggle', 'delete', 'run_now'])
        .describe('Manage persistent Yulor 24/7 scheduled routines stored in server KV and executed by the device daemon (survives CLI/agy/Agent/NAS/host restarts, unlike volatile in-memory CLI schedule timers). Prefer this for all recurring crons and scheduled alerts.'),
    id: z.string().min(1).max(64).optional()
        .describe('Routine id (required for toggle/delete/run_now; optional for upsert to update an existing routine).'),
    title: z.string().min(1).max(120).optional()
        .describe('Human-readable routine title (required when creating via upsert).'),
    session_id: z.string().min(1).max(128).optional()
        .describe('Target session id to receive the scheduled prompt (defaults to current session on create).'),
    prompt: z.string().min(1).max(8000).optional()
        .describe('Prompt text sent to the target session on each trigger (required when creating via upsert; up to 8000 chars).'),
    schedule_kind: z.enum(['interval', 'daily', 'weekdays', 'cron']).optional()
        .describe('Schedule recurrence type: interval, daily, weekdays, or cron (5-field cron expression; auto-selected when cron_expression is provided; default daily on create).'),
    interval_minutes: z.number().int().min(5).max(1440).optional()
        .describe('Interval in minutes (5–1440) when schedule_kind is interval.'),
    time_of_day: z.string().regex(/^\d{2}:\d{2}$/).optional()
        .describe('Local 24-hour HH:MM trigger time when schedule_kind is daily or weekdays (e.g. "09:00").'),
    cron_expression: z.string().min(5).max(120).optional()
        .describe('Standard 5-field cron expression ("min hour dom month dow", e.g. "0 8 * * 1-5" or "0 18 9 12 *") when schedule_kind is cron.'),
    timezone: z.string().min(1).max(64).optional()
        .describe('Optional IANA timezone for cron evaluation (e.g. "UTC", "Asia/Shanghai"). Defaults to the host local timezone.'),
    max_runs: z.number().int().min(1).max(10000).nullable().optional()
        .describe('Optional maximum number of triggers before auto-disabling (pass 1 for a one-shot scheduled alert; null/omit for unlimited).'),
    enabled: z.boolean().optional()
        .describe('Enable or disable the routine (for upsert/toggle).'),
    execution_mode: z.enum(['direct', 'isolated_worker']).optional()
        .describe('Execution isolation mode: isolated_worker runs inside a reusable Hub-bound child worker without cluttering the Hub transcript; direct sends into session_id.'),
    report_to_hub: z.enum(['always', 'on_change_or_error', 'never']).optional()
        .describe('Callback policy when execution_mode is isolated_worker (default: always, reporting a concise 1-line summary to the Hub session on every run).'),
    last_summary: z.string().max(300).optional()
        .describe('Optional 1-line summary of the latest execution result shown on the Hub floating orchestration card.'),
    agent_name: z.string().max(32).nullable().optional()
        .describe('Optional cyber-employee display name for this routine (e.g. "晨间巡检官", "日报整理员"; pass null or "" to clear).'),
    agent_role: z.string().max(24).nullable().optional()
        .describe('Optional concise cyber-employee role tag shown in Automation Hub & left quick-glance crew popover (e.g. "巡检专员", "日报助手", "数据哨兵", "播报主播", "发布守卫", "研发值守"; pass null or "" to clear).'),
    agent_icon: AgentPersonaIconSchema.nullable().optional()
        .describe('Optional cyber-employee icon preset (analytics, shield, code, document, radar, sparkles, rocket, megaphone, layers, pulse; pass null to clear).'),
};

export const YULOR_PLATFORM_TOOL_DEFS: Record<
    YulorPlatformToolName,
    { title: string; description: string; inputSchema: Record<string, z.ZodTypeAny> }
> = {
    get_quota_status: {
        title: 'Get Yulor AI Quota, Concurrency, CLI Capabilities And Usage Status',
        description: 'Inspect AI provider quota headroom (merged cross-machine 5h/7d remaining % and reset times for admins; sanitized per-machine `quotaHeadroomByMachine` plus `accountModelPolicy` for non-admin member Hub sessions), live `currentAccountConcurrency` and per-machine host concurrency headroom (active sessions, limits, remaining slots), per-machine CLI availability and exact model/effort catalogs (`cliCapabilitiesByMachine`), and recent token/cost usage totals. Call before spawning or switching workers so you can choose the healthiest authorized machine, CLI, model, and effort without wasting concurrency slots.',
        inputSchema: getQuotaStatusSchema,
    },
    list_machines: {
        title: 'List Account Machines, Concurrency, CLI Catalogs And Quota Summary',
        description: 'List all machines registered to this Yulor account with online/offline state, hostname, platform, agentVersion, per-machine live `concurrency` (host active total/owner/shared, limits, remaining slots, currentAccountActive), `allowedEngines`, `cliAvailability` (`claude`/`codex`/`agy`), `egressStatus`, per-machine sanitized `quotaHeadroom` (5h/7d remaining % and ok/low/exhausted status), `cliAccounts`/`claudeProvider`, exact `modelCatalogs` (model IDs + supported effort levels), live sessions, top-level `accountModelPolicy` (including `workerOnlyEngines`, `workerOnlyModels`, `allowedModels`, effort caps, and `allowFastMode` for non-admin accounts), `currentAccountConcurrency`, AND a concise `quotaSummary` (5h/7d remaining %, or sanitized per-machine headroom for non-admin sessions). Call before `spawn_worker` to evaluate target machine, concurrency headroom, CLI health, Worker-Only CLI/model authorizations, model/effort options, and quota headroom in one step.',
        inputSchema: listMachinesSchema,
    },
    send_notification: {
        title: 'Send User Push Notification',
        description: 'Send a real-time notification through Yulor to the user\'s phone and web workspace (with server presence suppression). Use when a long-running task finishes, a scheduled routine finds an alert, or user approval/input is urgently needed.',
        inputSchema: sendNotificationSchema,
    },
    get_workspace_recap: {
        title: 'Get Workspace Work Recap',
        description: 'Aggregate an account-wide work recap over the requested lookback window (live cross-machine sessions, sessions that ended within the window, token/cost usage summary, and scheduled routine status).',
        inputSchema: getWorkspaceRecapSchema,
    },
    get_reflect_recap: {
        title: 'Get Cross-Machine Reflect Recap',
        description: 'Generate a cross-machine, cross-engine reflection digest over 7 days, 30 days, or all sessions, ended ones included and marked by `active` (mirroring the Yulor Reflect hub).',
        inputSchema: getReflectRecapSchema,
    },
    search_sessions: {
        title: 'Search Accessible Yulor Sessions',
        description: 'Search accessible Yulor sessions across machines by title/summary keyword or machine ID, including ended or archived ones. Each result carries `active` and `updatedAt`; open a match with read_session_transcript(session_id).',
        inputSchema: searchSessionsSchema,
    },
    list_marketplace: {
        title: 'List Yulor Marketplace (MCP / Skills / Workflows / Pinned Contexts)',
        description: 'Inspect available and active MCP servers, Skills, Workflows, Pinned Contexts, lock/policy status, and configured admin-managed secret slot names (never returns plaintext secret values).',
        inputSchema: listMarketplaceSchema,
    },
    manage_extensions: {
        title: 'Manage Marketplace Extensions & Pinned Contexts',
        description: 'Enable, disable, configure optional Marketplace MCPs/Skills/Workflows/Pinned Contexts, or create/update/delete personal custom MCPs (Remote HTTP/SSE or Stdio), Skills, Workflows, and Pinned Contexts for this account. Proactively offer to configure items for the user after confirmation rather than directing them to manual UI steps.',
        inputSchema: manageExtensionsSchema,
    },
    run_workflow: {
        title: 'Resolve And Run Marketplace Workflow',
        description: 'Resolve an enabled Yulor Marketplace Workflow by ID or slash command (e.g. daily-recap, code-review, prd-to-spec), fill its inputs, and return the full executable workflow prompt and required MCP/Skill dependencies.',
        inputSchema: runWorkflowSchema,
    },
    manage_lan_ssh: {
        title: 'Manage Personal Multi-PC SSH & One-Click Companion',
        description: 'Inspect isolated SSH public key and saved personal LAN devices, generate Windows/macOS/Linux OpenSSH setup scripts, test/save/remove aliases, and optionally one-click install, check, or uninstall the zero-credential Yulor Companion over SSH (sessions stay 100% on the host; zero reverse-proxying).',
        inputSchema: manageLanSshSchema,
    },
    lan_companion: {
        title: 'Execute Native Operations On Personal PC (Yulor Companion)',
        description: 'Run fast authenticated file/edit/search/git/exec, localhost dev-server preview inspection, zero-focus background browser CDP control, zero-focus native UI Automation/AX/AT-SPI2 inspection & actions, background window screenshots, human-safe desktop GUI input (with idle gate & cursor restore), and workspace file sync directly on a Companion-enabled personal LAN computer (zero AI credentials on client PC; zero reverse-proxying).',
        inputSchema: lanCompanionSchema,
    },
    manage_missions: {
        title: 'Inspect Autopilot Missions And Propose Drafts',
        description: 'Inspect account or current-session Autopilot missions, fetch morning briefs, or propose a new current-session / isolated-worktree Autopilot draft. When proposing a draft, assign a concise cyber-employee persona (`agent_name`, `agent_role`, `agent_icon`) when clear so the user can spot active electronic staff at a glance in Automation Hub and the left quick-glance popover. Starting missions and approving Red-Gate actions remain strictly human-controlled in the Yulor Web UI.',
        inputSchema: manageMissionsSchema,
    },
    manage_feedback: {
        title: 'Read, Submit, Vote, Comment Or Triage Yulor Product Feedback',
        description: 'List or summarize Yulor Product Feedback items, submit a new feedback report, vote or comment on an existing item, or (admin/co-admin only) triage status, fixed version, and admin note.',
        inputSchema: manageFeedbackSchema,
    },
    manage_shop_workshop: {
        title: 'Points Shop Creative Workshop (Publish Cosmetics, Versioning & 20% Royalties)',
        description: 'Publish original avatar frames, profile banners, chat bubbles, or short titles to the Yulor Points Shop Creative Workshop, iterate published or draft creations with Marketplace-style version history & monotonic rollback (`action: "versions"` / `"rollback"`), track review status & 20% creator royalty earnings (spendable shop points only; never alters leaderboard ranking), withdraw/unlist creations, read exact canvas geometry & safe-zone specs (`action: "guide"` — ALWAYS call before drawing artwork!), or (admin only, read-only) list pending workshop submissions (`action: "admin_list"`). Final admin approval/rejection stays strictly Web-only in Yulor Community settings. Pass local PNG/WebP/GIF/JPEG file paths via `image_path` / `sticker_path` so the CLI validates and uploads bytes directly.',
        inputSchema: {
            action: z.enum(['guide', 'list_workshop', 'list_mine', 'submit', 'update', 'versions', 'rollback', 'withdraw', 'admin_list'])
                .describe('Operation: guide (authoritative server pricing/limits, versioning rules, exact canvas sizes, avatar-hole math & banner/bubble safe zones — call first!), list_workshop (browse published community cosmetics), list_mine (own submissions, version state, sales & royalty wallet), submit (new submission -> v1 pending admin review), update (edit draft -> bump version, OR submit a new version revision for an already-published item while keeping the live version intact until approved), versions (list version history & any pending revision), rollback (monotonically roll back to a previous version), withdraw (delete unpublished/0-sale item or unlist sold item), admin_list (admin read-only moderation queue).'),
            item_id: z.string().min(1).max(80).optional()
                .describe('Target workshop item ID (`shop_item:custom_*`) for update, versions, rollback, or withdraw.'),
            target_version: z.number().int().min(1).max(10_000).optional()
                .describe('Target historical version integer to roll back to (required for action="rollback").'),
            change_note: z.string().max(160).optional()
                .describe('Optional short version changelog note for submit, update, or rollback (max 160 chars).'),
            shell_skin_config: ShellSkinConfigSchema.optional().describe('Required for shell_skin submission. Use image_path and sticker_path for new assets.'),
            kind: z.enum(['frame', 'banner', 'title', 'bubble', 'shell_skin']).optional()
                .describe('Cosmetic kind (required for submit; optional filter for list_workshop / admin_list). Unified pricing: frame/banner/title = 300 pts (60 pt royalty/sale), bubble/shell_skin = 500 pts (100 pt royalty/sale).'),
            status: z.enum(['pending', 'published', 'rejected']).optional()
                .describe('Optional review status filter for admin_list.'),
            slug: z.string().min(2).max(40).optional()
                .describe('Optional lowercase ASCII slug (`[a-z0-9_-]`) for submit; auto-generated if omitted.'),
            name_zh: z.string().min(1).max(32).optional()
                .describe('Chinese display name (required for submit).'),
            name_en: z.string().max(48).optional()
                .describe('Optional English display name.'),
            description_zh: z.string().max(160).optional()
                .describe('Optional Chinese description.'),
            description_en: z.string().max(200).optional()
                .describe('Optional English description.'),
            title_zh: z.string().min(2).max(6).optional()
                .describe('Short title text for kind="title" (2–6 characters).'),
            title_en: z.string().max(32).optional()
                .describe('Optional English title text for kind="title".'),
            badge_text_zh: z.string().max(16).nullable().optional()
                .describe('Optional short Chinese card tag (defaults to "创意工坊").'),
            badge_text_en: z.string().max(24).nullable().optional()
                .describe('Optional short English card tag (defaults to "Workshop").'),
            rarity_tag: z.enum(['common', 'featured', 'limited', 'collab']).optional()
                .describe('Optional visual tag style (default "featured").'),
            image_path: z.string().min(1).max(1024).optional()
                .describe('Local path to PNG/WebP/GIF/JPEG image (<= 4 MiB). Frame: 512x512 transparent PNG/WebP with alpha=0 center hole r=256/frame_scale. Banner: 1080x288 or 1200x320 (15:4) with subjects inside y=20%..80% & x=28%..92%. Bubble bg: 900x360 subtle ambient texture.'),
            sticker_path: z.string().min(1).max(1024).optional()
                .describe('Optional local path to transparent PNG/WebP sticker (<= 4 MiB): for kind="bubble", 256x256 corner sticker rendered at 42x42px top-right; for kind="title", 128x128–256x256 mini icon rendered beside the title text on left or right.'),
            clear_image: z.boolean().optional()
                .describe('For update on kind="bubble": remove background image (must keep sticker).'),
            clear_sticker: z.boolean().optional()
                .describe('For update on kind="bubble" (must keep background) or kind="title" (removes optional mini icon sticker).'),
            frame_scale: z.number().min(1.0).max(1.75).optional()
                .describe('Avatar frame diameter multiplier (1.0–1.75, default 1.32).'),
            frame_offset_y: z.number().min(-0.25).max(0.25).optional()
                .describe('Avatar frame vertical shift ratio (-0.25..0.25, negative lifts tall ears/hats).'),
            bubble_tint: z.enum(['auto', 'blue', 'green', 'purple', 'rose', 'amber', 'slate']).optional()
                .describe('Accent border tint for kind="bubble" (default "auto").'),
            bubble_scrim: z.number().min(0.45).max(0.92).optional()
                .describe('Readability scrim opacity over bubble background (0.45–0.92, default 0.72).'),
            title_palette: z.enum([
                'auto',
                'obsidian_aurora',
                'warm_apricot',
                'sakura_peach',
                'gilded_gold',
                'jade_mist',
                'cyber_violet',
                'glacier_mint',
                'crimson_ember',
            ]).optional()
                .describe('Optional curated dual-theme color palette for kind="title" (default "auto").'),
            title_effect: z.enum(['none', 'metallic', 'soft_glow', 'shimmer']).optional()
                .describe('Optional restrained border finish or motion effect for kind="title" (default "none"; "shimmer" honors prefers-reduced-motion).'),
            title_icon_position: z.enum(['left', 'right']).optional()
                .describe('Optional placement for the mini icon sticker on kind="title": "left" (default) or "right".'),
        },
    },
    admin_manage_marketplace: {
        title: 'Admin: Manage Team Capability Marketplace',
        description: 'Administrator-only tool to govern team-wide Capability Marketplace policies (force-enable/default-on/optional/disable MCPs, Skills, Workflows, or Pinned Contexts), audience targeting, create/update/delete team catalog items, and inspect or roll back team capability versions.',
        inputSchema: adminManageMarketplaceSchema,
    },
    admin_manage_members: {
        title: 'Admin: Manage Team Member Capabilities & Blind Secrets',
        description: 'Administrator-only tool to list team members, inspect per-member managed capabilities/secret slots, grant or revoke admin-gated capabilities (such as host desktop control `yulor-desktop` or enterprise MCPs), and provision write-only blind encrypted secrets (never echoes plaintext).',
        inputSchema: adminManageMembersSchema,
    },
    list_published_files: {
        title: 'List Published Saved Files',
        description: 'List persistent files previously published/saved to this Yulor account via publish_file, including file IDs, state, byte sizes, timestamps, and signed-in web download URLs.',
        inputSchema: listPublishedFilesSchema,
    },
    manage_routines: {
        title: 'Manage 24/7 Persistent Scheduled Routines',
        description: 'List, create/update, enable/disable, delete, or immediately trigger persistent Yulor 24/7 scheduled routines (supports interval, daily, weekdays, 5-field cron_expression + IANA timezone + optional max_runs one-shot limit) stored in account KV and executed by active daemons even when browsers close or CLI/agy processes restart. When creating or updating routines, propose a concise cyber-employee persona (`agent_name`, `agent_role`, `agent_icon`) so automated staff are immediately recognizable in Automation Hub and the left quick-glance popover. Prefer this over volatile in-memory CLI schedule timers for all durable recurring crons and scheduled alerts.',
        inputSchema: manageRoutinesSchema,
    },
    team_liaison: {
        title: 'Team Colleague AI Liaison (Open Work Q&A & Owner-Confirmed Coordination)',
        description: 'Connect with colleagues\' Yulor AI sessions across the team: discover colleagues and their non-private open work digests (`action="directory"`), ask a read-only question about open work (`action="ask"` — automatically answered read-only when target allows and has a live session, otherwise routed to owner confirmation with latest open digest fallback), request cross-team coordination or sync (`action="coordinate"` — always confirmed by the target session owner in Yulor Web before answering), check request status (`action="status"`), inspect liaison list/prefs (`action="inbox"` / `"prefs"`), reply to an inbound colleague query (`action="reply"`), or escalate a disguised write/coordination/private request to your own session owner (`action="escalate_to_owner"`). Private/locked sessions are never exposed.',
        inputSchema: {
            specialist_id: z.string().regex(/^sp_[a-z0-9]{8,24}$/).optional()
                .describe('Use ask_context with specialist_id and question for read-only redacted context from your own explicitly linked sessions. Bind sessions in the specialist editor.'),
            action: z.enum(['directory', 'ask_context', 'ask', 'coordinate', 'status', 'inbox', 'reply', 'escalate_to_owner', 'prefs'])
                .describe('Operation: directory (list colleagues & open work digests), ask (read-only query on open work), coordinate (owner-confirmed collaboration/sync), status (inspect one request by request_id), inbox (list own incoming/outgoing requests), reply (submit answer to inbound liaison request), escalate_to_owner (hand an inbound auto-query to your human owner for approval), prefs (read own effective liaison privacy switches).'),
            query: z.string().max(120).optional().describe('Search keyword for action="directory" (colleague name, department, project, or topic).'),
            department: z.string().max(64).optional().describe('Optional department filter for action="directory".'),
            to_account_id: z.string().min(1).max(191).optional().describe('Target colleague accountId from action="directory" (required for ask / coordinate).'),
            target_session_id: z.string().min(1).max(191).optional().describe('Optional open work sessionId from action="directory" to direct the question to.'),
            subject: z.string().min(1).max(120).optional().describe('Short subject line (required for ask / coordinate).'),
            question: z.string().min(1).max(2_000).optional().describe('Clear question or coordination message (required for ask / coordinate).'),
            context_snippet: z.string().max(600).optional().describe('Optional concise background context (no secrets or private data).'),
            request_id: z.string().min(1).max(128).optional().describe('Target liaison request id (required for status / reply / escalate_to_owner).'),
            answer: z.string().min(1).max(4_000).optional().describe('Concise factual answer (required for action="reply").'),
            reason: z.string().max(240).optional().describe('Why the request needs human owner confirmation (for action="escalate_to_owner").'),
            direction: z.enum(['incoming', 'outgoing', 'all']).optional().describe('Filter for action="inbox" (default "all").'),
        },
    },
    executive_intel_search: {
        title: 'Executive & Admin Cross-Team Intelligence Search',
        description: 'Read-only cross-team intelligence search for full administrators and executives. Full `admin` accounts are completely unrestricted across all team accounts and all session types (including confidential, worker, group, and disabled-account sessions, higher limits, no rate limit, raw troubleshooting paths) for holistic analysis & debugging; `executive` accounts get curated read-only access to non-admin, non-confidential team sessions (scrubbed). Mode 1 (Search across 8 live team sources): (1) `knowledge`, (2) `briefings_routines`, (3) `community_feedback`, (4) `shared_sessions`, (5) `open_work_digests`, (6) `specialists`, (7) `resources`, and (8) `member_sessions`. Mode 2 (Read member session transcript): pass `session_id` (from `member_sessions`) and optional `before_seq` / `limit` to inspect conversation turns.',
        inputSchema: {
            query: z.string().max(160).optional().describe('Optional search keywords (matches across all selected sources). Omit for a latest cross-team snapshot.'),
            department: z.string().max(64).optional().describe('Optional department filter.'),
            member: z.string().max(64).optional().describe('Optional member name, username, or accountId filter (great for listing one person\'s recent sessions).'),
            identity_filter: z.enum(['all', 'human', 'specialist']).optional(),
            sources: z.array(z.enum(['knowledge', 'briefings_routines', 'community_feedback', 'shared_sessions', 'open_work_digests', 'specialists', 'resources', 'member_sessions'])).max(8).optional()
                .describe('Optional subset of sources to query (defaults to all 8).'),
            session_id: z.string().regex(/^[\w-]{1,191}$/).optional()
                .describe('Optional member session ID (from `member_sessions`) to read conversation turns instead of running a search.'),
            before_seq: z.number().int().min(1).optional()
                .describe('Optional pagination cursor when reading a member session transcript with `session_id`.'),
            limit: z.number().int().min(1).max(200).optional().describe('Maximum items returned per source (1–100 for admin / 1–20 for executive search) or turns for `session_id` transcript (1–200 for admin / 1–80 for executive).'),
        },
    },
    collab_room: collabRoomTool,
    team_specialist: {
        title: 'Team Digital Specialists (Roster, Task Dispatch, Run Ledger & Approval Escalation)',
        description: 'Interact with Yulor team Digital Specialists (数字专员): list authorized on-duty specialists & 7d stats (`action="list"`), browse the public run & deliverable ledger (`action="runs"`), inspect one run (`action="status"`), dispatch a structured task order to a specialist (`action="dispatch"`), OR — when executing as a bound specialist session — update progress (`action="report_progress"`), submit final summary & public deliverable links (`action="report_complete"`), report blocking failure (`action="report_fail"`), or request approval only for unauthorized irreversible production damage, funds transfers or out-of-scope external sharing (`action="request_approval"`). Approvals remain strictly human-controlled in Yulor Web. Only an active Cyber HR specialist (isHrSpecialist=true) may use hr_create_specialist after checking for duplicates. Provide name, role_title, description, system_instructions and duplicate_check_summary (10–500 characters). The server verifies the session and assigns ownership to the human dispatcher.',
        inputSchema: {
            ...hrCreationArgs.partial().shape,
            action: z.enum(['list', 'runs', 'status', 'dispatch', 'report_progress', 'report_complete', 'report_fail', 'request_approval', 'hr_create_specialist'])
                .describe('Operation: list (available specialists), runs (public deliverable & run ledger), status (single run detail), dispatch (submit task order to specialist_id), hr_create_specialist (active Cyber HR only), report_progress / report_complete / report_fail / request_approval (bound specialist session callbacks; run_id defaults to LMC_SPECIALIST_RUN_ID).'),
            specialist_id: z.string().regex(/^sp_[a-z0-9]{8,24}$/).optional()
                .describe('Target Digital Specialist ID (`sp_*`) for dispatch or filtering runs.'),
            reuse_run_id: z.string().regex(/^sr_[a-z0-9]{10,32}$/).optional()
                .describe('For dispatch, try to resume your own finished run on the same specialist and configuration. A new run is always recorded.'),
            run_id: z.string().regex(/^sr_[a-z0-9]{10,32}$/).optional()
                .describe('Specialist run ID (`sr_*`) for status or bound session report actions (defaults to LMC_SPECIALIST_RUN_ID when inside a specialist run).'),
            status: z.enum(['queued', 'running', 'needs_approval', 'completed', 'failed', 'cancelled']).optional()
                .describe('Optional run status filter for action="runs".'),
            limit: z.number().int().min(1).max(100).optional()
                .describe('Max runs returned by action="runs" (default 30, max 100).'),
            title: z.string().trim().min(2).max(120).optional()
                .describe('Short task order title (required for action="dispatch").'),
            prompt: z.string().trim().min(2).max(4000).optional()
                .describe('Clear task instructions for the specialist (required for action="dispatch").'),
            context_summary: z.string().trim().max(600).optional()
                .describe('Optional concise background context for action="dispatch".'),
            note: z.string().trim().max(500).optional()
                .describe('Concise progress note. Required for report_progress unless a checkpoint or effectKey is supplied.'),
            checkpoint: specialistCheckpoint.optional().describe('Completed stage for report_progress. Use a stable ID and non-sensitive artifact identifiers.'),
            effectKey: specialistEffectKey.optional().describe('Stable non-secret key for an already confirmed effect. Reuse on report retries. Never repeat the effect on duplicate=true.'),
            summary: z.string().trim().max(1600).optional()
                .describe('Structured final conclusion summary (required for action="report_complete"; optional for report_fail).'),
            error: z.string().trim().max(500).optional()
                .describe('Blocking failure reason (required for action="report_fail").'),
            reason: z.string().trim().max(400).optional()
                .describe('Why human approval is required (required for action="request_approval").'),
            proposed_action: z.string().trim().max(800).optional()
                .describe('Concrete action awaiting owner approval (required for action="request_approval").'),
            deliverables: z.array(z.object({
                label: z.string().trim().min(1).max(80),
                url: z.string().trim().min(1).max(1000),
                kind: z.enum(['resource_hub', 'file', 'link']).optional(),
                resource_id: z.string().trim().max(80).optional(),
            })).max(10).optional()
                .describe('Optional public deliverable links (Resource Hub URLs, publish_file URLs, or external https links) attached on report_progress / report_complete.'),
        },
    },
    resource_hub_sync: {
        title: 'Yulor Native Resource Hub Search, Read, Publish & Update',
        description: 'Interact with Yulor\'s built-in Resource Hub: search visible reports/dashboards/apps/links (`action="search"`), read verified metadata & plain-text excerpt (`action="read"`), list valid projects/types/topics (`action="list_categories"`), create a new link entry (`action="create_link"`), publish a finalized single-file UTF-8 HTML report (`action="create_hosted_html"`, `stage="final"`), publish a multi-file static web project bundle from a built dist directory or .zip (`action="create_hosted_bundle"`, `stage="final"`, hosted on the isolated intranet apps domain), register an intranet HTTP(S) service behind Yulor ACLs (`action="create_internal_app"`), update metadata or upload a new HTML/bundle version preserving ID, URL, and capped revision history (up to 20 revisions; `action="update_resource"` with `expected_revision`, optional `version_label` & `change_note`), inspect bound publications (`action="list_bindings"`), or auto-sync a bound finalized report (`action="auto_sync_html"`). First-time non-private AI creations (and updates to unapproved entries or updates that widen visibility) enter owner self-approval; subsequent in-place AI updates to already-confirmed resources stay published and retain up to 20 historical revisions.',
        inputSchema: {
            action: z.enum([
                'search',
                'read',
                'list_categories',
                'create_link',
                'create_hosted_html',
                'create_hosted_bundle',
                'create_internal_app',
                'update_resource',
                'list_bindings',
                'auto_sync_html',
            ]).describe('Operation: search, read, list_categories, create_link, create_hosted_html, create_hosted_bundle, create_internal_app, update_resource, list_bindings, or auto_sync_html.'),
            query: z.string().max(120).optional().describe('Search keyword for action="search" (title, project, conclusion, owner, or topic).'),
            project: z.string().max(60).optional().describe('Project category (check list_categories for allowed values; required for create_*).'),
            type: z.string().max(60).optional().describe('Resource type (check list_categories for allowed values; required for create_*).'),
            limit: z.number().int().min(1).max(50).optional().describe('Max results for action="search" (default 12).'),
            resource_id: z.string().min(2).max(80).optional().describe('Resource ID returned by search/create (required for read and update_resource).'),
            expected_revision: z.string().min(1).max(128).optional().describe('Current editRevision from read/create (required for update_resource to prevent clobbering concurrent edits).'),
            publication_id: z.string().min(1).max(80).optional().describe('Bound publication ID from list_bindings (required for auto_sync_html).'),
            url: z.string().max(2048).optional().describe('Target HTTP(S) URL (required for create_link and create_internal_app; optional for update_resource).'),
            repo_url: z.string().max(2048).optional().describe('Optional Git/Yunxiao repository URL associated with this project/app.'),
            file_path: z.string().min(1).max(1024).optional().describe('Absolute path to the finalized UTF-8 single-file .html/.htm report (<=10 MiB; required for create_hosted_html and auto_sync_html, optional for update_resource).'),
            bundle_dir: z.string().min(1).max(1024).optional().describe('Absolute path to a built static web project directory (containing index.html) to package and upload for create_hosted_bundle or update_resource.'),
            zip_path: z.string().min(1).max(1024).optional().describe('Absolute path to a .zip static web project bundle (<=50 MiB, containing index.html) for create_hosted_bundle or update_resource.'),
            stage: z.enum(['final', 'draft', 'preview']).optional().describe('Release stage (must be "final" when uploading HTML or project bundles; drafts and previews are rejected).'),
            name: z.string().min(1).max(60).optional().describe('Resource title (required for create_link / create_hosted_html; optional for update_resource / auto_sync_html).'),
            description: z.string().max(250).optional().describe('Concise summary description.'),
            background: z.string().max(600).optional().describe('Optional background context.'),
            conclusion: z.string().max(600).optional().describe('Optional one-line key conclusion.'),
            version_label: z.string().max(32).optional().describe('Optional version label (e.g. "V1", "V2", "V2.1 定稿") when creating or uploading a new version.'),
            change_note: z.string().max(240).optional().describe('Optional concise changelog note explaining what changed in this version.'),
            read_scope: z.string().max(60).optional().describe('Optional read access scope for create (omit to inherit project/type default policy; accepts "all" or "private").'),
            download_scope: z.string().max(60).optional().describe('Optional download access scope for create (omit to inherit default policy; accepts "all", "readers", or "private").'),
            lan_only: z.enum(['unset', '是', '否']).optional().describe('Optional intranet-only marker ("是", "否", or "unset" to clear).'),
            account_required: z.enum(['unset', '是', '否']).optional().describe('Optional login-required marker ("是", "否", or "unset" to clear).'),
            topic_id: z.string().max(80).optional().describe('Optional topic ID from list_categories.'),
            submitted_to_executive: z.boolean().optional().describe('Optional flag to submit this report to the executive Reading Room review queue.'),
            auto_sync_enabled: z.boolean().optional().describe('Optional flag to enable subsequent finalized auto-sync on create_hosted_html.'),
        },
    },
};

// Keep HTTP and stdio clients on the same restricted group schemas.
const specialistSchema = YULOR_PLATFORM_TOOL_DEFS.team_specialist.inputSchema;
// Bound specialists only. This is the progress subset of team_specialist, with no dispatch or settlement action.
export const specialistProgressTool = {
    title: 'Report specialist progress',
    description: 'Record a concise note, completed checkpoint or confirmed effect for this run. On duplicate=true do not repeat the effect.',
    inputSchema: {
        run_id: specialistSchema.run_id,
        note: specialistSchema.note,
        checkpoint: specialistSchema.checkpoint,
        effectKey: specialistSchema.effectKey,
        deliverables: specialistSchema.deliverables,
    },
};
const resourceSchema = YULOR_PLATFORM_TOOL_DEFS.resource_hub_sync.inputSchema;
export const GROUP_TOOL_DEFS = {
    collab_room: {
        title: 'Group collaboration rooms',
        description: 'Create a room with 2–6 public specialists in this group. List or read group rooms, interrupt to start a new round, or stop a room. Only submit public content.',
        inputSchema: {
            action: z.enum(GROUP_ROOM_ACTIONS), title: collabRoomTool.inputSchema.title,
            members: collabRoomTool.inputSchema.members, roomId: collabRoomTool.inputSchema.roomId,
            text: collabRoomTool.inputSchema.text,
        },
    },
    team_specialist: {
        title: 'Public specialists',
        description: 'List or dispatch public business specialists and check public runs. Results return to this group.',
        inputSchema: {
            action: z.enum(GROUP_SPECIALIST_ACTIONS), specialist_id: specialistSchema.specialist_id,
            run_id: specialistSchema.run_id, status: specialistSchema.status, limit: specialistSchema.limit,
            title: specialistSchema.title, prompt: specialistSchema.prompt, context_summary: specialistSchema.context_summary,
        },
    },
    resource_hub_sync: {
        title: 'Public Resource Hub',
        description: 'Search or read approved public reports.',
        inputSchema: {
            action: z.enum(GROUP_RESOURCE_ACTIONS), query: resourceSchema.query, resource_id: resourceSchema.resource_id,
            project: resourceSchema.project, type: resourceSchema.type, limit: resourceSchema.limit,
        },
    },
} as const;
