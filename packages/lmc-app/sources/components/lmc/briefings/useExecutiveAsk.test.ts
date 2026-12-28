// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    push: vi.fn(),
    navigate: vi.fn(),
    startSession: vi.fn(async (_options?: any) => false),
    createCluster: vi.fn(),
    refreshSessions: vi.fn(async () => {}),
    sendMessage: vi.fn(async (_id: string, _text: string, _options?: any) => {}),
    warm: vi.fn(async (_input?: any): Promise<any> => ({ mode: 'client_owned', sessionId: null, reused: false, ready: false })),
    context: vi.fn(async (_input?: any): Promise<any> => { throw Object.assign(new Error('404'), { status: 404 }); }),
    store: { sessions: {} as Record<string, any>, sessionMessages: {} as Record<string, any> },
    toast: vi.fn(),
    account: { canViewBriefings: true, isAdmin: false, role: 'member' as const, effectivePolicy: { modelPolicy: { workerOnlyEngines: [] } } as any },
    machine: null as any,
    draft: {
        input: 'prior draft',
        attachments: [{ id: 'a1' }],
        selectedMachineId: null as string | null,
        selectedPath: null as string | null,
        sessionType: 'simple',
        worktreeKey: null as string | null,
        agentType: 'agy',
        setMachineId: vi.fn(),
        setPath: vi.fn(),
        setSessionType: vi.fn(),
        setWorktreeKey: vi.fn(),
        setAttachments: vi.fn(),
        setInput: vi.fn(),
    },
    cluster: {
        enabled: true,
        onlineNodeCount: 2,
        totalNodeCount: 2,
        allowedEngines: ['claude', 'agy'] as string[],
        availableEngines: ['claude', 'agy'] as string[],
    },
}));

vi.mock('expo-router', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => mocks.navigate }));
vi.mock('@/hooks/useStartSessionFromDraft', () => ({
    useStartSessionFromDraft: () => ({ startSession: mocks.startSession, isStarting: false }),
}));
vi.mock('@/hooks/useNewSessionDraft', () => ({
    useNewSessionDraft: {
        getState: () => mocks.draft,
        setState: vi.fn(),
    },
}));
vi.mock('@/sync/adminSharingOverview', () => ({
    useCurrentLmcAccount: () => ({ canViewBriefings: mocks.account.canViewBriefings, isAdmin: mocks.account.isAdmin, role: mocks.account.role, effectivePolicy: mocks.account.effectivePolicy }),
    getAdminSharingOverviewSnapshot: () => ({ isAdmin: mocks.account.isAdmin, accountRole: mocks.account.role, effectivePolicy: mocks.account.effectivePolicy }),
}));
vi.mock('@/sync/ops', () => ({ sessionSetAgentModes: vi.fn() }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('expo-crypto', () => ({ randomUUID: () => `anchor-${++uuid}` }));
vi.mock('@/sync/apiBriefings', () => ({ warmBriefingQuickAsk: mocks.warm, fetchBriefingQuickAskContext: mocks.context }));
vi.mock('@/sync/apiCluster', () => ({ createClusterSession: mocks.createCluster }));
vi.mock('@/sync/machineChoices', () => ({
    collectMachineChoices: () => (mocks.machine ? [{ id: 'm1' }] : []),
    findMachineChoice: () => null,
    resolveAgentMachine: () => mocks.machine,
    resolveChoiceAgent: () => 'agy',
}));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => mocks.store },
    useAllMachines: () => [],
    useSharedCluster: () => mocks.cluster,
}));
vi.mock('@/sync/sync', () => ({
    sync: { refreshSessions: mocks.refreshSessions, sendMessage: mocks.sendMessage },
}));
vi.mock('../Toast', () => ({ showToast: mocks.toast }));
vi.mock('./loungeTheme', () => ({ isZh: () => true }));
vi.mock('@/utils/machineUtils', () => ({ isMachineOnline: (machine: any) => machine.online }));

