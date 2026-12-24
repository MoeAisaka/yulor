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
    SAFE_MEDAL_SLUG_RE,
    SEASONAL_FRAME_SKINS,
    SHOP_RARITY_TAGS,
    SPECIAL_MEDAL_CATEGORIES,
    SPECIAL_MEDAL_ICONS,
    SPECIAL_MEDAL_STYLES,
    type BubbleAccentTint,
    type CommunityFeaturesConfig,
    type HonorFrameId,
    type PointsShopItemDef,
    type PublicBannerId,
    type PublicBubbleId,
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
    equippedTitle: { id: string; zh: string; en: string } | null;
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
const COSMETICS_RATE_LIMIT = 30;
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
    bubbleId: z.union([z.string().trim().min(1).max(64), z.null()]).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
    message: 'At least one cosmetic field must be provided',
});

const redeemShopSchema = z.object({
    itemId: z.string().trim().min(1).max(80),
    autoEquip: z.boolean().optional().default(true),
}).strict();

const redeemCustomTitleSchema = z.object({
    text: z.string().trim().min(CUSTOM_MEMBER_TITLE_MIN_LEN).max(CUSTOM_MEMBER_TITLE_MAX_LEN),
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

const shopAssetInputSchema = z.object({
    mimeType: z.enum(SHOP_ASSET_MIMES),
    base64: z.string().min(8).max(MAX_SHOP_ASSET_BASE64_LEN),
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
    kind: z.enum(['frame', 'banner', 'title', 'bubble']),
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
    bubbleScrim: z.coerce.number().min(MIN_BUBBLE_SCRIM).max(MAX_BUBBLE_SCRIM).optional(),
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
    bubbleScrim: z.coerce.number().min(MIN_BUBBLE_SCRIM).max(MAX_BUBBLE_SCRIM).optional(),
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

            const response: HonorDirectoryResponse = {
                generatedAt: nowMs,
                totalMembers: members.length,
                communityConfig: state.communityConfig,
                achievements: PERMANENT_ACHIEVEMENTS,
                specialMedals: medals,
                honorFrames: HONOR_FRAMES,
                shopItems: allShopItems,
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

            // Hidden items leave the purchase shelf, but existing owners always retain them in wardrobe & inventory.
            const visibleOrOwnedShopItems = allShopItems
                .filter((item) => !item.hidden || Boolean(record?.redeemedItems[item.id]))
                .map((item) => {
                    const owned = record?.redeemedItems[item.id];
                    return {
                        ...item,
                        owned: Boolean(owned),
                        redeemedAt: owned?.redeemedAt ?? null,
                    };
                });

            const customTitleObj = record?.customTitle?.text
                ? { text: record.customTitle.text, updatedAt: record.customTitle.updatedAt }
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
            if (!cfg.honorsEnabled && (body.featuredBadgeId !== undefined || body.showcaseBadgeIds !== undefined || body.titleId !== undefined || body.bannerId !== undefined || body.bubbleId !== undefined || (body.frameId !== undefined && (body.frameId.startsWith('honor:') || body.frameId.startsWith('shop:'))))) {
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
            return { success: true, ...result };
        });

        /** Redeems or replaces the member's single personal custom title slot for 1,000 spendable points. */
        scope.post('/v1/lmc/honors/me/shop/custom-title', { bodyLimit: 16 * 1024 }, async (req) => {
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
            const asset = honorStore.readShopAsset(fileName);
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

        /** Admin: lists all custom & built-in Points Shop items with ownership counts and hidden state. */
        scope.get('/v1/lmc/honors/admin/shop', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const state = honorStore.readForDisplay();
            const items = listAllShopItems(state);
            const ownerCounts = new Map<string, number>();
            for (const rec of Object.values(state.members)) {
                for (const itemId of Object.keys(rec.redeemedItems)) {
                    ownerCounts.set(itemId, (ownerCounts.get(itemId) ?? 0) + 1);
                }
            }
            return {
                communityConfig: state.communityConfig,
                hiddenBuiltinIds: state.hiddenBuiltinShopItemIds,
                items: items.map((item) => ({
                    ...item,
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
                bubbleScrim: body.bubbleScrim,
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
                ...(body.bubbleScrim !== undefined ? { bubbleScrim: body.bubbleScrim } : {}),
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
