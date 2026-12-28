import { describe, expect, it } from 'vitest';
import type { BriefingWeeklyTopic, ExecutiveInfraServer, UsageDailyPoint, UsageSummaryMemberOption } from '@/sync/apiBriefings';
import { mergeFocusKpis, splitFigure } from './focusKpis';
import { shortRepoName } from './executiveHomePrompts';
import { activeWindow, agentColumns, columnCenters, connectorPath, groupServers, nodeRoleOf, usageDepartmentOf, workstationTiles } from './topologyModel';
import { EVERYONE, clockDuration, compactCount, longDuration, matchMembers, restingDay, usageChart, usageLink, usageQuery } from './usageSummaryModel';
import { topicAsk, topicColumns, topicStatusLabel, weeklyTopicsOf } from './weeklyTopics';

const efficiency = { coverageRateLabel: '92%', activeUsersLabel: '46 / 50', hoursSavedWeekly: '320 小时/周', depthTiers: [], cases: [] };
const leverage = { monthlySubscriptionCostLabel: '$900', equivalentApiValueLabel: '$12,000', leverageMultiplierLabel: '13x', poolExpiries: [], byDepartment: [], byRole: [] };
const kpi = (label: string) => ({ label, value: '1' });

describe('the figures of the week', () => {
    it('joins the issue with the distilled figures, six at most', () => {
        expect(mergeFocusKpis(['A', 'B', 'C', 'D'].map(kpi), efficiency, leverage, true).map((item) => item.label)).toEqual(['A', 'B', 'C', '全员活跃覆盖', '每周节省工时', '等效 API 价值']);
        expect(mergeFocusKpis([], null, leverage, false)).toEqual([{ value: '$12,000', label: 'Equivalent API value', sub: '13x · $900', accent: 'brand' }]);
    });
    it('does not repeat what the issue already says, and leaves an issue on its own as it was', () => {
        expect(mergeFocusKpis([kpi('团队覆盖率'), kpi('团队 覆盖率'), kpi('等效算力')], efficiency, leverage, true).map((item) => item.label)).toEqual(['团队覆盖率', '等效算力', '每周节省工时']);
        expect(mergeFocusKpis(['A', 'B', 'C', 'D', 'E'].map(kpi), null, undefined, true)).toHaveLength(4);
    });
    it('sets a unit apart only when there is one', () => {
        expect([splitFigure('320 小时/周'), splitFigure('92%'), splitFigure('约 ¥12.8 万'), splitFigure('46 / 50'), splitFigure('很多')]).toEqual([{ value: '320', unit: '小时/周' }, { value: '92%' }, { value: '约 ¥12.8', unit: '万' }, { value: '46 / 50' }, { value: '很多' }]);
        expect([
            splitFigure('82% 团队覆盖（36/44）'),
            splitFigure('431.2h / 周（日均 61.6h）'),
            splitFigure('约 ¥14.3万 / 月（日省 ¥4,760）'),
            splitFigure('$12,000 / mo (est)'),
            splitFigure('80%–90%'),
            splitFigure('46% / 50%'),
            splitFigure('12% / 月'),
            splitFigure('很多（备注）'),
        ]).toEqual([
            { value: '82%' },
            { value: '431.2', unit: 'h/周' },
            { value: '约 ¥14.3', unit: '万/月' },
            { value: '$12,000', unit: '/mo' },
            { value: '80%–90%' },
            { value: '46% / 50%' },
            { value: '12%', unit: '/月' },
            { value: '很多（备注）' },
        ]);
        expect([
            shortRepoName('org/group/app-service'),
            shortRepoName('https://git.example.com/org/app.git/?tab=files#top'),
            shortRepoName(null, 'https://git.example.com/org/web.git/'),
            shortRepoName('', null),
        ]).toEqual(['app-service', 'app', 'web', null]);
        const verbose = mergeFocusKpis(
            [],
            { coverageRateLabel: '82% 团队覆盖（36/44）', activeUsersLabel: '36 人近 7 天活跃', hoursSavedWeekly: '431.2h / 周（日均 61.6h）', depthTiers: [], cases: [] },
            { monthlySubscriptionCostLabel: '固定订阅池', equivalentApiValueLabel: '约 ¥14.3万 / 月（日省 ¥4,760）', leverageMultiplierLabel: '日均 17.3 亿 Token', poolExpiries: [], byDepartment: [], byRole: [] },
            true,
        );
        expect(verbose).toEqual([
            { value: '82%', label: '全员活跃覆盖', sub: '36 人近 7 天活跃', accent: 'success' },
            { value: '431.2', unit: 'h/周', label: '每周节省工时', sub: '日均 61.6h · 案例折算' },
            { value: '约 ¥14.3', unit: '万/月', label: '等效 API 价值', sub: '日均 17.3 亿 Token · 日省 ¥4,760', accent: 'brand' },
        ]);
    });
});

