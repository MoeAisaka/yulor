import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, request, account, state, listeners, credentials } = vi.hoisted(() => ({
    rpc: vi.fn(), request: vi.fn(), account: vi.fn(),
    state: { sessions: {} as Record<string, any>, machines: {}, settings: {}, sessionMessages: {} },
    listeners: new Set<() => void>(),
    credentials: { current: { token: 'a' } as { token: string } | null },
}));
vi.mock('./sync', () => ({ sync: { getCredentials: () => credentials.current, refreshSessions: () => Promise.resolve(), encryption: {} } }));
vi.mock('./storage', () => ({ storage: { getState: () => state, subscribe: (run: () => void) => { listeners.add(run); return () => listeners.delete(run); } } }));
vi.mock('./apiSocket', () => ({ apiSocket: { sessionRPC: rpc, request } }));
vi.mock('./apiAccounts', () => ({ accountRequest: account }));
vi.mock('./ops', () => ({ machineResumeSession: vi.fn(), sessionSetAgentModes: vi.fn() }));
vi.mock('./messageMeta', () => ({ resolveMessageModeMeta: vi.fn() }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'zh-Hans', isChineseLanguage: () => true }));

import { fetchMarketplace, fetchMarketplaceRevisions, getLatestMcpRevision, getMarketplaceStoreSnapshot, resetMarketplaceStore, updateMarketplaceSubscription } from './apiMarketplace';
import { MCP_SYNC_BUDGET_MS, ensureSessionMcpSyncedBeforeSend, sendAfterMcpSync } from './autoMcpReload';
import { openAutoReloadGate, useMcpSyncStore } from './autoMcpReloadState';
import { refreshSessionCli } from './sessionConfiguration';
import { describeMcpSyncFailure } from '@/utils/lmc/mcpSyncNotice';

const ID = 's';
const session = () => state.sessions[ID];
/** A new metadata object, as the socket would deliver it. */
const report = (metadata: object, rest: object = {}) => {
    state.sessions = { ...state.sessions, [ID]: { ...session(), ...rest, metadata: { ...session().metadata, ...metadata } } };
    for (const run of [...listeners]) run();
};
const setLatest = async (mcpRevision: string | undefined, hotRevision = 'h1') => {
    account.mockResolvedValueOnce({ revision: 9, hotRevision, ...(mcpRevision ? { mcpRevision } : {}) });
    await fetchMarketplaceRevisions();
};
const deliver = (opts: { signal?: AbortSignal; waitingForUser?: boolean } = {}) => {
    const send = vi.fn(async () => 'sent' as const), restore = vi.fn(), notify = vi.fn();
    return { send, restore, notify, done: sendAfterMcpSync(ID, { ...opts, send, restore, notify }) };
};
const flush = () => vi.advanceTimersByTimeAsync(0);
const waiting = () => useMcpSyncStore.getState().waiting[ID] ?? 0;

beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    for (const mock of [rpc, request, account]) mock.mockReset();
    credentials.current = { token: 'a' };
    listeners.clear();
    resetMarketplaceStore();
    openAutoReloadGate(ID);
    useMcpSyncStore.setState({ waiting: {} });
    state.sessions = { [ID]: {
        id: ID, active: true, thinking: false, agentState: {},
        metadata: { flavor: 'claude', machineId: 'm', sessionCapabilities: { refresh: true, authentication: true, runtimeConfiguration: false }, appliedMcpRevision: 'm1', sessionConfigState: 'applied', sessionConfigUpdatedAt: 1 },
    } };
    await setLatest('m2');
    rpc.mockResolvedValue({ status: 'queued' });
});
afterEach(async () => {
    // Whatever a test left waiting settles here, not in the next one.
    await vi.advanceTimersByTimeAsync(30_000);
    vi.useRealTimers();
});

