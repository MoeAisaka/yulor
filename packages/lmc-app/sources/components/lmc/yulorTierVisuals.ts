/**
 * Scheme C "Prism Foil" for the capability tiers. Pure data and style helpers:
 * every surface has a solid native fallback, and CSS-only properties
 * (gradients, shadows, animation hooks) are emitted on Web only.
 */
import * as React from 'react';
import { Platform } from 'react-native';
import type { YulorTierId, YulorTierUpgradeAction } from '@/utils/lmc/yulorTier';

export type TierScheme = 'dark' | 'light';
export type TierStateKind = 'current' | 'unlocked' | 'next' | 'locked';

export interface TierFoil {
    /** Native solid; also the contrast reference when no gradient renders. */
    fallbackBg: string;
    /** Web gradient. */
    gradient: string;
    /** Web-only dark veil painted above the gradient to hold text contrast on bright stops. */
    scrim?: string;
    border: string;
    glow?: string;
    /** Null on basic: it keeps the theme's own text colors. */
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
    /** Web gradient, when the pill is a luminous one. */
    gradient?: string;
}

const DARK_SCRIM = 'rgba(2, 6, 23, 0.32)';

const DARK_OK = '#86efac';
const LIGHT_OK = '#166534';

const FOILS: Record<TierScheme, Record<YulorTierId, { base: TierFoil; spotlight: TierFoil }>> = {
    dark: {
        basic: (() => {
            const f: TierFoil = {
                fallbackBg: 'rgba(148, 163, 184, 0.10)',
                gradient: 'linear-gradient(135deg, rgba(148,163,184,0.13), rgba(71,85,105,0.08))',
                border: 'rgba(148, 163, 184, 0.22)',
                title: null, summary: null, bullet: null,
                iconBg: 'rgba(148, 163, 184, 0.14)', iconBorder: 'rgba(148, 163, 184, 0.24)', iconFg: '#cbd5e1',
                ok: DARK_OK, pending: 'rgba(203, 213, 225, 0.6)',
            };
            return { base: f, spotlight: { ...f, border: 'rgba(148, 163, 184, 0.40)' } };
        })(),
        plus: {
            base: {
                fallbackBg: '#123b66',
                gradient: 'linear-gradient(128deg, #0f2544 0%, #123b66 48%, #164e63 100%)',
                scrim: DARK_SCRIM,
                border: 'rgba(56, 189, 248, 0.36)',
                title: '#f8fafc', summary: 'rgba(224, 242, 254, 0.88)', bullet: '#f8fafc',
                iconBg: 'rgba(255, 255, 255, 0.14)', iconBorder: 'rgba(255, 255, 255, 0.28)', iconFg: '#e0f2fe',
                ok: DARK_OK, pending: 'rgba(224, 242, 254, 0.62)',
            },
            spotlight: {
                fallbackBg: '#1d4ed8',
                gradient: 'linear-gradient(125deg, #102a56 0%, #1d4ed8 46%, #0891b2 100%)',
                scrim: DARK_SCRIM,
                border: 'rgba(125, 211, 252, 0.62)',
                glow: '0 12px 30px rgba(29,78,216,0.32), inset 0 1px 0 rgba(255,255,255,0.28)',
                title: '#f8fafc', summary: 'rgba(224, 242, 254, 0.88)', bullet: '#f8fafc',
                iconBg: 'rgba(255, 255, 255, 0.14)', iconBorder: 'rgba(255, 255, 255, 0.28)', iconFg: '#e0f2fe',
                ok: DARK_OK, pending: 'rgba(224, 242, 254, 0.62)',
            },
        },
        pro: {
            base: {
                fallbackBg: '#3b1764',
                gradient: 'linear-gradient(128deg, #271547 0%, #3b1764 46%, #134e4a 100%)',
                scrim: DARK_SCRIM,
                border: 'rgba(192, 132, 252, 0.40)',
                title: '#ffffff', summary: 'rgba(245, 243, 255, 0.90)', bullet: '#ffffff',
                iconBg: 'rgba(255, 255, 255, 0.16)', iconBorder: 'rgba(255, 255, 255, 0.34)', iconFg: '#ffffff',
                ok: DARK_OK, pending: 'rgba(245, 243, 255, 0.62)',
            },
            spotlight: {
                fallbackBg: '#7c3aed',
                gradient: 'linear-gradient(125deg, #4c1d95 0%, #7c3aed 38%, #db2777 72%, #0891b2 100%)',
                scrim: DARK_SCRIM,
                border: 'rgba(245, 208, 254, 0.65)',
                glow: '0 14px 36px rgba(124,58,237,0.36), inset 0 1px 0 rgba(255,255,255,0.32)',
                title: '#ffffff', summary: 'rgba(245, 243, 255, 0.90)', bullet: '#ffffff',
                iconBg: 'rgba(255, 255, 255, 0.16)', iconBorder: 'rgba(255, 255, 255, 0.34)', iconFg: '#ffffff',
                ok: DARK_OK, pending: 'rgba(245, 243, 255, 0.62)',
            },
        },
    },
    light: {
        basic: (() => {
            const f: TierFoil = {
                fallbackBg: '#f1f5f9',
                gradient: 'linear-gradient(135deg, #f8fafc, #f1f5f9)',
                border: 'rgba(100, 116, 139, 0.22)',
                title: null, summary: null, bullet: null,
                iconBg: 'rgba(100, 116, 139, 0.10)', iconBorder: 'rgba(100, 116, 139, 0.20)', iconFg: '#475569',
                ok: LIGHT_OK, pending: 'rgba(71, 85, 105, 0.55)',
            };
            return { base: f, spotlight: { ...f, border: 'rgba(100, 116, 139, 0.40)' } };
        })(),
        plus: {
            base: {
                fallbackBg: '#dbeafe',
                gradient: 'linear-gradient(130deg, #e0f2fe 0%, #dbeafe 50%, #e0e7ff 100%)',
                border: 'rgba(37, 99, 235, 0.30)',
                title: '#0f172a', summary: '#1e3a8a', bullet: '#0f172a',
                iconBg: 'rgba(255, 255, 255, 0.72)', iconBorder: 'rgba(37, 99, 235, 0.28)', iconFg: '#1d4ed8',
                ok: LIGHT_OK, pending: 'rgba(30, 58, 138, 0.55)',
            },
            spotlight: {
                fallbackBg: '#c7d2fe',
                gradient: 'linear-gradient(128deg, #bae6fd 0%, #c7d2fe 52%, #a5f3fc 100%)',
                border: 'rgba(37, 99, 235, 0.52)',
                glow: '0 10px 26px rgba(37,99,235,0.16)',
                title: '#0f172a', summary: '#1e3a8a', bullet: '#0f172a',
                iconBg: 'rgba(255, 255, 255, 0.72)', iconBorder: 'rgba(37, 99, 235, 0.28)', iconFg: '#1d4ed8',
                ok: LIGHT_OK, pending: 'rgba(30, 58, 138, 0.55)',
            },
        },
        pro: {
            base: {
                fallbackBg: '#fce7f3',
                gradient: 'linear-gradient(130deg, #f3e8ff 0%, #fce7f3 52%, #cffafe 100%)',
                border: 'rgba(139, 92, 246, 0.30)',
                title: '#0f172a', summary: '#4c1d95', bullet: '#0f172a',
                iconBg: 'rgba(255, 255, 255, 0.75)', iconBorder: 'rgba(139, 92, 246, 0.32)', iconFg: '#7c3aed',
                ok: LIGHT_OK, pending: 'rgba(76, 29, 149, 0.5)',
            },
            spotlight: {
                fallbackBg: '#fbcfe8',
                gradient: 'linear-gradient(128deg, #e9d5ff 0%, #fbcfe8 48%, #a5f3fc 100%)',
                border: 'rgba(139, 92, 246, 0.54)',
                glow: '0 12px 28px rgba(139,92,246,0.18)',
                title: '#0f172a', summary: '#4c1d95', bullet: '#0f172a',
                iconBg: 'rgba(255, 255, 255, 0.75)', iconBorder: 'rgba(139, 92, 246, 0.32)', iconFg: '#7c3aed',
                ok: LIGHT_OK, pending: 'rgba(76, 29, 149, 0.5)',
            },
        },
    },
};

