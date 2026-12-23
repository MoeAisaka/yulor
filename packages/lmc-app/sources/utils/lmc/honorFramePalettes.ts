/**
 * Every honor, shop and medal color lives here; components never write a hex literal.
 */
import type {
    AchievementMetal,
    BuiltinCustomAvatarFrameId,
    ShopBannerId,
    ShopRarityTag,
    SpecialMedalStyle,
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

export const AVATAR_FRAME_PALETTES: Record<BuiltinCustomAvatarFrameId, Scheme> = {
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

export function avatarFramePalette(id: BuiltinCustomAvatarFrameId, dark: boolean): FramePalette {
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

export const HONOR_AVATAR_INK = '#FFFFFF';
