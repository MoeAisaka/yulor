import { dispatchEngines, executionDigest } from './leadPolicy';
import { retainKnowledgeAfterEdit, subscriptionSchema, type Subscription } from './knowledge';
import { applyRoomCommand, MAX_ROOMS, roomsSchema, type Room } from '../collabRoom/protocol';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AccessError, type AccountRole } from '../access/policy';
import type { BotTriggerProvider } from '../botTriggerRoutes';
import { SAFE_BRIEFING_ASSET_NAME_RE } from '../briefings/assets';
import {
    DEFAULT_MARKETPLACE_AUDIENCE,
    matchesMarketplaceAudience,
    normalizeMarketplaceAudience,
} from '../marketplace/store';
import type { AccountAudienceContext } from '../marketplace/types';
import { isValidSpecialistTimeZone, parseSpecialistCron } from './cron';
import { dispatchSpeaker, groupReplyTargetSchema, isGroupPublicSpecialist } from './groupAccess';
import {
    DEFAULT_SPECIALIST_WEBHOOK_TEMPLATE,
    MAX_ACTIVE_RUNS_PER_SPECIALIST,
    MAX_ALLOWED_ITEMS_PER_SPECIALIST,
    MAX_APPROVAL_HISTORY,
    MAX_APPROVERS_PER_SPECIALIST,
    MAX_DELIVERABLES_PER_RUN,
    MAX_SPECIALIST_RUNS,
    MAX_SPECIALISTS,
    SPECIALIST_AGENTS,
    SPECIALIST_BUSINESS_LINES,
    SPECIALIST_EFFORTS,
    SPECIALIST_ICONS,
    SPECIALIST_ID_RE,
    SPECIALIST_ITEM_ID_RE,
    SPECIALIST_MEMORY_SCOPES,
    SPECIALIST_PERMISSION_MODES,
    SPECIALIST_PUBLISH_REVIEW_STATUSES,
    SPECIALIST_RUN_ID_RE,
    SPECIALIST_SLUG_RE,
    SAFE_ACCOUNT_ID_RE,
    deriveSpecialistAccessScope,
    isSafeDeliverableUrl,
    type DigitalSpecialist,
    type LiveReadingRoomSpecialist,
    type SpecialistAccessScope,
    type SpecialistAgent,
    type SpecialistApprovalRecord,
    type SpecialistBusinessLine,
    type SpecialistCreateInputSchema,
    type SpecialistDeliverable,
    type SpecialistEffort,
    type SpecialistExternalRunInputSchema,
    type SpecialistIcon,
    type SpecialistMemoryScope,
    type SpecialistPermissionMode,
    type SpecialistPublishReviewRecord,
    type SpecialistPublishReviewStatus,
    type SpecialistRun,
    type SpecialistRunStatus,
    type SpecialistStats,
    type SpecialistCheckpoint,
    CheckpointSchema, EffectKeySchema,
    type SpecialistTriggerKind,
    type SpecialistUpdateInputSchema,
} from './types';
import type { z } from 'zod';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
export const STALE_QUEUED_RUN_MS = 5 * 60 * 1000;
export const STALE_OFFLINE_SESSION_RUN_MS = 5 * 60_000;
export const STALE_RUNNING_RUN_MS = 2 * 60 * 60 * 1000;
export const STALE_APPROVAL_RUN_MS = 72 * 60 * 60 * 1000;
// Keep a short, bounded handoff window for receipts, card refreshes and cleanup.
const TERMINAL_GRACE_MS = 5 * 60_000;
const TERMINAL_GRACE_LIMIT = 60;
export const MAX_RETAINED_RUNS = Math.max(MAX_SPECIALIST_RUNS,
    MAX_SPECIALISTS * MAX_ACTIVE_RUNS_PER_SPECIALIST + TERMINAL_GRACE_LIMIT);
const ACTIVE_STATUSES = new Set<SpecialistRunStatus>(['queued', 'running', 'needs_approval']);
const TERMINAL_STATUSES = new Set<SpecialistRunStatus>(['completed', 'failed', 'cancelled']);
const VALID_ICONS = new Set<string>(SPECIALIST_ICONS);
const VALID_AGENTS = new Set<string>(SPECIALIST_AGENTS);
const VALID_EFFORTS = new Set<string>(SPECIALIST_EFFORTS);
const VALID_PERMISSIONS = new Set<string>(SPECIALIST_PERMISSION_MODES);
const VALID_BUSINESS_LINES = new Set<string>(SPECIALIST_BUSINESS_LINES);
const VALID_MEMORY_SCOPES = new Set<string>(SPECIALIST_MEMORY_SCOPES);
const VALID_PUBLISH_REVIEW_STATUSES = new Set<string>(SPECIALIST_PUBLISH_REVIEW_STATUSES);

function normalizeBusinessLine(raw: unknown): SpecialistBusinessLine {
    return typeof raw === 'string' && VALID_BUSINESS_LINES.has(raw) ? (raw as SpecialistBusinessLine) : 'general';
}

function defaultMemoryScopeForAudience(audience: DigitalSpecialist['audience']): SpecialistMemoryScope {
    if (audience.mode !== 'targeted') return 'public_shared_only';
    return audience.deptIds.length > 0 ? 'department_readonly' : 'personal_only';
}

function normalizeMemoryScope(raw: unknown, audience: DigitalSpecialist['audience']): SpecialistMemoryScope {
    return typeof raw === 'string' && VALID_MEMORY_SCOPES.has(raw)
        ? (raw as SpecialistMemoryScope)
        : defaultMemoryScopeForAudience(audience);
}

function sanitizePublishReview(raw: unknown): SpecialistPublishReviewRecord | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const status = typeof obj.status === 'string' && VALID_PUBLISH_REVIEW_STATUSES.has(obj.status)
        ? (obj.status as SpecialistPublishReviewStatus)
        : 'none';
    if (status === 'none') return null;
    return {
        status,
        requestedAt: typeof obj.requestedAt === 'number' && Number.isFinite(obj.requestedAt) ? Math.floor(obj.requestedAt) : null,
        requestedByAccountId: typeof obj.requestedByAccountId === 'string' && SAFE_ACCOUNT_ID_RE.test(obj.requestedByAccountId.trim())
            ? obj.requestedByAccountId.trim()
            : null,
        reviewedAt: typeof obj.reviewedAt === 'number' && Number.isFinite(obj.reviewedAt) ? Math.floor(obj.reviewedAt) : null,
        reviewedByAccountId: typeof obj.reviewedByAccountId === 'string' && SAFE_ACCOUNT_ID_RE.test(obj.reviewedByAccountId.trim())
            ? obj.reviewedByAccountId.trim()
            : null,
        reviewedByName: typeof obj.reviewedByName === 'string' && obj.reviewedByName.trim()
            ? scrubSpecialistText(obj.reviewedByName, 80, false)
            : null,
        note: typeof obj.note === 'string' && obj.note.trim()
            ? scrubSpecialistText(obj.note, 400, true)
            : null,
    };
}

interface StoredSpecialistsFile {
    knowledge: Subscription[];
    rooms: Room[];
    version: 1;
    updatedAt: number;
    /** Monotonic counter for assigning sequential specialist badge numbers (1 -> NO.0001, ...). */
    nextBadgeNumber?: number;
    specialists: DigitalSpecialist[];
    runs: SpecialistRun[];
    /** Dedicated idempotency registry for external runs (`${specialistId}:${externalKey}` -> runId) surviving run list rotation. */
    lastEvictedCreation?: number;
    externalRunKeys?: Record<string, string>;
}

const MAX_EXTERNAL_RUN_KEYS = 2000;
const MAX_BADGE_NUMBER = 999_999;

function normalizeBadgeNumber(raw: unknown): number | null {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) return null;
    return raw >= 1 && raw <= MAX_BADGE_NUMBER ? raw : null;
}

function normalizeNextBadgeNumber(raw: unknown): number | null {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) return null;
    return raw >= 1 && raw <= MAX_BADGE_NUMBER + 1 ? raw : null;
}

/**
 * Ensures every specialist has a unique positive sequential `badgeNumber`, preserving
 * already-stored numbers and backfilling legacy records deterministically in
 * `(createdAt asc, originalIndex asc)` order without recycling numbers below
 * `storedNextBadgeNumber`. Returns the next monotonic badge number (up to `MAX_BADGE_NUMBER + 1`).
 */
function assignSequentialBadgeNumbers(
    specialists: DigitalSpecialist[],
    storedNextBadgeNumber?: unknown,
): number {
    const used = new Set<number>();
    let maxAssigned = 0;
    const missing: Array<{ spec: DigitalSpecialist; originalIndex: number }> = [];

    specialists.forEach((spec, originalIndex) => {
        const num = normalizeBadgeNumber(spec.badgeNumber);
        if (num !== null && !used.has(num)) {
            spec.badgeNumber = num;
            used.add(num);
            if (num > maxAssigned) maxAssigned = num;
        } else {
            spec.badgeNumber = 0;
            missing.push({ spec, originalIndex });
        }
    });

    const storedNext = normalizeNextBadgeNumber(storedNextBadgeNumber) ?? 1;
    let nextCandidate = Math.max(storedNext, maxAssigned + 1);

    if (missing.length > 0) {
        missing.sort((a, b) => a.spec.createdAt - b.spec.createdAt || a.originalIndex - b.originalIndex);
        for (const item of missing) {
            while (used.has(nextCandidate)) nextCandidate += 1;
            if (nextCandidate > MAX_BADGE_NUMBER) {
                throw new Error('Specialist badge number space exhausted');
            }
            item.spec.badgeNumber = nextCandidate;
            used.add(nextCandidate);
            if (nextCandidate > maxAssigned) maxAssigned = nextCandidate;
            nextCandidate += 1;
        }
    }

    return Math.min(MAX_BADGE_NUMBER + 1, Math.max(storedNext, nextCandidate, maxAssigned + 1));
}

export function resolveSpecialistAudience(
    accessScope: SpecialistAccessScope | undefined,
    audience: DigitalSpecialist['audience'] | undefined,
    fallback: DigitalSpecialist['audience'] = DEFAULT_MARKETPLACE_AUDIENCE,
) {
    const base = audience !== undefined ? normalizeMarketplaceAudience(audience) : normalizeMarketplaceAudience(fallback);
    if (accessScope === 'public') {
        return normalizeMarketplaceAudience({
            mode: 'all',
            deptIds: [],
            accountIds: [],
            excludeAccountIds: base.excludeAccountIds,
        });
    }
    if (accessScope === 'exclusive') {
        return normalizeMarketplaceAudience({
            mode: 'targeted',
            deptIds: base.deptIds,
            accountIds: base.accountIds,
            excludeAccountIds: base.excludeAccountIds,
        });
    }
    return base;
}

function storeFilePath(): string {
    if (process.env.LMC_SPECIALISTS_PATH) return process.env.LMC_SPECIALISTS_PATH;
    const dataDir = process.env.DATA_DIR || process.env.LMC_DATA_DIR || './data';
    return join(dataDir, 'lmc-specialists.json');
}

function emptyFile(): StoredSpecialistsFile {
    return {
        version: 1,
        updatedAt: 0,
        knowledge: [],
        rooms: [],
        nextBadgeNumber: 1,
        specialists: [],
        runs: [],
        externalRunKeys: {},
    };
}

export function scrubSpecialistText(raw: unknown, maxChars: number, allowNewlines = false): string {
    if (typeof raw !== 'string') return '';
    let cleaned = raw
        .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, '');
    if (allowNewlines) {
        cleaned = cleaned.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').trim();
    } else {
        cleaned = cleaned.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    }
    const chars = Array.from(cleaned);
    return chars.length <= maxChars ? cleaned : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

