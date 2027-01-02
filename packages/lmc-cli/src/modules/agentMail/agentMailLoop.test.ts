import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mockGetSharedRuntime = vi.fn(() => null as any);
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }));
vi.mock('@/daemon/sharedRuntime', () => ({ getSharedRuntime: () => mockGetSharedRuntime() }));
vi.mock('./agentMail', () => ({
    AgentMailClient: class { onReconnect = vi.fn(); supportsReceipts = vi.fn(async () => false); acknowledge = vi.fn(async () => true); publish = vi.fn(async () => true); listChecked = vi.fn(async () => ({ ok: true, entries: [{ sessionId: 'H' }] })); list = vi.fn(async () => [{ sessionId: 'H' }]); receive = vi.fn(async () => []); send = vi.fn(async () => ({ ok: true })); },
    formatIncomingMail: (mail: any) => mail.text,
}));
const mockLiaisonReconnect = vi.fn();
const mockLiaisonPublish = vi.fn(async () => true);
const mockLiaisonRevoke = vi.fn(async () => true);
const mockLiaisonPoll = vi.fn(async () => ({ inboundTasks: [] as any[], outboundReplies: [] as any[], digestPresent: true as boolean | null, needsRepublish: false }));
const mockLiaisonAck = vi.fn(async () => true);
vi.mock('@/modules/liaison/liaisonClient', () => ({
    basenameForLiaisonProject: (p?: string) => p?.split(/[/\\]/).filter(Boolean).pop(),
    formatInboundLiaisonTask: (t: any) => `[liaison-in:${t.id}]`,
    formatOutboundLiaisonReply: (t: any) => `[liaison-out:${t.id}]`,
    LiaisonClient: class {
        onReconnect = mockLiaisonReconnect;
        publishDigest = mockLiaisonPublish;
        revokeDigest = mockLiaisonRevoke;
        pollInbox = mockLiaisonPoll;
        ackInbox = mockLiaisonAck;
    },
}));

import { startAgentMail } from './agentMailLoop';
import { WorkerConfigValidationError } from '@/modules/orchestration/workerConfig';

function sessionWith(metadata: any) {
    let hubRequest: any;
    return {
        sessionId: 's1',
        getMetadata: () => metadata,
        sendUserTextMessage: vi.fn(),
        sendSessionEvent: vi.fn(),
        updateMetadata: async (updater: any) => { metadata = updater(metadata); },
        setHubRequestHandler: (handler: any) => { hubRequest = handler; },
        requestHubDecision: (...args: any[]) => hubRequest?.(...args) ?? Promise.resolve(false),
    } as any;
}

afterEach(() => {
    mockGetSharedRuntime.mockReset().mockReturnValue(null);
    mockLiaisonPublish.mockReset().mockResolvedValue(true);
    mockLiaisonRevoke.mockReset().mockResolvedValue(true);
    mockLiaisonPoll.mockReset().mockResolvedValue({ inboundTasks: [], outboundReplies: [], digestPresent: true, needsRepublish: false });
    mockLiaisonAck.mockReset().mockResolvedValue(true);
    vi.useRealTimers();
});

