// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
    session: {} as any,
    messages: [] as any[],
    localSettings: {
        dismissedSwitchErrors: {} as Record<string, string>,
        dismissedRefreshErrors: {} as Record<string, string>,
    },
    cancel: vi.fn(),
    clearPending: vi.fn(),
    dismissFailed: vi.fn(),
    retryRefresh: vi.fn(),
    switchEngine: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ActivityIndicator: () => null,
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
    Pressable: ({ children, testID, disabled, onPress }: any) =>
        React.createElement('button', { 'data-testid': testID, disabled, onClick: onPress }, children),
}));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, testID, disabled, onPress }: any) =>
        React.createElement('button', { 'data-testid': testID, disabled, onClick: onPress }, children),
}));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', null, children) }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { colors: { surface: '#fff', text: '#111', textSecondary: '#666', status: { error: 'red' } } } }),
    StyleSheet: { create: (fn: any) => fn({ colors: { agentEventText: '#666' } }) },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ border: '#ddd', brand: '#0060F0', onBrand: '#fff' }) }));
vi.mock('./elevation', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('./ProgressSteps', () => ({
    ProgressStepRow: ({ title, detail, tone }: any) =>
        React.createElement('div', { 'data-step': tone }, `${title}|${detail ?? ''}`),
    formatElapsed: (ms: number) => `${ms}ms`,
}));
vi.mock('@/sync/storage', () => ({
    useSession: () => mock.session,
    useSessionMessages: () => ({ messages: mock.messages }),
    useLocalSettingMutable: (key: 'dismissedSwitchErrors' | 'dismissedRefreshErrors') => [
        mock.localSettings[key],
        (next: Record<string, string>) => { mock.localSettings[key] = next; },
    ],
}));
vi.mock('@/sync/sessionConfiguration', () => ({
    cancelSessionSwitch: mock.cancel,
    clearPendingEngineModel: mock.clearPending,
    dismissFailedSessionSwitch: mock.dismissFailed,
    peekPendingEngineModel: () => null,
    retrySessionRefresh: mock.retryRefresh,
    switchSessionEngine: mock.switchEngine,
}));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import { EngineSwitchCard } from './EngineSwitchCard';

const REQUEST_TEXT = '[engine switch requested]\n[source engine: agy]\nYour user is moving this session to Codex. Before that happens, write a handoff by calling the submit_handoff tool.\nCall submit_handoff and stop.';

let root: Root;
let container: HTMLDivElement;

const makeMessage = (id = 'req-1', createdAt = 1_000) => ({
    kind: 'user-text' as const,
    id,
    localId: null,
    createdAt,
    text: REQUEST_TEXT,
});

const render = (message = makeMessage()) => act(async () => {
    root.render(React.createElement(EngineSwitchCard, { sessionId: 's1', message }));
});

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    mock.localSettings.dismissedSwitchErrors = {};
    mock.localSettings.dismissedRefreshErrors = {};
    mock.dismissFailed.mockResolvedValue('cancelled');
    const msg = makeMessage();
    mock.messages = [msg];
    mock.session = {
        id: 's1',
        active: true,
        thinking: false,
        metadata: {
            flavor: 'agy',
            host: 'win-box',
            sessionConfigState: 'error',
            sessionConfigErrorKind: 'preflight',
            sessionConfigError: '无法核验 codex 的认证或可用性，原会话已保留',
            sessionConfigRequestedAt: 1_100,
            sessionConfigUpdatedAt: 4_500,
            sessionCapabilities: { refresh: true, authentication: true, runtimeConfiguration: false, cancelRefresh: true },
        },
    };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
});

it('shows both Cancel move and Retry on failed switches, freezes elapsed time, and collapses on cancel', async () => {
    await render();
    expect(container.textContent).toContain('3500ms');
    const steps = [...container.querySelectorAll('[data-step]')].map(el => el.getAttribute('data-step'));
    expect(steps).toEqual(['done', 'done', 'failed', 'todo', 'todo']);

    const cancelBtn = container.querySelector<HTMLButtonElement>('[data-testid="engine-switch-cancel"]');
    const retryBtn = container.querySelector<HTMLButtonElement>('[data-testid="engine-switch-retry"]');
    expect(cancelBtn?.textContent).toBe('lmc.engineSwitch.cancel');
    expect(retryBtn?.textContent).toBe('lmc.engineSwitch.retry');

    await act(async () => { cancelBtn!.click(); });
    expect(mock.clearPending).toHaveBeenCalledWith('s1');
    expect(mock.dismissFailed).toHaveBeenCalledWith('s1', { target: 'codex', emitCancelledEvent: true });
    expect(mock.localSettings.dismissedSwitchErrors['s1:req-1']).toBe('1');
    expect(mock.localSettings.dismissedRefreshErrors['s1']).toBe('4500:1100:无法核验 codex 的认证或可用性，原会话已保留');

    await render();
    expect(container.textContent).toBe('lmc.engineSwitch.cancelled');

    // A later plain CLI refresh must not resurrect the dismissed switch card.
    mock.session = {
        ...mock.session,
        metadata: { ...mock.session.metadata, sessionConfigState: 'queued', sessionConfigUpdatedAt: 9_000 },
    };
    await render();
    expect(container.textContent).toBe('lmc.engineSwitch.cancelled');
});

it('shows Close and hides cleanly when dismissing an after-restart handoff timeout', async () => {
    mock.session = {
        id: 's1',
        active: true,
        thinking: false,
        metadata: {
            flavor: 'codex',
            sessionConfigState: 'applied',
            sessionConfigUpdatedAt: 5_000,
        },
    };
    await render(makeMessage('req-2', 1_000));
    const closeBtn = container.querySelector<HTMLButtonElement>('[data-testid="engine-switch-cancel"]');
    expect(closeBtn?.textContent).toBe('lmc.common.close');

    await act(async () => { closeBtn!.click(); });
    expect(mock.dismissFailed).not.toHaveBeenCalled();
    await render(makeMessage('req-2', 1_000));
    expect(container.textContent).toBe('');
});
