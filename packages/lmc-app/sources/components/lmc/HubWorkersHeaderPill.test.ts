// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
    const listeners = new Set<() => void>();
    return {
        hub: null as any,
        sessions: [] as any[],
        isZh: true,
        modalShow: vi.fn(),
        subscribe: (fn: () => void) => {
            listeners.add(fn);
            return () => listeners.delete(fn);
        },
        notify: () => {
            listeners.forEach((fn) => fn());
        },
    };
});

vi.mock('./SmoothCollapsible', () => ({ SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null), SmoothChevron: () => null }));
vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ScrollView: ({ children }: any) => React.createElement('div', {}, children),
    View: ({ children, style, testID }: any) => React.createElement('div', { 'data-testid': testID, style }, children),
    Pressable: ({ children, onPress, style, testID, title, accessibilityLabel }: any) => React.createElement(
        'button',
        {
            'data-testid': testID,
            title,
            'aria-label': accessibilityLabel,
            onClick: onPress,
            style: typeof style === 'function' ? style({ pressed: false }) : style,
        },
        children,
    ),
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, onPress, style, testID, title, accessibilityLabel }: any) => {
        const resolved = typeof style === 'function' ? style({ pressed: false }) : style;
        const pressedStyle = typeof style === 'function' ? style({ pressed: true }) : style;
        const flat = Array.isArray(resolved) ? Object.assign({}, ...resolved.filter(Boolean)) : resolved;
        const flatPressed = Array.isArray(pressedStyle) ? Object.assign({}, ...pressedStyle.filter(Boolean)) : pressedStyle;
        return React.createElement(
            'button',
            {
                'data-testid': testID,
                'data-pressed-opacity': String(flatPressed?.opacity ?? ''),
                title,
                'aria-label': accessibilityLabel,
                onClick: onPress,
                style: flat,
            },
            children,
        );
    },
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: ({ name, size, color }: any) => React.createElement('span', {
        'data-testid': 'ionicon',
        'data-name': name,
        'data-size': String(size),
        'data-color': color,
    }),
}));

vi.mock('react-native-unistyles', () => ({
    StyleSheet: {
        hairlineWidth: 1,
        create: (fn: any) => (typeof fn === 'function' ? fn({}) : fn),
    },
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#FFFFFF',
                text: '#111827',
                textSecondary: '#6B7280',
                textDestructive: '#DC2626',
                divider: '#E5E7EB',
                header: { tint: '#374151' },
                radio: { active: '#0060F0' },
            },
        },
    }),
}));

vi.mock('@/components/StyledText', () => ({
    Text: ({ children }: any) => React.createElement('span', { 'data-testid': 'styled-text' }, children),
}));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: () => null }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: state.modalShow } }));
vi.mock('@/sync/storage', () => ({
    useSession: () => React.useSyncExternalStore(state.subscribe, () => state.hub),
    useAllSessions: () => React.useSyncExternalStore(state.subscribe, () => state.sessions),
}));
vi.mock('@/sync/sessionArchive', () => ({
    isSessionArchived: (s: any) => Boolean(s?.metadata?.archived),
}));
vi.mock('@/sync/ops', () => ({ sessionAbort: vi.fn() }));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: (s: any) => s.id }));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({ engineKeyForSession: () => 'codex' }));
vi.mock('@/text', () => ({ isChineseLanguage: () => state.isZh }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: ({ children }: any) => React.createElement('div', {}, children) }));
vi.mock('./Toast', () => ({ showToast: vi.fn() }));
vi.mock('./lmcColors', () => ({
    lmcColors: () => ({ brandInk: '#0060F0', tertiary: '#6B7280', border: '#E5E7EB' }),
}));