describe('topics of the week', () => {
    const topic = (id: string, over: Partial<BriefingWeeklyTopic> = {}): BriefingWeeklyTopic => ({ id, slot: 'Growth', title: id, status: 'watch', summary: 'Slower', bullets: ['One'], ...over });
    it('shows five, laid out by the width of the page', () => {
        expect(weeklyTopicsOf(['1', '2', '3', '4', '5', '6', ' '].map((id) => topic(id)))).toHaveLength(5);
        expect(weeklyTopicsOf(null)).toEqual([]);
        expect([1440, 1180, 1179, 700, 699, 390].map((width) => topicColumns(width, 5))).toEqual([5, 5, 3, 3, 1, 1]);
        expect(topicColumns(1440, 2)).toBe(2);
    });
    it('asks its own question, or a plain one, with the facts beside it', () => {
        expect(topicStatusLabel(topic('a'), true)).toBe('需要留意');
        expect(topicStatusLabel(topic('a', { statusLabel: ' Paused ' }), true)).toBe('Paused');
        expect(topicAsk(topic('a', { askPrompt: 'Why?' }), false).question).toBe('Why?');
        expect(topicAsk(topic('a', { keyMetric: '-4%' }), false)).toEqual({ question: expect.stringContaining('"a"'), about: 'Growth; a; Watch; -4%; Slower; One' });
    });
});

describe('the architecture board', () => {
    const server = (id: string, over: Partial<ExecutiveInfraServer> = {}) => ({ id, name: id, role: '', liveStatus: 'online', ...over }) as ExecutiveInfraServer;
    it('takes the configured role first and guesses from what is known', () => {
        expect(nodeRoleOf(server('a', { nodeRole: 'intranet', services: ['API'], machineId: 'm' }))).toBe('intranet');
        expect(nodeRoleOf(server('a', { services: ['API'], machineId: 'm' }))).toBe('gateway');
        expect([nodeRoleOf(server('a', { machineId: 'm' })), nodeRoleOf(server('a', { egressLabel: 'Exit' }))]).toEqual(['agent', 'agent']);
        expect(nodeRoleOf(server('a', { services: [] }))).toBe('intranet');
        const groups = groupServers([server('a', { machineId: 'm' }), server('b'), server('c', { services: ['API'] })]);
        expect([groups.gateway, groups.agent, groups.intranet].map((list) => list.map((item) => item.id))).toEqual([['c'], ['a'], ['b']]);
    });
    it('draws one tile per seat, and says how many a large group leaves out', () => {
        expect(workstationTiles({ total: 5, active: 3 })).toEqual({ active: 3, idle: 2, hidden: 0 });
        expect(workstationTiles({ total: 2, active: 9 })).toEqual({ active: 2, idle: 0, hidden: 0 });
        expect(workstationTiles({ total: 400, active: 1 }, 40)).toEqual({ active: 1, idle: 39, hidden: 360 });
        expect(workstationTiles({ total: 80, active: 40 }, 40)).toEqual({ active: 20, idle: 20, hidden: 40 });
    });
    it('runs its lines from the middle of one layer to the middle of the next', () => {
        expect(columnCenters(1000, 2, 300, 100)).toEqual([300, 700]);
        expect(connectorPath([500], [300, 700], 40)).toBe('M500 0V20M300 20H700M300 20V40M700 20V40');
        expect(connectorPath([500], [500], 40)).toBe('M500 0V20M500 20V40');
        expect(connectorPath([], [1], 40)).toBe('');
        expect([1200, 850, 640, 639].map((width) => agentColumns(width, 5))).toEqual([5, 4, 3, 1]);
    });
    it('says the days once, and has no department for those without one', () => {
        expect([activeWindow('近 7 天活跃', true), activeWindow('last 7 days active', false), activeWindow(undefined, true)]).toEqual(['近 7 天', 'last 7 days', '近 7 天']);
        expect([usageDepartmentOf('d1'), usageDepartmentOf('other')]).toEqual(['d1', null]);
    });
});

