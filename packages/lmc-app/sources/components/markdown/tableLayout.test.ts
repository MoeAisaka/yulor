import { describe, expect, it } from 'vitest';
import { computeAdaptiveTableColumnWidths } from './tableLayout';

describe('computeAdaptiveTableColumnWidths', () => {
    it('expands a 2-column key-value spec table to fill desktop container width without bloating the short label column', () => {
        // e.g. "模块" (8 half-width cells) vs long "策略方案" (120 half-width cells)
        const widths = computeAdaptiveTableColumnWidths([8, 120], 820);
        expect(widths).toHaveLength(2);
        expect(widths[0] + widths[1]).toBe(818);
        expect(widths[0]).toBeGreaterThanOrEqual(90);
        expect(widths[0]).toBeLessThanOrEqual(130);
        expect(widths[1]).toBeGreaterThan(680);
    });

    it('adapts the same 2-column table cleanly to a narrow mobile viewport without horizontal overflow', () => {
        const widths = computeAdaptiveTableColumnWidths([8, 120], 350);
        expect(widths).toHaveLength(2);
        expect(widths[0] + widths[1]).toBe(348);
        expect(widths[0]).toBeGreaterThanOrEqual(88);
        expect(widths[1]).toBeGreaterThan(220);
    });

    it('fills container width cleanly for medium 3-column comparison tables', () => {
        const widths = computeAdaptiveTableColumnWidths([14, 24, 30], 760);
        expect(widths).toHaveLength(3);
        expect(widths[0] + widths[1] + widths[2]).toBe(758);
        expect(widths[2]).toBeGreaterThan(widths[0]);
    });

    it('keeps tiny compact tables close to natural width instead of over-stretching', () => {
        const widths = computeAdaptiveTableColumnWidths([6, 8], 820);
        expect(widths[0] + widths[1]).toBeLessThan(300);
    });

    it('falls back to smooth horizontal scrolling when a wide 9-column table exceeds container width', () => {
        const widths = computeAdaptiveTableColumnWidths([14, 16, 18, 20, 18, 16, 22, 18, 20], 600);
        const total = widths.reduce((a, b) => a + b, 0);
        expect(total).toBeGreaterThan(600);
        for (const w of widths) {
            expect(w).toBeGreaterThanOrEqual(76);
            expect(w).toBeLessThanOrEqual(360);
        }
    });
});
