import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' },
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
        expect(thumb(tree).props.style).toMatchObject({ width: 50, transform: [{ translateX: 0 }] });
        expect(segment(tree, 'a').props.style({ pressed: false }).backgroundColor).toBe('transparent');

        await act(async () => { tree.update(element('c')); });
        expect(thumb(tree).props.style).toMatchObject({ width: 60, transform: [{ translateX: 50 + 2 + 70 + 2 }] });

        // A relabelled sibling shifts the thumb even though the active segment itself never resized.
        await act(async () => { segment(tree, 'a').props.onLayout({ nativeEvent: { layout: { x: 0, width: 80 } } }); });
        expect(thumb(tree).props.style.transform).toEqual([{ translateX: 80 + 2 + 70 + 2 }]);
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
});
