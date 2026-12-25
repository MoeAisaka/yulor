// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    push: vi.fn(),
    navigate: vi.fn(),
    startSession: vi.fn(async () => false),
    createCluster: vi.fn(),
    refreshSessions: vi.fn(async () => {}),
    sendMessage: vi.fn(async () => {}),
    toast: vi.fn(),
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
    collectMachineChoices: () => [],
    findMachineChoice: () => null,
    resolveAgentMachine: () => null,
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

import { useExecutiveAsk } from './useExecutiveAsk';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('useExecutiveAsk cluster path', () => {
    let host: HTMLDivElement;
    let root: Root;
    let askFn: (q: string, k: string) => Promise<boolean>;

    function Harness() {
        const { ask } = useExecutiveAsk();
        askFn = ask;
        return null;
    }

    beforeEach(() => {
        vi.clearAllMocks();
        host = document.body.appendChild(document.createElement('div'));
        root = createRoot(host);
        act(() => { root.render(React.createElement(Harness)); });
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        host.remove();
    });

    it('opens the created cluster session and never falls back to /new if sendMessage throws', async () => {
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
    });
});
