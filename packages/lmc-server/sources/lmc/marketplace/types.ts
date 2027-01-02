import { z } from 'zod';

export const MARKETPLACE_KINDS = ['mcp', 'skill', 'workflow', 'context'] as const;
export type MarketplaceKind = (typeof MARKETPLACE_KINDS)[number];

export const MARKETPLACE_POLICIES = ['required', 'default_on', 'optional', 'disabled'] as const;
export type MarketplacePolicy = (typeof MARKETPLACE_POLICIES)[number];

export const MARKETPLACE_CATEGORIES = [
    'core',
    'collaboration',
    'engineering',
    'design',
    'product',
    'operations',
    'qa',
    'docs',
    'productivity',
    'custom',
] as const;
export type MarketplaceCategory = (typeof MARKETPLACE_CATEGORIES)[number];

export const MCP_TRANSPORTS = ['builtin', 'http', 'sse', 'stdio'] as const;
export type McpTransport = (typeof MCP_TRANSPORTS)[number];

export const MCP_OAUTH_MODES = ['none', 'auto', 'oauth2'] as const;
export type McpOAuthMode = (typeof MCP_OAUTH_MODES)[number];

export const McpOAuthConfigSchema = z.object({
    mode: z.enum(MCP_OAUTH_MODES).default('auto'),
    scopes: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
    clientId: z.string().trim().min(1).max(256).optional(),
    /** Optional explicit OAuth 2.0 Authorization Server issuer URL (HTTPS required for non-admin items). */
    authorizationServer: z.string().trim().max(512).optional(),
}).strict();
export type McpOAuthConfig = z.infer<typeof McpOAuthConfigSchema>;

export type McpOAuthConnectionState = 'none' | 'disconnected' | 'connected' | 'expired' | 'error';

export interface McpOAuthStatusView {
    supported: boolean;
    mode: McpOAuthMode;
    status: McpOAuthConnectionState;
    connected: boolean;
    issuer?: string;
    scopes?: string[];
    connectedAt?: number;
    refreshedAt?: number;
    /** Unix timestamp (seconds) when current access token expires, if provided by the IdP. */
    expiresAt?: number | null;
    hasRefreshToken: boolean;
    lastError?: string | null;
    /** True when the saved OAuth grant was bound to a different MCP resource URL than the current config. */
    urlMismatch?: boolean;
}

export interface StoredMcpOAuthState {
    itemId: string;
    /** Canonical MCP resource URL (fragment stripped) bound when authorized; token is refused if URL changes. */
    resourceUrl: string;
    /** RFC 8707 resource identifier advertised by PRM (or canonical resourceUrl). */
    resource: string;
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    registrationEndpoint?: string;
    redirectUri?: string;
    /** True ONLY when the auth server endpoints were admin-controlled/trusted at grant time (allows RFC1918/HTTP refresh). */
    allowPrivateEndpoints?: boolean;
    tokenEndpointAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
    clientId: string;
    /** Sealed client secret (AES-256-GCM with per-account/item AAD); never returned to clients. */
    sealedClientSecret?: string;
    dynamicallyRegistered?: boolean;
    scopes: string[];
    /** Sealed access token (AES-256-GCM with per-account/item AAD); never returned to Web clients. */
    sealedAccessToken?: string;
    /** Sealed refresh token (AES-256-GCM with per-account/item AAD); never returned to Web clients or CLI. */
    sealedRefreshToken?: string;
    tokenType?: string;
    /** Unix timestamp (seconds) when access token expires. */
    expiresAt?: number | null;
    connectedAt?: number;
    refreshedAt?: number;
    lastError?: string | null;
    updatedAt: number;
}

export const McpOAuthStartInputSchema = z.object({
    scopes: z.array(z.string().trim().min(1).max(128)).max(32).optional(),
    clientId: z.string().trim().min(1).max(256).optional(),
    clientSecret: z.string().trim().min(1).max(2048).optional(),
    authorizationServer: z.string().trim().max(512).optional(),
}).strict();
export type McpOAuthStartInput = z.infer<typeof McpOAuthStartInputSchema>;

export const McpOAuthCompleteInputSchema = z.object({
    callbackUrl: z.string().trim().min(1).max(8192),
}).strict();
export type McpOAuthCompleteInput = z.infer<typeof McpOAuthCompleteInputSchema>;

export const SAFE_ITEM_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
export const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
export const SAFE_SECRET_KEY_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
export const SAFE_ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,191}$/;
export const SAFE_FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const SAFE_DEPT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const MARKETPLACE_AUDIENCE_MODES = ['all', 'targeted'] as const;
export type MarketplaceAudienceMode = (typeof MARKETPLACE_AUDIENCE_MODES)[number];

/**
 * Optional department/member targeting scope for team, built-in, and host-shared items.
 * - `mode: 'all'` applies to everyone (default).
 * - `mode: 'targeted'` applies only to accounts not in `excludeAccountIds` that either
 *   appear in `accountIds` or belong to any department (or sub-department) listed in `deptIds`.
 *   An empty targeted audience matches 0 members (fail-closed).
 */
export const MarketplaceAudienceSchema = z.object({
    mode: z.enum(MARKETPLACE_AUDIENCE_MODES).default('all'),
    deptIds: z.array(z.string().trim().regex(SAFE_DEPT_ID_RE)).max(64).default([]),
    accountIds: z.array(z.string().regex(SAFE_ACCOUNT_ID_RE)).max(200).default([]),
    excludeAccountIds: z.array(z.string().regex(SAFE_ACCOUNT_ID_RE)).max(200).default([]),
}).strict();
export type MarketplaceAudience = z.infer<typeof MarketplaceAudienceSchema>;

export interface AccountAudienceContext {
    /** Normalized directory department IDs (including ancestors so parent-dept targeting matches sub-depts). */
    deptIds: readonly string[];
}

export const ConfigFieldTargetSchema = z.enum(['url', 'header', 'env', 'arg_template', 'command']);
export type ConfigFieldTarget = z.infer<typeof ConfigFieldTargetSchema>;

export const MarketplaceFieldSpecSchema = z.object({
    key: z.string().regex(SAFE_FIELD_KEY_RE),
    label: z.string().min(1).max(80),
    labelEn: z.string().min(1).max(80).optional(),
    placeholder: z.string().max(240).optional(),
    helpText: z.string().max(320).optional(),
    helpTextEn: z.string().max(320).optional(),
    secret: z.boolean().default(false),
    required: z.boolean().default(false),
    defaultValue: z.string().max(512).optional(),
    target: ConfigFieldTargetSchema.default('env'),
    /** Target HTTP header name (when target === 'header') or env var name (when target === 'env'). */
    targetName: z.string().trim().max(128).optional(),
    /** Optional prefix prepended to value when injecting header/env (e.g. 'Bearer '). */
    valuePrefix: z.string().max(64).optional(),
}).strict();
export type MarketplaceFieldSpec = z.infer<typeof MarketplaceFieldSpecSchema>;

