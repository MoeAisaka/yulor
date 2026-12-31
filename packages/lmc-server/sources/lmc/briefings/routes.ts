import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isPendingApprovalBlocked, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE } from '../access/pendingApproval';
import { AccessError, type AccountRole } from '../access/policy';
import { parseRuntimeScope } from '../access/runtimeScope';
import {
    MAX_BRIEFING_ASSET_BASE64_LEN,
    readBriefingAssetFile,
    SAFE_BRIEFING_ASSET_NAME_RE,
    saveBriefingAssetFromBase64,
} from './assets';
import {
    BRIEFING_ISSUE_ID_RE,
    BriefingBackdropSchema,
    BriefingDmLinkHintSchema,
    BriefingIssuePatchInputSchema,
    BriefingIssueUpsertInputSchema,
    ExecutiveHomeConfigSchema,
    SAFE_LINKED_RESOURCE_ID_RE,
    briefingStore,
    toClientBriefingIssue,
    type ClientExecutiveHomeConfig,
    type ExecutiveHomeConfig,
} from './store';
import {
    recordPushedInfraTelemetry,
} from './executiveHomeRuntime';
import {
    buildQuickAskContextPack,
    type QuickAskFocusKind,
    type QuickAskResourceExcerpt,
} from './quickAskContext';

import type { LiveReadingRoomSpecialist } from '../specialists/types';
import type { ClientNativeResource, ExecutiveResourceDeck } from '../resourceHub/nativeStore';
import type { DingtalkSendResult } from '../access/dingtalk/botReply';
import {
    SHARED_KNOWLEDGE_UNIT_TYPES,
    type SharedKnowledgeOverview,
    type SharedKnowledgeQueryResult,
    type SharedKnowledgeUnitType,
} from './sharedKnowledge';
import type { UsageRoleCategoryId, UsageSummaryResponse } from './memberUsageSummary';

export interface BriefingDmTarget {
    accountId: string;
    displayName: string;
    department: string | null;
    dingtalkUserId: string;
    isExecutive: boolean;
}

export interface BriefingDingtalkDmDeps {
    isAvailable: () => boolean;
    listTargets: () => Promise<BriefingDmTarget[]>;
    uploadImage: (input: {
        fileName: string;
        mimeType: string;
        bytes: Uint8Array;
    }) => Promise<{ ok: true; mediaId: string } | { ok: false; code?: string }>;
    sendMarkdown: (input: {
        userId: string;
        title: string;
        text: string;
    }) => Promise<DingtalkSendResult>;
}

export interface QuickAskWarmResult {
    mode: 'cluster' | 'client_owned';
    sessionId: string | null;
    reused: boolean;
    ready: boolean;
    engine?: 'agy' | 'claude' | 'codex';
    modelMode?: string | null;
    effortLevel?: string | null;
}

export interface BriefingRouteDeps {
    origin?: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind?: string; extras?: unknown } | null>;
    loadAccountRole: (userId: string) => Promise<{ id: string; role: AccountRole; enabled: boolean } | null>;
    isExecutiveBriefingEnabled: (accountId: string) => boolean;
    isBriefingsAdmin?: (accountId: string) => boolean;
    listQuickAskMcpHints?: (viewer: { accountId: string; role: AccountRole }) => Promise<Array<{ serverName: string; name: string; waitLabel: string }>>;
    listMemberNames?: () => Promise<Record<string, string>>;
    specialistMetrics?: (visible: LiveReadingRoomSpecialist[]) => Promise<{
        activeSpecialists: number; runs7d: number; completed7d: number; failed7d: number; tokens7d: number; cost7d: number;
    }>;
    listLiveSpecialists?: (viewer: { accountId: string; role: AccountRole }) => LiveReadingRoomSpecialist[] | Promise<LiveReadingRoomSpecialist[]>;
    getSharedKnowledgeOverview?: () => Promise<SharedKnowledgeOverview>;
    querySharedKnowledge?: (opts: {
        q?: string;
        unitType?: SharedKnowledgeUnitType;
        limit?: number;
        forceRefresh?: boolean;
    }) => Promise<SharedKnowledgeQueryResult>;
    getExecutiveResourceDeck?: (viewer: { accountId: string; role: AccountRole; isExecutive: boolean }) => Promise<ExecutiveResourceDeck>;
    resolveLinkedResources?: (
        resourceIds: readonly string[],
        viewer: { accountId: string; role: AccountRole; isExecutive: boolean },
    ) => Promise<ClientNativeResource[]>;
    readResourceExcerpt?: (
        resourceId: string,
        viewer: { accountId: string; role: AccountRole; isExecutive: boolean },
    ) => Promise<QuickAskResourceExcerpt | null>;
    quickAskSession?: {
        warm: (input: {
            accountId: string;
            role: AccountRole;
            engine?: 'agy' | 'claude' | 'codex';
            forceNew?: boolean;
        }) => Promise<QuickAskWarmResult>;
    };
    hydrateExecutiveHome?: (config: ExecutiveHomeConfig) => Promise<ClientExecutiveHomeConfig>;
    getMemberUsageSummary?: (opts: {
        days: number;
        tzOffsetMinutes: number;
        deptId?: string;
        roleCategory?: UsageRoleCategoryId;
        accountId?: string;
        q?: string;
    }) => Promise<UsageSummaryResponse>;
    checkCoreResourcesAndAlert?: (opts?: { force?: boolean }) => Promise<{
        checkedCount: number;
        issues: Array<{ id: string; status: string; name?: string; url?: string; detail?: string }>;
        alertSent: boolean;
        skippedReason?: string;
    }>;
    dingtalkDm?: BriefingDingtalkDmDeps;
    audit?: (entry: { actorId: string; targetId: string; action: string; after?: Record<string, unknown> }) => Promise<void>;
}

