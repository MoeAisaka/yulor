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
    nodes: [] as Array<{ machineId: string; active: boolean; cliAvailability: Record<string, boolean>; clusterPoolId?: string; modelCatalogs?: Record<string, unknown> }>,
    nodeLoads: [] as Array<{ poolId?: string | null }>,
    files: [] as Array<{ ref: string; data: Buffer }>,
    s3: [] as Array<{ bucket: string; ref: string; data: Buffer; size: number }>,
    localStorage: true,
    sessionRows: [] as Array<Record<string, any>>,
    sessionQueries: [] as Array<Record<string, any>>,
    runRows: [] as Array<{ sessionId: string; accountId: string; engine: string }>,
    thinking: new Set<string>(),
    /** Set to refuse the live machine / engine check. */
    authorizeError: null as Error | null,
    resumes: [] as Array<{ actorId: string; sessionId: string; keepHost?: boolean }>,
    machine: null as Record<string, unknown> | null,
    resumeError: null as Error | null,
    /** Outcome of each "is a runner connected" probe, in order; the last one repeats. */
    emitAbort: vi.fn(),
    runner: ['online'] as Array<'online' | 'offline' | 'legacy'>,
    sleeps: [] as number[],
}));

vi.mock('@/storage/files', () => ({
    isLocalStorage: () => h.localStorage,
    putLocalFile: async (ref: string, data: Buffer) => { h.order.push('file'); h.files.push({ ref, data }); },
    s3bucket: 'test-bucket',
    s3client: { putObject: async (bucket: string, ref: string, data: Buffer, size: number) => { h.order.push('s3'); h.s3.push({ bucket, ref, data, size }); } },
}));

