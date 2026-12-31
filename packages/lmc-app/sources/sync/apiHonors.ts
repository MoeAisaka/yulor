import * as apiAccounts from './apiAccounts';
import type { ShellSkinConfig } from '@/utils/lmc/shellSkin';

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

export const ILLUSTRATED_SHOP_FRAME_IDS = [
    'shop:frame_qq_self_photo',
    'shop:frame_qq_xiong_qu',
    'shop:frame_qq_sold',
    'shop:frame_qq_loading',
    'shop:frame_qq_deep_think',
    'shop:frame_qq_scan_hajimi',
    'shop:frame_qq_frog_holding',
    'shop:frame_qq_frog_slacking',
    'shop:frame_qq_frog_aloof',
] as const;
export type IllustratedShopFrameId = (typeof ILLUSTRATED_SHOP_FRAME_IDS)[number];

export const VECTOR_SHOP_FRAME_IDS = [
    'shop:frame_neko_ears',
    'shop:frame_capy_chill',
    'shop:frame_pixel_arcade',
    'shop:frame_mecha_visor',
    'shop:frame_cyber_neon',
    'shop:frame_sakura_drift',
    'shop:frame_jade_orbit',
    'shop:frame_solar_flare',
    'shop:frame_obsidian_pulse',
    'shop:frame_galaxy_halo',
] as const;
export type VectorShopFrameId = (typeof VECTOR_SHOP_FRAME_IDS)[number];

export const SHOP_FRAME_IDS = [
    ...ILLUSTRATED_SHOP_FRAME_IDS,
    ...VECTOR_SHOP_FRAME_IDS,
] as const;
export type ShopFrameId = (typeof SHOP_FRAME_IDS)[number];

export type VectorCustomAvatarFrameId = HonorFrameId | VectorShopFrameId;
export type BuiltinCustomAvatarFrameId = HonorFrameId | ShopFrameId;
export type CustomShopFrameId = `shop:custom_frame_${string}`;
export type CustomAvatarFrameId = BuiltinCustomAvatarFrameId | CustomShopFrameId;

export const CUSTOM_MEMBER_TITLE_ID = 'title:member_custom' as const;
export const CUSTOM_MEMBER_BANNER_ID = 'banner:member_custom' as const;
export const CUSTOM_MEMBER_BUBBLE_ID = 'bubble:member_custom' as const;
export const CUSTOM_MEMBER_TITLE_COST = 1000;
export const CUSTOM_MEMBER_BANNER_COST = 1000;
export const CUSTOM_MEMBER_BUBBLE_COST = 1000;
export const CUSTOM_MEMBER_TITLE_MIN_LEN = 2;
export const CUSTOM_MEMBER_TITLE_MAX_LEN = 16;
export const DEFAULT_BUBBLE_SCRIM = 0.72;
export const MIN_BUBBLE_SCRIM = 0.45;
export const MAX_BUBBLE_SCRIM = 0.92;

export const SHOP_BANNER_IDS = [
    'banner:shop_pixel_sunset',
    'banner:shop_zen_garden',
    'banner:shop_aurora',
    'banner:shop_cyber_grid',
    'banner:shop_ink_mountain',
    'banner:shop_golden_dusk',
] as const;
export type ShopBannerId = (typeof SHOP_BANNER_IDS)[number];
export type CustomShopBannerId = `banner:custom_${string}`;
export type MemberCustomBannerId = typeof CUSTOM_MEMBER_BANNER_ID;
export type PublicBannerId = ShopBannerId | CustomShopBannerId | MemberCustomBannerId;

export const ILLUSTRATED_SHOP_BUBBLE_IDS = [
    'bubble:shop_stretch_orange_cat',
    'bubble:shop_stretch_siamese_cat',
    'bubble:shop_stretch_grey_tabby_cat',
    'bubble:shop_stretch_cream_orange_cat',
    'bubble:shop_stretch_tuxedo_cat',
    'bubble:shop_rival_cats',
] as const;
export type IllustratedShopBubbleId = (typeof ILLUSTRATED_SHOP_BUBBLE_IDS)[number];

export const VECTOR_SHOP_BUBBLE_IDS = [
    'bubble:shop_aurora_glass',
    'bubble:shop_sakura_ink',
    'bubble:shop_cyber_grid',
    'bubble:shop_matcha_cream',
    'bubble:shop_sunset_retro',
    'bubble:shop_obsidian_gold',
] as const;
export type VectorShopBubbleId = (typeof VECTOR_SHOP_BUBBLE_IDS)[number];

export const SHOP_BUBBLE_IDS = [
    ...ILLUSTRATED_SHOP_BUBBLE_IDS,
    ...VECTOR_SHOP_BUBBLE_IDS,
] as const;
export type ShopBubbleId = (typeof SHOP_BUBBLE_IDS)[number];
export type CustomShopBubbleId = `bubble:custom_${string}`;
export type MemberCustomBubbleId = typeof CUSTOM_MEMBER_BUBBLE_ID;
export type PublicBubbleId = ShopBubbleId | CustomShopBubbleId | MemberCustomBubbleId;

export const BUBBLE_ACCENT_TINTS = ['auto', 'blue', 'green', 'purple', 'rose', 'amber', 'slate'] as const;
export type BubbleAccentTint = (typeof BUBBLE_ACCENT_TINTS)[number];

