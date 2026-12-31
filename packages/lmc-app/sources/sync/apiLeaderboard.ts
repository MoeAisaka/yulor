import * as apiAccounts from './apiAccounts';
const { accountRequest } = apiAccounts;

/**
 * Team contribution leaderboard: wire types (kept identical to the server's board) and the
 * pure helpers the panel uses to re-sort and draw it.
 */

export const LEADERBOARD_PERIODS = ['week', 'month', 'all'] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];
export const UNASSIGNED_TOP_DEPT_ID = '__unassigned__';

export type LeaderboardTierKey = 'explorer' | 'practitioner' | 'builder' | 'architect' | 'evangelist';

export interface LeaderboardTier {
    level: number;
    key: LeaderboardTierKey;
    minPoints: number;
    /** Points at which the next tier starts; null on the top tier. */
    nextMinPoints: number | null;
}

export interface UsageScoreInput {
    activeDays: number;
    netActiveHours: number;
    requests: number;
    totalTokens: number;
    activeChannels: number;
    /** Days with work in several sessions at once, and the 15-minute windows of it that count. Absent on older servers. */
    parallelWorkDays?: number;
    parallelSlots?: number;
}
export interface UsageScoreParts {
    activeDays: number;
    activeHours: number;
    requests: number;
    tokens: number;
    channels: number;
    parallelPoints?: number;
}
/** How work in several sessions at once is counted. */
export interface ParallelWorkRules {
    windowMinutes: number;
    pointsPerSlot: number;
    dailyCap: number;
    periodCap: number;
}
export interface KnowledgeScoreInput {
    businessMemories: number;
    purityRatio: number;
    sharedAllContributions: number;
    totalMemories?: number;
    highImportanceMemories?: number | null;
    crystalPurity?: number;
}

export const LEADERBOARD_AXES = ['focus', 'throughput', 'reach', 'crystals', 'purity', 'influence'] as const;
export type LeaderboardAxisKey = (typeof LEADERBOARD_AXES)[number];
/** Business memories needed before Crystal Purity counts for ranking and medals. */
export const MEDAL_MIN_PURITY_SAMPLE = 5;

export interface LeaderboardAxisMetric {
    /** Points for focus/throughput/crystals/influence; 0..3 for reach; 0..1 crystal purity for purity. */
    raw: number;
    /** 0..100 radar score. */
    score: number;
    /** Whole-team top N% (1..100); null when raw <= 0. */
    topPercent: number | null;
    /** raw > 0, and for purity also businessMemories >= MEDAL_MIN_PURITY_SAMPLE. */
    qualified: boolean;
}
export type LeaderboardAxesMap = Record<LeaderboardAxisKey, LeaderboardAxisMetric>;
export interface LeaderboardMedal { axis: LeaderboardAxisKey; place: 1 | 2 | 3 }
export interface LeaderboardAxisLeader { accountId: string; displayName: string; raw: number; score: number }
export interface KnowledgeScoreParts {
    businessMemories: number;
    purityBonus: number;
    sharedAll: number;
}
export interface EcosystemScoreInput {
    publishedSharedCount: number;
    promotedCount: number;
    uniqueSubscribers: number;
    effectiveInvocations: number;
    receivedLikes: number;
    feedbackAdoptedCount?: number;
    feedbackResolvedCount?: number;
    feedbackSupporters?: number;
    plazaPostsCount?: number;
    plazaFeaturedCount?: number;
    plazaLikes?: number;
    liaisonCount?: number;
    dingtalkShareCount?: number;
    dingtalkActiveMsgCount?: number;
}
export interface EcosystemScoreParts {
    published: number;
    promoted: number;
    subscribers: number;
    invocations: number;
    likes: number;
    feedback?: number;
    plaza?: number;
    collaboration?: number;
}

export interface LeaderboardInputs {
    usage: UsageScoreInput;
    knowledge: KnowledgeScoreInput;
    ecosystem: EcosystemScoreInput;
}

/** v3: movement since the last weekly settlement. `streak` = weeks held at #1. */
export type LeaderboardRankDelta = { kind: 'up' | 'down' | 'new' | 'same' | 'streak'; value: number };

