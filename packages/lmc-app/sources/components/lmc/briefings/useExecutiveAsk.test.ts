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
    sendMessage: vi.fn(async () => {}),
    toast: vi.fn(),
    machine: null as any,
    draft: {
        input: 'prior draft',
        attachments: [{ id: 'a1' }],
        selectedMachineId: null as string | null,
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
    useCurrentLmcAccount: () => ({ isAdmin: false, effectivePolicy: { modelPolicy: { workerOnlyEngines: [] } } }),
}));
vi.mock('@/sync/apiCluster', () => ({ createClusterSession: mocks.createCluster }));
vi.mock('@/sync/machineChoices', () => ({
    collectMachineChoices: () => (mocks.machine ? [{ id: 'm1' }] : []),
    findMachineChoice: () => null,
    resolveAgentMachine: () => mocks.machine,
    resolveChoiceAgent: () => 'agy',
}));
vi.mock('@/sync/storage', () => ({
    useAllMachines: () => [],
    useSharedCluster: () => mocks.cluster,
}));
vi.mock('@/sync/sync', () => ({
    sync: { refreshSessions: mocks.refreshSessions, sendMessage: mocks.sendMessage },
}));
vi.mock('../Toast', () => ({ showToast: mocks.toast }));
vi.mock('./loungeTheme', () => ({ isZh: () => true }));
vi.mock('@/utils/machineUtils', () => ({ isMachineOnline: (machine: any) => machine.online }));

import { closeLoungeQuickAsk, useLoungeQuickAskStore } from './loungeQuickAskStore';
import { useExecutiveAsk, type ExecutiveAsk } from './useExecutiveAsk';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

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
        closeLoungeQuickAsk();
        mocks.machine = null;
        mocks.cluster.enabled = true;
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
        expect(mocks.sendMessage).toHaveBeenCalledWith('c1', 'Why?\n\nContext: NO. 3');
        mocks.createCluster.mockResolvedValue({ sessionId: 'c2' });
        mocks.sendMessage.mockRejectedValueOnce(new Error('timeout'));
        await act(async () => { expect(await askFn('Again?', 'hero')).toBe(true); });
        expect(useLoungeQuickAskStore.getState()).toMatchObject({ sessionId: 'c2', displayQuestion: 'Again?', unsent: 'Again?' });
        expect([mocks.navigate, mocks.push, mocks.toast].map((call) => call.mock.calls.length)).toEqual([0, 0, 0]);
    });

    it('stays in the Reading Room with an own computer, and leaves other pages to the chat itself', async () => {
        mocks.machine = { id: 'm1', online: true };
        mocks.startSession.mockImplementation(async (options) => { options?.onSessionCreated?.('own-1'); return true; });
        await act(async () => { expect(await askFn('Why?\n\nContext', 'hero', { displayQuestion: 'Why?' })).toBe(true); });
        expect(mocks.startSession).toHaveBeenCalledWith({ skipNavigate: true, onSessionCreated: expect.any(Function) });
        expect(useLoungeQuickAskStore.getState()).toMatchObject({ sessionId: 'own-1', open: true, displayQuestion: 'Why?' });
        expect(mocks.createCluster).not.toHaveBeenCalled();
        closeLoungeQuickAsk();
        act(() => { root.render(React.createElement(Harness, { mode: 'navigate' })); });
        await act(async () => { await askFn('Why?', 'hero'); });
        expect(mocks.startSession.mock.lastCall).toEqual([]);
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
});
