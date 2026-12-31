import { shellSkinSchema } from './shellSkin';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isPendingApprovalBlocked, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE } from '../access/pendingApproval';
import { AccessError, type AccountRole } from '../access/policy';
import { parseRuntimeScope } from '../access/runtimeScope';
import { resolveCheerWeekKey, summarizeCheers } from '../leaderboard/cheerStore';
import { resolveLeaderboardWindow, type LeaderboardMember } from '../leaderboard/board';
import { invalidateLeaderboardBoardCache } from '../leaderboard/routes';
import {
    MAX_SHOP_ASSET_BASE64_LEN,
    SAFE_SHOP_ASSET_NAME_RE,
    SHOP_ASSET_MIMES,
    shopAssetUrl,
} from './assets';
import {
    ADMIN_POINTS_GRANT_MAX_AMOUNT,
    BUBBLE_ACCENT_TINTS,
    CUSTOM_MEMBER_BANNER_COST,
    CUSTOM_MEMBER_BANNER_ID,
    CUSTOM_MEMBER_BUBBLE_COST,
    CUSTOM_MEMBER_BUBBLE_ID,
    CUSTOM_MEMBER_TITLE_COST,
    CUSTOM_MEMBER_TITLE_ID,
    CUSTOM_MEMBER_TITLE_MAX_LEN,
    CUSTOM_MEMBER_TITLE_MIN_LEN,
    HONOR_FRAME_IDS,
    HONOR_FRAMES,
    MAX_BUBBLE_SCRIM,
    MAX_CUSTOM_FRAME_OFFSET_Y,
    MAX_CUSTOM_FRAME_SCALE,
    MAX_SHOP_ITEM_COST,
    MAX_SHOWCASE_BADGES,
    MIN_BUBBLE_SCRIM,
    MIN_CUSTOM_FRAME_OFFSET_Y,
    MIN_CUSTOM_FRAME_SCALE,
    PERMANENT_ACHIEVEMENTS,
    POINTS_TRANSFER_MAX_AMOUNT,
    POINTS_TRANSFER_MIN_AMOUNT,
    POINTS_TRANSFER_TAX_RATE,
    SAFE_MEDAL_SLUG_RE,
    SEASONAL_FRAME_SKINS,
    SHOP_RARITY_TAGS,
    SPECIAL_MEDAL_CATEGORIES,
    SPECIAL_MEDAL_ICONS,
    SPECIAL_MEDAL_STYLES,
    STANDARD_SHOP_BUBBLE_COST,
    STANDARD_SHOP_ITEM_COST,
    TITLE_EFFECTS,
    TITLE_ICON_POSITIONS,
    TITLE_PALETTES,
    WORKSHOP_MAX_ITEMS_PER_CREATOR,
    WORKSHOP_MAX_PENDING_PER_CREATOR,
    WORKSHOP_MAX_VERSION_HISTORY,
    WORKSHOP_ROYALTY_RATE,
    WORKSHOP_TITLE_MAX_LEN,
    WORKSHOP_TITLE_MIN_LEN,
    computeWorkshopRoyalty,
    normalizeTitleEffect,
    normalizeTitleIconPosition,
    normalizeTitlePalette,
    type BubbleAccentTint,
    type CommunityFeaturesConfig,
    type HonorFrameId,
    type PointsShopItemDef,
    type PublicBannerId,
    type PublicBubbleId,
    type ResolvedTitleView,
    type SpecialMedalDef,
} from './catalog';
import {
    buildShopItemMap,
    buildSpecialMedalMap,
    computeGlobalRarity,
    computeMemberWallet,
    computeUnlockedBadgeIds,
    computeUnlockedBannerIds,
    computeUnlockedBubbleIds,
    computeUnlockedCustomFrameIds,
    computeUnlockedTitleIds,
    honorStore,
    listAllShopItems,
    listAllSpecialMedals,
    listAllTitles,
    listWorkshopItems,
    resolveMemberCosmetics,
    type BadgeRaritySummary,
    type MemberPointsWallet,
} from './store';

export interface HonorRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: unknown } | null>;
    loadAccountRole: (userId: string) => Promise<{ id: string; role: AccountRole; enabled: boolean } | null>;
    listMembers: () => Promise<LeaderboardMember[]>;
    ensureSynced?: () => Promise<void>;
    onMedalGranted?: (input: {
        actorAccountId: string;
        recipientAccountIds: string[];
        medalName: string;
        note?: string | null;
        hasFrame: boolean;
    }) => Promise<void> | void;
    onWorkshopSubmitted?: (input: {
        creatorAccountId: string;
        creatorName: string;
        creatorDepartment?: string | null;
        itemName: string;
        kind: string;
    }) => Promise<void> | void;
    onWorkshopReviewed?: (input: {
        actorAccountId: string;
        creatorAccountId: string;
        itemName: string;
        decision: 'approve' | 'reject';
        note?: string | null;
    }) => Promise<void> | void;
    onWorkshopRoyaltyEarned?: (input: {
        buyerAccountId: string;
        buyerName: string;
        creatorAccountId: string;
        itemName: string;
        royaltyPoints: number;
        salesCount: number;
    }) => Promise<void> | void;
    now?: () => number;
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
    equippedBannerAssetUrl: string | null;
    equippedBubbleId: PublicBubbleId | null;
    equippedBubbleAssetUrl: string | null;
    equippedBubbleStickerUrl: string | null;
    equippedBubbleTint: BubbleAccentTint | null;
    equippedBubbleScrim: number | null;
    totalUnlockedCount: number;
    cheerCount: number;
    cheeredByMe: boolean;
}

export interface HonorDirectoryResponse {
    generatedAt: number;
    totalMembers: number;
    communityConfig: CommunityFeaturesConfig;
    achievements: typeof PERMANENT_ACHIEVEMENTS;
    specialMedals: SpecialMedalDef[];
    honorFrames: typeof HONOR_FRAMES;
    shopItems: ReadonlyArray<PointsShopItemDef>;
    seasonalFrameSkins: typeof SEASONAL_FRAME_SKINS;
    rarity: Record<string, BadgeRaritySummary>;
    members: Record<string, PublicMemberHonorView>;
    viewer: {
        accountId: string;
        canManage: boolean;
    };
}

const COSMETICS_RATE_WINDOW_MS = 60_000;
const COSMETICS_RATE_LIMIT = 120;
const cosmeticsRateBuckets = new Map<string, number[]>();

export function resetHonorRateLimitsForTests(): void {
    cosmeticsRateBuckets.clear();
}

function assertCosmeticsRateLimit(actorId: string, nowMs: number): void {
    const cutoff = nowMs - COSMETICS_RATE_WINDOW_MS;
    const recent = (cosmeticsRateBuckets.get(actorId) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= COSMETICS_RATE_LIMIT) {
        cosmeticsRateBuckets.set(actorId, recent);
        throw new AccessError(429, 'rate_limited', '装扮保存过于频繁，请稍后再试');
    }
    recent.push(nowMs);
    cosmeticsRateBuckets.set(actorId, recent);
}

const updateCosmeticsSchema = z.object({
    frameId: z.string().trim().min(1).max(64).optional(),
    featuredBadgeId: z.union([z.string().trim().min(1).max(64), z.null()]).optional(),
    showcaseBadgeIds: z.array(z.string().trim().min(1).max(64)).max(MAX_SHOWCASE_BADGES).optional(),
    titleId: z.union([z.string().trim().min(1).max(64), z.null()]).optional(),
    bannerId: z.union([z.string().trim().min(1).max(64), z.null()]).optional(),
    shellSkinId: z.string().min(1).max(64).nullable().optional(),
    bubbleId: z.union([z.string().trim().min(1).max(64), z.null()]).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
    message: 'At least one cosmetic field must be provided',
});

const redeemShopSchema = z.object({
    itemId: z.string().trim().min(1).max(80),
    autoEquip: z.boolean().optional().default(true),
}).strict();

const shopAssetInputSchema = z.object({
    mimeType: z.enum(SHOP_ASSET_MIMES),
    base64: z.string().min(8).max(MAX_SHOP_ASSET_BASE64_LEN),
}).strict();

const redeemCustomTitleSchema = z.object({
    text: z.string().trim().min(CUSTOM_MEMBER_TITLE_MIN_LEN).max(CUSTOM_MEMBER_TITLE_MAX_LEN),
    palette: z.enum(TITLE_PALETTES).optional(),
    effect: z.enum(TITLE_EFFECTS).optional(),
    iconPosition: z.enum(TITLE_ICON_POSITIONS).optional(),
    stickerImage: shopAssetInputSchema.nullable().optional(),
    keepExistingSticker: z.boolean().optional(),
    autoEquip: z.boolean().optional().default(true),
}).strict();

const adminClearCustomCosmeticsSchema = z.object({
    clearTitle: z.boolean().optional(),
    clearBanner: z.boolean().optional(),
    clearBubble: z.boolean().optional(),
}).strict();

const updateCommunityConfigSchema = z.object({
    leaderboardEnabled: z.boolean().optional(),
    excludeAdminsFromLeaderboard: z.boolean().optional(),
    honorsEnabled: z.boolean().optional(),
    pointsShopEnabled: z.boolean().optional(),
    holidayFramesEnabled: z.boolean().optional(),
    feedbackBoardEnabled: z.boolean().optional(),
    communityPlazaEnabled: z.boolean().optional(),
    marketplaceCommentsEnabled: z.boolean().optional(),
    memberWeeklyQuotaEnabled: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
    message: 'At least one community feature flag must be provided',
});

