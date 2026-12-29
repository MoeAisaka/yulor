import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { AccessError } from '../access/policy';
import {
    briefingAssetUrl,
    existsBriefingAssetFile,
    SAFE_BRIEFING_ASSET_NAME_RE,
    unlinkBriefingAssetFile,
} from './assets';

import type { ClientNativeResource } from '../resourceHub/nativeStore';

export const BRIEFING_ISSUE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/;
export const BRIEFING_MAX_ISSUES = 120;
export const BRIEFING_STATUSES = ['draft', 'published'] as const;
export type BriefingIssueStatus = (typeof BRIEFING_STATUSES)[number];
export const BRIEFING_AUDIENCES = ['all', 'executives'] as const;
export type BriefingAudience = (typeof BRIEFING_AUDIENCES)[number];
export const BRIEFING_MAX_LINKED_RESOURCES = 12;
export const SAFE_LINKED_RESOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const SafeAssetFileSchema = z.string().regex(SAFE_BRIEFING_ASSET_NAME_RE, '图片资源文件名无效');

export const BriefingKpiSchema = z.object({
    label: z.string().trim().min(1).max(40),
    value: z.string().trim().min(1).max(24),
    unit: z.string().trim().max(16).optional(),
    sub: z.string().trim().max(64).optional(),
    trend: z.string().trim().max(24).optional(),
    accent: z.enum(['default', 'brand', 'success', 'warning']).optional(),
}).strict();

export const BriefingProductionLineSchema = z.object({
    heading: z.string().trim().min(1).max(60),
    badge: z.string().trim().max(48).optional(),
    metrics: z.array(z.object({
        label: z.string().trim().min(1).max(40),
        value: z.string().trim().min(1).max(24),
        unit: z.string().trim().max(16).optional(),
        sub: z.string().trim().max(72).optional(),
    }).strict()).min(1).max(6),
}).strict();

export const BriefingDigitalStaffSchema = z.object({
    id: z.string().trim().min(1).max(48),
    name: z.string().trim().min(1).max(32),
    role: z.string().trim().min(1).max(40),
    duty: z.string().trim().min(1).max(120),
    metricValue: z.string().trim().min(1).max(24),
    metricUnit: z.string().trim().max(16).optional(),
    status: z.enum(['active', 'idle', 'scheduled']).default('active'),
    avatarFile: SafeAssetFileSchema.nullable().optional(),
    askPrompt: z.string().trim().max(200).optional(),
}).strict();

export const BriefingHighlightSchema = z.object({
    id: z.string().trim().min(1).max(48),
    title: z.string().trim().min(1).max(60),
    summary: z.string().trim().min(1).max(180),
    contributor: z.string().trim().max(40).optional(),
    impactTag: z.string().trim().min(1).max(28),
    category: z.string().trim().max(32).optional(),
    askPrompt: z.string().trim().max(200).optional(),
}).strict();

export const BriefingWeeklyTopicSchema = z.object({
    id: z.string().trim().min(1).max(48),
    slot: z.string().trim().min(1).max(40),
    title: z.string().trim().min(1).max(60),
    status: z.enum(['on_track', 'highlight', 'watch', 'risk']).default('on_track'),
    statusLabel: z.string().trim().max(24).optional(),
    summary: z.string().trim().min(1).max(160),
    keyMetric: z.string().trim().max(32).optional(),
    bullets: z.array(z.string().trim().min(1).max(140)).max(5).default([]),
    owner: z.string().trim().max(40).optional(),
    resourceId: z.string().trim().regex(SAFE_LINKED_RESOURCE_ID_RE).optional(),
    askPrompt: z.string().trim().max(200).optional(),
    updatedAtLabel: z.string().trim().max(32).optional(),
}).strict();

export const BriefingAdoptionSchema = z.object({
    totalUsers: z.number().int().min(0).max(1_000_000),
    activeUsers: z.number().int().min(0).max(1_000_000),
    activeRateLabel: z.string().trim().max(32).optional(),
    avgDailyHours: z.string().trim().max(24).optional(),
    sharedSkillsCount: z.number().int().min(0).max(100_000).optional(),
    resolvedFeedbackCount: z.number().int().min(0).max(100_000).optional(),
    departments: z.array(z.object({
        name: z.string().trim().min(1).max(48),
        sharePercent: z.number().min(0).max(100),
        headcountLabel: z.string().trim().max(32).optional(),
    }).strict()).max(12).default([]),
}).strict();

const ReadReceiptSchema = z.object({
    readAt: z.number().int().nonnegative(),
    openCount: z.number().int().min(1),
}).strict();

