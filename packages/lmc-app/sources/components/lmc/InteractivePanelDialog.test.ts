// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    fetchInteractivePanelHtml: vi.fn<(...args: any[]) => Promise<string | null>>(),
    submitInteractiveAction: vi.fn<(...args: any[]) => Promise<{ delivered: boolean; channel: 'rpc-awaited' | 'message' }>>(),
    showToast: vi.fn(),
    downloadStandaloneHtml: vi.fn(),
    modalShow: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ActivityIndicator: () => React.createElement('div', { 'data-testid': 'spinner' }),
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => fn({ colors: {} }) },
    useUnistyles: () => ({ theme: { dark: false, colors: {} } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, onPress, testID, disabled }: any) => React.createElement(
        'button', { 'data-testid': testID, disabled, onClick: onPress }, children,
    ),
}));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', {}, children) }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/modal', () => ({ Modal: { show: mocks.modalShow } }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brand: '#000', onBrand: '#fff', brandInk: '#000', border: '#ccc' }) }));
vi.mock('./Toast', () => ({ showToast: mocks.showToast }));
vi.mock('./UtilityDialog', () => ({
    UtilityDialog: ({ title, onClose, testID, children }: any) => React.createElement(
        'div',
        { 'data-testid': testID, 'data-title': title },
        React.createElement('button', { 'data-testid': 'utility-dialog-close', onClick: onClose }, 'close'),
        children,
    ),
}));
vi.mock('@/utils/lmc/artifactExport', () => ({ downloadStandaloneHtml: mocks.downloadStandaloneHtml }));
vi.mock('@/sync/workspaceFeatures', () => ({
    fetchInteractivePanelHtml: mocks.fetchInteractivePanelHtml,
    submitInteractiveAction: mocks.submitInteractiveAction,
}));
vi.mock('@/components/markdown/interactiveSandbox', () => ({
    SANDBOX_FLAGS: 'allow-scripts',
    wrapForSandbox: (html: string) => `<wrapped>${html}</wrapped>`,
    parseSandboxEvent: (data: any) => (data && data.__lmc ? data : null),
}));

import { InteractivePanelDialog, openInteractivePanelDialog } from './InteractivePanelDialog';

describe('InteractivePanelDialog', () => {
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

    it('renders inline HTML immediately and lets user dismiss permanently or export', () => {
        const onDismissPanel = vi.fn();
        const onClose = vi.fn();
        act(() => {
            root.render(React.createElement(InteractivePanelDialog, {
                sessionId: 'sess-1',
                panelId: 'panel-a',
                title: 'Review Panel',
                initialHtml: '<h1>Hello</h1>',
                actionsHint: 'Pick an option',
                onDismissPanel,
                onClose,
            }));
        });

        const iframe = container.querySelector('[data-testid="interactive-panel-dialog-iframe"]') as HTMLIFrameElement;
        expect(iframe).not.toBeNull();
        expect(iframe.getAttribute('srcdoc')).toBe('<wrapped><h1>Hello</h1></wrapped>');
        expect(mocks.fetchInteractivePanelHtml).not.toHaveBeenCalled();

        const exportBtn = container.querySelector('[data-testid="interactive-panel-dialog-export"]') as HTMLButtonElement;
        act(() => { exportBtn.click(); });
        expect(mocks.downloadStandaloneHtml).toHaveBeenCalledWith('Review Panel', '<h1>Hello</h1>');

        const dismissBtn = container.querySelector('[data-testid="interactive-panel-dialog-dismiss"]') as HTMLButtonElement;
        act(() => { dismissBtn.click(); });
        expect(onDismissPanel).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('loads HTML asynchronously, handles error + retry, and submits sandbox action cleanly', async () => {
        mocks.fetchInteractivePanelHtml
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce('<button>Confirm</button>');
        mocks.submitInteractiveAction.mockResolvedValueOnce({ delivered: true, channel: 'message' });
        const onDismissPanel = vi.fn();
        const onClose = vi.fn();

        await act(async () => {
            root.render(React.createElement(InteractivePanelDialog, {
                sessionId: 'sess-1',
                panelId: 'panel-a',
                title: 'Async Panel',
                onDismissPanel,
                onClose,
            }));
        });

        expect(container.querySelector('[data-testid="interactive-panel-dialog-error"]')).not.toBeNull();

        const retryBtn = container.querySelector('[data-testid="interactive-panel-dialog-retry"]') as HTMLButtonElement;
        await act(async () => { retryBtn.click(); });

        const iframe = container.querySelector('[data-testid="interactive-panel-dialog-iframe"]') as HTMLIFrameElement;
        expect(iframe).not.toBeNull();

        act(() => {
            window.dispatchEvent(new MessageEvent('message', {
                source: iframe.contentWindow,
                data: { __lmc: true, type: 'action', action: 'approve', label: 'Approve', payload: { ok: true } },
            }));
        });

        const sendBtn = container.querySelector('[data-testid="interactive-panel-dialog-action-send"]') as HTMLButtonElement;
        expect(sendBtn).not.toBeNull();

        await act(async () => { sendBtn.click(); });

        expect(mocks.submitInteractiveAction).toHaveBeenCalledWith('sess-1', {
            panelId: 'panel-a',
            action: 'approve',
            label: 'Approve',
            payload: { ok: true },
        });
        expect(onDismissPanel).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('rejects spoofed postMessage events whose source does not match the dialog iframe contentWindow', () => {
        act(() => {
            root.render(React.createElement(InteractivePanelDialog, {
                sessionId: 'sess-sec',
                panelId: 'panel-sec',
                title: 'Security Panel',
                initialHtml: '<button>OK</button>',
            }));
        });

        const foreignIframe = document.createElement('iframe');
        document.body.appendChild(foreignIframe);
        try {
            act(() => {
                window.dispatchEvent(new MessageEvent('message', {
                    source: window,
                    data: { __lmc: true, type: 'action', action: 'spoof-window', label: 'Spoof', payload: {} },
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
            expect(container.querySelector('[data-testid="interactive-panel-dialog-action-bar"]')).toBeNull();
        } finally {
            foreignIframe.remove();
        }
    });

    it('opens via Modal.show helper', () => {
        openInteractivePanelDialog({ sessionId: 'sess-2', panelId: 'p2', title: 'Mobile Panel' });
        expect(mocks.modalShow).toHaveBeenCalledTimes(1);
        expect(mocks.modalShow.mock.calls[0][0].props).toEqual({
            sessionId: 'sess-2',
            panelId: 'p2',
            title: 'Mobile Panel',
        });
    });
});