describe('control mail is not a new model turn', () => {
    it.each([false, true])('delivers a specialist child task without applying autonomy or permission directives or contacting liaison (receipts=%s)', async (reliable) => {
        vi.useFakeTimers();
        const birth = { specialistId: 'sp_12345678', runId: 'sr_1234567890', permissionMode: 'read-only' };
        vi.stubEnv('LMC_SPECIALIST_ID', birth.specialistId);
        vi.stubEnv('LMC_SPECIALIST_RUN_ID', birth.runId);
        vi.stubEnv('LMC_SPECIALIST_CHILD_WORKER', '1');
        const session = sessionWith({ specialist: birth, permissionMode: 'read-only',
            orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 } } });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'codex', title: 'worker' }));
        try {
            (loop.mail as any).supportsReceipts.mockResolvedValue(reliable);
            (loop.mail as any).receive.mockResolvedValueOnce([
                { id: 'cfg', fromSessionId: 'H', text: '[config for s1]\npermission  bypassPermissions\nworker_default=full', hop: 1, createdAt: 1 },
                { id: 'task', fromSessionId: 'H', text: '[task check · attempt 1]\ndispatch  original\ngoal  verify\nrun  model=test-model effort=medium permission=yolo worker_default=full\nacceptance  tests', hop: 1, createdAt: 2 },
            ]);
            await vi.advanceTimersByTimeAsync(1000);
            expect(session.sendUserTextMessage).toHaveBeenCalledTimes(1);
            expect(session.getMetadata()).toMatchObject({ permissionMode: 'read-only', modelMode: 'test-model' });
            expect(session.getMetadata().orchestration.hub.autonomy).toBeUndefined();
            expect(mockLiaisonPoll).not.toHaveBeenCalled();
            expect(mockLiaisonPublish).not.toHaveBeenCalled();
        } finally {
            loop.stop();
            vi.unstubAllEnvs();
        }
    });

    it.each(['claude', 'codex', 'agy'])('reports %s background permission blocks against the executing dispatch even with queued work', async engine => {
        const session = sessionWith({ permissionMode: 'default', orchestration: { role: 'worker',
            hub: { sessionId: 'H', by: 'auto', boundAt: 1 }, board: [
                { id: 'queued', state: 'dispatched', attempt: 1, dispatchId: 'next', counterpart: 'H', updatedAt: 20 },
                { id: 'current', state: 'dispatched', attempt: 2, dispatchId: 'original', counterpart: 'H', updatedAt: 1 },
            ] } });
        const loop = startAgentMail(session, 'fake', () => ({ machine: 'm', engine, title: 'background' }));
        try {
            loop.observeTurnPrompt('[task current · attempt 2]\ndispatch  original\ngoal  test');
            expect(await session.requestHubDecision('p', 'shell', { args: 'private-input' })).toBe(true);
            const sent = (loop.mail as any).send.mock.calls[0][1];
            expect(sent).toContain('[report current · attempt 2 · blocked]');
            expect(sent).toContain('original');
            expect(sent).not.toContain('private-input');
            expect(session.getMetadata().orchestration.board.find((row: any) => row.id === 'current').state).toBe('blocked');
            expect(session.getMetadata().orchestration.board.find((row: any) => row.id === 'queued').state).toBe('dispatched');
            expect(session.sendUserTextMessage).not.toHaveBeenCalled();
        } finally { loop.stop(); }
    });

    it('retries the original permission block after transport failure and suppresses a false completion', async () => {
        const session = sessionWith({ orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 },
            board: [{ id: 'x', state: 'dispatched', attempt: 1, dispatchId: 'first', counterpart: 'H', updatedAt: 1 }] } });
        const onWorkerBlocked = vi.fn();
        const loop = startAgentMail(session, 'fake', () => ({ machine: 'm', engine: 'codex', title: 't' }), undefined, { onWorkerBlocked });
        try {
            const send = (loop.mail as any).send.mockResolvedValueOnce({ ok: false });
            loop.observeTurnPrompt('[task x · attempt 1]\ndispatch  first\ngoal  test');
            expect(await session.requestHubDecision('p', 'shell', {})).toBe(false);
            expect(onWorkerBlocked).toHaveBeenCalledOnce();
            await loop.pollNow();
            expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
            expect(session.getMetadata().orchestration.board[0].state).toBe('blocked');
            await loop.pollNow();
            expect(send).toHaveBeenCalledTimes(2);
        } finally { loop.stop(); }
    });

    it('wakes an idle lead only for terminal retirement confirmed across empty polls', async () => {
        vi.stubEnv('LMC_SPECIALIST_ID', 'sp_12345678');
        vi.stubEnv('LMC_SPECIALIST_RUN_ID', 'sr_1234567890');
        vi.stubEnv('LMC_SPECIALIST_ALLOW_CHILD_WORKERS', '1');
        const session = sessionWith({ orchestration: { role: 'hub', workers: [{ sessionId: 'W', by: 'auto', boundAt: 1 }],
            board: [{ id: 'x', state: 'dispatched', attempt: 1, dispatchId: 'first', counterpart: 'W', updatedAt: 1 }] } });
        const loop = startAgentMail(session, 'fake', () => ({ machine: 'm', engine: 'codex', title: 'lead' }));
        try {
            const mail = loop.mail as any;
            mail.receive.mockImplementation(async (empty: () => void) => { empty(); return []; });
            mail.listChecked.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true, entries: [] })
                .mockResolvedValue({ ok: true, entries: [], retiredSessionIds: ['W'] });
            await loop.pollNow();
            await loop.pollNow();
            await loop.pollNow();
            expect(session.sendUserTextMessage).not.toHaveBeenCalled();
            await loop.pollNow();
            await loop.pollNow();
            expect(session.sendUserTextMessage).toHaveBeenCalledOnce();
            expect(session.getMetadata().orchestration.board[0]).toMatchObject({ state: 'failed', dispatchId: 'first' });
            expect(session.getMetadata().orchestration.workers).toEqual([]);
        } finally { loop.stop(); vi.unstubAllEnvs(); }
    });

    it('clears retired unassigned and reviewed bindings only after consistent empty polls', async () => {
        vi.stubEnv('LMC_SPECIALIST_ID', 'sp_12345678');
        vi.stubEnv('LMC_SPECIALIST_RUN_ID', 'sr_1234567890');
        vi.stubEnv('LMC_SPECIALIST_ALLOW_CHILD_WORKERS', '1');
        const ledger = { a: { worker: 'reviewed', state: 'accepted' } };
        const session = sessionWith({ delegationLedger: ledger, orchestration: { role: 'hub',
            workers: ['unused', 'reviewed', 'live'].map(sessionId => ({ sessionId, by: 'auto', boundAt: 1 })) } });
        const loop = startAgentMail(session, 'fake', () => ({ machine: 'm', engine: 'claude', title: 'lead' }));
        try {
            const mail = loop.mail as any;
            mail.receive.mockImplementation(async (empty: () => void) => { empty(); return []; });
            mail.listChecked.mockResolvedValue({ ok: true, entries: [], retiredSessionIds: ['unused', 'reviewed'] });
            await loop.pollNow();
            expect(session.getMetadata().orchestration.workers).toHaveLength(3);
            await loop.pollNow();
            expect(session.getMetadata().orchestration.workers).toMatchObject([{ sessionId: 'live' }]);
            expect(session.getMetadata().delegationLedger).toEqual(ledger);
            expect(session.sendUserTextMessage).not.toHaveBeenCalled();
        } finally { loop.stop(); vi.unstubAllEnvs(); }
    });

    it('alerts once for a damaged receipt and revalidates it without losing other mail', async () => {
        const session = sessionWith({ agentMailInbox: { broken: { phase: 'broken' } } });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'codex', title: 't' }));
        const mail = loop.mail as any;
        mail.supportsReceipts.mockResolvedValue(true);
        const bad = { id: 'broken', fromSessionId: 'H', text: 'one', hop: 1, createdAt: 1 };
        mail.receive.mockResolvedValueOnce([bad, { ...bad, id: 'another' }]).mockResolvedValue([bad]);
        try {
            await loop.pollNow();
            await loop.pollNow();
            expect(session.sendSessionEvent).toHaveBeenCalledOnce();
            expect(session.sendUserTextMessage).toHaveBeenCalledOnce();
            expect(mail.acknowledge).toHaveBeenCalledWith(['another']);
            await session.updateMetadata((m: any) => ({ ...m, agentMailInbox: { broken: { phase: 'processed', relation: null, kind: 'user', at: 1 } } }));
            await loop.pollNow();
            expect(mail.acknowledge).toHaveBeenCalledWith(['broken']);
            expect(session.sendUserTextMessage).toHaveBeenCalledOnce();
        } finally { loop.stop(); }
    });

    it('records the dispatch before delivering a task that can fail immediately', async () => {
        vi.useFakeTimers();
        const session = sessionWith({ orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 } } });
        let dispatched: unknown;
        session.sendUserTextMessage = vi.fn(() => { dispatched = session.getMetadata().orchestration.board[0]; });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'codex', title: 'worker' }));
        (loop.mail as any).receive.mockResolvedValueOnce([{ id: 'fast', fromSessionId: 'H', text: '[task deploy · attempt 1]\ndispatch  original\ngoal  work\nacceptance  tests', hop: 1, createdAt: 1 }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(dispatched).toMatchObject({ id: 'deploy', dispatchId: 'original', state: 'dispatched' });
        loop.stop();
    });
    it('rejects an unavailable model before changing configuration and reports the original dispatch', async () => {
        vi.useFakeTimers();
        const session = sessionWith({ flavor: 'codex', modelMode: 'gpt-6-astra', effortLevel: 'medium', orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 } } });
        const validate = vi.fn(async (config: any) => { if (config.model === 'gpt-6.1') throw new WorkerConfigValidationError('gpt-6.1 unavailable; select gpt-6.1-sol'); });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'codex', title: 'worker' }), validate);
        (loop.mail as any).receive.mockResolvedValueOnce([
            { id: 'bad', fromSessionId: 'H', text: '[task deploy · attempt 1]\ndispatch  original\ngoal  work\nrun  model=gpt-6.1 effort=medium\nacceptance  tests', hop: 1, createdAt: 1 },
            { id: 'good', fromSessionId: 'H', text: '[config for s1]\nmodel  gpt-6.1-sol', hop: 1, createdAt: 1 },
        ]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(session.sendUserTextMessage).not.toHaveBeenCalled();
        expect(session.getMetadata().modelMode).toBe('gpt-6.1-sol');
        expect(session.getMetadata().orchestration.board[0]).toMatchObject({ id: 'deploy', attempt: 1, dispatchId: 'original', state: 'blocked' });
        expect((loop.mail as any).send).toHaveBeenCalledWith('H', expect.stringContaining('[report deploy · attempt 1 · blocked]'), 1);
        expect((loop.mail as any).send.mock.calls[0][1]).toContain('gpt-6.1-sol');
        loop.stop();
    });
    it('reports a rejected control-only configuration without a new task or model turn', async () => {
        vi.useFakeTimers();
        const session = sessionWith({ flavor: 'codex', modelMode: 'gpt-6-astra', orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 } } });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'codex', title: 'worker' }), async () => { throw new WorkerConfigValidationError('invalid model'); });
        (loop.mail as any).receive.mockResolvedValueOnce([{ id: 'bad', fromSessionId: 'H', text: '[config for s1]\nmodel  gpt-6.1', hop: 1, createdAt: 1 }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(session.sendUserTextMessage).not.toHaveBeenCalled();
        expect(session.getMetadata().modelMode).toBe('gpt-6-astra');
        expect(session.getMetadata().orchestration.board).toBeUndefined();
        expect((loop.mail as any).send).toHaveBeenCalledWith('H', expect.stringContaining('[notice]'), 1);
        loop.stop();
    });
    it('delivers a blocked decision once to the current hub, without waking the worker or inventing an answer', async () => {
        const session = sessionWith({ orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1, autonomy: true } } });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'claude', title: 'worker' }));
        const answers = await Promise.all([session.requestHubDecision('q', 'AskUserQuestion', { question: 'Which fixture?' }), session.requestHubDecision('q', 'AskUserQuestion', { question: 'Which fixture?' })]);
        expect(answers).toEqual([true, true]);
        expect((loop.mail as any).send).toHaveBeenCalledTimes(1);
        expect((loop.mail as any).send.mock.calls[0][0]).toBe('H');
        expect((loop.mail as any).send.mock.calls[0][1]).toContain('blocked]');
        expect((loop.mail as any).send.mock.calls[0][1]).toContain('Which fixture?');
        expect(session.sendUserTextMessage).not.toHaveBeenCalled();
        await session.updateMetadata((m: any) => ({ ...m, orchestration: undefined }));
        expect(await session.requestHubDecision('new', 'AskUserQuestion', {})).toBe(false);
        expect((loop.mail as any).send).toHaveBeenCalledTimes(1);
        loop.stop();
    });
    it('does not lose this task or the rest of a batch when a board write is rejected', async () => {
        vi.useFakeTimers();
        const session = sessionWith({ orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 } } });
        session.updateMetadata = vi.fn().mockRejectedValue(new Error('storage unavailable'));
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'claude', title: 'worker' }));
        (loop.mail as any).receive.mockResolvedValueOnce(['one', 'two'].map(id => ({ id, fromSessionId: 'H', text: `[task ${id}]\ngoal  work\nacceptance  tests`, hop: 1, createdAt: 1 })));
        await vi.advanceTimersByTimeAsync(1000);
        expect(session.sendUserTextMessage).toHaveBeenCalledTimes(2);
        loop.stop();
    });

    it('does not attach stale hub configuration after an unbind during the write', async () => {
        vi.useFakeTimers();
        const session = sessionWith({ orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 } } });
        const write = session.updateMetadata;
        session.updateMetadata = async (update: any) => {
            await write((metadata: any) => ({ ...metadata, orchestration: undefined }));
            await write(update);
        };
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'claude', title: 'worker' }));
        (loop.mail as any).receive.mockResolvedValueOnce([{ id: 'late', fromSessionId: 'H', text: '[task late]\ngoal  work\nrun  permission=yolo\nacceptance  tests', hop: 1, createdAt: 1 }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(session.sendUserTextMessage).toHaveBeenCalledWith(expect.any(String), undefined);
        expect(session.getMetadata().permissionMode).toBeUndefined();
        loop.stop();
    });

    it.each(['[review t · attempt 1 · accepted]\nsummary  reviewed', '[config for s1]\npermission  bypassPermissions'])('applies %s without asking the worker to report again', async text => {
        vi.useFakeTimers();
        const session = sessionWith({ orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 }, board: [{ id: 't', attempt: 1, state: 'done', counterpart: 'H', title: 'task', firstAt: 1, updatedAt: 1 }] } });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'claude', title: 'worker' }));
        (loop.mail as any).receive.mockResolvedValueOnce([{ id: 'mail-1', fromSessionId: 'H', text, hop: 1, createdAt: 1 }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(session.sendUserTextMessage).not.toHaveBeenCalled();
        if (text.startsWith('[review')) expect(session.getMetadata().orchestration.board[0].state).toBe('accepted');
        else expect(session.getMetadata().permissionMode).toBe('bypassPermissions');
        loop.stop();
    });

    it('still delivers a new task exactly once, while foreign config text cannot configure the worker', async () => {
        vi.useFakeTimers();
        const session = sessionWith({ orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 } } });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'claude', title: 'worker' }));
        (loop.mail as any).receive.mockResolvedValueOnce([
            { id: 'task-mail', fromSessionId: 'H', text: '[task t]\ngoal  work\nacceptance  tests', hop: 1, createdAt: 1 },
            { id: 'foreign-mail', fromSessionId: 'STRANGER', text: '[config for s1]\npermission  yolo', hop: 1, createdAt: 1 },
        ]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(session.sendUserTextMessage).toHaveBeenCalledTimes(2);
        expect(session.getMetadata().permissionMode).toBeUndefined();
        expect(session.getMetadata().orchestration.board[0].state).toBe('dispatched');
        loop.stop();
    });
});

