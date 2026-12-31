import { shellSkinSchema, validateSkin, skinAssets, type ShellSkinConfig } from './shellSkin';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { AccessError } from '../access/policy';
import type { LeaderboardBoard, LeaderboardBoardEntry } from '../leaderboard/board';
import {
    existsShopAssetFile,
    readShopAssetFile,
    SAFE_SHOP_ASSET_NAME_RE,
    shopAssetUrl,
    unlinkShopAssetFile,
    writeShopAssetFile,
    type ShopAssetMime,
} from './assets';
import {
    ADMIN_POINTS_GRANT_MAX_AMOUNT,
    BUILTIN_SPECIAL_MEDAL_IDS,
    BUILTIN_SPECIAL_MEDALS,
    BUILTIN_TIER_TITLES,
    clampBubbleScrim,
    clampFrameOffsetY,
    clampFrameScale,
    cleanHonorText,
    computePointsTransferTax,
    computeWorkshopRoyalty,
    CUSTOM_MEMBER_BANNER_COST,
    CUSTOM_MEMBER_BANNER_ID,
    CUSTOM_MEMBER_BUBBLE_COST,
    CUSTOM_MEMBER_BUBBLE_ID,
    CUSTOM_MEMBER_TITLE_COST,
    CUSTOM_MEMBER_TITLE_ID,
    CUSTOM_MEMBER_TITLE_MAX_LEN,
    CUSTOM_MEMBER_TITLE_MIN_LEN,
    DEFAULT_COMMUNITY_FEATURES_CONFIG,
    HONOR_FRAME_ID_SET,
    HONOR_FRAMES,
    isFreePublicFrameId,
    isValidBannerId,
    isValidBubbleId,
    isValidPublicFrameId,
    LEGACY_CUSTOM_MEMBER_TITLE_MAX_LEN,
    MAX_ADMIN_CUSTOM_SHOP_ITEMS,
    MAX_CUSTOM_MEDALS,
    MAX_WORKSHOP_SHOP_ITEMS,
    MAX_SHOP_ITEM_COST,
    MAX_SHOWCASE_BADGES,
    normalizeBubbleTint,
    normalizeTitleEffect,
    normalizeTitleIconPosition,
    normalizeTitlePalette,
    PERMANENT_ACHIEVEMENT_BY_ID,
    PERMANENT_ACHIEVEMENTS,
    POINTS_SHOP_ITEM_BY_ID,
    POINTS_SHOP_ITEMS,
    POINTS_TRANSFER_MAX_AMOUNT,
    POINTS_TRANSFER_MIN_AMOUNT,
    POINTS_TRANSFER_TAX_RATE,
    RARE_BADGE_THRESHOLD_PCT,
    SAFE_CUSTOM_SHOP_BANNER_ID_RE,
    SAFE_CUSTOM_SHOP_BUBBLE_ID_RE,
    SAFE_CUSTOM_SHOP_FRAME_ID_RE,
    SAFE_CUSTOM_SHOP_ITEM_ID_RE,
    SAFE_MEDAL_SLUG_RE,
    SHOP_BANNER_ID_SET,
    SHOP_BUBBLE_ID_SET,
    SHOP_FRAME_ID_SET,
    SHOP_RARITY_TAG_SET,
    SPECIAL_MEDAL_CATEGORY_SET,
    SPECIAL_MEDAL_ICON_SET,
    SPECIAL_MEDAL_STYLE_SET,
    WORKSHOP_MAX_ITEMS_PER_CREATOR,
    WORKSHOP_MAX_PENDING_PER_CREATOR,
    WORKSHOP_MAX_VERSION_HISTORY,
    WORKSHOP_ROYALTY_RATE,
    WORKSHOP_TITLE_MAX_LEN,
    WORKSHOP_TITLE_MIN_LEN,
    workshopItemCostForKind,
    type BubbleAccentTint,
    type CommunityFeaturesConfig,
    type CustomShopItemSource,
    type HonorFrameId,
    type HonorTitleDef,
    type PermanentAchievementBadgeId,
    type PointsShopItemDef,
    type PointsShopItemKind,
    type PublicBannerId,
    type PublicBubbleId,
    type ResolvedTitleView,
    type ShopRarityTag,
    type SpecialMedalCategory,
    type SpecialMedalDef,
    type SpecialMedalIcon,
    type SpecialMedalStyle,
    type TitleEffect,
    type TitleIconPosition,
    type TitlePalette,
    type WorkshopPendingRevisionView,
    type WorkshopReviewStatus,
    type WorkshopRevisionSnapshotView,
    type WorkshopVersionView,
} from './catalog';

/**
 * Atomic 0600 file persistence for Yulor community honors, spendable points shop, and feature toggles:
 * - Permanent monotonic achievement unlocks + highest tier high-water mark + lifetime earned points high-water mark
 * - Spendable points ledger: `availablePoints = max(0, earnedPoints - spentPoints)` — spending NEVER reduces
 *   historical leaderboard points, rankings, or tiers
 * - Admin-granted commemorative / special / anniversary medals + custom definitions
 * - Public member cosmetics (equipped avatar frame, 1 inline featured badge, up to 3 showcase badges, 1 title, 1 banner)
 * - Global rarity percentages across enabled team members
 * - Admin-controlled `communityConfig` switches for self-hosted deployments
 */

export interface StoredAchievementUnlock {
    unlockedAt: number;
    context?: string;
}

export interface StoredSpecialMedalGrant {
    grantedAt: number;
    grantedBy: string;
    note?: string;
}

export interface StoredShopRedemption {
    redeemedAt: number;
    cost: number;
    /** Spendable royalty credited to the workshop creator on this purchase (used for exact clawback on admin takedown). */
    royaltyPaid?: number;
    royaltyRecipientId?: string | null;
    /** True when auto-granted free to the item's own workshop creator upon approval. */
    isCreatorGrant?: boolean;
}

export interface MemberCosmetics {
    /** `'auto'`, `'off'`, `'seasonal:<skin>'`, `'honor:<id>'`, or `'shop:<id>'`. */
    frameId: string;
    /** Up to 1 unlocked badge ID displayed inline next to the member's name. */
    featuredBadgeId: string | null;
    /** Up to 3 ordered unlocked badge IDs displayed in showcase & mini profile card. */
    showcaseBadgeIds: string[];
    /** Optional unlocked short title ID. */
    titleId: string | null;
    /** Optional redeemed profile card banner ID (`'banner:shop_*'` or `null`). */
    bannerId: string | null;
    /** Optional redeemed user message bubble theme ID (`'bubble:shop_*'`, `'bubble:custom_*'`, `'bubble:member_custom'`, or `null`). */
    bubbleId: string | null;
    shellSkinId?: string | null;
}

export interface StoredCustomMemberTitle {
    text: string;
    palette?: TitlePalette;
    effect?: TitleEffect;
    iconPosition?: TitleIconPosition;
    stickerAssetFileName?: string | null;
    updatedAt: number;
}

export interface StoredCustomMemberBanner {
    assetFileName: string;
    updatedAt: number;
}

export interface StoredCustomMemberBubble {
    assetFileName: string | null;
    stickerAssetFileName: string | null;
    tint: BubbleAccentTint;
    scrim: number;
    updatedAt: number;
}

export interface StoredMemberHonorRecord {
    achievements: Record<string, StoredAchievementUnlock>;
    specialGrants: Record<string, StoredSpecialMedalGrant>;
    highestTierLevel: number;
    /** Monotonic high-water mark of all-time leaderboard points earned (never decreased by shop spending). */
    earnedPoints: number;
    /** Cumulative Creative Workshop creator royalty points (spendable in shop ONLY; never affects leaderboard score/rank). */
    royaltyPoints?: number;
    /** Cumulative admin-granted bonus/starter points (spendable in shop ONLY; never affects leaderboard score/rank). */
    bonusPoints?: number;
    /** Cumulative net points received from teammates via member transfers (spendable ONLY; never affects leaderboard). */
    transferInPoints?: number;
    /** Cumulative gross points sent to teammates via member transfers (deducted from spendable balance). */
    transferOutPoints?: number;
    /** Total points redeemed in the Points Shop (strictly decoupled from leaderboard scoring). */
    spentPoints: number;
    redeemedItems: Record<string, StoredShopRedemption>;
    /** Single personal custom title slot (1,000 pts per set/replace). */
    customTitle?: StoredCustomMemberTitle | null;
    /** Single personal custom profile card background slot (1,000 pts per upload/replace). */
    customBanner?: StoredCustomMemberBanner | null;
    /** Single personal custom chat bubble theme slot (1,000 pts per upload/replace). */
    customBubble?: StoredCustomMemberBubble | null;
    cosmetics: MemberCosmetics;
}

export interface StoredWorkshopSnapshot {
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    titleZh?: string;
    titleEn?: string;
    badgeTextZh: string | null;
    badgeTextEn: string | null;
    rarityTag: ShopRarityTag;
    assetFileName: string | null;
    stickerAssetFileName: string | null;
    frameScale: number;
    frameOffsetY: number;
    bubbleTint: BubbleAccentTint;
    bubbleScrim: number;
    shellSkinConfig?: ShellSkinConfig;
    titlePalette?: TitlePalette;
    titleEffect?: TitleEffect;
    titleIconPosition?: TitleIconPosition;
}

export interface StoredWorkshopVersionEntry {
    version: number;
    createdAt: number;
    actorId: string;
    actorName?: string | null;
    changeNote?: string | null;
    rolledBackFromVersion?: number | null;
    published: boolean;
    snapshot: StoredWorkshopSnapshot;
}

export interface StoredWorkshopPendingRevision {
    targetVersion: number;
    submittedAt: number;
    updatedAt: number;
    changeNote?: string | null;
    rolledBackFromVersion?: number | null;
    reviewStatus: 'pending' | 'rejected';
    rejectionNote: string | null;
    reviewedBy: string | null;
    reviewedAt: number | null;
    snapshot: StoredWorkshopSnapshot;
}

export interface StoredCustomShopItem {
    id: `shop_item:custom_${string}`;
    slug: string;
    kind: PointsShopItemKind;
    cost: number;
    nameZh: string;
    nameEn: string;
    descriptionZh: string;
    descriptionEn: string;
    cosmeticId: string;
    titleZh?: string;
    titleEn?: string;
    badgeTextZh: string | null;
    badgeTextEn: string | null;
    rarityTag: ShopRarityTag;
    assetFileName: string | null;
    stickerAssetFileName: string | null;
    frameScale: number;
    frameOffsetY: number;
    bubbleTint: BubbleAccentTint;
    bubbleScrim: number;
    shellSkinConfig?: ShellSkinConfig;
    titlePalette?: TitlePalette;
    titleEffect?: TitleEffect;
    titleIconPosition?: TitleIconPosition;
    hidden: boolean;
    sortOrder: number;
    createdAt: number;
    updatedAt?: number;
    createdBy: string | null;
    source?: CustomShopItemSource;
    creatorAccountId?: string | null;
    reviewStatus?: WorkshopReviewStatus;
    rejectionNote?: string | null;
    reviewedBy?: string | null;
    reviewedAt?: number | null;
    royaltyRate?: number;
    salesCount?: number;
    totalRoyaltyPaid?: number;
    version?: number;
    latestChangeNote?: string | null;
    versions?: StoredWorkshopVersionEntry[];
    pendingRevision?: StoredWorkshopPendingRevision | null;
}

export type PersonalCustomSlot = 'title' | 'banner' | 'bubble';
export type StoredPointsLedgerKind =
    | 'transfer'
    | 'admin_grant'
    | 'shop_refund'
    | 'royalty_clawback'
    | 'shop_redeem'
    | 'workshop_royalty'
    | 'personal_custom';
export type MemberPointsStatementKind = StoredPointsLedgerKind;

export interface StoredPointsLedgerEntry {
    id: string;
    at: number;
    kind: StoredPointsLedgerKind;
    actorId: string;
    fromAccountId?: string | null;
    toAccountId?: string | null;
    targetAccountIds?: string[];
    grossAmount: number;
    taxAmount: number;
    netAmount: number;
    itemId?: string | null;
    itemNameZh?: string | null;
    itemNameEn?: string | null;
    customSlot?: PersonalCustomSlot | null;
    note?: string | null;
}

export interface MemberPointsStatementEntry {
    id: string;
    at: number;
    kind: MemberPointsStatementKind;
    direction: 'in' | 'out';
    amount: number;
    actorId: string;
    fromAccountId?: string | null;
    toAccountId?: string | null;
    grossAmount: number;
    taxAmount: number;
    netAmount: number;
    itemId?: string | null;
    itemNameZh?: string | null;
    itemNameEn?: string | null;
    customSlot?: PersonalCustomSlot | null;
    note?: string | null;
}

export interface StoredHonorAuditEvent {
    id: string;
    at: number;
    actorId: string;
    action:
        | 'create_medal'
        | 'update_medal'
        | 'delete_medal'
        | 'grant_medal'
        | 'revoke_medal'
        | 'update_community_config'
        | 'create_shop_item'
        | 'update_shop_item'
        | 'delete_shop_item'
        | 'toggle_builtin_shop_item'
        | 'redeem_custom_title'
        | 'redeem_custom_banner'
        | 'redeem_custom_bubble'
        | 'admin_clear_custom_cosmetics'
        | 'submit_workshop_item'
        | 'update_workshop_item'
        | 'rollback_workshop_item'
        | 'withdraw_workshop_item'
        | 'approve_workshop_item'
        | 'reject_workshop_item'
        | 'transfer_points'
        | 'admin_grant_points';
    medalId: string;
    targetAccountIds?: string[];
    note?: string;
}

interface StoredHonorsFile {
    version: 1;
    updatedAt: number;
    communityConfig: CommunityFeaturesConfig;
    customMedals: Record<string, SpecialMedalDef>;
    customShopItems: Record<string, StoredCustomShopItem>;
    hiddenBuiltinShopItemIds: string[];
    members: Record<string, StoredMemberHonorRecord>;
    pointsLedger: StoredPointsLedgerEntry[];
    auditLog: StoredHonorAuditEvent[];
}

export interface BadgeRaritySummary {
    badgeId: string;
    unlockedCount: number;
    totalMembers: number;
    /** 0..100 rounded to 1 decimal place. */
    rarityPercent: number;
    /** Steam-style rare badge when 0 < rarityPercent <= 15%. */
    isRare: boolean;
}

export interface ResolvedMemberCosmetics {
    frameId: string;
    featuredBadgeId: string | null;
    showcaseBadgeIds: string[];
    titleId: string | null;
    title: ResolvedTitleView | null;
    bannerId: PublicBannerId | null;
    /** Authenticated asset URL when `bannerId` is an uploaded custom shop banner or personal custom banner. */
    bannerAssetUrl: string | null;
    bubbleId: PublicBubbleId | null;
    shellSkinId?: string | null;
    /** Authenticated background artwork URL when `bubbleId` is a custom shop bubble or personal custom bubble. */
    bubbleAssetUrl: string | null;
    /** Authenticated corner sticker URL when `bubbleId` carries an uploaded sticker. */
    bubbleStickerUrl: string | null;
    /** Accent tint for custom image bubbles (`null` for built-in shop skins). */
    bubbleTint: BubbleAccentTint | null;
    /** Readability scrim opacity for custom image bubbles (`null` for built-in shop skins). */
    bubbleScrim: number | null;
}

export interface MemberPointsWallet {
    /** Lifetime cumulative points mirrored from all-time leaderboard score (never reduced by redemptions). */
    earnedPoints: number;
    /** Cumulative Creative Workshop creator royalty points (spendable in shop only; excluded from leaderboard). */
    royaltyPoints: number;
    /** Cumulative admin-granted bonus/starter points (spendable in shop only; excluded from leaderboard). */
    bonusPoints?: number;
    /** Cumulative net points received via member transfers (spendable only; excluded from leaderboard). */
    transferInPoints?: number;
    /** Cumulative gross points sent via member transfers. */
    transferOutPoints?: number;
    /** Cumulative points spent in the Points Shop. */
    spentPoints: number;
    /** Currently spendable balance (`max(0, earnedPoints + royaltyPoints + bonusPoints + transferInPoints - spentPoints - transferOutPoints)`). */
    availablePoints: number;
}

export interface WorkshopRoyaltyEvent {
    creatorAccountId: string;
    royaltyPoints: number;
    itemId: string;
    itemNameZh: string;
    salesCount: number;
}

const MAX_AUDIT_LOG = 500;
const MAX_POINTS_LEDGER = 5000;
const DISABLED_COMMUNITY_FEATURES_CONFIG: Readonly<CommunityFeaturesConfig> = {
    leaderboardEnabled: false,
    excludeAdminsFromLeaderboard: true,
    honorsEnabled: false,
    pointsShopEnabled: false,
    holidayFramesEnabled: false,
    feedbackBoardEnabled: false,
    communityPlazaEnabled: false,
    marketplaceCommentsEnabled: false,
    memberWeeklyQuotaEnabled: false,
};

/**
 * Authoritative server-side timezone offset (`Date#getTimezoneOffset()` convention, e.g. -480 for UTC+8)
 * used exclusively when settling permanent achievements so callers cannot manipulate period boundaries.
 */
export function resolveHonorTzOffsetMinutes(): number {
    const envRaw = process.env.LMC_HONOR_TZ_OFFSET_MINUTES;
    if (envRaw !== undefined && envRaw !== '') {
        const parsed = Number(envRaw);
        if (Number.isInteger(parsed) && parsed >= -840 && parsed <= 840) return parsed;
    }
    const local = new Date().getTimezoneOffset();
    return Number.isFinite(local) ? Math.max(-840, Math.min(840, Math.trunc(local))) : 0;
}

function storeFilePath(): string {
    if (process.env.LMC_MEMBER_HONORS_PATH) return process.env.LMC_MEMBER_HONORS_PATH;
    const dataDir = process.env.DATA_DIR || process.env.LMC_DATA_DIR || './data';
    return join(dataDir, 'lmc-member-honors.json');
}

function defaultCosmetics(): MemberCosmetics {
    return {
        frameId: 'auto',
        featuredBadgeId: null,
        showcaseBadgeIds: [],
        titleId: null,
        bannerId: null,
        bubbleId: null,
    };
}

function emptyMemberRecord(): StoredMemberHonorRecord {
    return {
        achievements: {},
        specialGrants: {},
        highestTierLevel: 1,
        earnedPoints: 0,
        royaltyPoints: 0,
        bonusPoints: 0,
        transferInPoints: 0,
        transferOutPoints: 0,
        spentPoints: 0,
        redeemedItems: {},
        cosmetics: defaultCosmetics(),
    };
}

function defaultCommunityConfig(): CommunityFeaturesConfig {
    return { ...DEFAULT_COMMUNITY_FEATURES_CONFIG };
}

function sanitizeCommunityConfig(raw: unknown): CommunityFeaturesConfig {
    const base = defaultCommunityConfig();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.leaderboardEnabled === 'boolean') base.leaderboardEnabled = obj.leaderboardEnabled;
    if (typeof obj.excludeAdminsFromLeaderboard === 'boolean') base.excludeAdminsFromLeaderboard = obj.excludeAdminsFromLeaderboard;
    if (typeof obj.honorsEnabled === 'boolean') base.honorsEnabled = obj.honorsEnabled;
    if (typeof obj.pointsShopEnabled === 'boolean') base.pointsShopEnabled = obj.pointsShopEnabled;
    if (typeof obj.holidayFramesEnabled === 'boolean') base.holidayFramesEnabled = obj.holidayFramesEnabled;
    if (typeof obj.feedbackBoardEnabled === 'boolean') base.feedbackBoardEnabled = obj.feedbackBoardEnabled;
    if (typeof obj.communityPlazaEnabled === 'boolean') base.communityPlazaEnabled = obj.communityPlazaEnabled;
    if (typeof obj.marketplaceCommentsEnabled === 'boolean') base.marketplaceCommentsEnabled = obj.marketplaceCommentsEnabled;
    if (typeof obj.memberWeeklyQuotaEnabled === 'boolean') base.memberWeeklyQuotaEnabled = obj.memberWeeklyQuotaEnabled;
    return base;
}

function emptyFile(): StoredHonorsFile {
    return {
        version: 1,
        updatedAt: 0,
        communityConfig: defaultCommunityConfig(),
        customMedals: {},
        customShopItems: {},
        hiddenBuiltinShopItemIds: [],
        members: {},
        pointsLedger: [],
        auditLog: [],
    };
}

let cachedFile: { path: string; mtimeMs: number; size: number; data: StoredHonorsFile } | null = null;
let lastKnownGoodCommunityConfig: { path: string; config: CommunityFeaturesConfig } | null = null;

export function resetHonorsStoreCacheForTests(): void {
    cachedFile = null;
    lastKnownGoodCommunityConfig = null;
}

function customShopCosmeticId(kind: PointsShopItemKind, slug: string): string {
    if (kind === 'frame') return `shop:custom_frame_${slug}`;
    if (kind === 'banner') return `banner:custom_${slug}`;
    if (kind === 'shell_skin') return 'shell_skin:custom_' + slug;
    if (kind === 'bubble') return `bubble:custom_${slug}`;
    return `title:shop_custom_${slug}`;
}

function snapshotFromCustomShopItem(item: StoredCustomShopItem): StoredWorkshopSnapshot {
    return {
        nameZh: item.nameZh,
        nameEn: item.nameEn,
        descriptionZh: item.descriptionZh,
        descriptionEn: item.descriptionEn,
        ...(item.kind === 'title' && item.titleZh ? { titleZh: item.titleZh } : {}),
        ...(item.kind === 'title' && item.titleEn ? { titleEn: item.titleEn } : {}),
        ...(item.kind === 'title' ? {
            titlePalette: normalizeTitlePalette(item.titlePalette),
            titleEffect: normalizeTitleEffect(item.titleEffect),
            titleIconPosition: normalizeTitleIconPosition(item.titleIconPosition),
        } : {}),
        badgeTextZh: item.badgeTextZh,
        badgeTextEn: item.badgeTextEn,
        rarityTag: item.rarityTag,
        assetFileName: item.assetFileName,
        stickerAssetFileName: (item.kind === 'bubble' || item.kind === 'shell_skin' || item.kind === 'title') ? item.stickerAssetFileName : null,
        frameScale: item.frameScale,
        frameOffsetY: item.frameOffsetY,
        bubbleTint: item.bubbleTint,
        bubbleScrim: item.bubbleScrim,
        ...skinAssets(item.shellSkinConfig, item.assetFileName, item.stickerAssetFileName),
    };
}

function toPublicSnapshotView(kind: PointsShopItemKind, snap: StoredWorkshopSnapshot): WorkshopRevisionSnapshotView {
    return {
        nameZh: snap.nameZh,
        nameEn: snap.nameEn,
        descriptionZh: snap.descriptionZh,
        descriptionEn: snap.descriptionEn,
        ...(kind === 'title' && snap.titleZh ? { titleZh: snap.titleZh } : {}),
        ...(kind === 'title' && snap.titleEn ? { titleEn: snap.titleEn } : {}),
        ...(kind === 'title' ? {
            titlePalette: normalizeTitlePalette(snap.titlePalette),
            titleEffect: normalizeTitleEffect(snap.titleEffect),
            titleIconPosition: normalizeTitleIconPosition(snap.titleIconPosition),
            stickerAssetUrl: snap.stickerAssetFileName ? shopAssetUrl(snap.stickerAssetFileName) : null,
        } : {}),
        badgeTextZh: snap.badgeTextZh,
        badgeTextEn: snap.badgeTextEn,
        rarityTag: snap.rarityTag,
        ...skinAssets(snap.shellSkinConfig, snap.assetFileName, snap.stickerAssetFileName),
        assetUrl: snap.assetFileName ? shopAssetUrl(snap.assetFileName) : null,
        ...(kind === 'bubble' ? {
            stickerAssetUrl: snap.stickerAssetFileName ? shopAssetUrl(snap.stickerAssetFileName) : null,
            bubbleTint: snap.bubbleTint,
            bubbleScrim: snap.bubbleScrim,
        } : {}),
        frameScale: snap.frameScale,
        frameOffsetY: snap.frameOffsetY,
    };
}

function toPublicPendingRevision(kind: PointsShopItemKind, rev: StoredWorkshopPendingRevision): WorkshopPendingRevisionView {
    return {
        targetVersion: rev.targetVersion,
        submittedAt: rev.submittedAt,
        updatedAt: rev.updatedAt,
        changeNote: rev.changeNote ?? null,
        rolledBackFromVersion: rev.rolledBackFromVersion ?? null,
        reviewStatus: rev.reviewStatus,
        rejectionNote: rev.rejectionNote ?? null,
        reviewedBy: rev.reviewedBy ?? null,
        reviewedAt: rev.reviewedAt ?? null,
        ...toPublicSnapshotView(kind, rev.snapshot),
    };
}

function toPublicWorkshopVersion(kind: PointsShopItemKind, entry: StoredWorkshopVersionEntry): WorkshopVersionView {
    return {
        version: entry.version,
        createdAt: entry.createdAt,
        actorId: entry.actorId,
        actorName: entry.actorName ?? null,
        changeNote: entry.changeNote ?? null,
        rolledBackFromVersion: entry.rolledBackFromVersion ?? null,
        published: entry.published,
        snapshot: toPublicSnapshotView(kind, entry.snapshot),
    };
}

