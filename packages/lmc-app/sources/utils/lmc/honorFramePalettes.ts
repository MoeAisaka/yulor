/**
 * Every honor, shop and medal color lives here; components never write a hex literal.
 */
import type {
    AchievementMetal,
    BubbleAccentTint,
    IllustratedShopBubbleId,
    VectorShopBubbleId,
    VectorCustomAvatarFrameId,
    ShopBannerId,
    ShopRarityTag,
    SpecialMedalStyle,
    TitlePalette,
} from '@/sync/apiHonors';

export interface FramePalette {
    ringA: string;
    ringB: string;
    accent: string;
    spark: string;
    /** Soft body color behind the details, such as fur or armor. */
    base: string;
    /** Darkest ink: outlines and the ring's shaded edge. */
    line: string;
    /** Light highlight laid over a ring or a body. */
    glow: string;
}

type Scheme = { light: FramePalette; dark: FramePalette };
type FrameInks = [ringA: string, ringB: string, accent: string, spark: string, base?: string, line?: string, glow?: string];

const inks = ([ringA, ringB, accent, spark, base = ringB, line = ringA, glow = spark]: FrameInks): FramePalette =>
    ({ ringA, ringB, accent, spark, base, line, glow });
const frame = (light: FrameInks, dark: FrameInks): Scheme => ({ light: inks(light), dark: inks(dark) });

export const AVATAR_FRAME_PALETTES: Record<VectorCustomAvatarFrameId, Scheme> = {
    'honor:builder_steel': frame(['#64748B', '#A8B5C6', '#475569', '#38BDF8'], ['#94A3B8', '#CBD5E1', '#E2E8F0', '#38BDF8']),
    'honor:architect_prism': frame(['#4F46E5', '#06B6D4', '#7C3AED', '#22D3EE'], ['#818CF8', '#22D3EE', '#C4B5FD', '#67E8F9']),
    'honor:evangelist_aurora': frame(['#0D9488', '#7C3AED', '#14B8A6', '#A855F7'], ['#2DD4BF', '#C084FC', '#5EEAD4', '#E9D5FF']),
    'honor:champion_laurel': frame(['#B45309', '#EAB308', '#A16207', '#F59E0B'], ['#F59E0B', '#FDE68A', '#FBBF24', '#FEF3C7']),
    'honor:crystal_halo': frame(['#0284C7', '#7DD3FC', '#0369A1', '#38BDF8'], ['#38BDF8', '#BAE6FD', '#7DD3FC', '#F0F9FF']),
    'honor:cocreator_nebula': frame(['#BE185D', '#6366F1', '#DB2777', '#818CF8'], ['#F472B6', '#A5B4FC', '#F9A8D4', '#E0E7FF']),
    'honor:alpha_spark': frame(['#C2410C', '#F59E0B', '#EA580C', '#FB923C'], ['#FB923C', '#FCD34D', '#FDBA74', '#FFEDD5']),
    'honor:beta_voyager': frame(['#1D4ED8', '#0EA5E9', '#1E40AF', '#3B82F6'], ['#60A5FA', '#38BDF8', '#93C5FD', '#DBEAFE']),
    'honor:anniversary_crown': frame(['#A16207', '#DC2626', '#CA8A04', '#EF4444'], ['#FACC15', '#F87171', '#FDE047', '#FECACA']),
    'honor:special_emblem': frame(['#7E22CE', '#D97706', '#9333EA', '#F59E0B'], ['#C084FC', '#FBBF24', '#D8B4FE', '#FEF3C7']),
    'shop:frame_neko_ears': frame(
        ['#7C3AED', '#EC4899', '#F472B6', '#FBBF24', '#4C3A78', '#2E1F52', '#FBCFE8'],
        ['#A78BFA', '#F472B6', '#FB7FC0', '#FCD34D', '#6D55A8', '#C4B5FD', '#FCE7F3'],
    ),
    'shop:frame_capy_chill': frame(
        ['#A16B3F', '#D9A871', '#F97316', '#4D7C0F', '#C08A56', '#6B4423', '#7CC4E8'],
        ['#C08A56', '#E6BE8C', '#FB923C', '#84CC16', '#A9744A', '#E9C9A3', '#A5DDF7'],
    ),
    'shop:frame_pixel_arcade': frame(
        ['#4338CA', '#0EA5E9', '#EF4444', '#F59E0B', '#C7D2FE', '#1E1B4B', '#10B981'],
        ['#818CF8', '#22D3EE', '#F87171', '#FCD34D', '#4F46E5', '#C7D2FE', '#6EE7B7'],
    ),
    'shop:frame_mecha_visor': frame(
        ['#475569', '#CBD5E1', '#DC2626', '#EAB308', '#E2E8F0', '#1E293B', '#0EA5E9'],
        ['#94A3B8', '#E2E8F0', '#F87171', '#FACC15', '#64748B', '#CBD5E1', '#67E8F9'],
    ),
    'shop:frame_cyber_neon': frame(
        ['#C026D3', '#0891B2', '#DB2777', '#06B6D4', '#E9D5FF', '#3B0764', '#67E8F9'],
        ['#E879F9', '#22D3EE', '#F472B6', '#A5F3FC', '#4A1D6B', '#1E1033', '#CFFAFE'],
    ),
    'shop:frame_sakura_drift': frame(
        ['#DB2777', '#F9A8D4', '#BE185D', '#F59E0B', '#FBCFE8', '#7C4A3A', '#FFF1F7'],
        ['#F472B6', '#FBCFE8', '#EC4899', '#FCD34D', '#F9A8D4', '#B98A78', '#FDF2F8'],
    ),
    'shop:frame_jade_orbit': frame(
        ['#047857', '#34D399', '#059669', '#D4A017', '#A7F3D0', '#064E3B', '#ECFDF5'],
        ['#34D399', '#A7F3D0', '#10B981', '#FCD34D', '#6EE7B7', '#065F46', '#F0FDF4'],
    ),
    'shop:frame_solar_flare': frame(
        ['#DC2626', '#F59E0B', '#EA580C', '#FBBF24', '#FDBA74', '#7F1D1D', '#FEF3C7'],
        ['#F87171', '#FBBF24', '#FB923C', '#FEF08A', '#C2410C', '#7F1D1D', '#FFFBEB'],
    ),
    'shop:frame_obsidian_pulse': frame(
        ['#1F2937', '#6D28D9', '#8B5CF6', '#A78BFA', '#374151', '#0B0F19', '#DDD6FE'],
        ['#6B7280', '#A78BFA', '#8B5CF6', '#C4B5FD', '#4B5563', '#111827', '#EDE9FE'],
    ),
    'shop:frame_galaxy_halo': frame(
        ['#3730A3', '#A21CAF', '#6366F1', '#F59E0B', '#C4B5FD', '#1E1B4B', '#F5D0FE'],
        ['#A5B4FC', '#E879F9', '#818CF8', '#FDE68A', '#7C3AED', '#312E81', '#FAE8FF'],
    ),
};