/** Curated title colors for light and dark; `auto` keeps the title's own plaque. */
export const TITLE_PALETTES = [
    'auto',
    'obsidian_aurora',
    'warm_apricot',
    'sakura_peach',
    'gilded_gold',
    'jade_mist',
    'cyber_violet',
    'glacier_mint',
    'crimson_ember',
] as const;
export type TitlePalette = (typeof TITLE_PALETTES)[number];

/** Finish of a styled title. `shimmer` stands still under `prefers-reduced-motion`. */
export const TITLE_EFFECTS = ['none', 'metallic', 'soft_glow', 'shimmer'] as const;
export type TitleEffect = (typeof TITLE_EFFECTS)[number];

/** Which side of the words an uploaded mini icon sits on. */
export const TITLE_ICON_POSITIONS = ['left', 'right'] as const;
export type TitleIconPosition = (typeof TITLE_ICON_POSITIONS)[number];

/** How a custom or workshop title is dressed. The server leaves out whatever is at its default. */
export interface HonorTitleStyle {
    palette?: TitlePalette | null;
    effect?: TitleEffect | null;
    /** Authenticated asset URL, or a `data:`/`blob:` picture that is not saved yet. */
    iconUrl?: string | null;
    iconPosition?: TitleIconPosition | null;
}

export interface ResolvedTitleView {
    id: string;
    zh: string;
    en: string;
    palette?: TitlePalette;
    effect?: TitleEffect;
    iconUrl?: string | null;
    iconPosition?: TitleIconPosition;
}

export const SHOP_RARITY_TAGS = ['common', 'featured', 'limited', 'collab'] as const;
export type ShopRarityTag = (typeof SHOP_RARITY_TAGS)[number];

export const SHOP_ASSET_IMAGE_MIMES = ['image/png', 'image/webp', 'image/gif', 'image/jpeg'] as const;
export type ShopAssetImageMime = (typeof SHOP_ASSET_IMAGE_MIMES)[number];
export const SHOP_MAX_ASSET_BYTES = 4 * 1024 * 1024;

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
export type PointsShopItemKind = 'frame' | 'title' | 'banner' | 'bubble' | 'shell_skin';

export interface CommunityFeaturesConfig {
    leaderboardEnabled: boolean;
    excludeAdminsFromLeaderboard: boolean;
    honorsEnabled: boolean;
    pointsShopEnabled: boolean;
    holidayFramesEnabled: boolean;
    feedbackBoardEnabled: boolean;
    communityPlazaEnabled: boolean;
    marketplaceCommentsEnabled: boolean;
    memberWeeklyQuotaEnabled?: boolean;
}

export const DEFAULT_COMMUNITY_FEATURES_CONFIG: Readonly<CommunityFeaturesConfig> = {
    leaderboardEnabled: true,
    excludeAdminsFromLeaderboard: true,
    honorsEnabled: true,
    pointsShopEnabled: true,
    holidayFramesEnabled: true,
    feedbackBoardEnabled: true,
    communityPlazaEnabled: true,
    marketplaceCommentsEnabled: true,
    memberWeeklyQuotaEnabled: false,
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

export type WorkshopReviewStatus = 'pending' | 'published' | 'rejected';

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
    custom?: boolean;
    source?: 'builtin' | 'admin' | 'workshop';
    creatorAccountId?: string | null;
    creatorName?: string | null;
    creatorAvatarUrl?: string | null;
    creatorDepartment?: string | null;
    reviewStatus?: WorkshopReviewStatus;
    rejectionNote?: string | null;
    royaltyRate?: number;
    royaltyPerSale?: number;
    salesCount?: number;
    totalRoyaltyPaid?: number;
    badgeTextZh?: string | null;
    badgeTextEn?: string | null;
    rarityTag?: ShopRarityTag;
    assetUrl?: string | null;
    stickerAssetUrl?: string | null;
    frameScale?: number;
    frameOffsetY?: number;
    bubbleTint?: BubbleAccentTint | null;
    bubbleScrim?: number | null;
    /** Titles only; their mini icon is `stickerAssetUrl`. */
    titlePalette?: TitlePalette | null;
    titleEffect?: TitleEffect | null;
    titleIconPosition?: TitleIconPosition | null;
    /** Main shell skins only. */
    shellSkinConfig?: ShellSkinConfig | null;
    hidden?: boolean;
    sortOrder?: number;
    createdAt?: number;
    updatedAt?: number;
    createdBy?: string | null;
    /** Workshop items only: counts up from 1 and never goes back, a rollback included. */
    version?: number;
    /** Retained versions this viewer may see: all for the creator and admins, published ones for everyone else. */
    versionCount?: number;
    latestChangeNote?: string | null;
    /** Creator and admins only: a newer version of a live item is waiting for review or was rejected. */
    hasPendingRevision?: boolean;
    pendingRevision?: WorkshopPendingRevisionView | null;
}

/** A shop or workshop title's look, in the shape every title surface takes. */
export function shopTitleStyle(item: Pick<PointsShopItemDef, 'titlePalette' | 'titleEffect' | 'titleIconPosition' | 'stickerAssetUrl'>): HonorTitleStyle {
    return { palette: item.titlePalette, effect: item.titleEffect, iconUrl: item.stickerAssetUrl, iconPosition: item.titleIconPosition };
}

