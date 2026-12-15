/**
 * Machined Obsidian Glass & Specular Ceramic system for the capability tiers.
 * Pure data and style helpers: every surface has a solid native fallback, and
 * CSS-only properties (radial corner light, 1px top specular catchlight, crisp
 * depth shadow) are emitted on Web only.
 */
import * as React from 'react';
import { Platform } from 'react-native';
import type { YulorTierId, YulorTierUpgradeAction } from '@/utils/lmc/yulorTier';

export type TierScheme = 'dark' | 'light';
export type TierStateKind = 'current' | 'unlocked' | 'next' | 'locked';

export interface TierFoil {
    /** Native solid; also the base obsidian/ceramic backdrop underneath Web radial washes. */
    fallbackBg: string;
    /** Web ambient corner sheen (over 75% of the card stays calm obsidian/ceramic). */
    gradient: string;
    /** Optional razor-sharp 1px top-edge specular catchlight on Web. */
    topRim?: string;
    border: string;
    /** Crisp architectural elevation shadow (no fuzzy neon halo). */
    glow?: string;
    /** Null on basic: keeps the theme's own text colors. */
    title: string | null;
    summary: string | null;
    bullet: string | null;
    iconBg: string;
    iconBorder: string;
    iconFg: string;
    ok: string;
    pending: string;
}

export interface TierInk {
    fg: string;
    bg: string;
    border: string;
    /** Optional Web gradient when a pill carries subtle sheen. */
    gradient?: string;
}

const DARK_OK = '#4ADE80';
const LIGHT_OK = '#15803D';

