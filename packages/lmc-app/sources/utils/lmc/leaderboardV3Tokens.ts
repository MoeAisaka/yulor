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

/**
 * The flex card is always the obsidian collector look, on screen and as a PNG, so it reads on
 * any chat background. `text`, `muted` and every tier accent keep 4.5:1 on `bgTop` and `panel`.
 */
export const FLEX_CARD_PALETTE = {
    bgTop: '#1B1E27',
    bgMid: '#12141B',
    bgBottom: '#0B0C11',
    panel: '#1D212B',
    panelEdge: '#343A48',
    text: '#F8F5EC',
    muted: '#BDB8AB',
    grid: '#3D4453',
    flame: '#FB923C',
    sheen: '#FFFFFF',
} as const;

export interface FlexCardAccent {
    /** Lines, the radar shape and the purity ring. */
    main: string;
    /** Rank figure and highlights. */
    hi: string;
    /** Frame shadow stop. */
    lo: string;
    /** Wash behind the avatar. */
    glow: string;
}

/** LV.1..LV.5: slate, copper, titanium, champagne gold, prismatic ice-gold. */
const FLEX_CARD_ACCENTS: readonly FlexCardAccent[] = [
    { main: '#A9B8CC', hi: '#E2E8F0', lo: '#475569', glow: '#64748B' },
    { main: '#E8A06A', hi: '#FBD9BC', lo: '#7A4421', glow: '#B5703D' },
    { main: '#C3CEDD', hi: '#F8FAFC', lo: '#5E6878', glow: '#7F93B2' },
    { main: '#E9C77B', hi: '#FFF1C9', lo: '#8A6526', glow: '#C9A04F' },
    { main: '#F2D79B', hi: '#FFF8E1', lo: '#4C86A8', glow: '#9CD3F5' },
];

export function flexCardAccent(level: number): FlexCardAccent {
    return FLEX_CARD_ACCENTS[Math.max(0, Math.min(4, Math.round(Number.isFinite(level) ? level : 1) - 1))];
}

export interface AxisMedalArt {
    /** Outline of the metal body. */
    body: string;
    /** Laurels or wings behind the body, drawn from 28px up. */
    behind?: string;
    /** `behind` is stroked branches, not filled plates. */
    behindStroke?: boolean;
    crown?: string;
    facets?: string;
    specular: string;
    /** Centre and radius of the axis-tinted face. */
    cy: number;
    face: number;
}

const point = (angle: number, radius: number, cy: number) => {
    const rad = (angle * Math.PI) / 180;
    return `${Math.round((16 + radius * Math.cos(rad)) * 100) / 100} ${Math.round((cy + radius * Math.sin(rad)) * 100) / 100}`;
};
const ringPath = (steps: number, radius: (index: number) => number, cy: number, turn = 0) =>
    `M${Array.from({ length: steps }, (_, i) => point(turn + (360 * i) / steps, radius(i), cy)).join('L')}Z`;

/** One heraldic shape per podium place, so the place reads without color. Drawn on a 32×32 grid. */
export const AXIS_MEDAL_ART: Record<number, AxisMedalArt> = {
    // Gold: a crowned rosette between laurels.
    1: {
        body: ringPath(24, (i) => (i % 2 ? 10.4 : 12), 18.5),
        behind: 'M5 10C1.5 15 2 23 7 28.5M3.6 14.5L1 13M2.8 19.5L0.4 19.5M4 24.5L1.6 26M27 10C30.5 15 30 23 25 28.5M28.4 14.5L31 13M29.2 19.5L31.6 19.5M28 24.5L30.4 26',
        behindStroke: true,
        crown: 'M9.5 8L8.5 1.5L12.5 4.5L16 0.5L19.5 4.5L23.5 1.5L22.5 8Z',
        specular: 'M7.5 14.5A9.5 9.5 0 0 1 13 9.6',
        cy: 18.5,
        face: 8,
    },
    // Silver: a faceted octagon on wings.
    2: {
        body: ringPath(8, () => 12, 16, 22.5),
        behind: 'M6 10L0 7.5L1.5 12L-0.5 13L2.5 16.5L1 18.5L6 20ZM26 10L32 7.5L30.5 12L32.5 13L29.5 16.5L31 18.5L26 20Z',
        facets: `${ringPath(8, () => 10, 16, 22.5)}M${point(22.5, 10, 16)}L${point(22.5, 12, 16)}M${point(112.5, 10, 16)}L${point(112.5, 12, 16)}M${point(202.5, 10, 16)}L${point(202.5, 12, 16)}M${point(292.5, 10, 16)}L${point(292.5, 12, 16)}`,
        specular: 'M6.8 12A10 10 0 0 1 12.4 6.6',
        cy: 16,
        face: 8,
    },
    // Bronze: a heraldic shield.
    3: {
        body: 'M16 1.5L28.5 5.5V15.5C28.5 23.5 22.5 28.5 16 30.8C9.5 28.5 3.5 23.5 3.5 15.5V5.5Z',
        facets: 'M16 4L26 7.2V15.5C26 21.8 21.4 26 16 28C10.6 26 6 21.8 6 15.5V7.2Z',
        specular: 'M6 12V7.6L12 5.6',
        cy: 15.5,
        face: 7.6,
    },
};

/** Place number on a gold, silver or bronze pip; the metals are light in both themes. */
export const AXIS_PIP_INK = '#1C1508';

/** Shares of a member's points: usage, knowledge, ecosystem. The card is always dark. */
export const FLEX_CARD_SPLIT = { usage: '#8FA0FF', knowledge: '#5ED6A4', ecosystem: '#F59AC0' } as const;

/** One olive spray on a 24×48 grid: a bowed stem and pointed leaves on both sides. Mirror it for the right hand. */
export const LAUREL_SPRAY = (() => {
    const at = (t: number): [number, number] => [21 - 26 * t * (1 - t) - 5 * t, 45 - 41 * t];
    const f = (value: number) => Math.round(value * 100) / 100;
    const leaf = (t: number, side: 1 | -1, length: number) => {
        const [x, y] = at(t);
        const [nx, ny] = at(Math.min(1, t + 0.04));
        const angle = Math.atan2(ny - y, nx - x) + side * 0.72;
        const tip = [x + Math.cos(angle) * length, y + Math.sin(angle) * length];
        const bend = (offset: number) => `${f(x + Math.cos(angle + offset) * length * 0.55)} ${f(y + Math.sin(angle + offset) * length * 0.55)}`;
        return `M${f(x)} ${f(y)}Q${bend(0.55)} ${f(tip[0])} ${f(tip[1])}Q${bend(-0.55)} ${f(x)} ${f(y)}Z`;
    };
    const steps = [0.08, 0.24, 0.4, 0.56, 0.72, 0.88];
    return {
        width: 24,
        height: 48,
        stem: `M${Array.from({ length: 13 }, (_, i) => at(i / 12).map(f).join(' ')).join('L')}`,
        leaves: steps.flatMap((t, i) => [leaf(t, 1, 9.5 - i * 0.6), leaf(t, -1, 9.5 - i * 0.6)]).concat(leaf(0.97, 1, 5)).join(''),
    };
})();