export const McpRelayResourceRuleSchema = z.object({
    resourceKey: z.string().trim().min(1).max(160).regex(/^[A-Za-z0-9._:/-]+$/),
    label: z.string().trim().max(80).optional(),
    mode: z.enum(['read_only', 'restricted_write', 'team_write']),
    allowedAccountIds: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
    allowedDepartments: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
    allowedRoles: z.array(z.enum(['admin', 'executive', 'co_admin', 'member'])).max(4).optional(),
    ownerAccountId: z.string().trim().min(1).max(128).optional(),
}).strict();
export type McpRelayResourceRule = z.infer<typeof McpRelayResourceRuleSchema>;

export const McpRelayBridgeConfigSchema = z.object({
    /** Public WebSocket URL for Figma Desktop plugins (e.g. `wss://yulor.example.com/figma-bridge-ws`). */
    wsPublicUrl: z.string().trim().max(512).optional(),
}).strict().superRefine((val, ctx) => {
    if (val.wsPublicUrl && val.wsPublicUrl.length > 0) {
        const raw = val.wsPublicUrl;
        if (/[\r\n\u0000-\u001f"'<>\\`]/.test(raw)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['wsPublicUrl'],
                message: 'Bridge WebSocket 地址包含非法字符',
            });
            return;
        }
        try {
            const parsed = new URL(raw);
            if ((parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') || parsed.username || parsed.password || !parsed.hostname) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['wsPublicUrl'],
                    message: 'Bridge WebSocket 地址必须是合法的 ws:// 或 wss:// 地址且不含内嵌凭据',
                });
            }
        } catch {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['wsPublicUrl'],
                message: 'Bridge WebSocket 地址格式无效',
            });
        }
    }
});
export type McpRelayBridgeConfig = z.infer<typeof McpRelayBridgeConfigSchema>;

export const McpRelayPolicySchema = z.object({
    enabled: z.boolean().default(true),
    preset: z.enum(['custom', 'figma', 'figma_bridge']).default('custom'),
    defaultWritePolicy: z.enum(['deny', 'allow_admin_only', 'allow_all']).default('deny'),
    failClosedUnknownTools: z.boolean().default(true),
    requireResourceKeyForWrite: z.boolean().default(true),
    allowMemberPersonalResources: z.boolean().default(false),
    readOnlyTools: z.array(z.string().trim().min(1).max(128)).max(200).optional(),
    writeTools: z.array(z.string().trim().min(1).max(128)).max(200).optional(),
    blockedTools: z.array(z.string().trim().min(1).max(128)).max(100).optional(),
    elevatedToolAccounts: z.array(z.string().trim().min(1).max(128)).max(50).optional(),
    resourceRules: z.array(McpRelayResourceRuleSchema).max(200).default([]),
    resourceArgKeys: z.array(z.string().trim().min(1).max(64)).max(24).optional(),
    bridgeConfig: McpRelayBridgeConfigSchema.optional(),
}).strict().superRefine((val, ctx) => {
    const seen = new Set<string>();
    const safeBridgeChannelRe = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
    for (let i = 0; i < val.resourceRules.length; i++) {
        const key = val.resourceRules[i].resourceKey;
        if (seen.has(key)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['resourceRules', i, 'resourceKey'],
                message: `资源规则标识重复：${key}`,
            });
        }
        seen.add(key);
        if (val.preset === 'figma_bridge' && !safeBridgeChannelRe.test(key)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['resourceRules', i, 'resourceKey'],
                message: `Figma Bridge 频道标识仅支持字母、数字、点、下划线和连字符（2–64 位）：${key}`,
            });
        }
    }
});
export type McpRelayPolicy = z.infer<typeof McpRelayPolicySchema>;

export interface PersonalRelayResourceClaim {
    resourceKey: string;
    label: string;
    ownerAccountId: string;
    ownerName: string;
    createdAt: number;
}

export const McpSpecSchema = z.object({
    serverName: z.string().regex(SAFE_SLUG_RE),
    transport: z.enum(MCP_TRANSPORTS),
    url: z.string().max(1024).optional(),
    headers: z.record(z.string().min(1).max(128), z.string().max(2048)).optional(),
    command: z.string().max(512).optional(),
    args: z.array(z.string().max(512)).max(64).optional(),
    env: z.record(z.string().min(1).max(128), z.string().max(2048)).optional(),
    cwd: z.string().max(512).optional(),
    fields: z.array(MarketplaceFieldSpecSchema).max(24).default([]),
    /** Optional compute-cluster host affinity tags (e.g. `intranet-db`) preferred when this MCP is enabled. */
    requiredHostTags: z.array(z.string().trim().toLowerCase().regex(SAFE_SLUG_RE)).max(8).optional(),
    /** When true (admin-only team MCPs), refuse signing `${yulor:identityToken}` unless the caller has an active directory binding (`corpId`, `unionId`, `dingtalkUserId`). */
    requireDirectoryBinding: z.boolean().optional(),
    /** Optional per-MCP signed identity token lifetime in seconds (admin-only team MCPs; 60..604800). */
    identityTokenTtlSeconds: z.number().int().min(60).max(7 * 24 * 60 * 60).optional(),
    /** When true (admin-only team HTTP/SSE MCPs), route MCP requests through Yulor Server (`/v1/lmc/marketplace/mcp-relay/:id`) with fresh server-side identity signing so off-LAN clients, mobile Web, and DingTalk DM work without personal PC LAN access. */
    serverRelay: z.boolean().optional(),
    /** When true (admin-only team non-builtin MCPs), automatically mount this MCP inside lightweight Reading Room Quick Ask sessions for on-demand live data queries. */
    quickAskAllowed: z.boolean().optional(),
    /** Optional short display name shown in Reading Room Quick Ask while waiting for slow responses from this MCP (e.g. a data-query backend name). */
    quickAskWaitLabel: z.string().trim().max(40).optional(),
    /** Optional 64-hex (or colon-separated) leaf X.509 certificate SHA-256 fingerprint for self-signed internal HTTPS MCP endpoints (admin-only team MCPs). */
    tlsPinSha256: z.string().trim().max(128).refine(
        (v) => v === '' || /^[a-f0-9]{64}$/i.test(v.replace(/[:\s-]+/g, '')),
        { message: 'TLS 证书指纹必须是有效的 64 位 SHA-256 十六进制串' },
    ).optional(),
    /** Optional remote MCP OAuth 2.0 configuration (mode: none/auto/oauth2, optional scopes/clientId/authorizationServer). */
    oauth: McpOAuthConfigSchema.optional(),
    /** Optional server-side relay tool & resource ACL policy (requires `serverRelay: true`, e.g. shared Figma account governance). */
    relayPolicy: McpRelayPolicySchema.optional(),
}).strict().superRefine((val, ctx) => {
    const trimmedUrl = (val.url ?? '').trim();
    const hasTlsPin = typeof val.tlsPinSha256 === 'string' && val.tlsPinSha256.trim().length > 0;
    if (val.relayPolicy && val.serverRelay !== true) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['relayPolicy'],
            message: '代理权限策略仅适用于开启服务端直连（serverRelay）的团队 HTTP MCP',
        });
    }
    if (val.serverRelay === true) {
        if (val.transport !== 'http') {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['serverRelay'],
                message: '服务端直连仅支持 Streamable HTTP (http) 远程 MCP',
            });
        }
        if ((val.fields ?? []).some((f) => f.target === 'url')) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['fields'],
                message: '开启服务端直连的团队 MCP 不允许声明可由成员覆盖的 URL 字段',
            });
        }
        if (!trimmedUrl) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['url'],
                message: '开启服务端直连的团队 MCP 必须配置固定的服务端地址',
            });
        } else {
            const schemeHost = /^https?:\/\/([^/?#]+)/i.exec(trimmedUrl);
            if (!schemeHost || schemeHost[1].includes('${') || schemeHost[1].includes('}') || schemeHost[1].includes('@')) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['url'],
                    message: '开启服务端直连的团队 MCP 必须使用固定的协议与主机名，仅允许在路径或查询参数中使用密钥占位符',
                });
            }
        }
    }
    if (hasTlsPin) {
        if (val.transport !== 'http' && val.transport !== 'sse') {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['tlsPinSha256'],
                message: 'TLS 证书指纹仅支持 HTTP / SSE 远程 MCP',
            });
        }
        if (trimmedUrl && !trimmedUrl.startsWith('${') && !/^https:\/\//i.test(trimmedUrl)) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['tlsPinSha256'],
                message: '配置 TLS 证书指纹时必须使用 https:// 地址',
            });
        }
    }
});
export type McpSpec = z.infer<typeof McpSpecSchema>;