const FOILS: Record<TierScheme, Record<YulorTierId, { base: TierFoil; spotlight: TierFoil }>> = {
    dark: {
        basic: (() => {
            const f: TierFoil = {
                fallbackBg: '#17181B',
                gradient: 'linear-gradient(180deg, rgba(255,255,255,0.03), rgba(255,255,255,0.015))',
                border: 'rgba(255, 255, 255, 0.08)',
                title: null, summary: null, bullet: null,
                iconBg: 'rgba(255, 255, 255, 0.05)', iconBorder: 'rgba(255, 255, 255, 0.10)', iconFg: '#9CA3AF',
                ok: DARK_OK, pending: 'rgba(161, 161, 170, 0.55)',
            };
            return { base: f, spotlight: { ...f, border: 'rgba(255, 255, 255, 0.15)' } };
        })(),
        plus: {
            base: {
                fallbackBg: '#15171C',
                gradient: 'radial-gradient(88% 105% at 100% 0%, rgba(96, 165, 250, 0.12) 0%, rgba(56, 189, 248, 0.03) 42%, transparent 72%)',
                border: 'rgba(148, 163, 184, 0.17)',
                title: '#F4F4F5', summary: '#A8B3C5', bullet: '#E4E4E7',
                iconBg: 'rgba(147, 197, 253, 0.09)', iconBorder: 'rgba(147, 197, 253, 0.22)', iconFg: '#93C5FD',
                ok: DARK_OK, pending: 'rgba(161, 161, 170, 0.58)',
            },
            spotlight: {
                fallbackBg: '#14161D',
                gradient: 'radial-gradient(92% 112% at 100% 0%, rgba(96, 165, 250, 0.20) 0%, rgba(59, 130, 246, 0.06) 44%, transparent 74%)',
                topRim: 'linear-gradient(90deg, transparent 8%, rgba(186, 230, 253, 0.52) 50%, transparent 92%)',
                border: 'rgba(147, 197, 253, 0.30)',
                glow: '0 10px 26px rgba(0, 0, 0, 0.44), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
                title: '#F8FAFC', summary: '#B4C0D4', bullet: '#ECEEF2',
                iconBg: 'rgba(147, 197, 253, 0.13)', iconBorder: 'rgba(147, 197, 253, 0.30)', iconFg: '#BAE6FD',
                ok: DARK_OK, pending: 'rgba(180, 192, 212, 0.62)',
            },
        },
        pro: {
            base: {
                fallbackBg: '#15141A',
                gradient: 'radial-gradient(90% 108% at 100% 0%, rgba(192, 132, 252, 0.13) 0%, rgba(45, 212, 191, 0.04) 46%, transparent 74%)',
                topRim: 'linear-gradient(90deg, transparent 12%, rgba(216, 180, 254, 0.28) 44%, rgba(153, 246, 228, 0.24) 68%, transparent 90%)',
                border: 'rgba(216, 180, 254, 0.18)',
                title: '#F4F4F5', summary: '#B6AEC4', bullet: '#E4E4E7',
                iconBg: 'rgba(216, 180, 254, 0.10)', iconBorder: 'rgba(216, 180, 254, 0.24)', iconFg: '#DDD6FE',
                ok: DARK_OK, pending: 'rgba(182, 174, 196, 0.56)',
            },
            spotlight: {
                fallbackBg: '#14131B',
                gradient: 'radial-gradient(96% 114% at 100% 0%, rgba(192, 132, 252, 0.22) 0%, rgba(244, 114, 182, 0.07) 38%, rgba(45, 212, 191, 0.07) 62%, transparent 80%)',
                topRim: 'linear-gradient(90deg, transparent 6%, rgba(196, 181, 253, 0.58) 34%, rgba(245, 208, 254, 0.62) 52%, rgba(153, 246, 228, 0.52) 72%, transparent 94%)',
                border: 'rgba(216, 180, 254, 0.34)',
                glow: '0 12px 30px rgba(0, 0, 0, 0.50), inset 0 1px 0 rgba(255, 255, 255, 0.10)',
                title: '#FAFAFA', summary: '#C4B9D6', bullet: '#F1EFF7',
                iconBg: 'rgba(216, 180, 254, 0.14)', iconBorder: 'rgba(216, 180, 254, 0.34)', iconFg: '#EDE9FE',
                ok: DARK_OK, pending: 'rgba(196, 185, 214, 0.62)',
            },
        },
    },
    light: {
        basic: (() => {
            const f: TierFoil = {
                fallbackBg: '#F8FAFC',
                gradient: 'linear-gradient(180deg, #FAFBFC, #F4F6F9)',
                border: 'rgba(15, 23, 42, 0.08)',
                title: null, summary: null, bullet: null,
                iconBg: 'rgba(15, 23, 42, 0.05)', iconBorder: 'rgba(15, 23, 42, 0.10)', iconFg: '#475569',
                ok: LIGHT_OK, pending: 'rgba(71, 85, 105, 0.55)',
            };
            return { base: f, spotlight: { ...f, border: 'rgba(15, 23, 42, 0.16)' } };
        })(),
        plus: {
            base: {
                fallbackBg: '#FFFFFF',
                gradient: 'radial-gradient(88% 105% at 100% 0%, rgba(59, 130, 246, 0.08) 0%, transparent 66%)',
                border: 'rgba(15, 23, 42, 0.10)',
                title: '#0F172A', summary: '#475569', bullet: '#1E293B',
                iconBg: 'rgba(37, 99, 235, 0.07)', iconBorder: 'rgba(37, 99, 235, 0.18)', iconFg: '#1D4ED8',
                ok: LIGHT_OK, pending: 'rgba(71, 85, 105, 0.55)',
            },
            spotlight: {
                fallbackBg: '#FFFFFF',
                gradient: 'radial-gradient(92% 110% at 100% 0%, rgba(59, 130, 246, 0.13) 0%, rgba(14, 165, 233, 0.04) 44%, transparent 72%)',
                topRim: 'linear-gradient(90deg, transparent 8%, rgba(37, 99, 235, 0.42) 50%, transparent 92%)',
                border: 'rgba(37, 99, 235, 0.28)',
                glow: '0 8px 22px rgba(15, 23, 42, 0.07), inset 0 1px 0 rgba(255, 255, 255, 0.9)',
                title: '#0F172A', summary: '#334155', bullet: '#0F172A',
                iconBg: 'rgba(37, 99, 235, 0.10)', iconBorder: 'rgba(37, 99, 235, 0.24)', iconFg: '#1D4ED8',
                ok: LIGHT_OK, pending: 'rgba(51, 65, 85, 0.58)',
            },
        },
        pro: {
            base: {
                fallbackBg: '#FFFFFF',
                gradient: 'radial-gradient(90% 105% at 100% 0%, rgba(139, 92, 246, 0.08) 0%, rgba(20, 184, 166, 0.04) 46%, transparent 72%)',
                topRim: 'linear-gradient(90deg, transparent 12%, rgba(139, 92, 246, 0.28) 44%, rgba(20, 184, 166, 0.22) 68%, transparent 90%)',
                border: 'rgba(124, 58, 237, 0.16)',
                title: '#0F172A', summary: '#475569', bullet: '#1E293B',
                iconBg: 'rgba(124, 58, 237, 0.07)', iconBorder: 'rgba(124, 58, 237, 0.18)', iconFg: '#6D28D9',
                ok: LIGHT_OK, pending: 'rgba(71, 85, 105, 0.55)',
            },
            spotlight: {
                fallbackBg: '#FFFFFF',
                gradient: 'radial-gradient(96% 112% at 100% 0%, rgba(139, 92, 246, 0.14) 0%, rgba(236, 72, 153, 0.05) 40%, rgba(20, 184, 166, 0.05) 66%, transparent 80%)',
                topRim: 'linear-gradient(90deg, transparent 6%, rgba(124, 58, 237, 0.44) 36%, rgba(219, 39, 119, 0.34) 54%, rgba(13, 148, 136, 0.36) 72%, transparent 94%)',
                border: 'rgba(124, 58, 237, 0.30)',
                glow: '0 10px 24px rgba(15, 23, 42, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.9)',
                title: '#0F172A', summary: '#334155', bullet: '#0F172A',
                iconBg: 'rgba(124, 58, 237, 0.10)', iconBorder: 'rgba(124, 58, 237, 0.24)', iconFg: '#6D28D9',
                ok: LIGHT_OK, pending: 'rgba(51, 65, 85, 0.58)',
            },
        },
    },
};

