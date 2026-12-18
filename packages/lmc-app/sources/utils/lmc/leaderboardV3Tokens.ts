/**
 * Leaderboard v3 palette: every metallic stop, crest colour, heat shade and flex-card colour
 * lives here (outside `components/**`) so components never carry raw hex literals.
 *
 * Light: warm champagne alabaster, satin antique gold, brushed silver, warm bronze.
 * Dark: obsidian slate, luminous champagne gold, crisp titanium, warm copper.
 * Every `ink` is chosen for ≥ 4.5:1 on its own theme's surface.
 */

export type LeaderboardMetalKey = 'gold' | 'silver' | 'bronze';

export interface LeaderboardMetal {
    /** Gradient stops, highlight → body → shadow. */
    hi: string;
    mid: string;
    lo: string;
    /** Rim / engraved stroke. */
    rim: string;
    /** Text-safe ink on the theme surface. */
    ink: string;
}

export interface LeaderboardCrestPalette {
    /** Shield body stops. */
    hi: string;
    lo: string;
    /** Frame / rim. */
    rim: string;
    /** Inner emblem and engraving. */
    emblem: string;
    /** Accent gem or laurel. */
    accent: string;
}

export interface LeaderboardV3Palette {
    dark: boolean;
    metals: Record<LeaderboardMetalKey, LeaderboardMetal>;
    /** LV.1..LV.5 crests: slate, bronze, titanium, champagne gold, prismatic diamond-gold. */
    crests: [LeaderboardCrestPalette, LeaderboardCrestPalette, LeaderboardCrestPalette, LeaderboardCrestPalette, LeaderboardCrestPalette];
    /** Extra prismatic stops for LV.5. */
    prism: [string, string, string];
    /** Soft radial wash behind the winner. */
    stageWash: string;
    stageFloor: string;
    /** Champagne accent for countdown, cheer and primary buttons. */
    champagne: string;
    champagneInk: string;
    champagneSoft: string;
    champagneBorder: string;
    /** Ink on the gold primary button. */
    onChampagne: string;
    /** 0..4 heat shades (0 = empty cell). */
    heat: [string, string, string, string, string];
    rankUp: string;
    rankDown: string;
    flame: string;
    /** Monogram avatar fill + ink. */
    monogramBg: string;
    monogramInk: string;
    /** Frosted locked trophy tile. */
    frost: string;
    frostBorder: string;
}

const LIGHT: LeaderboardV3Palette = {
    dark: false,
    metals: {
        gold: { hi: '#F6E7BE', mid: '#D4AF62', lo: '#9A7231', rim: '#8A6526', ink: '#7A5719' },
        silver: { hi: '#F4F5F7', mid: '#C5CAD3', lo: '#8A919E', rim: '#6B7280', ink: '#4B5563' },
        bronze: { hi: '#F1D2B3', mid: '#C98E5A', lo: '#8C5A30', rim: '#7C4A22', ink: '#7C4A22' },
    },
    crests: [
        { hi: '#E2E8F0', lo: '#94A3B8', rim: '#64748B', emblem: '#475569', accent: '#CBD5E1' },
        { hi: '#F1D2B3', lo: '#B57A45', rim: '#7C4A22', emblem: '#6B3F1D', accent: '#E8B98A' },
        { hi: '#F1F5F9', lo: '#A3ACB9', rim: '#5B6472', emblem: '#3F4753', accent: '#DCE3EC' },
        { hi: '#F8EBC6', lo: '#C9A04F', rim: '#8A6526', emblem: '#6E4F17', accent: '#4D7C5A' },
        { hi: '#FBF3DC', lo: '#D4AF62', rim: '#7A5719', emblem: '#5B3F12', accent: '#8EC5E8' },
    ],
    prism: ['#C7E3F7', '#F3D6F0', '#FCEFC7'],
    stageWash: '#F3E4BF',
    stageFloor: '#D9CBA8',
    champagne: '#B8893A',
    champagneInk: '#7A5719',
    champagneSoft: '#FBF4E2',
    champagneBorder: '#E6D3A6',
    onChampagne: '#FFFDF7',
    heat: ['#EEE9DE', '#E6D3A6', '#D4AF62', '#B8893A', '#8A6526'],
    rankUp: '#15803D',
    rankDown: '#B91C1C',
    flame: '#C2410C',
    monogramBg: '#F7F1E3',
    monogramInk: '#5B4A2B',
    frost: '#F7F5F0',
    frostBorder: '#D6CFC0',
};

const DARK: LeaderboardV3Palette = {
    dark: true,
    metals: {
        gold: { hi: '#FFF1C9', mid: '#E9C77B', lo: '#A9823A', rim: '#F2D79B', ink: '#F2D79B' },
        silver: { hi: '#F8FAFC', mid: '#CBD3DE', lo: '#7D8796', rim: '#E2E8F0', ink: '#E2E8F0' },
        bronze: { hi: '#FBD9BC', mid: '#D9925C', lo: '#8F5329', rim: '#F0B486', ink: '#F0B486' },
    },
    crests: [
        { hi: '#64748B', lo: '#334155', rim: '#94A3B8', emblem: '#E2E8F0', accent: '#475569' },
        { hi: '#D9925C', lo: '#7A4421', rim: '#F0B486', emblem: '#FFF3E6', accent: '#B5703D' },
        { hi: '#CBD3DE', lo: '#5E6878', rim: '#F1F5F9', emblem: '#1E2430', accent: '#9AA5B5' },
        { hi: '#F2D79B', lo: '#9A7231', rim: '#FFF1C9', emblem: '#2B2110', accent: '#7FB08A' },
        { hi: '#FFF1C9', lo: '#C9A04F', rim: '#FFF8E1', emblem: '#2B2110', accent: '#9CD3F5' },
    ],
    prism: ['#9CD3F5', '#E5B5E0', '#FFE7A3'],
    stageWash: '#4A3B1C',
    stageFloor: '#5A4A2A',
    champagne: '#E9C77B',
    champagneInk: '#F2D79B',
    champagneSoft: '#2E2615',
    champagneBorder: '#6B5527',
    onChampagne: '#1F1709',
    heat: ['#262A33', '#4A3E22', '#7A6230', '#B8924A', '#F2D79B'],
    rankUp: '#4ADE80',
    rankDown: '#F87171',
    flame: '#FB923C',
    monogramBg: '#2A2418',
    monogramInk: '#F2D79B',
    frost: '#1C1F26',
    frostBorder: '#3A3F4B',
};

export function leaderboardV3Palette(theme: { dark?: boolean } | null | undefined): LeaderboardV3Palette {
    return theme?.dark ? DARK : LIGHT;
}

/** Medal place → metal. */
export function metalForPlace(place: number): LeaderboardMetalKey {
    return place === 1 ? 'gold' : place === 2 ? 'silver' : 'bronze';
}

/** Tier level (1..5) → its crest palette. */
export function crestForLevel(palette: LeaderboardV3Palette, level: number): LeaderboardCrestPalette {
    const index = Math.max(0, Math.min(4, Math.round(Number.isFinite(level) ? level : 1) - 1));
    return palette.crests[index];
}

/** Flex card (exported PNG) is always the dark gallery look so it reads on any chat background. */
export const FLEX_CARD_PALETTE = {
    bgTop: '#1A1D24',
    bgBottom: '#0E1015',
    frame: '#6B5527',
    text: '#F8F5EC',
    muted: '#B9B2A0',
    gold: '#E9C77B',
    goldHi: '#FFF1C9',
    goldLo: '#A9823A',
    grid: '#3A3F4B',
    radarFill: '#E9C77B',
    flame: '#FB923C',
} as const;
