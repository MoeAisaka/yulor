import { z } from 'zod';
import type { BotTriggerProvider } from '../botTriggerRoutes';
import { SAFE_BRIEFING_ASSET_NAME_RE } from '../briefings/assets';
import { MarketplaceAudienceSchema, type MarketplaceAudience } from '../marketplace/types';

export const SPECIALIST_ICONS = [
    'analytics',
    'shield',
    'code',
    'document',
    'radar',
    'sparkles',
    'rocket',
    'megaphone',
    'layers',
    'pulse',
] as const;

export type SpecialistIcon = (typeof SPECIALIST_ICONS)[number];

/** Local autonomy never widens a specialist’s tool catalog or workspace. */
export const SPECIALIST_PERMISSION_MODES = ['yolo', 'default', 'read-only'] as const;
export type SpecialistPermissionMode = (typeof SPECIALIST_PERMISSION_MODES)[number];

export const SPECIALIST_AGENTS = ['claude', 'codex', 'agy'] as const;
export type SpecialistAgent = (typeof SPECIALIST_AGENTS)[number];

export const SPECIALIST_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;
export type SpecialistEffort = (typeof SPECIALIST_EFFORTS)[number];

export const SPECIALIST_RUN_STATUSES = [
    'queued',
    'running',
    'needs_approval',
    'completed',
    'failed',
    'cancelled',
] as const;
export type SpecialistRunStatus = (typeof SPECIALIST_RUN_STATUSES)[number];

export const SPECIALIST_TRIGGER_KINDS = ['manual', 'schedule', 'webhook'] as const;
export type SpecialistTriggerKind = (typeof SPECIALIST_TRIGGER_KINDS)[number];

export const SPECIALIST_DELIVERABLE_KINDS = ['resource_hub', 'file', 'link'] as const;
export type SpecialistDeliverableKind = (typeof SPECIALIST_DELIVERABLE_KINDS)[number];

/** Public specialists are open to all active members; exclusive specialists restrict visibility & dispatch to authorized owners, approvers, departments, or members. */
export const SPECIALIST_ACCESS_SCOPES = ['public', 'exclusive'] as const;
export type SpecialistAccessScope = (typeof SPECIALIST_ACCESS_SCOPES)[number];

/** Optional business line classification used for display pills and matched composer quick-summon exposure. */
export const SPECIALIST_BUSINESS_LINES = ['general', 'domestic', 'overseas'] as const;
export type SpecialistBusinessLine = (typeof SPECIALIST_BUSINESS_LINES)[number];

/** Explicit memory & context boundary declared for a Digital Specialist. */
export const SPECIALIST_MEMORY_SCOPES = ['personal_only', 'department_readonly', 'public_shared_only'] as const;
export type SpecialistMemoryScope = (typeof SPECIALIST_MEMORY_SCOPES)[number];

/** Three-tier sharing model: personal exclusive, same-department instant share, or all-company public (admin/co-admin reviewed). */
export const SPECIALIST_SHARE_TIERS = ['exclusive', 'department', 'public'] as const;
export type SpecialistShareTier = (typeof SPECIALIST_SHARE_TIERS)[number];

export const SPECIALIST_PUBLISH_REVIEW_STATUSES = ['none', 'pending', 'approved', 'rejected'] as const;
export type SpecialistPublishReviewStatus = (typeof SPECIALIST_PUBLISH_REVIEW_STATUSES)[number];

export function deriveSpecialistAccessScope(audience: Pick<MarketplaceAudience, 'mode'> | null | undefined): SpecialistAccessScope {
    return audience?.mode === 'targeted' ? 'exclusive' : 'public';
}

export function deriveSpecialistShareTier(audience: Pick<MarketplaceAudience, 'mode' | 'deptIds'> | null | undefined): SpecialistShareTier {
    if (!audience || audience.mode !== 'targeted') return 'public';
    return Array.isArray(audience.deptIds) && audience.deptIds.length > 0 ? 'department' : 'exclusive';
}

export function isOwnerExclusiveSpecialist(spec: Pick<DigitalSpecialist, 'ownerAccountId' | 'audience'>): boolean {
    if (spec.audience.mode !== 'targeted') return false;
    if (spec.audience.deptIds.length > 0) return false;
    return spec.audience.accountIds.every((id) => id === spec.ownerAccountId);
}

