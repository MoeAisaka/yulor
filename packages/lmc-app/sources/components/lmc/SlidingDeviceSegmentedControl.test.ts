import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    ScrollView: 'ScrollView',
    View: 'View',
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: (t: any) => any) => fn({ dark: false, colors: { surface: '#fff', text: '#000', textSecondary: '#666', status: { disconnected: '#999' } } }) },
    useUnistyles: () => ({ theme: { dark: false, colors: { surface: '#fff', text: '#000', textSecondary: '#666', status: { disconnected: '#999' } } } }),
}));
vi.mock('react-native-reanimated', () => ({
    default: { View: 'AnimatedView' },
    Easing: { out: (x: unknown) => x, cubic: 'cubic' },
    useSharedValue: (v: number) => ({ value: v }),
    useAnimatedStyle: (fn: () => unknown) => fn(),
    withTiming: (v: number) => v,
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => 'full' }));
vi.mock('@/sync/personalization', () => ({ motionDuration: (_m: unknown, ms: number) => ms }));

import {
    measureSegmentDomRect,
    resolveSlidingThumbTarget,
    shouldAnimateSlidingThumb,
} from './SlidingDeviceSegmentedControl';

describe('resolveSlidingThumbTarget', () => {
    it('positions without animating on initial mount, then animates on subsequent selection switches', () => {
        const layouts = {
            'm-win': { x: 0, width: 112 },
            'm-mini': { x: 114, width: 92 },
            'm-book': { x: 208, width: 98 },
        };

        expect(resolveSlidingThumbTarget(layouts, 'm-win', false)).toEqual({
            rect: { x: 0, width: 112 },
            animate: false,
        });

        expect(resolveSlidingThumbTarget(layouts, 'm-mini', true)).toEqual({
            rect: { x: 114, width: 92 },
            animate: true,
        });

        expect(resolveSlidingThumbTarget(layouts, 'missing', true)).toBeNull();
        expect(resolveSlidingThumbTarget({ zero: { x: 0, width: 0 } }, 'zero', true)).toBeNull();
    });
});

describe('shouldAnimateSlidingThumb', () => {
    it('animates only on actual selection changes and snaps on pure layout reflows', () => {
        expect(shouldAnimateSlidingThumb(null, 'm-win', false)).toBe(false);
        expect(shouldAnimateSlidingThumb('m-win', 'm-win', true)).toBe(false);
        expect(shouldAnimateSlidingThumb('m-win', 'm-mini', true)).toBe(true);
        expect(shouldAnimateSlidingThumb('m-win', null, true)).toBe(false);
    });
});

describe('measureSegmentDomRect', () => {
    it('uses offsetLeft/offsetWidth relative to the content container when sibling insertion shifts x without changing width', () => {
        const container = { getBoundingClientRect: () => ({ left: 12, width: 420 }) };
        const shiftedTab = {
            offsetParent: container,
            offsetLeft: 178,
            offsetWidth: 112,
            getBoundingClientRect: () => ({ left: 190, width: 112 }),
        };

        expect(measureSegmentDomRect(shiftedTab, container)).toEqual({ x: 178, width: 112 });
    });

    it('falls back to relative getBoundingClientRect diff when offsetParent differs and stays accurate under horizontal scroll', () => {
        const container = { getBoundingClientRect: () => ({ left: -38, width: 420 }) };
        const scrolledTab = {
            offsetParent: {},
            offsetLeft: 0,
            offsetWidth: 112,
            getBoundingClientRect: () => ({ left: 140, width: 112 }),
        };

        expect(measureSegmentDomRect(scrolledTab, container)).toEqual({ x: 178, width: 112 });
        expect(measureSegmentDomRect(null, container)).toBeNull();
        expect(measureSegmentDomRect({ offsetParent: container, offsetLeft: 0, offsetWidth: 0 }, container)).toBeNull();
    });
});