export function tierFoil(tier: YulorTierId, scheme: TierScheme, spotlight: boolean): TierFoil {
    const entry = FOILS[scheme][tier];
    return spotlight ? entry.spotlight : entry.base;
}

/** The target of the next upgrade and the tier in use carry the luminosity. */
export function isTierSpotlight(state: TierStateKind): boolean {
    return state === 'current' || state === 'next';
}

/** Web-only drift/sheen hooks, as `data-yulor-prism` flags (never emitted on native). */
export function prismProps(flags: Array<'drift' | 'sheen'>): { dataSet?: Record<string, string> } {
    if (Platform.OS !== 'web' || flags.length === 0) return {};
    return { dataSet: { yulorPrism: flags.join(' ') } };
}

/** Surface style: solid color and border everywhere, gradient and glow on Web. */
export function foilSurfaceStyle(foil: TierFoil): Record<string, unknown> {
    const base: Record<string, unknown> = { backgroundColor: foil.fallbackBg, borderColor: foil.border };
    if (Platform.OS !== 'web') return base;
    return {
        ...base,
        backgroundImage: foil.scrim ? `linear-gradient(${foil.scrim}, ${foil.scrim}), ${foil.gradient}` : foil.gradient,
        ...(foil.glow ? { boxShadow: foil.glow } : null),
    };
}