export const SPECIALIST_ID_RE = /^sp_[a-z0-9]{8,24}$/;
export const SPECIALIST_RUN_ID_RE = /^sr_[a-z0-9]{10,32}$/;
export const SPECIALIST_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
export const SPECIALIST_ITEM_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
export const SAFE_ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,191}$/;
export const SAFE_MACHINE_ID_RE = /^[A-Za-z0-9._-]{1,191}$/;

export const MAX_SPECIALISTS = 120;
export const MAX_MEMBER_OWNED_SPECIALISTS = 6;
export const MAX_SPECIALIST_AVATAR_BYTES = 4 * 1024 * 1024;
export const MAX_SPECIALIST_RUNS = 300;
export const MAX_ACTIVE_RUNS_PER_SPECIALIST = 3;
export const MAX_DELIVERABLES_PER_RUN = 10;
export const MAX_APPROVAL_HISTORY = 10;
export const MAX_APPROVERS_PER_SPECIALIST = 8;
export const MAX_ALLOWED_ITEMS_PER_SPECIALIST = 40;

export const DEFAULT_SPECIALIST_WEBHOOK_TEMPLATE = [
    '收到外部业务事件（{{provider}} · {{event}}）：',
    '标题：{{title}}',
    '发起方：{{sender}}',
    '仓库/分支：{{repo}} / {{branch}}',
    '链接：{{url}}',
    '',
    '事件详情：',
    '{{body}}',
    '',
    '请在岗位授权范围内独立完成核查和处理，通过 team_specialist(action="report_complete") 回传结论与成果链接。仅在未获明确授权且涉及不可逆生产破坏、资金变动或越权外发时调用 request_approval。',
].join('\n');

const SAFE_RELATIVE_DELIVERABLE_RE = /^\/(?:saved-files|session|resources)\/[A-Za-z0-9._-]+$/;

export function isSafeDeliverableUrl(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 1000) return false;
    if (/[\x00-\x1f\x7f\s\\]/.test(trimmed)) return false;
    if (trimmed.startsWith('/')) {
        if (!SAFE_RELATIVE_DELIVERABLE_RE.test(trimmed)) return false;
        if (trimmed.includes('..')) return false;
        try {
            const decoded = decodeURIComponent(trimmed);
            if (!SAFE_RELATIVE_DELIVERABLE_RE.test(decoded) || decoded.includes('..')) return false;
        } catch {
            return false;
        }
        return true;
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
        return false;
    }
}

export const SpecialistDeliverableSchema = z.object({
    label: z.string().trim().min(1).max(80),
    url: z.string().trim().min(1).max(1000).refine(isSafeDeliverableUrl, {
        message: '成果链接必须是安全的 http(s) 地址或站内资源路径',
    }),
    kind: z.enum(SPECIALIST_DELIVERABLE_KINDS).default('link'),
    resourceId: z.string().trim().max(80).optional(),
}).strict();

export type SpecialistDeliverable = z.infer<typeof SpecialistDeliverableSchema>;

export interface SpecialistScheduleConfig {
    enabled: boolean;
    cronExpression: string;
    timezone: string;
    prompt: string;
    lastRunSlot: string | null;
    lastRunAt: number | null;
    scheduleUpdatedAt?: number | null;
}

export interface SpecialistWebhookConfig {
    enabled: boolean;
    provider: BotTriggerProvider;
    secret: string;
    promptTemplate: string;
    lastTriggeredAt: number | null;
    triggerCount: number;
}

export interface SpecialistExecutionConfig {
    allowChildWorkers?: boolean;
    machineId: string;
    directory: string;
    agent: SpecialistAgent;
    /** Ordered opt-in fallbacks. Empty or omitted means primary only. */
    allowedEngines?: SpecialistAgent[];
    model?: string;
    effort?: SpecialistEffort;
    useWorktree: boolean;
    permissionMode: SpecialistPermissionMode;
    /** Empty array inherits the host account's standard bundle; non-empty enforces a hard CLI runtime allowlist. */
    allowedMarketplaceItemIds: string[];
    systemInstructions: string;
}

export interface SpecialistDeliveryConfig {
    showInReadingRoom: boolean;
    notifyOwnerOnComplete: boolean;
}

