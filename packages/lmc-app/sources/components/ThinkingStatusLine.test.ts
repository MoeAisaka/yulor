import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const motion = vi.hoisted(() => ({ reduced: false, runs: [] as { from: number; to: number; duration: number }[] }));
vi.mock('react-native', () => {
    class Value { constructor(public value: number) {} setValue(value: number) { this.value = value; } }
    const animation = { start: () => {}, stop: () => {} };
    return {
        Platform: { OS: 'ios' }, View: 'View',
        AccessibilityInfo: { isReduceMotionEnabled: () => Promise.resolve(motion.reduced), addEventListener: () => ({ remove: () => {} }) },
        Animated: {
            Value, View: 'AnimatedView',
            timing: (value: Value, { toValue, duration }: any) => ({
                ...animation, start: () => { motion.runs.push({ from: value.value, to: toValue, duration }); value.value = toValue; },
            }),
            sequence: () => animation, loop: () => animation,
        },
    };
});
vi.mock('react-native-unistyles', () => ({ StyleSheet: { create: (input: any) => input({ colors: {} }) } }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ShimmerBand', () => ({ ShimmerBand: 'ShimmerBand' }));

import { STATUS_FADE_MS, ThinkingStatusLine } from './ThinkingStatusLine';

describe('the native status line', () => {
    beforeEach(() => { vi.useFakeTimers(); motion.reduced = false; motion.runs = []; });
    afterEach(() => { vi.useRealTimers(); });
    const start = async (text: string) => {
        let tree: any;
        const element = (value: string) => React.createElement(ThinkingStatusLine, { text: value, active: false });
        await act(async () => { tree = create(element(text)); });
        return {
            tree,
            update: (value: string) => act(() => tree.update(element(value))),
            texts: () => tree.root.findAllByType('Text').map((n: any) => n.props.children),
            leaving: () => tree.root.findAll((n: any) => n.type === 'AnimatedView' && n.props.testID === 'thinking-card-leaving'),
        };
    };

    it('fades the old line out over the new one coming in', async () => {
        const line = await start('First');
        expect([line.texts(), motion.runs]).toEqual([['First'], []]);
        line.update('Second');
        expect(line.texts()).toEqual(['First', 'Second']);
        expect(motion.runs).toEqual([{ from: 1, to: 0, duration: STATUS_FADE_MS }, { from: 0, to: 1, duration: STATUS_FADE_MS }]);
        const [old] = line.leaving();
        expect(old.props).toMatchObject({ pointerEvents: 'none', accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' });
        // Out of the flow, so two lines take the room of one.
        expect(old.props.style[0]).toMatchObject({ position: 'absolute', top: 0 });
        act(() => { vi.advanceTimersByTime(STATUS_FADE_MS); });
        expect([line.texts(), line.leaving()]).toEqual([['Second'], []]);
        expect(motion.runs).toHaveLength(2);
    });

    it('swaps at once when the system asks for less motion', async () => {
        motion.reduced = true;
        const line = await start('First');
        line.update('Second');
        expect([line.texts(), line.leaving(), motion.runs]).toEqual([['Second'], [], []]);
    });
});
