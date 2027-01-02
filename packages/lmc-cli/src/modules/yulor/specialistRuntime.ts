import { createHash } from 'node:crypto';
import { parseEnvelope } from '@/modules/orchestration/envelope';
import type { Metadata } from '@/api/types';
import { hasUnreviewedChildren } from '@/modules/orchestration/board';
import axios from 'axios';
import { ORCHESTRATION_TOOL_NAMES } from '@/modules/orchestration/toolSchemas';

export type SpecialistPermissionMode = 'default' | 'read-only' | 'yolo';

export interface SpecialistBirthContext {
    memberRun?: true;
    isHrSpecialist?: true;
    allowChildWorkers?: true;
    specialistChildWorker?: true;
    specialistId: string;
    runId: string;
    permissionMode: SpecialistPermissionMode;
    allowedMarketplaceItemIds?: string[];
}

const SAFE_SPECIALIST_ID_RE = /^sp_[a-z0-9]{8,24}$/;
const SAFE_SPECIALIST_RUN_ID_RE = /^sr_[a-z0-9]{10,32}$/;
const SAFE_ITEM_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

/** Default restrictions. Only the server-issued specialist role may open a narrowly scoped exception. */
export const SPECIALIST_EXCLUDED_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
    ...ORCHESTRATION_TOOL_NAMES,
    'admin_manage_marketplace',
    'admin_manage_members',
    'manage_extensions',
    'manage_routines',
    'manage_missions',
    'propose_autopilot',
    'update_mission_progress',
    'request_mission_completion',
    'manage_lan_ssh',
    'lan_companion',
    'request_terminal_handoff',
    'request_browser_handoff',
    'manage_feedback',
    'manage_shop_workshop',
    'team_liaison',
    'executive_intel_search',
    'list_sessions',
    'search_sessions',
    'send_to_session',
    'read_session_transcript',
    'recall_interactive_block',
    'get_workspace_recap',
    'get_reflect_recap',
    'list_published_files',
    'share_file',
    'send_notification',
    'list_machines',
    'get_quota_status',
    'list_marketplace',
    'submit_handoff',
    'submit_plan', // Interactive review is unavailable to service accounts. Use request_approval.
    'await_plan_review',
    'manage_worktree',
    'post_review_item',
    'list_review_items',
    'resolve_review_item',
    'terminal_read',
    'terminal_send',
    'terminal_close',
    'preview_start',
    'preview_stop',
    // These tools require an interactive owner or a workspace UI.
    'present_interactive_panel',
    'await_ui_action',
    'create_checkpoint',
    'list_checkpoints',
    'diff_checkpoint',
    'restore_checkpoint',
    'preview_status',
    'preview_inspect',
    'browser_inspect_diagnostics',
    'run_workflow',
]);

const LEAD_TOOLS = new Set([
    'spawn_worker', 'assign_task', 'await_report', 'review_report', 'configure_worker',
    'list_machines', 'get_quota_status', 'list_sessions', 'read_session_transcript', 'send_to_session',
]);

export function specialistWorkerTool(name: string, birth = readSpecialistBirthFromEnv()): boolean {
    if (birth?.specialistChildWorker) return name === 'report_task';
    return birth?.allowChildWorkers === true && LEAD_TOOLS.has(name);
}

export function specialistToolAllowed(name: string, birth = readSpecialistBirthFromEnv()): boolean {
    if (name === 'report_specialist_progress') return !!birth?.runId && !birth.specialistChildWorker;
    if (name === 'read_member_workspace') return !!birth?.memberRun && !birth.specialistChildWorker;
    if (birth?.memberRun && !birth.specialistChildWorker
        && ['list_marketplace', 'read_session_transcript', 'list_machines', 'get_quota_status'].includes(name)) return true;
    if (birth?.specialistChildWorker && (name === 'team_specialist' || name === 'collab_room')) return false;
    return !SPECIALIST_EXCLUDED_TOOL_NAMES.has(name) || specialistWorkerTool(name, birth);
}

export function isSpecialistSessionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
    const id = env.LMC_SPECIALIST_ID?.trim();
    return Boolean(id && SAFE_SPECIALIST_ID_RE.test(id));
}

export function normalizeSpecialistPermissionMode(raw: unknown, authorized = false): SpecialistPermissionMode {
    if (authorized && raw === 'yolo') return 'yolo';
    return raw === 'read-only' || raw === 'plan' ? 'read-only' : 'default';
}