export function avatarFramePalette(id: VectorCustomAvatarFrameId, dark: boolean): FramePalette {
    return AVATAR_FRAME_PALETTES[id][dark ? 'dark' : 'light'];
}

export interface BannerPalette {
    from: string;
    to: string;
    shapeA: string;
    shapeB: string;
    line: string;
    /** Foreground silhouettes. */
    ink: string;
    /** Lit details: stars, windows, highlights. */
    light: string;
}

type BannerInks = [from: string, to: string, shapeA: string, shapeB: string, line: string, ink: string, light: string];
const bannerInks = ([from, to, shapeA, shapeB, line, ink, light]: BannerInks): BannerPalette => ({ from, to, shapeA, shapeB, line, ink, light });
const banner = (light: BannerInks, dark: BannerInks) => ({ light: bannerInks(light), dark: bannerInks(dark) });

export const BANNER_PALETTES: Record<ShopBannerId, { light: BannerPalette; dark: BannerPalette }> = {
    'banner:shop_pixel_sunset': banner(
        ['#FDBA9B', '#C4B5FD', '#F97393', '#FDE68A', '#DB2777', '#4C3A8C', '#FFF3B0'],
        ['#2A1245', '#5B1F55', '#E11D74', '#FBBF24', '#F472B6', '#120A26', '#FDE68A'],
    ),
    'banner:shop_zen_garden': banner(
        ['#EEF6DF', '#CFE6BE', '#FFFFFF', '#A9CC8E', '#5E8F4E', '#4A5D3C', '#F9A8B8'],
        ['#16231A', '#22382A', '#3B5744', '#4F7A58', '#A3D190', '#0D1610', '#F2A7B5'],
    ),
    'banner:shop_aurora': banner(
        ['#CCFBF1', '#EDE9FE', '#2DD4BF', '#A78BFA', '#0F766E', '#1F6F6A', '#FFFFFF'],
        ['#06212A', '#1E1B3A', '#14B8A6', '#7C3AED', '#5EEAD4', '#04141A', '#E0F2FE'],
    ),
    'banner:shop_cyber_grid': banner(
        ['#E0F2FE', '#FCE7F3', '#38BDF8', '#F472B6', '#0369A1', '#7C8FC9', '#FFFFFF'],
        ['#0A1226', '#24102A', '#0EA5E9', '#DB2777', '#67E8F9', '#111B3A', '#FDE68A'],
    ),
    'banner:shop_ink_mountain': banner(
        ['#F8FAFC', '#E2E8F0', '#94A3B8', '#475569', '#334155', '#1E293B', '#DC2626'],
        ['#12161D', '#1F2632', '#475569', '#94A3B8', '#CBD5E1', '#0B0E13', '#F87171'],
    ),
    'banner:shop_golden_dusk': banner(
        ['#FEF3C7', '#FFE4E6', '#FBBF24', '#FB7185', '#B45309', '#9A4A1B', '#FFFFFF'],
        ['#2A1A08', '#2B1220', '#B45309', '#BE123C', '#FCD34D', '#150A06', '#FEF3C7'],
    ),
};