describe('the usage summary', () => {
    const day = (dayKey: string, humanMinutes: number, aiMinutes: number, over: Partial<UsageDailyPoint> = {}): UsageDailyPoint => ({ dayKey, label: dayKey, weekday: 1, isWeekend: false, isPartialToday: false, isHighIntensity: false, humanMinutes, aiMinutes, totalMinutes: humanMinutes + aiMinutes, teamTotalMinutes: 0, activeMembers: 1, tokens: 0, requests: 0, ...over });
    const member = (id: string, departmentId: string, avgDailyMinutes: number) => ({ id, displayName: id, departmentId, departmentName: `Dept ${departmentId}`, roleCategory: 'engineering', avgDailyMinutes }) as UsageSummaryMemberOption;

    it('reads its address, and lets one person outrank a group', () => {
        expect(usageLink({ tab: 'usage', dept: 'd1' })).toEqual({ usage: true, accountId: null, deptId: 'd1' });
        expect(usageLink({ tab: ['usage'], member: 'a', dept: 'd1' })).toEqual({ usage: true, accountId: 'a', deptId: null });
        expect(usageLink({}).usage).toBe(false);
        expect(usageQuery({ ...EVERYONE, accountId: 'a', deptId: 'd1' })).toEqual({ days: 14, accountId: 'a' });
        expect(usageQuery({ ...EVERYONE, days: 30, deptId: 'd1', roleCategory: 'management' })).toEqual({ days: 30, deptId: 'd1', roleCategory: 'management' });
    });
    it('says a duration in full and in short', () => {
        expect([clockDuration(245), clockDuration(5), clockDuration(-3), clockDuration(NaN)]).toEqual(['4:05', '0:05', '0:00', '0:00']);
        expect([longDuration(245, true), longDuration(120, true), longDuration(12, true), longDuration(245, false)]).toEqual(['4 小时 5 分', '2 小时', '12 分钟', '4 h 5 min']);
        expect([compactCount(950), compactCount(12_300), compactCount(4_560_000), compactCount(230_000_000)]).toEqual(['950', '12.3K', '4.6M', '230M']);
    });
    it('narrows the members to the group, but looks for a name everywhere', () => {
        const members = [member('Ada', 'd1', 10), member('Ben', 'd2', 90), member('Cy', 'd1', 50)];
        expect(matchMembers(members, '', { deptId: 'd1', roleCategory: null }).map((item) => item.id)).toEqual(['Cy', 'Ada']);
        expect(matchMembers(members, 'BEN', { deptId: 'd1', roleCategory: null }).map((item) => item.id)).toEqual(['Ben']);
    });
    it('stacks the two parts on one ground, with both reference lines in sight', () => {
        const chart = usageChart([day('a', 60, 120), day('b', 0, 0), day('c', 300, 400)], 900);
        const [first, empty, longest] = chart.bars;
        expect(first.humanY + first.humanHeight).toBeCloseTo(chart.baseline);
        expect(first.aiY + first.aiHeight).toBeCloseTo(first.humanY);
        expect(first.aiHeight).toBeCloseTo(first.humanHeight * 2);
        expect([first.label, empty.label, longest.label]).toEqual(['3:00', null, '11:40']);
        expect(longest.labelY).toBeGreaterThan(0);
        expect(chart.references.map((line) => line.minutes)).toEqual([120, 480]);
        expect(usageChart([day('a', 5, 5)], 900).references[1].y).toBeGreaterThan(0);
    });
    it('scrolls a month on a phone rather than squeezing it', () => {
        const month = Array.from({ length: 30 }, (_, index) => day(String(index), 60, 60));
        expect(usageChart(month, 320).width).toBe(1200);
        expect(usageChart(month.slice(0, 14), 1100).width).toBe(1100);
    });
    it('rests on the last complete day with anything in it', () => {
        expect(restingDay([day('a', 1, 1), day('b', 0, 0), day('c', 9, 9, { isPartialToday: true })])!.dayKey).toBe('a');
        expect(restingDay([])).toBeNull();
    });
});
