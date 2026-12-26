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
    BriefingIssuePatchInputSchema,
    BriefingIssueUpsertInputSchema,
    briefingStore,
    toClientBriefingIssue,
} from './store';

import type { LiveReadingRoomSpecialist } from '../specialists/types';
import type { ExecutiveResourceDeck } from '../resourceHub/nativeStore';
import {
    SHARED_KNOWLEDGE_UNIT_TYPES,
    type SharedKnowledgeOverview,
    type SharedKnowledgeQueryResult,
    type SharedKnowledgeUnitType,
} from './sharedKnowledge';

export interface BriefingRouteDeps {
    origin?: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind?: string; extras?: unknown } | null>;
    loadAccountRole: (userId: string) => Promise<{ id: string; role: AccountRole; enabled: boolean } | null>;
    isExecutiveBriefingEnabled: (accountId: string) => boolean;
    listMemberNames?: () => Promise<Record<string, string>>;
    listLiveSpecialists?: () => LiveReadingRoomSpecialist[];
    getSharedKnowledgeOverview?: () => Promise<SharedKnowledgeOverview>;
    querySharedKnowledge?: (opts: {
        q?: string;
        unitType?: SharedKnowledgeUnitType;
        limit?: number;
        forceRefresh?: boolean;
    }) => Promise<SharedKnowledgeQueryResult>;
    getExecutiveResourceDeck?: (viewer: { accountId: string; role: AccountRole; isExecutive: boolean }) => Promise<ExecutiveResourceDeck>;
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

const KnowledgeQuerySchema = z.object({
    q: z.string().max(120).optional(),
    unitType: z.enum(SHARED_KNOWLEDGE_UNIT_TYPES).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    refresh: z.enum(['0', '1', 'false', 'true']).optional(),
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
            throw new AccessError(403, 'session_token_forbidden', 'Yulor 阅览室接口仅限网页与设备端调用');
        }
        const acct = await deps.loadAccountRole(verified.userId);
        if (!acct || !acct.enabled) throw new AccessError(403, 'account_disabled', '当前账号已被禁用或不存在');
        if (acct.role !== 'admin' && await isPendingApprovalBlocked(acct.id, async () => acct.role)) {
            throw new AccessError(403, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE);
        }
        const isExecutiveDefault = deps.isExecutiveBriefingEnabled(acct.id);
        const canManage = acct.role === 'admin';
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
            throw new AccessError(403, 'briefings_forbidden', '当前账号未开通 Yulor 阅览室访问权限');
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
            const liveSpecialists = deps.listLiveSpecialists ? deps.listLiveSpecialists() : [];
            const [sharedKnowledge, resourceDeck] = await Promise.all([
                deps.getSharedKnowledgeOverview
                    ? deps.getSharedKnowledgeOverview().catch(() => EMPTY_SHARED_KNOWLEDGE_OVERVIEW)
                    : Promise.resolve(EMPTY_SHARED_KNOWLEDGE_OVERVIEW),
                deps.getExecutiveResourceDeck
                    ? deps.getExecutiveResourceDeck({
                        accountId: actor.id,
                        role: actor.role,
                        isExecutive: actor.canView,
                    }).catch(() => undefined)
                    : Promise.resolve(undefined),
            ]);
            return {
                canView: actor.canView,
                canManage: actor.canManage,
                isExecutiveDefault: actor.isExecutiveDefault,
                unreadCount,
                latestIssue: latestPublished,
                issues,
                liveSpecialists,
                sharedKnowledge,
                ...(resourceDeck ? { resourceDeck } : {}),
            };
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

        scope.get('/v1/lmc/briefings/issues/:id', async (req, reply) => {
            const actor = await requireViewer(req);
            reply.header('Cache-Control', 'no-store');
            const id = String((req.params as { id?: string })?.id ?? '');
            if (!BRIEFING_ISSUE_ID_RE.test(id)) {
                throw new AccessError(400, 'invalid_issue_id', '期号 ID 格式无效');
            }
            const issue = briefingStore.getIssue(id);
            if (!issue || (issue.status !== 'published' && !actor.canManage)) {
                throw new AccessError(404, 'briefing_not_found', '找不到该期简报');
            }
            const memberNames = actor.canManage && deps.listMemberNames
                ? await deps.listMemberNames().catch(() => ({}))
                : undefined;
            return {
                issue: toClientBriefingIssue(issue, {
                    viewerId: actor.id,
                    canManage: actor.canManage,
                    memberNames,
                }),
            };
        });

        scope.post('/v1/lmc/briefings/issues/:id/read', async (req, reply) => {
            const actor = await requireViewer(req);
            checkRateLimit(`read:${actor.id}`, 120);
            reply.header('Cache-Control', 'no-store');
            const id = String((req.params as { id?: string })?.id ?? '');
            const receipt = briefingStore.markIssueRead(id, actor.id, actor.canManage);
            const unreadCount = briefingStore.countUnread(actor.id, actor.canManage);
            return {
                ok: true,
                readAt: receipt.readAt,
                openCount: receipt.openCount,
                unreadCount,
            };
        });

        scope.get('/v1/lmc/briefings/assets/:filename', async (req, reply) => {
            const actor = await requireViewer(req);
            const filename = String((req.params as { filename?: string })?.filename ?? '');
            if (!SAFE_BRIEFING_ASSET_NAME_RE.test(filename)) {
                throw new AccessError(400, 'invalid_briefing_asset', '图片资源文件名无效');
            }
            if (!briefingStore.isAssetAccessibleToViewer(filename, actor.canManage)) {
                throw new AccessError(404, 'briefing_asset_not_found', '找不到该图片资源');
            }
            const asset = readBriefingAssetFile(filename);
            if (!asset) {
                throw new AccessError(404, 'briefing_asset_not_found', '找不到该图片资源');
            }
            reply.header('Content-Type', asset.mimeType);
            reply.header('X-Content-Type-Options', 'nosniff');
            reply.header('Cache-Control', 'private, max-age=3600');
            return reply.send(asset.buffer);
        });

        scope.post('/v1/lmc/briefings/admin/assets', { bodyLimit: 18 * 1024 * 1024 }, async (req, reply) => {
            const actor = await requireAdmin(req);
            checkRateLimit(`upload:${actor.id}`, 40);
            reply.header('Cache-Control', 'no-store');
            const body = UploadAssetBodySchema.parse(req.body);
            const saved = saveBriefingAssetFromBase64(body.dataUrl);
            return { ok: true, ...saved };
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
