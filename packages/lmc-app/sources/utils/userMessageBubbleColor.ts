export const CLASSIC_USER_BUBBLE_COLORS = ['gray', 'blue', 'green', 'purple', 'rose', 'sand'] as const;
export const FREE_USER_BUBBLE_THEMES = ['accent', 'glass', 'terminal', 'paper'] as const;
export const USER_MESSAGE_BUBBLE_COLORS = [
    ...CLASSIC_USER_BUBBLE_COLORS,
    ...FREE_USER_BUBBLE_THEMES,
] as const;

export type ClassicUserMessageBubbleColor = typeof CLASSIC_USER_BUBBLE_COLORS[number];
export type FreeUserMessageBubbleTheme = typeof FREE_USER_BUBBLE_THEMES[number];
export type UserMessageBubbleColor = typeof USER_MESSAGE_BUBBLE_COLORS[number];
export type PersonalizationAccentKey = 'blue' | 'green' | 'purple' | 'rose' | 'amber';

export type UserMessageBubblePalette = {
    background: string;
    border: string;
    indicator: string;
};

export type UserMessageBubbleGlassPalette = {
    background: string;
    border: string;
    tint: string;
};

export type UserMessageBubbleBaseTheme = {
    id: UserMessageBubbleColor;
    kind: 'classic' | 'accent' | 'glass' | 'terminal' | 'paper';
    background: string;
    gradient: string | null;
    border: string;
    indicator: string;
    accentBarColor: string | null;
    borderRadius: number | null;
    backdropBlurPx: number | null;
    webShadow: string | null;
    proseText: string | null;
    proseAccent: string | null;
    proseCodeBg: string | null;
    proseDivider: string | null;
};

// Default to a calm tinted blue bubble so user prompts stay clearly distinct
// from AI replies and dark-mode code blocks when scrolling long threads.
export const DEFAULT_USER_MESSAGE_BUBBLE_COLOR: UserMessageBubbleColor = 'blue';

const lightPalettes: Record<UserMessageBubbleColor, UserMessageBubblePalette> = {
    blue: {
        background: '#E8F2FF',
        border: '#CBE0F9',
        indicator: '#0A84FF',
    },
    green: {
        background: '#E9F7EF',
        border: '#C4E5D0',
        indicator: '#34C759',
    },
    purple: {
        background: '#F0EBFF',
        border: '#D8CEFA',
        indicator: '#7D68CF',
    },
    rose: {
        background: '#FFF0F5',
        border: '#F6CFDC',
        indicator: '#D85D85',
    },
    sand: {
        background: '#F1E7D0',
        border: '#E2D2AC',
        indicator: '#B28B3D',
    },
    // Neutral warm paper tint with a subtle edge so it separates cleanly from cards.
    gray: {
        background: '#F0EEE6',
        border: '#DBD7CA',
        indicator: '#8E8E93',
    },
    accent: {
        background: '#E8F1FF',
        border: '#93BEFF',
        indicator: '#0060F0',
    },
    glass: {
        background: '#F4F8FF',
        border: '#C7D9F2',
        indicator: '#60A5FA',
    },
    terminal: {
        background: '#EEF5F1',
        border: '#A7CEBA',
        indicator: '#167047',
    },
    paper: {
        background: '#FAF5EA',
        border: '#DFCFAF',
        indicator: '#B4843D',
    },
};

const darkPalettes: Record<UserMessageBubbleColor, UserMessageBubblePalette> = {
    blue: {
        background: '#17324D',
        border: '#274B70',
        indicator: '#64B5FF',
    },
    green: {
        background: '#173A27',
        border: '#28573A',
        indicator: '#65D385',
    },
    purple: {
        background: '#2B214A',
        border: '#46387A',
        indicator: '#B8A8FF',
    },
    rose: {
        background: '#462232',
        border: '#6E364C',
        indicator: '#FF9DBB',
    },
    sand: {
        background: '#3A3326',
        border: '#5B503A',
        indicator: '#E8C878',
    },
    // Lifted cool-slate neutral with a visible 1px border so even gray never
    // blends into #212121 dark canvas or #292929 AI code blocks.
    gray: {
        background: '#31343C',
        border: '#4B5260',
        indicator: '#8E8E93',
    },
    accent: {
        background: '#183152',
        border: '#3D78BF',
        indicator: '#70A7FF',
    },
    glass: {
        background: '#253142',
        border: '#506B8F',
        indicator: '#93C5FD',
    },
    terminal: {
        background: '#13201B',
        border: '#2B5B45',
        indicator: '#34D399',
    },
    paper: {
        background: '#2C251D',
        border: '#6E5B42',
        indicator: '#E5BC70',
    },
};