export function clampSpecialistPermissionModeForEngine(
    engine: 'claude' | 'codex' | 'agy',
    specialistMode: SpecialistPermissionMode,
): 'default' | 'plan' | 'read-only' | 'bypassPermissions' | 'yolo' {
    if (specialistMode === 'yolo') return engine === 'claude' ? 'bypassPermissions' as const : 'yolo' as const;
    if (specialistMode === 'read-only') {
        return engine === 'claude' ? 'plan' : 'read-only';
    }
    return 'default';
}

/**
 * Runtime clamp applied to every incoming per-message or metadata permissionMode update
 * on a Digital Specialist session so a caller or edit can never raise it to yolo/bypass.
 */
export function clampSpecialistRuntimePermissionMode(
    engine: 'claude' | 'codex' | 'agy',
    incoming: string | null | undefined,
    birth: SpecialistBirthContext,
): 'default' | 'plan' | 'read-only' | 'bypassPermissions' | 'yolo' {
    if (birth.permissionMode === 'read-only') {
        return engine === 'claude' ? 'plan' : 'read-only';
    }
    if (incoming === 'read-only' || incoming === 'plan') {
        return engine === 'claude' ? 'plan' : 'read-only';
    }
    return clampSpecialistPermissionModeForEngine(engine, birth.permissionMode);
}

export function sanitizeSpecialistAllowedItems(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
        if (typeof entry !== 'string') continue;
        const trimmed = entry.trim();
        if (!trimmed || !SAFE_ITEM_ID_RE.test(trimmed) || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
    }
    return out;
}

export function readSpecialistBirthFromEnv(env: NodeJS.ProcessEnv = process.env): SpecialistBirthContext | null {
    const specialistId = env.LMC_SPECIALIST_ID?.trim() ?? '';
    const runId = env.LMC_SPECIALIST_RUN_ID?.trim() ?? '';
    if (!SAFE_SPECIALIST_ID_RE.test(specialistId) || !SAFE_SPECIALIST_RUN_ID_RE.test(runId)) {
        return null;
    }
    const permissionMode = normalizeSpecialistPermissionMode(env.LMC_SPECIALIST_PERMISSION_MODE, true);
    const rawItems = env.LMC_SPECIALIST_ALLOWED_ITEMS?.trim();
    const allowedMarketplaceItemIds = rawItems
        ? sanitizeSpecialistAllowedItems(rawItems.split(','))
        : undefined;
    return {
        specialistId,
        runId,
        ...(env.LMC_SPECIALIST_MEMBER_RUN === '1' && env.LMC_SPECIALIST_CHILD_WORKER !== '1' ? { memberRun: true as const } : {}),
        ...(env.LMC_SPECIALIST_HR === '1' && env.LMC_SPECIALIST_CHILD_WORKER !== '1' ? { isHrSpecialist: true as const } : {}),
        ...(env.LMC_SPECIALIST_CHILD_WORKER === '1' ? { specialistChildWorker: true as const }
            : env.LMC_SPECIALIST_ALLOW_CHILD_WORKERS === '1' ? { allowChildWorkers: true as const } : {}),
        permissionMode,
        ...(allowedMarketplaceItemIds && allowedMarketplaceItemIds.length > 0 ? { allowedMarketplaceItemIds } : {}),
    };
}

export function buildSpecialistEnvVars(ctx: SpecialistBirthContext): Record<string, string> {
    const allowed = sanitizeSpecialistAllowedItems(ctx.allowedMarketplaceItemIds);
    return {
        LMC_SPECIALIST_ID: ctx.specialistId,
        ...(ctx.memberRun && !ctx.specialistChildWorker ? { LMC_SPECIALIST_MEMBER_RUN: '1' } : {}),
        ...(ctx.isHrSpecialist && !ctx.specialistChildWorker ? { LMC_SPECIALIST_HR: '1' } : {}),
        ...(ctx.specialistChildWorker ? { LMC_SPECIALIST_CHILD_WORKER: '1' }
            : ctx.allowChildWorkers === true ? { LMC_SPECIALIST_ALLOW_CHILD_WORKERS: '1' } : {}),
        LMC_SPECIALIST_RUN_ID: ctx.runId,
        LMC_SPECIALIST_PERMISSION_MODE: normalizeSpecialistPermissionMode(ctx.permissionMode, true),
        ...(allowed.length > 0 ? { LMC_SPECIALIST_ALLOWED_ITEMS: allowed.join(',') } : {}),
    };
}

