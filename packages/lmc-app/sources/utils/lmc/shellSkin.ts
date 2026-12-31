/** The main shell skin: what a valid one is, what it may never do, and which theme colours it stands in for. */
import { mixHex } from '@/sync/personalizationPalette';

export const SHELL_SKIN_TOKEN_KEYS = [
    'canvasBg', 'canvasText', 'canvasTextMuted',
    'sidebarBg', 'sidebarActiveBg', 'sidebarActiveText',
    'accent', 'accentText',
    'composerBg', 'composerBorder',
    'headerBg', 'headerTint',
] as const;
export type ShellSkinTokenKey = (typeof SHELL_SKIN_TOKEN_KEYS)[number];
export type ShellSkinTokens = Record<ShellSkinTokenKey, string>;
export type ShellSkinScheme = 'light' | 'dark';
export type ShellSkinStickerPosition = 'top-right' | 'bottom-right';

export interface ShellSkinConfig {
    light: ShellSkinTokens;
    dark: ShellSkinTokens;
    backgroundImageFile?: string | null;
    backgroundOpacity?: number;
    readabilityScrim?: number;
    cornerStickerFile?: string | null;
    cornerStickerSize?: number;
    cornerStickerPosition?: ShellSkinStickerPosition;
}

export const SHELL_SKIN_LIMITS = {
    minContrast: 4.5,
    backgroundOpacity: { min: 0, max: 0.18, fallback: 0.12 },
    readabilityScrim: { min: 0, max: 0.45, fallback: 0.2 },
    stickerSize: { min: 24, max: 72, fallback: 56 },
} as const;

/** The stock look in the same twelve tokens; a new skin starts from it. */
export const DEFAULT_SHELL_SKIN_TOKENS: Record<ShellSkinScheme, ShellSkinTokens> = {
    light: {
        canvasBg: '#FFFFFF', canvasText: '#1F2023', canvasTextMuted: '#62666D',
        sidebarBg: '#F6F7F9', sidebarActiveBg: '#E6EBF5', sidebarActiveText: '#1F2023',
        accent: '#2457C5', accentText: '#FFFFFF',
        composerBg: '#FFFFFF', composerBorder: '#DADDE3',
        headerBg: '#FFFFFF', headerTint: '#1F2023',
    },
    dark: {
        canvasBg: '#212121', canvasText: '#ECECEC', canvasTextMuted: '#A8A8AD',
        sidebarBg: '#1A1A1C', sidebarActiveBg: '#34363C', sidebarActiveText: '#FFFFFF',
        accent: '#8AB4F8', accentText: '#10203A',
        composerBg: '#2C2C2E', composerBorder: '#46474B',
        headerBg: '#212121', headerTint: '#ECECEC',
    },
};

/** Every ink with the ground it is read on. */
export const SHELL_SKIN_TEXT_PAIRS: ReadonlyArray<readonly [ink: ShellSkinTokenKey, ground: ShellSkinTokenKey]> = [
    ['canvasText', 'canvasBg'],
    ['canvasTextMuted', 'canvasBg'],
    ['canvasText', 'sidebarBg'],
    ['canvasTextMuted', 'sidebarBg'],
    ['sidebarActiveText', 'sidebarActiveBg'],
    ['accentText', 'accent'],
    ['canvasText', 'composerBg'],
    ['canvasTextMuted', 'composerBg'],
    ['headerTint', 'headerBg'],
];

/** The workshop's own limits for a submission's names. */
export const SHELL_SKIN_NAME_MAX = { zh: 32, en: 48 } as const;

/** The names as they are sent: one left empty takes the other's words, and must then fit the limit of the field it fills. */
export function shellSkinNames(zh: string, en: string): { nameZh: string; nameEn: string; problem: 'missing' | 'zh' | 'en' | null } {
    const nameZh = zh.trim() || en.trim();
    const nameEn = en.trim() || zh.trim();
    return { nameZh, nameEn, problem: !nameZh ? 'missing' : nameZh.length > SHELL_SKIN_NAME_MAX.zh ? 'zh' : nameEn.length > SHELL_SKIN_NAME_MAX.en ? 'en' : null };
}

const HEX = /^#[0-9a-f]{6}$/i;
const ASSET_FILE = /^[a-f0-9]{24,64}\.(?:png|webp|gif|jpg)$/;
export const isShellSkinHex = (value: unknown): value is string => typeof value === 'string' && HEX.test(value);

