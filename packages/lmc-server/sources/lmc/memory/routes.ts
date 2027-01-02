import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LARGE_JSON_BODY_LIMIT } from '@/app/api/bodyLimits';
import { parseBearerAuthorization } from '../access/pendingApproval';
import { readSessionCookie } from '../sessionCookies';
import { registerMcpHttp } from './mcpHttp';
import { canManageServices, issueToken, listTokens, personalToken, revokeToken, serviceToken } from './mcpTokens';
import { attachResourceBridge, syncResources } from './resourceBridge';
import { commit, commitInput, extract, extractInput, runs } from './distill';
import { compileWorkingSnapshot, summaryInput } from './workingMemory';
import { shadowCompare, shadowInput } from './shadowCompare';
import { parseRecords } from './sanitizer';
import { backup, exportMemory, restoreMemory } from './backup';
import { configInput, memoryBackend, publicConfig, setConfig } from './config';
import { reindex } from './embeddings';
import { importInput, importNmem, ImportPreviews } from './nmemImport';
import { isAdmin, resolveActor, type Actor, type Verified } from './rbac';
import { operations } from './operations';
import { provision, readable } from './spaces';
import { deleteMemory } from './store';
import { denied, locator, MemoryError, memoryId, spaceId, subspace } from './types';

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
        registerMcpHttp(api, deps.origin);
        const detach = attachResourceBridge();
        const previews = new ImportPreviews();
        api.addHook('onClose', async () => {
            previews.clear();
            detach();
        });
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
            return { actor: await resolveActor(verified, configOnly), session: verified.kind === 'session', device: verified.kind === 'device' };
        }

        function route<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', name: string, schema: z.ZodType<T>,
            action: (actor: Actor, data: T, params: unknown) => Promise<unknown>, admin: boolean | 'routine' | 'service' = false) {
            const path = '/v1/lmc/memory/' + name;
            api.route({ method, url: path,
                ...(['import', 'restore'].includes(name) ? { bodyLimit: LARGE_JSON_BODY_LIMIT } : {}),
                async handler(req, reply) {
                    reply.header('Cache-Control', 'no-store');
                    // Revocation stays available when memory has been switched off.
                    const management = name === 'config' || (name.startsWith('mcp-tokens') && method !== 'POST');
                    const { actor, session, device } = await auth(req, management);
                    // The direct host Agent uses a device bearer. No session bearer gets routine privileges.
                    if (admin === 'service') {
                        if (!canManageServices(actor)) denied();
                    } else if (admin && !isAdmin(actor) && !(admin === 'routine' && device && actor.role === 'admin')) denied();
                    if (session && !allowsMemoryRuntime(method, path, !!actor.group)) denied();
                    if (!management && await memoryBackend() === 'external-nmem') {
                        throw new MemoryError(409, 'native_memory_disabled');
                    }
                    if (method !== 'GET') empty.parse(req.query);
                    return action(actor, parseRecords(schema, method === 'GET' ? req.query : req.body), req.params);
                },
            });
        }
        const tokenId = z.strictObject({ id: memoryId });
        route('GET', 'mcp-tokens', z.strictObject({ includeService: z.enum(['0', '1']).optional() }),
            (actor, data) => listTokens(actor, data.includeService === '1' ? 'both' : 'personal'));
        route('POST', 'mcp-tokens', personalToken, (actor, data) => issueToken(actor, deps.origin, data));
        route('DELETE', 'mcp-tokens/:id', empty.prefault({}), (actor, _, params) => revokeToken(actor, tokenId.parse(params).id, false));
        route('GET', 'mcp-tokens/service', empty, actor => listTokens(actor, 'service'), 'service');
        route('POST', 'mcp-tokens/service', serviceToken, (actor, data) => issueToken(actor, deps.origin, data), 'service');
        route('DELETE', 'mcp-tokens/service/:id', empty.prefault({}),
            (actor, _, params) => revokeToken(actor, tokenId.parse(params).id, true), 'service');
        route('POST', 'resource-hub/resync', z.strictObject({ dryRun: z.boolean().default(false) }),
            (_, data) => syncResources(data.dryRun), true);
        route('POST', 'distill/extract', extractInput, (actor, data) => extract(actor.id, data), 'routine');
        route('POST', 'distill/commit', commitInput, (actor, data) => commit(actor.id, data), 'routine');
        route('GET', 'distill/runs', z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(20) }),
            (_, data) => runs(data.limit), 'routine');
        route('PUT', 'spaces/:spaceId/working-memory', summaryInput, async (actor, data, params) =>
            compileWorkingSnapshot(await provision(actor), target.parse(params).spaceId, data));
        route('POST', 'shadow-compare', shadowInput, async (actor, data) => shadowCompare(await provision(actor), data), true);
        route('GET', 'config', empty, publicConfig, true);
        route('PUT', 'config', configInput, (_, value) => setConfig(value), true);
        for (const op of Object.values(operations)) route(op.method, op.path, z.unknown(), op.execute);
        route('POST', 'spaces', z.strictObject({ subspace }), async (actor, data) =>
            ({ spaces: (await provision(actor, data.subspace)).spaces }));
        route('DELETE', 'memories', locator, async (a, data) => deleteMemory(await provision(a), data));
        route('POST', 'import', importInput, async (a, data) => importNmem(await provision(a), data, previews), true);
        route('GET', 'export', target, async (a, data) => exportMemory(await provision(a), data.spaceId), true);
        route('POST', 'restore', backup, async (a, data) => restoreMemory(await provision(a), data), true);
        route('POST', 'reindex-embeddings', batch, async (a, data) =>
            reindex(readable(await provision(a), data.spaceId), data.cursor), true);
    });
}