/** The artwork and wording of one workshop version. */
export interface WorkshopRevisionSnapshotView {
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    titleZh?: string;
    titleEn?: string;
    badgeTextZh: string | null;
    badgeTextEn: string | null;
    rarityTag: ShopRarityTag;
    assetUrl: string | null;
    stickerAssetUrl?: string | null;
    frameScale: number;
    frameOffsetY: number;
    bubbleTint?: BubbleAccentTint;
    bubbleScrim?: number;
    titlePalette?: TitlePalette;
    titleEffect?: TitleEffect;
    titleIconPosition?: TitleIconPosition;
    shellSkinConfig?: ShellSkinConfig;
}

export interface WorkshopPendingRevisionView extends WorkshopRevisionSnapshotView {
    targetVersion: number;
    submittedAt: number;
    updatedAt: number;
    changeNote: string | null;
    rolledBackFromVersion: number | null;
    reviewStatus: 'pending' | 'rejected';
    rejectionNote: string | null;
    reviewedBy: string | null;
    reviewedAt: number | null;
}

export interface WorkshopVersionView {
    version: number;
    createdAt: number;
    actorId: string;
    actorName?: string | null;
    changeNote: string | null;
    rolledBackFromVersion: number | null;
    published: boolean;
    snapshot: WorkshopRevisionSnapshotView;
}

export interface WorkshopItemVersionsResponse {
    itemId: string;
    currentVersion: number;
    versionCount: number;
    canEdit: boolean;
    canRollback: boolean;
    pendingRevision: WorkshopPendingRevisionView | null;
    /** Newest first. */
    versions: WorkshopVersionView[];
}

export interface RollbackWorkshopItemResponse {
    success: boolean;
    item: PointsShopItemDef;
    currentVersion: number;
    targetVersion?: number;
    rolledBackFromVersion: number;
    /** The old version was never approved, so it waits for review and the live one stays. */
    reviewRequired: boolean;
}

export interface WorkshopRulesSummary {
    royaltyRate: number;
    pricing: {
        frame: { cost: number; royaltyPerSale: number };
        banner: { cost: number; royaltyPerSale: number };
        title: { cost: number; royaltyPerSale: number };
        bubble: { cost: number; royaltyPerSale: number };
        /** Absent on a server that does not sell shell skins. */
        shell_skin?: { cost: number; royaltyPerSale: number };
    };
    limits: {
        maxItemsPerCreator: number;
        maxPendingPerCreator: number;
        maxVersionHistory?: number;
        titleMinLen: number;
        titleMaxLen: number;
        frameScaleRange: readonly [number, number];
        frameOffsetYRange: readonly [number, number];
        bubbleScrimRange: readonly [number, number];
        titlePalettes?: readonly TitlePalette[];
        titleEffects?: readonly TitleEffect[];
        titleIconPositions?: readonly TitleIconPosition[];
    };
    moderation: 'admin_review';
    royaltyTarget: 'spendable_only_not_leaderboard';
}

export interface MyPointsShopItem extends PointsShopItemDef {
    owned: boolean;
    redeemedAt: number | null;
}

export interface MyHonorBannerItem {
    id: PublicBannerId;
    shopItemId: string;
    nameZh: string;
    nameEn: string;
    cost: number;
    custom?: boolean;
    assetUrl?: string | null;
    unlocked: boolean;
}

export interface MyHonorBubbleItem {
    id: PublicBubbleId;
    shopItemId: string;
    nameZh: string;
    nameEn: string;
    cost: number;
    custom?: boolean;
    assetUrl?: string | null;
    stickerAssetUrl?: string | null;
    bubbleTint?: BubbleAccentTint | null;
    bubbleScrim?: number | null;
    unlocked: boolean;
}

export interface MemberPointsWallet {
    earnedPoints: number;
    royaltyPoints?: number;
    /** Granted by admins. Absent when zero, like the two transfer totals. */
    bonusPoints?: number;
    /** Received from teammates, after the fee. */
    transferInPoints?: number;
    /** Sent to teammates, fee included. */
    transferOutPoints?: number;
    spentPoints: number;
    availablePoints: number;
}

export interface PointsTransferRules {
    minAmount: number;
    maxAmount: number;
    taxRate: number;
}

/** The server's own limits, for a preview before it has answered. */
export const DEFAULT_POINTS_TRANSFER_RULES: PointsTransferRules = { minAmount: 20, maxAmount: 50_000, taxRate: 0.05 };
export const ADMIN_POINTS_GRANT_MAX_AMOUNT = 100_000;

/** The transfer fee, rounded up and at least 1 point, exactly as the server takes it. */
export function computePointsTransferTax(amount: number, rate = DEFAULT_POINTS_TRANSFER_RULES.taxRate): number {
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(rate) || rate <= 0) return 0;
    return Math.max(1, Math.ceil(Math.floor(amount) * rate));
}

export type HonorPointsLedgerKind =
    | 'transfer'
    | 'admin_grant'
    | 'shop_redeem'
    | 'personal_custom'
    | 'workshop_royalty'
    | 'shop_refund'
    | 'royalty_clawback';

