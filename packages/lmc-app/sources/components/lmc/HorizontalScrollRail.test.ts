import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { language } = vi.hoisted(() => ({ language: { current: 'en' } }));

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, ScrollView: 'ScrollView', View: 'View' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { surface: 'white', divider: 'gray', textSecondary: 'gray' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => language.current }));

import { computeRailOverflow, handleRailWheel, HorizontalScrollRail, normalizeWheelDelta, railStep } from './HorizontalScrollRail';

const rail = (scrollLeft = 0, scrollWidth = 800, clientWidth = 300) => ({ scrollLeft, scrollWidth, clientWidth });
const wheel = (deltaY: number, extra: Partial<{ deltaX: number; deltaMode: number; ctrlKey: boolean }> = {}) => ({
    deltaX: 0, deltaY, deltaMode: 0, ...extra, preventDefault: vi.fn(), stopPropagation: vi.fn(),
});

describe('rail wheel handling', () => {
    it('reads pixel, line and page deltas', () => {
        expect(normalizeWheelDelta(3, 0, 300)).toBe(3);
        expect(normalizeWheelDelta(3, 1, 300)).toBe(48);
        expect(normalizeWheelDelta(-1, 2, 300)).toBe(-300);
    });

    it('scrolls sideways with a plain vertical wheel and takes the event', () => {
        const node = rail();
        const event = wheel(100);
        expect(handleRailWheel(node, event)).toBe(true);
        expect(node.scrollLeft).toBe(100);
        expect(event.preventDefault).toHaveBeenCalled();
        expect(event.stopPropagation).toHaveBeenCalled();
    });

    it('follows horizontal trackpad and Shift+wheel movement', () => {
        const node = rail(200);
        handleRailWheel(node, wheel(5, { deltaX: -60 }));
        expect(node.scrollLeft).toBe(140);
        handleRailWheel(node, wheel(2, { deltaMode: 1 }));
        expect(node.scrollLeft).toBe(172);
    });

    it('stops at the ends and then lets the page have the wheel', () => {
        const node = rail(450);
        handleRailWheel(node, wheel(500));
        expect(node.scrollLeft).toBe(500);
        for (const [left, delta] of [[500, 100], [0, -100]]) {
            const end = rail(left);
            const event = wheel(delta);
            expect(handleRailWheel(end, event)).toBe(false);
            expect(end.scrollLeft).toBe(left);
            expect(event.preventDefault).not.toHaveBeenCalled();
        }
    });

    it('leaves the wheel alone when everything fits, or when zooming', () => {
        const fits = wheel(100);
        expect(handleRailWheel(rail(0, 301, 300), fits)).toBe(false);
        const zoom = wheel(100, { ctrlKey: true });
        expect(handleRailWheel(rail(), zoom)).toBe(false);
        expect(fits.preventDefault).not.toHaveBeenCalled();
        expect(zoom.preventDefault).not.toHaveBeenCalled();
    });

    it('knows which sides hide more', () => {
        expect(computeRailOverflow(rail(0, 300, 300))).toEqual({ canScrollLeft: false, canScrollRight: false });
        expect(computeRailOverflow(rail(0))).toEqual({ canScrollLeft: false, canScrollRight: true });
        expect(computeRailOverflow(rail(250))).toEqual({ canScrollLeft: true, canScrollRight: true });
        expect(computeRailOverflow(rail(499.5))).toEqual({ canScrollLeft: true, canScrollRight: false });
    });

    it('steps most of a page, and at least 160px', () => {
        expect(railStep(400)).toBe(260);
        expect(railStep(100)).toBe(160);
    });
});

describe('HorizontalScrollRail', () => {
    beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); language.current = 'en'; });
    afterEach(() => { vi.unstubAllGlobals(); });

    const mount = (size: ReturnType<typeof rail>) => {
        const listeners = new Map<string, (event?: unknown) => void>();
        const node = {
            ...size,
            children: [],
            addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
            removeEventListener: (type: string) => listeners.delete(type),
            scrollBy: vi.fn(),
        };
        let tree: any;
        act(() => {
            tree = create(React.createElement(HorizontalScrollRail, { testID: 'strip', accessibilityRole: 'tablist' }), {
                createNodeMock: (element: any) => element.type === 'ScrollView' ? node : null,
            });
        });
        const arrow = (side: string) => tree.root.findAllByProps({ testID: `rail-scroll-${side}` })[0];
        return { tree, node, listeners, arrow };
    };

    it('shows nothing extra when the content fits, and keeps the strip props', () => {
        const { tree, arrow } = mount(rail(0, 300, 300));
        expect(arrow('left')).toBeUndefined();
        expect(arrow('right')).toBeUndefined();
        expect(tree.root.findByType('ScrollView').props).toMatchObject({ testID: 'strip', accessibilityRole: 'tablist', horizontal: true });
        act(() => tree.unmount());
    });

    it('offers an arrow only on the side with more, and steps on press', () => {
        language.current = 'zh-Hans';
        const { tree, node, listeners, arrow } = mount(rail(0, 1000, 400));
        expect(arrow('left')).toBeUndefined();
        expect(arrow('right').props.accessibilityLabel).toBe('向右滚动');
        act(() => arrow('right').props.onPress());
        expect(node.scrollBy).toHaveBeenCalledWith({ left: 260, behavior: 'smooth' });

        node.scrollLeft = 600;
        act(() => listeners.get('scroll')!());
        expect(arrow('right')).toBeUndefined();
        act(() => arrow('left').props.onPress());
        expect(node.scrollBy).toHaveBeenLastCalledWith({ left: -260, behavior: 'smooth' });
        act(() => tree.unmount());
        expect(listeners.size).toBe(0);
    });
});