const createMedalSchema = z.object({
    slug: z.string().trim().toLowerCase().regex(SAFE_MEDAL_SLUG_RE),
    category: z.enum(SPECIAL_MEDAL_CATEGORIES).default('special'),
    icon: z.enum(SPECIAL_MEDAL_ICONS).default('sparkles'),
    style: z.enum(SPECIAL_MEDAL_STYLES).default('champagne_gold'),
    nameZh: z.string().trim().min(1).max(32),
    nameEn: z.string().trim().max(48).optional().default(''),
    descriptionZh: z.string().trim().max(160).optional().default(''),
    descriptionEn: z.string().trim().max(200).optional().default(''),
    grantsFrameId: z.union([z.enum(HONOR_FRAME_IDS), z.null()]).optional().default(null),
    titleZh: z.union([z.string().trim().max(20), z.null()]).optional().default(null),
    titleEn: z.union([z.string().trim().max(32), z.null()]).optional().default(null),
}).strict();

const updateMedalSchema = z.object({
    category: z.enum(SPECIAL_MEDAL_CATEGORIES).optional(),
    icon: z.enum(SPECIAL_MEDAL_ICONS).optional(),
    style: z.enum(SPECIAL_MEDAL_STYLES).optional(),
    nameZh: z.string().trim().min(1).max(32).optional(),
    nameEn: z.string().trim().min(1).max(48).optional(),
    descriptionZh: z.string().trim().max(160).optional(),
    descriptionEn: z.string().trim().max(200).optional(),
    grantsFrameId: z.union([z.enum(HONOR_FRAME_IDS), z.null()]).optional(),
    titleZh: z.union([z.string().trim().max(20), z.null()]).optional(),
    titleEn: z.union([z.string().trim().max(32), z.null()]).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field must be provided',
});

const grantMedalSchema = z.object({
    accountIds: z.array(z.string().trim().min(1).max(191)).min(1).max(500),
    note: z.union([z.string().trim().max(160), z.null()]).optional().default(null),
}).strict();

const redeemCustomBannerSchema = z.object({
    image: shopAssetInputSchema,
    autoEquip: z.boolean().optional().default(true),
}).strict();

const redeemCustomBubbleSchema = z.object({
    image: shopAssetInputSchema.nullable().optional(),
    stickerImage: shopAssetInputSchema.nullable().optional(),
    keepExistingBackground: z.boolean().optional().default(false),
    keepExistingSticker: z.boolean().optional().default(false),
    tint: z.enum(BUBBLE_ACCENT_TINTS).optional(),
    scrim: z.coerce.number().min(MIN_BUBBLE_SCRIM).max(MAX_BUBBLE_SCRIM).optional(),
    autoEquip: z.boolean().optional().default(true),
}).strict().refine((value) => Boolean(value.image || value.stickerImage), {
    message: 'At least one of image or stickerImage must be provided',
});

const createShopItemSchema = z.object({
    slug: z.string().trim().toLowerCase().regex(SAFE_MEDAL_SLUG_RE),
    kind: z.enum(['frame', 'banner', 'title', 'bubble', 'shell_skin']),
    cost: z.coerce.number().int().min(0).max(MAX_SHOP_ITEM_COST),
    nameZh: z.string().trim().min(1).max(32),
    nameEn: z.string().trim().max(48).optional().default(''),
    descriptionZh: z.string().trim().max(160).optional().default(''),
    descriptionEn: z.string().trim().max(200).optional().default(''),
    titleZh: z.union([z.string().trim().max(20), z.null()]).optional(),
    titleEn: z.union([z.string().trim().max(32), z.null()]).optional(),
    badgeTextZh: z.union([z.string().trim().max(16), z.null()]).optional().default(null),
    badgeTextEn: z.union([z.string().trim().max(24), z.null()]).optional().default(null),
    rarityTag: z.enum(SHOP_RARITY_TAGS).optional().default('featured'),
    frameScale: z.coerce.number().min(MIN_CUSTOM_FRAME_SCALE).max(MAX_CUSTOM_FRAME_SCALE).optional(),
    frameOffsetY: z.coerce.number().min(MIN_CUSTOM_FRAME_OFFSET_Y).max(MAX_CUSTOM_FRAME_OFFSET_Y).optional(),
    bubbleTint: z.enum(BUBBLE_ACCENT_TINTS).optional(),
    shellSkinConfig: shellSkinSchema.optional(),
    bubbleScrim: z.coerce.number().min(MIN_BUBBLE_SCRIM).max(MAX_BUBBLE_SCRIM).optional(),
    titlePalette: z.enum(TITLE_PALETTES).optional(),
    titleEffect: z.enum(TITLE_EFFECTS).optional(),
    titleIconPosition: z.enum(TITLE_ICON_POSITIONS).optional(),
    hidden: z.boolean().optional().default(false),
    sortOrder: z.coerce.number().int().min(-1000).max(10000).optional().default(100),
    image: shopAssetInputSchema.nullable().optional(),
    stickerImage: shopAssetInputSchema.nullable().optional(),
}).strict();

const updateShopItemSchema = z.object({
    cost: z.coerce.number().int().min(0).max(MAX_SHOP_ITEM_COST).optional(),
    nameZh: z.string().trim().min(1).max(32).optional(),
    nameEn: z.string().trim().min(1).max(48).optional(),
    descriptionZh: z.string().trim().max(160).optional(),
    descriptionEn: z.string().trim().max(200).optional(),
    titleZh: z.union([z.string().trim().max(20), z.null()]).optional(),
    titleEn: z.union([z.string().trim().max(32), z.null()]).optional(),
    badgeTextZh: z.union([z.string().trim().max(16), z.null()]).optional(),
    badgeTextEn: z.union([z.string().trim().max(24), z.null()]).optional(),
    rarityTag: z.enum(SHOP_RARITY_TAGS).optional(),
    frameScale: z.coerce.number().min(MIN_CUSTOM_FRAME_SCALE).max(MAX_CUSTOM_FRAME_SCALE).optional(),
    frameOffsetY: z.coerce.number().min(MIN_CUSTOM_FRAME_OFFSET_Y).max(MAX_CUSTOM_FRAME_OFFSET_Y).optional(),
    bubbleTint: z.enum(BUBBLE_ACCENT_TINTS).optional(),
    shellSkinConfig: shellSkinSchema.optional(),
    bubbleScrim: z.coerce.number().min(MIN_BUBBLE_SCRIM).max(MAX_BUBBLE_SCRIM).optional(),
    titlePalette: z.enum(TITLE_PALETTES).optional(),
    titleEffect: z.enum(TITLE_EFFECTS).optional(),
    titleIconPosition: z.enum(TITLE_ICON_POSITIONS).optional(),
    hidden: z.boolean().optional(),
    sortOrder: z.coerce.number().int().min(-1000).max(10000).optional(),
    image: shopAssetInputSchema.nullable().optional(),
    stickerImage: shopAssetInputSchema.nullable().optional(),
    clearImage: z.boolean().optional(),
    clearSticker: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field must be provided',
});

const toggleBuiltinShopSchema = z.object({
    hidden: z.boolean(),
}).strict();

const submitWorkshopItemSchema = z.object({
    slug: z.string().trim().max(40).nullable().optional(),
    kind: z.enum(['frame', 'banner', 'title', 'bubble', 'shell_skin']),
    nameZh: z.string().trim().min(1).max(32),
    nameEn: z.string().trim().max(48).optional().default(''),
    descriptionZh: z.string().trim().max(160).optional().default(''),
    descriptionEn: z.string().trim().max(200).optional().default(''),
    titleZh: z.union([z.string().trim().min(WORKSHOP_TITLE_MIN_LEN).max(WORKSHOP_TITLE_MAX_LEN), z.null()]).optional(),
    titleEn: z.union([z.string().trim().max(32), z.null()]).optional(),
    badgeTextZh: z.union([z.string().trim().max(16), z.null()]).optional(),
    badgeTextEn: z.union([z.string().trim().max(24), z.null()]).optional(),
    rarityTag: z.enum(SHOP_RARITY_TAGS).optional().default('featured'),
    frameScale: z.coerce.number().min(MIN_CUSTOM_FRAME_SCALE).max(MAX_CUSTOM_FRAME_SCALE).optional(),
    frameOffsetY: z.coerce.number().min(MIN_CUSTOM_FRAME_OFFSET_Y).max(MAX_CUSTOM_FRAME_OFFSET_Y).optional(),
    bubbleTint: z.enum(BUBBLE_ACCENT_TINTS).optional(),
    shellSkinConfig: shellSkinSchema.optional(),
    bubbleScrim: z.coerce.number().min(MIN_BUBBLE_SCRIM).max(MAX_BUBBLE_SCRIM).optional(),
    titlePalette: z.enum(TITLE_PALETTES).optional(),
    titleEffect: z.enum(TITLE_EFFECTS).optional(),
    titleIconPosition: z.enum(TITLE_ICON_POSITIONS).optional(),
    changeNote: z.union([z.string().trim().max(160), z.null()]).optional(),
    image: shopAssetInputSchema.nullable().optional(),
    stickerImage: shopAssetInputSchema.nullable().optional(),
}).strict();

const updateWorkshopItemSchema = z.object({
    nameZh: z.string().trim().min(1).max(32).optional(),
    nameEn: z.string().trim().min(1).max(48).optional(),
    descriptionZh: z.string().trim().max(160).optional(),
    descriptionEn: z.string().trim().max(200).optional(),
    titleZh: z.union([z.string().trim().min(WORKSHOP_TITLE_MIN_LEN).max(WORKSHOP_TITLE_MAX_LEN), z.null()]).optional(),
    titleEn: z.union([z.string().trim().max(32), z.null()]).optional(),
    badgeTextZh: z.union([z.string().trim().max(16), z.null()]).optional(),
    badgeTextEn: z.union([z.string().trim().max(24), z.null()]).optional(),
    rarityTag: z.enum(SHOP_RARITY_TAGS).optional(),
    frameScale: z.coerce.number().min(MIN_CUSTOM_FRAME_SCALE).max(MAX_CUSTOM_FRAME_SCALE).optional(),
    frameOffsetY: z.coerce.number().min(MIN_CUSTOM_FRAME_OFFSET_Y).max(MAX_CUSTOM_FRAME_OFFSET_Y).optional(),
    bubbleTint: z.enum(BUBBLE_ACCENT_TINTS).optional(),
    shellSkinConfig: shellSkinSchema.optional(),
    bubbleScrim: z.coerce.number().min(MIN_BUBBLE_SCRIM).max(MAX_BUBBLE_SCRIM).optional(),
    titlePalette: z.enum(TITLE_PALETTES).optional(),
    titleEffect: z.enum(TITLE_EFFECTS).optional(),
    titleIconPosition: z.enum(TITLE_ICON_POSITIONS).optional(),
    changeNote: z.union([z.string().trim().max(160), z.null()]).optional(),
    image: shopAssetInputSchema.nullable().optional(),
    stickerImage: shopAssetInputSchema.nullable().optional(),
    clearImage: z.boolean().optional(),
    clearSticker: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).some((k) => k !== 'changeNote'), {
    message: 'At least one content field must be provided',
});

