import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { memoryBackend } from './config';
import { authenticateToken, tokenScope, unauthorized } from './mcpTokens';
import { callTool, describeTool, headerSpace, knownTool } from './mcpTools';
import { readable } from './spaces';
import { denied, MemoryError } from './types';

const endpoint = '/v1/lmc/memory/mcp';
const versions = ['2025-03-26', '2024-11-05'];
const methods = new Set(['initialize', 'notifications/initialized', 'notifications/cancelled', 'notifications/progress',
    'ping', 'tools/list', 'tools/call']);
const id = z.union([z.string().max(256), z.number().int()]);
const envelope = z.strictObject({
    jsonrpc: z.literal('2.0'), id: id.optional(), method: z.string().min(1).max(128), params: z.unknown().optional(),
});
const params = z.strictObject({ _meta: z.record(z.string().max(256), z.unknown()).optional() });
const initialize = params.extend({
    protocolVersion: z.string().min(1).max(64),
    capabilities: z.record(z.string().max(128), z.unknown()),
    clientInfo: z.object({ name: z.string().min(1).max(256), version: z.string().max(128) }),
});
const call = params.extend({
    name: z.string().min(1).max(128),
    arguments: z.record(z.string().max(128), z.unknown()).default({}),
});
const progress = params.extend({ progressToken: id, progress: z.number(), total: z.number().optional(),
    message: z.string().max(4096).optional() });
const cancelled = params.extend({ requestId: id, reason: z.string().max(4096).optional() });

function credential(req: FastifyRequest) {
    const fields = ['authorization', 'x-yulor-memory-key', 'x-nmem-api-key'];
    // Node can discard duplicate Authorization fields when constructing headers.
    const supplied = req.raw.rawHeaders.filter((key, i) => i % 2 === 0 && fields.includes(key.toLowerCase()));
    if (supplied.length !== 1) unauthorized();
    const name = supplied[0].toLowerCase();
    const value = req.headers[name];
    if (typeof value !== 'string') unauthorized();
    return name === 'authorization' ? /^Bearer ([^\s,]+)$/i.exec(value)?.[1] ?? unauthorized() : value;
}

function error(id: string | number | null, code: number, message: string) {
    return { jsonrpc: '2.0', id, error: { code, message } };
}

export function registerMcpHttp(api: FastifyInstance, origin: string) {
    api.register(async scope => {
        // Stateless Streamable HTTP. Responses are JSON and there is no server-initiated SSE channel.
        scope.get(endpoint, async (_, reply) => reply.header('Allow', 'POST').code(405).send());
        scope.setErrorHandler((err, _req, reply) => {
            const status = (err as { statusCode?: number }).statusCode;
            const code = status === 413 || status === 415 ? status : 400;
            return reply.code(code).send(error(null, -32700, 'Invalid JSON payload'));
        });

        async function handle(req: FastifyRequest, reply: FastifyReply) {
            const started = performance.now();
            reply.header('Cache-Control', 'no-store');
            let requestId: string | number | null = null;
            let method = req.method === 'POST' ? 'unknown' : 'health';
            let toolName: string | null = null;
            let identity: { tokenId: string; tokenPrefix: string; tokenKind: string } | undefined;
            let verdict = 'deny';
            try {
                if (req.headers.origin !== undefined && req.headers.origin !== origin) denied();
                if (await memoryBackend() === 'external-nmem') {
                    return reply.code(503).send({ error: 'memory_backend_external' });
                }
                const row = await authenticateToken(credential(req));
                identity = { tokenId: row.id, tokenPrefix: row.tokenPrefix, tokenKind: row.tokenKind };
                const { access, tools } = await tokenScope(row);
                if (!z.strictObject({}).safeParse(req.query).success) {
                    return reply.code(400).send(error(null, -32600, 'Unexpected query'));
                }
                if (method === 'health') {
                    readable(access, headerSpace(req.headers));
                    verdict = 'allow';
                    return { status: 'ok', protocolVersions: versions };
                }

                const parsed = envelope.safeParse(req.body);
                if (!parsed.success) return reply.code(400).send(error(null, -32600, 'Invalid Request'));
                const message = parsed.data;
                requestId = message.id ?? null;
                if (!methods.has(message.method)) return error(requestId, -32601, 'Method not found');
                method = message.method;
                const selected = headerSpace(req.headers);
                if (selected) readable(access, selected);
                const version = req.headers['mcp-protocol-version'];
                if (version !== undefined && (typeof version !== 'string' || !versions.includes(version))) {
                    return reply.code(400).send(error(requestId, -32600, 'Unsupported protocol version'));
                }
                const args = message.params === undefined ? {} : message.params;
                if (method.startsWith('notifications/')) {
                    if (requestId !== null) return reply.code(400).send(error(requestId, -32600, 'Invalid notification'));
                    if (method === 'notifications/cancelled') cancelled.parse(args);
                    else if (method === 'notifications/progress') progress.parse(args);
                    else params.parse(args);
                    verdict = 'allow';
                    return reply.code(202).send();
                }
                if (requestId === null) return reply.code(400).send(error(null, -32600, 'Missing request ID'));

                let result: unknown;
                switch (method) {
                    case 'initialize': {
                        const { protocolVersion } = initialize.parse(args);
                        result = {
                            protocolVersion: versions.includes(protocolVersion) ? protocolVersion : versions[0],
                            capabilities: { tools: { listChanged: false } },
                            serverInfo: { name: 'yulor-memory', version: '1.0.0' },
                        };
                        break;
                    }
                    case 'ping':
                        params.parse(args);
                        result = {};
                        break;
                    case 'tools/list':
                        params.extend({ cursor: z.literal('').optional() }).parse(args);
                        result = { tools: tools.map(describeTool) };
                        break;
                    case 'tools/call': {
                        const input = call.parse(args);
                        if (!knownTool(input.name)) return error(requestId, -32602, 'Unknown tool');
                        toolName = input.name;
                        if (!tools.includes(input.name)) denied();
                        const value = await callTool(access, input.name, input.arguments, selected);
                        result = { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false };
                        break;
                    }
                    default: return error(requestId, -32601, 'Method not found');
                }
                verdict = 'allow';
                return { jsonrpc: '2.0', id: requestId, result };
            } catch (err) {
                if (err instanceof MemoryError) {
                    if (err.status === 401) return reply.header('WWW-Authenticate', 'Bearer').code(401).send({ error: 'unauthorized' });
                    if (err.status === 403) return reply.code(403).send(error(requestId, -32003, 'Forbidden'));
                    if (err.status < 500) return error(requestId, -32000, err.message);
                }
                if (err instanceof z.ZodError) return error(requestId, -32602, 'Invalid params');
                verdict = 'error';
                return reply.code(500).send(error(requestId, -32603, 'Internal error'));
            } finally {
                // No attacker-controlled method, tool, arguments, headers or exception text in audit events.
                console.info(JSON.stringify({ event: 'memory_mcp', ...identity, method, toolName, verdict,
                    latencyMs: Math.round(performance.now() - started) }));
            }
        }
        scope.get(endpoint + '/health', handle);
        scope.post(endpoint, { bodyLimit: 2 * 1024 * 1024 }, handle);
    });
}