export interface SpecialistPublishReviewRecord {
    status: SpecialistPublishReviewStatus;
    requestedAt: number | null;
    requestedByAccountId: string | null;
    reviewedAt: number | null;
    reviewedByAccountId: string | null;
    reviewedByName: string | null;
    note: string | null;
}

export interface DigitalSpecialist {
    boundContextSessionIds?: string[];
    isHrSpecialist?: boolean;
    accentColor?: string;
    id: string;
    /** Persistent sequential employee badge number (1 -> NO.0001, 2 -> NO.0002, ...). */
    badgeNumber: number;
    slug: string;
    name: string;
    role: string;
    duty: string;
    description: string;
    /** Business line tag for display and matched composer exposure (`general` | `domestic` | `overseas`). */
    businessLine?: SpecialistBusinessLine;
    /** Concrete one-line summon example shown on quick-summon hover cards and rosters. */
    samplePrompt?: string;
    /** Declared memory & context isolation scope (`personal_only` | `department_readonly` | `public_shared_only`). */
    memoryScope?: SpecialistMemoryScope;
    /** Server-issued namespace for private handovers. Never accepted from update input. */
    memoryGeneration?: string;
    /** Pending/resolved review state when a non-admin member applies to open a specialist to all members. */
    publishReview?: SpecialistPublishReviewRecord | null;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    posterFile?: string | null;
    enabled: boolean;
    ownerAccountId: string;
    /** Dedicated non-human service account ID owning this specialist's isolated execution sessions. */
    serviceAccountId?: string | null;
    approverAccountIds: string[];
    audience: MarketplaceAudience;
    execution: SpecialistExecutionConfig;
    triggers: {
        manualEnabled: boolean;
        schedule: SpecialistScheduleConfig | null;
        webhook: SpecialistWebhookConfig | null;
        /** Optional display label when an external host cron/script executes this specialist's routine and reports runs into the ledger. */
        externalScheduleLabel?: string | null;
    };
    delivery: SpecialistDeliveryConfig;
    createdAt: number;
    updatedAt: number;
    createdBy: string;
}

export interface SpecialistApprovalRecord {
    id: string;
    reason: string;
    proposedAction: string;
    requestedAt: number;
    resolvedAt: number | null;
    resolvedByAccountId: string | null;
    resolvedByName: string | null;
    decision: 'approved' | 'rejected' | null;
    note: string | null;
}

export interface SpecialistRunExecutionSnapshot {
    dispatchedAgent?: SpecialistAgent;
    /** Server-selected explicit retry. Never fall back to the failed engine on a transport retry. */
    requestedAgent?: SpecialistAgent;
    executionDigest?: string;
    /** Set only by the server for a direct human dispatch, never restored from request metadata. */
    inheritMember?: true;
    /** Restricts execution only. Never grants group visibility. */
    groupPublicAtDispatch?: true;
    hrAtDispatch?: true;
    memoryOwnerId?: string;
    memoryScope?: SpecialistMemoryScope;
    leadOwnerId?: string;
    /** Internal execution boundary, never exposed in the run DTO. */
    leadDirectory?: string;
    leadWorktree?: boolean;
    allowChildWorkers?: boolean;
    machineId: string;
    permissionMode: SpecialistPermissionMode;
    allowedMarketplaceItemIds: string[];
}

/** Internal server binding, never accepted from a dispatch payload or serialized into a client view. */
export interface DingtalkGroupReplyTarget {
    personalOwnerAccountId?: string;
    /** Opaque DingTalk turn binding. Older persisted receipts have no turn ID. */
    turnId?: string;
    conversationId: string;
    senderStaffId?: string;
    senderNick?: string;
}