const accentLightThemes: Record<PersonalizationAccentKey, { bg: string; gradient: string; border: string; indicator: string; link: string }> = {
    blue: { bg: '#E7F1FF', gradient: 'linear-gradient(135deg, #EEF5FF 0%, #DFEDFF 100%)', border: '#93BFFF', indicator: '#0060F0', link: '#0055D4' },
    green: { bg: '#E7F6EE', gradient: 'linear-gradient(135deg, #EFFAF4 0%, #DCF2E6 100%)', border: '#8FD1AE', indicator: '#167047', link: '#125F3C' },
    purple: { bg: '#F1ECFF', gradient: 'linear-gradient(135deg, #F6F3FF 0%, #E8DFFF 100%)', border: '#BDA8F8', indicator: '#7047C6', link: '#5E38AE' },
    rose: { bg: '#FFF0F5', gradient: 'linear-gradient(135deg, #FFF5F8 0%, #FCE3EC 100%)', border: '#F0A4BE', indicator: '#B33566', link: '#9C2855' },
    amber: { bg: '#FBF2E1', gradient: 'linear-gradient(135deg, #FDF7EB 0%, #F6E6C8 100%)', border: '#E1BE82', indicator: '#946200', link: '#7E5200' },
};

const accentDarkThemes: Record<PersonalizationAccentKey, { bg: string; gradient: string; border: string; indicator: string; link: string }> = {
    blue: { bg: '#162F4D', gradient: 'linear-gradient(135deg, #1A375B 0%, #132842 100%)', border: '#3870B5', indicator: '#70A7FF', link: '#8FC0FF' },
    green: { bg: '#143325', gradient: 'linear-gradient(135deg, #183E2D 0%, #112B1F 100%)', border: '#2E7856', indicator: '#6DD6A4', link: '#86E2B7' },
    purple: { bg: '#281F45', gradient: 'linear-gradient(135deg, #312554 0%, #221A3B 100%)', border: '#6C55B5', indicator: '#BDA0FF', link: '#D2BCFF' },
    rose: { bg: '#421F2F', gradient: 'linear-gradient(135deg, #4F2538 0%, #371927 100%)', border: '#B24B74', indicator: '#FF9ABD', link: '#FFB5D0' },
    amber: { bg: '#382B17', gradient: 'linear-gradient(135deg, #43341B 0%, #2F2413 100%)', border: '#9E7735', indicator: '#EFC36C', link: '#F6D48E' },
};

export function isUserMessageBubbleColor(value: unknown): value is UserMessageBubbleColor {
    return typeof value === 'string' && USER_MESSAGE_BUBBLE_COLORS.includes(value as UserMessageBubbleColor);
}

export function normalizeUserMessageBubbleColor(value: unknown): UserMessageBubbleColor {
    return isUserMessageBubbleColor(value) ? value : DEFAULT_USER_MESSAGE_BUBBLE_COLOR;
}

export function getNextUserMessageBubbleColor(value: unknown): UserMessageBubbleColor {
    const color = normalizeUserMessageBubbleColor(value);
    const currentIndex = USER_MESSAGE_BUBBLE_COLORS.indexOf(color);
    return USER_MESSAGE_BUBBLE_COLORS[(currentIndex + 1) % USER_MESSAGE_BUBBLE_COLORS.length];
}

export function resolveUserMessageBubbleColor(value: unknown, isDark: boolean): UserMessageBubblePalette {
    const color = normalizeUserMessageBubbleColor(value);
    return (isDark ? darkPalettes : lightPalettes)[color];
}

/**
 * Resolves full visual tokens for all 10 free base bubble presets (6 classic flat colors +
 * 4 modern base themes: follow-accent, frosted glass, terminal prompt, editorial paper).
 */
