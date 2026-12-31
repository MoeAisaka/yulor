/**
 * Team contribution leaderboard scoring. Every number shown on the board comes from the three
 * formulas below; nothing is weighted in secret. All functions are pure.
 *
 * usagePoints     = activeDays*12
 *                 + round(netActiveHours*10)
 *                 + 4 per effective parallel 15-minute slot (max 3/day and 15/period)
 *                 + round(min(requests, activeDays*200)*0.15)
 *                 + (totalTokens > 0 ? round(log10(1 + totalTokens/100_000)*18) : 0)
 *                 + max(0, activeChannels - 1)*15
 * knowledgePoints = round(4*softCap(B)) + round(8*softCap(B)*crystalPurity) + sharedAllContributions*40
 * softCap(B) = B<=30 ? B : 30 + 15*ln(1+(B-30)/15); crystalPurity uses smoothed purity, importance, and sharedAll credit.
 * ecosystemPoints = min(publishedSharedCount, 15)*20 + promotedCount*50 + uniqueSubscribers*15
 *                 + effectiveInvocations*4 + receivedLikes*12
 *                 + min(feedbackResolvedCount, 10)*15
 *                 + min(feedbackAdoptedCount, max(0, 10 - min(feedbackResolvedCount, 10)))*8
 *                 + feedbackSupporters*2
 *
 * What keeps it hard to game: requests are capped at 200 per active day, tokens count on a log
 * scale, active time merges bursts and is capped at 8 hours a day, published items are capped at
 * 15, an invocation counts at most 3 times per caller per item per day (never the author's own),
 * and product feedback scores only after admin confirmation/scheduling (+8) or resolution (+15)
 * up to 10 items per period (peer supporters exclude the author and cap at 5 per item).
 */

export const LEADERBOARD_AXES = ['focus', 'throughput', 'reach', 'crystals', 'purity', 'influence'] as const;
export type LeaderboardAxisKey = (typeof LEADERBOARD_AXES)[number];
export const MEDAL_MIN_PURITY_SAMPLE = 5;

export const ACTIVITY_MERGE_GAP_MS = 5 * 60_000;
export const ACTIVITY_MIN_SEGMENT_MS = 30_000;
export const ACTIVITY_DAILY_CAP_MS = 8 * 3_600_000;
export const REQUESTS_CAP_PER_ACTIVE_DAY = 200;
export const PUBLISHED_SHARED_CAP = 15;
export const FEEDBACK_SCORED_CAP = 10;
export const FEEDBACK_SUPPORTERS_PER_ITEM_CAP = 5;
export const FEEDBACK_ADOPTED_POINTS = 8;
export const FEEDBACK_RESOLVED_POINTS = 15;
export const FEEDBACK_SUPPORTER_POINTS = 2;
export const PLAZA_POST_SCORED_CAP = 12;
export const PLAZA_FEATURED_SCORED_CAP = 10;
export const PLAZA_LIKES_PER_POST_CAP = 15;
export const PLAZA_POST_MIN_CHARS = 30;
export const PLAZA_POST_POINTS = 15;
export const PLAZA_FEATURED_POINTS = 40;
export const PLAZA_LIKE_POINTS = 6;
export const LIAISON_DAILY_CAP = 3;
export const LIAISON_PEER_DAILY_CAP = 2;
export const LIAISON_PERIOD_CAP = 15;
export const LIAISON_POINTS = 6;
export const DINGTALK_SHARE_DAILY_CAP = 3;
export const DINGTALK_SHARE_PERIOD_CAP = 15;
export const DINGTALK_SHARE_POINTS = 5;
export const DINGTALK_ACTIVE_MSG_DAILY_CAP = 5;
export const DINGTALK_ACTIVE_MSG_PERIOD_CAP = 25;
export const DINGTALK_ACTIVE_MSG_POINTS = 3;
const DAY_MS = 86_400_000;

export const LEADERBOARD_TIERS = [
    { level: 1, key: 'explorer', minPoints: 0 },
    { level: 2, key: 'practitioner', minPoints: 100 },
    { level: 3, key: 'builder', minPoints: 300 },
    { level: 4, key: 'architect', minPoints: 700 },
    { level: 5, key: 'evangelist', minPoints: 1500 },
] as const;
export type LeaderboardTierKey = (typeof LEADERBOARD_TIERS)[number]['key'];

