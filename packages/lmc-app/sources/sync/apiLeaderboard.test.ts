import { beforeEach, describe, expect, it, vi } from 'vitest';

const { accountRequest, getAccountRequestScopeKey } = vi.hoisted(() => ({
    accountRequest: vi.fn(),
    getAccountRequestScopeKey: vi.fn<() => string | null>(() => null),
}));
vi.mock('./apiAccounts', () => ({ accountRequest, getAccountRequestScopeKey }));

import {
    applyCheerResult,
    applyOptimisticCheer,
    clearLeaderboardClientCache,
    deriveAchievementShelf,
    getCachedLeaderboard,
    LEADERBOARD_SHELF,
    normalizeDailyHeat,
    normalizeRankDelta,
    resolveFallbackNextSettlementMs,
    resolveNextSettlementMs,
    setCachedLeaderboard,
    splitCountdown,
    streakFlameDays,
    toggleLeaderboardCheer,
    updateCachedLeaderboard,
    axisMetric,
    boardPoints,
    chaseGap,
    computeCrystalPurity,
    deriveAchievements,
    deriveArchetype,
    entryMedals,
    LEADERBOARD_AXES,
    LEADERBOARD_BOARDS,
    resolveAxes,
    buildLeaderboardQuery,
    fetchLeaderboard,
    formatLeaderboardNumber,
    rankLeaderboardEntries,
    scoreBarSegments,
    tierProgress,
    UNASSIGNED_TOP_DEPT_ID,
    type LeaderboardAxesMap,
    type LeaderboardAxisKey,
    type LeaderboardEntryView,
    type LeaderboardResponse,
} from './apiLeaderboard';

function axes(scores: Partial<Record<LeaderboardAxisKey, number>>, raws: Partial<Record<LeaderboardAxisKey, number>> = {}): LeaderboardAxesMap {
    const map = {} as LeaderboardAxesMap;
    for (const axis of LEADERBOARD_AXES) {
        const raw = raws[axis] ?? scores[axis] ?? 0;
        map[axis] = { raw, score: scores[axis] ?? 0, topPercent: raw > 0 ? 10 : null, qualified: raw > 0 };
    }
    return map;
}

function entry(id: string, usage: number, knowledge: number, ecosystem: number, rank: number): LeaderboardEntryView {
    return {
        accountId: id,
        displayName: id,
        department: null,
        isMe: false,
        rank,
        totalPoints: usage + knowledge + ecosystem,
        usagePoints: usage,
        knowledgePoints: knowledge,
        ecosystemPoints: ecosystem,
        tier: { level: 1, key: 'explorer', minPoints: 0, nextMinPoints: 100 },
        parts: {
            usage: { activeDays: 0, activeHours: 0, requests: 0, tokens: 0, channels: 0 },
            knowledge: { businessMemories: 0, purityBonus: 0, sharedAll: 0 },
            ecosystem: { published: 0, promoted: 0, subscribers: 0, invocations: 0, likes: 0 },
        },
    };
}

describe('leaderboard query', () => {
    beforeEach(() => accountRequest.mockReset());

    it('sends period, department and the browser timezone offset', () => {
        expect(buildLeaderboardQuery({ period: 'week', tzOffsetMinutes: -480 })).toBe('period=week&tzOffsetMinutes=-480');
        expect(buildLeaderboardQuery({ period: 'month', topDeptId: UNASSIGNED_TOP_DEPT_ID, tzOffsetMinutes: 300 }))
            .toBe('period=month&topDeptId=__unassigned__&tzOffsetMinutes=300');
    });

    it('drops a department id the server would reject and clamps the offset', () => {
        expect(buildLeaderboardQuery({ period: 'all', topDeptId: 'a b/c', tzOffsetMinutes: 99_999 })).toBe('period=all&tzOffsetMinutes=840');
        expect(buildLeaderboardQuery({ period: 'all', tzOffsetMinutes: Number.NaN })).toBe('period=all&tzOffsetMinutes=0');
    });

    it('defaults the offset to Date#getTimezoneOffset', () => {
        expect(buildLeaderboardQuery({ period: 'week' })).toBe(`period=week&tzOffsetMinutes=${new Date().getTimezoneOffset()}`);
    });

    it('requests GET /v1/lmc/leaderboard', async () => {
        accountRequest.mockResolvedValue({ entries: [] });
        await fetchLeaderboard({ period: 'week', topDeptId: 'dept-1', tzOffsetMinutes: -480 });
        expect(accountRequest.mock.calls[0][0]).toBe('/v1/lmc/leaderboard?period=week&topDeptId=dept-1&tzOffsetMinutes=-480');
        expect(accountRequest.mock.calls[0][1]?.method).toBeUndefined();
    });
});

