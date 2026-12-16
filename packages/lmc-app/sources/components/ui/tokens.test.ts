import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import { lmcColors, lmcElevation, touchSlop, touchTarget, uiFont, uiHeight, uiMotion, uiRadius, uiSegmented, uiSpace, uiTones } from './tokens';

const theme = (dark: boolean) => ({
    dark,
    colors: { surface: dark ? '#1C1C1E' : '#FFFFFF', text: dark ? '#FFFFFF' : '#111827', textSecondary: dark ? '#A1A1AA' : '#5B6472', textLink: '#0060F0' },
}) as any;

function contrast(a: string, b: string): number {
    const lum = (hex: string) => {
        const [r, g, bl] = [1, 3, 5].map((i) => {
            const s = parseInt(hex.slice(i, i + 2), 16) / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    };
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

describe('design tokens', () => {
    it('keeps short, whole-pixel scales', () => {
        const sizes = Object.values(uiFont);
        expect(sizes).toHaveLength(7);
        for (const { fontSize, lineHeight } of sizes) {
            expect(Number.isInteger(fontSize) && Number.isInteger(lineHeight)).toBe(true);
            expect(fontSize).toBeGreaterThanOrEqual(11);
        }
        for (const scale of [uiHeight, uiRadius, uiSpace]) {
            expect(Object.values(scale)).toHaveLength(5);
            expect(Object.values(scale).every(Number.isInteger)).toBe(true);
        }
        expect(Object.keys(uiMotion)).toHaveLength(5);
        expect(uiMotion.base).toEqual({ duration: 200, easing: 'cubic-bezier(.16, 1, .3, 1)' });
    });

    it('keeps tone text readable on the surface in both themes', () => {
        expect(uiTones(theme(false)).warning.fg).toBe('#B45309');
        expect(contrast('#B45309', '#FFFFFF')).toBeGreaterThanOrEqual(5);
        for (const dark of [false, true]) {
            for (const tone of ['success', 'warning', 'danger'] as const) {
                expect(contrast(uiTones(theme(dark))[tone].fg, theme(dark).colors.surface)).toBeGreaterThanOrEqual(4.5);
            }
        }
    });

    it('re-exports the existing elevation and colour helpers', () => {
        expect(lmcElevation(theme(false), 1)).toHaveProperty('boxShadow');
        expect(lmcColors(theme(false)).brand).toBe('#0060F0');
    });

    it('fits the segmented thumb inside its track', () => {
        expect(uiSegmented.thumbHeight + uiSegmented.trackPadding * 2).toBe(uiSegmented.trackHeight);
        expect(Number.isInteger(uiSegmented.trackRadius) && Number.isInteger(uiSegmented.thumbRadius)).toBe(true);
    });

    it('grows small controls to 44px without letting packed neighbours overlap', () => {
        expect(28 + touchSlop(28) * 2).toBe(44);
        expect(touchSlop(48)).toBe(0);
        expect(touchTarget(18)).toEqual({ hitSlop: 13, dataSet: { yulorHit: 'icon' } });
        expect(touchTarget(28, 2)).toEqual({ hitSlop: { top: 8, bottom: 8, left: 1, right: 1 }, dataSet: { yulorHit: 'row' } });
    });
});