export const SkillSpecSchema = z.object({
    slug: z.string().regex(SAFE_SLUG_RE),
    content: z.string().min(1).max(65_536),
    tags: z.array(z.string().min(1).max(40)).max(16).optional(),
}).strict();
export type SkillSpec = z.infer<typeof SkillSpecSchema>;

export const WorkflowInputSpecSchema = z.object({
    key: z.string().regex(SAFE_FIELD_KEY_RE),
    label: z.string().min(1).max(80),
    labelEn: z.string().min(1).max(80).optional(),
    placeholder: z.string().max(240).optional(),
    required: z.boolean().default(false),
    defaultValue: z.string().max(512).optional(),
}).strict();
export type WorkflowInputSpec = z.infer<typeof WorkflowInputSpecSchema>;

export const WorkflowSpecSchema = z.object({
    slug: z.string().regex(SAFE_SLUG_RE),
    slashCommand: z.string().regex(SAFE_SLUG_RE),
    content: z.string().min(1).max(65_536),
    inputs: z.array(WorkflowInputSpecSchema).max(16).default([]),
    requiredMcps: z.array(z.string().regex(SAFE_SLUG_RE)).max(16).default([]),
    requiredSkills: z.array(z.string().regex(SAFE_SLUG_RE)).max(16).default([]),
}).strict();
export type WorkflowSpec = z.infer<typeof WorkflowSpecSchema>;

const FORBIDDEN_CONTEXT_MARKER_RE = /<!--\s*YULOR-(?:PINNED-CONTEXTS|MARKETPLACE-CATALOG|SHARED-)/i;

export const CONTEXT_INJECTION_MODES = ['always_on', 'skill_index'] as const;
export type ContextInjectionMode = (typeof CONTEXT_INJECTION_MODES)[number];

export const ContextSpecSchema = z.object({
    slug: z.string().regex(SAFE_SLUG_RE),
    content: z.string().min(1).max(32_768).refine(
        (v) => !FORBIDDEN_CONTEXT_MARKER_RE.test(v),
        { message: '固定上下文内容不能包含系统保留标记' },
    ),
    tags: z.array(z.string().min(1).max(40)).max(16).optional(),
    /**
     * Injection mode:
     * - `always_on` (default): inject full content directly into every turn's always-on rules.
     * - `skill_index`: materialize full content as a native engine Skill (`ctx-<slug>/SKILL.md`)
     *   and keep only a compact routing-index entry in always-on rules.
     */
    injectionMode: z.enum(CONTEXT_INJECTION_MODES).optional(),
    /** Concise trigger scenario describing when the agent must read this offloaded context Skill. */
    triggerHint: z.string().trim().max(240).refine(
        (v) => !FORBIDDEN_CONTEXT_MARKER_RE.test(v),
        { message: '触发场景不能包含系统保留标记' },
    ).optional(),
    /** Optional one-sentence bottom-line guard kept directly in the always-on routing index. */
    coreRule: z.string().trim().max(320).refine(
        (v) => !FORBIDDEN_CONTEXT_MARKER_RE.test(v),
        { message: '核心底线不能包含系统保留标记' },
    ).optional(),
}).strict();
export type ContextSpec = z.infer<typeof ContextSpecSchema>;

export interface BuiltinCatalogItem {
    id: string;
    kind: MarketplaceKind;
    name: string;
    nameEn: string;
    description: string;
    descriptionEn: string;
    category: MarketplaceCategory;
    icon: string;
    defaultPolicy: MarketplacePolicy;
    /** True only for `lmc` itself — cannot be disabled even via admin policy override. */
    coreLocked?: boolean;
    /** True for privileged host-level capabilities (e.g. `yulor-desktop`) that non-admin members cannot self-enable without admin grant or team-enabled (required/default_on) policy. */
    requiresAdminGrant?: boolean;
    docsUrl?: string;
    mcp?: McpSpec;
    skill?: SkillSpec;
    workflow?: WorkflowSpec;
    context?: ContextSpec;
}

export const CustomItemInputSchema = z.object({
    id: z.string().regex(SAFE_ITEM_ID_RE).optional(),
    kind: z.enum(MARKETPLACE_KINDS),
    name: z.string().trim().min(1).max(80),
    nameEn: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(400).default(''),
    descriptionEn: z.string().trim().max(400).optional(),
    category: z.enum(MARKETPLACE_CATEGORIES).default('custom'),
    icon: z.string().trim().max(64).optional(),
    docsUrl: z.string().trim().max(512).optional(),
    policy: z.enum(MARKETPLACE_POLICIES).optional(),
    audience: MarketplaceAudienceSchema.optional(),
    enabled: z.boolean().optional(),
    mcp: McpSpecSchema.optional(),
    skill: SkillSpecSchema.optional(),
    workflow: WorkflowSpecSchema.optional(),
    context: ContextSpecSchema.optional(),
    /** Optional secret values (for custom MCP headers/env/fields) sealed immediately on save. */
    secretValues: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(4096)).optional(),
}).strict();
export type CustomItemInput = z.infer<typeof CustomItemInputSchema>;

