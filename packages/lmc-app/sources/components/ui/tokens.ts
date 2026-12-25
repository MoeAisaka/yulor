import { lmcColors, withAlpha } from '../lmc/lmcColors';
import type { Theme } from '@/theme';

/**
 * The shared design foundation. Every surface picks from these short scales
 * instead of inventing a value half a step away from its neighbour. All values
 * are whole pixels, so text and hairlines stay crisp at 1x/1.25x/1.5x.
 */

export { lmcElevation, lmcSurfaceBorder, type LmcElevationLevel } from '../lmc/elevation';
export { contrastTextColor, lmcColors, withAlpha } from '../lmc/lmcColors';

/**
 * Seven steps. `chat` is only the default: transcript text follows the
 * reader's own size setting. 11 is the smallest size allowed anywhere.
 */
export const uiFont = {
    micro: { fontSize: 11, lineHeight: 16 },
    caption: { fontSize: 12, lineHeight: 18 },
    bodySm: { fontSize: 13, lineHeight: 20 },
    body: { fontSize: 14, lineHeight: 22 },
    chat: { fontSize: 15, lineHeight: 24 },
    title: { fontSize: 16, lineHeight: 24 },
    display: { fontSize: 22, lineHeight: 30 },
} as const;

/** The five levels every Settings screen is set in: page, section, item, body, meta (with micro for badges). */
export const uiSettingsFont = {
    pageLarge: uiFont.display,
    page: uiFont.title,
    section: { fontSize: 12, lineHeight: 16 },
    item: { fontSize: 14, lineHeight: 20 },
    body: { fontSize: 13, lineHeight: 18 },
    meta: { fontSize: 12, lineHeight: 16 },
    micro: uiFont.micro,
} as const;

/** Visual heights. `touch` is the minimum hit area, not necessarily the drawn size. */
export const uiHeight = { xs: 24, sm: 28, md: 32, lg: 40, touch: 44 } as const;

/** Nested corners: inner = outer minus the padding between them. */
export const uiRadius = { tag: 6, control: 8, card: 12, dialog: 16, pill: 999 } as const;

/** Every card in Settings, matched to ItemGroup: 14 outside, 4 of padding, 10 on the rows inside. */
export const uiSettingsCardRadius = 14;

/** Window sizes: a wide workspace, a compact form, and a workspace split in two. */
export const uiDialog = { workspaceWidth: 1100, workspaceHeight: 840, compactWidth: 640, splitWidth: 1420 } as const;

/** Web only. Holds the scrollbar's lane open so content keeps its width when it starts to overflow. */
export const uiStableGutter = { scrollbarGutter: 'stable' } as object;

export const uiSpace = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;

export const uiEasing = {
    standard: 'cubic-bezier(.2, .8, .2, 1)',
    emphasized: 'cubic-bezier(.16, 1, .3, 1)',
    exit: 'cubic-bezier(.4, 0, 1, 1)',
} as const;

/** The same emphasized curve for Reanimated's `Easing.bezier(...)`. */
export const uiEmphasizedBezier = [0.16, 1, 0.3, 1] as const;

export const uiMotion = {
    press: { duration: 100, easing: uiEasing.standard },
    fast: { duration: 140, easing: uiEasing.standard },
    base: { duration: 200, easing: uiEasing.emphasized },
    exit: { duration: 140, easing: uiEasing.exit },
    layout: { duration: 240, easing: uiEasing.emphasized },
} as const;

/** Extra touch area that grows a drawn control to the minimum hit size. */
export function touchSlop(visualSize: number, target: number = uiHeight.touch): number {
    return Math.max(0, Math.ceil((target - visualSize) / 2));
}

/**
 * For a small control that hangs directly under another: the extra area goes
 * sideways and down only, so it never takes presses meant for the one above.
 */
export function touchTargetBelow(visualSize: number) {
    const slop = touchSlop(visualSize);
    return { hitSlop: { top: 0, bottom: slop * 2, left: slop, right: slop }, dataSet: { yulorHit: 'below' } };
}