const rollbackWorkshopItemSchema = z.object({
    targetVersion: z.coerce.number().int().min(1).max(10_000),
    changeNote: z.union([z.string().trim().max(160), z.null()]).optional(),
}).strict();

const transferPointsSchema = z.object({
    recipientAccountId: z.string().trim().min(1).max(80),
    amount: z.coerce.number().int().min(POINTS_TRANSFER_MIN_AMOUNT).max(POINTS_TRANSFER_MAX_AMOUNT),
    note: z.union([z.string().trim().max(80), z.null()]).optional(),
}).strict();

const adminGrantPointsSchema = z.object({
    accountIds: z.array(z.string().trim().min(1).max(80)).max(1000).optional(),
    grantAllActive: z.boolean().optional(),
    amount: z.coerce.number().int().min(1).max(ADMIN_POINTS_GRANT_MAX_AMOUNT),
    note: z.union([z.string().trim().max(120), z.null()]).optional(),
}).strict().refine((value) => {
    const hasExplicitIds = Array.isArray(value.accountIds) && value.accountIds.length > 0;
    const isAll = value.grantAllActive === true;
    return isAll !== hasExplicitIds;
}, {
    message: 'Specify either grantAllActive=true or a non-empty accountIds list, not both',
});

const reviewWorkshopItemSchema = z.object({
    decision: z.enum(['approve', 'reject']),
    note: z.union([z.string().trim().max(200), z.null()]).optional().default(null),
    expectedUpdatedAt: z.coerce.number().int().min(0).optional(),
}).strict();

const workshopListQuerySchema = z.object({
    kind: z.enum(['frame', 'banner', 'title', 'bubble', 'shell_skin']).optional(),
    status: z.enum(['pending', 'published', 'rejected']).optional(),
}).strict();

function enrichShopItemWithCreator(
    item: PointsShopItemDef,
    memberById: ReadonlyMap<string, LeaderboardMember>,
): PointsShopItemDef & {
    creatorName: string | null;
    creatorAvatarUrl: string | null;
    creatorDepartment: string | null;
} {
    const creator = item.creatorAccountId ? memberById.get(item.creatorAccountId) ?? null : null;
    return {
        ...item,
        creatorName: creator?.displayName ?? null,
        creatorAvatarUrl: typeof creator?.avatarUrl === 'string' && creator.avatarUrl.trim() ? creator.avatarUrl.trim() : null,
        creatorDepartment: creator?.department?.topDeptName ?? null,
    };
}

function workshopRulesSummary() {
    return {
        royaltyRate: WORKSHOP_ROYALTY_RATE,
        pricing: {
            frame: { cost: STANDARD_SHOP_ITEM_COST, royaltyPerSale: computeWorkshopRoyalty(STANDARD_SHOP_ITEM_COST) },
            banner: { cost: STANDARD_SHOP_ITEM_COST, royaltyPerSale: computeWorkshopRoyalty(STANDARD_SHOP_ITEM_COST) },
            title: { cost: STANDARD_SHOP_ITEM_COST, royaltyPerSale: computeWorkshopRoyalty(STANDARD_SHOP_ITEM_COST) },
            shell_skin: { cost: STANDARD_SHOP_BUBBLE_COST, royaltyPerSale: computeWorkshopRoyalty(STANDARD_SHOP_BUBBLE_COST) },
            bubble: { cost: STANDARD_SHOP_BUBBLE_COST, royaltyPerSale: computeWorkshopRoyalty(STANDARD_SHOP_BUBBLE_COST) },
        },
        limits: {
            maxItemsPerCreator: WORKSHOP_MAX_ITEMS_PER_CREATOR,
            maxPendingPerCreator: WORKSHOP_MAX_PENDING_PER_CREATOR,
            maxVersionHistory: WORKSHOP_MAX_VERSION_HISTORY,
            titleMinLen: WORKSHOP_TITLE_MIN_LEN,
            titleMaxLen: WORKSHOP_TITLE_MAX_LEN,
            frameScaleRange: [MIN_CUSTOM_FRAME_SCALE, MAX_CUSTOM_FRAME_SCALE] as const,
            frameOffsetYRange: [MIN_CUSTOM_FRAME_OFFSET_Y, MAX_CUSTOM_FRAME_OFFSET_Y] as const,
            bubbleScrimRange: [MIN_BUBBLE_SCRIM, MAX_BUBBLE_SCRIM] as const,
            titlePalettes: TITLE_PALETTES,
            titleEffects: TITLE_EFFECTS,
            titleIconPositions: TITLE_ICON_POSITIONS,
        },
        moderation: 'admin_review' as const,
        royaltyTarget: 'spendable_only_not_leaderboard' as const,
    };
}

function pointsTransferRulesSummary() {
    return {
        minAmount: POINTS_TRANSFER_MIN_AMOUNT,
        maxAmount: POINTS_TRANSFER_MAX_AMOUNT,
        taxRate: POINTS_TRANSFER_TAX_RATE,
    };
}

const directoryQuerySchema = z.object({
    tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).default(0),
}).strict();

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : '';
}

function toBadgeView(
    badgeId: string,
    record: ReturnType<typeof honorStore.readForDisplay>['members'][string] | undefined,
    rarity: Record<string, BadgeRaritySummary>,
): PublicShowcaseBadgeView | null {
    const r = rarity[badgeId];
    if (badgeId.startsWith('ach:')) {
        const ach = record?.achievements[badgeId];
        if (!ach) return null;
        return {
            id: badgeId,
            kind: 'achievement',
            unlockedAt: ach.unlockedAt,
            rarityPercent: r?.rarityPercent ?? 0,
            isRare: Boolean(r?.isRare),
        };
    }
    if (badgeId.startsWith('special:')) {
        const grant = record?.specialGrants[badgeId];
        if (!grant) return null;
        return {
            id: badgeId,
            kind: 'special',
            unlockedAt: grant.grantedAt,
            rarityPercent: r?.rarityPercent ?? 0,
            isRare: Boolean(r?.isRare),
            ...(grant.note ? { note: grant.note } : {}),
        };
    }
    return null;
}

