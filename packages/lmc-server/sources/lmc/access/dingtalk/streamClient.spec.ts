import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FetchLike } from './client';
import {
    createDingtalkStreamClient,
    DINGTALK_BOT_MESSAGE_TOPIC,
    DINGTALK_CARD_CALLBACK_TOPIC,
    DINGTALK_STREAM_OPEN_URL,
    STREAM_BACKOFF_MAX_MS,
    streamBackoffMs,
    streamErrorText,
    type DingtalkStreamState,
    type StreamSocketLike,
} from './streamClient';

it('explains stream failures in Chinese without exposing unexpected diagnostics', () => {
    expect(streamErrorText(null)).toBeNull();
    expect(streamErrorText('gateway_rejected')).toContain('配置');
    expect(streamErrorText('socket_open_timeout')).toContain('超时');
    expect(streamErrorText('private upstream error')).toContain('重试');
    expect(streamErrorText('private upstream error')).not.toContain('private');
});

const ENDPOINT = 'wss://wss-open-connection.dingtalk.com:443/connect';
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

class FakeSocket implements StreamSocketLike {
    sent: string[] = [];
    closed = false;
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    constructor(readonly url: string) {}
    send(data: string) { this.sent.push(data); }
    close() { this.closed = true; }
    frames() { return this.sent.map((raw) => JSON.parse(raw)); }
    receive(frame: unknown) { this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) }); }
}

function harness(opts: { journalDirectory?: string; gateway?: () => { status: number; body: unknown } | Error; handler?: (payload: Record<string, unknown>) => Promise<void> | void; cards?: (payload: Record<string, unknown>) => Promise<void> | void } = {}) {
    const clicks: Array<{ payload: Record<string, unknown>; messageId: string }> = [];
    const sockets: FakeSocket[] = [];
    const fetchCalls: Array<{ url: string; method?: string; headers?: Record<string, string>; body: unknown }> = [];
    const pending: Array<{ fn: () => void; ms: number; cleared: boolean; fired: boolean }> = [];
    const states: DingtalkStreamState[] = [];
    const handled: Array<Record<string, unknown>> = [];
    let clock = 1_000_000;
    const fetchImpl: FetchLike = async (url, init) => {
        fetchCalls.push({ url, method: init?.method, headers: init?.headers, body: init?.body ? JSON.parse(init.body) : null });
        const answer = opts.gateway ? opts.gateway() : { status: 200, body: { endpoint: ENDPOINT, ticket: 'tick et/+=' } };
        if (answer instanceof Error) throw answer;
        return { status: answer.status, ok: answer.status === 200, json: async () => answer.body };
    };
    const client = createDingtalkStreamClient({
        journalScope: opts.journalDirectory ? 'company' : false,
        journalDirectory: opts.journalDirectory,
        credentials: { clientId: 'dingTESTAPPKEY01', clientSecret: 'TEST-app-secret-value-0123456789' },
        fetch: fetchImpl,
        createSocket: (url) => {
            const socket = new FakeSocket(url);
            sockets.push(socket);
            return socket;
        },
        onChatbotMessage: async (payload) => {
            handled.push(payload);
            await opts.handler?.(payload);
        },
        ...(opts.cards ? { onCardCallback: async (payload: Record<string, unknown>, context: { messageId: string }) => { clicks.push({ payload, messageId: context.messageId }); await opts.cards?.(payload); } } : {}),
        onStateChange: (status) => { if (states[states.length - 1] !== status.state) states.push(status.state); },
        timers: {
            setTimeout: (fn, ms) => {
                const entry = { fn, ms, cleared: false, fired: false };
                pending.push(entry);
                return entry;
            },
            clearTimeout: (handle) => { (handle as { cleared: boolean }).cleared = true; },
        },
        now: () => clock,
        random: () => 0,
    });
    const live = () => pending.filter((entry) => !entry.cleared && !entry.fired);
    return {
        client, sockets, fetchCalls, states, handled, live, clicks,
        advance: (ms: number) => { clock += ms; },
        /** Fires the oldest live timer. */
        fire: () => {
            const next = live()[0];
            next.fired = true;
            next.fn();
            return next.ms;
        },
        async connect() {
            client.start();
            await flush();
            sockets[sockets.length - 1].onopen?.({});
        },
    };
}