export interface SpecialistRun {
    dingtalkGroupReplyTarget?: DingtalkGroupReplyTarget;
    /** A later audience expansion must not turn private work into a public group record. */
    groupPublicAtDispatch?: true;
    id: string;
    specialistId: string;
    specialistName: string;
    specialistRole: string;
    specialistIcon: SpecialistIcon;
    specialistAvatarUrl?: string | null;
    triggerKind: SpecialistTriggerKind;
    triggeredByAccountId: string | null;
    triggeredByName: string;
    /** Calling human member's session ID when dispatched via in-session collaboration (`team_specialist`). */
    sourceSessionId?: string | null;
    inputTitle: string;
    inputPrompt: string;
    contextSummary: string | null;
    status: SpecialistRunStatus;
    machineId: string;
    executionSnapshot?: SpecialistRunExecutionSnapshot;
    sessionId: string | null;
    /** Bounded prior progress, separate from the user’s original constraints. */
    resumeProgress?: string;
    /** Server-only supplements waiting for a session or an approval. */
    pendingSteer?: string;
    retryOf?: string;
    checkpoints?: SpecialistCheckpoint[];
    effectKeys?: string[];
    recoveredDispatch?: boolean;
    progressTrail?: string[];
    /** Live tool activity is not evidence of completed work, even after a restart. */
    progressNoteTransient?: true;
    partialResult?: boolean;
    retryCount?: number;
    retryAt?: number;
    progressNote: string | null;
    summary: string | null;
    error: string | null;
    deliverables: SpecialistDeliverable[];
    pendingApproval: SpecialistApprovalRecord | null;
    approvalHistory: SpecialistApprovalRecord[];
    /** Internal idempotency key for external script run ingestion (stripped from client views). */
    externalKey?: string | null;
    createdAt: number;
    updatedAt: number;
    completedAt: number | null;
}

// References are opaque labels or local saved-file IDs. Never accept a URL, path or credential.
export const EffectKeySchema = z.string().trim().regex(/^[a-zA-Z0-9._:/-]{1,80}$/)
    .refine(value => !/^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/.test(value))
    .refine(value => !/(?:\/\/|\.\.|^(?:[a-z]:\/|\/)|\b(?:sk-|ghp_)|(?:token|secret|authorization|password|api[-_]?key):)/i.test(value));
export const CheckpointSchema = z.object({
    id: EffectKeySchema,
    stage: z.string().trim().min(1).max(60),
    summary: z.string().trim().min(1).max(240),
    artifactRefs: z.array(z.union([EffectKeySchema, z.string().regex(/^\/saved-files\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i)])).max(MAX_DELIVERABLES_PER_RUN).optional(),
}).strict().refine(cp => cp.id === 'published-files' || (cp.artifactRefs?.length ?? 0) <= 4);
export type SpecialistCheckpoint = z.infer<typeof CheckpointSchema> & { at: number };

export interface SpecialistStats {
    avgDurationMs: number;
    selfHealed7d: number;
    salvaged7d: number;
    runsTotal: number;
    runs7d: number;
    completed7d: number;
    failed7d: number;
    activeRuns: number;
    pendingApprovals: number;
    lastRunAt: number | null;
    lastStatus: SpecialistRunStatus | null;
}

export interface ClientSpecialistSchedule {
    enabled: boolean;
    cronExpression: string;
    timezone: string;
    prompt: string;
    lastRunSlot: string | null;
    lastRunAt: number | null;
}

export interface ClientSpecialistWebhook {
    enabled: boolean;
    provider: BotTriggerProvider;
    webhookUrl: string;
    hasSecret: boolean;
    promptTemplate: string;
    lastTriggeredAt: number | null;
    triggerCount: number;
}

export interface ClientDigitalSpecialist {
    boundContextSessionIds?: string[];
    isHrSpecialist?: boolean;
    accentColor?: string;
    id: string;
    badgeNumber: number;
    accessScope: SpecialistAccessScope;
    shareTier: SpecialistShareTier;
    businessLine: SpecialistBusinessLine;
    samplePrompt: string;
    memoryScope: SpecialistMemoryScope;
    publishReviewStatus: SpecialistPublishReviewStatus;
    publishReviewNote: string | null;
    publishReviewedByName: string | null;
    publishReviewedAt: number | null;
    slug: string;
    name: string;
    role: string;
    duty: string;
    description: string;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    posterFile?: string | null;
    avatarUrl?: string | null;
    posterUrl?: string | null;
    enabled: boolean;
    ownerAccountId: string;
    ownerName: string;
    serviceAccountId?: string | null;
    serviceAccountUsername?: string | null;
    approverAccountIds: string[];
    audience: MarketplaceAudience;
    execution: {
        allowChildWorkers?: boolean;
        machineId: string;
        machineName: string;
        directory: string;
        agent: SpecialistAgent;
        allowedEngines?: SpecialistAgent[];
        model?: string;
        effort?: SpecialistEffort;
        useWorktree: boolean;
        permissionMode: SpecialistPermissionMode;
        allowedMarketplaceItemIds: string[];
        systemInstructions: string;
    };
    triggers: {
        manualEnabled: boolean;
        schedule: ClientSpecialistSchedule | null;
        webhook: ClientSpecialistWebhook | null;
        externalScheduleLabel?: string | null;
    };
    delivery: SpecialistDeliveryConfig;
    stats: SpecialistStats;
    canDispatch: boolean;
    canApprove: boolean;
    canManage: boolean;
    canEdit: boolean;
    canDelete: boolean;
    canReviewPublish: boolean;
    recentRuns: ClientSpecialistRun[];
    createdAt: number;
    updatedAt: number;
}

