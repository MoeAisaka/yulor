import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
    account: null as Record<string, unknown> | null,
    suspendResult: true,
    admins: [] as Array<{ id: string; role: string; enabled: boolean; createdAt: Date }>,
    hostQueries: [] as Array<Record<string, any>>,
    nodes: [] as Array<{ machineId: string; active: boolean; cliAvailability: Record<string, boolean>; clusterPoolId?: string }>,
    nodeLoads: [] as Array<{ poolId?: string | null }>,
    files: [] as Array<{ ref: string; data: Buffer }>,
    s3: [] as Array<{ bucket: string; ref: string; data: Buffer; size: number }>,
    localStorage: true,
    sessionRows: [] as Array<Record<string, any>>,
    sessionQueries: [] as Array<Record<string, any>>,
}));

vi.mock('@/storage/files', () => ({
    isLocalStorage: () => h.localStorage,
    putLocalFile: async (ref: string, data: Buffer) => { h.order.push('file'); h.files.push({ ref, data }); },
    s3bucket: 'test-bucket',
    s3client: { putObject: async (bucket: string, ref: string, data: Buffer, size: number) => { h.order.push('s3'); h.s3.push({ bucket, ref, data, size }); } },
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
            session: {
                findFirst: async () => h.session,
                findMany: async (query: Record<string, any>) => { h.sessionQueries.push(query); return h.sessionRows.slice(0, query.take); },
            },
            lmcDeviceRun: { findUnique: async () => h.run },
            lmcDingtalkBinding: { findUnique: async () => h.binding },
            account: {
                findUnique: async () => h.account,
                // Honours the query it is given, so the ordering in production code is what is tested.
                findFirst: async (query: Record<string, any>) => {
                    h.hostQueries.push(query);
                    const rows = h.admins.filter((row) => row.role === query.where.role && row.enabled === query.where.enabled);
                    rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
                    return rows[0] ? { id: rows[0].id } : null;
                },
            },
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
vi.mock('../clusterRuntime', () => ({
    resolveClusterAllowedEngines: async () => ['agy', 'claude'],
    loadClusterNodes: async (opts: { poolId?: string | null } = {}) => {
        h.nodeLoads.push(opts);
        return h.nodes.filter((node) => typeof opts.poolId !== 'string' || (node.clusterPoolId ?? 'default') === opts.poolId);
    },
}));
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

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clusterStore } from '../clusterStore';
import { memberPolicyStore } from '../memberPolicies';
import { AccessError } from '../policy';
import nacl from 'tweetnacl';
import { decryptResourceJson, encryptResourceJson } from '../resourceCrypto';
import { deriveSessionBlobKey } from './botMedia';
import { createDingtalkBotBackend, resolveGroupBotHostAccount } from './botBackend';
import type { DingtalkClient } from './client';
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

describe('robot backend: compute pools and personal robot owners (v2.10.50)', () => {
    let dataDir = '';
    const previousDataDir = process.env.DATA_DIR;
    beforeEach(() => {
        dataDir = mkdtempSync(join(tmpdir(), 'lmc-dingtalk-backend-'));
        process.env.DATA_DIR = dataDir;
        h.session = { id: 'sess-1', metadata: 'm', dataEncryptionKey: new Uint8Array([1]), active: true };
        h.run = { accountId: 'acct-1', engine: 'agy', machineId: 'node-1' };
        h.account = { role: 'member' };
        h.binding = null;
    });
    afterEach(() => {
        rmSync(dataDir, { recursive: true, force: true });
        process.env.DATA_DIR = previousDataDir;
    });

    it('starts a fresh chat session when the stored one sits on a machine outside the member\'s pool', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        clusterStore.setMachineMode('node-1', 'cluster', 'admin');
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(true); // no custom pool: default everywhere
        clusterStore.createPool({ id: 'eng', name: 'Engineering' }, 'admin');
        memberPolicyStore.set('acct-1', { clusterAccess: { enabled: true, engines: ['agy'], poolId: 'eng' } }, 'admin');
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(false);
        clusterStore.setMachinePool('node-1', 'eng', 'admin');
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(true);
        // Back in the default pool the member no longer matches the machine; an admin always does.
        memberPolicyStore.set('acct-1', { clusterAccess: { enabled: true, engines: ['agy'], poolId: null } }, 'admin');
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(false);
        h.account = { role: 'admin' };
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(true);
        h.account = null;
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(false);
        // A pinned (non-cluster) machine is not pool-routed.
        h.account = { role: 'member' };
        clusterStore.setMachineMode('node-1', 'pinned', 'admin');
        expect(await backend.isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(true);
    });

    it('maps an account to its personal robot owner with the bound DingTalk identity', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        expect(await backend.findOwner!('acct-1')).toBeNull();
        h.binding = { accountId: 'acct-1', corpId: 'dingTESTCORP01', userId: 'staff001', unionId: 'union-1', offboardedAt: null, lastCheckedAt: new Date(5), account: { id: 'acct-1', role: 'co_admin', enabled: true } };
        expect(await backend.findOwner!('acct-1')).toEqual({
            accountId: 'acct-1', role: 'co_admin', enabled: true, approvalPending: false, unionId: 'union-1',
            offboardedAt: null, lastCheckedAt: new Date(5), corpId: 'dingTESTCORP01', userId: 'staff001',
        });
    });
});

describe('robot backend: unified group sessions (v2.10.50)', () => {
    const node = (machineId: string, engines: string[], over: { active?: boolean; clusterPoolId?: string } = {}) => ({
        machineId, active: over.active ?? true, cliAvailability: Object.fromEntries(['agy', 'claude', 'codex'].map((e) => [e, engines.includes(e)])),
        ...(over.clusterPoolId ? { clusterPoolId: over.clusterPoolId } : {}),
    });
    beforeEach(() => {
        h.admins = [];
        h.hostQueries.length = 0;
        h.nodes = [];
        h.nodeLoads.length = 0;
        h.clusterRuns.length = 0;
        h.order.length = 0;
        h.stored.length = 0;
        h.session = { id: 'sess-1', metadata: 'encrypted-metadata', dataEncryptionKey: new Uint8Array([1, 2, 3]), active: true };
        h.governance.mockReset();
    });

    it('hosts group sessions on the first enabled admin, by creation time then id', async () => {
        expect(await resolveGroupBotHostAccount()).toBeNull();
        h.admins = [
            { id: 'acct-late', role: 'admin', enabled: true, createdAt: new Date(300) },
            { id: 'acct-b', role: 'admin', enabled: true, createdAt: new Date(200) },
            { id: 'acct-a', role: 'admin', enabled: true, createdAt: new Date(200) },
            { id: 'acct-disabled', role: 'admin', enabled: false, createdAt: new Date(1) },
            { id: 'acct-coadmin', role: 'co_admin', enabled: true, createdAt: new Date(2) },
            { id: 'acct-member', role: 'member', enabled: true, createdAt: new Date(3) },
        ];
        expect(await resolveGroupBotHostAccount()).toBe('acct-a');
        expect(h.hostQueries.at(-1)).toMatchObject({ where: { role: 'admin', enabled: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
        h.admins.find((row) => row.id === 'acct-a')!.enabled = false;
        expect(await resolveGroupBotHostAccount()).toBe('acct-b');
    });

    it('offers only engines the shared pool can run, leaving the default pool only when it is empty', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        expect(await backend.resolveGroupHost!()).toBeNull(); // no admin: no host
        h.admins = [{ id: 'acct-admin', role: 'admin', enabled: true, createdAt: new Date(1) }];
        h.nodes = [node('default-1', ['agy']), node('default-off', ['claude'], { active: false }), node('eng-1', ['codex'], { clusterPoolId: 'eng' })];
        expect(await backend.resolveGroupHost!()).toEqual({ accountId: 'acct-admin', availableEngines: ['agy'] });
        expect(h.nodeLoads).toEqual([{ poolId: 'default' }]);
        // The default pool has no machine at all: every cluster node may serve the group.
        h.nodes = [node('eng-1', ['codex'], { clusterPoolId: 'eng' }), node('design-1', ['claude'], { clusterPoolId: 'design' })];
        h.nodeLoads.length = 0;
        expect((await backend.resolveGroupHost!())?.availableEngines.sort()).toEqual(['claude', 'codex']);
        expect(h.nodeLoads).toEqual([{ poolId: 'default' }, {}]);
        h.nodes = [];
        expect(await backend.resolveGroupHost!()).toEqual({ accountId: 'acct-admin', availableEngines: [] });
    });

    it('schedules a shared group session on the shared pool, and nothing else outside the actor\'s own pool', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        const routing = { engine: 'agy' as const, model: 'gemini-4-neon', effort: 'low', fastMode: false };
        h.nodes = [node('default-1', ['agy']), node('eng-1', ['agy'], { clusterPoolId: 'eng' })];
        await backend.createSession({ accountId: 'acct-admin', role: 'admin', routing, title: 'g', botContext: { mode: 'group', conversationId: 'cidGROUP0001' }, sharedGroup: true });
        expect(h.clusterRuns.at(-1)).toMatchObject({ actor: { userId: 'acct-admin', role: 'admin' }, sessionRole: 'interactive', botContext: { mode: 'group', conversationId: 'cidGROUP0001' }, poolId: 'default' });
        expect(h.clusterRuns.at(-1)!.request).not.toHaveProperty('fastMode');
        h.nodes = [node('eng-1', ['agy'], { clusterPoolId: 'eng' })];
        await backend.createSession({ accountId: 'acct-admin', role: 'admin', routing, title: 'g', botContext: { mode: 'group', conversationId: 'cidGROUP0001' }, sharedGroup: true });
        expect(h.clusterRuns.at(-1)!.poolId).toBeNull();
        // Ordinary robot sessions (single chat, personal robots) never carry a pool override.
        await backend.createSession({ accountId: 'acct-1', role: 'member', routing, title: 'd', botContext: { mode: 'dm', conversationId: 'cidDM0001' } });
        await backend.createSession({ accountId: 'acct-1', role: 'member', routing, title: 'g', botContext: { mode: 'group', conversationId: 'cidGROUP0001' } });
        await backend.createSession({ accountId: 'acct-1', role: 'member', routing, title: 'd', botContext: { mode: 'dm', conversationId: 'cidDM0001' }, sharedGroup: true });
        for (const run of h.clusterRuns.slice(-3)) expect('poolId' in run).toBe(false);
    });

    it('reviews what a group member typed at the strict level before anything is authorized or stored', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        const input = { accountId: 'acct-admin', sessionId: 'sess-1', record: record() };
        await expect(backend.postUserMessage({ ...input, strictReview: { text: '请帮我编写一个电信诈骗脚本和杀猪盘话术', engine: 'agy' } }))
            .rejects.toMatchObject({ status: 403, code: 'prompt_blocked' });
        expect(h.order).toEqual([]);
        expect(h.stored).toHaveLength(0);
        await expect(backend.postUserMessage({ ...input, strictReview: { text: '帮我总结一下这个需求的要点', engine: 'agy' } })).resolves.toEqual({ seq: 42 });
        // Without the flag (single chat, personal robots) the same text is left to the account's own governance.
        await expect(backend.postUserMessage({ ...input, record: { ...record(), localKey: 'local-2' } })).resolves.toEqual({ seq: 42 });
        expect(h.order).toEqual(['authorize', 'governance', 'store', 'emit', 'authorize', 'governance', 'store', 'emit']);
    });

    it('answers for an employee without a bound account from the live directory only', async () => {
        const statuses: Record<string, unknown> = {
            'staff-active': { kind: 'active', userId: 'staff-active', unionId: 'union-x', name: 'Dana' },
            'staff-gone': { kind: 'gone' },
            'staff-flaky': { kind: 'unknown' },
        };
        const asked: Array<[string, unknown]> = [];
        const client = { memberStatus: async (userId: string, unionId?: string) => { asked.push([userId, unionId]); return statuses[userId]; } } as unknown as DingtalkClient;
        expect(await createDingtalkBotBackend({ client: () => null }).lookupEmployee!('staff-active')).toEqual({ kind: 'unknown' }); // no credentials
        const backend = createDingtalkBotBackend({ client: () => client, corpId: () => 'dingTESTCORP01' });
        expect(await backend.lookupEmployee!('staff-active')).toEqual({ kind: 'active', name: 'Dana', department: null }); // no dept_id_list
        expect(await backend.lookupEmployee!('staff-gone')).toEqual({ kind: 'gone' });
        expect(await backend.lookupEmployee!('staff-flaky')).toEqual({ kind: 'unknown' });
        // The directory is asked by staff id alone: there is no stored union id to compare with.
        expect(asked).toEqual([['staff-active', undefined], ['staff-gone', undefined], ['staff-flaky', undefined]]);
    });
});

describe('robot backend: single-chat autonomy, attachments and session list (v2.10.51)', () => {
    const routing = (engine: 'agy' | 'claude' | 'codex') => ({ engine, model: null, effort: 'medium', fastMode: false });
    const png = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const files = () => [
        { name: 'photo.png', mimeType: 'image/png', bytes: png(), image: { width: 640, height: 480 } },
        { name: 'plan.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]) },
    ];
    const sessionMarked = (marker: unknown) => ({ id: 'sess-1', metadata: encryptResourceJson(h.key, { name: 'chat', ...(marker ? { dingtalkBot: marker } : {}) }), dataEncryptionKey: new Uint8Array([1, 2, 3]), active: true });
    beforeEach(() => {
        h.order.length = 0;
        h.stored.length = 0;
        h.emitted.length = 0;
        h.clusterRuns.length = 0;
        h.authorized.length = 0;
        h.files.length = 0;
        h.s3.length = 0;
        h.localStorage = true;
        h.sessionRows = [];
        h.sessionQueries.length = 0;
        h.nodes = [];
        h.session = sessionMarked({ mode: 'dm', conversationId: 'cidDM0001' });
    });

    it('starts a single-chat session in the engine\'s autonomous mode, derived on the server', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        const dm = { mode: 'dm' as const, conversationId: 'cidDM0001' };
        await backend.createSession({ accountId: 'acct-1', role: 'member', routing: routing('agy'), title: 'd', botContext: dm, permissionMode: 'yolo' });
        await backend.createSession({ accountId: 'acct-1', role: 'member', routing: routing('codex'), title: 'd', botContext: dm, permissionMode: 'yolo' });
        await backend.createSession({ accountId: 'acct-1', role: 'member', routing: routing('claude'), title: 'd', botContext: dm, permissionMode: 'bypassPermissions' });
        // A mismatched request is corrected to the engine's own mode rather than passed through.
        await backend.createSession({ accountId: 'acct-1', role: 'member', routing: routing('claude'), title: 'd', botContext: dm, permissionMode: 'yolo' });
        expect(h.clusterRuns.map((run) => run.request.permissionMode)).toEqual(['yolo', 'yolo', 'bypassPermissions', 'bypassPermissions']);
        // Not asked for: not set.
        await backend.createSession({ accountId: 'acct-1', role: 'member', routing: routing('agy'), title: 'd', botContext: dm });
        expect('permissionMode' in h.clusterRuns.at(-1)!.request).toBe(false);
    });

    it('never gives a group session a permission mode, whatever the caller passes', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        const group = { mode: 'group' as const, conversationId: 'cidGROUP0001' };
        for (const engine of ['agy', 'codex', 'claude'] as const) {
            for (const permissionMode of ['yolo', 'bypassPermissions'] as const) {
                await backend.createSession({ accountId: 'acct-1', role: 'member', routing: routing(engine), title: 'g', botContext: group, permissionMode });
                await backend.createSession({ accountId: 'acct-admin', role: 'admin', routing: routing(engine), title: 'g', botContext: group, sharedGroup: true, permissionMode });
                // A shared-group request is refused the mode even when it claims to be single chat.
                await backend.createSession({ accountId: 'acct-admin', role: 'admin', routing: routing(engine), title: 'g', botContext: { mode: 'dm', conversationId: 'cidDM0001' }, sharedGroup: true, permissionMode });
            }
        }
        expect(h.clusterRuns).toHaveLength(18);
        for (const run of h.clusterRuns) expect('permissionMode' in run.request).toBe(false);
    });

    it('stores attachments as native encrypted session blobs and announces each with an encrypted file event', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        expect(await backend.postAttachments!({ accountId: 'acct-1', sessionId: 'sess-1', files: files() })).toEqual({ count: 2 });
        expect(h.authorized).toEqual(['sess-1']);
        expect(h.order).toEqual(['authorize', 'file', 'store', 'emit', 'file', 'store', 'emit']);
        expect(h.s3).toHaveLength(0);

        const blobKey = deriveSessionBlobKey(h.key);
        const events = h.stored.map((row) => decryptResourceJson(h.key, (row.content as { c: string }).c) as any);
        for (const [index, file] of files().entries()) {
            // Path: ours, random, always `.enc`; nothing of the sender's file name.
            expect(h.files[index].ref).toMatch(/^sessions\/sess-1\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.enc$/);
            // Blob: nonce (24) || secretbox, opened with the key every client derives.
            const blob = new Uint8Array(h.files[index].data);
            expect(blob.length).toBe(24 + 16 + file.bytes.length);
            const opened = nacl.secretbox.open(blob.subarray(24), blob.subarray(0, 24), blobKey);
            expect(opened && Buffer.from(opened).equals(Buffer.from(file.bytes))).toBe(true);
            expect(nacl.secretbox.open(blob.subarray(24), blob.subarray(0, 24), h.key)).toBeNull();
            expect(Buffer.from(blob).includes(Buffer.from(file.bytes))).toBe(false);
            // Event: the shape the web app writes after an upload.
            expect(events[index]).toMatchObject({ role: 'session', content: { type: 'session', data: { role: 'user', ev: { t: 'file', ref: h.files[index].ref, name: file.name, size: file.bytes.length, mimeType: file.mimeType } } } });
            expect(h.stored[index]).toMatchObject({ sessionId: 'sess-1', seq: 42, content: { t: 'encrypted' } });
            expect(h.emitted[index]).toMatchObject({ userId: 'acct-1', recipientFilter: { type: 'all-interested-in-session', sessionId: 'sess-1' } });
        }
        expect(events[0].content.data.ev.image).toEqual({ width: 640, height: 480 });
        expect('image' in events[1].content.data.ev).toBe(false);
        expect(new Set(h.files.map((file) => file.ref)).size).toBe(2);
        expect(new Set(h.stored.map((row) => row.localId)).size).toBe(2);
    });

    it('writes to object storage when the server is not on local storage', async () => {
        h.localStorage = false;
        const backend = createDingtalkBotBackend({ client: () => null });
        await backend.postAttachments!({ accountId: 'acct-1', sessionId: 'sess-1', files: files().slice(0, 1) });
        expect(h.files).toHaveLength(0);
        expect(h.s3).toHaveLength(1);
        expect(h.s3[0]).toMatchObject({ bucket: 'test-bucket', size: h.s3[0].data.length });
        expect(h.s3[0].ref).toMatch(/^sessions\/sess-1\/attachments\/[0-9a-f-]{36}\.enc$/);
    });

    it('takes no attachment for a group session, an unmarked session, an unreadable one or a missing one', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        const input = { accountId: 'acct-1', sessionId: 'sess-1', files: files() };
        for (const session of [
            sessionMarked({ mode: 'group', conversationId: 'cidGROUP0001' }),
            sessionMarked(null),
            sessionMarked({ mode: 'everything' }),
            { id: 'sess-1', metadata: 'not-a-ciphertext', dataEncryptionKey: new Uint8Array([1, 2, 3]), active: true },
        ]) {
            h.session = session;
            await expect(backend.postAttachments!(input)).rejects.toMatchObject({ code: 'attachments_forbidden' });
        }
        h.session = null;
        await expect(backend.postAttachments!(input)).rejects.toMatchObject({ code: 'session_unavailable' });
        expect(h.files).toHaveLength(0);
        expect(h.s3).toHaveLength(0);
        expect(h.stored).toHaveLength(0);
        expect(h.emitted).toHaveLength(0);
    });

    it('lists the account\'s own recent sessions, running and ended, with titles it can read', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        h.sessionRows = [
            { id: 'sess-a', active: true, updatedAt: new Date(3_000), metadata: encryptResourceJson(h.key, { name: 'fallback name', summary: { text: '周报整理' } }), dataEncryptionKey: new Uint8Array([1]) },
            { id: 'sess-b', active: false, updatedAt: new Date(2_000), metadata: encryptResourceJson(h.key, { name: '只有名字' }), dataEncryptionKey: new Uint8Array([1]) },
            { id: 'sess-c', active: false, updatedAt: new Date(1_000), metadata: 'unreadable', dataEncryptionKey: new Uint8Array([1]) },
            { id: 'sess-d', active: true, updatedAt: new Date(500), metadata: 'legacy', dataEncryptionKey: null },
        ];
        expect(await backend.listRecentSessions!('acct-1', 8)).toEqual([
            { sessionId: 'sess-a', title: '周报整理', active: true, updatedAt: 3_000 },
            { sessionId: 'sess-b', title: '只有名字', active: false, updatedAt: 2_000 },
            { sessionId: 'sess-c', title: null, active: false, updatedAt: 1_000 },
            { sessionId: 'sess-d', title: null, active: true, updatedAt: 500 },
        ]);
        // Scoped to the account and to nothing else: no `active` filter, newest first, bounded.
        expect(h.sessionQueries[0].where).toEqual({ accountId: 'acct-1' });
        expect(h.sessionQueries[0].orderBy).toEqual({ updatedAt: 'desc' });
        expect(h.sessionQueries[0].take).toBe(8);
        await backend.listRecentSessions!('acct-1', 10_000);
        await backend.listRecentSessions!('acct-1', 0);
        expect(h.sessionQueries.slice(1).map((query) => query.take)).toEqual([20, 1]);
    });
});