export interface LeaderboardEntryView {
    totalPoints: number;
    usagePoints: number;
    knowledgePoints: number;
    ecosystemPoints: number;
    tier: LeaderboardTier;
    parts: { usage: UsageScoreParts; knowledge: KnowledgeScoreParts; ecosystem: EcosystemScoreParts };
    /** Position in the returned list (the whole team, or the chosen department). */
    rank: number;
    accountId: string;
    displayName: string;
    department: { topDeptId: string; topDeptName: string } | null;
    isMe: boolean;
    inputs?: LeaderboardInputs;
    axes?: LeaderboardAxesMap;
    medals?: LeaderboardMedal[];
    /** v3 (optional on older servers). */
    avatarUrl?: string | null;
    streakDays?: number;
    /** 14 ints 0..4, oldest to today. */
    dailyHeat?: number[];
    rankDelta?: LeaderboardRankDelta | null;
    cheerCount?: number;
    cheeredByMe?: boolean;
}

export interface LeaderboardResponse {
    period: LeaderboardPeriod;
    tzOffsetMinutes: number;
    generatedAt: number;
    window: { sinceMs: number | null; untilMs: number };
    topDeptId: string | null;
    knowledgeSnapshotAt: number | null;
    tiers: Array<{ level: number; key: string; minPoints: number }>;
    departments: Array<{ topDeptId: string; topDeptName: string | null; memberCount: number }>;
    totalMembers: number;
    entries: LeaderboardEntryView[];
    /** The viewer's own entry with their whole-team rank, whatever the filter. */
    me: LeaderboardEntryView | null;
    axisCounts?: Record<LeaderboardAxisKey, number>;
    axisLeaders?: Record<LeaderboardAxisKey, LeaderboardAxisLeader | null>;
    /** Absent on servers that do not count parallel work. */
    rules?: { parallelWork?: ParallelWorkRules };
    /** v3: epoch ms of the next local Monday 00:00. */
    nextSettlementAt?: number;
    /** True when the signed-in full admin is excluded from rankings by community config. */
    viewerExcludedAsAdmin?: boolean;
}

/** Query string for the board. `tzOffsetMinutes` follows `Date#getTimezoneOffset()`. */
export function buildLeaderboardQuery(input: {
    period: LeaderboardPeriod;
    topDeptId?: string | null;
    tzOffsetMinutes?: number;
}): string {
    const rawOffset = input.tzOffsetMinutes ?? new Date().getTimezoneOffset();
    const offset = Number.isFinite(rawOffset) ? Math.max(-840, Math.min(840, Math.trunc(rawOffset))) : 0;
    const params = [`period=${encodeURIComponent(input.period)}`];
    if (input.topDeptId && /^[\w-]{1,64}$/.test(input.topDeptId)) {
        params.push(`topDeptId=${encodeURIComponent(input.topDeptId)}`);
    }
    params.push(`tzOffsetMinutes=${offset}`);
    return params.join('&');
}

const LEADERBOARD_CLIENT_CACHE_TTL_MS = 5 * 60_000;
const LEADERBOARD_CLIENT_CACHE_MAX = 16;
let clientCacheScope: string | null = null;
const clientCacheMutationByKey = new Map<string, number>();
const clientLeaderboardCache = new Map<string, { at: number; data: LeaderboardResponse }>();

function resolveClientCacheScope(): string | null {
    try {
        const fn = apiAccounts.getAccountRequestScopeKey;
        if (typeof fn !== 'function') return null;
        return fn() || null;
    } catch {
        return null;
    }
}

function clientCacheKey(input: { period: LeaderboardPeriod; topDeptId?: string | null; tzOffsetMinutes?: number }): string | null {
    const scope = resolveClientCacheScope();
    if (!scope) {
        if (clientCacheScope !== null) {
            clientCacheScope = null;
            clientCacheMutationByKey.clear();
            clientLeaderboardCache.clear();
        }
        return null;
    }
    if (clientCacheScope !== scope) {
        clientCacheScope = scope;
        clientCacheMutationByKey.clear();
        clientLeaderboardCache.clear();
    }
    return buildLeaderboardQuery(input);
}

export function getCachedLeaderboard(
    input: { period: LeaderboardPeriod; topDeptId?: string | null; tzOffsetMinutes?: number },
    nowMs = Date.now(),
): LeaderboardResponse | null {
    const key = clientCacheKey(input);
    if (!key) return null;
    const hit = clientLeaderboardCache.get(key);
    if (!hit) return null;
    if (nowMs - hit.at >= LEADERBOARD_CLIENT_CACHE_TTL_MS) {
        clientLeaderboardCache.delete(key);
        return null;
    }
    return hit.data;
}

