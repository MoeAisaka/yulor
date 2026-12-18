import type { ItemInvocationSummary } from '../marketplace/invocations';
import type { StoredKnowledgeSnapshot } from './knowledgeStore';
import {
    ACTIVITY_MERGE_GAP_MS,
    computeActivity,
    LEADERBOARD_TIERS,
    LEADERBOARD_AXES,
    MEDAL_MIN_PURITY_SAMPLE,
    computeCrystalPurity,
    type LeaderboardAxisKey,
    scoreMember,
    type EcosystemScoreInput,
    type KnowledgeScoreInput,
    type MemberScore,
    type UsageScoreInput,
} from './scoring';

/**
 * Builds the team contribution leaderboard from plain inputs (members, usage events, shared
 * capabilities, knowledge counts). Pure: the route supplies the data and the viewer.
 */

export const LEADERBOARD_PERIODS = ['week', 'month', 'all'] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];
export const UNASSIGNED_TOP_DEPT_ID = '__unassigned__';
const DAY_MS = 86_400_000;

export interface LeaderboardMember {
    id: string;
    displayName: string;
    department: { topDeptId: string; topDeptName: string } | null;
}

export interface LeaderboardUsageEvent {
    accountId: string;
    timestampMs: number;
    /** Optional end timestamp for a pre-bucketed interval; preserves exact activity span when merged. */
    endTimestampMs?: number;
    /** Optional request count for a pre-bucketed interval (defaults to 1). */
    requests?: number;
    tokens: number;
    channel: string;
}

export interface LeaderboardCommunityItem {
    id: string;
    authorAccountId: string;
    status: string;
    publishedAt: number | null;
    promoted: boolean;
    promotedAt: number | null;
    likes: Record<string, number>;
    subscribers: Array<{ accountId: string; updatedAt: number }>;
}

export interface LeaderboardWindow {
    /** Inclusive start; null for the whole history. */
    sinceMs: number | null;
    /** Exclusive end. */
    untilMs: number;
}

/**
 * `week` is today plus the six local days before it, `month` today plus the 29 before it,
 * `all` has no start. `tzOffsetMinutes` follows `Date#getTimezoneOffset()`.
 */
export function resolveLeaderboardWindow(period: LeaderboardPeriod, nowMs: number, tzOffsetMinutes: number): LeaderboardWindow {
    if (period === 'all') return { sinceMs: null, untilMs: nowMs + 1 };
    const shiftMs = tzOffsetMinutes * 60_000;
    const todayStart = Math.floor((nowMs - shiftMs) / DAY_MS) * DAY_MS + shiftMs;
    const daysBack = period === 'week' ? 6 : 29;
    return { sinceMs: todayStart - daysBack * DAY_MS, untilMs: nowMs + 1 };
}

export interface LeaderboardInputs {
    usage: UsageScoreInput;
    knowledge: KnowledgeScoreInput;
    ecosystem: EcosystemScoreInput;
}

export interface LeaderboardAxisMetric { raw: number; score: number; topPercent: number | null; qualified: boolean; }
export type LeaderboardAxesMap = Record<LeaderboardAxisKey, LeaderboardAxisMetric>;
export interface LeaderboardMedal { axis: LeaderboardAxisKey; place: 1 | 2 | 3; }
export interface LeaderboardAxisLeader { accountId: string; displayName: string; raw: number; score: number; }

export interface LeaderboardBoardEntry extends MemberScore {
    axes: LeaderboardAxesMap;
    medals: LeaderboardMedal[];
    accountId: string;
    displayName: string;
    department: { topDeptId: string; topDeptName: string } | null;
    /** Position in the whole team; members with equal points share a rank. */
    rank: number;
    inputs: LeaderboardInputs;
}

