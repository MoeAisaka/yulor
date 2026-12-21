import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ theme: null as any }));
vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    ScrollView: 'ScrollView', View: 'View',
}));
vi.mock('react-native-reanimated', () => ({ default: { ScrollView: 'ScrollView' } }));
vi.mock('react-native-unistyles', () => ({
    // Read on every access, so one import can be drawn in each theme.
    StyleSheet: { create: (styles: any) => new Proxy({}, { get: (_target, name) => styles(env.theme, {})[name] }), hairlineWidth: 0.5 },
    useUnistyles: () => ({ theme: env.theme }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('./MobileGlass', () => ({ MobileGlassSurface: 'Glass' }));
vi.mock('./AnimatedOverlay', () => ({ AnimatedPopup: 'AnimatedPopup', LocalBlurHalo: 'Halo' }));

import { applyPersonalizationToTheme } from '@/sync/personalizationTheme';
import { personalizationDefaults } from '@/sync/personalization';
import { darkTheme, lightTheme } from '@/theme';
import { AgentInputAutocomplete } from './AgentInputAutocomplete';
import { FloatingOverlay } from './FloatingOverlay';

const h = React.createElement as any;
let tree: any;
const draw = (element: any) => { act(() => { tree = create(element); }); return Object.assign({}, ...[tree.root.findAllByType('View')[0].props.style].flat()); };
afterEach(() => { act(() => tree.unmount()); });

describe('menus over the chat on the web', () => {
    for (const chrome of ['standard', 'terminal'] as const) {
        for (const base of [lightTheme, darkTheme]) {
            it(`keep a border, a shadow and their own surface: ${chrome} ${base.dark ? 'dark' : 'light'}`, () => {
                vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
                env.theme = applyPersonalizationToTheme(base as any, { ...personalizationDefaults, chrome });
                const overlay = draw(h(FloatingOverlay, null, 'x'));
                act(() => tree.unmount());
                const list = draw(h(AgentInputAutocomplete, { suggestions: ['a', 'b'], selectedIndex: 1, onSelect: () => {}, itemHeight: 48 }));
                for (const style of [overlay, list]) {
                    expect(style.borderWidth).toBe(1);
                    expect(style.borderColor).toMatch(/^var\(--lmc-surface-border, rgba/);
                    expect(style.boxShadow).toMatch(/^var\(--lmc-elevation, /);
                    expect(style.backgroundColor).toContain(env.theme.colors.surface);
                    // On the dark canvas the menu is a step lighter than the chat behind it.
                    expect(style.backgroundColor.includes('color-mix')).toBe(base.dark);
                }
                const rows = tree.root.findAllByType('Pressable').map((row: any) => row.props.style({ pressed: false }).backgroundColor);
                expect(rows[0]).toBe('transparent');
                expect(rows[1]).toMatch(/^rgba\(/);
            });
        }
    }
});