/** Under and over an uploaded banner, so names and buttons stay readable on any picture. */
export const CUSTOM_BANNER_TOKENS = {
    light: { base: '#E8ECF3', scrimTop: 'rgba(15, 23, 42, 0)', scrimBottom: 'rgba(15, 23, 42, 0.18)' },
    dark: { base: '#1B1F29', scrimTop: 'rgba(6, 8, 14, 0.16)', scrimBottom: 'rgba(6, 8, 14, 0.52)' },
} as const;

export interface MedalInk {
    ink: string;
    bg: string;
    border: string;
}

type MedalScheme = { light: MedalInk; dark: MedalInk };

const medal = (light: [string, string, string], dark: [string, string, string]): MedalScheme => ({
    light: { ink: light[0], bg: light[1], border: light[2] },
    dark: { ink: dark[0], bg: dark[1], border: dark[2] },
});

export const SPECIAL_MEDAL_PALETTES: Record<SpecialMedalStyle, MedalScheme> = {
    obsidian_gold: medal(['#8A5A00', '#F4F1E8', '#C9A227'], ['#F6D365', '#1C1A14', '#8F7526']),
    azure_gold: medal(['#1D4ED8', '#EFF6FF', '#93B4F5'], ['#93C5FD', '#111C33', '#3B5B9A']),
    crimson_gold: medal(['#B91C1C', '#FEF2F2', '#F0A6A6'], ['#FCA5A5', '#2A1216', '#8C3A3A']),
    emerald_jade: medal(['#047857', '#ECFDF5', '#8FD6B8'], ['#6EE7B7', '#0C221C', '#2F6F57']),
    amethyst_prism: medal(['#7E22CE', '#FAF5FF', '#CDA8F2'], ['#D8B4FE', '#1F1430', '#6B3F94']),
    champagne_gold: medal(['#92600A', '#FFFAEB', '#E7C873'], ['#FDE68A', '#241C0D', '#86703A']),
};

export const ACHIEVEMENT_METAL_PALETTES: Record<AchievementMetal, MedalScheme> = {
    bronze: medal(['#9A4A1B', '#FBF1EA', '#DFB295'], ['#E5A376', '#261A13', '#7A5238']),
    silver: medal(['#475569', '#F3F5F8', '#BCC6D4'], ['#CBD5E1', '#1B1F27', '#525E70']),
    gold: medal(['#92600A', '#FEF7E2', '#E2BE5C'], ['#FCD34D', '#251E0C', '#8A7028']),
};

/** Pills on shop cards. */
export const SHOP_RARITY_PALETTES: Record<ShopRarityTag, MedalScheme> = {
    common: medal(['#475569', '#F3F5F8', '#CBD5E1'], ['#CBD5E1', '#1B1F27', '#475569']),
    featured: medal(['#1D4ED8', '#EFF6FF', '#A9C5F8'], ['#93C5FD', '#111C33', '#3B5B9A']),
    limited: medal(['#B42318', '#FEF1EE', '#F2B3A8'], ['#FDA29B', '#2C1512', '#8F443A']),
    collab: medal(['#7E22CE', '#FAF5FF', '#D4B4F5'], ['#D8B4FE', '#1F1430', '#6B3F94']),
};

/** Steam-style rim for badges few people hold (<= 15% of the team). */
export const RARE_BADGE_TOKENS = {
    light: { rim: '#D4A017', glow: 'rgba(212, 160, 23, 0.38)', shimmer: 'linear-gradient(115deg, rgba(212,160,23,0) 30%, rgba(212,160,23,0.16) 50%, rgba(212,160,23,0) 70%)', ink: '#8A5A00' },
    dark: { rim: '#F5C451', glow: 'rgba(245, 196, 81, 0.42)', shimmer: 'linear-gradient(115deg, rgba(245,196,81,0) 30%, rgba(245,196,81,0.18) 50%, rgba(245,196,81,0) 70%)', ink: '#FCD77F' },
} as const;

/** The recessed well a badge stands in. */
export const BADGE_CASE_TOKENS = {
    light: { bg: '#F1F0EC', rim: '#DEDBD3', inset: 'inset 0 2px 6px rgba(60, 50, 30, 0.10)' },
    dark: { bg: '#1B1C1F', rim: '#34363C', inset: 'inset 0 2px 8px rgba(0, 0, 0, 0.45)' },
} as const;

export const HONOR_AVATAR_INK = '#FFFFFF';

/** One title plaque: background gradient, rim, text ink and the motif's accent. */
export interface TitlePlaqueInk {
    from: string;
    to: string;
    border: string;
    ink: string;
    accent: string;
}

export type TitlePlaqueKey =
    | 'banned' | 'bigFish' | 'bayBun' | 'mint' | 'apologies' | 'correct' | 'soon' | 'deepThink' | 'quota'
    | 'token' | 'night' | 'pixel' | 'fire' | 'builder' | 'custom' | 'achievement' | 'special' | 'tier' | 'plain';