export function setCachedLeaderboard(
    input: { period: LeaderboardPeriod; topDeptId?: string | null; tzOffsetMinutes?: number },
    data: LeaderboardResponse,
    nowMs = Date.now(),
): void {
    const key = clientCacheKey(input);
    if (!key) return;
    if (clientLeaderboardCache.size >= LEADERBOARD_CLIENT_CACHE_MAX && !clientLeaderboardCache.has(key)) {
        const oldestKey = clientLeaderboardCache.keys().next().value;
        if (oldestKey !== undefined) clientLeaderboardCache.delete(oldestKey);
    }
    clientLeaderboardCache.set(key, { at: nowMs, data });
}

export function updateCachedLeaderboard(
    input: { period: LeaderboardPeriod; topDeptId?: string | null; tzOffsetMinutes?: number },
    fn: (data: LeaderboardResponse) => LeaderboardResponse,
): void {
    const key = clientCacheKey(input);
    if (!key) return;
    clientCacheMutationByKey.set(key, (clientCacheMutationByKey.get(key) ?? 0) + 1);
    const hit = clientLeaderboardCache.get(key);
    if (!hit) return;
    clientLeaderboardCache.set(key, { at: hit.at, data: fn(hit.data) });
}

export function clearLeaderboardClientCache(): void {
    clientCacheScope = null;
    clientCacheMutationByKey.clear();
    clientLeaderboardCache.clear();
}

export async function fetchLeaderboard(input: { period: LeaderboardPeriod; topDeptId?: string | null; tzOffsetMinutes?: number }): Promise<LeaderboardResponse> {
    const scopeBefore = resolveClientCacheScope();
    const key = buildLeaderboardQuery(input);
    const mutBefore = clientCacheMutationByKey.get(key) ?? 0;
    const data = await accountRequest<LeaderboardResponse>(`/v1/lmc/leaderboard?${key}`, {
        signal: AbortSignal.timeout(20_000),
    });
    if (scopeBefore && resolveClientCacheScope() === scopeBefore && (clientCacheMutationByKey.get(key) ?? 0) === mutBefore) {
        setCachedLeaderboard(input, data);
    }
    return data;
}

export const LEADERBOARD_BOARDS = ['total', ...LEADERBOARD_AXES] as const;
export type LeaderboardBoardKey = (typeof LEADERBOARD_BOARDS)[number];

const RELATIVE_AXES: ReadonlySet<LeaderboardAxisKey> = new Set(['focus', 'throughput', 'crystals', 'influence']);