const callback = (messageId: string, data: unknown = { msgtype: 'text', text: { content: 'hi' } }) => ({
    specVersion: '1.0',
    type: 'CALLBACK',
    headers: { topic: DINGTALK_BOT_MESSAGE_TOPIC, messageId, contentType: 'application/json' },
    data: typeof data === 'string' ? data : JSON.stringify(data),
});

describe('DingTalk stream client: wire protocol', () => {
    it('opens the gateway with the app credentials and the robot topic, then connects with the ticket', async () => {
        const h = harness();
        h.client.start();
        expect(h.client.status().state).toBe('connecting');
        await flush();
        expect(h.fetchCalls).toHaveLength(1);
        expect(h.fetchCalls[0].url).toBe(DINGTALK_STREAM_OPEN_URL);
        expect(DINGTALK_STREAM_OPEN_URL).toBe('https://api.dingtalk.com/v1.0/gateway/connections/open');
        expect(h.fetchCalls[0].method).toBe('POST');
        expect(h.fetchCalls[0].headers?.Accept).toBe('application/json');
        expect(h.fetchCalls[0].body).toEqual({
            clientId: 'dingTESTAPPKEY01',
            clientSecret: 'TEST-app-secret-value-0123456789',
            ua: 'yulor-dingtalk-stream/1.0',
            subscriptions: [{ type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' }],
        });
        expect(h.sockets[0].url).toBe(`${ENDPOINT}?ticket=${encodeURIComponent('tick et/+=')}`);
        h.sockets[0].onopen?.({});
        expect(h.client.status()).toMatchObject({ state: 'connected', lastError: null });
        expect(h.client.status().connectedAt).not.toBeNull();
        h.client.stop();
    });

    it('echoes SYSTEM/ping and refreshes the heartbeat on CONNECTED, REGISTERED and KEEPALIVE', async () => {
        const h = harness();
        await h.connect();
        const socket = h.sockets[0];
        const ping = { type: 'SYSTEM', headers: { topic: 'ping', messageId: 'p1', contentType: 'application/json' }, data: '{"opaque":"0b3f"}' };
        socket.receive(ping);
        expect(socket.frames()).toEqual([{ code: 200, headers: ping.headers, message: 'OK', data: ping.data }]);
        for (const topic of ['CONNECTED', 'REGISTERED', 'KEEPALIVE']) {
            h.advance(1_000);
            const before = h.client.status().lastHeartbeatAt;
            socket.receive({ type: 'SYSTEM', headers: { topic, messageId: topic } });
            expect(h.client.status().lastHeartbeatAt).toBe((before ?? 0) + 1_000);
        }
        expect(socket.frames()).toHaveLength(1);
        expect(h.client.status().state).toBe('connected');
        h.client.stop();
    });

    it('answers SYSTEM/disconnect, closes that socket and reconnects on a fresh ticket', async () => {
        const h = harness();
        await h.connect();
        const first = h.sockets[0];
        const frame = { type: 'SYSTEM', headers: { topic: 'disconnect', messageId: 'd1' }, data: '{"reason":"rebalance"}' };
        first.receive(frame);
        expect(first.frames()).toEqual([{ code: 200, headers: frame.headers, message: 'OK', data: frame.data }]);
        expect(first.closed).toBe(true);
        expect(h.client.status().state).toBe('reconnecting');
        expect(h.fire()).toBe(1_000);
        await flush();
        expect(h.fetchCalls).toHaveLength(2);
        expect(h.sockets).toHaveLength(2);
        h.sockets[1].onopen?.({});
        expect(h.client.status().state).toBe('connected');
        // A late frame on the old socket is ignored.
        first.onmessage?.({ data: JSON.stringify(callback('late')) });
        expect(h.handled).toHaveLength(0);
        h.client.stop();
    });

    it('persists before ACK and replays interrupted work exactly once on restart within the dedupe window', async () => {
        const journalDirectory = mkdtempSync(join(tmpdir(), 'ding-recovery-'));
        vi.stubEnv('LMC_MASTER_KEY', '7a'.repeat(32));
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const one = harness({ journalDirectory, handler: () => gate });
        const two = harness({ journalDirectory });
        try {
            await one.connect();
            const socket = one.sockets[0];
            const send = socket.send.bind(socket);
            const directory = join(journalDirectory, 'lmc-dingtalk-queue');
            let snapshot = '';
            socket.send = raw => {
                snapshot = readFileSync(join(directory, readdirSync(directory)[0]), 'utf8');
                send(raw);
            };
            socket.receive(callback('opaque', { text: 'not-in-plaintext' }));
            expect(socket.frames()).toHaveLength(1);
            expect(snapshot).toContain('sealed');
            expect(snapshot).not.toContain('not-in-plaintext');
            one.client.stop();
            release();
            await flush();
            two.advance(20_000);
            await two.connect();
            expect(two.handled).toEqual([{ text: 'not-in-plaintext' }]);
            two.sockets[0].receive(callback('opaque'));
            await flush();
            expect(two.sockets[0].frames()).toHaveLength(1);
            expect(two.handled).toHaveLength(1);
            expect(readFileSync(join(directory, readdirSync(directory)[0]), 'utf8')).not.toContain('sealed');
        } finally {
            one.client.stop();
            two.client.stop();
            release();
            vi.unstubAllEnvs();
            rmSync(journalDirectory, { recursive: true, force: true });
        }
    });

    it('does not ACK or process a callback if journaling fails', async () => {
        const directory = mkdtempSync(join(tmpdir(), 'ding-write-failure-'));
        const file = join(directory, 'file');
        writeFileSync(file, '');
        vi.stubEnv('LMC_MASTER_KEY', 'ab'.repeat(32));
        const h = harness({ journalDirectory: file });
        try {
            await h.connect();
            h.sockets[0].receive(callback('failed'));
            expect(h.sockets[0].frames()).toEqual([]);
            expect(h.handled).toEqual([]);
            expect(h.client.status().lastError).toBe('journal_unavailable');
        } finally {
            h.client.stop();
            vi.unstubAllEnvs();
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it('acknowledges a robot message before the handler finishes and handles a redelivery once', async () => {
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const h = harness({ handler: () => gate });
        await h.connect();
        const socket = h.sockets[0];
        socket.receive(callback('msg-1', { msgtype: 'text', text: { content: 'hello' }, senderStaffId: 'u1' }));
        // The ack is already on the wire while the handler is still waiting.
        expect(socket.frames()).toEqual([{ code: 200, headers: { contentType: 'application/json', messageId: 'msg-1' }, message: 'OK', data: '{}' }]);
        await flush();
        expect(h.handled).toEqual([{ msgtype: 'text', text: { content: 'hello' }, senderStaffId: 'u1' }]);
        expect(h.client.status().lastMessageAt).not.toBeNull();
        socket.receive(callback('msg-1'));
        socket.receive(callback('msg-1'));
        await flush();
        expect(socket.frames()).toHaveLength(3); // every delivery is acknowledged
        expect(h.handled).toHaveLength(1); // but handled once
        // After the 5 minute window the same id counts as new again.
        h.advance(5 * 60_000 + 1);
        socket.receive(callback('msg-1'));
        await flush();
        expect(h.handled).toHaveLength(2);
        release();
        h.client.stop();
    });

    it('survives malformed frames and payloads and a throwing handler', async () => {
        const h = harness({ handler: () => { throw new Error('handler failed'); } });
        await h.connect();
        const socket = h.sockets[0];
        socket.receive('not json');
        socket.receive(callback('bad-data', '{not json'));
        socket.receive(callback('array-data', '[1,2]'));
        socket.receive({ type: 'CALLBACK', headers: { topic: DINGTALK_BOT_MESSAGE_TOPIC }, data: '{}' }); // no messageId
        socket.receive({ type: 'CALLBACK', headers: { topic: '/v1.0/other/topic', messageId: 'x' }, data: '{}' });
        socket.receive(callback('ok-1'));
        await flush();
        expect(h.handled).toHaveLength(1);
        expect(socket.frames().map((frame) => frame.headers.messageId)).toEqual(['bad-data', 'array-data', 'ok-1']);
        expect(h.client.status().state).toBe('connected');
        h.client.stop();
    });

    it('bounds the de-duplication memory', async () => {
        const h = harness();
        await h.connect();
        const socket = h.sockets[0];
        for (let i = 0; i < 2_050; i += 1) socket.receive(callback(`m-${i}`));
        await flush();
        expect(h.handled).toHaveLength(2_050);
        socket.receive(callback('m-2049')); // recent: still remembered
        socket.receive(callback('m-0')); // evicted: handled again
        await flush();
        expect(h.handled).toHaveLength(2_051);
        h.client.stop();
    });
});

describe('DingTalk stream client: reconnect and shutdown', () => {
    it('backs off exponentially from 1 s to 60 s and only ever reports reconnecting while waiting', async () => {
        expect(streamBackoffMs(0, () => 0)).toBe(1_000);
        expect(streamBackoffMs(1, () => 0)).toBe(2_000);
        expect(streamBackoffMs(5, () => 0)).toBe(32_000);
        expect(streamBackoffMs(6, () => 0)).toBe(STREAM_BACKOFF_MAX_MS);
        expect(streamBackoffMs(40, () => 1)).toBe(STREAM_BACKOFF_MAX_MS);
        expect(streamBackoffMs(2, () => 1)).toBe(5_000); // 4 s + 25 % jitter

        const h = harness({ gateway: () => ({ status: 503, body: {} }) });
        h.client.start();
        await flush();
        const delays: number[] = [];
        for (let i = 0; i < 8; i += 1) {
            expect(h.client.status().state).toBe('reconnecting');
            expect(h.client.status().lastError).toBe('gateway_http');
            delays.push(h.fire());
            await flush();
        }
        expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
        expect(h.states).not.toContain('backoff' as DingtalkStreamState);
        expect(new Set(h.states)).toEqual(new Set(['connecting', 'reconnecting']));
        expect(h.sockets).toHaveLength(0);
        h.client.stop();
    });

    it('reconnects after a dropped socket and resets the back-off once connected', async () => {
        const h = harness();
        await h.connect();
        h.sockets[0].onclose?.({});
        expect(h.client.status()).toMatchObject({ state: 'reconnecting', lastError: 'socket_closed', connectedAt: null });
        expect(h.fire()).toBe(1_000);
        await flush();
        h.sockets[1].onopen?.({});
        expect(h.client.status().state).toBe('connected');
        h.sockets[1].onerror?.({});
        expect(h.fire()).toBe(1_000); // reset, not 2 s
        h.client.stop();
    });

    it('reports rejected credentials as an error, keeps the secret out of the status and still retries slowly', async () => {
        const h = harness({ gateway: () => ({ status: 401, body: { code: 'InvalidAuthentication', message: 'TEST-app-secret-value-0123456789' } }) });
        h.client.start();
        await flush();
        expect(h.client.status()).toMatchObject({ state: 'error', lastError: 'gateway_rejected' });
        expect(JSON.stringify(h.client.status())).not.toContain('TEST-app-secret');
        expect(h.live()).toHaveLength(1);
        expect(h.live()[0].ms).toBeGreaterThanOrEqual(32_000);
        h.client.stop();
    });

    it('never sends the ticket to an endpoint outside DingTalk or without TLS', async () => {
        for (const endpoint of ['wss://evil.example.test/connect', 'ws://wss-open-connection.dingtalk.com/connect', 'wss://dingtalk.com.evil.example.test/x', 'wss://user:pw@open.dingtalk.com/x']) {
            const h = harness({ gateway: () => ({ status: 200, body: { endpoint, ticket: 'secret-ticket' } }) });
            h.client.start();
            await flush();
            expect(h.sockets, endpoint).toHaveLength(0);
            expect(h.client.status().lastError).toBe('gateway_invalid_endpoint');
            h.client.stop();
        }
    });

    it('stop() leaves no timer and no socket, and nothing reconnects afterwards', async () => {
        const h = harness();
        await h.connect();
        const socket = h.sockets[0];
        const { onclose, onmessage } = socket;
        h.client.stop();
        expect(h.client.status().state).toBe('stopped');
        expect(socket.closed).toBe(true);
        expect(h.live()).toHaveLength(0);
        expect(socket.onclose).toBeNull();
        // Late events from the closed socket change nothing.
        onclose?.({});
        onmessage?.({ data: JSON.stringify(callback('after-stop')) });
        await flush();
        expect(h.live()).toHaveLength(0);
        expect(h.handled).toHaveLength(0);
        expect(h.fetchCalls).toHaveLength(1);
        expect(h.client.status().state).toBe('stopped');

        // Stopping while the gateway request is still in flight is just as clean.
        const racing = harness();
        racing.client.start();
        racing.client.stop();
        await flush();
        expect(racing.sockets).toHaveLength(0);
        expect(racing.live()).toHaveLength(0);
        expect(racing.client.status().state).toBe('stopped');
    });

    it('reconnects when the link goes silent', async () => {
        const h = harness();
        await h.connect();
        expect(h.live().map((entry) => entry.ms)).toEqual([5 * 60_000]);
        h.fire();
        expect(h.client.status()).toMatchObject({ state: 'reconnecting', lastError: 'idle_timeout' });
        expect(h.sockets[0].closed).toBe(true);
        h.client.stop();
    });
});

describe('interactive card callbacks (v2.10.55)', () => {
    const cardClick = (messageId: string, data: unknown = { outTrackId: 'track-1', userId: 'staff001', content: '{"cardPrivateData":{"params":{"slot":"b0"}}}' }) => ({
        specVersion: '1.0',
        type: 'CALLBACK',
        headers: { topic: DINGTALK_CARD_CALLBACK_TOPIC, messageId, contentType: 'application/json' },
        data: typeof data === 'string' ? data : JSON.stringify(data),
    });

    it('subscribes the card topic only when a handler is given', async () => {
        expect(DINGTALK_CARD_CALLBACK_TOPIC).toBe('/v1.0/card/instances/callback');
        const plain = harness();
        await plain.connect();
        expect((plain.fetchCalls[0].body as { subscriptions: unknown[] }).subscriptions).toEqual([{ type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' }]);
        const cards = harness({ cards: () => {} });
        await cards.connect();
        expect((cards.fetchCalls[0].body as { subscriptions: unknown[] }).subscriptions).toEqual([
            { type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' },
            { type: 'CALLBACK', topic: '/v1.0/card/instances/callback' },
        ]);
    });

    it('acknowledges at once, de-duplicates, refreshes lastMessageAt and hands the click over', async () => {
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const h = harness({ cards: () => gate });
        await h.connect();
        const socket = h.sockets[0];
        h.advance(5_000);
        socket.receive(cardClick('card-1'));
        expect(socket.frames()).toEqual([{ code: 200, headers: { contentType: 'application/json', messageId: 'card-1' }, message: 'OK', data: '{}' }]);
        expect(h.client.status().lastMessageAt).toBe(1_005_000);
        socket.receive(cardClick('card-1'));
        socket.receive(cardClick('card-2', { outTrackId: 't2', userId: 'staff002' }));
        await flush();
        expect(h.clicks.map((click) => click.messageId)).toEqual(['card-1', 'card-2']);
        expect(h.clicks[0].payload).toMatchObject({ outTrackId: 'track-1', userId: 'staff001' });
        expect(h.handled).toEqual([]);
        release();
        await flush();
    });

    it('contains a failing card handler, ignores bad data, and drops card clicks when no handler is set', async () => {
        const h = harness({ cards: () => { throw new Error('TEST-secret boom'); } });
        await h.connect();
        const socket = h.sockets[0];
        socket.receive(cardClick('boom'));
        socket.receive(cardClick('bad', '{not json'));
        socket.receive(cardClick('array', '[1]'));
        await flush();
        socket.receive(callback('msg-after'));
        await flush();
        expect(h.clicks.map((click) => click.messageId)).toEqual(['boom']);
        expect(h.handled).toHaveLength(1);

        const none = harness();
        await none.connect();
        none.sockets[0].receive(cardClick('ignored'));
        await flush();
        expect(none.sockets[0].frames()).toEqual([]);
        expect(none.handled).toEqual([]);
    });
});
