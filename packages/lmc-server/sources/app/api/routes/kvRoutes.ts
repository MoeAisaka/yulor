import { z } from "zod";
import { Fastify } from "../types";
import { db } from "@/storage/db";
import { kvGet } from "@/app/kv/kvGet";
import { kvList } from "@/app/kv/kvList";
import { kvBulkGet } from "@/app/kv/kvBulkGet";
import { kvMutate } from "@/app/kv/kvMutate";
import { SESSION_READABLE_KV_KEYS, SESSION_WRITABLE_KV_KEYS } from "@/lmc/access/runtimeScope";
import { memberPolicyStore } from "@/lmc/access/memberPolicies";
import { log } from "@/utils/log";

const ROUTINES_KV_KEY = 'lmc:routines:v1';

const AdminRoutineItemSchema = z.object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
    sessionId: z.string().min(1).max(128),
    prompt: z.string().min(1).max(8000),
    scheduleKind: z.enum(['interval', 'daily', 'weekdays', 'cron']),
    intervalMinutes: z.number().int().min(5).max(1440).optional(),
    timeOfDay: z.string().optional(),
    cronExpression: z.string().max(120).optional(),
    timezone: z.string().max(64).optional(),
    maxRuns: z.number().int().min(1).max(10000).nullable().optional(),
    runCount: z.number().int().min(0).optional(),
    createdAt: z.number().optional(),
    enabled: z.boolean(),
    lastRunAt: z.number().nullable().optional(),
    lastBucket: z.string().nullable().optional(),
    lastStatus: z.enum(['ok', 'error']).nullable().optional(),
    lastError: z.string().max(300).nullable().optional(),
});

export type AdminRoutineItem = z.infer<typeof AdminRoutineItemSchema>;

export function parseStoredRoutinesBuffer(raw: Uint8Array | Buffer | null | undefined): AdminRoutineItem[] {
    if (!raw || raw.length === 0) return [];
    const utf8 = Buffer.from(raw).toString('utf8').trim();
    const candidates = [utf8];
    if (utf8 && !utf8.startsWith('{') && !utf8.startsWith('[')) {
        try {
            candidates.push(Buffer.from(utf8, 'base64').toString('utf8').trim());
        } catch {
            // ignore
        }
    }
    for (const text of candidates) {
        if (!text) continue;
        try {
            const parsed = JSON.parse(text);
            const list = Array.isArray(parsed)
                ? parsed
                : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { routines?: unknown }).routines))
                    ? (parsed as { routines: unknown[] }).routines
                    : null;
            if (!list) continue;
            const valid: AdminRoutineItem[] = [];
            for (const entry of list.slice(0, 50)) {
                const check = AdminRoutineItemSchema.safeParse(entry);
                if (check.success) valid.push(check.data);
            }
            return valid;
        } catch {
            // try next candidate
        }
    }
    return [];
}

