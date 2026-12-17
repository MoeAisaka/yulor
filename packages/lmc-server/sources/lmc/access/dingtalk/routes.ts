import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccessError } from '../policy';
import { DingtalkConfigError, DingtalkConfigPatchSchema, type DingtalkConfigPatch, type DingtalkConfigView } from './config';
import { CALLBACK_PATH, type CallbackResult, type DingtalkService } from './service';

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
};

const accountParams = z.object({ accountId: z.string().min(1).max(191).regex(/^[A-Za-z0-9_-]+$/) }).strict();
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
        // 32 KiB: the group allowlist alone may carry 100 conversation ids of up to 128 characters.
        scope.put('/v1/lmc/dingtalk/config', { bodyLimit: 32768 }, async (req) => {
            requireMultiAccount();
            const { userId } = await webUser(req);
            await deps.service.assertAdmin(userId);
            const patch = parse(DingtalkConfigPatchSchema, req.body);
            let result;
            try {
                result = deps.config.update(patch, userId);
            } catch (error) {
                if (error instanceof DingtalkConfigError) {
                    throw new AccessError(400, error.code, error.code === 'incomplete_config' ? '开启前需要填写完整的 Client ID、App Secret 与 Corp ID' : '配置无效');
                }
                throw error;
            }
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

        // ---- Sign-in ----
        scope.post('/v1/lmc/dingtalk/login/start', { bodyLimit: 2048 }, async (req, reply) => {
            requireFeature();
            if (req.headers.origin !== deps.origin) throw new AccessError(403, 'origin_invalid', '请求来源无效');
            if (!allow('login:' + req.ip, 30)) throw new AccessError(429, 'rate_limit', '尝试次数过多，请稍后重试');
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

