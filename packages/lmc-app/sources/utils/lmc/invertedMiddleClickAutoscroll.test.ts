import { describe, expect, it } from 'vitest';
import {
    AUTOSCROLL_DEADZONE_PX,
    computeInvertedAutoscrollDelta,
    shouldIgnoreMiddleClickTarget,
} from './invertedMiddleClickAutoscroll';

describe('invertedMiddleClickAutoscroll', () => {
    it('stays stationary inside the deadzone and on invalid inputs', () => {
        expect(computeInvertedAutoscrollDelta(0, 16)).toBe(0);
        expect(computeInvertedAutoscrollDelta(AUTOSCROLL_DEADZONE_PX, 16)).toBe(0);
        expect(computeInvertedAutoscrollDelta(-AUTOSCROLL_DEADZONE_PX, 16)).toBe(0);
        expect(computeInvertedAutoscrollDelta(50, 0)).toBe(0);
        expect(computeInvertedAutoscrollDelta(Number.NaN, 16)).toBe(0);
    });

    it('maps downward mouse drag to negative scrollTop delta and upward drag to positive delta for inverted FlatList', () => {
        // Inverted FlatList: scrollTop=0 is visual bottom, larger scrollTop scrolls visually UP.
        // Moving mouse DOWN (dy > 0) must scroll visually DOWN -> scrollTop decreases (< 0).
        const downSlow = computeInvertedAutoscrollDelta(30, 16.667);
        const downFast = computeInvertedAutoscrollDelta(120, 16.667);
        expect(downSlow).toBeLessThan(0);
        expect(downFast).toBeLessThan(downSlow);

        // Moving mouse UP (dy < 0) must scroll visually UP -> scrollTop increases (> 0).
        const upSlow = computeInvertedAutoscrollDelta(-30, 16.667);
        const upFast = computeInvertedAutoscrollDelta(-120, 16.667);
        expect(upSlow).toBeGreaterThan(0);
        expect(upFast).toBeGreaterThan(upSlow);
        expect(Math.abs(upFast)).toBeCloseTo(Math.abs(downFast), 6);
    });

    it('caps step size on long frame stalls and extreme mouse distances', () => {
        const normal = computeInvertedAutoscrollDelta(2000, 16.667);
        const stalled = computeInvertedAutoscrollDelta(2000, 5000);
        expect(Math.abs(normal)).toBeLessThanOrEqual(48.1);
        // Capped at 64ms (~3.84x single 60Hz frame)
        expect(Math.abs(stalled)).toBeLessThanOrEqual(48 * (64 / 16.667) + 0.1);
    });

    it('skips interactive links/controls so middle-click open-in-new-tab still works', () => {
        const scrollNode = { nodeType: 1, scrollHeight: 2000, clientHeight: 600 } as unknown as HTMLElement;
        const linkEl = {
            nodeType: 1,
            closest: (sel: string) => (sel.includes('a[href]') ? ({} as Element) : null),
            scrollHeight: 20,
            clientHeight: 20,
            parentElement: scrollNode,
        } as unknown as HTMLElement;
        const plainEl = {
            nodeType: 1,
            closest: () => null,
            scrollHeight: 20,
            clientHeight: 20,
            parentElement: scrollNode,
        } as unknown as HTMLElement;

        expect(shouldIgnoreMiddleClickTarget(linkEl, scrollNode)).toBe(true);
        expect(shouldIgnoreMiddleClickTarget(plainEl, scrollNode)).toBe(false);
    });
});