type PlaqueInks = [from: string, to: string, border: string, ink: string, accent: string];
const plaqueInk = ([from, to, border, ink, accent]: PlaqueInks): TitlePlaqueInk => ({ from, to, border, ink, accent });
const plaque = (light: PlaqueInks, dark: PlaqueInks) => ({ light: plaqueInk(light), dark: plaqueInk(dark) });

export const TITLE_PLAQUE_PALETTES: Record<TitlePlaqueKey, { light: TitlePlaqueInk; dark: TitlePlaqueInk }> = {
    banned: plaque(['#FEE2E2', '#FECACA', '#DC2626', '#991B1B', '#EF4444'], ['#3B0D0D', '#5A1313', '#F87171', '#FECACA', '#EF4444']),
    bigFish: plaque(['#E0F2FE', '#BAE6FD', '#0284C7', '#075985', '#38BDF8'], ['#0B2A3D', '#0E3A54', '#38BDF8', '#BAE6FD', '#0EA5E9']),
    bayBun: plaque(['#FFF7ED', '#FDE6C8', '#D9A066', '#8A4B14', '#F59E0B'], ['#33230F', '#4A3115', '#E0B27A', '#FDE6C8', '#F59E0B']),
    mint: plaque(['#ECFDF5', '#CCFBF1', '#14B8A6', '#0F766E', '#5EEAD4'], ['#0A2A27', '#0F3D38', '#2DD4BF', '#CCFBF1', '#14B8A6']),
    apologies: plaque(['#EEF2FF', '#E0E7FF', '#6366F1', '#3730A3', '#818CF8'], ['#1A1B3F', '#25276B', '#818CF8', '#E0E7FF', '#6366F1']),
    correct: plaque(['#FEFCE8', '#FEF08A', '#EAB308', '#854D0E', '#F59E0B'], ['#33290A', '#4A3B0C', '#FACC15', '#FEF9C3', '#EAB308']),
    soon: plaque(['#FFF1F2', '#FFE4E6', '#F43F5E', '#9F1239', '#FB7185'], ['#3A0F1B', '#541626', '#FB7185', '#FFE4E6', '#F43F5E']),
    deepThink: plaque(['#F5F3FF', '#EDE9FE', '#8B5CF6', '#5B21B6', '#A78BFA'], ['#221540', '#30205C', '#A78BFA', '#EDE9FE', '#8B5CF6']),
    quota: plaque(['#F0FDF4', '#DCFCE7', '#22C55E', '#166534', '#F59E0B'], ['#0D2A17', '#123D21', '#4ADE80', '#DCFCE7', '#FBBF24']),
    token: plaque(['#FFF7ED', '#FFEDD5', '#F97316', '#9A3412', '#FB923C'], ['#3A1A08', '#52260B', '#FB923C', '#FFEDD5', '#F97316']),
    night: plaque(['#EEF2FF', '#DBEAFE', '#3B82F6', '#1E3A8A', '#FBBF24'], ['#0F1A3A', '#162652', '#60A5FA', '#DBEAFE', '#FCD34D']),
    pixel: plaque(['#FDF4FF', '#FAE8FF', '#D946EF', '#86198F', '#22D3EE'], ['#30103A', '#451752', '#E879F9', '#FAE8FF', '#22D3EE']),
    fire: plaque(['#FEF2F2', '#FFE4D6', '#EA580C', '#9A3412', '#DC2626'], ['#3A1408', '#541D0B', '#FB923C', '#FFE4D6', '#EF4444']),
    builder: plaque(['#FEFCE8', '#FEF3C7', '#D97706', '#78350F', '#0EA5E9'], ['#33260A', '#4A360C', '#FBBF24', '#FEF3C7', '#38BDF8']),
    custom: plaque(['#FFF8E1', '#F3E8FF', '#D4A017', '#7A4E00', '#A855F7'], ['#2E2408', '#2A1740', '#F5C451', '#FDE9A8', '#C084FC']),
    achievement: plaque(['#FEF7E2', '#FDECC0', '#E2BE5C', '#92600A', '#D4A017'], ['#251E0C', '#3A2E10', '#C9A53A', '#FCD34D', '#F5C451']),
    special: plaque(['#FAF5FF', '#F3E8FF', '#C084FC', '#6B21A8', '#D4A017'], ['#1F1430', '#2D1B47', '#A46BD8', '#E9D5FF', '#F5C451']),
    tier: plaque(['#F1F5F9', '#E2E8F0', '#64748B', '#334155', '#0EA5E9'], ['#1B1F27', '#262C38', '#94A3B8', '#E2E8F0', '#38BDF8']),
    plain: plaque(['#F8FAFC', '#F1F5F9', '#94A3B8', '#475569', '#64748B'], ['#1B1F27', '#232833', '#64748B', '#CBD5E1', '#94A3B8']),
};

/**
 * The colors a member can pick for a custom or workshop title. Muted, jewelry-like tones; the ink
 * reads at 4.5:1 or better on both ends of its gradient in either theme.
 */
