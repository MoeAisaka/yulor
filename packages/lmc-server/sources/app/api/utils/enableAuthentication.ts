import { Fastify } from "../types";
import { debug } from "@/utils/log";
import { auth } from "@/app/auth/auth";
import { parseRuntimeScope, allowsRuntimeHttp } from '@/lmc/access/runtimeScope';
import { db } from '@/storage/db';
import { PENDING_APPROVAL_BODY, extractAuthorizationToken, parseBearerAuthorization, shouldRefusePendingRequest, type PendingGuardDeps } from '@/lmc/access/pendingApproval';

const pendingGuardDeps: PendingGuardDeps = {
    verifyToken: (token: string) => auth.verifyToken(token),
    lookupRole: async (accountId: string) => (await db.account.findUnique({ where: { id: accountId }, select: { role: true } }))?.role ?? null,
};

export function enableAuthentication(app: Fastify) {
    // Covers routes with custom authentication (including routes accepting a bare Authorization token)
    // as well as app.authenticate.
    app.addHook('preHandler', async (request: any, reply: any) => {
        const header = request.headers.authorization;
        const parsedBearer = parseBearerAuthorization(header);
        const rawToken = parsedBearer.isBearer ? parsedBearer.token : extractAuthorizationToken(header);
        const hasAuthHeader = rawToken !== null;
        const verified = hasAuthHeader ? await auth.verifyToken(rawToken) : null;
        if (parsedBearer.isBearer) request.verifiedAuth = verified;
        // Self-onboarded accounts waiting for an administrator: fail closed outside the allowlist.
        if (await shouldRefusePendingRequest({
            method: request.method,
            url: request.url,
            verifiedUserId: verified?.userId ?? null,
            hasBearer: hasAuthHeader,
            cookie: request.headers.cookie,
        }, pendingGuardDeps)) return reply.code(403).send(PENDING_APPROVAL_BODY);
        if (!hasAuthHeader) return;
        if (verified?.kind !== 'session') return;
        const scope = parseRuntimeScope(verified.extras);
        const parsedUrl = new URL(request.url, 'http://localhost');
        if (!scope || !(await allowsRuntimeHttp(scope, request.method, parsedUrl.pathname, request.body, parsedUrl.searchParams, verified.userId))) return reply.code(403).send({ error: 'Session credential cannot access this resource' });
        request.runtimeScope = scope;
    });
    app.decorate('authenticate', async function (request: any, reply: any) {
        try {
            const authHeader = request.headers.authorization;
            const route = request.routeOptions?.url || '<unmatched>';
            debug({ module: 'auth' }, `auth:check route=${route} hasHeader=${!!authHeader}`);
            const parsedBearer = parseBearerAuthorization(authHeader);
            if (!parsedBearer.isBearer || !parsedBearer.token) {
                debug({ module: 'auth' }, 'auth:failed reason=missing-or-invalid-header');
                return reply.code(401).send({ error: 'Missing authorization header' });
            }

            const verified = request.verifiedAuth ?? await auth.verifyToken(parsedBearer.token);
            if (!verified) {
                debug({ module: 'auth' }, 'auth:failed reason=invalid-token');
                return reply.code(401).send({ error: 'Invalid token' });
            }

            debug({ module: 'auth' }, `auth:success userId=${verified.userId}`);
            request.userId = verified.userId;
            request.authKind = verified.kind;
        } catch (error) {
            return reply.code(401).send({ error: 'Authentication failed' });
        }
    });
}
