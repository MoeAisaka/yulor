// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => {
    const View = React.forwardRef<HTMLDivElement, any>(({ testID, children, style, collapsable: _c, accessibilityRole, onLayout: _ol, dataSet, ...rest }, ref) =>
        React.createElement('div', { ref, 'data-testid': testID, role: accessibilityRole, ...(dataSet?.yulorCollapsible ? { 'data-collapsed': dataSet.collapsed } : {}), ...(dataSet?.yulorPopover ? { 'data-popover': `${dataSet.state} ${dataSet.origin} ${dataSet.dir}` } : {}), ...rest }, children),
    );
    return {
        Platform: { OS: 'web' },
        View,
        Modal: ({ visible, children }: any) => (visible ? React.createElement('div', null, children) : null),
        useWindowDimensions: () => ({ width: 1280, height: 800 }),
    };
});

vi.mock('react-native-reanimated', () => ({
    default: { View: 'AnimatedView' },
    Easing: { out: (fn: unknown) => fn, cubic: (value: number) => value },
    useSharedValue: (value: unknown) => ({ value }),
    useAnimatedStyle: (fn: () => unknown) => fn(),
    withTiming: (value: unknown) => value,
}));
vi.mock('@expo/vector-icons', () => ({
    Ionicons: ({ name }: any) => React.createElement('span', { 'data-icon': name }),
}));

vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => fn({ colors: { text: '#111', textSecondary: '#666', surface: '#fff', surfacePressed: '#eee', divider: '#ddd' } }) },
    useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#666', surface: '#fff', surfacePressed: '#eee', divider: '#ddd' } } }),
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ testID, onPress, children, accessibilityLabel, accessibilityRole, accessibilityState, tooltip }: any) =>
        React.createElement(
            'button',
            {
                type: 'button',
                'data-testid': testID,
                'aria-label': accessibilityLabel,
                'aria-expanded': accessibilityState?.expanded,
                'aria-selected': accessibilityState?.selected,
                role: accessibilityRole,
                title: tooltip,
                onClick: onPress,
            },
            children,
        ),
}));

vi.mock('@/components/StyledText', () => ({
    Text: ({ children }: any) => React.createElement('span', null, children),
}));

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
}));

vi.mock('./lmcColors', () => ({
    lmcColors: () => ({
        brand: '#0060F0',
        brandSoft: 'rgba(0,96,240,0.1)',
        brandInk: '#0050CC',
        attention: '#F59E0B',
        subtle: '#F3F4F6',
        tertiary: '#9CA3AF',
    }),
    withAlpha: (color: string, alpha: number) => `${color}/${alpha}`,
}));

vi.mock('./elevation', () => ({
    lmcElevation: () => ({}),
    lmcSurfaceBorder: () => ({}),
}));

import { SessionStatusFilterBar } from './SessionStatusFilterBar';