/** Pill surface from a TierInk: solid on native, gradient (when luminous) on Web. */
export function inkSurfaceStyle(ink: TierInk): Record<string, unknown> {
    const base: Record<string, unknown> = { backgroundColor: ink.bg, borderColor: ink.border };
    if (Platform.OS === 'web' && ink.gradient) base.backgroundImage = ink.gradient;
    return base;
}

const NEXT_PLUS_GRADIENT = 'linear-gradient(115deg, #0369a1, #2563eb)';
const NEXT_PRO_GRADIENT = 'linear-gradient(115deg, #7c3aed, #db2777 55%, #0e7490)';

/** State pill on a plus/pro foil card. */
export function tierStateInk(tier: Exclude<YulorTierId, 'basic'>, state: TierStateKind, scheme: TierScheme): TierInk {
    const dark = scheme === 'dark';
    if (state === 'next') {
        return tier === 'plus'
            ? { fg: '#ffffff', bg: '#2563eb', border: 'rgba(255, 255, 255, 0.35)', gradient: NEXT_PLUS_GRADIENT }
            : { fg: '#ffffff', bg: '#7c3aed', border: 'rgba(255, 255, 255, 0.35)', gradient: NEXT_PRO_GRADIENT };
    }
    if (state === 'unlocked') {
        return dark
            ? { fg: DARK_OK, bg: 'rgba(34, 197, 94, 0.18)', border: 'rgba(134, 239, 172, 0.40)' }
            : { fg: LIGHT_OK, bg: 'rgba(22, 163, 74, 0.14)', border: 'rgba(22, 163, 74, 0.34)' };
    }
    if (state === 'current') {
        // Pro: frosted prism glass; plus: frosted sky.
        if (tier === 'pro') {
            return dark
                ? { fg: '#ffffff', bg: 'rgba(255, 255, 255, 0.18)', border: 'rgba(255, 255, 255, 0.42)' }
                : { fg: '#6d28d9', bg: 'rgba(255, 255, 255, 0.78)', border: 'rgba(139, 92, 246, 0.40)' };
        }
        return dark
            ? { fg: '#e0f2fe', bg: 'rgba(255, 255, 255, 0.16)', border: 'rgba(224, 242, 254, 0.40)' }
            : { fg: '#1d4ed8', bg: 'rgba(255, 255, 255, 0.78)', border: 'rgba(37, 99, 235, 0.36)' };
    }
    return dark
        ? { fg: 'rgba(248, 250, 252, 0.86)', bg: 'rgba(255, 255, 255, 0.10)', border: 'rgba(255, 255, 255, 0.22)' }
        : { fg: '#475569', bg: 'rgba(255, 255, 255, 0.62)', border: 'rgba(100, 116, 139, 0.28)' };
}

