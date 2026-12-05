import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    useWindowDimensions: () => ({ width: 393, height: 852 }),
}));

import { computeAnchoredPopoverBox } from './PopoverPresence';

describe('computeAnchoredPopoverBox (visualViewport keyboard adaptation)', () => {
    it('opens upward above the composer and clamps height inside visualViewport when iOS soft keyboard is open', () => {
        // iPhone 15 Pro layout viewport 393x852; soft keyboard reduces visualViewport to 393x456
        // Composer toolbar sits at y=384, height=34 (just above keyboard).
        const box = computeAnchoredPopoverBox(
            { x: 300, y: 384, width: 34, height: 34 },
            {
                width: 393,
                height: 456,
                offsetLeft: 0,
                offsetTop: 0,
                layoutWidth: 393,
                layoutHeight: 852,
            },
            {
                preferredWidth: 470,
                preferredMaxHeight: 580,
                align: 'right',
                preferredDirection: 'up',
                margin: 12,
                gap: 10,
            },
        );

        expect(box.direction).toBe('up');
        expect(box.top).toBeUndefined();
        // Anchored strictly above the trigger button in layout-viewport bottom coords: 852 - 384 + 10 = 478
        expect(box.bottom).toBe(478);
        // Never taller than the visible area above the composer: 384 - 10 - 12 = 362
        expect(box.maxHeight).toBe(362);
        // Clamped horizontally with 12px margins
        expect(box.width).toBe(369);
        expect(box.left).toBe(12);
    });

    it('accounts for non-zero visualViewport offsetTop when Safari pans the page on focus', () => {
        const box = computeAnchoredPopoverBox(
            { x: 24, y: 420, width: 32, height: 32 },
            {
                width: 390,
                height: 420,
                offsetLeft: 0,
                offsetTop: 80,
                layoutWidth: 390,
                layoutHeight: 844,
            },
            {
                preferredWidth: 340,
                preferredMaxHeight: 440,
                align: 'left',
                preferredDirection: 'up',
                margin: 12,
                gap: 8,
            },
        );

        expect(box.direction).toBe('up');
        // Available space above anchor within visual viewport: 420 - 80 - 8 - 12 = 320
        expect(box.maxHeight).toBe(320);
        expect(box.bottom).toBe(844 - 420 + 8);
    });
});
