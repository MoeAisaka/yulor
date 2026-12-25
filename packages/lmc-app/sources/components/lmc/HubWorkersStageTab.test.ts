// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    primary: null as any,
    sessions: [] as any[],
    locked: [] as string[],
    navigate: vi.fn(),
    split: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ScrollView: ({ children }: any) => React.createElement('div', {}, children),
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => fn({}) },
    useUnistyles: () => ({ theme: { dark: false, colors: { text: '#000', textSecondary: '#555', surface: '#fff' } } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, onPress, testID }: any) => React.createElement('button', { 'data-testid': testID, onClick: onPress }, children),
}));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', {}, children) }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: ({ kind }: any) => React.createElement('i', { 'data-engine': kind }) }));
vi.mock('./SessionStatusRing', () => ({ SessionStatusRing: ({ tone }: any) => React.createElement('i', { 'data-tone': tone }) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en' }));
vi.mock('@/sync/storage', () => ({
    useSession: () => state.primary,
    useAllSessions: () => state.sessions,
    useSetting: () => state.locked,
}));
vi.mock('@/sync/sessionArchive', () => ({ isSessionArchived: (s: any) => s.metadata?.lifecycleState === 'archived' }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => state.navigate }));
vi.mock('@/utils/lmc/lockedChats', () => ({
    isSessionLocked: (id: string, locked: string[]) => locked.includes(id),
    useLockedChatsStore: (select: any) => select({ unlocked: false }),
}));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: (s: any) => s.metadata?.name ?? 'untitled' }));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({ engineKeyForSession: (s: any) => s.metadata?.flavor ?? 'other' }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({
    describeLmcSessionStatus: (s: any) => ({ tone: s.needsReply ? 'attention' : 'idle' }),
    formatElapsed: (ms: number) => `${Math.floor(ms / 1000)}s`,
}));
vi.mock('@/utils/lmc/hubWorkerActivity', () => ({ isHubWorkerWorking: (s: any, _task: unknown, archived: boolean) => !archived && s.thinking }));
vi.mock('@/utils/lmc/splitPane', () => ({ openSessionInSplitView: state.split }));

import { collectStageWorkers, HubWorkersStageTab } from './HubWorkersStageTab';
import { useWorkspaceBus } from './workspaceBusStore';

const session = (id: string, over: Record<string, any> = {}, metadata: Record<string, any> = {}) => ({
    id, active: true, presence: 'online', thinking: false, thinkingAt: 0,
    metadata: { name: id, ...metadata }, ...over,
});

describe('HubWorkersStageTab', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        root = createRoot(container);
        state.primary = session('hub', {}, {
            orchestration: { role: 'hub', workers: [{ sessionId: 'bound', duty: 'Review', model: 'fable' }], board: [] },
        });
        state.locked = [];
        state.sessions = [
            state.primary,
            session('bound', {}, { flavor: 'claude', name: '【Review】check the diff' }),
            session('worker', { thinking: true, turnLifecycle: { timing: { startedAt: Date.now() - 42_000, endedAt: null } } }, {
                orchestration: { role: 'worker', hub: { sessionId: 'hub' } },
            }),
            session('branch', { presence: 0 }, { parentSessionId: 'hub' }),
            session('side', {}, { parentSessionId: 'hub', isSideChat: true }),
            session('stranger', {}, { orchestration: { role: 'worker', hub: { sessionId: 'other' } } }),
        ];
    });
    afterEach(() => act(() => root.unmount()));

    const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

    it('collects only this session\'s workers, working first, with duty titles and timings', () => {
        const workers = collectStageWorkers(state.primary, 'hub', state.sessions);
        expect(workers.map((w) => [w.sessionId, w.state])).toEqual([['worker', 'working'], ['bound', 'idle'], ['branch', 'offline']]);
        expect(workers[0].durationMs).toBeGreaterThanOrEqual(42_000);
        expect(workers[1]).toMatchObject({ title: 'check the diff', duty: 'Review', engine: 'claude', modelLabel: 'fable', durationMs: null });
    });

    it('orders idle workers by last change, then id, however the sessions are stored', () => {
        const idle = ['b', 'a', 'c'].map((id) => session(id, { updatedAt: id === 'c' ? 9 : 5 }, { parentSessionId: 'hub' }));
        for (const list of [idle, [...idle].reverse()]) expect(collectStageWorkers(state.primary, 'hub', list as any[]).map((w) => w.sessionId)).toEqual(['c', 'a', 'b']);
    });

    it('splits beside the hub or opens the worker', () => {
        act(() => root.render(React.createElement(HubWorkersStageTab, { primarySessionId: 'hub' })));
        act(() => byTestId('stage-worker-split-bound')!.click());
        expect(state.split).toHaveBeenCalledWith('bound');
        expect(useWorkspaceBus.getState().pendingStageFocus).toMatchObject({ tab: 'session' });
        act(() => byTestId('stage-worker-open-worker')!.click());
        expect(state.navigate).toHaveBeenCalledWith('worker');
    });

    it('hides locked chats and explains an empty list', () => {
        state.locked = ['bound', 'worker', 'branch'];
        act(() => root.render(React.createElement(HubWorkersStageTab, { primarySessionId: 'hub' })));
        expect(byTestId('stage-workers-empty')).not.toBeNull();
        expect(container.textContent).toContain('No workers yet');
    });
});
