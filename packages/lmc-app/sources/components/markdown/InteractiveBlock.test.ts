// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    submitInteractiveAction: vi.fn().mockResolvedValue({ delivered: true, channel: 'message' }),
    showToast: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ScrollView: ({ children }: any) => React.createElement('div', {}, children),
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
    useWindowDimensions: () => ({ width: 1024, height: 768 }),
}));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, onPress, testID, disabled }: any) =>
        React.createElement('button', { 'data-testid': testID, disabled, onClick: onPress }, children),
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => fn({ colors: {} }) },
    useUnistyles: () => ({ theme: { dark: false, colors: {} } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', {}, children) }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', t: (key: string) => key }));
vi.mock('@/constants/Typography', () => ({ Typography: { mono: () => ({}) } }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => ({ brand: '#000', onBrand: '#fff', brandInk: '#000', border: '#ccc', attention: '#f00' }) }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: mocks.showToast }));
vi.mock('@/components/lmc/workspaceBusStore', () => ({ useWorkspaceBus: { getState: () => ({ pinArtifact: vi.fn() }) } }));
vi.mock('@/sync/workspaceFeatures', () => ({ submitInteractiveAction: mocks.submitInteractiveAction }));
vi.mock('@/utils/lmc/artifactExport', () => ({ downloadStandaloneHtml: vi.fn() }));
vi.mock('@/sync/storage', () => ({
    storage: () => null,
    useSetting: () => 'on',
    useSettingMutable: () => [[], vi.fn()],
}));
vi.mock('@/sync/settings', () => ({ MAX_PINNED_MINI_APPS: 10 }));
vi.mock('@/utils/lmc/v280CopyA', () => ({ getV280CopyA: () => ({ miniApps: { save: 'Save', saved: 'Saved', limit: 'Limit' } }) }));
vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: any) => fn }));
vi.mock('./interactiveSandbox', () => ({
    SANDBOX_FLAGS: 'allow-scripts',
    isOverSandboxLimit: () => false,
    resolveInteractiveRef: () => null,
    wrapForSandbox: (html: string) => `<wrapped>${html}</wrapped>`,
    parseSandboxEvent: (data: any) => (data && data.__lmc ? data : null),
}));

import { InteractiveBlock } from './InteractiveBlock';

describe('InteractiveBlock postMessage source validation', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        vi.clearAllMocks();
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    it('ignores spoofed postMessage events and accepts only messages from its own iframe contentWindow', () => {
        act(() => {
            root.render(React.createElement(InteractiveBlock, {
                sessionId: 'sess-1',
                block: { type: 'interactive', id: 'blk-1', title: 'Demo', ref: null, html: '<p>hi</p>', closed: true },
            }));
        });

        const iframe = container.querySelector('[data-testid="interactive-frame"]') as HTMLIFrameElement;
        expect(iframe).not.toBeNull();

        const foreignIframe = document.createElement('iframe');
        document.body.appendChild(foreignIframe);
        try {
            // Spoofed events from host window, null, or foreign iframe must be ignored
            act(() => {
                window.dispatchEvent(new MessageEvent('message', {
                    source: window,
                    data: { __lmc: true, type: 'action', action: 'spoof-win', label: 'Spoof', payload: {} },
                }));
                window.dispatchEvent(new MessageEvent('message', {
                    source: null,
                    data: { __lmc: true, type: 'action', action: 'spoof-null', label: 'Spoof', payload: {} },
                }));
                window.dispatchEvent(new MessageEvent('message', {
                    source: foreignIframe.contentWindow,
                    data: { __lmc: true, type: 'action', action: 'spoof-foreign', label: 'Spoof', payload: {} },
                }));
            });
            expect(container.querySelector('[data-testid="interactive-action-confirm-bar"]')).toBeNull();

            // Authentic event from this iframe's contentWindow is accepted
            act(() => {
                window.dispatchEvent(new MessageEvent('message', {
                    source: iframe.contentWindow,
                    data: { __lmc: true, type: 'action', action: 'confirm', label: 'Confirm', payload: { ok: true } },
                }));
            });
            expect(container.querySelector('[data-testid="interactive-action-confirm-bar"]')).not.toBeNull();
        } finally {
            foreignIframe.remove();
        }
    });
});