function sanitizeStoredWorkshopSnapshot(kind: PointsShopItemKind, raw: unknown): StoredWorkshopSnapshot | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const nameZh = typeof obj.nameZh === 'string' ? cleanHonorText(obj.nameZh, 32) : '';
    const nameEn = typeof obj.nameEn === 'string' ? cleanHonorText(obj.nameEn, 48) : '';
    if (!nameZh && !nameEn) return null;
    const assetFileName = typeof obj.assetFileName === 'string' && SAFE_SHOP_ASSET_NAME_RE.test(obj.assetFileName)
        ? obj.assetFileName
        : null;
    const stickerAssetFileName = (kind === 'bubble' || kind === 'shell_skin' || kind === 'title') && typeof obj.stickerAssetFileName === 'string' && SAFE_SHOP_ASSET_NAME_RE.test(obj.stickerAssetFileName)
        ? obj.stickerAssetFileName
        : null;
    if ((kind === 'frame' || kind === 'banner') && !assetFileName) return null;
    const skin = kind === 'shell_skin' ? shellSkinSchema.safeParse(obj.shellSkinConfig).data : undefined;
    if (kind === 'shell_skin' && !skin) return null;
    if (kind === 'bubble' && !assetFileName && !stickerAssetFileName) return null;
    const rarityTag: ShopRarityTag = typeof obj.rarityTag === 'string' && SHOP_RARITY_TAG_SET.has(obj.rarityTag)
        ? obj.rarityTag as ShopRarityTag
        : 'featured';
    const titleZh = kind === 'title'
        ? (typeof obj.titleZh === 'string' ? cleanHonorText(obj.titleZh, 20) : '') || (nameZh || nameEn)
        : undefined;
    const titleEn = kind === 'title'
        ? (typeof obj.titleEn === 'string' ? cleanHonorText(obj.titleEn, 32) : '') || (nameEn || nameZh)
        : undefined;
    return {
        nameZh: nameZh || nameEn,
        nameEn: nameEn || nameZh,
        descriptionZh: typeof obj.descriptionZh === 'string' ? cleanHonorText(obj.descriptionZh, 160) : '',
        descriptionEn: typeof obj.descriptionEn === 'string' ? cleanHonorText(obj.descriptionEn, 200) : '',
        ...(titleZh ? { titleZh } : {}),
        ...(titleEn ? { titleEn } : {}),
        ...(kind === 'title' ? {
            titlePalette: normalizeTitlePalette(obj.titlePalette),
            titleEffect: normalizeTitleEffect(obj.titleEffect),
            titleIconPosition: normalizeTitleIconPosition(obj.titleIconPosition),
        } : {}),
        badgeTextZh: typeof obj.badgeTextZh === 'string' ? cleanHonorText(obj.badgeTextZh, 16) || null : null,
        badgeTextEn: typeof obj.badgeTextEn === 'string' ? cleanHonorText(obj.badgeTextEn, 24) || null : null,
        rarityTag,
        assetFileName,
        stickerAssetFileName,
        frameScale: clampFrameScale(obj.frameScale),
        frameOffsetY: clampFrameOffsetY(obj.frameOffsetY),
        bubbleTint: normalizeBubbleTint(obj.bubbleTint),
        bubbleScrim: clampBubbleScrim(obj.bubbleScrim),
        ...skinAssets(skin, assetFileName, stickerAssetFileName),
    };
}

function ensureWorkshopVersionHistory(item: StoredCustomShopItem): StoredWorkshopVersionEntry[] {
    if (Array.isArray(item.versions) && item.versions.length > 0) {
        return item.versions.map((entry) => ({
            ...entry,
            snapshot: { ...entry.snapshot },
        }));
    }
    const baseVersion = typeof item.version === 'number' && Number.isInteger(item.version) && item.version >= 1
        ? item.version
        : 1;
    return [{
        version: baseVersion,
        createdAt: item.createdAt || item.updatedAt || 0,
        actorId: item.creatorAccountId ?? item.createdBy ?? 'creator',
        actorName: null,
        changeNote: item.latestChangeNote ?? null,
        rolledBackFromVersion: null,
        published: item.reviewStatus === 'published',
        snapshot: snapshotFromCustomShopItem(item),
    }];
}

function appendWorkshopVersion(
    history: readonly StoredWorkshopVersionEntry[],
    entry: StoredWorkshopVersionEntry,
): StoredWorkshopVersionEntry[] {
    const filtered = history.filter((v) => v.version !== entry.version);
    const next = [...filtered, entry].sort((a, b) => a.version - b.version);
    return next.length > WORKSHOP_MAX_VERSION_HISTORY
        ? next.slice(-WORKSHOP_MAX_VERSION_HISTORY)
        : next;
}

function collectCustomItemAssetNames(item: StoredCustomShopItem): string[] {
    const out: string[] = [];
    if (item.assetFileName) out.push(item.assetFileName);
    if (item.stickerAssetFileName) out.push(item.stickerAssetFileName);
    if (item.pendingRevision?.snapshot.assetFileName) out.push(item.pendingRevision.snapshot.assetFileName);
    if (item.pendingRevision?.snapshot.stickerAssetFileName) out.push(item.pendingRevision.snapshot.stickerAssetFileName);
    if (Array.isArray(item.versions)) {
        for (const v of item.versions) {
            if (v.snapshot.assetFileName) out.push(v.snapshot.assetFileName);
            if (v.snapshot.stickerAssetFileName) out.push(v.snapshot.stickerAssetFileName);
        }
    }
    return out;
}

function collectAllReferencedShopAssets(state: StoredHonorsFile): Set<string> {
    const refs = new Set<string>();
    for (const item of Object.values(state.customShopItems)) {
        for (const name of collectCustomItemAssetNames(item)) refs.add(name);
    }
    for (const member of Object.values(state.members)) {
        if (member.customTitle?.stickerAssetFileName) refs.add(member.customTitle.stickerAssetFileName);
        if (member.customBanner?.assetFileName) refs.add(member.customBanner.assetFileName);
        if (member.customBubble?.assetFileName) refs.add(member.customBubble.assetFileName);
        if (member.customBubble?.stickerAssetFileName) refs.add(member.customBubble.stickerAssetFileName);
    }
    return refs;
}

function unlinkUnreferencedShopAssets(state: StoredHonorsFile, candidates: Iterable<string | null | undefined>): void {
    const refs = collectAllReferencedShopAssets(state);
    const seen = new Set<string>();
    for (const name of candidates) {
        if (!name || seen.has(name) || refs.has(name)) continue;
        seen.add(name);
        unlinkShopAssetFile(name);
    }
}

function sanitizeStoredCustomShopItem(id: string, raw: unknown): StoredCustomShopItem | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!SAFE_CUSTOM_SHOP_ITEM_ID_RE.test(id)) return null;
    const slug = id.slice('shop_item:custom_'.length);
    if (!SAFE_MEDAL_SLUG_RE.test(slug)) return null;
    const obj = raw as Record<string, unknown>;
    const kind: PointsShopItemKind | null = obj.kind === 'frame' || obj.kind === 'banner' || obj.kind === 'title' || obj.kind === 'bubble' || obj.kind === 'shell_skin'
        ? obj.kind
        : null;
    if (!kind) return null;
    const nameZh = typeof obj.nameZh === 'string' ? cleanHonorText(obj.nameZh, 32) : '';
    const nameEn = typeof obj.nameEn === 'string' ? cleanHonorText(obj.nameEn, 48) : '';
    if (!nameZh && !nameEn) return null;
    const cost = typeof obj.cost === 'number' && Number.isFinite(obj.cost)
        ? Math.max(0, Math.min(MAX_SHOP_ITEM_COST, Math.floor(obj.cost)))
        : 200;
    const assetFileName = typeof obj.assetFileName === 'string' && SAFE_SHOP_ASSET_NAME_RE.test(obj.assetFileName)
        ? obj.assetFileName
        : null;
    const stickerAssetFileName = typeof obj.stickerAssetFileName === 'string' && SAFE_SHOP_ASSET_NAME_RE.test(obj.stickerAssetFileName)
        ? obj.stickerAssetFileName
        : null;
    if ((kind === 'frame' || kind === 'banner') && !assetFileName) return null;
    const skin = kind === 'shell_skin' ? shellSkinSchema.safeParse(obj.shellSkinConfig).data : undefined;
    if (kind === 'shell_skin' && !skin) return null;
    if (kind === 'bubble' && !assetFileName && !stickerAssetFileName) return null;
    const rarityTag: ShopRarityTag = typeof obj.rarityTag === 'string' && SHOP_RARITY_TAG_SET.has(obj.rarityTag)
        ? obj.rarityTag as ShopRarityTag
        : 'featured';
    const badgeTextZh = typeof obj.badgeTextZh === 'string' ? cleanHonorText(obj.badgeTextZh, 16) || null : null;
    const badgeTextEn = typeof obj.badgeTextEn === 'string' ? cleanHonorText(obj.badgeTextEn, 24) || null : null;
    const titleZh = kind === 'title'
        ? (typeof obj.titleZh === 'string' ? cleanHonorText(obj.titleZh, 20) : '') || (nameZh || nameEn)
        : undefined;
    const titleEn = kind === 'title'
        ? (typeof obj.titleEn === 'string' ? cleanHonorText(obj.titleEn, 32) : '') || (nameEn || nameZh)
        : undefined;
    const source: CustomShopItemSource = obj.source === 'workshop' ? 'workshop' : 'admin';
    const creatorAccountId = source === 'workshop' && typeof obj.creatorAccountId === 'string' && obj.creatorAccountId.trim()
        ? obj.creatorAccountId.trim()
        : (source === 'workshop' && typeof obj.createdBy === 'string' && obj.createdBy.trim() ? obj.createdBy.trim() : null);
    if (source === 'workshop' && !creatorAccountId) return null;
    const reviewStatus: WorkshopReviewStatus = source === 'workshop'
        ? (obj.reviewStatus === 'pending' || obj.reviewStatus === 'rejected' || obj.reviewStatus === 'published'
            ? obj.reviewStatus
            : 'pending')
        : 'published';
    const rejectionNote = typeof obj.rejectionNote === 'string' ? cleanHonorText(obj.rejectionNote, 200) || null : null;
    const reviewedBy = typeof obj.reviewedBy === 'string' && obj.reviewedBy.trim() ? obj.reviewedBy.trim() : null;
    const reviewedAt = typeof obj.reviewedAt === 'number' && Number.isFinite(obj.reviewedAt) && obj.reviewedAt >= 0
        ? Math.floor(obj.reviewedAt)
        : null;
    const royaltyRate = source === 'workshop'
        ? (typeof obj.royaltyRate === 'number' && Number.isFinite(obj.royaltyRate) && obj.royaltyRate >= 0 && obj.royaltyRate <= 0.5
            ? Math.round(obj.royaltyRate * 100) / 100
            : WORKSHOP_ROYALTY_RATE)
        : 0;
    const salesCount = typeof obj.salesCount === 'number' && Number.isFinite(obj.salesCount) && obj.salesCount >= 0
        ? Math.floor(obj.salesCount)
        : 0;
    const totalRoyaltyPaid = typeof obj.totalRoyaltyPaid === 'number' && Number.isFinite(obj.totalRoyaltyPaid) && obj.totalRoyaltyPaid >= 0
        ? Math.floor(obj.totalRoyaltyPaid)
        : 0;
    const version = source === 'workshop' && typeof obj.version === 'number' && Number.isInteger(obj.version) && obj.version >= 1
        ? obj.version
        : (source === 'workshop' ? 1 : undefined);
    const latestChangeNote = source === 'workshop' && typeof obj.latestChangeNote === 'string'
        ? cleanHonorText(obj.latestChangeNote, 160) || null
        : null;
    let versions: StoredWorkshopVersionEntry[] | undefined;
    if (source === 'workshop' && Array.isArray(obj.versions)) {
        const cleanVersions: StoredWorkshopVersionEntry[] = [];
        for (const rawEntry of obj.versions) {
            if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
            const ve = rawEntry as Record<string, unknown>;
            const vNum = typeof ve.version === 'number' && Number.isInteger(ve.version) && ve.version >= 1 ? ve.version : 0;
            if (!vNum) continue;
            const snap = sanitizeStoredWorkshopSnapshot(kind, ve.snapshot);
            if (!snap) continue;
            cleanVersions.push({
                version: vNum,
                createdAt: typeof ve.createdAt === 'number' && Number.isFinite(ve.createdAt) && ve.createdAt >= 0 ? Math.floor(ve.createdAt) : 0,
                actorId: typeof ve.actorId === 'string' && ve.actorId.trim() ? ve.actorId.trim() : (creatorAccountId ?? 'creator'),
                actorName: typeof ve.actorName === 'string' ? cleanHonorText(ve.actorName, 48) || null : null,
                changeNote: typeof ve.changeNote === 'string' ? cleanHonorText(ve.changeNote, 160) || null : null,
                rolledBackFromVersion: typeof ve.rolledBackFromVersion === 'number' && Number.isInteger(ve.rolledBackFromVersion) && ve.rolledBackFromVersion >= 1
                    ? ve.rolledBackFromVersion
                    : null,
                published: ve.published === true,
                snapshot: snap,
            });
        }
        if (cleanVersions.length > 0) {
            versions = cleanVersions.sort((a, b) => a.version - b.version).slice(-WORKSHOP_MAX_VERSION_HISTORY);
        }
    }
    let pendingRevision: StoredWorkshopPendingRevision | null = null;
    if (source === 'workshop' && reviewStatus === 'published' && obj.pendingRevision && typeof obj.pendingRevision === 'object' && !Array.isArray(obj.pendingRevision)) {
        const pr = obj.pendingRevision as Record<string, unknown>;
        const snap = sanitizeStoredWorkshopSnapshot(kind, pr.snapshot);
        const targetVersion = typeof pr.targetVersion === 'number' && Number.isInteger(pr.targetVersion) && pr.targetVersion >= 2
            ? pr.targetVersion
            : ((version ?? 1) + 1);
        if (snap) {
            const prSubmittedAt = typeof pr.submittedAt === 'number' && Number.isFinite(pr.submittedAt) && pr.submittedAt >= 0
                ? Math.floor(pr.submittedAt)
                : 0;
            const prUpdatedAt = typeof pr.updatedAt === 'number' && Number.isFinite(pr.updatedAt) && pr.updatedAt >= 0
                ? Math.floor(pr.updatedAt)
                : prSubmittedAt;
            pendingRevision = {
                targetVersion,
                submittedAt: prSubmittedAt,
                updatedAt: prUpdatedAt,
                changeNote: typeof pr.changeNote === 'string' ? cleanHonorText(pr.changeNote, 160) || null : null,
                rolledBackFromVersion: typeof pr.rolledBackFromVersion === 'number' && Number.isInteger(pr.rolledBackFromVersion) && pr.rolledBackFromVersion >= 1
                    ? pr.rolledBackFromVersion
                    : null,
                reviewStatus: pr.reviewStatus === 'rejected' ? 'rejected' : 'pending',
                rejectionNote: typeof pr.rejectionNote === 'string' ? cleanHonorText(pr.rejectionNote, 200) || null : null,
                reviewedBy: typeof pr.reviewedBy === 'string' && pr.reviewedBy.trim() ? pr.reviewedBy.trim() : null,
                reviewedAt: typeof pr.reviewedAt === 'number' && Number.isFinite(pr.reviewedAt) && pr.reviewedAt >= 0
                    ? Math.floor(pr.reviewedAt)
                    : null,
                snapshot: snap,
            };
        }
    }
    return {
        id: id as `shop_item:custom_${string}`,
        slug,
        kind,
        cost,
        nameZh: nameZh || nameEn,
        nameEn: nameEn || nameZh,
        descriptionZh: typeof obj.descriptionZh === 'string' ? cleanHonorText(obj.descriptionZh, 160) : '',
        descriptionEn: typeof obj.descriptionEn === 'string' ? cleanHonorText(obj.descriptionEn, 200) : '',
        cosmeticId: customShopCosmeticId(kind, slug),
        ...(titleZh ? { titleZh } : {}),
        ...(titleEn ? { titleEn } : {}),
        ...(kind === 'title' ? {
            titlePalette: normalizeTitlePalette(obj.titlePalette),
            titleEffect: normalizeTitleEffect(obj.titleEffect),
            titleIconPosition: normalizeTitleIconPosition(obj.titleIconPosition),
        } : {}),
        badgeTextZh,
        badgeTextEn,
        rarityTag,
        assetFileName,
        stickerAssetFileName: (kind === 'bubble' || kind === 'shell_skin' || kind === 'title') ? stickerAssetFileName : null,
        frameScale: clampFrameScale(obj.frameScale),
        frameOffsetY: clampFrameOffsetY(obj.frameOffsetY),
        bubbleTint: normalizeBubbleTint(obj.bubbleTint),
        bubbleScrim: clampBubbleScrim(obj.bubbleScrim),
        ...skinAssets(skin, assetFileName, stickerAssetFileName),
        hidden: source === 'workshop' && reviewStatus !== 'published' ? true : obj.hidden === true,
        sortOrder: typeof obj.sortOrder === 'number' && Number.isFinite(obj.sortOrder)
            ? Math.max(-1000, Math.min(10000, Math.floor(obj.sortOrder)))
            : 100,
        createdAt: typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? Math.floor(obj.createdAt) : 0,
        updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) && obj.updatedAt >= 0
            ? Math.floor(obj.updatedAt)
            : (typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? Math.floor(obj.createdAt) : 0),
        createdBy: typeof obj.createdBy === 'string' && obj.createdBy.trim() ? obj.createdBy.trim() : null,
        source,
        creatorAccountId,
        reviewStatus,
        rejectionNote,
        reviewedBy,
        reviewedAt,
        royaltyRate,
        salesCount,
        totalRoyaltyPaid,
        ...(source === 'workshop' ? {
            version: version ?? 1,
            latestChangeNote,
            ...(versions ? { versions } : {}),
            ...(pendingRevision ? { pendingRevision } : {}),
        } : {}),
    };
}

function toPublicCustomShopItem(
    stored: StoredCustomShopItem,
    opts?: { includeTotalRoyalty?: boolean; includeDraftState?: boolean },
): PointsShopItemDef {
    const source: 'admin' | 'workshop' = stored.source === 'workshop' ? 'workshop' : 'admin';
    const royaltyRate = source === 'workshop' ? (stored.royaltyRate ?? WORKSHOP_ROYALTY_RATE) : 0;
    const includeDraftState = Boolean(opts?.includeDraftState);
    let versionMeta: Partial<PointsShopItemDef> = {};
    if (source === 'workshop') {
        const history = ensureWorkshopVersionHistory(stored);
        const visibleHistory = includeDraftState ? history : history.filter((v) => v.published);
        const publishedLatest = [...history].reverse().find((v) => v.published) ?? null;
        versionMeta = {
            version: stored.version ?? 1,
            versionCount: Math.max(1, visibleHistory.length),
            latestChangeNote: includeDraftState
                ? (stored.latestChangeNote ?? null)
                : (publishedLatest?.changeNote ?? null),
            ...(includeDraftState ? {
                hasPendingRevision: Boolean(stored.pendingRevision),
                pendingRevision: stored.pendingRevision ? toPublicPendingRevision(stored.kind, stored.pendingRevision) : null,
            } : {}),
        };
    }
    return {
        id: stored.id,
        kind: stored.kind,
        cost: stored.cost,
        nameZh: stored.nameZh,
        nameEn: stored.nameEn,
        descriptionZh: stored.descriptionZh,
        descriptionEn: stored.descriptionEn,
        cosmeticId: stored.cosmeticId,
        ...(stored.titleZh ? { titleZh: stored.titleZh } : {}),
        ...(stored.titleEn ? { titleEn: stored.titleEn } : {}),
        ...(stored.kind === 'title' ? {
            titlePalette: normalizeTitlePalette(stored.titlePalette),
            titleEffect: normalizeTitleEffect(stored.titleEffect),
            titleIconPosition: normalizeTitleIconPosition(stored.titleIconPosition),
            stickerAssetUrl: stored.stickerAssetFileName ? shopAssetUrl(stored.stickerAssetFileName) : null,
        } : {}),
        custom: true,
        source,
        creatorAccountId: source === 'workshop' ? (stored.creatorAccountId ?? stored.createdBy ?? null) : null,
        reviewStatus: source === 'workshop' ? (stored.reviewStatus ?? 'pending') : 'published',
        rejectionNote: source === 'workshop' ? (stored.rejectionNote ?? null) : null,
        ...versionMeta,
        royaltyRate,
        royaltyPerSale: source === 'workshop' ? computeWorkshopRoyalty(stored.cost, royaltyRate) : 0,
        salesCount: source === 'workshop' ? Math.max(0, Math.floor(stored.salesCount ?? 0)) : 0,
        ...(opts?.includeTotalRoyalty && source === 'workshop'
            ? { totalRoyaltyPaid: Math.max(0, Math.floor(stored.totalRoyaltyPaid ?? 0)) }
            : {}),
        badgeTextZh: stored.badgeTextZh,
        badgeTextEn: stored.badgeTextEn,
        rarityTag: stored.rarityTag,
        ...skinAssets(stored.shellSkinConfig, stored.assetFileName, stored.stickerAssetFileName),
        assetUrl: stored.assetFileName ? shopAssetUrl(stored.assetFileName) : null,
        ...(stored.kind === 'bubble' ? {
            stickerAssetUrl: stored.stickerAssetFileName ? shopAssetUrl(stored.stickerAssetFileName) : null,
            bubbleTint: stored.bubbleTint,
            bubbleScrim: stored.bubbleScrim,
        } : {}),
        frameScale: stored.frameScale,
        frameOffsetY: stored.frameOffsetY,
        hidden: stored.hidden,
        sortOrder: stored.sortOrder,
        createdAt: stored.createdAt,
        updatedAt: stored.updatedAt ?? stored.createdAt,
        createdBy: stored.createdBy,
    };
}

function sanitizeStoredSpecialMedal(id: string, raw: unknown): SpecialMedalDef | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (!id.startsWith('special:') || BUILTIN_SPECIAL_MEDAL_IDS.has(id)) return null;
    const slug = id.slice('special:'.length);
    if (!SAFE_MEDAL_SLUG_RE.test(slug)) return null;
    const obj = raw as Record<string, unknown>;
    const nameZh = typeof obj.nameZh === 'string' ? cleanHonorText(obj.nameZh, 32) : '';
    const nameEn = typeof obj.nameEn === 'string' ? cleanHonorText(obj.nameEn, 48) : '';
    if (!nameZh && !nameEn) return null;
    const category = typeof obj.category === 'string' && SPECIAL_MEDAL_CATEGORY_SET.has(obj.category)
        ? obj.category as SpecialMedalCategory
        : 'special';
    const icon = typeof obj.icon === 'string' && SPECIAL_MEDAL_ICON_SET.has(obj.icon)
        ? obj.icon as SpecialMedalIcon
        : 'sparkles';
    const style = typeof obj.style === 'string' && SPECIAL_MEDAL_STYLE_SET.has(obj.style)
        ? obj.style as SpecialMedalStyle
        : 'champagne_gold';
    const grantsFrameId = typeof obj.grantsFrameId === 'string' && HONOR_FRAME_ID_SET.has(obj.grantsFrameId)
        ? obj.grantsFrameId as HonorFrameId
        : null;
    const titleZh = typeof obj.titleZh === 'string' ? cleanHonorText(obj.titleZh, 20) || null : null;
    const titleEn = typeof obj.titleEn === 'string' ? cleanHonorText(obj.titleEn, 32) || null : null;
    return {
        id: id as `special:${string}`,
        slug,
        builtIn: false,
        category,
        icon,
        style,
        nameZh: nameZh || nameEn,
        nameEn: nameEn || nameZh,
        descriptionZh: typeof obj.descriptionZh === 'string' ? cleanHonorText(obj.descriptionZh, 160) : '',
        descriptionEn: typeof obj.descriptionEn === 'string' ? cleanHonorText(obj.descriptionEn, 200) : '',
        grantsFrameId,
        titleZh,
        titleEn,
        createdAt: typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? Math.floor(obj.createdAt) : 0,
        createdBy: typeof obj.createdBy === 'string' && obj.createdBy.trim() ? obj.createdBy.trim() : null,
    };
}

