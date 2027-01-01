import fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Fastify } from "../types";

const {
    state,
    dbMock,
    pushSendMock,
    resetState
} = vi.hoisted(() => {
    const state = {
        sessions: [] as Array<{
            id: string;
            accountId: string;
            metadata?: string | null;
            agentState?: string | null;
            dataEncryptionKey?: Uint8Array | null;
        }>,
        tokens: [] as Array<{ id: string; token: string }>,
        // Sockets the presence check sees, as socket.data shapes.
        sockets: [] as Array<{ data: Record<string, unknown> }>,
        sent: [] as Array<{ to: string; title?: string }>,
        ephemerals: [] as Array<unknown>,
        ticketOverride: null as null | Array<{ status: 'ok' | 'error'; message?: string; details?: { error?: string } }>,
        presenceError: null as string | null,
    };

    const resetState = () => {
        state.sessions = [];
        state.tokens = [];
        state.sockets = [];
        state.sent = [];
        state.ephemerals = [];
        state.ticketOverride = null;
        state.presenceError = null;
    };

    const dbMock = {
        session: {
            findFirst: vi.fn(async ({ where }: any) =>
                state.sessions.find(s => s.id === where.id && s.accountId === where.accountId) ?? null)
        },
        accountPushToken: {
            findMany: vi.fn(async () => state.tokens),
            deleteMany: vi.fn(async () => ({ count: 0 }))
        },
        accountWebPushSubscription: { findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })), deleteMany: vi.fn(async () => ({ count: 0 })) }
    };

    const pushSendMock = vi.fn(async (messages: Array<{ to: string; title?: string }>) => {
        state.sent.push(...messages);
        return state.ticketOverride ?? messages.map(() => ({ status: 'ok' as const }));
    });

    return { state, dbMock, pushSendMock, resetState };
});

vi.mock("@/storage/db", () => ({ db: dbMock }));
vi.mock("@/app/push/pushSend", () => ({ sendPushNotifications: pushSendMock }));

// The real eventRouter is used so these tests exercise the production presence
// rule end to end — a regression in hasActiveUiClient fails them. Only the
// socket.io server is stubbed: `state.sockets` is what fetchSockets returns,
// and emit paths are swallowed.
import { eventRouter } from "@/app/events/eventRouter";
import { pushRoutes } from "./pushRoutes";

function stubIo() {
    const room = {
        timeout: () => room,
        fetchSockets: async () => {
            if (state.presenceError) throw new Error(state.presenceError);
            return state.sockets;
        },
        emit: (_event: string, payload: unknown) => { state.ephemerals.push(payload); }
    };
    return { in: () => room, to: () => room, except: () => room } as any;
}

const USER = "user-1";
let sessionSequence = 0;
let currentSessionId: string;

async function buildApp(): Promise<Fastify> {
    const app = fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as Fastify;
    typed.decorate('authenticate', async (request: any) => { request.userId = USER; });
    pushRoutes(typed);
    await typed.ready();
    return typed;
}

async function postPushEvent(app: Fastify, sessionId = currentSessionId, kind: 'done' | 'permission' | 'question' = 'done') {
    return app.inject({
        method: 'POST',
        url: `/v1/sessions/${sessionId}/push-event`,
        headers: { authorization: 'Bearer t' },
        payload: { kind, title: 'It is ready!', body: 'session title' }
    });
}