function finiteNonNegative(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

function clamp01(value: number): number {
    return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

/**
 * Crystal Purity, the same formula the server uses:
 * CP = min(1, (B+1)/(T+2) * (0.9 + 0.2*H/B) + 0.05*min(1, S/3)); 0 when B = 0.
 * An unreported H counts as half of B, which leaves the quality factor neutral.
 */
export function computeCrystalPurity(input: {
    businessMemories: number;
    totalMemories?: number | null;
    highImportanceMemories?: number | null;
    sharedAllContributions?: number | null;
}): number {
    const b = finiteNonNegative(input.businessMemories);
    if (b <= 0) return 0;
    const t = Math.max(b, finiteNonNegative(input.totalMemories ?? b));
    const h = input.highImportanceMemories === null || input.highImportanceMemories === undefined
        ? b / 2
        : Math.min(b, finiteNonNegative(input.highImportanceMemories));
    const s = finiteNonNegative(input.sharedAllContributions ?? 0);
    const value = ((b + 1) / (t + 2)) * (0.9 + 0.2 * (h / b)) + 0.05 * Math.min(1, s / 3);
    return Math.round(clamp01(value) * 10_000) / 10_000;
}

/** Crystal purity of one entry: the server's figure when sent, otherwise worked out from the inputs. */
export function entryCrystalPurity(entry: LeaderboardEntryView): number {
    const fromAxes = entry.axes?.purity?.raw;
    if (typeof fromAxes === 'number' && Number.isFinite(fromAxes)) return clamp01(fromAxes);
    const knowledge = entry.inputs?.knowledge;
    if (!knowledge) return 0;
    if (typeof knowledge.crystalPurity === 'number' && Number.isFinite(knowledge.crystalPurity)) return clamp01(knowledge.crystalPurity);
    const total = knowledge.totalMemories
        ?? (knowledge.purityRatio > 0 ? Math.round(knowledge.businessMemories / knowledge.purityRatio) : knowledge.businessMemories);
    return computeCrystalPurity({
        businessMemories: knowledge.businessMemories,
        totalMemories: total,
        highImportanceMemories: knowledge.highImportanceMemories ?? null,
        sharedAllContributions: knowledge.sharedAllContributions,
    });
}

function fallbackAxisRaw(entry: LeaderboardEntryView, axis: LeaderboardAxisKey): number {
    const parts = entry.parts;
    switch (axis) {
        case 'focus': return finiteNonNegative(parts?.usage?.activeDays) + finiteNonNegative(parts?.usage?.activeHours);
        case 'throughput': return finiteNonNegative(parts?.usage?.requests) + finiteNonNegative(parts?.usage?.tokens) + finiteNonNegative(parts?.usage?.parallelPoints);
        case 'reach': return Math.min(3, finiteNonNegative(entry.inputs?.usage?.activeChannels));
        case 'crystals': return finiteNonNegative(parts?.knowledge?.businessMemories) + finiteNonNegative(parts?.knowledge?.sharedAll);
        case 'purity': return entryCrystalPurity(entry);
        case 'influence': return finiteNonNegative(entry.ecosystemPoints);
        default: return 0;
    }
}

function purityQualified(entry: LeaderboardEntryView): boolean {
    const memories = entry.inputs?.knowledge?.businessMemories;
    // Without inputs the server's qualified flag is the only source; assume qualified when raw > 0.
    return memories === undefined ? true : memories >= MEDAL_MIN_PURITY_SAMPLE;
}

/**
 * One axis of an entry. Uses the server's figure when it is present and well formed; otherwise
 * derives raw from parts/inputs. Relative axes need `teamMax` (whole-team highest raw) for a
 * score; without it their score falls back to 0.
 */
export function axisMetric(entry: LeaderboardEntryView, axis: LeaderboardAxisKey, teamMax?: number): LeaderboardAxisMetric {
    const sent = entry.axes?.[axis];
    if (sent && typeof sent.raw === 'number' && Number.isFinite(sent.raw) && typeof sent.score === 'number' && Number.isFinite(sent.score)) {
        return {
            raw: Math.max(0, sent.raw),
            score: Math.max(0, Math.min(100, sent.score)),
            topPercent: typeof sent.topPercent === 'number' && Number.isFinite(sent.topPercent) ? sent.topPercent : null,
            qualified: Boolean(sent.qualified),
        };
    }
    const raw = fallbackAxisRaw(entry, axis);
    let score = 0;
    if (axis === 'reach') score = Math.round((raw / 3) * 100);
    else if (axis === 'purity') score = Math.round(clamp01(raw) * 100);
    else if (RELATIVE_AXES.has(axis) && teamMax && teamMax > 0) score = Math.round(100 * Math.sqrt(clamp01(raw / teamMax)));
    const qualified = raw > 0 && (axis !== 'purity' || purityQualified(entry));
    return { raw, score: Math.max(0, Math.min(100, score)), topPercent: null, qualified };
}

/**
 * The six axes of every entry, filled in from parts/inputs when the server left them out.
 * Relative scores and top-N% are worked out over the given entries in that case.
 */
export function resolveAxes(entries: readonly LeaderboardEntryView[]): Map<string, LeaderboardAxesMap> {
    const result = new Map<string, LeaderboardAxesMap>();
    const maxes = {} as Record<LeaderboardAxisKey, number>;
    for (const axis of LEADERBOARD_AXES) {
        maxes[axis] = entries.reduce((max, entry) => Math.max(max, fallbackAxisRaw(entry, axis)), 0);
    }
    for (const entry of entries) {
        const axes = {} as LeaderboardAxesMap;
        for (const axis of LEADERBOARD_AXES) {
            const metric = axisMetric(entry, axis, maxes[axis]);
            if (!entry.axes?.[axis] && metric.raw > 0 && entries.length > 0) {
                const above = entries.filter((other) => fallbackAxisRaw(other, axis) > metric.raw).length;
                metric.topPercent = Math.max(1, Math.min(100, Math.ceil(((above + 1) / entries.length) * 100)));
            }
            axes[axis] = metric;
        }
        result.set(entry.accountId, axes);
    }
    return result;
}

export function boardPoints(entry: LeaderboardEntryView, board: LeaderboardBoardKey): number {
    if (board === 'total') return entry.totalPoints;
    return axisMetric(entry, board).raw;
}

export interface RankedLeaderboardEntry {
    entry: LeaderboardEntryView;
    /** Rank on the chosen board; members with equal points share a rank. */
    rank: number;
    points: number;
    /** False when the member does not count on this board (no value, or too few memories on purity). */
    qualified: boolean;
}

/**
 * Orders the entries for one board. The overall board keeps the server's order and ranks; an
 * axis board sorts qualified members first (this only matters on purity, where a 1/1 sample
 * must not outrank a member with five or more memories), then by the axis value, total points,
 * name and id. Equal values share a rank.
 */
export function rankLeaderboardEntries(
    entries: readonly LeaderboardEntryView[],
    board: LeaderboardBoardKey,
): RankedLeaderboardEntry[] {
    if (board === 'total') {
        return entries.map((entry) => ({ entry, rank: entry.rank, points: entry.totalPoints, qualified: true }));
    }
    const decorated = entries.map((entry) => {
        const metric = axisMetric(entry, board);
        return { entry, points: metric.raw, qualified: board === 'purity' ? metric.qualified : metric.raw > 0 };
    });
    decorated.sort((a, b) => {
        if (board === 'purity' && a.qualified !== b.qualified) return a.qualified ? -1 : 1;
        return b.points - a.points
            || b.entry.totalPoints - a.entry.totalPoints
            || a.entry.displayName.localeCompare(b.entry.displayName)
            || a.entry.accountId.localeCompare(b.entry.accountId);
    });
    const ranked: RankedLeaderboardEntry[] = [];
    for (let i = 0; i < decorated.length; i += 1) {
        const row = decorated[i];
        const prev = ranked[i - 1];
        const rank = prev && prev.points === row.points && prev.qualified === row.qualified ? prev.rank : i + 1;
        ranked.push({ entry: row.entry, rank, points: row.points, qualified: row.qualified });
    }
    return ranked;
}

export type LeaderboardArchetypeKey =
    | 'locked'
    | 'risingStar'
    | 'hexagonAce'
    | 'purityAlchemist'
    | 'knowledgeArchitect'
    | 'perpetualEngine'
    | 'deepCraftsman'
    | 'ecosystemEvangelist'
    | 'omniVoyager';

const AXIS_ARCHETYPE: Record<Exclude<LeaderboardAxisKey, 'purity'>, LeaderboardArchetypeKey> = {
    crystals: 'knowledgeArchitect',
    throughput: 'perpetualEngine',
    focus: 'deepCraftsman',
    influence: 'ecosystemEvangelist',
    reach: 'omniVoyager',
};

/**
 * A playful title from the radar shape. First match wins: all zero → locked; mean < 15 →
 * rising star; mean ≥ 55 with max − min ≤ 30 → hexagon ace; otherwise by the strongest axis
 * (the second strongest breaks ties and pairs): purity ≥ 85 on top or a crystals+purity pair →
 * purity alchemist; crystals → knowledge architect; throughput or a focus+throughput pair →
 * perpetual engine; focus → deep craftsman; influence → ecosystem evangelist; reach → omni voyager.
 */
export function deriveArchetype(axes: LeaderboardAxesMap | null | undefined): LeaderboardArchetypeKey {
    const scores = LEADERBOARD_AXES.map((axis, index) => {
        const value = axes?.[axis]?.score;
        return { axis, index, score: typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0 };
    });
    if (scores.every((item) => item.score <= 0)) return 'locked';
    const mean = scores.reduce((sum, item) => sum + item.score, 0) / scores.length;
    if (mean < 15) return 'risingStar';
    const max = Math.max(...scores.map((item) => item.score));
    const min = Math.min(...scores.map((item) => item.score));
    if (mean >= 55 && max - min <= 30) return 'hexagonAce';
    const order = [...scores].sort((a, b) => b.score - a.score || a.index - b.index);
    const top = order[0];
    const second = order[1];
    const pair = new Set([top.axis, second.axis]);
    if ((top.axis === 'purity' && top.score >= 85) || (pair.has('crystals') && pair.has('purity'))) return 'purityAlchemist';
    const lead = top.axis === 'purity' ? second.axis : top.axis;
    if (lead === 'purity') return 'purityAlchemist';
    if (lead === 'crystals') return 'knowledgeArchitect';
    if (lead === 'throughput' || (pair.has('focus') && pair.has('throughput'))) return 'perpetualEngine';
    return AXIS_ARCHETYPE[lead];
}

export interface ChaseGapResult {
    state: 'leading' | 'chasing' | 'solo' | 'absent';
    ahead?: { displayName: string; delta: number };
    behind?: { displayName: string; delta: number };
}

/** How far the member is from the one ranked just above, and how far ahead of the one below. */
export function chaseGap(ranked: readonly RankedLeaderboardEntry[], targetAccountId: string, _board: LeaderboardBoardKey): ChaseGapResult {
    const index = ranked.findIndex((row) => row.entry.accountId === targetAccountId);
    if (index < 0) return { state: 'absent' };
    if (ranked.length === 1) return { state: 'solo' };
    const own = ranked[index];
    const result: ChaseGapResult = { state: 'leading' };
    const above = ranked.slice(0, index).reverse().find((row) => row.rank < own.rank);
    if (above) {
        result.state = 'chasing';
        result.ahead = { displayName: above.entry.displayName, delta: Math.max(0, above.points - own.points) };
    }
    const below = ranked.slice(index + 1).find((row) => row.rank > own.rank);
    if (below) result.behind = { displayName: below.entry.displayName, delta: Math.max(0, own.points - below.points) };
    return result;
}

export const LEADERBOARD_ACHIEVEMENTS = ['fullAttendance', 'triChannel', 'highPurity', 'firstPromoted', 'breakout', 'hundredCrystals'] as const;
export type LeaderboardAchievementKey = (typeof LEADERBOARD_ACHIEVEMENTS)[number];

/** Fun badges worked out from the raw inputs; an empty list when the inputs are not shared. */
export function deriveAchievements(entry: LeaderboardEntryView, period: LeaderboardPeriod): LeaderboardAchievementKey[] {
    const inputs = entry.inputs;
    if (!inputs) return [];
    const earned: LeaderboardAchievementKey[] = [];
    const days = finiteNonNegative(inputs.usage?.activeDays);
    if ((period === 'week' && days >= 5) || (period === 'month' && days >= 20)) earned.push('fullAttendance');
    if (finiteNonNegative(inputs.usage?.activeChannels) >= 3) earned.push('triChannel');
    const memories = finiteNonNegative(inputs.knowledge?.businessMemories);
    if (memories >= 10 && entryCrystalPurity(entry) >= 0.9) earned.push('highPurity');
    if (finiteNonNegative(inputs.ecosystem?.promotedCount) >= 1) earned.push('firstPromoted');
    if (finiteNonNegative(inputs.ecosystem?.uniqueSubscribers) >= 5) earned.push('breakout');
    if (memories >= 100) earned.push('hundredCrystals');
    return earned;
}

/** Medals of an entry, sorted gold first; tolerates a missing or malformed list. */
export function entryMedals(entry: LeaderboardEntryView): LeaderboardMedal[] {
    if (!Array.isArray(entry.medals)) return [];
    return entry.medals
        .filter((medal): medal is LeaderboardMedal => Boolean(medal)
            && (LEADERBOARD_AXES as readonly string[]).includes(medal.axis)
            && (medal.place === 1 || medal.place === 2 || medal.place === 3))
        .sort((a, b) => a.place - b.place || LEADERBOARD_AXES.indexOf(a.axis) - LEADERBOARD_AXES.indexOf(b.axis));
}

/** Share of the way from the current tier's floor to the next one, 0..1 (1 on the top tier). */
export function tierProgress(entry: Pick<LeaderboardEntryView, 'totalPoints' | 'tier'>): {
    ratio: number;
    pointsToNext: number | null;
} {
    const next = entry.tier.nextMinPoints;
    if (next === null || next <= entry.tier.minPoints) return { ratio: 1, pointsToNext: null };
    const ratio = (entry.totalPoints - entry.tier.minPoints) / (next - entry.tier.minPoints);
    return {
        ratio: Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0)),
        pointsToNext: Math.max(0, next - entry.totalPoints),
    };
}