describe('sends straight away, with no reload', () => {
    const expectPlainSend = async (opts = {}) => {
        const message = deliver(opts);
        await flush();
        await expect(message.done).resolves.toBe('sent');
        expect(message.send).toHaveBeenCalledTimes(1);
        expect(message.notify).not.toHaveBeenCalled();
        expect(rpc).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
        expect(listeners.size).toBe(0);
    };

    it('when only contexts, skills or personalization changed', async () => {
        await setLatest('m1', 'h2');
        await expectPlainSend();
    });

    it('when the agent does not report its tool revision', async () => {
        delete session().metadata.appliedMcpRevision;
        await expectPlainSend();
    });

    it('when the server does not report one', async () => {
        resetMarketplaceStore();
        account.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
        await fetchMarketplaceRevisions();
        expect(getLatestMcpRevision()).toBeNull();
        await expectPlainSend();
        // A server without the endpoint is not asked again.
        account.mockClear();
        await fetchMarketplaceRevisions();
        expect(account).not.toHaveBeenCalled();
    });

    it.each([
        ['a turn is running', () => { session().thinking = true; }],
        ['a permission request is open', () => { session().agentState = { requests: { r: { tool: 'Bash' } } }; }],
        ['prompts are queued', () => { session().agentState = { queue: [{ key: 'q', preview: 'x', createdAt: 1 }] }; }],
        ['workers are busy', () => { session().metadata.orchestration = { role: 'hub', board: [{ state: 'dispatched' }] }; }],
        ['the session is offline', () => { session().active = false; }],
        ['the reader is a collaborator', () => { session().shared = true; }],
        ['the session cannot refresh', () => { session().metadata.sessionCapabilities.refresh = false; }],
    ])('while %s', async (_name, arrange) => {
        arrange();
        await expectPlainSend();
    });

    it('while a question waits for the reader', () => expectPlainSend({ waitingForUser: true }));
});

describe('reloads once, then sends once', () => {
    it('waits for the new tools and shows that it is waiting', async () => {
        const message = deliver();
        await flush();
        expect(rpc).toHaveBeenCalledExactlyOnceWith(ID, 'configure-session', { refreshCli: true, autoReload: true, expectedMcpRevision: 'm2' });
        expect(waiting()).toBe(1);
        report({ sessionConfigState: 'queued', sessionConfigUpdatedAt: 2 });
        report({ sessionConfigState: 'refreshing', sessionConfigUpdatedAt: 3 }, { active: false });
        // Applied, but not back online yet.
        report({ sessionConfigState: 'applied', sessionConfigUpdatedAt: 4, appliedMcpRevision: 'm2' });
        await flush();
        expect(message.send).not.toHaveBeenCalled();
        report({}, { active: true });
        await expect(message.done).resolves.toBe('sent');
        expect(message.send).toHaveBeenCalledTimes(1);
        expect(message.notify).not.toHaveBeenCalled();
        expect(message.restore).not.toHaveBeenCalled();
        expect(waiting()).toBe(0);
        // Later reports and the spent timer send nothing more.
        report({ sessionConfigUpdatedAt: 5 });
        await vi.advanceTimersByTimeAsync(MCP_SYNC_BUDGET_MS);
        expect(message.send).toHaveBeenCalledTimes(1);
    });

    it('asks a shared device through the server', async () => {
        session().metadata.sharedDevice = true;
        request.mockResolvedValue({ ok: true, json: async () => ({ status: 'applied' }) });
        const message = deliver();
        await flush();
        await expect(message.done).resolves.toBe('sent');
        const [path, init] = request.mock.calls[0];
        expect(path).toBe('/v1/lmc/runtime/s/refresh');
        expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } });
        expect(JSON.parse(init.body)).toEqual({ autoReload: true, expectedMcpRevision: 'm2' });
        expect(rpc).not.toHaveBeenCalled();
    });

    it('waits briefly for a switch that was flipped a moment ago', async () => {
        await setLatest('m1');
        let save!: (answer: object) => void;
        account.mockImplementationOnce(() => new Promise((resolve) => { save = resolve; }));
        const saving = updateMarketplaceSubscription('fetch', { enabled: true });
        const message = deliver();
        await flush();
        expect(message.send).not.toHaveBeenCalled();
        save({ item: {}, mcpRevision: 'm3' });
        await saving;
        await flush();
        expect(rpc.mock.calls[0][2]).toMatchObject({ expectedMcpRevision: 'm3' });
        report({ sessionConfigState: 'applied', sessionConfigUpdatedAt: 2, appliedMcpRevision: 'm3' });
        await expect(message.done).resolves.toBe('sent');
    });

    it('shares one reload between messages sent together, in order', async () => {
        const order: string[] = [];
        const both = ['first', 'second'].map((name) => sendAfterMcpSync(ID, { send: async () => { order.push(name); return 'sent' as const; }, restore: vi.fn(), notify: vi.fn() }));
        await flush();
        expect(waiting()).toBe(2);
        report({ sessionConfigState: 'applied', sessionConfigUpdatedAt: 2, appliedMcpRevision: 'm2' });
        await Promise.all(both);
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(order).toEqual(['first', 'second']);
    });
});

