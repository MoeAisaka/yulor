import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccessError } from '../policy';
import {
    BOT_GROUP_ID_RE, BOT_MAX_ALLOWED_GROUPS, cleanBotGroupName, dingtalkConfigView, updateDingtalkConfig,
    DingtalkConfigError, DingtalkConfigPatchSchema, type DingtalkConfigPatch, type DingtalkConfigView,
} from './config';
import { dingtalkGroupTargetKey, type ApprovalCardActionOutcome, type ApprovalCardManagerDeps } from './approvalCards';
import { CALLBACK_PATH, type CallbackResult, type DingtalkService } from './service';
import type { AccountRole } from '../policy';
import type { AccountDepartmentInfo, DepartmentListEntry } from './departments';
import {
    PERSONAL_BOT_ADMIN_ONLY_FIELDS,
    PERSONAL_BOT_MAX_ALLOWED_GROUPS,
    personalBotStore,
    PersonalBotConfigError,
    PersonalBotConfigPatchSchema,
    PersonalBotGroupsPatchSchema,
    type PersonalBotConfigPatch,
    type PersonalDingtalkBotView,
} from './personalBots';

export const NONCE_COOKIE = 'lmc_dingtalk_nonce';

export type DingtalkBotState = 'stopped' | 'connecting' | 'connected' | 'reconnecting' | 'error';
export type DingtalkBlockedGroupEntry = {
    conversationId: string;
    title: string | null;
    /** ISO 8601 */
    lastSeenAt: string;
    lastSenderName: string | null;
    hitCount: number;
};
/** Admin status of the robot. Every field is always present, also while the robot is off. */
export type DingtalkBotStatus = {
    enabled: boolean;
    active: boolean;
    state: DingtalkBotState;
    connectedAt: string | null;
    lastHeartbeatAt: string | null;
    lastMessageAt: string | null;
    lastError: string | null;
    activeTurns: number;
    maxConcurrent: number;
    recentBlockedGroups: DingtalkBlockedGroupEntry[];
};
/** The running robot, when this process hosts one. */
export type DingtalkBotControl = {
    status: () => DingtalkBotStatus;
    clearBlockedGroup?: (conversationId: string) => void;
    /** Starts, retunes or stops the robot after a settings change. */
    reconcile: () => void;
    /** Drops the current connection and connects again. */
    reconnect: () => Promise<void> | void;
};

type Deps = {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string } | null>;
    service: DingtalkService;
    multiAccountEnabled: () => boolean;
    config: {
        view: () => DingtalkConfigView;
        update: (patch: DingtalkConfigPatch, actorId: string) => { view: DingtalkConfigView; changes: Record<string, unknown> };
    };
    audit: (entry: { actorId: string; targetId: string; action: string; after?: Record<string, unknown> }) => Promise<void>;
    /** Exactly the cookie the password login sets. */
    sessionCookie: (token: string) => string;
    /** Absent when this process does not host the robot: status then reports `stopped`. */
    bot?: DingtalkBotControl;
    resolveByTargetKey?: (targetKey: string, statusLine: string, actorId: string) => Promise<void>;
    /** Live role of an enabled account (null otherwise); used where co-admins are let in too. */
    accountRole?: (accountId: string) => Promise<AccountRole | null>;
    /** Personal independent robots (v2.10.50). Absent: those routes answer 404. */
    personalBots?: PersonalBotRouteDeps;
    /** Departments this server has seen, for the admin pickers. Absent: an empty list. */
    isTopDepartment?: (corpId: string, deptId: string) => Promise<boolean>;
    listDepartments?: () => Promise<DepartmentListEntry[]>;
};