/** Widths (0..1 of the row's track) of the usage / knowledge / ecosystem segments, scaled to the top score. */
export function scoreBarSegments(
    entry: Pick<LeaderboardEntryView, 'usagePoints' | 'knowledgePoints' | 'ecosystemPoints'>,
    maxTotal: number,
): { usage: number; knowledge: number; ecosystem: number } {
    const scale = maxTotal > 0 ? 1 / maxTotal : 0;
    const part = (value: number) => Math.max(0, Math.min(1, (Number.isFinite(value) && value > 0 ? value : 0) * scale));
    return { usage: part(entry.usagePoints), knowledge: part(entry.knowledgePoints), ecosystem: part(entry.ecosystemPoints) };
}

export function formatLeaderboardNumber(value: number): string {
    if (!Number.isFinite(value)) return '0';
    const abs = Math.abs(value);
    if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
    if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
    if (abs >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
    return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

//
// v3: cheers, achievement shelf, settlement countdown, heat and streaks
//

export interface LeaderboardCheerResult { targetAccountId: string; cheeredByMe: boolean; cheerCount: number }

export const toggleLeaderboardCheer = (input: { targetAccountId: string; period: LeaderboardPeriod; tzOffsetMinutes?: number }) => {
    const rawOffset = input.tzOffsetMinutes ?? new Date().getTimezoneOffset();
    const tzOffsetMinutes = Number.isFinite(rawOffset) ? Math.max(-840, Math.min(840, Math.trunc(rawOffset))) : 0;
    return accountRequest<LeaderboardCheerResult>('/v1/lmc/leaderboard/cheer', {
        method: 'POST',
        body: JSON.stringify({ targetAccountId: input.targetAccountId, period: input.period, tzOffsetMinutes }),
        signal: AbortSignal.timeout(15_000),
    });
};

function flipCheer<T extends LeaderboardEntryView>(entry: T): T {
    const cheeredByMe = !entry.cheeredByMe;
    return { ...entry, cheeredByMe, cheerCount: Math.max(0, finiteNonNegative(entry.cheerCount) + (cheeredByMe ? 1 : -1)) };
}

/** Flips the viewer's cheer for one member in the list (and `me`, if it is the same member). Self-cheers are ignored. */
export function applyOptimisticCheer(
    entries: readonly LeaderboardEntryView[],
    me: LeaderboardEntryView | null,
    targetAccountId: string,
): { entries: LeaderboardEntryView[]; me: LeaderboardEntryView | null } {
    if (me && me.accountId === targetAccountId) return { entries: [...entries], me };
    return {
        entries: entries.map((entry) => (entry.accountId === targetAccountId && !entry.isMe ? flipCheer(entry) : entry)),
        me,
    };
}

/** Writes the server's settled cheer state into the list. */
export function applyCheerResult(entries: readonly LeaderboardEntryView[], result: LeaderboardCheerResult): LeaderboardEntryView[] {
    return entries.map((entry) => (entry.accountId === result.targetAccountId
        ? { ...entry, cheeredByMe: Boolean(result.cheeredByMe), cheerCount: finiteNonNegative(result.cheerCount) }
        : entry));
}

export const LEADERBOARD_SHELF = [...LEADERBOARD_ACHIEVEMENTS, 'streakFlame', 'sharePioneer'] as const;
export type LeaderboardShelfKey = (typeof LEADERBOARD_SHELF)[number];
export type LeaderboardShelfMetal = 'gold' | 'silver' | 'bronze';

export interface LeaderboardShelfItem {
    key: LeaderboardShelfKey;
    unlocked: boolean;
    /** 0..1 toward unlocking (1 when unlocked). */
    progress: number;
    /** How many units are still missing; 0 when unlocked. */
    missingCount: number;
    /** Parameters for the localized "still missing" hint. */
    missingHintParams: { n: number };
    tierMetal: LeaderboardShelfMetal;
}

const SHELF_METAL: Record<LeaderboardShelfKey, LeaderboardShelfMetal> = {
    fullAttendance: 'silver',
    triChannel: 'bronze',
    highPurity: 'gold',
    firstPromoted: 'silver',
    breakout: 'gold',
    hundredCrystals: 'gold',
    streakFlame: 'silver',
    sharePioneer: 'bronze',
};

/**
 * All eight achievements with progress: the six of `deriveAchievements` plus `streakFlame`
 * (14-day streak) and `sharePioneer` (3 published shared capabilities). Locked items say how
 * much is missing; without inputs everything is locked at zero progress.
 */
export function deriveAchievementShelf(entry: LeaderboardEntryView, period: LeaderboardPeriod): LeaderboardShelfItem[] {
    const inputs = entry.inputs;
    const earned = new Set<LeaderboardShelfKey>(deriveAchievements(entry, period));
    const days = finiteNonNegative(inputs?.usage?.activeDays);
    const memories = finiteNonNegative(inputs?.knowledge?.businessMemories);
    const purity = inputs ? entryCrystalPurity(entry) : 0;
    const streak = finiteNonNegative(entry.streakDays);
    const published = finiteNonNegative(inputs?.ecosystem?.publishedSharedCount);
    if (streak >= 14) earned.add('streakFlame');
    if (published >= 3) earned.add('sharePioneer');
    const attendanceTarget = period === 'month' ? 20 : 5;
    const goals: Record<LeaderboardShelfKey, { have: number; need: number }> = {
        fullAttendance: { have: period === 'all' ? 0 : days, need: attendanceTarget },
        triChannel: { have: finiteNonNegative(inputs?.usage?.activeChannels), need: 3 },
        // Purity needs 10 memories first, then 90%; progress follows whichever is further away.
        highPurity: memories < 10 ? { have: memories, need: 10 } : { have: Math.round(purity * 100), need: 90 },
        firstPromoted: { have: finiteNonNegative(inputs?.ecosystem?.promotedCount), need: 1 },
        breakout: { have: finiteNonNegative(inputs?.ecosystem?.uniqueSubscribers), need: 5 },
        hundredCrystals: { have: memories, need: 100 },
        streakFlame: { have: streak, need: 14 },
        sharePioneer: { have: published, need: 3 },
    };
    return LEADERBOARD_SHELF.map((key) => {
        const unlocked = earned.has(key);
        const { have, need } = goals[key];
        const missingCount = unlocked ? 0 : Math.max(1, Math.ceil(need - have));
        return {
            key,
            unlocked,
            progress: unlocked ? 1 : Math.max(0, Math.min(0.99, need > 0 ? have / need : 0)),
            missingCount,
            missingHintParams: { n: missingCount },
            tierMetal: SHELF_METAL[key],
        };
    });
}

/** Next local Monday 00:00 after `nowMs`, for servers that do not send `nextSettlementAt`. */
export function resolveFallbackNextSettlementMs(nowMs: number): number {
    const now = new Date(Number.isFinite(nowMs) ? nowMs : Date.now());
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const daysUntilMonday = ((8 - next.getDay()) % 7) || 7;
    next.setDate(next.getDate() + daysUntilMonday);
    return next.getTime();
}

/** The server's next settlement when it is a sane future time, otherwise the local fallback. */
export function resolveNextSettlementMs(data: Pick<LeaderboardResponse, 'nextSettlementAt'> | null | undefined, nowMs: number): number {
    const sent = data?.nextSettlementAt;
    if (typeof sent === 'number' && Number.isFinite(sent) && sent > nowMs && sent - nowMs <= 8 * 86_400_000) return sent;
    return resolveFallbackNextSettlementMs(nowMs);
}

/** Days / hours / minutes / seconds until `targetMs`, never negative. */
export function splitCountdown(targetMs: number, nowMs: number): { days: number; hours: number; minutes: number; seconds: number } {
    const total = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
    return {
        days: Math.floor(total / 86_400),
        hours: Math.floor((total % 86_400) / 3_600),
        minutes: Math.floor((total % 3_600) / 60),
        seconds: total % 60,
    };
}

/** The 14-day heat strip, padded on the left with zeros and clamped to 0..4. */
export function normalizeDailyHeat(heat: readonly number[] | null | undefined): number[] {
    const list = Array.isArray(heat) ? heat.slice(-14) : [];
    const clean = list.map((value) => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(4, Math.round(value))) : 0));
    return [...new Array(Math.max(0, 14 - clean.length)).fill(0), ...clean];
}

/** A well-formed rank delta or null. */
export function normalizeRankDelta(delta: LeaderboardRankDelta | null | undefined): LeaderboardRankDelta | null {
    if (!delta || typeof delta !== 'object') return null;
    if (!['up', 'down', 'new', 'same', 'streak'].includes(delta.kind)) return null;
    const value = typeof delta.value === 'number' && Number.isFinite(delta.value) ? Math.max(0, Math.round(Math.abs(delta.value))) : 0;
    if ((delta.kind === 'up' || delta.kind === 'down') && value === 0) return { kind: 'same', value: 0 };
    if (delta.kind === 'streak' && value < 2) return null;
    return { kind: delta.kind, value };
}

/** Streak days worth showing as a flame (two or more). */
export function streakFlameDays(entry: Pick<LeaderboardEntryView, 'streakDays'>): number | null {
    const days = finiteNonNegative(entry.streakDays);
    return days >= 2 ? Math.floor(days) : null;
}
