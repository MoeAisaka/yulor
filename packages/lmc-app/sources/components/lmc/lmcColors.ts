import type { Theme } from '@/theme';
import { accentColors } from '@/sync/personalization';
import { TERMINAL_LIGHT_SURFACE } from '@/sync/personalizationPalette';

function parseHexRgb(color: string | undefined): [number, number, number] | null {
    const clean = typeof color === 'string' ? color.trim() : '';
    if (!clean.startsWith('#')) return null;
    const hex = clean.slice(1);
    const full = hex.length === 3
        ? hex.split('').map((c) => c + c).join('')
        : hex.length === 6
            ? hex
            : null;
    if (!full || !/^[0-9a-fA-F]{6}$/.test(full)) return null;
    return [
        parseInt(full.slice(0, 2), 16),
        parseInt(full.slice(2, 4), 16),
        parseInt(full.slice(4, 6), 16),
    ];
}

/** Converts a #RGB or #RRGGBB hex color into an rgba(...) string with the given alpha. */
export function withAlpha(color: string | undefined, alpha: number): string {
    const rgb = parseHexRgb(color);
    if (rgb) return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
    return `rgba(0, 96, 240, ${alpha})`;
}

/** WCAG 2.1 relative luminance for an 8-bit sRGB color. */
function relativeLuminance([r, g, b]: [number, number, number]): number {
    const channel = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

const ON_BRAND_LIGHT = '#FFFFFF';
const ON_BRAND_DARK = '#0D0D0D';
const ON_BRAND_DARK_LUMINANCE = relativeLuminance([13, 13, 13]);

/** Picks high-contrast foreground text (#FFFFFF or #0D0D0D) for a solid brand fill. */
export function contrastTextColor(background: string | undefined): '#FFFFFF' | '#0D0D0D' {
    const rgb = parseHexRgb(background);
    if (!rgb) return ON_BRAND_LIGHT;
    const lum = relativeLuminance(rgb);
    const whiteContrast = 1.05 / (lum + 0.05);
    if (whiteContrast >= 4.5) return ON_BRAND_LIGHT;
    const darkContrast = (lum + 0.05) / (ON_BRAND_DARK_LUMINANCE + 0.05);
    return darkContrast > whiteContrast ? ON_BRAND_DARK : ON_BRAND_LIGHT;
}

/**
 * LMC status palette from the approved Figma tokens. Kept beside the
 * components that use it rather than in the shared theme so the redesign
 * can ship without touching every screen's colours.
 */
export function lmcColors(theme: Theme) {
    const dark = Boolean(theme?.dark);
    const rawBrand = theme?.colors?.textLink || (dark ? accentColors.blue.dark : accentColors.blue.light);
    const isDefaultDarkBlue = dark && (rawBrand.toLowerCase() === '#2b62cf' || rawBrand.toLowerCase() === '#0060f0');
    const brandInk = isDefaultDarkBlue ? accentColors.blue.dark : rawBrand;
    const rawSurface = typeof theme?.colors?.surface === 'string' ? theme.colors.surface.toLowerCase() : '';
    const explicitCustomLight = theme?.personalization?.hasCustomLightBackground;
    const hasCustomLightSurface = !dark && (
        typeof explicitCustomLight === 'boolean'
            ? explicitCustomLight
            : (Boolean(rawSurface) && rawSurface !== '#ffffff' && rawSurface !== TERMINAL_LIGHT_SURFACE.toLowerCase())
    );
    return {
        attention: '#E8590C',
        attentionSoft: dark ? 'rgba(232, 89, 12, 0.16)' : '#FFF1E8',
        /** Active/working ring & indicator follows the user's chosen accent color. */
        working: brandInk,
        idle: dark ? '#6B6B70' : '#B4B4B4',
        offline: dark ? '#4A4A4F' : '#D6D6D6',
        rowSelected: dark ? 'rgba(255,255,255,0.08)' : (hasCustomLightSurface ? 'rgba(0,0,0,0.08)' : '#ECECEC'),
        subtle: dark ? 'rgba(255,255,255,0.06)' : (hasCustomLightSurface ? 'rgba(0,0,0,0.045)' : '#F3F3F3'),
        border: dark ? 'rgba(255,255,255,0.12)' : (hasCustomLightSurface ? 'rgba(0,0,0,0.11)' : '#E5E5E5'),
        /** Solid brand fill paired with onBrand text on primary buttons. */
        brand: rawBrand,
        /** Accessible foreground text/icon color on top of `brand` across all accents and themes. */
        onBrand: contrastTextColor(rawBrand),
        /** Calm high-contrast foreground accent for icons, text, rings, and badges on surfaces. */
        brandInk,
        /** Soft accent tint for pills, selected rows, and self-avatar surfaces. */
        brandSoft: withAlpha(brandInk, dark ? 0.20 : 0.11),
        /** Luminous halo tint for active pulsing rings and step nodes. */
        brandHalo: withAlpha(brandInk, dark ? 0.28 : 0.18),
        /** Subtle accent border for active cards and selected chips. */
        brandBorder: withAlpha(brandInk, dark ? 0.40 : 0.28),
        inverse: dark ? '#FFFFFF' : '#0D0D0D',
        onInverse: dark ? '#0D0D0D' : '#FFFFFF',
        tertiary: dark ? '#9A9A9F' : '#8F8F8F',
        placeholder: dark ? '#6F6F74' : '#AFAFAF',
    };
}
