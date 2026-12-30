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

/** Autonomous specialists never launch with yolo / bypassPermissions. */
export const SPECIALIST_PERMISSION_MODES = ['default', 'read-only'] as const;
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

export function deriveSpecialistAccessScope(audience: Pick<MarketplaceAudience, 'mode'> | null | undefined): SpecialistAccessScope {
    return audience?.mode === 'targeted' ? 'exclusive' : 'public';
}

export const SPECIALIST_ID_RE = /^sp_[a-z0-9]{8,24}$/;
export const SPECIALIST_RUN_ID_RE = /^sr_[a-z0-9]{10,32}$/;
export const SPECIALIST_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
export const SPECIALIST_ITEM_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
export const SAFE_ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,191}$/;
export const SAFE_MACHINE_ID_RE = /^[A-Za-z0-9._-]{1,191}$/;

export const MAX_SPECIALISTS = 40;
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
    '请按你的岗位职责核查处理，完成后通过 team_specialist 回传简明结论与成果链接；若涉及高风险变更或需人工拍板，请调用 team_specialist(action="request_approval") 挂起等待负责人确认。',
].join('\n');

const SAFE_RELATIVE_DELIVERABLE_RE = /^\/(?:saved-files|session)\/[A-Za-z0-9._-]+$/;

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
    machineId: string;
    directory: string;
    agent: SpecialistAgent;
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

export interface DigitalSpecialist {
    id: string;
    /** Persistent sequential employee badge number (1 -> NO.0001, 2 -> NO.0002, ...). */
    badgeNumber: number;
    slug: string;
    name: string;
    role: string;
    duty: string;
    description: string;
    icon: SpecialistIcon;
    avatarFile?: string | null;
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
    machineId: string;
    permissionMode: SpecialistPermissionMode;
    allowedMarketplaceItemIds: string[];
}

export interface SpecialistRun {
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

export interface SpecialistStats {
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
    id: string;
    badgeNumber: number;
    accessScope: SpecialistAccessScope;
    slug: string;
    name: string;
    role: string;
    duty: string;
    description: string;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    avatarUrl?: string | null;
    enabled: boolean;
    ownerAccountId: string;
    ownerName: string;
    serviceAccountId?: string | null;
    serviceAccountUsername?: string | null;
    approverAccountIds: string[];
    audience: MarketplaceAudience;
    execution: {
        machineId: string;
        machineName: string;
        directory: string;
        agent: SpecialistAgent;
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
    name: string;
    role: string;
    duty: string;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    avatarUrl?: string | null;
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
    machineId: z.string().trim().regex(SAFE_MACHINE_ID_RE),
    directory: z.string().trim().min(1).max(500),
    agent: z.enum(SPECIALIST_AGENTS).default('agy'),
    model: z.string().trim().max(120).nullable().optional(),
    effort: z.enum(SPECIALIST_EFFORTS).nullable().optional(),
    useWorktree: z.boolean().default(false),
    permissionMode: z.enum(SPECIALIST_PERMISSION_MODES).default('default'),
    allowedMarketplaceItemIds: z.array(z.string().trim().regex(SPECIALIST_ITEM_ID_RE)).max(MAX_ALLOWED_ITEMS_PER_SPECIALIST).default([]),
    systemInstructions: z.string().trim().max(3000).default(''),
});

export const SpecialistCreateInputSchema = z.object({
    slug: z.string().trim().regex(SPECIALIST_SLUG_RE).optional(),
    name: z.string().trim().min(2).max(48),
    role: z.string().trim().min(2).max(48),
    duty: z.string().trim().min(2).max(120),
    description: z.string().trim().max(800).default(''),
    icon: z.enum(SPECIALIST_ICONS).default('sparkles'),
    avatarFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE, '头像资源文件名无效').nullable().optional(),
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
    name: z.string().trim().min(2).max(48).optional(),
    role: z.string().trim().min(2).max(48).optional(),
    duty: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(800).optional(),
    icon: z.enum(SPECIALIST_ICONS).optional(),
    avatarFile: z.string().trim().regex(SAFE_BRIEFING_ASSET_NAME_RE, '头像资源文件名无效').nullable().optional(),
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
    title: z.string().trim().min(2).max(120),
    prompt: z.string().trim().min(2).max(4000),
    contextSummary: z.string().trim().max(600).optional(),
    sourceSessionId: z.string().trim().regex(SAFE_ACCOUNT_ID_RE).optional(),
});

export const SpecialistRunReportInputSchema = z.object({
    sessionId: z.string().trim().min(1).max(191),
    action: z.enum(['progress', 'complete', 'fail', 'escalate']),
    note: z.string().trim().max(500).optional(),
    summary: z.string().trim().max(1600).optional(),
    error: z.string().trim().max(500).optional(),
    reason: z.string().trim().max(400).optional(),
    proposedAction: z.string().trim().max(800).optional(),
    deliverables: z.array(SpecialistDeliverableSchema).max(MAX_DELIVERABLES_PER_RUN).optional(),
});

export const SpecialistDecisionInputSchema = z.object({
    approvalId: z.string().trim().min(4).max(64),
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().max(600).optional(),
});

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
