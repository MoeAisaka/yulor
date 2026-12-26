import { ORCHESTRATION_TOOL_NAMES } from '@/modules/orchestration/toolSchemas';

export type SpecialistPermissionMode = 'default' | 'read-only';

export interface SpecialistBirthContext {
    specialistId: string;
    runId: string;
    permissionMode: SpecialistPermissionMode;
    allowedMarketplaceItemIds?: string[];
}

const SAFE_SPECIALIST_ID_RE = /^sp_[a-z0-9]{8,24}$/;
const SAFE_SPECIALIST_RUN_ID_RE = /^sr_[a-z0-9]{10,32}$/;
const SAFE_ITEM_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Tools strictly excluded from every Digital Specialist session (both HTTP Happy MCP
 * and the Codex/Agy STDIO bridge, and pre-approved allowedTools).
 *
 * Digital Specialists run under the host admin account on behalf of arbitrary audience
 * members or external webhooks, so they must NEVER receive admin governance, worker
 * orchestration, extension management, LAN/Companion, cross-session mail/transcripts,
 * or account-private tools.
 */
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
    'manage_worktree',
    'post_review_item',
    'list_review_items',
    'resolve_review_item',
    'terminal_read',
    'terminal_send',
    'terminal_close',
    'preview_start',
    'preview_stop',
]);

export function isSpecialistSessionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
    const id = env.LMC_SPECIALIST_ID?.trim();
    return Boolean(id && SAFE_SPECIALIST_ID_RE.test(id));
}

export function normalizeSpecialistPermissionMode(raw: unknown): SpecialistPermissionMode {
    return raw === 'read-only' || raw === 'plan' ? 'read-only' : 'default';
}

export function clampSpecialistPermissionModeForEngine(
    engine: 'claude' | 'codex' | 'agy',
    specialistMode: SpecialistPermissionMode,
): 'default' | 'plan' | 'read-only' {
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
): 'default' | 'plan' | 'read-only' {
    if (birth.permissionMode === 'read-only') {
        return engine === 'claude' ? 'plan' : 'read-only';
    }
    if (incoming === 'read-only' || incoming === 'plan') {
        return engine === 'claude' ? 'plan' : 'read-only';
    }
    return 'default';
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
    const permissionMode = normalizeSpecialistPermissionMode(env.LMC_SPECIALIST_PERMISSION_MODE);
    const rawItems = env.LMC_SPECIALIST_ALLOWED_ITEMS?.trim();
    const allowedMarketplaceItemIds = rawItems
        ? sanitizeSpecialistAllowedItems(rawItems.split(','))
        : undefined;
    return {
        specialistId,
        runId,
        permissionMode,
        ...(allowedMarketplaceItemIds && allowedMarketplaceItemIds.length > 0 ? { allowedMarketplaceItemIds } : {}),
    };
}

export function buildSpecialistEnvVars(ctx: SpecialistBirthContext): Record<string, string> {
    const allowed = sanitizeSpecialistAllowedItems(ctx.allowedMarketplaceItemIds);
    return {
        LMC_SPECIALIST_ID: ctx.specialistId,
        LMC_SPECIALIST_RUN_ID: ctx.runId,
        LMC_SPECIALIST_PERMISSION_MODE: normalizeSpecialistPermissionMode(ctx.permissionMode),
        ...(allowed.length > 0 ? { LMC_SPECIALIST_ALLOWED_ITEMS: allowed.join(',') } : {}),
    };
}
