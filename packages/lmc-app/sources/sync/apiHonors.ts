import * as apiAccounts from './apiAccounts';

const { accountRequest } = apiAccounts;

/**
 * Client API & wire types for Yulor Community Honors, Points Shop, and Feature Toggles:
 * - Public directory of member avatar frames, featured badges, 3-slot showcase badges, titles, banners, rarity % & feature flags
 * - Personal wardrobe, achievement hall, spendable points wallet, and shop catalog
 * - Cosmetics update (`PUT /v1/lmc/honors/me/cosmetics`)
 * - Points Shop redemption (`POST /v1/lmc/honors/me/shop/redeem`)
 * - Admin community feature switches (`PUT /v1/lmc/honors/admin/community-config`)
 * - Admin special/anniversary medal definitions and member grant/revoke management
 */

export const HONOR_FRAME_IDS = [
    'honor:builder_steel',
    'honor:architect_prism',
    'honor:evangelist_aurora',
    'honor:champion_laurel',
    'honor:crystal_halo',
    'honor:cocreator_nebula',
    'honor:alpha_spark',
    'honor:beta_voyager',
    'honor:anniversary_crown',
    'honor:special_emblem',
] as const;
export type HonorFrameId = (typeof HONOR_FRAME_IDS)[number];

export const SHOP_FRAME_IDS = [
    'shop:frame_cyber_neon',
    'shop:frame_sakura_drift',
    'shop:frame_jade_orbit',
    'shop:frame_solar_flare',
    'shop:frame_obsidian_pulse',
    'shop:frame_galaxy_halo',
] as const;
export type ShopFrameId = (typeof SHOP_FRAME_IDS)[number];

export type CustomAvatarFrameId = HonorFrameId | ShopFrameId;

export const SHOP_BANNER_IDS = [
    'banner:shop_aurora',
    'banner:shop_cyber_grid',
    'banner:shop_ink_mountain',
    'banner:shop_golden_dusk',
] as const;
export type ShopBannerId = (typeof SHOP_BANNER_IDS)[number];

export const SPECIAL_MEDAL_CATEGORIES = ['commemorative', 'anniversary', 'special'] as const;
export type SpecialMedalCategory = (typeof SPECIAL_MEDAL_CATEGORIES)[number];

export const SPECIAL_MEDAL_STYLES = [
    'obsidian_gold',
    'azure_gold',
    'crimson_gold',
    'emerald_jade',
    'amethyst_prism',
    'champagne_gold',
] as const;
export type SpecialMedalStyle = (typeof SPECIAL_MEDAL_STYLES)[number];

export const SPECIAL_MEDAL_ICONS = [
    'sparkles',
    'ribbon',
    'trophy',
    'diamond',
    'flame',
    'star',
    'medal',
    'shield-checkmark',
    'rocket',
    'compass',
    'bulb',
    'heart',
    'prism',
    'planet',
    'leaf',
    'gift',
] as const;
export type SpecialMedalIcon = (typeof SPECIAL_MEDAL_ICONS)[number];

export type AchievementCategory = 'usage' | 'knowledge' | 'ecosystem' | 'prestige';
export type AchievementMetal = 'bronze' | 'silver' | 'gold';
export type PointsShopItemKind = 'frame' | 'title' | 'banner';

export interface CommunityFeaturesConfig {
    leaderboardEnabled: boolean;
    honorsEnabled: boolean;
    pointsShopEnabled: boolean;
    holidayFramesEnabled: boolean;
    feedbackBoardEnabled: boolean;
    marketplaceCommentsEnabled: boolean;
}

export const DEFAULT_COMMUNITY_FEATURES_CONFIG: Readonly<CommunityFeaturesConfig> = {
    leaderboardEnabled: true,
    honorsEnabled: true,
    pointsShopEnabled: true,
    holidayFramesEnabled: true,
    feedbackBoardEnabled: true,
    marketplaceCommentsEnabled: true,
};

export interface PermanentAchievementDef {
    id: string;
    key: string;
    category: AchievementCategory;
    metal: AchievementMetal;
    icon: SpecialMedalIcon;
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    titleId?: string;
    titleZh?: string;
    titleEn?: string;
}

export interface SpecialMedalDef {
    id: string;
    slug: string;
    builtIn: boolean;
    category: SpecialMedalCategory;
    icon: SpecialMedalIcon;
    style: SpecialMedalStyle;
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    grantsFrameId: HonorFrameId | null;
    titleZh: string | null;
    titleEn: string | null;
    createdAt: number;
    createdBy: string | null;
}

