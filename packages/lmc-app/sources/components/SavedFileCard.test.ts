import { describe, it, expect } from 'vitest';
import { computeSavedFileMenuPosition } from '@/utils/lmc/savedFileMenuPosition';

describe('computeSavedFileMenuPosition', () => {
    it('places the dropdown right-aligned below the trigger when space permits', () => {
        const pos = computeSavedFileMenuPosition(
            { x: 400, y: 200, width: 84, height: 30 },
            5,
            { width: 1280, height: 900 },
        );
        expect(pos.top).toBe(236); // 200 + 30 + 6
        expect(pos.left).toBe(260); // 400 + 84 - 224
        expect(pos.width).toBe(224);
    });

    it('flips the dropdown above the trigger near the bottom of the viewport without clipping', () => {
        const pos = computeSavedFileMenuPosition(
            { x: 400, y: 800, width: 84, height: 30 },
            6,
            { width: 1280, height: 860 },
        );
        expect(pos.top).toBeLessThan(800);
        expect(pos.top).toBeGreaterThanOrEqual(12);
    });

    it('clamps left position cleanly on narrow mobile viewports', () => {
        const pos = computeSavedFileMenuPosition(
            { x: 80, y: 300, width: 80, height: 30 },
            5,
            { width: 360, height: 780 },
        );
        expect(pos.left).toBe(12);
        expect(pos.left + pos.width).toBeLessThanOrEqual(360 - 12);
    });
});