/**
 * Explicitly audited read-only MCP tool names across standard SQL/BI, observability (SLS),
 * analytics tracking inspection, spreadsheet, knowledge-graph, and catalog servers whose
 * read-only semantics are enforced upstream even when their names do not follow
 * `<readonly_verb>_<audited_resource_noun>`.
 */
const EXACT_READONLY_MCP_TOOLS = new Set([
    'run_sql',
    'run_readonly_sql',
    'execute_readonly_sql',
    'execute_sql_workbench_query',
    'sls_execute_sql',
    'sls_get_context_logs',
    'sls_list_logstores',
    'sls_list_projects',
    'sls_log_compare',
    'sls_log_explore',
    'trans_tracking_schema',
    'trans_read_tracking_events',
    'query_sql',
    'sql_query',
    'sql_describe_table',
    'sql_explain',
    'sql_get_audit_trail',
    'sql_list_tables',
    'estimate_sql_cost',
    'search_verified_sql',
    'analyze_result',
    'ask_data',
    'reply_clarification',
    'inspect_schema',
    'get_query_result',
    'list_my_queries',
    'otable_ask',
    'otable_pg_list_tables',
    'otable_pg_describe_table',
    'table_get',
    'compare',
    'catalog',
    'platform_capabilities',
    'stock_guide',
    'regression_items',
    'preview_manual_evaluation_batch',
    'local_image_job_status',
    'local_inference_quota_status',
    'smart_list_pipelines',
    'find_task_operation_log',
    'get_pipeline_job_step_log_url',
    'get_architecture_and_star_topology',
    'get_incremental_and_dictionary_overview',
    'get_safety_dual_channel_guide_and_runs',
    'get_data',
    'figma_get_me',
    'figma_get_file',
    'figma_get_nodes',
    'figma_search_nodes',
    'figma_export_images',
    'figma_get_styles',
    'figma_get_components',
    'figma_get_comments',
    'figma_get_versions',
    'figma_list_project_files',
    'memory_search',
    'memory_neighbors',
    'memory_identity_read',
    'memory_evolves_chain',
    'memory_relation_list',
    'artifact_list',
    'artifact_read',
    'artifact_search',
    'artifact_search_chunks',
    'entity_aliases',
    'entity_search',
    'explore_graph',
    'graph_stats',
    'ontology_read',
    'thread_fetch_messages',
    'thread_search',
    'visibility_reason',
    'obsidian_get_note',
    'obsidian_search',
    'read_schema',
    'search_schema',
    'read_knowledge_base',
    'recall_memory',
    'get_range',
    'get_range_as_csv',
    'find_cells',
]);
const READONLY_PREFIX_TOKENS = new Set([
    'get', 'list', 'search', 'read', 'query', 'find', 'describe',
    'inspect', 'view', 'count', 'stats', 'status', 'check', 'verify', 'lookup', 'validate',
]);
/**
 * Positive vocabulary of audited passive resource nouns, qualifiers, and prepositions
 * permitted after a leading read-only verb. Any unknown token fails closed (`false`)
 * so unreviewed tools such as `get_magic_action`, `list_trigger_build`, or
 * `get_doc_attachment_upload_info` are never auto-approved in read-only mode.
 */