describe('SessionStatusFilterBar sort integration', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    /** Runs the 135ms exit to its end. */
    const settle = () => act(() => { vi.advanceTimersByTime(200); });

    it('renders sort button next to status filter and selects sort modes via portal popover', () => {
        const onChange = vi.fn();
        const onSortChange = vi.fn();

        act(() => {
            root.render(React.createElement(SessionStatusFilterBar, {
                value: 'all',
                counts: { all: 5, starred: 2, ready: 3, attention: 1, working: 1 },
                onChange,
                sortMode: 'manual',
                onSortChange,
            }));
        });

        const sortTrigger = container.querySelector<HTMLButtonElement>('[data-testid="session-list-sort-trigger"]');
        const filterTrigger = container.querySelector<HTMLButtonElement>('[data-testid="session-status-filter-trigger"]');
        expect(sortTrigger).not.toBeNull();
        expect(filterTrigger).not.toBeNull();

        act(() => {
            sortTrigger!.click();
        });

        const sortMenu = document.body.querySelector('[data-testid="session-list-sort-menu"]');
        expect(sortMenu).not.toBeNull();
        expect(sortMenu!.getAttribute('data-popover')).toBe('entering top-right down');
        act(() => { vi.advanceTimersByTime(60); });
        expect(sortMenu!.getAttribute('data-popover')).toBe('open top-right down');
        expect(document.body.querySelector('[data-testid="session-status-filter-menu"]')).toBeNull();

        const recentOpt = document.body.querySelector<HTMLButtonElement>('[data-testid="session-list-sort-option-recent"]');
        expect(recentOpt).not.toBeNull();
        act(() => {
            recentOpt!.click();
        });

        expect(onSortChange).toHaveBeenCalledExactlyOnceWith('recent');
        // Fades out where it was instead of vanishing, and takes no more clicks meanwhile.
        expect(sortMenu!.getAttribute('data-popover')).toBe('closing top-right down');
        settle();
        expect(document.body.querySelector('[data-testid="session-list-sort-menu"]')).toBeNull();
    });

    it('keeps filter and sort popovers mutually exclusive and supports keyboard Escape/Enter', () => {
        const onChange = vi.fn();
        const onSortChange = vi.fn();

        act(() => {
            root.render(React.createElement(SessionStatusFilterBar, {
                value: 'all',
                counts: { all: 2, starred: 1, ready: 2, attention: 0, working: 0 },
                onChange,
                sortMode: 'recent',
                onSortChange,
            }));
        });

        const filterTrigger = container.querySelector<HTMLButtonElement>('[data-testid="session-status-filter-trigger"]')!;
        const sortTrigger = container.querySelector<HTMLButtonElement>('[data-testid="session-list-sort-trigger"]')!;
        expect(sortTrigger.getAttribute('aria-label')).toContain('最近活跃');

        act(() => { filterTrigger.click(); });
        expect(document.body.querySelector('[data-testid="session-status-filter-menu"]')).not.toBeNull();

        // Clicking sort trigger while filter menu is open switches directly to sort menu
        act(() => { sortTrigger.click(); });
        expect(document.body.querySelector('[data-testid="session-status-filter-menu"]')).toBeNull();
        expect(document.body.querySelector('[data-testid="session-list-sort-menu"]')).not.toBeNull();

        // ArrowDown from index 0 ('recent') -> index 1 ('newest'), then Enter
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        });
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        });
        expect(onSortChange).toHaveBeenCalledExactlyOnceWith('newest');
        settle();
        expect(document.body.querySelector('[data-testid="session-list-sort-menu"]')).toBeNull();

        // Re-open and close with Escape
        act(() => { sortTrigger.click(); });
        expect(document.body.querySelector('[data-testid="session-list-sort-menu"]')).not.toBeNull();
        act(() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
        settle();
        expect(document.body.querySelector('[data-testid="session-list-sort-menu"]')).toBeNull();
    });

    it('opens and closes at once when motion is off', () => {
        document.documentElement.setAttribute('data-lmc-motion', 'off');
        act(() => {
            root.render(React.createElement(SessionStatusFilterBar, { value: 'all', counts: { all: 1, starred: 0, ready: 1, attention: 0, working: 0 }, onChange: vi.fn() }));
        });
        const trigger = container.querySelector<HTMLButtonElement>('[data-testid="session-status-filter-trigger"]')!;
        act(() => { trigger.click(); });
        expect(document.body.querySelector('[data-testid="session-status-filter-menu"]')!.getAttribute('data-popover')).toBe('open top-right down');
        act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        expect(document.body.querySelector('[data-testid="session-status-filter-menu"]')).toBeNull();
        document.documentElement.removeAttribute('data-lmc-motion');
    });

    it('omits sort trigger when onSortChange is not provided', () => {
        act(() => {
            root.render(React.createElement(SessionStatusFilterBar, {
                value: 'all',
                counts: { all: 1, starred: 0, ready: 1, attention: 0, working: 0 },
                onChange: vi.fn(),
            }));
        });
        expect(container.querySelector('[data-testid="session-list-sort-trigger"]')).toBeNull();
    });

    it('renders one unified toolbar row and adds the removable filter pill only while filtered', () => {
        const onChange = vi.fn();
        const render = (value: 'all' | 'ready') => act(() => {
            root.render(React.createElement(SessionStatusFilterBar, {
                value,
                counts: { all: 5, starred: 1, ready: 3, attention: 1, working: 1 },
                onChange,
                sortMode: 'manual',
                onSortChange: vi.fn(),
                leading: React.createElement('div', { 'data-testid': 'session-list-view-switcher' }),
                extraActions: React.createElement('button', { 'data-testid': 'session-list-add-project' }),
            }));
        });
        render('all');
        const bar = container.querySelector('[data-testid="session-status-filter-bar"]')!;
        expect(bar.querySelector('[data-testid="session-list-view-switcher"]')).not.toBeNull();
        const buttons = Array.from(bar.querySelectorAll('button')).map((b) => b.getAttribute('data-testid'));
        expect(buttons).toEqual(['session-list-add-project', 'session-status-filter-trigger', 'session-list-sort-trigger']);
        // No second row (and no "All" label) while unfiltered.
        expect(container.querySelector('[data-testid="session-status-filter-pill"]')).toBeNull();
        expect(container.querySelector('[data-testid="session-status-filter-label"]')).toBeNull();
        expect(container.querySelector('[data-testid="session-status-filter-clear"]')).toBeNull();

        render('ready');
        const pill = container.querySelector('[data-testid="session-status-filter-pill"]')!;
        expect(pill).not.toBeNull();
        expect(pill.textContent).toContain('3');
        act(() => { pill.querySelector<HTMLButtonElement>('[data-testid="session-status-filter-label"]')!.click(); });
        expect(document.body.querySelector('[data-testid="session-status-filter-menu"]')).not.toBeNull();
        act(() => { pill.querySelector<HTMLButtonElement>('[data-testid="session-status-filter-clear"]')!.click(); });
        expect(onChange).toHaveBeenCalledWith('all');
    });

    it('unfolds the filter pill and folds it away still naming the filter it cleared', () => {
        const render = (value: 'all' | 'ready') => act(() => {
            root.render(React.createElement(SessionStatusFilterBar, {
                value, counts: { all: 5, starred: 1, ready: 3, attention: 1, working: 1 }, onChange: vi.fn(), leading: React.createElement('i'),
            }));
        });
        const fold = () => container.querySelector('[data-collapsed]');
        const pill = () => container.querySelector('[data-testid="session-status-filter-pill"]');
        render('all');
        expect(fold()).toBeNull();
        render('ready');
        expect(fold()!.getAttribute('data-collapsed')).toBe('true');
        act(() => { vi.advanceTimersByTime(60); });
        expect(fold()!.getAttribute('data-collapsed')).toBe('false');
        const named = pill()!.textContent;
        render('all');
        expect(fold()!.getAttribute('data-collapsed')).toBe('true');
        expect(pill()!.textContent).toBe(named);
        act(() => { vi.advanceTimersByTime(300); });
        expect(pill()).toBeNull();
    });
});