export function tierFoil(tier: YulorTierId, scheme: TierScheme, spotlight: boolean): TierFoil {
    const entry = FOILS[scheme][tier];
    return spotlight ? entry.spotlight : entry.base;
}

/** The target of the next upgrade and the tier in use carry the focal catchlight. */
export function isTierSpotlight(state: TierStateKind): boolean {
    return state === 'current' || state === 'next';
}

/** Web-only sheen hook, as `data-yulor-prism` flags (never emitted on native). */
export function prismProps(flags: Array<'sheen'>): { dataSet?: Record<string, string> } {
    if (Platform.OS !== 'web' || flags.length === 0) return {};
    return { dataSet: { yulorPrism: flags.join(' ') } };
}

/** Surface style: solid obsidian/ceramic everywhere, corner radial sheen and crisp depth on Web. */
export function foilSurfaceStyle(foil: TierFoil): Record<string, unknown> {
    const base: Record<string, unknown> = { backgroundColor: foil.fallbackBg, borderColor: foil.border };
    if (Platform.OS !== 'web') return base;
    return {
        ...base,
        backgroundImage: foil.gradient,
        ...(foil.glow ? { boxShadow: foil.glow } : null),
    };
}

/** Pill surface from a TierInk: solid on native, optional subtle gradient on Web. */
export function inkSurfaceStyle(ink: TierInk): Record<string, unknown> {
    const base: Record<string, unknown> = { backgroundColor: ink.bg, borderColor: ink.border };
    if (Platform.OS === 'web' && ink.gradient) base.backgroundImage = ink.gradient;
    return base;
}