/** Tier tint for plain surfaces (steps pill, summary card icon/title). */
export function tierTint(tier: YulorTierId, scheme: TierScheme): TierInk | null {
    const dark = scheme === 'dark';
    if (tier === 'plus') {
        return dark
            ? { fg: '#7dd3fc', bg: 'rgba(56, 189, 248, 0.16)', border: 'rgba(125, 211, 252, 0.40)' }
            : { fg: '#1d4ed8', bg: 'rgba(37, 99, 235, 0.09)', border: 'rgba(37, 99, 235, 0.30)' };
    }
    if (tier === 'pro') {
        return dark
            ? { fg: '#d8b4fe', bg: 'rgba(168, 85, 247, 0.18)', border: 'rgba(216, 180, 254, 0.42)' }
            : { fg: '#6d28d9', bg: 'rgba(139, 92, 246, 0.10)', border: 'rgba(139, 92, 246, 0.32)' };
    }
    return null;
}

export interface TierCtaVisual {
    fallbackBg: string;
    gradient: string;
    glow: string;
    ink: string;
    drift: boolean;
}

/** Luminous CTA for upgrade actions; null for `manage`, which stays a calm neutral button. */
export function tierCtaVisual(action: YulorTierUpgradeAction): TierCtaVisual | null {
    if (action === 'ssh') {
        return {
            fallbackBg: '#2563eb',
            gradient: 'linear-gradient(115deg, #0369a1, #2563eb 52%, #4f46e5)',
            glow: '0 8px 22px rgba(37,99,235,0.30)',
            ink: '#ffffff',
            drift: false,
        };
    }
    if (action === 'companion' || action === 'upgrade_companion') {
        return {
            fallbackBg: '#7c3aed',
            gradient: 'linear-gradient(115deg, #7c3aed, #db2777 52%, #0e7490)',
            glow: '0 8px 22px rgba(124,58,237,0.32)',
            ink: '#ffffff',
            drift: true,
        };
    }
    return null;
}

export function ctaSurfaceStyle(cta: TierCtaVisual): Record<string, unknown> {
    const base: Record<string, unknown> = { backgroundColor: cta.fallbackBg, borderColor: cta.fallbackBg };
    if (Platform.OS !== 'web') return base;
    return { ...base, backgroundImage: cta.gradient, boxShadow: cta.glow };
}

export interface TierTrackVisual {
    fallbackBg: string;
    gradient: string;
    glow?: string;
}

/** 4px energy track of one step. */
export function tierTrackVisual(tier: YulorTierId): TierTrackVisual {
    if (tier === 'plus') {
        return {
            fallbackBg: '#2563eb',
            gradient: 'linear-gradient(90deg, #22d3ee, #2563eb 55%, #6366f1)',
            glow: '0 0 8px rgba(56,189,248,0.45)',
        };
    }
    if (tier === 'pro') {
        return {
            fallbackBg: '#8b5cf6',
            gradient: 'linear-gradient(90deg, #8b5cf6, #ec4899 55%, #06b6d4)',
            glow: '0 0 8px rgba(168,85,247,0.45)',
        };
    }
    return { fallbackBg: '#64748b', gradient: 'linear-gradient(90deg, #94a3b8, #60a5fa)' };
}

export function trackSurfaceStyle(track: TierTrackVisual): Record<string, unknown> {
    const base: Record<string, unknown> = { backgroundColor: track.fallbackBg };
    if (Platform.OS !== 'web') return base;
    return { ...base, backgroundImage: track.gradient, ...(track.glow ? { boxShadow: track.glow } : null) };
}

export interface TierBadgeVisual extends TierInk {
    dot: string;
    dotGlow?: string;
}