function sanitizeStoredMember(raw: unknown): StoredMemberHonorRecord {
    const base = emptyMemberRecord();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
    const obj = raw as Record<string, unknown>;
    if (obj.achievements && typeof obj.achievements === 'object' && !Array.isArray(obj.achievements)) {
        for (const [badgeId, value] of Object.entries(obj.achievements as Record<string, unknown>)) {
            if (!badgeId.startsWith('ach:') || badgeId.length > 64 || !value || typeof value !== 'object') continue;
            const rec = value as Record<string, unknown>;
            const unlockedAt = typeof rec.unlockedAt === 'number' && Number.isFinite(rec.unlockedAt) && rec.unlockedAt >= 0
                ? Math.floor(rec.unlockedAt)
                : 0;
            const context = typeof rec.context === 'string' ? cleanHonorText(rec.context, 80) : undefined;
            base.achievements[badgeId] = context ? { unlockedAt, context } : { unlockedAt };
        }
    }
    if (obj.specialGrants && typeof obj.specialGrants === 'object' && !Array.isArray(obj.specialGrants)) {
        for (const [medalId, value] of Object.entries(obj.specialGrants as Record<string, unknown>)) {
            if (!medalId.startsWith('special:') || !value || typeof value !== 'object') continue;
            const rec = value as Record<string, unknown>;
            const grantedAt = typeof rec.grantedAt === 'number' && Number.isFinite(rec.grantedAt) && rec.grantedAt >= 0
                ? Math.floor(rec.grantedAt)
                : 0;
            const grantedBy = typeof rec.grantedBy === 'string' && rec.grantedBy.trim() ? rec.grantedBy.trim() : 'admin';
            const note = typeof rec.note === 'string' ? cleanHonorText(rec.note, 160) : undefined;
            base.specialGrants[medalId] = note ? { grantedAt, grantedBy, note } : { grantedAt, grantedBy };
        }
    }
    if (typeof obj.highestTierLevel === 'number' && Number.isFinite(obj.highestTierLevel)) {
        base.highestTierLevel = Math.max(1, Math.min(5, Math.floor(obj.highestTierLevel)));
    }
    if (typeof obj.earnedPoints === 'number' && Number.isFinite(obj.earnedPoints) && obj.earnedPoints > 0) {
        base.earnedPoints = Math.floor(obj.earnedPoints);
    }
    if (typeof obj.royaltyPoints === 'number' && Number.isFinite(obj.royaltyPoints) && obj.royaltyPoints > 0) {
        base.royaltyPoints = Math.floor(obj.royaltyPoints);
    }
    if (typeof obj.bonusPoints === 'number' && Number.isFinite(obj.bonusPoints) && obj.bonusPoints > 0) {
        base.bonusPoints = Math.floor(obj.bonusPoints);
    }
    if (typeof obj.transferInPoints === 'number' && Number.isFinite(obj.transferInPoints) && obj.transferInPoints > 0) {
        base.transferInPoints = Math.floor(obj.transferInPoints);
    }
    if (typeof obj.transferOutPoints === 'number' && Number.isFinite(obj.transferOutPoints) && obj.transferOutPoints > 0) {
        base.transferOutPoints = Math.floor(obj.transferOutPoints);
    }
    let recomputedSpent = 0;
    if (obj.redeemedItems && typeof obj.redeemedItems === 'object' && !Array.isArray(obj.redeemedItems)) {
        for (const [itemId, value] of Object.entries(obj.redeemedItems as Record<string, unknown>)) {
            if (!itemId.startsWith('shop_item:') || itemId.length > 80 || !value || typeof value !== 'object') continue;
            const rec = value as Record<string, unknown>;
            const redeemedAt = typeof rec.redeemedAt === 'number' && Number.isFinite(rec.redeemedAt) && rec.redeemedAt >= 0
                ? Math.floor(rec.redeemedAt)
                : 0;
            const cost = typeof rec.cost === 'number' && Number.isFinite(rec.cost) && rec.cost >= 0
                ? Math.floor(rec.cost)
                : (POINTS_SHOP_ITEM_BY_ID.get(itemId)?.cost ?? 0);
            const royaltyPaid = typeof rec.royaltyPaid === 'number' && Number.isFinite(rec.royaltyPaid) && rec.royaltyPaid > 0
                ? Math.floor(rec.royaltyPaid)
                : undefined;
            const royaltyRecipientId = typeof rec.royaltyRecipientId === 'string' && rec.royaltyRecipientId.trim()
                ? rec.royaltyRecipientId.trim()
                : undefined;
            const isCreatorGrant = rec.isCreatorGrant === true ? true : undefined;
            base.redeemedItems[itemId] = {
                redeemedAt,
                cost,
                ...(royaltyPaid !== undefined ? { royaltyPaid } : {}),
                ...(royaltyRecipientId !== undefined ? { royaltyRecipientId } : {}),
                ...(isCreatorGrant ? { isCreatorGrant: true } : {}),
            };
            recomputedSpent += cost;
        }
    }
    base.spentPoints = typeof obj.spentPoints === 'number' && Number.isFinite(obj.spentPoints) && obj.spentPoints >= recomputedSpent
        ? Math.floor(obj.spentPoints)
        : recomputedSpent;

    if (obj.customTitle && typeof obj.customTitle === 'object' && !Array.isArray(obj.customTitle)) {
        const ct = obj.customTitle as Record<string, unknown>;
        const text = typeof ct.text === 'string' ? cleanHonorText(ct.text, LEGACY_CUSTOM_MEMBER_TITLE_MAX_LEN) : '';
        if (text.length >= CUSTOM_MEMBER_TITLE_MIN_LEN) {
            const stickerAssetFileName = typeof ct.stickerAssetFileName === 'string' && SAFE_SHOP_ASSET_NAME_RE.test(ct.stickerAssetFileName)
                ? ct.stickerAssetFileName
                : null;
            base.customTitle = {
                text,
                palette: normalizeTitlePalette(ct.palette),
                effect: normalizeTitleEffect(ct.effect),
                iconPosition: normalizeTitleIconPosition(ct.iconPosition),
                stickerAssetFileName,
                updatedAt: typeof ct.updatedAt === 'number' && Number.isFinite(ct.updatedAt) && ct.updatedAt >= 0
                    ? Math.floor(ct.updatedAt)
                    : 0,
            };
        }
    }
    if (obj.customBanner && typeof obj.customBanner === 'object' && !Array.isArray(obj.customBanner)) {
        const cb = obj.customBanner as Record<string, unknown>;
        if (typeof cb.assetFileName === 'string' && SAFE_SHOP_ASSET_NAME_RE.test(cb.assetFileName)) {
            base.customBanner = {
                assetFileName: cb.assetFileName,
                updatedAt: typeof cb.updatedAt === 'number' && Number.isFinite(cb.updatedAt) && cb.updatedAt >= 0
                    ? Math.floor(cb.updatedAt)
                    : 0,
            };
        }
    }
    if (obj.customBubble && typeof obj.customBubble === 'object' && !Array.isArray(obj.customBubble)) {
        const cu = obj.customBubble as Record<string, unknown>;
        const assetFileName = typeof cu.assetFileName === 'string' && SAFE_SHOP_ASSET_NAME_RE.test(cu.assetFileName)
            ? cu.assetFileName
            : null;
        const stickerAssetFileName = typeof cu.stickerAssetFileName === 'string' && SAFE_SHOP_ASSET_NAME_RE.test(cu.stickerAssetFileName)
            ? cu.stickerAssetFileName
            : null;
        if (assetFileName || stickerAssetFileName) {
            base.customBubble = {
                assetFileName,
                stickerAssetFileName,
                tint: normalizeBubbleTint(cu.tint),
                scrim: clampBubbleScrim(cu.scrim),
                updatedAt: typeof cu.updatedAt === 'number' && Number.isFinite(cu.updatedAt) && cu.updatedAt >= 0
                    ? Math.floor(cu.updatedAt)
                    : 0,
            };
        }
    }

    if (obj.cosmetics && typeof obj.cosmetics === 'object' && !Array.isArray(obj.cosmetics)) {
        const c = obj.cosmetics as Record<string, unknown>;
        base.cosmetics.frameId = typeof c.frameId === 'string' && isValidPublicFrameId(c.frameId) ? c.frameId : 'auto';
        base.cosmetics.featuredBadgeId = typeof c.featuredBadgeId === 'string' && c.featuredBadgeId.trim()
            ? c.featuredBadgeId.trim()
            : null;
        if (Array.isArray(c.showcaseBadgeIds)) {
            const seen = new Set<string>();
            for (const entry of c.showcaseBadgeIds) {
                if (typeof entry === 'string' && entry.trim() && !seen.has(entry.trim())) {
                    seen.add(entry.trim());
                    base.cosmetics.showcaseBadgeIds.push(entry.trim());
                    if (base.cosmetics.showcaseBadgeIds.length >= MAX_SHOWCASE_BADGES) break;
                }
            }
        }
        base.cosmetics.titleId = typeof c.titleId === 'string' && c.titleId.trim() ? c.titleId.trim() : null;
        base.cosmetics.bannerId = typeof c.bannerId === 'string' && isValidBannerId(c.bannerId) ? c.bannerId : null;
        if (typeof c.shellSkinId === 'string' && /^shell_skin:custom_[a-z0-9_-]{2,40}$/.test(c.shellSkinId))
            base.cosmetics.shellSkinId = c.shellSkinId;
        base.cosmetics.bubbleId = typeof c.bubbleId === 'string' && isValidBubbleId(c.bubbleId) ? c.bubbleId : null;
    }
    return base;
}

function readStrict(): StoredHonorsFile {
    const path = storeFilePath();
    if (!existsSync(path)) {
        cachedFile = null;
        return emptyFile();
    }
    const st = statSync(path);
    if (cachedFile && cachedFile.path === path && cachedFile.mtimeMs === st.mtimeMs && cachedFile.size === st.size) {
        return cachedFile.data;
    }
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
        cachedFile = null;
        throw new Error('Invalid member honors store');
    }
    const file = emptyFile();
    file.updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0;
    file.communityConfig = sanitizeCommunityConfig(parsed.communityConfig);
    if (parsed.customMedals && typeof parsed.customMedals === 'object' && !Array.isArray(parsed.customMedals)) {
        for (const [id, raw] of Object.entries(parsed.customMedals as Record<string, unknown>)) {
            const clean = sanitizeStoredSpecialMedal(id, raw);
            if (clean) file.customMedals[clean.id] = clean;
        }
    }
    if (parsed.customShopItems && typeof parsed.customShopItems === 'object' && !Array.isArray(parsed.customShopItems)) {
        for (const [id, raw] of Object.entries(parsed.customShopItems as Record<string, unknown>)) {
            const clean = sanitizeStoredCustomShopItem(id, raw);
            if (clean) file.customShopItems[clean.id] = clean;
        }
    }
    if (Array.isArray(parsed.hiddenBuiltinShopItemIds)) {
        const seenHidden = new Set<string>();
        for (const entry of parsed.hiddenBuiltinShopItemIds) {
            if (typeof entry === 'string' && POINTS_SHOP_ITEM_BY_ID.has(entry) && !seenHidden.has(entry)) {
                seenHidden.add(entry);
                file.hiddenBuiltinShopItemIds.push(entry);
            }
        }
    }
    if (parsed.members && typeof parsed.members === 'object' && !Array.isArray(parsed.members)) {
        for (const [accountId, raw] of Object.entries(parsed.members as Record<string, unknown>)) {
            if (!accountId.trim()) continue;
            file.members[accountId] = sanitizeStoredMember(raw);
        }
    }
    if (Array.isArray(parsed.pointsLedger)) {
        const cleanLedger: StoredPointsLedgerEntry[] = [];
        for (const rawEntry of parsed.pointsLedger) {
            if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
            const e = rawEntry as Record<string, unknown>;
            const kind: StoredPointsLedgerKind | null = (
                e.kind === 'transfer'
                || e.kind === 'admin_grant'
                || e.kind === 'shop_refund'
                || e.kind === 'royalty_clawback'
                || e.kind === 'shop_redeem'
                || e.kind === 'workshop_royalty'
                || e.kind === 'personal_custom'
            ) ? e.kind : null;
            if (!kind || typeof e.id !== 'string' || !e.id.trim() || typeof e.actorId !== 'string' || !e.actorId.trim()) continue;
            const grossAmount = typeof e.grossAmount === 'number' && Number.isFinite(e.grossAmount) && e.grossAmount > 0 ? Math.floor(e.grossAmount) : 0;
            const taxAmount = typeof e.taxAmount === 'number' && Number.isFinite(e.taxAmount) && e.taxAmount >= 0 ? Math.floor(e.taxAmount) : 0;
            const netAmount = typeof e.netAmount === 'number' && Number.isFinite(e.netAmount) && e.netAmount >= 0 ? Math.floor(e.netAmount) : Math.max(0, grossAmount - taxAmount);
            if (grossAmount <= 0) continue;
            const itemId = typeof e.itemId === 'string' && e.itemId.trim() ? e.itemId.trim().slice(0, 120) : undefined;
            const itemNameZh = typeof e.itemNameZh === 'string' && cleanHonorText(e.itemNameZh, 80) ? cleanHonorText(e.itemNameZh, 80) : undefined;
            const itemNameEn = typeof e.itemNameEn === 'string' && cleanHonorText(e.itemNameEn, 80) ? cleanHonorText(e.itemNameEn, 80) : undefined;
            const customSlot: PersonalCustomSlot | undefined = (e.customSlot === 'title' || e.customSlot === 'banner' || e.customSlot === 'bubble')
                ? e.customSlot
                : undefined;
            cleanLedger.push({
                id: e.id.trim(),
                at: typeof e.at === 'number' && Number.isFinite(e.at) && e.at >= 0 ? Math.floor(e.at) : 0,
                kind,
                actorId: e.actorId.trim(),
                ...(typeof e.fromAccountId === 'string' && e.fromAccountId.trim() ? { fromAccountId: e.fromAccountId.trim() } : {}),
                ...(typeof e.toAccountId === 'string' && e.toAccountId.trim() ? { toAccountId: e.toAccountId.trim() } : {}),
                ...(Array.isArray(e.targetAccountIds) ? { targetAccountIds: e.targetAccountIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()) } : {}),
                grossAmount,
                taxAmount,
                netAmount,
                ...(itemId ? { itemId } : {}),
                ...(itemNameZh ? { itemNameZh } : {}),
                ...(itemNameEn ? { itemNameEn } : {}),
                ...(customSlot ? { customSlot } : {}),
                ...(typeof e.note === 'string' && cleanHonorText(e.note, 120) ? { note: cleanHonorText(e.note, 120) } : {}),
            });
        }
        file.pointsLedger = cleanLedger.slice(-MAX_POINTS_LEDGER);
    }
    if (Array.isArray(parsed.auditLog)) {
        file.auditLog = parsed.auditLog
            .filter((ev: unknown): ev is StoredHonorAuditEvent =>
                Boolean(ev && typeof ev === 'object' && typeof (ev as StoredHonorAuditEvent).id === 'string'
                    && typeof (ev as StoredHonorAuditEvent).medalId === 'string'))
            .slice(-MAX_AUDIT_LOG);
    }
    cachedFile = { path, mtimeMs: st.mtimeMs, size: st.size, data: file };
    lastKnownGoodCommunityConfig = { path, config: { ...file.communityConfig } };
    return file;
}

function readForDisplay(): StoredHonorsFile {
    const path = storeFilePath();
    try {
        return readStrict();
    } catch {
        // Corrupt file on disk must fail closed for feature toggles rather than re-enabling disabled modules.
        const fallback = emptyFile();
        if (existsSync(path)) {
            fallback.communityConfig = lastKnownGoodCommunityConfig?.path === path
                ? { ...lastKnownGoodCommunityConfig.config }
                : { ...DISABLED_COMMUNITY_FEATURES_CONFIG };
        }
        return fallback;
    }
}

function writeAtomic(state: StoredHonorsFile): void {
    const path = storeFilePath();
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
        renameSync(tmp, path);
        const st = statSync(path);
        cachedFile = { path, mtimeMs: st.mtimeMs, size: st.size, data: state };
        lastKnownGoodCommunityConfig = { path, config: { ...state.communityConfig } };
    } catch (err) {
        cachedFile = null;
        try {
            if (existsSync(tmp)) unlinkSync(tmp);
        } catch {
            // best-effort cleanup
        }
        throw err;
    }
}

export function listAllSpecialMedals(state?: StoredHonorsFile): SpecialMedalDef[] {
    const file = state ?? readForDisplay();
    const custom = Object.values(file.customMedals).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    return [...BUILTIN_SPECIAL_MEDALS, ...custom];
}

export function listAllShopItems(
    state?: StoredHonorsFile,
    opts?: { includeUnpublishedWorkshop?: boolean; includeTotalRoyalty?: boolean; includeDraftState?: boolean },
): PointsShopItemDef[] {
    const file = state ?? readForDisplay();
    const hiddenSet = new Set(file.hiddenBuiltinShopItemIds);
    const custom = Object.values(file.customShopItems)
        .filter((item) => opts?.includeUnpublishedWorkshop || item.source !== 'workshop' || item.reviewStatus === 'published')
        .sort((a, b) => (b.sortOrder - a.sortOrder) || (b.createdAt - a.createdAt) || a.id.localeCompare(b.id))
        .map((item) => toPublicCustomShopItem(item, {
            includeTotalRoyalty: opts?.includeTotalRoyalty,
            includeDraftState: opts?.includeDraftState ?? opts?.includeUnpublishedWorkshop,
        }));
    const builtins = POINTS_SHOP_ITEMS.map((item) => ({
        ...item,
        source: 'builtin' as const,
        creatorAccountId: null,
        reviewStatus: 'published' as const,
        rejectionNote: null,
        royaltyRate: 0,
        royaltyPerSale: 0,
        salesCount: 0,
        hidden: hiddenSet.has(item.id),
    }));
    return [...custom, ...builtins];
}

export function listWorkshopItems(
    state?: StoredHonorsFile,
    opts?: { creatorAccountId?: string; includeUnpublished?: boolean; includeTotalRoyalty?: boolean; includeDraftState?: boolean },
): PointsShopItemDef[] {
    const file = state ?? readForDisplay();
    const includeDraftState = opts?.includeDraftState ?? Boolean(opts?.includeUnpublished);
    return Object.values(file.customShopItems)
        .filter((item) => {
            if (item.source !== 'workshop') return false;
            if (opts?.creatorAccountId && item.creatorAccountId !== opts.creatorAccountId) return false;
            if (!opts?.includeUnpublished && item.reviewStatus !== 'published') return false;
            return true;
        })
        .sort((a, b) => {
            const rank = (item: StoredCustomShopItem) => {
                if (item.reviewStatus === 'pending' || item.pendingRevision?.reviewStatus === 'pending') return 0;
                if (item.reviewStatus === 'published') return 1;
                return 2;
            };
            const r = rank(a) - rank(b);
            if (r !== 0) return r;
            const aTime = a.pendingRevision?.updatedAt ?? a.updatedAt ?? a.createdAt;
            const bTime = b.pendingRevision?.updatedAt ?? b.updatedAt ?? b.createdAt;
            return (bTime - aTime) || a.id.localeCompare(b.id);
        })
        .map((item) => toPublicCustomShopItem(item, {
            includeTotalRoyalty: opts?.includeTotalRoyalty,
            includeDraftState,
        }));
}

export function buildShopItemMap(items: readonly PointsShopItemDef[]): Map<string, PointsShopItemDef> {
    return new Map(items.map((item) => [item.id, item]));
}

export function buildSpecialMedalMap(medals: readonly SpecialMedalDef[]): Map<string, SpecialMedalDef> {
    return new Map(medals.map((m) => [m.id, m]));
}

export function listAllTitles(
    medals: readonly SpecialMedalDef[],
    shopItems: readonly PointsShopItemDef[] = POINTS_SHOP_ITEMS,
): HonorTitleDef[] {
    const list: HonorTitleDef[] = BUILTIN_TIER_TITLES.map(({ minTierLevel: _min, ...rest }) => rest);
    for (const ach of PERMANENT_ACHIEVEMENTS) {
        if (ach.titleId && ach.titleZh && ach.titleEn) {
            list.push({
                id: ach.titleId,
                zh: ach.titleZh,
                en: ach.titleEn,
                source: 'achievement',
                unlockHintZh: `解锁「${ach.nameZh}」成就获得`,
                unlockHintEn: `Unlock the ${ach.nameEn} achievement`,
            });
        }
    }
    for (const medal of medals) {
        if (medal.titleZh || medal.titleEn) {
            list.push({
                id: `title:${medal.id}`,
                zh: medal.titleZh || medal.titleEn || medal.nameZh,
                en: medal.titleEn || medal.titleZh || medal.nameEn,
                source: 'special',
                unlockHintZh: `获颁「${medal.nameZh}」勋章获得`,
                unlockHintEn: `Awarded with the ${medal.nameEn} medal`,
            });
        }
    }
    for (const item of shopItems) {
        if (item.kind === 'title') {
            const palette = item.titlePalette && item.titlePalette !== 'auto' ? item.titlePalette : undefined;
            const effect = item.titleEffect && item.titleEffect !== 'none' ? item.titleEffect : undefined;
            const iconUrl = item.stickerAssetUrl ?? null;
            const iconPosition = iconUrl ? normalizeTitleIconPosition(item.titleIconPosition) : undefined;
            list.push({
                id: item.cosmeticId,
                zh: item.titleZh || item.nameZh,
                en: item.titleEn || item.nameEn,
                source: 'shop',
                unlockHintZh: `在积分商店使用 ${item.cost} 积分兑换`,
                unlockHintEn: `Redeem in Points Shop for ${item.cost} pts`,
                ...(palette ? { palette } : {}),
                ...(effect ? { effect } : {}),
                ...(iconUrl ? { iconUrl, iconPosition } : {}),
            });
        }
    }
    return list;
}

export function computeUnlockedBadgeIds(
    record: StoredMemberHonorRecord | undefined,
    medalMap: ReadonlyMap<string, SpecialMedalDef>,
): Set<string> {
    const unlocked = new Set<string>();
    if (!record) return unlocked;
    for (const badgeId of Object.keys(record.achievements)) {
        if (PERMANENT_ACHIEVEMENT_BY_ID.has(badgeId)) unlocked.add(badgeId);
    }
    for (const medalId of Object.keys(record.specialGrants)) {
        if (medalMap.has(medalId)) unlocked.add(medalId);
    }
    return unlocked;
}

/** Computes every currently unlocked custom avatar frame ID (`honor:*`, `shop:frame_*`, and `shop:custom_frame_*`). */
export function computeUnlockedCustomFrameIds(
    record: StoredMemberHonorRecord | undefined,
    medalMap: ReadonlyMap<string, SpecialMedalDef>,
    currentTierLevel = 1,
    shopItemMap: ReadonlyMap<string, PointsShopItemDef> = POINTS_SHOP_ITEM_BY_ID,
): Set<string> {
    const unlocked = new Set<string>();
    const tier = Math.max(1, record?.highestTierLevel ?? 1, currentTierLevel);
    if (tier >= 3) unlocked.add('honor:builder_steel');
    if (tier >= 4) unlocked.add('honor:architect_prism');
    if (tier >= 5) unlocked.add('honor:evangelist_aurora');
    const badges = computeUnlockedBadgeIds(record, medalMap);
    if (badges.has('ach:weeklyChampion')) unlocked.add('honor:champion_laurel');
    if (badges.has('ach:highPurity') || badges.has('ach:hundredCrystals') || badges.has('ach:sharedCrystal')) {
        unlocked.add('honor:crystal_halo');
    }
    if (badges.has('ach:firstPromoted') || badges.has('ach:breakout') || badges.has('ach:feedbackShipped3')) {
        unlocked.add('honor:cocreator_nebula');
    }
    if (record) {
        for (const medalId of Object.keys(record.specialGrants)) {
            const medal = medalMap.get(medalId);
            if (medal?.grantsFrameId && HONOR_FRAME_ID_SET.has(medal.grantsFrameId)) {
                unlocked.add(medal.grantsFrameId);
            }
        }
        for (const itemId of Object.keys(record.redeemedItems)) {
            const item = shopItemMap.get(itemId);
            if (
                item?.kind === 'frame'
                && (SHOP_FRAME_ID_SET.has(item.cosmeticId) || SAFE_CUSTOM_SHOP_FRAME_ID_RE.test(item.cosmeticId))
            ) {
                unlocked.add(item.cosmeticId);
            }
        }
    }
    return unlocked;
}

export function computeUnlockedBannerIds(
    record: StoredMemberHonorRecord | undefined,
    shopItemMap: ReadonlyMap<string, PointsShopItemDef> = POINTS_SHOP_ITEM_BY_ID,
): Set<PublicBannerId> {
    const unlocked = new Set<PublicBannerId>();
    if (!record) return unlocked;
    if (record.customBanner?.assetFileName && SAFE_SHOP_ASSET_NAME_RE.test(record.customBanner.assetFileName)) {
        unlocked.add(CUSTOM_MEMBER_BANNER_ID);
    }
    for (const itemId of Object.keys(record.redeemedItems)) {
        const item = shopItemMap.get(itemId);
        if (
            item?.kind === 'banner'
            && (SHOP_BANNER_ID_SET.has(item.cosmeticId) || SAFE_CUSTOM_SHOP_BANNER_ID_RE.test(item.cosmeticId))
        ) {
            unlocked.add(item.cosmeticId as PublicBannerId);
        }
    }
    return unlocked;
}

export function computeUnlockedBubbleIds(
    record: StoredMemberHonorRecord | undefined,
    shopItemMap: ReadonlyMap<string, PointsShopItemDef> = POINTS_SHOP_ITEM_BY_ID,
): Set<PublicBubbleId> {
    const unlocked = new Set<PublicBubbleId>();
    if (!record) return unlocked;
    const hasPersonalBg = Boolean(record.customBubble?.assetFileName && SAFE_SHOP_ASSET_NAME_RE.test(record.customBubble.assetFileName));
    const hasPersonalSticker = Boolean(
        record.customBubble?.stickerAssetFileName && SAFE_SHOP_ASSET_NAME_RE.test(record.customBubble.stickerAssetFileName),
    );
    if (hasPersonalBg || hasPersonalSticker) {
        unlocked.add(CUSTOM_MEMBER_BUBBLE_ID);
    }
    for (const itemId of Object.keys(record.redeemedItems)) {
        const item = shopItemMap.get(itemId);
        if (
            item?.kind === 'bubble'
            && (SHOP_BUBBLE_ID_SET.has(item.cosmeticId) || SAFE_CUSTOM_SHOP_BUBBLE_ID_RE.test(item.cosmeticId))
        ) {
            unlocked.add(item.cosmeticId as PublicBubbleId);
        }
    }
    return unlocked;
}