describe('leaderboard sub-boards', () => {
    const entries = [entry('a', 50, 10, 0, 1), entry('b', 20, 30, 0, 2), entry('c', 20, 0, 30, 2), entry('d', 0, 0, 0, 4)];

    it('lists the overall board and the six axes', () => {
        expect(LEADERBOARD_BOARDS).toEqual(['total', 'focus', 'throughput', 'reach', 'crystals', 'purity', 'influence']);
    });

    it('keeps the server order and ranks on the overall board', () => {
        expect(rankLeaderboardEntries(entries, 'total').map((r) => [r.entry.accountId, r.rank, r.points]))
            .toEqual([['a', 1, 60], ['b', 2, 50], ['c', 2, 50], ['d', 4, 0]]);
    });

    it('re-sorts by the axis raw value and shares a rank between equal values', () => {
        const withAxes = entries.map((e, i) => ({ ...e, axes: axes({ focus: [80, 40, 40, 0][i] }, { focus: [12, 6, 6, 0][i] }) }));
        expect(rankLeaderboardEntries(withAxes, 'focus').map((r) => [r.entry.accountId, r.rank, r.points]))
            .toEqual([['a', 1, 12], ['b', 2, 6], ['c', 2, 6], ['d', 4, 0]]);
    });

    it('falls back to ecosystem points for influence when axes are missing', () => {
        expect(rankLeaderboardEntries(entries, 'influence').map((r) => [r.entry.accountId, r.rank]))
            .toEqual([['c', 1], ['a', 2], ['b', 2], ['d', 2]]);
        expect(boardPoints(entries[2], 'influence')).toBe(30);
    });

    it('puts qualified members first on purity so a 1/1 sample never outranks them', () => {
        const tiny = { ...entry('tiny', 0, 9, 0, 3), axes: axes({ purity: 67 }, { purity: 0.6667 }) };
        tiny.axes.purity.qualified = false;
        const solid = { ...entry('solid', 0, 214, 0, 1), axes: axes({ purity: 60 }, { purity: 0.6 }) };
        const none = { ...entry('none', 10, 0, 0, 2), axes: axes({}) };
        const ranked = rankLeaderboardEntries([tiny, none, solid], 'purity');
        expect(ranked.map((r) => [r.entry.accountId, r.rank, r.qualified])).toEqual([
            ['solid', 1, true], ['tiny', 2, false], ['none', 3, false],
        ]);
    });

    it('does not reorder the input', () => {
        const copy = [...entries];
        rankLeaderboardEntries(entries, 'influence');
        expect(entries).toEqual(copy);
    });
});

