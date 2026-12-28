import { z } from "zod";
import { type Fastify } from "../types";
import { db } from "@/storage/db";
import { dispatchSessionEventPush } from "@/app/push/pushDispatch";
import { buildSessionEventEphemeral, eventRouter } from "@/app/events/eventRouter";
import { lmcAuth } from "@/lmc/auth";
import { decryptResourceJson } from "@/lmc/access/resourceCrypto";

const SLEEP_STATE_EXPIRY_GRACE_MS = 10_000;
const MAX_ACTIVE_DISPATCHED_WORKER_AGE_MS = 24 * 60 * 60 * 1000;

function parsePlainJsonObject(raw: string | null | undefined): Record<string, unknown> | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) return null;
    try {
        const parsed = JSON.parse(trimmed);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

function hasActiveDispatchedWorkerMeta(meta: Record<string, unknown> | null, nowMs = Date.now()): boolean {
    if (!meta) return false;
    const orch = meta.orchestration as { role?: unknown; board?: unknown } | null | undefined;
    if (!orch || orch.role !== 'hub' || !Array.isArray(orch.board)) return false;
    return orch.board.some((entry) => {
        if (!entry || typeof entry !== 'object') return false;
        const rec = entry as { state?: unknown; updatedAt?: unknown; firstAt?: unknown };
        if (rec.state !== 'dispatched') return false;
        const ts = typeof rec.updatedAt === 'number'
            ? rec.updatedAt
            : typeof rec.firstAt === 'number'
                ? rec.firstAt
                : null;
        if (ts === null || !Number.isFinite(ts)) return false;
        return nowMs - ts < MAX_ACTIVE_DISPATCHED_WORKER_AGE_MS;
    });
}

function hasActiveSleepState(agentState: Record<string, unknown> | null, nowMs = Date.now()): boolean {
    if (!agentState) return false;
    const sleep = agentState.sleepState as { kind?: unknown; wakeAt?: unknown } | null | undefined;
    if (!sleep || typeof sleep !== 'object') return false;
    if (sleep.kind !== 'timer' && sleep.kind !== 'cron' && sleep.kind !== 'wakeup') return false;
    if (sleep.wakeAt == null) return true;
    return typeof sleep.wakeAt === 'number' && Number.isFinite(sleep.wakeAt) && sleep.wakeAt + SLEEP_STATE_EXPIRY_GRACE_MS > nowMs;
}

async function isSessionStillWorkingOnServer(
    userId: string,
    session: {
        metadata?: string | null;
        agentState?: string | null;
        dataEncryptionKey?: Uint8Array | null;
    },
): Promise<boolean> {
    if (!session.metadata && !session.agentState) return false;
    let meta: Record<string, unknown> | null = null;
    let state: Record<string, unknown> | null = null;
    try {
        if (session.dataEncryptionKey) {
            const decrypted = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: userId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => {
                        let decMeta: Record<string, unknown> | null = null;
                        let decState: Record<string, unknown> | null = null;
                        if (session.metadata) {
                            try {
                                const parsed = decryptResourceJson(key, session.metadata);
                                if (parsed && typeof parsed === 'object') decMeta = parsed as Record<string, unknown>;
                            } catch { /* ignore individual field decrypt error */ }
                        }
                        if (session.agentState) {
                            try {
                                const parsed = decryptResourceJson(key, session.agentState);
                                if (parsed && typeof parsed === 'object') decState = parsed as Record<string, unknown>;
                            } catch { /* ignore individual field decrypt error */ }
                        }
                        return { meta: decMeta, state: decState };
                    },
                ),
            );
            meta = decrypted.meta;
            state = decrypted.state;
        } else {
            meta = parsePlainJsonObject(session.metadata);
            state = parsePlainJsonObject(session.agentState);
        }
    } catch {
        // Fail open on decrypt/parse errors so infrastructure glitches never swallow genuine notices.
        return false;
    }
    return hasActiveDispatchedWorkerMeta(meta) || hasActiveSleepState(state);
}

