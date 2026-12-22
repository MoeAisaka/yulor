import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { db } from '@/storage/db';
import { AccessError, type AccountRole } from './policy';
import { parseRuntimeScope } from './runtimeScope';
import {
    browserCookieStore,
    BrowserCookieSyncPutSchema,
    SAFE_COOKIE_ACCOUNT_ID_RE,
} from './browserCookies';

export interface BrowserCookieRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: unknown } | null>;
    loadAccount?: (userId: string) => Promise<{ id: string; role: AccountRole; enabled: boolean } | null>;
    verifyHostMachineOwnedBy?: (machineId: string, ownerAccountId: string) => Promise<boolean>;
}

const syncQuerySchema = z.object({
    accountId: z.string().regex(SAFE_COOKIE_ACCOUNT_ID_RE).optional(),
    sinceRevision: z.coerce.number().int().nonnegative().optional(),
    machineId: z.string().trim().min(1).max(191).optional(),
}).strict();

const deleteQuerySchema = z.object({
    accountId: z.string().regex(SAFE_COOKIE_ACCOUNT_ID_RE).optional(),
    machineId: z.string().trim().min(1).max(191).optional(),
}).strict();

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : '';
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const res = schema.safeParse(value);
    if (!res.success) {
        throw new AccessError(400, 'invalid_input', '浏览器登录态同步参数格式无效');
    }
    return res.data;
}

export function registerBrowserCookieRoutes(app: FastifyInstance, deps: BrowserCookieRouteDeps): void {
    const blockedHostnames: string[] = [];
    try {
        const host = new URL(deps.origin).hostname;
        if (host) blockedHostnames.push(host);
    } catch {
        // Ignore unparseable origin.
    }

    const loadAccount = deps.loadAccount ?? (async (userId: string) => {
        const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
        if (!acct) return null;
        return { id: acct.id, role: acct.role as AccountRole, enabled: acct.enabled };
    });

    const verifyHostMachineOwnedBy = deps.verifyHostMachineOwnedBy ?? (async (machineId: string, ownerAccountId: string) => {
        const row = await db.machine.findFirst({ where: { id: machineId, accountId: ownerAccountId }, select: { id: true } });
        return Boolean(row);
    });

    app.register(async (scope) => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'invalid_origin' });
            }
        });

        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '浏览器登录态同步失败', code: 'browser_cookie_sync_error' });
        });

        const requireAuth = async (req: FastifyRequest, allowedKinds: readonly string[]) => {
            const verified = await deps.verifyToken(bearerToken(req));
            if (!verified) throw new AccessError(401, 'auth_required', '请先登录 Yulor');
            if (!allowedKinds.includes(verified.kind)) {
                throw new AccessError(403, 'runtime_token_required', '浏览器登录态同步仅限受信任 Agent 通道调用');
            }
            if (verified.kind === 'session' && parseRuntimeScope(verified.extras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话禁止同步个人浏览器登录态');
            }
            const account = await loadAccount(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
            }
            return { ...account, tokenKind: verified.kind, tokenExtras: verified.extras };
        };

        /**
         * Resolves which account's cookie vault this call may access:
         * - `session` tokens: strictly own account (`actor.id`), never another account.
         * - `web` tokens (DELETE only): own account for non-admins; full admin may wipe any member.
         * - `device` tokens: own account (`actor.id` / `__owner__`), OR when `actor.role === 'admin'`
         *   and a valid admin-owned `machineId` is verified, a hosted enabled member account.
         */
        const resolveTargetAccountId = async (
            actor: { id: string; role: AccountRole; tokenKind: string },
            requestedAccountId: string | undefined,
            machineIdForHostCheck?: string,
        ): Promise<string> => {
            if (!requestedAccountId || requestedAccountId === '__owner__' || requestedAccountId === actor.id) {
                return actor.id;
            }
            if (actor.tokenKind === 'session') {
                throw new AccessError(403, 'forbidden', '会话令牌仅可同步本人浏览器登录态');
            }
            if (actor.role !== 'admin') {
                throw new AccessError(403, 'forbidden', '无权同步其他成员的浏览器登录态');
            }
            if (actor.tokenKind === 'device') {
                if (!machineIdForHostCheck) {
                    throw new AccessError(400, 'machine_id_required', '跨成员同步必须提供宿主机标识');
                }
                const owned = await verifyHostMachineOwnedBy(machineIdForHostCheck, actor.id);
                if (!owned) {
                    throw new AccessError(403, 'machine_forbidden', '当前宿主机无权代理该成员的浏览器同步');
                }
            }
            const target = await loadAccount(requestedAccountId);
            if (!target || !target.enabled) {
                throw new AccessError(404, 'account_not_found', '目标成员账号不存在或已停用');
            }
            return target.id;
        };

        scope.get('/v1/lmc/browser-cookies/sync', async (req) => {
            const actor = await requireAuth(req, ['session', 'device']);
            const query = parse(syncQuerySchema, req.query ?? {});
            const targetAccountId = await resolveTargetAccountId(actor, query.accountId, query.machineId);
            return browserCookieStore.getBrowserCookies(targetAccountId, {
                sinceRevision: query.sinceRevision,
                blockedHostnames,
            });
        });

        scope.put('/v1/lmc/browser-cookies/sync', { bodyLimit: 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['session', 'device']);
            const body = parse(BrowserCookieSyncPutSchema, req.body ?? {});
            const targetAccountId = await resolveTargetAccountId(actor, body.accountId, body.sourceMachineId);
            return browserCookieStore.putBrowserCookies(targetAccountId, body, { blockedHostnames });
        });

        scope.delete('/v1/lmc/browser-cookies/sync', async (req) => {
            const actor = await requireAuth(req, ['web', 'session', 'device']);
            const query = parse(deleteQuerySchema, req.query ?? {});
            const targetAccountId = await resolveTargetAccountId(actor, query.accountId, query.machineId);
            return browserCookieStore.deleteBrowserCookies(targetAccountId);
        });
    });
}
