import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LARGE_JSON_BODY_LIMIT } from '@/app/api/bodyLimits';
import { parseBearerAuthorization } from '../access/pendingApproval';
import { readSessionCookie } from '../sessionCookies';
import { parseRecords } from './sanitizer';
import { backup, exportMemory, restoreMemory } from './backup';
import { configInput, memoryBackend, publicConfig, setConfig } from './config';
import { reindex } from './embeddings';
import { importInput, importNmem } from './nmemImport';
import { isAdmin, resolveActor, type Actor, type Verified } from './rbac';
import { operations } from './operations';
import { provision, readable } from './spaces';
import { deleteMemory } from './store';
import { denied, locator, MemoryError, spaceId, subspace } from './types';

const empty = z.strictObject({});
const target = z.strictObject({ spaceId });
const batch = target.extend({ cursor: z.string().regex(/^[\w-]{0,64}$/).optional() });
export function allowsMemoryRuntime(method: string, path: string, group: boolean) {
    return Object.values(operations).some(op =>
        op.method === method && '/v1/lmc/memory/' + op.path === path && (!group || op.group));
}

type Deps = { origin: string; verifyToken: (value: string) => Promise<Verified | null> };
export function registerMemoryRoutes(app: FastifyInstance, deps: Deps) {
    app.register(async api => {
        api.setErrorHandler((err, _req, reply) => {
            if (err instanceof MemoryError) return reply.code(err.status).send({ error: err.message, reasons: err.reasons, recordId: err.recordId });
            if (err instanceof z.ZodError || err instanceof SyntaxError) return reply.code(400).send({ error: 'invalid_memory_input' });
            if ((err as { statusCode?: number }).statusCode === 413) return reply.code(413).send({ error: 'memory_payload_too_large' });
            return reply.code(500).send({ error: 'memory_unavailable' });
        });

        async function auth(req: FastifyRequest, configOnly: boolean) {
            if (req.headers.origin && req.headers.origin !== deps.origin) denied();
            const bearer = parseBearerAuthorization(req.headers.authorization);
            const raw = req.headers.authorization ? bearer.token : readSessionCookie(req.headers.cookie);
            const verified = raw && await deps.verifyToken(raw);
            if (!verified) throw new MemoryError(401, 'unauthorized');
            if (!bearer.token && (verified.kind !== 'web' || (req.method !== 'GET' && req.headers.origin !== deps.origin))) denied();
            return { actor: await resolveActor(verified, configOnly), session: verified.kind === 'session' };
        }

        function route<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', name: string, schema: z.ZodType<T>,
            action: (actor: Actor, data: T) => Promise<unknown>, admin = false) {
            const path = '/v1/lmc/memory/' + name;
            api.route({ method, url: path,
                ...(['import', 'restore'].includes(name) ? { bodyLimit: LARGE_JSON_BODY_LIMIT } : {}),
                async handler(req, reply) {
                    reply.header('Cache-Control', 'no-store');
                    const { actor, session } = await auth(req, name === 'config');
                    if (admin && !isAdmin(actor)) denied();
                    if (session && !allowsMemoryRuntime(method, path, !!actor.group)) denied();
                    if (name !== 'config' && await memoryBackend() === 'external-nmem') {
                        throw new MemoryError(409, 'native_memory_disabled');
                    }
                    if (method !== 'GET') empty.parse(req.query);
                    return action(actor, parseRecords(schema, method === 'GET' ? req.query : req.body));
                },
            });
        }
        route('GET', 'config', empty, publicConfig, true);
        route('PUT', 'config', configInput, (_, value) => setConfig(value), true);
        for (const op of Object.values(operations)) route(op.method, op.path, z.unknown(), op.execute);
        route('POST', 'spaces', z.strictObject({ subspace }), async (actor, data) =>
            ({ spaces: (await provision(actor, data.subspace)).spaces }));
        route('DELETE', 'memories', locator, async (a, data) => deleteMemory(await provision(a), data));
        route('POST', 'import', importInput, async (a, data) => importNmem(await provision(a), data), true);
        route('GET', 'export', target, async (a, data) => exportMemory(await provision(a), data.spaceId), true);
        route('POST', 'restore', backup, async (a, data) => restoreMemory(await provision(a), data), true);
        route('POST', 'reindex-embeddings', batch, async (a, data) =>
            reindex(readable(await provision(a), data.spaceId), data.cursor), true);
    });
}
