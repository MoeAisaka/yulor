vi.mock('@/modules/common/resourceReview', () => ({ ResourceReview: class { observe=async()=>{};read=async()=>({entries:[],paths:[],cursor:0});markViewed=async()=>{};flush=async()=>{}; } }));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiSessionClient } from './apiSession';
import { decodeBase64, decrypt, decryptBlob, encodeBase64, encrypt } from './encryption';
import type { Update } from './types';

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
        get: mockAxiosGet,
        post: mockAxiosPost,
        put: mockAxiosPut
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

describe('ApiSessionClient reconnect history safety', () => {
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

    it('keeps skipping history when a reconnect page fails and is retried', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).recoverSharedCommands = false;
        const handler = vi.fn();
        client.onUserMessage(handler);
        const page = (seq: number, hasMore: boolean) => ({ data: { messages: [{
            id: 'old-' + seq, seq, localId: 'old-' + seq,
            content: { t: 'encrypted', c: encryptContent(session, { role: 'user', content: { type: 'text', text: 'already handled ' + seq } }) },
        }], hasMore } });
        mockAxiosGet.mockResolvedValueOnce(page(1, true))
            .mockRejectedValueOnce(new Error('history page timeout'))
            .mockResolvedValueOnce(page(2, false));
        client.skipExistingMessages();
        await expect((client as any).fetchMessages()).rejects.toThrow('history page timeout');
        await (client as any).fetchMessages();
        expect(handler).not.toHaveBeenCalled();
        expect((client as any).lastReceivedSeq).toBe(2);
        expect(() => client.pauseIncomingMessages()).not.toThrow();
    });

    it('refuses to hand a partial history cursor to a replacement process', async () => {
        const client = new ApiSessionClient('fake-token', session);
        client.skipExistingMessages();
        expect(() => client.pauseIncomingMessages()).toThrow('历史消息同步尚未完成');
        expect((client as any).incomingPaused).toBe(false);
    });

    it('does not route live socket history while reconnect catch-up is pending', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).recoverSharedCommands = false;
        const handler = vi.fn();
        client.onUserMessage(handler);
        let finish!: (value: unknown) => void;
        mockAxiosGet.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        client.skipExistingMessages();
        emitSocketEvent('connect');
        const old = { role: 'user', content: { type: 'text', text: 'already handled' } };
        emitSocketEvent('update', createNewMessageUpdate(1, encryptContent(session, old)));
        expect(handler).not.toHaveBeenCalled();
        finish({ data: { messages: [{ id: 'old', seq: 1, localId: null,
            content: { t: 'encrypted', c: encryptContent(session, old) } }], hasMore: false } });
        mockAxiosGet.mockResolvedValue({ data: { messages: [], hasMore: false } });
        await waitForCheck(() => expect((client as any).skipInitialMessages).toBe(false));
        const fresh = { role: 'user', content: { type: 'text', text: 'new request' } };
        emitSocketEvent('update', createNewMessageUpdate(2, encryptContent(session, fresh)));
        expect(handler).toHaveBeenCalledExactlyOnceWith(fresh);
        await client.close();
        mockAxiosGet.mockReset();
    });

    it('jumps straight to tail seq in O(1) via backward probe on long migrated sessions', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).recoverSharedCommands = false;
        const handler = vi.fn();
        client.onUserMessage(handler);
        mockAxiosGet.mockResolvedValueOnce({
            data: {
                direction: 'backward',
                hasMore: true,
                messages: [{
                    id: 'tail-72191',
                    seq: 72191,
                    localId: 'old-tail',
                    content: { t: 'encrypted', c: encryptContent(session, { role: 'user', content: { type: 'text', text: 'old history' } }) },
                }],
            },
        });
        client.skipExistingMessages();
        await (client as any).fetchMessages();
        expect(mockAxiosGet).toHaveBeenCalledTimes(1);
        expect(mockAxiosGet.mock.calls[0]?.[1]?.params).toEqual({ before_seq: 2_147_483_647, limit: 1 });
        expect((client as any).lastReceivedSeq).toBe(72191);
        expect((client as any).skipInitialMessages).toBe(false);
        expect(handler).not.toHaveBeenCalled();
        await client.close();
        mockAxiosGet.mockReset();
    });

    it('never swallows a self-sent handoff message even during fallback skip sweep', async () => {
        const client = new ApiSessionClient('fake-token', session);
        (client as any).recoverSharedCommands = false;
        const handler = vi.fn();
        client.onUserMessage(handler);
        const handoffLocalId = 'handoff-self-local-id';
        (client as any).selfSentUserLocalIds.add(handoffLocalId);
        const handoffMsg = {
            role: 'user',
            localKey: handoffLocalId,
            content: { type: 'text', text: '[handoff from Source]\n\nGoal: continue' },
            meta: { displayText: '[handoff from Source]', queueKey: handoffLocalId },
        };
        mockAxiosGet.mockResolvedValueOnce({
            data: {
                hasMore: false,
                messages: [
                    {
                        id: 'old-1',
                        seq: 1,
                        localId: 'old-1',
                        content: { t: 'encrypted', c: encryptContent(session, { role: 'user', content: { type: 'text', text: 'already handled' } }) },
                    },
                    {
                        id: 'handoff-2',
                        seq: 2,
                        localId: handoffLocalId,
                        content: { t: 'encrypted', c: encryptContent(session, handoffMsg) },
                    },
                ],
            },
        });
        client.skipExistingMessages();
        await (client as any).fetchMessages();
        expect(handler).toHaveBeenCalledTimes(1);
        expect(handler.mock.calls[0]?.[0]?.content?.text).toContain('[handoff from Source]');
        expect((client as any).lastReceivedSeq).toBe(2);
        expect((client as any).skipInitialMessages).toBe(false);
        await client.close();
        mockAxiosGet.mockReset();
    });
});