const AUDITED_READONLY_RESOURCE_TOKENS = new Set([
    // DevOps / Git / CI / Work-item / Org resources
    'work', 'item', 'items', 'workitem', 'workitems',
    'project', 'projects', 'program', 'programs',
    'repo', 'repos', 'repository', 'repositories', 'branch', 'branches',
    'change', 'request', 'requests', 'comment', 'comments',
    'file', 'files', 'blob', 'blobs', 'sprint', 'sprints',
    'version', 'versions', 'pipeline', 'pipelines', 'job', 'jobs', 'stage', 'stages',
    'step', 'steps', 'latest', 'vm', 'application', 'applications', 'orchestration',
    'release', 'brief', 'briefs', 'metadata', 'audit', 'attached', 'origin',
    'history', 'historys', 'category', 'resource', 'task', 'order', 'orders', 'appstack',
    'machine', 'machines', 'host', 'hosts', 'group', 'groups', 'log', 'logs',
    'organization', 'organizations', 'department', 'departments', 'ancestor', 'ancestors',
    'member', 'members', 'role', 'roles', 'user', 'users',
    'test', 'testcase', 'testcases', 'plan', 'plans', 'progress',
    'directory', 'directories', 'tag', 'tags', 'activity', 'activities',
    'relation', 'relations', 'effort', 'efforts', 'estimated',
    'service', 'connection', 'connections', 'attachment', 'attachments',
    // Data / SQL / BI / Docs / Sheets / Tables
    'schema', 'schemas', 'table', 'tables', 'column', 'columns',
    'row', 'rows', 'cell', 'cells', 'range', 'sheet', 'sheets',
    'base', 'bases', 'record', 'records', 'view', 'views',
    'dashboard', 'dashboards', 'board', 'boards', 'chart', 'charts',
    'widget', 'widgets', 'page', 'pages', 'doc', 'docs', 'document', 'documents',
    'block', 'blocks', 'node', 'nodes', 'folder', 'folders', 'template', 'templates',
    'permission', 'permissions', 'recent', 'query', 'queries', 'result', 'results',
    'stat', 'stats', 'status', 'metric', 'metrics', 'event', 'events',
    'tracking', 'data', 'readonly', 'governed', 'database', 'databases',
    'catalog', 'dataset', 'datasets', 'partition', 'partitions',
    'option', 'options', 'filter', 'filters', 'cond', 'format', 'dropdown',
    'float', 'pivot', 'changeset', 'revision', 'revisions', 'formula',
    'form', 'forms', 'submission', 'submissions', 'empty', 'hidden', 'style',
    'datasource', 'sources', 'plugin', 'plugins', 'builtin', 'component', 'components',
    'usage', 'structure', 'theme', 'example', 'examples', 'dsl', 'capability',
    'flow', 'primary', 'entity', 'entities', 'ai', 'app', 'guide',
    // Workflow / Content / Regression / Knowledge resources
    'workflow', 'workflows', 'manifest', 'manifests', 'runtime',
    'definition', 'definitions', 'manager', 'draft', 'drafts',
    'mechanism', 'mechanisms', 'reference', 'references',
    'baseline', 'baselines', 'candidate', 'candidates',
    'regression', 'regressions', 'correction', 'sample', 'samples', 'set', 'sets',
    'asset', 'assets', 'image', 'images', 'artifact', 'artifacts',
    'package', 'packages', 'material', 'offline', 'external', 'governance',
    'incremental', 'unified', 'dictionary', 'overview', 'infra', 'health',
    'knowledge', 'graph', 'output', 'contract', 'bi', 'analytics',
    'stock', 'hierarchy', 'recovery', 'q4', 'local', 'dossier',
    // Memory / Graph / Skills resources
    'memory', 'memories', 'space', 'spaces', 'label', 'labels',
    'crystal', 'crystals', 'community', 'communities', 'timeline',
    'review', 'reviews', 'skill', 'skills', 'context', 'bundle',
    'thread', 'threads', 'message', 'messages', 'wiki', 'note', 'notes',
    'claim', 'claims', 'working', 'profile', 'bridge', 'shortest', 'path',
    // Passive qualifiers & prepositions (strictly excluding conjunctions and/or/then/to)
    'all', 'current', 'my', 'id', 'ids', 'info', 'infos', 'detail', 'details',
    'config', 'field', 'fields', 'list', 'by', 'of', 'as', 'csv',
]);
/**
 * Audited passive DevOps/workflow resource-noun suffixes that legitimately contain a token
 * otherwise excluded from `AUDITED_READONLY_RESOURCE_TOKENS` (`commit`, `type`, `run`, `deploy`,
 * `patch`, `copy`), permitted strictly under leading `get` / `list` when every preceding token
 * is also in `AUDITED_READONLY_RESOURCE_TOKENS`.
 */