export interface LeaderboardTier {
    level: number;
    key: LeaderboardTierKey;
    minPoints: number;
    /** Points at which the next tier starts; null on the top tier. */
    nextMinPoints: number | null;
}

export function resolveLeaderboardTier(totalPoints: number): LeaderboardTier {
    const points = Number.isFinite(totalPoints) ? totalPoints : 0;
    let index = 0;
    for (let i = 0; i < LEADERBOARD_TIERS.length; i += 1) {
        if (points >= LEADERBOARD_TIERS[i].minPoints) index = i;
    }
    const tier = LEADERBOARD_TIERS[index];
    return {
        level: tier.level,
        key: tier.key,
        minPoints: tier.minPoints,
        nextMinPoints: LEADERBOARD_TIERS[index + 1]?.minPoints ?? null,
    };
}

const nonNegative = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);
const nonNegativeInt = (value: number): number => Math.floor(nonNegative(value));

/**
 * Active days and net active hours from usage timestamps.
 * Within one local day, timestamps no more than 5 minutes apart form one segment; a segment
 * lasts from its first to its last timestamp and at least half a minute; a day counts at most
 * 8 hours. `tzOffsetMinutes` follows `Date#getTimezoneOffset()` (UTC minus local, e.g. -480 for UTC+8).
 */
export function computeActivity(
    timestampsMs: readonly number[],
    tzOffsetMinutes = 0,
): { activeDays: number; netActiveHours: number } {
    const shiftMs = (Number.isFinite(tzOffsetMinutes) ? tzOffsetMinutes : 0) * 60_000;
    const byDay = new Map<number, number[]>();
    for (const ts of timestampsMs) {
        if (!Number.isFinite(ts) || ts <= 0) continue;
        const day = Math.floor((ts - shiftMs) / DAY_MS);
        const bucket = byDay.get(day);
        if (bucket) bucket.push(ts);
        else byDay.set(day, [ts]);
    }
    let totalMs = 0;
    for (const stamps of byDay.values()) {
        stamps.sort((a, b) => a - b);
        let dayMs = 0;
        let segmentStart = stamps[0];
        let previous = stamps[0];
        for (let i = 1; i < stamps.length; i += 1) {
            if (stamps[i] - previous > ACTIVITY_MERGE_GAP_MS) {
                dayMs += Math.max(previous - segmentStart, ACTIVITY_MIN_SEGMENT_MS);
                segmentStart = stamps[i];
            }
            previous = stamps[i];
        }
        dayMs += Math.max(previous - segmentStart, ACTIVITY_MIN_SEGMENT_MS);
        totalMs += Math.min(dayMs, ACTIVITY_DAILY_CAP_MS);
    }
    return { activeDays: byDay.size, netActiveHours: totalMs / 3_600_000 };
}

export const PARALLEL_WORK_RULES = { windowMinutes: 15, pointsPerSlot: 4, dailyCap: 3, periodCap: 15 } as const;

export interface UsageScoreInput {
    parallelWorkDays?: number;
    parallelSlots?: number;
    activeDays: number;
    netActiveHours: number;
    requests: number;
    totalTokens: number;
    /** Distinct channels (web/app, robot single chat, robot group chat) with any usage. */
    activeChannels: number;
}

export interface UsageScoreParts {
    parallelPoints: number;
    activeDays: number;
    activeHours: number;
    requests: number;
    tokens: number;
    channels: number;
}

export function computeUsagePoints(input: UsageScoreInput): { points: number; parts: UsageScoreParts } {
    const activeDays = nonNegativeInt(input.activeDays);
    const requests = nonNegativeInt(input.requests);
    const totalTokens = nonNegative(input.totalTokens);
    const { pointsPerSlot, dailyCap, periodCap } = PARALLEL_WORK_RULES;
    const parts: UsageScoreParts = {
        parallelPoints: Math.min(nonNegativeInt(input.parallelSlots ?? 0), periodCap,
            Math.min(activeDays, nonNegativeInt(input.parallelWorkDays ?? 0)) * dailyCap) * pointsPerSlot,
        activeDays: activeDays * 12,
        activeHours: Math.round(nonNegative(input.netActiveHours) * 10),
        requests: Math.round(Math.min(requests, activeDays * REQUESTS_CAP_PER_ACTIVE_DAY) * 0.15),
        tokens: totalTokens > 0 ? Math.round(Math.log10(1 + totalTokens / 100_000) * 18) : 0,
        channels: Math.max(0, nonNegativeInt(input.activeChannels) - 1) * 15,
    };
    return { points: parts.activeDays + parts.activeHours + parts.requests + parts.tokens + parts.channels + parts.parallelPoints, parts };
}