export const CUSTOM_TITLE_PALETTES: Record<Exclude<TitlePalette, 'auto'>, { light: TitlePlaqueInk; dark: TitlePlaqueInk }> = {
    obsidian_aurora: plaque(['#ECEFF5', '#D9E8E8', '#5B6E84', '#1F2B3E', '#17857E'], ['#12161F', '#17322F', '#4E8480', '#D6F2EA', '#5FCFBE']),
    warm_apricot: plaque(['#FFF5E9', '#FBE2C8', '#D09A63', '#764114', '#D27F33'], ['#2B1D12', '#432C1A', '#C18A58', '#FBE4CA', '#EDA868']),
    sakura_peach: plaque(['#FFF2F3', '#FCE0DA', '#D6919B', '#842D42', '#D66F86'], ['#2E1820', '#452522', '#C98490', '#FBDDDF', '#F0A0AD']),
    gilded_gold: plaque(['#FCF6E0', '#F1E0AC', '#B8913A', '#644508', '#B58A22'], ['#221B0B', '#3A2D11', '#BF9A48', '#F6E3AA', '#E0BC5C']),
    jade_mist: plaque(['#EEF7F2', '#D3E8DD', '#5E9A81', '#1D5541', '#3B9072'], ['#10231C', '#1A392D', '#5C9F84', '#CFEEDF', '#74C7A2']),
    cyber_violet: plaque(['#F3F1FC', '#E0DBF6', '#8377C4', '#41337F', '#6C5ACB'], ['#191631', '#2A244F', '#877ACB', '#E1DBFA', '#A596EE']),
    glacier_mint: plaque(['#EFF8FA', '#D2EAED', '#5F9CAA', '#1A5161', '#3795A8'], ['#0F2228', '#163841', '#5FA3B1', '#CEEDF3', '#7CCAD9']),
    crimson_ember: plaque(['#FDF0EC', '#F5D3CB', '#BE6354', '#832318', '#C44A36'], ['#2B1210', '#461C17', '#C06858', '#FBDAD1', '#EC8A70']),
};

/** The picked palette's colors, or null for `auto`, none, or one this build does not know. */
export function customTitleInk(palette: string | null | undefined, scheme: 'light' | 'dark'): TitlePlaqueInk | null {
    return palette && Object.prototype.hasOwnProperty.call(CUSTOM_TITLE_PALETTES, palette)
        ? CUSTOM_TITLE_PALETTES[palette as Exclude<TitlePalette, 'auto'>][scheme]
        : null;
}

/** Light catching a plaque: the lit upper edge, the shaded lower one, and the moving gleam. */
export const TITLE_SHEEN = {
    light: { rim: 'rgba(255, 255, 255, 0.95)', shade: 'rgba(40, 28, 12, 0.16)', gleam: 'rgba(255, 255, 255, 0.72)' },
    dark: { rim: 'rgba(255, 255, 255, 0.34)', shade: 'rgba(0, 0, 0, 0.45)', gleam: 'rgba(255, 255, 255, 0.2)' },
} as const;

/** The sculpted body of a medal: gradient stops, rim, and its two ribbon tails. */
export interface MedalMetal {
    hi: string;
    mid: string;
    lo: string;
    rim: string;
    ribbonA: string;
    ribbonB: string;
}

const metalOf = ([hi, mid, lo, rim, ribbonA, ribbonB]: [string, string, string, string, string, string]): MedalMetal => ({ hi, mid, lo, rim, ribbonA, ribbonB });

export const MEDAL_METALS: Record<AchievementMetal | SpecialMedalStyle, MedalMetal> = {
    bronze: metalOf(['#F3C9A5', '#C9824F', '#8A4B22', '#6E3A18', '#B45309', '#7C2D12']),
    silver: metalOf(['#F8FAFC', '#B8C2D0', '#6B7788', '#4B5565', '#64748B', '#334155']),
    gold: metalOf(['#FFF1B8', '#E8B93A', '#A8780F', '#7A5608', '#DC2626', '#991B1B']),
    obsidian_gold: metalOf(['#F6D365', '#3A3A44', '#15151B', '#C9A227', '#1F2937', '#C9A227']),
    azure_gold: metalOf(['#DBEAFE', '#3B82F6', '#1E3A8A', '#D4A017', '#1D4ED8', '#D4A017']),
    crimson_gold: metalOf(['#FECACA', '#DC2626', '#7F1D1D', '#D4A017', '#B91C1C', '#D4A017']),
    emerald_jade: metalOf(['#D1FAE5', '#10B981', '#065F46', '#0F766E', '#047857', '#A7F3D0']),
    amethyst_prism: metalOf(['#F3E8FF', '#A855F7', '#581C87', '#7E22CE', '#7E22CE', '#F0ABFC']),
    champagne_gold: metalOf(['#FFF7D6', '#E7C873', '#A88A2E', '#86703A', '#92600A', '#E7C873']),
};

