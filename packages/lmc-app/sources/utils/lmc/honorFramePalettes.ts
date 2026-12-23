/**
 * Every honor, shop and medal color lives here; components never write a hex literal.
 */
import type {
    AchievementMetal,
    CustomAvatarFrameId,
    ShopBannerId,
    SpecialMedalStyle,
} from '@/sync/apiHonors';

export interface FramePalette {
    ringA: string;
    ringB: string;
    accent: string;
    spark: string;
}

type Scheme = { light: FramePalette; dark: FramePalette };

const frame = (light: [string, string, string, string], dark: [string, string, string, string]): Scheme => ({
    light: { ringA: light[0], ringB: light[1], accent: light[2], spark: light[3] },
    dark: { ringA: dark[0], ringB: dark[1], accent: dark[2], spark: dark[3] },
});

export const AVATAR_FRAME_PALETTES: Record<CustomAvatarFrameId, Scheme> = {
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
    'shop:frame_cyber_neon': frame(['#C026D3', '#0891B2', '#DB2777', '#06B6D4'], ['#E879F9', '#22D3EE', '#F472B6', '#A5F3FC']),
    'shop:frame_sakura_drift': frame(['#DB2777', '#F9A8D4', '#BE185D', '#F472B6'], ['#F472B6', '#FBCFE8', '#F9A8D4', '#FDF2F8']),
    'shop:frame_jade_orbit': frame(['#047857', '#34D399', '#065F46', '#10B981'], ['#34D399', '#A7F3D0', '#6EE7B7', '#ECFDF5']),
    'shop:frame_solar_flare': frame(['#DC2626', '#F59E0B', '#EA580C', '#FBBF24'], ['#F87171', '#FBBF24', '#FB923C', '#FEF08A']),
    'shop:frame_obsidian_pulse': frame(['#1F2937', '#6D28D9', '#111827', '#8B5CF6'], ['#9CA3AF', '#8B5CF6', '#E5E7EB', '#C4B5FD']),
    'shop:frame_galaxy_halo': frame(['#3730A3', '#A21CAF', '#4338CA', '#F59E0B'], ['#A5B4FC', '#E879F9', '#C7D2FE', '#FDE68A']),
};

export function avatarFramePalette(id: CustomAvatarFrameId, dark: boolean): FramePalette {
    return AVATAR_FRAME_PALETTES[id][dark ? 'dark' : 'light'];
}

export interface BannerPalette {
    from: string;
    to: string;
    shapeA: string;
    shapeB: string;
    line: string;
}

const banner = (light: [string, string, string, string, string], dark: [string, string, string, string, string]) => ({
    light: { from: light[0], to: light[1], shapeA: light[2], shapeB: light[3], line: light[4] },
    dark: { from: dark[0], to: dark[1], shapeA: dark[2], shapeB: dark[3], line: dark[4] },
});

export const BANNER_PALETTES: Record<ShopBannerId, { light: BannerPalette; dark: BannerPalette }> = {
    'banner:shop_aurora': banner(['#CCFBF1', '#EDE9FE', '#2DD4BF', '#A78BFA', '#0F766E'], ['#06212A', '#1E1B3A', '#14B8A6', '#7C3AED', '#5EEAD4']),
    'banner:shop_cyber_grid': banner(['#E0F2FE', '#FCE7F3', '#38BDF8', '#F472B6', '#0369A1'], ['#0A1226', '#24102A', '#0EA5E9', '#DB2777', '#67E8F9']),
    'banner:shop_ink_mountain': banner(['#F8FAFC', '#E2E8F0', '#94A3B8', '#475569', '#334155'], ['#12161D', '#1F2632', '#475569', '#94A3B8', '#CBD5E1']),
    'banner:shop_golden_dusk': banner(['#FEF3C7', '#FFE4E6', '#FBBF24', '#FB7185', '#B45309'], ['#2A1A08', '#2B1220', '#B45309', '#BE123C', '#FCD34D']),
};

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

/** Steam-style rim for badges few people hold (<= 15% of the team). */
export const RARE_BADGE_TOKENS = {
    light: { rim: '#D4A017', glow: 'rgba(212, 160, 23, 0.38)', shimmer: 'linear-gradient(115deg, rgba(212,160,23,0) 30%, rgba(212,160,23,0.16) 50%, rgba(212,160,23,0) 70%)', ink: '#8A5A00' },
    dark: { rim: '#F5C451', glow: 'rgba(245, 196, 81, 0.42)', shimmer: 'linear-gradient(115deg, rgba(245,196,81,0) 30%, rgba(245,196,81,0.18) 50%, rgba(245,196,81,0) 70%)', ink: '#FCD77F' },
} as const;

export const HONOR_AVATAR_INK = '#FFFFFF';
