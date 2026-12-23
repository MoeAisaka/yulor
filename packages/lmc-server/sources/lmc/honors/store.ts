import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { AccessError } from '../access/policy';
import type { LeaderboardBoard, LeaderboardBoardEntry } from '../leaderboard/board';
import {
    BUILTIN_SPECIAL_MEDAL_IDS,
    BUILTIN_SPECIAL_MEDALS,
    BUILTIN_TIER_TITLES,
    cleanHonorText,
    DEFAULT_COMMUNITY_FEATURES_CONFIG,
    HONOR_FRAME_ID_SET,
    HONOR_FRAMES,
    isFreePublicFrameId,
    isValidBannerId,
    isValidPublicFrameId,
    MAX_CUSTOM_MEDALS,
    MAX_SHOWCASE_BADGES,
    PERMANENT_ACHIEVEMENT_BY_ID,
    PERMANENT_ACHIEVEMENTS,
    POINTS_SHOP_ITEM_BY_ID,
    POINTS_SHOP_ITEMS,
    RARE_BADGE_THRESHOLD_PCT,
    SAFE_MEDAL_SLUG_RE,
    SHOP_BANNER_ID_SET,
    SHOP_FRAME_ID_SET,
    SPECIAL_MEDAL_CATEGORY_SET,
    SPECIAL_MEDAL_ICON_SET,
    SPECIAL_MEDAL_STYLE_SET,
    type CommunityFeaturesConfig,
    type HonorFrameId,
    type HonorTitleDef,
    type PermanentAchievementBadgeId,
    type PointsShopItemDef,
    type ShopBannerId,
    type SpecialMedalCategory,
    type SpecialMedalDef,
    type SpecialMedalIcon,
    type SpecialMedalStyle,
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
}

export interface StoredMemberHonorRecord {
    achievements: Record<string, StoredAchievementUnlock>;
    specialGrants: Record<string, StoredSpecialMedalGrant>;
    highestTierLevel: number;
    /** Monotonic high-water mark of all-time leaderboard points earned (never decreased by shop spending). */
    earnedPoints: number;
    /** Total points redeemed in the Points Shop (strictly decoupled from leaderboard scoring). */
    spentPoints: number;
    redeemedItems: Record<string, StoredShopRedemption>;
    cosmetics: MemberCosmetics;
}

export interface StoredHonorAuditEvent {
    id: string;
    at: number;
    actorId: string;
    action: 'create_medal' | 'update_medal' | 'delete_medal' | 'grant_medal' | 'revoke_medal' | 'update_community_config';
    medalId: string;
    targetAccountIds?: string[];
    note?: string;
}

interface StoredHonorsFile {
    version: 1;
    updatedAt: number;
    communityConfig: CommunityFeaturesConfig;
    customMedals: Record<string, SpecialMedalDef>;
    members: Record<string, StoredMemberHonorRecord>;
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
    title: { id: string; zh: string; en: string } | null;
    bannerId: ShopBannerId | null;
}

export interface MemberPointsWallet {
    /** Lifetime cumulative points mirrored from all-time leaderboard score (never reduced by redemptions). */
    earnedPoints: number;
    /** Cumulative points spent in the Points Shop. */
    spentPoints: number;
    /** Currently spendable balance (`max(0, earnedPoints - spentPoints)`). */
    availablePoints: number;
}

const MAX_AUDIT_LOG = 500;
const DISABLED_COMMUNITY_FEATURES_CONFIG: Readonly<CommunityFeaturesConfig> = {
    leaderboardEnabled: false,
    honorsEnabled: false,
    pointsShopEnabled: false,
    holidayFramesEnabled: false,
    feedbackBoardEnabled: false,
    marketplaceCommentsEnabled: false,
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
    };
}

