import type { AccountRole } from '../access/policy';
import type { McpRelayPolicy, McpRelayResourceRule, PersonalRelayResourceClaim } from './types';

export type RelayToolCategory = 'read' | 'write' | 'blocked' | 'unknown';

export interface RelayPolicyActor {
    accountId: string;
    role: AccountRole;
    department?: string | null;
    deptPath?: string | null;
    displayName?: string | null;
    sessionId?: string | null;
}

export interface RelayToolDecision {
    allowed: boolean;
    category: RelayToolCategory;
    toolName: string;
    resourceKeys: string[];
    reason: string;
    message: string;
    shouldAudit: boolean;
}

// Built-in Figma MCP preset covering both official Figma remote MCP and figma-console/desktop MCP tool families.
export const FIGMA_PRESET_BLOCKED_TOOLS: readonly string[] = [
    'figma_execute',
    'figma_execute_across_files',
];

export const FIGMA_PRESET_READ_TOOLS: readonly string[] = [
    // Official Figma Remote MCP read-only tools
    'get_design_context',
    'get_variable_defs',
    'get_metadata',
    'get_screenshot',
    'get_code_connect_map',
    'get_code_connect_suggestions',
    'get_figjam',
    'whoami',
    // Figma Console / Desktop MCP read-only tools
    'figma_get_*',
    'figma_list_*',
    'figma_search_*',
    'figma_browse_*',
    'figma_audit_*',
    'figma_analyze_*',
    'figma_check_*',
    'figma_diff_*',
    'figma_blame_*',
    'figma_diagnose',
    'figma_scan_*',
    'figma_lint_*',
    'figma_take_screenshot',
    'figma_capture_screenshot',
    'figma_export_*',
    'figma_watch_console',
    'figma_ds_analyze',
    'figma_ds_extract_*',
    'figma_ds_status',
    'figma_ds_verify',
    'figjam_get_*',
    'ds_dashboard_refresh',
    'token_browser_refresh',
];

export const FIGMA_PRESET_WRITE_TOOLS: readonly string[] = [
    // Official Figma Remote MCP write tools
    'add_code_connect_map',
    'send_code_connect_mappings',
    'generate_figma_design',
    'generate_diagram',
    'create_*',
    'update_*',
    'delete_*',
    // Figma Console / Desktop MCP write tools
    'figma_create_*',
    'figma_update_*',
    'figma_delete_*',
    'figma_set_*',
    'figma_add_*',
    'figma_edit_*',
    'figma_rename_*',
    'figma_move_*',
    'figma_resize_*',
    'figma_clone_*',
    'figma_batch_*',
    'figma_post_*',
    'figma_apply_*',
    'figma_remove_*',
    'figma_append_*',
    'figma_reset_*',
    'figma_arrange_*',
    'figma_instantiate_*',
    'figma_import_*',
    'figma_setup_*',
    'figma_manage_*',
    'figma_reorder_*',
    'figma_duplicate_*',
    'figma_skip_*',
    'figma_focus_*',
    'figma_navigate',
    'figma_clear_console',
    'figma_reload_plugin',
    'figma_reconnect',
    'figma_ds_scaffold',
    'figma_ds_setup_storybook',
    'figjam_create_*',
    'figjam_auto_arrange',
];

export const FIGMA_BRIDGE_PRESET_READ_TOOLS: readonly string[] = [
    'list_channels',
    'join_channel',
    'get_document_info',
    'get_selection',
    'get_node_info',
    'get_nodes_info',
    'get_local_components',
    'get_styles',
    'scan_text_nodes',
    'export_node_as_image',
];

export const FIGMA_BRIDGE_PRESET_WRITE_TOOLS: readonly string[] = [
    'create_page',
    'create_component_instance',
    'clone_node',
    'create_frame',
    'create_rectangle',
    'create_text',
    'set_text_content',
    'set_multiple_text_contents',
    'set_fill_color',
    'set_stroke_color',
    'set_corner_radius',
    'move_node',
    'resize_node',
    'set_auto_layout',
    'delete_node',
];