export interface HonorFrameDef {
    id: HonorFrameId;
    nameZh: string;
    nameEn: string;
    unlockHintZh: string;
    unlockHintEn: string;
    group: 'tier' | 'achievement' | 'commemorative';
}

export interface PointsShopItemDef {
    id: string;
    kind: PointsShopItemKind;
    cost: number;
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    cosmeticId: string;
    titleZh?: string;
    titleEn?: string;
}

export interface MyPointsShopItem extends PointsShopItemDef {
    owned: boolean;
    redeemedAt: number | null;
}

export interface MyHonorBannerItem {
    id: ShopBannerId;
    shopItemId: string;
    nameZh: string;
    nameEn: string;
    cost: number;
    unlocked: boolean;
}

export interface MemberPointsWallet {
    earnedPoints: number;
    spentPoints: number;
    availablePoints: number;
}

export interface BadgeRaritySummary {
    badgeId: string;
    unlockedCount: number;
    totalMembers: number;
    rarityPercent: number;
    isRare: boolean;
}

export interface PublicShowcaseBadgeView {
    id: string;
    kind: 'achievement' | 'special';
    unlockedAt: number;
    rarityPercent: number;
    isRare: boolean;
    note?: string;
}

export interface PublicMemberHonorView {
    accountId: string;
    displayName: string;
    avatarUrl: string | null;
    department: { topDeptId: string; topDeptName: string } | null;
    highestTierLevel: number;
    equippedFrameId: string;
    featuredBadgeId: string | null;
    featuredBadge: PublicShowcaseBadgeView | null;
    showcaseBadges: PublicShowcaseBadgeView[];
    equippedTitle: { id: string; zh: string; en: string } | null;
    equippedBannerId: ShopBannerId | null;
    totalUnlockedCount: number;
    cheerCount: number;
    cheeredByMe: boolean;
}

export interface HonorDirectoryResponse {
    generatedAt: number;
    totalMembers: number;
    communityConfig: CommunityFeaturesConfig;
    achievements: PermanentAchievementDef[];
    specialMedals: SpecialMedalDef[];
    honorFrames: HonorFrameDef[];
    shopItems: PointsShopItemDef[];
    seasonalFrameSkins: string[];
    rarity: Record<string, BadgeRaritySummary>;
    members: Record<string, PublicMemberHonorView>;
    viewer: {
        accountId: string;
        canManage: boolean;
    };
}

export interface ResolvedMemberCosmetics {
    frameId: string;
    featuredBadgeId: string | null;
    showcaseBadgeIds: string[];
    titleId: string | null;
    title: { id: string; zh: string; en: string } | null;
    bannerId: ShopBannerId | null;
}

export interface MyHonorAchievementItem extends PermanentAchievementDef {
    unlocked: boolean;
    unlockedAt: number | null;
    rarityPercent: number;
    unlockedCount: number;
    isRare: boolean;
}

export interface MyHonorSpecialMedalItem extends SpecialMedalDef {
    unlocked: boolean;
    grantedAt: number | null;
    note: string | null;
    rarityPercent: number;
    unlockedCount: number;
    isRare: boolean;
}

export interface MyHonorFrameItem extends HonorFrameDef {
    unlocked: boolean;
}

export interface MyHonorTitleItem {
    id: string;
    zh: string;
    en: string;
    source: 'tier' | 'achievement' | 'special' | 'shop';
    unlockHintZh: string;
    unlockHintEn: string;
    unlocked: boolean;
}

export interface MyHonorsResponse {
    accountId: string;
    canManage: boolean;
    communityConfig: CommunityFeaturesConfig;
    highestTierLevel: number;
    totalMembers: number;
    wallet: MemberPointsWallet;
    cosmetics: ResolvedMemberCosmetics;
    achievements: MyHonorAchievementItem[];
    specialMedals: MyHonorSpecialMedalItem[];
    honorFrames: MyHonorFrameItem[];
    shopItems: MyPointsShopItem[];
    banners: MyHonorBannerItem[];
    seasonalFrameSkins: string[];
    titles: MyHonorTitleItem[];
}

export interface AdminMedalRecipient {
    accountId: string;
    displayName: string;
    department: string | null;
    grantedAt: number;
    note: string | null;
}

export interface AdminSpecialMedalItem extends SpecialMedalDef {
    recipients: AdminMedalRecipient[];
}

export interface AdminHonorMemberOption {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    department: string | null;
}