export function resolveUserMessageBubbleBaseTheme(
    value: unknown,
    isDark: boolean,
    opts?: { accent?: PersonalizationAccentKey },
): UserMessageBubbleBaseTheme {
    const id = normalizeUserMessageBubbleColor(value);
    const palette = resolveUserMessageBubbleColor(id, isDark);

    if (id === 'accent') {
        const accentKey: PersonalizationAccentKey = opts?.accent && opts.accent in accentLightThemes ? opts.accent : 'blue';
        const t = (isDark ? accentDarkThemes : accentLightThemes)[accentKey];
        return {
            id,
            kind: 'accent',
            background: t.bg,
            gradient: t.gradient,
            border: t.border,
            indicator: t.indicator,
            accentBarColor: t.indicator,
            borderRadius: null,
            backdropBlurPx: null,
            webShadow: isDark ? '0 2px 10px rgba(0, 0, 0, 0.24)' : '0 2px 8px rgba(15, 23, 42, 0.05)',
            proseText: isDark ? '#F3F6FB' : '#141B26',
            proseAccent: t.link,
            proseCodeBg: isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.06)',
            proseDivider: isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.12)',
        };
    }

    if (id === 'glass') {
        return {
            id,
            kind: 'glass',
            background: isDark ? 'rgba(35, 47, 65, 0.68)' : 'rgba(246, 250, 255, 0.74)',
            gradient: isDark
                ? 'linear-gradient(155deg, rgba(148, 190, 255, 0.16) 0%, rgba(30, 41, 59, 0.62) 100%)'
                : 'linear-gradient(155deg, rgba(255, 255, 255, 0.88) 0%, rgba(226, 239, 255, 0.68) 100%)',
            border: isDark ? 'rgba(165, 200, 248, 0.28)' : 'rgba(148, 180, 224, 0.48)',
            indicator: palette.indicator,
            accentBarColor: null,
            borderRadius: 16,
            backdropBlurPx: 14,
            webShadow: isDark
                ? '0 4px 16px rgba(0, 0, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.12)'
                : '0 4px 14px rgba(30, 64, 120, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.9)',
            proseText: isDark ? '#F1F5FA' : '#132033',
            proseAccent: isDark ? '#8EC5FF' : '#0B63CE',
            proseCodeBg: isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 35, 66, 0.06)',
            proseDivider: isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(15, 35, 66, 0.12)',
        };
    }

    if (id === 'terminal') {
        return {
            id,
            kind: 'terminal',
            background: palette.background,
            gradient: isDark
                ? 'linear-gradient(180deg, #162620 0%, #101B17 100%)'
                : 'linear-gradient(180deg, #F3F8F5 0%, #E7F1EC 100%)',
            border: palette.border,
            indicator: palette.indicator,
            accentBarColor: isDark ? '#34D399' : '#167047',
            borderRadius: 10,
            backdropBlurPx: null,
            webShadow: isDark ? '0 2px 10px rgba(0, 0, 0, 0.28)' : '0 1px 4px rgba(15, 45, 30, 0.06)',
            proseText: isDark ? '#E6FAF0' : '#12261D',
            proseAccent: isDark ? '#5EEAD4' : '#0F6B43',
            proseCodeBg: isDark ? 'rgba(52, 211, 153, 0.12)' : 'rgba(22, 112, 71, 0.08)',
            proseDivider: isDark ? 'rgba(52, 211, 153, 0.22)' : 'rgba(22, 112, 71, 0.16)',
        };
    }

    if (id === 'paper') {
        return {
            id,
            kind: 'paper',
            background: palette.background,
            gradient: isDark
                ? 'linear-gradient(160deg, #322A21 0%, #262019 100%)'
                : 'linear-gradient(160deg, #FDF9F1 0%, #F4EBD8 100%)',
            border: palette.border,
            indicator: palette.indicator,
            accentBarColor: isDark ? '#E2B86A' : '#B4843D',
            borderRadius: 12,
            backdropBlurPx: null,
            webShadow: isDark ? '0 2px 10px rgba(0, 0, 0, 0.25)' : '0 2px 8px rgba(92, 66, 28, 0.07)',
            proseText: isDark ? '#F5ECE0' : '#2C2215',
            proseAccent: isDark ? '#F2CA80' : '#946200',
            proseCodeBg: isDark ? 'rgba(245, 222, 179, 0.10)' : 'rgba(120, 84, 30, 0.07)',
            proseDivider: isDark ? 'rgba(245, 222, 179, 0.16)' : 'rgba(120, 84, 30, 0.14)',
        };
    }

    return {
        id,
        kind: 'classic',
        background: palette.background,
        gradient: null,
        border: palette.border,
        indicator: palette.indicator,
        accentBarColor: null,
        borderRadius: null,
        backdropBlurPx: null,
        webShadow: null,
        proseText: null,
        proseAccent: null,
        proseCodeBg: null,
        proseDivider: null,
    };
}

function withAlpha(hex: string, alpha: number): string {
    const normalized = hex.replace('#', '');
    if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
        return hex;
    }

    const red = Number.parseInt(normalized.slice(0, 2), 16);
    const green = Number.parseInt(normalized.slice(2, 4), 16);
    const blue = Number.parseInt(normalized.slice(4, 6), 16);
    return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

/**
 * Keeps the selected preset recognizable while turning it into a tint for a
 * translucent native glass surface instead of an opaque replacement fill.
 */
export function resolveUserMessageBubbleGlassColor(value: unknown, isDark: boolean): UserMessageBubbleGlassPalette {
    const color = normalizeUserMessageBubbleColor(value);
    const palette = resolveUserMessageBubbleColor(color, isDark);

    if (color === 'gray') {
        return {
            background: withAlpha(palette.background, isDark ? 0.34 : 0.48),
            border: isDark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(255, 255, 255, 0.76)',
            tint: withAlpha(palette.indicator, isDark ? 0.08 : 0.10),
        };
    }

    return {
        background: withAlpha(palette.background, isDark ? 0.46 : 0.54),
        border: withAlpha(palette.border, isDark ? 0.56 : 0.70),
        tint: withAlpha(palette.indicator, isDark ? 0.18 : 0.14),
    };
}