vi.mock('@/storage/db', () => {
    const tx = {
        session: { findFirst: async ({ where }: { where: Record<string, string> }) =>
            h.session && h.session.id === where.id && h.session.tag === where.tag && h.session.accountId === where.accountId ? h.session : null },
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
                findMany: async (query: Record<string, any>) => { h.sessionQueries.push(query); const skip = query.skip ?? 0; return h.sessionRows.slice(skip, skip + query.take); },
            },
            lmcDeviceRun: {
                findUnique: async () => h.run,
                findMany: async (query: Record<string, any>) => h.runRows.filter((row) => query.where.sessionId.in.includes(row.sessionId)),
            },
            machine: { findUnique: async () => h.machine },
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
    authorizeDeviceRun: async (_tx: unknown, sessionId: string) => { h.order.push('authorize'); h.authorized.push(sessionId); if (h.authorizeError) throw h.authorizeError; },
    resumeSessionForActor: async (input: { actorId: string; sessionId: string; keepHost?: boolean }) => {
        h.order.push('resume');
        h.resumes.push(input);
        if (h.resumeError) throw h.resumeError;
        return { type: 'success', sessionId: input.sessionId };
    },
}));
vi.mock('../execution', async () => {
    const { AccessError } = await import('../policy');
    return {
        sharedActionTarget: async () => ({ timeout: () => ({ emitWithAck: h.emitAbort }) }),
        requireCollaborationAgent: async () => {
            const state = h.runner.length > 1 ? h.runner.shift() : h.runner[0];
            if (state === 'offline') throw new AccessError(409, 'session_offline', 'offline');
            if (state === 'legacy') throw new AccessError(409, 'agent_upgrade_required', 'legacy');
        },
    };
});
vi.mock('../userTelemetry', () => ({ isSessionCurrentlyThinking: (sessionId: string) => h.thinking.has(sessionId) }));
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
import { specialistStore } from '../../specialists/store';
import { SpecialistCreateInputSchema } from '../../specialists/types';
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

    it('rejects a retagged or cross-account specialist session at the final write boundary', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        const input = { sessionId: 'sess-1', accountId: 'acct-1', specialistRunId: 'sr_abcdef123456', record: record() };
        Object.assign(h.session!, { tag: 'specialist:' + input.specialistRunId, accountId: input.accountId });
        await expect(backend.postUserMessage({ ...input, accountId: 'other' })).rejects.toMatchObject({ code: 'specialist_session_changed' });
        h.governance.mockImplementationOnce(() => { h.session!.tag = 'specialist:next'; });
        await expect(backend.postUserMessage(input)).rejects.toMatchObject({ code: 'specialist_session_changed' });
        expect(h.stored).toEqual([]);
        expect(h.emitted).toEqual([]);
        h.session!.tag = 'specialist:' + input.specialistRunId;
        await expect(backend.postUserMessage(input)).resolves.toMatchObject({ seq: 42 });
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

    it('requires a matching group scope and encrypted object storage, never local writes', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        const bytes = Buffer.from('%PDF-test');
        const input = { accountId: 'acct-1', sessionId: 'sess-1',
            companyGroup: { conversationId: 'cidGROUP0001', text: '分析附件', engine: 'agy' as const },
            files: [{ bytes, name: 'report.pdf', mimeType: 'application/pdf' }] };
        const post = () => backend.postAttachments!(input);
        await expect(post()).rejects.toMatchObject({ status: 403 });
        h.session = sessionMarked({ mode: 'group', conversationId: 'cidOTHER0001' });
        await expect(post()).rejects.toMatchObject({ status: 403 });
        h.session = sessionMarked({ mode: 'group', conversationId: 'cidGROUP0001' });
        await expect(post()).rejects.toMatchObject({ code: 'group_storage_unavailable' });
        h.localStorage = false;
        await expect(backend.postAttachments!({ ...input, files: [{ ...input.files[0], bytes: Buffer.from('MZ') }] })).rejects.toMatchObject({ status: 403 });
        expect(h.s3).toHaveLength(0);
        await expect(post()).resolves.toEqual({ count: 1 });
        expect(h.s3).toHaveLength(1);
        expect(h.s3[0].data.includes(bytes)).toBe(false);
        expect(h.files).toHaveLength(0);
    });

    it('takes attachments in an ordinary personal session, and in no group, oddly marked, unreadable or missing one', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        const input = { accountId: 'acct-1', sessionId: 'sess-1', files: files() };
        for (const session of [
            sessionMarked({ mode: 'group', conversationId: 'cidGROUP0001' }),
            sessionMarked({ mode: 'everything' }),
            sessionMarked('dm'),
            { id: 'sess-1', metadata: encryptResourceJson(h.key, ['not', 'an', 'object']), dataEncryptionKey: new Uint8Array([1, 2, 3]), active: true },
            { id: 'sess-1', metadata: 'not-a-ciphertext', dataEncryptionKey: new Uint8Array([1, 2, 3]), active: true },
        ]) {
            h.session = session;
            await expect(backend.postAttachments!(input)).rejects.toMatchObject({ status: 403, code: 'attachments_forbidden' });
        }
        h.session = null;
        await expect(backend.postAttachments!(input)).rejects.toMatchObject({ code: 'session_unavailable' });
        expect(h.files).toHaveLength(0);
        expect(h.s3).toHaveLength(0);
        expect(h.stored).toHaveLength(0);
        expect(h.emitted).toHaveLength(0);

        // A session the member opened in the web app carries no robot marker at all.
        h.session = sessionMarked(null);
        await expect(backend.postAttachments!(input)).resolves.toEqual({ count: 2 });
        expect(h.files).toHaveLength(2);
    });

    const meta = (value: Record<string, unknown>) => encryptResourceJson(h.key, value);
    const row = (id: string, metadata: string, over: Record<string, unknown> = {}) => ({ id, active: false, updatedAt: new Date(1_000), metadata, dataEncryptionKey: new Uint8Array([1]), ...over });

    it('lists only sessions the member can continue, with their engine and a title', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        h.account = { role: 'member', enabled: true };
        h.sessionRows = [
            row('sess-custom', meta({ flavor: 'claude', customName: '我起的名字', summary: { text: '周报整理' } }), { active: true, updatedAt: new Date(9_000) }),
            row('sess-group', meta({ flavor: 'agy', dingtalkBot: { mode: 'group' } })),
            row('sess-odd', meta({ flavor: 'agy', dingtalkBot: { mode: 'everything' } })),
            row('sess-worker', meta({ flavor: 'agy', orchestration: { role: 'worker' } })),
            row('sess-side', meta({ flavor: 'agy', isSideChat: true, parentSessionId: 'sess-custom' })),
            row('sess-unreadable', 'unreadable'),
            row('sess-legacy', 'legacy', { dataEncryptionKey: null }),
            row('sess-no-engine', meta({ name: 'x' })),
            row('sess-other-engine', meta({ flavor: 'somethingelse' })),
            row('sess-foreign-run', meta({ flavor: 'agy' })),
            // The run row wins over what the runner wrote.
            row('sess-dm', meta({ flavor: 'claude', name: '只有名字', dingtalkBot: { mode: 'dm' } }), { updatedAt: new Date(2_000) }),
            row('sess-hub', meta({ flavor: 'agy', orchestration: { role: 'hub' } })),
        ];
        h.runRows = [{ sessionId: 'sess-dm', accountId: 'acct-1', engine: 'codex' }, { sessionId: 'sess-foreign-run', accountId: 'acct-2', engine: 'agy' }];
        expect(await backend.listRecentSessions!('acct-1', 8)).toEqual([
            { sessionId: 'sess-custom', title: '我起的名字', active: true, engine: 'claude', updatedAt: 9_000 },
            { sessionId: 'sess-dm', title: '只有名字', active: false, engine: 'codex', updatedAt: 2_000 },
            { sessionId: 'sess-hub', title: null, active: false, engine: 'agy', updatedAt: 1_000 },
        ]);
        expect(h.sessionQueries[0].where).toEqual({ accountId: 'acct-1' });
        expect(h.sessionQueries[0].orderBy[0]).toEqual({ updatedAt: 'desc' });

        expect((await backend.listRecentSessions!('acct-1', 1)).map((entry) => entry.sessionId)).toEqual(['sess-custom']);
        h.account = { role: 'member', enabled: false };
        expect(await backend.listRecentSessions!('acct-1', 8)).toEqual([]);
    });

    it('reads past a long run of workers to fill the list, up to a fixed bound', async () => {
        const backend = createDingtalkBotBackend({ client: () => null });
        h.account = { role: 'admin', enabled: true };
        const worker = meta({ flavor: 'agy', orchestration: { role: 'worker' } });
        h.sessionRows = [...Array.from({ length: 90 }, (_, i) => row(`worker-${i}`, worker)), row('mine', meta({ flavor: 'agy' }))];
        expect((await backend.listRecentSessions!('acct-1', 8)).map((entry) => entry.sessionId)).toEqual(['mine']);
        h.sessionQueries.length = 0;
        h.sessionRows = [...Array.from({ length: 400 }, (_, i) => row(`worker-${i}`, worker)), row('mine', meta({ flavor: 'agy' }))];
        expect(await backend.listRecentSessions!('acct-1', 8)).toEqual([]);
        expect(h.sessionQueries).toHaveLength(5);
    });
});

