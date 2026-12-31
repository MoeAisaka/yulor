import { Fastify } from "../types";
import { debug } from "@/utils/log";
import { auth } from "@/app/auth/auth";
import { GLOBAL_BODY_LIMIT } from "@/app/api/bodyLimits";
import { requireLeadRun } from '@/lmc/specialists/leadWorkers';
import { parseRuntimeScope, allowsRuntimeHttp } from '@/lmc/access/runtimeScope';
import { db } from '@/storage/db';
import { PENDING_APPROVAL_BODY, extractAuthorizationToken, parseBearerAuthorization, shouldRefusePendingRequest, type PendingGuardDeps } from '@/lmc/access/pendingApproval';

const pendingGuardDeps: PendingGuardDeps = {
    verifyToken: (token: string) => auth.verifyToken(token),
    lookupRole: async (accountId: string) => (await db.account.findUnique({ where: { id: accountId }, select: { role: true } }))?.role ?? null,
};

export function enableAuthentication(app: Fastify) {
    // Reject unauthenticated or pending-approval requests to large-body routes (> GLOBAL_BODY_LIMIT)
    // BEFORE Fastify buffers or JSON-parses 10 MiB–1 GiB payloads in memory/disk.
    app.addHook('onRequest', async (request: any, reply: any) => {
        const method = typeof request.method === 'string' ? request.method.toUpperCase() : 'GET';
        if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
        const routeBodyLimit = (request.routeOptions as { bodyLimit?: number } | undefined)?.bodyLimit;
        if (typeof routeBodyLimit !== 'number' || routeBodyLimit <= GLOBAL_BODY_LIMIT) return;
        const parsedBearer = parseBearerAuthorization(request.headers.authorization);
        if (!parsedBearer.isBearer || !parsedBearer.token) {
            return reply.code(401).send({ error: 'Missing authorization header' });
        }
        const verified = await auth.verifyToken(parsedBearer.token);
        if (!verified) {
            return reply.code(401).send({ error: 'Invalid token' });
        }
        request.verifiedAuth = verified;
        if (await shouldRefusePendingRequest({
            method,
            url: request.url,
            verifiedUserId: verified.userId,
            hasBearer: true,
            cookie: request.headers.cookie,
        }, pendingGuardDeps)) {
            return reply.code(403).send(PENDING_APPROVAL_BODY);
        }
    });

    // Covers routes with custom authentication (including routes accepting a bare Authorization token)
    // as well as app.authenticate.
    app.addHook('preHandler', async (request: any, reply: any) => {
        const header = request.headers.authorization;
        const parsedBearer = parseBearerAuthorization(header);
        const rawToken = parsedBearer.isBearer ? parsedBearer.token : extractAuthorizationToken(header);
        const hasAuthHeader = rawToken !== null;
        const verified = hasAuthHeader
            ? (parsedBearer.isBearer && request.verifiedAuth !== undefined ? request.verifiedAuth : await auth.verifyToken(rawToken))
            : null;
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
        if (request.method === 'POST' && parsedUrl.pathname === '/v1/lmc/specialists/hr-intake'
            && (!scope?.specialistService || scope.specialistChildWorker || !scope.specialistId || !scope.specialistRunId)) {
            return reply.code(403).send({ code: 'hr_specialist_required', error: 'An active Cyber HR session is required' });
        }
        if (scope?.specialistService && request.method === 'POST') {
            if (/^\/v1\/lmc\/specialists\/[^/]+\/dispatch$/.test(parsedUrl.pathname)) {
                return reply.code(403).send({ code: 'specialist_cannot_dispatch', error: 'Specialists cannot dispatch specialists' });
            }
            if (scope.specialistChildWorker && /^\/v1\/lmc\/(?:orchestration\/spawn-worker|cluster\/runs|machines\/[^/]+\/runs)$/.test(parsedUrl.pathname)) {
                return reply.code(403).send({ code: 'worker_recursion_forbidden', error: 'Workers cannot spawn workers' });
            }
        }
        if (!scope || !(await allowsRuntimeHttp(scope, request.method, parsedUrl.pathname, request.body, parsedUrl.searchParams, verified.userId))) return reply.code(403).send({ error: 'Session credential cannot access this resource' });
        if (scope.specialistChildWorker && parsedUrl.pathname.startsWith('/v1/lmc/marketplace/')
            && !await requireLeadRun(scope, verified.userId).catch(() => null)) {
            return reply.code(403).send({ code: 'specialist_session_revoked', error: 'Worker access revoked' });
        }
        if (scope.allowChildWorkers && request.method === 'GET') {
            const target = parsedUrl.pathname.match(/^\/v1\/lmc\/sessions\/([^/]+)\/transcript$/)?.[1]
                ?? parsedUrl.pathname.match(/^\/v3\/sessions\/([^/]+)\/messages$/)?.[1];
            if (target && target !== scope.sessionId && !await requireLeadRun(scope, verified.userId).catch(() => null)) {
                return reply.code(403).send({ code: 'specialist_session_revoked', error: 'Worker access revoked' });
            }
        }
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
