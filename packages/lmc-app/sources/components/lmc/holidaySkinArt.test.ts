import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

import { holidaySkinColors, SEASONAL_SKINS } from '@/utils/lmc/seasonalSkin';
import type { SvgFactory } from './christmasSkinArt';
import { EXTENDED_HOLIDAY_SKINS, isExtendedHolidaySkin, renderHolidayFrame, renderHolidayTopper } from './holidaySkinArt';

/** Elements `react-native-svg` gets from the native factory; blur and drop shadow are Web-only. */
const NATIVE_TAGS = new Set(['g', 'path', 'circle', 'rect', 'ellipse', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath']);

describe('holiday skin art', () => {
    it('covers every holiday except the two with their own art files', () => {
        expect(SEASONAL_SKINS.filter((skin) => !isExtendedHolidaySkin(skin))).toEqual(['newyear', 'christmas']);
        expect(EXTENDED_HOLIDAY_SKINS).toHaveLength(10);
        expect(isExtendedHolidaySkin(null)).toBe(false);
    });

    it('uses only elements that react-native-svg can draw, with finite geometry and palette colors', () => {
        for (const skin of EXTENDED_HOLIDAY_SKINS) {
            for (const dark of [false, true]) {
                const colors = holidaySkinColors(skin, dark);
                const allowed = new Set<unknown>([...Object.values(colors), 'none']);
                const h: SvgFactory = (tag, props, ...children) => {
                    expect(NATIVE_TAGS.has(tag)).toBe(true);
                    for (const [key, value] of Object.entries(props ?? {})) {
                        expect(String(value)).not.toMatch(/NaN|undefined|Infinity/);
                        if (key === 'fill' || key === 'stroke' || key === 'stopColor') {
                            expect(allowed.has(value) || /^url\(#p-hol-/.test(String(value))).toBe(true);
                        }
                    }
                    return React.createElement(tag, props, ...children);
                };
                expect(renderHolidayTopper(h, skin, colors, 'p', 17)).toBeTruthy();
                for (const ringed of [true, false]) expect(renderHolidayFrame(h, skin, colors, 'p', ringed)).toBeTruthy();
            }
        }
    });

    it('keeps raw color literals out of the art and frame files', () => {
        for (const file of ['holidaySkinArtKit.tsx', 'holidaySkinArtFirstHalf.tsx', 'holidaySkinArtSecondHalf.tsx', 'holidaySkinArt.tsx', 'HolidayAvatarFrame.tsx']) {
            expect(readFileSync(join(__dirname, file), 'utf8')).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
        }
    });

    it('stops the shared motion after a few cycles, kicks it on click and switches it off on request', () => {
        const css = readFileSync(join(__dirname, '../../interaction.css'), 'utf8');
        expect(css).toMatch(/\.yulor-hol-sway \{\s*animation: yulor-hol-sway 3\.6s ease-in-out 3;/);
        expect(css).toMatch(/\.yulor-hol-twinkle \{\s*animation: yulor-hol-twinkle 3\.4s ease-in-out 3;/);
        expect(css).toContain('[data-yulor-logo-boop] .yulor-hol-sway');
        expect(css).toContain('[data-yulor-logo-boop] .yulor-hol-twinkle');
        expect(css).toMatch(/html\[data-lmc-motion="off"\] \.yulor-hol-sway,\s*html\[data-lmc-motion="off"\] \.yulor-hol-twinkle \{\s*animation: none !important;/);
        expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.yulor-hol-sway,\s*\.yulor-hol-twinkle,/);
    });
});