const READONLY_GET_LIST_PASSIVE_TAILS: readonly (readonly string[])[] = [
    ['commit'],
    ['commits'],
    ['type'],
    ['types'],
    ['type', 'field', 'config'],
    ['run'],
    ['runs'],
    ['run', 'log'],
    ['deploy', 'log'],
    ['deploy', 'machine', 'log'],
    ['deploy', 'order'],
    ['deploy', 'orders'],
    ['patch', 'sets'],
    ['working', 'copy'],
];
const READONLY_CONJUNCTION_TOKENS = new Set(['and', 'then', 'or', 'to']);
const DEFAULT_FORBIDDEN_TOKENS = new Set([
    'browser', 'playwright', 'desktop', 'terminal', 'shell', 'exec', 'execute', 'eval', 'evaluate',
    'delete', 'remove', 'drop', 'purge', 'kill', 'revoke', 'transfer', 'reset', 'clear', 'revert',
]);

function splitMcpToolTokens(toolName: string): string[] {
    return toolName
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
        .toLowerCase()
        .split(/[_\-.]+/)
        .filter(Boolean);
}

function stripAuditedGetListPassiveTail(tokens: readonly string[]): readonly string[] | null {
    if (tokens[0] !== 'get' && tokens[0] !== 'list') return null;
    if (tokens.some((tok) => READONLY_CONJUNCTION_TOKENS.has(tok))) return null;
    for (const tail of READONLY_GET_LIST_PASSIVE_TAILS) {
        if (tokens.length <= tail.length) continue;
        let matches = true;
        const offset = tokens.length - tail.length;
        for (let i = 0; i < tail.length; i += 1) {
            if (tokens[offset + i] !== tail[i]) {
                matches = false;
                break;
            }
        }
        if (matches) {
            return tokens.slice(0, offset);
        }
    }
    return null;
}

/**
 * Determines whether an MCP tool name on an allowlisted team server is safe to auto-approve
 * in a headless Digital Specialist session without interactive human approval.
 * Splits both separator-delimited (`_`, `-`, `.`) and camelCase tokens; in `read-only` mode,
 * only explicitly audited exact tool names or `<readonly_verb>` + strictly audited passive
 * resource tokens / DevOps passive tails pass, so all unknown tools fail closed (`false`).
 */
export function isSpecialistSafeMcpToolName(
    toolName: string,
    mode: SpecialistPermissionMode,
): boolean {
    const clean = mode === 'yolo' ? toolName : toolName.trim();
    if (!clean || clean.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(clean)) return false;
    // The caller verifies the external server grant and handles reserved servers separately.
    if (mode === 'yolo') return true;
    if (mode === 'read-only') {
        if (EXACT_READONLY_MCP_TOOLS.has(clean)) return true;
        const tokens = splitMcpToolTokens(clean);
        if (tokens.length < 2) return false;
        if (!READONLY_PREFIX_TOKENS.has(tokens[0]!)) return false;
        const resourceTokens = tokens.slice(1);
        if (resourceTokens.every((tok) => AUDITED_READONLY_RESOURCE_TOKENS.has(tok))) {
            return true;
        }
        const prefixWithoutPassiveTail = stripAuditedGetListPassiveTail(tokens);
        return prefixWithoutPassiveTail !== null
            && prefixWithoutPassiveTail.slice(1).every((tok) => AUDITED_READONLY_RESOURCE_TOKENS.has(tok));
    }
    const tokens = splitMcpToolTokens(clean);
    if (tokens.length === 0) return false;
    if (tokens.some((tok) => DEFAULT_FORBIDDEN_TOKENS.has(tok))) return false;
    if (tokens.includes('run') && tokens.includes('code')) return false;
    return true;
}

const SPECIALIST_REPORT_MAX_SUMMARY_CHARS = 1600;
const SPECIALIST_REPORT_MAX_ERROR_CHARS = 500;

/** Tool progress may be copied to a group card. Reject diagnostics, paths and identities
 * before clipping, allowing numeric step counts such as "Step 2/5". */