export interface ClientSpecialistRun {
    id: string;
    specialistId: string;
    specialistName: string;
    specialistRole: string;
    specialistIcon: SpecialistIcon;
    specialistAvatarUrl?: string | null;
    triggerKind: SpecialistTriggerKind;
    triggeredByAccountId: string | null;
    triggeredByName: string;
    /** Calling human member's session ID when dispatched via in-session collaboration (`team_specialist`). */
    sourceSessionId?: string | null;
    inputTitle: string;
    inputPrompt: string;
    contextSummary: string | null;
    status: SpecialistRunStatus;
    machineId: string;
    sessionId: string | null;
    progressNote: string | null;
    summary: string | null;
    error: string | null;
    deliverables: SpecialistDeliverable[];
    pendingApproval: SpecialistApprovalRecord | null;
    approvalHistory: SpecialistApprovalRecord[];
    canApprove: boolean;
    canCancel: boolean;
    createdAt: number;
    updatedAt: number;
    completedAt: number | null;
}

export interface LiveReadingRoomSpecialist {
    id: string;
    badgeNumber: number;
    accessScope: SpecialistAccessScope;
    businessLine: SpecialistBusinessLine;
    samplePrompt: string;
    name: string;
    role: string;
    duty: string;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    posterFile?: string | null;
    avatarUrl?: string | null;
    posterUrl?: string | null;
    status: 'active' | 'scheduled' | 'needs_approval' | 'standby';
    runs7d: number;
    completed7d: number;
    activeRuns: number;
    pendingApprovals: number;
    triggers: {
        manual: boolean;
        schedule: boolean;
        webhook: boolean;
    };
    lastRunAt: number | null;
    lastSummary: string | null;
    latestDeliverable: SpecialistDeliverable | null;
}

export const SpecialistScheduleInputSchema = z.object({
    enabled: z.boolean().default(false),
    cronExpression: z.string().trim().min(5).max(120),
    timezone: z.string().trim().min(1).max(64).default('Asia/Shanghai'),
    prompt: z.string().trim().min(1).max(4000),
});

export const SpecialistWebhookInputSchema = z.object({
    enabled: z.boolean().default(false),
    provider: z.enum(['dingtalk', 'yunxiao', 'github', 'generic']).default('generic'),
    secret: z.string().trim().min(8).max(128).optional(),
    promptTemplate: z.string().trim().min(1).max(4000).optional(),
});

export const SpecialistExecutionInputSchema = z.object({
    allowChildWorkers: z.boolean().optional(),
    machineId: z.string().trim().regex(SAFE_MACHINE_ID_RE),
    directory: z.string().trim().min(1).max(500),
    agent: z.enum(SPECIALIST_AGENTS).default('agy'),
    allowedEngines: z.array(z.enum(SPECIALIST_AGENTS)).max(3).nullable().optional(),
    model: z.string().trim().max(120).nullable().optional(),
    effort: z.enum(SPECIALIST_EFFORTS).nullable().optional(),
    useWorktree: z.boolean().default(false),
    permissionMode: z.enum(SPECIALIST_PERMISSION_MODES).default('yolo'),
    allowedMarketplaceItemIds: z.array(z.string().trim().regex(SPECIALIST_ITEM_ID_RE)).max(MAX_ALLOWED_ITEMS_PER_SPECIALIST).default([]),
    systemInstructions: z.string().trim().max(3000).default(''),
});