/** What the personal robot routes need; production wiring lives in lmc/routes.ts. */
export type PersonalBotRouteDeps = {
    /** Live role, state and robot permission of an account, or null when it does not exist. */
    access: (accountId: string) => Promise<{ role: AccountRole; enabled: boolean; approvalPending: boolean; personalBot: boolean } | null>;
    view: (accountId: string) => Promise<PersonalDingtalkBotView>;
    update: (accountId: string, patch: PersonalBotConfigPatch, actorId: string) => { changes: Record<string, unknown> };
    reconcile: (accountId: string) => Promise<void>;
    status: (accountId: string) => Promise<DingtalkBotStatus>;
    clearBlockedGroup?: (accountId: string, conversationId: string) => void;
    /** False when the robot is not running. */
    reconnect: (accountId: string) => Promise<boolean>;
};
export type { AccountDepartmentInfo };

const accountParams = z.object({ accountId: z.string().min(1).max(191).regex(/^[A-Za-z0-9_-]+$/) }).strict();

/** The target comes exclusively from the persisted card, never from the recipient's bot or click payload. */
export async function executeDingtalkGroupApproval(
    { record, slot, actor }: Parameters<ApprovalCardManagerDeps['executeAction']>[0],
    deps: {
        audit: Deps['audit'];
        personalAccess: PersonalBotRouteDeps['access'];
        clearBlockedGroup: (ownerAccountId: string | null, conversationId: string) => void;
    },
): Promise<ApprovalCardActionOutcome> {
    if (actor.role !== 'admin') return { outcome: 'forbidden', statusLine: '仅主管理员可审批群白名单' };
    const { conversationId, ownerAccountId, conversationTitle } = record.meta;
    if (record.kind !== 'dingtalk_group' || typeof conversationId !== 'string' || !BOT_GROUP_ID_RE.test(conversationId)
        || (ownerAccountId !== null && (typeof ownerAccountId !== 'string' || !accountParams.safeParse({ accountId: ownerAccountId }).success))
        || record.targetKey !== dingtalkGroupTargetKey(ownerAccountId, conversationId)
        || (slot.action !== 'approve' && slot.action !== 'reject')) {
        return { outcome: 'unavailable', statusLine: '群审批目标或操作无效' };
    }
    if (ownerAccountId !== null) {
        const access = await deps.personalAccess(ownerAccountId);
        if (!access?.enabled || access.approvalPending || !access.personalBot) {
            return { outcome: 'unavailable', statusLine: '个人机器人负责人已停用或失去权限' };
        }
        if (record.resolved) return { outcome: 'already_resolved', statusLine: record.resolved.statusLine };
    }
    // Keep the read / merge / write synchronous so simultaneous approvals for different groups compose.
    const current = ownerAccountId === null ? dingtalkConfigView() : personalBotStore.runtime(ownerAccountId, true);
    if (!current.botActive) {
        return { outcome: 'unavailable', statusLine: '该机器人已停用，请前往管理后台核对' };
    }
    const groups = current.botAllowedGroups;
    const listed = groups.includes(conversationId);
    if (listed && current.botAllowGroup) {
        deps.clearBlockedGroup(ownerAccountId, conversationId);
        return { outcome: 'already_resolved', statusLine: '本群已开启' };
    }
    const approved = slot.action === 'approve';
    if (approved) {
        if (!listed && groups.length >= (ownerAccountId === null ? BOT_MAX_ALLOWED_GROUPS : PERSONAL_BOT_MAX_ALLOWED_GROUPS)) {
            return { outcome: 'retryable_error', statusLine: '群白名单已满，请先在管理后台移除不再使用的群' };
        }
        const ids = listed ? groups : [...groups, conversationId];
        const title = cleanBotGroupName(conversationTitle);
        const names = title ? { [conversationId]: title } : undefined;
        if (ownerAccountId === null) {
            updateDingtalkConfig({ botAllowGroup: true, botAllowedGroups: ids, botAllowedGroupNames: names }, actor.accountId);
        } else {
            personalBotStore.update(ownerAccountId, { allowGroup: true, allowedGroupIds: ids, allowedGroupNames: names }, actor.accountId);
        }
        deps.clearBlockedGroup(ownerAccountId, conversationId);
    }
    try {
        await deps.audit({
            actorId: actor.accountId, targetId: ownerAccountId ?? 'dingtalk',
            action: `dingtalk.group.allowlist.${slot.action}`,
            after: { channel: 'dingtalk_card', scope: ownerAccountId === null ? 'company' : 'personal', conversationId, ...(approved ? { allowGroup: true } : { muteHours: 24 }) },
        });
    } catch {
        console.warn('[dingtalk] Failed to audit group allowlist decision', slot.action);
    }
    return { outcome: 'resolved', statusLine: approved ? '已批准加白并开启群聊' : '暂不开启，24 小时内不再提醒管理员' };
}

