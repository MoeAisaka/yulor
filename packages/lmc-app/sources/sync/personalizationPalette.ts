import type { Theme } from '../theme';
import { accentColors, normalizeSurfaceBackgroundHex, type Personalization } from './personalization';

type Rgb = readonly [number, number, number];

const LIGHT_MIN_LUMINANCE = 0.38;
const LIGHT_TARGET_LUMINANCE = 0.42;
const DARK_MAX_LUMINANCE = 0.075;
const DARK_TARGET_LUMINANCE = 0.065;

function parseHex(hex: string): Rgb | null {
    const normalized = normalizeSurfaceBackgroundHex(hex);
    if (!normalized) return null;
    return [
        parseInt(normalized.slice(1, 3), 16),
        parseInt(normalized.slice(3, 5), 16),
        parseInt(normalized.slice(5, 7), 16),
    ];
}

function toHex([r, g, b]: Rgb): string {
    const channel = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();
    return `#${channel(r)}${channel(g)}${channel(b)}`;
}

function mixRgb(a: Rgb, b: Rgb, ratio: number): Rgb {
    const t = Math.max(0, Math.min(1, ratio));
    return [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ];
}

function mixHex(aHex: string, bHex: string, ratio: number): string {
    const a = parseHex(aHex);
    const b = parseHex(bHex);
    if (!a || !b) return aHex;
    return toHex(mixRgb(a, b, ratio));
}

