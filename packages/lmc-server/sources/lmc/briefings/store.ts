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

export const BRIEFING_ISSUE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,79}$/;
export const BRIEFING_MAX_ISSUES = 120;
export const BRIEFING_STATUSES = ['draft', 'published'] as const;
export type BriefingIssueStatus = (typeof BRIEFING_STATUSES)[number];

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
    coverImageFile: SafeAssetFileSchema.nullable().optional(),
    fullImageFile: SafeAssetFileSchema.nullable().optional(),
    kpis: z.array(BriefingKpiSchema).max(6).default([]),
    productionLine: BriefingProductionLineSchema.nullable().optional(),
    digitalStaff: z.array(BriefingDigitalStaffSchema).max(12).default([]),
    highlights: z.array(BriefingHighlightSchema).max(12).default([]),
    adoption: BriefingAdoptionSchema.nullable().optional(),
    askPrompts: z.array(z.string().trim().min(1).max(120)).max(6).default([]),
    publishedAt: z.number().int().nonnegative().nullable().optional(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    createdBy: z.string().trim().min(1).max(191),
    readBy: z.record(z.string().min(1).max(191), ReadReceiptSchema).default({}),
}).strict();

const BriefingStoreStateSchema = z.object({
    version: z.literal(1),
    issues: z.array(BriefingIssueSchema).max(BRIEFING_MAX_ISSUES),
}).strict();

export type BriefingKpi = z.infer<typeof BriefingKpiSchema>;
export type BriefingProductionLine = z.infer<typeof BriefingProductionLineSchema>;
export type BriefingDigitalStaff = z.infer<typeof BriefingDigitalStaffSchema>;
export type BriefingHighlight = z.infer<typeof BriefingHighlightSchema>;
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
    coverImageFile: SafeAssetFileSchema.nullable().optional(),
    fullImageFile: SafeAssetFileSchema.nullable().optional(),
    kpis: z.array(BriefingKpiSchema).max(6).optional(),
    productionLine: BriefingProductionLineSchema.nullable().optional(),
    digitalStaff: z.array(BriefingDigitalStaffSchema).max(12).optional(),
    highlights: z.array(BriefingHighlightSchema).max(12).optional(),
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
    coverImageFile?: string | null;
    coverImageUrl?: string | null;
    fullImageFile?: string | null;
    fullImageUrl?: string | null;
    kpis: BriefingKpi[];
    productionLine?: BriefingProductionLine | null;
    digitalStaff: ClientBriefingDigitalStaff[];
    highlights: BriefingHighlight[];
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
    const filePath = resolveBriefingStorePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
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

function gcUnreferencedAssets(candidates: Iterable<string>, remainingIssues: readonly BriefingIssue[]): void {
    const stillUsed = new Set<string>();
    for (const issue of remainingIssues) {
        for (const f of issueAssetFiles(issue)) stillUsed.add(f);
    }
    for (const f of candidates) {
        if (!stillUsed.has(f)) {
            unlinkBriefingAssetFile(f);
        }
    }
}

export function toClientBriefingIssue(
    issue: BriefingIssue,
    opts: { viewerId: string; canManage: boolean; memberNames?: Record<string, string> },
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

    isAssetAccessibleToViewer(filename: string, includeDrafts: boolean): boolean {
        const state = readState(false);
        let foundAnywhere = false;
        for (const issue of state.issues) {
            const assets = issueAssetFiles(issue);
            if (!assets.has(filename)) continue;
            foundAnywhere = true;
            if (includeDrafts || issue.status === 'published') return true;
        }
        // Admin may preview freshly uploaded assets before attaching them to an issue.
        return includeDrafts && !foundAnywhere;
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
        const nextIssue: BriefingIssue = BriefingIssueSchema.parse({
            id,
            issueNumber: input.issueNumber,
            periodLabel: input.periodLabel,
            title: input.title,
            ...(input.subtitle !== undefined ? { subtitle: input.subtitle } : {}),
            ...(input.kicker !== undefined ? { kicker: input.kicker } : {}),
            ...(input.editionTag !== undefined ? { editionTag: input.editionTag } : {}),
            status: resolvedStatus,
            coverImageFile: input.coverImageFile ?? null,
            fullImageFile: input.fullImageFile ?? null,
            kpis: input.kpis ?? [],
            productionLine: input.productionLine ?? null,
            digitalStaff: input.digitalStaff ?? [],
            highlights: input.highlights ?? [],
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

        writeState({ version: 1, issues: sortIssues(nextIssues) });
        if (prevAssets.size > 0) gcUnreferencedAssets(prevAssets, nextIssues);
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
            ...(patch.coverImageFile !== undefined ? { coverImageFile: patch.coverImageFile } : {}),
            ...(patch.fullImageFile !== undefined ? { fullImageFile: patch.fullImageFile } : {}),
            ...(patch.kpis !== undefined ? { kpis: patch.kpis } : {}),
            ...(patch.productionLine !== undefined ? { productionLine: patch.productionLine } : {}),
            ...(patch.digitalStaff !== undefined ? { digitalStaff: patch.digitalStaff } : {}),
            ...(patch.highlights !== undefined ? { highlights: patch.highlights } : {}),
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
        writeState({ version: 1, issues: sortIssues(nextIssues) });
        gcUnreferencedAssets(prevAssets, nextIssues);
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
        writeState({ version: 1, issues: remaining });
        gcUnreferencedAssets(issueAssetFiles(removed), remaining);
        return { deleted: true };
    },

    markIssueRead(id: string, viewerId: string, allowDraft: boolean): { readAt: number; openCount: number } {
        if (!BRIEFING_ISSUE_ID_RE.test(id)) {
            throw new AccessError(400, 'invalid_issue_id', '期号 ID 格式无效');
        }
        const state = readState(true);
        const idx = state.issues.findIndex((it) => it.id === id);
        if (idx < 0) throw new AccessError(404, 'briefing_not_found', '找不到该期简报');
        const issue = state.issues[idx];
        if (issue.status !== 'published' && !allowDraft) {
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
        writeState({ version: 1, issues: nextIssues });
        return nextReceipt;
    },
};