describe('POST /v1/sessions/:sessionId/push-event', () => {
    let app: Fastify;

    beforeEach(async () => {
        resetState();
        // The push cooldown outlives an individual Fastify test instance.
        currentSessionId = `session-${++sessionSequence}`;
        state.sessions.push({ id: currentSessionId, accountId: USER });
        state.tokens.push({ id: 'tok-1', token: 'ExponentPushToken[aaa]' });
        eventRouter.init(stubIo());
        app = await buildApp();
    });

    afterEach(async () => {
        await app.close();
        vi.clearAllMocks();
    });

    it('sends and reports the outcome when nothing is connected', async () => {
        const res = await postPushEvent(app);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ success: true, result: 'sent', tokens: 1 });
        expect(state.sent).toHaveLength(1);
    });

    it('suppresses a duplicate completion only for the same session', async () => {
        const other = currentSessionId + '-other';
        state.sessions.push({ id: other, accountId: USER });

        expect((await postPushEvent(app)).json()).toMatchObject({ result: 'sent' });
        expect((await postPushEvent(app)).json()).toMatchObject({ result: 'suppressed', reason: 'cooldown' });
        expect((await postPushEvent(app, other)).json()).toMatchObject({ result: 'sent' });
        expect(state.sent).toHaveLength(2);
    });

    it('sends when the phone is backgrounded while a coding session is live', async () => {
        // The regression this whole change exists for: the session's own socket
        // must not be mistaken for the user watching.
        state.sockets.push(
            { data: { clientType: 'session-scoped' } },
            { data: { clientType: 'machine-scoped' } },
            { data: { clientType: 'user-scoped', appState: 'background' } }
        );
        const res = await postPushEvent(app);
        expect(res.json()).toMatchObject({ result: 'sent' });
        expect(state.sent).toHaveLength(1);
    });

    it('suppresses and says so when a UI client is in the foreground', async () => {
        state.sockets.push({ data: { clientType: 'user-scoped', appState: 'active' } });
        const res = await postPushEvent(app);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ success: true, result: 'suppressed', reason: 'active-ui-client' });
        expect(state.sent).toHaveLength(0);
    });

    it('reports no_tokens instead of claiming success', async () => {
        state.tokens.length = 0;
        const res = await postPushEvent(app);
        expect(res.json()).toMatchObject({ result: 'no_tokens' });
        expect(state.sent).toHaveLength(0);
    });

    it('reports partial delivery', async () => {
        state.tokens.push({ id: 'tok-2', token: 'ExponentPushToken[bbb]' });
        state.ticketOverride = [
            { status: 'ok' },
            { status: 'error', details: { error: 'DeviceNotRegistered' } }
        ];
        const res = await postPushEvent(app);
        expect(res.json()).toMatchObject({ result: 'partial', delivered: 1, tokens: 2 });
    });

    it('still sends when the presence check fails or times out', async () => {
        // Fail open: an infrastructure problem must not silence notifications.
        state.presenceError = 'operation has timed out';
        const res = await postPushEvent(app);
        expect(res.json()).toMatchObject({ result: 'sent' });
        expect(state.sent).toHaveLength(1);
    });

    it('reports failed, not partial, when nothing reaches Expo', async () => {
        state.ticketOverride = [{ status: 'error', message: 'Network error' }];
        const res = await postPushEvent(app);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toMatchObject({ result: 'failed' });
    });

    it('404s for a session the caller does not own', async () => {
        const res = await postPushEvent(app, 'someone-elses-session');
        expect(res.statusCode).toBe(404);
        expect(state.sent).toHaveLength(0);
    });

    it('suppresses done when Hub still has a recent dispatched worker, allows stale (>24h) rows, and keeps permission/question alerts', async () => {
        state.sessions[0].metadata = JSON.stringify({
            orchestration: {
                role: 'hub',
                board: [{ id: 'cr-1', state: 'dispatched', updatedAt: Date.now() - 10_000 }],
            },
        });
        const doneRes = await postPushEvent(app, currentSessionId, 'done');
        expect(doneRes.statusCode).toBe(200);
        expect(doneRes.json()).toMatchObject({ success: true, result: 'suppressed', reason: 'session_still_working' });
        expect(state.sent).toHaveLength(0);
        expect(state.ephemerals).toHaveLength(0);

        const qRes = await postPushEvent(app, currentSessionId, 'question');
        expect(qRes.statusCode).toBe(200);
        expect(qRes.json()).toMatchObject({ success: true, result: 'sent' });
        expect(state.sent).toHaveLength(1);

        // Stale dispatched entry (>24h old) must not suppress done permanently
        state.sent.length = 0;
        state.sessions[0].metadata = JSON.stringify({
            orchestration: {
                role: 'hub',
                board: [{ id: 'cr-old', state: 'dispatched', updatedAt: Date.now() - 25 * 3600_000 }],
            },
        });
        const staleRes = await postPushEvent(app, currentSessionId, 'done');
        expect(staleRes.statusCode).toBe(200);
        expect(staleRes.json()).toMatchObject({ success: true, result: 'sent' });
        expect(state.sent).toHaveLength(1);
    });

    it('suppresses done when sleepState is active, and allows done once expired or completed', async () => {
        state.sessions[0].agentState = JSON.stringify({
            sleepState: { kind: 'timer', startedAt: Date.now() - 1000, wakeAt: Date.now() + 60_000 },
        });
        const activeTimerRes = await postPushEvent(app, currentSessionId, 'done');
        expect(activeTimerRes.json()).toMatchObject({ success: true, result: 'suppressed', reason: 'session_still_working' });
        expect(state.sent).toHaveLength(0);

        // Indefinite cron (wakeAt: null) also suppresses done
        state.sessions[0].agentState = JSON.stringify({
            sleepState: { kind: 'cron', startedAt: Date.now() - 1000, wakeAt: null, cronExpression: '*/5 * * * *' },
        });
        const cronRes = await postPushEvent(app, currentSessionId, 'done');
        expect(cronRes.json()).toMatchObject({ success: true, result: 'suppressed', reason: 'session_still_working' });
        expect(state.sent).toHaveLength(0);

        // Expired past 10s grace -> allows done
        state.sessions[0].agentState = JSON.stringify({
            sleepState: { kind: 'timer', startedAt: Date.now() - 60_000, wakeAt: Date.now() - 20_000 },
        });
        const expiredRes = await postPushEvent(app, currentSessionId, 'done');
        expect(expiredRes.json()).toMatchObject({ success: true, result: 'sent' });
        expect(state.sent).toHaveLength(1);
    });
});