export function registerHonorRoutes(app: FastifyInstance, deps: HonorRouteDeps): void {
    const now = deps.now ?? (() => Date.now());

    app.register(async (scope) => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'invalid_origin' });
            }
        });

        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code, ...(error.details ?? {}) });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: '输入参数格式无效', code: 'invalid_input' });
            }
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '社区荣誉服务暂时不可用，请稍后重试', code: 'honors_error' });
        });

        const requireAuth = async (req: FastifyRequest, allowedKinds: readonly string[]) => {
            const verified = await deps.verifyToken(bearerToken(req));
            if (!verified) throw new AccessError(401, 'auth_required', '请先登录 Yulor');
            if (!allowedKinds.includes(verified.kind)) {
                throw new AccessError(403, 'web_required', '此操作仅允许通过 Yulor 网页端或管理员设备凭据执行');
            }
            const account = await deps.loadAccountRole(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
            }
            if (account.role !== 'admin' && await isPendingApprovalBlocked(account.id, async () => account.role)) {
                throw new AccessError(403, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE);
            }
            return { ...account, tokenKind: verified.kind, tokenExtras: verified.extras };
        };

        /**
         * Compact public honor directory & community feature switches powering avatars, badges,
         * Steam mini cards, and navigation visibility across the app.
         */
        scope.get('/v1/lmc/honors/directory', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可查看成员荣誉目录');
            }
            const query = directoryQuerySchema.parse(req.query ?? {});
            const stateBefore = honorStore.readForDisplay();
            const communityConfig = stateBefore.communityConfig;
            const nowMs = now();
            if (!communityConfig.honorsEnabled) {
                return {
                    generatedAt: nowMs,
                    totalMembers: 0,
                    communityConfig,
                    achievements: PERMANENT_ACHIEVEMENTS,
                    specialMedals: listAllSpecialMedals(stateBefore),
                    honorFrames: HONOR_FRAMES,
                    shopItems: listAllShopItems(stateBefore),
                    seasonalFrameSkins: SEASONAL_FRAME_SKINS,
                    rarity: {},
                    members: {},
                    viewer: {
                        accountId: actor.id,
                        canManage: actor.role === 'admin',
                    },
                } satisfies HonorDirectoryResponse;
            }
            if (deps.ensureSynced) {
                try {
                    await deps.ensureSynced();
                } catch {
                    // Display persisted honors even if board warmup is temporarily unavailable.
                }
            }
            const members = await deps.listMembers();
            const state = honorStore.readForDisplay();
            const medals = listAllSpecialMedals(state);
            const medalMap = buildSpecialMedalMap(medals);
            const allShopItems = listAllShopItems(state);
            const rarity = computeGlobalRarity(state, members.map((m) => m.id), medals);
            const currentWeekKey = resolveCheerWeekKey(nowMs, query.tzOffsetMinutes);
            const cheers = summarizeCheers({
                window: resolveLeaderboardWindow('all', nowMs, query.tzOffsetMinutes),
                currentWeekKey,
            });

            const memberViews: Record<string, PublicMemberHonorView> = {};
            for (const member of members) {
                const record = state.members[member.id];
                const resolved = resolveMemberCosmetics(record, medals, record?.highestTierLevel ?? 1, allShopItems);
                const unlockedCount = computeUnlockedBadgeIds(record, medalMap).size;
                const featuredBadge = resolved.featuredBadgeId ? toBadgeView(resolved.featuredBadgeId, record, rarity) : null;
                const showcaseBadges = resolved.showcaseBadgeIds
                    .map((id) => toBadgeView(id, record, rarity))
                    .filter((item): item is PublicShowcaseBadgeView => Boolean(item));
                const cheer = cheers.get(member.id);
                memberViews[member.id] = {
                    accountId: member.id,
                    displayName: member.displayName,
                    avatarUrl: typeof member.avatarUrl === 'string' && member.avatarUrl.trim() ? member.avatarUrl.trim() : null,
                    department: member.department,
                    highestTierLevel: record?.highestTierLevel ?? 1,
                    equippedFrameId: resolved.frameId,
                    featuredBadgeId: resolved.featuredBadgeId,
                    featuredBadge,
                    showcaseBadges,
                    equippedTitle: resolved.title,
                    equippedBannerId: resolved.bannerId,
                    equippedBannerAssetUrl: resolved.bannerAssetUrl,
                    equippedBubbleId: resolved.bubbleId,
                    equippedBubbleAssetUrl: resolved.bubbleAssetUrl,
                    equippedBubbleStickerUrl: resolved.bubbleStickerUrl,
                    equippedBubbleTint: resolved.bubbleTint,
                    equippedBubbleScrim: resolved.bubbleScrim,
                    totalUnlockedCount: unlockedCount,
                    cheerCount: cheer?.totalCount ?? 0,
                    cheeredByMe: member.id !== actor.id && Boolean(cheer?.currentWeekFromIds.includes(actor.id)),
                };
            }

            const memberById = new Map(members.map((m) => [m.id, m]));
            const enrichedShopItems = allShopItems.map((item) => enrichShopItemWithCreator(item, memberById));

            const response: HonorDirectoryResponse = {
                generatedAt: nowMs,
                totalMembers: members.length,
                communityConfig: state.communityConfig,
                achievements: PERMANENT_ACHIEVEMENTS,
                specialMedals: medals,
                honorFrames: HONOR_FRAMES,
                shopItems: enrichedShopItems,
                seasonalFrameSkins: SEASONAL_FRAME_SKINS,
                rarity,
                members: memberViews,
                viewer: {
                    accountId: actor.id,
                    canManage: actor.role === 'admin',
                },
            };
            return response;
        });

        /** Full personal wardrobe, achievement hall, points wallet, shop ownership, and community config. */
        scope.get('/v1/lmc/honors/me', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (deps.ensureSynced) {
                try {
                    await deps.ensureSynced();
                } catch {
                    // Best-effort sync before personal wardrobe view.
                }
            }
            const members = await deps.listMembers();
            const state = honorStore.readForDisplay();
            const medals = listAllSpecialMedals(state);
            const medalMap = buildSpecialMedalMap(medals);
            const allShopItems = listAllShopItems(state);
            const shopItemMap = buildShopItemMap(allShopItems);
            const rarity = computeGlobalRarity(state, members.map((m) => m.id), medals);
            const record = state.members[actor.id];
            const highestTierLevel = record?.highestTierLevel ?? 1;
            const resolved = resolveMemberCosmetics(record, medals, highestTierLevel, allShopItems);
            const unlockedFrames = computeUnlockedCustomFrameIds(record, medalMap, highestTierLevel, shopItemMap);
            const unlockedTitles = computeUnlockedTitleIds(record, medalMap, highestTierLevel, shopItemMap);
            const unlockedBanners = computeUnlockedBannerIds(record, shopItemMap);
            const unlockedBubbles = computeUnlockedBubbleIds(record, shopItemMap);
            const wallet: MemberPointsWallet = computeMemberWallet(record);

            const memberById = new Map(members.map((m) => [m.id, m]));
            // Hidden items leave the purchase shelf, but existing owners always retain them in wardrobe & inventory.
            const visibleOrOwnedShopItems = allShopItems
                .filter((item) => !item.hidden || Boolean(record?.redeemedItems[item.id]))
                .map((item) => {
                    const owned = record?.redeemedItems[item.id];
                    return {
                        ...enrichShopItemWithCreator(item, memberById),
                        owned: Boolean(owned),
                        redeemedAt: owned?.redeemedAt ?? null,
                    };
                });
            const myWorkshopItems = listWorkshopItems(state, {
                creatorAccountId: actor.id,
                includeUnpublished: true,
                includeTotalRoyalty: true,
            }).map((item) => enrichShopItemWithCreator(item, memberById));

            const customTitleObj = record?.customTitle?.text
                ? {
                    text: record.customTitle.text,
                    palette: normalizeTitlePalette(record.customTitle.palette),
                    effect: normalizeTitleEffect(record.customTitle.effect),
                    iconPosition: normalizeTitleIconPosition(record.customTitle.iconPosition),
                    iconUrl: record.customTitle.stickerAssetFileName ? shopAssetUrl(record.customTitle.stickerAssetFileName) : null,
                    updatedAt: record.customTitle.updatedAt,
                }
                : null;
            const customBannerObj = record?.customBanner?.assetFileName
                ? { assetUrl: shopAssetUrl(record.customBanner.assetFileName), updatedAt: record.customBanner.updatedAt }
                : null;
            const customBubbleObj = record?.customBubble && (record.customBubble.assetFileName || record.customBubble.stickerAssetFileName)
                ? {
                    assetUrl: record.customBubble.assetFileName ? shopAssetUrl(record.customBubble.assetFileName) : null,
                    stickerAssetUrl: record.customBubble.stickerAssetFileName ? shopAssetUrl(record.customBubble.stickerAssetFileName) : null,
                    tint: record.customBubble.tint,
                    scrim: record.customBubble.scrim,
                    updatedAt: record.customBubble.updatedAt,
                }
                : null;

            return {
                accountId: actor.id,
                canManage: actor.role === 'admin',
                communityConfig: state.communityConfig,
                highestTierLevel,
                totalMembers: members.length,
                wallet,
                cosmetics: resolved,
                equippedShellSkinId: state.communityConfig.honorsEnabled ? resolved.shellSkinId ?? null : null,
                equippedShellSkin: state.communityConfig.honorsEnabled
                    ? allShopItems.find(item => item.kind === 'shell_skin' && item.cosmeticId === resolved.shellSkinId)?.shellSkinConfig ?? null
                    : null,
                customSlots: {
                    titleCost: CUSTOM_MEMBER_TITLE_COST,
                    bannerCost: CUSTOM_MEMBER_BANNER_COST,
                    bubbleCost: CUSTOM_MEMBER_BUBBLE_COST,
                    titleMinLen: CUSTOM_MEMBER_TITLE_MIN_LEN,
                    titleMaxLen: CUSTOM_MEMBER_TITLE_MAX_LEN,
                    customTitle: customTitleObj,
                    customBanner: customBannerObj,
                    customBubble: customBubbleObj,
                },
                achievements: PERMANENT_ACHIEVEMENTS.map((def) => {
                    const unlock = record?.achievements[def.id];
                    const r = rarity[def.id];
                    return {
                        ...def,
                        unlocked: Boolean(unlock),
                        unlockedAt: unlock?.unlockedAt ?? null,
                        rarityPercent: r?.rarityPercent ?? 0,
                        unlockedCount: r?.unlockedCount ?? 0,
                        isRare: Boolean(r?.isRare),
                    };
                }),
                specialMedals: medals.map((def) => {
                    const grant = record?.specialGrants[def.id];
                    const r = rarity[def.id];
                    return {
                        ...def,
                        unlocked: Boolean(grant),
                        grantedAt: grant?.grantedAt ?? null,
                        note: grant?.note ?? null,
                        rarityPercent: r?.rarityPercent ?? 0,
                        unlockedCount: r?.unlockedCount ?? 0,
                        isRare: Boolean(r?.isRare),
                    };
                }),
                honorFrames: HONOR_FRAMES.map((def) => ({
                    ...def,
                    unlocked: unlockedFrames.has(def.id),
                })),
                shopItems: visibleOrOwnedShopItems,
                myWorkshopItems,
                workshopRules: workshopRulesSummary(),
                transferRules: pointsTransferRulesSummary(),
                banners: [
                    ...(customBannerObj ? [{
                        id: CUSTOM_MEMBER_BANNER_ID as PublicBannerId,
                        shopItemId: 'custom_slot:member_banner',
                        nameZh: '专属自定义背景',
                        nameEn: 'Personal Custom Banner',
                        cost: CUSTOM_MEMBER_BANNER_COST,
                        custom: true,
                        assetUrl: customBannerObj.assetUrl,
                        unlocked: true,
                    }] : []),
                    ...visibleOrOwnedShopItems.filter((item) => item.kind === 'banner').map((item) => ({
                        id: item.cosmeticId as PublicBannerId,
                        shopItemId: item.id,
                        nameZh: item.nameZh,
                        nameEn: item.nameEn,
                        cost: item.cost,
                        custom: Boolean(item.custom),
                        assetUrl: item.assetUrl ?? null,
                        unlocked: unlockedBanners.has(item.cosmeticId as PublicBannerId),
                    })),
                ],
                bubbles: [
                    ...(customBubbleObj ? [{
                        id: CUSTOM_MEMBER_BUBBLE_ID as PublicBubbleId,
                        shopItemId: 'custom_slot:member_bubble',
                        nameZh: '专属自定义气泡',
                        nameEn: 'Personal Custom Bubble',
                        cost: CUSTOM_MEMBER_BUBBLE_COST,
                        custom: true,
                        assetUrl: customBubbleObj.assetUrl,
                        stickerAssetUrl: customBubbleObj.stickerAssetUrl,
                        bubbleTint: customBubbleObj.tint,
                        bubbleScrim: customBubbleObj.scrim,
                        unlocked: true,
                    }] : []),
                    ...visibleOrOwnedShopItems.filter((item) => item.kind === 'bubble').map((item) => ({
                        id: item.cosmeticId as PublicBubbleId,
                        shopItemId: item.id,
                        nameZh: item.nameZh,
                        nameEn: item.nameEn,
                        cost: item.cost,
                        custom: Boolean(item.custom),
                        assetUrl: item.assetUrl ?? null,
                        stickerAssetUrl: item.stickerAssetUrl ?? null,
                        bubbleTint: item.bubbleTint ?? null,
                        bubbleScrim: item.bubbleScrim ?? null,
                        unlocked: unlockedBubbles.has(item.cosmeticId as PublicBubbleId),
                    })),
                ],
                seasonalFrameSkins: SEASONAL_FRAME_SKINS,
                titles: [
                    ...(customTitleObj ? [{
                        id: CUSTOM_MEMBER_TITLE_ID,
                        zh: customTitleObj.text,
                        en: customTitleObj.text,
                        source: 'custom' as const,
                        unlockHintZh: `在积分商店花费 ${CUSTOM_MEMBER_TITLE_COST} 积分定制，单槽位修改会替换`,
                        unlockHintEn: `Customize in Points Shop for ${CUSTOM_MEMBER_TITLE_COST} pts (single slot, editing replaces)`,
                        ...(customTitleObj.palette !== 'auto' ? { palette: customTitleObj.palette } : {}),
                        ...(customTitleObj.effect !== 'none' ? { effect: customTitleObj.effect } : {}),
                        ...(customTitleObj.iconUrl ? { iconUrl: customTitleObj.iconUrl, iconPosition: customTitleObj.iconPosition } : {}),
                        unlocked: true,
                    }] : []),
                    ...listAllTitles(medals, visibleOrOwnedShopItems).map((def) => ({
                        ...def,
                        unlocked: unlockedTitles.has(def.id),
                    })),
                ],
            };
        });

        /** Updates the signed-in member's public avatar frame, featured badge, showcase badges, title, and banner. */
        scope.put('/v1/lmc/honors/me/cosmetics', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const cfg = honorStore.getCommunityConfig();
            if (!cfg.honorsEnabled && !cfg.holidayFramesEnabled) {
                throw new AccessError(403, 'feature_disabled', '管理员已关闭社区装扮功能');
            }
            const nowMs = now();
            assertCosmeticsRateLimit(actor.id, nowMs);
            const body = updateCosmeticsSchema.parse(req.body ?? {});
            if (!cfg.honorsEnabled && (body.featuredBadgeId !== undefined || body.showcaseBadgeIds !== undefined || body.titleId !== undefined || body.bannerId !== undefined || body.shellSkinId != null || body.bubbleId !== undefined || (body.frameId !== undefined && (body.frameId.startsWith('honor:') || body.frameId.startsWith('shop:'))))) {
                throw new AccessError(403, 'feature_disabled', '管理员已关闭成就与荣誉装扮功能');
            }
            if (deps.ensureSynced) {
                try {
                    await deps.ensureSynced();
                } catch {
                    // Proceed with persisted unlocks.
                }
            }
            const cosmetics = honorStore.updateMemberCosmetics({
                accountId: actor.id,
                ...(body.frameId !== undefined ? { frameId: body.frameId } : {}),
                ...(body.featuredBadgeId !== undefined ? { featuredBadgeId: body.featuredBadgeId } : {}),
                ...(body.showcaseBadgeIds !== undefined ? { showcaseBadgeIds: body.showcaseBadgeIds } : {}),
                ...(body.titleId !== undefined ? { titleId: body.titleId } : {}),
                ...(body.bannerId !== undefined ? { bannerId: body.bannerId } : {}),
                ...(body.shellSkinId !== undefined ? { shellSkinId: body.shellSkinId } : {}),
                ...(body.bubbleId !== undefined ? { bubbleId: body.bubbleId } : {}),
                nowMs: now(),
            });
            return { success: true, cosmetics };
        });

        /** Redeems a Points Shop cosmetic using spendable points (never decreases historical leaderboard points). */
        scope.post('/v1/lmc/honors/me/shop/redeem', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const nowMs = now();
            assertCosmeticsRateLimit(actor.id, nowMs);
            const body = redeemShopSchema.parse(req.body ?? {});
            if (deps.ensureSynced) {
                try {
                    await deps.ensureSynced();
                } catch {
                    // Use persisted earnedPoints high-water mark if board warmup fails.
                }
            }
            const result = honorStore.redeemShopItem({
                accountId: actor.id,
                itemId: body.itemId,
                autoEquip: body.autoEquip,
                nowMs: now(),
            });
            if (result.royaltyEvent && deps.onWorkshopRoyaltyEarned) {
                const ev = result.royaltyEvent;
                void Promise.resolve().then(async () => {
                    const members = await deps.listMembers().catch(() => []);
                    const buyer = members.find((m) => m.id === actor.id);
                    await deps.onWorkshopRoyaltyEarned!({
                        buyerAccountId: actor.id,
                        buyerName: buyer?.displayName ?? '团队成员',
                        creatorAccountId: ev.creatorAccountId,
                        itemName: ev.itemNameZh,
                        royaltyPoints: ev.royaltyPoints,
                        salesCount: ev.salesCount,
                    });
                }).catch(() => undefined);
            }
            return { success: true, ...result };
        });

        /** Redeems or replaces the member's single personal custom title slot for 1,000 spendable points. */
        scope.post('/v1/lmc/honors/me/shop/custom-title', { bodyLimit: 8 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const nowMs = now();
            assertCosmeticsRateLimit(actor.id, nowMs);
            const body = redeemCustomTitleSchema.parse(req.body ?? {});
            if (deps.ensureSynced) {
                try {
                    await deps.ensureSynced();
                } catch {
                    // Use persisted earnedPoints high-water mark if board warmup fails.
                }
            }
            const result = honorStore.redeemCustomTitle({
                accountId: actor.id,
                text: body.text,
                palette: body.palette,
                effect: body.effect,
                iconPosition: body.iconPosition,
                stickerImage: body.stickerImage,
                keepExistingSticker: body.keepExistingSticker,
                autoEquip: body.autoEquip,
                nowMs: now(),
            });
            return { success: true, ...result };
        });

        /** Redeems or replaces the member's single personal custom card background slot for 1,000 spendable points. */
        scope.post('/v1/lmc/honors/me/shop/custom-banner', { bodyLimit: 8 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const nowMs = now();
            assertCosmeticsRateLimit(actor.id, nowMs);
            const body = redeemCustomBannerSchema.parse(req.body ?? {});
            if (deps.ensureSynced) {
                try {
                    await deps.ensureSynced();
                } catch {
                    // Use persisted earnedPoints high-water mark if board warmup fails.
                }
            }
            const result = honorStore.redeemCustomBanner({
                accountId: actor.id,
                image: body.image,
                autoEquip: body.autoEquip,
                nowMs: now(),
            });
            return { success: true, ...result };
        });

        /** Redeems or replaces the member's single personal custom chat bubble theme slot for 1,000 spendable points. */
        scope.post('/v1/lmc/honors/me/shop/custom-bubble', { bodyLimit: 14 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const nowMs = now();
            assertCosmeticsRateLimit(actor.id, nowMs);
            const body = redeemCustomBubbleSchema.parse(req.body ?? {});
            if (deps.ensureSynced) {
                try {
                    await deps.ensureSynced();
                } catch {
                    // Use persisted earnedPoints high-water mark if board warmup fails.
                }
            }
            const result = honorStore.redeemCustomBubble({
                accountId: actor.id,
                image: body.image ?? null,
                stickerImage: body.stickerImage ?? null,
                keepExistingBackground: body.keepExistingBackground,
                keepExistingSticker: body.keepExistingSticker,
                tint: body.tint,
                scrim: body.scrim,
                autoEquip: body.autoEquip,
                nowMs: now(),
            });
            return { success: true, ...result };
        });

        /** Admin moderation: clears a member's custom title, banner, and/or bubble and removes replaced asset files. */
        scope.delete('/v1/lmc/honors/admin/members/:accountId/custom-cosmetics', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const { accountId } = req.params as { accountId: string };
            const body = adminClearCustomCosmeticsSchema.parse(req.body ?? {});
            const noneSpecified = body.clearTitle === undefined && body.clearBanner === undefined && body.clearBubble === undefined;
            const result = honorStore.adminClearMemberCustomCosmetics({
                actorId: actor.id,
                targetAccountId: accountId,
                clearTitle: noneSpecified ? true : Boolean(body.clearTitle),
                clearBanner: noneSpecified ? true : Boolean(body.clearBanner),
                clearBubble: noneSpecified ? true : Boolean(body.clearBubble),
                nowMs: now(),
            });
            return { success: true, ...result };
        });

        /** Admin: updates community feature toggles (leaderboard, honors, points shop, holiday frames, feedback board). */
        scope.put('/v1/lmc/honors/admin/community-config', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const patch = updateCommunityConfigSchema.parse(req.body ?? {});
            const communityConfig = honorStore.updateCommunityConfig({
                actorId: actor.id,
                patch,
                nowMs: now(),
            });
            invalidateLeaderboardBoardCache();
            return { success: true, communityConfig };
        });

        /** Admin: lists all special/anniversary medals, recipients, team member options, and recent audit events. */
        scope.get('/v1/lmc/honors/admin/medals', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const members = await deps.listMembers();
            const memberById = new Map(members.map((m) => [m.id, m]));
            const state = honorStore.readForDisplay();
            const medals = listAllSpecialMedals(state);

            return {
                communityConfig: state.communityConfig,
                medals: medals.map((medal) => {
                    const recipients: Array<{
                        accountId: string;
                        displayName: string;
                        department: string | null;
                        grantedAt: number;
                        note: string | null;
                    }> = [];
                    for (const [accountId, rec] of Object.entries(state.members)) {
                        const grant = rec.specialGrants[medal.id];
                        if (!grant) continue;
                        const m = memberById.get(accountId);
                        if (!m) continue;
                        recipients.push({
                            accountId,
                            displayName: m.displayName,
                            department: m.department?.topDeptName ?? null,
                            grantedAt: grant.grantedAt,
                            note: grant.note ?? null,
                        });
                    }
                    recipients.sort((a, b) => b.grantedAt - a.grantedAt || a.displayName.localeCompare(b.displayName));
                    return { ...medal, recipients };
                }),
                members: members.map((m) => ({
                    id: m.id,
                    displayName: m.displayName,
                    avatarUrl: m.avatarUrl ?? null,
                    department: m.department?.topDeptName ?? null,
                })),
                honorFrames: HONOR_FRAMES,
                auditLog: state.auditLog.slice(-50).reverse(),
            };
        });

        /** Admin: creates a new custom special or anniversary medal definition. */
        scope.post('/v1/lmc/honors/admin/medals', { bodyLimit: 32 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const body = createMedalSchema.parse(req.body ?? {});
        const createMedalRes = honorStore.createSpecialMedal({
                actorId: actor.id,
                slug: body.slug,
                category: body.category,
                icon: body.icon,
                style: body.style,
                nameZh: body.nameZh,
                nameEn: body.nameEn,
                descriptionZh: body.descriptionZh,
                descriptionEn: body.descriptionEn,
                grantsFrameId: body.grantsFrameId as HonorFrameId | null,
                titleZh: body.titleZh,
                titleEn: body.titleEn,
                nowMs: now(),
            });
            return { success: true, medal: createMedalRes };
        });

        /** Admin: edits a custom special/anniversary medal definition. */
        scope.patch('/v1/lmc/honors/admin/medals/:medalId', { bodyLimit: 32 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const { medalId } = req.params as { medalId: string };
            const body = updateMedalSchema.parse(req.body ?? {});
            const medal = honorStore.updateSpecialMedal({
                actorId: actor.id,
                medalId,
                ...(body.category !== undefined ? { category: body.category } : {}),
                ...(body.icon !== undefined ? { icon: body.icon } : {}),
                ...(body.style !== undefined ? { style: body.style } : {}),
                ...(body.nameZh !== undefined ? { nameZh: body.nameZh } : {}),
                ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
                ...(body.descriptionZh !== undefined ? { descriptionZh: body.descriptionZh } : {}),
                ...(body.descriptionEn !== undefined ? { descriptionEn: body.descriptionEn } : {}),
                ...(body.grantsFrameId !== undefined ? { grantsFrameId: body.grantsFrameId as HonorFrameId | null } : {}),
                ...(body.titleZh !== undefined ? { titleZh: body.titleZh } : {}),
                ...(body.titleEn !== undefined ? { titleEn: body.titleEn } : {}),
                nowMs: now(),
            });
            return { success: true, medal };
        });

        /** Admin: deletes a custom special/anniversary medal and cleans up member grants/cosmetics. */
        scope.delete('/v1/lmc/honors/admin/medals/:medalId', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const { medalId } = req.params as { medalId: string };
            honorStore.deleteSpecialMedal({ actorId: actor.id, medalId, nowMs: now() });
            return { success: true };
        });

        /** Admin: batch-grants a built-in or custom special medal to one or more active members. */
        scope.post('/v1/lmc/honors/admin/medals/:medalId/grants', { bodyLimit: 64 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const { medalId } = req.params as { medalId: string };
            const body = grantMedalSchema.parse(req.body ?? {});
            const members = await deps.listMembers();
            const activeIds = new Set(members.map((m) => m.id));
            const unknown = body.accountIds.filter((id) => !activeIds.has(id));
            if (unknown.length > 0) {
                throw new AccessError(404, 'member_not_found', '包含无效或已停用的团队成员');
            }
            const prevState = honorStore.readForDisplay();
            const medalDef = listAllSpecialMedals(prevState).find((m) => m.id === medalId) ?? null;
            const newlyGrantedIds = Array.from(new Set(body.accountIds)).filter(
                (id) => !prevState.members[id]?.specialGrants[medalId],
            );
            const result = honorStore.grantSpecialMedal({
                actorId: actor.id,
                medalId,
                accountIds: body.accountIds,
                note: body.note,
                nowMs: now(),
            });
            if (medalDef && newlyGrantedIds.length > 0 && deps.onMedalGranted) {
                void Promise.resolve().then(() => deps.onMedalGranted!({
                    actorAccountId: actor.id,
                    recipientAccountIds: newlyGrantedIds,
                    medalName: medalDef.nameZh,
                    note: body.note ?? null,
                    hasFrame: Boolean(medalDef.grantsFrameId),
                })).catch(() => undefined);
            }
            return { success: true, ...result };
        });

        /** Admin: revokes a special medal from one member and cleans up locked cosmetics. */
        scope.delete('/v1/lmc/honors/admin/medals/:medalId/grants/:accountId', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const { medalId, accountId } = req.params as { medalId: string; accountId: string };
            const result = honorStore.revokeSpecialMedal({
                actorId: actor.id,
                medalId,
                accountId,
                nowMs: now(),
            });
            return { success: true, ...result };
        });

        /** Authenticated binary image serving for admin-uploaded custom shop frames and banners. */
        scope.get<{ Params: { fileName: string } }>('/v1/lmc/honors/assets/:fileName', async (req, reply) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可访问装扮素材');
            }
            const fileName = req.params.fileName;
            if (!SAFE_SHOP_ASSET_NAME_RE.test(fileName)) {
                throw new AccessError(404, 'not_found', '装扮素材不存在');
            }
            const asset = honorStore.readShopAsset(fileName, { id: actor.id, role: actor.role });
            if (!asset) {
                throw new AccessError(404, 'not_found', '装扮素材不存在');
            }
            reply
                .header('Cache-Control', 'private, max-age=86400, immutable')
                .header('X-Content-Type-Options', 'nosniff')
                .header('Content-Security-Policy', "sandbox; default-src 'none'")
                .type(asset.mimeType);
            return asset.data;
        });

        /** Creative Workshop: browse published community creations + unified pricing & 20% royalty rules (Web/Device/MCP session). */
        scope.get('/v1/lmc/honors/workshop', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可访问创意工坊');
            }
            const query = workshopListQuerySchema.parse(req.query ?? {});
            const members = await deps.listMembers();
            const memberById = new Map(members.map((m) => [m.id, m]));
            const state = honorStore.readForDisplay();
            if (!state.communityConfig.honorsEnabled || !state.communityConfig.pointsShopEnabled) {
                return {
                    communityConfig: state.communityConfig,
                    rules: workshopRulesSummary(),
                    items: [],
                };
            }
            const record = state.members[actor.id];
            const items = listWorkshopItems(state, { includeUnpublished: false })
                .filter((item) => !item.hidden && (!query.kind || item.kind === query.kind))
                .map((item) => ({
                    ...enrichShopItemWithCreator(item, memberById),
                    owned: Boolean(record?.redeemedItems[item.id]),
                }));
            return {
                communityConfig: state.communityConfig,
                rules: workshopRulesSummary(),
                items,
            };
        });

        /** Creative Workshop: list the signed-in member's own creations (all statuses), sales, and royalty wallet. */
        scope.get('/v1/lmc/honors/workshop/mine', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可访问创意工坊');
            }
            if (deps.ensureSynced) {
                try {
                    await deps.ensureSynced();
                } catch {
                    // Best-effort sync before wallet readout.
                }
            }
            const members = await deps.listMembers();
            const memberById = new Map(members.map((m) => [m.id, m]));
            const state = honorStore.readForDisplay();
            const items = listWorkshopItems(state, {
                creatorAccountId: actor.id,
                includeUnpublished: true,
                includeTotalRoyalty: true,
                includeDraftState: true,
            }).map((item) => enrichShopItemWithCreator(item, memberById));
            const totalSales = items.reduce((sum, item) => sum + (item.salesCount ?? 0), 0);
            const totalRoyaltyFromItems = items.reduce((sum, item) => sum + (item.totalRoyaltyPaid ?? 0), 0);
            return {
                accountId: actor.id,
                communityConfig: state.communityConfig,
                wallet: computeMemberWallet(state.members[actor.id]),
                stats: {
                    totalItems: items.length,
                    pendingCount: items.filter((i) => i.reviewStatus === 'pending' || i.pendingRevision?.reviewStatus === 'pending').length,
                    publishedCount: items.filter((i) => i.reviewStatus === 'published' && !i.hidden).length,
                    rejectedCount: items.filter((i) => i.reviewStatus === 'rejected').length,
                    totalSales,
                    totalRoyaltyFromItems,
                },
                rules: workshopRulesSummary(),
                items,
            };
        });

        /** Creative Workshop: member submits a new cosmetic creation for admin review (unified 300/500 pricing, 20% royalty). */
        scope.post('/v1/lmc/honors/workshop/items', { bodyLimit: 14 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可提交创意工坊作品');
            }
            const nowMs = now();
            assertCosmeticsRateLimit(actor.id, nowMs);
            const body = submitWorkshopItemSchema.parse(req.body ?? {});
            const members = await deps.listMembers().catch(() => []);
            const creator = members.find((m) => m.id === actor.id);
            const item = honorStore.submitWorkshopItem({
                creatorAccountId: actor.id,
                creatorName: creator?.displayName ?? null,
                slug: body.slug ?? null,
                kind: body.kind,
                nameZh: body.nameZh,
                nameEn: body.nameEn,
                descriptionZh: body.descriptionZh,
                descriptionEn: body.descriptionEn,
                titleZh: body.titleZh,
                titleEn: body.titleEn,
                badgeTextZh: body.badgeTextZh,
                badgeTextEn: body.badgeTextEn,
                rarityTag: body.rarityTag,
                frameScale: body.frameScale,
                frameOffsetY: body.frameOffsetY,
                bubbleTint: body.bubbleTint,
                shellSkinConfig: body.shellSkinConfig,
                bubbleScrim: body.bubbleScrim,
                titlePalette: body.titlePalette,
                titleEffect: body.titleEffect,
                titleIconPosition: body.titleIconPosition,
                changeNote: body.changeNote ?? null,
                image: body.image ?? null,
                stickerImage: body.stickerImage ?? null,
                nowMs,
            });
            if (deps.onWorkshopSubmitted) {
                void Promise.resolve().then(async () => {
                    await deps.onWorkshopSubmitted!({
                        creatorAccountId: actor.id,
                        creatorName: creator?.displayName ?? '团队成员',
                        creatorDepartment: creator?.department?.topDeptName ?? null,
                        itemName: item.nameZh,
                        kind: item.kind,
                    });
                }).catch(() => undefined);
            }
            return { success: true, item, rules: workshopRulesSummary() };
        });

        /** Creative Workshop: creator updates a pending/rejected creation or submits a new pending revision for a published creation. */
        scope.patch('/v1/lmc/honors/workshop/items/:itemId', { bodyLimit: 14 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可修改创意工坊作品');
            }
            const nowMs = now();
            assertCosmeticsRateLimit(actor.id, nowMs);
            const { itemId } = req.params as { itemId: string };
            const body = updateWorkshopItemSchema.parse(req.body ?? {});
            const prev = honorStore.readForDisplay().customShopItems[itemId];
            const shouldNotify = prev?.reviewStatus === 'rejected'
                || (prev?.reviewStatus === 'published' && prev?.pendingRevision?.reviewStatus !== 'pending');
            const members = await deps.listMembers().catch(() => []);
            const creator = members.find((m) => m.id === actor.id);
            const item = honorStore.updateWorkshopItem({
                creatorAccountId: actor.id,
                creatorName: creator?.displayName ?? null,
                itemId,
                ...(body.nameZh !== undefined ? { nameZh: body.nameZh } : {}),
                ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
                ...(body.descriptionZh !== undefined ? { descriptionZh: body.descriptionZh } : {}),
                ...(body.descriptionEn !== undefined ? { descriptionEn: body.descriptionEn } : {}),
                ...(body.titleZh !== undefined ? { titleZh: body.titleZh } : {}),
                ...(body.titleEn !== undefined ? { titleEn: body.titleEn } : {}),
                ...(body.badgeTextZh !== undefined ? { badgeTextZh: body.badgeTextZh } : {}),
                ...(body.badgeTextEn !== undefined ? { badgeTextEn: body.badgeTextEn } : {}),
                ...(body.rarityTag !== undefined ? { rarityTag: body.rarityTag } : {}),
                ...(body.frameScale !== undefined ? { frameScale: body.frameScale } : {}),
                ...(body.frameOffsetY !== undefined ? { frameOffsetY: body.frameOffsetY } : {}),
                ...(body.bubbleTint !== undefined ? { bubbleTint: body.bubbleTint } : {}),
                ...(body.shellSkinConfig !== undefined ? { shellSkinConfig: body.shellSkinConfig } : {}),
                ...(body.bubbleScrim !== undefined ? { bubbleScrim: body.bubbleScrim } : {}),
                ...(body.titlePalette !== undefined ? { titlePalette: body.titlePalette } : {}),
                ...(body.titleEffect !== undefined ? { titleEffect: body.titleEffect } : {}),
                ...(body.titleIconPosition !== undefined ? { titleIconPosition: body.titleIconPosition } : {}),
                ...(body.changeNote !== undefined ? { changeNote: body.changeNote } : {}),
                ...(body.image !== undefined ? { image: body.image } : {}),
                ...(body.stickerImage !== undefined ? { stickerImage: body.stickerImage } : {}),
                ...(body.clearImage !== undefined ? { clearImage: body.clearImage } : {}),
                ...(body.clearSticker !== undefined ? { clearSticker: body.clearSticker } : {}),
                nowMs,
            });
            if (shouldNotify && deps.onWorkshopSubmitted) {
                void Promise.resolve().then(async () => {
                    await deps.onWorkshopSubmitted!({
                        creatorAccountId: actor.id,
                        creatorName: creator?.displayName ?? '团队成员',
                        creatorDepartment: creator?.department?.topDeptName ?? null,
                        itemName: item.pendingRevision?.nameZh ?? item.nameZh,
                        kind: item.kind,
                    });
                }).catch(() => undefined);
            }
            return { success: true, item };
        });

        /** Creative Workshop: list version history (creator/admin see full history + pending revision; shoppers see published versions only). */
        scope.get('/v1/lmc/honors/workshop/items/:itemId/versions', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可访问创意工坊版本记录');
            }
            const { itemId } = req.params as { itemId: string };
            const res = honorStore.listWorkshopItemVersions({
                itemId,
                viewerAccountId: actor.id,
                viewerRole: actor.role,
            });
            const members = await deps.listMembers().catch(() => []);
            const memberById = new Map(members.map((m) => [m.id, m]));
            return {
                ...res,
                versions: res.versions.map((v) => ({
                    ...v,
                    actorName: v.actorName || memberById.get(v.actorId)?.displayName || null,
                })),
            };
        });

        /** Creative Workshop: creator or Web/Device admin rolls back a workshop item monotonically to a historical version. Session tokens NEVER inherit admin rollback privileges (blocks prompt-injection moderation bypass). */
        scope.post('/v1/lmc/honors/workshop/items/:itemId/rollback', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可回滚创意工坊作品');
            }
            const nowMs = now();
            assertCosmeticsRateLimit(actor.id, nowMs);
            const { itemId } = req.params as { itemId: string };
            const body = rollbackWorkshopItemSchema.parse(req.body ?? {});
            const members = await deps.listMembers().catch(() => []);
            const actorProfile = members.find((m) => m.id === actor.id);
            const effectiveRole = actor.tokenKind === 'session' ? 'member' : actor.role;
            const result = honorStore.rollbackWorkshopItem({
                actorId: actor.id,
                actorRole: effectiveRole,
                actorName: actorProfile?.displayName ?? null,
                itemId,
                targetVersion: body.targetVersion,
                changeNote: body.changeNote ?? null,
                nowMs,
            });
            if (result.reviewRequired && deps.onWorkshopSubmitted) {
                void Promise.resolve().then(async () => {
                    await deps.onWorkshopSubmitted!({
                        creatorAccountId: actor.id,
                        creatorName: actorProfile?.displayName ?? '团队成员',
                        creatorDepartment: actorProfile?.department?.topDeptName ?? null,
                        itemName: result.item.pendingRevision?.nameZh ?? result.item.nameZh,
                        kind: result.item.kind,
                    });
                }).catch(() => undefined);
            }
            return { success: true, ...result };
        });

        /** Creative Workshop: creator withdraws an unpublished/0-sale item or unlists a sold item. */
        scope.delete('/v1/lmc/honors/workshop/items/:itemId', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可操作创意工坊作品');
            }
            const nowMs = now();
            assertCosmeticsRateLimit(actor.id, nowMs);
            const { itemId } = req.params as { itemId: string };
            const res = honorStore.withdrawWorkshopItem({
                creatorAccountId: actor.id,
                itemId,
                nowMs,
            });
            return { success: true, ...res };
        });

        /** Points Transfer: Web/Device-only member-to-member spendable points gift with 5% deflationary tax (min 20 pts). */
        scope.post('/v1/lmc/honors/points/transfer', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const nowMs = now();
            assertCosmeticsRateLimit(actor.id, nowMs);
            if (deps.ensureSynced) {
                try {
                    await deps.ensureSynced();
                } catch {
                    // Best-effort sync before checking available points.
                }
            }
            const body = transferPointsSchema.parse(req.body ?? {});
            const members = await deps.listMembers();
            const recipient = members.find((m) => m.id === body.recipientAccountId);
            if (!recipient) {
                throw new AccessError(404, 'member_not_found', '找不到目标成员账号');
            }
            const result = honorStore.transferPoints({
                senderAccountId: actor.id,
                recipientAccountId: recipient.id,
                amount: body.amount,
                note: body.note ?? null,
                nowMs,
            });
            return {
                success: true,
                entry: result.entry,
                wallet: result.wallet,
                recipientName: recipient.displayName,
                transferRules: pointsTransferRulesSummary(),
            };
        });

        /** Points Ledger: signed-in member's recent point transfers and admin grants (Web/Device only; never exposes other grant recipients). */
        scope.get('/v1/lmc/honors/points/ledger', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const rawLimit = Number((req.query as { limit?: unknown } | undefined)?.limit);
            const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(100, Math.floor(rawLimit)) : 50;
            const members = await deps.listMembers();
            const nameById = new Map(members.map((m) => [m.id, m.displayName]));
            const entries = honorStore.listMemberPointsLedger(actor.id, limit).map((ev) => ({
                id: ev.id,
                at: ev.at,
                kind: ev.kind,
                direction: ev.direction,
                amount: ev.amount,
                actorId: ev.actorId,
                ...(ev.fromAccountId ? { fromAccountId: ev.fromAccountId } : {}),
                ...(ev.toAccountId ? { toAccountId: ev.toAccountId } : {}),
                grossAmount: ev.grossAmount,
                taxAmount: ev.taxAmount,
                netAmount: ev.netAmount,
                ...(ev.itemId ? { itemId: ev.itemId } : {}),
                ...(ev.itemNameZh ? { itemNameZh: ev.itemNameZh } : {}),
                ...(ev.itemNameEn ? { itemNameEn: ev.itemNameEn } : {}),
                ...(ev.customSlot ? { customSlot: ev.customSlot } : {}),
                ...(ev.note ? { note: ev.note } : {}),
                actorName: nameById.get(ev.actorId) ?? null,
                fromName: ev.fromAccountId ? (nameById.get(ev.fromAccountId) ?? null) : null,
                toName: ev.toAccountId ? (nameById.get(ev.toAccountId) ?? null) : null,
            }));
            return {
                wallet: computeMemberWallet(honorStore.readForDisplay().members[actor.id]),
                transferRules: pointsTransferRulesSummary(),
                entries,
            };
        });

        /** Admin: bulk-grant spendable bonus points to all active members or selected accounts (Web/Device admin only). */
        scope.post('/v1/lmc/honors/admin/points/grant', { bodyLimit: 64 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const body = adminGrantPointsSchema.parse(req.body ?? {});
            const members = await deps.listMembers();
            const validIds = new Set(members.map((m) => m.id));
            const targetAccountIds = body.grantAllActive === true
                ? members.map((m) => m.id)
                : [...new Set((body.accountIds ?? []).filter((id) => validIds.has(id)))];
            if (targetAccountIds.length === 0) {
                throw new AccessError(400, 'no_target_members', '未匹配到可发放积分的有效成员');
            }
            const result = honorStore.adminGrantPoints({
                actorId: actor.id,
                targetAccountIds,
                amount: body.amount,
                note: body.note ?? null,
                nowMs: now(),
            });
            return { success: true, ...result };
        });

        /** Admin: lists Creative Workshop submissions (pending first) with creator attribution, sales, and royalty totals. */
        scope.get('/v1/lmc/honors/admin/workshop', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可审核创意工坊');
            }
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const query = workshopListQuerySchema.parse(req.query ?? {});
            const members = await deps.listMembers();
            const memberById = new Map(members.map((m) => [m.id, m]));
            const state = honorStore.readForDisplay();
            const allItems = listWorkshopItems(state, {
                includeUnpublished: true,
                includeTotalRoyalty: true,
                includeDraftState: true,
            });
            const isItemPending = (i: PointsShopItemDef) => i.reviewStatus === 'pending' || i.pendingRevision?.reviewStatus === 'pending';
            const items = allItems
                .filter((item) => {
                    if (query.kind && item.kind !== query.kind) return false;
                    if (query.status === 'pending') return isItemPending(item);
                    if (query.status) return item.reviewStatus === query.status;
                    return true;
                })
                .map((item) => enrichShopItemWithCreator(item, memberById));
            return {
                communityConfig: state.communityConfig,
                pendingCount: allItems.filter(isItemPending).length,
                rules: workshopRulesSummary(),
                items,
            };
        });

        /** Admin: approves (publishes + grants free to creator + enables 20% royalties, or promotes pending version update) or rejects a workshop submission. Strictly Web/Device only. */
        scope.post('/v1/lmc/honors/admin/workshop/:itemId/review', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const { itemId } = req.params as { itemId: string };
            const body = reviewWorkshopItemSchema.parse(req.body ?? {});
            const item = honorStore.reviewWorkshopItem({
                actorId: actor.id,
                itemId,
                decision: body.decision,
                note: body.note ?? null,
                ...(body.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: body.expectedUpdatedAt } : {}),
                nowMs: now(),
            });
            if (item.creatorAccountId && deps.onWorkshopReviewed) {
                void Promise.resolve().then(() => deps.onWorkshopReviewed!({
                    actorAccountId: actor.id,
                    creatorAccountId: item.creatorAccountId!,
                    itemName: item.nameZh,
                    decision: body.decision,
                    note: body.note ?? null,
                })).catch(() => undefined);
            }
            return { success: true, item };
        });

        /** Admin: lists all custom, workshop & built-in Points Shop items with ownership counts and hidden state. */
        scope.get('/v1/lmc/honors/admin/shop', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const members = await deps.listMembers();
            const memberById = new Map(members.map((m) => [m.id, m]));
            const state = honorStore.readForDisplay();
            const items = listAllShopItems(state, { includeUnpublishedWorkshop: true, includeTotalRoyalty: true, includeDraftState: true });
            const ownerCounts = new Map<string, number>();
            for (const rec of Object.values(state.members)) {
                for (const itemId of Object.keys(rec.redeemedItems)) {
                    ownerCounts.set(itemId, (ownerCounts.get(itemId) ?? 0) + 1);
                }
            }
            return {
                communityConfig: state.communityConfig,
                hiddenBuiltinIds: state.hiddenBuiltinShopItemIds,
                pendingWorkshopCount: items.filter((i) => i.source === 'workshop' && (i.reviewStatus === 'pending' || i.pendingRevision?.reviewStatus === 'pending')).length,
                items: items.map((item) => ({
                    ...enrichShopItemWithCreator(item, memberById),
                    ownerCount: ownerCounts.get(item.id) ?? 0,
                })),
            };
        });

        /** Admin: creates a custom Points Shop item (frame/banner/bubble with PNG/WebP/GIF/JPEG upload, or custom title). */
        scope.post('/v1/lmc/honors/admin/shop/items', { bodyLimit: 14 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const body = createShopItemSchema.parse(req.body ?? {});
            const item = honorStore.createCustomShopItem({
                actorId: actor.id,
                slug: body.slug,
                kind: body.kind,
                cost: body.cost,
                nameZh: body.nameZh,
                nameEn: body.nameEn,
                descriptionZh: body.descriptionZh,
                descriptionEn: body.descriptionEn,
                titleZh: body.titleZh,
                titleEn: body.titleEn,
                badgeTextZh: body.badgeTextZh,
                badgeTextEn: body.badgeTextEn,
                rarityTag: body.rarityTag,
                frameScale: body.frameScale,
                frameOffsetY: body.frameOffsetY,
                bubbleTint: body.bubbleTint,
                shellSkinConfig: body.shellSkinConfig,
                bubbleScrim: body.bubbleScrim,
                titlePalette: body.titlePalette,
                titleEffect: body.titleEffect,
                titleIconPosition: body.titleIconPosition,
                hidden: body.hidden,
                sortOrder: body.sortOrder,
                image: body.image ?? null,
                stickerImage: body.stickerImage ?? null,
                nowMs: now(),
            });
            return { success: true, item };
        });

        /** Admin: updates a custom Points Shop item metadata, alignment, visibility, or image artwork. */
        scope.patch('/v1/lmc/honors/admin/shop/items/:itemId', { bodyLimit: 14 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const { itemId } = req.params as { itemId: string };
            const body = updateShopItemSchema.parse(req.body ?? {});
            const item = honorStore.updateCustomShopItem({
                actorId: actor.id,
                itemId,
                ...(body.cost !== undefined ? { cost: body.cost } : {}),
                ...(body.nameZh !== undefined ? { nameZh: body.nameZh } : {}),
                ...(body.nameEn !== undefined ? { nameEn: body.nameEn } : {}),
                ...(body.descriptionZh !== undefined ? { descriptionZh: body.descriptionZh } : {}),
                ...(body.descriptionEn !== undefined ? { descriptionEn: body.descriptionEn } : {}),
                ...(body.titleZh !== undefined ? { titleZh: body.titleZh } : {}),
                ...(body.titleEn !== undefined ? { titleEn: body.titleEn } : {}),
                ...(body.badgeTextZh !== undefined ? { badgeTextZh: body.badgeTextZh } : {}),
                ...(body.badgeTextEn !== undefined ? { badgeTextEn: body.badgeTextEn } : {}),
                ...(body.rarityTag !== undefined ? { rarityTag: body.rarityTag } : {}),
                ...(body.frameScale !== undefined ? { frameScale: body.frameScale } : {}),
                ...(body.frameOffsetY !== undefined ? { frameOffsetY: body.frameOffsetY } : {}),
                ...(body.bubbleTint !== undefined ? { bubbleTint: body.bubbleTint } : {}),
                ...(body.shellSkinConfig !== undefined ? { shellSkinConfig: body.shellSkinConfig } : {}),
                ...(body.bubbleScrim !== undefined ? { bubbleScrim: body.bubbleScrim } : {}),
                ...(body.titlePalette !== undefined ? { titlePalette: body.titlePalette } : {}),
                ...(body.titleEffect !== undefined ? { titleEffect: body.titleEffect } : {}),
                ...(body.titleIconPosition !== undefined ? { titleIconPosition: body.titleIconPosition } : {}),
                ...(body.hidden !== undefined ? { hidden: body.hidden } : {}),
                ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
                ...(body.image !== undefined ? { image: body.image } : {}),
                ...(body.stickerImage !== undefined ? { stickerImage: body.stickerImage } : {}),
                ...(body.clearImage !== undefined ? { clearImage: body.clearImage } : {}),
                ...(body.clearSticker !== undefined ? { clearSticker: body.clearSticker } : {}),
                nowMs: now(),
            });
            return { success: true, item };
        });

        /** Admin: deletes a custom Points Shop item, refunds owners' spendable points, and unlinks its image. */
        scope.delete('/v1/lmc/honors/admin/shop/items/:itemId', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const { itemId } = req.params as { itemId: string };
            const res = honorStore.deleteCustomShopItem({ actorId: actor.id, itemId, nowMs: now() });
            return { success: true, ...res };
        });

        /** Admin: hides or restores a built-in Points Shop item on the purchase shelf. */
        scope.put('/v1/lmc/honors/admin/shop/builtin/:itemId', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const { itemId } = req.params as { itemId: string };
            const body = toggleBuiltinShopSchema.parse(req.body ?? {});
            const res = honorStore.setBuiltinShopItemHidden({
                actorId: actor.id,
                itemId,
                hidden: body.hidden,
                nowMs: now(),
            });
            return { success: true, ...res };
        });
    });
}