describe('leaderboard axes and crystal purity', () => {
    it('matches the spec examples for crystal purity', () => {
        expect(computeCrystalPurity({ businessMemories: 19, totalMemories: 20 })).toBeCloseTo(0.9091, 3);
        expect(computeCrystalPurity({ businessMemories: 19, totalMemories: 20, highImportanceMemories: 15 })).toBeCloseTo(0.9617, 3);
        expect(computeCrystalPurity({ businessMemories: 1, totalMemories: 1 })).toBeCloseTo(0.6667, 3);
        expect(computeCrystalPurity({ businessMemories: 0, totalMemories: 10 })).toBe(0);
        expect(computeCrystalPurity({ businessMemories: 30, totalMemories: 31, highImportanceMemories: 30, sharedAllContributions: 9 })).toBe(1);
    });

    it('uses the server axes when present and well formed', () => {
        const e = { ...entry('a', 1, 1, 1, 1), axes: axes({ focus: 70 }, { focus: 9 }) };
        expect(axisMetric(e, 'focus')).toEqual({ raw: 9, score: 70, topPercent: 10, qualified: true });
    });

    it('derives axes from parts and inputs when an older server omits them', () => {
        const e = entry('a', 30, 50, 12, 1);
        e.parts.usage = { activeDays: 10, activeHours: 6, requests: 5, tokens: 4, channels: 5 };
        e.parts.knowledge = { businessMemories: 40, purityBonus: 10, sharedAll: 0 };
        e.inputs = {
            usage: { activeDays: 5, netActiveHours: 6, requests: 50, totalTokens: 1000, activeChannels: 2 },
            knowledge: { businessMemories: 10, purityRatio: 0.8, sharedAllContributions: 0 },
            ecosystem: { publishedSharedCount: 0, promotedCount: 0, uniqueSubscribers: 0, effectiveInvocations: 0, receivedLikes: 0 },
        };
        expect(axisMetric(e, 'focus').raw).toBe(16);
        expect(axisMetric(e, 'throughput').raw).toBe(9);
        e.parts.usage.parallelPoints = 20;
        expect(axisMetric(e, 'throughput').raw).toBe(29);
        delete e.parts.usage.parallelPoints;
        expect(axisMetric(e, 'reach')).toMatchObject({ raw: 2, score: 67, qualified: true });
        expect(axisMetric(e, 'crystals').raw).toBe(40);
        expect(axisMetric(e, 'purity').raw).toBeCloseTo(computeCrystalPurity({ businessMemories: 10, totalMemories: 13 }), 4);
        expect(axisMetric(e, 'purity').qualified).toBe(true);
        expect(axisMetric(e, 'influence').raw).toBe(12);
        expect(axisMetric(e, 'focus').score).toBe(0);
        expect(axisMetric(e, 'focus', 64).score).toBe(50);
    });

    it('resolves whole-list scores and top-N% when axes are missing', () => {
        const a = entry('a', 0, 0, 40, 1);
        const b = entry('b', 0, 0, 10, 2);
        const c = entry('c', 0, 0, 0, 3);
        const resolved = resolveAxes([a, b, c]);
        expect(resolved.get('a')?.influence).toMatchObject({ score: 100, topPercent: 34 });
        expect(resolved.get('b')?.influence).toMatchObject({ score: 50, topPercent: 67 });
        expect(resolved.get('c')?.influence).toMatchObject({ score: 0, topPercent: null, qualified: false });
    });

    it('never crashes on partial or malformed data', () => {
        const broken = { ...entry('x', 0, 0, 0, 1), parts: undefined, medals: [{ axis: 'nope', place: 1 }, null] } as unknown as LeaderboardEntryView;
        for (const axis of LEADERBOARD_AXES) expect(axisMetric(broken, axis).raw).toBe(0);
        expect(entryMedals(broken)).toEqual([]);
        expect(deriveAchievements(broken, 'week')).toEqual([]);
        expect(deriveArchetype(undefined)).toBe('locked');
    });

    it('sorts medals gold first', () => {
        const e = { ...entry('m', 0, 0, 0, 1), medals: [{ axis: 'reach' as const, place: 3 as const }, { axis: 'purity' as const, place: 1 as const }] };
        expect(entryMedals(e)).toEqual([{ axis: 'purity', place: 1 }, { axis: 'reach', place: 3 }]);
    });
});