/** Frosted architectural state pill on a plus/pro obsidian or ceramic card. */
export function tierStateInk(tier: Exclude<YulorTierId, 'basic'>, state: TierStateKind, scheme: TierScheme): TierInk {
    const dark = scheme === 'dark';
    if (state === 'next') {
        if (tier === 'plus') {
            return dark
                ? { fg: '#BAE6FD', bg: 'rgba(56, 189, 248, 0.14)', border: 'rgba(125, 211, 252, 0.34)' }
                : { fg: '#1D4ED8', bg: '#EFF6FF', border: 'rgba(37, 99, 235, 0.26)' };
        }
        return dark
            ? { fg: '#E9D5FF', bg: 'rgba(168, 85, 247, 0.16)', border: 'rgba(216, 180, 254, 0.38)' }
            : { fg: '#6D28D9', bg: '#F5F3FF', border: 'rgba(124, 58, 237, 0.28)' };
    }
    if (state === 'unlocked') {
        return dark
            ? { fg: '#86EFAC', bg: 'rgba(34, 197, 94, 0.14)', border: 'rgba(74, 222, 128, 0.32)' }
            : { fg: '#15803D', bg: '#F0FDF4', border: 'rgba(22, 163, 74, 0.26)' };
    }
    if (state === 'current') {
        return dark
            ? { fg: '#F4F4F5', bg: 'rgba(255, 255, 255, 0.10)', border: 'rgba(255, 255, 255, 0.22)' }
            : { fg: '#0F172A', bg: 'rgba(15, 23, 42, 0.06)', border: 'rgba(15, 23, 42, 0.16)' };
    }
    return dark
        ? { fg: '#A1A1AA', bg: 'rgba(255, 255, 255, 0.05)', border: 'rgba(255, 255, 255, 0.11)' }
        : { fg: '#64748B', bg: 'rgba(15, 23, 42, 0.04)', border: 'rgba(15, 23, 42, 0.10)' };
}

/** Tier tint for plain surfaces (steps pill, summary card icon/title). */
export function tierTint(tier: YulorTierId, scheme: TierScheme): TierInk | null {
    const dark = scheme === 'dark';
    if (tier === 'plus') {
        return dark
            ? { fg: '#93C5FD', bg: 'rgba(96, 165, 250, 0.11)', border: 'rgba(147, 197, 253, 0.26)' }
            : { fg: '#1D4ED8', bg: 'rgba(37, 99, 235, 0.07)', border: 'rgba(37, 99, 235, 0.22)' };
    }
    if (tier === 'pro') {
        return dark
            ? { fg: '#DDD6FE', bg: 'rgba(192, 132, 252, 0.12)', border: 'rgba(216, 180, 254, 0.28)' }
            : { fg: '#6D28D9', bg: 'rgba(124, 58, 237, 0.07)', border: 'rgba(124, 58, 237, 0.24)' };
    }
    return null;
}

export interface TierCtaVisual {
    fallbackBg: string;
    gradient: string;
    border: string;
    glow: string;
    ink: string;
}

/**
 * Architectural high-contrast CTA for upgrade actions (porcelain platinum on dark,
 * deep obsidian ink on light); null for `manage`, which stays a calm neutral button.
 */
export function tierCtaVisual(action: YulorTierUpgradeAction, scheme: TierScheme = 'dark'): TierCtaVisual | null {
    if (action === 'manage') return null;
    if (scheme === 'dark') {
        return {
            fallbackBg: '#F4F4F5',
            gradient: 'linear-gradient(180deg, #FFFFFF 0%, #E4E4E7 100%)',
            border: 'rgba(255, 255, 255, 0.88)',
            glow: '0 6px 20px rgba(0, 0, 0, 0.42), inset 0 1px 0 rgba(255, 255, 255, 1)',
            ink: '#09090B',
        };
    }
    return {
        fallbackBg: '#111827',
        gradient: 'linear-gradient(180deg, #1F2937 0%, #0F172A 100%)',
        border: '#0F172A',
        glow: '0 6px 18px rgba(15, 23, 42, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
        ink: '#FFFFFF',
    };
}