describe('follows a refresh another tab already started', () => {
    beforeEach(() => { report({ sessionConfigState: 'refreshing', sessionConfigUpdatedAt: Date.now() }); });

    it('without asking for a second one', async () => {
        const message = deliver();
        await flush();
        expect(message.send).not.toHaveBeenCalled();
        report({ sessionConfigState: 'applied', sessionConfigUpdatedAt: Date.now() + 1, appliedMcpRevision: 'm2' });
        await expect(message.done).resolves.toBe('sent');
        expect(rpc).not.toHaveBeenCalled();
    });

    it('and asks once itself if that one predates the change', async () => {
        const message = deliver();
        await flush();
        report({ sessionConfigState: 'applied', sessionConfigUpdatedAt: Date.now() + 1 });
        await flush();
        expect(rpc).toHaveBeenCalledTimes(1);
        report({ sessionConfigState: 'applied', sessionConfigUpdatedAt: Date.now() + 2, appliedMcpRevision: 'm2' });
        await expect(message.done).resolves.toBe('sent');
        expect(rpc).toHaveBeenCalledTimes(1);
    });

    it('for no longer than the budget', async () => {
        const message = deliver();
        await vi.advanceTimersByTimeAsync(MCP_SYNC_BUDGET_MS);
        await expect(message.done).resolves.toBe('sent');
        expect(rpc).not.toHaveBeenCalled();
    });
});

describe('a reload that does not work out never holds the message', () => {
    const expectOneAttempt = async (arrange: () => void, outcome: object, settle: () => Promise<unknown> | void = () => {}) => {
        arrange();
        const message = deliver();
        await flush();
        await settle();
        await expect(message.done).resolves.toBe('sent');
        expect(message.send).toHaveBeenCalledTimes(1);
        expect(message.restore).not.toHaveBeenCalled();
        expect(message.notify).toHaveBeenCalledExactlyOnceWith({ result: 'fail-open', ...outcome });
        expect(rpc).toHaveBeenCalledTimes(1);

        // The same configuration is never tried again by itself…
        const next = deliver();
        await flush();
        await expect(next.done).resolves.toBe('sent');
        expect(rpc).toHaveBeenCalledTimes(1);
        expect(next.notify).not.toHaveBeenCalled();
    };

    it('preflight failure: names the tools and keeps the session', async () => {
        await expectOneAttempt(() => { rpc.mockResolvedValue({ status: 'skipped', reason: 'preflight_failed', failedMcpIds: ['fetch', 7] }); }, { reason: 'preflight_failed', failedMcpIds: ['fetch'] });
        expect(describeMcpSyncFailure({ result: 'fail-open', reason: 'preflight_failed', failedMcpIds: ['a', 'b', 'c'] })).toContain('a, b +1');
    });
    it('local mode', () => expectOneAttempt(() => { rpc.mockResolvedValue({ status: 'skipped', reason: 'local_mode' }); }, { reason: 'local_mode' }));
    it('offline, refused or rate limited', () => expectOneAttempt(() => { rpc.mockRejectedValue(new Error('429')); }, { reason: 'error' }));
    it('a relaunch that reports an error', () => expectOneAttempt(() => {}, { reason: 'error' }, () => report({ sessionConfigState: 'error', sessionConfigUpdatedAt: 2 })));
    it('fifteen seconds without an answer', () => expectOneAttempt(() => { rpc.mockReturnValue(new Promise(() => {})); }, { reason: 'timeout' }, () => vi.advanceTimersByTimeAsync(MCP_SYNC_BUDGET_MS)));

    it('tries again for a newer configuration, or after a refresh by hand', async () => {
        rpc.mockResolvedValue({ status: 'skipped', reason: 'preflight_failed' });
        await deliver().done;
        await setLatest('m3');
        await deliver().done;
        expect(rpc.mock.calls.map((call) => call[2].expectedMcpRevision)).toEqual(['m2', 'm3']);

        rpc.mockResolvedValueOnce({ status: 'queued' });
        await refreshSessionCli(ID);
        expect(rpc.mock.lastCall![2]).toEqual({ refreshCli: true });
        await deliver().done;
        expect(rpc.mock.lastCall![2]).toMatchObject({ autoReload: true, expectedMcpRevision: 'm3' });
    });

    it('does not take an old error for this one', async () => {
        report({ sessionConfigState: 'error', sessionConfigUpdatedAt: 1 });
        const message = deliver();
        await flush();
        report({ summary: { text: 'x' } });
        await flush();
        expect(message.send).not.toHaveBeenCalled();
        report({ sessionConfigState: 'applied', sessionConfigUpdatedAt: 2, appliedMcpRevision: 'm2' });
        await expect(message.done).resolves.toBe('sent');
        expect(message.notify).not.toHaveBeenCalled();
    });

    it('steps aside silently when the session turned busy, and may ask again later', async () => {
        rpc.mockResolvedValueOnce({ status: 'skipped', reason: 'session_busy' });
        const message = deliver();
        await flush();
        await expect(message.done).resolves.toBe('sent');
        expect(message.notify).not.toHaveBeenCalled();
        deliver();
        await flush();
        expect(rpc).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(MCP_SYNC_BUDGET_MS);
    });

    it('does not reload on every message when the agent applied something newer than this device knows', async () => {
        const message = deliver();
        await flush();
        report({ sessionConfigState: 'applied', sessionConfigUpdatedAt: 2, appliedMcpRevision: 'm9' });
        await message.done;
        await deliver().done;
        expect(rpc).toHaveBeenCalledTimes(1);
    });

    it('a notice that throws does not stop the send', async () => {
        rpc.mockRejectedValue(new Error('offline'));
        const send = vi.fn(async () => 'sent' as const);
        await sendAfterMcpSync(ID, { send, restore: vi.fn(), notify: () => { throw new Error('no toast'); } });
        expect(send).toHaveBeenCalledTimes(1);
    });
});