function emptyMemberRecord(): StoredMemberHonorRecord {
    return {
        achievements: {},
        specialGrants: {},
        highestTierLevel: 1,
        earnedPoints: 0,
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
    if (typeof obj.honorsEnabled === 'boolean') base.honorsEnabled = obj.honorsEnabled;
    if (typeof obj.pointsShopEnabled === 'boolean') base.pointsShopEnabled = obj.pointsShopEnabled;
    if (typeof obj.holidayFramesEnabled === 'boolean') base.holidayFramesEnabled = obj.holidayFramesEnabled;
    if (typeof obj.feedbackBoardEnabled === 'boolean') base.feedbackBoardEnabled = obj.feedbackBoardEnabled;
    if (typeof obj.marketplaceCommentsEnabled === 'boolean') base.marketplaceCommentsEnabled = obj.marketplaceCommentsEnabled;
    return base;
}

function emptyFile(): StoredHonorsFile {
    return {
        version: 1,
        updatedAt: 0,
        communityConfig: defaultCommunityConfig(),
        customMedals: {},
        members: {},
        auditLog: [],
    };
}

let cachedFile: { path: string; mtimeMs: number; size: number; data: StoredHonorsFile } | null = null;
let lastKnownGoodCommunityConfig: { path: string; config: CommunityFeaturesConfig } | null = null;

export function resetHonorsStoreCacheForTests(): void {
    cachedFile = null;
    lastKnownGoodCommunityConfig = null;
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
            base.redeemedItems[itemId] = { redeemedAt, cost };
            recomputedSpent += cost;
        }
    }
    base.spentPoints = typeof obj.spentPoints === 'number' && Number.isFinite(obj.spentPoints) && obj.spentPoints >= recomputedSpent
        ? Math.floor(obj.spentPoints)
        : recomputedSpent;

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
    if (parsed.members && typeof parsed.members === 'object' && !Array.isArray(parsed.members)) {
        for (const [accountId, raw] of Object.entries(parsed.members as Record<string, unknown>)) {
            if (!accountId.trim()) continue;
            file.members[accountId] = sanitizeStoredMember(raw);
        }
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

export function buildSpecialMedalMap(medals: readonly SpecialMedalDef[]): Map<string, SpecialMedalDef> {
    return new Map(medals.map((m) => [m.id, m]));
}

export function listAllTitles(medals: readonly SpecialMedalDef[]): HonorTitleDef[] {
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
    for (const item of POINTS_SHOP_ITEMS) {
        if (item.kind === 'title') {
            list.push({
                id: item.cosmeticId,
                zh: item.titleZh || item.nameZh,
                en: item.titleEn || item.nameEn,
                source: 'shop',
                unlockHintZh: `在积分商店使用 ${item.cost} 积分兑换`,
                unlockHintEn: `Redeem in Points Shop for ${item.cost} pts`,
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

/** Computes every currently unlocked custom avatar frame ID (`honor:*` and redeemed `shop:frame_*`). */
export function computeUnlockedCustomFrameIds(
    record: StoredMemberHonorRecord | undefined,
    medalMap: ReadonlyMap<string, SpecialMedalDef>,
    currentTierLevel = 1,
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
            const item = POINTS_SHOP_ITEM_BY_ID.get(itemId);
            if (item?.kind === 'frame' && SHOP_FRAME_ID_SET.has(item.cosmeticId)) {
                unlocked.add(item.cosmeticId);
            }
        }
    }
    return unlocked;
}

export function computeUnlockedBannerIds(record: StoredMemberHonorRecord | undefined): Set<ShopBannerId> {
    const unlocked = new Set<ShopBannerId>();
    if (!record) return unlocked;
    for (const itemId of Object.keys(record.redeemedItems)) {
        const item = POINTS_SHOP_ITEM_BY_ID.get(itemId);
        if (item?.kind === 'banner' && SHOP_BANNER_ID_SET.has(item.cosmeticId)) {
            unlocked.add(item.cosmeticId as ShopBannerId);
        }
    }
    return unlocked;
}

export function computeUnlockedTitleIds(
    record: StoredMemberHonorRecord | undefined,
    medalMap: ReadonlyMap<string, SpecialMedalDef>,
    currentTierLevel = 1,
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
        for (const medalId of Object.keys(record.specialGrants)) {
            const medal = medalMap.get(medalId);
            if (medal && (medal.titleZh || medal.titleEn)) {
                unlocked.add(`title:${medal.id}`);
            }
        }
        for (const itemId of Object.keys(record.redeemedItems)) {
            const item = POINTS_SHOP_ITEM_BY_ID.get(itemId);
            if (item?.kind === 'title') {
                unlocked.add(item.cosmeticId);
            }
        }
    }
    return unlocked;
}

export function computeMemberWallet(record: StoredMemberHonorRecord | undefined): MemberPointsWallet {
    const earnedPoints = Math.max(0, Math.floor(record?.earnedPoints ?? 0));
    const spentPoints = Math.max(0, Math.floor(record?.spentPoints ?? 0));
    return {
        earnedPoints,
        spentPoints,
        availablePoints: Math.max(0, earnedPoints - spentPoints),
    };
}

/** Resolves public cosmetics safely: any revoked/locked frame, badge, title or banner degrades cleanly. */
export function resolveMemberCosmetics(
    record: StoredMemberHonorRecord | undefined,
    medals: readonly SpecialMedalDef[],
    currentTierLevel = 1,
): ResolvedMemberCosmetics {
    const medalMap = buildSpecialMedalMap(medals);
    const unlockedBadges = computeUnlockedBadgeIds(record, medalMap);
    const unlockedFrames = computeUnlockedCustomFrameIds(record, medalMap, currentTierLevel);
    const unlockedTitles = computeUnlockedTitleIds(record, medalMap, currentTierLevel);
    const unlockedBanners = computeUnlockedBannerIds(record);
    const titleMap = new Map(listAllTitles(medals).map((t) => [t.id, t]));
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
    const titleDef = raw.titleId && unlockedTitles.has(raw.titleId) ? titleMap.get(raw.titleId) ?? null : null;
    const bannerId = raw.bannerId && unlockedBanners.has(raw.bannerId as ShopBannerId)
        ? raw.bannerId as ShopBannerId
        : null;
    return {
        frameId,
        featuredBadgeId,
        showcaseBadgeIds,
        titleId: titleDef?.id ?? null,
        title: titleDef ? { id: titleDef.id, zh: titleDef.zh, en: titleDef.en } : null,
        bannerId,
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

    if (closed && ((period === 'week' && days >= 7) || (period === 'month' && days >= 30))) earned.push('ach:fullAttendance');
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

    listShopItems(): ReadonlyArray<PointsShopItemDef> {
        return POINTS_SHOP_ITEMS;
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
    } {
        const item = POINTS_SHOP_ITEM_BY_ID.get(input.itemId);
        if (!item) {
            throw new AccessError(404, 'shop_item_not_found', '找不到该积分兑换商品');
        }
        const existing = readStrict();
        if (!existing.communityConfig.honorsEnabled || !existing.communityConfig.pointsShopEnabled) {
            throw new AccessError(403, 'feature_disabled', '管理员已关闭积分兑换商店');
        }
        const next = structuredClone(existing);
        const record = next.members[input.accountId] ?? emptyMemberRecord();
        if (record.redeemedItems[item.id]) {
            throw new AccessError(409, 'already_owned', '您已拥有该商品，无需重复兑换');
        }
        const wallet = computeMemberWallet(record);
        if (wallet.availablePoints < item.cost) {
            throw new AccessError(400, 'insufficient_points', `可用积分不足，需要 ${item.cost} 积分，当前可用 ${wallet.availablePoints} 积分`);
        }

        record.redeemedItems[item.id] = { redeemedAt: input.nowMs, cost: item.cost };
        record.spentPoints = wallet.spentPoints + item.cost;
        if (input.autoEquip) {
            if (item.kind === 'frame') record.cosmetics.frameId = item.cosmeticId;
            else if (item.kind === 'title') record.cosmetics.titleId = item.cosmeticId;
            else if (item.kind === 'banner') record.cosmetics.bannerId = item.cosmeticId;
        }
        next.members[input.accountId] = record;
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        const medals = listAllSpecialMedals(next);
        return {
            item,
            wallet: computeMemberWallet(record),
            cosmetics: resolveMemberCosmetics(record, medals, record.highestTierLevel),
        };
    },

    updateMemberCosmetics(input: {
        accountId: string;
        frameId?: string;
        featuredBadgeId?: string | null;
        showcaseBadgeIds?: string[];
        titleId?: string | null;
        bannerId?: string | null;
        currentTierLevel?: number;
        nowMs: number;
    }): ResolvedMemberCosmetics {
        const existing = readStrict();
        const next = structuredClone(existing);
        const medals = listAllSpecialMedals(next);
        const medalMap = buildSpecialMedalMap(medals);
        const record = next.members[input.accountId] ?? emptyMemberRecord();
        if (input.currentTierLevel && input.currentTierLevel > record.highestTierLevel) {
            record.highestTierLevel = Math.min(5, Math.max(1, Math.floor(input.currentTierLevel)));
        }

        const unlockedBadges = computeUnlockedBadgeIds(record, medalMap);
        const unlockedFrames = computeUnlockedCustomFrameIds(record, medalMap, record.highestTierLevel);
        const unlockedTitles = computeUnlockedTitleIds(record, medalMap, record.highestTierLevel);
        const unlockedBanners = computeUnlockedBannerIds(record);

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
                if (!unlockedBanners.has(input.bannerId as ShopBannerId)) {
                    throw new AccessError(403, 'cosmetic_locked', '该名片横幅尚未在积分商店兑换');
                }
            }
            nextCosmetics.bannerId = input.bannerId;
        }

        record.cosmetics = nextCosmetics;
        next.members[input.accountId] = record;
        next.updatedAt = input.nowMs;
        writeAtomic(next);
        return resolveMemberCosmetics(record, medals, record.highestTierLevel);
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
            for (const record of Object.values(next.members)) {
                if (!record.specialGrants[input.medalId]) continue;
                const resolved = resolveMemberCosmetics(record, allMedals, record.highestTierLevel);
                record.cosmetics = {
                    frameId: resolved.frameId,
                    featuredBadgeId: resolved.featuredBadgeId,
                    showcaseBadgeIds: resolved.showcaseBadgeIds,
                    titleId: resolved.titleId,
                    bannerId: resolved.bannerId,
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
        for (const record of Object.values(next.members)) {
            delete record.specialGrants[input.medalId];
            const resolved = resolveMemberCosmetics(record, remainingMedals, record.highestTierLevel);
            record.cosmetics = {
                frameId: resolved.frameId,
                featuredBadgeId: resolved.featuredBadgeId,
                showcaseBadgeIds: resolved.showcaseBadgeIds,
                titleId: resolved.titleId,
                bannerId: resolved.bannerId,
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
        const resolved = resolveMemberCosmetics(record, medals, record.highestTierLevel);
        record.cosmetics = {
            frameId: resolved.frameId,
            featuredBadgeId: resolved.featuredBadgeId,
            showcaseBadgeIds: resolved.showcaseBadgeIds,
            titleId: resolved.titleId,
            bannerId: resolved.bannerId,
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