export function ctaSurfaceStyle(cta: TierCtaVisual): Record<string, unknown> {
    const base: Record<string, unknown> = { backgroundColor: cta.fallbackBg, borderColor: cta.border };
    if (Platform.OS !== 'web') return base;
    return { ...base, backgroundImage: cta.gradient, boxShadow: cta.glow };
}

export interface TierTrackVisual {
    fallbackBg: string;
    gradient: string;
}

/** Refined 3px machined step bar without blurry neon bloom. */
export function tierTrackVisual(tier: YulorTierId): TierTrackVisual {
    if (tier === 'plus') {
        return {
            fallbackBg: '#3B82F6',
            gradient: 'linear-gradient(90deg, #60A5FA, #3B82F6)',
        };
    }
    if (tier === 'pro') {
        return {
            fallbackBg: '#A855F7',
            gradient: 'linear-gradient(90deg, #A78BFA, #E879F9 56%, #5EEAD4)',
        };
    }
    return { fallbackBg: '#64748B', gradient: 'linear-gradient(90deg, #64748B, #94A3B8)' };
}

export function trackSurfaceStyle(track: TierTrackVisual): Record<string, unknown> {
    const base: Record<string, unknown> = { backgroundColor: track.fallbackBg };
    if (Platform.OS !== 'web') return base;
    return { ...base, backgroundImage: track.gradient };
}

/**
 * Compact tier badge in architectural micro-typography: hairline, no icon, no glow.
 * Basic recedes, plus is a cool slate, pro is the one high-contrast mark (obsidian on light, titanium glass on dark).
 */
export function tierBadgeVisual(tier: YulorTierId, scheme: TierScheme): TierInk {
    const dark = scheme === 'dark';
    if (tier === 'pro') {
        return dark
            ? {
                fg: '#FAFAFA',
                bg: 'rgba(255, 255, 255, 0.06)',
                border: 'rgba(255, 255, 255, 0.22)',
                gradient: 'linear-gradient(180deg, rgba(255,255,255,0.12), rgba(255,255,255,0.03))',
            }
            : { fg: '#F4F4F5', bg: '#111318', border: '#111318' };
    }
    if (tier === 'plus') {
        return dark
            ? { fg: '#CBD5E1', bg: 'rgba(148, 163, 184, 0.10)', border: 'rgba(148, 163, 184, 0.38)' }
            : { fg: '#334155', bg: 'rgba(71, 85, 105, 0.06)', border: 'rgba(71, 85, 105, 0.34)' };
    }
    return dark
        ? { fg: 'rgba(255, 255, 255, 0.62)', bg: 'transparent', border: 'rgba(255, 255, 255, 0.14)' }
        : { fg: 'rgba(15, 23, 42, 0.62)', bg: 'transparent', border: 'rgba(15, 23, 42, 0.14)' };
}

/** The one dot a badge may carry: a Companion update is genuinely pending. */
export const TIER_UPDATE_DOT = '#F59E0B';

export interface TierAvatarRingVisual {
    fallbackBg: string;
    gradient: string;
    shadow?: string;
}

/**
 * Gemini-inspired circular avatar ring for subscribed/upgraded capability tiers:
 * basic stays clean without a ring, plus wears a crisp cobalt ring, and pro wears
 * a luminous blue-to-periwinkle conic gradient ring.
 */