describe('cancelling', () => {
    it('hands the message back and never sends it, even when the reload then succeeds', async () => {
        const controller = new AbortController();
        const message = deliver({ signal: controller.signal });
        await flush();
        controller.abort();
        await expect(message.done).resolves.toBe('cancelled');
        expect(message.restore).toHaveBeenCalledTimes(1);
        expect(waiting()).toBe(0);
        report({ sessionConfigState: 'applied', sessionConfigUpdatedAt: 2, appliedMcpRevision: 'm2' });
        await vi.advanceTimersByTimeAsync(MCP_SYNC_BUDGET_MS);
        expect(message.send).not.toHaveBeenCalled();
        expect(listeners.size).toBe(0);
    });

    it('takes back one message and leaves the other waiting', async () => {
        const controller = new AbortController();
        const first = deliver({ signal: controller.signal }), second = deliver();
        await flush();
        controller.abort();
        await expect(first.done).resolves.toBe('cancelled');
        expect(waiting()).toBe(1);
        report({ sessionConfigState: 'applied', sessionConfigUpdatedAt: 2, appliedMcpRevision: 'm2' });
        await expect(second.done).resolves.toBe('sent');
        expect(first.send).not.toHaveBeenCalled();
        expect(rpc).toHaveBeenCalledTimes(1);
    });
});

describe('marketplace revisions', () => {
    it('come with every answer, newest question first', async () => {
        let slow!: (answer: object) => void;
        account.mockImplementationOnce(() => new Promise((resolve) => { slow = resolve; }));
        const old = fetchMarketplace();
        await setLatest('m5', 'h5');
        slow({ revision: 1, mcpRevision: 'm4', hotRevision: 'h4' });
        await old;
        expect(getLatestMcpRevision()).toBe('m5');
        expect(getMarketplaceStoreSnapshot()).toMatchObject({ mcpRevision: 'm5', hotRevision: 'h5' });
    });

    it('belong to one sign-in', async () => {
        credentials.current = { token: 'b' };
        expect(getLatestMcpRevision()).toBeNull();
        await expect(ensureSessionMcpSyncedBeforeSend(ID)).resolves.toMatchObject({ result: 'not-needed', reason: 'unsupported' });
    });

    it('survive a failed question', async () => {
        account.mockRejectedValueOnce(Object.assign(new Error('busy'), { status: 503 }));
        await fetchMarketplaceRevisions();
        expect(getLatestMcpRevision()).toBe('m2');
        // Asked recently enough: not asked again.
        account.mockClear();
        await fetchMarketplaceRevisions(20_000);
        expect(account).not.toHaveBeenCalled();
    });
});

it.each(['rejected', 'queued', 'cancelled', 'sent'] as const)('preserves the send outcome after reload (%s)', async result => {
    const send = vi.fn(async () => result);
    expect(await sendAfterMcpSync('absent', { send, restore: vi.fn(), notify: vi.fn() })).toBe(result);
    expect(send).toHaveBeenCalledOnce();
});