/**
 * Props that give a small control a full-size hit area without changing how it
 * is drawn. Native reads `hitSlop`; react-native-web ignores it, so the web
 * side is an invisible pseudo-element keyed on `data-yulor-hit` (see
 * interaction.css). Pass `rowGap` for controls packed side by side: the area
 * then grows to full height but stops halfway to its neighbour, so the next
 * button never steals a press on this one's edge.
 */
export function touchTarget(visualSize: number, rowGap?: number) {
    const slop = touchSlop(visualSize);
    if (rowGap === undefined) {
        return { hitSlop: slop, dataSet: { yulorHit: 'icon' } };
    }
    const side = Math.floor(rowGap / 2);
    return {
        hitSlop: { top: slop, bottom: slop, left: side, right: side },
        dataSet: { yulorHit: 'row' },
    };
}

export type UiTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';
export type UiTonePalette = { fg: string; bg: string; border: string };

/** `fg` is safe for small text on the surface: at least 4.5:1 in both themes. */
export function uiTones(theme: Theme): Record<UiTone, UiTonePalette> {
    const dark = Boolean(theme?.dark);
    const { brand, brandInk } = lmcColors(theme);
    return {
        neutral: {
            fg: theme.colors.textSecondary,
            bg: dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.045)',
            border: dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.09)',
        },
        accent: {
            fg: brandInk,
            bg: withAlpha(brand, dark ? 0.18 : 0.09),
            border: withAlpha(brand, dark ? 0.42 : 0.28),
        },
        success: {
            fg: dark ? '#4ADE80' : '#15803D',
            bg: dark ? 'rgba(34, 197, 94, 0.14)' : 'rgba(22, 163, 74, 0.09)',
            border: dark ? 'rgba(74, 222, 128, 0.34)' : 'rgba(22, 163, 74, 0.26)',
        },
        warning: {
            fg: dark ? '#FBBF24' : '#B45309',
            bg: dark ? 'rgba(245, 158, 11, 0.14)' : 'rgba(217, 119, 6, 0.09)',
            border: dark ? 'rgba(251, 191, 36, 0.34)' : 'rgba(217, 119, 6, 0.26)',
        },
        danger: {
            fg: dark ? '#F87171' : '#B91C1C',
            bg: dark ? 'rgba(239, 68, 68, 0.14)' : 'rgba(220, 38, 38, 0.08)',
            border: dark ? 'rgba(248, 113, 113, 0.34)' : 'rgba(220, 38, 38, 0.24)',
        },
    };
}

/** Solid destructive fill (e.g. in-place second-step confirm) with ≥ 4.5:1 white contrast in both themes. */
export function uiDangerSolid(theme: Theme): { bg: string; fg: string; track: string; fill: string } {
    const dark = Boolean(theme?.dark);
    return {
        bg: dark ? '#DC2626' : '#B91C1C',
        fg: '#FFFFFF',
        track: 'rgba(0, 0, 0, 0.24)',
        fill: 'rgba(255, 255, 255, 0.86)',
    };
}

/**
 * One segmented control, three layouts (equal columns, content width, and the
 * scrolling device strip). Track 32 = 3 padding + 26 thumb + 3 padding.
 */
export const uiSegmented = {
    trackHeight: uiHeight.md,
    trackPadding: 3,
    thumbHeight: uiHeight.md - 6,
    gap: 2,
    trackRadius: uiRadius.control,
    thumbRadius: uiRadius.control - 3,
    text: { fontSize: uiFont.bodySm.fontSize, lineHeight: 18 },
    textSm: { fontSize: uiFont.caption.fontSize, lineHeight: 16 },
    motion: uiMotion.base,
} as const;

export function uiSegmentedColors(theme: Theme) {
    const dark = Boolean(theme?.dark);
    return {
        track: dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.055)',
        thumb: dark ? 'rgba(255, 255, 255, 0.13)' : theme.colors.surface,
        thumbShadow: dark ? '0 1px 3px rgba(0, 0, 0, 0.28)' : '0 1px 2px rgba(15, 23, 42, 0.10)',
    };
}
