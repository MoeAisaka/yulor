import { authRevocations } from '@/lmc/auth';
import { retireChildWorker } from '@/lmc/specialists/workerCleanup';
import { createHash } from 'node:crypto';
import { onShutdown } from "@/utils/shutdown";
import { Fastify } from "./types";
import { buildMachineActivityEphemeral, buildSessionActivityEphemeral, ClientConnection, eventRouter } from "@/app/events/eventRouter";
import { activityCache } from "@/app/presence/sessionCache";
import { createSessionDisconnectGraceTracker } from "@/app/presence/sessionDisconnectGrace";
import { clearSessionTelemetrySample } from "@/lmc/access/userTelemetry";
import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-streams-adapter";
import { Redis } from "ioredis";
import { log } from "@/utils/log";
import { auth } from "@/app/auth/auth";
import { getMetricsLabelsFromSocket, redisStreamLagMsGauge, websocketConnectionsGauge, websocketEventsCounter } from "../monitoring/metrics2";
import { usageHandler } from "./socket/usageHandler";
import { usageAnalyticsHandler } from './usageAnalytics';
import { rpcHandler } from "./socket/rpcHandler";
import { pingHandler } from "./socket/pingHandler";
import { sessionUpdateHandler } from "./socket/sessionUpdateHandler";
import { machineUpdateHandler } from "./socket/machineUpdateHandler";
import { artifactUpdateHandler } from "./socket/artifactUpdateHandler";
import { accessKeyHandler } from "./socket/accessKeyHandler";
import { db } from '@/storage/db';
import { initSessionNotifications } from '@/lmc/access/sessionNotifications';
import { initSharedExecution } from '@/lmc/access/execution';
import { parseRuntimeScope, allowsRuntimePacket } from '@/lmc/access/runtimeScope';
import { isPendingApprovalBlocked } from '@/lmc/access/pendingApproval';
import { memberPolicyStore } from '@/lmc/access/memberPolicies';
import { multiAccountEnabled } from '@/lmc/access/features';

const lookupAccountRole = async (accountId: string) =>
    (await db.account.findUnique({ where: { id: accountId }, select: { role: true } }))?.role ?? null;

/** How long one successful per-packet token check is reused on a socket. */
export const SOCKET_TOKEN_CACHE_TTL_MS = 5_000;

