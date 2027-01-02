vi.mock('@/modules/common/resourceReview', () => ({ ResourceReview: class { observe=async()=>{};read=async()=>({entries:[],paths:[],cursor:0});markViewed=async()=>{};flush=async()=>{}; } }));
import { reportSessionRefreshFailure } from '@/codex/reportSessionRefreshFailure';
import { UNKNOWN_RECONNECT_REVISION, refreshSessionRuntimeMetadata } from '@/utils/sessionRuntimeMetadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiSessionClient } from './apiSession';
import { decodeBase64, decrypt, decryptBlob, encodeBase64, encrypt } from './encryption';
import type { Update } from './types';
import { logger } from '@/ui/logger';
import { assignTask, type OrchestrationPort } from '@/modules/orchestration/tools';
import { MessageQueue2 } from '@/utils/MessageQueue2';
import { attachQueuePublisher } from '@/utils/sessionQueueControl';

const {
    mockIo,
    mockAxiosGet,
    mockAxiosPost,
    mockAxiosPut,
    mockBackoff,
    mockDelay,
    mockShouldReconnect
} = vi.hoisted(() => ({
    mockIo: vi.fn(),
    mockAxiosGet: vi.fn(),
    mockAxiosPost: vi.fn(),
    mockAxiosPut: vi.fn(),
    mockBackoff: vi.fn(async <T>(callback: () => Promise<T>) => {
        let lastError: unknown;
        for (let i = 0; i < 20; i += 1) {
            try {
                return await callback();
            } catch (error) {
                lastError = error;
            }
        }
        throw lastError;
    }),
    mockDelay: vi.fn(async () => undefined),
    mockShouldReconnect: vi.fn(() => true)
}));

vi.mock('socket.io-client', () => ({
    io: mockIo
}));

vi.mock('axios', () => ({
    default: {
        get: (url: string, config?: unknown) => {
            if (typeof url === 'string' && url.endsWith('/commands/pending')) {
                return Promise.reject(Object.assign(new Error('Not Found'), { isAxiosError: true, response: { status: 404 } }));
            }
            return mockAxiosGet(url, config);
        },
        post: mockAxiosPost,
        put: mockAxiosPut,
        isAxiosError: (error: unknown) => Boolean((error as { isAxiosError?: boolean } | null)?.isAxiosError),
    }
}));

vi.mock('@/configuration', () => ({
    configuration: {
        serverUrl: 'https://server.test', lmcHomeDir: '/unused-test-home'
    }
}));

vi.mock('@/ui/logger', () => ({
    logger: {
        debug: vi.fn(),
        debugLargeJson: vi.fn()
    }
}));

vi.mock('@/api/rpc/RpcHandlerManager', () => ({
    RpcHandlerManager: class {
        registerHandler = vi.fn();
        onSocketConnect = vi.fn();
        onSocketDisconnect = vi.fn();
        handleRequest = vi.fn(async () => '');
    }
}));

vi.mock('@/modules/common/registerCommonHandlers', () => ({
    registerCommonHandlers: vi.fn()
}));

vi.mock('@/utils/time', () => ({
    backoff: mockBackoff,
    delay: mockDelay
}));

vi.mock('@/utils/lidState', () => ({
    shouldReconnect: mockShouldReconnect
}));

type SocketHandler = (...args: any[]) => void;
type SocketHandlers = Record<string, SocketHandler[]>;

function makeSession() {
    return {
        id: 'test-session-id',
        seq: 0,
        metadata: {
            path: '/tmp',
            host: 'localhost',
            homeDir: '/home/user',
            happyHomeDir: '/home/user/.happy',
            happyLibDir: '/home/user/.happy/lib',
            happyToolsDir: '/home/user/.happy/tools'
        },
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        encryptionKey: new Uint8Array(32),
        encryptionVariant: 'legacy' as const
    };
}

function encryptContent(session: ReturnType<typeof makeSession>, content: unknown): string {
    return encodeBase64(encrypt(session.encryptionKey, session.encryptionVariant, content));
}

function createNewMessageUpdate(seq: number, encryptedContent: string): Update {
    return {
        id: `upd-${seq}`,
        seq,
        createdAt: Date.now(),
        body: {
            t: 'new-message',
            sid: 'test-session-id',
            message: {
                id: `msg-${seq}`,
                seq,
                localId: null,
                content: {
                    t: 'encrypted',
                    c: encryptedContent
                },
                createdAt: Date.now(),
                updatedAt: Date.now(),
            }
        }
    };
}