export interface HonorPointsLedgerEntry {
    id: string;
    at: number;
    kind: HonorPointsLedgerKind;
    direction?: 'in' | 'out';
    amount?: number;
    actorId: string;
    fromAccountId?: string | null;
    toAccountId?: string | null;
    grossAmount: number;
    taxAmount: number;
    netAmount: number;
    itemId?: string | null;
    itemNameZh?: string | null;
    itemNameEn?: string | null;
    customSlot?: 'title' | 'banner' | 'bubble' | null;
    note?: string | null;
    actorName?: string | null;
    fromName?: string | null;
    toName?: string | null;
}

export interface HonorPointsLedgerResponse {
    wallet: MemberPointsWallet;
    transferRules: PointsTransferRules;
    /** Newest first. */
    entries: HonorPointsLedgerEntry[];
}

export interface TransferHonorPointsResponse {
    success: boolean;
    entry: HonorPointsLedgerEntry;
    wallet: MemberPointsWallet;
    recipientName: string;
    transferRules: PointsTransferRules;
}

export interface AdminGrantHonorPointsResponse {
    success: boolean;
    grantedCount: number;
    amount: number;
    totalGranted: number;
    targetAccountIds: string[];
    entry: HonorPointsLedgerEntry;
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
    equippedTitle: ResolvedTitleView | null;
    equippedBannerId: PublicBannerId | null;
    equippedBannerAssetUrl?: string | null;
    equippedBubbleId?: PublicBubbleId | null;
    equippedBubbleAssetUrl?: string | null;
    equippedBubbleStickerUrl?: string | null;
    equippedBubbleTint?: BubbleAccentTint | null;
    equippedBubbleScrim?: number | null;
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
    title: ResolvedTitleView | null;
    bannerId: PublicBannerId | null;
    bannerAssetUrl?: string | null;
    bubbleId?: PublicBubbleId | null;
    bubbleAssetUrl?: string | null;
    bubbleStickerUrl?: string | null;
    bubbleTint?: BubbleAccentTint | null;
    bubbleScrim?: number | null;
}

export interface MyHonorCustomBubbleSlot {
    assetUrl: string | null;
    stickerAssetUrl: string | null;
    tint: BubbleAccentTint;
    scrim: number;
    updatedAt: number;
}

export interface MyHonorCustomTitleSlot {
    text: string;
    palette?: TitlePalette;
    effect?: TitleEffect;
    iconPosition?: TitleIconPosition;
    iconUrl?: string | null;
    updatedAt: number;
}

