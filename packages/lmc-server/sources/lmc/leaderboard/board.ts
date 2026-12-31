import type { ItemInvocationSummary } from '../marketplace/invocations';
import type { CheerTargetSummary } from './cheerStore';
import type { StoredKnowledgeSnapshot } from './knowledgeStore';
import {
    ACTIVITY_MERGE_GAP_MS,
    computeActivity,
    DINGTALK_ACTIVE_MSG_DAILY_CAP,
    DINGTALK_ACTIVE_MSG_PERIOD_CAP,
    DINGTALK_SHARE_DAILY_CAP,
    DINGTALK_SHARE_PERIOD_CAP,
    FEEDBACK_SCORED_CAP,
    FEEDBACK_SUPPORTERS_PER_ITEM_CAP,
    LEADERBOARD_TIERS,
    LEADERBOARD_AXES,
    PARALLEL_WORK_RULES,
    LIAISON_DAILY_CAP,
    LIAISON_PEER_DAILY_CAP,
    LIAISON_PERIOD_CAP,
    MEDAL_MIN_PURITY_SAMPLE,
    PLAZA_FEATURED_SCORED_CAP,
    PLAZA_LIKES_PER_POST_CAP,
    PLAZA_POST_MIN_CHARS,
    PLAZA_POST_SCORED_CAP,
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
 * capabilities, knowledge counts, cheers). Pure: the route supplies the data and the viewer.
 */

export const LEADERBOARD_PERIODS = ['week', 'month', 'all'] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];
export const UNASSIGNED_TOP_DEPT_ID = '__unassigned__';
const DAY_MS = 86_400_000;

export interface LeaderboardMember {
    id: string;
    displayName: string;
    department: { topDeptId: string; topDeptName: string } | null;
    avatarUrl?: string | null;
    /** Optional account role; full `'admin'` accounts are excluded from rankings when `excludeAdminsFromLeaderboard` is enabled. */
    role?: 'admin' | 'executive' | 'co_admin' | 'member';
}

export type LeaderboardRankDelta = {
    kind: 'up' | 'down' | 'new' | 'same' | 'streak';
    value: number;
};

export type LeaderboardParallelEvent = { accountId: string; timestampMs: number } & (
    | { kind: 'coordination'; fromSessionId: string; toSessionId: string }
    | { kind: 'specialist'; sessionId: string }
);

