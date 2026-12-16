import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' },
    ScrollView: 'ScrollView',
    View: 'View',
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#ffffff',
                text: '#111827',
                textSecondary: '#6b7280',
                textLink: '#0060F0',
            },
        },
    }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));

import {
    SettingsSegmentedControl,
    formatMachineRoleLabel,
    isPortableRole,
    machineRoleIcon,
    machineRoleTone,
} from './settingsPrimitives';

describe('settingsPrimitives machine role helpers', () => {
    it('formats bilingual labels, tones, icons, and portability for personal/work/shared roles', () => {
        expect(formatMachineRoleLabel('personal', true)).toBe('个人机');
        expect(formatMachineRoleLabel('work', true)).toBe('工作机');
        expect(formatMachineRoleLabel('shared', true)).toBe('共用');
        expect(formatMachineRoleLabel(undefined, false)).toBe('Personal');
        expect(formatMachineRoleLabel('work', false)).toBe('Work');
        expect(formatMachineRoleLabel('shared', false)).toBe('Shared');

        expect(machineRoleTone('personal')).toBe('neutral');
        expect(machineRoleTone('work')).toBe('accent');
        expect(machineRoleTone('shared')).toBe('success');

        expect(machineRoleIcon('personal')).toBe('person-outline');
        expect(machineRoleIcon('work')).toBe('briefcase-outline');
        expect(machineRoleIcon('shared')).toBe('people-outline');

        expect(isPortableRole('personal')).toBe(false);
        expect(isPortableRole(undefined)).toBe(false);
        expect(isPortableRole('work')).toBe(true);
        expect(isPortableRole('shared')).toBe(true);
    });
});