export const SpecialistHrIntakeSchema = z.object({
    posterFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE).nullable().optional(),
    machineId: z.string().trim().regex(SAFE_MACHINE_ID_RE).optional(),
    name: z.string().trim().min(2).max(48),
    roleTitle: z.string().trim().min(2).max(48),
    description: z.string().trim().min(2).max(800),
    businessLine: z.enum(SPECIALIST_BUSINESS_LINES).optional(),
    shareTier: z.enum(SPECIALIST_SHARE_TIERS).default('exclusive'),
    memoryScope: z.enum(SPECIALIST_MEMORY_SCOPES).optional(),
    systemInstructions: z.string().trim().min(1).max(3000),
    samplePrompt: z.string().trim().max(160).optional(),
    icon: z.enum(SPECIALIST_ICONS).optional(),
    accentColor: z.string().regex(/^#[a-fA-F0-9]{6}$/).optional(),
    permissionMode: z.enum(SPECIALIST_PERMISSION_MODES).default('yolo'),
    allowedMarketplaceItemIds: z.array(z.string().trim().regex(SPECIALIST_ITEM_ID_RE)).max(MAX_ALLOWED_ITEMS_PER_SPECIALIST).default([]),
    departmentIds: z.array(z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/)).max(40).default([]),
    duplicateCheckSummary: z.string().trim().min(10).max(500),
}).strict();

const boundContextIds = z.array(z.string().trim().regex(SAFE_ACCOUNT_ID_RE)).max(5)
    .refine(ids => new Set(ids).size === ids.length).optional();

export const SpecialistCreateInputSchema = z.object({
    boundContextSessionIds: boundContextIds,
    isHrSpecialist: z.boolean().optional(),
    accentColor: z.string().regex(/^#[a-fA-F0-9]{6}$/).optional(),
    slug: z.string().trim().regex(SPECIALIST_SLUG_RE).optional(),
    name: z.string().trim().min(2).max(48),
    role: z.string().trim().min(2).max(48),
    duty: z.string().trim().min(2).max(120),
    description: z.string().trim().max(800).default(''),
    businessLine: z.enum(SPECIALIST_BUSINESS_LINES).default('general'),
    samplePrompt: z.string().trim().max(160).default(''),
    memoryScope: z.enum(SPECIALIST_MEMORY_SCOPES).optional(),
    icon: z.enum(SPECIALIST_ICONS).default('sparkles'),
    avatarFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE, '头像资源文件名无效').nullable().optional(),
    posterFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE, '海报资源文件名无效').nullable().optional(),
    enabled: z.boolean().default(true),
    ownerAccountId: z.string().trim().regex(SAFE_ACCOUNT_ID_RE).optional(),
    approverAccountIds: z.array(z.string().trim().regex(SAFE_ACCOUNT_ID_RE)).max(MAX_APPROVERS_PER_SPECIALIST).default([]),
    accessScope: z.enum(SPECIALIST_ACCESS_SCOPES).optional(),
    audience: MarketplaceAudienceSchema.optional(),
    execution: SpecialistExecutionInputSchema,
    triggers: z.object({
        manualEnabled: z.boolean().default(true),
        schedule: SpecialistScheduleInputSchema.nullable().optional(),
        webhook: SpecialistWebhookInputSchema.nullable().optional(),
        externalScheduleLabel: z.string().trim().max(48).nullable().optional(),
    }).default({ manualEnabled: true }),
    delivery: z.object({
        showInReadingRoom: z.boolean().default(true),
        notifyOwnerOnComplete: z.boolean().default(false),
    }).default({ showInReadingRoom: true, notifyOwnerOnComplete: false }),
}).superRefine((val, ctx) => {
    if (val.accessScope === 'public' && val.audience?.mode === 'targeted') {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['audience', 'mode'],
            message: '公共员工不能设置为定向授权范围',
        });
    }
    if (val.accessScope === 'exclusive' && val.audience?.mode === 'all') {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['audience', 'mode'],
            message: '专属员工不能设置为全员可见范围',
        });
    }
});

