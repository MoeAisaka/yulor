import { z } from 'zod';

export class MarketplaceError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
    ) {
        super(message);
    }
}

export const MARKETPLACE_KINDS = ['mcp', 'skill', 'workflow', 'context'] as const;
export type MarketplaceKind = (typeof MARKETPLACE_KINDS)[number];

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

export const SAFE_ITEM_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
export const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
export const SAFE_ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,191}$/;
export const SAFE_FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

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
    targetName: z.string().max(128).optional(),
    /** Optional prefix prepended to value when injecting header/env (e.g. 'Bearer '). */
    valuePrefix: z.string().max(64).optional(),
}).strict();
export type MarketplaceFieldSpec = z.infer<typeof MarketplaceFieldSpecSchema>;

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
}).strict();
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

const FORBIDDEN_CONTEXT_MARKER_RE = /<!--\s*YULOR-(?:PINNED-CONTEXTS|MARKETPLACE-CATALOG)-/i;

export const ContextSpecSchema = z.object({
    slug: z.string().regex(SAFE_SLUG_RE),
    content: z.string().min(1).max(32_768).refine(
        (v) => !FORBIDDEN_CONTEXT_MARKER_RE.test(v),
        { message: '固定上下文内容不能包含系统保留标记' },
    ),
    tags: z.array(z.string().min(1).max(40)).max(16).optional(),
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
    /** Whether this built-in item starts enabled out of the box. */
    defaultEnabled: boolean;
    /** True only for `lmc` itself — always enabled as the core platform MCP. */
    coreLocked?: boolean;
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
    enabled: z.boolean().optional(),
    mcp: McpSpecSchema.optional(),
    skill: SkillSpecSchema.optional(),
    workflow: WorkflowSpecSchema.optional(),
    context: ContextSpecSchema.optional(),
    /** Optional secret values (for custom MCP headers/env/fields) sealed immediately on save. */
    secretValues: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(4096)).optional(),
}).strict();
export type CustomItemInput = z.infer<typeof CustomItemInputSchema>;

export const CustomItemPatchSchema = CustomItemInputSchema.partial().omit({ id: true, kind: true }).strict();
export type CustomItemPatch = z.infer<typeof CustomItemPatchSchema>;

export const SubscriptionPatchSchema = z.object({
    enabled: z.boolean().optional(),
    config: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(2048)).optional(),
    /** Write-only secret field updates; empty string clears the saved secret value for that key. */
    secrets: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(4096)).optional(),
}).strict();
export type SubscriptionPatch = z.infer<typeof SubscriptionPatchSchema>;

export const WorkflowRenderInputSchema = z.object({
    inputs: z.record(z.string().regex(SAFE_FIELD_KEY_RE), z.string().max(4096)).optional(),
}).strict();

export interface StoredPersonalCustomItem {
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
    createdAt: number;
    updatedAt: number;
}

export interface StoredSubscription {
    enabled: boolean;
    config: Record<string, string>;
    sealedSecrets: Record<string, string>;
    updatedAt: number;
}

export const LOCAL_CAPABILITY_SOURCES = ['agy', 'claude', 'codex', 'agents'] as const;
export type LocalCapabilitySource = (typeof LOCAL_CAPABILITY_SOURCES)[number];

export const LocalInstalledMcpSchema = z.object({
    serverName: z.string().trim().min(1).max(128),
    transport: z.enum(['http', 'sse', 'stdio', 'unknown']).default('unknown'),
    sources: z.array(z.enum(LOCAL_CAPABILITY_SOURCES)).max(8).default([]),
});
export type LocalInstalledMcp = z.infer<typeof LocalInstalledMcpSchema>;

export const LocalInstalledSkillSchema = z.object({
    slug: z.string().trim().min(1).max(128),
    name: z.string().trim().max(120).optional(),
    description: z.string().trim().max(320).optional(),
    content: z.string().max(32_768).optional(),
    sources: z.array(z.enum(LOCAL_CAPABILITY_SOURCES)).max(8).default([]),
});
export type LocalInstalledSkill = z.infer<typeof LocalInstalledSkillSchema>;

export const LocalInstalledWorkflowSchema = z.object({
    slug: z.string().trim().min(1).max(128),
    slashCommand: z.string().trim().min(1).max(128),
    name: z.string().trim().max(120).optional(),
    description: z.string().trim().max(320).optional(),
    content: z.string().max(32_768).optional(),
    sources: z.array(z.enum(LOCAL_CAPABILITY_SOURCES)).max(8).default([]),
});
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

export interface StoredAccountMarketplaceState {
    subscriptions: Record<string, StoredSubscription>;
    customItems: Record<string, StoredPersonalCustomItem>;
    /** Sanitized per-machine installed capabilities discovered locally for this account (zero secrets). */
    localInventories?: Record<string, StoredLocalInventory>;
}

export interface StoredMarketplaceFile {
    schemaVersion: 1;
    revision: number;
    accounts: Record<string, StoredAccountMarketplaceState>;
}

export interface FieldConfigurationStatus {
    key: string;
    configured: boolean;
    source: 'none' | 'personal' | 'default';
    /** Non-secret current value only; ALWAYS undefined when field.secret === true. */
    value?: string;
}

export interface ResolvedMarketplaceItemView {
    id: string;
    kind: MarketplaceKind;
    scope: 'builtin' | 'personal' | 'local';
    name: string;
    nameEn: string;
    description: string;
    descriptionEn: string;
    category: MarketplaceCategory;
    icon: string;
    docsUrl?: string;
    coreLocked: boolean;
    enabled: boolean;
    locked: boolean;
    lockReason: 'core' | null;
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
    estimatedTokens?: number;
    updatedAt: number | null;
}

export interface MarketplaceViewResponse {
    revision: number;
    items: ResolvedMarketplaceItemView[];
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
    };
}

export interface RuntimeMcpServerSpec {
    itemId: string;
    name: string;
    serverName: string;
    transport: 'http' | 'sse' | 'stdio';
    locked: boolean;
    blindProxy: boolean;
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

export interface RuntimeContextSpec {
    itemId: string;
    name: string;
    slug: string;
    description: string;
    content: string;
    estimatedTokens: number;
    locked: boolean;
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
    serverName?: string;
    skillSlug?: string;
    slashCommand?: string;
    contextSlug?: string;
    estimatedTokens?: number;
}

export interface MarketplaceRuntimeBundle {
    revision: number;
    accountId: string;
    builtinRequiredMcps: string[];
    mcpServers: RuntimeMcpServerSpec[];
    skills: RuntimeSkillSpec[];
    workflows: RuntimeWorkflowSpec[];
    contexts: RuntimeContextSpec[];
    catalogDigest: MarketplaceCatalogDigestItem[];
    summary: {
        revision: number;
        mcpCount: number;
        skillCount: number;
        workflowCount: number;
        contextCount: number;
        contextEstimatedTokens: number;
        activeMcps: Array<{ id: string; name: string; serverName: string; locked: boolean }>;
        activeSkills: Array<{ id: string; name: string; slug: string; locked: boolean }>;
        activeWorkflows: Array<{ id: string; name: string; slug: string; slashCommand: string; locked: boolean }>;
        activeContexts: Array<{ id: string; name: string; slug: string; estimatedTokens: number; locked: boolean }>;
    };
}