interface BriefingActor {
    id: string;
    role: AccountRole;
    canView: boolean;
    canManage: boolean;
    isExecutiveDefault: boolean;
}

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_BUCKETS = 4000;

function createRateLimiter() {
    const buckets = new Map<string, { count: number; resetAt: number }>();
    return (key: string, limit: number): void => {
        const now = Date.now();
        const cur = buckets.get(key);
        if (!cur || cur.resetAt <= now) {
            if (buckets.size >= RATE_MAX_BUCKETS) {
                for (const [k, v] of buckets) {
                    if (v.resetAt <= now) buckets.delete(k);
                }
                if (buckets.size >= RATE_MAX_BUCKETS) buckets.clear();
            }
            buckets.set(key, { count: 1, resetAt: now + RATE_WINDOW_MS });
            return;
        }
        cur.count += 1;
        if (cur.count > limit) {
            throw new AccessError(429, 'rate_limited', '操作过于频繁，请稍后再试');
        }
    };
}

function bearer(req: FastifyRequest): string | null {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return null;
    return header.slice(7).trim() || null;
}

const UploadAssetBodySchema = z.object({
    dataUrl: z.string().min(16).max(MAX_BRIEFING_ASSET_BASE64_LEN),
}).strict();

const UpdateBriefingSettingsBodySchema = z.object({
    backdrop: BriefingBackdropSchema.nullable().optional(),
    dmLinkHint: BriefingDmLinkHintSchema.nullable().optional(),
    executiveHome: ExecutiveHomeConfigSchema.nullable().optional(),
}).strict().refine((v) => 'backdrop' in v || 'dmLinkHint' in v || 'executiveHome' in v, {
    message: '至少需要提供一个设置项',
});

const PushInfraTelemetryBodySchema = z.object({
    servers: z.array(z.object({
        serverId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
        cpuPercent: z.number().min(0).max(100).nullable().optional(),
        ramPercent: z.number().min(0).max(100).nullable().optional(),
        diskPercent: z.number().min(0).max(100).nullable().optional(),
        status: z.enum(['online', 'degraded', 'offline']).optional(),
        checkedAt: z.number().int().min(0).optional(),
    }).strict()).min(1).max(64),
}).strict();

const QuickAskContextBodySchema = z.object({
    question: z.string().trim().min(1).max(2_000),
    issueId: z.string().regex(BRIEFING_ISSUE_ID_RE).optional(),
    resourceId: z.string().trim().regex(SAFE_LINKED_RESOURCE_ID_RE).optional(),
    focusKind: z.enum(['pending', 'issue', 'knowledge', 'staff', 'optimize', 'general']).optional(),
    lang: z.enum(['zh', 'en']).optional(),
}).strict();

const QuickAskWarmBodySchema = z.object({
    engine: z.enum(['agy', 'claude', 'codex']).optional(),
    forceNew: z.boolean().optional(),
}).strict();

const SendBriefingDmBodySchema = z.object({
    recipientAccountIds: z.array(z.string().trim().min(1).max(191).regex(/^[A-Za-z0-9._:@/-]+$/)).min(1).max(30),
    note: z.string().trim().max(300).optional(),
    includeCover: z.boolean().optional(),
}).strict();

const DM_SEND_CONCURRENCY = 3;