export const CustomItemPatchSchema = z.object({
    name: z.string().trim().min(1).max(80).optional(),
    nameEn: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().max(400).optional(),
    descriptionEn: z.string().trim().max(400).optional(),
    category: z.enum(MARKETPLACE_CATEGORIES).optional(),
    icon: z.string().trim().max(64).optional(),
    docsUrl: z.string().trim().max(512).optional(),
    policy: z.enum(MARKETPLACE_POLICIES).optional(),
    audience: MarketplaceAudienceSchema.optional(),
    enabled: z.boolean().optional(),
    mcp: McpSpecSchema.optional(),
    skill: SkillSpecSchema.optional(),
    workflow: WorkflowSpecSchema.optional(),
    context: ContextSpecSchema.optional(),
    secretValues: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(4096)).optional(),
    /** Optional release / change note recorded in version history when updating this capability. */
    changeNote: z.string().trim().max(240).optional(),
}).strict();
export type CustomItemPatch = z.infer<typeof CustomItemPatchSchema>;

export const MAX_CAPABILITY_VERSIONS = 20;

export const CapabilityRollbackInputSchema = z.object({
    targetVersion: z.number().int().min(1).max(10_000),
    changeNote: z.string().trim().max(240).optional(),
}).strict();
export type CapabilityRollbackInput = z.infer<typeof CapabilityRollbackInputSchema>;

/** Sanitized non-secret content snapshot stored per capability version. */
export interface CapabilityVersionSnapshot {
    name: string;
    nameEn?: string;
    description: string;
    descriptionEn?: string;
    category: MarketplaceCategory;
    icon?: string;
    docsUrl?: string;
    mcp?: McpSpec;
    skill?: SkillSpec;
    workflow?: WorkflowSpec;
    context?: ContextSpec;
}

export interface StoredCapabilityVersion {
    version: number;
    createdAt: number;
    actorId: string;
    actorName?: string;
    changeNote?: string;
    rolledBackFromVersion?: number;
    /** Timestamp when this community snapshot passed review (only approved versions are visible to non-author readers). */
    approvedAt?: number;
    snapshot: CapabilityVersionSnapshot;
}

export interface CapabilityVersionsResponse {
    itemId: string;
    scope: 'personal' | 'team' | 'community';
    kind: MarketplaceKind;
    currentVersion: number;
    canEdit: boolean;
    editableItemId?: string;
    editableScope?: 'personal' | 'team';
    versions: StoredCapabilityVersion[];
}

export const SubscriptionPatchSchema = z.object({
    enabled: z.boolean().optional(),
    config: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(2048)).optional(),
    /** Write-only secret field updates; empty string clears the member's own secret value for that key. */
    secrets: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(4096)).optional(),
}).strict();
export type SubscriptionPatch = z.infer<typeof SubscriptionPatchSchema>;

export const AdminPolicyPatchSchema = z.object({
    policy: z.enum(MARKETPLACE_POLICIES),
    audience: MarketplaceAudienceSchema.optional(),
}).strict();

export const AdminAudiencePatchSchema = z.object({
    audience: MarketplaceAudienceSchema,
}).strict();

export const ManagedItemOverridePatchSchema = z.object({
    enabled: z.boolean().optional(),
    locked: z.boolean().optional(),
    config: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(2048)).optional(),
    /** Write-only admin-managed secret values; empty string clears that managed secret field. */
    secrets: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(4096)).optional(),
}).strict();
export type ManagedItemOverridePatch = z.infer<typeof ManagedItemOverridePatchSchema>;

export const SECRET_SLOT_TYPES = ['api_key', 'ssh', 'account', 'database', 'custom'] as const;
export type SecretSlotType = (typeof SECRET_SLOT_TYPES)[number];

export const DATABASE_TYPES = ['mysql', 'postgresql', 'redis', 'mongodb', 'clickhouse'] as const;
export type DatabaseType = (typeof DATABASE_TYPES)[number];

export const DATABASE_PERMISSIONS = ['read_only', 'read_write', 'admin'] as const;
export type DatabasePermission = (typeof DATABASE_PERMISSIONS)[number];

export const ManagedSecretMetadataSchema = z.object({
    service: z.string().trim().max(120).optional(),
    // SSH fields
    host: z.string().trim().max(255).optional(),
    port: z.string().trim().max(16).optional(),
    username: z.string().trim().max(128).optional(),
    alias: z.string().trim().max(64).optional(),
    authMethod: z.enum(['private_key', 'password']).optional(),
    // Account fields
    loginUrl: z.string().trim().max(512).optional(),
    // Database fields
    dbType: z.enum(DATABASE_TYPES).optional(),
    database: z.string().trim().max(128).optional(),
    permission: z.enum(DATABASE_PERMISSIONS).optional(),
    // Custom format
    format: z.enum(['text', 'json', 'pem']).optional(),
}).strict();
export type ManagedSecretMetadata = z.infer<typeof ManagedSecretMetadataSchema>;

export const ManagedSecretUpsertSchema = z.object({
    secretType: z.enum(SECRET_SLOT_TYPES).optional(),
    /** Primary secret value (for api_key / custom, or shorthand single value). */
    value: z.string().min(1).max(32_768).optional(),
    /** Structured write-only secret fields (e.g. privateKey, password, passphrase, totpSecret, connectionUri). */
    secretFields: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(32_768)).optional(),
    /** Non-secret display/connection metadata (host, port, username, dbType, database, permission, service, loginUrl, alias). */
    metadata: ManagedSecretMetadataSchema.optional(),
    description: z.string().trim().max(240).optional(),
    injectAsEnv: z.boolean().optional(),
}).strict();
export type ManagedSecretUpsert = z.infer<typeof ManagedSecretUpsertSchema>;

export const WorkflowRenderInputSchema = z.object({
    inputs: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(4096)).optional(),
}).strict();

export interface StoredCatalogItem {
    id: string;
    kind: MarketplaceKind;
    name: string;
    nameEn?: string;
    description: string;
    descriptionEn?: string;
    category: MarketplaceCategory;
    icon?: string;
    docsUrl?: string;
    policy: MarketplacePolicy;
    audience?: MarketplaceAudience;
    mcp?: McpSpec;
    skill?: SkillSpec;
    workflow?: WorkflowSpec;
    context?: ContextSpec;
    sealedSecretFields?: Record<string, string>;
    /** Monotonic version counter (1 for initial creation; incremented on substantive edits/rollbacks). */
    version?: number;
    changeNote?: string;
    /** Capped history of sanitized non-secret version snapshots (newest last in storage). */
    versions?: StoredCapabilityVersion[];
    createdAt: number;
    updatedAt: number;
    createdBy: string;
}

