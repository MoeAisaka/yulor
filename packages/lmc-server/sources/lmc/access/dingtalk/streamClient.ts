/**
 * DingTalk Stream Mode client: one outbound WebSocket, no public callback URL and no dependency
 * beyond the runtime's own `fetch` and `WebSocket` (both injectable, so tests never reach DingTalk).
 *
 * Wire protocol:
 *   1. POST /v1.0/gateway/connections/open with the app credentials and the subscribed topics
 *      answers `{ endpoint, ticket }`.
 *   2. Connect to `${endpoint}?ticket=...`. Frames are JSON `{ type, headers, data }`.
 *   3. SYSTEM/ping is echoed back, SYSTEM/disconnect means "reconnect now", and a CALLBACK on the
 *      robot topic is journaled before ACK, then handed to the application.
 *
 * Safety rules:
 *   - Errors and status never carry the secret, the ticket or a frame's content: only a short kind.
 *   - A redelivered message (same `messageId`) is acknowledged again but handled once.
 *   - `stop()` leaves no timer and no socket behind; nothing reconnects after it.
 */

import { createDingtalkQueue, type DeliveryJournal } from './durableQueue';
import { DINGTALK_API_BASE, type FetchLike } from './client';

export const DINGTALK_STREAM_OPEN_URL = `${DINGTALK_API_BASE}/v1.0/gateway/connections/open`;
export const DINGTALK_BOT_MESSAGE_TOPIC = '/v1.0/im/bot/messages/get';
/** Button clicks on interactive cards the robot delivered (`callbackType: 'STREAM'`). */
export const DINGTALK_CARD_CALLBACK_TOPIC = '/v1.0/card/instances/callback';
export const DINGTALK_STREAM_UA = 'yulor-dingtalk-stream/1.0';
export const STREAM_BACKOFF_MIN_MS = 1_000;
export const STREAM_BACKOFF_MAX_MS = 60_000;
export const STREAM_DEDUPE_TTL_MS = 5 * 60_000;
export const STREAM_DEDUPE_MAX = 2_000;
const ENDPOINT_HOST_RE = /(?:^|\.)dingtalk\.com$/i;

// Keep stable diagnostic codes inside the reconnect loop. Only these labels reach the UI.
export function streamErrorText(code: string | null): string | null {
    if (!code) return null;
    switch (code) {
        case 'gateway_rejected': return '钉钉拒绝连接，请检查机器人应用配置。';
        case 'gateway_invalid_endpoint':
        case 'gateway_invalid_response': return '钉钉返回的连接信息无效，正在重试。';
        case 'gateway_timeout':
        case 'idle_timeout':
        case 'socket_open_timeout': return '钉钉连接超时，正在重连。';
        case 'socket_closed':
        case 'server_disconnect': return '钉钉连接已断开，正在重连。';
        default: return '钉钉连接暂时不可用，正在重试。';
    }
}

export type DingtalkStreamState = 'stopped' | 'connecting' | 'connected' | 'reconnecting' | 'error';

/** The slice of the standard WebSocket this client uses; the runtime's global one satisfies it. */
export interface StreamSocketLike {
    send(data: string): void;
    close(code?: number, reason?: string): void;
    onopen: ((event: unknown) => void) | null;
    onmessage: ((event: { data: unknown }) => void) | null;
    onclose: ((event: unknown) => void) | null;
    onerror: ((event: unknown) => void) | null;
}

export type StreamTimers = {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
};

export type DingtalkStreamStatus = {
    state: DingtalkStreamState;
    connectedAt: number | null;
    lastHeartbeatAt: number | null;
    lastMessageAt: number | null;
    lastError: string | null;
};

export type DingtalkStreamClient = ReturnType<typeof createDingtalkStreamClient>;

type StreamFrame = { type?: unknown; headers?: unknown; data?: unknown };

