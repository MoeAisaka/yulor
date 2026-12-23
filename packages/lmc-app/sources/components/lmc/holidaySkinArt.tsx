/**
 * Entry point for the full-year holiday art: picks the motif file for a skin and hands it a
 * scoped drawing context. Christmas and New Year keep their own files (`christmasSkinArt.tsx`,
 * `newYearSkinArt.tsx`).
 */
import * as React from 'react';
import { Platform } from 'react-native';
import type { ExtendedHolidaySkin, HolidaySkinPalette, SeasonalSkin } from '@/utils/lmc/seasonalSkin';
import { resolveSvgFactory, type SvgFactory } from './christmasSkinArt';
import { createCtx, type HolidayArt, type HolidayFrameGeometry } from './holidaySkinArtKit';
import { FIRST_HALF_ART } from './holidaySkinArtFirstHalf';
import { SECOND_HALF_ART } from './holidaySkinArtSecondHalf';

export { HOLIDAY_FRAME_VIEWBOX, HOLIDAY_TOPPER_VIEWBOX, type HolidayFrameGeometry } from './holidaySkinArtKit';

const HOLIDAY_ART: Record<ExtendedHolidaySkin, HolidayArt> = { ...FIRST_HALF_ART, ...SECOND_HALF_ART };

export const EXTENDED_HOLIDAY_SKINS = Object.keys(HOLIDAY_ART) as ExtendedHolidaySkin[];

export function isExtendedHolidaySkin(skin: SeasonalSkin | null | undefined): skin is ExtendedHolidaySkin {
    return skin != null && Object.prototype.hasOwnProperty.call(HOLIDAY_ART, skin);
}

/** Ornament layers in logo user space; `idPrefix` must be unique per rendered logo. */
export function renderHolidayTopper(h: SvgFactory, skin: ExtendedHolidaySkin, colors: HolidaySkinPalette, idPrefix: string, rx: number): React.ReactElement | null {
    return HOLIDAY_ART[skin].topper(createCtx(h, colors, idPrefix, skin), rx);
}

const geometryCache = new Map<string, HolidayFrameGeometry>();

/**
 * Pure frame geometry in the 36-unit avatar box. The drawing reads the same marks, so `audit`
 * (tips and extents of every ornament) proves the bottom-right update dot stays clear.
 */
export function holidayFrameGeometry(skin: ExtendedHolidaySkin, ringed: boolean): HolidayFrameGeometry {
    const key = `${skin}:${ringed}`;
    let geometry = geometryCache.get(key);
    if (!geometry) {
        geometry = HOLIDAY_ART[skin].geometry(ringed);
        geometryCache.set(key, geometry);
    }
    return geometry;
}

export function renderHolidayFrame(h: SvgFactory, skin: ExtendedHolidaySkin, colors: HolidaySkinPalette, idPrefix: string, ringed: boolean): React.ReactElement | null {
    return HOLIDAY_ART[skin].frame(createCtx(h, colors, idPrefix, skin), ringed, holidayFrameGeometry(skin, ringed));
}

/** Tiny per-holiday emblem for the 10-click pill. */
export const HolidayStarGlyph = React.memo(function HolidayStarGlyph({ size = 10, skin, colors }: {
    size?: number;
    skin: ExtendedHolidaySkin;
    colors: HolidaySkinPalette;
}) {
    const rawId = React.useId();
    const h = resolveSvgFactory();
    if (!h) return null;
    const gradId = `hol-glyph-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const { shape, detail } = HOLIDAY_ART[skin].glyph;
    return h('svg', {
        viewBox: '-1 -1 2 2',
        width: size,
        height: size,
        'aria-hidden': Platform.OS === 'web' ? true : undefined,
        'data-yulor-hol-glyph': skin,
        style: Platform.OS === 'web' ? { display: 'block', flexShrink: 0 } : undefined,
    },
        h('defs', null,
            h('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '1', y2: '1' },
                h('stop', { offset: '0%', stopColor: colors.glyphLight }),
                h('stop', { offset: '50%', stopColor: colors.glyphMid }),
                h('stop', { offset: '100%', stopColor: colors.glyphDeep }),
            ),
        ),
        h('path', { d: shape, fill: `url(#${gradId})` }),
        detail ? h('path', { d: detail, fill: colors.trimBright, opacity: 0.95 }) : null,
    );
});