/** One built-in shop bubble skin: surface, rim, corner ornament inks and the prose colors that stay readable on it. */
export interface BubbleThemeInk {
    bg: string;
    gradient: string;
    border: string;
    accent: string;
    ornamentA: string;
    ornamentB: string;
    proseText: string;
    proseAccent: string;
    proseCodeBg: string;
    proseDivider: string;
    webShadow: string;
}

type BubbleInks = [bg: string, gradient: string, border: string, accent: string, ornamentA: string, ornamentB: string, proseText: string, proseAccent: string, proseCodeBg: string, proseDivider: string, webShadow: string];
const bubbleInk = ([bg, gradient, border, accent, ornamentA, ornamentB, proseText, proseAccent, proseCodeBg, proseDivider, webShadow]: BubbleInks): BubbleThemeInk =>
    ({ bg, gradient, border, accent, ornamentA, ornamentB, proseText, proseAccent, proseCodeBg, proseDivider, webShadow });
const bubble = (light: BubbleInks, dark: BubbleInks) => ({ light: bubbleInk(light), dark: bubbleInk(dark) });

export const BUBBLE_THEME_PALETTES: Record<VectorShopBubbleId, { light: BubbleThemeInk; dark: BubbleThemeInk }> = {
    'bubble:shop_aurora_glass': bubble(
        ['#E9FBF7', 'linear-gradient(135deg, #E6FBF6 0%, #E9EEFF 55%, #F3E9FF 100%)', '#8FD9CC', '#0F9C8A', '#2DD4BF', '#A78BFA', '#10262B', '#0B6E78', 'rgba(15, 118, 110, 0.08)', 'rgba(15, 118, 110, 0.18)', '0 3px 12px rgba(45, 212, 191, 0.16)'],
        ['#0F2A30', 'linear-gradient(135deg, #0E2F33 0%, #18264A 55%, #2A1F4D 100%)', '#2F8F86', '#5EEAD4', '#2DD4BF', '#A78BFA', '#EAFBF8', '#7DE8DA', 'rgba(94, 234, 212, 0.12)', 'rgba(94, 234, 212, 0.22)', '0 3px 14px rgba(0, 0, 0, 0.32)'],
    ),
    'bubble:shop_sakura_ink': bubble(
        ['#FFF3F6', 'linear-gradient(140deg, #FFF7F9 0%, #FDE7EE 100%)', '#F2A9C0', '#C2376B', '#F472B6', '#7C4A3A', '#2E1620', '#A82558', 'rgba(190, 24, 93, 0.07)', 'rgba(190, 24, 93, 0.16)', '0 3px 10px rgba(219, 39, 119, 0.12)'],
        ['#3A1826', 'linear-gradient(140deg, #45202F 0%, #2E131E 100%)', '#B8527A', '#F9A8D4', '#F472B6', '#E7B9A6', '#FDEEF4', '#FBB6D5', 'rgba(249, 168, 212, 0.12)', 'rgba(249, 168, 212, 0.22)', '0 3px 14px rgba(0, 0, 0, 0.32)'],
    ),
    'bubble:shop_cyber_grid': bubble(
        ['#EEF4FF', 'linear-gradient(135deg, #EAF6FF 0%, #F6ECFF 100%)', '#8DB7F5', '#2557D6', '#38BDF8', '#E879F9', '#111B33', '#1D4ED8', 'rgba(37, 99, 235, 0.08)', 'rgba(37, 99, 235, 0.18)', '0 3px 12px rgba(56, 189, 248, 0.16)'],
        ['#0C1430', 'linear-gradient(135deg, #0B1B3A 0%, #24103A 100%)', '#3B82F6', '#67E8F9', '#22D3EE', '#E879F9', '#EAF4FF', '#7DD3FC', 'rgba(103, 232, 249, 0.12)', 'rgba(103, 232, 249, 0.24)', '0 0 0 1px rgba(34, 211, 238, 0.18), 0 4px 16px rgba(0, 0, 0, 0.36)'],
    ),
    'bubble:shop_matcha_cream': bubble(
        ['#F3F8E9', 'linear-gradient(150deg, #F8FBEF 0%, #E7F1D6 100%)', '#B5CF94', '#4D7C0F', '#84CC16', '#F9A8B8', '#1E2A14', '#3F6212', 'rgba(77, 124, 15, 0.08)', 'rgba(77, 124, 15, 0.18)', '0 3px 10px rgba(101, 163, 13, 0.12)'],
        ['#1D2A19', 'linear-gradient(150deg, #24331F 0%, #172214 100%)', '#5E8A45', '#BEF264', '#A3E635', '#F2A7B5', '#F2F8E8', '#BEF264', 'rgba(190, 242, 100, 0.11)', 'rgba(190, 242, 100, 0.22)', '0 3px 14px rgba(0, 0, 0, 0.3)'],
    ),
    'bubble:shop_sunset_retro': bubble(
        ['#FFF3E6', 'linear-gradient(160deg, #FFF6EA 0%, #FFE2D6 60%, #FBDCEB 100%)', '#F2B089', '#C2410C', '#FB923C', '#F472B6', '#2E1A10', '#B03A0A', 'rgba(194, 65, 12, 0.08)', 'rgba(194, 65, 12, 0.18)', '0 3px 12px rgba(251, 146, 60, 0.16)'],
        ['#33170F', 'linear-gradient(160deg, #3D1D12 0%, #3A1526 100%)', '#C2622E', '#FDBA74', '#FB923C', '#F472B6', '#FFF1E6', '#FDBA74', 'rgba(253, 186, 116, 0.12)', 'rgba(253, 186, 116, 0.22)', '0 3px 14px rgba(0, 0, 0, 0.32)'],
    ),
    'bubble:shop_obsidian_gold': bubble(
        ['#F6F3EA', 'linear-gradient(145deg, #FAF7EE 0%, #ECE6D4 100%)', '#C9A227', '#8A5A00', '#D4A017', '#3A3A44', '#1F1B10', '#7A4E00', 'rgba(138, 90, 0, 0.08)', 'rgba(138, 90, 0, 0.2)', '0 3px 12px rgba(201, 162, 39, 0.16)'],
        ['#17161B', 'linear-gradient(145deg, #1F1E25 0%, #121116 100%)', '#8F7526', '#F6D365', '#F5C451', '#6B7280', '#F7F1DE', '#F6D365', 'rgba(246, 211, 101, 0.1)', 'rgba(246, 211, 101, 0.24)', '0 0 0 1px rgba(245, 196, 81, 0.14), 0 4px 16px rgba(0, 0, 0, 0.4)'],
    ),
};

