import { accountRequest } from './apiAccounts';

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
}
export interface UsageScoreParts {
    activeDays: number;
    activeHours: number;
    requests: number;
    tokens: number;
    channels: number;
}
export interface KnowledgeScoreInput {
    businessMemories: number;
    purityRatio: number;
    sharedAllContributions: number;
}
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
}
export interface EcosystemScoreParts {
    published: number;
    promoted: number;
    subscribers: number;
    invocations: number;
    likes: number;
}

export interface LeaderboardInputs {
    usage: UsageScoreInput;
    knowledge: KnowledgeScoreInput;
    ecosystem: EcosystemScoreInput;
}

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

export const fetchLeaderboard = (input: { period: LeaderboardPeriod; topDeptId?: string | null; tzOffsetMinutes?: number }) =>
    accountRequest<LeaderboardResponse>(`/v1/lmc/leaderboard?${buildLeaderboardQuery(input)}`, {
        signal: AbortSignal.timeout(20_000),
    });

export const LEADERBOARD_BOARDS = ['total', 'usage', 'knowledge', 'ecosystem'] as const;
export type LeaderboardBoardKey = (typeof LEADERBOARD_BOARDS)[number];

export function boardPoints(entry: LeaderboardEntryView, board: LeaderboardBoardKey): number {
    if (board === 'usage') return entry.usagePoints;
    if (board === 'knowledge') return entry.knowledgePoints;
    if (board === 'ecosystem') return entry.ecosystemPoints;
    return entry.totalPoints;
}

export interface RankedLeaderboardEntry {
    entry: LeaderboardEntryView;
    /** Rank on the chosen board; members with equal points share a rank. */
    rank: number;
    points: number;
}

/**
 * Orders the entries for one sub-board. The overall board keeps the server's order and
 * ranks; the others sort by that dimension's points (total points, then name, break ties in
 * order only) and give equal points the same rank.
 */
export function rankLeaderboardEntries(
    entries: readonly LeaderboardEntryView[],
    board: LeaderboardBoardKey,
): RankedLeaderboardEntry[] {
    if (board === 'total') {
        return entries.map((entry) => ({ entry, rank: entry.rank, points: entry.totalPoints }));
    }
    const sorted = [...entries].sort((a, b) => boardPoints(b, board) - boardPoints(a, board)
        || b.totalPoints - a.totalPoints
        || a.displayName.localeCompare(b.displayName)
        || a.accountId.localeCompare(b.accountId));
    const ranked: RankedLeaderboardEntry[] = [];
    for (let i = 0; i < sorted.length; i += 1) {
        const points = boardPoints(sorted[i], board);
        const rank = i > 0 && ranked[i - 1].points === points ? ranked[i - 1].rank : i + 1;
        ranked.push({ entry: sorted[i], rank, points });
    }
    return ranked;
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