export function computeUnlockedTitleIds(
    record: StoredMemberHonorRecord | undefined,
    medalMap: ReadonlyMap<string, SpecialMedalDef>,
    currentTierLevel = 1,
    shopItemMap: ReadonlyMap<string, PointsShopItemDef> = POINTS_SHOP_ITEM_BY_ID,
): Set<string> {
    const unlocked = new Set<string>();
    const tier = Math.max(1, record?.highestTierLevel ?? 1, currentTierLevel);
    for (const def of BUILTIN_TIER_TITLES) {
        if (tier >= def.minTierLevel) unlocked.add(def.id);
    }
    const badges = computeUnlockedBadgeIds(record, medalMap);
    for (const ach of PERMANENT_ACHIEVEMENTS) {
        if (ach.titleId && badges.has(ach.id)) unlocked.add(ach.titleId);
    }
    if (record) {
        if (record.customTitle?.text) {
            unlocked.add(CUSTOM_MEMBER_TITLE_ID);
        }
        for (const medalId of Object.keys(record.specialGrants)) {
            const medal = medalMap.get(medalId);
            if (medal && (medal.titleZh || medal.titleEn)) {
                unlocked.add(`title:${medal.id}`);
            }
        }
        for (const itemId of Object.keys(record.redeemedItems)) {
            const item = shopItemMap.get(itemId);
            if (item?.kind === 'title') {
                unlocked.add(item.cosmeticId);
            }
        }
    }
    return unlocked;
}

export function computeMemberWallet(record: StoredMemberHonorRecord | undefined): MemberPointsWallet {
    const earnedPoints = Math.max(0, Math.floor(record?.earnedPoints ?? 0));
    const royaltyPoints = Math.max(0, Math.floor(record?.royaltyPoints ?? 0));
    const bonusPoints = Math.max(0, Math.floor(record?.bonusPoints ?? 0));
    const transferInPoints = Math.max(0, Math.floor(record?.transferInPoints ?? 0));
    const transferOutPoints = Math.max(0, Math.floor(record?.transferOutPoints ?? 0));
    const spentPoints = Math.max(0, Math.floor(record?.spentPoints ?? 0));
    return {
        earnedPoints,
        royaltyPoints,
        ...(bonusPoints > 0 ? { bonusPoints } : {}),
        ...(transferInPoints > 0 ? { transferInPoints } : {}),
        ...(transferOutPoints > 0 ? { transferOutPoints } : {}),
        spentPoints,
        availablePoints: Math.max(0, earnedPoints + royaltyPoints + bonusPoints + transferInPoints - spentPoints - transferOutPoints),
    };
}

/** Resolves public cosmetics safely: any revoked/locked/deleted frame, badge, title, banner or bubble degrades cleanly. */
export function resolveMemberCosmetics(
    record: StoredMemberHonorRecord | undefined,
    medals: readonly SpecialMedalDef[],
    currentTierLevel = 1,
    shopItems: readonly PointsShopItemDef[] = POINTS_SHOP_ITEMS,
): ResolvedMemberCosmetics {
    const medalMap = buildSpecialMedalMap(medals);
    const shopItemMap = buildShopItemMap(shopItems);
    const unlockedBadges = computeUnlockedBadgeIds(record, medalMap);
    const unlockedFrames = computeUnlockedCustomFrameIds(record, medalMap, currentTierLevel, shopItemMap);
    const unlockedTitles = computeUnlockedTitleIds(record, medalMap, currentTierLevel, shopItemMap);
    const unlockedBanners = computeUnlockedBannerIds(record, shopItemMap);
    const unlockedBubbles = computeUnlockedBubbleIds(record, shopItemMap);
    const titleMap = new Map(listAllTitles(medals, shopItems).map((t) => [t.id, t]));
    const raw = record?.cosmetics ?? defaultCosmetics();

    const frameId = isFreePublicFrameId(raw.frameId)
        ? raw.frameId
        : (unlockedFrames.has(raw.frameId) ? raw.frameId : 'auto');
    const featuredBadgeId = raw.featuredBadgeId && unlockedBadges.has(raw.featuredBadgeId)
        ? raw.featuredBadgeId
        : null;
    const showcaseBadgeIds: string[] = [];
    for (const badgeId of raw.showcaseBadgeIds) {
        if (unlockedBadges.has(badgeId) && !showcaseBadgeIds.includes(badgeId)) {
            showcaseBadgeIds.push(badgeId);
            if (showcaseBadgeIds.length >= MAX_SHOWCASE_BADGES) break;
        }
    }
    let resolvedTitle: ResolvedTitleView | null = null;
    if (raw.titleId === CUSTOM_MEMBER_TITLE_ID && record?.customTitle?.text) {
        const ct = record.customTitle;
        const palette = normalizeTitlePalette(ct.palette);
        const effect = normalizeTitleEffect(ct.effect);
        const iconUrl = ct.stickerAssetFileName ? shopAssetUrl(ct.stickerAssetFileName) : null;
        resolvedTitle = {
            id: CUSTOM_MEMBER_TITLE_ID,
            zh: ct.text,
            en: ct.text,
            ...(palette !== 'auto' ? { palette } : {}),
            ...(effect !== 'none' ? { effect } : {}),
            ...(iconUrl ? { iconUrl, iconPosition: normalizeTitleIconPosition(ct.iconPosition) } : {}),
        };
    } else if (raw.titleId && unlockedTitles.has(raw.titleId)) {
        const titleDef = titleMap.get(raw.titleId) ?? null;
        if (titleDef) {
            resolvedTitle = {
                id: titleDef.id,
                zh: titleDef.zh,
                en: titleDef.en,
                ...(titleDef.palette && titleDef.palette !== 'auto' ? { palette: titleDef.palette } : {}),
                ...(titleDef.effect && titleDef.effect !== 'none' ? { effect: titleDef.effect } : {}),
                ...(titleDef.iconUrl ? { iconUrl: titleDef.iconUrl, iconPosition: normalizeTitleIconPosition(titleDef.iconPosition) } : {}),
            };
        }
    }
    const bannerId = raw.bannerId && unlockedBanners.has(raw.bannerId as PublicBannerId)
        ? raw.bannerId as PublicBannerId
        : null;
    let bannerAssetUrl: string | null = null;
    if (bannerId === CUSTOM_MEMBER_BANNER_ID && record?.customBanner?.assetFileName) {
        bannerAssetUrl = shopAssetUrl(record.customBanner.assetFileName);
    } else if (bannerId) {
        const matchedShopBanner = shopItems.find((item) => item.kind === 'banner' && item.cosmeticId === bannerId);
        bannerAssetUrl = matchedShopBanner?.assetUrl ?? null;
    }
    const bubbleId = raw.bubbleId && unlockedBubbles.has(raw.bubbleId as PublicBubbleId)
        ? raw.bubbleId as PublicBubbleId
        : null;
    let bubbleAssetUrl: string | null = null;
    let bubbleStickerUrl: string | null = null;
    let bubbleTint: BubbleAccentTint | null = null;
    let bubbleScrim: number | null = null;
    if (bubbleId === CUSTOM_MEMBER_BUBBLE_ID && record?.customBubble) {
        bubbleAssetUrl = record.customBubble.assetFileName ? shopAssetUrl(record.customBubble.assetFileName) : null;
        bubbleStickerUrl = record.customBubble.stickerAssetFileName ? shopAssetUrl(record.customBubble.stickerAssetFileName) : null;
        bubbleTint = record.customBubble.tint;
        bubbleScrim = record.customBubble.scrim;
    } else if (bubbleId) {
        const matchedShopBubble = shopItems.find((item) => item.kind === 'bubble' && item.cosmeticId === bubbleId);
        if (matchedShopBubble?.custom) {
            bubbleAssetUrl = matchedShopBubble.assetUrl ?? null;
            bubbleStickerUrl = matchedShopBubble.stickerAssetUrl ?? null;
            bubbleTint = matchedShopBubble.bubbleTint ?? 'auto';
            bubbleScrim = matchedShopBubble.bubbleScrim ?? clampBubbleScrim(undefined);
        }
    }
    return {
        frameId,
        featuredBadgeId,
        showcaseBadgeIds,
        titleId: resolvedTitle?.id ?? null,
        title: resolvedTitle,
        bannerId,
        bannerAssetUrl,
        ...(raw.shellSkinId && shopItems.some(item => item.kind === 'shell_skin' && item.cosmeticId === raw.shellSkinId
            && record?.redeemedItems[item.id]) ? { shellSkinId: raw.shellSkinId } : {}),
        bubbleId,
        bubbleAssetUrl,
        bubbleStickerUrl,
        bubbleTint,
        bubbleScrim,
    };
}

export function evaluateEntryPermanentAchievements(
    entry: LeaderboardBoardEntry,
    period: LeaderboardBoard['period'],
    opts?: { closedPeriod?: boolean },
): PermanentAchievementBadgeId[] {
    const earned: PermanentAchievementBadgeId[] = [];
    const closed = Boolean(opts?.closedPeriod);
    const days = Number.isFinite(entry.inputs.usage.activeDays) ? entry.inputs.usage.activeDays : 0;
    const channels = Number.isFinite(entry.inputs.usage.activeChannels) ? entry.inputs.usage.activeChannels : 0;
    const memories = Number.isFinite(entry.inputs.knowledge.businessMemories) ? entry.inputs.knowledge.businessMemories : 0;
    const purity = Number.isFinite(entry.inputs.knowledge.crystalPurity ?? 0) ? (entry.inputs.knowledge.crystalPurity ?? 0) : 0;
    const sharedAll = Number.isFinite(entry.inputs.knowledge.sharedAllContributions) ? entry.inputs.knowledge.sharedAllContributions : 0;
    const published = Number.isFinite(entry.inputs.ecosystem.publishedSharedCount) ? entry.inputs.ecosystem.publishedSharedCount : 0;
    const promoted = Number.isFinite(entry.inputs.ecosystem.promotedCount) ? entry.inputs.ecosystem.promotedCount : 0;
    const subscribers = Number.isFinite(entry.inputs.ecosystem.uniqueSubscribers) ? entry.inputs.ecosystem.uniqueSubscribers : 0;
    const fbAdopted = Number.isFinite(entry.inputs.ecosystem.feedbackAdoptedCount ?? 0) ? (entry.inputs.ecosystem.feedbackAdoptedCount ?? 0) : 0;
    const fbResolved = Number.isFinite(entry.inputs.ecosystem.feedbackResolvedCount ?? 0) ? (entry.inputs.ecosystem.feedbackResolvedCount ?? 0) : 0;
    const streak = Number.isFinite(entry.streakDays) ? entry.streakDays : 0;

    if (closed && ((period === 'week' && days >= 5) || (period === 'month' && days >= 20))) earned.push('ach:fullAttendance');
    if (streak >= 14) earned.push('ach:streakFlame');
    if (channels >= 3) earned.push('ach:triChannel');
    if (memories >= 10 && purity >= 0.9) earned.push('ach:highPurity');
    if (memories >= 100) earned.push('ach:hundredCrystals');
    if (sharedAll >= 1) earned.push('ach:sharedCrystal');
    if (published >= 3) earned.push('ach:sharePioneer');
    if (promoted >= 1) earned.push('ach:firstPromoted');
    if (subscribers >= 5) earned.push('ach:breakout');
    if (fbAdopted + fbResolved >= 1) earned.push('ach:feedbackAdopted');
    if (fbResolved >= 3) earned.push('ach:feedbackShipped3');
    if (closed && period === 'week' && entry.rank === 1 && entry.totalPoints > 0) earned.push('ach:weeklyChampion');
    return earned;
}

export function computeGlobalRarity(
    state: StoredHonorsFile,
    memberIds: readonly string[],
    medals: readonly SpecialMedalDef[],
): Record<string, BadgeRaritySummary> {
    const activeIds = new Set(memberIds);
    const totalMembers = Math.max(1, activeIds.size);
    const counts = new Map<string, number>();
    for (const ach of PERMANENT_ACHIEVEMENTS) counts.set(ach.id, 0);
    for (const medal of medals) counts.set(medal.id, 0);

    for (const accountId of activeIds) {
        const record = state.members[accountId];
        if (!record) continue;
        for (const badgeId of Object.keys(record.achievements)) {
            if (counts.has(badgeId)) counts.set(badgeId, (counts.get(badgeId) ?? 0) + 1);
        }
        for (const medalId of Object.keys(record.specialGrants)) {
            if (counts.has(medalId)) counts.set(medalId, (counts.get(medalId) ?? 0) + 1);
        }
    }

    const result: Record<string, BadgeRaritySummary> = {};
    for (const [badgeId, unlockedCount] of counts.entries()) {
        const rarityPercent = Math.round((unlockedCount / totalMembers) * 1000) / 10;
        result[badgeId] = {
            badgeId,
            unlockedCount,
            totalMembers: activeIds.size,
            rarityPercent,
            isRare: unlockedCount > 0 && rarityPercent <= RARE_BADGE_THRESHOLD_PCT,
        };
    }
    return result;
}

