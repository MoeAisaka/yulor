import type { LeaderboardUsageEvent } from '../leaderboard/board';

/**
 * Pure multi-dimensional "Member AI Usage Summary" calculator for the Reading Room (`fb_ceb96d2e9e8d`).
 *
 * Methodology (transparently surfaced in UI):
 * - Local day boundary cut at 06:00 (`dayCutHour = 6`) so late-night work (e.g. 00:30–02:00)
 *   belongs cleanly to the evening it started rather than splitting across midnight.
 * - Incomplete current day (`isPartialToday = true`) is displayed in the chart for live context
 *   but excluded from daily averages (`completeDays`).
 * - Per-member daily duration splits into:
 *   - `humanMinutes`: estimated from active prompt/conversation turns (adjacent events within 5m
 *     merge into one continuous human cadence + bounded 2m tail per turn cluster).
 *   - `aiMinutes`: estimated from actual AI execution/thinking span (`endTimestampMs - timestampMs`
 *     plus bounded multi-step tool bursts, stripping abnormal hangs > 30m).
 * - Multi-member views (All / Department / Role Category) show per-active-member daily average so
 *   the 2h / 8h reference lines and >8h high-intensity highlight stay consistent from org to individual.
 */

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const DAY_CUT_HOUR = 6;
const HUMAN_CLUSTER_GAP_MS = 5 * MINUTE_MS;
const HUMAN_CLUSTER_TAIL_MIN = 2.0;
const AI_BURST_GAP_MS = 3 * MINUTE_MS;
const AI_SINGLE_BURST_FLOOR_MIN = 0.8;
const AI_MAX_GAP_CAP_MIN = 25;
const MAX_DAILY_TOTAL_MIN = 18 * 60;
const HIGH_INTENSITY_MIN = 8 * 60;
const LATE_NIGHT_START_HOUR = 22;

export type UsageRoleCategoryId = 'engineering' | 'product_ops' | 'content_design' | 'management' | 'other';

export interface UsageSummaryMemberInput {
    id: string;
    displayName: string;
    departmentId: string | null;
    departmentName: string | null;
    roleCategory?: UsageRoleCategoryId;
    leaderboardRank?: number | null;
}

export interface UsageHighlightCandidate {
    id: string;
    scope: 'all' | 'department' | 'role' | 'member';
    scopeKey: string;
    title: string;
    summary: string;
    metricTag?: string;
    periodLabel?: string;
    authorName?: string;
    resourceId?: string;
    timestampMs?: number;
}

export interface UsageDailyPoint {
    dayKey: string;
    label: string;
    weekday: number; // 0 = Sun ... 6 = Sat
    isWeekend: boolean;
    isPartialToday: boolean;
    isHighIntensity: boolean;
    humanMinutes: number;
    aiMinutes: number;
    totalMinutes: number;
    teamTotalMinutes: number;
    activeMembers: number;
    tokens: number;
    requests: number;
}

export interface UsageSummaryHighlight {
    id: string;
    title: string;
    summary: string;
    metricTag?: string;
    periodLabel?: string;
    authorName?: string;
    resourceId?: string;
}

export interface UsageSummaryMemberOption {
    id: string;
    displayName: string;
    departmentId: string | null;
    departmentName: string | null;
    roleCategory: UsageRoleCategoryId;
    roleCategoryLabel: string;
    avgDailyMinutes: number;
    activeDays: number;
    weeklyQuotaPercent: number;
    leaderboardRank: number | null;
}

export interface UsageSummaryResponse {
    scope: {
        kind: 'all' | 'department' | 'role' | 'member';
        label: string;
        sublabel: string;
        memberCount: number;
        activeMemberCount: number;
        accountId: string | null;
        deptId: string | null;
        roleCategory: UsageRoleCategoryId | null;
        leaderboardRank: number | null;
    };
    window: {
        days: number;
        completeDays: number;
        dayCutHour: number;
        dateRangeLabel: string;
        tzOffsetMinutes: number;
    };
    metrics: {
        avgDailyTotalMinutes: number;
        avgDailyHumanMinutes: number;
        avgDailyAiMinutes: number;
        workdayAvgMinutes: number;
        weekendAvgMinutes: number;
        lateNightDays: number;
        latestActiveTime: string | null;
        weeklyQuotaPercent: number;
        totalTokens: number;
        totalRequests: number;
    };
    daily: UsageDailyPoint[];
    highlights: UsageSummaryHighlight[];
    filters: {
        departments: Array<{ id: string; name: string; memberCount: number }>;
        roleCategories: Array<{ id: UsageRoleCategoryId; label: string; memberCount: number }>;
        members: UsageSummaryMemberOption[];
    };
    methodologyNote: string;
}