const DEFAULT_RESOURCE_ARG_KEYS = new Set([
    'channel',
    'channel_id',
    'channelid',
    'filekey',
    'file_key',
    'fileid',
    'file_id',
    'fileurl',
    'file_url',
    'figmaurl',
    'figma_url',
    'nodeurl',
    'node_url',
    'url',
    'sourcefilekey',
    'source_file_key',
    'targetfilekey',
    'target_file_key',
    'resourcekey',
    'resource_key',
    'filekeys',
    'file_keys',
    'files',
]);

const FIGMA_URL_TOKEN_RE = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*figma\.com(?:\/[^\s"'<>)\]}]+)?/gi;
const FIGMA_PATH_RE = /^\/(?:design|file|board|slides|proto|make|deck)\/([A-Za-z0-9_-]{8,128})(?:\/(.*))?$/i;
const SAFE_DIRECT_KEY_RE = /^[A-Za-z0-9._:/-]{4,160}$/;
const SAFE_BRIDGE_CHANNEL_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

function toolNameVariants(toolName: string): string[] {
    const clean = toolName.trim().toLowerCase();
    if (!clean) return [];
    const variants = new Set<string>([clean]);
    // Strip common MCP namespacing separators (`server/tool`, `mcp__server__tool`, `server:tool`)
    const slashParts = clean.split('/');
    if (slashParts.length > 1 && slashParts[slashParts.length - 1]) {
        variants.add(slashParts[slashParts.length - 1]);
    }
    const doubleUnderscoreParts = clean.split('__');
    if (doubleUnderscoreParts.length > 1 && doubleUnderscoreParts[doubleUnderscoreParts.length - 1]) {
        variants.add(doubleUnderscoreParts[doubleUnderscoreParts.length - 1]);
    }
    const colonParts = clean.split(':');
    if (colonParts.length > 1 && colonParts[colonParts.length - 1]) {
        variants.add(colonParts[colonParts.length - 1]);
    }
    return [...variants];
}

function matchesPattern(toolName: string, pattern: string, includeNamespaceSuffix = false): boolean {
    const p = pattern.trim().toLowerCase();
    if (!p) return false;
    const candidates = includeNamespaceSuffix ? toolNameVariants(toolName) : [toolName.trim().toLowerCase()];
    for (const candidate of candidates) {
        if (!candidate) continue;
        if (p.endsWith('*')) {
            if (candidate.startsWith(p.slice(0, -1))) return true;
        } else if (candidate === p) {
            return true;
        }
    }
    return false;
}

function matchesAnyPattern(toolName: string, patterns: readonly string[], includeNamespaceSuffix = false): boolean {
    return patterns.some((p) => matchesPattern(toolName, p, includeNamespaceSuffix));
}

export function extractFigmaKeysStrict(raw: string): { keys: string[]; incomplete: boolean } {
    const out: string[] = [];
    const seen = new Set<string>();
    let incomplete = false;
    FIGMA_URL_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    let matchedAny = false;
    while ((match = FIGMA_URL_TOKEN_RE.exec(raw)) !== null) {
        matchedAny = true;
        const token = match[0];
        let parsed: URL;
        try {
            parsed = new URL(/^https?:\/\//i.test(token) ? token : `https://${token}`);
        } catch {
            incomplete = true;
            continue;
        }
        const host = parsed.hostname.toLowerCase();
        if (host !== 'figma.com' && !host.endsWith('.figma.com')) {
            incomplete = true;
            continue;
        }
        const pathMatch = FIGMA_PATH_RE.exec(parsed.pathname);
        if (!pathMatch?.[1]) {
            incomplete = true;
            continue;
        }
        const baseKey = pathMatch[1];
        if (!seen.has(baseKey)) {
            seen.add(baseKey);
            out.push(baseKey);
        }
        const rest = pathMatch[2] ?? '';
        if (rest) {
            const segments = rest.split('/');
            for (let i = 0; i < segments.length; i++) {
                if (segments[i].toLowerCase() === 'branch') {
                    const nextSeg = segments[i + 1] ?? '';
                    if (!/^[A-Za-z0-9_-]{8,128}$/.test(nextSeg)) {
                        incomplete = true;
                    } else if (!seen.has(nextSeg)) {
                        seen.add(nextSeg);
                        out.push(nextSeg);
                    }
                }
            }
        }
    }
    if (!matchedAny && /figma\.com/i.test(raw)) {
        incomplete = true;
    }
    return { keys: out, incomplete };
}

export function extractFigmaKeysFromString(raw: string): string[] {
    return extractFigmaKeysStrict(raw).keys;
}

/**
 * Normalizes a user-supplied resource identifier (accepts either a raw Figma fileKey or a full Figma URL).
 * Returns null if invalid or ambiguous.
 */
export function normalizeRelayResourceKey(
    raw: string,
    preset: 'custom' | 'figma' | 'figma_bridge' = 'figma',
): string | null {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 512) return null;
    if (preset === 'figma_bridge') {
        return SAFE_BRIDGE_CHANNEL_KEY_RE.test(trimmed) ? trimmed : null;
    }
    if (preset === 'figma' && /figma\.com/i.test(trimmed)) {
        const res = extractFigmaKeysStrict(trimmed);
        if (res.incomplete || res.keys.length === 0) return null;
        return res.keys[0];
    }
    if (!SAFE_DIRECT_KEY_RE.test(trimmed)) return null;
    return trimmed;
}

export interface ExtractedResources {
    keys: string[];
    /** True when argument depth/size limits were exceeded or a Figma URL could not be parsed cleanly. */
    incomplete: boolean;
}

/**
 * Recursively extracts all referenced resource keys and flags incomplete parses so
 * deep-nested / oversized / malformed payloads fail closed instead of bypassing ACLs.
 */
export function extractResourceKeysDetailed(
    args: unknown,
    policy: McpRelayPolicy,
): ExtractedResources {
    const keys = new Set<string>();
    let incomplete = false;
    const argKeySet = new Set(DEFAULT_RESOURCE_ARG_KEYS);
    for (const k of policy.resourceArgKeys ?? []) {
        argKeySet.add(k.trim().toLowerCase());
    }
    const isFigma = policy.preset === 'figma';

    const visit = (value: unknown, parentKey: string, depth: number) => {
        if (value === null || value === undefined) return;
        if (depth > 4) {
            incomplete = true;
            return;
        }
        if (typeof value === 'string') {
            const trimmed = value.trim();
            if (!trimmed) return;
            if (isFigma && /figma\.com/i.test(trimmed)) {
                const strict = extractFigmaKeysStrict(trimmed);
                if (strict.incomplete || strict.keys.length === 0) {
                    incomplete = true;
                }
                for (const k of strict.keys) keys.add(k);
                return;
            }
            if (parentKey && argKeySet.has(parentKey.toLowerCase())) {
                const keyRe = policy.preset === 'figma_bridge' ? SAFE_BRIDGE_CHANNEL_KEY_RE : SAFE_DIRECT_KEY_RE;
                if (keyRe.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
                    keys.add(trimmed);
                } else {
                    incomplete = true;
                }
            }
            return;
        }
        if (Array.isArray(value)) {
            if (value.length > 64) incomplete = true;
            for (const item of value.slice(0, 64)) {
                visit(item, parentKey, depth + 1);
            }
            return;
        }
        if (typeof value === 'object') {
            const entries = Object.entries(value as Record<string, unknown>);
            if (entries.length > 128) incomplete = true;
            for (const [k, v] of entries.slice(0, 128)) {
                visit(v, k, depth + 1);
            }
        }
    };

    visit(args, '', 0);
    return { keys: [...keys], incomplete };
}

export function extractResourceKeysFromArgs(
    args: unknown,
    policy: McpRelayPolicy,
): string[] {
    return extractResourceKeysDetailed(args, policy).keys;
}

export function classifyRelayTool(toolName: string, policy: McpRelayPolicy): RelayToolCategory {
    const blockedPatterns = [
        ...(policy.preset === 'figma' ? FIGMA_PRESET_BLOCKED_TOOLS : []),
        ...(policy.blockedTools ?? []),
    ];
    // Blocked tool check matches namespace-stripped suffixes too so `figma/figma_execute` cannot bypass.
    if (matchesAnyPattern(toolName, blockedPatterns, true)) {
        return 'blocked';
    }

    const writePatterns = [
        ...(policy.preset === 'figma' ? FIGMA_PRESET_WRITE_TOOLS : []),
        ...(policy.preset === 'figma_bridge' ? FIGMA_BRIDGE_PRESET_WRITE_TOOLS : []),
        ...(policy.writeTools ?? []),
    ];
    const readPatterns = [
        ...(policy.preset === 'figma' ? FIGMA_PRESET_READ_TOOLS : []),
        ...(policy.preset === 'figma_bridge' ? FIGMA_BRIDGE_PRESET_READ_TOOLS : []),
        ...(policy.readOnlyTools ?? []),
    ];

    if (matchesAnyPattern(toolName, writePatterns, true)) {
        return 'write';
    }
    if (matchesAnyPattern(toolName, readPatterns, false)) {
        return 'read';
    }
    return policy.failClosedUnknownTools !== false ? 'unknown' : 'read';
}

function matchesResourceWriteRule(rule: McpRelayResourceRule, actor: RelayPolicyActor): boolean {
    if (actor.role === 'admin') return true;
    if (rule.mode === 'read_only') return false;
    if (rule.mode === 'team_write') return true;
    if (rule.ownerAccountId && rule.ownerAccountId === actor.accountId) return true;
    if (rule.allowedAccountIds?.includes(actor.accountId)) return true;
    if (rule.allowedRoles?.includes(actor.role)) return true;
    const deptTokens = new Set<string>();
    if (actor.department?.trim()) deptTokens.add(actor.department.trim());
    if (actor.deptPath?.trim()) {
        deptTokens.add(actor.deptPath.trim());
        for (const seg of actor.deptPath.split(/[\/|>]/)) {
            if (seg.trim()) deptTokens.add(seg.trim());
        }
    }
    if (deptTokens.size > 0 && rule.allowedDepartments?.some((d) => deptTokens.has(d.trim()))) return true;
    return false;
}

export function evaluateRelayToolCall(
    policy: McpRelayPolicy,
    personalClaims: Readonly<Record<string, PersonalRelayResourceClaim>> | undefined,
    actor: RelayPolicyActor,
    toolName: string,
    args: unknown,
): RelayToolDecision {
    const cleanTool = toolName.trim();
    const extracted = extractResourceKeysDetailed(args, policy);
    const resourceKeys = extracted.keys;
    const category = classifyRelayTool(cleanTool, policy);

    // Full admin is unrestricted across Yulor (non-read calls are still audited for traceability).
    if (actor.role === 'admin') {
        return {
            allowed: true,
            category,
            toolName: cleanTool,
            resourceKeys,
            reason: category === 'read' ? 'read_allowed' : 'admin_override',
            message: 'ok',
            shouldAudit: category !== 'read',
        };
    }

    // Strict fail-closed for unclassified/unknown tools (never bypassed by allow_all or team_write).
    if (category === 'unknown') {
        return {
            allowed: false,
            category,
            toolName: cleanTool,
            resourceKeys,
            reason: 'unknown_tool_denied',
            message: `工具 ${cleanTool} 未在读写白名单中登记，共享账号策略默认拒绝调用`,
            shouldAudit: true,
        };
    }

    if (category === 'blocked') {
        const elevated = policy.elevatedToolAccounts?.includes(actor.accountId) === true;
        if (!elevated) {
            return {
                allowed: false,
                category,
                toolName: cleanTool,
                resourceKeys,
                reason: 'tool_blocked',
                message: `工具 ${cleanTool} 属于高风险执行接口，当前账号无权在共享账号上调用（仅管理员或白名单人员可用）`,
                shouldAudit: true,
            };
        }
    }

    const ruleByKey = new Map<string, McpRelayResourceRule>();
    for (const rule of policy.resourceRules ?? []) {
        ruleByKey.set(rule.resourceKey, rule);
    }

    if (category === 'read') {
        // Double-lock personal channel read isolation for Figma Bridge: members cannot read or join
        // another member's personal channel even if they guess its channel ID.
        if (policy.preset === 'figma_bridge') {
            if (extracted.incomplete) {
                return {
                    allowed: false,
                    category,
                    toolName: cleanTool,
                    resourceKeys,
                    reason: 'incomplete_resource_parse',
                    message: `只读操作 ${cleanTool} 的频道参数不合法或结构过深，已按最小权限原则拒绝执行`,
                    shouldAudit: true,
                };
            }
            for (const key of resourceKeys) {
                if (ruleByKey.has(key)) continue;
                const claim = personalClaims?.[key];
                if (claim && claim.ownerAccountId !== actor.accountId) {
                    const labelSuffix = claim.label ? `「${claim.label}」` : `(${key})`;
                    return {
                        allowed: false,
                        category,
                        toolName: cleanTool,
                        resourceKeys,
                        reason: 'personal_resource_owned_by_other',
                        message: `个人频道 ${labelSuffix} 归属其他成员，不可读取或加入`,
                        shouldAudit: true,
                    };
                }
            }
        }
        return {
            allowed: true,
            category,
            toolName: cleanTool,
            resourceKeys,
            reason: 'read_allowed',
            message: 'ok',
            shouldAudit: false,
        };
    }

    // Incomplete argument/URL parse fails closed on write/elevated calls.
    if (extracted.incomplete) {
        return {
            allowed: false,
            category,
            toolName: cleanTool,
            resourceKeys,
            reason: 'incomplete_resource_parse',
            message: `写操作 ${cleanTool} 的参数结构过深、过大或包含无法解析的链接，已按最小权限原则拒绝执行`,
            shouldAudit: true,
        };
    }

    // Write tool (or elevated blocked tool) governance:
    const requireKey = policy.requireResourceKeyForWrite !== false
        && (policy.preset === 'figma' || policy.preset === 'figma_bridge' || ruleByKey.size > 0 || policy.allowMemberPersonalResources === true);
    const keyHintText = policy.preset === 'figma_bridge'
        ? '频道 ID（channel）'
        : '文件标识（fileKey / Figma 链接）';

    if (resourceKeys.length === 0) {
        if (category === 'blocked') {
            return {
                allowed: false,
                category,
                toolName: cleanTool,
                resourceKeys,
                reason: 'missing_resource_key',
                message: `高风险工具 ${cleanTool} 必须明确指定目标${keyHintText}`,
                shouldAudit: true,
            };
        }
        if (requireKey && policy.defaultWritePolicy !== 'allow_all') {
            return {
                allowed: false,
                category,
                toolName: cleanTool,
                resourceKeys,
                reason: 'missing_resource_key',
                message: `共享账号写操作 ${cleanTool} 必须明确指定目标${keyHintText}，未指定时默认拒绝写入`,
                shouldAudit: true,
            };
        }
        if (policy.defaultWritePolicy === 'allow_all') {
            return {
                allowed: true,
                category,
                toolName: cleanTool,
                resourceKeys,
                reason: 'default_write_allow',
                message: 'ok',
                shouldAudit: true,
            };
        }
        return {
            allowed: false,
            category,
            toolName: cleanTool,
            resourceKeys,
            reason: 'default_write_denied',
            message: `当前共享 MCP 默认仅允许只读访问，账号无权执行写操作 ${cleanTool}`,
            shouldAudit: true,
        };
    }

    for (const key of resourceKeys) {
        const adminRule = ruleByKey.get(key);
        if (adminRule) {
            if (!matchesResourceWriteRule(adminRule, actor)) {
                const labelSuffix = adminRule.label ? `「${adminRule.label}」` : `(${key})`;
                const reason = adminRule.mode === 'read_only' ? 'resource_read_only' : 'resource_write_denied';
                const message = adminRule.mode === 'read_only'
                    ? `项目 ${labelSuffix} 已被管理员设为只读保护，仅允许查阅，禁止通过 MCP 修改`
                    : `当前账号不在项目 ${labelSuffix} 的写入白名单内，禁止执行 ${cleanTool}`;
                return {
                    allowed: false,
                    category,
                    toolName: cleanTool,
                    resourceKeys,
                    reason,
                    message,
                    shouldAudit: true,
                };
            }
            continue;
        }

        const claim = policy.allowMemberPersonalResources === true ? personalClaims?.[key] : undefined;
        if (claim) {
            if (claim.ownerAccountId === actor.accountId) {
                continue;
            }
            const labelSuffix = claim.label ? `「${claim.label}」` : `(${key})`;
            return {
                allowed: false,
                category,
                toolName: cleanTool,
                resourceKeys,
                reason: 'personal_resource_owned_by_other',
                message: `项目 ${labelSuffix} 为其他成员登记的个人子项目，当前账号仅可只读查看，禁止修改`,
                shouldAudit: true,
            };
        }

        if (policy.defaultWritePolicy !== 'allow_all') {
            const hint = policy.allowMemberPersonalResources === true
                ? '；若这是你新建的个人子项目，请先在 Yulor 能力市场登记该 Figma 链接后再写入'
                : '';
            return {
                allowed: false,
                category,
                toolName: cleanTool,
                resourceKeys,
                reason: 'unlisted_resource_write_denied',
                message: `项目 (${key}) 未在写入白名单中，默认禁止执行 ${cleanTool}${hint}`,
                shouldAudit: true,
            };
        }
    }

    return {
        allowed: true,
        category,
        toolName: cleanTool,
        resourceKeys,
        reason: 'write_allowed',
        message: 'ok',
        shouldAudit: true,
    };
}

export interface JsonRpcRelayInspectionResult {
    forward: boolean;
    httpStatus?: number;
    responseBody?: unknown;
    auditedDecisions: RelayToolDecision[];
}

function invalidJsonRpcResult(reason: string, message: string): JsonRpcRelayInspectionResult {
    return {
        forward: false,
        httpStatus: 400,
        responseBody: {
            jsonrpc: '2.0',
            id: null,
            error: {
                code: -32700,
                message,
                data: { code: reason },
            },
        },
        auditedDecisions: [{
            allowed: false,
            category: 'unknown',
            toolName: '(malformed-rpc)',
            resourceKeys: [],
            reason,
            message,
            shouldAudit: true,
        }],
    };
}

/**
 * Inspects a Streamable HTTP JSON-RPC 2.0 POST body before forwarding to an upstream MCP server.
 * Fails closed (with full audit recording) on empty/invalid JSON, malformed batch items,
 * invalid `tools/call` arguments, or denied tool invocations.
 */
export function inspectMcpRelayPostBody(
    rawBody: Buffer | undefined,
    policy: McpRelayPolicy,
    personalClaims: Readonly<Record<string, PersonalRelayResourceClaim>> | undefined,
    actor: RelayPolicyActor,
): JsonRpcRelayInspectionResult {
    if (!rawBody || rawBody.length === 0) {
        return invalidJsonRpcResult('empty_json_rpc_body', '受权限策略保护的 MCP POST 请求不能为空');
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
        return invalidJsonRpcResult('invalid_json_rpc', '受权限策略保护的 MCP 转发仅接受合法 JSON-RPC 2.0 请求体');
    }

    const isBatch = Array.isArray(parsed);
    if (Array.isArray(parsed) && parsed.length === 0) {
        return invalidJsonRpcResult('empty_json_rpc_batch', 'JSON-RPC 批量请求不能为空数组');
    }
    if (!isBatch && (!parsed || typeof parsed !== 'object')) {
        return invalidJsonRpcResult('invalid_json_rpc_root', 'JSON-RPC 请求体必须为对象或非空数组');
    }

    const messages: unknown[] = isBatch ? (parsed as unknown[]) : [parsed];
    const auditedDecisions: RelayToolDecision[] = [];
    const deniedErrors: Array<{ id: unknown; decision: RelayToolDecision }> = [];

    for (const msg of messages) {
        if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
            return invalidJsonRpcResult('invalid_json_rpc_item', 'JSON-RPC 请求项必须为合法对象');
        }
        const rec = msg as Record<string, unknown>;
        if (typeof rec.method !== 'string') continue;
        if (rec.method.trim().toLowerCase() !== 'tools/call') continue;

        if (!rec.params || typeof rec.params !== 'object' || Array.isArray(rec.params)) {
            const dec: RelayToolDecision = {
                allowed: false,
                category: 'unknown',
                toolName: '(missing-params)',
                resourceKeys: [],
                reason: 'invalid_tool_params',
                message: 'MCP tools/call 缺少合法 params 对象',
                shouldAudit: true,
            };
            auditedDecisions.push(dec);
            deniedErrors.push({ id: rec.id ?? null, decision: dec });
            continue;
        }
        const params = rec.params as Record<string, unknown>;
        const toolName = typeof params.name === 'string' ? params.name.trim() : '';
        if (!toolName) {
            const dec: RelayToolDecision = {
                allowed: false,
                category: 'unknown',
                toolName: '(missing-name)',
                resourceKeys: [],
                reason: 'missing_tool_name',
                message: 'MCP tools/call 缺少工具名称',
                shouldAudit: true,
            };
            auditedDecisions.push(dec);
            deniedErrors.push({ id: rec.id ?? null, decision: dec });
            continue;
        }
        if (params.arguments !== undefined && (params.arguments === null || typeof params.arguments !== 'object' || Array.isArray(params.arguments))) {
            const dec: RelayToolDecision = {
                allowed: false,
                category: classifyRelayTool(toolName, policy),
                toolName,
                resourceKeys: [],
                reason: 'invalid_tool_arguments',
                message: `MCP tools/call (${toolName}) 的 arguments 必须为 JSON 对象`,
                shouldAudit: true,
            };
            auditedDecisions.push(dec);
            deniedErrors.push({ id: rec.id ?? null, decision: dec });
            continue;
        }
        const decision = evaluateRelayToolCall(policy, personalClaims, actor, toolName, params.arguments);
        if (decision.shouldAudit) {
            auditedDecisions.push(decision);
        }
        if (!decision.allowed) {
            deniedErrors.push({ id: rec.id ?? null, decision });
        }
    }

    if (deniedErrors.length > 0) {
        const toRpcError = (entry: { id: unknown; decision: RelayToolDecision }) => ({
            jsonrpc: '2.0',
            id: entry.id ?? null,
            error: {
                code: -32003,
                message: entry.decision.message,
                data: {
                    code: entry.decision.reason,
                    toolName: entry.decision.toolName,
                    resourceKeys: entry.decision.resourceKeys,
                },
            },
        });
        return {
            forward: false,
            httpStatus: 200,
            responseBody: isBatch ? deniedErrors.map(toRpcError) : toRpcError(deniedErrors[0]),
            auditedDecisions,
        };
    }

    return { forward: true, auditedDecisions };
}