const defaultTimers: StreamTimers = {
    setTimeout: (fn, ms) => {
        const handle = setTimeout(fn, ms);
        handle.unref?.();
        return handle;
    },
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Exponential backoff with jitter: 1 s, 2 s, 4 s ... capped at 60 s. */
export function streamBackoffMs(attempt: number, random: () => number = Math.random): number {
    const base = Math.min(STREAM_BACKOFF_MAX_MS, STREAM_BACKOFF_MIN_MS * 2 ** Math.max(0, Math.min(attempt, 16)));
    const jitter = Math.floor(base * 0.25 * Math.min(1, Math.max(0, random())));
    return Math.min(STREAM_BACKOFF_MAX_MS, base + jitter);
}

export function createDingtalkStreamClient(options: {
    credentials: { clientId: string; clientSecret: string };
    /** Set by both production bridges. The owner, app and tenant isolate delivery identities. */
    journalScope?: string | false;
    journalDirectory?: string;
    fetch: FetchLike;
    /** Handler for one robot message (already acknowledged and de-duplicated). Its failure is contained. */
    onChatbotMessage: (payload: Record<string, unknown>, context: { messageId: string; deliveryId?: string; journal?: DeliveryJournal }) => Promise<void> | void;
    /** Handler for one card button click (acknowledged and de-duplicated like a message). Absent: the topic is not subscribed. */
    onCardCallback?: (payload: Record<string, unknown>, context: { messageId: string; deliveryId?: string; journal?: DeliveryJournal }) => Promise<void> | void;
    createSocket?: (url: string) => StreamSocketLike;
    onStateChange?: (status: DingtalkStreamStatus) => void;
    timers?: StreamTimers;
    now?: () => number;
    random?: () => number;
    openTimeoutMs?: number;
    /** No frame at all for this long means the link is dead: reconnect. 0 disables the check. */
    idleTimeoutMs?: number;
    log?: (message: string) => void;
}) {
    const timers = options.timers ?? defaultTimers;
    const now = options.now ?? Date.now;
    const random = options.random ?? Math.random;
    const log = options.log ?? (() => {});
    type Delivery = { topic: string; messageId: string; payload: Record<string, unknown> | null };
    const journal = options.journalScope !== false ? createDingtalkQueue<Delivery>('stream:' + (options.journalScope ?? options.credentials.clientId), {
        directory: options.journalDirectory, now, log,
    }) : null;
    const openTimeoutMs = options.openTimeoutMs ?? 10_000;
    const idleTimeoutMs = options.idleTimeoutMs ?? 5 * 60_000;
    const createSocket = options.createSocket ?? ((url: string) => {
        const Ctor = (globalThis as { WebSocket?: new (url: string) => StreamSocketLike }).WebSocket;
        if (!Ctor) throw new Error('WebSocket is unavailable in this runtime');
        return new Ctor(url);
    });

    let running = false;
    /** Bumped on every (re)connect and on stop: callbacks of an older attempt see a stale value and do nothing. */
    let generation = 0;
    let attempt = 0;
    let socket: StreamSocketLike | null = null;
    let reconnectTimer: unknown = null;
    let idleTimer: unknown = null;
    const seen = new Map<string, number>();
    const status: DingtalkStreamStatus = { state: 'stopped', connectedAt: null, lastHeartbeatAt: null, lastMessageAt: null, lastError: null };

    function publish(next: Partial<DingtalkStreamStatus>): void {
        Object.assign(status, next);
        try {
            options.onStateChange?.({ ...status });
        } catch {
            // Status listeners never affect the connection.
        }
    }

    function clearTimers(): void {
        if (reconnectTimer !== null) timers.clearTimeout(reconnectTimer);
        if (idleTimer !== null) timers.clearTimeout(idleTimer);
        reconnectTimer = null;
        idleTimer = null;
    }

    function dropSocket(): void {
        const current = socket;
        socket = null;
        if (!current) return;
        current.onopen = null;
        current.onmessage = null;
        current.onclose = null;
        current.onerror = null;
        try {
            current.close(1000);
        } catch {
            // Already closed.
        }
    }

    function armIdleWatch(forGeneration: number): void {
        if (idleTimer !== null) timers.clearTimeout(idleTimer);
        idleTimer = null;
        if (!idleTimeoutMs) return;
        idleTimer = timers.setTimeout(() => {
            idleTimer = null;
            if (!running || forGeneration !== generation) return;
            scheduleReconnect('idle_timeout');
        }, idleTimeoutMs);
    }

    function scheduleReconnect(reason: string): void {
        if (!running) return;
        generation += 1;
        dropSocket();
        clearTimers();
        const delay = streamBackoffMs(attempt, random);
        attempt += 1;
        // A waiting client is `reconnecting`; there is no separate back-off state.
        publish({ state: 'reconnecting', connectedAt: null, lastError: reason });
        const scheduledFor = generation;
        reconnectTimer = timers.setTimeout(() => {
            reconnectTimer = null;
            if (!running || scheduledFor !== generation) return;
            void connect();
        }, delay);
    }

    function sendFrame(target: StreamSocketLike, frame: unknown): void {
        try {
            target.send(JSON.stringify(frame));
        } catch {
            // The close handler reconnects.
        }
    }

    function isDuplicate(messageId: string): boolean {
        const at = now();
        const previous = seen.get(messageId);
        if (previous !== undefined && at - previous < STREAM_DEDUPE_TTL_MS) return true;
        seen.delete(messageId);
        seen.set(messageId, at);
        if (seen.size > STREAM_DEDUPE_MAX) {
            for (const [id, seenAt] of seen) {
                if (seen.size <= STREAM_DEDUPE_MAX && at - seenAt < STREAM_DEDUPE_TTL_MS) break;
                seen.delete(id);
            }
        }
        return false;
    }

    function handleFrame(target: StreamSocketLike, raw: unknown, forGeneration: number): void {
        if (!running || forGeneration !== generation) return;
        armIdleWatch(forGeneration);
        if (typeof raw !== 'string' || raw.length > 1024 * 1024) return;
        let frame: StreamFrame;
        try {
            frame = JSON.parse(raw) as StreamFrame;
        } catch {
            return;
        }
        if (!frame || typeof frame !== 'object') return;
        const headers = frame.headers && typeof frame.headers === 'object' && !Array.isArray(frame.headers)
            ? frame.headers as Record<string, unknown>
            : {};
        const topic = typeof headers.topic === 'string' ? headers.topic : '';

        if (frame.type === 'SYSTEM') {
            publish({ lastHeartbeatAt: now() });
            if (topic === 'ping') {
                sendFrame(target, { code: 200, headers: frame.headers, message: 'OK', data: frame.data });
            } else if (topic === 'disconnect') {
                // The gateway is about to drop this link: answer, leave first and come back on a new ticket.
                sendFrame(target, { code: 200, headers: frame.headers, message: 'OK', data: frame.data });
                attempt = 0;
                scheduleReconnect('server_disconnect');
            }
            // CONNECTED / REGISTERED / KEEPALIVE only refresh the heartbeat.
            return;
        }

        const handler = frame.type !== 'CALLBACK' ? null
            : topic === DINGTALK_BOT_MESSAGE_TOPIC ? options.onChatbotMessage
            : topic === DINGTALK_CARD_CALLBACK_TOPIC && options.onCardCallback ? options.onCardCallback
            : null;
        if (handler) {
            const messageId = typeof headers.messageId === 'string' && headers.messageId.length > 0 && headers.messageId.length <= 256
                ? headers.messageId
                : null;
            if (!messageId) return;
            const ack = () => sendFrame(target, { code: 200, headers: { contentType: 'application/json', messageId }, message: 'OK', data: '{}' });
            let payload: unknown = null;
            try {
                payload = typeof frame.data === 'string' ? JSON.parse(frame.data) : frame.data;
            } catch {
                payload = null;
            }
            if (journal) {
                try {
                    const body = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, unknown> : null;
                    const dispatch = journal.record(JSON.stringify([topic, messageId]), { topic, messageId, payload: body });
                    ack();
                    publish({ lastMessageAt: now() });
                    void dispatch();
                } catch {
                    log('DingTalk callback not acknowledged: journal unavailable');
                    scheduleReconnect('journal_unavailable');
                }
                return;
            }
            ack();
            if (isDuplicate(messageId)) return;
            publish({ lastMessageAt: now() });
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
            void (async () => {
                try {
                    await handler(payload as Record<string, unknown>, { messageId });
                } catch {
                    log(topic === DINGTALK_CARD_CALLBACK_TOPIC ? 'DingTalk card callback handler failed' : 'DingTalk robot message handler failed');
                }
            })();
        }
    }

    async function openGateway(): Promise<{ endpoint: string; ticket: string }> {
        let response;
        try {
            response = await options.fetch(DINGTALK_STREAM_OPEN_URL, {
                method: 'POST',
                headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    clientId: options.credentials.clientId,
                    clientSecret: options.credentials.clientSecret,
                    ua: DINGTALK_STREAM_UA,
                    subscriptions: [
                        { type: 'CALLBACK', topic: DINGTALK_BOT_MESSAGE_TOPIC },
                        ...(options.onCardCallback ? [{ type: 'CALLBACK', topic: DINGTALK_CARD_CALLBACK_TOPIC }] : []),
                    ],
                }),
                signal: AbortSignal.timeout(openTimeoutMs),
                redirect: 'error',
            });
        } catch (error) {
            const name = (error as { name?: string } | null)?.name;
            throw new Error(name === 'TimeoutError' || name === 'AbortError' ? 'gateway_timeout' : 'gateway_network');
        }
        if (response.status === 400 || response.status === 401 || response.status === 403) throw new Error('gateway_rejected');
        if (response.status !== 200) throw new Error('gateway_http');
        let body: unknown = null;
        try {
            body = await response.json();
        } catch {
            body = null;
        }
        const record = body as { endpoint?: unknown; ticket?: unknown } | null;
        if (typeof record?.endpoint !== 'string' || typeof record.ticket !== 'string' || !record.ticket || record.ticket.length > 2048) {
            throw new Error('gateway_invalid_response');
        }
        // The ticket is a credential: only ever send it to a TLS endpoint inside DingTalk's own domain.
        let endpoint: URL;
        try {
            endpoint = new URL(record.endpoint);
        } catch {
            throw new Error('gateway_invalid_response');
        }
        if (endpoint.protocol !== 'wss:' || endpoint.username || endpoint.password || !ENDPOINT_HOST_RE.test(endpoint.hostname)) {
            throw new Error('gateway_invalid_endpoint');
        }
        return { endpoint: record.endpoint, ticket: record.ticket };
    }

    async function connect(): Promise<void> {
        if (!running) return;
        const mine = ++generation;
        dropSocket();
        clearTimers();
        publish({ state: attempt === 0 ? 'connecting' : 'reconnecting', connectedAt: null });
        let gateway: { endpoint: string; ticket: string };
        try {
            gateway = await openGateway();
        } catch (error) {
            if (!running || mine !== generation) return;
            const reason = error instanceof Error ? error.message : 'gateway_error';
            // Wrong credentials will not fix themselves: say so, keep retrying slowly.
            if (reason === 'gateway_rejected') {
                attempt = Math.max(attempt, 5);
                scheduleReconnect(reason);
                publish({ state: 'error', lastError: reason });
                return;
            }
            scheduleReconnect(reason);
            return;
        }
        if (!running || mine !== generation) return;
        let created: StreamSocketLike;
        try {
            const separator = gateway.endpoint.includes('?') ? '&' : '?';
            created = createSocket(`${gateway.endpoint}${separator}ticket=${encodeURIComponent(gateway.ticket)}`);
        } catch {
            scheduleReconnect('socket_unavailable');
            return;
        }
        socket = created;
        created.onopen = () => {
            if (!running || mine !== generation) return;
            attempt = 0;
            publish({ state: 'connected', connectedAt: now(), lastHeartbeatAt: now(), lastError: null });
            armIdleWatch(mine);
        };
        created.onmessage = (event) => handleFrame(created, event?.data, mine);
        created.onerror = () => {
            if (!running || mine !== generation) return;
            scheduleReconnect('socket_error');
        };
        created.onclose = () => {
            if (!running || mine !== generation) return;
            scheduleReconnect('socket_closed');
        };
        // A socket that never opens must not hang the client.
        idleTimer = timers.setTimeout(() => {
            idleTimer = null;
            if (!running || mine !== generation || status.state === 'connected') return;
            scheduleReconnect('socket_open_timeout');
        }, openTimeoutMs);
    }

    return {
        /** Idempotent: a running client stays as it is. */
        start(): void {
            if (running) return;
            running = true;
            journal?.start(async ({ topic, messageId, payload }, deliveryId, journal) => {
                if (!payload) return true;
                const handler = topic === DINGTALK_CARD_CALLBACK_TOPIC ? options.onCardCallback : options.onChatbotMessage;
                if (!handler) return false;
                await handler(payload, { messageId, deliveryId, journal });
                return running;
            });
            attempt = 0;
            void connect();
        },
        /** Leaves no timer and no socket; in-flight callbacks become no-ops. */
        stop(): void {
            running = false;
            journal?.stop();
            generation += 1;
            clearTimers();
            dropSocket();
            seen.clear();
            publish({ state: 'stopped', connectedAt: null });
        },
        /** Drops the link and connects again right away, with the back-off reset. */
        reconnect(): void {
            if (!running) return;
            attempt = 0;
            void connect();
        },
        isRunning: () => running,
        status: (): DingtalkStreamStatus => ({ ...status }),
    };
}