export const ROLE_CATEGORY_LABELS: Record<UsageRoleCategoryId, string> = {
    engineering: '技术研发',
    product_ops: '产品与运营',
    content_design: '内容、算法与设计',
    management: '管理与职能',
    other: '其他团队',
};

export function inferUsageRoleCategory(deptName: string | null | undefined): UsageRoleCategoryId {
    const raw = (deptName ?? '').trim();
    if (!raw) return 'other';
    if (/技术|研发|工程|大数据|数据|架构|测试|开发|运维|core|lab|攻坚/i.test(raw)) return 'engineering';
    if (/产品|运营|流量|市场|增长|商业|商务|销售|客服|事业部/i.test(raw)) return 'product_ops';
    if (/内容|审核|算法|策略|设计|美术|视觉|中台/i.test(raw)) return 'content_design';
    if (/总经办|高管|管理|人事|行政|财务|法务|人力/i.test(raw)) return 'management';
    return 'other';
}

function toShiftedDayIndex(tsMs: number, tzOffsetMinutes: number): number {
    // Shift UTC -> local time (`tsMs - tzOffsetMinutes * 60_000`), then subtract DAY_CUT_HOUR
    // so 00:00..05:59 local belongs to the previous work-day.
    const localMs = tsMs - tzOffsetMinutes * MINUTE_MS;
    const cutMs = localMs - DAY_CUT_HOUR * 60 * MINUTE_MS;
    return Math.floor(cutMs / DAY_MS);
}