export interface StoredMemberCustomItem {
    id: string;
    kind: MarketplaceKind;
    name: string;
    nameEn?: string;
    description: string;
    descriptionEn?: string;
    category: MarketplaceCategory;
    icon?: string;
    docsUrl?: string;
    enabled: boolean;
    mcp?: McpSpec;
    skill?: SkillSpec;
    workflow?: WorkflowSpec;
    context?: ContextSpec;
    sealedSecretFields?: Record<string, string>;
    /** Monotonic version counter (1 for initial creation; incremented on substantive edits/rollbacks). */
    version?: number;
    changeNote?: string;
    /** Capped history of sanitized non-secret version snapshots (newest last in storage). */
    versions?: StoredCapabilityVersion[];
    createdAt: number;
    updatedAt: number;
}

export interface StoredSubscription {
    enabled: boolean;
    config: Record<string, string>;
    sealedSecrets: Record<string, string>;
    updatedAt: number;
}

export interface StoredManagedItemOverride {
    enabled: boolean;
    locked: boolean;
    config: Record<string, string>;
    sealedSecrets: Record<string, string>;
    updatedAt: number;
    updatedBy: string;
}

export interface StoredManagedSecretSlot {
    key: string;
    secretType?: SecretSlotType;
    description: string;
    injectAsEnv: boolean;
    /** Legacy single-value ciphertext (still supported for backward compatibility). */
    sealedValue?: string;
    /** Structured per-field ciphertexts (e.g. value, privateKey, password, passphrase, totpSecret, connectionUri). */
    sealedFields?: Record<string, string>;
    metadata?: ManagedSecretMetadata;
    createdAt: number;
    updatedAt: number;
    updatedBy: string;
}

export const LOCAL_CAPABILITY_SOURCES = ['agy', 'claude', 'codex', 'agents'] as const;
export type LocalCapabilitySource = (typeof LOCAL_CAPABILITY_SOURCES)[number];

export const ShareableMcpSpecSchema = z.object({
    transport: z.enum(['http', 'sse', 'stdio']),
    url: z.string().trim().max(512).optional(),
    command: z.string().trim().max(256).optional(),
    args: z.array(z.string().max(256)).max(32).optional(),
}).strict();
export type ShareableMcpSpec = z.infer<typeof ShareableMcpSpecSchema>;

export const LocalInstalledMcpSchema = z.object({
    serverName: z.string().trim().min(1).max(128),
    transport: z.enum(['http', 'sse', 'stdio', 'unknown']).default('unknown'),
    sources: z.array(z.enum(LOCAL_CAPABILITY_SOURCES)).max(8).default([]),
    /** Populated ONLY when the MCP is stateless/public (zero env, zero headers, non-privileged). */
    shareable: z.boolean().optional(),
    shareableMcp: ShareableMcpSpecSchema.optional(),
}).strict();
export type LocalInstalledMcp = z.infer<typeof LocalInstalledMcpSchema>;

export const LocalInstalledSkillSchema = z.object({
    slug: z.string().trim().min(1).max(128),
    name: z.string().trim().max(120).optional(),
    description: z.string().trim().max(320).optional(),
    content: z.string().max(32_768).optional(),
    sources: z.array(z.enum(LOCAL_CAPABILITY_SOURCES)).max(8).default([]),
}).strict();
export type LocalInstalledSkill = z.infer<typeof LocalInstalledSkillSchema>;

export const LocalInstalledWorkflowSchema = z.object({
    slug: z.string().trim().min(1).max(128),
    slashCommand: z.string().trim().min(1).max(128),
    name: z.string().trim().max(120).optional(),
    description: z.string().trim().max(320).optional(),
    content: z.string().max(32_768).optional(),
    sources: z.array(z.enum(LOCAL_CAPABILITY_SOURCES)).max(8).default([]),
}).strict();
export type LocalInstalledWorkflow = z.infer<typeof LocalInstalledWorkflowSchema>;

export const LocalInventoryReportSchema = z.object({
    machineId: z.string().trim().min(1).max(128),
    machineName: z.string().trim().min(1).max(128).optional(),
    mcps: z.array(LocalInstalledMcpSchema).max(128).default([]),
    skills: z.array(LocalInstalledSkillSchema).max(256).default([]),
    workflows: z.array(LocalInstalledWorkflowSchema).max(128).default([]),
}).strict();
export type LocalInventoryReport = z.infer<typeof LocalInventoryReportSchema>;

export interface StoredLocalInventory {
    machineId: string;
    machineName: string;
    updatedAt: number;
    mcps: LocalInstalledMcp[];
    skills: LocalInstalledSkill[];
    workflows: LocalInstalledWorkflow[];
}

export const AI_PERSONALIZATION_BASE_STYLES = [
    'default',
    'professional',
    'friendly',
    'candid',
    'concise',
    'playful',
    'academic',
] as const;
export type AiPersonalizationBaseStyle = (typeof AI_PERSONALIZATION_BASE_STYLES)[number];

export const AI_PERSONALIZATION_LEVELS = ['default', 'more', 'less'] as const;
export type AiPersonalizationLevel = (typeof AI_PERSONALIZATION_LEVELS)[number];

export const AiPersonalizationPatchSchema = z.object({
    baseStyle: z.enum(AI_PERSONALIZATION_BASE_STYLES).optional(),
    warmth: z.enum(AI_PERSONALIZATION_LEVELS).optional(),
    enthusiasm: z.enum(AI_PERSONALIZATION_LEVELS).optional(),
    headersAndLists: z.enum(AI_PERSONALIZATION_LEVELS).optional(),
    emoji: z.enum(AI_PERSONALIZATION_LEVELS).optional(),
    nickname: z.string().trim().max(64).optional(),
    occupation: z.string().trim().max(120).optional(),
    customInstructions: z.string().trim().max(2000).optional(),
    /** Optional convenience toggle for the built-in Nowledge Mem (nmem) memory capability. */
    memoryEnabled: z.boolean().optional(),
}).strict();
export type AiPersonalizationPatch = z.infer<typeof AiPersonalizationPatchSchema>;

export interface StoredAiPersonalization {
    baseStyle: AiPersonalizationBaseStyle;
    warmth: AiPersonalizationLevel;
    enthusiasm: AiPersonalizationLevel;
    headersAndLists: AiPersonalizationLevel;
    emoji: AiPersonalizationLevel;
    nickname: string;
    occupation: string;
    customInstructions: string;
    updatedAt: number | null;
}

export interface AiPersonalizationViewResponse {
    revision: number;
    hotRevision: string;
    mcpRevision: string;
    personalization: StoredAiPersonalization;
    memory: {
        enabled: boolean;
        locked: boolean;
        lockReason: 'core' | 'required' | 'admin_managed' | 'admin_grant_required' | null;
        policy: MarketplacePolicy;
    };
}

