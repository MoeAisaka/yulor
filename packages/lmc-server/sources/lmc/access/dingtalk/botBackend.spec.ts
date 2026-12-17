import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    order: [] as string[],
    key: new Uint8Array(32).fill(7),
    session: { id: 'sess-1', metadata: 'encrypted-metadata', dataEncryptionKey: new Uint8Array([1, 2, 3]), active: true } as Record<string, unknown> | null,
    run: { accountId: 'acct-1', engine: 'agy' } as Record<string, unknown> | null,
    governance: vi.fn(),
    stored: [] as Array<Record<string, unknown>>,
    emitted: [] as Array<Record<string, any>>,
    clusterRuns: [] as Array<Record<string, any>>,
    authorized: [] as string[],
    binding: null as Record<string, unknown> | null,
    suspendResult: true,
}));

vi.mock('@/storage/db', () => {
    const tx = {
        sessionMessage: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
                h.order.push('store');
                h.stored.push(data);
                return { id: 'msg-1', seq: data.seq, localId: data.localId, content: data.content, createdAt: new Date(1), updatedAt: new Date(1) };
            },
        },
    };
    return {
        db: {
            session: { findFirst: async () => h.session },
            lmcDeviceRun: { findUnique: async () => h.run },
            lmcDingtalkBinding: { findUnique: async () => h.binding },
            $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
        },
    };
});
vi.mock('@/storage/seq', () => ({
    allocateSessionSeqBatch: async () => [42],
    allocateUserSeq: async () => 7,
}));
vi.mock('@/app/events/eventRouter', () => ({
    buildNewMessageUpdate: (message: unknown, sessionId: string, seq: number, id: string) => ({ id, seq, body: { t: 'new-message', sid: sessionId, message } }),
    eventRouter: {
        emitUpdate: (params: Record<string, any>) => { h.order.push('emit'); h.emitted.push(params); },
        subscribeSessionObserver: () => () => {},
    },
}));
vi.mock('../../auth', () => ({
    lmcAuth: { withResourceKey: async (_tx: unknown, _resource: unknown, work: (key: Uint8Array) => unknown) => work(h.key) },
}));
vi.mock('../clusterDispatch', () => ({
    createClusterRun: async (input: Record<string, any>) => { h.clusterRuns.push(input); return { sessionId: 'sess-new', state: 'active', machineId: 'm1', machineName: 'node', leaseEpoch: 1 }; },
}));
vi.mock('../clusterRuntime', () => ({ resolveClusterAllowedEngines: async () => ['agy', 'claude'] }));
vi.mock('../deviceRuns', () => ({
    authorizeDeviceRun: async (_tx: unknown, sessionId: string) => { h.order.push('authorize'); h.authorized.push(sessionId); },
}));
vi.mock('../messageGovernance', () => ({
    enforceEncryptedUserMessageGovernance: async (input: unknown) => { h.order.push('governance'); return h.governance(input); },
}));
vi.mock('../transaction', () => ({ accessTransaction: async (fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock('./repo', () => ({
    prismaDingtalkRepo: {
        touchChecked: vi.fn(async () => {}),
        suspendForOffboarding: vi.fn(async () => h.suspendResult),
    },
}));

import { AccessError } from '../policy';
import { decryptResourceJson } from '../resourceCrypto';
import { createDingtalkBotBackend } from './botBackend';
import { buildBotUserRecord } from './botBridge';

const record = () => buildBotUserRecord({ isGroup: false, text: '你好', routing: { engine: 'agy', model: 'gemini-4-neon', effort: 'low', fastMode: true }, localKey: 'local-1' });

describe('robot backend: governance before persistence', () => {
    beforeEach(() => {
        h.order.length = 0;
        h.stored.length = 0;
        h.emitted.length = 0;
        h.clusterRuns.length = 0;
        h.authorized.length = 0;
        h.governance.mockReset();
        h.session = { id: 'sess-1', metadata: 'encrypted-metadata', dataEncryptionKey: new Uint8Array([1, 2, 3]), active: true };
        h.run = { accountId: 'acct-1', engine: 'agy' };
        h.binding = null;
    });

    it('authorizes, runs message governance as a user message, and only then stores and announces it', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        const result = await backend.postUserMessage({ accountId: 'acct-1', sessionId: 'sess-1', record: record() });
        expect(result).toEqual({ seq: 42 });
        expect(h.order).toEqual(['authorize', 'governance', 'store', 'emit']);
        expect(h.authorized).toEqual(['sess-1']);
        const checked = h.governance.mock.calls[0][0];
        expect(checked).toMatchObject({ accountId: 'acct-1', sessionId: 'sess-1', sessionMetadata: 'encrypted-metadata', requireUserRole: true });
        expect(checked.ciphertexts).toHaveLength(1);
        // What is checked is exactly what is stored, encrypted with the session key.
        expect(decryptResourceJson(h.key, checked.ciphertexts[0])).toEqual(record());
        expect(h.stored).toEqual([{ sessionId: 'sess-1', localId: 'local-1', seq: 42, content: { t: 'encrypted', c: checked.ciphertexts[0] } }]);
        expect(JSON.stringify(h.stored)).not.toContain('你好');
        expect(h.emitted[0]).toMatchObject({ userId: 'acct-1', recipientFilter: { type: 'all-interested-in-session', sessionId: 'sess-1' } });
        expect(h.emitted[0].payload.body).toMatchObject({ t: 'new-message', sid: 'sess-1' });
    });

    it('stores and announces nothing when governance refuses the message', async () => {
        h.governance.mockRejectedValue(new AccessError(403, 'prompt_policy_blocked', '提示词触发合规红线拦截'));
        const backend = createDingtalkBotBackend({ client: () => null });
        await expect(backend.postUserMessage({ accountId: 'acct-1', sessionId: 'sess-1', record: record() })).rejects.toMatchObject({ code: 'prompt_policy_blocked' });
        expect(h.order).toEqual(['authorize', 'governance']);
        expect(h.stored).toHaveLength(0);
        expect(h.emitted).toHaveLength(0);
    });

    it('refuses a session that is missing, foreign or has no per-session key', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        h.session = null;
        await expect(backend.postUserMessage({ accountId: 'acct-1', sessionId: 'sess-1', record: record() })).rejects.toMatchObject({ code: 'session_unavailable' });
        h.session = { id: 'sess-1', metadata: 'm', dataEncryptionKey: null, active: true };
        await expect(backend.openSessionReader('acct-1', 'sess-1')).rejects.toMatchObject({ code: 'session_unavailable' });
        expect(h.order).toEqual([]);
    });

    it('continues only a live session of the same account and engine', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(true);
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'claude')).toBe(false);
        h.run = { accountId: 'acct-2', engine: 'agy' };
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(false);
        h.run = { accountId: 'acct-1', engine: 'agy' };
        h.session = { id: 'sess-1', metadata: 'm', dataEncryptionKey: new Uint8Array([1]), active: false };
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(false);
        h.session = null;
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(false);
    });

    it('starts sessions through the shared cluster dispatch as an interactive run carrying the robot context', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        const created = await backend.createSession({
            accountId: 'acct-1', role: 'member', title: '钉钉群聊 · Product Team',
            routing: { engine: 'claude', model: 'claude-sonnet-5-5', effort: 'low', fastMode: false },
            botContext: { mode: 'group', conversationId: 'cidGROUP0001' },
        });
        expect(created).toEqual({ sessionId: 'sess-new' });
        expect(h.clusterRuns).toHaveLength(1);
        expect(h.clusterRuns[0]).toMatchObject({
            actor: { userId: 'acct-1', role: 'member' },
            sessionRole: 'interactive',
            botContext: { mode: 'group', conversationId: 'cidGROUP0001' },
            request: { engine: 'claude', title: '钉钉群聊 · Product Team', modelMode: 'claude-sonnet-5-5', effortLevel: 'low' },
        });
        expect(h.clusterRuns[0].request.requestId).toMatch(/^[0-9a-f-]{36}$/);
        expect(h.clusterRuns[0].request.fastMode).toBeUndefined();
        expect(h.clusterRuns[0].request.hubSessionId).toBeUndefined();
        expect((await backend.resolveAccess('acct-1', 'member')).allowedEngines).toEqual(['agy', 'claude']);
    });

    it('reads a turn with one key unwrap and wipes the key afterwards', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        await backend.postUserMessage({ accountId: 'acct-1', sessionId: 'sess-1', record: record() });
        const ciphertext = (h.stored[0].content as { c: string }).c;
        const reader = await backend.openSessionReader('acct-1', 'sess-1');
        expect(reader.decrypt(ciphertext)).toEqual(record());
        reader.close();
        expect(() => reader.decrypt(ciphertext)).toThrow();
        expect(Array.from(h.key).every((byte) => byte === 7)).toBe(true); // the shared key itself is untouched
    });

    it('maps a binding to a sender and reports suspension only when something changed', async () => {
        const suspended: string[] = [];
        const backend = createDingtalkBotBackend({ client: () => null, onSuspended: (id) => suspended.push(id) });
        expect(await backend.findSender('dingTESTCORP01', 'staff001')).toBeNull();
        h.binding = { accountId: 'acct-1', unionId: 'union-1', offboardedAt: null, lastCheckedAt: new Date(5), account: { id: 'acct-1', role: 'member', enabled: true } };
        expect(await backend.findSender('dingTESTCORP01', 'staff001')).toEqual({ accountId: 'acct-1', role: 'member', enabled: true, approvalPending: false, unionId: 'union-1', offboardedAt: null, lastCheckedAt: new Date(5) });
        expect(await backend.memberStatus('staff001', 'union-1')).toEqual({ kind: 'unknown' }); // no credentials: never "gone"
        await expect(backend.getAppToken()).rejects.toThrow();
        await backend.suspendForOffboarding('acct-1');
        h.suspendResult = false;
        await backend.suspendForOffboarding('acct-2');
        expect(suspended).toEqual(['acct-1']);
    });
});