export const BriefingIssueSchema = z.object({
    id: z.string().regex(BRIEFING_ISSUE_ID_RE),
    issueNumber: z.string().trim().min(1).max(24),
    periodLabel: z.string().trim().min(1).max(32),
    title: z.string().trim().min(1).max(90),
    subtitle: z.string().trim().max(160).optional(),
    kicker: z.string().trim().max(48).optional(),
    editionTag: z.string().trim().max(32).optional(),
    status: z.enum(BRIEFING_STATUSES),
    // Legacy stored issues created prior to v2.10.172 (without an `audience` field) remain
    // executive-only by default on upgrade; newly created issues default to `'all'` in upsertIssue.
    audience: z.enum(BRIEFING_AUDIENCES).default('executives'),
    linkedResourceIds: z.array(z.string().trim().regex(SAFE_LINKED_RESOURCE_ID_RE)).max(BRIEFING_MAX_LINKED_RESOURCES).default([]),
    coverImageFile: SafeAssetFileSchema.nullable().optional(),
    fullImageFile: SafeAssetFileSchema.nullable().optional(),
    kpis: z.array(BriefingKpiSchema).max(6).default([]),
    productionLine: BriefingProductionLineSchema.nullable().optional(),
    digitalStaff: z.array(BriefingDigitalStaffSchema).max(12).default([]),
    highlights: z.array(BriefingHighlightSchema).max(12).default([]),
    weeklyTopics: z.array(BriefingWeeklyTopicSchema).max(8).default([]),
    adoption: BriefingAdoptionSchema.nullable().optional(),
    askPrompts: z.array(z.string().trim().min(1).max(120)).max(6).default([]),
    publishedAt: z.number().int().nonnegative().nullable().optional(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    createdBy: z.string().trim().min(1).max(191),
    readBy: z.record(z.string().min(1).max(191), ReadReceiptSchema).default({}),
}).strict();

export const BriefingBackdropSchema = z.object({
    imageFile: SafeAssetFileSchema,
    opacity: z.number().min(0.04).max(0.28).default(0.12),
    blurPx: z.number().int().min(0).max(64).default(18),
}).strict();

export type BriefingBackdrop = z.infer<typeof BriefingBackdropSchema>;

export interface ClientBriefingBackdrop extends BriefingBackdrop {
    imageUrl: string;
}

export const BRIEFING_DM_LINK_HINT_MAX_CHARS = 48;

export function sanitizeBriefingDmLinkHint(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null;
    const clean = raw
        .replace(/[\r\n\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/[\[\]()<>`*_~|\\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!clean) return null;
    // Truncate on whole Unicode code points while respecting UTF-16 `.length <= 48`
    // so surrogate-pair emoji never exceed BriefingStoreStateSchema's string.max(48).
    let out = '';
    for (const cp of clean) {
        if (out.length + cp.length > BRIEFING_DM_LINK_HINT_MAX_CHARS) break;
        out += cp;
    }
    return out.trim() || null;
}

export const BriefingDmLinkHintSchema = z.string().max(96).transform((val) => sanitizeBriefingDmLinkHint(val));

const SafeHttpUrlSchema = z.string().trim().max(512).refine(
    (u) => /^https?:\/\/[^\s"'<>]+$/i.test(u),
    '仅支持 http/https 链接',
);

export const ExecutiveDepthTierSchema = z.object({
    label: z.string().trim().min(1).max(32),
    count: z.number().int().min(0).max(1_000_000),
    percent: z.number().min(0).max(100).optional(),
    hint: z.string().trim().max(80).optional(),
    tone: z.enum(['brand', 'success', 'muted']).optional(),
}).strict();

export const ExecutiveEfficiencyCaseSchema = z.object({
    id: z.string().trim().min(1).max(48),
    title: z.string().trim().min(1).max(72),
    role: z.string().trim().max(40).optional(),
    before: z.string().trim().min(1).max(160),
    after: z.string().trim().min(1).max(160),
    impact: z.string().trim().min(1).max(40),
}).strict();

export const ExecutiveEfficiencySummarySchema = z.object({
    headline: z.string().trim().max(96).optional(),
    coverageRateLabel: z.string().trim().min(1).max(32),
    activeUsersLabel: z.string().trim().max(48).optional(),
    hoursSavedWeekly: z.string().trim().min(1).max(36),
    depthTiers: z.array(ExecutiveDepthTierSchema).max(6).default([]),
    cases: z.array(ExecutiveEfficiencyCaseSchema).max(6).default([]),
}).strict();

export const ExecutiveUsageShareSchema = z.object({
    name: z.string().trim().min(1).max(48),
    activeUsers: z.number().int().min(0).max(100_000),
    quotaSharePercent: z.number().min(0).max(100),
}).strict();

export const ExecutivePoolExpirySchema = z.object({
    name: z.string().trim().min(1).max(48),
    expiresAtLabel: z.string().trim().min(1).max(32),
    status: z.enum(['ok', 'expiring']).optional(),
}).strict();

export const ExecutiveLeverageSummarySchema = z.object({
    monthlySubscriptionCostLabel: z.string().trim().min(1).max(48),
    noPerTokenBillingNote: z.string().trim().max(96).optional(),
    equivalentApiValueLabel: z.string().trim().min(1).max(48),
    leverageMultiplierLabel: z.string().trim().min(1).max(32),
    managerNote: z.string().trim().max(96).optional(),
    poolExpiries: z.array(ExecutivePoolExpirySchema).max(8).default([]),
    byDepartment: z.array(ExecutiveUsageShareSchema).max(16).default([]),
    byRole: z.array(ExecutiveUsageShareSchema).max(16).default([]),
}).strict();

export const ExecutiveInfraServerSchema = z.object({
    id: z.string().trim().min(1).max(48),
    name: z.string().trim().min(1).max(64),
    role: z.string().trim().min(1).max(64),
    nodeRole: z.enum(['gateway', 'agent', 'intranet']).optional(),
    services: z.array(z.string().trim().min(1).max(36)).max(8).optional(),
    egressLabel: z.string().trim().max(48).optional(),
    egressStatus: z.enum(['ok', 'warn', 'down', 'unknown']).optional(),
    egressNote: z.string().trim().max(120).optional(),
    hostHint: z.string().trim().max(48).optional(),
    machineId: z.string().trim().max(191).optional(),
    statusUrl: SafeHttpUrlSchema.optional(),
    accountsNote: z.string().trim().max(240).optional(),
    storageNote: z.string().trim().max(240).optional(),
    backupNote: z.string().trim().max(240).optional(),
    adminPolicyNote: z.string().trim().max(240).optional(),
    dbAccessNote: z.string().trim().max(240).optional(),
    recentActivityNote: z.string().trim().max(240).optional(),
    fallbackStatus: z.enum(['online', 'degraded', 'offline', 'unknown']).optional(),
    fallbackCpuPercent: z.number().min(0).max(100).optional(),
    fallbackRamPercent: z.number().min(0).max(100).optional(),
    fallbackDiskPercent: z.number().min(0).max(100).optional(),
    stability24h: z.array(z.enum(['ok', 'warn', 'down', 'unknown'])).max(24).optional(),
}).strict();

export const ExecutiveTopologyWorkstationGroupSchema = z.object({
    id: z.string().trim().min(1).max(64),
    name: z.string().trim().min(1).max(48),
    total: z.number().int().min(0).max(10_000),
    active: z.number().int().min(0).max(10_000),
    runningConcurrency: z.number().int().min(0).max(10_000).optional(),
    activeSessions: z.number().int().min(0).max(100_000).optional(),
    requests1h: z.number().int().min(0).optional(),
    tokens24h: z.number().int().min(0).optional(),
    tokens7d: z.number().int().min(0).optional(),
}).strict();

export const ExecutiveTopologyThroughputSchema = z.object({
    tokens1h: z.number().int().nonnegative(),
    tokens24h: z.number().int().nonnegative(),
    requests1h: z.number().int().nonnegative(),
    requests24h: z.number().int().nonnegative(),
    runningConcurrency: z.number().int().nonnegative(),
    activeSessions: z.number().int().nonnegative(),
    maxConcurrency: z.number().int().nonnegative().nullable().optional(),
    traffic1hBytes: z.number().int().nonnegative(),
    traffic24hBytes: z.number().int().nonnegative(),
    capturedAt: z.number().int().nonnegative(),
}).strict();

export const ExecutiveTopologySummarySchema = z.object({
    totalMembers: z.number().int().min(0).max(10_000),
    activeMembers: z.number().int().min(0).max(10_000),
    activeWindowLabel: z.string().trim().max(32).optional(),
    workstationGroups: z.array(ExecutiveTopologyWorkstationGroupSchema).max(16).default([]),
    throughput: ExecutiveTopologyThroughputSchema.nullable().optional(),
}).strict();

export const ExecutiveMemberUsageHighlightSchema = z.object({
    id: z.string().trim().min(1).max(48),
    scope: z.enum(['all', 'department', 'role', 'member']).default('all'),
    scopeKey: z.string().trim().min(1).max(120),
    title: z.string().trim().min(1).max(72),
    summary: z.string().trim().min(1).max(200),
    metricTag: z.string().trim().max(32).optional(),
    periodLabel: z.string().trim().max(32).optional(),
    authorName: z.string().trim().max(40).optional(),
    resourceId: z.string().trim().regex(SAFE_LINKED_RESOURCE_ID_RE).optional(),
}).strict();

export const ExecutiveInfraProjectSchema = z.object({
    id: z.string().trim().min(1).max(48),
    name: z.string().trim().min(1).max(72),
    serverId: z.string().trim().max(48).optional(),
    serverName: z.string().trim().max(64).optional(),
    creator: z.string().trim().min(1).max(48),
    maintainer: z.string().trim().min(1).max(48),
    status: z.enum(['online', 'degraded', 'maintenance']).default('online'),
    repoUrl: SafeHttpUrlSchema.nullable().optional(),
    repoName: z.string().trim().max(80).optional(),
    summary: z.string().trim().max(160).optional(),
    url: SafeHttpUrlSchema.optional(),
}).strict();

export const ExecutiveInfraLedgerSchema = z.object({
    dataSovereigntyNote: z.string().trim().max(120).optional(),
    topologySummary: ExecutiveTopologySummarySchema.nullable().optional(),
    servers: z.array(ExecutiveInfraServerSchema).max(16).default([]),
    projects: z.array(ExecutiveInfraProjectSchema).max(40).default([]),
}).strict();

export const ExecutiveHomeConfigSchema = z.object({
    defaultPinnedResourceIds: z.array(z.string().trim().regex(SAFE_LINKED_RESOURCE_ID_RE)).max(8).default([]),
    resourceMaintainerAccountId: z.string().trim().min(1).max(191).nullable().optional(),
    rotatingPromptBatches: z.array(z.array(z.string().trim().min(1).max(120)).min(1).max(6)).max(6).optional(),
    efficiencySummary: ExecutiveEfficiencySummarySchema.nullable().optional(),
    leverageSummary: ExecutiveLeverageSummarySchema.nullable().optional(),
    infraLedger: ExecutiveInfraLedgerSchema.nullable().optional(),
    memberUsageHighlights: z.array(ExecutiveMemberUsageHighlightSchema).max(40).optional(),
}).strict();

export type ExecutiveEfficiencySummary = z.infer<typeof ExecutiveEfficiencySummarySchema>;
export type ExecutiveLeverageSummary = z.infer<typeof ExecutiveLeverageSummarySchema>;
export type ExecutiveInfraServer = z.infer<typeof ExecutiveInfraServerSchema>;
export type ExecutiveTopologyWorkstationGroup = z.infer<typeof ExecutiveTopologyWorkstationGroupSchema>;
export type ExecutiveTopologyThroughput = z.infer<typeof ExecutiveTopologyThroughputSchema>;
export type ExecutiveTopologySummary = z.infer<typeof ExecutiveTopologySummarySchema>;
export type ExecutiveMemberUsageHighlight = z.infer<typeof ExecutiveMemberUsageHighlightSchema>;
export type ExecutiveInfraProject = z.infer<typeof ExecutiveInfraProjectSchema>;
export type ExecutiveInfraLedger = z.infer<typeof ExecutiveInfraLedgerSchema>;
export type ExecutiveHomeConfig = z.infer<typeof ExecutiveHomeConfigSchema>;

export interface ClientExecutiveInfraServer extends ExecutiveInfraServer {
    liveStatus: 'online' | 'degraded' | 'offline' | 'unknown';
    cpuPercent: number | null;
    ramPercent: number | null;
    diskPercent: number | null;
    stability24h: Array<'ok' | 'warn' | 'down' | 'unknown'>;
    telemetrySource: 'live_agent' | 'http_probe' | 'configured' | 'unavailable';
    checkedAt: number | null;
    activeConcurrency?: number | null;
    activeSessions?: number | null;
    maxConcurrency?: number | null;
    traffic1hBytes?: number | null;
    traffic24hBytes?: number | null;
}

export interface ClientExecutiveHomeConfig extends Omit<ExecutiveHomeConfig, 'infraLedger'> {
    infraLedger?: (Omit<ExecutiveInfraLedger, 'servers'> & { servers: ClientExecutiveInfraServer[] }) | null;
}

const BriefingStoreStateSchema = z.object({
    version: z.literal(1),
    issues: z.array(BriefingIssueSchema).max(BRIEFING_MAX_ISSUES),
    backdrop: BriefingBackdropSchema.nullable().optional(),
    dmLinkHint: z.string().max(BRIEFING_DM_LINK_HINT_MAX_CHARS).nullable().optional(),
    executiveHome: ExecutiveHomeConfigSchema.nullable().optional(),
}).strict();

export type BriefingKpi = z.infer<typeof BriefingKpiSchema>;
export type BriefingProductionLine = z.infer<typeof BriefingProductionLineSchema>;
export type BriefingDigitalStaff = z.infer<typeof BriefingDigitalStaffSchema>;
export type BriefingHighlight = z.infer<typeof BriefingHighlightSchema>;
export type BriefingWeeklyTopic = z.infer<typeof BriefingWeeklyTopicSchema>;
export type BriefingAdoption = z.infer<typeof BriefingAdoptionSchema>;
export type BriefingIssue = z.infer<typeof BriefingIssueSchema>;
type BriefingStoreState = z.infer<typeof BriefingStoreStateSchema>;

const BriefingIssueBaseFieldsSchema = z.object({
    id: z.string().regex(BRIEFING_ISSUE_ID_RE, '期号 ID 仅支持字母、数字、下划线或连字符').optional(),
    issueNumber: z.string().trim().min(1).max(24),
    periodLabel: z.string().trim().min(1).max(32),
    title: z.string().trim().min(1).max(90),
    subtitle: z.string().trim().max(160).optional(),
    kicker: z.string().trim().max(48).optional(),
    editionTag: z.string().trim().max(32).optional(),
    status: z.enum(BRIEFING_STATUSES).optional(),
    audience: z.enum(BRIEFING_AUDIENCES).optional(),
    linkedResourceIds: z.array(z.string().trim().regex(SAFE_LINKED_RESOURCE_ID_RE, '关联资源 ID 格式无效')).max(BRIEFING_MAX_LINKED_RESOURCES).optional(),
    coverImageFile: SafeAssetFileSchema.nullable().optional(),
    fullImageFile: SafeAssetFileSchema.nullable().optional(),
    kpis: z.array(BriefingKpiSchema).max(6).optional(),
    productionLine: BriefingProductionLineSchema.nullable().optional(),
    digitalStaff: z.array(BriefingDigitalStaffSchema).max(12).optional(),
    highlights: z.array(BriefingHighlightSchema).max(12).optional(),
    weeklyTopics: z.array(BriefingWeeklyTopicSchema).max(8).optional(),
    adoption: BriefingAdoptionSchema.nullable().optional(),
    askPrompts: z.array(z.string().trim().min(1).max(120)).max(6).optional(),
    publishedAt: z.number().int().nonnegative().nullable().optional(),
}).strict();

export const BriefingIssueUpsertInputSchema = BriefingIssueBaseFieldsSchema;

export const BriefingIssuePatchInputSchema = BriefingIssueBaseFieldsSchema.omit({ id: true }).partial().strict();

export type BriefingIssueUpsertInput = z.infer<typeof BriefingIssueUpsertInputSchema>;
export type BriefingIssuePatchInput = z.infer<typeof BriefingIssuePatchInputSchema>;

export interface ClientBriefingDigitalStaff {
    id: string;
    name: string;
    role: string;
    duty: string;
    metricValue: string;
    metricUnit?: string;
    status: 'active' | 'idle' | 'scheduled';
    avatarFile?: string | null;
    avatarUrl?: string | null;
    askPrompt?: string;
}

export interface ClientBriefingReader {
    accountId: string;
    displayName: string;
    readAt: number;
    openCount: number;
}

export interface ClientBriefingIssue {
    id: string;
    issueNumber: string;
    periodLabel: string;
    title: string;
    subtitle?: string;
    kicker?: string;
    editionTag?: string;
    status: BriefingIssueStatus;
    audience: BriefingAudience;
    linkedResourceIds: string[];
    linkedResources?: ClientNativeResource[];
    coverImageFile?: string | null;
    coverImageUrl?: string | null;
    fullImageFile?: string | null;
    fullImageUrl?: string | null;
    kpis: BriefingKpi[];
    productionLine?: BriefingProductionLine | null;
    digitalStaff: ClientBriefingDigitalStaff[];
    highlights: BriefingHighlight[];
    weeklyTopics: BriefingWeeklyTopic[];
    adoption?: BriefingAdoption | null;
    askPrompts: string[];
    publishedAt: number | null;
    createdAt: number;
    updatedAt: number;
    isRead: boolean;
    readAt: number | null;
    /** Only populated when `canManage === true`. */
    readCount?: number;
    readers?: ClientBriefingReader[];
}

export function resolveBriefingStorePath(): string {
    const custom = process.env.LMC_BRIEFINGS_STORE_FILE?.trim();
    if (custom) return resolve(custom);
    const dataDir = process.env.DATA_DIR?.trim() || process.env.LMC_DATA_DIR?.trim() || './data';
    return resolve(dataDir, 'lmc-briefings.json');
}

function emptyState(): BriefingStoreState {
    return { version: 1, issues: [] };
}

function readState(strict: boolean): BriefingStoreState {
    const filePath = resolveBriefingStorePath();
    if (!existsSync(filePath)) return emptyState();
    try {
        const raw = readFileSync(filePath, 'utf8');
        const parsed = BriefingStoreStateSchema.parse(JSON.parse(raw));
        return parsed;
    } catch (err) {
        if (strict) {
            throw new AccessError(500, 'briefing_store_corrupt', '简报书架数据文件损坏，已中止写入以防覆盖');
        }
        return emptyState();
    }
}

function writeState(state: BriefingStoreState): void {
    const validated = BriefingStoreStateSchema.parse(state);
    const filePath = resolveBriefingStorePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(validated, null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, filePath);
}

function sortIssues(issues: readonly BriefingIssue[]): BriefingIssue[] {
    return [...issues].sort((a, b) => {
        const ta = a.publishedAt ?? a.createdAt;
        const tb = b.publishedAt ?? b.createdAt;
        if (tb !== ta) return tb - ta;
        if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
        return b.id.localeCompare(a.id);
    });
}

function issueAssetFiles(issue: Pick<BriefingIssue, 'coverImageFile' | 'fullImageFile' | 'digitalStaff'>): Set<string> {
    const files = new Set<string>();
    if (issue.coverImageFile) files.add(issue.coverImageFile);
    if (issue.fullImageFile) files.add(issue.fullImageFile);
    for (const s of issue.digitalStaff ?? []) {
        if (s.avatarFile) files.add(s.avatarFile);
    }
    return files;
}

function validateReferencedAssetsExist(files: Iterable<string>): void {
    for (const f of files) {
        if (!existsBriefingAssetFile(f)) {
            throw new AccessError(400, 'briefing_asset_missing', `引用的图片资源不存在：${f}`);
        }
    }
}

function gcUnreferencedAssets(
    candidates: Iterable<string>,
    remainingIssues: readonly BriefingIssue[],
    backdrop?: BriefingBackdrop | null,
): void {
    const stillUsed = new Set<string>();
    for (const issue of remainingIssues) {
        for (const f of issueAssetFiles(issue)) stillUsed.add(f);
    }
    if (backdrop?.imageFile) stillUsed.add(backdrop.imageFile);
    for (const f of candidates) {
        if (!stillUsed.has(f)) {
            unlinkBriefingAssetFile(f);
        }
    }
}

export function toClientBriefingIssue(
    issue: BriefingIssue,
    opts: {
        viewerId: string;
        canManage: boolean;
        memberNames?: Record<string, string>;
        linkedResources?: ClientNativeResource[];
    },
): ClientBriefingIssue {
    const receipt = issue.readBy?.[opts.viewerId];
    const effectiveCover = issue.coverImageFile ?? issue.fullImageFile ?? null;
    const base: ClientBriefingIssue = {
        id: issue.id,
        issueNumber: issue.issueNumber,
        periodLabel: issue.periodLabel,
        title: issue.title,
        ...(issue.subtitle ? { subtitle: issue.subtitle } : {}),
        ...(issue.kicker ? { kicker: issue.kicker } : {}),
        ...(issue.editionTag ? { editionTag: issue.editionTag } : {}),
        status: issue.status,
        audience: issue.audience ?? 'executives',
        // Non-managers only see IDs of linked resources they are actually permitted to read.
        linkedResourceIds: opts.canManage
            ? (issue.linkedResourceIds ?? [])
            : (opts.linkedResources !== undefined ? opts.linkedResources.map((r) => r.id) : []),
        ...(opts.linkedResources !== undefined ? { linkedResources: opts.linkedResources } : {}),
        coverImageFile: issue.coverImageFile ?? null,
        coverImageUrl: effectiveCover ? briefingAssetUrl(effectiveCover) : null,
        fullImageFile: issue.fullImageFile ?? null,
        fullImageUrl: issue.fullImageFile ? briefingAssetUrl(issue.fullImageFile) : null,
        kpis: issue.kpis,
        productionLine: issue.productionLine ?? null,
        digitalStaff: issue.digitalStaff.map((s) => ({
            ...s,
            avatarFile: s.avatarFile ?? null,
            avatarUrl: s.avatarFile ? briefingAssetUrl(s.avatarFile) : null,
        })),
        highlights: issue.highlights,
        weeklyTopics: issue.weeklyTopics ?? [],
        adoption: issue.adoption ?? null,
        askPrompts: issue.askPrompts,
        publishedAt: issue.publishedAt ?? null,
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt,
        isRead: Boolean(receipt),
        readAt: receipt?.readAt ?? null,
    };
    if (opts.canManage) {
        const readers: ClientBriefingReader[] = Object.entries(issue.readBy ?? {})
            .map(([accountId, r]) => ({
                accountId,
                displayName: opts.memberNames?.[accountId] || accountId.slice(0, 8),
                readAt: r.readAt,
                openCount: r.openCount,
            }))
            .sort((a, b) => b.readAt - a.readAt);
        base.readCount = readers.length;
        base.readers = readers;
    }
    return base;
}

function buildNextState(
    base: BriefingStoreState,
    overrides: Partial<Pick<BriefingStoreState, 'issues' | 'backdrop' | 'dmLinkHint' | 'executiveHome'>>,
): BriefingStoreState {
    const issues = overrides.issues ?? base.issues;
    const backdrop = 'backdrop' in overrides ? overrides.backdrop : base.backdrop;
    const dmLinkHint = 'dmLinkHint' in overrides ? overrides.dmLinkHint : base.dmLinkHint;
    const executiveHome = 'executiveHome' in overrides ? overrides.executiveHome : base.executiveHome;
    return {
        version: 1,
        issues,
        ...(backdrop ? { backdrop } : {}),
        ...(dmLinkHint ? { dmLinkHint } : {}),
        ...(executiveHome ? { executiveHome } : {}),
    };
}

export const briefingStore = {
    listIssues(opts: { includeDrafts: boolean }): BriefingIssue[] {
        const state = readState(false);
        const filtered = opts.includeDrafts
            ? state.issues
            : state.issues.filter((it) => it.status === 'published');
        return sortIssues(filtered);
    },

    getIssue(id: string): BriefingIssue | null {
        if (!BRIEFING_ISSUE_ID_RE.test(id)) return null;
        return readState(false).issues.find((it) => it.id === id) ?? null;
    },

    isIssueVisibleToViewer(
        issue: Pick<BriefingIssue, 'status' | 'audience'>,
        viewer: { canManage: boolean; canViewAllBriefings: boolean },
    ): boolean {
        if (viewer.canManage) return true;
        if (issue.status !== 'published') return false;
        if (viewer.canViewAllBriefings) return true;
        return (issue.audience ?? 'executives') === 'all';
    },

    getBackdrop(): ClientBriefingBackdrop | null {
        const b = readState(false).backdrop ?? null;
        return b ? { ...b, imageUrl: briefingAssetUrl(b.imageFile) } : null;
    },

    getDmLinkHint(): string | null {
        const stored = sanitizeBriefingDmLinkHint(readState(false).dmLinkHint);
        if (stored) return stored;
        return sanitizeBriefingDmLinkHint(process.env.LMC_BRIEFING_DM_LINK_HINT);
    },

    getExecutiveHome(): ExecutiveHomeConfig | null {
        return readState(false).executiveHome ?? null;
    },

    setSettings(patch: {
        backdrop?: BriefingBackdrop | null;
        dmLinkHint?: string | null;
        executiveHome?: ExecutiveHomeConfig | null;
    }): { backdrop: ClientBriefingBackdrop | null; dmLinkHint: string | null; executiveHome: ExecutiveHomeConfig | null } {
        const state = readState(true);
        const prevFile = state.backdrop?.imageFile ?? null;
        let nextBackdrop: BriefingBackdrop | null | undefined = state.backdrop ?? null;
        if ('backdrop' in patch) {
            nextBackdrop = patch.backdrop === null || patch.backdrop === undefined
                ? null
                : BriefingBackdropSchema.parse(patch.backdrop);
            if (nextBackdrop) {
                validateReferencedAssetsExist([nextBackdrop.imageFile]);
            }
        }
        const nextDmLinkHint = 'dmLinkHint' in patch
            ? sanitizeBriefingDmLinkHint(patch.dmLinkHint)
            : (sanitizeBriefingDmLinkHint(state.dmLinkHint) ?? null);
        let nextExecutiveHome: ExecutiveHomeConfig | null | undefined = state.executiveHome ?? null;
        if ('executiveHome' in patch) {
            nextExecutiveHome = patch.executiveHome === null || patch.executiveHome === undefined
                ? null
                : ExecutiveHomeConfigSchema.parse(patch.executiveHome);
        }
        const nextState = buildNextState(state, {
            backdrop: nextBackdrop,
            dmLinkHint: nextDmLinkHint,
            executiveHome: nextExecutiveHome,
        });
        writeState(nextState);
        if ('backdrop' in patch && prevFile && prevFile !== nextBackdrop?.imageFile) {
            gcUnreferencedAssets([prevFile], state.issues, nextBackdrop);
        }
        return {
            backdrop: nextBackdrop ? { ...nextBackdrop, imageUrl: briefingAssetUrl(nextBackdrop.imageFile) } : null,
            dmLinkHint: nextDmLinkHint ?? sanitizeBriefingDmLinkHint(process.env.LMC_BRIEFING_DM_LINK_HINT),
            executiveHome: nextExecutiveHome ?? null,
        };
    },

    setBackdrop(rawBackdrop: BriefingBackdrop | null): ClientBriefingBackdrop | null {
        return this.setSettings({ backdrop: rawBackdrop }).backdrop;
    },

    isAssetAccessibleToViewer(
        filename: string,
        viewer: boolean | { canManage: boolean; canViewAllBriefings: boolean },
    ): boolean {
        const opts = typeof viewer === 'boolean'
            ? { canManage: viewer, canViewAllBriefings: true }
            : viewer;
        const state = readState(false);
        let foundAnywhere = false;
        if (state.backdrop?.imageFile === filename) {
            foundAnywhere = true;
            if (opts.canManage || opts.canViewAllBriefings) return true;
        }
        for (const issue of state.issues) {
            const assets = issueAssetFiles(issue);
            if (!assets.has(filename)) continue;
            foundAnywhere = true;
            if (this.isIssueVisibleToViewer(issue, opts)) return true;
        }
        // Admin may preview freshly uploaded assets before attaching them to an issue.
        return opts.canManage && !foundAnywhere;
    },

    countUnread(viewerId: string, includeDrafts: boolean): number {
        const visible = this.listIssues({ includeDrafts });
        let unread = 0;
        for (const issue of visible) {
            if (issue.status !== 'published') continue;
            if (!issue.readBy?.[viewerId]) unread += 1;
        }
        return unread;
    },

    upsertIssue(rawInput: BriefingIssueUpsertInput, actorId: string): { issue: BriefingIssue; created: boolean } {
        const input = BriefingIssueUpsertInputSchema.parse(rawInput);
        const state = readState(true);
        const now = Date.now();
        const id = input.id ?? `brf_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const existingIdx = state.issues.findIndex((it) => it.id === id);
        const existing = existingIdx >= 0 ? state.issues[existingIdx] : null;
        if (!existing && state.issues.length >= BRIEFING_MAX_ISSUES) {
            throw new AccessError(400, 'briefing_limit_reached', `简报书架最多保存 ${BRIEFING_MAX_ISSUES} 期，请先清理旧刊`);
        }

        const resolvedStatus: BriefingIssueStatus = input.status ?? existing?.status ?? 'published';
        const resolvedAudience: BriefingAudience = input.audience ?? existing?.audience ?? 'all';
        const resolvedLinkedResourceIds = Array.from(
            new Set(input.linkedResourceIds ?? existing?.linkedResourceIds ?? []),
        ).slice(0, BRIEFING_MAX_LINKED_RESOURCES);
        const nextIssue: BriefingIssue = BriefingIssueSchema.parse({
            id,
            issueNumber: input.issueNumber,
            periodLabel: input.periodLabel,
            title: input.title,
            ...(input.subtitle !== undefined ? { subtitle: input.subtitle } : {}),
            ...(input.kicker !== undefined ? { kicker: input.kicker } : {}),
            ...(input.editionTag !== undefined ? { editionTag: input.editionTag } : {}),
            status: resolvedStatus,
            audience: resolvedAudience,
            linkedResourceIds: resolvedLinkedResourceIds,
            coverImageFile: input.coverImageFile ?? null,
            fullImageFile: input.fullImageFile ?? null,
            kpis: input.kpis ?? [],
            productionLine: input.productionLine ?? null,
            digitalStaff: input.digitalStaff ?? [],
            highlights: input.highlights ?? [],
            weeklyTopics: input.weeklyTopics ?? existing?.weeklyTopics ?? [],
            adoption: input.adoption ?? null,
            askPrompts: input.askPrompts ?? [],
            publishedAt: resolvedStatus === 'published'
                ? (input.publishedAt ?? existing?.publishedAt ?? now)
                : (input.publishedAt ?? existing?.publishedAt ?? null),
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            createdBy: existing?.createdBy ?? actorId,
            readBy: existing?.readBy ?? {},
        });

        validateReferencedAssetsExist(issueAssetFiles(nextIssue));
        const prevAssets = existing ? issueAssetFiles(existing) : new Set<string>();
        const nextIssues = [...state.issues];
        if (existingIdx >= 0) nextIssues[existingIdx] = nextIssue;
        else nextIssues.push(nextIssue);

        writeState(buildNextState(state, { issues: sortIssues(nextIssues) }));
        if (prevAssets.size > 0) gcUnreferencedAssets(prevAssets, nextIssues, state.backdrop);
        return { issue: nextIssue, created: !existing };
    },

    patchIssue(id: string, rawPatch: BriefingIssuePatchInput, _actorId: string): BriefingIssue {
        if (!BRIEFING_ISSUE_ID_RE.test(id)) {
            throw new AccessError(400, 'invalid_issue_id', '期号 ID 格式无效');
        }
        const patch = BriefingIssuePatchInputSchema.parse(rawPatch);
        const state = readState(true);
        const idx = state.issues.findIndex((it) => it.id === id);
        if (idx < 0) throw new AccessError(404, 'briefing_not_found', '找不到该期简报');
        const prev = state.issues[idx];
        const now = Date.now();
        const nextStatus = patch.status ?? prev.status;
        const merged: BriefingIssue = BriefingIssueSchema.parse({
            ...prev,
            ...(patch.issueNumber !== undefined ? { issueNumber: patch.issueNumber } : {}),
            ...(patch.periodLabel !== undefined ? { periodLabel: patch.periodLabel } : {}),
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.subtitle !== undefined ? { subtitle: patch.subtitle } : {}),
            ...(patch.kicker !== undefined ? { kicker: patch.kicker } : {}),
            ...(patch.editionTag !== undefined ? { editionTag: patch.editionTag } : {}),
            status: nextStatus,
            ...(patch.audience !== undefined ? { audience: patch.audience } : {}),
            ...(patch.linkedResourceIds !== undefined
                ? { linkedResourceIds: Array.from(new Set(patch.linkedResourceIds)).slice(0, BRIEFING_MAX_LINKED_RESOURCES) }
                : {}),
            ...(patch.coverImageFile !== undefined ? { coverImageFile: patch.coverImageFile } : {}),
            ...(patch.fullImageFile !== undefined ? { fullImageFile: patch.fullImageFile } : {}),
            ...(patch.kpis !== undefined ? { kpis: patch.kpis } : {}),
            ...(patch.productionLine !== undefined ? { productionLine: patch.productionLine } : {}),
            ...(patch.digitalStaff !== undefined ? { digitalStaff: patch.digitalStaff } : {}),
            ...(patch.highlights !== undefined ? { highlights: patch.highlights } : {}),
            ...(patch.weeklyTopics !== undefined ? { weeklyTopics: patch.weeklyTopics } : {}),
            ...(patch.adoption !== undefined ? { adoption: patch.adoption } : {}),
            ...(patch.askPrompts !== undefined ? { askPrompts: patch.askPrompts } : {}),
            publishedAt: nextStatus === 'published'
                ? (patch.publishedAt ?? prev.publishedAt ?? now)
                : (patch.publishedAt !== undefined ? patch.publishedAt : prev.publishedAt ?? null),
            updatedAt: now,
        });

        validateReferencedAssetsExist(issueAssetFiles(merged));
        const prevAssets = issueAssetFiles(prev);
        const nextIssues = [...state.issues];
        nextIssues[idx] = merged;
        writeState(buildNextState(state, { issues: sortIssues(nextIssues) }));
        gcUnreferencedAssets(prevAssets, nextIssues, state.backdrop);
        return merged;
    },

    deleteIssue(id: string): { deleted: boolean } {
        if (!BRIEFING_ISSUE_ID_RE.test(id)) {
            throw new AccessError(400, 'invalid_issue_id', '期号 ID 格式无效');
        }
        const state = readState(true);
        const idx = state.issues.findIndex((it) => it.id === id);
        if (idx < 0) throw new AccessError(404, 'briefing_not_found', '找不到该期简报');
        const removed = state.issues[idx];
        const remaining = state.issues.filter((_, i) => i !== idx);
        writeState(buildNextState(state, { issues: remaining }));
        gcUnreferencedAssets(issueAssetFiles(removed), remaining, state.backdrop);
        return { deleted: true };
    },

    markIssueRead(
        id: string,
        viewerId: string,
        viewer: boolean | { canManage: boolean; canViewAllBriefings: boolean },
    ): { readAt: number; openCount: number } {
        const opts = typeof viewer === 'boolean'
            ? { canManage: viewer, canViewAllBriefings: true }
            : viewer;
        if (!BRIEFING_ISSUE_ID_RE.test(id)) {
            throw new AccessError(400, 'invalid_issue_id', '期号 ID 格式无效');
        }
        const state = readState(true);
        const idx = state.issues.findIndex((it) => it.id === id);
        if (idx < 0) throw new AccessError(404, 'briefing_not_found', '找不到该期简报');
        const issue = state.issues[idx];
        if (!this.isIssueVisibleToViewer(issue, opts)) {
            throw new AccessError(404, 'briefing_not_found', '找不到该期简报');
        }
        const now = Date.now();
        const prev = issue.readBy?.[viewerId];
        const nextReceipt = {
            readAt: now,
            openCount: (prev?.openCount ?? 0) + 1,
        };
        const updated: BriefingIssue = {
            ...issue,
            readBy: {
                ...(issue.readBy ?? {}),
                [viewerId]: nextReceipt,
            },
        };
        const nextIssues = [...state.issues];
        nextIssues[idx] = updated;
        writeState(buildNextState(state, { issues: nextIssues }));
        return nextReceipt;
    },
};