function luminance(hex: string): number {
    const channel = (at: number) => {
        const value = parseInt(hex.slice(at, at + 2), 16) / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG 2 contrast; 0 when either colour is not `#RRGGBB`, so an unreadable value never passes. */
export function shellSkinContrast(a: string, b: string): number {
    if (!isShellSkinHex(a) || !isShellSkinHex(b)) return 0;
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
}

export type ShellSkinIssue =
    | { kind: 'color'; scheme: ShellSkinScheme; token: ShellSkinTokenKey }
    | { kind: 'contrast'; scheme: ShellSkinScheme; ink: ShellSkinTokenKey; ground: ShellSkinTokenKey; ratio: number }
    /** Icons keep the app's own light or dark ink, so a light palette stays light and a dark one dark. */
    | { kind: 'polarity'; scheme: ShellSkinScheme; ground: ShellSkinTokenKey };

const GROUNDS: readonly ShellSkinTokenKey[] = ['canvasBg', 'sidebarBg', 'composerBg', 'headerBg'];
/** The luminance at which black and white read equally well. */
const MIDDLE = 0.179;

export function shellSkinTokenIssues(tokens: Partial<ShellSkinTokens> | null | undefined, scheme: ShellSkinScheme): ShellSkinIssue[] {
    const bad = SHELL_SKIN_TOKEN_KEYS.filter((token) => !isShellSkinHex(tokens?.[token]));
    if (!tokens || bad.length > 0) return bad.map((token) => ({ kind: 'color', scheme, token }));
    const full = tokens as ShellSkinTokens;
    const issues: ShellSkinIssue[] = GROUNDS
        .filter((ground) => (luminance(full[ground]) > MIDDLE) !== (scheme === 'light'))
        .map((ground) => ({ kind: 'polarity', scheme, ground }));
    for (const [ink, ground] of SHELL_SKIN_TEXT_PAIRS) {
        const ratio = shellSkinContrast(full[ink], full[ground]);
        if (ratio < SHELL_SKIN_LIMITS.minContrast) issues.push({ kind: 'contrast', scheme, ink, ground, ratio });
    }
    return issues;
}

export function shellSkinIssues(config: Pick<ShellSkinConfig, 'light' | 'dark'> | null | undefined): ShellSkinIssue[] {
    return [...shellSkinTokenIssues(config?.light, 'light'), ...shellSkinTokenIssues(config?.dark, 'dark')];
}

/** The lowest contrast of any ink on its ground in one palette. */
export function lowestShellSkinContrast(tokens: ShellSkinTokens): number {
    return Math.min(...SHELL_SKIN_TEXT_PAIRS.map(([ink, ground]) => shellSkinContrast(tokens[ink], tokens[ground])));
}

const clamp = (value: unknown, range: { min: number; max: number; fallback: number }) =>
    (typeof value === 'number' && Number.isFinite(value) ? Math.max(range.min, Math.min(range.max, value)) : range.fallback);
const asset = (file: unknown): string | null => (typeof file === 'string' && ASSET_FILE.test(file) ? `/v1/lmc/honors/assets/${file}` : null);

/**
 * How strong the picture may be before the text over it drops below the minimum, whatever the picture
 * shows: its worst pixel is pure black or pure white. Never above the 18% cap.
 */
export function safeShellSkinBackgroundOpacity(tokens: ShellSkinTokens, opacity: unknown, scrim: unknown): number {
    const wanted = clamp(opacity, SHELL_SKIN_LIMITS.backgroundOpacity);
    const veil = clamp(scrim, SHELL_SKIN_LIMITS.readabilityScrim);
    const reads = (strength: number) => ['#000000', '#FFFFFF'].every((pixel) => {
        const ground = mixHex(tokens.canvasBg, pixel, strength * (1 - veil));
        return shellSkinContrast(tokens.canvasText, ground) >= SHELL_SKIN_LIMITS.minContrast
            && shellSkinContrast(tokens.canvasTextMuted, ground) >= SHELL_SKIN_LIMITS.minContrast;
    });
    for (let percent = Math.round(wanted * 100); percent > 0; percent -= 1) {
        if (reads(percent / 100)) return percent / 100;
    }
    return 0;
}

export interface ResolvedShellSkin {
    scheme: ShellSkinScheme;
    tokens: ShellSkinTokens;
    background: { assetUrl: string; opacity: number; scrim: number } | null;
    sticker: { assetUrl: string; size: number; position: ShellSkinStickerPosition } | null;
}

/** What the shell wears in one colour mode. Null means the stock look: a skin with a broken palette is never half worn. */
export function resolveShellSkin(config: ShellSkinConfig | null | undefined, scheme: ShellSkinScheme): ResolvedShellSkin | null {
    if (!config || typeof config !== 'object' || shellSkinIssues(config).length > 0) return null;
    const tokens = config[scheme];
    const picture = asset(config.backgroundImageFile);
    const opacity = picture ? safeShellSkinBackgroundOpacity(tokens, config.backgroundOpacity, config.readabilityScrim) : 0;
    const sticker = asset(config.cornerStickerFile);
    return {
        scheme,
        tokens,
        background: picture && opacity > 0 ? { assetUrl: picture, opacity, scrim: clamp(config.readabilityScrim, SHELL_SKIN_LIMITS.readabilityScrim) } : null,
        sticker: sticker ? {
            assetUrl: sticker,
            size: Math.round(clamp(config.cornerStickerSize, SHELL_SKIN_LIMITS.stickerSize)),
            position: config.cornerStickerPosition === 'top-right' ? 'top-right' : 'bottom-right',
        } : null,
    };
}

/**
 * The chat itself and the page a new one starts on. Every other page keeps the stock look, the ones
 * below a session included: its files, its info and the recent list.
 */
export function isMainShellPath(pathname: string | null | undefined): boolean {
    const path = (pathname ?? '').replace(/\/+$/, '') || '/';
    if (path === '/' || path === '/new') return true;
    const session = /^\/session\/([^/]+)$/.exec(path);
    return session !== null && session[1] !== 'recent';
}

export type ShellSkinRegion = 'sidebar' | 'canvas' | 'header' | 'composer';

/** The theme colours one part of the shell takes from the skin; everything not named here stays the theme's. */
export function shellSkinColors({ tokens, scheme }: Pick<ResolvedShellSkin, 'tokens' | 'scheme'>, region: ShellSkinRegion) {
    const ground = region === 'sidebar' ? tokens.sidebarBg : region === 'composer' ? tokens.composerBg : region === 'header' ? tokens.headerBg : tokens.canvasBg;
    const text = region === 'header' ? tokens.headerTint : tokens.canvasText;
    const step = (ratio: number) => mixHex(ground, text, ratio);
    // No quiet ink is checked against the header's ground, so the header derives its own.
    const quiet = region === 'header' ? headerQuiet(tokens) : tokens.canvasTextMuted;
    // A raised fill must not take either text below the minimum: it stops where that would happen, and is the checked ground at worst.
    const fill = (ratio: number) => {
        for (let part = ratio; part > 0.005; part -= 0.01) {
            if ([text, quiet].every((ink) => shellSkinContrast(ink, step(part)) >= SHELL_SKIN_LIMITS.minContrast)) return step(part);
        }
        return ground;
    };
    return {
        surface: ground,
        surfaceHigh: region === 'composer' ? ground : fill(scheme === 'dark' ? 0.06 : 0.04),
        surfaceHighest: fill(scheme === 'dark' ? 0.1 : 0.07),
        surfacePressed: fill(0.08),
        surfaceSelected: region === 'sidebar' ? tokens.sidebarActiveBg : fill(0.08),
        divider: region === 'composer' ? tokens.composerBorder : step(0.14),
        text,
        textSecondary: quiet,
        groupped: { background: ground, sectionTitle: tokens.canvasTextMuted },
        header: { background: tokens.headerBg, tint: tokens.headerTint },
        input: { background: ground, text },
        button: { primary: { background: tokens.accent, tint: tokens.accentText } },
    };
}

function headerQuiet({ headerTint, headerBg }: ShellSkinTokens): string {
    for (let part = 0.3; part > 0; part -= 0.05) {
        const ink = mixHex(headerTint, headerBg, part);
        if (shellSkinContrast(ink, headerBg) >= SHELL_SKIN_LIMITS.minContrast) return ink;
    }
    return headerTint;
}

type ColorTree = { [key: string]: string | ColorTree };

/** Lays the skin's colours over a theme's without touching the theme. */
export function overlayColors<T extends object>(base: T, over: ColorTree): T {
    const next = { ...base } as Record<string, unknown>;
    for (const [key, value] of Object.entries(over)) {
        const current = next[key];
        next[key] = typeof value === 'string' ? value : overlayColors(typeof current === 'object' && current ? current : {}, value);
    }
    return next as unknown as T;
}

const hyphenate = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** The same colours as the CSS variables the stylesheets read; set on an element they reach only what is inside it. */
export function shellSkinCssVars(colors: ColorTree, prefix = '--colors'): Record<string, string> {
    return Object.fromEntries(Object.entries(colors).flatMap(([key, value]) => (typeof value === 'string'
        ? [[`${prefix}-${hyphenate(key)}`, value]]
        : Object.entries(shellSkinCssVars(value, `${prefix}-${hyphenate(key)}`)))));
}