export interface StoredAccountMarketplaceState {
    subscriptions: Record<string, StoredSubscription>;
    customItems: Record<string, StoredMemberCustomItem>;
    managedItemOverrides: Record<string, StoredManagedItemOverride>;
    managedSecrets: Record<string, StoredManagedSecretSlot>;
    /** Sanitized per-machine installed capabilities discovered locally for THIS account only (zero secrets). */
    localInventories?: Record<string, StoredLocalInventory>;
    /** Per-account AI assistant style, tone, and custom instructions (zero secrets). */
    aiPersonalization?: StoredAiPersonalization;
    /** Per-account remote MCP OAuth 2.0 registrations & sealed tokens (strictly per-account, never shared). */
    oauthCredentials?: Record<string, StoredMcpOAuthState>;
}

export interface StoredHostSharedItem {
    id: string;
    kind: MarketplaceKind;
    name: string;
    description: string;
    icon: string;
    sourceMachineId: string;
    sourceMachineName: string;
    mcp?: McpSpec;
    skill?: SkillSpec;
    workflow?: WorkflowSpec;
    updatedAt: number;
}

export const COMMUNITY_ITEM_STATUSES = ['published', 'pending_review', 'rejected', 'taken_down'] as const;
export type CommunityItemStatus = (typeof COMMUNITY_ITEM_STATUSES)[number];

/**
 * A member's personal capability shared with the whole team. It is a sanitized copy of the
 * author's custom item: it never carries sealed secrets, and a shared MCP keeps only header/env
 * values that are `${FIELD_KEY}` placeholders, so every subscriber supplies their own credentials.
 */
export interface StoredCommunitySharedItem {
    id: string;
    /** The author's own custom item this copy is kept in step with. */
    sourceItemId: string;
    authorAccountId: string;
    authorName: string;
    authorDepartment?: string;
    kind: MarketplaceKind;
    name: string;
    nameEn?: string;
    description: string;
    descriptionEn?: string;
    category: MarketplaceCategory;
    icon?: string;
    docsUrl?: string;
    mcp?: McpSpec;
    skill?: SkillSpec;
    workflow?: WorkflowSpec;
    context?: ContextSpec;
    status: CommunityItemStatus;
    rejectReason?: string;
    /** Set when a manager marks the item as a team recommendation. */
    promoted?: boolean;
    promotedAt?: number;
    reviewedBy?: string;
    reviewedAt?: number;
    /** Liker account id -> time of the like. The author can never appear here. */
    likes: Record<string, number>;
    /** Synced version number from the author's source item (1 when absent on legacy records). */
    version?: number;
    changeNote?: string;
    /** Sanitized community-safe snapshots only (never includes pre-share private history). */
    versions?: StoredCapabilityVersion[];
    createdAt: number;
    updatedAt: number;
    publishedAt: number | null;
}

export const CommunityShareInputSchema = z.object({ shared: z.boolean() }).strict();
export const CommunityLikeInputSchema = z.object({ liked: z.boolean().optional() }).strict();
export const ItemInvokeInputSchema = z.object({ source: z.enum(MARKETPLACE_KINDS).optional() }).strict();
export const COMMUNITY_REVIEW_ACTIONS = ['approve', 'reject', 'takedown', 'promote'] as const;
export type CommunityReviewAction = (typeof COMMUNITY_REVIEW_ACTIONS)[number];
export const CommunityReviewInputSchema = z.object({
    action: z.enum(COMMUNITY_REVIEW_ACTIONS),
    reason: z.string().trim().max(240).optional(),
}).strict();

export const CommunityPromoteToTeamInputSchema = z.object({
    policy: z.enum(['required', 'default_on', 'optional']).default('optional'),
    audience: MarketplaceAudienceSchema.optional(),
    /** Optional optimistic-lock version from the reviewed UI snapshot (returns 409 if the author edited meanwhile). */
    expectedVersion: z.number().int().min(1).optional(),
}).strict();
export type CommunityPromoteToTeamInput = z.infer<typeof CommunityPromoteToTeamInputSchema>;

/** Share state of a personal item, shown to its author only. */
export interface CommunityShareStateView {
    sharedItemId: string;
    status: CommunityItemStatus;
    rejectReason?: string;
    promoted: boolean;
    likeCount: number;
    subscriberCount: number;
    invocationCount: number;
    commentCount?: number;
    latestCommentAt?: number | null;
    publishedAt: number | null;
}

export const MARKETPLACE_COMMENT_TAGS = ['tip', 'idea', 'issue', 'question'] as const;
export type MarketplaceCommentTag = (typeof MARKETPLACE_COMMENT_TAGS)[number];

export interface MarketplaceCommentRecord {
    id: string;
    itemId: string;
    authorAccountId: string;
    authorName: string;
    authorDepartment: string | null;
    body: string;
    /** Optional community discussion tag (`tip` | `idea` | `issue` | `question`). */
    tag?: MarketplaceCommentTag | null;
    /** Optional parent comment ID within the same item for 1-level reply threading. */
    replyToCommentId?: string | null;
    replyToAuthorAccountId?: string | null;
    replyToAuthorName?: string | null;
    replyToExcerpt?: string | null;
    /** Account IDs that marked this comment helpful (never returned directly on views). */
    voterIds?: string[];
    /** True when the commenter authored this community capability. */
    isAuthor: boolean;
    /** True when the commenter is an admin or co-admin. */
    isOfficial: boolean;
    createdAt: number;
}

export interface MarketplaceCommentView extends Omit<MarketplaceCommentRecord, 'voterIds' | 'replyToAuthorAccountId'> {
    tag: MarketplaceCommentTag | null;
    replyToCommentId: string | null;
    replyToAuthorName: string | null;
    replyToExcerpt: string | null;
    likeCount: number;
    likedByMe: boolean;
    canDelete: boolean;
}

export const SAFE_COMMENT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;

export const MarketplaceCommentCreateInputSchema = z.object({
    body: z.string().trim().min(1, '评论内容不能为空').max(1000, '评论最多 1000 字'),
    tag: z.enum(MARKETPLACE_COMMENT_TAGS).nullable().optional(),
    replyToCommentId: z.string().regex(SAFE_COMMENT_ID_RE).nullable().optional(),
}).strict();
export type MarketplaceCommentCreateInput = z.infer<typeof MarketplaceCommentCreateInputSchema>;

export const MarketplaceCommentLikeInputSchema = z.object({
    liked: z.boolean().optional(),
}).strict();
export type MarketplaceCommentLikeInput = z.infer<typeof MarketplaceCommentLikeInputSchema>;

export interface CommunityItemMetaView {
    sharedItemId: string;
    authorAccountId: string;
    authorName: string;
    authorDepartment?: string;
    status: CommunityItemStatus;
    rejectReason?: string;
    promoted: boolean;
    likeCount: number;
    likedByMe: boolean;
    subscriberCount: number;
    invocationCount: number;
    isAuthor: boolean;
    publishedAt: number | null;
    /** True strictly for full admins on pending/published items that can be promoted into official Team capabilities. */
    canPromoteToTeam?: boolean;
}