export interface MyHonorCustomSlots {
    titleCost: number;
    bannerCost: number;
    bubbleCost?: number;
    titleMinLen: number;
    titleMaxLen: number;
    customTitle: MyHonorCustomTitleSlot | null;
    customBanner: { assetUrl: string; updatedAt: number } | null;
    customBubble?: MyHonorCustomBubbleSlot | null;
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

/** One title a member can wear, with the hint on how to earn it. */
export interface HonorTitleDef extends ResolvedTitleView {
    source: 'tier' | 'achievement' | 'special' | 'shop' | 'custom';
    unlockHintZh: string;
    unlockHintEn: string;
}

export interface MyHonorTitleItem extends HonorTitleDef {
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
    /** The shop item whose skin the main chat shell wears; both are absent on a server without skins. */
    equippedShellSkinId?: string | null;
    equippedShellSkin?: ShellSkinConfig | { config: ShellSkinConfig } | { shellSkinConfig: ShellSkinConfig } | null;
    customSlots?: MyHonorCustomSlots;
    achievements: MyHonorAchievementItem[];
    specialMedals: MyHonorSpecialMedalItem[];
    honorFrames: MyHonorFrameItem[];
    shopItems: MyPointsShopItem[];
    myWorkshopItems?: PointsShopItemDef[];
    workshopRules?: WorkshopRulesSummary;
    /** Absent on a server that cannot transfer points. */
    transferRules?: PointsTransferRules;
    banners: MyHonorBannerItem[];
    bubbles?: MyHonorBubbleItem[];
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
    bubbleId?: string | null;
    /** Null goes back to the stock shell. */
    shellSkinId?: string | null;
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

export interface AdminShopItemView extends PointsShopItemDef {
    ownerCount: number;
}

export interface AdminShopResponse {
    communityConfig: CommunityFeaturesConfig;
    hiddenBuiltinIds: string[];
    pendingWorkshopCount?: number;
    items: AdminShopItemView[];
}

export interface MyWorkshopResponse {
    accountId: string;
    communityConfig: CommunityFeaturesConfig;
    wallet: MemberPointsWallet;
    stats: {
        totalItems: number;
        pendingCount: number;
        publishedCount: number;
        rejectedCount: number;
        totalSales: number;
        totalRoyaltyFromItems: number;
    };
    rules: WorkshopRulesSummary;
    items: PointsShopItemDef[];
}

export interface AdminWorkshopResponse {
    communityConfig: CommunityFeaturesConfig;
    pendingCount: number;
    rules: WorkshopRulesSummary;
    items: PointsShopItemDef[];
}

export interface ShopAssetUploadInput {
    mimeType: ShopAssetImageMime;
    base64: string;
}

export interface CreateCustomShopItemInput {
    slug: string;
    kind: PointsShopItemKind;
    cost: number;
    nameZh: string;
    nameEn?: string;
    descriptionZh?: string;
    descriptionEn?: string;
    titleZh?: string | null;
    titleEn?: string | null;
    badgeTextZh?: string | null;
    badgeTextEn?: string | null;
    rarityTag?: ShopRarityTag;
    frameScale?: number;
    frameOffsetY?: number;
    bubbleTint?: BubbleAccentTint;
    bubbleScrim?: number;
    titlePalette?: TitlePalette;
    titleEffect?: TitleEffect;
    titleIconPosition?: TitleIconPosition;
    shellSkinConfig?: ShellSkinConfig;
    hidden?: boolean;
    sortOrder?: number;
    image?: ShopAssetUploadInput | null;
    stickerImage?: ShopAssetUploadInput | null;
}

export interface UpdateCustomShopItemInput {
    cost?: number;
    nameZh?: string;
    nameEn?: string;
    descriptionZh?: string;
    descriptionEn?: string;
    titleZh?: string | null;
    titleEn?: string | null;
    badgeTextZh?: string | null;
    badgeTextEn?: string | null;
    rarityTag?: ShopRarityTag;
    frameScale?: number;
    frameOffsetY?: number;
    bubbleTint?: BubbleAccentTint;
    bubbleScrim?: number;
    titlePalette?: TitlePalette;
    titleEffect?: TitleEffect;
    titleIconPosition?: TitleIconPosition;
    shellSkinConfig?: ShellSkinConfig;
    hidden?: boolean;
    sortOrder?: number;
    image?: ShopAssetUploadInput | null;
    stickerImage?: ShopAssetUploadInput | null;
    clearImage?: boolean;
    clearSticker?: boolean;
}

export interface RedeemCustomTitleInput {
    text: string;
    palette?: TitlePalette;
    effect?: TitleEffect;
    iconPosition?: TitleIconPosition;
    stickerImage?: ShopAssetUploadInput | null;
    /** Carries the saved mini icon over; without it and without a new one the icon is dropped. */
    keepExistingSticker?: boolean;
    autoEquip?: boolean;
}

export interface RedeemCustomBubbleInput {
    image?: ShopAssetUploadInput | null;
    stickerImage?: ShopAssetUploadInput | null;
    keepExistingBackground?: boolean;
    keepExistingSticker?: boolean;
    tint?: BubbleAccentTint;
    scrim?: number;
    autoEquip?: boolean;
}

const HONOR_FRAME_SET = new Set<string>(HONOR_FRAME_IDS);
const ILLUSTRATED_SHOP_FRAME_SET = new Set<string>(ILLUSTRATED_SHOP_FRAME_IDS);
const SHOP_FRAME_SET = new Set<string>(SHOP_FRAME_IDS);
const SHOP_BANNER_SET = new Set<string>(SHOP_BANNER_IDS);
const ILLUSTRATED_SHOP_BUBBLE_SET = new Set<string>(ILLUSTRATED_SHOP_BUBBLE_IDS);
const VECTOR_SHOP_BUBBLE_SET = new Set<string>(VECTOR_SHOP_BUBBLE_IDS);
const SHOP_BUBBLE_SET = new Set<string>(SHOP_BUBBLE_IDS);
const CUSTOM_SHOP_FRAME_RE = /^shop:custom_frame_[a-z0-9][a-z0-9_-]{1,39}$/;
const CUSTOM_SHOP_BANNER_RE = /^banner:custom_[a-z0-9][a-z0-9_-]{1,39}$/;
const CUSTOM_SHOP_BUBBLE_RE = /^bubble:custom_[a-z0-9][a-z0-9_-]{1,39}$/;
const HONOR_ASSET_URL_RE = /^\/v1\/lmc\/honors\/assets\/[a-f0-9]{24,64}\.(?:png|webp|gif|jpg)$/;

export function isHonorFrameId(value: string | null | undefined): value is HonorFrameId {
    return typeof value === 'string' && HONOR_FRAME_SET.has(value);
}

export function isIllustratedShopFrameId(value: string | null | undefined): value is IllustratedShopFrameId {
    return typeof value === 'string' && ILLUSTRATED_SHOP_FRAME_SET.has(value);
}

export function isShopFrameId(value: string | null | undefined): value is ShopFrameId {
    return typeof value === 'string' && SHOP_FRAME_SET.has(value);
}

export function isCustomShopFrameId(value: string | null | undefined): value is CustomShopFrameId {
    return typeof value === 'string' && CUSTOM_SHOP_FRAME_RE.test(value);
}

export function isCustomAvatarFrameId(value: string | null | undefined): value is CustomAvatarFrameId {
    return isHonorFrameId(value) || isShopFrameId(value) || isCustomShopFrameId(value);
}

export function isShopBannerId(value: string | null | undefined): value is ShopBannerId {
    return typeof value === 'string' && SHOP_BANNER_SET.has(value);
}

export function isCustomShopBannerId(value: string | null | undefined): value is CustomShopBannerId {
    return typeof value === 'string' && CUSTOM_SHOP_BANNER_RE.test(value);
}

export function isMemberCustomBannerId(value: string | null | undefined): value is MemberCustomBannerId {
    return value === CUSTOM_MEMBER_BANNER_ID;
}

export function isPublicBannerId(value: string | null | undefined): value is PublicBannerId {
    return isShopBannerId(value) || isCustomShopBannerId(value) || isMemberCustomBannerId(value);
}

export function isIllustratedShopBubbleId(value: string | null | undefined): value is IllustratedShopBubbleId {
    return typeof value === 'string' && ILLUSTRATED_SHOP_BUBBLE_SET.has(value);
}

export function isVectorShopBubbleId(value: string | null | undefined): value is VectorShopBubbleId {
    return typeof value === 'string' && VECTOR_SHOP_BUBBLE_SET.has(value);
}

export function isShopBubbleId(value: string | null | undefined): value is ShopBubbleId {
    return typeof value === 'string' && SHOP_BUBBLE_SET.has(value);
}

export function isCustomShopBubbleId(value: string | null | undefined): value is CustomShopBubbleId {
    return typeof value === 'string' && CUSTOM_SHOP_BUBBLE_RE.test(value);
}

export function isMemberCustomBubbleId(value: string | null | undefined): value is MemberCustomBubbleId {
    return value === CUSTOM_MEMBER_BUBBLE_ID;
}

export function isPublicBubbleId(value: string | null | undefined): value is PublicBubbleId {
    return isShopBubbleId(value) || isCustomShopBubbleId(value) || isMemberCustomBubbleId(value);
}

export function isHonorAssetUrl(value: string | null | undefined): value is string {
    return typeof value === 'string' && HONOR_ASSET_URL_RE.test(value);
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

export async function redeemCustomTitle(
    input: RedeemCustomTitleInput,
): Promise<{
    success: boolean;
    customTitle: MyHonorCustomTitleSlot;
    replaced: boolean;
    cost: number;
    wallet: MemberPointsWallet;
    cosmetics: ResolvedMemberCosmetics;
}> {
    return accountRequest<{
        success: boolean;
        customTitle: MyHonorCustomTitleSlot;
        replaced: boolean;
        cost: number;
        wallet: MemberPointsWallet;
        cosmetics: ResolvedMemberCosmetics;
    }>(
        '/v1/lmc/honors/me/shop/custom-title',
        {
            method: 'POST',
            body: JSON.stringify({
                text: input.text,
                ...(input.palette !== undefined ? { palette: input.palette } : {}),
                ...(input.effect !== undefined ? { effect: input.effect } : {}),
                ...(input.iconPosition !== undefined ? { iconPosition: input.iconPosition } : {}),
                ...(input.stickerImage !== undefined ? { stickerImage: input.stickerImage } : {}),
                ...(input.keepExistingSticker !== undefined ? { keepExistingSticker: input.keepExistingSticker } : {}),
                autoEquip: input.autoEquip ?? true,
            }),
            signal: AbortSignal.timeout(30_000),
        },
    );
}

export async function redeemCustomBanner(
    image: ShopAssetUploadInput,
    autoEquip = true,
): Promise<{
    success: boolean;
    customBanner: { assetUrl: string; updatedAt: number };
    replaced: boolean;
    cost: number;
    wallet: MemberPointsWallet;
    cosmetics: ResolvedMemberCosmetics;
}> {
    return accountRequest<{
        success: boolean;
        customBanner: { assetUrl: string; updatedAt: number };
        replaced: boolean;
        cost: number;
        wallet: MemberPointsWallet;
        cosmetics: ResolvedMemberCosmetics;
    }>(
        '/v1/lmc/honors/me/shop/custom-banner',
        {
            method: 'POST',
            body: JSON.stringify({ image, autoEquip }),
            signal: AbortSignal.timeout(30_000),
        },
    );
}

export async function redeemCustomBubble(
    input: RedeemCustomBubbleInput,
): Promise<{
    success: boolean;
    customBubble: MyHonorCustomBubbleSlot;
    replaced: boolean;
    cost: number;
    wallet: MemberPointsWallet;
    cosmetics: ResolvedMemberCosmetics;
}> {
    return accountRequest<{
        success: boolean;
        customBubble: MyHonorCustomBubbleSlot;
        replaced: boolean;
        cost: number;
        wallet: MemberPointsWallet;
        cosmetics: ResolvedMemberCosmetics;
    }>(
        '/v1/lmc/honors/me/shop/custom-bubble',
        {
            method: 'POST',
            body: JSON.stringify({
                ...(input.image !== undefined ? { image: input.image } : {}),
                ...(input.stickerImage !== undefined ? { stickerImage: input.stickerImage } : {}),
                ...(input.keepExistingBackground !== undefined ? { keepExistingBackground: input.keepExistingBackground } : {}),
                ...(input.keepExistingSticker !== undefined ? { keepExistingSticker: input.keepExistingSticker } : {}),
                ...(input.tint !== undefined ? { tint: input.tint } : {}),
                ...(input.scrim !== undefined ? { scrim: input.scrim } : {}),
                autoEquip: input.autoEquip ?? true,
            }),
            signal: AbortSignal.timeout(30_000),
        },
    );
}

export async function adminClearMemberCustomCosmetics(
    accountId: string,
    opts?: { clearTitle?: boolean; clearBanner?: boolean; clearBubble?: boolean },
): Promise<{ success: boolean; clearedTitle: boolean; clearedBanner: boolean; clearedBubble?: boolean }> {
    const body = opts
        ? {
            ...(opts.clearTitle !== undefined ? { clearTitle: opts.clearTitle } : {}),
            ...(opts.clearBanner !== undefined ? { clearBanner: opts.clearBanner } : {}),
            ...(opts.clearBubble !== undefined ? { clearBubble: opts.clearBubble } : {}),
        }
        : { clearTitle: true, clearBanner: true, clearBubble: true };
    return accountRequest<{ success: boolean; clearedTitle: boolean; clearedBanner: boolean; clearedBubble?: boolean }>(
        `/v1/lmc/honors/admin/members/${encodeURIComponent(accountId)}/custom-cosmetics`,
        {
            method: 'DELETE',
            body: JSON.stringify(body),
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

export async function adminListShopItems(signal?: AbortSignal): Promise<AdminShopResponse> {
    return accountRequest<AdminShopResponse>(
        '/v1/lmc/honors/admin/shop',
        { signal: signal ?? AbortSignal.timeout(15_000) },
    );
}

export async function adminCreateCustomShopItem(
    input: CreateCustomShopItemInput,
): Promise<{ success: boolean; item: PointsShopItemDef }> {
    return accountRequest<{ success: boolean; item: PointsShopItemDef }>(
        '/v1/lmc/honors/admin/shop/items',
        {
            method: 'POST',
            body: JSON.stringify(input),
            signal: AbortSignal.timeout(30_000),
        },
    );
}

export async function adminUpdateCustomShopItem(
    itemId: string,
    input: UpdateCustomShopItemInput,
): Promise<{ success: boolean; item: PointsShopItemDef }> {
    return accountRequest<{ success: boolean; item: PointsShopItemDef }>(
        `/v1/lmc/honors/admin/shop/items/${encodeURIComponent(itemId)}`,
        {
            method: 'PATCH',
            body: JSON.stringify(input),
            signal: AbortSignal.timeout(30_000),
        },
    );
}

export async function adminDeleteCustomShopItem(
    itemId: string,
): Promise<{ success: boolean; refundedOwners: number; clawedBackRoyalty?: number }> {
    return accountRequest<{ success: boolean; refundedOwners: number; clawedBackRoyalty?: number }>(
        `/v1/lmc/honors/admin/shop/items/${encodeURIComponent(itemId)}`,
        {
            method: 'DELETE',
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export interface SubmitWorkshopItemInput {
    kind: PointsShopItemKind;
    nameZh: string;
    nameEn?: string;
    descriptionZh?: string;
    descriptionEn?: string;
    changeNote?: string;
    shellSkinConfig?: ShellSkinConfig;
    /** For a shell skin: the picture behind the chat. */
    image?: ShopAssetUploadInput | null;
    /** For a shell skin: the sticker in the corner. */
    stickerImage?: ShopAssetUploadInput | null;
}

/** Sends a member's own item to the workshop, where it waits for an administrator. */
export async function submitWorkshopItem(input: SubmitWorkshopItemInput): Promise<{ success: boolean; item: PointsShopItemDef }> {
    return accountRequest<{ success: boolean; item: PointsShopItemDef }>('/v1/lmc/honors/workshop/items', {
        method: 'POST',
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(30_000),
    });
}

export async function fetchMyWorkshop(): Promise<MyWorkshopResponse> {
    return accountRequest<MyWorkshopResponse>('/v1/lmc/honors/workshop/mine', {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
    });
}

export async function withdrawMyWorkshopItem(
    itemId: string,
): Promise<{ success: boolean; action: 'deleted' | 'unlisted'; itemId: string }> {
    return accountRequest<{ success: boolean; action: 'deleted' | 'unlisted'; itemId: string }>(
        `/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}`,
        {
            method: 'DELETE',
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export async function fetchAdminWorkshop(params?: {
    status?: WorkshopReviewStatus;
    kind?: PointsShopItemKind;
}): Promise<AdminWorkshopResponse> {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.kind) qs.set('kind', params.kind);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return accountRequest<AdminWorkshopResponse>(`/v1/lmc/honors/admin/workshop${suffix}`, {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
    });
}

/** Every retained version the viewer may see, newest first. */
export async function fetchWorkshopItemVersions(itemId: string): Promise<WorkshopItemVersionsResponse> {
    return accountRequest<WorkshopItemVersionsResponse>(`/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/versions`, {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
    });
}

/** Publishes an old version again under the next version number. */
export async function rollbackWorkshopItem(
    itemId: string,
    input: { targetVersion: number; changeNote?: string | null },
): Promise<RollbackWorkshopItemResponse> {
    return accountRequest<RollbackWorkshopItemResponse>(`/v1/lmc/honors/workshop/items/${encodeURIComponent(itemId)}/rollback`, {
        method: 'POST',
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15_000),
    });
}

export async function transferHonorPoints(
    input: { recipientAccountId: string; amount: number; note?: string | null },
): Promise<TransferHonorPointsResponse> {
    return accountRequest<TransferHonorPointsResponse>('/v1/lmc/honors/points/transfer', {
        method: 'POST',
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(20_000),
    });
}

export async function fetchHonorPointsLedger(limit?: number): Promise<HonorPointsLedgerResponse> {
    const query = typeof limit === 'number' && Number.isFinite(limit) && limit >= 1
        ? `?limit=${Math.min(100, Math.floor(limit))}`
        : '';
    return accountRequest<HonorPointsLedgerResponse>(`/v1/lmc/honors/points/ledger${query}`, {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
    });
}

export async function adminGrantHonorPoints(
    input: { grantAllActive?: boolean; accountIds?: string[]; amount: number; note?: string | null },
): Promise<AdminGrantHonorPointsResponse> {
    return accountRequest<AdminGrantHonorPointsResponse>('/v1/lmc/honors/admin/points/grant', {
        method: 'POST',
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(30_000),
    });
}

/** `expectedUpdatedAt` names the exact submission that was looked at; a newer one makes the server refuse. */
export async function adminReviewWorkshopItem(
    itemId: string,
    input: { decision: 'approve' | 'reject'; note?: string | null; expectedUpdatedAt?: number },
): Promise<{ success: boolean; item: PointsShopItemDef }> {
    return accountRequest<{ success: boolean; item: PointsShopItemDef }>(
        `/v1/lmc/honors/admin/workshop/${encodeURIComponent(itemId)}/review`,
        {
            method: 'POST',
            body: JSON.stringify(input),
            signal: AbortSignal.timeout(15_000),
        },
    );
}

export async function adminSetBuiltinShopItemHidden(
    itemId: string,
    hidden: boolean,
): Promise<{ success: boolean; itemId: string; hidden: boolean }> {
    return accountRequest<{ success: boolean; itemId: string; hidden: boolean }>(
        `/v1/lmc/honors/admin/shop/builtin/${encodeURIComponent(itemId)}`,
        {
            method: 'PUT',
            body: JSON.stringify({ hidden }),
            signal: AbortSignal.timeout(15_000),
        },
    );
}

let assetCacheScope: string | null = null;
const honorAssetBlobCache = new Map<string, string>();
const honorAssetInflight = new Map<string, Promise<string | null>>();

function currentAssetScope(): string | null {
    try {
        return typeof apiAccounts.getAccountRequestScopeKey === 'function'
            ? (apiAccounts.getAccountRequestScopeKey() || null)
            : null;
    } catch {
        return null;
    }
}

export function clearHonorAssetBlobCache(): void {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        for (const blobUrl of honorAssetBlobCache.values()) {
            if (blobUrl.startsWith('blob:')) {
                try { URL.revokeObjectURL(blobUrl); } catch {}
            }
        }
    }
    honorAssetBlobCache.clear();
    honorAssetInflight.clear();
    assetCacheScope = currentAssetScope();
}

function syncAssetCacheScope(): string | null {
    const scope = currentAssetScope();
    if (scope !== assetCacheScope) {
        clearHonorAssetBlobCache();
        assetCacheScope = scope;
    }
    return scope;
}

export function peekHonorAssetBlobUrl(relativeUrl: string | null | undefined): string | null {
    if (!relativeUrl || !isHonorAssetUrl(relativeUrl)) return null;
    syncAssetCacheScope();
    return honorAssetBlobCache.get(relativeUrl) ?? null;
}

/**
 * Fetches and caches an authenticated custom shop asset (PNG/WebP/GIF/JPEG) once per account scope
 * so dozens of avatars wearing the same custom frame trigger only a single network request.
 */
export async function resolveHonorAssetBlobUrl(relativeUrl: string | null | undefined): Promise<string | null> {
    if (!relativeUrl || !isHonorAssetUrl(relativeUrl)) return null;
    const scope = syncAssetCacheScope();
    if (!scope) return null;
    const cached = honorAssetBlobCache.get(relativeUrl);
    if (cached) return cached;
    const existing = honorAssetInflight.get(relativeUrl);
    if (existing) return existing;

    let job: Promise<string | null> | null = null;
    job = (async () => {
        try {
            const [{ getServerUrl }, { sync }] = await Promise.all([
                import('./serverConfig'),
                import('./sync'),
            ]);
            const credentials = sync.getCredentials();
            if (!credentials) return null;
            const response = await fetch(`${getServerUrl()}${relativeUrl}`, {
                headers: { Authorization: `Bearer ${credentials.token}` },
                signal: AbortSignal.timeout(20_000),
            });
            if (!response.ok) return null;
            const blob = await response.blob();
            if (currentAssetScope() !== scope) return null;
            if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                const objUrl = URL.createObjectURL(blob);
                honorAssetBlobCache.set(relativeUrl, objUrl);
                return objUrl;
            }
            return null;
        } catch {
            return null;
        } finally {
            if (honorAssetInflight.get(relativeUrl) === job) {
                honorAssetInflight.delete(relativeUrl);
            }
        }
    })();
    honorAssetInflight.set(relativeUrl, job);
    return job;
}

export function isHonorsEndpointUnsupportedError(error: unknown): boolean {
    const status = typeof (error as { status?: unknown })?.status === 'number'
        ? (error as { status: number }).status
        : typeof (error as { statusCode?: unknown })?.statusCode === 'number'
            ? (error as { statusCode: number }).statusCode
            : null;
    return status === 404 || status === 405;
}