export const SpecialistUpdateInputSchema = z.object({
    boundContextSessionIds: boundContextIds,
    isHrSpecialist: z.boolean().optional(),
    name: z.string().trim().min(2).max(48).optional(),
    role: z.string().trim().min(2).max(48).optional(),
    duty: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(800).optional(),
    businessLine: z.enum(SPECIALIST_BUSINESS_LINES).optional(),
    samplePrompt: z.string().trim().max(160).optional(),
    memoryScope: z.enum(SPECIALIST_MEMORY_SCOPES).optional(),
    icon: z.enum(SPECIALIST_ICONS).optional(),
    avatarFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE, '头像资源文件名无效').nullable().optional(),
    posterFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE, '海报资源文件名无效').nullable().optional(),
    enabled: z.boolean().optional(),
    ownerAccountId: z.string().trim().regex(SAFE_ACCOUNT_ID_RE).optional(),
    approverAccountIds: z.array(z.string().trim().regex(SAFE_ACCOUNT_ID_RE)).max(MAX_APPROVERS_PER_SPECIALIST).optional(),
    accessScope: z.enum(SPECIALIST_ACCESS_SCOPES).optional(),
    audience: MarketplaceAudienceSchema.optional(),
    execution: SpecialistExecutionInputSchema.partial().optional(),
    triggers: z.object({
        manualEnabled: z.boolean().optional(),
        schedule: SpecialistScheduleInputSchema.nullable().optional(),
        webhook: SpecialistWebhookInputSchema.nullable().optional(),
        externalScheduleLabel: z.string().trim().max(48).nullable().optional(),
    }).optional(),
    delivery: z.object({
        showInReadingRoom: z.boolean().optional(),
        notifyOwnerOnComplete: z.boolean().optional(),
    }).optional(),
    rotateWebhookSecret: z.boolean().optional(),
}).superRefine((val, ctx) => {
    if (val.accessScope === 'public' && val.audience?.mode === 'targeted') {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['audience', 'mode'],
            message: '公共员工不能设置为定向授权范围',
        });
    }
    if (val.accessScope === 'exclusive' && val.audience?.mode === 'all') {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['audience', 'mode'],
            message: '专属员工不能设置为全员可见范围',
        });
    }
});

export const SpecialistDispatchInputSchema = z.object({
    reuseRunId: z.string().trim().regex(SPECIALIST_RUN_ID_RE).optional(),
    title: z.string().trim().min(2).max(120),
    prompt: z.string().trim().min(2).max(4000),
    contextSummary: z.string().trim().max(600).optional(),
    sourceSessionId: z.string().trim().regex(SAFE_ACCOUNT_ID_RE).optional(),
});

export const SpecialistRunReportInputSchema = z.object({
    sessionId: z.string().trim().min(1).max(191),
    action: z.enum(['progress', 'complete', 'fail', 'escalate']),
    // Only the ledger may accumulate more than four references across publications.
    checkpoint: CheckpointSchema.refine(cp => (cp.artifactRefs?.length ?? 0) <= 4).optional(),
    effectKey: EffectKeySchema.optional(),
    transient: z.boolean().optional(),
    automatic: z.boolean().optional(),
    note: z.string().trim().max(500).optional(),
    summary: z.string().trim().max(1600).optional(),
    error: z.string().trim().max(500).optional(),
    reason: z.string().trim().max(400).optional(),
    proposedAction: z.string().trim().max(800).optional(),
    deliverables: z.array(SpecialistDeliverableSchema).max(MAX_DELIVERABLES_PER_RUN).optional(),
}).strict().refine(body => body.action === 'progress' || (!body.checkpoint && !body.effectKey && body.transient === undefined))
    .refine(body => !body.transient || (!!body.note && !body.checkpoint && !body.effectKey && !body.deliverables));

export const SpecialistDecisionInputSchema = z.object({
    approvalId: z.string().trim().min(4).max(64),
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(600).optional(),
});

export const SpecialistMemberExecutionInputSchema = z.object({
    machineId: z.string().trim().regex(SAFE_MACHINE_ID_RE),
    directory: z.string().trim().max(500).optional(),
    agent: z.enum(SPECIALIST_AGENTS).default('agy'),
    model: z.string().trim().max(120).nullable().optional(),
    effort: z.enum(SPECIALIST_EFFORTS).nullable().optional(),
    useWorktree: z.boolean().default(false),
    permissionMode: z.enum(SPECIALIST_PERMISSION_MODES).default('yolo'),
    allowedMarketplaceItemIds: z.array(z.string().trim().regex(SPECIALIST_ITEM_ID_RE)).max(MAX_ALLOWED_ITEMS_PER_SPECIALIST).default([]),
    systemInstructions: z.string().trim().max(3000).default(''),
}).strict();