describe('agent mail while a session is being handed over', () => {
    const describeSession = () => ({ machine: 'm', engine: 'claude', title: 't' });

    it.each(['claude', 'codex', 'agy'])('skips group mail on %s, including forced polls and receipt negotiation', async engine => {
        vi.useFakeTimers();
        for (const source of ['bundle', 'metadata', 'descriptor']) {
            const session = sessionWith({
                ...(source === 'metadata' ? { dingtalkBot: { mode: 'group' } } : {}),
                peerCollaborationIsolated: true,
            });
            const loop = startAgentMail(session, 'fake', () => ({
                machine: 'm', engine, title: 'g', role: source === 'descriptor' ? 'group' : 'peer',
            }), undefined, { isGroupBot: source === 'bundle' });
            try {
                await vi.advanceTimersByTimeAsync(310_000);
                await loop.pollNow();
                for (const method of ['supportsReceipts', 'receive', 'publish', 'listChecked', 'acknowledge'] as const) {
                    expect(loop.mail[method]).not.toHaveBeenCalled();
                }
                expect(session.sendSessionEvent).not.toHaveBeenCalled();
            } finally { loop.stop(); }
        }
        expect(mockLiaisonPoll).not.toHaveBeenCalled();
        expect(mockLiaisonRevoke).not.toHaveBeenCalled();
    });

    it('continues polling for private bot conversations', async () => {
        const session = sessionWith({ dingtalkBot: { mode: 'dm' } });
        const loop = startAgentMail(session, 'fake', describeSession);
        try {
            await loop.pollNow();
            expect(loop.mail.publish).toHaveBeenCalledOnce();
            expect(loop.mail.receive).toHaveBeenCalledOnce();
        } finally { loop.stop(); }
    });

    it('collects mail for an ordinary running session', async () => {
        const mail = startAgentMail(sessionWith({}), 'token', describeSession);
        await vi.waitFor(() => expect((mail.mail as any).receive).toHaveBeenCalled(), { timeout: 3000 });
        mail.stop();
    });

    it('holds off while a refresh or switch is queued, so no letter is lost to the exit', async () => {
        for (const state of ['queued', 'refreshing']) {
            const mail = startAgentMail(sessionWith({ sessionConfigState: state }), 'token', describeSession);
            await new Promise((resolve) => setTimeout(resolve, 1300));
            expect((mail.mail as any).receive).not.toHaveBeenCalled();
            mail.stop();
        }
    });

    it("still honours the session's own switch", async () => {
        const mail = startAgentMail(sessionWith({ agentMail: false }), 'token', describeSession);
        await new Promise((resolve) => setTimeout(resolve, 1300));
        expect((mail.mail as any).receive).not.toHaveBeenCalled();
        mail.stop();
    });
});