function cleanBriefingMdInline(raw: string, maxChars: number): string {
    const clean = raw
        .replace(/[\r\n\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/[\[\]()<>`*_~|\\]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return Array.from(clean).slice(0, maxChars).join('').trim();
}

function buildBriefingDmMarkdown(input: {
    issueNumber: string;
    periodLabel: string;
    title: string;
    subtitle?: string;
    kpis: ReadonlyArray<{ label: string; value: string; unit?: string; sub?: string }>;
    note?: string;
    coverMediaId: string | null;
    issueUrl: string | null;
    dmLinkHint?: string | null;
}): { title: string; text: string } {
    const num = /^\d+$/.test(input.issueNumber.trim()) ? `NO. ${input.issueNumber.trim()}` : cleanBriefingMdInline(input.issueNumber, 24);
    const safeTitle = cleanBriefingMdInline(input.title, 80) || 'Yulor 周报';
    const cardTitle = Array.from(`${num} · ${safeTitle}`).slice(0, 64).join('').trim();
    const blocks: string[] = [];
    if (input.coverMediaId) {
        blocks.push(`![${safeTitle}](${input.coverMediaId})`);
    }
    blocks.push(`### ${num} · ${safeTitle}\n${cleanBriefingMdInline(input.periodLabel, 40)}${input.subtitle ? `\n\n${cleanBriefingMdInline(input.subtitle, 160)}` : ''}`);
    if (input.note) {
        const quoted = input.note.replace(/\r\n?/g, '\n').trim().split('\n').map((l) => `> ${l.trim()}`).join('\n');
        if (quoted) blocks.push(quoted);
    }
    if (input.kpis.length > 0) {
        const lines = input.kpis.slice(0, 4).map((k) => {
            const label = cleanBriefingMdInline(k.label, 40) || '指标';
            const value = cleanBriefingMdInline(k.value, 24);
            const unit = k.unit ? cleanBriefingMdInline(k.unit, 16) : '';
            const sub = k.sub ? cleanBriefingMdInline(k.sub, 64) : '';
            const val = `${value}${unit ? ` ${unit}` : ''}`.trim();
            const extra = sub ? ` · ${sub}` : '';
            return `- **${label}**：${val}${extra}`;
        });
        blocks.push(lines.join('\n'));
    }
    if (input.issueUrl) {
        const cleanHint = input.dmLinkHint ? cleanBriefingMdInline(input.dmLinkHint, 48) : '';
        const linkLabel = cleanHint ? `进入专属决策台（${cleanHint}）` : '进入专属决策台';
        blocks.push(`[${linkLabel}](${input.issueUrl})`);
    }
    return { title: cardTitle, text: blocks.join('\n\n') };
}

async function prepareDingtalkCoverImage(filename: string): Promise<{ fileName: string; mimeType: string; bytes: Uint8Array } | null> {
    const asset = readBriefingAssetFile(filename);
    if (!asset) return null;
    if (asset.mimeType === 'image/png' || asset.mimeType === 'image/jpeg') {
        return { fileName: filename, mimeType: asset.mimeType, bytes: asset.buffer };
    }
    if (asset.mimeType === 'image/webp') {
        try {
            const { default: sharp } = await import('sharp');
            const jpegBuf = await sharp(asset.buffer, { limitInputPixels: 40_000_000 })
                .resize({ width: 1600, withoutEnlargement: true })
                .jpeg({ quality: 88 })
                .toBuffer();
            const jpgName = filename.replace(/\.webp$/i, '.jpg');
            return { fileName: jpgName, mimeType: 'image/jpeg', bytes: jpegBuf };
        } catch {
            return null;
        }
    }
    return null;
}

function describeBriefingDmFailure(result: DingtalkSendResult): { code: string; message: string } {
    if (result.ok) return { code: '', message: '' };
    if (result.stage === 'token') return { code: 'dingtalk_token_failed', message: '钉钉凭证获取失败，请稍后重试' };
    if (result.stage === 'network') return { code: 'dingtalk_network_error', message: '连接钉钉服务超时，请稍后重试' };
    if (result.code === 'invalid_staff') return { code: 'dingtalk_invalid_staff', message: '收件人钉钉账号无效或不在通讯录内' };
    if (result.code === 'flow_controlled') return { code: 'dingtalk_flow_controlled', message: '触发钉钉发送频控，请稍后重试' };
    return { code: result.code ? `dingtalk_${result.code}`.slice(0, 64) : 'dingtalk_delivery_failed', message: '钉钉私发投递失败，请稍后重试' };
}

async function runWithConcurrency<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (true) {
            const idx = cursor;
            cursor += 1;
            if (idx >= items.length) return;
            results[idx] = await worker(items[idx]);
        }
    });
    await Promise.all(runners);
    return results;
}

const KnowledgeQuerySchema = z.object({
    q: z.string().max(120).optional(),
    unitType: z.enum(SHARED_KNOWLEDGE_UNIT_TYPES).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    refresh: z.enum(['0', '1', 'false', 'true']).optional(),
});

const UsageSummaryQuerySchema = z.object({
    days: z.coerce.number().int().min(7).max(30).default(14),
    tzOffsetMinutes: z.coerce.number().int().min(-720).max(840).default(-480),
    deptId: z.string().trim().max(80).optional(),
    roleCategory: z.enum(['engineering', 'product_ops', 'content_design', 'management', 'other']).optional(),
    accountId: z.string().trim().max(191).optional(),
    q: z.string().trim().max(64).optional(),
});

const EMPTY_SHARED_KNOWLEDGE_OVERVIEW: SharedKnowledgeOverview = {
    enabled: false,
    degraded: false,
    totalCount: 0,
    updatedAt: null,
    unitTypes: [],
    featured: [],
};

const EMPTY_SHARED_KNOWLEDGE_RESULT: SharedKnowledgeQueryResult = {
    enabled: false,
    degraded: false,
    totalCount: 0,
    matchedCount: 0,
    updatedAt: null,
    unitTypes: [],
    items: [],
};

