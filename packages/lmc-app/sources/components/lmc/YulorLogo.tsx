import * as React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { brandLogoPalettes, type Personalization } from '@/sync/personalization';
import { christmasSkinColors, holidaySkinColors, newYearSkinColors, type SeasonalSkin } from '@/utils/lmc/seasonalSkin';
import { CHRISTMAS_HAT_VIEWBOX, renderChristmasHat, resolveSvgFactory } from './christmasSkinArt';
import { NEW_YEAR_CROWN_VIEWBOX, renderNewYearCrown } from './newYearSkinArt';
import { HOLIDAY_TOPPER_VIEWBOX, isExtendedHolidaySkin, renderHolidayTopper } from './holidaySkinArt';
import { buildMarkSvg, MARK_GRADIENT, MARK_JOIN_PATH, MARK_RIM_STOPS, MARK_RIM_WIDTH, MARK_RX, MARK_STEM_PATH, MARK_STROKE_WIDTH, MARK_VIEWBOX, markRimRect } from './yulorMark';

export type BrandLogoAccent = Personalization['accent'];

export interface YulorLogoProps {
    size?: number;
    borderRadius?: number;
    accent?: BrandLogoAccent;
    accessibilityLabel?: string;
    style?: StyleProp<ViewStyle>;
    testID?: string;
    /**
     * Seasonal decoration drawn over the mark (one topper per holiday, e.g. the Santa hat). Defaults to none,
     * so settings and other logo placements stay untouched; the sidebar easter egg opts in.
     * The layout box always stays exactly `size × size`: the decoration overflows visibly.
     */
    seasonalSkin?: SeasonalSkin | null;
}

const VIEWBOX_SIZE = MARK_VIEWBOX;
const DEFAULT_RX = MARK_RX;
const STROKE = { fill: 'none', strokeWidth: MARK_STROKE_WIDTH, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

export function resolveBrandLogoPalette(accent?: string | null): {
    accent: BrandLogoAccent;
    start: string;
    end: string;
    dot: string;
} {
    const key: BrandLogoAccent = accent && accent in brandLogoPalettes
        ? (accent as BrandLogoAccent)
        : 'blue';
    return { accent: key, ...brandLogoPalettes[key] };
}

export function buildYulorLogoSvgString(
    accent?: string | null,
    options?: { activeBadge?: boolean; fitted?: boolean },
): string {
    return buildMarkSvg(resolveBrandLogoPalette(accent), options);
}

type NativeSvgLib = typeof import('react-native-svg');
let cachedNativeSvg: NativeSvgLib | null | undefined;
function getNativeSvg(): NativeSvgLib | null {
    if (cachedNativeSvg !== undefined) return cachedNativeSvg;
    try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        cachedNativeSvg = require('react-native-svg') as NativeSvgLib;
    } catch {
        cachedNativeSvg = null;
    }
    return cachedNativeSvg;
}

function flattenWebStyle(style?: StyleProp<ViewStyle>): Record<string, unknown> {
    if (!style) return {};
    if (Array.isArray(style)) {
        return style.reduce<Record<string, unknown>>((acc, item) => {
            if (item && typeof item === 'object') Object.assign(acc, flattenWebStyle(item as StyleProp<ViewStyle>));
            return acc;
        }, {});
    }
    return typeof style === 'object' ? { ...(style as Record<string, unknown>) } : {};
}

/**
 * Dynamic vector Yulor brand mark that follows the active Personalization accent color:
 * a calm tonal squircle with a hairline of light at its edge, and two strokes that meet in one stem.
 */