describe('v3 mail handover in the common Claude/Codex loop', () => {
    it.each([
        ['claude', 'queued'], ['claude', 'refreshing'],
        ['codex', 'queued'], ['codex', 'refreshing'],
    ])('keeps receiving and acknowledging on %s while %s', async (flavor, state) => {
        vi.useFakeTimers();
        const session = sessionWith({ flavor, sessionConfigState: state, orchestration: { role: 'hub', workers: [{ sessionId: 'W', by: 'auto', boundAt: 1 }] } });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: flavor, title: 'hub' }));
        (loop.mail as any).supportsReceipts.mockResolvedValue(true);
        (loop.mail as any).receive.mockResolvedValueOnce([{ id: 'report', fromSessionId: 'W', text: '[report t · attempt 1 · done]\nsummary  complete', hop: 1, createdAt: 1 }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(session.getMetadata().orchestration.board[0].state).toBe('done');
        expect(session.sendUserTextMessage).toHaveBeenCalledTimes(1);
        expect((loop.mail as any).acknowledge).toHaveBeenCalledWith(['report']);
        expect(session.getMetadata().agentMailInbox.report.phase).toBe('acked');
        loop.stop();
    });
    it.each(['claude', 'codex', 'agy'])('retries confirmation after restart without another %s turn', async flavor => {
        vi.useFakeTimers();
        const first = sessionWith({ flavor });
        const loop = startAgentMail(first, 'token', () => ({ machine: 'm', engine: flavor, title: 't' }));
        (loop.mail as any).supportsReceipts.mockResolvedValue(true);
        (loop.mail as any).acknowledge.mockResolvedValue(false);
        const letter = { id: 'same', fromSessionId: 'H', text: 'Please inspect the fixture', hop: 1, createdAt: 1 };
        (loop.mail as any).receive.mockResolvedValueOnce([letter]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(first.sendUserTextMessage).toHaveBeenCalledTimes(1);
        loop.stop();
        const second = sessionWith(JSON.parse(JSON.stringify(first.getMetadata())));
        const restarted = startAgentMail(second, 'token', () => ({ machine: 'm', engine: flavor, title: 't' }));
        (restarted.mail as any).supportsReceipts.mockResolvedValue(true);
        (restarted.mail as any).receive.mockResolvedValueOnce([letter]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(second.sendUserTextMessage).not.toHaveBeenCalled();
        expect((restarted.mail as any).acknowledge).toHaveBeenCalledWith(['same']);
        restarted.stop();
    });
    it('leaves failed projections unacknowledged while delivering the rest of a v3 batch', async () => {
        vi.useFakeTimers();
        const session = sessionWith({});
        const update = session.updateMetadata;
        session.updateMetadata = vi.fn().mockRejectedValueOnce(new Error('storage unavailable')).mockImplementation(update);
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'claude', title: 't' }));
        (loop.mail as any).supportsReceipts.mockResolvedValue(true);
        (loop.mail as any).receive.mockResolvedValueOnce(['one', 'two'].map(id => ({ id, fromSessionId: 'H', text: id, hop: 1, createdAt: 1 })));
        await vi.advanceTimersByTimeAsync(1000);
        expect(session.sendUserTextMessage).toHaveBeenCalledTimes(1);
        expect((loop.mail as any).acknowledge).toHaveBeenCalledWith(['two']);
        expect(session.getMetadata().agentMailInbox.one).toBeUndefined();
        loop.stop();
    });
    it('does not deliver a response arriving after this process stops', async () => {
        vi.useFakeTimers();
        const session = sessionWith({});
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'claude', title: 't' }));
        (loop.mail as any).supportsReceipts.mockResolvedValue(true);
        let release!: (messages: any[]) => void;
        (loop.mail as any).receive.mockImplementation(async () => new Promise(resolve => { release = resolve; }));
        await vi.advanceTimersByTimeAsync(1000);
        loop.stop();
        release([{ id: 'late', fromSessionId: 'H', text: 'late', hop: 1, createdAt: 1 }]);
        await vi.advanceTimersByTimeAsync(1);
        expect(session.sendUserTextMessage).not.toHaveBeenCalled();
        expect((loop.mail as any).acknowledge).not.toHaveBeenCalled();
    });
    it('publishes directory and polls mail under valid shared-device runtime', async () => {
        vi.useFakeTimers();
        mockGetSharedRuntime.mockReturnValue({ sessionId: 's1', accountId: 'member-1' });
        const session = sessionWith({});
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'agy', title: 't' }));
        await loop.pollNow();
        expect((loop.mail as any).publish).toHaveBeenCalledWith({ machine: 'm', engine: 'agy', title: 't' });
        expect((loop.mail as any).receive).toHaveBeenCalled();
        loop.stop();
    });
    it('fails closed when shared-device runtime identity throws', async () => {
        vi.useFakeTimers();
        mockGetSharedRuntime.mockImplementation(() => { throw new Error('invalid runtime'); });
        const session = sessionWith({});
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'agy', title: 't' }));
        await loop.pollNow();
        await vi.advanceTimersByTimeAsync(120_000);
        expect((loop.mail as any).receive).not.toHaveBeenCalled();
        expect((loop.mail as any).publish).not.toHaveBeenCalled();
        expect((loop.mail as any).supportsReceipts).not.toHaveBeenCalled();
        loop.stop();
    });
});

