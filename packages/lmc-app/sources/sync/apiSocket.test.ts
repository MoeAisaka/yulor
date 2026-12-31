import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ io: vi.fn(), sessions: {} as Record<string, any> }));
vi.mock('socket.io-client', () => ({ io: mocks.io }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, AppState: { currentState: 'active' } }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: 'test' } } }));
vi.mock('@/auth/tokenStorage', () => ({ TokenStorage: {} }));
vi.mock('./storage', () => ({ storage: { getState: () => ({ localSettings: {}, sessions: mocks.sessions }) } }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en' }));
vi.mock('./serverConfig', () => ({ getServerUrl: () => 'https://center.test' }));
vi.mock('@/utils/lmc/serverErrorText', () => ({ translateLmcServerMessage: (value: string) => value }));

import { apiSocket } from './apiSocket';
import { __resetPlatformStatusForTest, applyPlatformNotice } from './platformNotice';
import type { Encryption } from './encryption/encryption';

class TestSocket extends EventEmitter {
    active = false;
    connected = false;
    recovered = false;
    connect = vi.fn(() => { this.active = true; return this; });
    disconnect = vi.fn(() => { this.active = false; this.connected = false; return this; });
    onAny = vi.fn();
    reject() { this.active = false; this.emit('connect_error', new Error('Scope verification unavailable')); }
    accept() { this.active = true; this.connected = true; this.emit('connect'); }
}

let socket: TestSocket;
beforeEach(() => {
    vi.useFakeTimers();
    socket = new TestSocket();
    mocks.io.mockReset().mockReturnValue(socket);
    apiSocket.initialize({ endpoint: 'https://sync.example.test', token: 'synthetic-token' }, {} as Encryption);
});
afterEach(() => { apiSocket.disconnect(); vi.useRealTimers(); });

describe('socket recovery after a rejected handshake', () => {
    it('retries a middleware denial and notifies consumers when access recovers', () => {
        const reconnected = vi.fn();
        const unsubscribe = apiSocket.onReconnected(reconnected);
        try {
            socket.reject();
            vi.advanceTimersByTime(1_000);
            expect(socket.connect).toHaveBeenCalledTimes(1);
            socket.reject();
            vi.advanceTimersByTime(2_000);
            expect(socket.connect).toHaveBeenCalledTimes(2);
            socket.accept();
            expect(reconnected).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(60_000);
            expect(socket.connect).toHaveBeenCalledTimes(2);
        } finally { unsubscribe(); }
    });

    it('leaves ordinary transport reconnects to Socket.IO', () => {
        socket.active = true;
        socket.emit('connect_error', new Error('websocket error'));
        vi.advanceTimersByTime(60_000);
        expect(socket.connect).not.toHaveBeenCalled();
    });

    it('cancels pending recovery on explicit disconnect', () => {
        socket.reject();
        apiSocket.disconnect();
        socket.reject(); // A late event from the retired connection must be ignored.
        vi.advanceTimersByTime(60_000);
        expect(socket.connect).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('does not let an old socket retry or change status after a token replacement', () => {
        socket.reject();
        const replacement = new TestSocket();
        mocks.io.mockReturnValue(replacement);
        apiSocket.updateToken('new-synthetic-token');
        replacement.accept();
        const statuses: string[] = [];
        const unsubscribe = apiSocket.onStatusChange(status => statuses.push(status));
        try {
            socket.reject();
            vi.advanceTimersByTime(60_000);
            expect(statuses).toEqual(['connected']);
            expect(socket.connect).not.toHaveBeenCalled();
            expect(replacement.connect).not.toHaveBeenCalled();
            const callback = mocks.io.mock.calls[1][1].auth;
            callback((auth: { token: string }) => expect(auth.token).toBe('new-synthetic-token'));
        } finally { unsubscribe(); }
    });

    it('backs off repeated denials, caps the delay and resets it after recovery', () => {
        for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
            const attempts = socket.connect.mock.calls.length;
            socket.reject();
            socket.reject(); // One pending retry per connection.
            vi.advanceTimersByTime(delay - 1);
            expect(socket.connect).toHaveBeenCalledTimes(attempts);
            vi.advanceTimersByTime(1);
            expect(socket.connect).toHaveBeenCalledTimes(attempts + 1);
        }
        socket.accept();
        socket.connected = false;
        socket.reject();
        vi.advanceTimersByTime(1_000);
        expect(socket.connect).toHaveBeenCalledTimes(8);
    });

    it('immediately reconnects an inactive socket on ensureConnected without disturbing active connections', () => {
        socket.reject();
        // Sitting in rejected backoff (`active === false, connected === false`):
        expect(socket.connect).not.toHaveBeenCalled();
        apiSocket.ensureConnected();
        expect(socket.connect).toHaveBeenCalledTimes(1);

        // While connecting (`active === true`), ensureConnected is a no-op:
        apiSocket.ensureConnected();
        expect(socket.connect).toHaveBeenCalledTimes(1);

        // Once connected (`connected === true`), ensureConnected is a no-op:
        socket.accept();
        apiSocket.ensureConnected();
        expect(socket.connect).toHaveBeenCalledTimes(1);
    });

    it('does not trigger reconnected listeners on clean initial connect, only after disconnect or token rotation', () => {
        const reconnected = vi.fn();
        const unsubscribe = apiSocket.onReconnected(reconnected);
        try {
            // Initial healthy connect should NOT double-trigger startup syncs.
            socket.accept();
            expect(reconnected).toHaveBeenCalledTimes(0);

            // Real disconnect followed by non-recovered reconnect notifies listeners once.
            socket.connected = false;
            socket.emit('disconnect', 'transport close');
            socket.accept();
            expect(reconnected).toHaveBeenCalledTimes(1);

            // Recovered reconnect does not force a full resync.
            socket.recovered = true;
            socket.emit('disconnect', 'ping timeout');
            socket.accept();
            expect(reconnected).toHaveBeenCalledTimes(1);

            // Token rotation triggers reconnect notification when the replacement socket connects.
            const replacement = new TestSocket();
            mocks.io.mockReturnValue(replacement);
            apiSocket.updateToken('rotated-token');
            replacement.accept();
            expect(reconnected).toHaveBeenCalledTimes(2);
        } finally { unsubscribe(); }
    });
});

describe('an RPC that got no answer', () => {
    const sendRpc = (connected: boolean) => {
        const encryption = { getMachineEncryption: () => ({ encryptRaw: async (value: unknown) => value }) } as unknown as Encryption;
        apiSocket.disconnect();
        apiSocket.initialize({ endpoint: 'https://sync.example.test', token: 'synthetic-token' }, encryption);
        socket.connected = connected;
        (socket as any).timeout = () => ({ emitWithAck: async () => { throw new Error('operation has timed out'); } });
        return apiSocket.machineRPC('m1', 'ping', {});
    };
    afterEach(() => __resetPlatformStatusForTest());

    it('blames the device only while the service itself is there', async () => {
        await expect(sendRpc(true)).rejects.toMatchObject({ reason: 'device-silent' });
        await expect(sendRpc(false)).rejects.toMatchObject({ reason: 'not-connected' });
    });

    it('says the service is updating while a restart is under way', async () => {
        applyPlatformNotice({
            notice: { id: 'n', revision: 1, kind: 'update', scope: 'server', phase: 'restarting', startsAt: Date.now(), expectedMs: 45_000, updatedAt: Date.now() },
            serverNow: Date.now(),
        });
        await expect(sendRpc(false)).rejects.toMatchObject({ reason: 'server-updating', message: expect.stringContaining('updating') });
    });
});

describe('cold-tab session hydration and socket readiness', () => {
    afterEach(() => {
        apiSocket.setSessionHydrator(null);
    });

    it('resolves waitForConnected as soon as the socket connects, and respects timeout/abort', async () => {
        const pending = apiSocket.waitForConnected(5_000);
        socket.accept();
        await expect(pending).resolves.toBe(true);

        socket.connected = false;
        socket.emit('disconnect', 'transport close');
        const controller = new AbortController();
        const aborted = apiSocket.waitForConnected(5_000, controller.signal);
        controller.abort();
        await expect(aborted).resolves.toBe(false);

        const timedOut = apiSocket.waitForConnected(500);
        vi.advanceTimersByTime(500);
        await expect(timedOut).resolves.toBe(false);
    });

    it('hydrates missing session encryption on demand before issuing sessionRPC', async () => {
        let ready = false;
        const fakeEnc = {
            encryptRaw: async (value: unknown) => value,
            decryptRaw: async (value: unknown) => value,
        };
        const encryption = {
            getSessionEncryption: (id: string) => (id === 's-cold' && ready ? fakeEnc : null),
        } as unknown as Encryption;
        apiSocket.disconnect();
        apiSocket.initialize({ endpoint: 'https://sync.example.test', token: 'synthetic-token' }, encryption);
        socket.accept();
        (socket as any).timeout = () => ({ emitWithAck: async () => ({ ok: true, result: { success: true, content: 'aGk=' } }) });

        const hydrator = vi.fn(async (id: string) => {
            if (id === 's-cold') ready = true;
        });
        apiSocket.setSessionHydrator(hydrator);

        const result = await apiSocket.sessionRPC('s-cold', 'readFile', { path: 'index.html' });
        expect(hydrator).toHaveBeenCalledWith('s-cold');
        expect(result).toEqual({ success: true, content: 'aGk=' });
    });
});

describe('answering one tool request in a shared session', () => {
    const post = vi.fn();
    const answer = (params: unknown, method = 'permission') => apiSocket.sessionRPC('s1', method, params);
    beforeEach(() => {
        mocks.sessions.s1 = { shared: true, accessActions: ['read', 'configure'], canApproveTools: true };
        post.mockReset().mockResolvedValue({ ok: true, json: async () => ({ result: 'r' }) });
        vi.spyOn(apiSocket, 'request').mockImplementation(post);
        const session = { encryptRaw: async (value: unknown) => JSON.stringify(value), decryptRaw: async () => null };
        apiSocket.initialize({ endpoint: 'https://sync.example.test', token: 'synthetic-token' }, { getSessionEncryption: () => session } as unknown as Encryption);
    });
    afterEach(() => { delete mocks.sessions.s1; vi.restoreAllMocks(); });

    it('lets a plain yes or no through', async () => {
        for (const params of [
            { id: 'p', approved: true, mode: undefined, allowTools: undefined, decision: undefined, updatedInput: undefined },
            { id: 'p', approved: true, decision: 'approved' }, { id: 'p', approved: false }, { id: 'p', approved: false, decision: 'abort' }, { id: 'p', approved: false, decision: 'denied', reason: 'No' },
        ]) await answer(params);
        expect(post).toHaveBeenCalledTimes(5);
    });

    it('stops anything wider before it leaves, even with the right to configure', async () => {
        for (const params of [
            { id: 'p', approved: true, mode: 'acceptEdits' }, { id: 'p', approved: true, mode: 'bypassPermissions' }, { id: 'p', approved: true, mode: 'default' },
            { id: 'p', approved: true, allowTools: ['Bash(ls)'] }, { id: 'p', approved: true, decision: 'approved_for_session' }, { id: 'p', approved: true, updatedInput: { command: 'rm' } },
            { id: 'p', approved: false, decision: 'approved' }, { id: 'p', approved: true, somethingNew: 1 }, { id: '', approved: true }, { id: 'p' }, null, [],
        ]) await expect(answer(params)).rejects.toThrow('sharedActionUnauthorized');
        await expect(answer({ id: 'p', approved: true }, 'communication')).rejects.toThrow('sharedActionUnauthorized');
        mocks.sessions.s1.canApproveTools = false;
        await expect(answer({ id: 'p', approved: true })).rejects.toThrow('sharedActionUnauthorized');
        expect(post).not.toHaveBeenCalled();
    });

    it('leaves the full approval right as wide as it was', async () => {
        mocks.sessions.s1 = { shared: true, accessActions: ['approve'] };
        await answer({ id: 'p', approved: true, mode: 'bypassPermissions' });
        expect(post).toHaveBeenCalledTimes(1);
    });
});