describe('leaderboard archetypes', () => {
    it('applies the precedence rules in order', () => {
        expect(deriveArchetype(axes({}))).toBe('locked');
        expect(deriveArchetype(axes({ focus: 40, reach: 30 }))).toBe('risingStar');
        expect(deriveArchetype(axes({ focus: 70, throughput: 60, reach: 67, crystals: 55, purity: 80, influence: 50 }))).toBe('hexagonAce');
        expect(deriveArchetype(axes({ focus: 50, throughput: 40, reach: 33, crystals: 20, purity: 90, influence: 10 }))).toBe('purityAlchemist');
        expect(deriveArchetype(axes({ focus: 20, throughput: 10, reach: 33, crystals: 80, purity: 70, influence: 0 }))).toBe('purityAlchemist');
        expect(deriveArchetype(axes({ focus: 20, throughput: 10, reach: 33, crystals: 80, purity: 0, influence: 30 }))).toBe('knowledgeArchitect');
        expect(deriveArchetype(axes({ focus: 70, throughput: 90, reach: 33, crystals: 0, purity: 0, influence: 0 }))).toBe('perpetualEngine');
        expect(deriveArchetype(axes({ focus: 90, throughput: 60, reach: 33, crystals: 0, purity: 0, influence: 0 }))).toBe('perpetualEngine');
        expect(deriveArchetype(axes({ focus: 90, throughput: 10, reach: 33, crystals: 0, purity: 0, influence: 0 }))).toBe('deepCraftsman');
        expect(deriveArchetype(axes({ focus: 10, throughput: 10, reach: 33, crystals: 0, purity: 0, influence: 95 }))).toBe('ecosystemEvangelist');
        expect(deriveArchetype(axes({ focus: 10, throughput: 10, reach: 100, crystals: 0, purity: 0, influence: 20 }))).toBe('omniVoyager');
    });

    it('lets the second axis decide when purity leads below 85 without crystals', () => {
        expect(deriveArchetype(axes({ focus: 70, throughput: 10, reach: 33, crystals: 0, purity: 80, influence: 0 }))).toBe('deepCraftsman');
    });

    it('breaks equal top scores by axis order', () => {
        expect(deriveArchetype(axes({ focus: 80, throughput: 0, reach: 0, crystals: 0, purity: 0, influence: 80 }))).toBe('deepCraftsman');
    });
});

describe('leaderboard chase bar', () => {
    const ranked = rankLeaderboardEntries([entry('a', 100, 0, 0, 1), entry('b', 80, 0, 0, 2), entry('c', 80, 0, 0, 2), entry('d', 50, 0, 0, 4)], 'total');

    it('reports the leader lead', () => {
        expect(chaseGap(ranked, 'a', 'total')).toEqual({ state: 'leading', behind: { displayName: 'b', delta: 20 } });
    });

    it('reports the gap above and the lead below, skipping tied members', () => {
        expect(chaseGap(ranked, 'b', 'total')).toEqual({
            state: 'chasing', ahead: { displayName: 'a', delta: 20 }, behind: { displayName: 'd', delta: 30 },
        });
        expect(chaseGap(ranked, 'c', 'total').ahead).toEqual({ displayName: 'a', delta: 20 });
        expect(chaseGap(ranked, 'd', 'total')).toEqual({ state: 'chasing', ahead: { displayName: 'c', delta: 30 } });
    });

    it('handles a single member and an absent member', () => {
        expect(chaseGap(ranked.slice(0, 1), 'a', 'total')).toEqual({ state: 'solo' });
        expect(chaseGap(ranked, 'zz', 'total')).toEqual({ state: 'absent' });
    });
});

describe('leaderboard achievements', () => {
    function withInputs(overrides: { days?: number; channels?: number; memories?: number; total?: number; promoted?: number; subscribers?: number }) {
        const e = entry('a', 0, 0, 0, 1);
        e.inputs = {
            usage: { activeDays: overrides.days ?? 0, netActiveHours: 0, requests: 0, totalTokens: 0, activeChannels: overrides.channels ?? 0 },
            knowledge: {
                businessMemories: overrides.memories ?? 0,
                purityRatio: 1,
                totalMemories: overrides.total ?? overrides.memories ?? 0,
                sharedAllContributions: 0,
            },
            ecosystem: {
                publishedSharedCount: 0, promotedCount: overrides.promoted ?? 0, uniqueSubscribers: overrides.subscribers ?? 0, effectiveInvocations: 0, receivedLikes: 0,
            },
        };
        return e;
    }

    it('returns nothing without inputs', () => {
        expect(deriveAchievements(entry('a', 1, 1, 1, 1), 'week')).toEqual([]);
    });

    it('earns full attendance per period', () => {
        expect(deriveAchievements(withInputs({ days: 4 }), 'week')).not.toContain('fullAttendance');
        expect(deriveAchievements(withInputs({ days: 5 }), 'week')).toContain('fullAttendance');
        expect(deriveAchievements(withInputs({ days: 19 }), 'month')).not.toContain('fullAttendance');
        expect(deriveAchievements(withInputs({ days: 20 }), 'month')).toContain('fullAttendance');
        expect(deriveAchievements(withInputs({ days: 300 }), 'all')).not.toContain('fullAttendance');
    });

    it('earns the other badges at their thresholds', () => {
        expect(deriveAchievements(withInputs({ channels: 3, promoted: 1, subscribers: 5 }), 'all'))
            .toEqual(['triChannel', 'firstPromoted', 'breakout']);
        expect(deriveAchievements(withInputs({ memories: 10, total: 10 }), 'all')).toEqual(['highPurity']);
        expect(deriveAchievements(withInputs({ memories: 9, total: 9 }), 'all')).toEqual([]);
        expect(deriveAchievements(withInputs({ memories: 100, total: 300 }), 'all')).toEqual(['hundredCrystals']);
    });
});