export const YulorLogo = React.memo(function YulorLogo({
    size = 28,
    borderRadius,
    accent,
    accessibilityLabel,
    style,
    testID,
    seasonalSkin = null,
}: YulorLogoProps) {
    const { theme } = useUnistyles();
    const themeAccent = (theme as { personalization?: { accent?: string } } | undefined)?.personalization?.accent;
    const palette = resolveBrandLogoPalette(accent ?? themeAccent);
    const rawId = React.useId();
    const gradId = `yulor-brand-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const rx = borderRadius != null && size > 0
        ? Math.min(VIEWBOX_SIZE / 2, Math.max(0, Number(((borderRadius / size) * VIEWBOX_SIZE).toFixed(2))))
        : DEFAULT_RX;
    const rimId = `${gradId}-rim`;
    const rim = markRimRect(rx);
    const holidaySkin = isExtendedHolidaySkin(seasonalSkin) ? seasonalSkin : null;
    const skinFactory = seasonalSkin === 'christmas' || seasonalSkin === 'newyear' || holidaySkin ? resolveSvgFactory() : null;
    const skinDark = Boolean((theme as { dark?: boolean } | undefined)?.dark);
    const hatOverlay = skinFactory
        ? skinFactory(
            'svg',
            {
                viewBox: holidaySkin ? HOLIDAY_TOPPER_VIEWBOX : seasonalSkin === 'newyear' ? NEW_YEAR_CROWN_VIEWBOX : CHRISTMAS_HAT_VIEWBOX,
                width: size * 2,
                height: size * 2,
                'data-yulor-seasonal-skin': seasonalSkin,
                ...(Platform.OS === 'web'
                    ? {
                        'aria-hidden': true,
                        focusable: 'false',
                        style: {
                            position: 'absolute',
                            left: -size / 2,
                            top: -size / 2,
                            overflow: 'visible',
                            pointerEvents: 'none',
                            display: 'block',
                        },
                    }
                    : {
                        pointerEvents: 'none',
                        style: { position: 'absolute', left: -size / 2, top: -size / 2 },
                    }),
            },
            holidaySkin
                ? renderHolidayTopper(skinFactory, holidaySkin, holidaySkinColors(holidaySkin, skinDark), gradId, rx)
                : seasonalSkin === 'newyear'
                    ? renderNewYearCrown(skinFactory, newYearSkinColors(skinDark), gradId, rx)
                    : renderChristmasHat(skinFactory, christmasSkinColors(skinDark), gradId, rx),
        )
        : null;

    if (Platform.OS === 'web') {
        const extraStyle = flattenWebStyle(style);
        const mark = React.createElement(
            'svg',
            {
                viewBox: `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`,
                width: size,
                height: size,
                role: accessibilityLabel ? 'img' : undefined,
                'aria-label': accessibilityLabel || undefined,
                'aria-hidden': accessibilityLabel ? undefined : true,
                'data-yulor-logo': palette.accent,
                'data-testid': testID,
                style: {
                    display: 'block',
                    flexShrink: 0,
                    ...extraStyle,
                },
            },
            React.createElement(
                'defs',
                null,
                React.createElement(
                    'linearGradient',
                    { id: gradId, ...MARK_GRADIENT },
                    React.createElement('stop', { offset: '0%', stopColor: palette.start }),
                    React.createElement('stop', { offset: '100%', stopColor: palette.end }),
                ),
                React.createElement(
                    'linearGradient',
                    { id: rimId, x1: '0', y1: '0', x2: '0', y2: '1' },
                    ...MARK_RIM_STOPS.map((stop) => React.createElement('stop', { key: stop.offset, offset: stop.offset, stopColor: '#FFFFFF', stopOpacity: stop.opacity })),
                ),
            ),
            React.createElement('rect', { width: VIEWBOX_SIZE, height: VIEWBOX_SIZE, rx, fill: `url(#${gradId})` }),
            React.createElement('rect', { ...rim, fill: 'none', stroke: `url(#${rimId})`, strokeWidth: MARK_RIM_WIDTH }),
            React.createElement('path', { d: MARK_JOIN_PATH, stroke: palette.dot, ...STROKE }),
            React.createElement('path', { d: MARK_STEM_PATH, stroke: '#FFFFFF', ...STROKE }),
        );
        if (!hatOverlay) return mark;
        // Exact `size × size` layout box; the hat overlay hangs outside it without shifting layout.
        return React.createElement(
            'span',
            {
                'data-yulor-logo-frame': seasonalSkin,
                style: {
                    position: 'relative',
                    display: 'block',
                    width: size,
                    height: size,
                    flexShrink: 0,
                    overflow: 'visible',
                },
            },
            mark,
            hatOverlay,
        );
    }

    const rnSvg = getNativeSvg();
    if (!rnSvg) {
        return React.createElement('svg', {
            viewBox: `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`,
            width: size,
            height: size,
            'data-yulor-logo': palette.accent,
            testID,
        });
    }

    const SvgRoot = rnSvg.default ?? (rnSvg as unknown as { Svg: React.ComponentType<any> }).Svg;
    const { Defs, LinearGradient, Stop, Rect, Path } = rnSvg;

    const nativeMark = React.createElement(
        SvgRoot,
        {
            viewBox: `0 0 ${VIEWBOX_SIZE} ${VIEWBOX_SIZE}`,
            width: size,
            height: size,
            accessibilityLabel,
            style: hatOverlay ? undefined : style,
            testID,
        },
        React.createElement(
            Defs,
            null,
            React.createElement(
                LinearGradient,
                { id: gradId, ...MARK_GRADIENT },
                React.createElement(Stop, { offset: '0%', stopColor: palette.start }),
                React.createElement(Stop, { offset: '100%', stopColor: palette.end }),
            ),
            React.createElement(
                LinearGradient,
                { id: rimId, x1: '0', y1: '0', x2: '0', y2: '1' },
                ...MARK_RIM_STOPS.map((stop) => React.createElement(Stop, { key: stop.offset, offset: stop.offset, stopColor: '#FFFFFF', stopOpacity: stop.opacity })),
            ),
        ),
        React.createElement(Rect, { width: VIEWBOX_SIZE, height: VIEWBOX_SIZE, rx, fill: `url(#${gradId})` }),
        React.createElement(Rect, { ...rim, fill: 'none', stroke: `url(#${rimId})`, strokeWidth: MARK_RIM_WIDTH }),
        React.createElement(Path, { d: MARK_JOIN_PATH, stroke: palette.dot, ...STROKE }),
        React.createElement(Path, { d: MARK_STEM_PATH, stroke: '#FFFFFF', ...STROKE }),
    );
    if (!hatOverlay) return nativeMark;
    return React.createElement(
        View,
        { style: [{ width: size, height: size, overflow: 'visible' }, style], pointerEvents: 'box-none' },
        nativeMark,
        hatOverlay,
    );
});