function hexToRgba(hex: string, alpha: number): string {
    const rgb = parseHex(hex);
    if (!rgb) return `rgba(0, 0, 0, ${alpha})`;
    return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${alpha})`;
}

function luminance(rgb: Rgb): number {
    const channel = (v: number) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

function contrastRatio(aHex: string, bHex: string): number {
    const a = parseHex(aHex);
    const b = parseHex(bHex);
    if (!a || !b) return 21;
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Keeps custom backgrounds within a legible luminance band for the active mode.
 * All normal eye-care light colors (lum >= 0.38) and dark colors (lum <= 0.13)
 * pass through 100% unaltered.
 */
export function resolveModeSafeBackground(rawHex: string | null | undefined, dark: boolean): { hex: string; clamped: boolean } | null {
    const normalized = normalizeSurfaceBackgroundHex(rawHex);
    if (!normalized) return null;
    const rgb = parseHex(normalized);
    if (!rgb) return null;
    const lum = luminance(rgb);
    if (!dark) {
        if (lum >= LIGHT_MIN_LUMINANCE) return { hex: normalized, clamped: false };
        const white: Rgb = [255, 255, 255];
        let lo = 0;
        let hi = 1;
        for (let i = 0; i < 14; i += 1) {
            const mid = (lo + hi) / 2;
            if (luminance(mixRgb(rgb, white, mid)) < LIGHT_TARGET_LUMINANCE) lo = mid;
            else hi = mid;
        }
        return { hex: toHex(mixRgb(rgb, white, hi)), clamped: true };
    }
    if (lum <= DARK_MAX_LUMINANCE) return { hex: normalized, clamped: false };
    const anchor: Rgb = [18, 18, 18];
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 14; i += 1) {
        const mid = (lo + hi) / 2;
        if (luminance(mixRgb(rgb, anchor, mid)) > DARK_TARGET_LUMINANCE) lo = mid;
        else hi = mid;
    }
    return { hex: toHex(mixRgb(rgb, anchor, hi)), clamped: true };
}

function ensureMinContrast(
    inkHex: string,
    surfaces: readonly string[],
    dark: boolean,
    minRatio = 4.6,
    targetRgb?: Rgb,
): string {
    const rgb = parseHex(inkHex);
    if (!rgb) return inkHex;
    const meetsAll = (candidate: string) => surfaces.every((bg) => contrastRatio(candidate, bg) >= minRatio);
    if (meetsAll(inkHex)) return inkHex;
    const target: Rgb = targetRgb ?? (dark ? [255, 255, 255] : [18, 22, 20]);
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 14; i += 1) {
        const mid = (lo + hi) / 2;
        if (meetsAll(toHex(mixRgb(rgb, target, mid)))) hi = mid;
        else lo = mid;
    }
    return toHex(mixRgb(rgb, target, hi));
}

function customSurfaceOverrides(base: Theme, surfaceHex: string): Partial<Theme['colors']> {
    const colors = base.colors;
    if (!base.dark) {
        const processSurface = mixHex(surfaceHex, '#000000', 0.03);
        const surfaceHigh = mixHex(surfaceHex, '#000000', 0.04);
        const grouppedBg = mixHex(surfaceHex, '#000000', 0.05);
        const inputBg = mixHex(surfaceHex, '#000000', 0.05);
        const surfaceHighest = mixHex(surfaceHex, '#000000', 0.075);
        const surfacePressed = mixHex(surfaceHex, '#000000', 0.075);
        const surfaceSelected = mixHex(surfaceHex, '#000000', 0.10);
        const divider = mixHex(surfaceHex, '#000000', 0.12);
        const processGroupBorder = mixHex(surfaceHex, '#000000', 0.14);
        const checkedSurfaces = [surfaceHex, surfaceHigh, surfaceHighest, surfacePressed, surfaceSelected, inputBg, grouppedBg];
        const text = ensureMinContrast(colors.text, checkedSurfaces, false, 7.0, [0, 0, 0]);
        const textSecondary = ensureMinContrast(colors.textSecondary, checkedSurfaces, false, 4.6, [24, 28, 26]);
        return {
            text,
            textSecondary,
            surface: surfaceHex,
            surfaceHigh,
            surfaceHighest,
            surfacePressed,
            surfaceSelected,
            divider,
            processSurface,
            processGroupBorder,
            agentMessageText: text,
            agentEventText: textSecondary,
            header: { ...colors.header, background: surfaceHex, tint: text },
            groupped: { ...colors.groupped, background: grouppedBg, sectionTitle: textSecondary },
            input: { ...colors.input, background: inputBg, text, placeholder: textSecondary },
            glass: {
                ...colors.glass,
                background: hexToRgba(surfaceHex, 0.78),
                backgroundStrong: hexToRgba(surfaceHex, 0.90),
                backgroundSubtle: hexToRgba(surfaceHex, 0.52),
                overlay: hexToRgba(grouppedBg, 0.68),
                overlayTint: hexToRgba(surfaceHex, 0.56),
                border: hexToRgba(mixHex(surfaceHex, '#FFFFFF', 0.45), 0.85),
                divider: 'rgba(15, 23, 42, 0.12)',
                highlight: hexToRgba(mixHex(surfaceHex, '#FFFFFF', 0.60), 0.94),
                tint: hexToRgba(surfaceHex, 0.18),
                backdrop: [surfaceHex, surfaceHex, surfaceHex] as readonly [string, string, string],
                glowPrimary: 'transparent',
                glowSecondary: 'transparent',
            },
        };
    }

    const grouppedBg = mixHex(surfaceHex, '#000000', 0.16);
    const surfaceHigh = mixHex(surfaceHex, '#000000', 0.22);
    const processSurface = mixHex(surfaceHex, '#FFFFFF', 0.04);
    const surfaceHighest = mixHex(surfaceHex, '#FFFFFF', 0.065);
    const surfacePressed = mixHex(surfaceHex, '#FFFFFF', 0.08);
    const surfaceSelected = mixHex(surfaceHex, '#FFFFFF', 0.09);
    const inputBg = mixHex(surfaceHex, '#FFFFFF', 0.09);
    const divider = mixHex(surfaceHex, '#FFFFFF', 0.10);
    const processGroupBorder = mixHex(surfaceHex, '#FFFFFF', 0.16);
    const checkedSurfaces = [surfaceHex, surfaceHigh, surfaceHighest, surfacePressed, surfaceSelected, inputBg, grouppedBg];
    const text = ensureMinContrast(colors.text, checkedSurfaces, true, 7.0, [255, 255, 255]);
    const textSecondary = ensureMinContrast(colors.textSecondary, checkedSurfaces, true, 4.6, [232, 232, 236]);
    return {
        text,
        textSecondary,
        surface: surfaceHex,
        surfaceHigh,
        surfaceHighest,
        surfacePressed,
        surfaceSelected,
        divider,
        processSurface,
        processGroupBorder,
        agentMessageText: text,
        agentEventText: textSecondary,
        header: { ...colors.header, background: surfaceHex, tint: text },
        groupped: { ...colors.groupped, background: grouppedBg, sectionTitle: textSecondary },
        input: { ...colors.input, background: inputBg, text, placeholder: textSecondary },
        glass: {
            ...colors.glass,
            background: hexToRgba(surfaceHex, 0.62),
            backgroundStrong: hexToRgba(surfaceHex, 0.80),
            backgroundSubtle: 'rgba(255, 255, 255, 0.07)',
            overlay: hexToRgba(grouppedBg, 0.78),
            overlayTint: hexToRgba(grouppedBg, 0.62),
            border: 'rgba(255, 255, 255, 0.14)',
            divider: 'rgba(255, 255, 255, 0.09)',
            tint: hexToRgba(surfaceHex, 0.16),
            backdrop: [grouppedBg, grouppedBg, grouppedBg] as readonly [string, string, string],
            glowPrimary: 'transparent',
            glowSecondary: 'transparent',
        },
    };
}

export const TERMINAL_LIGHT_SURFACE = '#FAFCF9';

// Derive from the immutable base so Classic restores all tokens. Status,
// permission and diff colors retain their existing meaning in either style.
export function personalizationPalette(base: Theme, value: Personalization): Theme['colors'] {
    const colors = base.colors;
    const accent = accentColors[value.accent][base.dark ? 'dark' : 'light'];
    const surface = base.dark ? '#11191D' : TERMINAL_LIGHT_SURFACE;
    const background = base.dark ? '#0C1215' : '#EDF2EC';
    const raised = base.dark ? '#19252A' : '#E7EEE6';
    const border = base.dark ? '#466258' : '#718575';
    const text = base.dark ? '#D9E7DC' : '#203729';
    const secondary = base.dark ? '#9BB4A6' : '#536B5A';
    const customBg = resolveModeSafeBackground(base.dark ? value.darkBackground : value.lightBackground, base.dark);
    const customOverrides = customBg ? customSurfaceOverrides(base, customBg.hex) : null;
    const baseTextLink = value.accent === 'blue' ? colors.textLink : accent;
    const effectiveTextLink = customOverrides && customBg
        ? ensureMinContrast(
            baseTextLink,
            [
                customBg.hex,
                customOverrides.surfaceHigh ?? customBg.hex,
                customOverrides.groupped?.background ?? customBg.hex,
            ],
            base.dark,
            4.6,
            base.dark ? [232, 240, 255] : [14, 24, 48],
        )
        : baseTextLink;
    return {
        ...colors,
        ...(value.chrome === 'terminal' ? {
            text, textSecondary: secondary, surface, surfaceHigh: raised, surfaceHighest: raised,
            surfacePressed: raised, surfaceSelected: raised, divider: border,
            processSurface: surface, processGroupBorder: border,
            agentMessageText: text, agentEventText: secondary,
            header: {...colors.header, background: surface, tint: text},
            groupped: {...colors.groupped, background, sectionTitle: secondary},
            input: {...colors.input, background: raised, text, placeholder: secondary},
            glass: {...colors.glass, background: surface, backgroundStrong: surface, backgroundSubtle: surface,
                overlay: background, overlayTint: surface, border, divider: border, highlight: 'transparent',
                shadow: 'transparent', tint: surface, backdrop: [background, background, background],
                glowPrimary: 'transparent', glowSecondary: 'transparent'},
        } : {}),
        ...(customOverrides ?? {}),
        textLink: effectiveTextLink,
        switch: {...colors.switch, track: {...colors.switch.track, active: value.accent === 'blue' ? colors.switch.track.active : accent}},
        radio: {...colors.radio, active: value.accent === 'blue' ? colors.radio.active : accent, dot: value.accent === 'blue' ? colors.radio.dot : accent},
    };
}

// Semantic surfaces only: images, charts, status rings and hit targets keep
// their geometry. This is a visual style, with no shell or command behavior.
export const terminalChromeStyles = `
html[data-lmc-chrome="terminal"] :is([data-lmc-surface="panel"], [data-testid="lmc-settings-dialog"], [data-testid="settings-select-menu"]) {
    border-radius: 2px !important;
    border: 1px solid var(--lmc-terminal-border) !important;
    box-shadow: none !important;
    backdrop-filter: none !important;
}
html[data-lmc-chrome="terminal"] :is(button, [role="button"], [role="tab"], [data-lmc-chrome-surface], [data-lmc-resource-window], textarea, input:not([type="checkbox"]):not([type="radio"]), pre) {
    border-radius: 2px !important;
}
html[data-lmc-chrome="terminal"] [data-lmc-chrome-surface] { box-shadow: none !important; backdrop-filter: none !important; }
html[data-lmc-chrome="terminal"] [data-lmc-accent-action] { background-color: transparent !important; border: 1px solid var(--lmc-prose-accent) !important; }
html[data-lmc-chrome="terminal"] [data-lmc-accent-action] * { color: var(--lmc-prose-accent) !important; }
html[data-lmc-chrome="terminal"] :is([data-lmc-glow], [data-lmc-rainbow], [data-lmc-chrome-fade]) { display: none !important; }
html[data-lmc-chrome="terminal"] :is(button, [role="button"], a, input, textarea, select):focus,
html[data-lmc-chrome="terminal"] :is(button, [role="button"], a, input, textarea, select):focus-visible {
    outline: none !important;
}
`;