export function startSocket(app: Fastify) {
    const io = new Server(app.server, {
        cors: {
            origin: process.env.LMC_PUBLIC_ORIGIN || 'http://127.0.0.1:4193',
            methods: ["GET", "POST", "OPTIONS"],
            credentials: true,
            allowedHeaders: ["*"]
        },
        transports: ['websocket', 'polling'],
        pingTimeout: 45000,
        pingInterval: 15000,
        path: '/v1/updates',
        allowUpgrades: true,
        upgradeTimeout: 10000,
        connectTimeout: 20000,
        serveClient: false, // Don't serve the client files
        // Brief-disconnect event replay. Currently OFF to preserve parity with
        // pre-multi-process prod behavior — clients fall through to the full
        // REST re-fetch path on every reconnect (apiSocket.ts onReconnected
        // listener). Enabling this lets socket.io replay missed events from
        // the streams adapter (which implements restoreSession via the Redis
        // stream) so the client can skip the heavy refetch when
        // socket.recovered === true. Verified working cross-replica via
        // deploy/integration-tests/missed-events.mjs (event #2 fired during a
        // forced engine.close() arrived after auto-reconnect, recovered=true).
        // Ship parity first; turn this on as a follow-up.
        // connectionStateRecovery: {
        //     maxDisconnectionDuration: 2 * 60 * 1000,
        // },
    });

    // Track unexpected `session-scoped` CLI runner disconnects (crash, SIGKILL, host restart)
    // with a short grace window so dead sessions stop looking active in ~15s instead of waiting
    // for the periodic timeout sweeper.
    const sessionDisconnectGrace = createSessionDisconnectGraceTracker({
        hasLiveRunnerSocket: async (targetUserId, targetSessionId) => {
            const sockets = await io.in(`user:${targetUserId}:session:${targetSessionId}`).timeout(3000).fetchSockets();
            return sockets.some((s) => (
                s.data.userId === targetUserId
                && s.data.clientType === 'session-scoped'
                && s.data.authKind !== 'web'
            ));
        },
        markSessionInactive: async (targetUserId, targetSessionId) => {
            const activeRun = await db.lmcDeviceRun.findUnique({
                where: { sessionId: targetSessionId },
                select: { state: true },
            });
            if (activeRun && (activeRun.state === 'pending' || activeRun.state === 'claimed')) {
                return;
            }
            activityCache.clearSessionUpdates(targetSessionId);
            clearSessionTelemetrySample(targetSessionId);
            const now = Date.now();
            const updated = await db.session.updateMany({
                where: { id: targetSessionId, accountId: targetUserId, active: true },
                data: { active: false },
            });
            if (updated.count > 0) {
                eventRouter.emitEphemeral({
                    userId: targetUserId,
                    payload: buildSessionActivityEphemeral(targetSessionId, false, now, false),
                    recipientFilter: { type: 'user-scoped-only' },
                });
                log({ module: 'websocket' }, `Marked session ${targetSessionId} inactive after runner disconnect grace`);
            }
        },
        onError: (targetSessionId, error) => {
            log({ module: 'websocket', level: 'warn' }, `Session disconnect grace check failed for ${targetSessionId}: ${error}`);
        },
    });

    // Multi-process support: attach Redis streams adapter when REDIS_URL is set
    if (process.env.REDIS_URL) {
        const streamClient = new Redis(process.env.REDIS_URL);
        io.adapter(createAdapter(streamClient, { maxLen: 200000, readCount: 2000 }));
        log({ module: 'websocket' }, 'Redis streams adapter enabled for multi-process support');

        // Track stream reader lag: wrap onRawMessage to capture last-read offset,
        // then periodically compare against stream HEAD.
        let lastReadOffset = "0-0";
        const adapter = io.of("/").adapter as any;
        const origOnRawMessage = adapter.onRawMessage.bind(adapter);
        adapter.onRawMessage = (msg: any, offset: string) => {
            lastReadOffset = offset;
            return origOnRawMessage(msg, offset);
        };
        setInterval(async () => {
            try {
                const info = await streamClient.xinfo("STREAM", "socket.io") as any[];
                const headId = String(info[info.indexOf("last-generated-id") + 1]);
                const headMs = parseInt(headId.split("-")[0]);
                const readMs = parseInt(lastReadOffset.split("-")[0]);
                redisStreamLagMsGauge.set(headMs - readMs);
            } catch { /* stream may not exist yet */ }
        }, 5000);
    }

    app.addHook('preClose', async () => { await new Promise<void>(resolve => io.close(() => resolve())); });

    // Initialize event router with Socket.IO server instance
    eventRouter.init(io);
    initSessionNotifications(io);
    initSharedExecution(io);

    // Auth runs in middleware so it completes BEFORE the client's `connect`
    // event fires. Without this, the async verifyToken in the connection
    // callback creates a window where client events (rpc-register, rpc-call)
    // arrive before handlers are attached — and get silently dropped.
    io.use(async (socket, next) => {
        const browserOrigin = socket.handshake.headers.origin;
        if (browserOrigin && browserOrigin !== (process.env.LMC_PUBLIC_ORIGIN || 'http://127.0.0.1:4193')) return next(new Error('Origin rejected'));
        const token = socket.handshake.auth.token as string;
        const clientType = socket.handshake.auth.clientType as 'session-scoped' | 'user-scoped' | 'machine-scoped' | undefined;
        const sessionId = socket.handshake.auth.sessionId as string | undefined;
        const machineId = socket.handshake.auth.machineId as string | undefined;

        if (!token) {
            log({ module: 'websocket' }, `No token provided`);
            next(new Error('Missing authentication token'));
            return;
        }

        if (clientType === 'session-scoped' && !sessionId) {
            log({ module: 'websocket' }, `Session-scoped client missing sessionId`);
            next(new Error('Session ID required for session-scoped clients'));
            return;
        }

        if (clientType === 'machine-scoped' && !machineId) {
            log({ module: 'websocket' }, `Machine-scoped client missing machineId`);
            next(new Error('Machine ID required for machine-scoped clients'));
            return;
        }

        const verified = await auth.verifyToken(token).catch(() => null);
        if (!verified) {
            log({ module: 'websocket' }, `Invalid token provided`);
            next(new Error('Invalid authentication token'));
            return;
        }

        // Accounts waiting for administrator approval get no realtime channel at all.
        if (await isPendingApprovalBlocked(verified.userId, lookupAccountRole)) return next(new Error('Account pending approval'));
        // Only reachable while pending for an admin (never gated): remember so packets are not re-checked against the DB.
        socket.data.pendingApprovalExempt = multiAccountEnabled() && memberPolicyStore.isApprovalPending(verified.userId);

        if (verified.kind === 'session') {
            const scope = parseRuntimeScope(verified.extras);
            if (!scope || clientType !== 'session-scoped' || sessionId !== scope.sessionId) return next(new Error('Runtime scope rejected'));
            socket.data.runtimeScope = scope;
        }
        // Browser `web` tokens may only connect as `user-scoped`: allowing a browser token
        // to impersonate a `session-scoped` runner or `machine-scoped` daemon would bypass
        // user-message governance and allow forged `usage-report-v2` / RPC registrations.
        if (verified.kind === 'web' && (clientType === 'session-scoped' || clientType === 'machine-scoped')) {
            return next(new Error('Web token cannot bind session or machine scope'));
        }

        // A read grant never authorizes impersonating the owning Agent. Scope
        // identifiers supplied in the handshake must belong to this account.
        try {
            if (clientType === 'session-scoped' && !(await db.session.findFirst({ where: { id: sessionId, accountId: verified.userId }, select: { id: true } }))) {
                return next(new Error('Session scope rejected'));
            }
            if (clientType === 'machine-scoped' && !(await db.machine.findFirst({ where: { id: machineId, accountId: verified.userId }, select: { id: true } }))) {
                return next(new Error('Machine scope rejected'));
            }
        } catch {
            // Socket.IO does not consume a rejected async middleware promise.
            // A transient database failure must deny this handshake, not crash
            // the server or admit a client whose ownership was not verified.
            return next(new Error('Scope verification unavailable'));
        }

        socket.data.userId = verified.userId;
        socket.data.authKind = verified.kind;
        socket.data.collaborationProtocol = socket.handshake.auth.collaborationProtocol === 1 ? 1 : 0;
        socket.data.clientType = clientType;
        socket.data.sessionId = sessionId;
        socket.data.machineId = machineId;
        // Read both spellings: a client older than the rename still sends the
        // previous one, and dropping it here would silently lose its metric labels.
        socket.data.lmcClient = socket.handshake.auth.lmcClient as string
            || socket.handshake.auth.happyClient as string
            || socket.handshake.headers['x-lmc-client'] as string
            || socket.handshake.headers['x-happy-client'] as string
            || undefined;
        next();
    });

    io.on("connection", (socket) => {
        const token = socket.handshake.auth.token as string;
        // A positive token check is reused for a few seconds so a busy socket does not hit the
        // token store on every packet. Any revocation event clears it at once, and the pending-approval
        // gate below is still evaluated on every packet.
        let tokenVerifiedUntil = 0;
        const clearTokenCache = () => { tokenVerifiedUntil = 0; };
        socket.use(async (packet, next) => {
            try {
                if (Date.now() >= tokenVerifiedUntil) {
                    tokenVerifiedUntil = 0;
                    if (!(await auth.verifyToken(token))) { socket.disconnect(true); return; }
                    tokenVerifiedUntil = Date.now() + SOCKET_TOKEN_CACHE_TTL_MS;
                }
                if (!socket.data.pendingApprovalExempt && multiAccountEnabled() && memberPolicyStore.isApprovalPending(socket.data.userId)) { socket.disconnect(true); return; }
                if (socket.data.runtimeScope && !allowsRuntimePacket(socket.data.runtimeScope, packet)) return next(new Error('Runtime event rejected'));
                next();
            } catch { socket.disconnect(true); }
        });
        const revokeToken = (revoked: string) => { clearTokenCache(); if (token === revoked) socket.disconnect(true); };
        const revokeHash = (hash: string) => { clearTokenCache(); if (createHash('sha256').update(token).digest('hex') === hash) socket.disconnect(true); };
        const revokeUser = (user: string) => { clearTokenCache(); if (socket.data.userId === user) socket.disconnect(true); };
        authRevocations.on('token', revokeToken); authRevocations.on('user', revokeUser); authRevocations.on('hash', revokeHash);
        const validity = setInterval(() => { void auth.verifyToken(token).then(value => { if (!value) { clearTokenCache(); socket.disconnect(true); } }).catch(() => { clearTokenCache(); socket.disconnect(true); }); }, 30_000);
        (validity as unknown as NodeJS.Timeout).unref();
        socket.once('disconnect', () => { clearInterval(validity); authRevocations.off('token', revokeToken); authRevocations.off('user', revokeUser); authRevocations.off('hash', revokeHash); });
        const userId = socket.data.userId as string;
        const clientType = socket.data.clientType as 'session-scoped' | 'user-scoped' | 'machine-scoped' | undefined;
        const sessionId = socket.data.sessionId as string | undefined;
        const machineId = socket.data.machineId as string | undefined;
        const labels = getMetricsLabelsFromSocket(socket);

        log({ module: 'websocket' }, `Token verified: ${userId}, clientType: ${clientType || 'user-scoped'}, client: ${labels.client}, sessionId: ${sessionId || 'none'}, machineId: ${machineId || 'none'}, socketId: ${socket.id}`);

        // Store connection based on type
        const metadata = { clientType: clientType || 'user-scoped', sessionId, machineId };
        const lmcClient = socket.data.lmcClient as string | undefined;
        let connection: ClientConnection;
        if (metadata.clientType === 'session-scoped' && sessionId) {
            connection = {
                connectionType: 'session-scoped',
                socket,
                userId,
                sessionId,
                lmcClient
            };
        } else if (metadata.clientType === 'machine-scoped' && machineId) {
            connection = {
                connectionType: 'machine-scoped',
                socket,
                userId,
                machineId,
                lmcClient
            };
        } else {
            connection = {
                connectionType: 'user-scoped',
                socket,
                userId,
                lmcClient
            };
        }
        eventRouter.addConnection(userId, connection);
        if (connection.connectionType === 'session-scoped' && socket.data.authKind !== 'web') {
            sessionDisconnectGrace.cancel(connection.sessionId);
            activityCache.resumeSessionUpdates(connection.sessionId);
        }
        if (connection.connectionType === 'user-scoped' && socket.data.authKind === 'web') {
            socket.join(`user:${userId}:web-ui`);
            socket.join('lmc:web-ui');
        }
        websocketConnectionsGauge.inc({ type: connection.connectionType, ...labels });

        // Broadcast daemon online status
        if (connection.connectionType === 'machine-scoped') {
            // Broadcast daemon online
            const machineActivity = buildMachineActivityEphemeral(machineId!, true, Date.now());
            eventRouter.emitEphemeral({
                userId,
                payload: machineActivity,
                recipientFilter: { type: 'user-scoped-only' }
            });
        }

        // Track app focus state for push notification routing.
        // State lives on socket.data — no external storage needed.
        // Read initial state from handshake to close the race window between
        // connect and the first async app-state event.
        const initialAppState = socket.handshake.auth.appState as string | undefined;
        if (initialAppState) {
            socket.data.appState = initialAppState === 'active' ? 'active' : 'background';
        }

        socket.on('app-state', (data: { state: string }) => {
            socket.data.appState = data?.state === 'active' ? 'active' : 'background';
        });

        socket.on('disconnect', () => {
            websocketEventsCounter.inc({ event_type: 'disconnect', ...labels });

            // Cleanup connections
            eventRouter.removeConnection(userId, connection);
            websocketConnectionsGauge.dec({ type: connection.connectionType, ...labels });

            log({ module: 'websocket' }, `User disconnected: ${userId}`);

            // Broadcast daemon offline status
            if (connection.connectionType === 'machine-scoped') {
                const machineActivity = buildMachineActivityEphemeral(connection.machineId, false, Date.now());
                eventRouter.emitEphemeral({
                    userId,
                    payload: machineActivity,
                    recipientFilter: { type: 'user-scoped-only' }
                });
            }

            // Reconcile session online status quickly if a CLI runner drops without session-end
            if (connection.connectionType === 'session-scoped' && socket.data.authKind !== 'web') {
                const binding = parseRuntimeScope(socket.data.runtimeScope);
                const parent = binding?.specialistChildWorker && binding.sessionId === connection.sessionId
                    ? binding.parentSessionId : undefined;
                sessionDisconnectGrace.schedule(userId, connection.sessionId, parent && binding
                    ? () => retireChildWorker(userId, parent, binding.sessionId, binding.machineId)
                    : undefined);
            }
        });

        // Handlers
        rpcHandler(userId, socket, io);
        usageHandler(userId, socket);
        usageAnalyticsHandler(userId, connection);
        sessionUpdateHandler(userId, socket, connection);
        pingHandler(socket);
        machineUpdateHandler(userId, socket);
        artifactUpdateHandler(userId, socket);
        accessKeyHandler(userId, socket);

        // Ready
        log({ module: 'websocket' }, `User connected: ${userId}`);
    });

    onShutdown('api', async () => {
        sessionDisconnectGrace.clearAll();
        await io.close();
    });
}
