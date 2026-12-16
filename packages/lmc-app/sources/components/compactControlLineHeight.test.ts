import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

const { flatten } = vi.hoisted(() => {
    const fn = (style: any): any => {
        if (!style) return {};
        if (Array.isArray(style)) return Object.assign({}, ...style.map(fn));
        return style;
    };
    return { flatten: fn };
});

vi.mock('react-native', () => ({
    Text: 'RNText',
    View: 'View',
    Pressable: 'NativePressable',
    TouchableOpacity: 'NativeTouchableOpacity',
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    StyleSheet: { flatten, hairlineWidth: 1 },
}));
vi.mock('@/components/lmc/HoverTooltip', () => ({
    hideHoverTooltip: vi.fn(),
    showHoverTooltip: vi.fn(),
    updateHoverTooltipText: vi.fn(),
}));

import { InteractionPressable } from './InteractionPressable';
import { BODY_LINE_HEIGHT_RATIO, Text } from './StyledText';

describe('CompactControlTextContext and StyledText pill height parity', () => {
    it('prevents 1.75 body line-height from inflating unselected checkbox/tab/radio pills while keeping body prose untouched', () => {
        let tree!: { root: any };
        act(() => {
            tree = create(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(Text, { testID: 'prose', style: { fontSize: 16 } }, 'Body prose'),
                    React.createElement(Text, { testID: 'medium-prose', style: { fontSize: 14, fontWeight: '500' } }, 'Medium prose'),
                    React.createElement(
                        InteractionPressable,
                        { accessibilityRole: 'checkbox' },
                        React.createElement(Text, { testID: 'checkbox-unselected', style: { fontSize: 11.5 } }, 'Codex'),
                        React.createElement(Text, { testID: 'checkbox-selected', style: { fontSize: 11.5, fontWeight: '600' } }, 'Claude Code'),
                    ),
                    React.createElement(
                        InteractionPressable,
                        { accessibilityRole: 'tab' },
                        React.createElement(Text, { testID: 'tab-unselected', style: { fontSize: 13 } }, 'Tab A'),
                    ),
                    React.createElement(
                        InteractionPressable,
                        { accessibilityRole: 'button' },
                        React.createElement(Text, { testID: 'card-prose', style: { fontSize: 14 } }, 'Card paragraph'),
                    ),
                ),
            );
        });

        const lineHeightOf = (testID: string) =>
            flatten(tree.root.find((node: any) => node.type === 'RNText' && node.props.testID === testID).props.style)?.lineHeight;

        expect([28, String(BODY_LINE_HEIGHT_RATIO)]).toContain(lineHeightOf('prose'));
        expect([25, String(BODY_LINE_HEIGHT_RATIO)]).toContain(lineHeightOf('medium-prose'));
        expect([25, String(BODY_LINE_HEIGHT_RATIO)]).toContain(lineHeightOf('card-prose'));
        expect(lineHeightOf('checkbox-unselected')).toBeUndefined();
        expect(lineHeightOf('checkbox-selected')).toBeUndefined();
        expect(lineHeightOf('tab-unselected')).toBeUndefined();
    });
});