import { HubWorkersDialog, HubWorkersHeaderPill, isHubWorkerWorking } from './HubWorkersHeaderPill';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('HubWorkersHeaderPill & isHubWorkerWorking', () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;

    afterEach(async () => {
        if (root) await act(async () => root!.unmount());
        host?.remove();
        root = null;
        host = null;
        state.modalShow.mockReset();
    });

    it('treats stale (>10m) or offline dispatched tasks on non-thinking sessions as idle instead of working', () => {
        const now = 1_000_000;
        // Thinking session is always working when unarchived
        expect(isHubWorkerWorking({ thinking: true, presence: 500_000 }, undefined, false, now)).toBe(true);
        // Fresh (<10m) dispatched task on online session is working
        expect(isHubWorkerWorking({ thinking: false, presence: 'online' }, { state: 'dispatched', updatedAt: now - 5 * 60_000 }, false, now)).toBe(true);
        // Stale (>=10m) historical dispatched task on idle non-thinking online session is NOT working
        expect(isHubWorkerWorking({ thinking: false, presence: 'online' }, { state: 'dispatched', updatedAt: now - 11 * 60_000 }, false, now)).toBe(false);
        // Fresh dispatched task on offline session (non-thinking) is NOT working
        expect(isHubWorkerWorking({ thinking: false, presence: now - 30_000 }, { state: 'dispatched', updatedAt: now - 60_000 }, false, now)).toBe(false);
        // Archived session is never working
        expect(isHubWorkerWorking({ thinking: true, presence: 'online' }, { state: 'dispatched', updatedAt: now }, true, now)).toBe(false);
    });

    it('renders a 36x36 monochrome/active icon button without header text, plus corner dot only when workingCount > 0', async () => {
        const now = Date.now();
        state.hub = {
            id: 'hub-1',
            metadata: {
                orchestration: {
                    role: 'hub',
                    workers: [{ sessionId: 'w-active' }, { sessionId: 'w-stale' }],
                    board: [
                        { counterpart: 'w-active', state: 'dispatched', updatedAt: now - 60_000, title: 'Fresh task' },
                        { counterpart: 'w-stale', state: 'dispatched', updatedAt: now - 20 * 60_000, title: 'Old task' },
                    ],
                },
            },
        };
        state.sessions = [
            { id: 'w-active', active: true, thinking: false, presence: 'online', metadata: {} },
            { id: 'w-stale', active: true, thinking: false, presence: 'online', metadata: {} },
        ];

        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root!.render(React.createElement(HubWorkersHeaderPill, { sessionId: 'hub-1' }));
        });

        const button = host.querySelector('[data-testid="hub-workers-header-pill"]') as HTMLButtonElement;
        expect(button).toBeTruthy();
        expect(button.style.width).toBe('36px');
        expect(button.style.height).toBe('36px');
        expect(button.style.borderRadius).toBe('10px');
        expect(button.getAttribute('data-pressed-opacity')).toBe('0.55');
        expect(button.getAttribute('title')).toBe('1 个执行节点工作中 · 共 2 个');
        expect(host.querySelectorAll('[data-testid="styled-text"]')).toHaveLength(0);

        const icon = host.querySelector('[data-yulor-icon="layers"]')!;
        expect(icon).toBeTruthy();
        expect(icon.getAttribute('width')).toBe('18');
        expect(icon.getAttribute('stroke')).toBe('#0060F0');

        const dot = host.querySelector('[data-testid="hub-workers-active-dot"]') as HTMLElement;
        expect(dot).toBeTruthy();

        // When all workers become idle, corner dot disappears and icon uses header.tint
        await act(async () => {
            state.sessions = [
                { id: 'w-active', active: true, thinking: false, presence: 1000, metadata: {} },
                { id: 'w-stale', active: true, thinking: false, presence: 'online', metadata: {} },
            ];
            state.notify();
        });
        expect(host.querySelector('[data-testid="hub-workers-active-dot"]')).toBeNull();
        expect(host.querySelector('[data-yulor-icon="layers"]')!.getAttribute('stroke')).toBe('#374151');
        expect(button.getAttribute('title')).toBe('0 个执行节点工作中 · 共 2 个');
    });

    it('shows only active workers by default in HubWorkersDialog and collapses archived workers behind a toggle', async () => {
        const now = Date.now();
        state.hub = {
            id: 'hub-2',
            metadata: {
                orchestration: {
                    role: 'hub',
                    workers: [
                        { sessionId: 'w-live', title: 'Live Worker' },
                        { sessionId: 'w-arch-1', title: 'Archived 1' },
                        { sessionId: 'w-arch-2', title: 'Archived 2' },
                    ],
                    board: [
                        { counterpart: 'w-live', state: 'dispatched', updatedAt: now - 30_000, title: 'Active task' },
                    ],
                },
            },
        };
        state.sessions = [
            { id: 'w-live', active: true, thinking: true, presence: 'online', metadata: {} },
            { id: 'w-arch-1', active: false, thinking: false, presence: 1000, metadata: { archived: true } },
            { id: 'w-arch-2', active: false, thinking: false, presence: 1000, metadata: { archived: true } },
        ];

        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root!.render(React.createElement(HubWorkersDialog, { hubSessionId: 'hub-2' }));
        });

        expect(host.querySelector('[data-testid="hub-worker-row-w-live"]')).toBeTruthy();
        expect(host.querySelector('[data-testid="hub-workers-archived-list"]')).toBeNull();
        expect(host.querySelector('[data-testid="hub-worker-row-w-arch-1"]')).toBeNull();

        const toggle = host.querySelector('[data-testid="hub-workers-archived-toggle"]') as HTMLButtonElement;
        expect(toggle).toBeTruthy();
        await act(async () => {
            toggle.click();
        });

        expect(host.querySelector('[data-testid="hub-workers-archived-list"]')).toBeTruthy();
        expect(host.querySelector('[data-testid="hub-worker-row-w-arch-1"]')).toBeTruthy();
        expect(host.querySelector('[data-testid="hub-worker-row-w-arch-2"]')).toBeTruthy();
    });
});