export function tierAvatarRingVisual(
    tier: YulorTierId | null | undefined,
    scheme: TierScheme,
): TierAvatarRingVisual | null {
    if (!tier || tier === 'basic') return null;
    const dark = scheme === 'dark';
    if (tier === 'plus') {
        return {
            fallbackBg: '#3B82F6',
            gradient: 'linear-gradient(135deg, #60A5FA 0%, #3B82F6 55%, #2563EB 100%)',
            shadow: dark
                ? '0 0 0 0.5px rgba(147, 197, 253, 0.24)'
                : '0 0 0 0.5px rgba(37, 99, 235, 0.16)',
        };
    }
    return {
        fallbackBg: '#3B82F6',
        gradient: 'conic-gradient(from 215deg, #2563EB 0deg, #3B82F6 105deg, #93C5FD 170deg, #A5B4FC 220deg, #6366F1 285deg, #2563EB 360deg)',
        shadow: dark
            ? '0 0 0 0.5px rgba(147, 197, 253, 0.28), 0 0 10px rgba(59, 130, 246, 0.26)'
            : '0 0 0 0.5px rgba(37, 99, 235, 0.18), 0 0 6px rgba(59, 130, 246, 0.14)',
    };
}

export function avatarRingSurfaceStyle(ring: TierAvatarRingVisual): Record<string, unknown> {
    const base: Record<string, unknown> = { backgroundColor: ring.fallbackBg };
    if (Platform.OS !== 'web') return base;
    return {
        ...base,
        backgroundImage: ring.gradient,
        ...(ring.shadow ? { boxShadow: ring.shadow } : null),
    };
}

/** Tier-tinted obsidian/ceramic background of the summary card: calm on basic. */
export function tierCardFoil(tier: YulorTierId, scheme: TierScheme): { bg: string; gradient?: string; border: string } | null {
    const dark = scheme === 'dark';
    if (tier === 'plus') {
        return {
            bg: dark ? '#15171C' : '#FFFFFF',
            gradient: dark
                ? 'radial-gradient(90% 110% at 100% 0%, rgba(96,165,250,0.13) 0%, transparent 70%)'
                : 'radial-gradient(90% 110% at 100% 0%, rgba(59,130,246,0.08) 0%, transparent 70%)',
            border: dark ? 'rgba(147, 197, 253, 0.22)' : 'rgba(37, 99, 235, 0.20)',
        };
    }
    if (tier === 'pro') {
        return {
            bg: dark ? '#15141A' : '#FFFFFF',
            gradient: dark
                ? 'radial-gradient(92% 112% at 100% 0%, rgba(192,132,252,0.15) 0%, rgba(45,212,191,0.05) 54%, transparent 76%)'
                : 'radial-gradient(92% 112% at 100% 0%, rgba(139,92,246,0.09) 0%, rgba(20,184,166,0.05) 54%, transparent 76%)',
            border: dark ? 'rgba(216, 180, 254, 0.24)' : 'rgba(124, 58, 237, 0.22)',
        };
    }
    return null;
}

export const TIER_PRISM_STYLE_ID = 'yulor-tier-prism';

const PRISM_CSS = `
[data-yulor-prism~="sheen"] { position: relative; overflow: hidden; }
[data-yulor-prism~="sheen"]::after { content: ""; position: absolute; inset: 0; pointer-events: none; border-radius: inherit; background: linear-gradient(110deg, transparent 38%, rgba(255,255,255,0.22) 50%, transparent 62%); transform: translateX(-130%); transition: transform 640ms cubic-bezier(.22, 1, .36, 1); }
[data-yulor-prism~="sheen"]:hover::after { transform: translateX(130%); }
@media (prefers-reduced-motion: reduce) {
  [data-yulor-prism~="sheen"]::after { display: none; }
}
`;

/** Idempotent, Web-only. Safe under SSR and tests (no `document`). */
export function ensureTierPrismStyles(): void {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    if (document.head?.querySelector('style[data-yulor-tier-prism="1"]')) return;
    const el = document.createElement('style');
    el.setAttribute('data-yulor-tier-prism', '1');
    el.textContent = PRISM_CSS;
    document.head?.appendChild(el);
}

export function useTierPrismStyles(): void {
    React.useEffect(() => { ensureTierPrismStyles(); }, []);
}