/** Rim, scrim and prose colors for an uploaded bubble. `scrimRgb` goes into `rgba(scrimRgb, alpha)` over the artwork. */
export interface BubbleTintInk {
    border: string;
    accent: string;
    scrimRgb: string;
    proseText: string;
    proseAccent: string;
    proseCodeBg: string;
    proseDivider: string;
}

type TintInks = [border: string, accent: string, scrimRgb: string, proseText: string, proseAccent: string, proseCodeBg: string, proseDivider: string];
const tintInk = ([border, accent, scrimRgb, proseText, proseAccent, proseCodeBg, proseDivider]: TintInks): BubbleTintInk => ({ border, accent, scrimRgb, proseText, proseAccent, proseCodeBg, proseDivider });
const tint = (light: TintInks, dark: TintInks) => ({ light: tintInk(light), dark: tintInk(dark) });

export const BUBBLE_TINT_PALETTES: Record<BubbleAccentTint, { light: BubbleTintInk; dark: BubbleTintInk }> = {
    auto: tint(['#C7CED9', '#475569', '250, 251, 253', '#161B24', '#0055D4', 'rgba(15, 23, 42, 0.07)', 'rgba(15, 23, 42, 0.16)'], ['#4B5260', '#CBD5E1', '20, 22, 28', '#F3F5F9', '#8FC0FF', 'rgba(255, 255, 255, 0.1)', 'rgba(255, 255, 255, 0.18)']),
    blue: tint(['#93BFFF', '#0060F0', '240, 246, 255', '#111C30', '#0055D4', 'rgba(0, 96, 240, 0.08)', 'rgba(0, 96, 240, 0.18)'], ['#3870B5', '#70A7FF', '14, 24, 42', '#EEF4FF', '#8FC0FF', 'rgba(112, 167, 255, 0.13)', 'rgba(112, 167, 255, 0.24)']),
    green: tint(['#8FD1AE', '#167047', '240, 250, 244', '#10241A', '#125F3C', 'rgba(22, 112, 71, 0.08)', 'rgba(22, 112, 71, 0.18)'], ['#2E7856', '#6DD6A4', '12, 28, 20', '#ECFAF2', '#86E2B7', 'rgba(109, 214, 164, 0.13)', 'rgba(109, 214, 164, 0.24)']),
    purple: tint(['#BDA8F8', '#7047C6', '246, 242, 255', '#1D1533', '#5E38AE', 'rgba(112, 71, 198, 0.08)', 'rgba(112, 71, 198, 0.18)'], ['#6C55B5', '#BDA0FF', '24, 18, 42', '#F3EEFF', '#D2BCFF', 'rgba(189, 160, 255, 0.13)', 'rgba(189, 160, 255, 0.24)']),
    rose: tint(['#F0A4BE', '#B33566', '255, 243, 247', '#2C1420', '#9C2855', 'rgba(179, 53, 102, 0.08)', 'rgba(179, 53, 102, 0.18)'], ['#B24B74', '#FF9ABD', '40, 16, 26', '#FFEFF5', '#FFB5D0', 'rgba(255, 154, 189, 0.13)', 'rgba(255, 154, 189, 0.24)']),
    amber: tint(['#E1BE82', '#946200', '253, 247, 235', '#2A1E08', '#7E5200', 'rgba(148, 98, 0, 0.08)', 'rgba(148, 98, 0, 0.18)'], ['#9E7735', '#EFC36C', '36, 27, 12', '#FCF3E0', '#F6D48E', 'rgba(239, 195, 108, 0.13)', 'rgba(239, 195, 108, 0.24)']),
    slate: tint(['#A8B5C6', '#334155', '241, 244, 248', '#121821', '#1E3A8A', 'rgba(51, 65, 85, 0.08)', 'rgba(51, 65, 85, 0.18)'], ['#5B6779', '#CBD5E1', '16, 20, 27', '#EEF2F7', '#A5C4F5', 'rgba(203, 213, 225, 0.12)', 'rgba(203, 213, 225, 0.22)']),
};

