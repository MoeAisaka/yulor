// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    session: {
        metadata: {
            livePreview: {
                id: 'preview-main',
                title: 'Local Dev App',
                url: 'http://127.0.0.1:3000/',
                status: 'running',
                viewport: { width: 1280, height: 800, preset: 'desktop' as const },
                startedAt: 1,
                updatedAt: 1,
                revision: 1,
                hasManagedProcess: false,
            },
        },
        shared: false,
        accessActions: ['send'],
    } as any,
    inspectSessionPreview: vi.fn().mockResolvedValue(null),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ActivityIndicator: () => React.createElement('div', { 'data-testid': 'spinner' }),
    Image: () => React.createElement('img'),
    ScrollView: ({ children }: any) => React.createElement('div', {}, children),
    TextInput: (props: any) => React.createElement('input', { value: props.value, onChange: () => {} }),
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
}));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, onPress, testID, accessibilityLabel }: any) =>
        React.createElement('button', { 'data-testid': testID, 'aria-label': accessibilityLabel, onClick: onPress }, children),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#fff',
                surfaceHigh: '#f5f5f5',
                divider: '#ddd',
                text: '#111',
                textSecondary: '#666',
            },
        },
    }),
}));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', {}, children) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/sync/storage', () => ({ useSession: () => mocks.session }));
vi.mock('@/sync/workspaceFeatures', () => ({
    findElementAtPoint: () => null,
    inspectSessionPreview: mocks.inspectSessionPreview,
    sendPreviewVisualFeedback: vi.fn(),
    startSessionPreview: vi.fn(),
    stopSessionPreview: vi.fn(),
}));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brand: '#000', onBrand: '#fff', border: '#ccc' }) }));
vi.mock('./PaneToolbar', () => ({
    PANE_CONTROL_GAP: 6,
    PANE_CONTROL_SIZE: 28,
    PaneIconButton: () => null,
    PaneToolbarRow: ({ children }: any) => React.createElement('div', {}, children),
    paneControlFrame: {},
    paneControlText: {},
    paneControlTouch: {},
}));
vi.mock('./Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: ({ children }: any) => React.createElement('div', {}, children) }));

import { isOwnOriginPreview, LivePreviewPane } from './LivePreviewPane';

describe('LivePreviewPane iframe sandboxing', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        container.remove();
    });

    it('renders preview iframe with sandbox and no-referrer policy while preserving localhost URLs', async () => {
        await act(async () => {
            root.render(React.createElement(LivePreviewPane, { sessionId: 'sess-preview' }));
        });

        const modeToggle = Array.from(container.querySelectorAll('button'))
            .find((btn) => btn.textContent?.includes('lmc.workspace.previewModeInspect'));
        expect(modeToggle).toBeTruthy();

        await act(async () => {
            modeToggle!.click();
        });

        const iframe = container.querySelector('iframe');
        expect(iframe).not.toBeNull();
        expect(iframe!.getAttribute('src')).toBe('http://127.0.0.1:3000/');
        expect(iframe!.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-same-origin allow-modals allow-downloads');
        expect(iframe!.getAttribute('referrerpolicy')).toBe('no-referrer');
    });

    it('never frames a page of this very site', async () => {
        const preview = mocks.session.metadata.livePreview;
        const local = preview.url;
        preview.url = `${window.location.origin}/session/a`;
        try {
            await act(async () => { root.render(React.createElement(LivePreviewPane, { sessionId: 'sess-preview' })); });
            await act(async () => { Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent?.includes('lmc.workspace.previewModeInspect'))!.click(); });
            expect(container.querySelector('iframe')).toBeNull();
            expect(container.querySelector('[data-testid="live-preview-own-origin"]')?.textContent).toContain('lmc.workspace.previewOwnOrigin');
        } finally { preview.url = local; }
    });

    it('compares origins the way a browser does', () => {
        const own = 'https://app.example';
        for (const url of ['https://app.example/x', 'HTTPS://APP.EXAMPLE:443', 'https://u:p@app.example/', 'https://app.example\\@evil.example/']) expect(isOwnOriginPreview(url, own), url).toBe(true);
        for (const url of ['http://app.example/', 'https://app.example:8443/', 'https://app.example.evil.example/', 'https://app.example@evil.example/', 'about:blank', '']) expect(isOwnOriginPreview(url, own), url).toBe(false);
    });
});
