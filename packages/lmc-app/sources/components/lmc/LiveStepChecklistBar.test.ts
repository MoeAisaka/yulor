import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    View: 'View',
    Platform: { OS: 'web', select: (m: any) => m.web ?? m.default },
}));
vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}), mono: () => ({}) },
}));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#FFFFFF',
                surfaceHigh: '#F8FAFC',
                divider: '#E5E7EB',
                text: '#111827',
                textSecondary: '#6B7280',
                textLink: '#0060F0',
                textDestructive: '#DC2626',
                status: { connected: '#16A34A', connecting: '#0060F0', disconnected: '#9CA3AF' },
            },
        },
    }),
}));
vi.mock('./SmoothCollapsible', () => ({
    SmoothCollapsible: ({ children, expanded }: any) => React.createElement('SmoothCollapsible', { expanded }, children),
    SmoothChevron: (props: any) => React.createElement('SmoothChevron', props),
}));

import { LiveStepChecklistBar } from './LiveStepChecklistBar';

describe('LiveStepChecklistBar', () => {
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    });

    it('renders sculpted card with SVG header ring, active step highlight, connected rows, and toggles collapse cleanly', async () => {
        const checklist = {
            sourceId: 'step-1',
            sourceTool: 'update_steps' as const,
            steps: [
                { title: 'Inspect Track 1 spec and Binance API', status: 'done' as const },
                { title: 'Build BTCUSDT 60/40 paper runner', status: 'in_progress' as const },
                { title: 'Verify parity and run self-tests', status: 'pending' as const },
            ],
            completedCount: 1,
            totalCount: 3,
            inProgressStep: { title: 'Build BTCUSDT 60/40 paper runner', status: 'in_progress' as const },
            allTerminal: false,
            hasFailed: false,
        };

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LiveStepChecklistBar, { checklist }));
        });

        expect(tree.root.findAllByProps({ testID: 'live-step-checklist-bar' })).toHaveLength(1);
        const headerRing = tree.root.findByProps({ testID: 'live-step-header-ring' });
        // A still arc that shows the same 1/3 as the counter.
        expect(headerRing.props.dataSet).toBeUndefined();
        const arc = headerRing.findAllByType('Circle')[1].props;
        const length = Number(arc.strokeDasharray.split(' ')[0]);
        expect(1 - arc.strokeDashoffset / length).toBeCloseTo(1 / 3, 5);
        expect(tree.root.findAll((node: any) => node.props?.dataSet?.yulorStepPulse === 'true')).toHaveLength(1);
        expect(tree.root.findByProps({ testID: 'live-step-checklist-counter' }).children.join('')).toBe('1/3');
        expect(tree.root.findAllByProps({ testID: 'live-step-row-0' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'live-step-row-1' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'live-step-row-2' })).toHaveLength(1);
        const rowsContainer = tree.root.findByProps({ testID: 'live-step-checklist-rows' });
        expect(rowsContainer.props.style.gap).toBe(6);

        const allText = () => tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join(' ');
        expect(allText()).toContain('任务进度');
        expect(allText()).toContain('进行中');

        // Collapse switches header title to the active step
        const toggle = tree.root.findByProps({ testID: 'live-step-checklist-toggle' });
        await act(async () => {
            toggle.props.onPress();
        });
        expect(toggle.props.accessibilityState).toEqual({ expanded: false });
        expect(allText()).toContain('Build BTCUSDT 60/40 paper runner');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('renders completed state cleanly with green checkmark ring and 3/3 counter', async () => {
        const checklist = {
            sourceId: 'step-2',
            sourceTool: 'update_steps' as const,
            steps: [
                { title: 'Step A', status: 'done' as const },
                { title: 'Step B', status: 'done' as const },
                { title: 'Step C', status: 'done' as const },
            ],
            completedCount: 3,
            totalCount: 3,
            inProgressStep: null,
            allTerminal: true,
            hasFailed: false,
        };

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LiveStepChecklistBar, { checklist, defaultCollapsed: true }));
        });

        expect(tree.root.findByProps({ testID: 'live-step-checklist-counter' }).children.join('')).toBe('3/3');
        const allText = () => tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join(' ');
        expect(allText()).toContain('任务进度 · 已完成');

        // Keep Web boxShadow tight so AgentWorkGroupView's overflow: hidden never clips a dark smudge band below the card
        const card = tree.root.findByProps({ testID: 'live-step-checklist-bar' });
        const flatStyles = Array.isArray(card.props.style) ? card.props.style : [card.props.style];
        const shadow = flatStyles.map((s: any) => s?.boxShadow).filter(Boolean).join(' ');
        expect(shadow).toContain('0 1px 2px');
        expect(shadow).not.toContain('20px');
        expect(shadow).not.toContain('24px');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('settles unfinished in_progress steps into static stopped (superseded) or paused (latest idle) states when active is false', async () => {
        const checklist = {
            sourceId: 'step-interrupted',
            sourceTool: 'update_steps' as const,
            steps: [
                { title: 'Step 1 done', status: 'done' as const },
                { title: 'Step 2 interrupted', status: 'in_progress' as const },
                { title: 'Step 3 pending', status: 'pending' as const },
            ],
            completedCount: 1,
            totalCount: 3,
            inProgressStep: { title: 'Step 2 interrupted', status: 'in_progress' as const },
            allTerminal: false,
            hasFailed: false,
        };

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LiveStepChecklistBar, { checklist, active: false, superseded: true }));
        });

        const headerRing = tree.root.findByProps({ testID: 'live-step-header-ring' });
        expect(headerRing.props.dataSet).toBeUndefined();
        const pulsingNodes = tree.root.findAll((node: any) => node.props?.dataSet?.yulorStepPulse === 'true');
        expect(pulsingNodes).toHaveLength(0);

        const allText = () => tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join(' ');
        expect(allText()).toContain('任务进度 · 已中止');
        expect(allText()).toContain('已中止');
        expect(allText()).not.toContain('进行中');

        await act(async () => tree.unmount());

        // Latest turn yielding for a background timer/check (not superseded by a newer user message)
        await act(async () => {
            tree = create(React.createElement(LiveStepChecklistBar, { checklist, active: false, superseded: false }));
        });
        expect(tree.root.findByProps({ testID: 'live-step-header-ring' }).props.dataSet).toBeUndefined();
        expect(tree.root.findAll((node: any) => node.props?.dataSet?.yulorStepPulse === 'true')).toHaveLength(0);
        expect(allText()).toContain('任务进度 · 待继续');
        expect(allText()).toContain('待继续');
        expect(allText()).not.toContain('已中止');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
