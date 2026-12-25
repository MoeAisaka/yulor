import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isPendingApprovalBlocked, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE } from '../access/pendingApproval';
import { AccessError, type AccountRole } from '../access/policy';
import { notifyInboxChanged } from '../access/sessionNotifications';
import { escapeDingtalkMarkdown } from './service';
import { notificationInboxStore } from './inboxStore';
import { notificationPrefsStore, type AccountNotificationPrefs, type NotificationGlobalPolicy } from './store';

export interface NotificationRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: unknown } | null>;
    loadAccountRole: (userId: string) => Promise<{ id: string; role: AccountRole; enabled: boolean } | null>;
    resolveDingtalkStatus: (accountId: string) => Promise<{
        botActive: boolean;
        bound: boolean;
        userId: string | null;
    }>;
    sendDingtalkTestDm: (input: { accountId?: string; userId: string; title: string; text: string }) => Promise<boolean>;
    notifyInboxRealtime?: (accountIds: string[]) => void;
    now?: () => number;
}

const PREF_RATE_WINDOW_MS = 60_000;
const PREF_RATE_LIMIT = 30;
const TEST_RATE_WINDOW_MS = 5 * 60_000;
const TEST_RATE_LIMIT = 5;

const prefRateBuckets = new Map<string, number[]>();
const testRateBuckets = new Map<string, number[]>();
const inboxRateBuckets = new Map<string, number[]>();

export function resetNotificationRateLimitsForTests(): void {
    prefRateBuckets.clear();
    testRateBuckets.clear();
    inboxRateBuckets.clear();
}

function assertRateLimit(buckets: Map<string, number[]>, actorId: string, nowMs: number, windowMs: number, limit: number, message: string): void {
    const cutoff = nowMs - windowMs;
    const recent = (buckets.get(actorId) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= limit) {
        buckets.set(actorId, recent);
        throw new AccessError(429, 'rate_limited', message);
    }
    recent.push(nowMs);
    buckets.set(actorId, recent);
}

const updatePrefsSchema = z.object({
    dingtalkEnabled: z.boolean().optional(),
    dingtalkOnlyWhenAway: z.boolean().optional(),
    dingtalkSessionDone: z.boolean().optional(),
    dingtalkSessionAttention: z.boolean().optional(),
    dingtalkMarketplaceReviewResult: z.boolean().optional(),
    dingtalkFeedbackProgress: z.boolean().optional(),
    dingtalkSpecialMedal: z.boolean().optional(),
    adminPendingMember: z.boolean().optional(),
    adminMarketplaceReview: z.boolean().optional(),
    adminNewFeedback: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
    message: 'At least one preference field must be provided',
});

const updateGlobalPolicySchema = z.object({
    allowMemberDingtalkNotifications: z.boolean().optional(),
    adminPendingMemberDingtalk: z.boolean().optional(),
    adminMarketplaceReviewDingtalk: z.boolean().optional(),
    adminFeedbackDingtalk: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
    message: 'At least one global policy field must be provided',
});

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : '';
}