export interface AdminSpecialMedalsResponse {
    communityConfig: CommunityFeaturesConfig;
    medals: AdminSpecialMedalItem[];
    members: AdminHonorMemberOption[];
    honorFrames: HonorFrameDef[];
    auditLog: Array<{
        id: string;
        at: number;
        actorId: string;
        action: string;
        medalId: string;
        targetAccountIds?: string[];
        note?: string;
    }>;
}

export interface UpdateMyCosmeticsInput {
    frameId?: string;
    featuredBadgeId?: string | null;
    showcaseBadgeIds?: string[];
    titleId?: string | null;
    bannerId?: string | null;
}

export interface CreateSpecialMedalInput {
    slug: string;
    category: SpecialMedalCategory;
    icon: SpecialMedalIcon;
    style: SpecialMedalStyle;
    nameZh: string;
    nameEn?: string;
    descriptionZh?: string;
    descriptionEn?: string;
    grantsFrameId?: HonorFrameId | null;
    titleZh?: string | null;
    titleEn?: string | null;
}

export interface UpdateSpecialMedalInput {
    category?: SpecialMedalCategory;
    icon?: SpecialMedalIcon;
    style?: SpecialMedalStyle;
    nameZh?: string;
    nameEn?: string;
    descriptionZh?: string;
    descriptionEn?: string;
    grantsFrameId?: HonorFrameId | null;
    titleZh?: string | null;
    titleEn?: string | null;
}

const HONOR_FRAME_SET = new Set<string>(HONOR_FRAME_IDS);
const SHOP_FRAME_SET = new Set<string>(SHOP_FRAME_IDS);
const SHOP_BANNER_SET = new Set<string>(SHOP_BANNER_IDS);

export function isHonorFrameId(value: string | null | undefined): value is HonorFrameId {
    return typeof value === 'string' && HONOR_FRAME_SET.has(value);
}

export function isShopFrameId(value: string | null | undefined): value is ShopFrameId {
    return typeof value === 'string' && SHOP_FRAME_SET.has(value);
}

export function isCustomAvatarFrameId(value: string | null | undefined): value is CustomAvatarFrameId {
    return isHonorFrameId(value) || isShopFrameId(value);
}

export function isShopBannerId(value: string | null | undefined): value is ShopBannerId {
    return typeof value === 'string' && SHOP_BANNER_SET.has(value);
}

export function parseSeasonalFrameId(frameId: string | null | undefined): string | null {
    if (typeof frameId !== 'string' || !frameId.startsWith('seasonal:')) return null;
    return frameId.slice('seasonal:'.length) || null;
}

export function seasonalPreferenceToPublicFrameId(pref: string): string {
    if (pref === 'auto' || pref === 'off') return pref;
    if (pref.startsWith('seasonal:') || pref.startsWith('honor:') || pref.startsWith('shop:')) return pref;
    return `seasonal:${pref}`;
}

export function resolveHonorBadgeMeta(
    badgeId: string,
    directory: Pick<HonorDirectoryResponse, 'achievements' | 'specialMedals'> | null | undefined,
): {
    id: string;
    kind: 'achievement' | 'special';
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    icon: SpecialMedalIcon;
    metal?: AchievementMetal;
    style?: SpecialMedalStyle;
    category: string;
    builtIn?: boolean;
} | null {
    if (!directory) return null;
    if (badgeId.startsWith('ach:')) {
        const ach = directory.achievements.find((item) => item.id === badgeId);
        if (!ach) return null;
        return {
            id: ach.id,
            kind: 'achievement',
            nameZh: ach.nameZh,
            nameEn: ach.nameEn,
            descriptionZh: ach.descriptionZh,
            descriptionEn: ach.descriptionEn,
            icon: ach.icon,
            metal: ach.metal,
            category: ach.category,
        };
    }
    if (badgeId.startsWith('special:')) {
        const medal = directory.specialMedals.find((item) => item.id === badgeId);
        if (!medal) return null;
        return {
            id: medal.id,
            kind: 'special',
            nameZh: medal.nameZh,
            nameEn: medal.nameEn,
            descriptionZh: medal.descriptionZh,
            descriptionEn: medal.descriptionEn,
            icon: medal.icon,
            style: medal.style,
            category: medal.category,
            builtIn: medal.builtIn,
        };
    }
    return null;
}

function normalizedTzOffset(): number {
    const raw = new Date().getTimezoneOffset();
    return Number.isFinite(raw) ? Math.max(-840, Math.min(840, Math.trunc(raw))) : 0;
}

export async function fetchHonorDirectory(signal?: AbortSignal): Promise<HonorDirectoryResponse> {
    return accountRequest<HonorDirectoryResponse>(
        `/v1/lmc/honors/directory?tzOffsetMinutes=${normalizedTzOffset()}`,
        { signal: signal ?? AbortSignal.timeout(15_000) },
    );
}