describe('leaderboard drawing helpers', () => {
    it('measures progress to the next tier', () => {
        expect(tierProgress({ totalPoints: 200, tier: { level: 2, key: 'practitioner', minPoints: 100, nextMinPoints: 300 } }))
            .toEqual({ ratio: 0.5, pointsToNext: 100 });
        expect(tierProgress({ totalPoints: 2000, tier: { level: 5, key: 'evangelist', minPoints: 1500, nextMinPoints: null } }))
            .toEqual({ ratio: 1, pointsToNext: null });
    });

    it('scales the three score segments to the top score', () => {
        expect(scoreBarSegments({ usagePoints: 50, knowledgePoints: 25, ecosystemPoints: 25 }, 200))
            .toEqual({ usage: 0.25, knowledge: 0.125, ecosystem: 0.125 });
        expect(scoreBarSegments({ usagePoints: 50, knowledgePoints: 0, ecosystemPoints: 0 }, 0))
            .toEqual({ usage: 0, knowledge: 0, ecosystem: 0 });
    });

    it('formats large numbers compactly', () => {
        expect(formatLeaderboardNumber(950)).toBe('950');
        expect(formatLeaderboardNumber(12.5)).toBe('12.5');
        expect(formatLeaderboardNumber(12_300)).toBe('12.3K');
        expect(formatLeaderboardNumber(4_500_000)).toBe('4.5M');
    });
});