export interface LeaderboardUsageEvent {
    /** Internal positive-work witnesses, never included in leaderboard responses. */
    sessionIds?: readonly string[];
    /** A single-session minute has positive usage from a bound worker. */
    workerActive?: boolean;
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

export interface LeaderboardFeedbackItem {
    id: string;
    board?: 'plaza' | 'feedback';
    authorAccountId: string;
    status: string;
    description?: string;
    attachments?: readonly unknown[];
    featured?: boolean;
    featuredAt?: number | null;
    createdAt: number;
    updatedAt: number;
    statusUpdatedAt: number | null;
    voterIds: readonly string[];
}

export interface LeaderboardLiaisonItem {
    fromAccountId: string;
    toAccountId: string;
    status: string;
    answerSource?: string | null;
    createdAt: number;
    updatedAt: number;
    resolvedAt?: number | null;
}

export interface LeaderboardDingtalkAuditEvent {
    accountId: string;
    /** `'share'` = explicit "Send to DingTalk" forward; `'active_dm'` = explicit human-initiated DingTalk message (never background agent auto-pushes). */
    kind: 'share' | 'active_dm';
    timestampMs: number;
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

/** Next local Monday 00:00:00.000 strictly after `nowMs`. */
export function resolveNextWeeklySettlementMs(nowMs: number, tzOffsetMinutes: number): number {
    const shiftMs = tzOffsetMinutes * 60_000;
    const localDay = Math.floor((nowMs - shiftMs) / DAY_MS);
    const localMidnight = localDay * DAY_MS + shiftMs;
    const mondayOffset = (new Date(localDay * DAY_MS).getUTCDay() + 6) % 7;
    const daysUntilMonday = (7 - mondayOffset) % 7 || 7;
    return localMidnight + daysUntilMonday * DAY_MS;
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
    avatarUrl: string | null;
    streakDays: number;
    dailyHeat: number[];
    rankDelta: LeaderboardRankDelta | null;
}

export interface LeaderboardBoard {
    period: LeaderboardPeriod;
    tzOffsetMinutes: number;
    generatedAt: number;
    window: LeaderboardWindow;
    nextSettlementAt: number;
    knowledgeSnapshotAt: number | null;
    entries: LeaderboardBoardEntry[];
    axisCounts: Record<LeaderboardAxisKey, number>;
    axisLeaders: Record<LeaderboardAxisKey, LeaderboardAxisLeader | null>;
    /** Viewer-agnostic cheer summaries keyed by targetAccountId so boardCache stays shared across viewers. */
    cheerSummary: Record<string, CheerTargetSummary>;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

function assignRanks<T extends { totalPoints: number; rank: number }>(sorted: T[]): void {
    for (let i = 0; i < sorted.length; i += 1) {
        sorted[i].rank = i > 0 && sorted[i].totalPoints === sorted[i - 1].totalPoints ? sorted[i - 1].rank : i + 1;
    }
}

interface WindowScoredMember {
    accountId: string;
    displayName: string;
    score: MemberScore;
    usage: UsageScoreInput;
    knowledge: KnowledgeScoreInput;
    ecosystem: EcosystemScoreInput;
    crystalPurity: number;
    rank: number;
    totalPoints: number;
    usagePoints: number;
}

/** Scores and ranks all members for one arbitrary `[sinceMs, untilMs)` window. */
function scoreMembersForWindow(params: {
    window: LeaderboardWindow;
    tzOffsetMinutes: number;
    members: readonly LeaderboardMember[];
    memberIds: ReadonlySet<string>;
    usageEvents: readonly LeaderboardUsageEvent[];
    communityItems: readonly LeaderboardCommunityItem[];
    feedbackItems: readonly LeaderboardFeedbackItem[];
    liaisonItems: readonly LeaderboardLiaisonItem[];
    dingtalkAuditEvents: readonly LeaderboardDingtalkAuditEvent[];
    parallelEvents: readonly LeaderboardParallelEvent[];
    invocations: ReadonlyMap<string, ItemInvocationSummary>;
    knowledge: { updatedAt: number | null; accounts: Readonly<Record<string, StoredKnowledgeSnapshot>> };
}): WindowScoredMember[] {
    const {
        window,
        tzOffsetMinutes,
        members,
        memberIds,
        usageEvents,
        communityItems,
        feedbackItems,
        liaisonItems,
        dingtalkAuditEvents,
        invocations,
        knowledge,
    } = params;
    const inWindow = (ts: number | null | undefined): boolean =>
        typeof ts === 'number' && (window.sinceMs === null || ts >= window.sinceMs) && ts < window.untilMs;
    const shiftMs = tzOffsetMinutes * 60_000;
    const localDayKey = (ts: number) => Math.floor((ts - shiftMs) / DAY_MS);

    const usageByAccount = new Map<string, { stamps: number[]; requests: number; tokens: number; channels: Set<string> }>();
    // Track human-initiated DingTalk bot turns (1-min deduped buckets per member/day, never background Agent pushes).
    const dingtalkActiveDaysByAccount = new Map<string, Map<number, number>>();
    const bumpDailyCount = (target: Map<string, Map<number, number>>, accountId: string, day: number, dailyCap: number) => {
        let byDay = target.get(accountId);
        if (!byDay) {
            byDay = new Map();
            target.set(accountId, byDay);
        }
        const cur = byDay.get(day) ?? 0;
        if (cur < dailyCap) byDay.set(day, cur + 1);
    };
    const sumCapped = (byDay: Map<number, number> | undefined, periodCap: number): number => {
        if (!byDay) return 0;
        let total = 0;
        for (const v of byDay.values()) total += v;
        return Math.min(total, periodCap);
    };

    const slotMs = PARALLEL_WORK_RULES.windowMinutes * 60_000;
    const slotKey = (ts: number) => Math.floor((ts - shiftMs) / slotMs);
    // One session id per occupied slot. Null means two distinct work streams already qualified.
    type Witness = { id: string; worker: boolean };
    const work = new Map<string, Map<number, Witness | null>>();
    for (const event of usageEvents) {
        if (!memberIds.has(event.accountId)) continue;
        const startIn = inWindow(event.timestampMs);
        const hasEnd = typeof event.endTimestampMs === 'number' && event.endTimestampMs > event.timestampMs;
        const endIn = hasEnd && inWindow(event.endTimestampMs);
        if (!startIn && !endIn) continue;
        // Missions, routines and workers use normal session-scoped usage reports. A launch,
        // idle heartbeat, repeated turn in one session or ambiguous cross-slot bucket adds no credit.
        if (startIn && event.sessionIds?.length && event.tokens > 0 && Number.isFinite(event.tokens)
            && (event.requests ?? 1) >= event.sessionIds.length && (!hasEnd || (endIn
                && slotKey(event.timestampMs) === slotKey(event.endTimestampMs!)))) {
            const slot = slotKey(event.timestampMs);
            const slots = work.get(event.accountId) ?? new Map<number, Witness | null>();
            for (const raw of event.sessionIds) {
                const id = raw.trim();
                if (!id) continue;
                const first = slots.get(slot);
                if (first === undefined) slots.set(slot, { id, worker: event.workerActive === true });
                else if (first && first.id !== id) slots.set(slot, null);
                else if (first && event.workerActive) first.worker = true;
            }
            work.set(event.accountId, slots);
        }
        const bucket = usageByAccount.get(event.accountId) ?? { stamps: [], requests: 0, tokens: 0, channels: new Set<string>() };
        const clampedStart = startIn ? event.timestampMs : (window.sinceMs ?? event.timestampMs);
        bucket.stamps.push(clampedStart);
        // Attribute human-initiated DingTalk active messages strictly to their real start window (`startIn`)
        // so an event whose endTimestampMs straddles a window boundary is never double-counted across adjacent periods.
        if (startIn && (event.channel === 'dingtalk_dm' || event.channel === 'dingtalk_group')) {
            bumpDailyCount(dingtalkActiveDaysByAccount, event.accountId, localDayKey(event.timestampMs), DINGTALK_ACTIVE_MSG_DAILY_CAP);
        }
        if (hasEnd) {
            const clampedEnd = Math.min(clampedStart + DAY_MS, endIn ? event.endTimestampMs! : (window.untilMs - 1));
            if (clampedEnd > clampedStart) {
                const shiftMs = tzOffsetMinutes * 60_000;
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
    for (const item of communityItems) {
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
        bucket.effectiveInvocations += invocations.get(item.id)?.effective ?? 0;
        bucket.uniqueSubscribers = bucket.subscriberIds.size;
        ecosystemByAuthor.set(item.authorAccountId, bucket);
    }

    type ScoredFeedbackCandidate = { resolved: boolean; supporters: number; eventAt: number };
    const feedbackCandidatesByAuthor = new Map<string, ScoredFeedbackCandidate[]>();
    type ScoredPlazaCandidate = { featured: boolean; likes: number; eventAt: number };
    const plazaCandidatesByAuthor = new Map<string, ScoredPlazaCandidate[]>();
    for (const fb of feedbackItems) {
        if (!memberIds.has(fb.authorAccountId)) continue;
        if (fb.board === 'plaza') {
            const peerLikes = new Set<string>();
            for (const voterId of fb.voterIds) {
                if (voterId !== fb.authorAccountId && memberIds.has(voterId)) {
                    peerLikes.add(voterId);
                    if (peerLikes.size >= PLAZA_LIKES_PER_POST_CAP) break;
                }
            }
            const isFeatured = fb.featured === true;
            const hasQualityBody = (fb.description?.trim().length ?? 0) >= PLAZA_POST_MIN_CHARS
                || (fb.attachments?.length ?? 0) > 0
                || isFeatured
                || peerLikes.size > 0;
            if (!hasQualityBody) continue;
            const eventAt = isFeatured ? (fb.featuredAt ?? fb.createdAt) : fb.createdAt;
            if (!inWindow(eventAt)) continue;
            const list = plazaCandidatesByAuthor.get(fb.authorAccountId) ?? [];
            list.push({ featured: isFeatured, likes: peerLikes.size, eventAt });
            plazaCandidatesByAuthor.set(fb.authorAccountId, list);
            continue;
        }
        const isResolved = fb.status === 'resolved';
        const isAdopted = fb.status === 'confirmed' || fb.status === 'planned';
        if (!isResolved && !isAdopted) continue;
        const eventAt = fb.statusUpdatedAt ?? fb.updatedAt ?? fb.createdAt;
        if (!inWindow(eventAt)) continue;
        const peerSupporters = new Set<string>();
        for (const voterId of fb.voterIds) {
            if (voterId !== fb.authorAccountId && memberIds.has(voterId)) {
                peerSupporters.add(voterId);
                if (peerSupporters.size >= FEEDBACK_SUPPORTERS_PER_ITEM_CAP) break;
            }
        }
        const list = feedbackCandidatesByAuthor.get(fb.authorAccountId) ?? [];
        list.push({ resolved: isResolved, supporters: peerSupporters.size, eventAt });
        feedbackCandidatesByAuthor.set(fb.authorAccountId, list);
    }
    const feedbackByAuthor = new Map<string, { adopted: number; resolved: number; supporters: number }>();
    for (const [authorId, list] of feedbackCandidatesByAuthor.entries()) {
        list.sort((a, b) => Number(b.resolved) - Number(a.resolved) || b.supporters - a.supporters || b.eventAt - a.eventAt);
        const top = list.slice(0, FEEDBACK_SCORED_CAP);
        let adopted = 0;
        let resolved = 0;
        let supporters = 0;
        for (const item of top) {
            if (item.resolved) resolved += 1;
            else adopted += 1;
            supporters += item.supporters;
        }
        feedbackByAuthor.set(authorId, { adopted, resolved, supporters });
    }
    const plazaByAuthor = new Map<string, { posts: number; featured: number; likes: number }>();
    for (const [authorId, list] of plazaCandidatesByAuthor.entries()) {
        list.sort((a, b) => Number(b.featured) - Number(a.featured) || b.likes - a.likes || b.eventAt - a.eventAt);
        const top = list.slice(0, PLAZA_POST_SCORED_CAP);
        let featured = 0;
        let likes = 0;
        for (const item of top) {
            if (item.featured && featured < PLAZA_FEATURED_SCORED_CAP) featured += 1;
            likes += item.likes;
        }
        plazaByAuthor.set(authorId, { posts: top.length, featured, likes });
    }

    // Team collaboration signals (all anti-gaming capped per-day + per-period):
    // 1. Colleague AI liaison: valid outgoing inquiries + valid incoming answered collaborations.
    const liaisonDaysByAccount = new Map<string, Map<number, number>>();
    const liaisonPeerDailyCounts = new Map<string, number>();
    const creditLiaison = (accountId: string, peerId: string, eventTs: number) => {
        if (!memberIds.has(accountId) || accountId === peerId || !inWindow(eventTs)) return;
        const day = localDayKey(eventTs);
        const peerKey = `${accountId}\0${peerId}\0${day}`;
        const peerCount = liaisonPeerDailyCounts.get(peerKey) ?? 0;
        if (peerCount >= LIAISON_PEER_DAILY_CAP) return;
        const byDay = liaisonDaysByAccount.get(accountId);
        const dayCount = byDay?.get(day) ?? 0;
        if (dayCount >= LIAISON_DAILY_CAP) return;
        liaisonPeerDailyCounts.set(peerKey, peerCount + 1);
        bumpDailyCount(liaisonDaysByAccount, accountId, day, LIAISON_DAILY_CAP);
    };
    for (const req of liaisonItems) {
        if (req.status !== 'declined' && req.status !== 'expired') {
            creditLiaison(req.fromAccountId, req.toAccountId, req.createdAt);
        }
        if (req.status === 'answered' && req.answerSource !== 'owner_declined') {
            creditLiaison(req.toAccountId, req.fromAccountId, req.resolvedAt ?? req.updatedAt);
        }
    }

    // Coordination must reach a second agent that actually worked. A successful manual
    // specialist dispatch runs under a separate service identity and needs concurrent user work.
    for (const ev of params.parallelEvents) {
        if (!inWindow(ev.timestampMs)) continue;
        const slots = work.get(ev.accountId);
        const slot = slotKey(ev.timestampMs);
        const active = slots?.get(slot);
        if (!slots || !active) continue;
        if (ev.kind === 'coordination' && active.worker && ev.fromSessionId && ev.fromSessionId !== active.id && ev.toSessionId === active.id) {
            slots.set(slot, null);
        } else if (ev.kind === 'specialist' && !active.worker && ev.sessionId && ev.sessionId !== active.id) {
            slots.set(slot, null);
        }
    }

    // 2. Explicit "Share to DingTalk" & human-initiated non-Agent DingTalk messages.
    const dingtalkShareDaysByAccount = new Map<string, Map<number, number>>();
    for (const ev of dingtalkAuditEvents) {
        if (!memberIds.has(ev.accountId) || !inWindow(ev.timestampMs)) continue;
        const day = localDayKey(ev.timestampMs);
        if (ev.kind === 'share') {
            bumpDailyCount(dingtalkShareDaysByAccount, ev.accountId, day, DINGTALK_SHARE_DAILY_CAP);
        } else if (ev.kind === 'active_dm') {
            bumpDailyCount(dingtalkActiveDaysByAccount, ev.accountId, day, DINGTALK_ACTIVE_MSG_DAILY_CAP);
        }
    }

    const rows: WindowScoredMember[] = members.map((member) => {
        const usageRaw = usageByAccount.get(member.id);
        const activity = usageRaw ? computeActivity(usageRaw.stamps, tzOffsetMinutes) : { activeDays: 0, netActiveHours: 0 };
        const parallelDays = new Map<number, number>();
        for (const [slot, witness] of work.get(member.id) ?? []) {
            if (witness !== null) continue;
            const day = Math.floor(slot * slotMs / DAY_MS);
            parallelDays.set(day, Math.min((parallelDays.get(day) ?? 0) + 1, PARALLEL_WORK_RULES.dailyCap));
        }
        const usage: UsageScoreInput = {
            parallelWorkDays: parallelDays.size,
            parallelSlots: Math.min(PARALLEL_WORK_RULES.periodCap, [...parallelDays.values()].reduce((a, b) => a + b, 0)),
            activeDays: activity.activeDays,
            netActiveHours: activity.netActiveHours,
            requests: usageRaw?.requests ?? 0,
            totalTokens: usageRaw?.tokens ?? 0,
            activeChannels: usageRaw?.channels.size ?? 0,
        };
        const snapshot = knowledge.accounts[member.id];
        const knowledgeInput: KnowledgeScoreInput = {
            businessMemories: snapshot?.businessMemories ?? 0,
            purityRatio: snapshot?.purityRatio ?? 0,
            sharedAllContributions: snapshot?.sharedAllContributions ?? 0,
            totalMemories: snapshot?.totalMemories ?? 0,
            highImportanceMemories: snapshot?.highImportanceMemories ?? null,
        };
        const eco = ecosystemByAuthor.get(member.id);
        const fb = feedbackByAuthor.get(member.id);
        const pz = plazaByAuthor.get(member.id);
        const ecosystem: EcosystemScoreInput = {
            publishedSharedCount: eco?.publishedSharedCount ?? 0,
            promotedCount: eco?.promotedCount ?? 0,
            uniqueSubscribers: eco?.uniqueSubscribers ?? 0,
            effectiveInvocations: eco?.effectiveInvocations ?? 0,
            receivedLikes: eco?.receivedLikes ?? 0,
            feedbackAdoptedCount: fb?.adopted ?? 0,
            feedbackResolvedCount: fb?.resolved ?? 0,
            feedbackSupporters: fb?.supporters ?? 0,
            plazaPostsCount: pz?.posts ?? 0,
            plazaFeaturedCount: pz?.featured ?? 0,
            plazaLikes: pz?.likes ?? 0,
            liaisonCount: sumCapped(liaisonDaysByAccount.get(member.id), LIAISON_PERIOD_CAP),
            dingtalkShareCount: sumCapped(dingtalkShareDaysByAccount.get(member.id), DINGTALK_SHARE_PERIOD_CAP),
            dingtalkActiveMsgCount: sumCapped(dingtalkActiveDaysByAccount.get(member.id), DINGTALK_ACTIVE_MSG_PERIOD_CAP),
        };
        const score = scoreMember({ usage, knowledge: knowledgeInput, ecosystem });
        const crystalPurity = computeCrystalPurity(knowledgeInput);
        return {
            accountId: member.id,
            displayName: member.displayName,
            score,
            usage,
            knowledge: knowledgeInput,
            ecosystem,
            crystalPurity,
            rank: 0,
            totalPoints: score.totalPoints,
            usagePoints: score.usagePoints,
        };
    });

    rows.sort((a, b) => b.totalPoints - a.totalPoints
        || b.usagePoints - a.usagePoints
        || a.displayName.localeCompare(b.displayName)
        || a.accountId.localeCompare(b.accountId));
    assignRanks(rows);
    return rows;
}

export function buildLeaderboardBoard(input: {
    period: LeaderboardPeriod;
    tzOffsetMinutes: number;
    nowMs: number;
    members: readonly LeaderboardMember[];
    usageEvents: readonly LeaderboardUsageEvent[];
    communityItems: readonly LeaderboardCommunityItem[];
    /** Product feedback records scored once confirmed/planned (+8) or resolved (+15). */
    feedbackItems?: readonly LeaderboardFeedbackItem[];
    /** Colleague AI liaison requests for team collaboration scoring. */
    liaisonItems?: readonly LeaderboardLiaisonItem[];
    /** Explicit human-initiated DingTalk share & active DM audit events (excludes background Agent auto-pushes). */
    dingtalkAuditEvents?: readonly LeaderboardDingtalkAuditEvent[];
    parallelEvents?: readonly LeaderboardParallelEvent[];
    /** Per shared item, already limited to the same window. */
    invocations: ReadonlyMap<string, ItemInvocationSummary>;
    /** Per shared item for the immediately preceding window (used for `rankDelta`). */
    previousInvocations?: ReadonlyMap<string, ItemInvocationSummary>;
    /** Viewer-agnostic cheer summaries for the active window & current week. */
    cheers?: ReadonlyMap<string, CheerTargetSummary>;
    /** Optional explicit `[sinceMs, untilMs)` window override (used for closed-period honor settlement). */
    windowOverride?: LeaderboardWindow;
    knowledge: { updatedAt: number | null; accounts: Readonly<Record<string, StoredKnowledgeSnapshot>> };
}): LeaderboardBoard {
    const window = input.windowOverride ?? resolveLeaderboardWindow(input.period, input.nowMs, input.tzOffsetMinutes);
    const memberIds = new Set(input.members.map((m) => m.id));
    const memberById = new Map(input.members.map((m) => [m.id, m]));
    const feedbackItems = input.feedbackItems ?? [];
    const liaisonItems = input.liaisonItems ?? [];
    const dingtalkAuditEvents = input.dingtalkAuditEvents ?? [];

    // Pre-filter usage events to the scoring horizon (current + up to 3 previous weekly windows)
    // so scoreMembersForWindow does not rescan all 90–365 days of history up to 4 times.
    const scoringFloorMs = window.sinceMs === null
        ? null
        : input.period === 'week'
            ? window.sinceMs - 3 * 7 * DAY_MS
            : window.sinceMs - 30 * DAY_MS;
    const scoringUsageEvents = scoringFloorMs === null
        ? input.usageEvents
        : input.usageEvents.filter((ev) => {
            if (!memberIds.has(ev.accountId)) return false;
            const end = Math.max(ev.timestampMs, ev.endTimestampMs ?? ev.timestampMs);
            return ev.timestampMs < window.untilMs && end >= scoringFloorMs;
        });

    const scoredCurrent = scoreMembersForWindow({
        window,
        tzOffsetMinutes: input.tzOffsetMinutes,
        members: input.members,
        memberIds,
        usageEvents: scoringUsageEvents,
        parallelEvents: input.parallelEvents ?? [],
        communityItems: input.communityItems,
        feedbackItems,
        liaisonItems,
        dingtalkAuditEvents,
        invocations: input.invocations,
        knowledge: input.knowledge,
    });

    // Track per-local-day request counts over the past 365 days (powers both 14-day heatmap and full streakDays).
    const localDayOf = (ts: number) => Math.floor((ts - input.tzOffsetMinutes * 60_000) / DAY_MS);
    const today = localDayOf(input.nowMs);
    const oldestTrackedDay = today - 365;
    const dayCountsByAccount = new Map<string, Map<number, number>>();
    for (const ev of input.usageEvents) {
        if (!memberIds.has(ev.accountId)) continue;
        const count = typeof ev.requests === 'number' && Number.isFinite(ev.requests) && ev.requests > 0 ? Math.floor(ev.requests) : 1;
        const end = Math.max(ev.timestampMs, ev.endTimestampMs ?? ev.timestampMs);
        const first = Math.max(oldestTrackedDay, localDayOf(ev.timestampMs));
        const last = Math.min(today, localDayOf(end));
        if (last < first) continue;
        const spanDays = last - first + 1;
        const perDay = ev.endTimestampMs ? Math.max(1, Math.floor(count / spanDays)) : count;
        const counts = dayCountsByAccount.get(ev.accountId) ?? new Map<number, number>();
        for (let d = first; d <= last; d += 1) {
            counts.set(d, (counts.get(d) ?? 0) + perDay);
        }
        dayCountsByAccount.set(ev.accountId, counts);
    }

    const entries: LeaderboardBoardEntry[] = scoredCurrent.map((row) => {
        const member = memberById.get(row.accountId)!;
        const counts = dayCountsByAccount.get(member.id);
        const dailyHeat = Array.from({ length: 14 }, (_, i) => {
            const n = counts?.get(today - 13 + i) ?? 0;
            return n === 0 ? 0 : n < 5 ? 1 : n < 15 ? 2 : n < 40 ? 3 : 4;
        });
        let streakDay: number | null = (counts?.get(today) ?? 0) > 0
            ? today
            : (counts?.get(today - 1) ?? 0) > 0
                ? today - 1
                : null;
        let streakDays = 0;
        while (streakDay !== null && streakDay >= oldestTrackedDay && (counts?.get(streakDay) ?? 0) > 0) {
            streakDays += 1;
            streakDay -= 1;
        }
        const avatarUrl = typeof member.avatarUrl === 'string' && member.avatarUrl.trim()
            ? member.avatarUrl.trim()
            : null;
        return {
            ...row.score,
            accountId: member.id,
            avatarUrl,
            streakDays,
            dailyHeat,
            rankDelta: null,
            displayName: member.displayName,
            department: member.department,
            rank: row.rank,
            axes: {} as LeaderboardAxesMap,
            medals: [],
            inputs: {
                usage: { ...row.usage, netActiveHours: round2(row.usage.netActiveHours) },
                knowledge: { ...row.knowledge, purityRatio: round2(row.knowledge.purityRatio), crystalPurity: row.crystalPurity },
                ecosystem: row.ecosystem,
            },
        };
    });

    // Compute previous-window rank deltas for `week` and `month` (never for `all`).
    if ((input.period === 'week' || input.period === 'month') && window.sinceMs !== null) {
        const spanMs = (input.period === 'week' ? 7 : 30) * DAY_MS;
        const prevWindow: LeaderboardWindow = { sinceMs: window.sinceMs - spanMs, untilMs: window.sinceMs };
        const scoredPrev = scoreMembersForWindow({
            window: prevWindow,
            tzOffsetMinutes: input.tzOffsetMinutes,
            members: input.members,
            memberIds,
            usageEvents: scoringUsageEvents,
            parallelEvents: input.parallelEvents ?? [],
            communityItems: input.communityItems,
            feedbackItems,
            liaisonItems,
            dingtalkAuditEvents,
            invocations: input.previousInvocations ?? new Map(),
            knowledge: input.knowledge,
        });
        const prevById = new Map(scoredPrev.map((r) => [r.accountId, r]));

        // Check up to 2 earlier weeks for defending #1 streak on weekly boards.
        const countChampionStreak = (championId: string): number => {
            if (input.period !== 'week') return 2;
            let weeks = 2;
            const emptyInv = new Map<string, ItemInvocationSummary>();
            for (let step = 2; step <= 3; step += 1) {
                const olderWindow: LeaderboardWindow = {
                    sinceMs: window.sinceMs! - step * spanMs,
                    untilMs: window.sinceMs! - (step - 1) * spanMs,
                };
                const olderRows = scoreMembersForWindow({
                    window: olderWindow,
                    tzOffsetMinutes: input.tzOffsetMinutes,
                    members: input.members,
                    memberIds,
                    usageEvents: scoringUsageEvents,
                    parallelEvents: input.parallelEvents ?? [],
                    communityItems: input.communityItems,
                    feedbackItems,
                    liaisonItems,
                    dingtalkAuditEvents,
                    invocations: emptyInv,
                    knowledge: input.knowledge,
                });
                const champ = olderRows.find((r) => r.accountId === championId);
                if (champ && champ.rank === 1 && champ.totalPoints > 0 && (champ.usagePoints > 0 || champ.score.ecosystemPoints > 0)) {
                    weeks += 1;
                } else {
                    break;
                }
            }
            return weeks;
        };

        for (const entry of entries) {
            if (entry.totalPoints <= 0) {
                entry.rankDelta = null;
                continue;
            }
            const prev = prevById.get(entry.accountId);
            if (!prev || prev.totalPoints <= 0) {
                entry.rankDelta = { kind: 'new', value: 0 };
            } else if (entry.rank === 1 && prev.rank === 1) {
                entry.rankDelta = { kind: 'streak', value: countChampionStreak(entry.accountId) };
            } else if (prev.rank > entry.rank) {
                entry.rankDelta = { kind: 'up', value: prev.rank - entry.rank };
            } else if (prev.rank < entry.rank) {
                entry.rankDelta = { kind: 'down', value: entry.rank - prev.rank };
            } else {
                entry.rankDelta = { kind: 'same', value: 0 };
            }
        }
    }

    const rawFor = (e: LeaderboardBoardEntry, axis: LeaderboardAxisKey): number => ({
        focus: e.parts.usage.activeDays + e.parts.usage.activeHours,
        throughput: e.parts.usage.requests + e.parts.usage.tokens + e.parts.usage.parallelPoints,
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

    const cheerSummary: Record<string, CheerTargetSummary> = {};
    if (input.cheers) {
        for (const [targetId, summary] of input.cheers.entries()) {
            if (!memberIds.has(targetId)) continue;
            cheerSummary[targetId] = {
                totalCount: summary.totalCount,
                currentWeekFromIds: [...summary.currentWeekFromIds],
            };
        }
    }

    return {
        period: input.period,
        tzOffsetMinutes: input.tzOffsetMinutes,
        generatedAt: input.nowMs,
        window,
        nextSettlementAt: resolveNextWeeklySettlementMs(input.nowMs, input.tzOffsetMinutes),
        knowledgeSnapshotAt: input.knowledge.updatedAt,
        entries,
        axisCounts,
        axisLeaders,
        cheerSummary,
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
    avatarUrl: string | null;
    streakDays: number;
    dailyHeat: number[];
    rankDelta: LeaderboardRankDelta | null;
    cheerCount: number;
    cheeredByMe: boolean;
}

export interface LeaderboardResponse {
    rules: { parallelWork: typeof PARALLEL_WORK_RULES };
    period: LeaderboardPeriod;
    tzOffsetMinutes: number;
    generatedAt: number;
    window: LeaderboardWindow;
    nextSettlementAt: number;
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

/** Shapes a board for one viewer: department filter, `isMe`, per-viewer cheers, and who may see raw inputs. */
export function presentLeaderboard(
    board: LeaderboardBoard,
    viewer: { accountId: string; canSeeAllInputs: boolean },
    topDeptId: string | null,
): LeaderboardResponse {
    const deptIdOf = (entry: LeaderboardBoardEntry): string => entry.department?.topDeptId ?? UNASSIGNED_TOP_DEPT_ID;
    const toView = (entry: LeaderboardBoardEntry, rank: number): LeaderboardEntryView => {
        const { inputs, rank: _teamRank, ...rest } = entry;
        const isMe = entry.accountId === viewer.accountId;
        const cheer = board.cheerSummary?.[entry.accountId];
        const cheerCount = cheer?.totalCount ?? 0;
        const cheeredByMe = !isMe && Boolean(cheer?.currentWeekFromIds.includes(viewer.accountId));
        return {
            ...rest,
            rank,
            isMe,
            cheerCount,
            cheeredByMe,
            ...(isMe || viewer.canSeeAllInputs ? { inputs } : {}),
        };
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
        rules: { parallelWork: { ...PARALLEL_WORK_RULES } },
        period: board.period,
        tzOffsetMinutes: board.tzOffsetMinutes,
        generatedAt: board.generatedAt,
        window: board.window,
        nextSettlementAt: board.nextSettlementAt,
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