export function registerBriefingRoutes(app: FastifyInstance<any, any, any, any>, deps: BriefingRouteDeps): void {
    const checkRateLimit = createRateLimiter();

    const loadActor = async (req: FastifyRequest): Promise<BriefingActor> => {
        const token = bearer(req);
        if (!token) throw new AccessError(401, 'unauthorized', '请先登录');
        const verified = await deps.verifyToken(token);
        if (!verified) throw new AccessError(401, 'unauthorized', '登录凭证已失效，请重新登录');
        // Strictly Web/Device tokens only; Agent session tokens may never read or publish Yulor Reading Room briefings.
        if (verified.kind === 'session' || parseRuntimeScope(verified.extras)) {
            throw new AccessError(403, 'session_token_forbidden', 'Yulor 决策台接口仅限网页与设备端调用');
        }
        const acct = await deps.loadAccountRole(verified.userId);
        if (!acct || !acct.enabled) throw new AccessError(403, 'account_disabled', '当前账号已被禁用或不存在');
        if (acct.role !== 'admin' && await isPendingApprovalBlocked(acct.id, async () => acct.role)) {
            throw new AccessError(403, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE);
        }
        const isExecutiveDefault = acct.role === 'admin' || acct.role === 'executive' || deps.isExecutiveBriefingEnabled(acct.id);
        const canManage = acct.role === 'admin' || Boolean(deps.isBriefingsAdmin?.(acct.id));
        const canView = canManage || isExecutiveDefault;
        return {
            id: acct.id,
            role: acct.role,
            canView,
            canManage,
            isExecutiveDefault,
        };
    };

    const requireViewer = async (req: FastifyRequest): Promise<BriefingActor> => {
        const actor = await loadActor(req);
        if (!actor.canView) {
            throw new AccessError(403, 'briefings_forbidden', '当前账号未开通 Yulor 决策台访问权限');
        }
        return actor;
    };

    const requireAdmin = async (req: FastifyRequest): Promise<BriefingActor> => {
        const actor = await loadActor(req);
        if (!actor.canManage) {
            throw new AccessError(403, 'admin_only', '仅管理员可执行简报发布与管理操作');
        }
        return actor;
    };

    app.register(async (scope) => {
        if (deps.origin) {
            scope.addHook('onRequest', async (req, reply) => {
                if (req.headers.origin && req.headers.origin !== deps.origin) {
                    return reply.code(403).send({ error: 'invalid_origin', message: '请求来源无效' });
                }
            });
        }

        scope.setErrorHandler((err, _req, reply) => {
            if (err instanceof AccessError) {
                return reply.code(err.status).send({ error: err.message, code: err.code });
            }
            if (err instanceof z.ZodError) {
                const first = err.issues[0];
                return reply.code(400).send({
                    error: first ? `${first.path.join('.') || 'body'}: ${first.message}` : '参数校验失败',
                    code: 'invalid_input',
                });
            }
            const statusCode = typeof (err as { statusCode?: unknown })?.statusCode === 'number'
                ? (err as { statusCode: number }).statusCode
                : null;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({
                    error: (err instanceof Error && err.message) ? err.message : '请求参数无效',
                    code: typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : 'bad_request',
                });
            }
            return reply.code(500).send({ error: '简报服务暂时不可用', code: 'internal_error' });
        });

        scope.get('/v1/lmc/briefings/overview', async (req, reply) => {
            const actor = await requireViewer(req);
            reply.header('Cache-Control', 'no-store');
            const memberNames = actor.canManage && deps.listMemberNames
                ? await deps.listMemberNames().catch(() => ({}))
                : undefined;
            const rawIssues = briefingStore.listIssues({ includeDrafts: actor.canManage });
            const issues = rawIssues.map((it) => toClientBriefingIssue(it, {
                viewerId: actor.id,
                canManage: actor.canManage,
                memberNames,
            }));
            const latestPublished = issues.find((it) => it.status === 'published') ?? issues[0] ?? null;
            const unreadCount = briefingStore.countUnread(actor.id, actor.canManage);
            const liveSpecialists = deps.listLiveSpecialists
                ? await Promise.resolve(deps.listLiveSpecialists({ accountId: actor.id, role: actor.role })).catch(() => [])
                : [];
            const isExecutiveViewer = actor.role === 'admin' || actor.role === 'executive' || actor.isExecutiveDefault;
            const rawExecutiveHome = briefingStore.getExecutiveHome();
            const [sharedKnowledge, resourceDeck, quickAskMcpHints, executiveHome] = await Promise.all([
                deps.getSharedKnowledgeOverview
                    ? deps.getSharedKnowledgeOverview().catch(() => EMPTY_SHARED_KNOWLEDGE_OVERVIEW)
                    : Promise.resolve(EMPTY_SHARED_KNOWLEDGE_OVERVIEW),
                deps.getExecutiveResourceDeck
                    ? deps.getExecutiveResourceDeck({
                        accountId: actor.id,
                        role: actor.role,
                        isExecutive: isExecutiveViewer,
                    }).catch(() => undefined)
                    : Promise.resolve(undefined),
                deps.listQuickAskMcpHints
                    ? deps.listQuickAskMcpHints({ accountId: actor.id, role: actor.role }).catch(() => [])
                    : Promise.resolve([]),
                rawExecutiveHome
                    ? (deps.hydrateExecutiveHome
                        ? deps.hydrateExecutiveHome(rawExecutiveHome).catch(() => null)
                        : Promise.resolve(null))
                    : Promise.resolve(null),
            ]);
            // Fire-and-forget core resource health audit (server enforces cooldown so overview stays fast).
            if (rawExecutiveHome && rawExecutiveHome.defaultPinnedResourceIds.length > 0 && deps.checkCoreResourcesAndAlert) {
                void deps.checkCoreResourcesAndAlert({ force: false }).catch(() => {});
            }
            return {
                canView: actor.canView,
                canManage: actor.canManage,
                isExecutiveDefault: actor.isExecutiveDefault,
                unreadCount,
                latestIssue: latestPublished,
                issues,
                liveSpecialists,
                specialistMetrics: isExecutiveViewer && deps.specialistMetrics
                    ? await deps.specialistMetrics(liveSpecialists).catch(() => null) : null,
                sharedKnowledge,
                backdrop: briefingStore.getBackdrop(),
                ...(actor.canManage ? { dmLinkHint: briefingStore.getDmLinkHint() } : {}),
                ...(quickAskMcpHints.length > 0 ? { quickAskMcpHints } : {}),
                ...(resourceDeck ? { resourceDeck } : {}),
                ...(executiveHome ? { executiveHome } : {}),
            };
        });

        // Deterministic fast evidence pack for Reading Room Quick Ask (200ms parallel local/LAN fetch
        // so the model answers in a single turn without multi-round tool calls).
        scope.post('/v1/lmc/briefings/quick-ask/context', { bodyLimit: 16 * 1024 }, async (req, reply) => {
            const actor = await loadActor(req);
            checkRateLimit(`quick-ask-ctx:${actor.id}`, 60);
            reply.header('Cache-Control', 'no-store');
            const body = QuickAskContextBodySchema.parse(req.body ?? {});
            const viewerOpts = { canManage: actor.canManage, canViewAllBriefings: actor.canView };
            const isExecutiveViewer = actor.role === 'admin' || actor.role === 'executive' || actor.isExecutiveDefault;
            const resViewer = { accountId: actor.id, role: actor.role, isExecutive: isExecutiveViewer };

            let issue = body.issueId ? briefingStore.getIssue(body.issueId) : null;
            if (issue && !briefingStore.isIssueVisibleToViewer(issue, viewerOpts)) {
                issue = null;
            }
            if (!actor.canView) {
                if (!issue) {
                    throw new AccessError(403, 'briefings_forbidden', '当前账号未开通 Yulor 决策台访问权限');
                }
                const allowedResourceIds = new Set(issue.linkedResourceIds ?? []);
                const linkedResources = deps.resolveLinkedResources && allowedResourceIds.size > 0
                    ? await deps.resolveLinkedResources(issue.linkedResourceIds, resViewer).catch(() => [])
                    : [];
                const focusedResource = body.resourceId && allowedResourceIds.has(body.resourceId) && deps.readResourceExcerpt
                    ? await deps.readResourceExcerpt(body.resourceId, resViewer).catch(() => null)
                    : null;
                const built = await buildQuickAskContextPack({
                    question: body.question,
                    lang: body.lang,
                    focusKind: body.focusKind as QuickAskFocusKind | undefined,
                    viewer: { accountId: actor.id, role: actor.role, canViewAllBriefings: false, canManage: false },
                    issue,
                    linkedResources,
                    focusedResource,
                });
                return { ok: true, ...built };
            }

            if (!issue) {
                issue = briefingStore.listIssues({ includeDrafts: false })[0] ?? null;
            }
            const rawExecutiveHome = briefingStore.getExecutiveHome();
            const [linkedResources, resourceDeck, sharedKnowledgeOverview, focusedResource, executiveHome] = await Promise.all([
                deps.resolveLinkedResources && issue && issue.linkedResourceIds.length > 0
                    ? deps.resolveLinkedResources(issue.linkedResourceIds, resViewer).catch(() => [])
                    : Promise.resolve([]),
                deps.getExecutiveResourceDeck
                    ? deps.getExecutiveResourceDeck(resViewer).catch(() => null)
                    : Promise.resolve(null),
                deps.getSharedKnowledgeOverview
                    ? deps.getSharedKnowledgeOverview().catch(() => null)
                    : Promise.resolve(null),
                body.resourceId && deps.readResourceExcerpt
                    ? deps.readResourceExcerpt(body.resourceId, resViewer).catch(() => null)
                    : Promise.resolve(null),
                rawExecutiveHome && deps.hydrateExecutiveHome
                    ? deps.hydrateExecutiveHome(rawExecutiveHome).catch(() => null)
                    : Promise.resolve(null),
            ]);
            const liveSpecialists = deps.listLiveSpecialists
                ? await Promise.resolve(deps.listLiveSpecialists({ accountId: actor.id, role: actor.role })).catch(() => [])
                : [];
            const built = await buildQuickAskContextPack({
                question: body.question,
                lang: body.lang,
                focusKind: body.focusKind as QuickAskFocusKind | undefined,
                viewer: { accountId: actor.id, role: actor.role, canViewAllBriefings: true, canManage: actor.canManage },
                issue,
                linkedResources,
                resourceDeck,
                focusedResource,
                readResourceExcerpt: deps.readResourceExcerpt
                    ? (rid) => deps.readResourceExcerpt!(rid, resViewer).catch(() => null)
                    : undefined,
                sharedKnowledgeOverview,
                querySharedKnowledge: deps.querySharedKnowledge
                    ? (q, limit) => deps.querySharedKnowledge!({ q, limit }).catch(() => null)
                    : undefined,
                liveSpecialists,
                executiveHome,
            });
            return { ok: true, ...built };
        });

        const warmInFlight = new Map<string, { promise: Promise<QuickAskWarmResult>; forceNew: boolean }>();
        scope.post('/v1/lmc/briefings/quick-ask/warm', { bodyLimit: 4 * 1024 }, async (req, reply) => {
            const actor = await loadActor(req);
            checkRateLimit(`quick-ask-warm:${actor.id}`, 30);
            reply.header('Cache-Control', 'no-store');
            const body = QuickAskWarmBodySchema.parse(req.body ?? {});
            if (!deps.quickAskSession) {
                return { mode: 'client_owned' as const, sessionId: null, reused: false, ready: false };
            }
            const wantForceNew = body.forceNew === true;
            const existing = warmInFlight.get(actor.id);
            if (existing && (!wantForceNew || existing.forceNew)) {
                return await existing.promise;
            }
            const work = deps.quickAskSession.warm({
                accountId: actor.id,
                role: actor.role,
                engine: body.engine,
                forceNew: wantForceNew,
            });
            warmInFlight.set(actor.id, { promise: work, forceNew: wantForceNew });
            try {
                return await work;
            } finally {
                if (warmInFlight.get(actor.id)?.promise === work) warmInFlight.delete(actor.id);
            }
        });

        scope.get('/v1/lmc/briefings/knowledge', async (req, reply) => {
            const actor = await requireViewer(req);
            checkRateLimit(`knowledge:${actor.id}`, 60);
            reply.header('Cache-Control', 'no-store');
            const parsed = KnowledgeQuerySchema.parse(req.query ?? {});
            const wantRefresh = actor.canManage && (parsed.refresh === '1' || parsed.refresh === 'true');
            if (wantRefresh) {
                checkRateLimit(`knowledge-refresh:${actor.id}`, 10);
            }
            if (!deps.querySharedKnowledge) {
                return EMPTY_SHARED_KNOWLEDGE_RESULT;
            }
            return deps.querySharedKnowledge({
                q: parsed.q,
                unitType: parsed.unitType,
                limit: parsed.limit,
                forceRefresh: wantRefresh,
            });
        });

        scope.get('/v1/lmc/briefings/usage-summary', async (req, reply) => {
            const actor = await requireViewer(req);
            checkRateLimit(`usage-summary:${actor.id}`, 60);
            reply.header('Cache-Control', 'no-store');
            const parsed = UsageSummaryQuerySchema.parse(req.query ?? {});
            if (!deps.getMemberUsageSummary) {
                throw new AccessError(503, 'usage_summary_unavailable', '成员使用情况汇总服务暂未就绪');
            }
            return deps.getMemberUsageSummary({
                days: parsed.days,
                tzOffsetMinutes: parsed.tzOffsetMinutes,
                ...(parsed.deptId ? { deptId: parsed.deptId } : {}),
                ...(parsed.roleCategory ? { roleCategory: parsed.roleCategory } : {}),
                ...(parsed.accountId ? { accountId: parsed.accountId } : {}),
                ...(parsed.q ? { q: parsed.q } : {}),
            });
        });

        // All active members: list published issues marked `audience === 'all'` so the team-wide
        // Resource Center can surface weekly reports without opening executive Reading Room data.
        scope.get('/v1/lmc/briefings/public-issues', async (req, reply) => {
            const actor = await loadActor(req);
            reply.header('Cache-Control', 'no-store');
            const rawIssues = briefingStore.listIssues({ includeDrafts: false })
                .filter((it) => (it.audience ?? 'executives') === 'all');
            const issues = rawIssues.map((it) => toClientBriefingIssue(it, {
                viewerId: actor.id,
                canManage: false,
            }));
            return {
                canViewLounge: actor.canView,
                issues,
            };
        });

        scope.get('/v1/lmc/briefings/issues/:id', async (req, reply) => {
            const actor = await loadActor(req);
            reply.header('Cache-Control', 'no-store');
            const id = String((req.params as { id?: string })?.id ?? '');
            if (!BRIEFING_ISSUE_ID_RE.test(id)) {
                throw new AccessError(400, 'invalid_issue_id', '期号 ID 格式无效');
            }
            const issue = briefingStore.getIssue(id);
            const visible = issue
                ? briefingStore.isIssueVisibleToViewer(issue, {
                    canManage: actor.canManage,
                    canViewAllBriefings: actor.canView,
                })
                : false;
            if (!issue || !visible) {
                throw new AccessError(404, 'briefing_not_found', '找不到该期简报');
            }
            const [memberNames, linkedResources] = await Promise.all([
                actor.canManage && deps.listMemberNames
                    ? deps.listMemberNames().catch(() => ({}))
                    : Promise.resolve(undefined),
                deps.resolveLinkedResources && (issue.linkedResourceIds?.length ?? 0) > 0
                    ? deps.resolveLinkedResources(issue.linkedResourceIds, {
                        accountId: actor.id,
                        role: actor.role,
                        isExecutive: actor.role === 'admin' || actor.role === 'executive' || actor.isExecutiveDefault,
                    }).catch(() => [])
                    : Promise.resolve([]),
            ]);
            return {
                canViewLounge: actor.canView,
                canManage: actor.canManage,
                issue: toClientBriefingIssue(issue, {
                    viewerId: actor.id,
                    canManage: actor.canManage,
                    memberNames,
                    linkedResources,
                }),
            };
        });

        scope.post('/v1/lmc/briefings/issues/:id/read', async (req, reply) => {
            const actor = await loadActor(req);
            checkRateLimit(`read:${actor.id}`, 120);
            reply.header('Cache-Control', 'no-store');
            const id = String((req.params as { id?: string })?.id ?? '');
            const receipt = briefingStore.markIssueRead(id, actor.id, {
                canManage: actor.canManage,
                canViewAllBriefings: actor.canView,
            });
            const unreadCount = actor.canView ? briefingStore.countUnread(actor.id, actor.canManage) : 0;
            return {
                ok: true,
                readAt: receipt.readAt,
                openCount: receipt.openCount,
                unreadCount,
            };
        });

        scope.get('/v1/lmc/briefings/assets/:filename', async (req, reply) => {
            const actor = await loadActor(req);
            const filename = String((req.params as { filename?: string })?.filename ?? '');
            if (!SAFE_BRIEFING_ASSET_NAME_RE.test(filename)) {
                throw new AccessError(400, 'invalid_briefing_asset', '图片资源文件名无效');
            }
            if (!briefingStore.isAssetAccessibleToViewer(filename, {
                canManage: actor.canManage,
                canViewAllBriefings: actor.canView,
            })) {
                throw new AccessError(404, 'briefing_asset_not_found', '找不到该图片资源');
            }
            const asset = readBriefingAssetFile(filename);
            if (!asset) {
                throw new AccessError(404, 'briefing_asset_not_found', '找不到该图片资源');
            }
            reply.header('Content-Type', asset.mimeType);
            reply.header('X-Content-Type-Options', 'nosniff');
            reply.header('Content-Security-Policy', "sandbox; default-src 'none'");
            reply.header('Cache-Control', 'private, max-age=3600');
            return reply.send(asset.buffer);
        });

        scope.get('/v1/lmc/briefings/admin/dm-targets', async (req, reply) => {
            const actor = await requireAdmin(req);
            reply.header('Cache-Control', 'no-store');
            if (!deps.dingtalkDm || !deps.dingtalkDm.isAvailable()) {
                return { available: false, colleagues: [] };
            }
            const targets = await deps.dingtalkDm.listTargets();
            return {
                available: true,
                colleagues: targets.map((t) => ({
                    accountId: t.accountId,
                    displayName: t.displayName,
                    department: t.department,
                    isSelf: t.accountId === actor.id,
                    isExecutive: t.isExecutive,
                })),
            };
        });

        scope.post('/v1/lmc/briefings/admin/issues/:id/send-dm', { bodyLimit: 32 * 1024 }, async (req, reply) => {
            const actor = await requireAdmin(req);
            checkRateLimit(`send-dm:${actor.id}`, 15);
            reply.header('Cache-Control', 'no-store');
            const id = String((req.params as { id?: string })?.id ?? '');
            if (!BRIEFING_ISSUE_ID_RE.test(id)) {
                throw new AccessError(400, 'invalid_issue_id', '期号 ID 格式无效');
            }
            const body = SendBriefingDmBodySchema.parse(req.body);
            const issue = briefingStore.getIssue(id);
            if (!issue) {
                throw new AccessError(404, 'briefing_not_found', '找不到该期简报');
            }
            if (issue.status !== 'published') {
                throw new AccessError(400, 'briefing_draft_cannot_send', '草稿状态的简报无法私发，请先发布');
            }
            if (!deps.dingtalkDm || !deps.dingtalkDm.isAvailable()) {
                throw new AccessError(409, 'dingtalk_dm_unavailable', '当前未启用企业钉钉机器人，无法私发简报');
            }
            const uniqueIds = Array.from(new Set(body.recipientAccountIds));
            const targets = await deps.dingtalkDm.listTargets();
            const targetById = new Map(targets.map((t) => [t.accountId, t]));
            const effectiveAudience = issue.audience ?? 'executives';
            const hasEligibleRecipient = uniqueIds.some((accountId) => {
                const target = targetById.get(accountId);
                return Boolean(target && (effectiveAudience !== 'executives' || target.isExecutive));
            });

            let coverMediaId: string | null = null;
            if (body.includeCover !== false && hasEligibleRecipient) {
                const coverFile = issue.coverImageFile ?? issue.fullImageFile ?? null;
                if (coverFile) {
                    const prepared = await prepareDingtalkCoverImage(coverFile);
                    if (prepared) {
                        const uploaded = await deps.dingtalkDm.uploadImage(prepared).catch(() => ({ ok: false as const }));
                        if (uploaded.ok) {
                            coverMediaId = uploaded.mediaId;
                        }
                    }
                }
            }

            const baseOrigin = deps.origin?.trim().replace(/\/+$/, '') || '';
            // Executives and admins land on the Reading Room home (/briefings) rather than jumping straight
            // into the single-issue reader; regular members on an all-member issue cannot open /briefings,
            // so they keep the direct public issue link.
            const loungeUrl = baseOrigin ? `${baseOrigin}/briefings` : null;
            const publicIssueUrl = baseOrigin ? `${baseOrigin}/briefings/${encodeURIComponent(issue.id)}` : null;
            const dmLinkHint = briefingStore.getDmLinkHint();
            const buildMessage = (targetUrl: string | null) => buildBriefingDmMarkdown({
                issueNumber: issue.issueNumber,
                periodLabel: issue.periodLabel,
                title: issue.title,
                subtitle: issue.subtitle,
                kpis: issue.kpis,
                note: body.note,
                coverMediaId,
                issueUrl: targetUrl,
                dmLinkHint,
            });
            const executiveMessage = buildMessage(loungeUrl);
            const memberMessage = buildMessage(publicIssueUrl);

            const results = await runWithConcurrency(uniqueIds, DM_SEND_CONCURRENCY, async (accountId) => {
                const target = targetById.get(accountId);
                if (!target) {
                    return {
                        accountId,
                        displayName: accountId.slice(0, 12),
                        status: 'failed' as const,
                        errorCode: 'recipient_unavailable',
                        errorMessage: '该成员未绑定钉钉或账号不可用',
                    };
                }
                if (effectiveAudience === 'executives' && !target.isExecutive) {
                    return {
                        accountId,
                        displayName: target.displayName,
                        status: 'failed' as const,
                        errorCode: 'recipient_not_executive',
                        errorMessage: '该期周报设为仅高管与管理员可见，目标成员暂无阅读权限',
                    };
                }
                const message = target.isExecutive ? executiveMessage : memberMessage;
                let sendRes: DingtalkSendResult;
                try {
                    sendRes = await deps.dingtalkDm!.sendMarkdown({
                        userId: target.dingtalkUserId,
                        title: message.title,
                        text: message.text,
                    });
                } catch {
                    sendRes = { ok: false, stage: 'network' };
                }
                if (!sendRes.ok) {
                    const fail = describeBriefingDmFailure(sendRes);
                    return {
                        accountId,
                        displayName: target.displayName,
                        status: 'failed' as const,
                        errorCode: fail.code,
                        errorMessage: fail.message,
                    };
                }
                return {
                    accountId,
                    displayName: target.displayName,
                    status: 'sent' as const,
                };
            });

            const sentCount = results.filter((r) => r.status === 'sent').length;
            const failedCount = results.length - sentCount;
            if (deps.audit) {
                try {
                    await deps.audit({
                        actorId: actor.id,
                        targetId: issue.id,
                        action: 'briefing.send_dm',
                        after: {
                            recipientCount: results.length,
                            sentCount,
                            failedCount,
                            coverEmbedded: Boolean(coverMediaId),
                            audience: effectiveAudience,
                        },
                    });
                } catch {
                    // Best-effort audit after delivery.
                }
            }
            return {
                ok: true,
                issueId: issue.id,
                coverEmbedded: Boolean(coverMediaId),
                sentCount,
                failedCount,
                results,
            };
        });

        scope.post('/v1/lmc/briefings/admin/assets', { bodyLimit: 18 * 1024 * 1024 }, async (req, reply) => {
            const actor = await requireAdmin(req);
            checkRateLimit(`upload:${actor.id}`, 40);
            reply.header('Cache-Control', 'no-store');
            const body = UploadAssetBodySchema.parse(req.body);
            const saved = saveBriefingAssetFromBase64(body.dataUrl);
            return { ok: true, ...saved };
        });

        scope.put('/v1/lmc/briefings/admin/settings', { bodyLimit: 128 * 1024 }, async (req, reply) => {
            const actor = await requireAdmin(req);
            checkRateLimit(`settings:${actor.id}`, 30);
            reply.header('Cache-Control', 'no-store');
            const body = UpdateBriefingSettingsBodySchema.parse(req.body);
            const saved = briefingStore.setSettings({
                ...('backdrop' in body ? { backdrop: body.backdrop ?? null } : {}),
                ...('dmLinkHint' in body ? { dmLinkHint: body.dmLinkHint ?? null } : {}),
                ...('executiveHome' in body ? { executiveHome: body.executiveHome ?? null } : {}),
            });
            return {
                ok: true,
                backdrop: saved.backdrop,
                dmLinkHint: saved.dmLinkHint,
                executiveHome: saved.executiveHome,
            };
        });

        scope.put('/v1/lmc/briefings/admin/infra-telemetry', { bodyLimit: 64 * 1024 }, async (req, reply) => {
            const actor = await loadActor(req);
            if (actor.role !== 'admin') {
                throw new AccessError(403, 'admin_required', '仅完全管理员可上报内网节点硬件遥测');
            }
            checkRateLimit(`infra-telemetry:${actor.id}`, 120);
            reply.header('Cache-Control', 'no-store');
            const body = PushInfraTelemetryBodySchema.parse(req.body ?? {});
            const result = recordPushedInfraTelemetry(body.servers);
            return { ok: true, ...result };
        });

        scope.post('/v1/lmc/briefings/admin/check-core-resources', { bodyLimit: 4 * 1024 }, async (req, reply) => {
            const actor = await requireAdmin(req);
            checkRateLimit(`check-core:${actor.id}`, 10);
            reply.header('Cache-Control', 'no-store');
            if (!deps.checkCoreResourcesAndAlert) {
                return { ok: true, checkedCount: 0, issues: [], alertSent: false, skippedReason: 'not_configured' };
            }
            const report = await deps.checkCoreResourcesAndAlert({ force: true });
            return { ok: true, ...report };
        });

        scope.post('/v1/lmc/briefings/admin/issues', { bodyLimit: 256 * 1024 }, async (req, reply) => {
            const actor = await requireAdmin(req);
            checkRateLimit(`write:${actor.id}`, 60);
            reply.header('Cache-Control', 'no-store');
            const body = BriefingIssueUpsertInputSchema.parse(req.body);
            const { issue, created } = briefingStore.upsertIssue(body, actor.id);
            const memberNames = deps.listMemberNames ? await deps.listMemberNames().catch(() => ({})) : undefined;
            return reply.code(created ? 201 : 200).send({
                ok: true,
                created,
                issue: toClientBriefingIssue(issue, {
                    viewerId: actor.id,
                    canManage: true,
                    memberNames,
                }),
            });
        });

        scope.patch('/v1/lmc/briefings/admin/issues/:id', { bodyLimit: 256 * 1024 }, async (req, reply) => {
            const actor = await requireAdmin(req);
            checkRateLimit(`write:${actor.id}`, 60);
            reply.header('Cache-Control', 'no-store');
            const id = String((req.params as { id?: string })?.id ?? '');
            const patch = BriefingIssuePatchInputSchema.parse(req.body);
            const issue = briefingStore.patchIssue(id, patch, actor.id);
            const memberNames = deps.listMemberNames ? await deps.listMemberNames().catch(() => ({})) : undefined;
            return {
                ok: true,
                issue: toClientBriefingIssue(issue, {
                    viewerId: actor.id,
                    canManage: true,
                    memberNames,
                }),
            };
        });

        scope.delete('/v1/lmc/briefings/admin/issues/:id', async (req, reply) => {
            const actor = await requireAdmin(req);
            checkRateLimit(`delete:${actor.id}`, 40);
            reply.header('Cache-Control', 'no-store');
            const id = String((req.params as { id?: string })?.id ?? '');
            return briefingStore.deleteIssue(id);
        });
    });
}