function formatDayMeta(dayIndex: number): { dayKey: string; label: string; weekday: number; isWeekend: boolean } {
    const d = new Date(dayIndex * DAY_MS);
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    const weekday = d.getUTCDay();
    return {
        dayKey: `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        label: `${m}/${day}`,
        weekday,
        isWeekend: weekday === 0 || weekday === 6,
    };
}

function localMinutesOfDay(tsMs: number, tzOffsetMinutes: number): number {
    const localMs = tsMs - tzOffsetMinutes * MINUTE_MS;
    const mod = ((localMs % DAY_MS) + DAY_MS) % DAY_MS;
    return Math.floor(mod / MINUTE_MS);
}

function formatHHMM(minutesOfDay: number): string {
    const norm = ((minutesOfDay % 1440) + 1440) % 1440;
    const hh = Math.floor(norm / 60);
    const mm = norm % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

interface MemberDayStats {
    humanMinutes: number;
    aiMinutes: number;
    totalMinutes: number;
    tokens: number;
    requests: number;
    hasLateNight: boolean;
    /** Minutes elapsed since 06:00 day-cut (0..1439); higher = later into the night (e.g. 01:30 => 1170). */
    latestCutOffsetMin: number | null;
    latestClockMin: number | null;
}

function computeMemberDayStats(
    events: readonly LeaderboardUsageEvent[],
    tzOffsetMinutes: number,
): MemberDayStats {
    if (events.length === 0) {
        return {
            humanMinutes: 0,
            aiMinutes: 0,
            totalMinutes: 0,
            tokens: 0,
            requests: 0,
            hasLateNight: false,
            latestCutOffsetMin: null,
            latestClockMin: null,
        };
    }
    const sorted = [...events].sort((a, b) => a.timestampMs - b.timestampMs);
    let tokens = 0;
    let requests = 0;
    let hasLateNight = false;
    let latestCutOffsetMin: number | null = null;
    let latestClockMin: number | null = null;

    // 1. Human conversation cadence: merge adjacent intervals within HUMAN_CLUSTER_GAP_MS
    let humanSpanMs = 0;
    let hStart = sorted[0].timestampMs;
    let hEnd = Math.max(sorted[0].timestampMs, sorted[0].endTimestampMs ?? sorted[0].timestampMs);
    let clusterCount = 1;

    // 2. AI execution / thinking duration: span within tight execution bursts, rejecting hangs
    let aiMs = 0;
    let aStart = sorted[0].timestampMs;
    let aEnd = Math.max(sorted[0].timestampMs, sorted[0].endTimestampMs ?? sorted[0].timestampMs);
    let aiBurstCount = 1;

    for (let i = 0; i < sorted.length; i += 1) {
        const ev = sorted[i];
        const evStart = ev.timestampMs;
        const evEnd = Math.max(evStart, ev.endTimestampMs ?? evStart);
        tokens += Math.max(0, ev.tokens || 0);
        requests += Math.max(1, ev.requests || 1);

        const clockMin = localMinutesOfDay(evEnd, tzOffsetMinutes);
        const hour = Math.floor(clockMin / 60);
        if (hour >= LATE_NIGHT_START_HOUR || hour < DAY_CUT_HOUR) {
            hasLateNight = true;
        }
        const cutOffset = (clockMin - DAY_CUT_HOUR * 60 + 1440) % 1440;
        if (latestCutOffsetMin === null || cutOffset > latestCutOffsetMin) {
            latestCutOffsetMin = cutOffset;
            latestClockMin = clockMin;
        }

        if (i === 0) continue;
        // Human cluster merge
        if (evStart - hEnd <= HUMAN_CLUSTER_GAP_MS) {
            if (evEnd > hEnd) hEnd = evEnd;
        } else {
            humanSpanMs += Math.max(0, hEnd - hStart);
            hStart = evStart;
            hEnd = evEnd;
            clusterCount += 1;
        }
        // AI execution burst merge (strip abnormal long gaps)
        const gap = evStart - aEnd;
        if (gap <= AI_BURST_GAP_MS) {
            if (evEnd > aEnd) aEnd = evEnd;
        } else {
            const burstMin = Math.min(AI_MAX_GAP_CAP_MIN, (aEnd - aStart) / MINUTE_MS);
            aiMs += Math.max(AI_SINGLE_BURST_FLOOR_MIN, burstMin) * MINUTE_MS;
            aStart = evStart;
            aEnd = evEnd;
            aiBurstCount += 1;
        }
    }
    humanSpanMs += Math.max(0, hEnd - hStart);
    const lastBurstMin = Math.min(AI_MAX_GAP_CAP_MIN, (aEnd - aStart) / MINUTE_MS);
    aiMs += Math.max(AI_SINGLE_BURST_FLOOR_MIN, lastBurstMin) * MINUTE_MS;

    // Separate net human interactive cadence from AI execution span cleanly without double-counting:
    // total active span = merged human cluster span + bounded tail per cluster; AI portion is bounded execution time.
    const rawTotalMin = Math.min(
        MAX_DAILY_TOTAL_MIN,
        humanSpanMs / MINUTE_MS + clusterCount * HUMAN_CLUSTER_TAIL_MIN,
    );
    const rawAiMin = Math.min(
        rawTotalMin * 0.78,
        Math.max(aiBurstCount * 0.5, aiMs / MINUTE_MS),
    );
    const aiMinutes = Math.round(rawAiMin);
    const totalMinutes = Math.max(aiMinutes, Math.round(rawTotalMin));
    const humanMinutes = Math.max(0, totalMinutes - aiMinutes);

    return {
        humanMinutes,
        aiMinutes,
        totalMinutes,
        tokens,
        requests,
        hasLateNight,
        latestCutOffsetMin,
        latestClockMin,
    };
}

export function buildMemberUsageSummary(input: {
    members: readonly UsageSummaryMemberInput[];
    events: readonly LeaderboardUsageEvent[];
    highlights?: readonly UsageHighlightCandidate[];
    nowMs: number;
    days?: number;
    tzOffsetMinutes?: number;
    deptId?: string | null;
    roleCategory?: UsageRoleCategoryId | null;
    accountId?: string | null;
    query?: string | null;
}): UsageSummaryResponse {
    const days = Math.max(7, Math.min(30, Math.floor(input.days ?? 14)));
    const tzOffsetMinutes = Number.isFinite(input.tzOffsetMinutes)
        ? Math.max(-720, Math.min(840, Math.trunc(input.tzOffsetMinutes!)))
        : -480;

    const todayIdx = toShiftedDayIndex(input.nowMs, tzOffsetMinutes);
    const startIdx = todayIdx - days + 1;
    const dayIndices: number[] = [];
    for (let d = startIdx; d <= todayIdx; d += 1) dayIndices.push(d);

    const normalizedMembers = input.members.map((m) => {
        const roleCategory = m.roleCategory ?? inferUsageRoleCategory(m.departmentName);
        return {
            ...m,
            roleCategory,
            roleCategoryLabel: ROLE_CATEGORY_LABELS[roleCategory],
        };
    });
    const memberById = new Map(normalizedMembers.map((m) => [m.id, m]));

    // Bucket events by accountId -> dayIdx -> events[]
    const eventsByMemberDay = new Map<string, Map<number, LeaderboardUsageEvent[]>>();
    for (const ev of input.events) {
        if (!memberById.has(ev.accountId)) continue;
        const dIdx = toShiftedDayIndex(ev.timestampMs, tzOffsetMinutes);
        if (dIdx < startIdx || dIdx > todayIdx) continue;
        let byDay = eventsByMemberDay.get(ev.accountId);
        if (!byDay) {
            byDay = new Map();
            eventsByMemberDay.set(ev.accountId, byDay);
        }
        let list = byDay.get(dIdx);
        if (!list) {
            list = [];
            byDay.set(dIdx, list);
        }
        list.push(ev);
    }

    // Precompute per-member per-day stats & 7-day rolling totals for quota intensity benchmark
    const completeDayCount = Math.max(1, days - 1);
    const statsByMemberDay = new Map<string, Map<number, MemberDayStats>>();
    const memberWeeklyMinutes = new Map<string, number>();
    const memberAvgDaily = new Map<string, { avgMin: number; activeDays: number }>();

    for (const m of normalizedMembers) {
        const byDay = eventsByMemberDay.get(m.id);
        const dayMap = new Map<number, MemberDayStats>();
        let completeSumMin = 0;
        let activeDays = 0;
        let last7Min = 0;
        for (const dIdx of dayIndices) {
            const evs = byDay?.get(dIdx) ?? [];
            if (evs.length === 0) continue;
            const st = computeMemberDayStats(evs, tzOffsetMinutes);
            dayMap.set(dIdx, st);
            activeDays += 1;
            if (dIdx < todayIdx) completeSumMin += st.totalMinutes;
            if (dIdx >= todayIdx - 7 && dIdx < todayIdx) last7Min += st.totalMinutes;
        }
        statsByMemberDay.set(m.id, dayMap);
        memberAvgDaily.set(m.id, {
            avgMin: Math.round(completeSumMin / completeDayCount),
            activeDays,
        });
        memberWeeklyMinutes.set(m.id, last7Min);
    }

    // Benchmark weekly capacity: max(25h/week baseline, 90th-percentile active member weekly minutes)
    const activeWeeklyVals = [...memberWeeklyMinutes.values()].filter((v) => v > 0).sort((a, b) => a - b);
    const p90Weekly = activeWeeklyVals.length > 0
        ? activeWeeklyVals[Math.min(activeWeeklyVals.length - 1, Math.floor(activeWeeklyVals.length * 0.9))]
        : 0;
    const weeklyBenchmarkMin = Math.max(25 * 60, p90Weekly);

    const calcQuotaPct = (weeklyMin: number): number => {
        if (weeklyMin <= 0) return 0;
        return Math.min(100, Math.round((weeklyMin / weeklyBenchmarkMin) * 100));
    };

    // Resolve target filter scope
    const cleanAccountId = input.accountId?.trim() || null;
    const cleanDeptId = input.deptId?.trim() || null;
    const cleanRole = input.roleCategory ?? null;
    const cleanQuery = (input.query ?? '').trim().toLowerCase();

    let selectedMembers = normalizedMembers;
    let scopeKind: 'all' | 'department' | 'role' | 'member' = 'all';
    let scopeLabel = '全员汇总';
    let scopeSublabel = `共 ${normalizedMembers.length} 名成员`;
    let resolvedAccountId: string | null = null;
    let resolvedDeptId: string | null = null;
    let resolvedRole: UsageRoleCategoryId | null = null;
    let resolvedRank: number | null = null;

    if (cleanAccountId && memberById.has(cleanAccountId)) {
        const m = memberById.get(cleanAccountId)!;
        selectedMembers = [m];
        scopeKind = 'member';
        scopeLabel = m.displayName;
        scopeSublabel = [m.departmentName || m.roleCategoryLabel, m.leaderboardRank ? `天梯 #${m.leaderboardRank}` : null]
            .filter(Boolean)
            .join(' · ');
        resolvedAccountId = m.id;
        resolvedRank = m.leaderboardRank ?? null;
    } else if (cleanQuery) {
        const exact = normalizedMembers.find((m) => m.displayName.toLowerCase() === cleanQuery);
        const partial = exact ? [exact] : normalizedMembers.filter((m) => m.displayName.toLowerCase().includes(cleanQuery));
        if (partial.length === 1) {
            const m = partial[0];
            selectedMembers = [m];
            scopeKind = 'member';
            scopeLabel = m.displayName;
            scopeSublabel = [m.departmentName || m.roleCategoryLabel, m.leaderboardRank ? `天梯 #${m.leaderboardRank}` : null]
                .filter(Boolean)
                .join(' · ');
            resolvedAccountId = m.id;
            resolvedRank = m.leaderboardRank ?? null;
        } else {
            selectedMembers = partial;
            scopeLabel = `检索「${(input.query ?? '').trim()}」`;
            scopeSublabel = `匹配 ${partial.length} 名成员`;
        }
    } else if (cleanDeptId || (cleanRole && cleanRole in ROLE_CATEGORY_LABELS)) {
        const validRole = cleanRole && cleanRole in ROLE_CATEGORY_LABELS ? cleanRole : null;
        selectedMembers = normalizedMembers.filter((m) => {
            if (cleanDeptId && (m.departmentId || m.departmentName) !== cleanDeptId) return false;
            if (validRole && m.roleCategory !== validRole) return false;
            return true;
        });
        if (cleanDeptId && validRole) {
            const deptName = normalizedMembers.find((m) => (m.departmentId || m.departmentName) === cleanDeptId)?.departmentName || cleanDeptId;
            scopeKind = 'department';
            scopeLabel = `${deptName} · ${ROLE_CATEGORY_LABELS[validRole]}`;
            scopeSublabel = `${selectedMembers.length} 名成员`;
            resolvedDeptId = cleanDeptId;
            resolvedRole = validRole;
        } else if (cleanDeptId) {
            const deptName = selectedMembers[0]?.departmentName
                || normalizedMembers.find((m) => (m.departmentId || m.departmentName) === cleanDeptId)?.departmentName
                || cleanDeptId;
            scopeKind = 'department';
            scopeLabel = deptName;
            scopeSublabel = `${selectedMembers.length} 名成员`;
            resolvedDeptId = cleanDeptId;
        } else if (validRole) {
            scopeKind = 'role';
            scopeLabel = ROLE_CATEGORY_LABELS[validRole];
            scopeSublabel = `${selectedMembers.length} 名成员`;
            resolvedRole = validRole;
        }
    }

    const selectedIdSet = new Set(selectedMembers.map((m) => m.id));
    const isSingleMember = scopeKind === 'member' && selectedMembers.length === 1;

    // Build daily series for selected scope
    const daily: UsageDailyPoint[] = [];
    let sumCompleteTotal = 0;
    let sumCompleteHuman = 0;
    let sumCompleteAi = 0;
    let workdaySum = 0;
    let workdayCount = 0;
    let weekendSum = 0;
    let weekendCount = 0;
    let lateNightDays = 0;
    let latestCutOffsetMin: number | null = null;
    let latestClockMin: number | null = null;
    let totalTokens = 0;
    let totalRequests = 0;
    const activeMembersInWindow = new Set<string>();

    for (const dIdx of dayIndices) {
        const meta = formatDayMeta(dIdx);
        const isPartialToday = dIdx === todayIdx;
        let dayHumanSum = 0;
        let dayAiSum = 0;
        let dayTotalSum = 0;
        let dayTokens = 0;
        let dayRequests = 0;
        let dayActiveCount = 0;
        let dayHasLate = false;

        for (const m of selectedMembers) {
            const st = statsByMemberDay.get(m.id)?.get(dIdx);
            if (!st || st.totalMinutes <= 0) continue;
            dayActiveCount += 1;
            activeMembersInWindow.add(m.id);
            dayHumanSum += st.humanMinutes;
            dayAiSum += st.aiMinutes;
            dayTotalSum += st.totalMinutes;
            dayTokens += st.tokens;
            dayRequests += st.requests;
            if (st.hasLateNight) dayHasLate = true;
            if (st.latestCutOffsetMin !== null && (latestCutOffsetMin === null || st.latestCutOffsetMin > latestCutOffsetMin)) {
                latestCutOffsetMin = st.latestCutOffsetMin;
                latestClockMin = st.latestClockMin;
            }
        }

        if (dayHasLate) lateNightDays += 1;
        totalTokens += dayTokens;
        totalRequests += dayRequests;

        const divisor = isSingleMember ? 1 : Math.max(1, dayActiveCount);
        const displayHuman = dayActiveCount > 0 ? Math.round(dayHumanSum / divisor) : 0;
        const displayAi = dayActiveCount > 0 ? Math.round(dayAiSum / divisor) : 0;
        const displayTotal = displayHuman + displayAi;

        if (!isPartialToday) {
            sumCompleteTotal += displayTotal;
            sumCompleteHuman += displayHuman;
            sumCompleteAi += displayAi;
            if (meta.isWeekend) {
                weekendSum += displayTotal;
                weekendCount += 1;
            } else {
                workdaySum += displayTotal;
                workdayCount += 1;
            }
        }

        daily.push({
            dayKey: meta.dayKey,
            label: meta.label,
            weekday: meta.weekday,
            isWeekend: meta.isWeekend,
            isPartialToday,
            isHighIntensity: displayTotal >= HIGH_INTENSITY_MIN,
            humanMinutes: displayHuman,
            aiMinutes: displayAi,
            totalMinutes: displayTotal,
            teamTotalMinutes: dayTotalSum,
            activeMembers: dayActiveCount,
            tokens: dayTokens,
            requests: dayRequests,
        });
    }

    const avgDailyTotalMinutes = Math.round(sumCompleteTotal / completeDayCount);
    const avgDailyHumanMinutes = Math.round(sumCompleteHuman / completeDayCount);
    const avgDailyAiMinutes = Math.round(sumCompleteAi / completeDayCount);
    const workdayAvgMinutes = workdayCount > 0 ? Math.round(workdaySum / workdayCount) : 0;
    const weekendAvgMinutes = weekendCount > 0 ? Math.round(weekendSum / weekendCount) : 0;

    // Weekly quota intensity for selected scope
    const selectedWeeklyActive = selectedMembers
        .map((m) => memberWeeklyMinutes.get(m.id) ?? 0)
        .filter((v) => v > 0);
    const scopeWeeklyMinutes = isSingleMember
        ? (memberWeeklyMinutes.get(selectedMembers[0].id) ?? 0)
        : (selectedWeeklyActive.length > 0
            ? Math.round(selectedWeeklyActive.reduce((s, v) => s + v, 0) / selectedWeeklyActive.length)
            : 0);
    const weeklyQuotaPercent = calcQuotaPct(scopeWeeklyMinutes);

    // Match work highlights for the selected scope
    const rawHighlights = input.highlights ?? [];
    const selectedDeptNames = new Set(selectedMembers.map((m) => m.departmentName).filter(Boolean));
    const selectedMemberNames = new Set(selectedMembers.map((m) => m.displayName));
    const matchedHighlights = rawHighlights
        .filter((h) => {
            if (scopeKind === 'all') return true;
            if (scopeKind === 'member') {
                return (h.scope === 'member' && (h.scopeKey === resolvedAccountId || selectedMemberNames.has(h.scopeKey)))
                    || (h.authorName && selectedMemberNames.has(h.authorName));
            }
            if (scopeKind === 'department') {
                return (h.scope === 'department' && (h.scopeKey === resolvedDeptId || selectedDeptNames.has(h.scopeKey)))
                    || (h.scope === 'member' && (selectedIdSet.has(h.scopeKey) || selectedMemberNames.has(h.scopeKey)))
                    || (h.authorName && selectedMemberNames.has(h.authorName));
            }
            if (scopeKind === 'role') {
                return (h.scope === 'role' && h.scopeKey === resolvedRole)
                    || (h.scope === 'member' && (selectedIdSet.has(h.scopeKey) || selectedMemberNames.has(h.scopeKey)))
                    || (h.authorName && selectedMemberNames.has(h.authorName));
            }
            return true;
        })
        .sort((a, b) => (b.timestampMs ?? 0) - (a.timestampMs ?? 0))
        .slice(0, 6)
        .map<UsageSummaryHighlight>((h) => ({
            id: h.id,
            title: h.title,
            summary: h.summary,
            ...(h.metricTag ? { metricTag: h.metricTag } : {}),
            ...(h.periodLabel ? { periodLabel: h.periodLabel } : {}),
            ...(h.authorName ? { authorName: h.authorName } : {}),
            ...(h.resourceId ? { resourceId: h.resourceId } : {}),
        }));

    // Build filter catalogs
    const deptCounts = new Map<string, { id: string; name: string; memberCount: number }>();
    const roleCounts = new Map<UsageRoleCategoryId, number>();
    for (const m of normalizedMembers) {
        if (m.departmentName) {
            const did = m.departmentId || m.departmentName;
            const prev = deptCounts.get(did);
            if (prev) prev.memberCount += 1;
            else deptCounts.set(did, { id: did, name: m.departmentName, memberCount: 1 });
        }
        roleCounts.set(m.roleCategory, (roleCounts.get(m.roleCategory) ?? 0) + 1);
    }

    const memberOptions: UsageSummaryMemberOption[] = normalizedMembers
        .map((m) => {
            const avg = memberAvgDaily.get(m.id) ?? { avgMin: 0, activeDays: 0 };
            return {
                id: m.id,
                displayName: m.displayName,
                departmentId: m.departmentId,
                departmentName: m.departmentName,
                roleCategory: m.roleCategory,
                roleCategoryLabel: m.roleCategoryLabel,
                avgDailyMinutes: avg.avgMin,
                activeDays: avg.activeDays,
                weeklyQuotaPercent: calcQuotaPct(memberWeeklyMinutes.get(m.id) ?? 0),
                leaderboardRank: m.leaderboardRank ?? null,
            };
        })
        .sort((a, b) => b.avgDailyMinutes - a.avgDailyMinutes || a.displayName.localeCompare(b.displayName, 'zh-CN'));

    const firstMeta = formatDayMeta(startIdx);
    const lastCompleteMeta = formatDayMeta(todayIdx - 1);
    const dateRangeLabel = `${firstMeta.label} – ${lastCompleteMeta.label}`;

    return {
        scope: {
            kind: scopeKind,
            label: scopeLabel,
            sublabel: scopeSublabel,
            memberCount: selectedMembers.length,
            activeMemberCount: activeMembersInWindow.size,
            accountId: resolvedAccountId,
            deptId: resolvedDeptId,
            roleCategory: resolvedRole,
            leaderboardRank: resolvedRank,
        },
        window: {
            days,
            completeDays: completeDayCount,
            dayCutHour: DAY_CUT_HOUR,
            dateRangeLabel,
            tzOffsetMinutes,
        },
        metrics: {
            avgDailyTotalMinutes,
            avgDailyHumanMinutes,
            avgDailyAiMinutes,
            workdayAvgMinutes,
            weekendAvgMinutes,
            lateNightDays,
            latestActiveTime: latestClockMin !== null ? formatHHMM(latestClockMin) : null,
            weeklyQuotaPercent,
            totalTokens,
            totalRequests,
        },
        daily,
        highlights: matchedHighlights,
        filters: {
            departments: [...deptCounts.values()].sort((a, b) => b.memberCount - a.memberCount),
            roleCategories: (Object.keys(ROLE_CATEGORY_LABELS) as UsageRoleCategoryId[])
                .filter((id) => (roleCounts.get(id) ?? 0) > 0)
                .map((id) => ({ id, label: ROLE_CATEGORY_LABELS[id], memberCount: roleCounts.get(id)! })),
            members: memberOptions,
        },
        methodologyNote: '本人对话按相邻输入间隔估算，AI 思考与执行按调用记录计时并剔除异常长挂起；每日 06:00 切日，当日未满不计入日均。',
    };
}