describe('leaderboard v3 helpers', () => {
    beforeEach(() => accountRequest.mockReset());

    it('posts a cheer toggle with a clamped timezone offset', async () => {
        accountRequest.mockResolvedValueOnce({ targetAccountId: 'x', cheeredByMe: true, cheerCount: 3 });
        await expect(toggleLeaderboardCheer({ targetAccountId: 'x', period: 'week', tzOffsetMinutes: 9999 })).resolves.toEqual({ targetAccountId: 'x', cheeredByMe: true, cheerCount: 3 });
        const [path, init] = accountRequest.mock.calls[0];
        expect(path).toBe('/v1/lmc/leaderboard/cheer');
        expect(init.method).toBe('POST');
        expect(JSON.parse(init.body)).toEqual({ targetAccountId: 'x', period: 'week', tzOffsetMinutes: 840 });
    });

    it('flips cheers optimistically, never on yourself, and settles to the server figures', () => {
        const a = { ...entry('a', 1, 0, 0, 1), cheerCount: 2, cheeredByMe: false };
        const b = { ...entry('b', 1, 0, 0, 2) };
        const me = { ...entry('me', 1, 0, 0, 3), isMe: true, cheerCount: 1 };
        const on = applyOptimisticCheer([a, b, me], me, 'a');
        expect(on.entries[0]).toMatchObject({ cheeredByMe: true, cheerCount: 3 });
        expect(on.entries[1]).toBe(b);
        const off = applyOptimisticCheer(on.entries, me, 'a');
        expect(off.entries[0]).toMatchObject({ cheeredByMe: false, cheerCount: 2 });
        // Missing counts start from 0 and never go negative.
        expect(applyOptimisticCheer([b], null, 'b').entries[0]).toMatchObject({ cheeredByMe: true, cheerCount: 1 });
        expect(applyOptimisticCheer([{ ...b, cheeredByMe: true, cheerCount: 0 }], null, 'b').entries[0].cheerCount).toBe(0);
        // Self-cheer is a no-op.
        expect(applyOptimisticCheer([a, me], me, 'me').entries[1]).toBe(me);
        expect(applyCheerResult([a, b], { targetAccountId: 'b', cheeredByMe: true, cheerCount: 9 })[1]).toMatchObject({ cheeredByMe: true, cheerCount: 9 });
    });

    it('returns all eight shelf achievements with progress, missing hints and metals while keeping deriveAchievements stable', () => {
        const base = entry('a', 10, 10, 10, 1);
        const locked = deriveAchievementShelf(base, 'week');
        expect(locked.map((item) => item.key)).toEqual([...LEADERBOARD_SHELF]);
        expect(LEADERBOARD_SHELF).toHaveLength(8);
        expect(locked.every((item) => !item.unlocked && item.progress === 0)).toBe(true);
        expect(locked.find((item) => item.key === 'fullAttendance')).toMatchObject({ missingCount: 5, missingHintParams: { n: 5 } });
        expect(locked.find((item) => item.key === 'streakFlame')).toMatchObject({ missingCount: 14, tierMetal: 'silver' });

        const rich: LeaderboardEntryView = {
            ...base,
            streakDays: 14,
            inputs: {
                usage: { activeDays: 3, netActiveHours: 10, requests: 10, totalTokens: 10, activeChannels: 3 },
                knowledge: { businessMemories: 120, purityRatio: 0.95, sharedAllContributions: 3, totalMemories: 121, highImportanceMemories: 100 },
                ecosystem: { publishedSharedCount: 2, promotedCount: 1, uniqueSubscribers: 5, effectiveInvocations: 0, receivedLikes: 0 },
            },
        };
        const shelf = deriveAchievementShelf(rich, 'week');
        const by = Object.fromEntries(shelf.map((item) => [item.key, item]));
        expect(by.triChannel.unlocked && by.highPurity.unlocked && by.firstPromoted.unlocked && by.breakout.unlocked && by.hundredCrystals.unlocked && by.streakFlame.unlocked).toBe(true);
        expect(by.fullAttendance).toMatchObject({ unlocked: false, missingCount: 2 });
        expect(by.fullAttendance.progress).toBeCloseTo(3 / 5, 5);
        expect(by.sharePioneer).toMatchObject({ unlocked: false, missingCount: 1, missingHintParams: { n: 1 } });
        expect(by.streakFlame.progress).toBe(1);
        expect(deriveAchievements(rich, 'week')).toEqual(['triChannel', 'highPurity', 'firstPromoted', 'breakout', 'hundredCrystals']);
        expect(deriveAchievementShelf({ ...rich, inputs: { ...rich.inputs!, ecosystem: { ...rich.inputs!.ecosystem, publishedSharedCount: 3 } } }, 'week').find((i) => i.key === 'sharePioneer')!.unlocked).toBe(true);
    });

    it('works out the next settlement locally and prefers a sane server value', () => {
        // Wednesday 2026-12-16 10:30 local → Monday 2026-12-21 00:00 local.
        const wed = new Date(2026, 11, 16, 10, 30).getTime();
        expect(resolveFallbackNextSettlementMs(wed)).toBe(new Date(2026, 11, 21, 0, 0).getTime());
        // Monday 00:00 exactly → the following Monday.
        const mon = new Date(2026, 11, 21, 0, 0).getTime();
        expect(resolveFallbackNextSettlementMs(mon)).toBe(new Date(2026, 11, 28, 0, 0).getTime());
        // Sunday 23:59 → next day.
        expect(resolveFallbackNextSettlementMs(new Date(2026, 11, 20, 23, 59).getTime())).toBe(mon);
        const server = wed + 3_600_000;
        expect(resolveNextSettlementMs({ nextSettlementAt: server }, wed)).toBe(server);
        expect(resolveNextSettlementMs({ nextSettlementAt: wed - 1 }, wed)).toBe(new Date(2026, 11, 21).getTime());
        expect(resolveNextSettlementMs(undefined, wed)).toBe(new Date(2026, 11, 21).getTime());
        expect(splitCountdown(wed + 90_061_000, wed)).toEqual({ days: 1, hours: 1, minutes: 1, seconds: 1 });
        expect(splitCountdown(wed - 5, wed)).toEqual({ days: 0, hours: 0, minutes: 0, seconds: 0 });
    });

    it('normalizes heat, rank deltas and streak flames', () => {
        expect(normalizeDailyHeat([9, -1, 2.4])).toEqual([...new Array(11).fill(0), 4, 0, 2]);
        expect(normalizeDailyHeat(undefined)).toHaveLength(14);
        expect(normalizeDailyHeat(new Array(20).fill(1))).toHaveLength(14);
        expect(normalizeRankDelta({ kind: 'up', value: 3 })).toEqual({ kind: 'up', value: 3 });
        expect(normalizeRankDelta({ kind: 'down', value: -2 })).toEqual({ kind: 'down', value: 2 });
        expect(normalizeRankDelta({ kind: 'up', value: 0 })).toEqual({ kind: 'same', value: 0 });
        expect(normalizeRankDelta({ kind: 'streak', value: 1 })).toBeNull();
        expect(normalizeRankDelta({ kind: 'bogus' as any, value: 1 })).toBeNull();
        expect(normalizeRankDelta(null)).toBeNull();
        expect(streakFlameDays({ streakDays: 1 })).toBeNull();
        expect(streakFlameDays({ streakDays: 6.7 })).toBe(6);
        expect(streakFlameDays({})).toBeNull();
    });

    it('isolates the client SWR cache by account scope, expires after 5 minutes, and mirrors local updates', async () => {
        clearLeaderboardClientCache();
        const sample: LeaderboardResponse = {
            period: 'week',
            tzOffsetMinutes: -480,
            generatedAt: 1000,
            window: { sinceMs: 0, untilMs: 1001 },
            topDeptId: null,
            knowledgeSnapshotAt: null,
            tiers: [],
            departments: [],
            totalMembers: 1,
            entries: [entry('a', 100, 0, 0, 1)],
            me: entry('a', 100, 0, 0, 1),
        };

        // Without an active scope (signed out / test harness), cache stays inactive.
        getAccountRequestScopeKey.mockReturnValue(null);
        setCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 }, sample, 10_000);
        expect(getCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 }, 10_000)).toBeNull();

        // With an active scope, fetchLeaderboard populates cache and updateCachedLeaderboard mutates it.
        getAccountRequestScopeKey.mockReturnValue('https://server-a|token-1');
        accountRequest.mockResolvedValueOnce(sample);
        await fetchLeaderboard({ period: 'week', tzOffsetMinutes: -480 });
        expect(getCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 })).toEqual(sample);

        updateCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 }, (prev) => ({ ...prev, totalMembers: 9 }));
        expect(getCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 })?.totalMembers).toBe(9);

        // Switching accounts/servers immediately clears the previous account's cache (zero cross-viewer leak).
        getAccountRequestScopeKey.mockReturnValue('https://server-a|token-2');
        expect(getCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 })).toBeNull();

        // TTL expiry after 5 minutes.
        setCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 }, sample, 100_000);
        expect(getCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 }, 100_000 + 299_000)).toEqual(sample);
        expect(getCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 }, 100_000 + 300_000)).toBeNull();

        // In-flight GET that resolves after a local cache mutation (cheer) must NOT overwrite the mutated cache.
        getAccountRequestScopeKey.mockReturnValue('https://server-a|token-3');
        setCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 }, sample);
        let resolveSlowGet!: (value: LeaderboardResponse) => void;
        accountRequest.mockImplementationOnce(() => new Promise<LeaderboardResponse>((r) => { resolveSlowGet = r; }));
        const slowFetch = fetchLeaderboard({ period: 'week', tzOffsetMinutes: -480 });
        updateCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 }, (prev) => ({ ...prev, totalMembers: 42 }));
        resolveSlowGet(sample);
        await slowFetch;
        expect(getCachedLeaderboard({ period: 'week', tzOffsetMinutes: -480 })?.totalMembers).toBe(42);

        clearLeaderboardClientCache();
        getAccountRequestScopeKey.mockReturnValue(null);
    });
});
