// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    View: ({ children, style, testID }: any) => {
        const flat = Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : style;
        return React.createElement('div', { 'data-testid': testID, style: flat }, children);
    },
    Modal: ({ visible, children }: any) => (visible ? React.createElement('div', { 'data-testid': 'rn-modal' }, children) : null),
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: React.forwardRef(({ children, onPress, style, testID, title, accessibilityLabel }: any, _ref: any) => {
        const resolved = typeof style === 'function' ? style({ pressed: false }) : style;
        const flat = Array.isArray(resolved) ? Object.assign({}, ...resolved.filter(Boolean)) : resolved;
        return React.createElement(
            'button',
            {
                'data-testid': testID,
                title,
                'aria-label': accessibilityLabel,
                onClick: onPress,
                style: flat,
            },
            children,
        );
    }),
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
        create: (fn: any) => (typeof fn === 'function' ? fn({
            dark: false,
            colors: {
                surface: '#FFFFFF',
                surfacePressed: '#F3F4F6',
                text: '#111827',
                textSecondary: '#6B7280',
                header: { tint: '#374151' },
                radio: { active: '#0060F0' },
            },
        }) : fn),
    },
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#FFFFFF',
                surfacePressed: '#F3F4F6',
                text: '#111827',
                textSecondary: '#6B7280',
                header: { tint: '#374151' },
                radio: { active: '#0060F0' },
            },
        },
    }),
}));

vi.mock('@/components/StyledText', () => ({
    Text: ({ children }: any) => React.createElement('span', {}, children),
}));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('./elevation', () => ({
    lmcElevation: () => ({}),
    lmcSurfaceBorder: () => ({}),
}));
vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

import {
    buildMobileToolboxItems,
    HANDOFF_AMBER,
    MobileHeaderToolbox,
    resolveMobileToolboxDotTone,
    type MobileHeaderToolboxProps,
} from './MobileHeaderToolbox';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeProps(overrides: Partial<MobileHeaderToolboxProps> = {}): MobileHeaderToolboxProps {
    return {
        inChatSearchOpen: false,
        onToggleInChatSearch: vi.fn(),
        isSharedRestricted: false,
        previewActive: false,
        onOpenPreview: vi.fn(),
        terminalActive: false,
        terminalAwaitingHandoff: false,
        onOpenTerminal: vi.fn(),
        browserActive: false,
        browserAwaitingHandoff: false,
        onOpenBrowser: vi.fn(),
        canShowSidebar: true,
        zenMode: false,
        filesActive: false,
        onToggleFiles: vi.fn(),
        ...overrides,
    };
}

