import { describe, expect, it } from 'vitest';
import { buildMemberUsageSummary, inferUsageRoleCategory } from './memberUsageSummary';
import type { LeaderboardUsageEvent } from '../leaderboard/board';

const MIN = 60_000;
const HOUR = 60 * MIN;

// Helper: UTC timestamp from Asia/Shanghai (+08:00, tzOffsetMinutes = -480) local date/time
function shanghaiMs(year: number, month: number, day: number, hour: number, minute = 0): number {
    return Date.UTC(year, month - 1, day, hour - 8, minute, 0, 0);
}

function makeSeries(
    accountId: string,
    startMs: number,
    count: number,
    stepMinutes: number,
    durationMinutes = 1.5,
): LeaderboardUsageEvent[] {
    const out: LeaderboardUsageEvent[] = [];
    for (let i = 0; i < count; i += 1) {
        const ts = startMs + i * stepMinutes * MIN;
        out.push({
            accountId,
            channel: 'agy',
            timestampMs: ts,
            endTimestampMs: ts + durationMinutes * MIN,
            tokens: 12_000,
            requests: 1,
        });
    }
    return out;
}

describe('buildMemberUsageSummary', () => {
    it('applies 06:00 local day cut, excludes partial today from averages, tracks late-night activity, and flags >8h days', () => {
        // Now: 2026-12-28 11:00 Asia/Shanghai (Monday, partial today)
        const nowMs = shanghaiMs(2026, 12, 28, 11, 0);
        const events: LeaderboardUsageEvent[] = [
            // 2026-12-25 (Friday): heavy 9.5h continuous workday (09:00..18:30 every 3 min -> >8h high intensity)
            ...makeSeries('u1', shanghaiMs(2026, 12, 25, 9, 0), 190, 3, 1.5),
            // Late night after midnight on 2026-12-26 01:30 -> must roll into 2026-12-25 due to 06:00 day cut!
            {
                accountId: 'u1',
                channel: 'agy',
                timestampMs: shanghaiMs(2026, 12, 26, 1, 25),
                endTimestampMs: shanghaiMs(2026, 12, 26, 1, 30),
                tokens: 8_000,
                requests: 1,
            },
            // 2026-12-27 (Sunday, weekend): 1h morning session
            ...makeSeries('u1', shanghaiMs(2026, 12, 27, 10, 0), 20, 3, 1.2),
            // 2026-12-28 (Monday, partial today): 2h so far -> shown in daily, NOT counted in averages
            ...makeSeries('u1', shanghaiMs(2026, 12, 28, 8, 30), 40, 3, 1.2),
        ];

        const res = buildMemberUsageSummary({
            members: [
                {
                    id: 'u1',
                    displayName: '研发甲',
                    departmentId: 'eng',
                    departmentName: '技术研发部',
                    leaderboardRank: 1,
                },
            ],
            events,
            nowMs,
            days: 14,
            tzOffsetMinutes: -480,
            accountId: 'u1',
        });

        expect(res.scope.kind).toBe('member');
        expect(res.scope.leaderboardRank).toBe(1);
        expect(res.window.days).toBe(14);
        expect(res.window.completeDays).toBe(13);
        expect(res.window.dayCutHour).toBe(6);
        expect(res.daily).toHaveLength(14);

        const fri = res.daily.find((d) => d.dayKey === '2026-12-25')!;
        const sat = res.daily.find((d) => d.dayKey === '2026-12-26')!;
        const sun = res.daily.find((d) => d.dayKey === '2026-12-27')!;
        const today = res.daily.find((d) => d.dayKey === '2026-12-28')!;

        expect(fri.isWeekend).toBe(false);
        expect(fri.isHighIntensity).toBe(true);
        expect(fri.totalMinutes).toBeGreaterThanOrEqual(8 * 60);
        expect(fri.humanMinutes + fri.aiMinutes).toBe(fri.totalMinutes);
        expect(fri.humanMinutes).toBeGreaterThan(0);
        expect(fri.aiMinutes).toBeGreaterThan(0);

        // 01:30 on Dec 26 rolled into Dec 25, so Dec 26 itself has 0 usage!
        expect(sat.isWeekend).toBe(true);
        expect(sat.totalMinutes).toBe(0);

        expect(sun.isWeekend).toBe(true);
        expect(sun.totalMinutes).toBeGreaterThan(40);
        expect(sun.totalMinutes).toBeLessThan(120);

        expect(today.isPartialToday).toBe(true);
        expect(today.totalMinutes).toBeGreaterThan(90);

        // Late-night activity detected from 01:30 post-midnight event
        expect(res.metrics.lateNightDays).toBe(1);
        expect(res.metrics.latestActiveTime).toBe('01:30');

        // Averages strictly exclude partial today
        const completeSum = res.daily.filter((d) => !d.isPartialToday).reduce((s, d) => s + d.totalMinutes, 0);
        expect(res.metrics.avgDailyTotalMinutes).toBe(Math.round(completeSum / 13));
        expect(res.metrics.workdayAvgMinutes).toBeGreaterThan(res.metrics.weekendAvgMinutes);
        expect(res.metrics.weeklyQuotaPercent).toBeGreaterThan(0);
    });

    it('supports department, roleCategory, name query filtering, and dynamic scope-matched highlights', () => {
        const nowMs = shanghaiMs(2026, 12, 28, 12, 0);
        const members = [
            { id: 'u-eng', displayName: '林工', departmentId: 'd-eng', departmentName: '技术一组', leaderboardRank: 1 },
            { id: 'u-ops', displayName: '陈运营', departmentId: 'd-ops', departmentName: '产品与运营部', leaderboardRank: 3 },
            { id: 'u-art', displayName: '苏设计', departmentId: 'd-art', departmentName: '视觉设计部', leaderboardRank: 5 },
        ];
        const events: LeaderboardUsageEvent[] = [
            ...makeSeries('u-eng', shanghaiMs(2026, 12, 26, 10, 0), 60, 3, 1.5),
            ...makeSeries('u-ops', shanghaiMs(2026, 12, 26, 14, 0), 30, 3, 1.0),
        ];
        const highlights = [
            { id: 'h1', scope: 'member' as const, scopeKey: 'u-eng', title: '产线吞吐提升 20%', summary: '优化并发队列', authorName: '林工', timestampMs: nowMs - HOUR },
            { id: 'h2', scope: 'department' as const, scopeKey: 'd-ops', title: '会员转化实验复盘', summary: '首购转化稳增', authorName: '陈运营', timestampMs: nowMs - 2 * HOUR },
        ];

        expect(inferUsageRoleCategory('技术一组')).toBe('engineering');
        expect(inferUsageRoleCategory('产品与运营部')).toBe('product_ops');
        expect(inferUsageRoleCategory('视觉设计部')).toBe('content_design');
        expect(inferUsageRoleCategory('总经办')).toBe('management');

        const all = buildMemberUsageSummary({ members, events, highlights, nowMs });
        expect(all.scope.kind).toBe('all');
        expect(all.scope.memberCount).toBe(3);
        expect(all.scope.activeMemberCount).toBe(2);
        expect(all.highlights).toHaveLength(2);
        expect(all.filters.departments).toHaveLength(3);
        expect(all.filters.members).toHaveLength(3);

        const byDept = buildMemberUsageSummary({ members, events, highlights, nowMs, deptId: 'd-ops' });
        expect(byDept.scope.kind).toBe('department');
        expect(byDept.scope.label).toBe('产品与运营部');
        expect(byDept.highlights.map((h) => h.id)).toEqual(['h2']);

        const byRole = buildMemberUsageSummary({ members, events, highlights, nowMs, roleCategory: 'engineering' });
        expect(byRole.scope.kind).toBe('role');
        expect(byRole.scope.label).toBe('技术研发');
        expect(byRole.highlights.map((h) => h.id)).toEqual(['h1']);

        const byQuery = buildMemberUsageSummary({ members, events, highlights, nowMs, query: '林工' });
        expect(byQuery.scope.kind).toBe('member');
        expect(byQuery.scope.accountId).toBe('u-eng');
        expect(byQuery.scope.leaderboardRank).toBe(1);
        expect(byQuery.highlights.map((h) => h.id)).toEqual(['h1']);

        // P2-5: Simultaneous department + role filters take intersection (empty when disjoint)
        const disjoint = buildMemberUsageSummary({ members, events, highlights, nowMs, deptId: 'd-ops', roleCategory: 'engineering' });
        expect(disjoint.scope.memberCount).toBe(0);
        const matching = buildMemberUsageSummary({ members, events, highlights, nowMs, deptId: 'd-eng', roleCategory: 'engineering' });
        expect(matching.scope.memberCount).toBe(1);
        expect(matching.scope.label).toContain('技术一组');
    });
});