export const honorStore = {
    readForDisplay(): StoredHonorsFile {
        return readForDisplay();
    },

    getCommunityConfig(): CommunityFeaturesConfig {
        return { ...readForDisplay().communityConfig };
    },

    updateCommunityConfig(input: {
        actorId: string;
        patch: Partial<CommunityFeaturesConfig>;
        nowMs: number;
    }): CommunityFeaturesConfig {
        const existing = readStrict();
        const next = structuredClone(existing);
        next.communityConfig = sanitizeCommunityConfig({
            ...next.communityConfig,
            ...input.patch,
        });
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'update_community_config',
            medalId: 'community_config',
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return { ...next.communityConfig };
    },

    listSpecialMedals(): SpecialMedalDef[] {
        return listAllSpecialMedals(readForDisplay());
    },

    listHonorFrames() {
        return HONOR_FRAMES;
    },

    listShopItems(): PointsShopItemDef[] {
        return listAllShopItems(readForDisplay());
    },

    findShopAsset(fileName: string, viewer?: { id: string; role: string } | null): boolean {
        if (!SAFE_SHOP_ASSET_NAME_RE.test(fileName)) return false;
        const state = readForDisplay();
        let restrictedAllowed = false;
        for (const item of Object.values(state.customShopItems)) {
            const isCreatorOrAdmin = Boolean(viewer && (viewer.role === 'admin' || item.creatorAccountId === viewer.id));
            if (item.assetFileName === fileName || item.stickerAssetFileName === fileName) {
                if (item.source !== 'workshop' || item.reviewStatus === 'published') return true;
                if (isCreatorOrAdmin) restrictedAllowed = true;
            }
            if (item.source === 'workshop' && Array.isArray(item.versions)) {
                for (const v of item.versions) {
                    if (v.snapshot.assetFileName === fileName || v.snapshot.stickerAssetFileName === fileName) {
                        if (v.published && item.reviewStatus === 'published') return true;
                        if (isCreatorOrAdmin) restrictedAllowed = true;
                    }
                }
            }
            if (
                item.source === 'workshop'
                && item.pendingRevision
                && (item.pendingRevision.snapshot.assetFileName === fileName
                    || item.pendingRevision.snapshot.stickerAssetFileName === fileName)
            ) {
                if (isCreatorOrAdmin) restrictedAllowed = true;
            }
        }
        if (restrictedAllowed) return true;
        for (const member of Object.values(state.members)) {
            if (
                member.customTitle?.stickerAssetFileName === fileName
                || member.customBanner?.assetFileName === fileName
                || member.customBubble?.assetFileName === fileName
                || member.customBubble?.stickerAssetFileName === fileName
            ) {
                return true;
            }
        }
        return false;
    },

    readShopAsset(fileName: string, viewer?: { id: string; role: string } | null): { data: Buffer; mimeType: ShopAssetMime } | null {
        if (!this.findShopAsset(fileName, viewer)) return null;
        return readShopAssetFile(fileName);
    },

    /**
     * Permanently records any newly earned achievements, tier high-water marks, and all-time earned
     * points high-water marks from a leaderboard snapshot. Spending points in the shop NEVER touches
     * or lowers the leaderboard's historical totalPoints.
     */
    syncFromLeaderboardBoard(
        board: LeaderboardBoard,
        nowMs = board.generatedAt,
        opts?: { closedPeriod?: boolean },
    ): boolean {
        let existing: StoredHonorsFile;
        try {
            existing = readStrict();
        } catch {
            return false;
        }
        let changed = false;
        const next = structuredClone(existing);
        for (const entry of board.entries) {
            const newlyEarned = evaluateEntryPermanentAchievements(entry, board.period, opts);
            const tierLevel = entry.totalPoints > 0 ? Math.max(1, Math.min(5, entry.tier.level)) : 1;
            const current = next.members[entry.accountId];
            const needsTier = tierLevel > (current?.highestTierLevel ?? 1);
            const earnedCandidate = board.period === 'all' && Number.isFinite(entry.totalPoints) && entry.totalPoints > 0
                ? Math.floor(entry.totalPoints)
                : 0;
            const needsEarned = earnedCandidate > (current?.earnedPoints ?? 0);
            const missingAchievements = newlyEarned.filter((id) => !current?.achievements[id]);
            if (!needsTier && !needsEarned && missingAchievements.length === 0) continue;

            const record = current ?? emptyMemberRecord();
            if (needsTier) record.highestTierLevel = tierLevel;
            if (needsEarned) record.earnedPoints = earnedCandidate;
            for (const badgeId of missingAchievements) {
                record.achievements[badgeId] = { unlockedAt: nowMs, context: board.period };
            }
            next.members[entry.accountId] = record;
            changed = true;
        }
        if (!changed) return false;
        next.updatedAt = nowMs;
        try {
            writeAtomic(next);
            return true;
        } catch {
            return false;
        }
    },

    redeemShopItem(input: {
        accountId: string;
        itemId: string;
        autoEquip?: boolean;
        nowMs: number;
    }): {
        item: PointsShopItemDef;
        wallet: MemberPointsWallet;
        cosmetics: ResolvedMemberCosmetics;
        royaltyEvent: WorkshopRoyaltyEvent | null;
    } {
        const existing = readStrict();
        if (!existing.communityConfig.honorsEnabled || !existing.communityConfig.pointsShopEnabled) {
            throw new AccessError(403, 'feature_disabled', '管理员已关闭积分兑换商店');
        }
        const rawCustom = existing.customShopItems[input.itemId];
        if (rawCustom?.source === 'workshop' && rawCustom.reviewStatus !== 'published') {
            throw new AccessError(400, 'shop_item_not_published', '该创意工坊作品尚未过审上架，暂不可兑换');
        }
        const allShopItems = listAllShopItems(existing);
        const item = buildShopItemMap(allShopItems).get(input.itemId);
        if (!item) {
            throw new AccessError(404, 'shop_item_not_found', '找不到该积分兑换商品');
        }
        const next = structuredClone(existing);
        const record = next.members[input.accountId] ?? emptyMemberRecord();
        if (record.redeemedItems[item.id]) {
            throw new AccessError(409, 'already_owned', '您已拥有该商品，无需重复兑换');
        }
        if (item.hidden) {
            throw new AccessError(400, 'shop_item_hidden', '该商品已下架，暂不可兑换');
        }
        const wallet = computeMemberWallet(record);
        if (wallet.availablePoints < item.cost) {
            throw new AccessError(400, 'insufficient_points', `可用积分不足，需要 ${item.cost} 积分，当前可用 ${wallet.availablePoints} 积分`);
        }

        let royaltyEvent: WorkshopRoyaltyEvent | null = null;
        const storedCustom = next.customShopItems[item.id];
        const isPaidWorkshopRoyalty = Boolean(
            storedCustom
            && storedCustom.source === 'workshop'
            && storedCustom.reviewStatus === 'published'
            && storedCustom.creatorAccountId
            && storedCustom.creatorAccountId !== input.accountId
            && item.cost > 0,
        );
        const royaltyAmount = isPaidWorkshopRoyalty
            ? computeWorkshopRoyalty(item.cost, storedCustom.royaltyRate ?? WORKSHOP_ROYALTY_RATE)
            : 0;

        record.redeemedItems[item.id] = {
            redeemedAt: input.nowMs,
            cost: item.cost,
            ...(royaltyAmount > 0 && storedCustom?.creatorAccountId
                ? { royaltyPaid: royaltyAmount, royaltyRecipientId: storedCustom.creatorAccountId }
                : {}),
        };
        record.spentPoints = wallet.spentPoints + item.cost;
        if (input.autoEquip) {
            if (item.kind === 'frame') record.cosmetics.frameId = item.cosmeticId;
            else if (item.kind === 'title') record.cosmetics.titleId = item.cosmeticId;
            else if (item.kind === 'banner') record.cosmetics.bannerId = item.cosmeticId;
            else if (item.kind === 'shell_skin') record.cosmetics.shellSkinId = item.cosmeticId;
            else if (item.kind === 'bubble') record.cosmetics.bubbleId = item.cosmeticId;
        }
        next.members[input.accountId] = record;

        if (isPaidWorkshopRoyalty && storedCustom?.creatorAccountId) {
            const creatorId = storedCustom.creatorAccountId;
            const creatorRecord = next.members[creatorId] ?? emptyMemberRecord();
            if (royaltyAmount > 0) {
                creatorRecord.royaltyPoints = Math.max(0, Math.floor(creatorRecord.royaltyPoints ?? 0)) + royaltyAmount;
                next.members[creatorId] = creatorRecord;
            }
            storedCustom.salesCount = Math.max(0, Math.floor(storedCustom.salesCount ?? 0)) + 1;
            storedCustom.totalRoyaltyPaid = Math.max(0, Math.floor(storedCustom.totalRoyaltyPaid ?? 0)) + royaltyAmount;
            if (royaltyAmount > 0) {
                royaltyEvent = {
                    creatorAccountId: creatorId,
                    royaltyPoints: royaltyAmount,
                    itemId: storedCustom.id,
                    itemNameZh: storedCustom.nameZh,
                    salesCount: storedCustom.salesCount,
                };
            }
        }

        next.updatedAt = input.nowMs;
        writeAtomic(next);
        const medals = listAllSpecialMedals(next);
        const nextShopItems = listAllShopItems(next);
        const updatedItem = buildShopItemMap(nextShopItems).get(item.id) ?? item;
        return {
            item: updatedItem,
            wallet: computeMemberWallet(record),
            cosmetics: resolveMemberCosmetics(record, medals, record.highestTierLevel, nextShopItems),
            royaltyEvent,
        };
    },

    /**
     * Spends 1,000 available points to set or replace the member's single personal custom title slot.
     * Modifying an existing custom title replaces the previous text in place; historical earnedPoints never decrease.
     */
    redeemCustomTitle(input: {
        accountId: string;
        text: string;
        palette?: TitlePalette;
        effect?: TitleEffect;
        iconPosition?: TitleIconPosition;
        stickerImage?: { mimeType: ShopAssetMime; base64: string } | null;
        keepExistingSticker?: boolean;
        autoEquip?: boolean;
        nowMs: number;
    }): {
        customTitle: {
            text: string;
            palette: TitlePalette;
            effect: TitleEffect;
            iconPosition: TitleIconPosition;
            iconUrl: string | null;
            updatedAt: number;
        };
        replaced: boolean;
        cost: number;
        wallet: MemberPointsWallet;
        cosmetics: ResolvedMemberCosmetics;
    } {
        const existing = readStrict();
        if (!existing.communityConfig.honorsEnabled || !existing.communityConfig.pointsShopEnabled) {
            throw new AccessError(403, 'feature_disabled', '管理员已关闭积分兑换商店');
        }
        const cleaned = cleanHonorText(input.text, 256);
        if (cleaned.length < CUSTOM_MEMBER_TITLE_MIN_LEN || cleaned.length > CUSTOM_MEMBER_TITLE_MAX_LEN) {
            throw new AccessError(
                400,
                'invalid_custom_title',
                `自定义头衔长度需为 ${CUSTOM_MEMBER_TITLE_MIN_LEN} 至 ${CUSTOM_MEMBER_TITLE_MAX_LEN} 个字符`,
            );
        }
        const next = structuredClone(existing);
        const record = next.members[input.accountId] ?? emptyMemberRecord();
        const prevTitle = record.customTitle ?? null;
        const legacyTextOnly = input.palette === undefined
            && input.effect === undefined
            && input.iconPosition === undefined
            && input.stickerImage === undefined
            && input.keepExistingSticker === undefined;
        const nextPalette = legacyTextOnly
            ? normalizeTitlePalette(prevTitle?.palette)
            : normalizeTitlePalette(input.palette);
        const nextEffect = legacyTextOnly
            ? normalizeTitleEffect(prevTitle?.effect)
            : normalizeTitleEffect(input.effect);
        const nextIconPosition = legacyTextOnly
            ? normalizeTitleIconPosition(prevTitle?.iconPosition)
            : normalizeTitleIconPosition(input.iconPosition);
        const prevSticker = prevTitle?.stickerAssetFileName ?? null;
        const keepPrevSticker = Boolean(
            !input.stickerImage
            && prevSticker
            && (input.keepExistingSticker === true || legacyTextOnly),
        );
        const hasNextSticker = Boolean(input.stickerImage || keepPrevSticker);
        const sameSticker = !input.stickerImage && (hasNextSticker === Boolean(prevSticker));
        const sameIconPosition = (!prevSticker && !hasNextSticker)
            || normalizeTitleIconPosition(prevTitle?.iconPosition) === nextIconPosition;
        if (
            prevTitle?.text === cleaned
            && normalizeTitlePalette(prevTitle.palette) === nextPalette
            && normalizeTitleEffect(prevTitle.effect) === nextEffect
            && sameIconPosition
            && sameSticker
        ) {
            throw new AccessError(409, 'same_custom_title', '新头衔与当前自定义头衔完全相同，无需重复兑换');
        }
        const wallet = computeMemberWallet(record);
        if (wallet.availablePoints < CUSTOM_MEMBER_TITLE_COST) {
            throw new AccessError(
                400,
                'insufficient_points',
                `可用积分不足，定制专属头衔需要 ${CUSTOM_MEMBER_TITLE_COST} 积分，当前可用 ${wallet.availablePoints} 积分`,
            );
        }
        const writtenSticker = input.stickerImage ? writeShopAssetFile(input.stickerImage) : null;
        const nextStickerFileName = writtenSticker
            ? writtenSticker.fileName
            : (keepPrevSticker ? prevSticker : null);
        const storedIconPosition: TitleIconPosition = nextStickerFileName ? nextIconPosition : 'left';
        const replaced = Boolean(prevTitle?.text);
        record.spentPoints = wallet.spentPoints + CUSTOM_MEMBER_TITLE_COST;
        record.customTitle = {
            text: cleaned,
            palette: nextPalette,
            effect: nextEffect,
            iconPosition: storedIconPosition,
            stickerAssetFileName: nextStickerFileName,
            updatedAt: input.nowMs,
        };
        if (input.autoEquip !== false) {
            record.cosmetics.titleId = CUSTOM_MEMBER_TITLE_ID;
        }
        next.members[input.accountId] = record;
        next.pointsLedger.push({
            id: `ptl_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            kind: 'personal_custom',
            actorId: input.accountId,
            fromAccountId: input.accountId,
            grossAmount: CUSTOM_MEMBER_TITLE_COST,
            taxAmount: 0,
            netAmount: CUSTOM_MEMBER_TITLE_COST,
            customSlot: 'title',
        });
        if (next.pointsLedger.length > MAX_POINTS_LEDGER) next.pointsLedger = next.pointsLedger.slice(-MAX_POINTS_LEDGER);
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.accountId,
            action: 'redeem_custom_title',
            medalId: CUSTOM_MEMBER_TITLE_ID,
            note: replaced ? 'replaced' : 'created',
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        try {
            writeAtomic(next);
        } catch (err) {
            if (writtenSticker) unlinkShopAssetFile(writtenSticker.fileName);
            throw err;
        }
        if (prevSticker && prevSticker !== nextStickerFileName) {
            unlinkUnreferencedShopAssets(next, [prevSticker]);
        }
        const medals = listAllSpecialMedals(next);
        const nextShopItems = listAllShopItems(next);
        return {
            customTitle: {
                text: cleaned,
                palette: nextPalette,
                effect: nextEffect,
                iconPosition: nextIconPosition,
                iconUrl: nextStickerFileName ? shopAssetUrl(nextStickerFileName) : null,
                updatedAt: input.nowMs,
            },
            replaced,
            cost: CUSTOM_MEMBER_TITLE_COST,
            wallet: computeMemberWallet(record),
            cosmetics: resolveMemberCosmetics(record, medals, record.highestTierLevel, nextShopItems),
        };
    },

    /**
     * Spends 1,000 available points to upload or replace the member's single personal custom card background slot.
     * Validates magic bytes (PNG/WebP/GIF/JPEG), rolls back on commit failure, and unlinks replaced assets after commit.
     */
    redeemCustomBanner(input: {
        accountId: string;
        image: { mimeType: ShopAssetMime; base64: string };
        autoEquip?: boolean;
        nowMs: number;
    }): {
        customBanner: { assetUrl: string; updatedAt: number };
        replaced: boolean;
        cost: number;
        wallet: MemberPointsWallet;
        cosmetics: ResolvedMemberCosmetics;
    } {
        const existing = readStrict();
        if (!existing.communityConfig.honorsEnabled || !existing.communityConfig.pointsShopEnabled) {
            throw new AccessError(403, 'feature_disabled', '管理员已关闭积分兑换商店');
        }
        const currentRecord = existing.members[input.accountId];
        const currentWallet = computeMemberWallet(currentRecord);
        if (currentWallet.availablePoints < CUSTOM_MEMBER_BANNER_COST) {
            throw new AccessError(
                400,
                'insufficient_points',
                `可用积分不足，定制名片背景需要 ${CUSTOM_MEMBER_BANNER_COST} 积分，当前可用 ${currentWallet.availablePoints} 积分`,
            );
        }
        const writtenAsset = writeShopAssetFile(input.image);
        const oldAssetFileName = currentRecord?.customBanner?.assetFileName ?? null;
        const next = structuredClone(existing);
        const record = next.members[input.accountId] ?? emptyMemberRecord();
        const replaced = Boolean(oldAssetFileName);
        record.spentPoints = computeMemberWallet(record).spentPoints + CUSTOM_MEMBER_BANNER_COST;
        record.customBanner = { assetFileName: writtenAsset.fileName, updatedAt: input.nowMs };
        if (input.autoEquip !== false) {
            record.cosmetics.bannerId = CUSTOM_MEMBER_BANNER_ID;
        }
        next.members[input.accountId] = record;
        next.pointsLedger.push({
            id: `ptl_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            kind: 'personal_custom',
            actorId: input.accountId,
            fromAccountId: input.accountId,
            grossAmount: CUSTOM_MEMBER_BANNER_COST,
            taxAmount: 0,
            netAmount: CUSTOM_MEMBER_BANNER_COST,
            customSlot: 'banner',
        });
        if (next.pointsLedger.length > MAX_POINTS_LEDGER) next.pointsLedger = next.pointsLedger.slice(-MAX_POINTS_LEDGER);
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.accountId,
            action: 'redeem_custom_banner',
            medalId: CUSTOM_MEMBER_BANNER_ID,
            note: replaced ? 'replaced' : 'created',
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        try {
            writeAtomic(next);
        } catch (err) {
            unlinkShopAssetFile(writtenAsset.fileName);
            throw err;
        }
        if (oldAssetFileName && oldAssetFileName !== writtenAsset.fileName) {
            unlinkShopAssetFile(oldAssetFileName);
        }
        const medals = listAllSpecialMedals(next);
        const nextShopItems = listAllShopItems(next);
        return {
            customBanner: { assetUrl: shopAssetUrl(writtenAsset.fileName), updatedAt: input.nowMs },
            replaced,
            cost: CUSTOM_MEMBER_BANNER_COST,
            wallet: computeMemberWallet(record),
            cosmetics: resolveMemberCosmetics(record, medals, record.highestTierLevel, nextShopItems),
        };
    },

    /**
     * Spends 1,000 available points to upload or replace the member's single personal custom chat bubble slot.
     * Supports background artwork and/or a corner sticker image with configurable tint & readability scrim.
     * Validates magic bytes (PNG/WebP/GIF/JPEG), rolls back newly written files on commit failure,
     * and unlinks replaced assets after commit.
     */
    redeemCustomBubble(input: {
        accountId: string;
        image?: { mimeType: ShopAssetMime; base64: string } | null;
        stickerImage?: { mimeType: ShopAssetMime; base64: string } | null;
        keepExistingBackground?: boolean;
        keepExistingSticker?: boolean;
        tint?: BubbleAccentTint;
        scrim?: number;
        autoEquip?: boolean;
        nowMs: number;
    }): {
        customBubble: {
            assetUrl: string | null;
            stickerAssetUrl: string | null;
            tint: BubbleAccentTint;
            scrim: number;
            updatedAt: number;
        };
        replaced: boolean;
        cost: number;
        wallet: MemberPointsWallet;
        cosmetics: ResolvedMemberCosmetics;
    } {
        const existing = readStrict();
        if (!existing.communityConfig.honorsEnabled || !existing.communityConfig.pointsShopEnabled) {
            throw new AccessError(403, 'feature_disabled', '管理员已关闭积分兑换商店');
        }
        if (!input.image && !input.stickerImage) {
            throw new AccessError(400, 'asset_required', '定制专属气泡至少需要上传背景图或角标贴图之一');
        }
        const currentRecord = existing.members[input.accountId];
        const currentWallet = computeMemberWallet(currentRecord);
        if (currentWallet.availablePoints < CUSTOM_MEMBER_BUBBLE_COST) {
            throw new AccessError(
                400,
                'insufficient_points',
                `可用积分不足，定制专属气泡需要 ${CUSTOM_MEMBER_BUBBLE_COST} 积分，当前可用 ${currentWallet.availablePoints} 积分`,
            );
        }
        const writtenBg = input.image ? writeShopAssetFile(input.image) : null;
        let writtenSticker: { fileName: string; mimeType: ShopAssetMime; size: number } | null = null;
        try {
            writtenSticker = input.stickerImage ? writeShopAssetFile(input.stickerImage) : null;
        } catch (err) {
            if (writtenBg) unlinkShopAssetFile(writtenBg.fileName);
            throw err;
        }
        const oldBgFile = currentRecord?.customBubble?.assetFileName ?? null;
        const oldStickerFile = currentRecord?.customBubble?.stickerAssetFileName ?? null;
        const nextBgFile = writtenBg?.fileName ?? (input.keepExistingBackground ? oldBgFile : null);
        const nextStickerFile = writtenSticker?.fileName ?? (input.keepExistingSticker ? oldStickerFile : null);
        if (!nextBgFile && !nextStickerFile) {
            if (writtenBg) unlinkShopAssetFile(writtenBg.fileName);
            if (writtenSticker) unlinkShopAssetFile(writtenSticker.fileName);
            throw new AccessError(400, 'asset_required', '定制专属气泡至少需要保留背景图或角标贴图之一');
        }
        const next = structuredClone(existing);
        const record = next.members[input.accountId] ?? emptyMemberRecord();
        const replaced = Boolean(oldBgFile || oldStickerFile);
        const tint = input.tint !== undefined
            ? normalizeBubbleTint(input.tint)
            : (currentRecord?.customBubble?.tint ?? 'auto');
        const scrim = input.scrim !== undefined
            ? clampBubbleScrim(input.scrim)
            : clampBubbleScrim(currentRecord?.customBubble?.scrim);
        record.spentPoints = computeMemberWallet(record).spentPoints + CUSTOM_MEMBER_BUBBLE_COST;
        record.customBubble = {
            assetFileName: nextBgFile,
            stickerAssetFileName: nextStickerFile,
            tint,
            scrim,
            updatedAt: input.nowMs,
        };
        if (input.autoEquip !== false) {
            record.cosmetics.bubbleId = CUSTOM_MEMBER_BUBBLE_ID;
        }
        next.members[input.accountId] = record;
        next.pointsLedger.push({
            id: `ptl_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            kind: 'personal_custom',
            actorId: input.accountId,
            fromAccountId: input.accountId,
            grossAmount: CUSTOM_MEMBER_BUBBLE_COST,
            taxAmount: 0,
            netAmount: CUSTOM_MEMBER_BUBBLE_COST,
            customSlot: 'bubble',
        });
        if (next.pointsLedger.length > MAX_POINTS_LEDGER) next.pointsLedger = next.pointsLedger.slice(-MAX_POINTS_LEDGER);
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.accountId,
            action: 'redeem_custom_bubble',
            medalId: CUSTOM_MEMBER_BUBBLE_ID,
            note: replaced ? 'replaced' : 'created',
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        try {
            writeAtomic(next);
        } catch (err) {
            if (writtenBg) unlinkShopAssetFile(writtenBg.fileName);
            if (writtenSticker) unlinkShopAssetFile(writtenSticker.fileName);
            throw err;
        }
        if (oldBgFile && oldBgFile !== nextBgFile) unlinkShopAssetFile(oldBgFile);
        if (oldStickerFile && oldStickerFile !== nextStickerFile) unlinkShopAssetFile(oldStickerFile);
        const medals = listAllSpecialMedals(next);
        const nextShopItems = listAllShopItems(next);
        return {
            customBubble: {
                assetUrl: nextBgFile ? shopAssetUrl(nextBgFile) : null,
                stickerAssetUrl: nextStickerFile ? shopAssetUrl(nextStickerFile) : null,
                tint,
                scrim,
                updatedAt: input.nowMs,
            },
            replaced,
            cost: CUSTOM_MEMBER_BUBBLE_COST,
            wallet: computeMemberWallet(record),
            cosmetics: resolveMemberCosmetics(record, medals, record.highestTierLevel, nextShopItems),
        };
    },

    /** Admin moderation helper: clears a member's personal custom title, banner, and/or bubble assets cleanly. */
    adminClearMemberCustomCosmetics(input: {
        actorId: string;
        targetAccountId: string;
        clearTitle?: boolean;
        clearBanner?: boolean;
        clearBubble?: boolean;
        nowMs: number;
    }): { clearedTitle: boolean; clearedBanner: boolean; clearedBubble: boolean } {
        const existing = readStrict();
        const current = existing.members[input.targetAccountId];
        if (!current) {
            return { clearedTitle: false, clearedBanner: false, clearedBubble: false };
        }
        const noneSpecified = input.clearTitle === undefined && input.clearBanner === undefined && input.clearBubble === undefined;
        const doTitle = (noneSpecified ? true : Boolean(input.clearTitle)) && Boolean(current.customTitle);
        const doBanner = (noneSpecified ? true : Boolean(input.clearBanner)) && Boolean(current.customBanner);
        const doBubble = (noneSpecified ? true : Boolean(input.clearBubble)) && Boolean(current.customBubble);
        if (!doTitle && !doBanner && !doBubble) {
            return { clearedTitle: false, clearedBanner: false, clearedBubble: false };
        }
        const oldTitleStickerFile = doTitle ? (current.customTitle?.stickerAssetFileName ?? null) : null;
        const oldBannerFile = doBanner ? (current.customBanner?.assetFileName ?? null) : null;
        const oldBubbleBgFile = doBubble ? (current.customBubble?.assetFileName ?? null) : null;
        const oldBubbleStickerFile = doBubble ? (current.customBubble?.stickerAssetFileName ?? null) : null;
        const next = structuredClone(existing);
        const record = next.members[input.targetAccountId]!;
        if (doTitle) delete record.customTitle;
        if (doBanner) delete record.customBanner;
        if (doBubble) delete record.customBubble;
        const medals = listAllSpecialMedals(next);
        const shopItems = listAllShopItems(next);
        const resolved = resolveMemberCosmetics(record, medals, record.highestTierLevel, shopItems);
        record.cosmetics = {
            frameId: resolved.frameId,
            featuredBadgeId: resolved.featuredBadgeId,
            showcaseBadgeIds: resolved.showcaseBadgeIds,
            titleId: resolved.titleId,
            bannerId: resolved.bannerId,
            ...(resolved.shellSkinId ? { shellSkinId: resolved.shellSkinId } : {}),
            bubbleId: resolved.bubbleId,
        };
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'admin_clear_custom_cosmetics',
            medalId: 'member_custom_cosmetics',
            targetAccountIds: [input.targetAccountId],
            note: [doTitle ? 'title' : '', doBanner ? 'banner' : '', doBubble ? 'bubble' : ''].filter(Boolean).join(','),
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        unlinkUnreferencedShopAssets(next, [oldTitleStickerFile, oldBannerFile, oldBubbleBgFile, oldBubbleStickerFile]);
        return { clearedTitle: doTitle, clearedBanner: doBanner, clearedBubble: doBubble };
    },

    updateMemberCosmetics(input: {
        accountId: string;
        frameId?: string;
        featuredBadgeId?: string | null;
        showcaseBadgeIds?: string[];
        titleId?: string | null;
        bannerId?: string | null;
        bubbleId?: string | null;
        shellSkinId?: string | null;
        currentTierLevel?: number;
        nowMs: number;
    }): ResolvedMemberCosmetics {
        const existing = readStrict();
        const next = structuredClone(existing);
        const medals = listAllSpecialMedals(next);
        const medalMap = buildSpecialMedalMap(medals);
        const shopItems = listAllShopItems(next);
        const shopItemMap = buildShopItemMap(shopItems);
        const record = next.members[input.accountId] ?? emptyMemberRecord();
        if (input.currentTierLevel && input.currentTierLevel > record.highestTierLevel) {
            record.highestTierLevel = Math.min(5, Math.max(1, Math.floor(input.currentTierLevel)));
        }

        const unlockedBadges = computeUnlockedBadgeIds(record, medalMap);
        const unlockedFrames = computeUnlockedCustomFrameIds(record, medalMap, record.highestTierLevel, shopItemMap);
        const unlockedTitles = computeUnlockedTitleIds(record, medalMap, record.highestTierLevel, shopItemMap);
        const unlockedBanners = computeUnlockedBannerIds(record, shopItemMap);
        const unlockedBubbles = computeUnlockedBubbleIds(record, shopItemMap);

        const nextCosmetics: MemberCosmetics = { ...record.cosmetics, showcaseBadgeIds: [...record.cosmetics.showcaseBadgeIds] };

        if (input.frameId !== undefined) {
            if (!isValidPublicFrameId(input.frameId)) {
                throw new AccessError(400, 'invalid_frame', '无效的头像框标识');
            }
            if (!isFreePublicFrameId(input.frameId) && !unlockedFrames.has(input.frameId)) {
                throw new AccessError(403, 'cosmetic_locked', '该头像框尚未解锁或兑换');
            }
            nextCosmetics.frameId = input.frameId;
        }

        if (input.featuredBadgeId !== undefined) {
            if (input.featuredBadgeId !== null && !unlockedBadges.has(input.featuredBadgeId)) {
                throw new AccessError(403, 'cosmetic_locked', '该勋章尚未解锁，无法设为主徽章');
            }
            nextCosmetics.featuredBadgeId = input.featuredBadgeId;
        }

        if (input.showcaseBadgeIds !== undefined) {
            const deduped: string[] = [];
            for (const badgeId of input.showcaseBadgeIds) {
                if (!unlockedBadges.has(badgeId)) {
                    throw new AccessError(403, 'cosmetic_locked', '展柜包含尚未解锁的勋章');
                }
                if (!deduped.includes(badgeId)) deduped.push(badgeId);
            }
            if (deduped.length > MAX_SHOWCASE_BADGES) {
                throw new AccessError(400, 'too_many_showcase_badges', `展柜最多展示 ${MAX_SHOWCASE_BADGES} 枚勋章`);
            }
            nextCosmetics.showcaseBadgeIds = deduped;
        }

        if (input.titleId !== undefined) {
            if (input.titleId !== null && !unlockedTitles.has(input.titleId)) {
                throw new AccessError(403, 'cosmetic_locked', '该头衔尚未解锁或兑换');
            }
            nextCosmetics.titleId = input.titleId;
        }

        if (input.bannerId !== undefined) {
            if (input.bannerId !== null) {
                if (!isValidBannerId(input.bannerId)) {
                    throw new AccessError(400, 'invalid_banner', '无效的名片横幅标识');
                }
                if (!unlockedBanners.has(input.bannerId as PublicBannerId)) {
                    throw new AccessError(403, 'cosmetic_locked', '该名片横幅尚未在积分商店兑换');
                }
            }
            nextCosmetics.bannerId = input.bannerId;
        }

        if (input.bubbleId !== undefined) {
            if (input.bubbleId !== null) {
                if (!isValidBubbleId(input.bubbleId)) {
                    throw new AccessError(400, 'invalid_bubble', '无效的气泡主题标识');
                }
                if (!unlockedBubbles.has(input.bubbleId as PublicBubbleId)) {
                    throw new AccessError(403, 'cosmetic_locked', '该气泡主题尚未在积分商店兑换');
                }
            }
            nextCosmetics.bubbleId = input.bubbleId;
        }

        if (input.shellSkinId !== undefined) {
            if (input.shellSkinId !== null && !shopItems.some(item => item.kind === 'shell_skin'
                && item.cosmeticId === input.shellSkinId && record.redeemedItems[item.id]))
                throw new AccessError(403, 'skin_locked', '请先兑换该主界面皮肤');
            nextCosmetics.shellSkinId = input.shellSkinId;
        }
        record.cosmetics = nextCosmetics;
        next.members[input.accountId] = record;
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return resolveMemberCosmetics(record, medals, record.highestTierLevel, shopItems);
    },

    createCustomShopItem(input: {
        actorId: string;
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
        shellSkinConfig?: ShellSkinConfig;
        titlePalette?: TitlePalette;
        titleEffect?: TitleEffect;
        titleIconPosition?: TitleIconPosition;
        hidden?: boolean;
        sortOrder?: number;
        image?: { mimeType: ShopAssetMime; base64: string } | null;
        stickerImage?: { mimeType: ShopAssetMime; base64: string } | null;
        nowMs: number;
    }): PointsShopItemDef {
        const slug = input.slug.trim().toLowerCase();
        if (!SAFE_MEDAL_SLUG_RE.test(slug)) {
            throw new AccessError(400, 'invalid_slug', '商品标识需为 2-40 位小写字母、数字、下划线或短横线');
        }
        const id = `shop_item:custom_${slug}` as `shop_item:custom_${string}`;
        const existing = readStrict();
        if (existing.customShopItems[id]) {
            throw new AccessError(409, 'shop_item_exists', '已存在同标识的自定义商品');
        }
        const adminShopCount = Object.values(existing.customShopItems).filter((item) => item.source !== 'workshop').length;
        if (adminShopCount >= MAX_ADMIN_CUSTOM_SHOP_ITEMS) {
            throw new AccessError(400, 'shop_item_limit', `管理员工作室最多创建 ${MAX_ADMIN_CUSTOM_SHOP_ITEMS} 个自定义积分商品`);
        }
        const nameZh = cleanHonorText(input.nameZh, 32);
        const nameEn = cleanHonorText(input.nameEn || input.nameZh, 48);
        if (!nameZh) throw new AccessError(400, 'invalid_input', '请填写商品名称');
        if ((input.kind === 'frame' || input.kind === 'banner') && !input.image) {
            throw new AccessError(400, 'asset_required', '自定义头像框和横幅必须上传图片素材');
        }
        if (input.kind === 'bubble' && !input.image && !input.stickerImage) {
            throw new AccessError(400, 'asset_required', '自定义气泡至少需要上传背景图或角标贴图之一');
        }
        const cost = Math.max(0, Math.min(MAX_SHOP_ITEM_COST, Math.floor(input.cost)));
        const skin = validateSkin(input.kind, input.shellSkinConfig);
        const writtenAsset = (input.kind === 'frame' || input.kind === 'banner' || input.kind === 'bubble' || input.kind === 'shell_skin') && input.image
            ? writeShopAssetFile(input.image)
            : null;
        let writtenSticker: { fileName: string; mimeType: ShopAssetMime; size: number } | null = null;
        try {
            writtenSticker = (input.kind === 'bubble' || input.kind === 'shell_skin' || input.kind === 'title') && input.stickerImage
                ? writeShopAssetFile(input.stickerImage)
                : null;
        } catch (err) {
            if (writtenAsset) unlinkShopAssetFile(writtenAsset.fileName);
            throw err;
        }
        const stored: StoredCustomShopItem = {
            id,
            slug,
            kind: input.kind,
            cost,
            nameZh,
            nameEn: nameEn || nameZh,
            descriptionZh: cleanHonorText(input.descriptionZh ?? '', 160),
            descriptionEn: cleanHonorText(input.descriptionEn ?? input.descriptionZh ?? '', 200),
            cosmeticId: customShopCosmeticId(input.kind, slug),
            ...(input.kind === 'title' ? {
                titleZh: cleanHonorText(input.titleZh || nameZh, 20) || nameZh,
                titleEn: cleanHonorText(input.titleEn || nameEn || nameZh, 32) || nameEn || nameZh,
                titlePalette: normalizeTitlePalette(input.titlePalette),
                titleEffect: normalizeTitleEffect(input.titleEffect),
                titleIconPosition: normalizeTitleIconPosition(input.titleIconPosition),
            } : {}),
            badgeTextZh: input.badgeTextZh ? cleanHonorText(input.badgeTextZh, 16) || null : null,
            badgeTextEn: input.badgeTextEn ? cleanHonorText(input.badgeTextEn, 24) || null : null,
            rarityTag: input.rarityTag && SHOP_RARITY_TAG_SET.has(input.rarityTag) ? input.rarityTag : 'featured',
            ...skinAssets(skin, writtenAsset?.fileName ?? null, writtenSticker?.fileName ?? null),
            assetFileName: writtenAsset?.fileName ?? null,
            stickerAssetFileName: writtenSticker?.fileName ?? null,
            frameScale: clampFrameScale(input.frameScale),
            frameOffsetY: clampFrameOffsetY(input.frameOffsetY),
            bubbleTint: normalizeBubbleTint(input.bubbleTint),
            bubbleScrim: clampBubbleScrim(input.bubbleScrim),
            hidden: Boolean(input.hidden),
            sortOrder: typeof input.sortOrder === 'number' && Number.isFinite(input.sortOrder)
                ? Math.max(-1000, Math.min(10000, Math.floor(input.sortOrder)))
                : 100,
            createdAt: input.nowMs,
            updatedAt: input.nowMs,
            createdBy: input.actorId,
        };
        const next = structuredClone(existing);
        next.customShopItems[id] = stored;
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'create_shop_item',
            medalId: id,
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        try {
            writeAtomic(next);
        } catch (err) {
            if (writtenAsset) unlinkShopAssetFile(writtenAsset.fileName);
            if (writtenSticker) unlinkShopAssetFile(writtenSticker.fileName);
            throw err;
        }
        return toPublicCustomShopItem(stored);
    },

    updateCustomShopItem(input: {
        actorId: string;
        itemId: string;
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
        shellSkinConfig?: ShellSkinConfig;
        titlePalette?: TitlePalette;
        titleEffect?: TitleEffect;
        titleIconPosition?: TitleIconPosition;
        hidden?: boolean;
        sortOrder?: number;
        image?: { mimeType: ShopAssetMime; base64: string } | null;
        stickerImage?: { mimeType: ShopAssetMime; base64: string } | null;
        clearImage?: boolean;
        clearSticker?: boolean;
        nowMs: number;
    }): PointsShopItemDef {
        const existing = readStrict();
        const current = existing.customShopItems[input.itemId];
        if (!current) throw new AccessError(404, 'shop_item_not_found', '找不到该自定义商品');

        if (current.kind === 'bubble') {
            const willHaveBg = Boolean(input.image) || (!input.clearImage && Boolean(current.assetFileName));
            const willHaveSticker = Boolean(input.stickerImage) || (!input.clearSticker && Boolean(current.stickerAssetFileName));
            if (!willHaveBg && !willHaveSticker) {
                throw new AccessError(400, 'asset_required', '自定义气泡至少需要保留背景图或角标贴图之一');
            }
        }

        const skin = validateSkin(current.kind, input.shellSkinConfig, current);
        const writtenAsset = (current.kind === 'frame' || current.kind === 'banner' || current.kind === 'bubble' || current.kind === 'shell_skin') && input.image
            ? writeShopAssetFile(input.image)
            : null;
        let writtenSticker: { fileName: string; mimeType: ShopAssetMime; size: number } | null = null;
        try {
            writtenSticker = (current.kind === 'bubble' || current.kind === 'shell_skin' || current.kind === 'title') && input.stickerImage
                ? writeShopAssetFile(input.stickerImage)
                : null;
        } catch (err) {
            if (writtenAsset) unlinkShopAssetFile(writtenAsset.fileName);
            throw err;
        }

        const nextAssetFileName = writtenAsset
            ? writtenAsset.fileName
            : ((current.kind === 'bubble' || current.kind === 'shell_skin') && input.clearImage ? null : current.assetFileName);
        const nextStickerFileName = writtenSticker
            ? writtenSticker.fileName
            : ((current.kind === 'bubble' || current.kind === 'shell_skin' || current.kind === 'title') && input.clearSticker ? null : current.stickerAssetFileName);

        const nextNameZh = input.nameZh !== undefined ? (cleanHonorText(input.nameZh, 32) || current.nameZh) : current.nameZh;
        const nextNameEn = input.nameEn !== undefined ? (cleanHonorText(input.nameEn, 48) || current.nameEn) : current.nameEn;
        const prevAssets = collectCustomItemAssetNames(current);
        let updated: StoredCustomShopItem = {
            ...current,
            ...(input.cost !== undefined ? { cost: Math.max(0, Math.min(MAX_SHOP_ITEM_COST, Math.floor(input.cost))) } : {}),
            nameZh: nextNameZh,
            nameEn: nextNameEn,
            ...(input.descriptionZh !== undefined ? { descriptionZh: cleanHonorText(input.descriptionZh, 160) } : {}),
            ...(input.descriptionEn !== undefined ? { descriptionEn: cleanHonorText(input.descriptionEn, 200) } : {}),
            ...(current.kind === 'title' && input.titleZh !== undefined
                ? { titleZh: cleanHonorText(input.titleZh || nextNameZh, 20) || nextNameZh }
                : {}),
            ...(current.kind === 'title' && input.titleEn !== undefined
                ? { titleEn: cleanHonorText(input.titleEn || nextNameEn, 32) || nextNameEn }
                : {}),
            ...(current.kind === 'title' && input.titlePalette !== undefined
                ? { titlePalette: normalizeTitlePalette(input.titlePalette) }
                : {}),
            ...(current.kind === 'title' && input.titleEffect !== undefined
                ? { titleEffect: normalizeTitleEffect(input.titleEffect) }
                : {}),
            ...(current.kind === 'title' && input.titleIconPosition !== undefined
                ? { titleIconPosition: normalizeTitleIconPosition(input.titleIconPosition) }
                : {}),
            ...(input.badgeTextZh !== undefined ? { badgeTextZh: input.badgeTextZh ? cleanHonorText(input.badgeTextZh, 16) || null : null } : {}),
            ...(input.badgeTextEn !== undefined ? { badgeTextEn: input.badgeTextEn ? cleanHonorText(input.badgeTextEn, 24) || null : null } : {}),
            ...(input.rarityTag !== undefined && SHOP_RARITY_TAG_SET.has(input.rarityTag) ? { rarityTag: input.rarityTag } : {}),
            ...(input.frameScale !== undefined ? { frameScale: clampFrameScale(input.frameScale) } : {}),
            ...(input.frameOffsetY !== undefined ? { frameOffsetY: clampFrameOffsetY(input.frameOffsetY) } : {}),
            ...(input.bubbleTint !== undefined ? { bubbleTint: normalizeBubbleTint(input.bubbleTint) } : {}),
            ...(input.bubbleScrim !== undefined ? { bubbleScrim: clampBubbleScrim(input.bubbleScrim) } : {}),
            ...(input.hidden !== undefined ? { hidden: Boolean(input.hidden) } : {}),
            ...(input.sortOrder !== undefined ? { sortOrder: Math.max(-1000, Math.min(10000, Math.floor(input.sortOrder))) } : {}),
            ...skinAssets(skin, nextAssetFileName, nextStickerFileName),
            assetFileName: nextAssetFileName,
            stickerAssetFileName: (current.kind === 'bubble' || current.kind === 'shell_skin' || current.kind === 'title') ? nextStickerFileName : null,
            updatedAt: Math.max(input.nowMs, (current.updatedAt ?? current.createdAt ?? 0) + 1),
        };
        if (current.source === 'workshop') {
            const beforeSnap = snapshotFromCustomShopItem(current);
            const afterSnap = snapshotFromCustomShopItem(updated);
            if (JSON.stringify(beforeSnap) !== JSON.stringify(afterSnap)) {
                const baseHistory = ensureWorkshopVersionHistory(current);
                const currentVersion = current.version ?? baseHistory[baseHistory.length - 1]?.version ?? 1;
                const nextVersion = currentVersion + 1;
                const nextHistory = appendWorkshopVersion(baseHistory, {
                    version: nextVersion,
                    createdAt: input.nowMs,
                    actorId: input.actorId,
                    actorName: null,
                    changeNote: '管理员更新',
                    rolledBackFromVersion: null,
                    published: current.reviewStatus === 'published',
                    snapshot: afterSnap,
                });
                updated = {
                    ...updated,
                    version: nextVersion,
                    latestChangeNote: '管理员更新',
                    versions: nextHistory,
                    ...(updated.pendingRevision ? {
                        pendingRevision: {
                            ...updated.pendingRevision,
                            targetVersion: nextVersion + 1,
                        },
                    } : {}),
                };
            }
        }
        const next = structuredClone(existing);
        next.customShopItems[input.itemId] = updated;
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'update_shop_item',
            medalId: input.itemId,
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        try {
            writeAtomic(next);
        } catch (err) {
            if (writtenAsset) unlinkShopAssetFile(writtenAsset.fileName);
            if (writtenSticker) unlinkShopAssetFile(writtenSticker.fileName);
            throw err;
        }
        unlinkUnreferencedShopAssets(next, prevAssets);
        return toPublicCustomShopItem(updated, { includeTotalRoyalty: true, includeDraftState: true });
    },

    deleteCustomShopItem(input: { actorId: string; itemId: string; nowMs: number }): { refundedOwners: number; clawedBackRoyalty: number } {
        const existing = readStrict();
        const current = existing.customShopItems[input.itemId];
        if (!current) throw new AccessError(404, 'shop_item_not_found', '找不到该自定义商品');

        const next = structuredClone(existing);
        delete next.customShopItems[input.itemId];
        const remainingMedals = listAllSpecialMedals(next);
        const remainingShopItems = listAllShopItems(next);
        let refundedOwners = 0;
        let clawedBackRoyalty = 0;
        const royaltyClawbackByCreator = new Map<string, number>();
        for (const [memberId, record] of Object.entries(next.members)) {
            const owned = record.redeemedItems[input.itemId];
            if (owned) {
                const paidCost = Math.max(0, Math.floor(owned.cost || 0));
                if (paidCost > 0 && !owned.isCreatorGrant) {
                    refundedOwners += 1;
                    // Preserve the original purchase row before removing redeemedItems so statements stay balanced.
                    next.pointsLedger.push({
                        id: `ptl_${randomUUID().slice(0, 12)}`,
                        at: owned.redeemedAt,
                        kind: 'shop_redeem',
                        actorId: memberId,
                        fromAccountId: memberId,
                        grossAmount: paidCost,
                        taxAmount: 0,
                        netAmount: paidCost,
                        itemId: current.id,
                        itemNameZh: current.nameZh,
                        itemNameEn: current.nameEn,
                    });
                    next.pointsLedger.push({
                        id: `ptl_${randomUUID().slice(0, 12)}`,
                        at: input.nowMs,
                        kind: 'shop_refund',
                        actorId: input.actorId,
                        toAccountId: memberId,
                        grossAmount: paidCost,
                        taxAmount: 0,
                        netAmount: paidCost,
                        itemId: current.id,
                        itemNameZh: current.nameZh,
                        itemNameEn: current.nameEn,
                    });
                }
                if (owned.royaltyPaid && owned.royaltyPaid > 0 && owned.royaltyRecipientId) {
                    const amt = Math.floor(owned.royaltyPaid);
                    // Preserve the original creator royalty row before removing redeemedItems.
                    next.pointsLedger.push({
                        id: `ptl_${randomUUID().slice(0, 12)}`,
                        at: owned.redeemedAt,
                        kind: 'workshop_royalty',
                        actorId: memberId,
                        fromAccountId: memberId,
                        toAccountId: owned.royaltyRecipientId,
                        grossAmount: amt,
                        taxAmount: 0,
                        netAmount: amt,
                        itemId: current.id,
                        itemNameZh: current.nameZh,
                        itemNameEn: current.nameEn,
                    });
                    royaltyClawbackByCreator.set(
                        owned.royaltyRecipientId,
                        (royaltyClawbackByCreator.get(owned.royaltyRecipientId) ?? 0) + amt,
                    );
                }
                delete record.redeemedItems[input.itemId];
                record.spentPoints = Math.max(0, record.spentPoints - paidCost);
            }
            const resolved = resolveMemberCosmetics(record, remainingMedals, record.highestTierLevel, remainingShopItems);
            record.cosmetics = {
                frameId: resolved.frameId,
                featuredBadgeId: resolved.featuredBadgeId,
                showcaseBadgeIds: resolved.showcaseBadgeIds,
                titleId: resolved.titleId,
                bannerId: resolved.bannerId,
                ...(resolved.shellSkinId ? { shellSkinId: resolved.shellSkinId } : {}),
                bubbleId: resolved.bubbleId,
            };
        }
        for (const [creatorId, clawback] of royaltyClawbackByCreator.entries()) {
            const creatorRec = next.members[creatorId];
            if (!creatorRec) continue;
            const prevRoyalty = Math.max(0, Math.floor(creatorRec.royaltyPoints ?? 0));
            const actualClawback = Math.min(prevRoyalty, clawback);
            creatorRec.royaltyPoints = prevRoyalty - actualClawback;
            clawedBackRoyalty += actualClawback;
            if (actualClawback > 0) {
                next.pointsLedger.push({
                    id: `ptl_${randomUUID().slice(0, 12)}`,
                    at: input.nowMs,
                    kind: 'royalty_clawback',
                    actorId: input.actorId,
                    fromAccountId: creatorId,
                    grossAmount: actualClawback,
                    taxAmount: 0,
                    netAmount: actualClawback,
                    itemId: current.id,
                    itemNameZh: current.nameZh,
                    itemNameEn: current.nameEn,
                });
            }
        }
        if (next.pointsLedger.length > MAX_POINTS_LEDGER) next.pointsLedger = next.pointsLedger.slice(-MAX_POINTS_LEDGER);
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'delete_shop_item',
            medalId: input.itemId,
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        unlinkUnreferencedShopAssets(next, collectCustomItemAssetNames(current));
        return { refundedOwners, clawedBackRoyalty };
    },

    submitWorkshopItem(input: {
        creatorAccountId: string;
        creatorName?: string | null;
        slug?: string | null;
        kind: PointsShopItemKind;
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
        shellSkinConfig?: ShellSkinConfig;
        titlePalette?: TitlePalette;
        titleEffect?: TitleEffect;
        titleIconPosition?: TitleIconPosition;
        changeNote?: string | null;
        image?: { mimeType: ShopAssetMime; base64: string } | null;
        stickerImage?: { mimeType: ShopAssetMime; base64: string } | null;
        nowMs: number;
    }): PointsShopItemDef {
        const existing = readStrict();
        if (!existing.communityConfig.honorsEnabled || !existing.communityConfig.pointsShopEnabled) {
            throw new AccessError(403, 'feature_disabled', '管理员已关闭积分兑换商店与创意工坊');
        }
        const allWorkshop = Object.values(existing.customShopItems).filter((item) => item.source === 'workshop');
        if (allWorkshop.length >= MAX_WORKSHOP_SHOP_ITEMS) {
            throw new AccessError(400, 'workshop_item_limit', `全站创意工坊最多保留 ${MAX_WORKSHOP_SHOP_ITEMS} 件作品，请管理员清理已驳回或过期条目后再提交`);
        }
        const mine = allWorkshop.filter((item) => item.creatorAccountId === input.creatorAccountId);
        if (mine.length >= WORKSHOP_MAX_ITEMS_PER_CREATOR) {
            throw new AccessError(400, 'workshop_creator_limit', `每位成员最多提交 ${WORKSHOP_MAX_ITEMS_PER_CREATOR} 件创意工坊作品`);
        }
        const pendingMine = mine.filter((item) => item.reviewStatus === 'pending' || item.pendingRevision?.reviewStatus === 'pending');
        if (pendingMine.length >= WORKSHOP_MAX_PENDING_PER_CREATOR) {
            throw new AccessError(400, 'workshop_pending_limit', `同时最多保留 ${WORKSHOP_MAX_PENDING_PER_CREATOR} 件待审核作品，请等待管理员审核后再提交`);
        }

        const nameZh = cleanHonorText(input.nameZh, 32);
        const nameEn = cleanHonorText(input.nameEn || input.nameZh, 48) || nameZh;
        if (!nameZh) throw new AccessError(400, 'invalid_input', '请填写作品名称');

        let titleZh: string | undefined;
        let titleEn: string | undefined;
        if (input.kind === 'title') {
            const rawTitleZh = cleanHonorText(input.titleZh || nameZh, WORKSHOP_TITLE_MAX_LEN + 2);
            if (rawTitleZh.length < WORKSHOP_TITLE_MIN_LEN || rawTitleZh.length > WORKSHOP_TITLE_MAX_LEN) {
                throw new AccessError(
                    400,
                    'invalid_workshop_title',
                    `工坊称号需为 ${WORKSHOP_TITLE_MIN_LEN}–${WORKSHOP_TITLE_MAX_LEN} 个字符`,
                );
            }
            titleZh = rawTitleZh;
            titleEn = cleanHonorText(input.titleEn || nameEn || rawTitleZh, 32) || rawTitleZh;
        }

        if ((input.kind === 'frame' || input.kind === 'banner') && !input.image) {
            throw new AccessError(400, 'asset_required', '创意工坊头像框与名片横幅必须上传图片素材');
        }
        if (input.kind === 'bubble' && !input.image && !input.stickerImage) {
            throw new AccessError(400, 'asset_required', '创意工坊聊天气泡至少需要上传背景图或角标贴图之一');
        }

        const rawSlug = (input.slug ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^[_-]+|[_-]+$/g, '');
        let slug = rawSlug && SAFE_MEDAL_SLUG_RE.test(rawSlug)
            ? rawSlug
            : `ws_${input.kind}_${randomUUID().slice(0, 8)}`;
        if (existing.customShopItems[`shop_item:custom_${slug}`]) {
            const basePrefix = slug.slice(0, 31).replace(/[_-]+$/, '') || `ws_${input.kind}`;
            slug = `${basePrefix}_${randomUUID().slice(0, 6)}`;
        }
        if (!SAFE_MEDAL_SLUG_RE.test(slug)) {
            slug = `ws_${input.kind}_${randomUUID().slice(0, 8)}`;
        }
        const id = `shop_item:custom_${slug}` as `shop_item:custom_${string}`;
        if (existing.customShopItems[id]) {
            throw new AccessError(409, 'shop_item_exists', '作品标识冲突，请重试');
        }

        const cost = workshopItemCostForKind(input.kind);
        const skin = validateSkin(input.kind, input.shellSkinConfig);
        const writtenAsset = (input.kind === 'frame' || input.kind === 'banner' || input.kind === 'bubble' || input.kind === 'shell_skin') && input.image
            ? writeShopAssetFile(input.image)
            : null;
        let writtenSticker: { fileName: string; mimeType: ShopAssetMime; size: number } | null = null;
        try {
            writtenSticker = (input.kind === 'bubble' || input.kind === 'shell_skin' || input.kind === 'title') && input.stickerImage
                ? writeShopAssetFile(input.stickerImage)
                : null;
        } catch (err) {
            if (writtenAsset) unlinkShopAssetFile(writtenAsset.fileName);
            throw err;
        }

        const cleanChangeNote = input.changeNote ? cleanHonorText(input.changeNote, 160) || null : null;
        const stored: StoredCustomShopItem = {
            id,
            slug,
            kind: input.kind,
            cost,
            nameZh,
            nameEn,
            descriptionZh: cleanHonorText(input.descriptionZh ?? '', 160),
            descriptionEn: cleanHonorText(input.descriptionEn ?? input.descriptionZh ?? '', 200),
            cosmeticId: customShopCosmeticId(input.kind, slug),
            ...(titleZh ? { titleZh } : {}),
            ...(titleEn ? { titleEn } : {}),
            ...(input.kind === 'title' ? {
                titlePalette: normalizeTitlePalette(input.titlePalette),
                titleEffect: normalizeTitleEffect(input.titleEffect),
                titleIconPosition: normalizeTitleIconPosition(input.titleIconPosition),
            } : {}),
            badgeTextZh: input.badgeTextZh ? cleanHonorText(input.badgeTextZh, 16) || null : '创意工坊',
            badgeTextEn: input.badgeTextEn ? cleanHonorText(input.badgeTextEn, 24) || null : 'Workshop',
            rarityTag: input.rarityTag && SHOP_RARITY_TAG_SET.has(input.rarityTag) ? input.rarityTag : 'featured',
            ...skinAssets(skin, writtenAsset?.fileName ?? null, writtenSticker?.fileName ?? null),
            assetFileName: writtenAsset?.fileName ?? null,
            stickerAssetFileName: writtenSticker?.fileName ?? null,
            frameScale: clampFrameScale(input.frameScale),
            frameOffsetY: clampFrameOffsetY(input.frameOffsetY),
            bubbleTint: normalizeBubbleTint(input.bubbleTint),
            bubbleScrim: clampBubbleScrim(input.bubbleScrim),
            hidden: true,
            sortOrder: 80,
            createdAt: input.nowMs,
            updatedAt: input.nowMs,
            createdBy: input.creatorAccountId,
            source: 'workshop',
            creatorAccountId: input.creatorAccountId,
            reviewStatus: 'pending',
            rejectionNote: null,
            reviewedBy: null,
            reviewedAt: null,
            royaltyRate: WORKSHOP_ROYALTY_RATE,
            salesCount: 0,
            totalRoyaltyPaid: 0,
            version: 1,
            latestChangeNote: cleanChangeNote,
            versions: [],
            pendingRevision: null,
        };
        stored.versions = [{
            version: 1,
            createdAt: input.nowMs,
            actorId: input.creatorAccountId,
            actorName: input.creatorName ? cleanHonorText(input.creatorName, 48) || null : null,
            changeNote: cleanChangeNote,
            rolledBackFromVersion: null,
            published: false,
            snapshot: snapshotFromCustomShopItem(stored),
        }];
        const next = structuredClone(existing);
        next.customShopItems[id] = stored;
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.creatorAccountId,
            action: 'submit_workshop_item',
            medalId: id,
            ...(cleanChangeNote ? { note: cleanChangeNote } : {}),
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        try {
            writeAtomic(next);
        } catch (err) {
            if (writtenAsset) unlinkShopAssetFile(writtenAsset.fileName);
            if (writtenSticker) unlinkShopAssetFile(writtenSticker.fileName);
            throw err;
        }
        return toPublicCustomShopItem(stored, { includeTotalRoyalty: true, includeDraftState: true });
    },

    updateWorkshopItem(input: {
        creatorAccountId: string;
        creatorName?: string | null;
        itemId: string;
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
        shellSkinConfig?: ShellSkinConfig;
        titlePalette?: TitlePalette;
        titleEffect?: TitleEffect;
        titleIconPosition?: TitleIconPosition;
        changeNote?: string | null;
        image?: { mimeType: ShopAssetMime; base64: string } | null;
        stickerImage?: { mimeType: ShopAssetMime; base64: string } | null;
        clearImage?: boolean;
        clearSticker?: boolean;
        nowMs: number;
    }): PointsShopItemDef {
        const existing = readStrict();
        if (!existing.communityConfig.honorsEnabled || !existing.communityConfig.pointsShopEnabled) {
            throw new AccessError(403, 'feature_disabled', '管理员已关闭积分兑换商店与创意工坊');
        }
        const current = existing.customShopItems[input.itemId];
        if (!current || current.source !== 'workshop') {
            throw new AccessError(404, 'shop_item_not_found', '找不到该创意工坊作品');
        }
        if (current.creatorAccountId !== input.creatorAccountId) {
            throw new AccessError(403, 'forbidden', '仅作者本人可修改该创意工坊作品');
        }

        const isPublished = current.reviewStatus === 'published';
        const alreadyPending = current.reviewStatus === 'pending' || current.pendingRevision?.reviewStatus === 'pending';
        if (!alreadyPending) {
            const pendingCount = Object.values(existing.customShopItems).filter(
                (item) => item.source === 'workshop'
                    && item.creatorAccountId === input.creatorAccountId
                    && (item.reviewStatus === 'pending' || item.pendingRevision?.reviewStatus === 'pending'),
            ).length;
            if (pendingCount >= WORKSHOP_MAX_PENDING_PER_CREATOR) {
                throw new AccessError(400, 'workshop_pending_limit', `同时最多保留 ${WORKSHOP_MAX_PENDING_PER_CREATOR} 件待审核作品`);
            }
        }

        const baseSnap: StoredWorkshopSnapshot = isPublished && current.pendingRevision
            ? { ...current.pendingRevision.snapshot }
            : snapshotFromCustomShopItem(current);

        if (current.kind === 'bubble') {
            const willHaveBg = Boolean(input.image) || (!input.clearImage && Boolean(baseSnap.assetFileName));
            const willHaveSticker = Boolean(input.stickerImage) || (!input.clearSticker && Boolean(baseSnap.stickerAssetFileName));
            if (!willHaveBg && !willHaveSticker) {
                throw new AccessError(400, 'asset_required', '创意工坊聊天气泡至少需要保留背景图或角标贴图之一');
            }
        }
        let nextTitleZh = baseSnap.titleZh;
        if (current.kind === 'title' && input.titleZh !== undefined) {
            const cleaned = cleanHonorText(input.titleZh || '', WORKSHOP_TITLE_MAX_LEN + 2);
            if (cleaned.length < WORKSHOP_TITLE_MIN_LEN || cleaned.length > WORKSHOP_TITLE_MAX_LEN) {
                throw new AccessError(
                    400,
                    'invalid_workshop_title',
                    `工坊称号需为 ${WORKSHOP_TITLE_MIN_LEN}–${WORKSHOP_TITLE_MAX_LEN} 个字符`,
                );
            }
            nextTitleZh = cleaned;
        }

        const skin = validateSkin(current.kind, input.shellSkinConfig, baseSnap);
        const writtenAsset = (current.kind === 'frame' || current.kind === 'banner' || current.kind === 'bubble' || current.kind === 'shell_skin') && input.image
            ? writeShopAssetFile(input.image)
            : null;
        let writtenSticker: { fileName: string; mimeType: ShopAssetMime; size: number } | null = null;
        try {
            writtenSticker = (current.kind === 'bubble' || current.kind === 'shell_skin' || current.kind === 'title') && input.stickerImage
                ? writeShopAssetFile(input.stickerImage)
                : null;
        } catch (err) {
            if (writtenAsset) unlinkShopAssetFile(writtenAsset.fileName);
            throw err;
        }

        const nextAssetFileName = writtenAsset
            ? writtenAsset.fileName
            : ((current.kind === 'bubble' || current.kind === 'shell_skin') && input.clearImage ? null : baseSnap.assetFileName);
        const nextStickerFileName = writtenSticker
            ? writtenSticker.fileName
            : ((current.kind === 'bubble' || current.kind === 'shell_skin' || current.kind === 'title') && input.clearSticker ? null : baseSnap.stickerAssetFileName);
        const nextNameZh = input.nameZh !== undefined ? (cleanHonorText(input.nameZh, 32) || baseSnap.nameZh) : baseSnap.nameZh;
        const nextNameEn = input.nameEn !== undefined ? (cleanHonorText(input.nameEn, 48) || baseSnap.nameEn) : baseSnap.nameEn;
        const cleanChangeNote = input.changeNote !== undefined
            ? (input.changeNote ? cleanHonorText(input.changeNote, 160) || null : null)
            : null;

        const nextSnap: StoredWorkshopSnapshot = {
            nameZh: nextNameZh,
            nameEn: nextNameEn,
            descriptionZh: input.descriptionZh !== undefined ? cleanHonorText(input.descriptionZh, 160) : baseSnap.descriptionZh,
            descriptionEn: input.descriptionEn !== undefined ? cleanHonorText(input.descriptionEn, 200) : baseSnap.descriptionEn,
            ...(current.kind === 'title' ? {
                titleZh: nextTitleZh || nextNameZh,
                titleEn: input.titleEn !== undefined
                    ? (cleanHonorText(input.titleEn || nextNameEn, 32) || nextNameEn)
                    : (baseSnap.titleEn || nextNameEn),
                titlePalette: input.titlePalette !== undefined
                    ? normalizeTitlePalette(input.titlePalette)
                    : normalizeTitlePalette(baseSnap.titlePalette),
                titleEffect: input.titleEffect !== undefined
                    ? normalizeTitleEffect(input.titleEffect)
                    : normalizeTitleEffect(baseSnap.titleEffect),
                titleIconPosition: input.titleIconPosition !== undefined
                    ? normalizeTitleIconPosition(input.titleIconPosition)
                    : normalizeTitleIconPosition(baseSnap.titleIconPosition),
            } : {}),
            badgeTextZh: input.badgeTextZh !== undefined
                ? (input.badgeTextZh ? cleanHonorText(input.badgeTextZh, 16) || null : null)
                : baseSnap.badgeTextZh,
            badgeTextEn: input.badgeTextEn !== undefined
                ? (input.badgeTextEn ? cleanHonorText(input.badgeTextEn, 24) || null : null)
                : baseSnap.badgeTextEn,
            rarityTag: input.rarityTag !== undefined && SHOP_RARITY_TAG_SET.has(input.rarityTag)
                ? input.rarityTag
                : baseSnap.rarityTag,
            ...skinAssets(skin, nextAssetFileName, nextStickerFileName),
            assetFileName: nextAssetFileName,
            stickerAssetFileName: (current.kind === 'bubble' || current.kind === 'shell_skin' || current.kind === 'title') ? nextStickerFileName : null,
            frameScale: input.frameScale !== undefined ? clampFrameScale(input.frameScale) : baseSnap.frameScale,
            frameOffsetY: input.frameOffsetY !== undefined ? clampFrameOffsetY(input.frameOffsetY) : baseSnap.frameOffsetY,
            bubbleTint: input.bubbleTint !== undefined ? normalizeBubbleTint(input.bubbleTint) : baseSnap.bubbleTint,
            bubbleScrim: input.bubbleScrim !== undefined ? clampBubbleScrim(input.bubbleScrim) : baseSnap.bubbleScrim,
        };

        const prevAssets = collectCustomItemAssetNames(current);
        const baseHistory = ensureWorkshopVersionHistory(current);
        const currentVersion = current.version ?? baseHistory[baseHistory.length - 1]?.version ?? 1;
        const next = structuredClone(existing);

        let updated: StoredCustomShopItem;
        if (isPublished) {
            // Live published item stays completely untouched until admin approves this new revision.
            const targetVersion = currentVersion + 1;
            const revUpdatedAt = Math.max(
                input.nowMs,
                (current.pendingRevision?.updatedAt ?? current.updatedAt ?? current.createdAt ?? 0) + 1,
            );
            updated = {
                ...current,
                version: currentVersion,
                versions: baseHistory,
                pendingRevision: {
                    targetVersion,
                    submittedAt: current.pendingRevision?.submittedAt ?? input.nowMs,
                    updatedAt: revUpdatedAt,
                    changeNote: cleanChangeNote ?? current.pendingRevision?.changeNote ?? null,
                    rolledBackFromVersion: null,
                    reviewStatus: 'pending',
                    rejectionNote: null,
                    reviewedBy: null,
                    reviewedAt: null,
                    snapshot: nextSnap,
                },
            };
        } else {
            const nextVersion = currentVersion + 1;
            const nextHistory = appendWorkshopVersion(baseHistory, {
                version: nextVersion,
                createdAt: input.nowMs,
                actorId: input.creatorAccountId,
                actorName: input.creatorName ? cleanHonorText(input.creatorName, 48) || null : null,
                changeNote: cleanChangeNote,
                rolledBackFromVersion: null,
                published: false,
                snapshot: nextSnap,
            });
            updated = {
                ...current,
                cost: workshopItemCostForKind(current.kind),
                ...nextSnap,
                updatedAt: Math.max(input.nowMs, (current.updatedAt ?? current.createdAt ?? 0) + 1),
                reviewStatus: 'pending',
                hidden: true,
                rejectionNote: null,
                reviewedBy: null,
                reviewedAt: null,
                version: nextVersion,
                latestChangeNote: cleanChangeNote,
                versions: nextHistory,
                pendingRevision: null,
            };
        }

        next.customShopItems[input.itemId] = updated;
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.creatorAccountId,
            action: 'update_workshop_item',
            medalId: input.itemId,
            ...(cleanChangeNote ? { note: cleanChangeNote } : {}),
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        try {
            writeAtomic(next);
        } catch (err) {
            if (writtenAsset) unlinkShopAssetFile(writtenAsset.fileName);
            if (writtenSticker) unlinkShopAssetFile(writtenSticker.fileName);
            throw err;
        }
        unlinkUnreferencedShopAssets(next, prevAssets);
        return toPublicCustomShopItem(updated, { includeTotalRoyalty: true, includeDraftState: true });
    },

    listWorkshopItemVersions(input: {
        itemId: string;
        viewerAccountId: string;
        viewerRole: 'admin' | 'executive' | 'co_admin' | 'member';
    }): {
        itemId: string;
        currentVersion: number;
        versionCount: number;
        canEdit: boolean;
        canRollback: boolean;
        pendingRevision: WorkshopPendingRevisionView | null;
        versions: WorkshopVersionView[];
    } {
        const state = readForDisplay();
        const current = state.customShopItems[input.itemId];
        if (!current || current.source !== 'workshop') {
            throw new AccessError(404, 'shop_item_not_found', '找不到该创意工坊作品');
        }
        const isAuthor = current.creatorAccountId === input.viewerAccountId;
        const isAdmin = input.viewerRole === 'admin';
        const canSeeDrafts = isAuthor || isAdmin;
        if (!canSeeDrafts && (current.reviewStatus !== 'published' || current.hidden)) {
            throw new AccessError(404, 'shop_item_not_found', '找不到该创意工坊作品');
        }
        const history = ensureWorkshopVersionHistory(current);
        const visible = canSeeDrafts ? history : history.filter((v) => v.published);
        const currentVersion = current.version ?? history[history.length - 1]?.version ?? 1;
        return {
            itemId: current.id,
            currentVersion,
            versionCount: visible.length,
            canEdit: isAuthor,
            canRollback: canSeeDrafts,
            pendingRevision: canSeeDrafts && current.pendingRevision
                ? toPublicPendingRevision(current.kind, current.pendingRevision)
                : null,
            versions: [...visible]
                .sort((a, b) => b.version - a.version)
                .map((v) => toPublicWorkshopVersion(current.kind, v)),
        };
    },

    rollbackWorkshopItem(input: {
        actorId: string;
        actorRole: 'admin' | 'executive' | 'co_admin' | 'member';
        actorName?: string | null;
        itemId: string;
        targetVersion: number;
        changeNote?: string | null;
        nowMs: number;
    }): {
        item: PointsShopItemDef;
        currentVersion: number;
        targetVersion?: number;
        rolledBackFromVersion: number;
        reviewRequired: boolean;
    } {
        const existing = readStrict();
        if (input.actorRole !== 'admin' && (!existing.communityConfig.honorsEnabled || !existing.communityConfig.pointsShopEnabled)) {
            throw new AccessError(403, 'feature_disabled', '管理员已关闭积分兑换商店与创意工坊');
        }
        const current = existing.customShopItems[input.itemId];
        if (!current || current.source !== 'workshop') {
            throw new AccessError(404, 'shop_item_not_found', '找不到该创意工坊作品');
        }
        const isAuthor = current.creatorAccountId === input.actorId;
        const isAdmin = input.actorRole === 'admin';
        if (!isAuthor && !isAdmin) {
            throw new AccessError(403, 'forbidden', '仅作者本人或管理员可回滚该作品版本');
        }
        const baseHistory = ensureWorkshopVersionHistory(current);
        const currentVersion = current.version ?? baseHistory[baseHistory.length - 1]?.version ?? 1;
        if (input.targetVersion === currentVersion) {
            throw new AccessError(400, 'already_at_version', '当前已是该版本，无需回滚');
        }
        const target = baseHistory.find((v) => v.version === input.targetVersion);
        if (!target) {
            throw new AccessError(404, 'version_not_found', `未找到版本 v${input.targetVersion}`);
        }
        if (target.snapshot.assetFileName && !existsShopAssetFile(target.snapshot.assetFileName)) {
            throw new AccessError(409, 'version_asset_missing', `版本 v${input.targetVersion} 的图片素材已不存在，无法回滚`);
        }
        if (target.snapshot.stickerAssetFileName && !existsShopAssetFile(target.snapshot.stickerAssetFileName)) {
            throw new AccessError(409, 'version_asset_missing', `版本 v${input.targetVersion} 的角标素材已不存在，无法回滚`);
        }

        const nextVersion = currentVersion + 1;
        const cleanNote = input.changeNote
            ? cleanHonorText(input.changeNote, 160) || null
            : `回滚至 v${input.targetVersion}`;
        const prevAssets = collectCustomItemAssetNames(current);
        const next = structuredClone(existing);

        let updated: StoredCustomShopItem;
        let reviewRequired = false;

        if (current.reviewStatus === 'published') {
            if (target.published || isAdmin) {
                // Target snapshot already passed moderation (or actor is admin): apply live immediately with monotonic version!
                const nextHistory = appendWorkshopVersion(baseHistory, {
                    version: nextVersion,
                    createdAt: input.nowMs,
                    actorId: input.actorId,
                    actorName: input.actorName ? cleanHonorText(input.actorName, 48) || null : null,
                    changeNote: cleanNote,
                    rolledBackFromVersion: input.targetVersion,
                    published: true,
                    snapshot: { ...target.snapshot },
                });
                updated = {
                    ...current,
                    ...target.snapshot,
                    updatedAt: Math.max(input.nowMs, (current.updatedAt ?? current.createdAt ?? 0) + 1),
                    version: nextVersion,
                    latestChangeNote: cleanNote,
                    versions: nextHistory,
                    pendingRevision: null,
                };
                reviewRequired = false;
            } else {
                // Unapproved historical draft cannot bypass moderation on a published item: queue as pendingRevision.
                const alreadyPending = current.pendingRevision?.reviewStatus === 'pending';
                if (!alreadyPending) {
                    const pendingCount = Object.values(existing.customShopItems).filter(
                        (item) => item.source === 'workshop'
                            && item.creatorAccountId === current.creatorAccountId
                            && (item.reviewStatus === 'pending' || item.pendingRevision?.reviewStatus === 'pending'),
                    ).length;
                    if (pendingCount >= WORKSHOP_MAX_PENDING_PER_CREATOR) {
                        throw new AccessError(400, 'workshop_pending_limit', `同时最多保留 ${WORKSHOP_MAX_PENDING_PER_CREATOR} 件待审核作品`);
                    }
                }
                const revUpdatedAt = Math.max(
                    input.nowMs,
                    (current.pendingRevision?.updatedAt ?? current.updatedAt ?? current.createdAt ?? 0) + 1,
                );
                updated = {
                    ...current,
                    version: currentVersion,
                    versions: baseHistory,
                    pendingRevision: {
                        targetVersion: nextVersion,
                        submittedAt: input.nowMs,
                        updatedAt: revUpdatedAt,
                        changeNote: cleanNote,
                        rolledBackFromVersion: input.targetVersion,
                        reviewStatus: 'pending',
                        rejectionNote: null,
                        reviewedBy: null,
                        reviewedAt: null,
                        snapshot: { ...target.snapshot },
                    },
                };
                reviewRequired = true;
            }
        } else {
            const nextHistory = appendWorkshopVersion(baseHistory, {
                version: nextVersion,
                createdAt: input.nowMs,
                actorId: input.actorId,
                actorName: input.actorName ? cleanHonorText(input.actorName, 48) || null : null,
                changeNote: cleanNote,
                rolledBackFromVersion: input.targetVersion,
                published: false,
                snapshot: { ...target.snapshot },
            });
            updated = {
                ...current,
                ...target.snapshot,
                updatedAt: Math.max(input.nowMs, (current.updatedAt ?? current.createdAt ?? 0) + 1),
                reviewStatus: 'pending',
                hidden: true,
                rejectionNote: null,
                reviewedBy: null,
                reviewedAt: null,
                version: nextVersion,
                latestChangeNote: cleanNote,
                versions: nextHistory,
                pendingRevision: null,
            };
            reviewRequired = true;
        }

        next.customShopItems[input.itemId] = updated;
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'rollback_workshop_item',
            medalId: input.itemId,
            note: `v${currentVersion}->v${nextVersion}(from v${input.targetVersion})`,
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        unlinkUnreferencedShopAssets(next, prevAssets);
        return {
            item: toPublicCustomShopItem(updated, { includeTotalRoyalty: true, includeDraftState: true }),
            currentVersion: updated.version ?? currentVersion,
            ...(reviewRequired && current.reviewStatus === 'published' ? { targetVersion: nextVersion } : {}),
            rolledBackFromVersion: input.targetVersion,
            reviewRequired,
        };
    },

    withdrawWorkshopItem(input: {
        creatorAccountId: string;
        itemId: string;
        nowMs: number;
    }): { action: 'deleted' | 'unlisted'; itemId: string } {
        const existing = readStrict();
        const current = existing.customShopItems[input.itemId];
        if (!current || current.source !== 'workshop') {
            throw new AccessError(404, 'shop_item_not_found', '找不到该创意工坊作品');
        }
        if (current.creatorAccountId !== input.creatorAccountId) {
            throw new AccessError(403, 'forbidden', '仅作者本人可撤回或下架该作品');
        }
        const next = structuredClone(existing);
        const prevAssets = collectCustomItemAssetNames(current);
        const hasPaidSales = Math.max(0, Math.floor(current.salesCount ?? 0)) > 0;
        if (current.reviewStatus === 'published' && hasPaidSales) {
            next.customShopItems[input.itemId] = { ...current, hidden: true, pendingRevision: null };
            next.auditLog.push({
                id: `aud_${randomUUID().slice(0, 12)}`,
                at: input.nowMs,
                actorId: input.creatorAccountId,
                action: 'withdraw_workshop_item',
                medalId: input.itemId,
                note: 'unlisted',
            });
            if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
            next.updatedAt = input.nowMs;
            writeAtomic(next);
            unlinkUnreferencedShopAssets(next, prevAssets);
            return { action: 'unlisted', itemId: input.itemId };
        }
        // Unpublished or 0 paid sales: clean removal (remove creator free grant too if present).
        delete next.customShopItems[input.itemId];
        const remainingMedals = listAllSpecialMedals(next);
        const remainingShopItems = listAllShopItems(next);
        for (const record of Object.values(next.members)) {
            if (record.redeemedItems[input.itemId]) {
                const paidCost = Math.max(0, Math.floor(record.redeemedItems[input.itemId].cost || 0));
                delete record.redeemedItems[input.itemId];
                record.spentPoints = Math.max(0, record.spentPoints - paidCost);
                const resolved = resolveMemberCosmetics(record, remainingMedals, record.highestTierLevel, remainingShopItems);
                record.cosmetics = {
                    frameId: resolved.frameId,
                    featuredBadgeId: resolved.featuredBadgeId,
                    showcaseBadgeIds: resolved.showcaseBadgeIds,
                    titleId: resolved.titleId,
                    bannerId: resolved.bannerId,
                    ...(resolved.shellSkinId ? { shellSkinId: resolved.shellSkinId } : {}),
                    bubbleId: resolved.bubbleId,
                };
            }
        }
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.creatorAccountId,
            action: 'withdraw_workshop_item',
            medalId: input.itemId,
            note: 'deleted',
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        unlinkUnreferencedShopAssets(next, prevAssets);
        return { action: 'deleted', itemId: input.itemId };
    },

    reviewWorkshopItem(input: {
        actorId: string;
        itemId: string;
        decision: 'approve' | 'reject';
        note?: string | null;
        expectedUpdatedAt?: number;
        nowMs: number;
    }): PointsShopItemDef {
        const existing = readStrict();
        const current = existing.customShopItems[input.itemId];
        if (!current || current.source !== 'workshop') {
            throw new AccessError(404, 'shop_item_not_found', '找不到该创意工坊作品');
        }
        const prevAssets = collectCustomItemAssetNames(current);
        const next = structuredClone(existing);
        const note = input.note ? cleanHonorText(input.note, 200) || null : null;

        // Branch 1: Published workshop item with a pending version revision.
        if (current.reviewStatus === 'published') {
            const rev = current.pendingRevision;
            if (!rev || rev.reviewStatus !== 'pending') {
                throw new AccessError(
                    409,
                    'workshop_already_published',
                    '已上架的工坊作品当前没有待审核的新版本，如需调整请使用隐藏或删除退款操作',
                );
            }
            if (input.decision === 'approve' && input.expectedUpdatedAt === undefined) {
                throw new AccessError(
                    400,
                    'expected_updated_at_required',
                    '审核通过必须携带当前版本时间戳 expectedUpdatedAt，请刷新待审列表后重试',
                );
            }
            if (input.expectedUpdatedAt !== undefined && rev.updatedAt !== input.expectedUpdatedAt) {
                throw new AccessError(
                    409,
                    'workshop_item_changed',
                    '该作品的新版本在审核期间已被作者更新，请刷新待审列表重新核验后再操作',
                );
            }
            if (input.decision === 'approve') {
                if (rev.snapshot.assetFileName && !existsShopAssetFile(rev.snapshot.assetFileName)) {
                    throw new AccessError(409, 'version_asset_missing', '待审核新版本的图片素材已缺失，无法发布');
                }
                if (rev.snapshot.stickerAssetFileName && !existsShopAssetFile(rev.snapshot.stickerAssetFileName)) {
                    throw new AccessError(409, 'version_asset_missing', '待审核新版本的角标素材已缺失，无法发布');
                }
            }
            const baseHistory = ensureWorkshopVersionHistory(current);
            let updated: StoredCustomShopItem;
            if (input.decision === 'approve') {
                const nextHistory = appendWorkshopVersion(baseHistory, {
                    version: rev.targetVersion,
                    createdAt: input.nowMs,
                    actorId: current.creatorAccountId ?? input.actorId,
                    actorName: null,
                    changeNote: rev.changeNote ?? null,
                    rolledBackFromVersion: rev.rolledBackFromVersion ?? null,
                    published: true,
                    snapshot: { ...rev.snapshot },
                });
                updated = {
                    ...current,
                    ...rev.snapshot,
                    version: rev.targetVersion,
                    latestChangeNote: rev.changeNote ?? null,
                    versions: nextHistory,
                    pendingRevision: null,
                    updatedAt: Math.max(input.nowMs, (current.updatedAt ?? current.createdAt ?? 0) + 1),
                    reviewedBy: input.actorId,
                    reviewedAt: input.nowMs,
                    cost: workshopItemCostForKind(current.kind),
                    royaltyRate: current.royaltyRate ?? WORKSHOP_ROYALTY_RATE,
                };
            } else {
                updated = {
                    ...current,
                    versions: baseHistory,
                    pendingRevision: {
                        ...rev,
                        reviewStatus: 'rejected',
                        rejectionNote: note,
                        reviewedBy: input.actorId,
                        reviewedAt: input.nowMs,
                    },
                };
            }
            next.customShopItems[input.itemId] = updated;
            next.auditLog.push({
                id: `aud_${randomUUID().slice(0, 12)}`,
                at: input.nowMs,
                actorId: input.actorId,
                action: input.decision === 'approve' ? 'approve_workshop_item' : 'reject_workshop_item',
                medalId: input.itemId,
                ...(updated.creatorAccountId ? { targetAccountIds: [updated.creatorAccountId] } : {}),
                note: `v${rev.targetVersion}${note ? ` · ${note}` : ''}`,
            });
            if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
            next.updatedAt = input.nowMs;
            writeAtomic(next);
            unlinkUnreferencedShopAssets(next, prevAssets);
            return toPublicCustomShopItem(updated, { includeTotalRoyalty: true, includeDraftState: true });
        }

        // Branch 2: Initial publication review (pending/rejected item).
        if (input.decision === 'approve' && input.expectedUpdatedAt === undefined) {
            throw new AccessError(
                400,
                'expected_updated_at_required',
                '审核通过必须携带当前版本时间戳 expectedUpdatedAt，请刷新待审列表后重试',
            );
        }
        const currentRevision = current.updatedAt ?? current.createdAt;
        if (input.expectedUpdatedAt !== undefined && currentRevision !== input.expectedUpdatedAt) {
            throw new AccessError(
                409,
                'workshop_item_changed',
                '该作品在审核期间已被作者更新，请刷新待审列表重新核验后再操作',
            );
        }
        if (input.decision === 'approve') {
            if (current.assetFileName && !existsShopAssetFile(current.assetFileName)) {
                throw new AccessError(409, 'version_asset_missing', '待审核作品的图片素材已缺失，无法发布');
            }
            if (current.stickerAssetFileName && !existsShopAssetFile(current.stickerAssetFileName)) {
                throw new AccessError(409, 'version_asset_missing', '待审核作品的角标素材已缺失，无法发布');
            }
        }
        const baseHistory = ensureWorkshopVersionHistory(current);
        const currentVersion = current.version ?? baseHistory[baseHistory.length - 1]?.version ?? 1;
        const nextHistory = input.decision === 'approve'
            ? baseHistory.map((entry) => (entry.version === currentVersion ? { ...entry, published: true } : entry))
            : baseHistory;
        const updated: StoredCustomShopItem = {
            ...current,
            reviewStatus: input.decision === 'approve' ? 'published' : 'rejected',
            hidden: input.decision !== 'approve',
            rejectionNote: input.decision === 'reject' ? note : null,
            reviewedBy: input.actorId,
            reviewedAt: input.nowMs,
            cost: workshopItemCostForKind(current.kind),
            royaltyRate: current.royaltyRate ?? WORKSHOP_ROYALTY_RATE,
            version: currentVersion,
            versions: nextHistory,
            pendingRevision: null,
        };
        next.customShopItems[input.itemId] = updated;
        if (input.decision === 'approve' && updated.creatorAccountId) {
            const creatorRec = next.members[updated.creatorAccountId] ?? emptyMemberRecord();
            if (!creatorRec.redeemedItems[updated.id]) {
                creatorRec.redeemedItems[updated.id] = {
                    redeemedAt: input.nowMs,
                    cost: 0,
                    isCreatorGrant: true,
                };
            }
            next.members[updated.creatorAccountId] = creatorRec;
        }
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: input.decision === 'approve' ? 'approve_workshop_item' : 'reject_workshop_item',
            medalId: input.itemId,
            ...(updated.creatorAccountId ? { targetAccountIds: [updated.creatorAccountId] } : {}),
            ...(note ? { note } : {}),
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return toPublicCustomShopItem(updated, { includeTotalRoyalty: true, includeDraftState: true });
    },

    transferPoints(input: {
        senderAccountId: string;
        recipientAccountId: string;
        amount: number;
        note?: string | null;
        nowMs: number;
    }): {
        entry: StoredPointsLedgerEntry;
        wallet: MemberPointsWallet;
        recipientAvailablePoints: number;
    } {
        const existing = readStrict();
        if (!existing.communityConfig.honorsEnabled || !existing.communityConfig.pointsShopEnabled) {
            throw new AccessError(403, 'feature_disabled', '管理员已关闭积分兑换商店与转账功能');
        }
        if (input.senderAccountId === input.recipientAccountId) {
            throw new AccessError(400, 'cannot_transfer_self', '不能给自己转账积分');
        }
        if (!Number.isInteger(input.amount) || input.amount < POINTS_TRANSFER_MIN_AMOUNT || input.amount > POINTS_TRANSFER_MAX_AMOUNT) {
            throw new AccessError(
                400,
                'invalid_transfer_amount',
                `单次转账积分须为 ${POINTS_TRANSFER_MIN_AMOUNT}–${POINTS_TRANSFER_MAX_AMOUNT} 的整数`,
            );
        }
        const next = structuredClone(existing);
        const sender = next.members[input.senderAccountId] ?? emptyMemberRecord();
        const senderWalletBefore = computeMemberWallet(sender);
        if (senderWalletBefore.availablePoints < input.amount) {
            throw new AccessError(
                400,
                'insufficient_points',
                `可用积分不足，需要 ${input.amount} 积分，当前可用 ${senderWalletBefore.availablePoints} 积分`,
            );
        }
        const taxAmount = computePointsTransferTax(input.amount, POINTS_TRANSFER_TAX_RATE);
        const netAmount = input.amount - taxAmount;
        if (netAmount <= 0) {
            throw new AccessError(400, 'invalid_transfer_amount', '扣除手续费后到账积分必须大于 0');
        }
        const recipient = next.members[input.recipientAccountId] ?? emptyMemberRecord();
        sender.transferOutPoints = Math.max(0, Math.floor(sender.transferOutPoints ?? 0)) + input.amount;
        recipient.transferInPoints = Math.max(0, Math.floor(recipient.transferInPoints ?? 0)) + netAmount;
        next.members[input.senderAccountId] = sender;
        next.members[input.recipientAccountId] = recipient;

        const cleanNote = input.note ? cleanHonorText(input.note, 80) || null : null;
        const entry: StoredPointsLedgerEntry = {
            id: `ptl_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            kind: 'transfer',
            actorId: input.senderAccountId,
            fromAccountId: input.senderAccountId,
            toAccountId: input.recipientAccountId,
            grossAmount: input.amount,
            taxAmount,
            netAmount,
            ...(cleanNote ? { note: cleanNote } : {}),
        };
        next.pointsLedger.push(entry);
        if (next.pointsLedger.length > MAX_POINTS_LEDGER) next.pointsLedger = next.pointsLedger.slice(-MAX_POINTS_LEDGER);
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.senderAccountId,
            action: 'transfer_points',
            medalId: entry.id,
            targetAccountIds: [input.recipientAccountId],
            note: `${input.amount}->${netAmount}(tax ${taxAmount})${cleanNote ? ` · ${cleanNote}` : ''}`,
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return {
            entry,
            wallet: computeMemberWallet(sender),
            recipientAvailablePoints: computeMemberWallet(recipient).availablePoints,
        };
    },

    adminGrantPoints(input: {
        actorId: string;
        targetAccountIds: readonly string[];
        amount: number;
        note?: string | null;
        nowMs: number;
    }): {
        grantedCount: number;
        amount: number;
        totalGranted: number;
        targetAccountIds: string[];
        entry: StoredPointsLedgerEntry;
    } {
        if (!Number.isInteger(input.amount) || input.amount < 1 || input.amount > ADMIN_POINTS_GRANT_MAX_AMOUNT) {
            throw new AccessError(
                400,
                'invalid_grant_amount',
                `单人发放积分须为 1–${ADMIN_POINTS_GRANT_MAX_AMOUNT} 的整数`,
            );
        }
        const uniqueTargets = [...new Set(input.targetAccountIds.map((id) => id.trim()).filter(Boolean))];
        if (uniqueTargets.length === 0) {
            throw new AccessError(400, 'no_target_members', '请至少选择一名有效成员');
        }
        const existing = readStrict();
        const next = structuredClone(existing);
        for (const accountId of uniqueTargets) {
            const rec = next.members[accountId] ?? emptyMemberRecord();
            rec.bonusPoints = Math.max(0, Math.floor(rec.bonusPoints ?? 0)) + input.amount;
            next.members[accountId] = rec;
        }
        const cleanNote = input.note ? cleanHonorText(input.note, 120) || null : null;
        const entry: StoredPointsLedgerEntry = {
            id: `ptl_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            kind: 'admin_grant',
            actorId: input.actorId,
            targetAccountIds: uniqueTargets,
            grossAmount: input.amount,
            taxAmount: 0,
            netAmount: input.amount,
            ...(cleanNote ? { note: cleanNote } : {}),
        };
        next.pointsLedger.push(entry);
        if (next.pointsLedger.length > MAX_POINTS_LEDGER) next.pointsLedger = next.pointsLedger.slice(-MAX_POINTS_LEDGER);
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'admin_grant_points',
            medalId: entry.id,
            targetAccountIds: uniqueTargets,
            note: `+${input.amount} x ${uniqueTargets.length}${cleanNote ? ` · ${cleanNote}` : ''}`,
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return {
            grantedCount: uniqueTargets.length,
            amount: input.amount,
            totalGranted: input.amount * uniqueTargets.length,
            targetAccountIds: uniqueTargets,
            entry,
        };
    },

    listMemberPointsLedger(accountId: string, limit = 50): MemberPointsStatementEntry[] {
        const state = readForDisplay();
        const cap = Math.max(1, Math.min(100, Math.floor(limit)));
        const out: MemberPointsStatementEntry[] = [];
        const allShopItems = buildShopItemMap(listAllShopItems(state));
        const resolveItemNames = (itemId: string): { itemNameZh: string | null; itemNameEn: string | null } => {
            const custom = state.customShopItems[itemId];
            if (custom) return { itemNameZh: custom.nameZh || null, itemNameEn: custom.nameEn || null };
            const def = allShopItems.get(itemId);
            if (def) return { itemNameZh: def.nameZh || null, itemNameEn: def.nameEn || null };
            return { itemNameZh: null, itemNameEn: null };
        };

        // 1. Explicit ledger events (transfers, admin grants, refunds, royalty clawbacks,
        //    archived pre-delete shop redemptions/royalties, and persisted personal custom purchases).
        const seenShopRedeem = new Set<string>();
        const seenWorkshopRoyalty = new Set<string>();
        const seenCustomLedger = new Set<string>();
        const customSlotsSeen = new Set<PersonalCustomSlot>();
        for (const ev of state.pointsLedger) {
            if (ev.kind === 'transfer') {
                if (ev.fromAccountId === accountId) {
                    out.push({
                        id: ev.id,
                        at: ev.at,
                        kind: 'transfer',
                        direction: 'out',
                        amount: ev.grossAmount,
                        actorId: ev.actorId,
                        fromAccountId: ev.fromAccountId,
                        toAccountId: ev.toAccountId ?? null,
                        grossAmount: ev.grossAmount,
                        taxAmount: ev.taxAmount,
                        netAmount: ev.netAmount,
                        ...(ev.note ? { note: ev.note } : {}),
                    });
                } else if (ev.toAccountId === accountId) {
                    out.push({
                        id: ev.id,
                        at: ev.at,
                        kind: 'transfer',
                        direction: 'in',
                        amount: ev.netAmount,
                        actorId: ev.actorId,
                        fromAccountId: ev.fromAccountId ?? null,
                        toAccountId: ev.toAccountId,
                        grossAmount: ev.grossAmount,
                        taxAmount: ev.taxAmount,
                        netAmount: ev.netAmount,
                        ...(ev.note ? { note: ev.note } : {}),
                    });
                }
            } else if (ev.kind === 'admin_grant' && Array.isArray(ev.targetAccountIds) && ev.targetAccountIds.includes(accountId)) {
                out.push({
                    id: ev.id,
                    at: ev.at,
                    kind: 'admin_grant',
                    direction: 'in',
                    amount: ev.netAmount,
                    actorId: ev.actorId,
                    toAccountId: accountId,
                    grossAmount: ev.grossAmount,
                    taxAmount: 0,
                    netAmount: ev.netAmount,
                    ...(ev.note ? { note: ev.note } : {}),
                });
            } else if (ev.kind === 'shop_refund' && ev.toAccountId === accountId) {
                const fallbackNames = ev.itemId ? resolveItemNames(ev.itemId) : { itemNameZh: null, itemNameEn: null };
                out.push({
                    id: ev.id,
                    at: ev.at,
                    kind: 'shop_refund',
                    direction: 'in',
                    amount: ev.netAmount,
                    actorId: ev.actorId,
                    toAccountId: accountId,
                    grossAmount: ev.grossAmount,
                    taxAmount: 0,
                    netAmount: ev.netAmount,
                    itemId: ev.itemId ?? null,
                    itemNameZh: ev.itemNameZh ?? fallbackNames.itemNameZh,
                    itemNameEn: ev.itemNameEn ?? fallbackNames.itemNameEn,
                    ...(ev.note ? { note: ev.note } : {}),
                });
            } else if (ev.kind === 'royalty_clawback' && ev.fromAccountId === accountId) {
                const fallbackNames = ev.itemId ? resolveItemNames(ev.itemId) : { itemNameZh: null, itemNameEn: null };
                out.push({
                    id: ev.id,
                    at: ev.at,
                    kind: 'royalty_clawback',
                    direction: 'out',
                    amount: ev.grossAmount,
                    actorId: ev.actorId,
                    fromAccountId: accountId,
                    grossAmount: ev.grossAmount,
                    taxAmount: 0,
                    netAmount: ev.netAmount,
                    itemId: ev.itemId ?? null,
                    itemNameZh: ev.itemNameZh ?? fallbackNames.itemNameZh,
                    itemNameEn: ev.itemNameEn ?? fallbackNames.itemNameEn,
                    ...(ev.note ? { note: ev.note } : {}),
                });
            } else if (ev.kind === 'shop_redeem' && ev.fromAccountId === accountId) {
                const fallbackNames = ev.itemId ? resolveItemNames(ev.itemId) : { itemNameZh: null, itemNameEn: null };
                if (ev.itemId) seenShopRedeem.add(`${ev.itemId}:${ev.at}`);
                out.push({
                    id: ev.id,
                    at: ev.at,
                    kind: 'shop_redeem',
                    direction: 'out',
                    amount: ev.grossAmount,
                    actorId: accountId,
                    fromAccountId: accountId,
                    grossAmount: ev.grossAmount,
                    taxAmount: 0,
                    netAmount: ev.netAmount,
                    itemId: ev.itemId ?? null,
                    itemNameZh: ev.itemNameZh ?? fallbackNames.itemNameZh,
                    itemNameEn: ev.itemNameEn ?? fallbackNames.itemNameEn,
                    ...(ev.note ? { note: ev.note } : {}),
                });
            } else if (ev.kind === 'workshop_royalty' && ev.toAccountId === accountId) {
                const fallbackNames = ev.itemId ? resolveItemNames(ev.itemId) : { itemNameZh: null, itemNameEn: null };
                const buyerId = ev.fromAccountId ?? ev.actorId;
                if (ev.itemId) seenWorkshopRoyalty.add(`${ev.itemId}:${buyerId}:${ev.at}`);
                out.push({
                    id: ev.id,
                    at: ev.at,
                    kind: 'workshop_royalty',
                    direction: 'in',
                    amount: ev.netAmount,
                    actorId: buyerId,
                    fromAccountId: buyerId,
                    toAccountId: accountId,
                    grossAmount: ev.grossAmount,
                    taxAmount: 0,
                    netAmount: ev.netAmount,
                    itemId: ev.itemId ?? null,
                    itemNameZh: ev.itemNameZh ?? fallbackNames.itemNameZh,
                    itemNameEn: ev.itemNameEn ?? fallbackNames.itemNameEn,
                    ...(ev.note ? { note: ev.note } : {}),
                });
            } else if (ev.kind === 'personal_custom' && ev.fromAccountId === accountId && ev.customSlot) {
                seenCustomLedger.add(`${ev.customSlot}:${ev.at}`);
                customSlotsSeen.add(ev.customSlot);
                out.push({
                    id: ev.id,
                    at: ev.at,
                    kind: 'personal_custom',
                    direction: 'out',
                    amount: ev.grossAmount,
                    actorId: accountId,
                    fromAccountId: accountId,
                    grossAmount: ev.grossAmount,
                    taxAmount: 0,
                    netAmount: ev.netAmount,
                    customSlot: ev.customSlot,
                    ...(ev.note ? { note: ev.note } : {}),
                });
            }
        }

        // 2. Member's own active paid shop redemptions (exclude free creator grants and already-archived ledger rows).
        const selfRecord = state.members[accountId];
        if (selfRecord) {
            for (const [itemId, owned] of Object.entries(selfRecord.redeemedItems)) {
                const paidCost = Math.max(0, Math.floor(owned.cost || 0));
                if (paidCost <= 0 || owned.isCreatorGrant) continue;
                if (seenShopRedeem.has(`${itemId}:${owned.redeemedAt}`)) continue;
                const names = resolveItemNames(itemId);
                out.push({
                    id: `redeem:${itemId}:${owned.redeemedAt}`,
                    at: owned.redeemedAt,
                    kind: 'shop_redeem',
                    direction: 'out',
                    amount: paidCost,
                    actorId: accountId,
                    fromAccountId: accountId,
                    grossAmount: paidCost,
                    taxAmount: 0,
                    netAmount: paidCost,
                    itemId,
                    itemNameZh: names.itemNameZh,
                    itemNameEn: names.itemNameEn,
                });
            }
        }

        // 3. Creator royalties received from other members' active paid redemptions.
        for (const [buyerId, buyerRecord] of Object.entries(state.members)) {
            if (buyerId === accountId) continue;
            for (const [itemId, owned] of Object.entries(buyerRecord.redeemedItems)) {
                const royaltyPaid = Math.max(0, Math.floor(owned.royaltyPaid ?? 0));
                if (royaltyPaid <= 0 || owned.royaltyRecipientId !== accountId) continue;
                if (seenWorkshopRoyalty.has(`${itemId}:${buyerId}:${owned.redeemedAt}`)) continue;
                const names = resolveItemNames(itemId);
                out.push({
                    id: `royalty:${itemId}:${buyerId}:${owned.redeemedAt}`,
                    at: owned.redeemedAt,
                    kind: 'workshop_royalty',
                    direction: 'in',
                    amount: royaltyPaid,
                    actorId: buyerId,
                    fromAccountId: buyerId,
                    toAccountId: accountId,
                    grossAmount: royaltyPaid,
                    taxAmount: 0,
                    netAmount: royaltyPaid,
                    itemId,
                    itemNameZh: names.itemNameZh,
                    itemNameEn: names.itemNameEn,
                });
            }
        }

        // 4. Legacy personal custom cosmetic purchases (title / banner / bubble) from auditLog
        //    (only for historical records created before personal_custom was written to pointsLedger).
        for (const ev of state.auditLog) {
            if (ev.actorId !== accountId) continue;
            let customSlot: PersonalCustomSlot | null = null;
            let cost = 0;
            if (ev.action === 'redeem_custom_title') { customSlot = 'title'; cost = CUSTOM_MEMBER_TITLE_COST; }
            else if (ev.action === 'redeem_custom_banner') { customSlot = 'banner'; cost = CUSTOM_MEMBER_BANNER_COST; }
            else if (ev.action === 'redeem_custom_bubble') { customSlot = 'bubble'; cost = CUSTOM_MEMBER_BUBBLE_COST; }
            if (!customSlot || cost <= 0) continue;
            if (seenCustomLedger.has(`${customSlot}:${ev.at}`)) continue;
            customSlotsSeen.add(customSlot);
            out.push({
                id: `custom:${ev.id}`,
                at: ev.at,
                kind: 'personal_custom',
                direction: 'out',
                amount: cost,
                actorId: accountId,
                fromAccountId: accountId,
                grossAmount: cost,
                taxAmount: 0,
                netAmount: cost,
                customSlot,
            });
        }
        if (selfRecord) {
            if (selfRecord.customTitle?.text && !customSlotsSeen.has('title')) {
                out.push({
                    id: `custom:title:${selfRecord.customTitle.updatedAt}`,
                    at: selfRecord.customTitle.updatedAt,
                    kind: 'personal_custom',
                    direction: 'out',
                    amount: CUSTOM_MEMBER_TITLE_COST,
                    actorId: accountId,
                    fromAccountId: accountId,
                    grossAmount: CUSTOM_MEMBER_TITLE_COST,
                    taxAmount: 0,
                    netAmount: CUSTOM_MEMBER_TITLE_COST,
                    customSlot: 'title',
                });
            }
            if (selfRecord.customBanner?.assetFileName && !customSlotsSeen.has('banner')) {
                out.push({
                    id: `custom:banner:${selfRecord.customBanner.updatedAt}`,
                    at: selfRecord.customBanner.updatedAt,
                    kind: 'personal_custom',
                    direction: 'out',
                    amount: CUSTOM_MEMBER_BANNER_COST,
                    actorId: accountId,
                    fromAccountId: accountId,
                    grossAmount: CUSTOM_MEMBER_BANNER_COST,
                    taxAmount: 0,
                    netAmount: CUSTOM_MEMBER_BANNER_COST,
                    customSlot: 'banner',
                });
            }
            if ((selfRecord.customBubble?.assetFileName || selfRecord.customBubble?.stickerAssetFileName) && !customSlotsSeen.has('bubble')) {
                out.push({
                    id: `custom:bubble:${selfRecord.customBubble.updatedAt}`,
                    at: selfRecord.customBubble.updatedAt,
                    kind: 'personal_custom',
                    direction: 'out',
                    amount: CUSTOM_MEMBER_BUBBLE_COST,
                    actorId: accountId,
                    fromAccountId: accountId,
                    grossAmount: CUSTOM_MEMBER_BUBBLE_COST,
                    taxAmount: 0,
                    netAmount: CUSTOM_MEMBER_BUBBLE_COST,
                    customSlot: 'bubble',
                });
            }
        }

        out.sort((a, b) => (b.at - a.at) || b.id.localeCompare(a.id));
        return out.slice(0, cap);
    },

    setBuiltinShopItemHidden(input: { actorId: string; itemId: string; hidden: boolean; nowMs: number }): { itemId: string; hidden: boolean } {
        if (!POINTS_SHOP_ITEM_BY_ID.has(input.itemId)) {
            throw new AccessError(404, 'shop_item_not_found', '找不到该内置积分商品');
        }
        const existing = readStrict();
        const next = structuredClone(existing);
        const set = new Set(next.hiddenBuiltinShopItemIds);
        if (input.hidden) set.add(input.itemId);
        else set.delete(input.itemId);
        next.hiddenBuiltinShopItemIds = [...set];
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'toggle_builtin_shop_item',
            medalId: input.itemId,
            note: input.hidden ? 'hidden' : 'visible',
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return { itemId: input.itemId, hidden: input.hidden };
    },

    createSpecialMedal(input: {
        actorId: string;
        slug: string;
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
        nowMs: number;
    }): SpecialMedalDef {
        const slug = input.slug.trim().toLowerCase();
        if (!SAFE_MEDAL_SLUG_RE.test(slug)) {
            throw new AccessError(400, 'invalid_slug', '勋章标识需为 2-40 位小写字母、数字、下划线或短横线');
        }
        const id = `special:${slug}` as `special:${string}`;
        if (BUILTIN_SPECIAL_MEDAL_IDS.has(id)) {
            throw new AccessError(409, 'medal_exists', '该标识与内置纪念勋章冲突');
        }
        const existing = readStrict();
        if (existing.customMedals[id]) {
            throw new AccessError(409, 'medal_exists', '已存在同标识的特别勋章');
        }
        if (Object.keys(existing.customMedals).length >= MAX_CUSTOM_MEDALS) {
            throw new AccessError(400, 'medal_limit_reached', `最多创建 ${MAX_CUSTOM_MEDALS} 个自定义特别勋章`);
        }
        const nameZh = cleanHonorText(input.nameZh, 32);
        const nameEn = cleanHonorText(input.nameEn || input.nameZh, 48);
        if (!nameZh) throw new AccessError(400, 'invalid_input', '请填写勋章中文名称');

        const medal: SpecialMedalDef = {
            id,
            slug,
            builtIn: false,
            category: input.category,
            icon: input.icon,
            style: input.style,
            nameZh,
            nameEn: nameEn || nameZh,
            descriptionZh: cleanHonorText(input.descriptionZh, 160),
            descriptionEn: cleanHonorText(input.descriptionEn, 200),
            grantsFrameId: input.grantsFrameId,
            titleZh: input.titleZh ? cleanHonorText(input.titleZh, 20) || null : null,
            titleEn: input.titleEn ? cleanHonorText(input.titleEn, 32) || null : null,
            createdAt: input.nowMs,
            createdBy: input.actorId,
        };
        const next = structuredClone(existing);
        next.customMedals[id] = medal;
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'create_medal',
            medalId: id,
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return medal;
    },

    updateSpecialMedal(input: {
        actorId: string;
        medalId: string;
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
        nowMs: number;
    }): SpecialMedalDef {
        if (BUILTIN_SPECIAL_MEDAL_IDS.has(input.medalId)) {
            throw new AccessError(400, 'builtin_medal_immutable', '内置纪念勋章定义不可修改');
        }
        const existing = readStrict();
        const current = existing.customMedals[input.medalId];
        if (!current) throw new AccessError(404, 'medal_not_found', '找不到该特别勋章');

        const next = structuredClone(existing);
        const updated: SpecialMedalDef = {
            ...current,
            ...(input.category !== undefined ? { category: input.category } : {}),
            ...(input.icon !== undefined ? { icon: input.icon } : {}),
            ...(input.style !== undefined ? { style: input.style } : {}),
            ...(input.nameZh !== undefined ? { nameZh: cleanHonorText(input.nameZh, 32) || current.nameZh } : {}),
            ...(input.nameEn !== undefined ? { nameEn: cleanHonorText(input.nameEn, 48) || current.nameEn } : {}),
            ...(input.descriptionZh !== undefined ? { descriptionZh: cleanHonorText(input.descriptionZh, 160) } : {}),
            ...(input.descriptionEn !== undefined ? { descriptionEn: cleanHonorText(input.descriptionEn, 200) } : {}),
            ...(input.grantsFrameId !== undefined ? { grantsFrameId: input.grantsFrameId } : {}),
            ...(input.titleZh !== undefined ? { titleZh: input.titleZh ? cleanHonorText(input.titleZh, 20) || null : null } : {}),
            ...(input.titleEn !== undefined ? { titleEn: input.titleEn ? cleanHonorText(input.titleEn, 32) || null : null } : {}),
        };
        next.customMedals[input.medalId] = updated;
        if (input.grantsFrameId !== undefined || input.titleZh !== undefined || input.titleEn !== undefined) {
            const allMedals = listAllSpecialMedals(next);
            const allShopItems = listAllShopItems(next);
            for (const record of Object.values(next.members)) {
                if (!record.specialGrants[input.medalId]) continue;
                const resolved = resolveMemberCosmetics(record, allMedals, record.highestTierLevel, allShopItems);
                record.cosmetics = {
                    frameId: resolved.frameId,
                    featuredBadgeId: resolved.featuredBadgeId,
                    showcaseBadgeIds: resolved.showcaseBadgeIds,
                    titleId: resolved.titleId,
                    bannerId: resolved.bannerId,
                    ...(resolved.shellSkinId ? { shellSkinId: resolved.shellSkinId } : {}),
                    bubbleId: resolved.bubbleId,
                };
            }
        }
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'update_medal',
            medalId: input.medalId,
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return updated;
    },

    deleteSpecialMedal(input: { actorId: string; medalId: string; nowMs: number }): void {
        if (BUILTIN_SPECIAL_MEDAL_IDS.has(input.medalId)) {
            throw new AccessError(400, 'builtin_medal_immutable', '内置纪念勋章不可删除');
        }
        const existing = readStrict();
        if (!existing.customMedals[input.medalId]) {
            throw new AccessError(404, 'medal_not_found', '找不到该特别勋章');
        }
        const next = structuredClone(existing);
        delete next.customMedals[input.medalId];
        const remainingMedals = listAllSpecialMedals(next);
        const allShopItems = listAllShopItems(next);
        for (const record of Object.values(next.members)) {
            delete record.specialGrants[input.medalId];
            const resolved = resolveMemberCosmetics(record, remainingMedals, record.highestTierLevel, allShopItems);
            record.cosmetics = {
                frameId: resolved.frameId,
                featuredBadgeId: resolved.featuredBadgeId,
                showcaseBadgeIds: resolved.showcaseBadgeIds,
                titleId: resolved.titleId,
                bannerId: resolved.bannerId,
                ...(resolved.shellSkinId ? { shellSkinId: resolved.shellSkinId } : {}),
                bubbleId: resolved.bubbleId,
            };
        }
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'delete_medal',
            medalId: input.medalId,
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
    },

    grantSpecialMedal(input: {
        actorId: string;
        medalId: string;
        accountIds: readonly string[];
        note?: string | null;
        nowMs: number;
    }): { medalId: string; grantedAccountIds: string[] } {
        const existing = readStrict();
        const medals = listAllSpecialMedals(existing);
        const medal = medals.find((m) => m.id === input.medalId);
        if (!medal) throw new AccessError(404, 'medal_not_found', '找不到该特别勋章');

        const cleanNote = input.note ? cleanHonorText(input.note, 160) : undefined;
        const uniqueTargets = [...new Set(input.accountIds.map((id) => id.trim()).filter(Boolean))];
        if (uniqueTargets.length === 0) {
            throw new AccessError(400, 'invalid_input', '请至少选择一位团队成员');
        }

        const next = structuredClone(existing);
        for (const accountId of uniqueTargets) {
            const record = next.members[accountId] ?? emptyMemberRecord();
            record.specialGrants[input.medalId] = {
                grantedAt: record.specialGrants[input.medalId]?.grantedAt ?? input.nowMs,
                grantedBy: input.actorId,
                ...(cleanNote ? { note: cleanNote } : {}),
            };
            next.members[accountId] = record;
        }
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'grant_medal',
            medalId: input.medalId,
            targetAccountIds: uniqueTargets,
            ...(cleanNote ? { note: cleanNote } : {}),
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return { medalId: input.medalId, grantedAccountIds: uniqueTargets };
    },

    revokeSpecialMedal(input: {
        actorId: string;
        medalId: string;
        accountId: string;
        nowMs: number;
    }): { medalId: string; accountId: string; revoked: boolean } {
        const existing = readStrict();
        const medals = listAllSpecialMedals(existing);
        if (!medals.some((m) => m.id === input.medalId)) {
            throw new AccessError(404, 'medal_not_found', '找不到该特别勋章');
        }
        const current = existing.members[input.accountId];
        if (!current?.specialGrants[input.medalId]) {
            return { medalId: input.medalId, accountId: input.accountId, revoked: false };
        }
        const next = structuredClone(existing);
        const record = next.members[input.accountId]!;
        delete record.specialGrants[input.medalId];
        const resolved = resolveMemberCosmetics(record, medals, record.highestTierLevel, listAllShopItems(next));
        record.cosmetics = {
            frameId: resolved.frameId,
            featuredBadgeId: resolved.featuredBadgeId,
            showcaseBadgeIds: resolved.showcaseBadgeIds,
            titleId: resolved.titleId,
            bannerId: resolved.bannerId,
            ...(resolved.shellSkinId ? { shellSkinId: resolved.shellSkinId } : {}),
            bubbleId: resolved.bubbleId,
        };
        next.auditLog.push({
            id: `aud_${randomUUID().slice(0, 12)}`,
            at: input.nowMs,
            actorId: input.actorId,
            action: 'revoke_medal',
            medalId: input.medalId,
            targetAccountIds: [input.accountId],
        });
        if (next.auditLog.length > MAX_AUDIT_LOG) next.auditLog = next.auditLog.slice(-MAX_AUDIT_LOG);
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return { medalId: input.medalId, accountId: input.accountId, revoked: true };
    },
};