/** Page colors behind a bubble sample, so one preview can show both themes side by side. */
export const BUBBLE_PREVIEW_CANVAS = { light: '#FFFFFF', dark: '#18181B' } as const;

/** Surface, border, shadow and readable prose colors for illustrated WebP chat bubbles. */
export interface IllustratedBubbleInk {
    bg: string;
    border: string;
    proseText: string;
    proseAccent: string;
    proseCodeBg: string;
    proseDivider: string;
    webShadow: string;
}

type IllustratedBubbleInks = [
    bg: string,
    border: string,
    proseText: string,
    proseAccent: string,
    proseCodeBg: string,
    proseDivider: string,
    webShadow: string,
];
const illustratedBubbleInk = ([bg, border, proseText, proseAccent, proseCodeBg, proseDivider, webShadow]: IllustratedBubbleInks): IllustratedBubbleInk =>
    ({ bg, border, proseText, proseAccent, proseCodeBg, proseDivider, webShadow });
const illustratedBubble = (light: IllustratedBubbleInks, dark: IllustratedBubbleInks) =>
    ({ light: illustratedBubbleInk(light), dark: illustratedBubbleInk(dark) });

export const ILLUSTRATED_BUBBLE_PALETTES: Record<IllustratedShopBubbleId, { light: IllustratedBubbleInk; dark: IllustratedBubbleInk }> = {
    'bubble:shop_stretch_orange_cat': illustratedBubble(
        ['#E7B482', '#261812', '#1D140E', '#7C3608', 'rgba(29, 20, 14, 0.10)', 'rgba(29, 20, 14, 0.22)', 'none'],
        ['#CA9C70', '#1E140F', '#1A110B', '#542103', 'rgba(26, 17, 11, 0.12)', 'rgba(26, 17, 11, 0.24)', 'none'],
    ),
    'bubble:shop_stretch_siamese_cat': illustratedBubble(
        ['#F2E7D3', '#2B221E', '#1F1814', '#5B402E', 'rgba(31, 24, 20, 0.09)', 'rgba(31, 24, 20, 0.20)', 'none'],
        ['#D2C8B6', '#211B18', '#1C1612', '#4D3626', 'rgba(28, 22, 18, 0.11)', 'rgba(28, 22, 18, 0.22)', 'none'],
    ),
    'bubble:shop_stretch_grey_tabby_cat': illustratedBubble(
        ['#C5CCD4', '#231F20', '#111827', '#1E40AF', 'rgba(17, 24, 39, 0.09)', 'rgba(17, 24, 39, 0.20)', 'none'],
        ['#ABB1B8', '#1B1819', '#0F172A', '#1E3A8A', 'rgba(15, 23, 42, 0.11)', 'rgba(15, 23, 42, 0.22)', 'none'],
    ),
    'bubble:shop_stretch_cream_orange_cat': illustratedBubble(
        ['#F4E3C9', '#2C1E18', '#1F150E', '#8C3A06', 'rgba(31, 21, 14, 0.09)', 'rgba(31, 21, 14, 0.20)', 'none'],
        ['#D4C5AF', '#221712', '#1A120C', '#6B2A04', 'rgba(26, 18, 12, 0.11)', 'rgba(26, 18, 12, 0.22)', 'none'],
    ),
    'bubble:shop_stretch_tuxedo_cat': illustratedBubble(
        ['#27282D', '#111216', '#F8FAFC', '#93C5FD', 'rgba(255, 255, 255, 0.12)', 'rgba(255, 255, 255, 0.24)', 'none'],
        ['#333742', '#15171C', '#F8FAFC', '#93C5FD', 'rgba(255, 255, 255, 0.13)', 'rgba(255, 255, 255, 0.25)', 'none'],
    ),
    'bubble:shop_rival_cats': illustratedBubble(
        ['#FFFFFF', 'rgba(30, 35, 45, 0.14)', '#191D26', '#0B5ED7', 'rgba(15, 23, 42, 0.07)', 'rgba(15, 23, 42, 0.16)', '0 3px 12px rgba(15, 23, 42, 0.08)'],
        ['#262A34', 'rgba(200, 212, 232, 0.24)', '#F4F7FC', '#8FC0FF', 'rgba(255, 255, 255, 0.11)', 'rgba(255, 255, 255, 0.22)', '0 4px 14px rgba(0, 0, 0, 0.34)'],
    ),
};