export const SpecialistMemberCreateInputSchema = z.object({
    boundContextSessionIds: boundContextIds,
    name: z.string().trim().min(2).max(48),
    role: z.string().trim().min(2).max(48),
    duty: z.string().trim().min(2).max(120),
    description: z.string().trim().max(800).default(''),
    businessLine: z.enum(SPECIALIST_BUSINESS_LINES).default('general'),
    samplePrompt: z.string().trim().max(160).default(''),
    memoryScope: z.enum(SPECIALIST_MEMORY_SCOPES).default('personal_only'),
    shareTier: z.enum(SPECIALIST_SHARE_TIERS).default('exclusive'),
    icon: z.enum(SPECIALIST_ICONS).default('sparkles'),
    avatarFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE, '头像资源文件名无效').nullable().optional(),
    posterFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE, '海报资源文件名无效').nullable().optional(),
    enabled: z.boolean().default(true),
    approverAccountIds: z.array(z.string().trim().regex(SAFE_ACCOUNT_ID_RE)).max(MAX_APPROVERS_PER_SPECIALIST).default([]),
    execution: SpecialistMemberExecutionInputSchema,
    triggers: z.object({
        manualEnabled: z.boolean().default(true),
        schedule: SpecialistScheduleInputSchema.nullable().optional(),
    }).default({ manualEnabled: true }),
    delivery: z.object({
        notifyOwnerOnComplete: z.boolean().default(true),
    }).default({ notifyOwnerOnComplete: true }),
}).strict();

export const SpecialistMemberUpdateInputSchema = z.object({
    boundContextSessionIds: boundContextIds,
    name: z.string().trim().min(2).max(48).optional(),
    role: z.string().trim().min(2).max(48).optional(),
    duty: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(800).optional(),
    businessLine: z.enum(SPECIALIST_BUSINESS_LINES).optional(),
    samplePrompt: z.string().trim().max(160).optional(),
    memoryScope: z.enum(SPECIALIST_MEMORY_SCOPES).optional(),
    shareTier: z.enum(SPECIALIST_SHARE_TIERS).optional(),
    icon: z.enum(SPECIALIST_ICONS).optional(),
    avatarFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE, '头像资源文件名无效').nullable().optional(),
    posterFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE, '海报资源文件名无效').nullable().optional(),
    enabled: z.boolean().optional(),
    approverAccountIds: z.array(z.string().trim().regex(SAFE_ACCOUNT_ID_RE)).max(MAX_APPROVERS_PER_SPECIALIST).optional(),
    execution: SpecialistMemberExecutionInputSchema.partial().optional(),
    triggers: z.object({
        manualEnabled: z.boolean().optional(),
        schedule: SpecialistScheduleInputSchema.nullable().optional(),
    }).optional(),
    delivery: z.object({
        notifyOwnerOnComplete: z.boolean().optional(),
    }).optional(),
}).strict();

export const SpecialistPublishReviewInputSchema = z.object({
    expectedUpdatedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(400).optional(),
}).strict();

export const SpecialistAvatarUploadInputSchema = z.object({
    dataUrl: z.string().trim().min(16).max(6 * 1024 * 1024),
}).strict();

export const SpecialistExternalRunInputSchema = z.object({
    status: z.enum(['completed', 'failed']).default('completed'),
    triggerKind: z.enum(SPECIALIST_TRIGGER_KINDS).default('schedule'),
    triggeredByName: z.string().trim().min(1).max(60).default('定时巡检脚本'),
    title: z.string().trim().min(2).max(120),
    summary: z.string().trim().min(1).max(1600),
    error: z.string().trim().max(500).optional(),
    contextSummary: z.string().trim().max(600).optional(),
    deliverables: z.array(SpecialistDeliverableSchema).max(MAX_DELIVERABLES_PER_RUN).optional(),
    startedAt: z.number().int().positive().optional(),
    completedAt: z.number().int().positive().optional(),
    idempotencyKey: z.string().trim().min(4).max(120).optional(),
}).strict();