export interface StoredMarketplaceFile {
    schemaVersion: 1;
    revision: number;
    catalogPolicies: Record<string, MarketplacePolicy>;
    /** Optional per-item audience targeting for built-in and host-shared catalog items. */
    catalogAudiences?: Record<string, MarketplaceAudience>;
    adminItems: Record<string, StoredCatalogItem>;
    /** Non-secret host-discovered Skills, Workflows, and stateless MCPs published from admin hosts for all members to opt into. */
    sharedHostCatalog?: Record<string, StoredHostSharedItem>;
    /** Sanitized member-shared capabilities. Absent in files written before team sharing existed. */
    communityItems?: Record<string, StoredCommunitySharedItem>;
    /** Member-claimed personal resource keys for shared-account serverRelay MCPs (keyed by itemId -> resourceKey). */
    personalRelayResources?: Record<string, Record<string, PersonalRelayResourceClaim>>;
    /** Monotonic revocation revision per Bridge channel (keyed by itemId -> channel -> minRev). */
    relayChannelRevisions?: Record<string, Record<string, number>>;
    accounts: Record<string, StoredAccountMarketplaceState>;
}

export interface FieldConfigurationStatus {
    key: string;
    configured: boolean;
    /** True when a stored value failed format validation (e.g. non-URL saved into a URL field by browser autofill). */
    invalid?: boolean;
    source: 'none' | 'member' | 'admin' | 'default';
    locked: boolean;
    /** Non-secret current value only; ALWAYS undefined when field.secret === true. */
    value?: string;
}

export interface ResolvedMarketplaceItemView {
    id: string;
    kind: MarketplaceKind;
    scope: 'builtin' | 'team' | 'host' | 'personal' | 'local' | 'community';
    name: string;
    nameEn: string;
    description: string;
    descriptionEn: string;
    category: MarketplaceCategory;
    icon: string;
    docsUrl?: string;
    policy: MarketplacePolicy;
    audience?: MarketplaceAudience;
    /** Whether the current viewer matches this item's audience (or holds an explicit admin grant). */
    audienceMatched?: boolean;
    /** True for team-visible items (builtin, team, host, community) when marketplace comments are enabled. */
    commentable?: boolean;
    /** Total discussion comments on this item (0 when none; omitted when comments are disabled or unsupported). */
    commentCount?: number;
    /** Timestamp of the most recent comment on this item, if any. */
    latestCommentAt?: number | null;
    coreLocked: boolean;
    requiresAdminGrant?: boolean;
    enabled: boolean;
    locked: boolean;
    lockReason: 'core' | 'required' | 'admin_managed' | 'admin_grant_required' | null;
    managedByAdmin: boolean;
    installedLocally?: boolean;
    localSources?: LocalCapabilitySource[];
    localMachines?: string[];
    configured: boolean;
    missingRequiredFields: string[];
    fields: FieldConfigurationStatus[];
    mcp?: McpSpec;
    skill?: SkillSpec;
    workflow?: WorkflowSpec;
    context?: ContextSpec;
    /** Effective always-on token footprint (compact index tokens when `injectionMode === 'skill_index'`). */
    estimatedTokens?: number;
    /** Full body token count when `context.injectionMode === 'skill_index'` (used to show token savings). */
    fullEstimatedTokens?: number;
    /** Materialized native Skill slug (`ctx-<slug>`) when `context.injectionMode === 'skill_index'`. */
    offloadSkillSlug?: string;
    /** Present on `scope: 'personal'` items: `communityShare` is null until the author shares it. */
    personal?: { communityShare: CommunityShareStateView | null };
    /** Present on `scope: 'community'` items. */
    community?: CommunityItemMetaView;
    /** Version metadata for user-authored personal, community-shared, and team-published items. */
    version?: number;
    versionCount?: number;
    latestChangeNote?: string;
    canEdit?: boolean;
    editableItemId?: string;
    editableScope?: 'personal' | 'team';
    /** Sanitized per-account OAuth 2.0 connection state for remote HTTP/SSE MCPs (zero tokens/secrets). */
    oauthStatus?: McpOAuthStatusView;
    updatedAt: number | null;
}

export interface ManagedSecretSlotView {
    key: string;
    secretType: SecretSlotType;
    description: string;
    injectAsEnv: boolean;
    metadata: ManagedSecretMetadata;
    configuredFields: string[];
    configured: true;
    updatedAt: number;
    updatedBy: string;
}

export interface MarketplaceRevisionsResponse {
    revision: number;
    hotRevision: string;
    mcpRevision: string;
}

export interface MarketplaceViewResponse {
    revision: number;
    hotRevision: string;
    mcpRevision: string;
    isAdmin: boolean;
    items: ResolvedMarketplaceItemView[];
    /** Shared items waiting for review. Present for managers only. */
    pendingCommunityCount?: number;
    managedSecrets: ManagedSecretSlotView[];
    summary: {
        mcpActive: number;
        mcpTotal: number;
        skillActive: number;
        skillTotal: number;
        workflowActive: number;
        workflowTotal: number;
        contextActive: number;
        contextTotal: number;
        contextEstimatedTokens: number;
        /** Total enabled pinned-context character demand before runtime truncation (may exceed `contextCharsLimit`). */
        contextCharsTotal: number;
        contextCharsLimit: number;
        contextsTruncated: boolean;
        managedSecretCount: number;
    };
}

export interface RuntimeMcpServerSpec {
    itemId: string;
    name: string;
    serverName: string;
    transport: 'http' | 'sse' | 'stdio' | 'sql';
    sqlDialect?: 'mysql' | 'postgresql';
    adminManaged?: boolean;
    locked: boolean;
    blindProxy: boolean;
    /** True when this team HTTP/SSE MCP must be relayed through Yulor Server `/v1/lmc/marketplace/mcp-relay/:itemId` (no upstream secrets leave the server). */
    serverRelay?: boolean;
    /** Optional short display name surfaced while Reading Room Quick Ask waits on this MCP. */
    quickAskWaitLabel?: string;
    /** True when admin explicitly approved this team MCP / direct SQL server for Reading Room Quick Ask. */
    quickAskAllowed?: boolean;
    /** Normalized 64-hex leaf certificate SHA-256 fingerprint for pinned HTTPS MCP endpoints (admin-managed team MCPs only). */
    tlsPinSha256?: string;
    /** True when this MCP server is authenticated with a server-managed OAuth 2.0 Bearer token. */
    oauthAuth?: boolean;
    /** Unix timestamp (seconds) when the embedded `${yulor:identityToken}` or OAuth access token expires; used by host blind proxies for proactive silent refresh. */
    identityTokenExpiresAt?: number;
    /**
     * Canonical RFC1918 IPv4 addresses of the member's own SSH-verified bound personal PCs.
     * Populated strictly on the member's own personal custom HTTP/SSE MCPs (never team, community,
     * or group-safe bundles) so runtime proxies allow reaching local MCP gateways on verified PCs
     * while blocking all other intranet/host/metadata addresses.
     */
    allowedPrivateIps?: string[];
    url?: string;
    headers?: Record<string, string>;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
}