export function specialistProgressNote(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    const text = raw.slice(0, 1000).replace(/\s+/g, ' ').trim();
    if (!text) return '';
    const pathOrAddress = /[\\{}@＠<>=\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|(?<!\d)\/|\/(?!\d)|\b[\w-]+\.[a-z]{2,}\b|\d+(?:\.\d+){3}/i;
    const sensitive = /[\w-]{24,}|\d{7}|secret|passw|cookie|token|bearer|auth|api.?key|\bkey\b|credential|private|confidential|(?:session|account|staff|group|conversation).?id|(?:sr|sp)_\w{8,}|sk[-_]|ghp_|eyJ[\w-]+\.|凭据|密码|密钥|令牌|私密|隐私|保密|私聊|内部|机密|账号|手机号|身份证/i;
    const diagnostic = /\b(?:select|insert|update|delete|drop|stdout|stderr|traceback)\b/i;
    if (pathOrAddress.test(text) || sensitive.test(text) || diagnostic.test(text)) {
        return '工具正在处理，请稍候';
    }
    return Array.from(text).slice(0, 120).join('');
}

export interface SpecialistUnreportedTurnGuard {
    reportProgress: (message: string) => void;
    onTurnStarted: (prompt?: string) => void;
    markExplicitReport: () => void;
    markAwaitingApproval: () => void;
    onTurnCompleted: (assistantText: string) => Promise<boolean>;
    onTurnFailed: (errorReason: string, opts?: { fatal?: boolean }) => Promise<boolean>;
}

/**
 * Safety net for headless Digital Specialist sessions: if a turn finishes (completed, cancelled,
 * or failed) without the model explicitly calling `team_specialist(report_complete | report_fail | request_approval)`,
 * verifies whether the run is still `running` on the server and automatically settles it so runs
 * never hang as 2-hour zombies. Distinguishes temporary `request_approval` pauses from terminal reports
 * so post-approval continuation turns remain protected.
 */
export function createSpecialistUnreportedTurnGuard(opts: {
    runId: string;
    sessionId: string;
    serverUrl: string;
    getAuthToken: () => string | null | undefined;
    hasPendingMessages?: () => boolean;
    metadata?: () => Metadata | null;
    httpClient?: {
        get: (url: string, config: { headers: Record<string, string>; timeout: number }) => Promise<{ data?: any }>;
        post: (url: string, body: unknown, config: { headers: Record<string, string>; timeout: number }) => Promise<unknown>;
    };
    log?: (msg: string) => void;
}): SpecialistUnreportedTurnGuard {
    let terminalSettled = false;
    let pausedForApprovalThisTurn = false;
    const base = opts.serverUrl.replace(/\/+$/, '');
    const http = opts.httpClient ?? axios;
    const log = opts.log ?? (() => {});

    let progressActive = false;
    let lastProgressAt = -Infinity;
    let generation = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const cancelRetry = () => {
        progressActive = false;
        generation++;
        if (retry) clearTimeout(retry);
        retry = undefined;
    };
    type Settlement = { action: 'complete'; summary: string } | { action: 'fail'; error: string };
    const autoSettle = async (payload: Settlement, fatal = false, turn = generation): Promise<boolean> => {
        const stale = () => turn !== generation || terminalSettled || pausedForApprovalThisTurn;
        const schedule = () => {
            if (stale() || retry) return;
            retry = setTimeout(() => {
                retry = undefined;
                void autoSettle(payload, fatal, turn).catch(() => log('[specialist] Deferred settlement unavailable'));
            }, 10_000);
            retry.unref?.();
        };
        const deferred = () => {
            if (stale()) return true;
            if (fatal) return false;
            if (opts.hasPendingMessages?.() || hasUnreviewedChildren(opts.metadata?.() ?? null, true)) {
                schedule();
                return true;
            }
            return false;
        };
        if (deferred()) return false;
        const token = opts.getAuthToken()?.trim();
        if (!token) return false;
        const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
        try {
            const liveRes = await http.get(`${base}/v1/lmc/specialists/runs/${encodeURIComponent(opts.runId)}`, {
                headers,
                timeout: 10_000,
            });
            const status = liveRes?.data?.run?.status ?? liveRes?.data?.status;
            if (status && status !== 'running' && status !== 'queued') {
                if (status === 'completed' || status === 'failed' || status === 'cancelled') {
                    terminalSettled = true;
                }
                return false;
            }
        } catch {
            // Proceed to best-effort report; server enforces idempotency on terminal runs.
        }
        // A dispatch or report can arrive while checking live run status.
        if (deferred()) return false;
        try {
            await http.post(
                `${base}/v1/lmc/specialists/runs/${encodeURIComponent(opts.runId)}/report`,
                {
                    sessionId: opts.sessionId,
                    ...payload,
                    ...(payload.action === 'fail' ? { automatic: true } : {}),
                },
                { headers, timeout: 15_000 },
            );
            cancelRetry();
            terminalSettled = true;
            log(`[specialist] Auto-settled run ${opts.runId} as ${payload.action} at turn end`);
            return true;
        } catch (err) {
            if ((err as { response?: { data?: { code?: string } } } | null)?.response?.data?.code === 'child_review_pending') schedule();
            log(`[specialist] Auto-settle failed for ${opts.runId}: ${err instanceof Error ? err.message : String(err)}`);
            return false;
        }
    };

    return {
        reportProgress(message) {
            const now = Date.now();
            if (!progressActive || terminalSettled || pausedForApprovalThisTurn || now - lastProgressAt < 5000) return;
            if (!opts.sessionId || !SAFE_SPECIALIST_RUN_ID_RE.test(opts.runId)
                || opts.metadata?.()?.specialist?.runId !== opts.runId) return;
            const note = specialistProgressNote(message);
            if (!note) return;
            lastProgressAt = now;
            const turn = generation;
            void Promise.resolve().then(async () => {
                if (generation !== turn || opts.metadata?.()?.specialist?.runId !== opts.runId) return;
                const token = opts.getAuthToken()?.trim();
                if (!token) return;
                await http.post(base + '/v1/lmc/specialists/runs/' + encodeURIComponent(opts.runId) + '/report', {
                    sessionId: opts.sessionId, action: 'progress', transient: true, note,
                }, { headers: { Authorization: 'Bearer ' + token }, timeout: 5000 });
            }).catch(() => {});
        },
        onTurnStarted(prompt) {
            cancelRetry();
            progressActive = true;
            pausedForApprovalThisTurn = false;
            // Only a completed child on this lead's live dispatch board can contribute a checkpoint.
            if (terminalSettled || !prompt?.trimStart().startsWith('[from your worker ')) return;
            const report = parseEnvelope(prompt);
            const hub = opts.metadata?.()?.orchestration;
            if (hub?.role !== 'hub' || report?.kind !== 'report' || report.status !== 'done' || !report.fields.dispatch) return;
            const child = hub.board?.find(row => row.id === report.id && row.attempt === report.attempt
                && row.dispatchId === report.fields.dispatch && (row.state === 'done' || row.state === 'accepted')
                && hub.workers.some(worker => worker.sessionId === row.counterpart));
            const token = opts.getAuthToken()?.trim();
            if (!child || !token) return;
            const summary = (report.fields.summary || '').split(/\r?\n/)[0].trim().slice(0, 160);
            const safe = /[\\/{}@]|secret|passw|cookie|token|bearer|key|凭据|密码|密钥|令牌|sk-|ghp_|[\w-]{24,}|\d{7}/i.test(summary) ? '' : summary;
            void http.post(base + '/v1/lmc/specialists/runs/' + encodeURIComponent(opts.runId) + '/report', {
                sessionId: opts.sessionId, action: 'progress', note: '子节点已完成' + (safe ? '：' + safe : ''),
                checkpoint: { id: 'child:' + createHash('sha256').update(report.fields.dispatch).digest('hex').slice(0, 24),
                    stage: '子节点已完成', summary: safe || '已收到子节点回报' },
            }, { headers: { Authorization: 'Bearer ' + token }, timeout: 5000 }).catch(() => {});

        },
        markExplicitReport() {
            cancelRetry();
            terminalSettled = true;
        },
        markAwaitingApproval() {
            cancelRetry();
            pausedForApprovalThisTurn = true;
        },
        async onTurnCompleted(assistantText: string): Promise<boolean> {
            cancelRetry();
            const trimmed = assistantText.trim();
            if (trimmed) {
                const summary = trimmed.length > SPECIALIST_REPORT_MAX_SUMMARY_CHARS
                    ? `${trimmed.slice(0, SPECIALIST_REPORT_MAX_SUMMARY_CHARS - 1)}…`
                    : trimmed;
                return autoSettle({
                    action: 'complete',
                    summary,
                });
            }
            return autoSettle({
                action: 'fail',
                error: '专员本轮执行结束但未产出有效回复或结单摘要（可能因工具受限或空响应），已自动关闭避免挂起。',
            });
        },
        async onTurnFailed(errorReason: string, { fatal = true } = {}): Promise<boolean> {
            cancelRetry();
            const trimmed = errorReason.trim();
            const clean = trimmed
                ? (trimmed.length > SPECIALIST_REPORT_MAX_ERROR_CHARS
                    ? `${trimmed.slice(0, SPECIALIST_REPORT_MAX_ERROR_CHARS - 1)}…`
                    : trimmed)
                : '专员执行异常中止';
            return autoSettle({
                action: 'fail',
                error: clean,
            }, fatal);
        },
    };
}

/**
 * Tracks per-turn tool execution by `callId` alongside permission denials so mid-flight
 * progress chatter emitted while concurrent tool calls are still running is never mistaken
 * for a final post-tool conclusion at turn end.
 */
export interface SpecialistTurnOutputTracker {
    resetTurn: () => void;
    onToolCall: (callId?: string | null) => void;
    onToolResult: (callId?: string | null) => void;
    onPermissionDenied: (callId?: string | null, tool?: string) => void;
    onAssistantText: (delta: string) => void;
    getSnapshot: () => {
        lastTurnAssistantText: string;
        postToolAssistantText: string;
        deniedPermissionInTurn: boolean;
        deniedTool?: string;
        inFlightToolCalls: number;
    };
}

export function createSpecialistTurnOutputTracker(): SpecialistTurnOutputTracker {
    let sawAnyToolCall = false;
    let deniedPermissionInTurn = false;
    let deniedTool: string | undefined;
    let lastTurnAssistantText = '';
    let postToolAssistantText = '';
    let anonymousCallCounter = 0;
    const inFlightCallIds = new Set<string>();

    return {
        resetTurn() {
            sawAnyToolCall = false;
            deniedPermissionInTurn = false;
            deniedTool = undefined;
            lastTurnAssistantText = '';
            postToolAssistantText = '';
            anonymousCallCounter = 0;
            inFlightCallIds.clear();
        },
        onToolCall(callId?: string | null) {
            sawAnyToolCall = true;
            const key = typeof callId === 'string' && callId.trim()
                ? callId.trim()
                : `__anon_${++anonymousCallCounter}`;
            inFlightCallIds.add(key);
            postToolAssistantText = '';
        },
        onToolResult(callId?: string | null) {
            let removed = false;
            if (typeof callId === 'string' && callId.trim()) {
                removed = inFlightCallIds.delete(callId.trim());
            } else if (inFlightCallIds.size > 0) {
                const first = inFlightCallIds.values().next().value;
                if (first !== undefined) removed = inFlightCallIds.delete(first);
            }
            if (removed && inFlightCallIds.size === 0) {
                postToolAssistantText = '';
            }
        },
        onPermissionDenied(callId?: string | null, tool?: string) {
            if (tool && /^[\w.-]{1,128}(?:\/[\w.-]{1,128})?$/.test(tool)) deniedTool = tool;
            deniedPermissionInTurn = true;
            const removed = typeof callId === 'string' && callId.trim()
                ? inFlightCallIds.delete(callId.trim())
                : false;
            if (removed && inFlightCallIds.size === 0) {
                postToolAssistantText = '';
            }
        },
        onAssistantText(delta: string) {
            if (!delta) return;
            lastTurnAssistantText = (lastTurnAssistantText + delta).slice(-8000);
            if (sawAnyToolCall && inFlightCallIds.size === 0) {
                postToolAssistantText = (postToolAssistantText + delta).slice(-8000);
            }
        },
        getSnapshot() {
            return {
                lastTurnAssistantText,
                postToolAssistantText,
                deniedPermissionInTurn,
                ...(deniedTool ? { deniedTool } : {}),
                inFlightToolCalls: inFlightCallIds.size,
            };
        },
    };
}

/**
 * Resolves turn-end fallback settlement for headless specialist turns so opening pre-tool
 * or mid-flight progress chatter is never misreported as `completed` when unauthorized tool
 * calls were blocked/cancelled and no post-tool final conclusion was produced.
 */
export async function settleSpecialistTurnOutput(
    guard: SpecialistUnreportedTurnGuard | null | undefined,
    state: {
        lastTurnAssistantText: string;
        postToolAssistantText: string;
        deniedPermissionInTurn: boolean;
        deniedTool?: string;
    },
): Promise<boolean> {
    if (!guard) return false;
    const postTool = state.postToolAssistantText.trim();
    if (state.deniedPermissionInTurn && !postTool) {
        return guard.onTurnFailed('专员调用未授权工具' + (state.deniedTool ? '（' + state.deniedTool + '）' : '') + '被安全策略拦截，未产出最终结论。', { fatal: false });
    }
    return guard.onTurnCompleted(postTool || state.lastTurnAssistantText);
}