describe('robot backend: continuing a native session (v2.10.53)', () => {
    const native = (meta: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
        id: 'sess-1', active: true, metadata: encryptResourceJson(h.key, { flavor: 'claude', machineId: 'mac-1', ...meta }), dataEncryptionKey: new Uint8Array([1]), ...over,
    });
    const input = { accountId: 'acct-1', sessionId: 'sess-1' };
    const backend = () => createDingtalkBotBackend({ client: () => null, sleep: async (ms) => { h.sleeps.push(ms); } });
    let dataDir = '';
    const previousDataDir = process.env.DATA_DIR;
    beforeEach(() => {
        dataDir = mkdtempSync(join(tmpdir(), 'lmc-dingtalk-attach-'));
        process.env.DATA_DIR = dataDir;
        h.order.length = 0;
        h.resumes.length = 0;
        h.sleeps.length = 0;
        h.thinking.clear();
        h.authorizeError = null;
        h.resumeError = null;
        h.runner = ['online'];
        h.session = native();
        h.run = null;
        h.account = { role: 'member', enabled: true };
        h.nodes = [];
        h.nodeLoads.length = 0;
        h.machine = null;
    });
    afterEach(() => {
        rmSync(dataDir, { recursive: true, force: true });
        if (previousDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = previousDataDir;
        h.authorizeError = null;
    });

    it('takes over a live session without resuming it, reading the engine from the run or the runner', async () => {
        expect(await backend().attachOrResumeSession!(input)).toMatchObject({ sessionId: 'sess-1', engine: 'claude' });
        h.run = { accountId: 'acct-1', engine: 'codex', machineId: 'node-1' };
        expect(await backend().attachOrResumeSession!(input)).toMatchObject({ sessionId: 'sess-1', engine: 'codex' });
        h.runner = ['legacy'];
        await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({ code: 'agent_upgrade_required' });
        expect(h.resumes).toEqual([]);
        expect(h.order).toEqual(['authorize', 'authorize', 'authorize']);
    });

    it('refuses what is missing, foreign, a group, a worker, a side chat or unreadable, before touching anything', async () => {
        for (const active of [true, false]) {
            h.session = null;
            h.run = null;
            await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({ code: 'not_found' });
            h.session = native({}, { active });
            h.run = { accountId: 'acct-2', engine: 'claude', machineId: 'node-1' };
            await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({ code: 'not_found' });
            h.run = null;
            for (const session of [
                native({ dingtalkBot: { mode: 'group' } }, { active }),
                native({ dingtalkBot: { mode: 'unknown' } }, { active }),
                native({ orchestration: { role: 'worker' } }, { active }),
                native({ specialist: { specialistId: 'sp_audit001', runId: 'sr_run0000001' } }, { active }),
                native({ isSideChat: true }, { active }),
                native({}, { active, metadata: 'unreadable' }),
                native({}, { active, dataEncryptionKey: null }),
            ]) {
                h.session = session;
                await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({ status: 403, code: 'session_not_attachable' });
            }
        }
        expect(h.order).toEqual([]);
    });

    it('excludes digital specialist sessions from listRecentSessions, attachOrResumeSession, and isSessionUsable (both metadata and store-bound)', async () => {
        specialistStore.resetCacheForTests();
        const { specialist } = specialistStore.createSpecialist(SpecialistCreateInputSchema.parse({
            name: '巡检专员',
            role: '每日巡检',
            duty: '自动巡检关键指标',
            description: '自动巡检关键指标',
            ownerAccountId: 'acct-1',
            execution: {
                machineId: 'machine-1',
                directory: '/tmp/specialist-work',
                agent: 'claude',
                permissionMode: 'read-only',
            },
        }), 'acct-1');
        const createdRun = specialistStore.createRun({
            specialistId: specialist.id,
            triggerKind: 'manual',
            triggeredByAccountId: 'acct-1',
            triggeredByName: '管理员',
            inputTitle: '巡检任务',
            inputPrompt: '执行巡检',
        });
        specialistStore.markRunDispatched(createdRun.run.id, 'sess-spec-store');

        const metaOf = (value: Record<string, unknown>) => encryptResourceJson(h.key, value);
        h.account = { role: 'admin', enabled: true };
        h.sessionRows = [
            { id: 'sess-spec-meta', active: true, updatedAt: new Date(9_000), metadata: metaOf({ flavor: 'claude', customName: '专员元数据', specialist: { specialistId: specialist.id, runId: 'sr_oldrun0001' } }), dataEncryptionKey: new Uint8Array([1]) },
            { id: 'sess-spec-store', active: true, updatedAt: new Date(8_000), metadata: metaOf({ flavor: 'claude', customName: '专员刚创建' }), dataEncryptionKey: new Uint8Array([1]) },
            { id: 'sess-normal', active: true, updatedAt: new Date(7_000), metadata: metaOf({ flavor: 'claude', customName: '正常对话' }), dataEncryptionKey: new Uint8Array([1]) },
        ];
        h.runRows = [];
        expect((await backend().listRecentSessions!('acct-1', 8)).map((entry) => entry.sessionId)).toEqual(['sess-normal']);

        // Direct store-bound session refused even before runner posts metadata.specialist.
        h.session = native({}, { id: 'sess-spec-store', active: true });
        await expect(backend().attachOrResumeSession!({ accountId: 'acct-1', sessionId: 'sess-spec-store' }))
            .rejects.toMatchObject({ status: 403, code: 'session_not_attachable' });
        expect(await backend().isSessionUsable('acct-1', 'sess-spec-store', 'claude')).toBe(false);

        // Metadata-marked specialist session also refused by isSessionUsable in BOTH direct and cluster-run branches,
        // while a live cluster-backed group session remains usable.
        h.session = native({ specialist: { specialistId: specialist.id, runId: 'sr_oldrun0001' } }, { active: true });
        h.run = null;
        expect(await backend().isSessionUsable('acct-1', 'sess-1', 'claude')).toBe(false);
        h.run = { accountId: 'acct-1', engine: 'claude', machineId: 'node-1' };
        expect(await backend().isSessionUsable('acct-1', 'sess-1', 'claude')).toBe(false);
        h.session = native({ dingtalkBot: { mode: 'group', conversationId: 'cidGROUP0001' } }, { active: true });
        expect(await backend().isSessionUsable('acct-1', 'sess-1', 'claude')).toBe(true);
        specialistStore.resetCacheForTests();
    });

    it('checks the engine against the live policy and the live machine permission', async () => {
        memberPolicyStore.set('acct-1', { modelPolicy: { workerOnlyEngines: ['claude'] } }, 'admin');
        await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({ status: 403, code: 'engine_forbidden' });
        h.session = native({}, { active: false });
        await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({ code: 'engine_forbidden' });
        expect(h.order).toEqual([]);
        h.session = native({ flavor: 'codex' });
        h.run = { accountId: 'acct-1', engine: 'codex', machineId: 'node-1' };
        h.authorizeError = new AccessError(403, 'engine_forbidden', 'revoked');
        await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({ code: 'engine_forbidden' });
        expect(h.resumes).toEqual([]);
    });

    it.each(['direct', 'shared'])('probes a marked-active %s runner and fails closed on legacy agents', async mode => {
        if (mode === 'shared') h.run = { accountId: 'acct-1', engine: 'claude', machineId: 'node-1' };
        const offline = vi.fn();
        h.runner = ['offline', 'online', 'legacy'];
        const check = () => backend().isSessionUsable('acct-1', 'sess-1', 'claude', offline);
        expect(await check()).toBe(false);
        expect(await check()).toBe(true);
        await expect(check()).rejects.toMatchObject({ code: 'agent_upgrade_required' });
        expect(offline.mock.calls).toEqual([[false], [true]]);
    });

    it('waits for cold starts without a second resume and rejects a mismatched chat context', async () => {
        h.runner = ['offline', 'online'];
        expect(await backend().isRunnerOnline!('acct-1', 'sess-1', true)).toBe(true);
        expect(h.sleeps).toEqual([500]);
        expect(h.resumes).toEqual([]);
        h.session = native({ dingtalkBot: { mode: 'group', conversationId: 'cidGROUP0001' } });
        h.run = { accountId: 'acct-1', engine: 'claude', machineId: 'node-1' };
        const usable = (conversationId: string) => backend().isSessionUsable('acct-1', 'sess-1', 'claude', undefined, { mode: 'group', conversationId });
        expect(await usable('cidGROUP0001')).toBe(true);
        expect(await usable('cidGROUP0002')).toBe(false);
        expect(await backend().isSessionUsable('acct-1', 'sess-1', 'claude', undefined, { mode: 'dm' })).toBe(false);
    });

    it('sends a scoped encrypted abort only while still current and authorized', async () => {
        h.emitAbort.mockClear();
        const stop = (current: boolean) => backend().abortTurn!('acct-1', 'sess-1', () => current);
        await stop(false);
        expect(h.emitAbort).not.toHaveBeenCalled();
        await stop(true);
        expect(h.emitAbort).toHaveBeenCalledTimes(1);
        const [name, payload] = h.emitAbort.mock.calls[0];
        expect(name).toBe('rpc-request');
        expect(payload.method).toBe('sess-1:abort');
        expect(decryptResourceJson(h.key, payload.params)).toMatchObject({ reason: expect.stringContaining('停止') });
        h.authorizeError = new AccessError(403, 'device_forbidden', 'revoked');
        await expect(stop(true)).rejects.toMatchObject({ status: 403 });
        expect(h.emitAbort).toHaveBeenCalledTimes(1);
    });

    it('never joins a running turn', async () => {
        h.thinking.add('sess-1');
        await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({ status: 409, code: 'session_busy' });
        expect(h.order).toEqual(['authorize']);
        expect(await backend().isSessionBusy!('sess-1')).toBe(true);
        expect(await backend().isSessionBusy!('sess-2')).toBe(false);
    });

    it('wakes an ended session through the shared resume path and waits for its runner', async () => {
        h.session = native({}, { active: false });
        h.runner = ['offline', 'offline', 'online'];
        // Directly owned: the runner skips the history it finds first, so the wait is a little longer.
        expect(await backend().attachOrResumeSession!(input)).toMatchObject({ sessionId: 'sess-1', engine: 'claude' });
        expect(h.resumes).toEqual([{ actorId: 'acct-1', sessionId: 'sess-1' }]);
        expect(h.sleeps).toEqual([500, 500, 1_500]);

        h.sleeps.length = 0;
        h.run = { accountId: 'acct-1', engine: 'agy', machineId: 'node-1' };
        expect(await backend().attachOrResumeSession!(input)).toMatchObject({ sessionId: 'sess-1', engine: 'agy' });
        expect(h.sleeps).toEqual([]);
    });

    it.each([
        ['Failed to read session abc; retry, or load it with session/load', 'session_invalid'],
        ['device error containing private diagnostic', 'session_retry'],
    ])('translates a device resume failure before it reaches DingTalk: %s', async (raw, code) => {
        h.session = native({}, { active: false });
        h.runner = ['offline'];
        h.resumeError = new AccessError(409, 'resume_failed', raw);
        await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({
            code, status: 409, message: expect.stringContaining('重新发送'),
        });
    });

    it('wakes a session still marked active whose runner is gone, and reports a start that does not finish', async () => {
        h.runner = ['offline', 'online'];
        expect(await backend().attachOrResumeSession!(input)).toMatchObject({ sessionId: 'sess-1', engine: 'claude' });
        expect(h.resumes).toHaveLength(1);

        h.session = native({}, { active: false });
        h.runner = ['offline'];
        await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({ status: 409, code: 'session_starting' });
        h.resumeError = new AccessError(409, 'agent_upgrade_required', '设备未连接');
        await expect(backend().attachOrResumeSession!(input)).rejects.toMatchObject({ code: 'agent_upgrade_required' });
    });

    it('keeps using a directly owned session while it lives, and lets go of a revoked one', async () => {
        expect(await backend().isSessionUsable('acct-1', 'sess-1', 'claude')).toBe(true);
        expect(await backend().isSessionUsable('acct-1', 'sess-1', 'agy')).toBe(false);
        h.session = native({ dingtalkBot: { mode: 'group' } });
        expect(await backend().isSessionUsable('acct-1', 'sess-1', 'claude')).toBe(false);
        h.session = native();
        h.run = { accountId: 'acct-1', engine: 'claude', machineId: 'node-1' };
        h.authorizeError = new AccessError(403, 'device_forbidden', 'revoked');
        expect(await backend().isSessionUsable('acct-1', 'sess-1', 'claude')).toBe(false);
        // Draining is temporary: the chat stays where it is and the message itself is told to wait.
        h.authorizeError = new AccessError(409, 'session_draining', 'draining');
        expect(await backend().isSessionUsable('acct-1', 'sess-1', 'claude')).toBe(true);
    });

    it('reports the model and effort a picked session came with', async () => {
        h.session = native({ modelMode: 'claude-opus-5-5', currentModelCode: 'other', effortLevel: 'high' });
        expect((await backend().attachOrResumeSession!(input)).native).toEqual({ model: 'claude-opus-5-5', effort: 'high' });
        h.session = native({ currentModelCode: 'claude-haiku-5-5' });
        expect((await backend().attachOrResumeSession!(input)).native).toEqual({ model: 'claude-haiku-5-5', effort: null });
    });

    describe('group sessions', () => {
        const group = { accountId: 'acct-1', sessionId: 'sess-1', conversationId: 'cidGROUP0001' };
        const ended = (marker: unknown, over: Record<string, unknown> = {}) => native({ dingtalkBot: marker }, { active: false, ...over });
        beforeEach(() => {
            h.account = { role: 'admin', enabled: true };
            h.run = { accountId: 'acct-1', engine: 'claude', machineId: 'node-1' };
            h.session = ended({ mode: 'group', conversationId: 'cidGROUP0001' });
        });

        it('wakes exactly this group\'s ended session and waits for its runner', async () => {
            h.runner = ['offline', 'online'];
            expect(await backend().resumeGroupSession!(group)).toBe(true);
            expect(h.resumes).toEqual([{ actorId: 'acct-1', sessionId: 'sess-1' }]);
            h.resumes.length = 0;
            for (const session of [
                null,
                native({ dingtalkBot: { mode: 'group', conversationId: 'cidGROUP0002' } }),
                ended({ mode: 'group', conversationId: 'cidGROUP0002' }),
                ended({ mode: 'dm', conversationId: 'cidGROUP0001' }),
                ended(null),
                ended({ mode: 'group', conversationId: 'cidGROUP0001' }, { metadata: 'unreadable' }),
            ]) {
                h.session = session;
                expect(await backend().resumeGroupSession!(group)).toBe(false);
            }
            h.session = ended({ mode: 'group', conversationId: 'cidGROUP0001' });
            h.run = { accountId: 'acct-2', engine: 'claude', machineId: 'node-1' };
            expect(await backend().resumeGroupSession!(group)).toBe(false);
            expect(h.resumes).toEqual([]);
        });

        it('does not resume a group into another engine even if the runner is online', async () => {
            h.session = native({ dingtalkBot: { mode: 'group', conversationId: group.conversationId } });
            h.runner = ['online'];
            expect(await backend().resumeGroupSession!({ ...group, engine: 'codex' })).toBe(false);
            expect(await backend().resumeGroupSession!({ ...group, engine: 'claude' })).toBe(true);
            expect(h.resumes).toHaveLength(0);
        });

        it('recovers an active group with a disconnected runner once and checks scope before waking', async () => {
            h.session = native({ dingtalkBot: { mode: 'group', conversationId: group.conversationId } });
            h.runner = ['offline', 'online'];
            expect(await backend().resumeGroupSession!(group)).toBe(true);
            expect(await backend().resumeGroupSession!(group)).toBe(true);
            expect(h.resumes).toEqual([{ actorId: 'acct-1', sessionId: 'sess-1' }]);
            h.runner = ['offline'];
            h.authorizeError = new AccessError(403, 'device_forbidden', 'revoked');
            expect(await backend().resumeGroupSession!(group)).toBe(false);
            expect(h.resumes).toHaveLength(1);
        });

        it('never lets a shared group session leave the shared pool', async () => {
            clusterStore.setMachineMode('node-1', 'cluster', 'admin');
            clusterStore.createPool({ id: 'eng', name: 'Engineering' }, 'admin');
            h.nodes = [{ machineId: 'node-1', active: true, cliAvailability: { claude: true } }];
            expect(await backend().resumeGroupSession!(group)).toBe(true);
            expect(h.resumes).toEqual([{ actorId: 'acct-1', sessionId: 'sess-1', keepHost: true }]);
            clusterStore.setMachinePool('node-1', 'eng', 'admin');
            expect(await backend().resumeGroupSession!(group)).toBe(false);
            expect(h.resumes).toHaveLength(1);
        });

        it('passes a failed wake-up on', async () => {
            h.resumeError = new AccessError(409, 'start_in_progress', 'starting');
            await expect(backend().resumeGroupSession!(group)).rejects.toMatchObject({ code: 'start_in_progress' });
        });
    });

    describe('models a member may pick', () => {
        const models = (...ids: string[]) => ({ models: ids.map((id) => ({ id, name: id.toUpperCase(), efforts: ['low', 'high', 'xhigh'] })) });
        const node = (claude: unknown, over: Record<string, unknown> = {}) => ({ machineId: 'n', active: true, cliAvailability: { claude: true }, modelCatalogs: { claude }, ...over });
        const ids = async (role: 'member' | 'admin' = 'member', sessionId?: string) => (await backend().listAllowedModels!('acct-1', role, 'claude', sessionId)).map((entry) => entry.id);

        it('merges what live machines of the member\'s pool report', async () => {
            h.nodes = [
                node(models('m-1', 'default')), node(['m-2', 'm-1']), node({ models: [{ id: 7 }, null] }),
                node(models('m-off'), { active: false }), node(models('m-none'), { cliAvailability: { claude: false } }),
            ];
            expect(await backend().listAllowedModels!('acct-1', 'member', 'claude')).toEqual([
                { id: 'm-1', name: 'M-1', efforts: ['low', 'high', 'xhigh'] },
                { id: 'm-2', name: 'm-2', efforts: [] },
            ]);
            expect(h.nodeLoads).toEqual([{ poolId: 'default' }]);
        });

        it('leaves out everything the live policy keeps from a conversation, and holds nothing back from admins', async () => {
            h.nodes = [node(models('m-1', 'm-2', 'm-3'))];
            memberPolicyStore.set('acct-1', { modelPolicy: { allowedModels: { claude: ['m-1', 'm-2'] }, workerOnlyModels: { claude: ['m-2'] }, modelEffortLevels: { claude: { 'm-1': ['low'] } } } }, 'admin');
            expect(await backend().listAllowedModels!('acct-1', 'member', 'claude')).toEqual([{ id: 'm-1', name: 'M-1', efforts: ['low'] }]);
            expect(await ids('admin')).toEqual(['m-1', 'm-2', 'm-3']);
            h.nodes = [];
            expect(await ids()).toEqual(['m-1']);
            memberPolicyStore.set('acct-1', { modelPolicy: { workerOnlyEngines: ['claude'] } }, 'admin');
            h.nodes = [node(models('m-1'))];
            expect(await ids()).toEqual([]);
            expect(await ids('admin')).toEqual(['m-1']);
        });

        it('prefers the machine the session lives on, and only when it is that session\'s machine', async () => {
            h.nodes = [node(models('cluster-model'))];
            const machine = (accountId: string) => ({ accountId, metadata: encryptResourceJson(h.key, { modelCatalogs: { claude: models('own-model') } }), dataEncryptionKey: new Uint8Array([1]) });
            h.machine = machine('acct-1');
            expect(await ids('member', 'sess-1')).toEqual(['own-model']);
            expect(await ids('member')).toEqual(['cluster-model']);
            h.machine = machine('acct-2');
            expect(await ids('member', 'sess-1')).toEqual(['cluster-model']);
            h.run = { accountId: 'acct-1', engine: 'claude', machineId: 'node-1', hostOwnerId: 'acct-2' };
            expect(await ids('member', 'sess-1')).toEqual(['own-model']);
            h.session = null;
            expect(await ids('member', 'sess-1')).toEqual(['cluster-model']);
        });
    });
});
