import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ missions: [] as unknown[], poll: 0 }));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: true, colors: { surface: '#111', text: '#fff', textSecondary: '#999', textLink: '#60a5fa' } } }) }));
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060f0', dark: '#60a5fa' } } }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { mono: () => ({}) } }));
vi.mock('@/sync/missionsStore', () => ({ useMissions: (poll: number) => { store.poll = poll; return { missions: store.missions, loaded: true, failed: false }; } }));
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop() }));

import { MissionsHubButton } from './MissionsHubButton';

const waiting = { status: 'awaiting_approval', pendingApproval: { grantState: 'pending' } };
const running = { status: 'running' };

describe('MissionsHubButton', () => {
    beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });

    const render = async (missions: unknown[]) => {
        store.missions = missions;
        const onOpen = vi.fn();
        let tree: any;
        await act(async () => { tree = create(React.createElement(MissionsHubButton, { testID: 'm', onOpen, size: 28, rowGap: 2, style: {} })); });
        return { onOpen, button: tree.root.findByType('Pressable'), icon: tree.root.findByType('Ionicons').props.name, has: (id: string) => tree.root.findAllByProps({ testID: id }).length > 0, text: tree.root.findAllByType('Text').map((n: any) => n.children.join('')) };
    };

    it('is a plain labelled button with a full-height touch area, and passes no press event on', async () => {
        const { button, icon, has, onOpen } = await render([{ status: 'completed' }]);
        expect(button.props).toMatchObject({ accessibilityLabel: 'tabMissions', tooltip: 'tabMissions', hitSlop: { top: 8, bottom: 8 } });
        expect(icon).toBe('rocket-outline');
        expect([has('m-pending'), has('m-running')]).toEqual([false, false]);
        button.props.onPress({ nativeEvent: {} });
        expect(onOpen).toHaveBeenCalledWith();
        expect(store.poll).toBeGreaterThanOrEqual(60_000);
    });

    it('counts approvals first and only hints at running missions', async () => {
        const pending = await render([waiting, waiting, running]);
        expect(pending.text).toEqual(['2']);
        expect(pending.button.props.accessibilityLabel).toBe('tabMissions · statusAwaitingApproval (2)');
        expect([pending.has('m-pending'), pending.has('m-running')]).toEqual([true, false]);
        expect((await render(Array.from({ length: 12 }, () => waiting))).text).toEqual(['9+']);
        const active = await render([running]);
        expect([active.has('m-pending'), active.has('m-running')]).toEqual([false, true]);
        expect(active.text).toEqual([]);
    });

    it('sits right after the clock in both headers, and each opens its own tab', () => {
        const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf8');
        for (const [file, prefix] of [['../SidebarView.tsx', 'sidebar'], ['./FloatingSessionDrawer.tsx', 'drawer']]) {
            const source = read(file);
            const order = ['routines', 'missions', 'reflect'].map((name) => source.indexOf(`testID="${prefix}-${name}-button"`));
            expect(order[0], file).toBeGreaterThan(0);
            expect([...order].sort((a, b) => a - b), file).toEqual(order);
        }
        const dialog = read('./ScheduledRoutinesDialog.tsx');
        expect(dialog).toContain("initialTab = 'mine'");
        expect(dialog).toMatch(/openScheduledRoutines\(\) \{[^}]*props: \{\}/);
        expect(dialog).toMatch(/openMissionsHub\(\) \{\s*openMissionsDashboard\(\);/);
        expect(dialog).toContain("props: { initialTab: 'missions', focusMissionId }");
    });
});