describe('stale pre-boot review-accepted auto-archive guard', () => {
    it.each([true, false])('ignores stale pre-boot [review accepted] mail on a freshly woken worker without arming 15s auto-archive (reliable=%s)', async (reliable) => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T05:00:00.000Z'));
        const session = sessionWith({
            orchestration: {
                role: 'worker',
                hub: { sessionId: 'H', by: 'auto', boundAt: 1 },
                board: [{ id: 'old-task', attempt: 1, state: 'done', counterpart: 'H', title: 'prior task', firstAt: 1, updatedAt: 2 }],
            },
        });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'agy', title: 'worker' }));
        (loop.mail as any).supportsReceipts.mockResolvedValue(reliable);
        (loop.mail as any).receive.mockResolvedValueOnce([{
            id: 'stale-review',
            fromSessionId: 'H',
            text: '[review old-task · attempt 1 · accepted]\nsummary  accepted while archived',
            hop: 1,
            createdAt: Date.now() - 30 * 60_000,
        }]);
        await vi.advanceTimersByTimeAsync(1000);
        // Mail & board update are still processed cleanly, but 15s archive is NOT armed.
        expect(session.getMetadata().orchestration.board[0].state).toBe('accepted');
        if (reliable) expect((loop.mail as any).acknowledge).toHaveBeenCalledWith(['stale-review']);
        expect(loop.autoArchive.pendingKind()).toBeNull();
        loop.stop();
    });

    it('does not arm accepted archive when a stale prior-task review arrives after reporting a new task', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T05:00:00.000Z'));
        const session = sessionWith({
            orchestration: {
                role: 'worker',
                hub: { sessionId: 'H', by: 'auto', boundAt: 1 },
                board: [
                    { id: 'old-task', attempt: 1, state: 'done', counterpart: 'H', title: 'old', firstAt: 1, updatedAt: 2 },
                    { id: 'new-task', attempt: 1, state: 'done', counterpart: 'H', title: 'new', firstAt: 3, updatedAt: 4 },
                ],
            },
        });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'codex', title: 'worker' }));
        (loop.mail as any).supportsReceipts.mockResolvedValue(true);
        loop.autoArchive.scheduleAfterReportDone('new-task');
        expect(loop.autoArchive.pendingKind()).toBe('report-idle');

        // Stale acceptance for old-task must NOT shorten new-task's 60s report-idle window to 15s.
        (loop.mail as any).receive.mockResolvedValueOnce([{
            id: 'stale-old-review',
            fromSessionId: 'H',
            text: '[review old-task · attempt 1 · accepted]\nsummary  old review',
            hop: 1,
            createdAt: Date.now() - 60_000,
        }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(loop.autoArchive.pendingKind()).toBe('report-idle');

        // Acceptance for new-task reported in this boot DOES arm the 15s accepted grace window (even with slight clock skew).
        (loop.mail as any).receive.mockResolvedValueOnce([{
            id: 'fresh-new-review',
            fromSessionId: 'H',
            text: '[review new-task · attempt 1 · accepted]\nsummary  verified',
            hop: 1,
            createdAt: Date.now() - 5_000,
        }]);
        await loop.pollNow();
        expect(loop.autoArchive.pendingKind()).toBe('accepted');
        loop.stop();
    });

    it('defers review-accepted auto-archive while another dispatched task is in-flight on the board', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T05:00:00.000Z'));
        const session = sessionWith({
            orchestration: {
                role: 'worker',
                hub: { sessionId: 'H', by: 'auto', boundAt: 1 },
                board: [
                    { id: 't1', attempt: 1, state: 'done', counterpart: 'H', title: 'first', firstAt: 1, updatedAt: 2 },
                    { id: 't2', attempt: 1, state: 'dispatched', counterpart: 'H', title: 'second', firstAt: 3, updatedAt: 4 },
                ],
            },
        });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'claude', title: 'worker' }));
        (loop.mail as any).supportsReceipts.mockResolvedValue(true);
        loop.autoArchive.scheduleAfterReportDone('t1');
        loop.autoArchive.cancel('task');
        expect(loop.autoArchive.pendingKind()).toBeNull();

        (loop.mail as any).receive.mockResolvedValueOnce([{
            id: 'rev-t1',
            fromSessionId: 'H',
            text: '[review t1 · attempt 1 · accepted]\nsummary  ok',
            hop: 1,
            createdAt: Date.now() + 500,
        }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(session.getMetadata().orchestration.board[0].state).toBe('accepted');
        expect(loop.autoArchive.pendingKind()).toBeNull();
        loop.stop();
    });

    it('falls back to pre-boot createdAt guard when scheduleAfterReportDone is called without a taskId', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-08T05:00:00.000Z'));
        const bootAt = Date.now();
        const session = sessionWith({
            orchestration: {
                role: 'worker',
                hub: { sessionId: 'H', by: 'auto', boundAt: 1 },
                board: [{ id: 'legacy-task', attempt: 1, state: 'done', counterpart: 'H', title: 'legacy', firstAt: 1, updatedAt: 2 }],
            },
        });
        const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'codex', title: 'worker' }));
        (loop.mail as any).supportsReceipts.mockResolvedValue(true);
        loop.autoArchive.scheduleAfterReportDone();
        expect(loop.autoArchive.pendingKind()).toBe('report-idle');

        // Pre-boot mail is ignored
        (loop.mail as any).receive.mockResolvedValueOnce([{
            id: 'pre-boot',
            fromSessionId: 'H',
            text: '[review legacy-task · attempt 1 · accepted]\nsummary  stale',
            hop: 1,
            createdAt: bootAt - 10_000,
        }]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(loop.autoArchive.pendingKind()).toBe('report-idle');

        // Post-boot mail arms accepted grace
        (loop.mail as any).receive.mockResolvedValueOnce([{
            id: 'post-boot',
            fromSessionId: 'H',
            text: '[review legacy-task · attempt 1 · accepted]\nsummary  fresh',
            hop: 1,
            createdAt: bootAt + 2_000,
        }]);
        await loop.pollNow();
        expect(loop.autoArchive.pendingKind()).toBe('accepted');
        loop.stop();
    });

    it('syncs colleague liaison with awaited persistence before ACK, dispatchAttempt localId, stop() DELETE-only isolation guard, and republish on digestPresent=false', async () => {
        vi.useFakeTimers();
        const regular = sessionWith({ summary: { text: '推进订单重构' } });
        mockLiaisonPoll.mockResolvedValueOnce({
            inboundTasks: [
                { id: 'lia_in_fail', status: 'pending_auto', dispatchAttempt: 1 },
                { id: 'lia_in_ok', status: 'approved_for_ai', dispatchAttempt: 2 },
            ],
            outboundReplies: [{ id: 'lia_out_1', status: 'answered' }],
            digestPresent: false,
            needsRepublish: true,
        });
        regular.sendUserTextMessage = vi.fn()
            .mockRejectedValueOnce(new Error('persist timeout'))
            .mockResolvedValue(undefined);
        const loop = startAgentMail(regular, 'token', () => ({ machine: 'm', engine: 'agy', title: '订单系统', path: '/work/order-svc' }));
        await vi.advanceTimersByTimeAsync(1000);
        expect(mockLiaisonPublish).toHaveBeenCalledTimes(1);
        expect(regular.sendUserTextMessage).toHaveBeenCalledWith('[liaison-in:lia_in_ok]', undefined, { localId: 'liaison-in:lia_in_ok:approved_for_ai:2' });
        expect(regular.sendUserTextMessage).toHaveBeenCalledWith('[liaison-out:lia_out_1]', undefined, { localId: 'liaison-out:lia_out_1:answered' });
        // Failed delivery MUST NOT be ACKed; succeeded deliveries ARE ACKed!
        expect(mockLiaisonAck).toHaveBeenCalledWith(['lia_in_ok'], ['lia_out_1']);

        // Because server returned digestPresent=false, next tick republishes even with identical fingerprint (P3-C)
        await loop.pollNow();
        expect(mockLiaisonPublish).toHaveBeenCalledTimes(2);

        // Switching to isolated: first revoke fails -> stop() re-checks live metadata and fires DELETE (never PUT!)
        mockLiaisonPoll.mockClear();
        mockLiaisonRevoke.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        await regular.updateMetadata((m: any) => ({ ...m, peerCollaborationIsolated: true }));
        await loop.pollNow();
        expect(mockLiaisonRevoke).toHaveBeenCalledTimes(1);
        expect(mockLiaisonPoll).not.toHaveBeenCalled();
        loop.stop();
        expect(mockLiaisonRevoke).toHaveBeenCalledTimes(2);
        expect(mockLiaisonPublish).toHaveBeenCalledTimes(2);

        // Worker revokes once on boot (P3-B) and never publishes/polls; group-bot never touches liaison at all
        mockLiaisonPublish.mockClear();
        mockLiaisonPoll.mockClear();
        mockLiaisonRevoke.mockClear();
        const worker = sessionWith({ orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 } } });
        const wLoop = startAgentMail(worker, 'token', () => ({ machine: 'm', engine: 'codex', title: 'w' }));
        await vi.advanceTimersByTimeAsync(1000);
        expect(mockLiaisonPublish).not.toHaveBeenCalled();
        expect(mockLiaisonPoll).not.toHaveBeenCalled();
        // Terminal withdrawal (including HTTP 403) must survive subsequent polls and shutdown.
        await vi.advanceTimersByTimeAsync(61_000);
        await wLoop.pollNow();
        wLoop.stop();
        expect(mockLiaisonRevoke).toHaveBeenCalledTimes(1);

        mockLiaisonRevoke.mockClear();
        const group = sessionWith({});
        const gLoop = startAgentMail(group, 'token', () => ({ machine: 'm', engine: 'agy', title: 'g' }), undefined, { isGroupBot: true });
        await vi.advanceTimersByTimeAsync(1000);
        expect(mockLiaisonPublish).not.toHaveBeenCalled();
        expect(mockLiaisonPoll).not.toHaveBeenCalled();
        expect(mockLiaisonRevoke).not.toHaveBeenCalled();
        gLoop.stop();

        // Confidential, Quick Ask, and Digital Specialist sessions never call publishDigest or revokeDigest (zero 403 spam)
        for (const meta of [
            { confidential: { mode: 'executive' } },
            { loungeQuickAsk: { mode: 'quick_ask' } },
            { specialist: { specialistId: 'sp_demo0001', runId: 'sr_1234567890ab', permissionMode: 'read-only' } },
        ]) {
            mockLiaisonPublish.mockClear();
            mockLiaisonPoll.mockClear();
            mockLiaisonRevoke.mockClear();
            const s = sessionWith(meta);
            const cLoop = startAgentMail(s, 'token', () => ({ machine: 'm', engine: 'agy', title: 'exec' }));
            await vi.advanceTimersByTimeAsync(1000);
            expect(mockLiaisonPublish).not.toHaveBeenCalled();
            expect(mockLiaisonPoll).not.toHaveBeenCalled();
            expect(mockLiaisonRevoke).not.toHaveBeenCalled();
            cLoop.stop();
            expect(mockLiaisonRevoke).not.toHaveBeenCalled();
        }
    });
});

it('releases both 404 waits only on a successful connection and unsubscribes on stop', () => {
    vi.useFakeTimers();
    const session = Object.assign(new EventEmitter(), sessionWith({}));
    const loop = startAgentMail(session, 'token', () => ({ machine: 'm', engine: 'codex', title: 'worker' }));
    session.emit('disconnect');
    expect(loop.mail.onReconnect).not.toHaveBeenCalled();
    session.emit('socket-connected');
    expect(loop.mail.onReconnect).toHaveBeenCalledOnce();
    expect(mockLiaisonReconnect).toHaveBeenCalledOnce();
    loop.stop();
    expect(session.listenerCount('socket-connected')).toBe(0);
});