export async function fetchMyHonors(signal?: AbortSignal): Promise<MyHonorsResponse> {
    return accountRequest<MyHonorsResponse>(
        `/v1/lmc/honors/me?tzOffsetMinutes=${normalizedTzOffset()}`,
        { signal: signal ?? AbortSignal.timeout(15_000) },
    );
}

export async function updateMyHonorsCosmetics(
    input: UpdateMyCosmeticsInput,
): Promise<{ success: boolean; cosmetics: ResolvedMemberCosmetics }> {
    return accountRequest<{ success: boolean; cosmetics: ResolvedMemberCosmetics }>(
        '/v1/lmc/honors/me/cosmetics',
        {
            method: 'PUT',
            body: JSON.stringify(input),
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export async function redeemPointsShopItem(
    itemId: string,
    autoEquip = true,
): Promise<{
    success: boolean;
    item: PointsShopItemDef;
    wallet: MemberPointsWallet;
    cosmetics: ResolvedMemberCosmetics;
}> {
    return accountRequest<{
        success: boolean;
        item: PointsShopItemDef;
        wallet: MemberPointsWallet;
        cosmetics: ResolvedMemberCosmetics;
    }>(
        '/v1/lmc/honors/me/shop/redeem',
        {
            method: 'POST',
            body: JSON.stringify({ itemId, autoEquip }),
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export async function adminUpdateCommunityConfig(
    patch: Partial<CommunityFeaturesConfig>,
): Promise<{ success: boolean; communityConfig: CommunityFeaturesConfig }> {
    return accountRequest<{ success: boolean; communityConfig: CommunityFeaturesConfig }>(
        '/v1/lmc/honors/admin/community-config',
        {
            method: 'PUT',
            body: JSON.stringify(patch),
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export async function adminListSpecialMedals(signal?: AbortSignal): Promise<AdminSpecialMedalsResponse> {
    return accountRequest<AdminSpecialMedalsResponse>(
        '/v1/lmc/honors/admin/medals',
        { signal: signal ?? AbortSignal.timeout(15_000) },
    );
}

export async function adminCreateSpecialMedal(
    input: CreateSpecialMedalInput,
): Promise<{ success: boolean; medal: SpecialMedalDef }> {
    return accountRequest<{ success: boolean; medal: SpecialMedalDef }>(
        '/v1/lmc/honors/admin/medals',
        {
            method: 'POST',
            body: JSON.stringify(input),
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export async function adminUpdateSpecialMedal(
    medalId: string,
    input: UpdateSpecialMedalInput,
): Promise<{ success: boolean; medal: SpecialMedalDef }> {
    return accountRequest<{ success: boolean; medal: SpecialMedalDef }>(
        `/v1/lmc/honors/admin/medals/${encodeURIComponent(medalId)}`,
        {
            method: 'PATCH',
            body: JSON.stringify(input),
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export async function adminDeleteSpecialMedal(medalId: string): Promise<{ success: boolean }> {
    return accountRequest<{ success: boolean }>(
        `/v1/lmc/honors/admin/medals/${encodeURIComponent(medalId)}`,
        {
            method: 'DELETE',
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export async function adminGrantSpecialMedal(
    medalId: string,
    input: { accountIds: string[]; note?: string | null },
): Promise<{ success: boolean; medalId: string; grantedAccountIds: string[] }> {
    return accountRequest<{ success: boolean; medalId: string; grantedAccountIds: string[] }>(
        `/v1/lmc/honors/admin/medals/${encodeURIComponent(medalId)}/grants`,
        {
            method: 'POST',
            body: JSON.stringify(input),
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export async function adminRevokeSpecialMedal(
    medalId: string,
    accountId: string,
): Promise<{ success: boolean; medalId: string; accountId: string; revoked: boolean }> {
    return accountRequest<{ success: boolean; medalId: string; accountId: string; revoked: boolean }>(
        `/v1/lmc/honors/admin/medals/${encodeURIComponent(medalId)}/grants/${encodeURIComponent(accountId)}`,
        {
            method: 'DELETE',
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export function isHonorsEndpointUnsupportedError(error: unknown): boolean {
    const status = typeof (error as { status?: unknown })?.status === 'number'
        ? (error as { status: number }).status
        : typeof (error as { statusCode?: unknown })?.statusCode === 'number'
            ? (error as { statusCode: number }).statusCode
            : null;
    return status === 404 || status === 405;
}