/** Compact sidebar pill: sky-indigo for plus, violet-rose-cyan prism for pro; null keeps basic on theme tones. */
export function tierBadgeVisual(tier: YulorTierId, scheme: TierScheme): TierBadgeVisual | null {
    const dark = scheme === 'dark';
    if (tier === 'plus') {
        return {
            fg: dark ? '#bae6fd' : '#1d4ed8',
            bg: dark ? 'rgba(56, 189, 248, 0.20)' : 'rgba(37, 99, 235, 0.10)',
            border: dark ? 'rgba(125, 211, 252, 0.46)' : 'rgba(37, 99, 235, 0.32)',
            gradient: dark
                ? 'linear-gradient(115deg, rgba(14,165,233,0.26), rgba(99,102,241,0.24))'
                : 'linear-gradient(115deg, rgba(14,165,233,0.14), rgba(99,102,241,0.14))',
            dot: dark ? '#7dd3fc' : '#2563eb',
            dotGlow: dark ? '0 0 6px rgba(125,211,252,0.8)' : '0 0 5px rgba(37,99,235,0.45)',
        };
    }
    if (tier === 'pro') {
        return {
            fg: dark ? '#f3e8ff' : '#6d28d9',
            bg: dark ? 'rgba(168, 85, 247, 0.22)' : 'rgba(139, 92, 246, 0.11)',
            border: dark ? 'rgba(216, 180, 254, 0.50)' : 'rgba(139, 92, 246, 0.34)',
            gradient: dark
                ? 'linear-gradient(115deg, rgba(139,92,246,0.32), rgba(244,63,94,0.24) 55%, rgba(6,182,212,0.26))'
                : 'linear-gradient(115deg, rgba(139,92,246,0.16), rgba(244,63,94,0.12) 55%, rgba(6,182,212,0.14))',
            dot: dark ? '#f0abfc' : '#a21caf',
            dotGlow: dark ? '0 0 6px rgba(240,171,252,0.8)' : '0 0 5px rgba(162,28,175,0.4)',
        };
    }
    return null;
}

/** Tier-tinted background of the summary card: calm on basic. */
export function tierCardFoil(tier: YulorTierId, scheme: TierScheme): { bg: string; gradient?: string; border: string } | null {
    const dark = scheme === 'dark';
    if (tier === 'plus') {
        return {
            bg: dark ? 'rgba(56, 189, 248, 0.08)' : 'rgba(37, 99, 235, 0.05)',
            gradient: dark
                ? 'linear-gradient(120deg, rgba(14,165,233,0.14), rgba(99,102,241,0.10))'
                : 'linear-gradient(120deg, rgba(14,165,233,0.10), rgba(99,102,241,0.07))',
            border: dark ? 'rgba(125, 211, 252, 0.28)' : 'rgba(37, 99, 235, 0.24)',
        };
    }
    if (tier === 'pro') {
        return {
            bg: dark ? 'rgba(168, 85, 247, 0.09)' : 'rgba(139, 92, 246, 0.06)',
            gradient: dark
                ? 'linear-gradient(120deg, rgba(139,92,246,0.16), rgba(236,72,153,0.10) 55%, rgba(6,182,212,0.10))'
                : 'linear-gradient(120deg, rgba(139,92,246,0.11), rgba(236,72,153,0.07) 55%, rgba(6,182,212,0.08))',
            border: dark ? 'rgba(216, 180, 254, 0.30)' : 'rgba(139, 92, 246, 0.26)',
        };
    }
    return null;
}

export const TIER_PRISM_STYLE_ID = 'yulor-tier-prism';

const PRISM_CSS = `
@keyframes yulor-prism-drift { 0% { background-position: 0% 50%; } 50% { background-position: 100% 50%; } 100% { background-position: 0% 50%; } }
[data-yulor-prism~="sheen"] { position: relative; overflow: hidden; }
[data-yulor-prism~="sheen"]::after { content: ""; position: absolute; inset: 0; pointer-events: none; border-radius: inherit; background: linear-gradient(110deg, transparent 36%, rgba(255,255,255,0.20) 50%, transparent 64%); transform: translateX(-130%); transition: transform 720ms ease; }
[data-yulor-prism~="sheen"]:hover::after { transform: translateX(130%); }
@media (prefers-reduced-motion: no-preference) {
  [data-yulor-prism~="drift"] { background-size: 200% 200% !important; animation: yulor-prism-drift 9.5s ease infinite; }
}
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