export function registerNotificationRoutes(app: FastifyInstance, deps: NotificationRouteDeps): void {
    const now = deps.now ?? (() => Date.now());
    const emitInboxChanged = deps.notifyInboxRealtime ?? notifyInboxChanged;

    app.register(async (scope) => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'invalid_origin' });
            }
        });

        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code, ...(error.details ?? {}) });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: '输入参数格式无效', code: 'invalid_input' });
            }
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '通知设置服务暂时不可用，请稍后重试', code: 'notifications_error' });
        });

        const requireAuth = async (req: FastifyRequest) => {
            const verified = await deps.verifyToken(bearerToken(req));
            if (!verified) throw new AccessError(401, 'auth_required', '请先登录 Yulor');
            if (verified.kind !== 'web' && verified.kind !== 'device') {
                throw new AccessError(403, 'web_required', '此操作仅允许通过 Yulor 网页端或管理员设备凭据执行');
            }
            const account = await deps.loadAccountRole(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
            }
            if (account.role !== 'admin' && await isPendingApprovalBlocked(account.id, async () => account.role)) {
                throw new AccessError(403, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE);
            }
            return account;
        };

        /** Returns the signed-in account's notification preferences, team policy, and DingTalk reachability status. */
        scope.get('/v1/lmc/notifications/preferences', async (req) => {
            const actor = await requireAuth(req);
            const [dtStatus] = await Promise.all([
                deps.resolveDingtalkStatus(actor.id).catch(() => ({ botActive: false, bound: false, userId: null })),
            ]);
            const prefs = notificationPrefsStore.getAccountPrefs(actor.id);
            const globalPolicy = notificationPrefsStore.getGlobalPolicy();
            const isAdmin = actor.role === 'admin';
            const canManageGovernance = actor.role === 'admin' || actor.role === 'co_admin';
            return {
                prefs,
                globalPolicy,
                capabilities: {
                    dingtalkBotActive: dtStatus.botActive,
                    dingtalkBound: dtStatus.bound,
                    memberDingtalkAllowed: isAdmin || globalPolicy.allowMemberDingtalkNotifications,
                    isAdmin,
                    canManageGovernance,
                },
            };
        });

        /** Updates the signed-in account's own notification preferences (admin fields are role-gated). */
        scope.put('/v1/lmc/notifications/preferences', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req);
            assertRateLimit(prefRateBuckets, actor.id, now(), PREF_RATE_WINDOW_MS, PREF_RATE_LIMIT, '通知设置保存过于频繁，请稍后再试');
            const body = updatePrefsSchema.parse(req.body ?? {});

            const isAdmin = actor.role === 'admin';
            const canManage = isAdmin || actor.role === 'co_admin';
            const allowedPatch: Partial<AccountNotificationPrefs> = {};
            if (body.dingtalkEnabled !== undefined) allowedPatch.dingtalkEnabled = body.dingtalkEnabled;
            if (body.dingtalkOnlyWhenAway !== undefined) allowedPatch.dingtalkOnlyWhenAway = body.dingtalkOnlyWhenAway;
            if (body.dingtalkSessionDone !== undefined) allowedPatch.dingtalkSessionDone = body.dingtalkSessionDone;
            if (body.dingtalkSessionAttention !== undefined) allowedPatch.dingtalkSessionAttention = body.dingtalkSessionAttention;
            if (body.dingtalkMarketplaceReviewResult !== undefined) allowedPatch.dingtalkMarketplaceReviewResult = body.dingtalkMarketplaceReviewResult;
            if (body.dingtalkFeedbackProgress !== undefined) allowedPatch.dingtalkFeedbackProgress = body.dingtalkFeedbackProgress;
            if (body.dingtalkSpecialMedal !== undefined) allowedPatch.dingtalkSpecialMedal = body.dingtalkSpecialMedal;
            if (isAdmin && body.adminPendingMember !== undefined) allowedPatch.adminPendingMember = body.adminPendingMember;
            if (canManage && body.adminMarketplaceReview !== undefined) allowedPatch.adminMarketplaceReview = body.adminMarketplaceReview;
            if (canManage && body.adminNewFeedback !== undefined) allowedPatch.adminNewFeedback = body.adminNewFeedback;

            if (Object.keys(allowedPatch).length === 0) {
                throw new AccessError(403, 'forbidden', '当前角色无权修改这些治理通知开关');
            }
            const prefs = notificationPrefsStore.updateAccountPrefs(actor.id, allowedPatch, now());
            return { success: true, prefs };
        });

        /** Admin only: updates team-wide DingTalk notification policy switches. */
        scope.put('/v1/lmc/notifications/admin/policy', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            assertRateLimit(prefRateBuckets, actor.id, now(), PREF_RATE_WINDOW_MS, PREF_RATE_LIMIT, '操作过于频繁，请稍后再试');
            const body = updateGlobalPolicySchema.parse(req.body ?? {});
            const globalPolicy: NotificationGlobalPolicy = notificationPrefsStore.updateGlobalPolicy(body, now());
            return { success: true, globalPolicy };
        });

        /** Sends one live proactive DingTalk DM test notification to the signed-in member. */
        scope.post('/v1/lmc/notifications/test-dingtalk', { bodyLimit: 4096 }, async (req) => {
            const actor = await requireAuth(req);
            const globalPolicy = notificationPrefsStore.getGlobalPolicy();
            if (actor.role !== 'admin' && !globalPolicy.allowMemberDingtalkNotifications) {
                throw new AccessError(403, 'member_notifications_disabled', '管理员已关闭普通成员钉钉主动通知');
            }
            assertRateLimit(testRateBuckets, actor.id, now(), TEST_RATE_WINDOW_MS, TEST_RATE_LIMIT, '测试推送过于频繁，请 5 分钟后再试');
            const dtStatus = await deps.resolveDingtalkStatus(actor.id);
            if (!dtStatus.botActive) {
                throw new AccessError(409, 'dingtalk_bot_inactive', '企业钉钉机器人尚未启用或凭据不完整');
            }
            if (!dtStatus.bound || !dtStatus.userId) {
                throw new AccessError(409, 'dingtalk_unbound', '当前账号尚未绑定钉钉身份，请先在「多端访问」或登录页完成绑定');
            }
            const safeOrigin = /^https?:\/\//i.test(deps.origin) ? deps.origin.replace(/\/+$/, '') : '';
            const text = [
                '### Yulor 钉钉通知测试成功',
                '',
                '这条私信说明你的 Yulor 账号与钉钉机器人主动推送链路已连通。',
                '',
                safeOrigin
                    ? `随时可在 [Yulor 通知与提醒](${safeOrigin}) 中按需微调每一项提醒开关。`
                    : `随时可在 ${escapeDingtalkMarkdown('Yulor 设置 → 通知与提醒')} 中按需微调每一项提醒开关。`,
            ].join('\n');
            const ok = await deps.sendDingtalkTestDm({
                accountId: actor.id,
                userId: dtStatus.userId,
                title: 'Yulor 钉钉通知测试',
                text,
            });
            if (!ok) {
                throw new AccessError(502, 'dingtalk_send_failed', '钉钉接口发送失败，请检查机器人权限或稍后重试');
            }
            return { success: true };
        });

        /** Lists the signed-in account's persistent in-app notification inbox items & unread count. */
        scope.get('/v1/lmc/notifications/inbox', async (req) => {
            const actor = await requireAuth(req);
            const q = (req.query ?? {}) as Record<string, unknown>;
            const filter = q.filter === 'unread' ? 'unread' : 'all';
            const rawLimit = typeof q.limit === 'string' ? Number(q.limit) : typeof q.limit === 'number' ? q.limit : 50;
            const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, Math.floor(rawLimit))) : 50;
            return notificationInboxStore.list(actor.id, { filter, limit });
        });

        /** Marks a single owned inbox notification as read. */
        scope.post<{ Params: { id: string } }>('/v1/lmc/notifications/inbox/:id/read', { bodyLimit: 4096 }, async (req) => {
            const actor = await requireAuth(req);
            assertRateLimit(inboxRateBuckets, `read:${actor.id}`, now(), PREF_RATE_WINDOW_MS, 60, '操作过于频繁，请稍后再试');
            const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
            if (!id || id.length > 64) throw new AccessError(400, 'invalid_input', '消息标识无效');
            const res = notificationInboxStore.markRead(actor.id, id, now());
            if (!res.found) throw new AccessError(404, 'not_found', '该消息不存在');
            if (res.updated) emitInboxChanged([actor.id]);
            return { ok: true, unreadCount: res.unreadCount };
        });

        /** Marks all of the signed-in account's unread inbox notifications as read. */
        scope.post('/v1/lmc/notifications/inbox/read-all', { bodyLimit: 4096 }, async (req) => {
            const actor = await requireAuth(req);
            assertRateLimit(inboxRateBuckets, `read-all:${actor.id}`, now(), PREF_RATE_WINDOW_MS, 30, '操作过于频繁，请稍后再试');
            const res = notificationInboxStore.markAllRead(actor.id, now());
            if (res.updatedCount > 0) emitInboxChanged([actor.id]);
            return { ok: true, updatedCount: res.updatedCount, unreadCount: res.unreadCount };
        });

        /** Deletes a single owned inbox notification. */
        scope.delete<{ Params: { id: string } }>('/v1/lmc/notifications/inbox/:id', async (req) => {
            const actor = await requireAuth(req);
            assertRateLimit(inboxRateBuckets, `delete:${actor.id}`, now(), PREF_RATE_WINDOW_MS, 60, '操作过于频繁，请稍后再试');
            const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
            if (!id || id.length > 64) throw new AccessError(400, 'invalid_input', '消息标识无效');
            const res = notificationInboxStore.remove(actor.id, id, now());
            if (!res.found) throw new AccessError(404, 'not_found', '该消息不存在');
            emitInboxChanged([actor.id]);
            return { ok: true, unreadCount: res.unreadCount };
        });
    });
}