async function waitForCheck(check: () => void, timeoutMs = 2000) {
    const startedAt = Date.now();
    let lastError: unknown;
    while (Date.now() - startedAt < timeoutMs) {
        try {
            check();
            return;
        } catch (error) {
            lastError = error;
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
    }
    throw lastError;
}

describe('ApiSessionClient v3 messages API migration', () => {
    let socketHandlers: SocketHandlers;
    let mockSocket: any;
    let session: ReturnType<typeof makeSession>;

    const emitSocketEvent = (event: string, ...args: any[]) => {
        const handlers = socketHandlers[event] || [];
        handlers.forEach((handler) => handler(...args));
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockAxiosGet.mockReset();
        mockAxiosPost.mockReset();
        mockAxiosPut.mockReset();
        mockShouldReconnect.mockReturnValue(true);
        socketHandlers = {};
        session = makeSession();
        mockSocket = {
            active: true,
            disconnect: vi.fn(() => { mockSocket.connected = false; mockSocket.active = false; }),
            connected: true,
            connect: vi.fn(),
            on: vi.fn((event: string, handler: SocketHandler) => {
                if (!socketHandlers[event]) {
                    socketHandlers[event] = [];
                }
                socketHandlers[event].push(handler);
            }),
            io: { engine: { readyState: 'closed' } },
            off: vi.fn(),
            emit: vi.fn(),
            emitWithAck: vi.fn(async () => ({ result: 'error' })),
            volatile: {
                emit: vi.fn()
            },
            close: vi.fn()
        };

        mockIo.mockReturnValue(mockSocket);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('keeps both retry timers from overlapping a slow namespace handshake', async () => {
        vi.useFakeTimers();
        const client = new ApiSessionClient('token', session);
        mockSocket.connect.mockClear();
        mockSocket.connected = false;
        mockSocket.active = true;
        mockSocket.io.engine.readyState = 'open';
        emitSocketEvent('disconnect', 'transport close');
        await vi.advanceTimersByTimeAsync(7000);
        expect(mockSocket.connect).not.toHaveBeenCalled();
        mockSocket.io.engine.readyState = 'closed';
        await vi.advanceTimersByTimeAsync(3000);
        expect(mockSocket.connect).toHaveBeenCalledOnce();
        await client.close();
    });

    it('recovers a late rejection after another handshake already connected', async () => {
        vi.useFakeTimers();
        const client = new ApiSessionClient('token', session);
        mockSocket.connect.mockClear();
        mockSocket.connected = true;
        mockSocket.active = false;
        mockSocket.io.engine.readyState = 'closed';
        emitSocketEvent('connect_error', new Error('Scope verification unavailable'));
        await vi.advanceTimersByTimeAsync(1000);
        expect(mockSocket.disconnect).toHaveBeenCalledOnce();
        expect(mockSocket.connect).toHaveBeenCalledOnce();
        await client.close();
    });

    it('rejects a strict metadata write on a hard error without announcing a configuration change', async () => {
        const client = new ApiSessionClient('token', session);
        const changed = vi.fn();
        client.on('metadata', changed);
        await expect((client.updateMetadata as any)((m: any) => ({ ...m, permissionMode: 'yolo' }), { strict: true })).rejects.toThrow();
        expect(changed).not.toHaveBeenCalled();
        expect(client.getMetadata()?.permissionMode).toBeUndefined();
        await client.close();
    });

    it('does not dispatch a task when real strict metadata CAS observes a removed binding', async () => {
        const client = new ApiSessionClient('token', {
            ...session, metadata: { ...session.metadata, orchestration: { role: 'hub', workers: [{ sessionId: 'W', by: 'auto', boundAt: 1 }] } },
        });
        let proposals = 0;
        mockSocket.emitWithAck.mockImplementation(async (event: string) => {
            if (event !== 'update-metadata') return { result: 'error' };
            proposals++;
            return { result: 'version-mismatch', version: 1, metadata: encryptContent(session, { ...session.metadata, orchestration: { role: 'hub', workers: [] } }) };
        });
        const mails: string[] = [];
        const p: OrchestrationPort = {
            selfId: session.id, cwd: '/test', machineId: 'M', machineName: () => 'M',
            metadata: () => client.getMetadata(), updateMetadata: u => client.updateMetadata(u, { strict: true }),
            spawnLocal: async () => ({ success: false }), transcript: async () => ({ entries: [] }),
            sendMail: async (_id, text) => { mails.push(text); return { ok: true }; },
        };
        const result = await assignTask(p, { sessionId: 'W', id: 'cas', model: 'claude-sonnet-5', effort: 'medium', goal: 'g', scope: 'src', acceptance: 'test', budget_minutes: 10 });
        expect(result.isError).toBe(true);
        expect(proposals).toBe(1);
        expect(mails).toEqual([]);
        expect(client.getMetadata()?.delegationLedger).toBeUndefined();
        await client.close();
    });

    it('notifies runtime consumers of accepted metadata without adding a user message', async () => {
        mockSocket.emitWithAck.mockImplementation(async (_: string, payload: any) => ({ result: 'success', version: 1, metadata: payload.metadata }));
        const client = new ApiSessionClient('token', session);
        const changed = vi.fn();
        client.on('metadata', changed);
        await client.updateMetadata(m => ({ ...m, permissionMode: 'yolo' }));
        expect(changed).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'yolo' }));
        expect(mockAxiosPost).not.toHaveBeenCalled();
        await client.close();
    });

    it.each(['metadata', 'agentState'] as const)('fetches authoritative %s before the first reconnect write', async field => {
        const stateField = field === 'metadata' ? 'metadata' : 'agentState';
        const versionField = field === 'metadata' ? 'metadataVersion' : 'agentStateVersion';
        const serverVersion = 0;
        let remote: any = { ...session.metadata, name: 'User name', codexThreadId: 'original-thread', model: 'chosen-model', pendingRequests: { request: 'keep' } };
        session[versionField] = UNKNOWN_RECONNECT_REVISION;
        const expectedVersions: number[] = [];
        mockSocket.emitWithAck.mockImplementation(async (_event: string, payload: any) => {
            expectedVersions.push(payload.expectedVersion);
            if (payload.expectedVersion !== serverVersion) {
                return { result: 'version-mismatch', version: serverVersion, [stateField]: encryptContent(session, remote) };
            }
            remote = decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(payload[stateField]));
            return { result: 'success', version: serverVersion + 1, [stateField]: encryptContent(session, remote) };
        });
        const client = new ApiSessionClient('fake-token', session);
        if (field === 'metadata') {
            client.updateMetadata(current => refreshSessionRuntimeMetadata(current, { ...session.metadata, hostPid: 222, startedBy: 'daemon' }));
        } else {
            client.updateAgentState(current => ({ ...current, controlledByUser: true }));
        }
        await waitForCheck(() => expect(mockSocket.emitWithAck).toHaveBeenCalled());
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(expectedVersions).toEqual([-1, 0]);
        expect(remote).toMatchObject({ name: 'User name', codexThreadId: 'original-thread', model: 'chosen-model', pendingRequests: { request: 'keep' } });
        if (field === 'metadata') expect(remote.hostPid).toBe(222);
        else expect(remote.controlledByUser).toBe(true);
        await client.close();
    });

    it('does not re-emit hub announcement during initial reconnect metadata hydration', async () => {
        let serverVersion = 5;
        let remoteMeta: any = { ...session.metadata, orchestration: { role: 'hub' } };
        session.metadataVersion = UNKNOWN_RECONNECT_REVISION;
        mockSocket.emitWithAck.mockImplementation(async (_event: string, payload: any) => {
            if (payload.expectedVersion !== serverVersion) {
                return { result: 'version-mismatch', version: serverVersion, metadata: encryptContent(session, remoteMeta) };
            }
            remoteMeta = decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(payload.metadata));
            serverVersion += 1;
            return { result: 'success', version: serverVersion, metadata: encryptContent(session, remoteMeta) };
        });
        const client = new ApiSessionClient('fake-token', session);
        const sendEventSpy = vi.spyOn(client, 'sendSessionEvent');
        await client.updateMetadata(current => ({ ...current, hostPid: 333 }));
        expect(sendEventSpy).not.toHaveBeenCalled();

        // Real transition away from hub AFTER initial sync still announces once.
        await client.updateMetadata(current => ({ ...current, orchestration: undefined }));
        expect(sendEventSpy).toHaveBeenCalledTimes(1);
        await client.close();
    });

    it('awaits the refresh failure acknowledgement before closing the socket', async () => {
        let acknowledge!: (value: any) => void;
        mockSocket.emitWithAck.mockImplementation(() => new Promise(resolve => { acknowledge = resolve; }));
        const client = new ApiSessionClient('fake-token', session);
        let finished = false;
        const report = reportSessionRefreshFailure(new Error('thread/resume timed out'), updater => client.updateMetadata(updater));
        void report.then(() => { finished = true; });
        await waitForCheck(() => expect(mockSocket.emitWithAck).toHaveBeenCalledOnce());
        expect(finished).toBe(false);
        const payload = mockSocket.emitWithAck.mock.calls[0][1];
        const metadata = decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(payload.metadata));
        expect(metadata).toMatchObject({ sessionConfigState: 'error', sessionConfigError: 'thread/resume timed out' });
        acknowledge({ result: 'success', version: 1, metadata: payload.metadata });
        await expect(report).resolves.toBe('reported');
        await client.close();
    });

    it('registers core socket handlers and connects', () => {
        new ApiSessionClient('fake-token', session);

        expect(mockSocket.on).toHaveBeenCalledWith('connect', expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('disconnect', expect.any(Function));
        expect(mockSocket.on).toHaveBeenCalledWith('update', expect.any(Function));
        expect(mockSocket.connect).toHaveBeenCalledTimes(1);
    });

    it('retries after initial socket connection error', async () => {
        vi.useFakeTimers();
        mockSocket.connected = false;

        const client = new ApiSessionClient('fake-token', session);

        expect(mockSocket.connect).toHaveBeenCalledTimes(1);

        emitSocketEvent('connect_error', new Error('ECONNREFUSED'));

        await vi.advanceTimersByTimeAsync(1000);
        expect(mockSocket.connect).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(3000);
        expect(mockSocket.connect).toHaveBeenCalledTimes(3);

        await client.close();
    });

    it('waits for matching durable mail identity rather than just enqueueing in memory', async () => {
        const client = new ApiSessionClient('fake-token', session);
        let respond!: (value: unknown) => void;
        mockAxiosPost.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
        let finished = false;
        const pending = client.sendUserTextMessage('mail', undefined, { localId: 'mail-stable' })!;
        pending.then(() => { finished = true; });
        await waitForCheck(() => expect(mockAxiosPost).toHaveBeenCalledTimes(1));
        expect(finished).toBe(false);
        expect(mockAxiosPost.mock.calls[0][1].messages[0].localId).toBe('mail-stable');
        respond({ data: { messages: [{ id: 'stored', localId: 'mail-stable', seq: 1 }] } });
        await pending;
        expect(finished).toBe(true);
        expect((client as any).pendingOutbox).toHaveLength(0);
        await client.close();
    });

    it.each(['agy', 'claude', 'codex'])('keeps %s mail identity through storage, queueing and release', async (flavor) => {
        Object.assign(session.metadata, { flavor, sessionCapabilities: { turnQueueLifecycle: true } });
        const client = new ApiSessionClient('fake-token', session);
        const queue = new MessageQueue2<string>(mode => mode);
        const receipts = vi.fn();
        attachQueuePublisher(queue, {
            updateAgentState: vi.fn(), updateMetadata: vi.fn(), sendSessionEvent: receipts,
            rpcHandlerManager: { registerHandler: vi.fn() },
        }, 'batch');
        client.onUserMessage(message => queue.push(message.content.text, 'mode', undefined, { key: message.localKey }));
        mockAxiosPost.mockResolvedValueOnce({ data: { messages: [{ id: 'stored', localId: 'agent-mail-stable', seq: 1 }] } });
        await client.sendUserTextMessage('[from your worker] report', undefined, { localId: 'agent-mail-stable' });
        const stored = mockAxiosPost.mock.calls[0][1].messages[0];
        const body = decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(stored.content));
        try {
            expect(body).toMatchObject({ localKey: stored.localId, meta: { queueKey: stored.localId } });
            emitSocketEvent('update', createNewMessageUpdate(1, stored.content));
            expect(queue.snapshot().map(item => item.key)).toEqual([stored.localId]);
            await queue.waitForMessagesAndGetAsString();
            expect(receipts).toHaveBeenCalledWith({ type: 'queue-released', keys: [stored.localId], dequeued: true });
        } finally { await client.close(); }
    });

    it('does not require queue receipts from sessions without lifecycle support', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({ data: { messages: [{ id: 'stored', localId: 'legacy-mail', seq: 1 }] } });
        await client.sendUserTextMessage('mail', undefined, { localId: 'legacy-mail' });
        const stored = mockAxiosPost.mock.calls[0][1].messages[0];
        const body: any = decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(stored.content));
        try {
            expect(body.localKey).toBe('legacy-mail');
            expect(body.meta?.queueKey).toBeUndefined();
        } finally { await client.close(); }
    });

    it('keeps generated legacy-mail identities without introducing a persistence wait', async () => {
        Object.assign(session.metadata, { sessionCapabilities: { turnQueueLifecycle: true } });
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({ data: { messages: [] } });
        try {
            expect(client.sendUserTextMessage('legacy mail')).toBeUndefined();
            await waitForCheck(() => expect(mockAxiosPost).toHaveBeenCalledTimes(1));
            const stored = mockAxiosPost.mock.calls[0][1].messages[0];
            const body: any = decrypt(session.encryptionKey, session.encryptionVariant, decodeBase64(stored.content));
            expect(body.localKey).toBe(stored.localId);
            expect(body.meta.queueKey).toBe(stored.localId);
        } finally { await client.close(); }
    });

    it('retains a timed-out mail write and coalesces same-process persistence waits without another write', async () => {
        vi.useFakeTimers();
        const client = new ApiSessionClient('fake-token', session);
        let respond!: (value: unknown) => void;
        mockAxiosPost.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
        const first = client.sendSessionEvent({ type: 'message', message: 'config' }, 'mail-stable', { localId: 'mail-stable', timeoutMs: 5 })!;
        const failure = expect(first).rejects.toThrow('unconfirmed');
        await vi.advanceTimersByTimeAsync(10);
        await failure;
        const second = client.sendSessionEvent({ type: 'message', message: 'config' }, 'mail-stable', { localId: 'mail-stable' })!;
        expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        expect((client as any).pendingOutbox).toHaveLength(1);
        respond({ data: { messages: [{ id: 'stored', localId: 'mail-stable', seq: 1 }] } });
        await second;
        expect((client as any).pendingOutbox).toHaveLength(0);
        await client.close();
    });

    it('reuses the localId after a lost HTTP response and after recreating the API client', async () => {
        const durable = new Map<string, unknown>();
        let failFirst = true;
        mockAxiosPost.mockImplementation(async (_url, payload) => {
            const stored = payload.messages.map((m: any) => {
                if (!durable.has(m.localId)) durable.set(m.localId, m.content);
                return { id: m.localId, localId: m.localId, seq: 1 };
            });
            if (failFirst) { failFirst = false; throw new Error('response lost after insert'); }
            return { data: { messages: stored } };
        });
        const first = new ApiSessionClient('fake-token', session);
        await first.sendUserTextMessage('one task', undefined, { localId: 'mail-stable' });
        await first.close();
        const second = new ApiSessionClient('fake-token', session);
        await second.sendUserTextMessage('one task', undefined, { localId: 'mail-stable' });
        expect(durable.size).toBe(1);
        expect(mockAxiosPost.mock.calls.every(([, payload]) => payload.messages[0].localId === 'mail-stable')).toBe(true);
        await second.close();
    });

    it('queues codex message to v3 outbox, sends once, and drains outbox', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [
                    {
                        id: 'msg-1',
                        seq: 1,
                        localId: 'local-1',
                        createdAt: 1,
                        updatedAt: 1
                    }
                ]
            }
        });

        client.sendCodexMessage({ type: 'delta', text: 'hello' });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        expect(payload.messages).toHaveLength(1);
        expect(typeof payload.messages[0].localId).toBe('string');
        expect((client as any).pendingOutbox).toHaveLength(0);
        // Sending must not move the receive cursor: that seq is ours.
        expect((client as any).lastReceivedSeq).toBe(0);

        const decrypted = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );
        expect(decrypted).toEqual({
            role: 'agent',
            content: {
                type: 'codex',
                data: { type: 'delta', text: 'hello' }
            },
            meta: {
                sentFrom: 'cli'
            }
        });
    });

    it('accumulates multiple pending outbox messages into one follow-up batch', async () => {
        const client = new ApiSessionClient('fake-token', session);

        type PostResponse = {
            data: {
                messages: Array<{ id: string; seq: number; localId: string; createdAt: number; updatedAt: number }>;
            };
        };
        let resolveFirstPost!: (value: PostResponse) => void;
        mockAxiosPost
            .mockImplementationOnce(() => new Promise<PostResponse>((resolve) => {
                resolveFirstPost = resolve;
            }))
            .mockResolvedValueOnce({
                data: {
                    messages: [
                        { id: 'msg-2', seq: 2, localId: 'local-2', createdAt: 2, updatedAt: 2 },
                        { id: 'msg-3', seq: 3, localId: 'local-3', createdAt: 3, updatedAt: 3 }
                    ]
                }
            });

        client.sendCodexMessage({ type: 'first' });
        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        client.sendCodexMessage({ type: 'second' });
        client.sendCodexMessage({ type: 'third' });

        resolveFirstPost({
            data: {
                messages: [
                    { id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }
                ]
            }
        });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(2);
        });

        const secondPayload = mockAxiosPost.mock.calls[1][1];
        expect(secondPayload.messages).toHaveLength(2);
        expect((client as any).pendingOutbox).toHaveLength(0);
        expect((client as any).lastReceivedSeq).toBe(0);
    });

    it('retries failed POST and succeeds without dropping queued messages', async () => {
        const client = new ApiSessionClient('fake-token', session);

        mockAxiosPost
            .mockRejectedValueOnce(new Error('network down'))
            .mockResolvedValueOnce({
                data: {
                    messages: [
                        { id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }
                    ]
                }
            });

        client.sendCodexMessage({ type: 'retry-me' });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(2);
        });

        const firstPayload = mockAxiosPost.mock.calls[0][1];
        const secondPayload = mockAxiosPost.mock.calls[1][1];
        expect(secondPayload).toEqual(firstPayload);
        expect((client as any).pendingOutbox).toHaveLength(0);
        expect((client as any).lastReceivedSeq).toBe(0);
    });

    it('sends claude user text as modern session envelope', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        client.sendClaudeSessionMessage({
            type: 'user',
            message: { content: 'hi there' },
            isSidechain: false,
            isMeta: false
        } as any);

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        expect(payload.messages).toHaveLength(1);

        const sessionUser = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );
        expect(sessionUser).toMatchObject({
            role: 'session',
            content: {
                role: 'user',
                ev: {
                    t: 'text',
                    text: 'hi there'
                }
            },
            meta: {
                sentFrom: 'cli'
            }
        });
        expect(typeof (sessionUser as any).content.time).toBe('number');
    });

    it('uploads local Claude transcript image blocks and sends file before user text', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x01, 0x02, 0x03]);

        mockAxiosPost.mockImplementation(async (url: string, payload: any) => {
            if (url.endsWith('/attachments/request-upload')) {
                expect(payload).toMatchObject({
                    filename: 'claude-image-1.png',
                });
                expect(payload.size).toBeGreaterThan(pngBytes.length);
                return {
                    data: {
                        ref: 'sessions/test-session-id/attachments/image.enc',
                        uploadUrl: 'https://server.test/v1/sessions/test-session-id/attachments/image.enc',
                        method: 'PUT',
                    },
                };
            }

            return {
                data: {
                    messages: payload.messages.map((_message: unknown, index: number) => ({
                        id: `msg-${index + 1}`,
                        seq: index + 1,
                        localId: `local-${index + 1}`,
                        createdAt: 1,
                        updatedAt: 1,
                    })),
                },
            };
        });
        mockAxiosPut.mockResolvedValueOnce({ data: { ok: true } });

        await client.sendClaudeSessionMessageFromLocalTranscript({
            type: 'user',
            uuid: 'u-image-1',
            isSidechain: false,
            isMeta: false,
            message: {
                role: 'user',
                content: [
                    { type: 'text', text: 'please inspect this' },
                    {
                        type: 'image',
                        source: {
                            type: 'base64',
                            media_type: 'image/png',
                            data: Buffer.from(pngBytes).toString('base64'),
                        },
                    },
                ],
            },
        } as any);

        await waitForCheck(() => {
            expect(mockAxiosPut).toHaveBeenCalledTimes(1);
            expect(mockAxiosPost.mock.calls.some(([url]) => url === 'https://server.test/v3/sessions/test-session-id/messages')).toBe(true);
        });

        const uploadBody = mockAxiosPut.mock.calls[0][1];
        const blobKey = await client.getBlobKey();
        expect(decryptBlob(new Uint8Array(uploadBody), blobKey)).toEqual(pngBytes);

        const messagesPost = mockAxiosPost.mock.calls.find(([url]) => {
            return url === 'https://server.test/v3/sessions/test-session-id/messages';
        });
        expect(messagesPost).toBeDefined();
        const sentMessages = messagesPost![1].messages;
        expect(sentMessages).toHaveLength(2);

        const decrypted = sentMessages.map((message: { content: string }) => {
            return decrypt(
                session.encryptionKey,
                session.encryptionVariant,
                decodeBase64(message.content),
            );
        });

        expect(decrypted[0]).toMatchObject({
            role: 'session',
            content: {
                role: 'user',
                claudeUuid: 'u-image-1',
                ev: {
                    t: 'file',
                    ref: 'sessions/test-session-id/attachments/image.enc',
                    name: 'claude-image-1.png',
                    size: pngBytes.length,
                    mimeType: 'image/png',
                },
            },
            meta: {
                sentFrom: 'cli',
            },
        });
        expect(decrypted[1]).toMatchObject({
            role: 'session',
            content: {
                role: 'user',
                claudeUuid: 'u-image-1',
                ev: {
                    t: 'text',
                    text: 'please inspect this',
                },
            },
            meta: {
                sentFrom: 'cli',
            },
        });
    });

    it('uploads local Codex image files with codex item ids', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const pngBytes = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

        mockAxiosPost.mockImplementation(async (url: string, payload: any) => {
            if (url.endsWith('/attachments/request-upload')) {
                expect(payload).toMatchObject({
                    filename: 'codex-image-1.png',
                });
                return {
                    data: {
                        ref: 'sessions/test-session-id/attachments/codex-image.enc',
                        uploadUrl: 'https://server.test/v1/sessions/test-session-id/attachments/codex-image.enc',
                        method: 'PUT',
                    },
                };
            }

            return {
                data: {
                    messages: payload.messages.map((_message: unknown, index: number) => ({
                        id: `msg-${index + 1}`,
                        seq: index + 1,
                        localId: `local-${index + 1}`,
                        createdAt: 1,
                        updatedAt: 1,
                    })),
                },
            };
        });
        mockAxiosPut.mockResolvedValueOnce({ data: { ok: true } });

        const envelope = await client.uploadLocalImageAttachmentEnvelope({
            data: pngBytes,
            mimeType: 'image/png',
            name: 'codex-image-1.png',
        }, {
            codexItemId: 'codex-user-item-1',
        });

        expect(envelope).toMatchObject({
            role: 'user',
            codexItemId: 'codex-user-item-1',
            ev: {
                t: 'file',
                ref: 'sessions/test-session-id/attachments/codex-image.enc',
                name: 'codex-image-1.png',
                size: pngBytes.length,
                mimeType: 'image/png',
            },
        });

        const uploadBody = mockAxiosPut.mock.calls[0][1];
        const blobKey = await client.getBlobKey();
        expect(decryptBlob(new Uint8Array(uploadBody), blobKey)).toEqual(pngBytes);
    });

    it('sends session protocol messages through enqueueMessage with session envelope', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        const envelope = {
            id: 'env-1',
            time: 1000,
            role: 'agent' as const,
            turn: 'turn-1',
            ev: { t: 'text' as const, text: 'hello from session protocol' }
        };
        client.sendSessionProtocolMessage(envelope);

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        const decrypted = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );

        expect(decrypted).toEqual({
            role: 'session',
            content: envelope,
            meta: {
                sentFrom: 'cli'
            }
        });
    });

    it('sends only modern payload for user session envelopes', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        client.sendSessionProtocolMessage({
            id: 'env-user-1',
            time: 1001,
            role: 'user',
            ev: { t: 'text', text: 'shadow this' }
        });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        expect(payload.messages).toHaveLength(1);

        const sessionUser = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );
        expect(sessionUser).toMatchObject({
            role: 'session',
            content: {
                id: 'env-user-1',
                time: 1001,
                role: 'user',
                ev: { t: 'text', text: 'shadow this' }
            }
        });
    });

    it('sends modern session envelope for user text', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        client.sendSessionProtocolMessage({
            id: 'env-user-flag-on-1',
            time: 1002,
            role: 'user',
            ev: { t: 'text', text: 'session only' }
        });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        expect(payload.messages).toHaveLength(1);

        const sessionOnly = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );

        expect(sessionOnly).toMatchObject({
            role: 'session',
            content: {
                role: 'user',
                ev: { t: 'text', text: 'session only' }
            },
            meta: {
                sentFrom: 'cli'
            }
        });
        expect(typeof (sessionOnly as any).content.time).toBe('number');
    });

    it('sends ACP agent messages through enqueueMessage', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        client.sendAgentMessage('codex', {
            type: 'message',
            message: 'hi'
        });

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        const decrypted = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );

        expect(decrypted).toEqual({
            role: 'agent',
            content: {
                type: 'acp',
                provider: 'codex',
                data: {
                    type: 'message',
                    message: 'hi'
                }
            },
            meta: {
                sentFrom: 'cli'
            }
        });
    });

    it('sends session events through enqueueMessage', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-1', seq: 1, localId: 'local-1', createdAt: 1, updatedAt: 1 }]
            }
        });

        client.sendSessionEvent({ type: 'ready' }, 'event-1');

        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const payload = mockAxiosPost.mock.calls[0][1];
        const decrypted = decrypt(
            session.encryptionKey,
            session.encryptionVariant,
            decodeBase64(payload.messages[0].content)
        );

        expect(decrypted).toEqual({
            role: 'agent',
            content: {
                id: 'event-1',
                type: 'event',
                data: {
                    type: 'ready'
                }
            }
        });
    });

    it('does not replay a message delivered by socket while the history request is in flight', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn(); client.onUserMessage(onUserMessage);
        const body = { role: 'user', content: { type: 'text', text: 'exactly once' } };
        const message = { id: 'race', seq: 1, content: { t: 'encrypted', c: encryptContent(session, body) }, localId: 'race', createdAt: 1, updatedAt: 1 };
        let resolve!: (value: any) => void;
        mockAxiosGet.mockReturnValueOnce(new Promise(r => { resolve = r; }));
        const fetching = (client as any).fetchMessages();
        emitSocketEvent('update', { body: { t: 'new-message', sid: session.id, message } });
        resolve({ data: { messages: [message], hasMore: false } });
        await fetching;
        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect((client as any).lastReceivedSeq).toBe(1);
    });

    it('fetchMessages uses after_seq=0 initially and routes user messages to callback', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        const userMessage = {
            role: 'user',
            content: {
                type: 'text',
                text: 'from fetch'
            }
        };

        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [
                    {
                        id: 'msg-1',
                        seq: 1,
                        content: {
                            t: 'encrypted',
                            c: encryptContent(session, userMessage)
                        },
                        localId: null,
                        createdAt: 1000,
                        updatedAt: 1000
                    }
                ],
                hasMore: false
            }
        });

        await (client as any).fetchMessages();

        expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        expect(mockAxiosGet.mock.calls[0][0]).toBe('https://server.test/v3/sessions/test-session-id/messages');
        expect(mockAxiosGet.mock.calls[0][1].params).toEqual({
            after_seq: 0,
            limit: 100
        });
        expect(onUserMessage).toHaveBeenCalledWith(userMessage);
        expect((client as any).lastReceivedSeq).toBe(1);
    });

    it.each(['socket', 'history'])('recovers old mail queue identity from the %s transport localId', async (transport) => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        const content = encryptContent(session, { role: 'user', content: { type: 'text', text: 'old mail' } });
        const update = createNewMessageUpdate(1, content);
        if (update.body.t !== 'new-message') throw Error('Unexpected test update');
        update.body.message.localId = 'agent-mail-previous-version';
        try {
            if (transport === 'socket') emitSocketEvent('update', update);
            else {
                mockAxiosGet.mockResolvedValueOnce({ data: { messages: [update.body.message], hasMore: false } });
                mockAxiosGet.mockResolvedValueOnce({ data: { messages: [] } });
                await (client as any).fetchMessages();
            }
            expect(onUserMessage).toHaveBeenCalledWith(expect.objectContaining({ localKey: 'agent-mail-previous-version' }));
        } finally { await client.close(); }
    });

    it('preserves an explicit sender queue key when the transport has another localId', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        const update = createNewMessageUpdate(1, encryptContent(session, {
            role: 'user', localKey: 'sender-key', content: { type: 'text', text: 'queued input' },
        }));
        if (update.body.t !== 'new-message') throw Error('Unexpected test update');
        update.body.message.localId = 'transport-key';
        try {
            emitSocketEvent('update', update);
            expect(onUserMessage).toHaveBeenCalledWith(expect.objectContaining({ localKey: 'sender-key' }));
        } finally { await client.close(); }
    });

    it('fetchMessages uses incremental cursor and paginates while hasMore is true', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        (client as any).lastReceivedSeq = 2;

        const message3 = {
            role: 'user',
            content: { type: 'text', text: 'm3' }
        };
        const message4 = {
            role: 'user',
            content: { type: 'text', text: 'm4' }
        };

        mockAxiosGet
            .mockResolvedValueOnce({
                data: {
                    messages: [
                        {
                            id: 'msg-3',
                            seq: 3,
                            content: { t: 'encrypted', c: encryptContent(session, message3) },
                            localId: null,
                            createdAt: 3000,
                            updatedAt: 3000
                        }
                    ],
                    hasMore: true
                }
            })
            .mockResolvedValueOnce({
                data: {
                    messages: [
                        {
                            id: 'msg-4',
                            seq: 4,
                            content: { t: 'encrypted', c: encryptContent(session, message4) },
                            localId: null,
                            createdAt: 4000,
                            updatedAt: 4000
                        }
                    ],
                    hasMore: false
                }
            });

        await (client as any).fetchMessages();

        expect(mockAxiosGet).toHaveBeenCalledTimes(2);
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(2);
        expect(mockAxiosGet.mock.calls[1][1].params.after_seq).toBe(3);
        expect(onUserMessage).toHaveBeenCalledTimes(2);
        expect((client as any).lastReceivedSeq).toBe(4);
    });

    it('fetchMessages stops pagination when hasMore is true but seq cursor does not advance', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).lastReceivedSeq = 2;

        mockAxiosGet
            .mockResolvedValueOnce({
                data: {
                    messages: [],
                    hasMore: true
                }
            })
            .mockRejectedValueOnce(new Error('should not request another page when cursor is stalled'));

        await expect((client as any).fetchMessages()).resolves.toBeUndefined();

        expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(2);
        expect((client as any).lastReceivedSeq).toBe(2);
    });

    it('routes non-user fetched messages through EventEmitter message event', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        const onMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        client.on('message', onMessage);

        const userMessage = {
            role: 'user',
            content: { type: 'text', text: 'user text' }
        };
        const agentMessage = {
            role: 'agent',
            content: {
                type: 'output',
                data: { answer: 'agent response' }
            }
        };

        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [
                    {
                        id: 'msg-1',
                        seq: 1,
                        content: { t: 'encrypted', c: encryptContent(session, userMessage) },
                        localId: null,
                        createdAt: 1000,
                        updatedAt: 1000
                    },
                    {
                        id: 'msg-2',
                        seq: 2,
                        content: { t: 'encrypted', c: encryptContent(session, agentMessage) },
                        localId: null,
                        createdAt: 2000,
                        updatedAt: 2000
                    }
                ],
                hasMore: false
            }
        });

        await (client as any).fetchMessages();

        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect(onUserMessage).toHaveBeenCalledWith(userMessage);
        expect(onMessage).toHaveBeenCalledTimes(1);
        expect(onMessage).toHaveBeenCalledWith(agentMessage);
    });

    it('routes file events without logging sensitive names or refs', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onFileEvent = vi.fn();
        const sensitiveName = 'https://upload.example.test/image.png?token=secret';
        const sensitiveRef = 'sessions/test-session-id/attachments/secret-ref.enc?signature=secret';
        client.onFileEvent(onFileEvent);

        const fileMessage = {
            role: 'session',
            content: {
                type: 'session',
                data: {
                    id: 'file-event-1',
                    time: 1000,
                    role: 'user',
                    ev: {
                        t: 'file',
                        ref: sensitiveRef,
                        name: sensitiveName,
                        size: 42,
                        mimeType: 'image/png',
                    }
                }
            }
        };

        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [
                    {
                        id: 'msg-1',
                        seq: 1,
                        content: { t: 'encrypted', c: encryptContent(session, fileMessage) },
                        localId: null,
                        createdAt: 1000,
                        updatedAt: 1000
                    }
                ],
                hasMore: false
            }
        });

        await (client as any).fetchMessages();

        expect(onFileEvent).toHaveBeenCalledWith(fileMessage);
        const debugOutput = JSON.stringify(vi.mocked(logger.debug).mock.calls);
        expect(debugOutput).not.toContain(sensitiveName);
        expect(debugOutput).not.toContain(sensitiveRef);
        expect(debugOutput).not.toContain('signature=secret');
    });

    it('applies file event socket updates directly without logging sensitive names or refs', () => {
        const client = new ApiSessionClient('fake-token', session);
        const onFileEvent = vi.fn();
        const sensitiveName = 'https://upload.example.test/image.png?token=socket-secret';
        const sensitiveRef = 'sessions/test-session-id/attachments/socket-secret-ref.enc?signature=socket-secret';
        client.onFileEvent(onFileEvent);

        (client as any).lastReceivedSeq = 1;
        const fileMessage = {
            role: 'session',
            content: {
                type: 'session',
                data: {
                    id: 'file-event-2',
                    time: 1000,
                    role: 'user',
                    ev: {
                        t: 'file',
                        ref: sensitiveRef,
                        name: sensitiveName,
                        size: 64,
                        mimeType: 'image/png',
                    }
                }
            }
        };

        emitSocketEvent('update', createNewMessageUpdate(2, encryptContent(session, fileMessage)));

        expect(onFileEvent).toHaveBeenCalledWith(fileMessage);
        expect((client as any).lastReceivedSeq).toBe(2);
        const debugOutput = JSON.stringify([
            ...vi.mocked(logger.debug).mock.calls,
            ...vi.mocked(logger.debugLargeJson).mock.calls,
        ]);
        expect(debugOutput).not.toContain(sensitiveName);
        expect(debugOutput).not.toContain(sensitiveRef);
        expect(debugOutput).not.toContain('socket-secret');
    });

    it('waits for an already accepted async message handler before refresh', async () => {
        const client = new ApiSessionClient('fake-token', session);
        let finish!: () => void;
        client.onUserMessage(() => new Promise<void>(resolve => { finish = resolve; }));
        (client as any).lastReceivedSeq = 1;
        emitSocketEvent('update', createNewMessageUpdate(2, encryptContent(session, { role:'user', content:{type:'text',text:'pending attachment decode'} })));
        expect(client.pauseIncomingMessages()).toBe(2);
        let drained = false;
        const wait = client.waitForIncomingDelivery().then(() => { drained = true; });
        await Promise.resolve(); expect(drained).toBe(false);
        finish(); await wait; expect(drained).toBe(true);
    });

    it('freezes the receive cursor for refresh and routes messages arriving in the gap after resume', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const handler = vi.fn();client.onUserMessage(handler);
        (client as any).lastReceivedSeq = 1;
        const cursor = client.pauseIncomingMessages();
        const message = {role:'user',content:{type:'text',text:'arrived during refresh'}};
        emitSocketEvent('update',createNewMessageUpdate(2,encryptContent(session,message)));
        expect(handler).not.toHaveBeenCalled();expect(cursor).toBe(1);expect((client as any).lastReceivedSeq).toBe(1);
        mockAxiosGet.mockResolvedValueOnce({data:{messages:[{id:'gap',seq:2,content:{t:'encrypted',c:encryptContent(session,message)},localId:null,createdAt:1,updatedAt:1}],hasMore:false}});
        client.resumeIncomingMessagesFrom(cursor);
        await waitForCheck(()=>expect(handler).toHaveBeenCalledWith(message));
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(1);
    });

    it('applies consecutive new-message updates directly (fast path)', () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        (client as any).lastReceivedSeq = 1;
        const userMessage = {
            role: 'user',
            content: { type: 'text', text: 'fast-path' }
        };

        emitSocketEvent('update', createNewMessageUpdate(2, encryptContent(session, userMessage)));

        expect(onUserMessage).toHaveBeenCalledTimes(1);
        expect(onUserMessage).toHaveBeenCalledWith(userMessage);
        expect((client as any).lastReceivedSeq).toBe(2);
        expect(mockAxiosGet).not.toHaveBeenCalled();
    });

    it('invalidates receive sync and fetches on seq gap', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).lastReceivedSeq = 1;

        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [],
                hasMore: false
            }
        });

        emitSocketEvent('update', createNewMessageUpdate(3, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'gap' }
        })));

        await waitForCheck(() => {
            expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        });
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(1);
    });

    it('applies first live new-message update directly when lastReceivedSeq is 0', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);
        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [],
                hasMore: false
            }
        });

        const firstMessage = {
            role: 'user',
            content: { type: 'text', text: 'first' }
        };

        try {
            emitSocketEvent('update', createNewMessageUpdate(1, encryptContent(session, firstMessage)));

            expect(onUserMessage).toHaveBeenCalledTimes(1);
            expect(onUserMessage).toHaveBeenCalledWith(firstMessage);
            expect((client as any).lastReceivedSeq).toBe(1);
            expect(mockAxiosGet).not.toHaveBeenCalled();
        } finally {
            await client.close();
        }
    });

    it('invalidates receive sync for duplicate and stale seq values', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).lastReceivedSeq = 5;

        mockAxiosGet.mockResolvedValue({
            data: {
                messages: [],
                hasMore: false
            }
        });

        emitSocketEvent('update', createNewMessageUpdate(5, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'duplicate' }
        })));
        emitSocketEvent('update', createNewMessageUpdate(4, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'stale' }
        })));

        await waitForCheck(() => {
            expect(mockAxiosGet).toHaveBeenCalledTimes(2);
        });
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(5);
        expect(mockAxiosGet.mock.calls[1][1].params.after_seq).toBe(5);
    });

    it('never moves the receive cursor from its own outbox flush', async () => {
        // The session's seq counter is shared, so a seq in our own POST
        // response says nothing about what we have consumed. Advancing the
        // receive cursor onto it steps over anything the app wrote in between.
        const client = new ApiSessionClient('fake-token', session);
        (client as any).lastReceivedSeq = 10;

        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-11', seq: 11, localId: 'l11', createdAt: 11, updatedAt: 11 }]
            }
        });

        client.sendCodexMessage({ type: 'newer' });
        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });
        expect((client as any).lastReceivedSeq).toBe(10);
    });

    it('routes an app message whose seq lost the race to our own send', async () => {
        // The app posts a prompt and takes seq 1; our own startup event takes
        // seq 2 and its POST response comes back first. Seq 1 must still be
        // delivered — this is the new-session first-prompt loss.
        const client = new ApiSessionClient('fake-token', session);
        const onUserMessage = vi.fn();
        client.onUserMessage(onUserMessage);

        mockAxiosPost.mockResolvedValueOnce({
            data: {
                messages: [{ id: 'msg-2', seq: 2, localId: 'l2', createdAt: 2, updatedAt: 2 }]
            }
        });

        client.sendSessionEvent({ type: 'ready' }, 'event-1');
        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        const prompt = { role: 'user', content: { type: 'text', text: 'first prompt' } };
        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [
                    {
                        id: 'msg-1',
                        seq: 1,
                        content: { t: 'encrypted', c: encryptContent(session, prompt) },
                        localId: null,
                        createdAt: 1000,
                        updatedAt: 1000
                    }
                ],
                hasMore: false
            }
        });

        await (client as any).fetchMessages();

        // The catch-up has to start from what we have actually seen, not from
        // the seq our own send happened to be given.
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(0);
        expect(onUserMessage).toHaveBeenCalledWith(prompt);
    });

    it('flushOutbox tolerates missing response.data.messages and keeps the cursor unchanged', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).lastReceivedSeq = 7;

        mockAxiosPost.mockResolvedValueOnce({
            data: {}
        });

        client.sendCodexMessage({ type: 'no-messages-field' });
        await waitForCheck(() => {
            expect(mockAxiosPost).toHaveBeenCalledTimes(1);
        });

        expect((client as any).lastReceivedSeq).toBe(7);
        expect((client as any).pendingOutbox).toHaveLength(0);
    });

    it('triggers receive catch-up fetch on socket reconnect', async () => {
        new ApiSessionClient('fake-token', session);

        mockAxiosGet.mockResolvedValueOnce({
            data: {
                messages: [],
                hasMore: false
            }
        });

        emitSocketEvent('connect');

        await waitForCheck(() => {
            expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        });
        expect(mockAxiosGet.mock.calls[0][1].params.after_seq).toBe(0);
    });

    it('does not resurrect after close synchronously emits disconnect', async () => {
        vi.useFakeTimers();
        const client = new ApiSessionClient('fake-token', session);
        mockSocket.connect.mockClear();
        mockSocket.close.mockImplementation(() => {
            mockSocket.connected = false;
            emitSocketEvent('disconnect', 'io client disconnect');
        });
        await client.close();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mockSocket.connect).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('cancels the pending fast reconnect and ignores late errors after close', async () => {
        vi.useFakeTimers();
        const client = new ApiSessionClient('fake-token', session);
        mockSocket.connect.mockClear();
        mockSocket.connected = false;
        emitSocketEvent('disconnect', 'transport close');
        await client.close();
        emitSocketEvent('connect_error', new Error('late transport failure'));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mockSocket.connect).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('still reconnects after an unexpected transport disconnect while open', async () => {
        vi.useFakeTimers();
        const client = new ApiSessionClient('fake-token', session);
        mockSocket.connect.mockClear();
        mockSocket.connected = false;
        emitSocketEvent('disconnect', 'transport close');
        await vi.advanceTimersByTimeAsync(1000);
        expect(mockSocket.connect).toHaveBeenCalledOnce();
        await client.close();
    });

    it.each(['updateMetadata', 'updateAgentState'] as const)('stops %s retries when its socket closes mid-request', async (method) => {
        const client = new ApiSessionClient('fake-token', session);
        mockSocket.emitWithAck.mockImplementation(async () => {
            await client.close();
            throw new Error('socket has been disconnected');
        });
        client[method]((current: any) => current);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(mockSocket.emitWithAck).toHaveBeenCalledOnce();
    });

    it('stops send and receive sync loops on close', async () => {
        const client = new ApiSessionClient('fake-token', session);
        await client.close();

        mockAxiosGet.mockResolvedValue({
            data: {
                messages: [],
                hasMore: false
            }
        });
        mockAxiosPost.mockResolvedValue({
            data: {
                messages: []
            }
        });

        emitSocketEvent('update', createNewMessageUpdate(1, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'after-close' }
        })));
        client.sendCodexMessage({ type: 'after-close-send' });

        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(mockSocket.close).toHaveBeenCalledTimes(1);
        expect(mockAxiosGet).not.toHaveBeenCalled();
        expect(mockAxiosPost).not.toHaveBeenCalled();
    });

    it('handles set-agent-modes RPC by updating session metadata and rejecting invalid permissionMode', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockSocket.emitWithAck.mockImplementation(async (event: string, payload: any) => {
            if (event === 'update-metadata') {
                return { result: 'success', version: (payload.expectedVersion ?? 0) + 1, metadata: payload.metadata };
            }
            return { result: 'success' };
        });

        const registered = vi.mocked(client.rpcHandlerManager.registerHandler).mock.calls.find(
            ([name]) => name === 'set-agent-modes',
        );
        expect(registered).toBeTruthy();
        const handler = registered![1] as (input: unknown) => Promise<{ ok: boolean }>;

        const rpcResult = await handler({
            modelMode: 'gemini-4-neon',
            effortLevel: 'xhigh',
            permissionMode: 'bypassPermissions',
            fastMode: false,
        });
        expect(rpcResult).toEqual({ ok: true });
        expect(client.getMetadata()).toMatchObject({
            modelMode: 'gemini-4-neon',
            effortLevel: 'xhigh',
            permissionMode: 'bypassPermissions',
            permissionModeSource: 'explicit',
            fastMode: false,
        });

        await expect(handler({ permissionMode: 'not-a-valid-mode' })).rejects.toThrow('Unsupported permissionMode');
        expect(client.getMetadata()?.permissionMode).toBe('bypassPermissions');
        await client.close();
    });

    it('normalizes shared-command meta.effortLevel into meta.effort for engine runners', async () => {
        const client = new ApiSessionClient('fake-token', session);
        const received: any[] = [];
        client.onUserMessage((msg) => { received.push(msg); });

        emitSocketEvent('update', createNewMessageUpdate(1, encryptContent(session, {
            role: 'user',
            content: { type: 'text', text: 'run with effort' },
            meta: {
                sentFrom: 'shared',
                permissionMode: 'bypassPermissions',
                model: 'gpt-6-astra',
                effortLevel: 'xhigh',
                fastMode: true,
            },
        })));

        await waitForCheck(() => {
            expect(received).toHaveLength(1);
        });
        expect(received[0].meta).toMatchObject({
            permissionMode: 'bypassPermissions',
            model: 'gpt-6-astra',
            effort: 'xhigh',
            effortLevel: 'xhigh',
            fastMode: true,
        });
        await client.close();
    });

    it('falls back to cross-host same-account GET /v1/lmc/sessions/:id/transcript when session key is not persisted locally', async () => {
        const client = new ApiSessionClient('fake-token', session);
        mockAxiosGet.mockResolvedValueOnce({
            data: {
                entries: [
                    { seq: 5, body: { role: 'user', content: { type: 'text', text: 'hello from host B' } } },
                    { seq: 6, body: { role: 'agent', content: { type: 'text', text: 'replied on host B' } } },
                ],
                hasMore: true,
            },
        });

        const reader = client.transcriptReaderFor('remote-host-session-123');
        expect(reader).not.toBeNull();
        const page = await reader!({ limit: 40, beforeSeq: 10 });
        expect(mockAxiosGet).toHaveBeenCalledWith(
            'https://server.test/v1/lmc/sessions/remote-host-session-123/transcript',
            expect.objectContaining({
                params: { limit: 40, before_seq: 10 },
                headers: expect.objectContaining({ Authorization: 'Bearer fake-token' }),
            }),
        );
        expect(page.hasMore).toBe(true);
        expect(page.entries).toHaveLength(2);
        expect(page.entries[0]?.seq).toBe(5);

        mockAxiosGet.mockRejectedValueOnce(Object.assign(new Error('Not found'), {
            isAxiosError: true,
            response: { status: 404 },
        }));
        await expect(reader!({ limit: 20 })).rejects.toThrow('different account');

        mockAxiosGet.mockRejectedValueOnce(Object.assign(new Error('Conflict'), {
            isAxiosError: true,
            response: { status: 409 },
        }));
        await expect(reader!({ limit: 20 })).rejects.toThrow('legacy encryption key');

        await client.close();
    });

    it('does not probe a missing session on every reconnect or mistake a 404 for revocation', async () => {
        vi.useFakeTimers();
        mockSocket.connected = false;
        const client = new ApiSessionClient('token', session);
        const lost = vi.fn();
        client.on('ownership-lost', lost);
        mockAxiosGet.mockRejectedValueOnce({ response: { status: 404 } });
        for (let i = 0; i < 12; i++) {
            emitSocketEvent('connect_error', new Error('Invalid authentication token'));
            await vi.advanceTimersByTimeAsync(10);
        }
        expect(mockAxiosGet).toHaveBeenCalledOnce();
        expect(lost).not.toHaveBeenCalled();
        await client.close();
    });

    it('detaches with ownership-lost only after HTTP probe confirms 401 Invalid token, while keeping close() cleanup intact', async () => {
        vi.useFakeTimers();
        mockSocket.connected = false;

        const client = new ApiSessionClient('revoked-token', session);
        const onOwnershipLost = vi.fn();
        client.on('ownership-lost', onOwnershipLost);
        mockSocket.connect.mockClear();

        // 5 consecutive socket auth errors, but HTTP probe returns transient DB failure (401 Authentication failed)
        mockAxiosGet.mockRejectedValueOnce(Object.assign(new Error('Auth failed'), {
            isAxiosError: true,
            response: { status: 401, data: { error: 'Authentication failed' } },
        }));
        for (let i = 0; i < 5; i++) {
            emitSocketEvent('connect_error', new Error('Invalid authentication token'));
        }
        await vi.advanceTimersByTimeAsync(10);
        expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        expect(onOwnershipLost).not.toHaveBeenCalled();

        // Next 4 errors + transient network error resets streak
        for (let i = 0; i < 4; i++) {
            emitSocketEvent('connect_error', new Error('Invalid authentication token'));
        }
        emitSocketEvent('connect_error', new Error('ECONNREFUSED'));
        for (let i = 0; i < 4; i++) {
            emitSocketEvent('connect_error', new Error('Invalid authentication token'));
        }
        expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        expect(onOwnershipLost).not.toHaveBeenCalled();

        // 5th consecutive auth rejection with HTTP probe confirming `401 Invalid token` detaches cleanly
        mockAxiosGet.mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), {
            isAxiosError: true,
            response: { status: 401, data: { error: 'Invalid token' } },
        }));
        emitSocketEvent('connect_error', new Error('Invalid authentication token'));
        await vi.advanceTimersByTimeAsync(10);
        expect(mockAxiosGet).toHaveBeenCalledTimes(2);
        expect(onOwnershipLost).toHaveBeenCalledTimes(1);
        expect(onOwnershipLost).toHaveBeenCalledWith({ reason: 'auth-revoked' });
        expect(mockSocket.close).toHaveBeenCalledTimes(1);

        // No further reconnect attempts occur after confirmed revocation
        mockSocket.connect.mockClear();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(mockSocket.connect).not.toHaveBeenCalled();

        // Runner's subsequent close() must still run full cleanup (not skipped by authRevoked)
        await client.close();
        expect(mockSocket.close).toHaveBeenCalledTimes(2);
    });
});