const startBody = z.object({ returnPath: z.string().max(512).optional() }).strict();
const adminBindBody = z.object({ userId: z.string().min(1).max(128) }).strict();
// The redirect comes back from DingTalk, which may add parameters of its own: read the ones named here and
// drop the rest, rather than refuse the sign-in (strict) or carry unknown input along (passthrough).
const callbackQuery = z.object({
    authCode: z.string().max(512).optional(),
    code: z.string().max(512).optional(),
    state: z.string().max(128).optional(),
    error: z.string().max(256).optional(),
});

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new AccessError(400, 'invalid_input', '输入无效');
    return parsed.data;
}

function readCookie(req: FastifyRequest, name: string): string | null {
    const raw = req.headers.cookie;
    if (!raw) return null;
    for (const part of raw.split(';')) {
        const trimmed = part.trim();
        if (trimmed.startsWith(name + '=')) return trimmed.slice(name.length + 1) || null;
    }
    return null;
}

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function withResult(returnPath: string, result: string): string {
    const url = new URL(returnPath, 'http://placeholder.invalid');
    url.searchParams.set('dingtalk', result);
    return url.pathname + url.search + url.hash;
}

export function registerDingtalkRoutes(app: FastifyInstance, deps: Deps) {
    function resolveAddedGroups(owner: string | null, actor: string, before: string[], after: string[], enabledNow: boolean) {
        for (const id of new Set(after)) {
            if (!enabledNow && before.includes(id)) continue;
            if (owner === null) deps.bot?.clearBlockedGroup?.(id);
            else deps.personalBots?.clearBlockedGroup?.(owner, id);
            void deps.resolveByTargetKey?.(dingtalkGroupTargetKey(owner, id), '已在管理后台加入群白名单', actor).catch(() => {});
        }
    }
    const secure = deps.origin.startsWith('https:');
    const nonceCookie = (value: string, maxAge: number) =>
        `${NONCE_COOKIE}=${value}; Path=${CALLBACK_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
    const buckets = new Map<string, { count: number; until: number }>();
    const allow = (key: string, max: number) => {
        const now = Date.now();
        if (buckets.size > 5000) for (const [k, v] of buckets) if (v.until <= now) buckets.delete(k);
        const bucket = buckets.get(key);
        const current = bucket && bucket.until > now ? bucket : { count: 0, until: now + 15 * 60_000 };
        if (current.count >= max) return false;
        current.count += 1;
        buckets.set(key, current);
        return true;
    };

    app.register(async (scope) => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (req.headers.origin && req.headers.origin !== deps.origin) return reply.code(403).send({ error: '请求来源无效', code: 'origin_invalid' });
        });
        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) return reply.code(error.status).send({ error: error.message, code: error.code });
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            // Never echo upstream payloads, tokens or secrets.
            return reply.code(500).send({ error: '钉钉登录操作失败，请稍后重试', code: 'dingtalk_error' });
        });

        const bearer = (req: FastifyRequest) => {
            const header = req.headers.authorization;
            return header?.startsWith('Bearer ') ? header.slice(7) : '';
        };
        const webUser = async (req: FastifyRequest) => {
            const token = bearer(req);
            const verified = await deps.verifyToken(token);
            if (!verified || verified.kind !== 'web') throw new AccessError(401, 'web_required', '请使用网页账号登录');
            return { userId: verified.userId, token };
        };
        const requireFeature = () => {
            if (!deps.service.active()) throw new AccessError(404, 'not_enabled', '钉钉登录尚未启用');
        };
        const requireMultiAccount = () => {
            if (!deps.multiAccountEnabled()) throw new AccessError(404, 'not_enabled', '钉钉登录尚未启用');
        };

        // ---- Admin settings (reachable while the switch is off, so it can be turned on) ----
        scope.get('/v1/lmc/dingtalk/config', async (req) => {
            requireMultiAccount();
            const { userId } = await webUser(req);
            await deps.service.assertAdmin(userId);
            return { config: deps.config.view(), callbackUrl: deps.origin + CALLBACK_PATH };
        });
        // 64 KiB: 100 max-length conversation ids plus optional 64-char UTF-8 group display names.
        scope.put('/v1/lmc/dingtalk/config', { bodyLimit: 65536 }, async (req) => {
            requireMultiAccount();
            const { userId } = await webUser(req);
            await deps.service.assertAdmin(userId);
            const patch = parse(DingtalkConfigPatchSchema, req.body);
            const before = deps.config.view();
            const departments = new Set(Object.values(patch.botGroupDepartments ?? {}));
            for (const deptId of departments) {
                if (!before.corpId || (patch.corpId !== undefined && patch.corpId !== before.corpId)
                    || !await deps.isTopDepartment?.(before.corpId, deptId)) {
                    throw new AccessError(400, 'invalid_department', '请选择本企业已同步的一级部门');
                }
            }
            if (departments.size && deps.config.view().corpId !== before.corpId)
                throw new AccessError(409, 'config_changed', '企业配置已变更，请刷新');
            let result;
            try {
                result = deps.config.update(patch, userId);
            } catch (error) {
                if (error instanceof DingtalkConfigError) {
                    throw new AccessError(400, error.code, error.code === 'incomplete_config' ? '开启前需要填写完整的 Client ID、App Secret 与 Corp ID' : '配置无效');
                }
                throw error;
            }
            resolveAddedGroups(null, userId, before.botAllowedGroups, result.view.botAllowedGroups, !before.botAllowGroup && result.view.botAllowGroup);
            if (Object.keys(result.changes).length) {
                await deps.audit({ actorId: userId, targetId: 'dingtalk', action: 'dingtalk.config.update', after: result.changes });
            }
            deps.service.reconcileScheduler();
            deps.bot?.reconcile();
            return { config: result.view, callbackUrl: deps.origin + CALLBACK_PATH };
        });

        // ---- Robot (admin only; reachable while it is off, so its state can always be read) ----
        const botStatus = (): DingtalkBotStatus => {
            if (deps.bot) return deps.bot.status();
            const view = deps.config.view();
            return {
                enabled: view.botEnabled,
                active: view.botActive,
                state: 'stopped',
                connectedAt: null,
                lastHeartbeatAt: null,
                lastMessageAt: null,
                lastError: null,
                activeTurns: 0,
                maxConcurrent: view.botMaxConcurrent,
                recentBlockedGroups: [],
            };
        };
        scope.get('/v1/lmc/dingtalk/bot/status', async (req) => {
            requireMultiAccount();
            const { userId } = await webUser(req);
            await deps.service.assertAdmin(userId);
            return { status: botStatus() };
        });
        scope.post('/v1/lmc/dingtalk/bot/reconnect', { bodyLimit: 1024 }, async (req) => {
            requireMultiAccount();
            const { userId } = await webUser(req);
            await deps.service.assertAdmin(userId);
            if (!deps.bot || !deps.config.view().botActive) throw new AccessError(409, 'bot_not_enabled', '钉钉机器人尚未启用');
            if (!allow('bot-reconnect:' + userId, 20)) throw new AccessError(429, 'rate_limit', '尝试次数过多，请稍后重试');
            await deps.bot.reconnect();
            await deps.audit({ actorId: userId, targetId: 'dingtalk', action: 'dingtalk.bot.reconnect' });
            return { status: deps.bot.status() };
        });

        // ---- Personal independent robots (v2.10.50; need multi-account, not the company sign-in) ----
        const requirePersonalBots = (): PersonalBotRouteDeps => {
            requireMultiAccount();
            if (!deps.personalBots) throw new AccessError(404, 'not_enabled', '个人钉钉机器人尚未启用');
            return deps.personalBots;
        };
        /** The caller, when an admin or a member holding the personal robot permission; 403 otherwise. */
        const personalBotOwner = async (req: FastifyRequest) => {
            const personalBots = requirePersonalBots();
            const { userId } = await webUser(req);
            const access = await personalBots.access(userId);
            if (!access?.enabled) throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
            const isAdmin = access.role === 'admin';
            if (!isAdmin && (access.approvalPending || !access.personalBot)) {
                throw new AccessError(403, 'personal_bot_not_allowed', '当前账号尚未开通个人钉钉机器人权限，请联系管理员开启');
            }
            return { personalBots, userId, isAdmin };
        };
        const applyPersonalBotPatch = async (personalBots: PersonalBotRouteDeps, accountId: string, patch: PersonalBotConfigPatch, actorId: string) => {
            const before = patch.allowedGroupIds || patch.allowGroup ? await personalBots.view(accountId) : null;
            try {
                const result = personalBots.update(accountId, patch, actorId);
                if (before) {
                    resolveAddedGroups(accountId, actorId, before.allowedGroupIds, patch.allowedGroupIds ?? before.allowedGroupIds, !before.allowGroup && patch.allowGroup === true);
                }
                return result;
            } catch (error) {
                if (error instanceof PersonalBotConfigError) throw new AccessError(400, error.code, '开启前需要填写完整的 Client ID 与 App Secret');
                throw error;
            }
        };
        scope.get('/v1/lmc/dingtalk/personal-bot/config', async (req) => {
            const { personalBots, userId } = await personalBotOwner(req);
            return { config: await personalBots.view(userId) };
        });
        scope.put('/v1/lmc/dingtalk/personal-bot/config', { bodyLimit: 32768 }, async (req) => {
            const { personalBots, userId, isAdmin } = await personalBotOwner(req);
            // Group reach is the administrator's decision: a member may not even name these fields.
            const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
            if (!isAdmin && PERSONAL_BOT_ADMIN_ONLY_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(body, field))) {
                throw new AccessError(403, 'admin_required', '群聊开关与群白名单仅管理员可设置');
            }
            const patch = parse(PersonalBotConfigPatchSchema, req.body);
            const result = await applyPersonalBotPatch(personalBots, userId, patch, userId);
            if (Object.keys(result.changes).length) {
                await deps.audit({ actorId: userId, targetId: userId, action: 'dingtalk.personal_bot.config.update', after: result.changes });
            }
            await personalBots.reconcile(userId);
            return { config: await personalBots.view(userId) };
        });
        scope.get('/v1/lmc/dingtalk/personal-bot/status', async (req) => {
            const { personalBots, userId } = await personalBotOwner(req);
            return { status: await personalBots.status(userId) };
        });
        scope.post('/v1/lmc/dingtalk/personal-bot/reconnect', { bodyLimit: 1024 }, async (req) => {
            const { personalBots, userId } = await personalBotOwner(req);
            if (!(await personalBots.view(userId)).active) throw new AccessError(409, 'bot_not_enabled', '个人钉钉机器人尚未启用');
            if (!allow('personal-bot-reconnect:' + userId, 20)) throw new AccessError(429, 'rate_limit', '尝试次数过多，请稍后重试');
            if (!(await personalBots.reconnect(userId))) throw new AccessError(409, 'bot_not_enabled', '个人钉钉机器人尚未启用');
            await deps.audit({ actorId: userId, targetId: userId, action: 'dingtalk.personal_bot.reconnect' });
            return { status: await personalBots.status(userId) };
        });

        // Admin management of any member's personal robot.
        const personalBotAdmin = async (req: FastifyRequest) => {
            const personalBots = requirePersonalBots();
            const { userId } = await webUser(req);
            await deps.service.assertAdmin(userId);
            const { accountId } = parse(accountParams, req.params);
            if (!(await personalBots.access(accountId))) throw new AccessError(404, 'not_found', '账号不存在');
            return { personalBots, userId, accountId };
        };
        scope.get('/v1/lmc/dingtalk/personal-bots/:accountId', async (req) => {
            const { personalBots, accountId } = await personalBotAdmin(req);
            return { config: await personalBots.view(accountId), status: await personalBots.status(accountId) };
        });
        scope.put('/v1/lmc/dingtalk/personal-bots/:accountId/groups', { bodyLimit: 32768 }, async (req) => {
            const { personalBots, userId, accountId } = await personalBotAdmin(req);
            const patch = parse(PersonalBotGroupsPatchSchema, req.body);
            const result = await applyPersonalBotPatch(personalBots, accountId, patch, userId);
            if (Object.keys(result.changes).length) {
                await deps.audit({ actorId: userId, targetId: accountId, action: 'dingtalk.personal_bot.groups.update', after: result.changes });
            }
            await personalBots.reconcile(accountId);
            return { config: await personalBots.view(accountId) };
        });
        scope.post('/v1/lmc/dingtalk/personal-bots/:accountId/reconnect', { bodyLimit: 1024 }, async (req) => {
            const { personalBots, userId, accountId } = await personalBotAdmin(req);
            if (!(await personalBots.view(accountId)).active) throw new AccessError(409, 'bot_not_enabled', '个人钉钉机器人尚未启用');
            if (!allow('personal-bot-reconnect:' + userId, 20)) throw new AccessError(429, 'rate_limit', '尝试次数过多，请稍后重试');
            if (!(await personalBots.reconnect(accountId))) throw new AccessError(409, 'bot_not_enabled', '个人钉钉机器人尚未启用');
            await deps.audit({ actorId: userId, targetId: accountId, action: 'dingtalk.personal_bot.reconnect' });
            return { status: await personalBots.status(accountId) };
        });

        // ---- Organisation structure (admin and co-admin; reachable while sign-in is off) ----
        scope.get('/v1/lmc/dingtalk/departments', async (req) => {
            requireMultiAccount();
            const { userId } = await webUser(req);
            const role = await deps.accountRole?.(userId);
            if (role !== 'admin' && role !== 'co_admin') throw new AccessError(403, 'admin_required', '需要管理员或协管员权限');
            return { departments: deps.listDepartments ? await deps.listDepartments() : [] };
        });
        scope.post('/v1/lmc/dingtalk/departments/sync', { bodyLimit: 1024 }, async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            if (!allow('dept-sync:' + userId, 20)) throw new AccessError(429, 'rate_limit', '操作过于频繁，请稍后重试');
            const summary = await deps.service.adminSyncDepartmentTree(userId);
            const departments = deps.listDepartments ? await deps.listDepartments() : [];
            await deps.audit({
                actorId: userId,
                targetId: 'dingtalk',
                action: 'dingtalk.departments.sync',
                after: { syncedCount: summary.syncedCount, complete: summary.complete, truncated: summary.truncated },
            });
            return { ...summary, departments };
        });

        // ---- Sign-in ----
        scope.post('/v1/lmc/dingtalk/login/start', { bodyLimit: 2048 }, async (req, reply) => {
            requireFeature();
            if (req.headers.origin !== deps.origin) throw new AccessError(403, 'origin_invalid', '请求来源无效');
            if (!allow('login:' + req.ip, 120)) throw new AccessError(429, 'rate_limit', '尝试次数过多，请稍后重试');
            const body = parse(startBody, req.body ?? {});
            const started = await deps.service.startAuthorization({ purpose: 'login' }, body.returnPath);
            reply.header('Set-Cookie', nonceCookie(started.nonce, 600));
            return { authorizeUrl: started.authorizeUrl };
        });

        scope.get(CALLBACK_PATH, async (req, reply) => {
            requireFeature();
            const query = parse(callbackQuery, req.query);
            const sendRedirect = (target: string, cookies: string[]) => {
                const href = escapeHtml(target);
                reply
                    .code(200)
                    .header('Set-Cookie', cookies)
                    .header('Content-Type', 'text/html; charset=utf-8')
                    .header('Referrer-Policy', 'no-referrer')
                    .header('X-Content-Type-Options', 'nosniff')
                    .header('Content-Security-Policy', "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
                // A same-origin hop instead of a 302, so the next navigation is not cross-site initiated.
                return reply.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${href}"><title>Yulor</title></head><body><a href="${href}">Continue</a></body></html>`);
            };
            const clearNonce = nonceCookie('', 0);
            if (!allow('callback:' + req.ip, 30)) return sendRedirect(withResult('/', 'rate_limited'), [clearNonce]);
            let result: CallbackResult;
            try {
                result = await deps.service.handleCallback({
                    state: query.state,
                    authCode: query.authCode ?? query.code,
                    error: query.error,
                    nonce: readCookie(req, NONCE_COOKIE),
                });
            } catch {
                result = { kind: 'error', code: 'upstream_error', returnPath: '/' };
            }
            if (result.kind === 'login') {
                // Same session cookie either way; the waiting screen takes over for pending accounts.
                return sendRedirect(withResult(result.returnPath, result.pendingApproval ? 'pending_approval' : 'signed_in'), [clearNonce, deps.sessionCookie(result.token)]);
            }
            if (result.kind === 'bound') return sendRedirect(withResult(result.returnPath, 'bound'), [clearNonce]);
            return sendRedirect(withResult(result.returnPath, result.code), [clearNonce]);
        });

        // ---- Member self-service ----
        scope.get('/v1/lmc/dingtalk/me', async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            return deps.service.me(userId);
        });
        scope.post('/v1/lmc/dingtalk/bind/start', { bodyLimit: 2048 }, async (req, reply) => {
            requireFeature();
            const { userId, token } = await webUser(req);
            if (!allow('bind:' + userId, 20)) throw new AccessError(429, 'rate_limit', '尝试次数过多，请稍后重试');
            const body = parse(startBody, req.body ?? {});
            const started = await deps.service.startAuthorization({ purpose: 'bind', accountId: userId, bearerToken: token }, body.returnPath);
            reply.header('Set-Cookie', nonceCookie(started.nonce, 600));
            return { authorizeUrl: started.authorizeUrl };
        });
        scope.delete('/v1/lmc/dingtalk/me/binding', async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            return deps.service.unbindSelf(userId);
        });

        // ---- Admin member management ----
        scope.get('/v1/lmc/dingtalk/bindings', async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            return { bindings: await deps.service.adminList(userId) };
        });
        scope.put('/v1/lmc/dingtalk/bindings/:accountId', { bodyLimit: 1024 }, async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            const { accountId } = parse(accountParams, req.params);
            const body = parse(adminBindBody, req.body);
            return deps.service.adminBind(userId, accountId, body.userId.trim());
        });
        scope.delete('/v1/lmc/dingtalk/bindings/:accountId', async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            const { accountId } = parse(accountParams, req.params);
            return deps.service.adminUnbind(userId, accountId);
        });
        scope.post('/v1/lmc/dingtalk/bindings/:accountId/restore', async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            const { accountId } = parse(accountParams, req.params);
            return deps.service.adminRestore(userId, accountId);
        });
        scope.post('/v1/lmc/dingtalk/sync', async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            return { report: await deps.service.adminRunSync(userId) };
        });
    });
}

/** Extra login-page fields, present only while the feature is active (byte-identical otherwise). */
export function dingtalkLoginOptions(service: Pick<DingtalkService, 'active'>, allowPasswordLogin: () => boolean): { dingtalk: true; password: boolean } | null {
    return service.active() ? { dingtalk: true, password: allowPasswordLogin() } : null;
}

