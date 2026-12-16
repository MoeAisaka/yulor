import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccessError } from '../policy';
import { OidcConfigError, OidcConfigPatchSchema, type OidcConfigPatch, type OidcConfigView } from './config';
import { OIDC_CALLBACK_PATH, type OidcCallbackResult, type OidcService } from './service';

export const OIDC_NONCE_COOKIE = 'lmc_oidc_nonce';

type Deps = {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string } | null>;
    service: OidcService;
    multiAccountEnabled: () => boolean;
    config: {
        view: () => OidcConfigView;
        update: (patch: OidcConfigPatch, actorId: string) => { view: OidcConfigView; changes: Record<string, unknown> };
    };
    audit: (entry: { actorId: string; targetId: string; action: string; after?: Record<string, unknown> }) => Promise<void>;
    sessionCookie: (token: string) => string;
};

const accountParams = z.object({ accountId: z.string().min(1).max(191).regex(/^[A-Za-z0-9_-]+$/) }).strict();
const startBody = z.object({ returnPath: z.string().max(512).optional() }).strict();
const callbackQuery = z.object({
    code: z.string().max(1024).optional(),
    state: z.string().max(128).optional(),
    error: z.string().max(256).optional(),
    error_description: z.string().max(512).optional(),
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
    const safePath = returnPath.startsWith('/') && !returnPath.startsWith('//') && !returnPath.startsWith('/v1/')
        ? returnPath
        : '/';
    const url = new URL(safePath, 'http://placeholder.invalid');
    if (url.origin !== 'http://placeholder.invalid' || !url.pathname.startsWith('/') || url.pathname.startsWith('//') || url.pathname.startsWith('/v1/')) {
        return `/?oidc=${encodeURIComponent(result)}`;
    }
    url.searchParams.set('oidc', result);
    const out = url.pathname + url.search + url.hash;
    return out.startsWith('/') && !out.startsWith('//') ? out : `/?oidc=${encodeURIComponent(result)}`;
}

export function registerOidcRoutes(app: FastifyInstance, deps: Deps) {
    const secure = deps.origin.startsWith('https:');
    const nonceCookie = (value: string, maxAge: number) =>
        `${OIDC_NONCE_COOKIE}=${value}; Path=${OIDC_CALLBACK_PATH}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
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
            if (req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'origin_invalid' });
            }
        });
        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) return reply.code(error.status).send({ error: error.message, code: error.code });
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '统一登录操作失败，请稍后重试', code: 'oidc_error' });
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
            if (!deps.service.active()) throw new AccessError(404, 'not_enabled', '统一登录尚未启用');
        };
        const requireMultiAccount = () => {
            if (!deps.multiAccountEnabled()) throw new AccessError(404, 'not_enabled', '统一登录尚未启用');
        };

        // ---- Admin settings ----
        scope.get('/v1/lmc/auth/oidc/config', async (req) => {
            requireMultiAccount();
            const { userId } = await webUser(req);
            await deps.service.assertAdmin(userId);
            return { config: deps.config.view(), callbackUrl: deps.origin + OIDC_CALLBACK_PATH };
        });
        scope.put('/v1/lmc/auth/oidc/config', { bodyLimit: 8192 }, async (req) => {
            requireMultiAccount();
            const { userId } = await webUser(req);
            await deps.service.assertAdmin(userId);
            const patch = parse(OidcConfigPatchSchema, req.body);
            let result;
            try {
                result = deps.config.update(patch, userId);
            } catch (error) {
                if (error instanceof OidcConfigError) {
                    throw new AccessError(400, error.code, error.code === 'incomplete_config' ? '开启前需要填写完整的 Issuer、Client ID 与 Client Secret' : '配置无效');
                }
                throw error;
            }
            if (Object.keys(result.changes).length) {
                await deps.audit({ actorId: userId, targetId: 'oidc', action: 'oidc.config.update', after: result.changes });
            }
            return { config: result.view, callbackUrl: deps.origin + OIDC_CALLBACK_PATH };
        });
        scope.post('/v1/lmc/auth/oidc/config/test', async (req) => {
            requireMultiAccount();
            const { userId } = await webUser(req);
            return deps.service.adminTestConfig(userId);
        });

        // ---- Sign-in ----
        scope.post('/v1/lmc/auth/oidc/login/start', { bodyLimit: 2048 }, async (req, reply) => {
            requireFeature();
            if (req.headers.origin !== deps.origin) throw new AccessError(403, 'origin_invalid', '请求来源无效');
            if (!allow('login:' + req.ip, 120)) throw new AccessError(429, 'rate_limit', '尝试次数过多，请稍后重试');
            const body = parse(startBody, req.body ?? {});
            const started = await deps.service.startAuthorization({ purpose: 'login' }, body.returnPath);
            reply.header('Set-Cookie', nonceCookie(started.nonce, 600));
            return { authorizeUrl: started.authorizeUrl };
        });

        scope.get(OIDC_CALLBACK_PATH, async (req, reply) => {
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
                return reply.send(`<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${href}"><title>Yulor</title></head><body><a href="${href}">Continue</a></body></html>`);
            };
            const clearNonce = nonceCookie('', 0);
            if (!allow('callback:' + req.ip, 120)) return sendRedirect(withResult('/', 'rate_limited'), [clearNonce]);
            let result: OidcCallbackResult;
            try {
                result = await deps.service.handleCallback({
                    state: query.state,
                    code: query.code,
                    error: query.error,
                    nonce: readCookie(req, OIDC_NONCE_COOKIE),
                });
            } catch {
                result = { kind: 'error', code: 'upstream_error', returnPath: '/' };
            }
            if (result.kind === 'login') {
                return sendRedirect(
                    withResult(result.returnPath, result.pendingApproval ? 'pending_approval' : 'signed_in'),
                    [clearNonce, deps.sessionCookie(result.token)],
                );
            }
            if (result.kind === 'bound') return sendRedirect(withResult(result.returnPath, 'bound'), [clearNonce]);
            return sendRedirect(withResult(result.returnPath, result.code), [clearNonce]);
        });

        // ---- Member self-service ----
        scope.get('/v1/lmc/auth/oidc/me', async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            return deps.service.me(userId);
        });
        scope.post('/v1/lmc/auth/oidc/bind/start', { bodyLimit: 2048 }, async (req, reply) => {
            requireFeature();
            const { userId, token } = await webUser(req);
            if (!allow('bind:' + userId, 20)) throw new AccessError(429, 'rate_limit', '尝试次数过多，请稍后重试');
            const body = parse(startBody, req.body ?? {});
            const started = await deps.service.startAuthorization({ purpose: 'bind', accountId: userId, bearerToken: token }, body.returnPath);
            reply.header('Set-Cookie', nonceCookie(started.nonce, 600));
            return { authorizeUrl: started.authorizeUrl };
        });
        scope.delete('/v1/lmc/auth/oidc/me/binding', async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            return deps.service.unbindSelf(userId);
        });

        // ---- Admin bindings ----
        scope.get('/v1/lmc/auth/oidc/bindings', async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            return { bindings: await deps.service.adminList(userId) };
        });
        scope.delete('/v1/lmc/auth/oidc/bindings/:accountId', async (req) => {
            requireFeature();
            const { userId } = await webUser(req);
            const { accountId } = parse(accountParams, req.params);
            return deps.service.adminUnbind(userId, accountId);
        });
    });
}
