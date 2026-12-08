import type { Theme } from '@/theme';
import { accentColors } from '@/sync/personalization';

/** Converts a #RGB or #RRGGBB hex color into an rgba(...) string with the given alpha. */
export function withAlpha(color: string | undefined, alpha: number): string {
    const clean = typeof color === 'string' ? color.trim() : '';
    if (clean.startsWith('#')) {
        const hex = clean.slice(1);
        const full = hex.length === 3
            ? hex.split('').map((c) => c + c).join('')
            : hex.length === 6
                ? hex
                : null;
        if (full && /^[0-9a-fA-F]{6}$/.test(full)) {
            const r = parseInt(full.slice(0, 2), 16);
            const g = parseInt(full.slice(2, 4), 16);
            const b = parseInt(full.slice(4, 6), 16);
            return `rgba(${r}, ${g}, ${b}, ${alpha})`;
        }
    }
    return `rgba(0, 96, 240, ${alpha})`;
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
    return {
        attention: '#E8590C',
        attentionSoft: dark ? 'rgba(232, 89, 12, 0.16)' : '#FFF1E8',
        /** Active/working ring & indicator follows the user's chosen accent color. */
        working: brandInk,
        idle: dark ? '#6B6B70' : '#B4B4B4',
        offline: dark ? '#4A4A4F' : '#D6D6D6',
        rowSelected: dark ? 'rgba(255,255,255,0.08)' : '#ECECEC',
        subtle: dark ? 'rgba(255,255,255,0.06)' : '#F3F3F3',
        border: dark ? 'rgba(255,255,255,0.12)' : '#E5E5E5',
        /** Solid brand fill safe for white text on primary buttons. */
        brand: rawBrand,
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