export interface KnowledgeScoreInput {
    /** Work-related memories the member has saved. */
    businessMemories: number;
    /** Share of the member's memories that are work-related, 0..1. */
    purityRatio: number;
    /** Entries of the member's that made it into the team-wide shared knowledge space. */
    sharedAllContributions: number;
    totalMemories?: number;
    highImportanceMemories?: number | null;
    crystalPurity?: number;
}

export interface KnowledgeScoreParts {
    businessMemories: number;
    purityBonus: number;
    sharedAll: number;
}

export function softCapVolume(businessMemories: number): number {
    const B = nonNegativeInt(businessMemories);
    return B <= 30 ? B : 30 + 15 * Math.log(1 + (B - 30) / 15);
}

export function computeCrystalPurity(input: KnowledgeScoreInput): number {
    const B = nonNegativeInt(input.businessMemories);
    if (B === 0) return 0;
    const T = typeof input.totalMemories === 'number' && Number.isFinite(input.totalMemories)
        ? Math.max(nonNegativeInt(input.totalMemories), B)
        : (() => { const p = Math.min(1, nonNegative(input.purityRatio)); return p > 0 ? Math.max(B, B / p) : B; })();
    const pSmooth = (B + 1) / (T + 2);
    const Q = typeof input.highImportanceMemories === 'number' && Number.isFinite(input.highImportanceMemories)
        ? Math.min(B, nonNegativeInt(input.highImportanceMemories)) / B : 0.5;
    const f = 0.9 + 0.2 * Q;
    const R = Math.min(1, nonNegativeInt(input.sharedAllContributions) / 3);
    return Math.round(Math.min(1, Math.max(0, pSmooth * f + 0.05 * R)) * 10_000) / 10_000;
}

export function computeKnowledgePoints(input: KnowledgeScoreInput): { points: number; parts: KnowledgeScoreParts; crystalPurity: number } {
    const B = nonNegativeInt(input.businessMemories);
    const S = nonNegativeInt(input.sharedAllContributions);
    const cp = computeCrystalPurity(input);
    const V = softCapVolume(B);
    const parts: KnowledgeScoreParts = {
        businessMemories: Math.round(4 * V),
        purityBonus: Math.round(8 * V * cp),
        sharedAll: S * 40,
    };
    return { points: parts.businessMemories + parts.purityBonus + parts.sharedAll, parts, crystalPurity: cp };
}

export interface EcosystemScoreInput {
    publishedSharedCount: number;
    promotedCount: number;
    uniqueSubscribers: number;
    /** Invocations by other members, at most 3 per caller per item per day. */
    effectiveInvocations: number;
    receivedLikes: number;
    /** Admin-confirmed or planned product feedback items authored by this member. */
    feedbackAdoptedCount?: number;
    /** Shipped/resolved product feedback items authored by this member. */
    feedbackResolvedCount?: number;
    /** Distinct teammate votes (excluding author, capped per item) on adopted/resolved feedback. */
    feedbackSupporters?: number;
    /** Quality community Plaza BBS posts authored in the scoring window (capped at 12). */
    plazaPostsCount?: number;
    /** Community Plaza BBS posts marked as featured / essence (capped at 10). */
    plazaFeaturedCount?: number;
    /** Distinct teammate likes (excluding author, capped at 15 per post) on Plaza BBS posts. */
    plazaLikes?: number;
    /** Effective colleague AI liaison collaborations (outgoing non-declined/expired + incoming answered; capped 3/day, 15/period). */
    liaisonCount?: number;
    /** Successful shares to DingTalk via the "Send to DingTalk" button (capped 3/day, 15/period). */
    dingtalkShareCount?: number;
    /** Human-initiated non-background-Agent DingTalk messages via Yulor (capped 5/day, 25/period). */
    dingtalkActiveMsgCount?: number;
}

