import { describe, expect, it } from 'vitest';
import { accentColors } from '@/sync/personalization';
import { contrastTextColor, lmcColors } from './lmcColors';

function parseHex(hex: string): [number, number, number] {
    const clean = hex.replace('#', '');
    return [
        parseInt(clean.slice(0, 2), 16),
        parseInt(clean.slice(2, 4), 16),
        parseInt(clean.slice(4, 6), 16),
    ];
}

function luminance(hex: string): number {
    const [r, g, b] = parseHex(hex).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
    const l1 = luminance(a);
    const l2 = luminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('lmcColors accessible onBrand contrast', () => {
    it('guarantees WCAG AA (>= 4.5:1) contrast for all 5 Yulor accents across light and dark modes', () => {
        const cases: Array<{ name: string; dark: boolean; textLink: string }> = [
            { name: 'dark-default-blue', dark: true, textLink: '#2B62CF' },
            ...Object.entries(accentColors).flatMap(([accent, pair]) => [
                { name: `light-${accent}`, dark: false, textLink: pair.light },
                { name: `dark-${accent}`, dark: true, textLink: pair.dark },
            ]),
        ];

        for (const item of cases) {
            const palette = lmcColors({ dark: item.dark, colors: { textLink: item.textLink } } as any);
            const ratio = contrastRatio(palette.brand, palette.onBrand);
            expect(ratio, `${item.name}: ${palette.onBrand} on ${palette.brand}`).toBeGreaterThanOrEqual(4.5);
        }
    });

    it('uses dark ink on dark-mode pastel accents and white on darker fills', () => {
        expect(contrastTextColor('#0060F0')).toBe('#FFFFFF');
        expect(contrastTextColor('#2B62CF')).toBe('#FFFFFF');
        expect(contrastTextColor('#6DD6A4')).toBe('#0D0D0D');
        expect(contrastTextColor('#BDA0FF')).toBe('#0D0D0D');
        expect(contrastTextColor('#FF9ABD')).toBe('#0D0D0D');
        expect(contrastTextColor('#EFC36C')).toBe('#0D0D0D');
    });

    it('uses translucent neutral tints when a custom light surface background is active', () => {
        const defaultLight = lmcColors({ dark: false, colors: { textLink: '#0060F0', surface: '#ffffff' } } as any);
        expect(defaultLight.subtle).toBe('#F3F3F3');
        expect(defaultLight.rowSelected).toBe('#ECECEC');
        expect(defaultLight.border).toBe('#E5E5E5');

        const terminalLight = lmcColors({
            dark: false,
            personalization: { hasCustomLightBackground: false },
            colors: { textLink: '#167047', surface: '#FAFCF9' },
        } as any);
        expect(terminalLight.subtle).toBe('#F3F3F3');
        expect(terminalLight.rowSelected).toBe('#ECECEC');
        expect(terminalLight.border).toBe('#E5E5E5');

        const customLight = lmcColors({
            dark: false,
            personalization: { hasCustomLightBackground: true },
            colors: { textLink: '#0060F0', surface: '#D7E9E1' },
        } as any);
        expect(customLight.subtle).toBe('rgba(0,0,0,0.045)');
        expect(customLight.rowSelected).toBe('rgba(0,0,0,0.08)');
        expect(customLight.border).toBe('rgba(0,0,0,0.11)');
    });
});