describe('MobileHeaderToolbox', () => {
    let root: Root | null = null;
    let host: HTMLDivElement | null = null;

    afterEach(async () => {
        if (root) await act(async () => root!.unmount());
        host?.remove();
        root = null;
        host = null;
    });

    it('enforces dot tone precedence: handoff > active > none and respects tool visibility gates', () => {
        expect(resolveMobileToolboxDotTone(makeProps())).toBe('none');

        // Any active visible tool triggers active tone
        expect(resolveMobileToolboxDotTone(makeProps({ inChatSearchOpen: true }))).toBe('active');
        expect(resolveMobileToolboxDotTone(makeProps({ previewActive: true }))).toBe('active');
        expect(resolveMobileToolboxDotTone(makeProps({ terminalActive: true }))).toBe('active');
        expect(resolveMobileToolboxDotTone(makeProps({ browserActive: true }))).toBe('active');
        expect(resolveMobileToolboxDotTone(makeProps({ filesActive: true, canShowSidebar: true, zenMode: false }))).toBe('active');

        // Hidden files tool does not trigger active dot; focus mode only collapses desktop left sidebar
        expect(resolveMobileToolboxDotTone(makeProps({ filesActive: true, canShowSidebar: false }))).toBe('none');
        expect(resolveMobileToolboxDotTone(makeProps({ filesActive: true, canShowSidebar: true, zenMode: true }))).toBe('active');

        // Handoff always takes precedence over active
        expect(resolveMobileToolboxDotTone(makeProps({
            inChatSearchOpen: true,
            previewActive: true,
            terminalAwaitingHandoff: true,
        }))).toBe('handoff');
        expect(resolveMobileToolboxDotTone(makeProps({
            filesActive: true,
            browserAwaitingHandoff: true,
        }))).toBe('handoff');

        // Restricted shared viewer does not get workbench active/handoff indicators
        expect(resolveMobileToolboxDotTone(makeProps({
            isSharedRestricted: true,
            terminalAwaitingHandoff: true,
            browserAwaitingHandoff: true,
            previewActive: true,
        }))).toBe('none');
        expect(resolveMobileToolboxDotTone(makeProps({
            isSharedRestricted: true,
            inChatSearchOpen: true,
        }))).toBe('active');
    });

    it('filters visible workbench tools based on isSharedRestricted, canShowSidebar, and zenMode', () => {
        // Phone default: the isolated browser is not offered proactively.
        expect(buildMobileToolboxItems(makeProps()).map((i) => i.id)).toEqual([
            'search',
            'preview',
            'terminal',
            'files',
        ]);

        expect(buildMobileToolboxItems(makeProps({ isSharedRestricted: true, canShowSidebar: false })).map((i) => i.id)).toEqual([
            'search',
        ]);

        expect(buildMobileToolboxItems(makeProps({ canShowSidebar: false })).map((i) => i.id)).toEqual([
            'search',
            'preview',
            'terminal',
        ]);

        expect(buildMobileToolboxItems(makeProps({ onOpenMarketplace: vi.fn() })).map((i) => i.id)).toEqual([
            'search',
            'preview',
            'terminal',
            'files',
            'marketplace',
        ]);

        expect(buildMobileToolboxItems(makeProps({ canShowSidebar: true, zenMode: true })).map((i) => i.id)).toEqual([
            'search',
            'preview',
            'terminal',
            'files',
        ]);

        expect(buildMobileToolboxItems(makeProps({
            onToggleViewMode: vi.fn(),
            viewModeLabel: '视图: 简洁模式',
            isConciseView: true,
        })).map((i) => ({ id: i.id, status: i.status }))).toContainEqual({
            id: 'viewMode',
            status: 'active',
        });
    });

    it('lists the isolated browser only while active, awaiting handoff, or explicitly included', () => {
        const ids = (o: Partial<MobileHeaderToolboxProps>) => buildMobileToolboxItems(makeProps(o)).map((i) => i.id);
        expect(ids({})).not.toContain('browser');
        expect(ids({ browserActive: true })).toContain('browser');
        expect(ids({ browserAwaitingHandoff: true })).toContain('browser');
        expect(ids({ includeDesktopBrowser: true })).toContain('browser');
        // Order is stable: browser sits between terminal and files.
        expect(ids({ browserActive: true })).toEqual(['search', 'preview', 'terminal', 'browser', 'files']);
        // Shared-restricted viewers never get workbench tools, even when the flags are set.
        expect(ids({ isSharedRestricted: true, browserActive: true, includeDesktopBrowser: true })).toEqual(['search', 'files']);
        const browser = buildMobileToolboxItems(makeProps({ browserAwaitingHandoff: true })).find((i) => i.id === 'browser');
        expect(browser?.status).toBe('handoff');
        expect(browser?.testID).toBe('mobile-toolbox-item-browser');
    });

    it('renders 36x36 grid-outline button with handoff amber dot, opens popover, invokes action, and closes on Escape', async () => {
        const onOpenTerminal = vi.fn();
        const props = makeProps({
            terminalAwaitingHandoff: true,
            inChatSearchOpen: true,
            onOpenTerminal,
        });

        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        await act(async () => {
            root!.render(React.createElement(MobileHeaderToolbox, props));
        });

        const button = host.querySelector('[data-testid="session-mobile-toolbox-button"]') as HTMLButtonElement;
        expect(button).toBeTruthy();
        expect(button.style.width).toBe('36px');
        expect(button.style.height).toBe('36px');
        expect(button.style.borderRadius).toBe('10px');

        const icon = button.querySelector('[data-yulor-icon="layout-grid"]')!;
        expect(icon).toBeTruthy();
        expect(icon.getAttribute('stroke')).toBe(HANDOFF_AMBER);

        const dot = host.querySelector('[data-testid="session-mobile-toolbox-dot"]') as HTMLElement;
        expect(dot).toBeTruthy();
        expect(dot.style.backgroundColor).toBe('rgb(217, 119, 6)');

        // Open popover
        await act(async () => {
            button.click();
        });
        expect(host.querySelector('[data-testid="mobile-toolbox-popover"]')).toBeTruthy();

        // Click terminal item -> closes popover (with smooth exit animation) and invokes callback
        const terminalItem = host.querySelector('[data-testid="mobile-toolbox-item-terminal"]') as HTMLButtonElement;
        expect(terminalItem).toBeTruthy();
        await act(async () => {
            terminalItem.click();
        });
        expect(onOpenTerminal).toHaveBeenCalledTimes(1);
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 180));
        });
        expect(host.querySelector('[data-testid="mobile-toolbox-popover"]')).toBeNull();

        // Re-open and close on Escape
        await act(async () => {
            button.click();
        });
        expect(host.querySelector('[data-testid="mobile-toolbox-popover"]')).toBeTruthy();
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        });
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 180));
        });
        expect(host.querySelector('[data-testid="mobile-toolbox-popover"]')).toBeNull();
    });
});