export interface EcosystemScoreParts {
    published: number;
    promoted: number;
    subscribers: number;
    invocations: number;
    likes: number;
    feedback: number;
    plaza: number;
    collaboration: number;
}

export function computeEcosystemPoints(input: EcosystemScoreInput): { points: number; parts: EcosystemScoreParts } {
    const resolvedCapped = Math.min(nonNegativeInt(input.feedbackResolvedCount ?? 0), FEEDBACK_SCORED_CAP);
    const adoptedCapped = Math.min(nonNegativeInt(input.feedbackAdoptedCount ?? 0), Math.max(0, FEEDBACK_SCORED_CAP - resolvedCapped));
    const supporters = Math.min(
        nonNegativeInt(input.feedbackSupporters ?? 0),
        (resolvedCapped + adoptedCapped) * FEEDBACK_SUPPORTERS_PER_ITEM_CAP,
    );
    const plazaPostsCapped = Math.min(nonNegativeInt(input.plazaPostsCount ?? 0), PLAZA_POST_SCORED_CAP);
    const plazaFeaturedCapped = Math.min(nonNegativeInt(input.plazaFeaturedCount ?? 0), PLAZA_FEATURED_SCORED_CAP);
    const plazaLikesCapped = Math.min(
        nonNegativeInt(input.plazaLikes ?? 0),
        Math.max(plazaPostsCapped, plazaFeaturedCapped) * PLAZA_LIKES_PER_POST_CAP,
    );
    const liaisonCapped = Math.min(nonNegativeInt(input.liaisonCount ?? 0), LIAISON_PERIOD_CAP);
    const dingtalkShareCapped = Math.min(nonNegativeInt(input.dingtalkShareCount ?? 0), DINGTALK_SHARE_PERIOD_CAP);
    const dingtalkActiveMsgCapped = Math.min(nonNegativeInt(input.dingtalkActiveMsgCount ?? 0), DINGTALK_ACTIVE_MSG_PERIOD_CAP);
    const parts: EcosystemScoreParts = {
        published: Math.min(nonNegativeInt(input.publishedSharedCount), PUBLISHED_SHARED_CAP) * 20,
        promoted: nonNegativeInt(input.promotedCount) * 50,
        subscribers: nonNegativeInt(input.uniqueSubscribers) * 15,
        invocations: nonNegativeInt(input.effectiveInvocations) * 4,
        likes: nonNegativeInt(input.receivedLikes) * 12,
        feedback: resolvedCapped * FEEDBACK_RESOLVED_POINTS
            + adoptedCapped * FEEDBACK_ADOPTED_POINTS
            + supporters * FEEDBACK_SUPPORTER_POINTS,
        plaza: plazaPostsCapped * PLAZA_POST_POINTS
            + plazaFeaturedCapped * PLAZA_FEATURED_POINTS
            + plazaLikesCapped * PLAZA_LIKE_POINTS,
        collaboration: liaisonCapped * LIAISON_POINTS
            + dingtalkShareCapped * DINGTALK_SHARE_POINTS
            + dingtalkActiveMsgCapped * DINGTALK_ACTIVE_MSG_POINTS,
    };
    return {
        points: parts.published + parts.promoted + parts.subscribers + parts.invocations + parts.likes + parts.feedback + parts.plaza + parts.collaboration,
        parts,
    };
}

export interface MemberScore {
    totalPoints: number;
    usagePoints: number;
    knowledgePoints: number;
    ecosystemPoints: number;
    tier: LeaderboardTier;
    parts: { usage: UsageScoreParts; knowledge: KnowledgeScoreParts; ecosystem: EcosystemScoreParts };
}

export function scoreMember(input: {
    usage: UsageScoreInput;
    knowledge: KnowledgeScoreInput;
    ecosystem: EcosystemScoreInput;
}): MemberScore {
    const usage = computeUsagePoints(input.usage);
    const knowledge = computeKnowledgePoints(input.knowledge);
    const ecosystem = computeEcosystemPoints(input.ecosystem);
    const totalPoints = usage.points + knowledge.points + ecosystem.points;
    return {
        totalPoints,
        usagePoints: usage.points,
        knowledgePoints: knowledge.points,
        ecosystemPoints: ecosystem.points,
        tier: resolveLeaderboardTier(totalPoints),
        parts: { usage: usage.parts, knowledge: knowledge.parts, ecosystem: ecosystem.parts },
    };
}