export function pushRoutes(app: Fastify) {
    
    // Push Token Registration API
    app.post('/v1/push-tokens', {
        schema: {
            body: z.object({
                token: z.string()
            }),
            response: {
                200: z.object({
                    success: z.literal(true)
                }),
                500: z.object({
                    error: z.literal('Failed to register push token')
                })
            }
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const userId = request.userId;
        const { token } = request.body;

        try {
            await db.accountPushToken.upsert({
                where: {
                    accountId_token: {
                        accountId: userId,
                        token: token
                    }
                },
                update: {
                    updatedAt: new Date()
                },
                create: {
                    accountId: userId,
                    token: token
                }
            });

            return reply.send({ success: true });
        } catch (error) {
            return reply.code(500).send({ error: 'Failed to register push token' });
        }
    });

    // Delete Push Token API
    app.delete('/v1/push-tokens/:token', {
        schema: {
            params: z.object({
                token: z.string()
            }),
            response: {
                200: z.object({
                    success: z.literal(true)
                }),
                500: z.object({
                    error: z.literal('Failed to delete push token')
                })
            }
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const userId = request.userId;
        const { token } = request.params;

        try {
            await db.accountPushToken.deleteMany({
                where: {
                    accountId: userId,
                    token: token
                }
            });

            return reply.send({ success: true });
        } catch (error) {
            return reply.code(500).send({ error: 'Failed to delete push token' });
        }
    });

    // Session-Event Push API
    // CLI/daemon clients call this instead of talking to Expo directly so the
    // server can apply presence-based suppression (active desktop/web/mobile).
    app.post('/v1/sessions/:sessionId/push-event', {
        schema: {
            params: z.object({
                sessionId: z.string()
            }),
            body: z.object({
                kind: z.enum(['done', 'permission', 'question']),
                title: z.string().min(1).max(200),
                body: z.string().min(1).max(500),
                data: z.record(z.string(), z.unknown()).optional()
            }),
            response: {
                // `result` reports what actually happened so callers can tell a
                // delivered push from a suppressed one. `success` stays for
                // older clients that only check it.
                200: z.object({
                    success: z.literal(true),
                    result: z.enum(['sent', 'partial', 'suppressed', 'no_tokens', 'failed']),
                    tokens: z.number().optional(),
                    delivered: z.number().optional(),
                    reason: z.string().optional()
                }),
                404: z.object({
                    error: z.literal('Session not found')
                })
            }
        },
        preHandler: app.authenticate
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId } = request.params;
        const { kind, title, body, data } = request.body;

        const session = await db.session.findFirst({
            where: { id: sessionId, accountId: userId },
            select: { id: true, metadata: true, agentState: true, dataEncryptionKey: true }
        });
        if (!session) {
            return reply.code(404).send({ error: 'Session not found' });
        }

        if (kind === 'done' && await isSessionStillWorkingOnServer(userId, session)) {
            return reply.send({ success: true, result: 'suppressed', reason: 'session_still_working' });
        }

        // Fan out the event to user's connected clients (web tabs use this to
        // bump tab-title unread counter for "user attention needed" moments only,
        // instead of pinging on every encrypted message).
        eventRouter.emitEphemeral({
            userId,
            payload: buildSessionEventEphemeral(sessionId, kind, title, body),
            recipientFilter: { type: 'all-interested-in-session', sessionId }
        });

        // Awaited so the response can report the real outcome. The CLI sends
        // this fire-and-forget, so the extra latency never blocks a turn.
        const outcome = await dispatchSessionEventPush({
            userId,
            sessionId,
            title,
            body,
            data: { ...(data ?? {}), kind }
        });

        return reply.send({ success: true, ...outcome });
    });

    // Get Push Tokens API
    app.get('/v1/push-tokens', {
        preHandler: app.authenticate
    }, async (request, reply) => {
        const userId = request.userId;

        try {
            const tokens = await db.accountPushToken.findMany({
                where: {
                    accountId: userId
                },
                orderBy: {
                    createdAt: 'desc'
                }
            });

            return reply.send({
                tokens: tokens.map(t => ({
                    id: t.id,
                    token: t.token,
                    createdAt: t.createdAt.getTime(),
                    updatedAt: t.updatedAt.getTime()
                }))
            });
        } catch (error) {
            return reply.code(500).send({ error: 'Failed to get push tokens' });
        }
    });
}