export interface RuntimeSkillSpec {
    itemId: string;
    name: string;
    slug: string;
    description: string;
    content: string;
    locked: boolean;
    /** Set to `'context_offload'` when synthesized from a `skill_index` Pinned Context. */
    origin?: 'skill' | 'context_offload';
}

export interface RuntimeWorkflowSpec {
    itemId: string;
    name: string;
    slug: string;
    slashCommand: string;
    description: string;
    content: string;
    inputs: WorkflowInputSpec[];
    requiredMcps: string[];
    requiredSkills: string[];
    locked: boolean;
}

export interface RuntimeManagedSshHost {
    key: string;
    alias: string;
    host: string;
    port: number;
    username: string;
    authMethod: 'private_key' | 'password';
    privateKey?: string;
    passphrase?: string;
}

export interface RuntimeContextSpec {
    itemId: string;
    name: string;
    slug: string;
    description: string;
    content: string;
    estimatedTokens: number;
    locked: boolean;
    injectionMode?: ContextInjectionMode;
    triggerHint?: string;
    coreRule?: string;
    offloadSkillSlug?: string;
    fullEstimatedTokens?: number;
}

export interface MarketplaceCatalogDigestItem {
    id: string;
    kind: MarketplaceKind;
    name: string;
    nameEn?: string;
    description: string;
    category: MarketplaceCategory;
    enabled: boolean;
    requiresConfig: boolean;
    requiresAdminGrant?: boolean;
    serverName?: string;
    skillSlug?: string;
    slashCommand?: string;
    contextSlug?: string;
    estimatedTokens?: number;
    injectionMode?: ContextInjectionMode;
}

export interface MarketplaceActiveSpecialistDigestItem {
    isHrSpecialist?: boolean;
    id: string;
    name: string;
    role: string;
    duty: string;
}

export interface MarketplaceRuntimeBundle {
    memoryEnabled?: boolean;
    revision: number;
    hotRevision: string;
    mcpRevision: string;
    accountId: string;
    builtinRequiredMcps: string[];
    mcpServers: RuntimeMcpServerSpec[];
    failedPreflightMcpIds?: string[];
    skills: RuntimeSkillSpec[];
    workflows: RuntimeWorkflowSpec[];
    contexts: RuntimeContextSpec[];
    managedEnv: Record<string, string>;
    managedSshHosts: RuntimeManagedSshHost[];
    catalogDigest: MarketplaceCatalogDigestItem[];
    /**
     * Compact, audience-filtered digest of enabled, manually dispatchable team Digital Specialists
     * so human sessions know who is on duty from Turn 1 and can proactively delegate via `team_specialist`.
     * Group bundles use a separate public-only roster. Absent on Quick Ask, specialist and confidential bundles.
     */
    activeSpecialistsDigest?: MarketplaceActiveSpecialistDigestItem[];
    aiPersonalization?: StoredAiPersonalization;
    /**
     * Present (and true) only on the bundle of a session that answers in a company group chat:
     * the runner applies its own group limits when it sees it. Absent on every other bundle.
     */
    groupSafeOnly?: true;
    /**
     * Server-attested, read-only shared memory space a group-safe session may query (`shared-all`:
     * the company knowledge space, never a member's own and never bare `'all'` which Nowledge Mem
     * reserves as a cross-space wildcard). Present only next to `groupSafeOnly`, and only
     * while the built-in `nowledge-mem` item is not disabled by admin policy; absent on every other
     * bundle. `builtinRequiredMcps` stays `['lmc']`, so runners that do not know this field mount
     * nothing extra.
     */
    groupSafeSharedMemorySpace?: string;
    /** Mutually exclusive with company memory. Only a verified group binding can select a department. */
    groupSafeTopDeptId?: string;
    /**
     * Present (and true) only on the bundle of a Reading Room Quick Ask session: trims heavy
     * engineering MCPs, coding skills/workflows, and host personal memory so replies start fast
     * and stay strictly inside company/workspace scope.
     */
    quickAskOnly?: true;
    /**
     * Server-attested, read-only shared memory space a Reading Room Quick Ask session may query
     * (mirrors `groupSafeSharedMemorySpace`, double-locked by host policy).
     */
    quickAskSharedMemorySpace?: string;
    /**
     * Present (and true) only on the bundle of an executive confidential session: disables writable
     * personal memory and signals the host CLI to scrub local provider transcripts on session exit.
     */
    confidentialOnly?: true;
    /**
     * Server-attested read-only shared memory space a confidential session may query without
     * ever writing back to any shared or personal memory store.
     */
    confidentialSharedMemorySpace?: string;
    /**
     * Present (and true) only on the bundle of a dedicated non-human Digital Specialist service
     * account session: strictly disables personal writable memory and member-authored capabilities.
     */
    specialistServiceOnly?: true;
    /**
     * Server-attested read-only shared company memory space (`shared-all`) a Digital Specialist
     * session may query when admin policy and the specialist's allowlist permit `nowledge-mem`
     * (double-locked by host policy's `nmemAutoProvision.sharedAllSpaceId` and read-only firewall).
     */
    specialistSharedMemorySpace?: string;
    specialistDeptMemorySpace?: string;
    /** The only writable space, dedicated to this specialist. Never a human member space. */
    specialistPersonalSpaceId?: string;
    specialistOwnerReadOnlySpaceId?: string;
    specialistCallerReadOnlySpaceId?: string;
    specialistCallerDeptSpaceId?: string;
    specialistInheritedItemIds?: string[];
    specialistSourceSessionId?: string;
    specialistMemberRun?: true;
    specialistMemberProject?: { accountId: string; username?: string; project: string };
    /**
     * Server-attested top-level organization department ID for active human members (sanitized,
     * omitted on restricted/confidential/specialist/offboarded bundles) so shared hosts with an
     * opted-in `deptSpaceIdTemplate` can layer a read-only department knowledge Space alongside
     * the company-wide knowledge Space.
     */
    memberTopDeptId?: string;
    summary: {
        revision: number;
        mcpCount: number;
        skillCount: number;
        workflowCount: number;
        contextCount: number;
        contextEstimatedTokens: number;
        activeMcps: Array<{ id: string; name: string; serverName: string; locked: boolean; managedByAdmin: boolean }>;
        activeSkills: Array<{ id: string; name: string; slug: string; locked: boolean }>;
        activeWorkflows: Array<{ id: string; name: string; slug: string; slashCommand: string; locked: boolean }>;
        activeContexts: Array<{
            id: string;
            name: string;
            slug: string;
            estimatedTokens: number;
            locked: boolean;
            injectionMode?: ContextInjectionMode;
            offloadSkillSlug?: string;
        }>;
        contextsTruncated?: boolean;
        /** Total pinned-context characters actually injected into this runtime bundle (`<= contextCharsLimit`). */
        contextCharsTotal?: number;
        contextCharsLimit?: number;
    };
}
