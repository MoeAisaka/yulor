import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    View: 'View', ScrollView: 'ScrollView', Modal: 'RNModal', Platform: { OS: 'web' },
    useWindowDimensions: () => ({ width: 1280, height: 800 }),
}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: {} } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/ui/tokens', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));

import { MarkdownViewTableOverlay } from './MarkdownViewTableOverlay';

afterEach(() => vi.unstubAllGlobals());

describe('MarkdownViewTableOverlay', () => {
    it('closes on Escape and keeps both halves of the key from anything underneath', () => {
        const listeners: Record<string, Set<(event: any) => void>> = { keydown: new Set(), keyup: new Set() };
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('window', {
            addEventListener: (type: string, fn: any) => listeners[type].add(fn),
            removeEventListener: (type: string, fn: any) => listeners[type].delete(fn),
        });
        const onClose = vi.fn();
        const copy = { key: 'table', label: 'Copy table', state: null, run: vi.fn() };
        let tree: any;
        act(() => { tree = create(React.createElement(MarkdownViewTableOverlay, { onClose, copy, children: () => null })); });
        const key = () => ({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn() });
        const down = key();
        act(() => { for (const fn of [...listeners.keydown]) fn(down); });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(down.stopImmediatePropagation).toHaveBeenCalled();
        // The overlay is gone by the time the key comes up.
        act(() => tree.unmount());
        const up = key();
        for (const fn of [...listeners.keyup]) fn(up);
        expect(up.stopImmediatePropagation).toHaveBeenCalled();
        expect(listeners.keyup.size).toBe(0);
        expect(listeners.keydown.size).toBe(0);
    });
});