// Keep diagnostic text and project paths. Redact the value, not everything
// after a word like "token" in a review or a compiler message.
function redactCredentials(text: string): string {
    return text
        // Remove the whole field before flattening lines. Schemes and cookie lists contain spaces.
        .replace(/((?:authorization|(?:set-)?cookie)["']?)[ \t]*[:=：][^\r\n]*/gi, '$1 [已脱敏]')
        .replace(/\b(?:sk-|ghp_)[\w-]{6,}|\bBearer\s+[\w.~+/=-]+/gi, '[已脱敏]')
        .replace(/((?:password|secret|token|api[_ -]?key|密码|密钥|令牌)["']?\s*[:=：]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;，；]+)/gi, '$1[已脱敏]');
}

export function safeProgress(raw: unknown, limit = 240): string {
    const text = scrubSpecialistText(redactCredentials(scrubSpecialistText(raw, 2000, true)), 2000);
    if (/^(?:\{|\[\s*[\{"]|Traceback )|\x60{3}|\[(?:debug|trace|info)\]|\b(?:stdout|stderr|stack trace)\s*:/i.test(text)) return '[已省略内部日志]';
    return text
        .replace(/(?:https?:\/\/|[a-z]:[\\/]|\/(?:Users|Volumes|home|tmp|var|private|root)\/)\S+/gi, '[链接或路径]')
        .replace(/[\w.+-]+@[\w.-]+|\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[已脱敏]')
        .slice(0, limit);
}

function cleanCheckpoint(input: unknown, at: number): SpecialistCheckpoint | null {
    const parsed = CheckpointSchema.safeParse(input);
    if (!parsed.success || !Number.isSafeInteger(at) || at < 0) return null;
    const { id, stage, summary, artifactRefs } = parsed.data;
    const checkpoint: SpecialistCheckpoint = { id, stage: safeProgress(stage, 60), summary: safeProgress(summary), at };
    if (artifactRefs?.length) checkpoint.artifactRefs = [...new Set(artifactRefs)];
    return checkpoint.stage && checkpoint.summary ? checkpoint : null;
}

function restoreCheckpoints(raw: unknown[]): SpecialistCheckpoint[] {
    const items = new Map<string, SpecialistCheckpoint>();
    for (const value of raw.slice(-6)) {
        if (!value || typeof value !== 'object' || !('at' in value) || typeof value.at !== 'number') continue;
        const { at, ...data } = value;
        const cp = cleanCheckpoint(data, at);
        if (cp) items.set(cp.id, cp);
    }
    return [...items.values()];
}

function trail(items: unknown[]): string[] {
    const newest = items.map(item => safeProgress(item)).filter(Boolean).reverse();
    return [...new Set(newest)].slice(0, 8).reverse();
}

function hasSalvageableProgress(run: SpecialistRun): boolean {
    const progress = [...(run.progressTrail ?? []), run.progressNoteTransient ? null : run.progressNote].some(note =>
        note && !/^(正在创建专员|正在向执行宿主机|专员已接单|宿主机暂不可达|等待负责人审批|负责人 .*已批准|续跑指令结果未确认|.* 暂不可用，转至 |\[已省略内部日志\])/.test(note));
    return Boolean(run.checkpoints?.length || run.effectKeys?.length || run.deliverables.length || progress);
}

function clearTransientProgress(run: SpecialistRun) {
    if (!run.progressNoteTransient) return;
    run.progressNote = run.progressTrail?.at(-1) ?? null;
    delete run.progressNoteTransient;
}

function recordProgress(run: SpecialistRun, note: string, transient = false) {
    if (transient && run.progressNote?.startsWith(UNCONFIRMED_CONTINUATION)) return;
    run.progressNote = safeProgress(note, 500);
    if (transient) {
        run.progressNoteTransient = true;
        return;
    }
    delete run.progressNoteTransient;
    run.progressTrail = trail([...(run.progressTrail ?? []), run.progressNote]);
}

const UNCONFIRMED_CONTINUATION = '续跑指令结果未确认，请先打开专员会话核验是否已执行，切勿盲目重跑';

function salvage(run: SpecialistRun) {
    clearTransientProgress(run);
    // This warning belongs in the failure receipt, never in the list of completed steps.
    if (run.progressNote?.startsWith(UNCONFIRMED_CONTINUATION)) {
        run.error = [run.progressNote, run.error].filter(Boolean).join('。');
    }
    if (!run.summary && !hasSalvageableProgress(run)) {
        run.error = safeProgress(run.error, 500) || '执行中断';
        delete run.retryAt;
        delete run.partialResult;
        return;
    }
    if (!run.progressTrail?.length && run.progressNote && !run.progressNote.startsWith(UNCONFIRMED_CONTINUATION)) recordProgress(run, run.progressNote);
    if (run.summary && !run.partialResult) recordProgress(run, run.summary);
    const notes = run.progressTrail?.slice(-3) ?? [];
    const files = run.deliverables.filter(d => d.kind === 'file').slice(0, 4).map(d => safeProgress(d.label, 40));
    const output = [...notes, ...files].join('；') || '暂无已确认的进展或产出';
    run.error = safeProgress(run.error, 500) || '执行中断';
    run.summary = ['已完成进展与产出：' + output, '中断原因：' + run.error,
        '续跑建议：核对已有成果，从中断处继续，避免重复执行。原运行单号：' + run.id].join('\n');
    run.partialResult = true;
    delete run.retryAt;
}

function dedupIds(raw: unknown, re: RegExp, max: number): string[] {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
        if (typeof entry !== 'string') continue;
        const trimmed = entry.trim();
        if (!trimmed || !re.test(trimmed) || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
        if (out.length >= max) break;
    }
    return out;
}

function sanitizeDeliverables(raw: unknown): SpecialistDeliverable[] {
    if (!Array.isArray(raw)) return [];
    const out: SpecialistDeliverable[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const obj = entry as Record<string, unknown>;
        const label = scrubSpecialistText(obj.label, 80, false);
        const url = typeof obj.url === 'string' ? obj.url.trim() : '';
        if (!label || !isSafeDeliverableUrl(url) || seen.has(url)) continue;
        seen.add(url);
        const kind = obj.kind === 'resource_hub' || obj.kind === 'file' || obj.kind === 'link' ? obj.kind : 'link';
        const resourceId = typeof obj.resourceId === 'string' && obj.resourceId.trim()
            ? scrubSpecialistText(obj.resourceId, 80, false)
            : undefined;
        out.push({ label, url, kind, ...(resourceId ? { resourceId } : {}) });
        if (out.length >= MAX_DELIVERABLES_PER_RUN) break;
    }
    return out;
}

function mergeDeliverables(
    existing: readonly SpecialistDeliverable[],
    incoming: readonly SpecialistDeliverable[] | undefined,
): SpecialistDeliverable[] {
    if (!incoming || incoming.length === 0) return existing.map((d) => ({ ...d }));
    const byUrl = new Map<string, SpecialistDeliverable>();
    for (const d of existing) byUrl.set(d.url, { ...d });
    for (const d of sanitizeDeliverables(incoming)) {
        byUrl.set(d.url, d);
    }
    return [...byUrl.values()].slice(0, MAX_DELIVERABLES_PER_RUN);
}

function cloneSpecialist(s: DigitalSpecialist): DigitalSpecialist {
    return {
        ...s,
        boundContextSessionIds: [...(s.boundContextSessionIds ?? [])],
        ...(s.publishReview ? { publishReview: { ...s.publishReview } } : {}),
        approverAccountIds: [...s.approverAccountIds],
        audience: {
            mode: s.audience.mode,
            deptIds: [...s.audience.deptIds],
            accountIds: [...s.audience.accountIds],
            excludeAccountIds: [...s.audience.excludeAccountIds],
        },
        execution: {
            ...s.execution,
            ...(s.execution.allowedEngines ? { allowedEngines: [...s.execution.allowedEngines] } : {}),
            allowedMarketplaceItemIds: [...s.execution.allowedMarketplaceItemIds],
        },
        triggers: {
            manualEnabled: s.triggers.manualEnabled,
            schedule: s.triggers.schedule ? { ...s.triggers.schedule } : null,
            webhook: s.triggers.webhook ? { ...s.triggers.webhook } : null,
            ...(s.triggers.externalScheduleLabel ? { externalScheduleLabel: s.triggers.externalScheduleLabel } : {}),
        },
        delivery: { ...s.delivery },
    };
}

function cloneRun(r: SpecialistRun): SpecialistRun {
    return {
        ...r,
        ...(r.checkpoints ? { checkpoints: r.checkpoints.map(cp => ({ ...cp, ...(cp.artifactRefs ? { artifactRefs: [...cp.artifactRefs] } : {}) })) } : {}),
        ...(r.effectKeys ? { effectKeys: [...r.effectKeys] } : {}),
        ...(r.progressTrail ? { progressTrail: [...r.progressTrail] } : {}),
        ...(r.dingtalkGroupReplyTarget ? { dingtalkGroupReplyTarget: { ...r.dingtalkGroupReplyTarget } } : {}),
        ...(r.executionSnapshot
            ? {
                executionSnapshot: {
                    ...r.executionSnapshot,
                    allowedMarketplaceItemIds: [...r.executionSnapshot.allowedMarketplaceItemIds],
                },
            }
            : {}),
        deliverables: r.deliverables.map((d) => ({ ...d })),
        pendingApproval: r.pendingApproval ? { ...r.pendingApproval } : null,
        approvalHistory: r.approvalHistory.map((a) => ({ ...a })),
    };
}

function sanitizeApproval(raw: unknown): SpecialistApprovalRecord | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
    const reason = scrubSpecialistText(obj.reason, 400, true);
    const proposedAction = scrubSpecialistText(obj.proposedAction, 800, true);
    if (!reason || !proposedAction) return null;
    const decision = obj.decision === 'approved' || obj.decision === 'rejected' ? obj.decision : null;
    return {
        id: obj.id.trim().slice(0, 64),
        reason,
        proposedAction,
        requestedAt: typeof obj.requestedAt === 'number' && Number.isFinite(obj.requestedAt) ? Math.floor(obj.requestedAt) : Date.now(),
        resolvedAt: typeof obj.resolvedAt === 'number' && Number.isFinite(obj.resolvedAt) ? Math.floor(obj.resolvedAt) : null,
        resolvedByAccountId: typeof obj.resolvedByAccountId === 'string' && obj.resolvedByAccountId.trim() ? obj.resolvedByAccountId.trim().slice(0, 191) : null,
        resolvedByName: typeof obj.resolvedByName === 'string' && obj.resolvedByName.trim() ? scrubSpecialistText(obj.resolvedByName, 80, false) : null,
        decision,
        note: typeof obj.note === 'string' && obj.note.trim() ? scrubSpecialistText(obj.note, 600, true) : null,
    };
}

function sanitizeStoredSpecialist(raw: unknown): DigitalSpecialist | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id !== 'string' || !SPECIALIST_ID_RE.test(obj.id)) return null;
    const name = scrubSpecialistText(obj.name, 48, false);
    const role = scrubSpecialistText(obj.role, 48, false);
    const duty = scrubSpecialistText(obj.duty, 120, false);
    if (!name || !role || !duty) return null;
    const slug = typeof obj.slug === 'string' && SPECIALIST_SLUG_RE.test(obj.slug) ? obj.slug : obj.id;
    const icon = typeof obj.icon === 'string' && VALID_ICONS.has(obj.icon) ? (obj.icon as SpecialistIcon) : 'sparkles';
    const posterFile = typeof obj.posterFile === 'string' && SAFE_BRIEFING_ASSET_NAME_RE.test(obj.posterFile.trim())
        ? obj.posterFile.trim() : null;
    const avatarFile = typeof obj.avatarFile === 'string' && SAFE_BRIEFING_ASSET_NAME_RE.test(obj.avatarFile.trim())
        ? obj.avatarFile.trim()
        : null;
    const ownerAccountId = typeof obj.ownerAccountId === 'string' && SAFE_ACCOUNT_ID_RE.test(obj.ownerAccountId)
        ? obj.ownerAccountId
        : '';
    if (!ownerAccountId) return null;
    const execObj = (obj.execution && typeof obj.execution === 'object' && !Array.isArray(obj.execution)
        ? obj.execution
        : null) as Record<string, unknown> | null;
    if (!execObj || typeof execObj.machineId !== 'string' || !execObj.machineId.trim() || typeof execObj.directory !== 'string' || !execObj.directory.trim()) {
        return null;
    }
    const agent = typeof execObj.agent === 'string' && VALID_AGENTS.has(execObj.agent)
        ? (execObj.agent as SpecialistAgent)
        : 'agy';
    const effort = typeof execObj.effort === 'string' && VALID_EFFORTS.has(execObj.effort)
        ? (execObj.effort as SpecialistEffort)
        : undefined;
    const permissionMode = typeof execObj.permissionMode === 'string' && VALID_PERMISSIONS.has(execObj.permissionMode)
        ? (execObj.permissionMode as SpecialistPermissionMode)
        : execObj.permissionMode === undefined ? 'yolo' : 'default';

    const trigObj = (obj.triggers && typeof obj.triggers === 'object' && !Array.isArray(obj.triggers)
        ? obj.triggers
        : {}) as Record<string, unknown>;
    const rawSched = trigObj.schedule && typeof trigObj.schedule === 'object' && !Array.isArray(trigObj.schedule)
        ? (trigObj.schedule as Record<string, unknown>)
        : null;
    const schedule = rawSched && typeof rawSched.cronExpression === 'string' && rawSched.cronExpression.trim()
        ? {
            enabled: rawSched.enabled === true,
            cronExpression: rawSched.cronExpression.trim().slice(0, 120),
            timezone: typeof rawSched.timezone === 'string' && rawSched.timezone.trim() ? rawSched.timezone.trim().slice(0, 64) : 'Asia/Shanghai',
            prompt: scrubSpecialistText(rawSched.prompt, 4000, true),
            lastRunSlot: typeof rawSched.lastRunSlot === 'string' && rawSched.lastRunSlot.trim() ? rawSched.lastRunSlot.trim().slice(0, 120) : null,
            lastRunAt: typeof rawSched.lastRunAt === 'number' && Number.isFinite(rawSched.lastRunAt) ? Math.floor(rawSched.lastRunAt) : null,
            scheduleUpdatedAt: typeof rawSched.scheduleUpdatedAt === 'number' && Number.isFinite(rawSched.scheduleUpdatedAt)
                ? Math.floor(rawSched.scheduleUpdatedAt)
                : null,
        }
        : null;

    const rawHook = trigObj.webhook && typeof trigObj.webhook === 'object' && !Array.isArray(trigObj.webhook)
        ? (trigObj.webhook as Record<string, unknown>)
        : null;
    const provider: BotTriggerProvider = rawHook?.provider === 'dingtalk' || rawHook?.provider === 'yunxiao' || rawHook?.provider === 'github' || rawHook?.provider === 'generic'
        ? rawHook.provider
        : 'generic';
    const webhook = rawHook && typeof rawHook.secret === 'string' && rawHook.secret.trim().length >= 8
        ? {
            enabled: rawHook.enabled === true,
            provider,
            secret: rawHook.secret.trim().slice(0, 128),
            promptTemplate: scrubSpecialistText(rawHook.promptTemplate, 4000, true) || DEFAULT_SPECIALIST_WEBHOOK_TEMPLATE,
            lastTriggeredAt: typeof rawHook.lastTriggeredAt === 'number' && Number.isFinite(rawHook.lastTriggeredAt) ? Math.floor(rawHook.lastTriggeredAt) : null,
            triggerCount: typeof rawHook.triggerCount === 'number' && Number.isFinite(rawHook.triggerCount) && rawHook.triggerCount >= 0 ? Math.floor(rawHook.triggerCount) : 0,
        }
        : null;

    const deliveryObj = (obj.delivery && typeof obj.delivery === 'object' && !Array.isArray(obj.delivery)
        ? obj.delivery
        : {}) as Record<string, unknown>;

    const badgeNumber = normalizeBadgeNumber(obj.badgeNumber) ?? 0;
    const audience = normalizeMarketplaceAudience(obj.audience);
    const businessLine = normalizeBusinessLine(obj.businessLine);
    const samplePrompt = scrubSpecialistText(obj.samplePrompt, 160, false);
    const memoryScope = normalizeMemoryScope(obj.memoryScope, audience);
    const publishReview = sanitizePublishReview(obj.publishReview);
    return {
        id: obj.id,
        badgeNumber,
        slug,
        name,
        role,
        duty,
        description: scrubSpecialistText(obj.description, 800, true),
        businessLine,
        ...(samplePrompt ? { samplePrompt } : {}),
        memoryScope,
        ...(typeof obj.memoryGeneration === 'string' && /^[a-f0-9-]{36}$/.test(obj.memoryGeneration)
            ? { memoryGeneration: obj.memoryGeneration } : {}),
        boundContextSessionIds: dedupIds(obj.boundContextSessionIds, SAFE_ACCOUNT_ID_RE, 5),
        ...(publishReview ? { publishReview } : {}),
        icon,
        ...(avatarFile ? { avatarFile } : {}),
        ...(posterFile ? { posterFile } : {}),
        enabled: obj.enabled !== false,
        isHrSpecialist: obj.isHrSpecialist === true,
        ...(typeof obj.accentColor === 'string' && /^#[a-fA-F0-9]{6}$/.test(obj.accentColor) ? { accentColor: obj.accentColor } : {}),
        ownerAccountId,
        ...(typeof obj.serviceAccountId === 'string' && SAFE_ACCOUNT_ID_RE.test(obj.serviceAccountId.trim())
            ? { serviceAccountId: obj.serviceAccountId.trim() }
            : {}),
        approverAccountIds: dedupIds(obj.approverAccountIds, SAFE_ACCOUNT_ID_RE, MAX_APPROVERS_PER_SPECIALIST),
        audience,
        execution: {
            machineId: execObj.machineId.trim().slice(0, 191),
            directory: execObj.directory.trim().slice(0, 500),
            agent,
            ...(Array.isArray(execObj.allowedEngines) ? { allowedEngines: [...new Set(execObj.allowedEngines.filter((a): a is SpecialistAgent => SPECIALIST_AGENTS.includes(a)))] } : {}),
            ...(typeof execObj.model === 'string' && execObj.model.trim() ? { model: execObj.model.trim().slice(0, 120) } : {}),
            ...(effort ? { effort } : {}),
            useWorktree: execObj.useWorktree === true,
            allowChildWorkers: execObj.allowChildWorkers === true,
            permissionMode,
            allowedMarketplaceItemIds: dedupIds(execObj.allowedMarketplaceItemIds, SPECIALIST_ITEM_ID_RE, MAX_ALLOWED_ITEMS_PER_SPECIALIST),
            systemInstructions: scrubSpecialistText(execObj.systemInstructions, 3000, true),
        },
        triggers: {
            manualEnabled: trigObj.manualEnabled !== false,
            schedule,
            webhook,
            ...(typeof trigObj.externalScheduleLabel === 'string' && scrubSpecialistText(trigObj.externalScheduleLabel, 48, false)
                ? { externalScheduleLabel: scrubSpecialistText(trigObj.externalScheduleLabel, 48, false) }
                : {}),
        },
        delivery: {
            showInReadingRoom: deliveryObj.showInReadingRoom !== false,
            notifyOwnerOnComplete: deliveryObj.notifyOwnerOnComplete === true,
        },
        createdAt: typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? Math.floor(obj.createdAt) : Date.now(),
        updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? Math.floor(obj.updatedAt) : Date.now(),
        createdBy: typeof obj.createdBy === 'string' && obj.createdBy.trim() ? obj.createdBy.trim().slice(0, 191) : ownerAccountId,
    };
}

function sanitizeStoredRun(raw: unknown, specialists: DigitalSpecialist[]): SpecialistRun | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id !== 'string' || !SPECIALIST_RUN_ID_RE.test(obj.id)) return null;
    if (typeof obj.specialistId !== 'string' || !SPECIALIST_ID_RE.test(obj.specialistId)) return null;
    const status = typeof obj.status === 'string'
        && (ACTIVE_STATUSES.has(obj.status as SpecialistRunStatus) || TERMINAL_STATUSES.has(obj.status as SpecialistRunStatus))
        ? (obj.status as SpecialistRunStatus)
        : null;
    if (!status) return null;
    const target = groupReplyTargetSchema.optional().safeParse(obj.dingtalkGroupReplyTarget);
    // Never reinterpret a malformed group binding as an ordinary public run.
    if (!target.success || (target.data && obj.triggerKind !== 'manual')) return null;
    const triggerKind = obj.triggerKind === 'manual' || obj.triggerKind === 'schedule' || obj.triggerKind === 'webhook'
        ? obj.triggerKind
        : 'manual';
    const icon = typeof obj.specialistIcon === 'string' && VALID_ICONS.has(obj.specialistIcon)
        ? (obj.specialistIcon as SpecialistIcon)
        : 'sparkles';
    const approvalHistory = Array.isArray(obj.approvalHistory)
        ? obj.approvalHistory.map(sanitizeApproval).filter((a): a is SpecialistApprovalRecord => Boolean(a)).slice(0, MAX_APPROVAL_HISTORY)
        : [];
    const rawSnap = obj.executionSnapshot && typeof obj.executionSnapshot === 'object' && !Array.isArray(obj.executionSnapshot)
        ? (obj.executionSnapshot as Record<string, unknown>)
        : null;
    const executionSnapshot = rawSnap && typeof rawSnap.machineId === 'string' && rawSnap.machineId.trim()
        ? {
            ...(!target.data && rawSnap.inheritMember === true ? { inheritMember: true as const } : {}),
            ...(rawSnap.groupPublicAtDispatch === true ? { groupPublicAtDispatch: true as const } : {}),
            ...(typeof rawSnap.requestedAgent === 'string' && VALID_AGENTS.has(rawSnap.requestedAgent)
                ? { requestedAgent: rawSnap.requestedAgent as SpecialistAgent } : {}),
            ...(typeof rawSnap.dispatchedAgent === 'string' && VALID_AGENTS.has(rawSnap.dispatchedAgent)
                ? { dispatchedAgent: rawSnap.dispatchedAgent as SpecialistAgent } : {}),
            machineId: rawSnap.machineId.trim().slice(0, 191),
            ...((obj.triggeredByAccountId === null || (typeof obj.triggeredByAccountId === 'string' && SAFE_ACCOUNT_ID_RE.test(obj.triggeredByAccountId)))
                && typeof rawSnap.memoryOwnerId === 'string' && SAFE_ACCOUNT_ID_RE.test(rawSnap.memoryOwnerId)
                && typeof rawSnap.memoryScope === 'string' && VALID_MEMORY_SCOPES.has(rawSnap.memoryScope)
                ? { memoryOwnerId: rawSnap.memoryOwnerId, memoryScope: rawSnap.memoryScope as SpecialistMemoryScope } : {}),
            ...(rawSnap.hrAtDispatch === true && obj.triggerKind === 'manual'
                && typeof obj.triggeredByAccountId === 'string' && SAFE_ACCOUNT_ID_RE.test(obj.triggeredByAccountId)
                ? { hrAtDispatch: true as const } : {}),
            ...(typeof rawSnap.executionDigest === 'string' && /^[a-f0-9]{64}$/.test(rawSnap.executionDigest)
                ? { executionDigest: rawSnap.executionDigest } : {}),
            allowChildWorkers: rawSnap.allowChildWorkers === true,
            ...(typeof rawSnap.leadDirectory === 'string' && typeof rawSnap.leadWorktree === 'boolean'
                ? { leadDirectory: rawSnap.leadDirectory, leadWorktree: rawSnap.leadWorktree } : {}),
            ...(typeof rawSnap.leadOwnerId === 'string' && SAFE_ACCOUNT_ID_RE.test(rawSnap.leadOwnerId)
                ? { leadOwnerId: rawSnap.leadOwnerId } : {}),
            permissionMode: (typeof rawSnap.permissionMode === 'string' && VALID_PERMISSIONS.has(rawSnap.permissionMode)
                ? rawSnap.permissionMode
                : rawSnap.permissionMode === undefined
                    ? specialists.find(spec => spec.id === obj.specialistId)?.execution.permissionMode ?? 'yolo'
                    : 'default') as SpecialistPermissionMode,
            allowedMarketplaceItemIds: dedupIds(rawSnap.allowedMarketplaceItemIds, SPECIALIST_ITEM_ID_RE, MAX_ALLOWED_ITEMS_PER_SPECIALIST),
        }
        : undefined;
    return {
        id: obj.id,
        specialistId: obj.specialistId,
        ...(target.data ? { dingtalkGroupReplyTarget: target.data }
            : obj.groupPublicAtDispatch === true ? { groupPublicAtDispatch: true as const } : {}),
        specialistName: scrubSpecialistText(obj.specialistName, 48, false) || '数字专员',
        specialistRole: scrubSpecialistText(obj.specialistRole, 48, false) || '专员',
        specialistIcon: icon,
        triggerKind,
        triggeredByAccountId: typeof obj.triggeredByAccountId === 'string' && SAFE_ACCOUNT_ID_RE.test(obj.triggeredByAccountId)
            ? obj.triggeredByAccountId.trim().slice(0, 191)
            : null,
        triggeredByName: scrubSpecialistText(obj.triggeredByName, 60, false) || '系统',
        ...(!target.data && typeof obj.sourceSessionId === 'string' && SAFE_ACCOUNT_ID_RE.test(obj.sourceSessionId.trim())
            ? { sourceSessionId: obj.sourceSessionId.trim() }
            : {}),
        inputTitle: scrubSpecialistText(obj.inputTitle, 120, false) || '专员任务',
        inputPrompt: scrubSpecialistText(obj.inputPrompt, 4000, true),
        contextSummary: typeof obj.contextSummary === 'string' && obj.contextSummary.trim()
            ? scrubSpecialistText(obj.contextSummary, 600, true)
            : null,
        status,
        machineId: typeof obj.machineId === 'string' ? obj.machineId.trim().slice(0, 191) : '',
        ...(executionSnapshot ? { executionSnapshot } : {}),
        sessionId: typeof obj.sessionId === 'string' && obj.sessionId.trim() ? obj.sessionId.trim().slice(0, 191) : null,
        ...(typeof obj.pendingSteer === 'string' ? { pendingSteer: scrubSpecialistText(obj.pendingSteer, 2000, true) } : {}),
        ...(typeof obj.retryOf === 'string' && SPECIALIST_RUN_ID_RE.test(obj.retryOf) ? { retryOf: obj.retryOf } : {}),
        ...(Array.isArray(obj.checkpoints) ? { checkpoints: restoreCheckpoints(obj.checkpoints) } : {}),
        ...(Array.isArray(obj.effectKeys) ? { effectKeys: [...new Set(obj.effectKeys.slice(0, 20).flatMap(key => {
            const parsed = EffectKeySchema.safeParse(key);
            return parsed.success ? [parsed.data] : [];
        }))] } : {}),
        ...(typeof obj.recoveredDispatch === 'boolean' ? { recoveredDispatch: obj.recoveredDispatch } : {}),
        ...(typeof obj.resumeProgress === 'string' ? { resumeProgress: scrubSpecialistText(obj.resumeProgress, 700, true) } : {}),
        ...(obj.progressNoteTransient === true ? { progressNoteTransient: true as const } : {}),
        ...(Array.isArray(obj.progressTrail) ? { progressTrail: trail(obj.progressTrail.slice(-8)) } : {}),
        ...(obj.partialResult === true && status === 'failed' ? { partialResult: true } : {}),
        ...(typeof obj.retryCount === 'number' && Number.isInteger(obj.retryCount) && obj.retryCount > 0
            ? { retryCount: Math.min(obj.retryCount, 3) } : {}),
        ...(status === 'queued' && typeof obj.retryAt === 'number' && Number.isSafeInteger(obj.retryAt) ? { retryAt: obj.retryAt } : {}),
        progressNote: typeof obj.progressNote === 'string' && obj.progressNote.trim() ? scrubSpecialistText(obj.progressNote, 500, true) : null,
        summary: typeof obj.summary === 'string' && obj.summary.trim() ? scrubSpecialistText(obj.summary, 1600, true) : null,
        error: typeof obj.error === 'string' && obj.error.trim() ? scrubSpecialistText(obj.error, 500, true) : null,
        deliverables: sanitizeDeliverables(obj.deliverables),
        pendingApproval: sanitizeApproval(obj.pendingApproval),
        approvalHistory,
        ...(typeof obj.externalKey === 'string' && obj.externalKey.trim()
            ? { externalKey: obj.externalKey.trim().slice(0, 120) }
            : {}),
        createdAt: typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? Math.floor(obj.createdAt) : Date.now(),
        updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? Math.floor(obj.updatedAt) : Date.now(),
        completedAt: typeof obj.completedAt === 'number' && Number.isFinite(obj.completedAt) ? Math.floor(obj.completedAt) : null,
    };
}

let cached: { filePath: string; mtimeMs: number; size: number; data: StoredSpecialistsFile; hadMalformed: boolean } | null = null;

function readFileState(strict: boolean): StoredSpecialistsFile {
    const filePath = storeFilePath();
    if (!existsSync(filePath)) {
        cached = null;
        return emptyFile();
    }
    try {
        const stat = statSync(filePath);
        if (cached && cached.filePath === filePath && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            if (strict && cached.hadMalformed) {
                throw new Error('Cached store snapshot had malformed entries');
            }
            return cached.data;
        }
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Invalid specialists store JSON root');
        }
        if (parsed.specialists !== undefined && !Array.isArray(parsed.specialists)) {
            throw new Error('Invalid specialists array');
        }
        if (parsed.runs !== undefined && !Array.isArray(parsed.runs)) {
            throw new Error('Invalid specialist runs array');
        }
        let hadMalformed = false;
        const specialists: DigitalSpecialist[] = [];
        const seenSpec = new Set<string>();
        for (const entry of (parsed.specialists as unknown[] | undefined) ?? []) {
            const clean = sanitizeStoredSpecialist(entry);
            if (!clean) {
                if (strict) throw new Error('Malformed specialist entry in store');
                hadMalformed = true;
                continue;
            }
            if (seenSpec.has(clean.id)) continue;
            seenSpec.add(clean.id);
            specialists.push(clean);
            if (specialists.length >= MAX_SPECIALISTS) break;
        }
        const runs: SpecialistRun[] = [];
        const seenRun = new Set<string>();
        for (const entry of (parsed.runs as unknown[] | undefined) ?? []) {
            const clean = sanitizeStoredRun(entry, specialists);
            if (!clean) {
                if (strict) throw new Error('Malformed specialist run entry in store');
                hadMalformed = true;
                continue;
            }
            if (seenRun.has(clean.id)) continue;
            seenRun.add(clean.id);
            runs.push(clean);
        }
        runs.sort((a, b) => b.createdAt - a.createdAt);
        const externalRunKeys: Record<string, string> = {};
        if (parsed.externalRunKeys && typeof parsed.externalRunKeys === 'object' && !Array.isArray(parsed.externalRunKeys)) {
            let kCount = 0;
            for (const [k, v] of Object.entries(parsed.externalRunKeys as Record<string, unknown>)) {
                if (typeof k === 'string' && k.length > 0 && k.length <= 200 && typeof v === 'string' && SPECIALIST_RUN_ID_RE.test(v)) {
                    externalRunKeys[k] = v;
                    kCount += 1;
                    if (kCount >= MAX_EXTERNAL_RUN_KEYS) break;
                }
            }
        }
        const rawRooms = parsed.rooms ?? [];
        if (!Array.isArray(rawRooms) || rawRooms.length > MAX_ROOMS) throw new Error('Invalid rooms array');
        const rooms: Room[] = [];
        for (const entry of rawRooms) {
            const room = roomsSchema.element.safeParse(entry);
            if (!room.success) {
                if (strict) throw new Error('Malformed room entry in store');
                hadMalformed = true;
                continue;
            }
            rooms.push(room.data);
        }
        const nextBadgeNumber = assignSequentialBadgeNumbers(specialists, parsed.nextBadgeNumber);
        const updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0;
        const data: StoredSpecialistsFile = {
            knowledge: subscriptionSchema.array().max(2048).parse(parsed.knowledge ?? []),
            rooms,
            version: 1,
            updatedAt,
            nextBadgeNumber,
            specialists,
            runs,
            ...(typeof parsed.lastEvictedCreation === 'number' && Number.isSafeInteger(parsed.lastEvictedCreation)
                ? { lastEvictedCreation: parsed.lastEvictedCreation } : {}),
            ...(Object.keys(externalRunKeys).length > 0 ? { externalRunKeys } : {}),
        };
        applyRunRetention(data);
        cached = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, data, hadMalformed };
        return data;
    } catch (err) {
        if (!strict) cached = null;
        if (strict) {
            throw new AccessError(503, 'specialists_store_unavailable', '数字专员存储文件损坏或不可读，已暂停操作以防数据覆盖');
        }
        throw new AccessError(503, 'specialists_store_unavailable', '数字专员存储文件损坏或不可读，请联系管理员排查');
    }
}

function applyRunRetention(data: StoredSpecialistsFile, previous?: readonly SpecialistRun[]) {
    const retained = trimRunsTerminalFirst(data.runs, data.updatedAt, previous);
    if (retained.length < data.runs.length) {
        const keep = new Set(retained);
        for (const run of data.runs) {
            if (!keep.has(run)) data.lastEvictedCreation = Math.max(data.lastEvictedCreation ?? 0, run.createdAt);
        }
    }
    data.runs = retained;
}

function writeFileState(data: StoredSpecialistsFile): void {
    // Apply the same window to every transition, including cancellation and offline recovery.
    const filePath = storeFilePath();
    applyRunRetention(data, cached?.filePath === filePath ? cached.data.runs : undefined);
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${filePath}.${randomUUID()}.tmp`;
    const serialized = `${JSON.stringify(data, null, 2)}\n`;
    try {
        writeFileSync(tmpPath, serialized, { mode: 0o600 });
        renameSync(tmpPath, filePath);
        const stat = statSync(filePath);
        cached = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, data, hadMalformed: false };
    } catch (err) {
        try { unlinkSync(tmpPath); } catch { /* ignore */ }
        throw err;
    }
}

function cloneFileState(src: StoredSpecialistsFile): StoredSpecialistsFile {
    return {
        version: 1,
        updatedAt: src.updatedAt,
        knowledge: structuredClone(src.knowledge),
        rooms: structuredClone(src.rooms),
        nextBadgeNumber: src.nextBadgeNumber,
        specialists: src.specialists.map(cloneSpecialist),
        runs: src.runs.map(cloneRun),
        lastEvictedCreation: src.lastEvictedCreation,
        ...(src.externalRunKeys && Object.keys(src.externalRunKeys).length > 0
            ? { externalRunKeys: { ...src.externalRunKeys } }
            : {}),
    };
}

function trimRunsTerminalFirst(runs: SpecialistRun[], nowMs: number, previous?: readonly SpecialistRun[]): SpecialistRun[] {
    if (runs.length <= MAX_SPECIALIST_RUNS) return runs;
    const terminal = runs.filter(r => TERMINAL_STATUSES.has(r.status));
    const activeCount = runs.length - terminal.length;
    const slots = Math.max(0, MAX_SPECIALIST_RUNS - activeCount);
    // Select by completion time under pressure: the oldest dispatch may have just finished.
    // Use the ledger's write timestamp on reload so the same snapshot selects the same IDs.
    const recent = terminal.filter(r =>
        r.completedAt != null && r.completedAt <= nowMs && nowMs - r.completedAt < TERMINAL_GRACE_MS);
    if (recent.length > TERMINAL_GRACE_LIMIT) {
        // Several completions can share a millisecond. Break ties in favor of this write.
        const wasActive = new Set(previous?.filter(r => ACTIVE_STATUSES.has(r.status)).map(r => r.id));
        recent.sort((a, b) => b.completedAt! - a.completedAt!
            || Number(wasActive.has(b.id)) - Number(wasActive.has(a.id)));
        recent.length = TERMINAL_GRACE_LIMIT;
    }
    const keep = new Set(recent);
    for (const run of terminal) {
        if (keep.size >= slots) break;
        keep.add(run);
    }
    return runs.filter(r => ACTIVE_STATUSES.has(r.status) || keep.has(r));
}

function buildAutoSlug(name: string, id: string, existingSlugs: Set<string>): string {
    const ascii = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
    const base = ascii.length >= 2 && SPECIALIST_SLUG_RE.test(ascii) ? ascii : id.replace(/^sp_/, 'spec-');
    if (!existingSlugs.has(base)) return base;
    for (let i = 2; i < 100; i += 1) {
        const candidate = `${base.slice(0, 42)}-${i}`;
        if (!existingSlugs.has(candidate)) return candidate;
    }
    return id.replace(/^sp_/, 'spec-');
}

function validateScheduleOrThrow(sched: { cronExpression: string; timezone?: string; prompt: string }): void {
    if (!parseSpecialistCron(sched.cronExpression)) {
        throw new AccessError(400, 'invalid_cron_expression', '定时 Cron 表达式格式无效，需要标准 5 段格式（分 时 日 月 周）');
    }
    if (sched.timezone && !isValidSpecialistTimeZone(sched.timezone)) {
        throw new AccessError(400, 'invalid_timezone', '定时时区无效，请使用标准 IANA 时区（如 Asia/Shanghai）');
    }
    if (!scrubSpecialistText(sched.prompt, 4000, true)) {
        throw new AccessError(400, 'invalid_schedule_prompt', '定时任务执行指令不能为空');
    }
}

export function canAccountApproveSpecialist(
    specialist: Pick<DigitalSpecialist, 'ownerAccountId' | 'approverAccountIds'>,
    accountId: string,
    role: AccountRole,
): boolean {
    return role === 'admin'
        || specialist.ownerAccountId === accountId
        || specialist.approverAccountIds.includes(accountId);
}

/** A read grant never implies generic approval (which also unlocks terminal and Git). */
export function specialistToolApprover(
    session: { id: string; accountId: string; tag?: string | null },
    actorId: string, role: string, kind: 'permission' | 'question' = 'permission',
): boolean {
    if (!session.tag?.startsWith('specialist:')) return false;
    const run = specialistStore.getRun(session.tag.slice('specialist:'.length));
    if (!run || run.sessionId !== session.id || !['running', 'needs_approval', 'queued'].includes(run.status)) return false;
    const spec = specialistStore.getSpecialist(run.specialistId);
    return Boolean(spec?.enabled && spec.serviceAccountId === session.accountId
        && (kind === 'question' || (run.executionSnapshot?.permissionMode ?? spec.execution.permissionMode) === 'default')
        && canAccountApproveSpecialist(spec, actorId, role as AccountRole));
}

export function isSpecialistVisibleToAccount(
    specialist: DigitalSpecialist,
    accountId: string,
    role: AccountRole,
    audienceCtx?: AccountAudienceContext | null,
): boolean {
    if (role === 'admin') return true;
    if (specialist.ownerAccountId === accountId || specialist.approverAccountIds.includes(accountId)) {
        return true;
    }
    if (!specialist.enabled) return false;
    return matchesMarketplaceAudience(specialist.audience, accountId, audienceCtx);
}

type FailureCategory = 'timeout' | 'offline' | 'quota' | 'access' | 'other';
function failureCategory(reason: string): FailureCategory {
    if (/429|quota|rate.limit|配额|额度|限流/i.test(reason)) return 'quota';
    if (/offline|disconnect|transport|离线|不可达|断开|断连/i.test(reason)) return 'offline';
    if (/timeout|timed out|超时|无响应/i.test(reason)) return 'timeout';
    if (/401|403|auth|permission|forbidden|权限|鉴权|授权/i.test(reason)) return 'access';
    return 'other';
}

// Caller supplies the authorized set, before pagination. Rates are fractions of all orders created in the window.
export function computeReliabilityOverview(runs: readonly SpecialistRun[], nowMs = Date.now()) {
    let totalRuns7d = 0, completed7d = 0, firstPass = 0, selfHealedCount = 0, salvagedCount = 0;
    let elapsed = 0, timed = 0;
    const failures = new Map<FailureCategory, number>();
    for (const run of runs) {
        if (run.createdAt < nowMs - SEVEN_DAYS_MS || run.createdAt > nowMs) continue;
        totalRuns7d++;
        if (TERMINAL_STATUSES.has(run.status) && run.completedAt != null && run.completedAt >= run.createdAt && run.completedAt <= nowMs) {
            elapsed += run.completedAt - run.createdAt;
            timed++;
        }
        if (run.status === 'completed') {
            completed7d++;
            // Old ledgers predate the recovery flag. A deliberate restart or engine choice is not an automatic repair.
            const recovered = run.recoveredDispatch ?? (Boolean(run.retryOf && run.contextSummary?.startsWith('先核对已完成进展'))
                || run.progressTrail?.some(note => /^(agy|claude|codex) 暂不可用，转至 (agy|claude|codex)$/.test(note)));
            if (recovered || run.retryCount) selfHealedCount++;
            else if (!run.partialResult && !run.retryOf) firstPass++;
        } else if (run.status === 'failed') {
            const category = failureCategory(run.error || run.summary || '');
            failures.set(category, (failures.get(category) ?? 0) + 1);
            if (hasSalvageableProgress(run)) salvagedCount++;
        }
    }
    return {
        totalRuns7d, completed7d, firstPassSuccessRate: totalRuns7d ? firstPass / totalRuns7d : 0,
        overallCompletionRate: totalRuns7d ? completed7d / totalRuns7d : 0, selfHealedCount, salvagedCount,
        avgDurationMs: timed ? Math.round(elapsed / timed) : 0,
        topFailureCategories: [...failures].sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
            .slice(0, 3).map(([category, count]) => ({ category, count })),
    };
}

export function computeSpecialistStats(
    runs: readonly SpecialistRun[],
    specialistId: string,
    nowMs = Date.now(),
): SpecialistStats {
    const overview = computeReliabilityOverview(runs.filter(run => run.specialistId === specialistId), nowMs);
    const cutoff7d = nowMs - SEVEN_DAYS_MS;
    let runsTotal = 0;
    let runs7d = 0;
    let completed7d = 0;
    let failed7d = 0;
    let activeRuns = 0;
    let pendingApprovals = 0;
    let lastRunAt: number | null = null;
    let lastStatus: SpecialistRunStatus | null = null;

    for (const r of runs) {
        if (r.specialistId !== specialistId) continue;
        runsTotal += 1;
        if (lastRunAt === null || r.createdAt > lastRunAt) {
            lastRunAt = r.createdAt;
            lastStatus = r.status;
        }
        if (r.createdAt >= cutoff7d && r.createdAt <= nowMs) {
            runs7d += 1;
            if (r.status === 'completed') completed7d += 1;
            else if (r.status === 'failed') failed7d += 1;
        }
        if (ACTIVE_STATUSES.has(r.status)) activeRuns += 1;
        if (r.status === 'needs_approval') pendingApprovals += 1;
    }

    return {
        avgDurationMs: overview.avgDurationMs,
        selfHealed7d: overview.selfHealedCount,
        salvaged7d: overview.salvagedCount,
        runsTotal,
        runs7d,
        completed7d,
        failed7d,
        activeRuns,
        pendingApprovals,
        lastRunAt,
        lastStatus,
    };
}

interface CreateRunInput {
    reuseRunId?: string;
    resumeProgress?: string;
    requestedAgent?: SpecialistAgent;
    retryOf?: string;
    specialistId: string;
    triggerKind: SpecialistTriggerKind;
    triggeredByAccountId: string | null;
    triggeredByName: string;
    sourceSessionId?: string | null;
    dingtalkGroupReplyTarget?: SpecialistRun['dingtalkGroupReplyTarget'];
    inputTitle: string;
    inputPrompt: string;
    contextSummary?: string | null;
}

function createRunInDraft(state: StoredSpecialistsFile, input: CreateRunInput, nowMs = Date.now(), roomRun = false): { specialist: DigitalSpecialist; run: SpecialistRun } {
    const spec = state.specialists.find((s) => s.id === input.specialistId);
    if (!spec) {
        throw new AccessError(404, 'specialist_not_found', '找不到该数字专员');
    }
    if (!spec.enabled) {
        throw new AccessError(403, 'specialist_disabled', '该数字专员当前已停用');
    }
    const target = groupReplyTargetSchema.optional().parse(input.dingtalkGroupReplyTarget);
    if (target && (input.triggerKind !== 'manual' || !isGroupPublicSpecialist(spec) || !spec.triggers.manualEnabled)) {
        throw new AccessError(403, 'group_bot_forbidden', '群会话仅可派单给开放人工派单的公开专员');
    }
    if (target && spec.isHrSpecialist && !input.triggeredByAccountId) {
        throw new AccessError(403, 'hr_group_speaker_required', '请先绑定已启用且通过审核的在职账号，再在群内向赛博人事派单建岗');
    }
    const activeCount = state.runs.filter((r) => r.specialistId === spec.id && ACTIVE_STATUSES.has(r.status)).length;
    if (activeCount >= MAX_ACTIVE_RUNS_PER_SPECIALIST) {
        throw new AccessError(429, 'specialist_busy', `该专员当前已有 ${activeCount} 个进行中或待审批任务，请稍后再派单`);
    }

    const inheritMember = !roomRun && !target && input.triggerKind === 'manual' && !!input.triggeredByAccountId;
    const cleanSourceSessionId = !target && typeof input.sourceSessionId === 'string' && SAFE_ACCOUNT_ID_RE.test(input.sourceSessionId.trim())
        ? input.sourceSessionId.trim()
        : null;
    const run: SpecialistRun = {
        id: `sr_${randomBytes(8).toString('hex')}`,
        specialistId: spec.id,
        specialistName: spec.name,
        specialistRole: spec.role,
        specialistIcon: spec.icon,
        triggerKind: input.triggerKind,
        ...(target ? { dingtalkGroupReplyTarget: target }
            : !roomRun && !inheritMember && isGroupPublicSpecialist(spec) ? { groupPublicAtDispatch: true as const } : {}),
        triggeredByAccountId: input.triggeredByAccountId,
        triggeredByName: target && !input.triggeredByAccountId ? '钉钉群聊' : scrubSpecialistText(input.triggeredByName, 60, false) || '成员',
        ...(input.retryOf ? { retryOf: input.retryOf } : {}),
        recoveredDispatch: false,
        ...(cleanSourceSessionId ? { sourceSessionId: cleanSourceSessionId } : {}),
        inputTitle: scrubSpecialistText(input.inputTitle, 120, false) || `${spec.name} 任务`,
        inputPrompt: scrubSpecialistText(input.inputPrompt, 4000, true),
        contextSummary: input.contextSummary ? scrubSpecialistText(input.contextSummary, 600, true) : null,
        status: 'queued',
        machineId: spec.execution.machineId,
        executionSnapshot: {
            ...(spec.audience.mode === 'all' ? { groupPublicAtDispatch: true as const } : {}),
            ...(input.requestedAgent ? { requestedAgent: input.requestedAgent } : {}),
            ...(inheritMember ? { inheritMember: true as const } : {}),
            ...(spec.isHrSpecialist && input.triggerKind === 'manual' && input.triggeredByAccountId
                ? { hrAtDispatch: true as const } : {}),
            executionDigest: executionDigest(spec), memoryOwnerId: spec.ownerAccountId, memoryScope: spec.memoryScope,
            machineId: spec.execution.machineId,
            ...(spec.execution.allowChildWorkers ? {
                allowChildWorkers: true, leadOwnerId: spec.ownerAccountId,
                leadDirectory: spec.execution.directory, leadWorktree: spec.execution.useWorktree,
            } : {}),
            permissionMode: spec.execution.permissionMode,
            allowedMarketplaceItemIds: [...spec.execution.allowedMarketplaceItemIds],
        },
        sessionId: null,
        progressNote: '正在创建专员执行会话',
        summary: null,
        error: null,
        deliverables: [],
        pendingApproval: null,
        approvalHistory: [],
        createdAt: nowMs,
        updatedAt: nowMs,
        completedAt: null,
    };
    // Only the authorized resume action supplies this untrusted, display-safe history.
    // Policy changes invalidate structured recovery, not the reminder to check prior work.
    if (input.resumeProgress) run.resumeProgress = scrubSpecialistText(input.resumeProgress, 700, true);
    // Continuity of recorded work does not depend on being able to resume the native process.
    const prior = input.reuseRunId && state.runs.find(r => r.id === input.reuseRunId);
    if (prior && !roomRun && prior.specialistId === spec.id && (prior.status === 'failed' || prior.status === 'cancelled')
        && prior.triggerKind === 'manual' && run.triggerKind === 'manual'
        && prior.triggeredByAccountId === run.triggeredByAccountId
        // A host move can carry sanitized records, never the native session.
        // Reconstruct the old digest with that host only; all other policy fields must still match.
        && prior.executionSnapshot?.machineId && prior.executionSnapshot.executionDigest === executionDigest({
            ...spec, execution: { ...spec.execution, machineId: prior.executionSnapshot.machineId },
        })
        && (target ? !!target.turnId && !!target.senderStaffId && prior.executionSnapshot?.groupPublicAtDispatch
            && prior.dingtalkGroupReplyTarget?.conversationId === target.conversationId
            && prior.dingtalkGroupReplyTarget.turnId === target.turnId
            && prior.dingtalkGroupReplyTarget.senderStaffId === target.senderStaffId
            && prior.dingtalkGroupReplyTarget.personalOwnerAccountId === target.personalOwnerAccountId
            : !!run.triggeredByAccountId && !prior.dingtalkGroupReplyTarget && prior.executionSnapshot?.inheritMember)) {
        run.recoveredDispatch = true;
        if (prior.checkpoints?.length) run.checkpoints = restoreCheckpoints(prior.checkpoints);
        if (prior.effectKeys?.length) run.effectKeys = [...prior.effectKeys];
    }
    if (input.triggerKind === 'webhook' && spec.triggers.webhook) {
        spec.triggers.webhook.lastTriggeredAt = nowMs;
        spec.triggers.webhook.triggerCount += 1;
    }
    if (input.triggerKind === 'schedule' && spec.triggers.schedule) {
        spec.triggers.schedule.lastRunAt = nowMs;
    }
    state.runs.unshift(run);
    state.updatedAt = nowMs;
    return { specialist: cloneSpecialist(spec), run: cloneRun(run) };
}

function cancelRunInDraft(state: StoredSpecialistsFile, input: {
    runId: string;
    actorId: string | null;
    actorName: string;
    note?: string | null;
}, nowMs = Date.now()): { run: SpecialistRun; specialist: DigitalSpecialist | null } {
    const run = state.runs.find((r) => r.id === input.runId);
    if (!run) {
        throw new AccessError(404, 'specialist_run_not_found', '找不到对应的专员运行记录');
    }
    if (TERMINAL_STATUSES.has(run.status)) {
        throw new AccessError(409, 'specialist_run_terminal', '该任务已结束，无需取消');
    }
    const actorName = scrubSpecialistText(input.actorName, 60, false) || input.actorId?.slice(0, 8) || '钉钉群聊';
    if (run.pendingApproval) {
        run.approvalHistory = [
            {
                ...run.pendingApproval,
                resolvedAt: nowMs,
                resolvedByAccountId: input.actorId,
                resolvedByName: actorName,
                decision: 'rejected' as const,
                note: input.note ? scrubSpecialistText(input.note, 600, true) : '任务已取消',
            },
            ...run.approvalHistory,
        ].slice(0, MAX_APPROVAL_HISTORY);
        run.pendingApproval = null;
    }
    run.status = 'cancelled';
    delete run.progressNoteTransient;
    run.progressNote = null;
    run.error = input.note ? scrubSpecialistText(input.note, 500, false) : `已由 ${actorName} 取消`;
    run.updatedAt = nowMs;
    run.completedAt = nowMs;
    state.updatedAt = nowMs;
    const specialist = state.specialists.find((s) => s.id === run.specialistId) ?? null;
    return { run: cloneRun(run), specialist: specialist ? cloneSpecialist(specialist) : null };
}

export const specialistStore = {
    knowledge(id: string) {
        return structuredClone(readFileState(true).knowledge.filter(r => r.specialistId === id));
    },
    saveKnowledge(id: string, rows: Subscription[], now: number) {
        const state = cloneFileState(readFileState(true));
        if (!state.specialists.some(s => s.id === id) || rows.some(r => r.specialistId !== id))
            throw new AccessError(404, 'specialist_not_found', '专员不存在');
        const others = state.knowledge.filter(r => r.specialistId !== id);
        if (rows.length > 32 || others.length + rows.length > 2048)
            throw new AccessError(409, 'knowledge_limit', '知识订阅已达上限');
        state.knowledge = others.concat(subscriptionSchema.array().parse(rows));
        state.updatedAt = now;
        writeFileState(state);
    },
    roomCommand(actor: Parameters<typeof applyRoomCommand>[1], input: Parameters<typeof applyRoomCommand>[2],
        visible: Parameters<typeof applyRoomCommand>[3], nowMs = Date.now()) {
        const state = cloneFileState(readFileState(true));
        const speaker = dispatchSpeaker(actor);
        const result = applyRoomCommand({
            rooms: state.rooms, specialists: state.specialists, runs: state.runs,
            queue: (specialistId, inputTitle, inputPrompt) => createRunInDraft(state, {
                specialistId, triggerKind: 'manual',
                ...(actor.groupDispatch ? { dingtalkGroupReplyTarget: actor.groupDispatch.target } : {}),
                triggeredByAccountId: speaker.id, triggeredByName: speaker.displayName, inputTitle, inputPrompt,
            }, nowMs, true),
            cancel: runId => {
                cancelRunInDraft(state, { runId, actorId: speaker.id, actorName: speaker.displayName }, nowMs);
            },
        }, actor, input, visible);
        if (input.action !== 'read' && input.action !== 'list') {
            state.updatedAt = nowMs;
            writeFileState(state);
        }
        return result;
    },

    roomBinding(runId: string) {
        for (const room of readFileState(true).rooms) {
            const binding = room.runs.find(b => b.id === runId);
            if (binding) return { roomId: room.id, roomEpoch: binding.epoch, expired: room.stopped || binding.epoch !== room.roomEpoch };
        }
        return null;
    },

    resetCacheForTests(): void {
        cached = null;
    },

    assertReadable(): void {
        readFileState(true);
    },

    listSpecialists(): DigitalSpecialist[] {
        return readFileState(false).specialists.map(cloneSpecialist);
    },

    getSpecialist(id: string): DigitalSpecialist | null {
        const found = readFileState(false).specialists.find((s) => s.id === id);
        return found ? cloneSpecialist(found) : null;
    },

    countOwnedSpecialists(ownerAccountId: string): number {
        return readFileState(false).specialists.filter((s) => s.ownerAccountId === ownerAccountId).length;
    },

    listRuns(filter?: {
        specialistId?: string;
        status?: SpecialistRunStatus;
        limit?: number;
    }): SpecialistRun[] {
        const data = readFileState(false);
        let out = data.runs;
        if (filter?.specialistId) {
            out = out.filter((r) => r.specialistId === filter.specialistId);
        }
        if (filter?.status) {
            out = out.filter((r) => r.status === filter.status);
        }
        const limit = typeof filter?.limit === 'number' && Number.isFinite(filter.limit)
            ? Math.max(1, Math.floor(filter.limit))
            : 60;
        return out.slice(0, limit).map(cloneRun);
    },

    getRun(runId: string): SpecialistRun | null {
        const found = readFileState(false).runs.find((r) => r.id === runId);
        return found ? cloneRun(found) : null;
    },

    findRunBySessionId(sessionId: string | null): SpecialistRun | null {
        if (!sessionId) return null;
        const found = readFileState(false).runs.find(r => r.sessionId === sessionId);
        return found ? cloneRun(found) : null;
    },

    listBoundSessionIds(): Set<string> {
        const out = new Set<string>();
        for (const run of readFileState(false).runs) {
            if (run.sessionId) out.add(run.sessionId);
        }
        return out;
    },

    isSpecialistSession(sessionId: string): boolean {
        if (!sessionId) return false;
        return readFileState(false).runs.some((run) => run.sessionId === sessionId);
    },

    readSnapshot(): { specialists: DigitalSpecialist[]; runs: SpecialistRun[]; lastEvictedCreation?: number } {
        const data = readFileState(false);
        return {
            specialists: data.specialists.map(cloneSpecialist),
            runs: data.runs.map(cloneRun),
            lastEvictedCreation: data.lastEvictedCreation,
        };
    },

    createSpecialist(
        input: z.infer<typeof SpecialistCreateInputSchema> & { publishReview?: SpecialistPublishReviewRecord | null },
        actorId: string,
        nowMs = Date.now(),
    ): { specialist: DigitalSpecialist; webhookSecret?: string } {
        const state = cloneFileState(readFileState(true));
        if (state.specialists.length >= MAX_SPECIALISTS) {
            throw new AccessError(409, 'specialist_limit_reached', `最多支持创建 ${MAX_SPECIALISTS} 位数字专员`);
        }
        const existingSlugs = new Set(state.specialists.map((s) => s.slug));
        const id = `sp_${randomBytes(6).toString('hex')}`;
        const slug = input.slug ? input.slug : buildAutoSlug(input.name, id, existingSlugs);
        if (existingSlugs.has(slug)) {
            throw new AccessError(409, 'specialist_slug_conflict', `标识 ${slug} 已被其他数字专员使用`);
        }

        let schedule = null;
        if (input.triggers.schedule) {
            validateScheduleOrThrow(input.triggers.schedule);
            schedule = {
                enabled: input.triggers.schedule.enabled,
                cronExpression: input.triggers.schedule.cronExpression.trim(),
                timezone: input.triggers.schedule.timezone.trim() || 'Asia/Shanghai',
                prompt: scrubSpecialistText(input.triggers.schedule.prompt, 4000, true),
                lastRunSlot: null,
                lastRunAt: null,
                scheduleUpdatedAt: nowMs,
            };
        }

        let webhook = null;
        let webhookSecret: string | undefined;
        if (input.triggers.webhook) {
            webhookSecret = input.triggers.webhook.secret?.trim() || randomBytes(24).toString('hex');
            webhook = {
                enabled: input.triggers.webhook.enabled,
                provider: input.triggers.webhook.provider,
                secret: webhookSecret,
                promptTemplate: scrubSpecialistText(input.triggers.webhook.promptTemplate, 4000, true) || DEFAULT_SPECIALIST_WEBHOOK_TEMPLATE,
                lastTriggeredAt: null,
                triggerCount: 0,
            };
        }

        const ownerAccountId = input.ownerAccountId || actorId;
        const maxExistingBadge = state.specialists.reduce((max, s) => Math.max(max, normalizeBadgeNumber(s.badgeNumber) ?? 0), 0);
        const badgeNumber = Math.max(normalizeNextBadgeNumber(state.nextBadgeNumber) ?? 1, maxExistingBadge + 1);
        if (badgeNumber > MAX_BADGE_NUMBER) {
            throw new AccessError(409, 'specialist_badge_limit_reached', '数字专员工牌号已达上限，无法继续分配');
        }
        const audience = resolveSpecialistAudience(input.accessScope, input.audience, { ...DEFAULT_MARKETPLACE_AUDIENCE });
        const businessLine = normalizeBusinessLine(input.businessLine);
        const samplePrompt = scrubSpecialistText(input.samplePrompt, 160, false);
        const memoryScope = normalizeMemoryScope(input.memoryScope, audience);
        const publishReview = sanitizePublishReview(input.publishReview);
        const created: DigitalSpecialist = {
            id,
            badgeNumber,
            slug,
            name: scrubSpecialistText(input.name, 48, false),
            role: scrubSpecialistText(input.role, 48, false),
            duty: scrubSpecialistText(input.duty, 120, false),
            description: scrubSpecialistText(input.description, 800, true),
            businessLine,
            ...(samplePrompt ? { samplePrompt } : {}),
            memoryScope,
            boundContextSessionIds: [...(input.boundContextSessionIds ?? [])],
            ...(publishReview ? { publishReview } : {}),
            icon: input.icon,
            ...(input.avatarFile ? { avatarFile: input.avatarFile } : {}),
            ...(input.posterFile ? { posterFile: input.posterFile } : {}),
            enabled: input.enabled,
            isHrSpecialist: input.isHrSpecialist === true,
            ...(input.accentColor ? { accentColor: input.accentColor } : {}),
            ownerAccountId,
            approverAccountIds: dedupIds(input.approverAccountIds, SAFE_ACCOUNT_ID_RE, MAX_APPROVERS_PER_SPECIALIST)
                .filter((aid) => aid !== ownerAccountId),
            audience,
            execution: {
                machineId: input.execution.machineId.trim(),
                directory: input.execution.directory.trim(),
                agent: input.execution.agent,
                ...(input.execution.allowedEngines ? { allowedEngines: [...input.execution.allowedEngines] } : {}),
                ...(input.execution.model?.trim() ? { model: input.execution.model.trim() } : {}),
                ...(input.execution.effort ? { effort: input.execution.effort } : {}),
                useWorktree: input.execution.useWorktree,
                allowChildWorkers: input.execution.allowChildWorkers === true,
                permissionMode: input.execution.permissionMode,
                allowedMarketplaceItemIds: dedupIds(
                    input.execution.allowedMarketplaceItemIds,
                    SPECIALIST_ITEM_ID_RE,
                    MAX_ALLOWED_ITEMS_PER_SPECIALIST,
                ),
                systemInstructions: scrubSpecialistText(input.execution.systemInstructions, 3000, true),
            },
            triggers: {
                manualEnabled: input.triggers.manualEnabled,
                schedule,
                webhook,
                ...(input.triggers.externalScheduleLabel && scrubSpecialistText(input.triggers.externalScheduleLabel, 48, false)
                    ? { externalScheduleLabel: scrubSpecialistText(input.triggers.externalScheduleLabel, 48, false) }
                    : {}),
            },
            delivery: {
                showInReadingRoom: input.delivery.showInReadingRoom,
                notifyOwnerOnComplete: input.delivery.notifyOwnerOnComplete,
            },
            createdAt: nowMs,
            updatedAt: nowMs,
            createdBy: actorId,
        };

        state.specialists.push(created);
        state.nextBadgeNumber = badgeNumber + 1;
        state.updatedAt = nowMs;
        writeFileState(state);
        return { specialist: cloneSpecialist(created), ...(webhookSecret ? { webhookSecret } : {}) };
    },

    updateSpecialist(
        id: string,
        patch: z.infer<typeof SpecialistUpdateInputSchema> & { publishReview?: SpecialistPublishReviewRecord | null },
        nowMs = Date.now(),
    ): { specialist: DigitalSpecialist; webhookSecret?: string } {
        const state = cloneFileState(readFileState(true));
        const idx = state.specialists.findIndex((s) => s.id === id);
        if (idx < 0) {
            throw new AccessError(404, 'specialist_not_found', '找不到该数字专员');
        }
        const cur = state.specialists[idx];
        // updatedAt is also the optimistic revision checked when publishing.
        nowMs = Math.max(nowMs, cur.updatedAt + 1);
        const nextOwner = patch.ownerAccountId ?? cur.ownerAccountId;
        const nextApprovers = patch.approverAccountIds !== undefined
            ? dedupIds(patch.approverAccountIds, SAFE_ACCOUNT_ID_RE, MAX_APPROVERS_PER_SPECIALIST).filter((a) => a !== nextOwner)
            : cur.approverAccountIds.filter((a) => a !== nextOwner);

        let nextSchedule = cur.triggers.schedule;
        if (patch.triggers?.schedule === null) {
            nextSchedule = null;
        } else if (patch.triggers?.schedule) {
            validateScheduleOrThrow(patch.triggers.schedule);
            const nextCron = patch.triggers.schedule.cronExpression.trim();
            const nextTz = patch.triggers.schedule.timezone.trim() || 'Asia/Shanghai';
            const sameSlotKey = cur.triggers.schedule
                && cur.triggers.schedule.cronExpression === nextCron
                && cur.triggers.schedule.timezone === nextTz
                && cur.triggers.schedule.enabled === patch.triggers.schedule.enabled;
            nextSchedule = {
                enabled: patch.triggers.schedule.enabled,
                cronExpression: nextCron,
                timezone: nextTz,
                prompt: scrubSpecialistText(patch.triggers.schedule.prompt, 4000, true),
                lastRunSlot: sameSlotKey ? cur.triggers.schedule!.lastRunSlot : null,
                lastRunAt: cur.triggers.schedule?.lastRunAt ?? null,
                scheduleUpdatedAt: sameSlotKey
                    ? (cur.triggers.schedule?.scheduleUpdatedAt ?? cur.createdAt)
                    : nowMs,
            };
        }

        let nextWebhook = cur.triggers.webhook;
        let rotatedSecret: string | undefined;
        if (patch.triggers?.webhook === null) {
            nextWebhook = null;
        } else if (patch.triggers?.webhook) {
            const explicitSecret = patch.triggers.webhook.secret?.trim();
            if (patch.rotateWebhookSecret) {
                rotatedSecret = randomBytes(24).toString('hex');
            } else if (explicitSecret) {
                rotatedSecret = explicitSecret;
            } else if (!cur.triggers.webhook?.secret) {
                rotatedSecret = randomBytes(24).toString('hex');
            }
            nextWebhook = {
                enabled: patch.triggers.webhook.enabled,
                provider: patch.triggers.webhook.provider,
                secret: rotatedSecret ?? cur.triggers.webhook!.secret,
                promptTemplate: scrubSpecialistText(patch.triggers.webhook.promptTemplate, 4000, true)
                    || cur.triggers.webhook?.promptTemplate
                    || DEFAULT_SPECIALIST_WEBHOOK_TEMPLATE,
                lastTriggeredAt: cur.triggers.webhook?.lastTriggeredAt ?? null,
                triggerCount: cur.triggers.webhook?.triggerCount ?? 0,
            };
        } else if (patch.rotateWebhookSecret && cur.triggers.webhook) {
            rotatedSecret = randomBytes(24).toString('hex');
            nextWebhook = {
                ...cur.triggers.webhook,
                secret: rotatedSecret,
            };
        }

        const nextExec = patch.execution
            ? {
                machineId: patch.execution.machineId?.trim() || cur.execution.machineId,
                directory: patch.execution.directory?.trim() || cur.execution.directory,
                agent: patch.execution.agent ?? cur.execution.agent,
                allowedEngines: patch.execution.allowedEngines === null ? undefined : patch.execution.allowedEngines ?? cur.execution.allowedEngines,
                ...(patch.execution.model !== undefined
                    ? (patch.execution.model && patch.execution.model.trim() ? { model: patch.execution.model.trim() } : {})
                    : (cur.execution.model ? { model: cur.execution.model } : {})),
                ...(patch.execution.effort !== undefined
                    ? (patch.execution.effort ? { effort: patch.execution.effort } : {})
                    : (cur.execution.effort ? { effort: cur.execution.effort } : {})),
                useWorktree: patch.execution.useWorktree ?? cur.execution.useWorktree,
                allowChildWorkers: patch.execution.allowChildWorkers ?? cur.execution.allowChildWorkers ?? false,
                permissionMode: patch.execution.permissionMode ?? cur.execution.permissionMode,
                allowedMarketplaceItemIds: patch.execution.allowedMarketplaceItemIds !== undefined
                    ? dedupIds(patch.execution.allowedMarketplaceItemIds, SPECIALIST_ITEM_ID_RE, MAX_ALLOWED_ITEMS_PER_SPECIALIST)
                    : cur.execution.allowedMarketplaceItemIds,
                systemInstructions: patch.execution.systemInstructions !== undefined
                    ? scrubSpecialistText(patch.execution.systemInstructions, 3000, true)
                    : cur.execution.systemInstructions,
            }
            : cur.execution;

        const nextAudience = resolveSpecialistAudience(patch.accessScope, patch.audience, cur.audience);
        const nextBusinessLine = patch.businessLine !== undefined
            ? normalizeBusinessLine(patch.businessLine)
            : normalizeBusinessLine(cur.businessLine);
        const nextSamplePrompt = patch.samplePrompt !== undefined
            ? scrubSpecialistText(patch.samplePrompt, 160, false)
            : (cur.samplePrompt ?? '');
        const nextMemoryScope = patch.memoryScope !== undefined
            ? normalizeMemoryScope(patch.memoryScope, nextAudience)
            : normalizeMemoryScope(cur.memoryScope, nextAudience);
        const nextPublishReview = patch.publishReview !== undefined
            ? sanitizePublishReview(patch.publishReview)
            : (nextAudience.mode === 'all' && cur.publishReview?.status === 'pending' ? null : (cur.publishReview ?? null));

        const updated: DigitalSpecialist = {
            ...cur,
            ...(patch.name !== undefined ? { name: scrubSpecialistText(patch.name, 48, false) } : {}),
            ...(patch.role !== undefined ? { role: scrubSpecialistText(patch.role, 48, false) } : {}),
            ...(patch.duty !== undefined ? { duty: scrubSpecialistText(patch.duty, 120, false) } : {}),
            ...(patch.description !== undefined ? { description: scrubSpecialistText(patch.description, 800, true) } : {}),
            businessLine: nextBusinessLine,
            ...(nextSamplePrompt ? { samplePrompt: nextSamplePrompt } : { samplePrompt: undefined }),
            memoryScope: nextMemoryScope,
            // Commit isolation with the owner change, even while the native backend is offline.
            ...((cur.memoryScope === 'personal_only' && (nextOwner !== cur.ownerAccountId || nextMemoryScope !== 'personal_only'))
                || (nextMemoryScope === 'personal_only' && nextOwner !== cur.ownerAccountId)
                ? { memoryGeneration: randomUUID() } : {}),
            publishReview: nextPublishReview?.status === 'pending'
                ? { ...nextPublishReview, requestedAt: nowMs }
                : nextPublishReview,
            ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
            ...(patch.avatarFile !== undefined ? { avatarFile: patch.avatarFile } : {}),
            ...(patch.posterFile !== undefined ? { posterFile: patch.posterFile } : {}),
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            ...(patch.isHrSpecialist !== undefined ? { isHrSpecialist: patch.isHrSpecialist } : {}),
            ownerAccountId: nextOwner,
            boundContextSessionIds: [...(patch.boundContextSessionIds ?? (nextOwner === cur.ownerAccountId ? cur.boundContextSessionIds : []) ?? [])],
            approverAccountIds: nextApprovers,
            audience: nextAudience,
            execution: nextExec,
            triggers: {
                manualEnabled: patch.triggers?.manualEnabled ?? cur.triggers.manualEnabled,
                schedule: nextSchedule,
                webhook: nextWebhook,
                ...(() => {
                    const rawExt = patch.triggers?.externalScheduleLabel !== undefined
                        ? patch.triggers.externalScheduleLabel
                        : cur.triggers.externalScheduleLabel;
                    const cleanExt = rawExt ? scrubSpecialistText(rawExt, 48, false) : '';
                    return cleanExt ? { externalScheduleLabel: cleanExt } : {};
                })(),
            },
            delivery: {
                showInReadingRoom: patch.delivery?.showInReadingRoom ?? cur.delivery.showInReadingRoom,
                notifyOwnerOnComplete: patch.delivery?.notifyOwnerOnComplete ?? cur.delivery.notifyOwnerOnComplete,
            },
            updatedAt: nowMs,
        };

        state.knowledge = retainKnowledgeAfterEdit(state.knowledge, cur, updated);
        state.specialists[idx] = updated;
        state.updatedAt = nowMs;
        writeFileState(state);
        return { specialist: cloneSpecialist(updated), ...(rotatedSecret ? { webhookSecret: rotatedSecret } : {}) };
    },

    reviewSpecialistPublish(
        id: string,
        input: {
            decision: 'approve' | 'reject';
            expectedUpdatedAt?: number;
            sharedLeadApproved?: boolean;
            reviewerAccountId: string;
            reviewerName: string;
            note?: string | null;
        },
        nowMs = Date.now(),
    ): DigitalSpecialist {
        const state = cloneFileState(readFileState(true));
        const idx = state.specialists.findIndex((s) => s.id === id);
        if (idx < 0) {
            throw new AccessError(404, 'specialist_not_found', '找不到该数字专员');
        }
        const cur = state.specialists[idx];
        if (input.decision === 'approve' && input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== cur.updatedAt) {
            throw new AccessError(409, 'review_revision_mismatch', '该数字专员在审核期间已被修改，请刷新核对最新内容后再批准');
        }
        nowMs = Math.max(nowMs, cur.updatedAt + 1);
        if (cur.publishReview?.status !== 'pending') {
            throw new AccessError(409, 'specialist_publish_not_pending', '该数字员工当前没有待审批的全员公开申请');
        }
        const cleanReviewerName = scrubSpecialistText(input.reviewerName, 80, false) || input.reviewerAccountId.slice(0, 8);
        const cleanNote = input.note ? scrubSpecialistText(input.note, 400, true) : null;
        const nextReview: SpecialistPublishReviewRecord = {
            status: input.decision === 'approve' ? 'approved' : 'rejected',
            requestedAt: cur.publishReview.requestedAt ?? nowMs,
            requestedByAccountId: cur.publishReview.requestedByAccountId ?? cur.ownerAccountId,
            reviewedAt: nowMs,
            reviewedByAccountId: input.reviewerAccountId,
            reviewedByName: cleanReviewerName,
            note: cleanNote,
        };
        if (input.decision === 'approve' && cur.execution.allowChildWorkers && !input.sharedLeadApproved) {
            throw new AccessError(400, 'lead_specialist_admin_exclusive_only', '请先关闭执行节点授权再公开专员');
        }
        const nextAudience = input.decision === 'approve'
            ? normalizeMarketplaceAudience({
                mode: 'all',
                deptIds: [],
                accountIds: [],
                excludeAccountIds: cur.audience.excludeAccountIds,
            })
            : cur.audience;
        const nextMemoryScope = input.decision === 'approve' && cur.memoryScope === 'personal_only'
            ? 'public_shared_only'
            : normalizeMemoryScope(cur.memoryScope, nextAudience);
        const updated: DigitalSpecialist = {
            ...cur,
            audience: nextAudience,
            memoryScope: nextMemoryScope,
            ...(cur.memoryScope === 'personal_only' && nextMemoryScope !== 'personal_only'
                ? { memoryGeneration: randomUUID() } : {}),
            publishReview: nextReview,
            updatedAt: nowMs,
        };
        state.knowledge = retainKnowledgeAfterEdit(state.knowledge, cur, updated);
        state.specialists[idx] = updated;
        state.updatedAt = nowMs;
        writeFileState(state);
        return cloneSpecialist(updated);
    },

    deleteSpecialist(id: string, nowMs = Date.now()): { deleted: boolean; cancelledRuns: SpecialistRun[] } {
        const state = cloneFileState(readFileState(true));
        const before = state.specialists.length;
        state.knowledge = state.knowledge.filter(r => r.specialistId !== id);
        state.specialists = state.specialists.filter((s) => s.id !== id);
        if (state.specialists.length === before) return { deleted: false, cancelledRuns: [] };
        const cancelledRuns: SpecialistRun[] = [];
        for (const r of state.runs) {
            if (r.specialistId === id && ACTIVE_STATUSES.has(r.status)) {
                r.status = 'cancelled';
                r.pendingApproval = null;
                r.error = '专员已被管理员删除，运行已自动中止';
                r.updatedAt = nowMs;
                r.completedAt = nowMs;
                cancelledRuns.push(cloneRun(r));
            }
        }
        if (state.externalRunKeys) {
            const prefix = `${id}:`;
            for (const key of Object.keys(state.externalRunKeys)) {
                if (key.startsWith(prefix)) delete state.externalRunKeys[key];
            }
        }
        state.updatedAt = nowMs;
        writeFileState(state);
        return { deleted: true, cancelledRuns };
    },

    offlineRunCandidates(nowMs: number) {
        return readFileState(true).runs.flatMap(r =>
            r.status === 'running' && r.sessionId && !r.pendingApproval && nowMs - r.updatedAt >= STALE_OFFLINE_SESSION_RUN_MS
                ? [{ id: r.id, specialistId: r.specialistId, sessionId: r.sessionId, updatedAt: r.updatedAt }] : []);
    },

    // Called under the specialist lock after the second presence check. Reread
    // the binding and revision before writing, including after any DB awaits.
    reapOfflineRun(candidate: Pick<SpecialistRun, 'id' | 'specialistId' | 'sessionId' | 'updatedAt'>, nowMs: number): SpecialistRun | null {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find(r => r.id === candidate.id);
        if (!run || run.specialistId !== candidate.specialistId || !run.sessionId || run.sessionId !== candidate.sessionId
            || run.status !== 'running' || run.pendingApproval || run.updatedAt !== candidate.updatedAt
            || nowMs - run.updatedAt < STALE_OFFLINE_SESSION_RUN_MS) return null;
        run.status = 'failed';
        run.error = '专员会话已离线且超过 5 分钟未回传进度，任务已自动关闭';
        salvage(run);
        run.updatedAt = nowMs;
        run.completedAt = nowMs;
        state.updatedAt = nowMs;
        writeFileState(state);
        return cloneRun(run);
    },

    reapStaleRuns(nowMs = Date.now()): SpecialistRun[] {
        const state = cloneFileState(readFileState(true));
        const reaped: SpecialistRun[] = [];
        for (const r of state.runs) {
            if (r.status === 'queued' && nowMs - (r.retryCount ? r.updatedAt : r.createdAt) >= STALE_QUEUED_RUN_MS) {
                r.status = 'failed';
                r.error = '派发超时或服务端重启中断，已自动释放队列';
                salvage(r);
                r.updatedAt = nowMs;
                r.completedAt = nowMs;
                reaped.push(cloneRun(r));
            } else if (r.status === 'running' && nowMs - r.updatedAt >= STALE_RUNNING_RUN_MS) {
                r.status = 'failed';
                r.error = '执行超过 2 小时未回传结单，已自动超时关闭';
                salvage(r);
                r.updatedAt = nowMs;
                r.completedAt = nowMs;
                reaped.push(cloneRun(r));
            } else if (r.status === 'needs_approval' && nowMs - (r.pendingApproval?.requestedAt ?? r.updatedAt) >= STALE_APPROVAL_RUN_MS) {
                if (r.pendingApproval) {
                    r.approvalHistory = [
                        {
                            ...r.pendingApproval,
                            resolvedAt: nowMs,
                            resolvedByAccountId: null,
                            resolvedByName: '系统超时',
                            decision: 'rejected' as const,
                            note: '超过 72 小时未审批，自动中止',
                        },
                        ...r.approvalHistory,
                    ].slice(0, MAX_APPROVAL_HISTORY);
                    r.pendingApproval = null;
                }
                r.status = 'cancelled';
                r.progressNote = null;
                r.error = '审批等待超过 72 小时未处理，已自动中止';
                r.updatedAt = nowMs;
                r.completedAt = nowMs;
                reaped.push(cloneRun(r));
            }
        }
        if (reaped.length > 0) {
            state.updatedAt = nowMs;
            writeFileState(state);
        }
        return reaped;
    },

    claimScheduleSlotAndCreateRun(
        specialistId: string,
        slot: string,
        nowMs = Date.now(),
    ): { created: true; specialist: DigitalSpecialist; run: SpecialistRun } | { created: false; reason: 'not_found' | 'disabled' | 'already_claimed' | 'overlap' | 'busy' } {
        const state = cloneFileState(readFileState(true));
        const spec = state.specialists.find((s) => s.id === specialistId);
        if (!spec) return { created: false, reason: 'not_found' };
        if (!spec.enabled || !spec.triggers.schedule?.enabled) return { created: false, reason: 'disabled' };
        if (spec.triggers.schedule.lastRunSlot === slot) return { created: false, reason: 'already_claimed' };

        const activeRuns = state.runs.filter((r) => r.specialistId === specialistId && ACTIVE_STATUSES.has(r.status));
        if (activeRuns.some((r) => r.triggerKind === 'schedule')) {
            // Advance slot to avoid hammering while an earlier scheduled run is still executing or awaiting approval.
            spec.triggers.schedule.lastRunSlot = slot;
            state.updatedAt = nowMs;
            writeFileState(state);
            return { created: false, reason: 'overlap' };
        }
        if (activeRuns.length >= MAX_ACTIVE_RUNS_PER_SPECIALIST) {
            spec.triggers.schedule.lastRunSlot = slot;
            state.updatedAt = nowMs;
            writeFileState(state);
            return { created: false, reason: 'busy' };
        }

        const run: SpecialistRun = {
            id: `sr_${randomBytes(8).toString('hex')}`,
            specialistId: spec.id,
            specialistName: spec.name,
            specialistRole: spec.role,
            specialistIcon: spec.icon,
            triggerKind: 'schedule',
            ...(isGroupPublicSpecialist(spec) ? { groupPublicAtDispatch: true as const } : {}),
            triggeredByAccountId: null,
            triggeredByName: '定时巡检',
            inputTitle: `${spec.name} · 定时例行巡检`.slice(0, 120),
            inputPrompt: spec.triggers.schedule.prompt,
            contextSummary: `Cron: ${spec.triggers.schedule.cronExpression} (${spec.triggers.schedule.timezone})`,
            status: 'queued',
            machineId: spec.execution.machineId,
            executionSnapshot: {
                ...(spec.audience.mode === 'all' ? { groupPublicAtDispatch: true as const } : {}),
                executionDigest: executionDigest(spec), memoryOwnerId: spec.ownerAccountId, memoryScope: spec.memoryScope,
                machineId: spec.execution.machineId,
                ...(spec.execution.allowChildWorkers ? {
                    allowChildWorkers: true, leadOwnerId: spec.ownerAccountId,
                    leadDirectory: spec.execution.directory, leadWorktree: spec.execution.useWorktree,
                } : {}),
                permissionMode: spec.execution.permissionMode,
                allowedMarketplaceItemIds: [...spec.execution.allowedMarketplaceItemIds],
            },
            sessionId: null,
            progressNote: '正在向执行宿主机派发定时任务',
            summary: null,
            error: null,
            deliverables: [],
            pendingApproval: null,
            approvalHistory: [],
            createdAt: nowMs,
            updatedAt: nowMs,
            completedAt: null,
        };
        spec.triggers.schedule.lastRunSlot = slot;
        spec.triggers.schedule.lastRunAt = nowMs;
        state.runs.unshift(run);
        state.updatedAt = nowMs;
        writeFileState(state);
        return { created: true, specialist: cloneSpecialist(spec), run: cloneRun(run) };
    },

    createRun(input: CreateRunInput, nowMs = Date.now()): { specialist: DigitalSpecialist; run: SpecialistRun } {
        const state = cloneFileState(readFileState(true));
        const result = createRunInDraft(state, input, nowMs);
        writeFileState(state);
        return result;
    },

    recordExternalRun(
        specialistId: string,
        input: z.infer<typeof SpecialistExternalRunInputSchema>,
        nowMs = Date.now(),
    ): { specialist: DigitalSpecialist; run: SpecialistRun; deduplicated: boolean } {
        const state = cloneFileState(readFileState(true));
        const spec = state.specialists.find((s) => s.id === specialistId);
        if (!spec) {
            throw new AccessError(404, 'specialist_not_found', '找不到该数字专员');
        }
        const idempotencyKey = input.idempotencyKey?.trim().slice(0, 120) || null;
        const compositeKey = idempotencyKey ? `${spec.id}:${idempotencyKey}` : null;
        if (idempotencyKey) {
            const existing = state.runs.find((r) => r.specialistId === spec.id && r.externalKey === idempotencyKey);
            if (existing) {
                return { specialist: cloneSpecialist(spec), run: cloneRun(existing), deduplicated: true };
            }
            const recordedRunId = compositeKey ? state.externalRunKeys?.[compositeKey] : undefined;
            if (recordedRunId) {
                const byRecordedId = state.runs.find((r) => r.id === recordedRunId);
                if (byRecordedId) {
                    return { specialist: cloneSpecialist(spec), run: cloneRun(byRecordedId), deduplicated: true };
                }
                throw new AccessError(409, 'external_run_already_recorded', '该外部运行幂等键已登记并已自然轮转出近 300 条台账窗口');
            }
        }
        const minTs = nowMs - 30 * 86_400_000;
        const maxTs = nowMs;
        if (input.completedAt !== undefined) {
            if (input.completedAt < minTs) {
                throw new AccessError(409, 'external_run_outside_retention', '该外部运行完成时间早于 30 天保留窗口，无法写入');
            }
            if (input.completedAt > maxTs) {
                throw new AccessError(400, 'invalid_external_run_time', '外部运行完成时间不可超过当前时间');
            }
        }
        const completedAt = input.completedAt !== undefined ? Math.floor(input.completedAt) : nowMs;
        if (input.startedAt !== undefined) {
            if (input.startedAt < minTs) {
                throw new AccessError(409, 'external_run_outside_retention', '该外部运行开始时间早于 30 天保留窗口，无法写入');
            }
            if (input.startedAt > maxTs || input.startedAt > completedAt) {
                throw new AccessError(400, 'invalid_external_run_time', '外部运行开始时间无效或晚于完成时间');
            }
        }
        const rawStart = input.startedAt !== undefined ? Math.floor(input.startedAt) : completedAt;
        const status = input.status === 'failed' ? 'failed' : 'completed';
        const summary = scrubSpecialistText(input.summary, 1600, true);
        const errorText = status === 'failed'
            ? (scrubSpecialistText(input.error || input.summary, 500, true) || '外部巡检脚本执行失败')
            : null;
        const run: SpecialistRun = {
            id: `sr_${randomBytes(8).toString('hex')}`,
            specialistId: spec.id,
            specialistName: spec.name,
            specialistRole: spec.role,
            specialistIcon: spec.icon,
            triggerKind: input.triggerKind,
            ...(isGroupPublicSpecialist(spec) ? { groupPublicAtDispatch: true as const } : {}),
            triggeredByAccountId: null,
            triggeredByName: scrubSpecialistText(input.triggeredByName, 60, false) || '定时巡检脚本',
            inputTitle: scrubSpecialistText(input.title, 120, false) || `${spec.name} · 自动巡检`,
            inputPrompt: '',
            contextSummary: input.contextSummary ? scrubSpecialistText(input.contextSummary, 600, true) : null,
            status,
            machineId: spec.execution.machineId,
            ...(spec.audience.mode === 'all' ? { executionSnapshot: {
                groupPublicAtDispatch: true as const, machineId: spec.execution.machineId,
                permissionMode: spec.execution.permissionMode,
                allowedMarketplaceItemIds: [...spec.execution.allowedMarketplaceItemIds],
            } } : {}),
            sessionId: null,
            progressNote: null,
            summary: summary || null,
            error: errorText,
            deliverables: sanitizeDeliverables(input.deliverables),
            pendingApproval: null,
            approvalHistory: [],
            ...(idempotencyKey ? { externalKey: idempotencyKey } : {}),
            createdAt: rawStart,
            updatedAt: completedAt,
            completedAt,
        };
        // Note: intentionally do NOT advance `spec.triggers.schedule.lastRunAt`, which is strictly
        // the internal cron scheduler's dedup cursor (`cron.ts`); stats compute `lastRunAt` from `runs`.
        const nextRuns = [...state.runs, run].sort((a, b) => b.createdAt - a.createdAt);
        const trimmed = trimRunsTerminalFirst(nextRuns, nowMs);
        if (!trimmed.some((r) => r.id === run.id)) {
            throw new AccessError(409, 'external_run_outside_retention', '该历史补录时间早于当前台账保留窗口，无法写入');
        }
        state.runs = nextRuns; // writeFileState records the eviction timestamp.
        if (compositeKey) {
            const keysMap = { ...(state.externalRunKeys ?? {}), [compositeKey]: run.id };
            const allKeys = Object.keys(keysMap);
            if (allKeys.length > MAX_EXTERNAL_RUN_KEYS) {
                for (const oldKey of allKeys.slice(0, allKeys.length - MAX_EXTERNAL_RUN_KEYS)) {
                    delete keysMap[oldKey];
                }
            }
            state.externalRunKeys = keysMap;
        }
        state.updatedAt = nowMs;
        writeFileState(state);
        return { specialist: cloneSpecialist(spec), run: cloneRun(run), deduplicated: false };
    },

    // Claim and prebind in the same ledger write. A second request cannot take a running
    // session, nor can an older link jump past a later order on the same session.
    claimContinuation(runId: string, previousId: string, nowMs = Date.now()): SpecialistRun | null {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find(r => r.id === runId);
        const prior = state.runs.find(r => r.id === previousId);
        const spec = state.specialists.find(s => s.id === run?.specialistId);
        if (!run || run.status !== 'queued' || run.sessionId || !spec?.enabled || !prior?.sessionId
            || prior.specialistId !== run.specialistId || !TERMINAL_STATUSES.has(prior.status)
            || prior.triggerKind !== 'manual' || run.triggerKind !== 'manual'
            || prior.dingtalkGroupReplyTarget || run.dingtalkGroupReplyTarget
            || !prior.executionSnapshot?.inheritMember || !run.executionSnapshot?.inheritMember
            || (prior.executionSnapshot.dispatchedAgent && prior.executionSnapshot.dispatchedAgent !== spec.execution.agent)
            || !run.triggeredByAccountId || prior.triggeredByAccountId !== run.triggeredByAccountId
            || !prior.executionSnapshot.executionDigest || prior.executionSnapshot.executionDigest !== run.executionSnapshot.executionDigest
            || run.executionSnapshot.executionDigest !== executionDigest(spec)
            || state.runs.find(r => r.sessionId === prior.sessionId)?.id !== prior.id
            || state.runs.some(r => r.sessionId === prior.sessionId && ACTIVE_STATUSES.has(r.status))) return null;
        run.sessionId = prior.sessionId;
        run.updatedAt = state.updatedAt = nowMs;
        writeFileState(state);
        return cloneRun(run);
    },

    // Claim due retries synchronously before the first await. Only unbound,
    // still-queued orders may launch or change engines.
    updateQueued(runId: string, action: { engine: SpecialistAgent } | { retry: true } | { claim: true }, nowMs: number) {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find(r => r.id === runId);
        if (!run || run.status !== 'queued' || run.sessionId || !run.executionSnapshot) return null;
        if ('claim' in action) {
            if (!run.retryAt || run.retryAt > nowMs) return null;
            delete run.retryAt;
        } else if ('retry' in action) {
            const count = run.retryCount ?? 0;
            const delay = [15, 30, 60][count];
            if (!delay || run.retryAt) return null;
            run.retryCount = count + 1;
            run.retryAt = nowMs + delay * 1000;
            recordProgress(run, '宿主机暂不可达，' + delay + ' 秒后重试（' + run.retryCount + '/3）');
        } else {
            const spec = state.specialists.find(s => s.id === run.specialistId);
            if (!spec?.enabled || executionDigest(spec) !== run.executionSnapshot.executionDigest
                || !dispatchEngines(spec.execution).includes(action.engine)) return null;
            const previous = run.executionSnapshot.dispatchedAgent ?? spec.execution.agent;
            if (previous !== action.engine && action.engine !== run.executionSnapshot.requestedAgent) {
                run.recoveredDispatch = true;
                recordProgress(run, previous + ' 暂不可用，转至 ' + action.engine);
            }
            run.executionSnapshot.dispatchedAgent = action.engine;
        }
        state.updatedAt = run.updatedAt = nowMs;
        writeFileState(state);
        return cloneRun(run);
    },

    /** Pre-binds the pre-created specialist session ID BEFORE dispatching RPC so startup /start & /authorize succeed. */
    prebindRunSession(runId: string, sessionId: string, nowMs = Date.now()): SpecialistRun | null {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find((r) => r.id === runId);
        if (!run || TERMINAL_STATUSES.has(run.status)) return null;
        run.sessionId = sessionId.trim().slice(0, 191);
        run.updatedAt = nowMs;
        state.updatedAt = nowMs;
        writeFileState(state);
        return cloneRun(run);
    },

    /** Clears a pre-bound session ID when dispatch RPC fails before the session starts. */
    clearPreboundRunSession(runId: string, expectedSessionId: string, nowMs = Date.now()): void {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find((r) => r.id === runId);
        if (!run || run.status !== 'queued' || run.sessionId !== expectedSessionId) return;
        run.sessionId = null;
        run.updatedAt = nowMs;
        state.updatedAt = nowMs;
        writeFileState(state);
    },

    setPendingSteer(runId: string, text: string, nowMs: number) {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find(r => r.id === runId);
        if (!run || !ACTIVE_STATUSES.has(run.status) || text.length > 2000) return false;
        if (text) run.pendingSteer = text;
        else delete run.pendingSteer;
        state.updatedAt = run.updatedAt = nowMs;
        writeFileState(state);
        return true;
    },

    markRunDispatched(runId: string, sessionId: string, nowMs = Date.now()): SpecialistRun | null {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find((r) => r.id === runId);
        if (!run) return null;
        if (TERMINAL_STATUSES.has(run.status)) return cloneRun(run);
        run.sessionId = sessionId.trim().slice(0, 191);
        if (run.status === 'queued') {
            run.status = 'running';
            run.progressNote = '专员已接单执行中';
        }
        run.updatedAt = nowMs;
        state.updatedAt = nowMs;
        writeFileState(state);
        return cloneRun(run);
    },

    markRunDispatchFailed(runId: string, errorMessage: string, nowMs = Date.now()): SpecialistRun | null {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find((r) => r.id === runId);
        if (!run) return null;
        if (TERMINAL_STATUSES.has(run.status)) return cloneRun(run);
        run.sessionId = null;
        run.status = 'failed';
        run.error = scrubSpecialistText(errorMessage, 500, false) || '派发到执行宿主机失败';
        salvage(run);
        run.updatedAt = nowMs;
        run.completedAt = nowMs;
        state.updatedAt = nowMs;
        writeFileState(state);
        return cloneRun(run);
    },

    reportFromSession(input: {
        runId: string;
        sessionId: string;
        action: 'progress' | 'complete' | 'fail' | 'escalate';
        automatic?: boolean;
        checkpoint?: Omit<SpecialistCheckpoint, 'at'>;
        effectKey?: string;
        transient?: boolean;
        note?: string;
        summary?: string;
        error?: string;
        reason?: string;
        proposedAction?: string;
        deliverables?: SpecialistDeliverable[];
    }, nowMs = Date.now()): { run: SpecialistRun; specialist: DigitalSpecialist | null; duplicate?: true } {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find((r) => r.id === input.runId);
        if (!run) {
            throw new AccessError(404, 'specialist_run_not_found', '找不到对应的专员运行记录');
        }
        if (!run.sessionId || run.sessionId !== input.sessionId) {
            throw new AccessError(403, 'specialist_session_mismatch', '当前会话未绑定该专员运行记录，无权回传进度或结果');
        }
        if (TERMINAL_STATUSES.has(run.status)) {
            // Only acknowledge a replay from the same bound session with no change to the result.
            if (run.status === 'completed' && input.action === 'complete'
                && run.summary === scrubSpecialistText(input.summary, 1600, true)
                && JSON.stringify(mergeDeliverables(run.deliverables, input.deliverables)) === JSON.stringify(run.deliverables)) {
                return { run: cloneRun(run), specialist: null, duplicate: true };
            }
            throw new AccessError(409, 'specialist_run_terminal', '该专员运行已结束，不可重复提交状态');
        }
        if (run.status === 'needs_approval') {
            throw new AccessError(409, 'specialist_awaiting_approval', '该任务正在等待负责人审批，审批前不可推进或结单');
        }

        // Discard late content before it can enter the ledger, approvals or a subsequent room turn.
        if (specialistStore.roomBinding(run.id)?.expired) {
            const result = cancelRunInDraft(state, { runId: run.id, actorId: run.triggeredByAccountId,
                actorName: run.triggeredByName, note: '协同指令已过期' }, nowMs);
            writeFileState(state);
            return result;
        }
        if (input.transient && (input.action !== 'progress' || input.checkpoint || input.effectKey !== undefined || input.deliverables)) {
            throw new AccessError(400, 'invalid_transient_progress', '临时工具进度只能更新当前说明');
        }
        if (input.effectKey !== undefined || input.checkpoint !== undefined) {
            if (input.action !== 'progress') throw new AccessError(400, 'progress_only', '仅可在更新进度时记录检查点');
            if (input.effectKey !== undefined) {
                const key = EffectKeySchema.safeParse(input.effectKey);
                if (!key.success) throw new AccessError(400, 'invalid_effect_key', '幂等键格式无效');
                const keys = run.effectKeys ??= [];
                if (keys.includes(key.data)) return { run: cloneRun(run), specialist: null, duplicate: true };
                // Never evict an executed key: a later retry must still see it.
                if (keys.length >= 20) throw new AccessError(409, 'effect_keys_full', '本单已登记 20 个幂等键，请核对已有记录');
                keys.push(key.data);
            }
            if (input.checkpoint) {
                const cp = cleanCheckpoint(input.checkpoint, nowMs);
                if (!cp) throw new AccessError(400, 'invalid_checkpoint', '检查点格式无效');
                if (cp.id === 'published-files') {
                    const previous = run.checkpoints?.find(item => item.id === cp.id);
                    cp.artifactRefs = [...new Set([...(previous?.artifactRefs ?? []), ...(cp.artifactRefs ?? [])])]
                        .slice(0, MAX_DELIVERABLES_PER_RUN);
                }
                run.checkpoints = [...(run.checkpoints ?? []).filter(item => item.id !== cp.id), cp].slice(-6);
            }
        }
        if (input.deliverables && input.deliverables.length > 0) {
            run.deliverables = mergeDeliverables(run.deliverables, input.deliverables);
        }

        if (input.action === 'progress') {
            const note = scrubSpecialistText(input.note || input.checkpoint?.stage || (input.effectKey ? '已登记完成操作' : ''), 500, true);
            if (!note) throw new AccessError(400, 'progress_note_required', '回传进度时请提供简明进展说明');
            if (!input.transient) run.status = 'running';
            recordProgress(run, note, input.transient);
        } else if (input.action === 'complete') {
            const summary = scrubSpecialistText(input.summary, 1600, true);
            if (!summary) throw new AccessError(400, 'summary_required', '完成结单时请提供结论摘要');
            run.status = 'completed';
            delete run.progressNoteTransient;
            run.summary = summary;
            run.progressNote = null;
            run.error = null;
            run.completedAt = nowMs;
        } else if (input.action === 'fail') {
            const summary = redactCredentials(scrubSpecialistText(input.summary, 1600, true));
            const error = redactCredentials(scrubSpecialistText(input.error, 500, true));
            if (!error && !summary) throw new AccessError(400, 'error_required', '上报失败时请说明阻塞或失败原因');
            run.status = 'failed';
            run.error = error || null;
            if (summary) run.summary = summary;
            if (input.automatic && !summary) salvage(run);
            else clearTransientProgress(run);
            if (run.deliverables.some(item => item.kind === 'file')) run.partialResult = true;
            run.completedAt = nowMs;
        } else if (input.action === 'escalate') {
            const reason = scrubSpecialistText(input.reason, 400, true);
            const proposedAction = scrubSpecialistText(input.proposedAction, 800, true);
            if (!reason || !proposedAction) {
                throw new AccessError(400, 'escalation_details_required', '挂起审批需同时提供挂起原因与拟执行方案');
            }
            run.status = 'needs_approval';
            delete run.progressNoteTransient;
            run.progressNote = `等待负责人审批：${scrubSpecialistText(reason, 160, false)}`;
            run.pendingApproval = {
                id: `ap_${randomBytes(6).toString('hex')}`,
                reason,
                proposedAction,
                requestedAt: nowMs,
                resolvedAt: null,
                resolvedByAccountId: null,
                resolvedByName: null,
                decision: null,
                note: null,
            };
        }

        run.updatedAt = nowMs;
        state.updatedAt = nowMs;
        writeFileState(state);
        const specialist = state.specialists.find((s) => s.id === run.specialistId) ?? null;
        return { run: cloneRun(run), specialist: specialist ? cloneSpecialist(specialist) : null };
    },

    recordContinuationIssue(expected: SpecialistRun, confirmedUnsent: boolean, nowMs: number) {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find(r => r.id === expected.id);
        // A late transport failure must not overwrite progress, another approval or a terminal report.
        if (!run || run.status !== 'running' || run.sessionId !== expected.sessionId
            || run.progressNote !== expected.progressNote || run.updatedAt !== expected.updatedAt
            || run.approvalHistory[0]?.decision !== 'approved' || run.approvalHistory[0].id !== expected.approvalHistory[0]?.id) return null;
        if (confirmedUnsent) {
            run.error = '审批已通过，但续跑派发失败' + (run.pendingSteer ? '，补充要求未送达，请续跑时重新提交' : '');
            run.status = 'failed';
            run.completedAt = nowMs;
            salvage(run);
        } else {
            // The instruction may already be executing. Do not requeue it or mark a milestone.
            run.progressNote = UNCONFIRMED_CONTINUATION
                + (run.pendingSteer ? '。补充要求是否送达也需一并核验' : '');
        }
        delete run.pendingSteer;
        run.updatedAt = state.updatedAt = nowMs;
        writeFileState(state);
        return cloneRun(run);
    },

    applyApprovalDecision(input: {
        runId: string;
        approvalId: string;
        actorId: string;
        actorName: string;
        decision: 'approve' | 'reject';
        note?: string | null;
    }, nowMs = Date.now()): { run: SpecialistRun; specialist: DigitalSpecialist | null; resolvedApproval: SpecialistApprovalRecord } {
        const state = cloneFileState(readFileState(true));
        const run = state.runs.find((r) => r.id === input.runId);
        if (!run) {
            throw new AccessError(404, 'specialist_run_not_found', '找不到对应的专员运行记录');
        }
        if (run.status !== 'needs_approval' || !run.pendingApproval) {
            throw new AccessError(409, 'no_pending_approval', '该任务当前没有待处理的审批请求');
        }
        if (run.pendingApproval.id !== input.approvalId) {
            throw new AccessError(409, 'approval_id_mismatch', '该审批单已更新或已处理，请刷新后查看最新状态');
        }

        const resolved: SpecialistApprovalRecord = {
            ...run.pendingApproval,
            resolvedAt: nowMs,
            resolvedByAccountId: input.actorId,
            resolvedByName: scrubSpecialistText(input.actorName, 60, false) || input.actorId.slice(0, 8),
            decision: input.decision === 'approve' ? 'approved' : 'rejected',
            note: input.note ? scrubSpecialistText(input.note, 600, true) : null,
        };
        run.approvalHistory = [resolved, ...run.approvalHistory].slice(0, MAX_APPROVAL_HISTORY);
        run.pendingApproval = null;

        if (input.decision === 'approve') {
            run.status = 'running';
            run.progressNote = `负责人 ${resolved.resolvedByName} 已批准继续执行`;
        } else {
            run.status = 'cancelled';
            run.progressNote = null;
            run.error = resolved.note
                ? `负责人 ${resolved.resolvedByName} 已拒绝：${resolved.note}`
                : `负责人 ${resolved.resolvedByName} 已拒绝该操作，任务中止`;
            run.completedAt = nowMs;
        }
        run.updatedAt = nowMs;
        state.updatedAt = nowMs;
        writeFileState(state);
        const specialist = state.specialists.find((s) => s.id === run.specialistId) ?? null;
        return {
            run: cloneRun(run),
            specialist: specialist ? cloneSpecialist(specialist) : null,
            resolvedApproval: { ...resolved },
        };
    },

    cancelRun(input: {
        runId: string;
        actorId: string | null;
        actorName: string;
        note?: string | null;
    }, nowMs = Date.now()): { run: SpecialistRun; specialist: DigitalSpecialist | null } {
        const state = cloneFileState(readFileState(true));
        const result = cancelRunInDraft(state, input, nowMs);
        writeFileState(state);
        return result;
    },

    listLiveReadingRoomSpecialists(
        nowMs = Date.now(),
        viewer?: { accountId: string; role: AccountRole; audienceCtx?: AccountAudienceContext | null },
        includeUnlisted = false,
    ): LiveReadingRoomSpecialist[] {
        let data: StoredSpecialistsFile;
        try {
            data = readFileState(false);
        } catch {
            return [];
        }
        const visible = data.specialists.filter((s) =>
            s.enabled
            && (includeUnlisted || s.delivery.showInReadingRoom)
            && (!viewer || isSpecialistVisibleToAccount(s, viewer.accountId, viewer.role, viewer.audienceCtx)),
        );
        const items: LiveReadingRoomSpecialist[] = visible.map((spec) => {
            // Public visibility of the specialist does not publish a caller's run.
            const specRuns = data.runs.filter((r) => r.specialistId === spec.id
                && (!r.executionSnapshot?.inheritMember || (viewer && (r.triggeredByAccountId === viewer.accountId
                    || canAccountApproveSpecialist(spec, viewer.accountId, viewer.role)))));
            const stats = computeSpecialistStats(viewer ? specRuns.filter(r => !r.dingtalkGroupReplyTarget ||
                r.triggeredByAccountId === viewer.accountId || canAccountApproveSpecialist(spec, viewer.accountId, viewer.role)) : data.runs, spec.id, nowMs);
            const latestCompleted = specRuns.find((r) => r.status === 'completed' && r.summary);
            const latestDeliverable = specRuns.find((r) => r.deliverables.length > 0)?.deliverables[0] ?? null;
            const hasAutoSchedule = spec.triggers.schedule?.enabled === true || Boolean(spec.triggers.externalScheduleLabel);
            const status: LiveReadingRoomSpecialist['status'] = stats.pendingApprovals > 0
                ? 'needs_approval'
                : stats.activeRuns > 0
                    ? 'active'
                    : hasAutoSchedule || spec.triggers.webhook?.enabled
                        ? 'scheduled'
                        : 'standby';
            return {
                id: spec.id,
                badgeNumber: spec.badgeNumber,
                accessScope: deriveSpecialistAccessScope(spec.audience),
                businessLine: normalizeBusinessLine(spec.businessLine),
                samplePrompt: spec.samplePrompt ?? '',
                name: spec.name,
                role: spec.role,
                duty: spec.duty,
                icon: spec.icon,
                avatarFile: spec.avatarFile ?? null,
                posterFile: spec.posterFile ?? null,
                avatarUrl: spec.avatarFile ? `/v1/lmc/specialists/assets/${encodeURIComponent(spec.avatarFile)}` : null,
                posterUrl: spec.posterFile ? `/v1/lmc/specialists/assets/${encodeURIComponent(spec.posterFile)}` : null,
                status,
                runs7d: stats.runs7d,
                completed7d: stats.completed7d,
                activeRuns: stats.activeRuns,
                pendingApprovals: stats.pendingApprovals,
                triggers: {
                    manual: spec.triggers.manualEnabled,
                    schedule: hasAutoSchedule,
                    webhook: spec.triggers.webhook?.enabled === true,
                },
                lastRunAt: stats.lastRunAt,
                lastSummary: latestCompleted?.summary ? scrubSpecialistText(latestCompleted.summary, 160, false) : null,
                latestDeliverable: latestDeliverable ? { ...latestDeliverable } : null,
            };
        });
        items.sort((a, b) => {
            const rank = (s: LiveReadingRoomSpecialist) => (s.pendingApprovals > 0 ? 0 : s.activeRuns > 0 ? 1 : 2);
            const diff = rank(a) - rank(b);
            if (diff !== 0) return diff;
            if (b.runs7d !== a.runs7d) return b.runs7d - a.runs7d;
            return (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0);
        });
        return items;
    },

    setSpecialistServiceAccountId(specialistId: string, accountId: string, nowMs = Date.now()): DigitalSpecialist | null {
        const cleanAcct = accountId.trim();
        if (!SAFE_ACCOUNT_ID_RE.test(cleanAcct)) return null;
        const state = cloneFileState(readFileState(true));
        const spec = state.specialists.find((s) => s.id === specialistId);
        if (!spec) return null;
        if (spec.serviceAccountId === cleanAcct) {
            return cloneSpecialist(spec);
        }
        spec.serviceAccountId = cleanAcct;
        spec.updatedAt = Math.max(nowMs, spec.updatedAt + 1);
        state.updatedAt = spec.updatedAt;
        writeFileState(state);
        return cloneSpecialist(spec);
    },

    listRunsForSourceSession(sessionId: string): SpecialistRun[] {
        if (!sessionId) return [];
        try {
            const data = readFileState(false);
            return data.runs
                .filter((r) => r.sourceSessionId === sessionId)
                .map(cloneRun);
        } catch {
            return [];
        }
    },
};