export function kvRoutes(app: Fastify) {
    // GET /v1/lmc/admin/routines - Admin-only grouped summary of all accounts' scheduled routines
    app.get('/v1/lmc/admin/routines', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        if ((request as any).runtimeScope) {
            return reply.code(403).send({ error: 'Session credential cannot read admin routines summary' });
        }
        try {
            const actor = await db.account.findUnique({
                where: { id: request.userId },
                select: { id: true, role: true, enabled: true },
            });
            if (!actor?.enabled || (actor.role !== 'admin' && actor.role !== 'co_admin')) {
                return reply.code(403).send({ error: 'Admin privileges required' });
            }

            const kvRows = await db.userKVStore.findMany({
                where: { key: ROUTINES_KV_KEY, value: { not: null } },
                select: { accountId: true, value: true, version: true, updatedAt: true },
                take: 500,
            });
            const accountIds = Array.from(new Set(kvRows.map((r) => r.accountId)));
            const [accounts, policyMap] = accountIds.length > 0
                ? await Promise.all([
                    db.account.findMany({
                        where: { id: { in: accountIds } },
                        select: { id: true, username: true, role: true, enabled: true },
                    }),
                    Promise.resolve(memberPolicyStore.list(accountIds)),
                ])
                : [[], {} as Record<string, { adminNote?: string | null } | undefined>];
            const accountById = new Map(accounts.map((a) => [a.id, a]));

            const grouped = kvRows
                .map((row) => {
                    const routines = parseStoredRoutinesBuffer(row.value);
                    const acct = accountById.get(row.accountId);
                    const enabledCount = routines.filter((r) => r.enabled).length;
                    return {
                        accountId: row.accountId,
                        username: acct?.username ?? null,
                        adminNote: policyMap[row.accountId]?.adminNote ?? null,
                        role: acct?.role ?? 'member',
                        enabled: acct?.enabled ?? true,
                        isSelf: row.accountId === request.userId,
                        totalCount: routines.length,
                        enabledCount,
                        updatedAt: row.updatedAt instanceof Date ? row.updatedAt.getTime() : Date.now(),
                        routines,
                    };
                })
                .filter((g) => g.totalCount > 0)
                .sort((a, b) => {
                    if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
                    if (a.enabledCount !== b.enabledCount) return b.enabledCount - a.enabledCount;
                    if (a.totalCount !== b.totalCount) return b.totalCount - a.totalCount;
                    return (a.username ?? a.accountId).localeCompare(b.username ?? b.accountId);
                });

            const totalRoutines = grouped.reduce((sum, g) => sum + g.totalCount, 0);
            const totalEnabled = grouped.reduce((sum, g) => sum + g.enabledCount, 0);

            return reply.send({
                totalAccounts: grouped.length,
                totalRoutines,
                totalEnabled,
                accounts: grouped,
            });
        } catch (error) {
            log({ module: 'api', level: 'error' }, `Failed to load admin routines summary: ${error}`);
            return reply.code(500).send({ error: 'Failed to load admin routines summary' });
        }
    });

    // GET /v1/kv/:key - Get single value
    app.get('/v1/kv/:key', {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                key: z.string()
            }),
            response: {
                200: z.object({
                    key: z.string(),
                    value: z.string(),
                    version: z.number()
                }).nullable(),
                403: z.object({
                    error: z.string()
                }),
                404: z.object({
                    error: z.literal('Key not found')
                }),
                500: z.object({
                    error: z.literal('Failed to get value')
                })
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { key } = request.params;
        if ((request as any).runtimeScope && !SESSION_READABLE_KV_KEYS.has(key)) {
            return reply.code(403).send({ error: 'Session credential cannot read this KV key' });
        }

        try {
            const result = await kvGet({ uid: userId }, key);

            if (!result) {
                return reply.code(404).send({ error: 'Key not found' });
            }

            return reply.send(result);
        } catch (error) {
            log({ module: 'api', level: 'error' }, `Failed to get KV value: ${error}`);
            return reply.code(500).send({ error: 'Failed to get value' });
        }
    });

    // GET /v1/kv - List key-value pairs with optional prefix filter
    app.get('/v1/kv', {
        preHandler: app.authenticate,
        schema: {
            querystring: z.object({
                prefix: z.string().optional(),
                limit: z.coerce.number().int().min(1).max(1000).default(100)
            }),
            response: {
                200: z.object({
                    items: z.array(z.object({
                        key: z.string(),
                        value: z.string(),
                        version: z.number()
                    }))
                }),
                500: z.object({
                    error: z.literal('Failed to list items')
                })
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { prefix, limit } = request.query;

        try {
            const result = await kvList({ uid: userId }, { prefix, limit });
            return reply.send(result);
        } catch (error) {
            log({ module: 'api', level: 'error' }, `Failed to list KV items: ${error}`);
            return reply.code(500).send({ error: 'Failed to list items' });
        }
    });

    // POST /v1/kv/bulk - Bulk get values
    app.post('/v1/kv/bulk', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                keys: z.array(z.string()).min(1).max(100)
            }),
            response: {
                200: z.object({
                    values: z.array(z.object({
                        key: z.string(),
                        value: z.string(),
                        version: z.number()
                    }))
                }),
                500: z.object({
                    error: z.literal('Failed to get values')
                })
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { keys } = request.body;

        try {
            const result = await kvBulkGet({ uid: userId }, keys);
            return reply.send(result);
        } catch (error) {
            log({ module: 'api', level: 'error' }, `Failed to bulk get KV values: ${error}`);
            return reply.code(500).send({ error: 'Failed to get values' });
        }
    });

    // PUT /v1/kv - Atomic batch mutation
    app.post('/v1/kv', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                mutations: z.array(z.object({
                    key: z.string(),
                    value: z.string().nullable(),
                    version: z.number()  // Always required, use -1 for new keys
                })).min(1).max(100)
            }),
            response: {
                200: z.object({
                    success: z.literal(true),
                    results: z.array(z.object({
                        key: z.string(),
                        version: z.number()
                    }))
                }),
                403: z.object({
                    error: z.string()
                }),
                409: z.object({
                    success: z.literal(false),
                    errors: z.array(z.object({
                        key: z.string(),
                        error: z.literal('version-mismatch'),
                        version: z.number(),
                        value: z.string().nullable()
                    }))
                }),
                500: z.object({
                    error: z.literal('Failed to mutate values')
                })
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { mutations } = request.body;
        if ((request as any).runtimeScope && !mutations.every((m) => SESSION_WRITABLE_KV_KEYS.has(m.key))) {
            return reply.code(403).send({ error: 'Session credential cannot modify this KV key' });
        }

        try {
            const result = await kvMutate({ uid: userId }, mutations);

            if (!result.success) {
                return reply.code(409).send({
                    success: false as const,
                    errors: result.errors!
                });
            }

            return reply.send({
                success: true as const,
                results: result.results!
            });
        } catch (error) {
            log({ module: 'api', level: 'error' }, `Failed to mutate KV values: ${error}`);
            return reply.code(500).send({ error: 'Failed to mutate values' });
        }
    });
}