import { closeLoungeQuickAsk, resetLoungeQuickAsk, useLoungeQuickAskStore } from './loungeQuickAskStore';
import { resolveConfidentialClusterCandidate, useBriefingQuickAskWarm, useExecutiveAsk, type ExecutiveAsk } from './useExecutiveAsk';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let uuid = 0;
const chat = (over = {}) => ({ active: true, thinking: false, seq: 4, agentState: null, ...over });
const cluster = (sessionId: string, over = {}) => ({ mode: 'cluster', sessionId, reused: false, ready: true, ...over });

describe('useExecutiveAsk', () => {
    let host: HTMLDivElement;
    let root: Root;
    let askFn: ExecutiveAsk['ask'];

    function Harness({ mode }: { mode?: 'floating' | 'navigate' }) {
        const { ask } = useExecutiveAsk({ mode });
        askFn = ask;
        return null;
    }

    beforeEach(() => {
        vi.clearAllMocks();
        resetLoungeQuickAsk();
        mocks.account.canViewBriefings = true;
        Object.assign(mocks.draft, { selectedMachineId: null, selectedPath: null, sessionType: 'simple', worktreeKey: null });
        uuid = 0;
        mocks.store.sessions = {};
        mocks.store.sessionMessages = {};
        mocks.sendMessage.mockReset().mockResolvedValue(undefined);
        mocks.createCluster.mockReset();
        mocks.warm.mockReset().mockResolvedValue({ mode: 'client_owned', sessionId: null, reused: false, ready: false });
        mocks.context.mockReset().mockRejectedValue(Object.assign(new Error('404'), { status: 404 }));
        mocks.machine = null;
        mocks.cluster.enabled = true;
        mocks.cluster.allowedEngines = ['claude', 'agy'];
        mocks.cluster.availableEngines = ['claude', 'agy'];
        mocks.account.effectivePolicy = { modelPolicy: { workerOnlyEngines: [] } };
        host = document.body.appendChild(document.createElement('div'));
        root = createRoot(host);
        act(() => { root.render(React.createElement(Harness)); });
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        host.remove();
    });

    it('opens the created cluster session and never falls back to /new if sendMessage throws', async () => {
        act(() => { root.render(React.createElement(Harness, { mode: 'navigate' })); });
        mocks.createCluster.mockResolvedValue({ sessionId: 'sess-cluster-1' });
        mocks.sendMessage.mockRejectedValueOnce(new Error('timeout'));

        let ok = false;
        await act(async () => {
            ok = await askFn('本周有哪些提效亮点？', 'hero');
        });

        expect(ok).toBe(true);
        expect(mocks.createCluster).toHaveBeenCalledWith(expect.objectContaining({ engine: 'agy', project: 'default' }));
        expect(mocks.navigate).toHaveBeenCalledWith('sess-cluster-1');
        expect(mocks.push).not.toHaveBeenCalled();
        expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error');
        expect(useLoungeQuickAskStore.getState().open).toBe(false);
    });

    it('stays in the Reading Room with a cluster chat, and keeps a first message that did not leave', async () => {
        mocks.createCluster.mockResolvedValue({ sessionId: 'c1' });
        await act(async () => { expect(await askFn('Why?\n\nContext: NO. 3', 'hero', { displayQuestion: 'Why?' })).toBe(true); });
        expect(useLoungeQuickAskStore.getState()).toMatchObject({ sessionId: 'c1', open: true, minimized: false, displayQuestion: 'Why?', unsent: null });
        expect(mocks.sendMessage).toHaveBeenCalledWith('c1', 'Why?\n\nContext: NO. 3', { clientMessageId: 'anchor-1', displayText: 'Why?' });
        mocks.createCluster.mockResolvedValue({ sessionId: 'c2' });
        mocks.sendMessage.mockRejectedValueOnce(new Error('timeout'));
        await act(async () => { expect(await askFn('Again?', 'hero')).toBe(true); });
        expect(useLoungeQuickAskStore.getState()).toMatchObject({ sessionId: 'c2', displayQuestion: 'Again?', unsent: 'Again?' });
        expect([mocks.navigate, mocks.push, mocks.toast].map((call) => call.mock.calls.length)).toEqual([0, 0, 0]);
    });

    it('stays in the Reading Room with an own computer when cluster is unavailable, and leaves other pages to the chat itself', async () => {
        mocks.cluster.enabled = false;
        mocks.machine = { id: 'm1', online: true };
        mocks.startSession.mockImplementation(async (options) => { options?.onSessionCreated?.('own-1'); return true; });
        await act(async () => { expect(await askFn('Why?\n\nContext', 'hero', { displayQuestion: 'Why?' })).toBe(true); });
        expect(mocks.startSession).toHaveBeenCalledWith({
            skipNavigate: true,
            agentOverride: 'agy',
            modelOverride: 'gemini-4-hydrogen',
            effortOverride: 'low',
            onSessionCreated: expect.any(Function),
        });
        expect(mocks.sendMessage.mock.calls).toEqual([['own-1', 'Why?\n\nContext', { clientMessageId: 'anchor-1', displayText: 'Why?' }]]);
        // The draft of the new-chat page is as it was.
        expect(mocks.draft.setInput).toHaveBeenLastCalledWith('prior draft');
        expect(useLoungeQuickAskStore.getState()).toMatchObject({ sessionId: 'own-1', open: true, displayQuestion: 'Why?' });
        expect(mocks.createCluster).not.toHaveBeenCalled();
        closeLoungeQuickAsk();
        act(() => { root.render(React.createElement(Harness, { mode: 'navigate' })); });
        await act(async () => { await askFn('Why?', 'hero'); });
        expect(mocks.startSession.mock.lastCall).toEqual([{
            agentOverride: 'agy',
            modelOverride: 'gemini-4-neon',
            effortOverride: 'high',
        }]);
        expect(useLoungeQuickAskStore.getState().open).toBe(false);
    });

    it('leaves the question on the new-chat page when nothing can take it', async () => {
        mocks.cluster.enabled = false;
        await act(async () => { expect(await askFn('Why?', 'hero')).toBe(false); });
        mocks.machine = { id: 'm1', online: true };
        mocks.startSession.mockImplementation(async () => false);
        await act(async () => { expect(await askFn('Why?', 'hero')).toBe(false); });
        expect(mocks.push.mock.calls).toEqual([['/new'], ['/new']]);
        expect(mocks.draft.setInput.mock.lastCall![0]).toContain('Why?');
        expect(useLoungeQuickAskStore.getState().open).toBe(false);
    });

    it('asks the cluster first, also for someone with a computer that is on, with the evidence of the server', async () => {
        mocks.machine = { id: 'm1', online: true };
        mocks.warm.mockResolvedValue(cluster('w1'));
        mocks.context.mockResolvedValue({ ok: true, prompt: 'EVIDENCE\nWhy?', evidenceCount: 1, sourcesUsed: ['briefing_issue'], elapsedMs: 80 });
        await act(async () => { expect(await askFn('Why?\n\nContext', 'hero', { displayQuestion: 'Why?', issueId: 'i1', focusKind: 'issue' })).toBe(true); });
        expect(mocks.warm.mock.calls).toEqual([[{ engine: 'agy' }]]);
        expect(mocks.context.mock.calls).toEqual([[{ question: 'Why?', issueId: 'i1', focusKind: 'issue', lang: 'zh' }]]);
        expect(mocks.sendMessage.mock.calls).toEqual([['w1', 'EVIDENCE\nWhy?', { clientMessageId: 'anchor-1', displayText: 'Why?' }]]);
        expect(useLoungeQuickAskStore.getState()).toMatchObject({ sessionId: 'w1', displayQuestion: 'Why?', warmSessionId: 'w1', turn: { anchorId: 'anchor-1', sentText: 'EVIDENCE\nWhy?' } });
        expect([mocks.startSession, mocks.createCluster].map((call) => call.mock.calls.length)).toEqual([0, 0]);
    });

    it('fetches the evidence while the chat is still being found, and sends the plain question without it', async () => {
        let found!: (value: any) => void;
        mocks.warm.mockReturnValue(new Promise((resolve) => { found = resolve; }));
        await act(async () => {
            const asking = askFn('Why?', 'hero');
            await Promise.resolve();
            expect([mocks.warm.mock.calls.length, mocks.context.mock.calls.length]).toEqual([1, 1]);
            found(cluster('w1'));
            await asking;
        });
        expect(mocks.sendMessage.mock.lastCall!.slice(0, 2)).toEqual(['w1', 'Why?']);
        // A document the server could not read: what the page knows of it is sent.
        mocks.context.mockResolvedValue({ ok: true, prompt: 'THIN', evidenceCount: 1, sourcesUsed: ['resources'], elapsedMs: 80 });
        await act(async () => { await askFn('Read this: long text', 'hub-r1', { displayQuestion: 'Explain it', resourceId: 'r1' }); });
        expect(mocks.sendMessage.mock.lastCall![1]).toBe('Read this: long text');
        // A question that carries all its evidence does not ask for any.
        const before = mocks.context.mock.calls.length;
        await act(async () => { await askFn('Everything', 'intel', { complete: true }); });
        expect(mocks.context.mock.calls.length).toBe(before);
    });

    it('gives a slow server three seconds for its evidence', async () => {
        vi.useFakeTimers();
        try {
            mocks.warm.mockResolvedValue(cluster('w1'));
            mocks.context.mockReturnValue(new Promise(() => {}));
            await act(async () => {
                const asking = askFn('Why?', 'hero');
                await vi.advanceTimersByTimeAsync(2_900);
                expect(mocks.sendMessage).not.toHaveBeenCalled();
                // The card is already there.
                expect(useLoungeQuickAskStore.getState().open).toBe(true);
                await vi.advanceTimersByTimeAsync(200);
                await asking;
            });
            expect(mocks.sendMessage.mock.lastCall![1]).toBe('Why?');
        } finally { vi.useRealTimers(); }
    });

    it('uses the waiting chat again without asking the server, and marks what was in it before', async () => {
        useLoungeQuickAskStore.setState({ warmSessionId: 'w1' });
        mocks.store.sessions = { w1: chat() };
        mocks.store.sessionMessages = { w1: { messages: [{ id: 'old-a', createdAt: 20 }, { id: 'old-q', createdAt: 10 }] } };
        await act(async () => { await askFn('Next?', 'hero'); });
        expect(mocks.warm).not.toHaveBeenCalled();
        expect(useLoungeQuickAskStore.getState()).toMatchObject({ sessionId: 'w1', turn: { ignoredMessageIds: ['old-a', 'old-q'], floorCreatedAt: 20 } });
        closeLoungeQuickAsk();
        expect(useLoungeQuickAskStore.getState().warmSessionId).toBe('w1');
    });

    it.each([
        ['is answering', { thinking: true }],
        ['waits for an approval', { agentState: { requests: { p1: {} } } }],
    ])('takes a new chat when the one it is given %s', async (_name, over) => {
        useLoungeQuickAskStore.setState({ warmSessionId: 'w1' });
        mocks.store.sessions = { w1: chat(over) };
        mocks.warm.mockResolvedValueOnce(cluster('w1', { reused: true })).mockResolvedValueOnce(cluster('w2'));
        await act(async () => { await askFn('Next?', 'hero'); });
        expect(mocks.warm.mock.calls).toEqual([[{ engine: 'agy' }], [{ engine: 'agy', forceNew: true }]]);
        expect(mocks.sendMessage.mock.lastCall![0]).toBe('w2');
        expect(useLoungeQuickAskStore.getState().warmSessionId).toBe('w2');
    });

    it('takes a new chat for a question right after another, and when it is told to', async () => {
        mocks.warm.mockResolvedValueOnce(cluster('w1')).mockResolvedValueOnce(cluster('w1', { reused: true })).mockResolvedValueOnce(cluster('w2')).mockResolvedValueOnce(cluster('w3'));
        mocks.store.sessions = { w1: chat(), w2: chat() };
        await act(async () => { await askFn('One?', 'hero'); });
        // Not picked up yet, so it does not say it is thinking.
        await act(async () => { await askFn('Two?', 'hero'); });
        await act(async () => { await askFn('Three?', 'hero', { forceNew: true }); });
        expect(mocks.warm.mock.calls.map(([input]) => input)).toEqual([{ engine: 'agy' }, { engine: 'agy' }, { engine: 'agy', forceNew: true }, { engine: 'agy', forceNew: true }]);
        expect(mocks.sendMessage.mock.calls.map(([id]) => id)).toEqual(['w1', 'w2', 'w3']);
    });

    it('prioritizes confidential cluster session for Reading Room executives in both floating and navigate modes even when an own computer is online', async () => {
        mocks.machine = { id: 'm1', online: true };
        mocks.createCluster.mockResolvedValue({ sessionId: 'conf-c1' });
        await act(async () => { expect(await askFn('机密战略问题', 'hero')).toBe(true); });
        expect(mocks.createCluster).toHaveBeenCalledWith(expect.objectContaining({ engine: 'agy', confidential: true }));
        expect(mocks.startSession).not.toHaveBeenCalled();

        closeLoungeQuickAsk();
        mocks.createCluster.mockResolvedValue({ sessionId: 'conf-c2' });
        act(() => { root.render(React.createElement(Harness, { mode: 'navigate' })); });
        await act(async () => { expect(await askFn('深度机密对话', 'hero')).toBe(true); });
        expect(mocks.createCluster).toHaveBeenLastCalledWith(expect.objectContaining({ engine: 'agy', confidential: true }));
        expect(mocks.startSession).not.toHaveBeenCalled();

        // P2-A: when confidential cluster launch fails or throws, NEVER silently downgrade to an unencrypted owned machine or /new
        mocks.createCluster.mockRejectedValueOnce(new Error('cluster busy'));
        mocks.toast.mockClear();
        mocks.push.mockClear();
        await act(async () => { expect(await askFn('不能降级的问题', 'hero')).toBe(false); });
        expect(mocks.startSession).not.toHaveBeenCalled();
        expect(mocks.push).not.toHaveBeenCalled();
        expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('未自动降级'), 'error');

        // Shared badge gate returns null when agy is not in allowedEngines
        expect(resolveConfidentialClusterCandidate({
            sharedCluster: { enabled: true, onlineNodeCount: 1, allowedEngines: ['claude'], availableEngines: ['claude'] } as any,
            account: { canViewBriefings: true, isAdmin: false, role: 'member' },
        })).toBeNull();
    });

    it.each([['has no cluster chat', false], ['is older', true]])('goes to the own computer when the server %s, and asks again in the same chat', async (_name, fails) => {
        if (fails) mocks.warm.mockRejectedValue(Object.assign(new Error('404'), { status: 404 }));
        mocks.cluster.enabled = false;
        mocks.machine = { id: 'm1', online: true };
        mocks.startSession.mockImplementation(async (options) => { options?.onSessionCreated?.('own-1'); return true; });
        await act(async () => { await askFn('One?', 'hero'); });
        mocks.store.sessions = { 'own-1': chat() };
        mocks.store.sessionMessages = { 'own-1': { messages: [{ kind: 'agent-event', id: 'e', createdAt: Date.now() + 5, event: { type: 'ready' } }, { kind: 'user-text', id: 'q', localId: 'anchor-1', createdAt: Date.now(), text: 'One?' }] } };
        await act(async () => { await askFn('Two?', 'hero'); });
        expect(mocks.startSession).toHaveBeenCalledOnce();
        expect(mocks.sendMessage.mock.calls.map(([id, text]) => [id, text])).toEqual([['own-1', 'One?'], ['own-1', 'Two?']]);
        mocks.store.sessions['own-1'].thinking = true;
        await act(async () => { await askFn('Three?', 'hero'); });
        expect(mocks.startSession).toHaveBeenCalledTimes(2);
        expect(mocks.createCluster).not.toHaveBeenCalled();
    });

    it('gets a chat ready once, a moment after the page is there, and says nothing when it cannot', async () => {
        vi.useFakeTimers();
        try {
            const Warm = ({ ready }: { ready: boolean }) => { useBriefingQuickAskWarm(ready); return null; };
            const draw = (ready: boolean) => act(async () => { root.render(React.createElement(Warm, { ready })); });
            const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
            await draw(false);
            await wait(2_000);
            expect(mocks.warm).not.toHaveBeenCalled();
            mocks.warm.mockResolvedValue(cluster('w1'));
            await draw(true);
            await wait(599);
            expect(mocks.warm).not.toHaveBeenCalled();
            await wait(1);
            await draw(true);
            await wait(2_000);
            expect(mocks.warm).toHaveBeenCalledOnce();
            expect(useLoungeQuickAskStore.getState()).toMatchObject({ warmSessionId: 'w1', open: false, sessionId: null });
            act(() => { root.render(null); });
            mocks.warm.mockRejectedValue(new Error('off'));
            await draw(true);
            await wait(600);
            act(() => { root.render(null); });
            mocks.cluster.enabled = false;
            const before = mocks.warm.mock.calls.length;
            await draw(true);
            await wait(2_000);
            expect(mocks.warm.mock.calls.length).toBe(before);
            expect([mocks.toast, mocks.push].map((call) => call.mock.calls.length)).toEqual([0, 0]);
        } finally { vi.useRealTimers(); }
    });

    it.each([['starts', true], ['does not start', false]])('gives the new-chat page its computer, folder, kind and branch back when the own computer %s', async (_name, starts) => {
        mocks.cluster.enabled = false;
        Object.assign(mocks.draft, { selectedMachineId: 'm9', selectedPath: '/work/app', sessionType: 'worktree', worktreeKey: 'branch-a' });
        mocks.machine = { id: 'm1', online: true };
        mocks.startSession.mockImplementation(async (options) => { if (starts) options?.onSessionCreated?.('own-1'); return starts; });
        await act(async () => { expect(await askFn('Why?', 'hero')).toBe(starts); });
        const { setMachineId, setPath, setSessionType, setWorktreeKey } = mocks.draft;
        expect([setMachineId, setPath, setSessionType, setWorktreeKey].map((set) => set.mock.lastCall)).toEqual([['m9'], ['/work/app'], ['worktree'], ['branch-a']]);
        const order = [setMachineId, setPath, setWorktreeKey].map((set) => set.mock.invocationCallOrder.at(-1)!);
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('does not ask the Reading Room for anything on behalf of somebody it would refuse', async () => {
        mocks.account.canViewBriefings = false;
        mocks.createCluster.mockResolvedValue({ sessionId: 'c1' });
        act(() => { root.render(React.createElement(Harness)); });
        await act(async () => { expect(await askFn('Why?\n\nContext', 'hub-r1', { displayQuestion: 'Why?' })).toBe(true); });
        expect([mocks.warm, mocks.context].map((call) => call.mock.calls.length)).toEqual([0, 0]);
        expect(mocks.sendMessage.mock.lastCall!.slice(0, 2)).toEqual(['c1', 'Why?\n\nContext']);
        vi.useFakeTimers();
        try {
            const Warm = () => { useBriefingQuickAskWarm(true); return null; };
            await act(async () => { root.render(React.createElement(Warm)); });
            await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
            expect(mocks.warm).not.toHaveBeenCalled();
        } finally { vi.useRealTimers(); }
    });

    it('strictly forces Gemini fastest model even when /new draft holds Codex gpt-6.1-sol and never falls back to non-Gemini engines', async () => {
        mocks.cluster.enabled = false;
        Object.assign(mocks.draft, { agentType: 'codex', modelMode: 'gpt-6.1-sol', effortLevel: 'low' });
        mocks.machine = {
            id: 'm1',
            online: true,
            metadata: {
                cliAvailability: { agy: true, codex: true },
                modelCatalogs: {
                    agy: {
                        models: [
                            { id: 'gemini-4-neon', name: 'Gemini Neon', efforts: ['low', 'medium', 'high'] },
                            { id: 'gemini-4-hydrogen', name: 'Gemini Hydrogen', efforts: ['low', 'medium', 'high'] },
                        ],
                    },
                },
            },
        };
        mocks.startSession.mockImplementation(async (options) => { options?.onSessionCreated?.('own-agy'); return true; });
        await act(async () => { expect(await askFn('解读这份报告', 'hub-1')).toBe(true); });
        expect(mocks.startSession).toHaveBeenCalledWith(expect.objectContaining({
            skipNavigate: true,
            agentOverride: 'agy',
            modelOverride: 'gemini-4-hydrogen',
            effortOverride: 'low',
        }));

        // When no owned Gemini machine exists and cluster only exposes Claude/Codex, never launch non-Gemini.
        mocks.machine = { id: 'm-codex-only', online: true, metadata: { cliAvailability: { agy: false, codex: true } } };
        mocks.cluster.allowedEngines = ['claude', 'codex'];
        mocks.cluster.availableEngines = ['claude', 'codex'];
        mocks.createCluster.mockClear();
        await act(async () => { expect(await askFn('解读这份报告', 'hub-2')).toBe(false); });
        expect(mocks.createCluster).not.toHaveBeenCalled();

        // When policy excludes Gemini models altogether, neither owned nor cluster launches run.
        const { releaseQuickAskWarmSession, resetLoungeQuickAsk } = await import('./loungeQuickAskStore');
        resetLoungeQuickAsk();
        mocks.machine = { id: 'm1', online: true, metadata: { cliAvailability: { agy: true } } };
        mocks.cluster.allowedEngines = ['claude', 'agy'];
        mocks.cluster.availableEngines = ['claude', 'agy'];
        (mocks.account as any).effectivePolicy = {
            modelPolicy: {
                allowedModels: { agy: ['claude-opus-5-5'] },
                allowedEffortLevels: ['low', 'medium'],
                modelEffortLevels: {},
                workerOnlyEngines: [],
                workerOnlyModels: {},
            },
        };
        act(() => { root.render(React.createElement(Harness)); });
        mocks.startSession.mockClear();
        mocks.createCluster.mockClear();
        await act(async () => { expect(await askFn('解读这份报告', 'hub-3')).toBe(false); });
        expect(mocks.startSession).not.toHaveBeenCalled();
        expect(mocks.createCluster).not.toHaveBeenCalled();
        mocks.account.effectivePolicy = { modelPolicy: { workerOnlyEngines: [] } };
        act(() => { root.render(React.createElement(Harness)); });

        // A session promoted to Deep Chat is never reused even if the server hands it back on warm().
        mocks.cluster.enabled = true;
        mocks.cluster.onlineNodeCount = 1;
        mocks.store.sessions.w1 = { active: true, seq: 2, metadata: { flavor: 'agy', effortLevel: 'medium' } };
        mocks.store.sessions.w2 = { active: true, seq: 0, metadata: { flavor: 'agy', effortLevel: 'low' } };
        releaseQuickAskWarmSession('w1');
        mocks.warm.mockClear();
        mocks.warm
            .mockResolvedValueOnce({ mode: 'cluster', sessionId: 'w1' })
            .mockResolvedValueOnce({ mode: 'cluster', sessionId: 'w2' });
        await act(async () => { expect(await askFn('再问一个问题', 'hub-4')).toBe(true); });
        expect(mocks.warm).toHaveBeenNthCalledWith(1, { engine: 'agy' });
        expect(mocks.warm).toHaveBeenNthCalledWith(2, { engine: 'agy', forceNew: true });
        expect(useLoungeQuickAskStore.getState().sessionId).toBe('w2');
    });
});
