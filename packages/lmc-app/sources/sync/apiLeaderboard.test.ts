import { beforeEach, describe, expect, it, vi } from 'vitest';

const accountRequest = vi.hoisted(() => vi.fn());
vi.mock('./apiAccounts', () => ({ accountRequest }));

import {
    boardPoints,
    buildLeaderboardQuery,
    fetchLeaderboard,
    formatLeaderboardNumber,
    rankLeaderboardEntries,
    scoreBarSegments,
    tierProgress,
    UNASSIGNED_TOP_DEPT_ID,
    type LeaderboardEntryView,
} from './apiLeaderboard';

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

    it('keeps the server order and ranks on the overall board', () => {
        expect(rankLeaderboardEntries(entries, 'total').map((r) => [r.entry.accountId, r.rank, r.points]))
            .toEqual([['a', 1, 60], ['b', 2, 50], ['c', 2, 50], ['d', 4, 0]]);
    });

    it('re-sorts by one dimension and shares a rank between equal points', () => {
        expect(rankLeaderboardEntries(entries, 'usage').map((r) => [r.entry.accountId, r.rank]))
            .toEqual([['a', 1], ['b', 2], ['c', 2], ['d', 4]]);
        expect(rankLeaderboardEntries(entries, 'knowledge').map((r) => [r.entry.accountId, r.rank]))
            .toEqual([['b', 1], ['a', 2], ['c', 3], ['d', 3]]);
        expect(rankLeaderboardEntries(entries, 'ecosystem').map((r) => [r.entry.accountId, r.rank]))
            .toEqual([['c', 1], ['a', 2], ['b', 2], ['d', 2]]);
    });

    it('does not reorder the input', () => {
        const copy = [...entries];
        rankLeaderboardEntries(entries, 'ecosystem');
        expect(entries).toEqual(copy);
        expect(boardPoints(entries[1], 'knowledge')).toBe(30);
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
