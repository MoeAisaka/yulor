import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (map: Record<string, any>) => map.web ?? map.default },
    View: 'View',
    Text: 'Text',
    Pressable: 'Pressable',
}));

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#ffffff',
                surfaceHigh: '#f1f5f9',
                text: '#111827',
            },
        },
    }),
}));

vi.mock('react-native-reanimated', () => ({
    default: { View: 'AnimatedView' },
    Easing: { out: (x: any) => x, cubic: (x: any) => x, bezier: () => (x: any) => x },
    ReduceMotion: { System: 'system' },
    useAnimatedStyle: (fn: () => any) => fn(),
    useDerivedValue: (fn: () => any) => ({ value: fn() }),
    withTiming: (value: any) => value,
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: 'InteractionPressable',
}));

vi.mock('@/components/StyledText', () => ({
    Text: 'Text',
}));

vi.mock('@/hooks/usePersonalizationMotion', () => ({
    usePersonalizationMotion: () => 'standard',
}));

import { SegmentedTabs, StableTabPanels } from './SegmentedTabs';

describe('SegmentedTabs Web Frame-0 layout', () => {
    it('renders exact CSS calc indicator width & offset on Frame 0 without waiting for onLayout', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(SegmentedTabs, {
                testID: 'quota-tabs',
                selected: 'ai',
                onSelect: vi.fn(),
                items: [
                    { value: 'ai', label: 'AI 额度' },
                    { value: 'traffic', label: '套餐流量' },
                ],
            }));
        });
        const indicator = tree.root.findByProps({ 'data-testid': 'quota-tabs-indicator' });
        expect(indicator.props.style.width).toBe('calc((100% - 10px) / 2)');
        expect(indicator.props.style.transform).toBe('translateX(calc(0% + 0px))');

        await act(async () => {
            tree.update(React.createElement(SegmentedTabs, {
                testID: 'quota-tabs',
                selected: 'traffic',
                onSelect: vi.fn(),
                items: [
                    { value: 'ai', label: 'AI 额度' },
                    { value: 'traffic', label: '套餐流量' },
                ],
            }));
        });
        const movedIndicator = tree.root.findByProps({ 'data-testid': 'quota-tabs-indicator' });
        expect(movedIndicator.props.style.transform).toBe('translateX(calc(100% + 4px))');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('derives concentric track and thumb borderRadius from trackRadius with safe clamping', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const items = [
            { value: 'ai', label: 'AI 额度' },
            { value: 'traffic', label: '套餐流量' },
        ];
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(SegmentedTabs, {
                testID: 'quota-tabs',
                selected: 'ai',
                onSelect: vi.fn(),
                items,
            }));
        });
        expect(tree.root.findByProps({ accessibilityRole: 'tablist' }).props.style.borderRadius).toBe(8);
        expect(tree.root.findByProps({ 'data-testid': 'quota-tabs-indicator' }).props.style.borderRadius).toBe(5);
        expect(tree.root.findAllByProps({ accessibilityRole: 'tab' })[0].props.style.borderRadius).toBe(5);

        await act(async () => {
            tree.update(React.createElement(SegmentedTabs, {
                testID: 'quota-tabs',
                selected: 'ai',
                onSelect: vi.fn(),
                items,
                trackRadius: 16,
            }));
        });
        expect(tree.root.findByProps({ accessibilityRole: 'tablist' }).props.style.borderRadius).toBe(16);
        expect(tree.root.findByProps({ 'data-testid': 'quota-tabs-indicator' }).props.style.borderRadius).toBe(13);
        expect(tree.root.findAllByProps({ accessibilityRole: 'tab' })[0].props.style.borderRadius).toBe(13);

        await act(async () => {
            tree.update(React.createElement(SegmentedTabs, {
                testID: 'quota-tabs',
                selected: 'ai',
                onSelect: vi.fn(),
                items,
                trackRadius: 40,
            }));
        });
        expect(tree.root.findByProps({ accessibilityRole: 'tablist' }).props.style.borderRadius).toBe(16);
        expect(tree.root.findByProps({ 'data-testid': 'quota-tabs-indicator' }).props.style.borderRadius).toBe(13);

        await act(async () => {
            tree.update(React.createElement(SegmentedTabs, {
                testID: 'quota-tabs',
                selected: 'ai',
                onSelect: vi.fn(),
                items,
                trackRadius: 2,
            }));
        });
        expect(tree.root.findByProps({ accessibilityRole: 'tablist' }).props.style.borderRadius).toBe(8);
        expect(tree.root.findByProps({ 'data-testid': 'quota-tabs-indicator' }).props.style.borderRadius).toBe(5);

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('keeps fitContent active tab in flow without permanent height transition so inner collapsibles never double-lag', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(StableTabPanels, {
                testID: 'quota-tab-panels',
                idPrefix: 'quota',
                selected: 'ai',
                fitContent: true,
                items: [
                    { value: 'ai', children: React.createElement('View', { testID: 'ai-body' }) },
                    { value: 'traffic', children: React.createElement('View', { testID: 'traffic-body' }) },
                ],
            }));
        });

        const container = tree.root.findByProps({ 'data-testid': 'quota-tab-panels' });
        // No permanent CSS height/transition lock at rest so inner SmoothCollapsible drives native 1:1 height
        expect(container.props.style.height).toBeUndefined();
        expect(container.props.style.transition).toBeUndefined();

        const panels = container.findAllByProps({ role: 'tabpanel' });
        expect(panels[0].props.style.position).toBe('relative');
        expect(panels[1].props.style.position).toBe('absolute');

        await act(async () => {
            tree.update(React.createElement(StableTabPanels, {
                testID: 'quota-tab-panels',
                idPrefix: 'quota',
                selected: 'traffic',
                fitContent: true,
                items: [
                    { value: 'ai', children: React.createElement('View', { testID: 'ai-body' }) },
                    { value: 'traffic', children: React.createElement('View', { testID: 'traffic-body' }) },
                ],
            }));
        });

        const nextPanels = tree.root.findByProps({ 'data-testid': 'quota-tab-panels' }).findAllByProps({ role: 'tabpanel' });
        expect(nextPanels[0].props.style.position).toBe('absolute');
        expect(nextPanels[0].props.style.transform).toBe('translateX(-100%)');
        expect(nextPanels[1].props.style.position).toBe('relative');
        expect(nextPanels[1].props.style.transform).toBe('translateX(0%)');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