export interface LeaderboardBoard {
    period: LeaderboardPeriod;
    tzOffsetMinutes: number;
    generatedAt: number;
    window: LeaderboardWindow;
    knowledgeSnapshotAt: number | null;
    entries: LeaderboardBoardEntry[];
    axisCounts: Record<LeaderboardAxisKey, number>;
    axisLeaders: Record<LeaderboardAxisKey, LeaderboardAxisLeader | null>;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

function assignRanks<T extends { totalPoints: number; rank: number }>(sorted: T[]): void {
    for (let i = 0; i < sorted.length; i += 1) {
        sorted[i].rank = i > 0 && sorted[i].totalPoints === sorted[i - 1].totalPoints ? sorted[i - 1].rank : i + 1;
    }
}

export function buildLeaderboardBoard(input: {
    period: LeaderboardPeriod;
    tzOffsetMinutes: number;
    nowMs: number;
    members: readonly LeaderboardMember[];
    usageEvents: readonly LeaderboardUsageEvent[];
    communityItems: readonly LeaderboardCommunityItem[];
    /** Per shared item, already limited to the same window. */
    invocations: ReadonlyMap<string, ItemInvocationSummary>;
    knowledge: { updatedAt: number | null; accounts: Readonly<Record<string, StoredKnowledgeSnapshot>> };
}): LeaderboardBoard {
    const window = resolveLeaderboardWindow(input.period, input.nowMs, input.tzOffsetMinutes);
    const inWindow = (ts: number | null | undefined): boolean =>
        typeof ts === 'number' && (window.sinceMs === null || ts >= window.sinceMs) && ts < window.untilMs;
    const memberIds = new Set(input.members.map((m) => m.id));

    const usageByAccount = new Map<string, { stamps: number[]; requests: number; tokens: number; channels: Set<string> }>();
    for (const event of input.usageEvents) {
        if (!memberIds.has(event.accountId)) continue;
        const startIn = inWindow(event.timestampMs);
        const hasEnd = typeof event.endTimestampMs === 'number' && event.endTimestampMs > event.timestampMs;
        const endIn = hasEnd && inWindow(event.endTimestampMs);
        if (!startIn && !endIn) continue;
        const bucket = usageByAccount.get(event.accountId) ?? { stamps: [], requests: 0, tokens: 0, channels: new Set<string>() };
        const clampedStart = startIn ? event.timestampMs : (window.sinceMs ?? event.timestampMs);
        bucket.stamps.push(clampedStart);
        if (hasEnd) {
            const clampedEnd = Math.min(clampedStart + DAY_MS, endIn ? event.endTimestampMs! : (window.untilMs - 1));
            if (clampedEnd > clampedStart) {
                const shiftMs = input.tzOffsetMinutes * 60_000;
                const pushWithDayEdge = (prev: number, next: number) => {
                    const prevDay = Math.floor((prev - shiftMs) / DAY_MS);
                    const nextDay = Math.floor((next - shiftMs) / DAY_MS);
                    if (nextDay > prevDay) {
                        const midnight = nextDay * DAY_MS + shiftMs;
                        if (midnight - 1 > prev) bucket.stamps.push(midnight - 1);
                        if (midnight < next) bucket.stamps.push(midnight);
                    }
                    bucket.stamps.push(next);
                };
                let prev = clampedStart;
                for (let t = clampedStart + ACTIVITY_MERGE_GAP_MS; t < clampedEnd; t += ACTIVITY_MERGE_GAP_MS) {
                    pushWithDayEdge(prev, t);
                    prev = t;
                }
                pushWithDayEdge(prev, clampedEnd);
            }
        }
        const count = typeof event.requests === 'number' && Number.isFinite(event.requests) && event.requests > 0
            ? Math.floor(event.requests)
            : 1;
        bucket.requests += count;
        bucket.tokens += Number.isFinite(event.tokens) && event.tokens > 0 ? event.tokens : 0;
        bucket.channels.add(event.channel);
        usageByAccount.set(event.accountId, bucket);
    }

    const ecosystemByAuthor = new Map<string, EcosystemScoreInput & { subscriberIds: Set<string> }>();
    for (const item of input.communityItems) {
        // Only what the team can use right now counts; likes and subscribers must be current members.
        if (item.status !== 'published' || !memberIds.has(item.authorAccountId)) continue;
        const bucket = ecosystemByAuthor.get(item.authorAccountId) ?? {
            publishedSharedCount: 0,
            promotedCount: 0,
            uniqueSubscribers: 0,
            effectiveInvocations: 0,
            receivedLikes: 0,
            subscriberIds: new Set<string>(),
        };
        if (inWindow(item.publishedAt)) bucket.publishedSharedCount += 1;
        if (item.promoted && inWindow(item.promotedAt ?? item.publishedAt)) bucket.promotedCount += 1;
        for (const sub of item.subscribers) {
            if (sub.accountId !== item.authorAccountId && memberIds.has(sub.accountId) && inWindow(sub.updatedAt)) {
                bucket.subscriberIds.add(sub.accountId);
            }
        }
        for (const [likerId, at] of Object.entries(item.likes)) {
            if (likerId !== item.authorAccountId && memberIds.has(likerId) && inWindow(at)) bucket.receivedLikes += 1;
        }
        bucket.effectiveInvocations += input.invocations.get(item.id)?.effective ?? 0;
        bucket.uniqueSubscribers = bucket.subscriberIds.size;
        ecosystemByAuthor.set(item.authorAccountId, bucket);
    }

    const entries: LeaderboardBoardEntry[] = input.members.map((member) => {
        const usageRaw = usageByAccount.get(member.id);
        const activity = usageRaw ? computeActivity(usageRaw.stamps, input.tzOffsetMinutes) : { activeDays: 0, netActiveHours: 0 };
        const usage: UsageScoreInput = {
            activeDays: activity.activeDays,
            netActiveHours: activity.netActiveHours,
            requests: usageRaw?.requests ?? 0,
            totalTokens: usageRaw?.tokens ?? 0,
            activeChannels: usageRaw?.channels.size ?? 0,
        };
        const snapshot = input.knowledge.accounts[member.id];
        const knowledge: KnowledgeScoreInput = {
            businessMemories: snapshot?.businessMemories ?? 0,
            purityRatio: snapshot?.purityRatio ?? 0,
            sharedAllContributions: snapshot?.sharedAllContributions ?? 0,
            totalMemories: snapshot?.totalMemories ?? 0,
            highImportanceMemories: snapshot?.highImportanceMemories ?? null,
        };
        const eco = ecosystemByAuthor.get(member.id);
        const ecosystem: EcosystemScoreInput = {
            publishedSharedCount: eco?.publishedSharedCount ?? 0,
            promotedCount: eco?.promotedCount ?? 0,
            uniqueSubscribers: eco?.uniqueSubscribers ?? 0,
            effectiveInvocations: eco?.effectiveInvocations ?? 0,
            receivedLikes: eco?.receivedLikes ?? 0,
        };
        // Points come from the exact values; only the displayed hours and ratio are rounded.
        const score = scoreMember({ usage, knowledge, ecosystem });
        const crystalPurity = computeCrystalPurity(knowledge);
        return {
            ...score,
            accountId: member.id,
            displayName: member.displayName,
            department: member.department,
            rank: 0,
            axes: {} as LeaderboardAxesMap,
            medals: [],
            inputs: {
                usage: { ...usage, netActiveHours: round2(usage.netActiveHours) },
                knowledge: { ...knowledge, purityRatio: round2(knowledge.purityRatio), crystalPurity },
                ecosystem,
            },
        };
    });
    const rawFor = (e: LeaderboardBoardEntry, axis: LeaderboardAxisKey): number => ({
        focus: e.parts.usage.activeDays + e.parts.usage.activeHours,
        throughput: e.parts.usage.requests + e.parts.usage.tokens,
        reach: e.inputs.usage.activeChannels,
        crystals: e.parts.knowledge.businessMemories + e.parts.knowledge.sharedAll,
        purity: e.inputs.knowledge.crystalPurity ?? 0,
        influence: e.ecosystemPoints,
    })[axis];
    const maxima = Object.fromEntries(
        LEADERBOARD_AXES.map((axis) => [axis, Math.max(0, ...entries.map((e) => rawFor(e, axis)))]),
    ) as Record<LeaderboardAxisKey, number>;
    for (const entry of entries) {
        const axes = {} as LeaderboardAxesMap;
        for (const axis of LEADERBOARD_AXES) {
            const raw = rawFor(entry, axis);
            const relative = axis === 'focus' || axis === 'throughput' || axis === 'crystals' || axis === 'influence';
            const score = raw <= 0
                ? 0
                : relative
                    ? (maxima[axis] > 0 ? Math.round(100 * Math.sqrt(raw / maxima[axis])) : 0)
                    : axis === 'reach'
                        ? Math.round(Math.min(1, raw / 3) * 100)
                        : Math.round(raw * 100);
            const qualified = raw > 0 && (axis !== 'purity' || entry.inputs.knowledge.businessMemories >= MEDAL_MIN_PURITY_SAMPLE);
            const pool = axis === 'purity'
                ? entries.filter((other) => other.inputs.knowledge.businessMemories >= MEDAL_MIN_PURITY_SAMPLE && rawFor(other, axis) > 0)
                : entries;
            const strictlyBetter = !qualified ? 0 : pool.filter((other) => rawFor(other, axis) > raw).length;
            axes[axis] = {
                raw,
                score,
                topPercent: !qualified || pool.length === 0
                    ? null
                    : Math.max(1, Math.min(100, Math.ceil(((strictlyBetter + 1) / pool.length) * 100))),
                qualified,
            };
        }
        entry.axes = axes;
        entry.medals = [];
    }
    const axisCounts = {} as Record<LeaderboardAxisKey, number>;
    const axisLeaders = {} as Record<LeaderboardAxisKey, LeaderboardAxisLeader | null>;
    for (const axis of LEADERBOARD_AXES) {
        const eligible = [...entries]
            .filter((e) => e.axes[axis].qualified)
            .sort((a, b) => b.axes[axis].raw - a.axes[axis].raw
                || b.totalPoints - a.totalPoints
                || a.displayName.localeCompare(b.displayName)
                || a.accountId.localeCompare(b.accountId));
        axisCounts[axis] = entries.filter((e) => e.axes[axis].raw > 0).length;
        axisLeaders[axis] = eligible[0]
            ? {
                accountId: eligible[0].accountId,
                displayName: eligible[0].displayName,
                raw: eligible[0].axes[axis].raw,
                score: eligible[0].axes[axis].score,
            }
            : null;
        eligible.slice(0, 3).forEach((e, i) => e.medals.push({ axis, place: (i + 1) as 1 | 2 | 3 }));
    }
    entries.sort((a, b) => b.totalPoints - a.totalPoints
        || b.usagePoints - a.usagePoints
        || a.displayName.localeCompare(b.displayName)
        || a.accountId.localeCompare(b.accountId));
    assignRanks(entries);

    return {
        period: input.period,
        tzOffsetMinutes: input.tzOffsetMinutes,
        generatedAt: input.nowMs,
        window,
        knowledgeSnapshotAt: input.knowledge.updatedAt,
        entries,
        axisCounts,
        axisLeaders,
    };
}

export interface LeaderboardEntryView extends MemberScore {
    axes: LeaderboardAxesMap;
    medals: LeaderboardMedal[];
    /** Position in the returned list (the whole team, or the chosen department). */
    rank: number;
    accountId: string;
    displayName: string;
    department: { topDeptId: string; topDeptName: string } | null;
    isMe: boolean;
    /** The raw numbers behind the points. Present on the viewer's own entry, and on every entry for managers. */
    inputs?: LeaderboardInputs;
}

export interface LeaderboardResponse {
    period: LeaderboardPeriod;
    tzOffsetMinutes: number;
    generatedAt: number;
    window: LeaderboardWindow;
    /** The department filter applied, or null for the whole team. */
    topDeptId: string | null;
    knowledgeSnapshotAt: number | null;
    tiers: Array<{ level: number; key: string; minPoints: number }>;
    /** Every top-level department on the board, for the filter. */
    departments: Array<{ topDeptId: string; topDeptName: string | null; memberCount: number }>;
    totalMembers: number;
    axisCounts: Record<LeaderboardAxisKey, number>;
    axisLeaders: Record<LeaderboardAxisKey, LeaderboardAxisLeader | null>;
    entries: LeaderboardEntryView[];
    /** The viewer's own entry with their whole-team rank, whatever the filter. Null when the viewer is not on the board. */
    me: LeaderboardEntryView | null;
}

/** Shapes a board for one viewer: department filter, `isMe`, and who may see raw inputs. */
export function presentLeaderboard(
    board: LeaderboardBoard,
    viewer: { accountId: string; canSeeAllInputs: boolean },
    topDeptId: string | null,
): LeaderboardResponse {
    const deptIdOf = (entry: LeaderboardBoardEntry): string => entry.department?.topDeptId ?? UNASSIGNED_TOP_DEPT_ID;
    const toView = (entry: LeaderboardBoardEntry, rank: number): LeaderboardEntryView => {
        const { inputs, rank: _teamRank, ...rest } = entry;
        const isMe = entry.accountId === viewer.accountId;
        return { ...rest, rank, isMe, ...(isMe || viewer.canSeeAllInputs ? { inputs } : {}) };
    };

    const departments = new Map<string, { topDeptId: string; topDeptName: string | null; memberCount: number }>();
    for (const entry of board.entries) {
        const id = deptIdOf(entry);
        const row = departments.get(id) ?? { topDeptId: id, topDeptName: entry.department?.topDeptName ?? null, memberCount: 0 };
        row.memberCount += 1;
        departments.set(id, row);
    }

    const filtered = topDeptId ? board.entries.filter((entry) => deptIdOf(entry) === topDeptId) : board.entries;
    const ranked = filtered.map((entry) => ({ entry, totalPoints: entry.totalPoints, rank: 0 }));
    assignRanks(ranked);
    const mine = board.entries.find((entry) => entry.accountId === viewer.accountId);

    return {
        period: board.period,
        tzOffsetMinutes: board.tzOffsetMinutes,
        generatedAt: board.generatedAt,
        window: board.window,
        topDeptId,
        knowledgeSnapshotAt: board.knowledgeSnapshotAt,
        tiers: LEADERBOARD_TIERS.map((tier) => ({ ...tier })),
        departments: [...departments.values()].sort((a, b) => b.memberCount - a.memberCount || a.topDeptId.localeCompare(b.topDeptId)),
        totalMembers: board.entries.length,
        axisCounts: board.axisCounts,
        axisLeaders: board.axisLeaders,
        entries: ranked.map(({ entry, rank }) => toView(entry, rank)),
        me: mine ? toView(mine, mine.rank) : null,
    };
}