describe('SettingsSegmentedControl', () => {
    const options = [{ value: 'a', label: 'One' }, { value: 'b', label: 'Second' }, { value: 'c', label: 'Third' }];
    const element = (value: string) => React.createElement(SettingsSegmentedControl as React.ComponentType<any>, { value, options, onChange: vi.fn(), testIDPrefix: 'seg' });
    const thumb = (tree: any) => tree.root.findAll((n: any) => n.type === 'View' && n.props.dataSet?.yulorSegmentThumb)[0];
    const segment = (tree: any, value: string) => tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.testID === `seg-${value}`)[0];

    it('marks the active segment before measurement, then slides one thumb over measured widths', async () => {
        let tree: any;
        await act(async () => { tree = create(element('a')); });
        expect(thumb(tree)).toBeUndefined();
        expect(segment(tree, 'a').props.style({ pressed: false }).backgroundColor).toBe('#ffffff');

        await act(async () => {
            for (const [value, width] of [['a', 50], ['b', 70], ['c', 60]] as const) {
                segment(tree, value).props.onLayout({ nativeEvent: { layout: { x: 0, width } } });
            }
        });
        expect(thumb(tree).props.style).toMatchObject({ width: 50, transform: 'translate3d(3px, 0, 0)' });
        expect(segment(tree, 'a').props.style({ pressed: false }).backgroundColor).toBe('transparent');

        await act(async () => { tree.update(element('c')); });
        expect(thumb(tree).props.style).toMatchObject({ width: 60, transform: `translate3d(${3 + 50 + 2 + 70 + 2}px, 0, 0)` });

        // A relabelled sibling shifts the thumb even though the active segment itself never resized.
        await act(async () => { segment(tree, 'a').props.onLayout({ nativeEvent: { layout: { x: 0, width: 80 } } }); });
        expect(thumb(tree).props.style.transform).toBe(`translate3d(${3 + 80 + 2 + 70 + 2}px, 0, 0)`);
        await act(async () => tree.unmount());
    });

    it('draws a 32px track and never changes label weight or size between states', async () => {
        let tree: any;
        await act(async () => { tree = create(element('a')); });
        expect(tree.root.findAll((n: any) => n.type === 'View')[0].props.style.height).toBe(32);
        const metrics = tree.root.findAll((n: any) => n.type === 'Text').map((n: any) => [n.props.style.fontSize, n.props.style.fontWeight]);
        expect(new Set(metrics.map(String)).size).toBe(1);
        await act(async () => tree.unmount());
    });

    it('places the thumb from the DOM in the first commit, and arms the slide one frame later', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('requestAnimationFrame', (run: () => void) => setTimeout(run, 16));
        vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
        const boxes: Record<string, { offsetLeft: number; offsetWidth: number }> = { 'seg-a': { offsetLeft: 3, offsetWidth: 50 }, 'seg-b': { offsetLeft: 55, offsetWidth: 70 }, 'seg-c': { offsetLeft: 127, offsetWidth: 60 } };
        let tree: any;
        await act(async () => { tree = create(element('b'), { createNodeMock: (node: any) => boxes[node.props.testID] ?? null }); });
        expect(thumb(tree).props.style).toMatchObject({ width: 70, transform: 'translate3d(55px, 0, 0)' });
        expect(thumb(tree).props.dataSet.armed).toBe('false');
        await act(async () => { vi.advanceTimersByTime(20); });
        expect(thumb(tree).props.dataSet.armed).toBe('true');
        await act(async () => { tree.update(element('c')); });
        expect(thumb(tree).props.style).toMatchObject({ width: 60, transform: 'translate3d(127px, 0, 0)' });
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('moves a tab strip before its pane is ready, and falls back if the pane never switches', async () => {
        let finish!: () => void;
        const ready = new Promise<void>((done) => { finish = done; });
        let loaded = false;
        void ready.then(() => { loaded = true; });
        const Pane = ({ tab }: { tab: string }) => {
            if (tab === 'b' && !loaded) throw ready;
            return React.createElement('Pane', { tab });
        };
        const App = () => {
            const [tab, setTab] = React.useState('a');
            return React.createElement(React.Suspense, { fallback: 'loading' },
                React.createElement(SettingsSegmentedControl as React.ComponentType<any>, { role: 'tab', value: tab, options, onChange: setTab, testIDPrefix: 'seg' }),
                React.createElement(Pane, { tab }));
        };
        let tree: any;
        await act(async () => { tree = create(React.createElement(App)); });
        const selected = () => options.filter((o) => segment(tree, o.value).props.accessibilityState.selected).map((o) => o.value);
        await act(async () => { segment(tree, 'b').props.onPress(); });
        expect(selected()).toEqual(['b']);
        expect(tree.root.findByType('Pane').props.tab).toBe('a');
        await act(async () => { finish(); await ready; });
        expect(selected()).toEqual(['b']);
        expect(tree.root.findByType('Pane').props.tab).toBe('b');
        await act(async () => tree.unmount());
    });

    it('shows a muted count beside the label and keeps whole labels when it scrolls', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(SettingsSegmentedControl as React.ComponentType<any>, {
                role: 'tab', scrollable: true, value: 'a', onChange: vi.fn(), testIDPrefix: 'seg',
                options: [{ value: 'a', label: 'One', count: 0 }, { value: 'b', label: 'Two', count: '3 · 2k' }, { value: 'c', label: 'Three' }],
            }));
        });
        const count = (value: string) => tree.root.findAll((n: any) => n.type === 'Text' && n.props.testID === `seg-count-${value}`)[0];
        expect(count('a').props.children).toBe(0);
        expect(count('b').props).toMatchObject({ children: '3 · 2k', style: { color: '#6b7280', fontVariant: ['tabular-nums'] } });
        expect(count('c')).toBeUndefined();
        expect(tree.root.findAllByType('ScrollView')).toHaveLength(1);
        expect(segment(tree, 'a').props).toMatchObject({ accessibilityRole: 'tab', accessibilityState: { selected: true } });
        expect(segment(tree, 'a').props.style({ pressed: false }).flexShrink).toBe(0);
        await act(async () => tree.unmount());
    });
});
