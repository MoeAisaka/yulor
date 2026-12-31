import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ account: {} as Record<string, unknown>, data: null as any }));
vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', ScrollView: 'ScrollView', TextInput: 'TextInput', View: 'View' }));
vi.mock('react-native-svg', () => ({ default: 'Svg', Line: 'Line', Rect: 'Rect', Text: 'SvgText' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => state.account }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('./loungeControls', () => ({ LoungeButton: 'LoungeButton' }));
vi.mock('./loungeTheme', () => ({ figures: {}, serif: {}, isZh: () => false, useLoungePalette: () => ({}), webStyle: () => ({}) }));
vi.mock('./useUsageSummary', () => ({ useUsageSummary: () => ({ data: state.data, loading: false, error: null, retry: vi.fn() }) }));

import { MemberUsageSummaryPanel } from './MemberUsageSummaryPanel';

const summary = {
    scope: { kind: 'all', label: 'Everyone', sublabel: '', memberCount: 2, activeMemberCount: 1, accountId: null, deptId: null, roleCategory: null, leaderboardRank: null },
    window: { days: 7, completeDays: 7, dayCutHour: 4, dateRangeLabel: 'May', tzOffsetMinutes: 0 },
    metrics: { avgDailyTotalMinutes: 1, avgDailyHumanMinutes: 1, avgDailyAiMinutes: 1, workdayAvgMinutes: 1, weekendAvgMinutes: 1, lateNightDays: 0, latestActiveTime: null, weeklyQuotaPercent: 1, totalTokens: 1, totalRequests: 1 },
    daily: [], highlights: [], filters: { departments: [], roleCategories: [], members: [] }, methodologyNote: '',
    specialistMetrics: { activeSpecialists: 2, runs7d: 9, completed7d: 8 },
};

afterEach(() => vi.unstubAllGlobals());

it('shows what digital staff did to administrators and executives alone, and drops it with the role', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    state.data = summary;
    let tree: any;
    const element = () => React.createElement(MemberUsageSummaryPanel, { width: 1000, filter: { kind: 'all' } as any, onFilter: () => {}, onOpenLeaderboard: () => {}, onOpenResource: () => {} });
    const shown = async (account: Record<string, unknown>) => {
        state.account = account;
        await act(async () => { if (tree) tree.update(element()); else tree = create(element()); });
        return tree.root.findAllByProps({ testID: 'executive-specialist-metrics' }).length > 0;
    };
    expect([await shown({ isAdmin: true }), await shown({ isExecutive: true }), await shown({ canViewBriefings: true, executiveBriefing: true }), await shown({ isCoAdmin: true })]).toEqual([true, true, false, false]);
    await act(async () => tree.unmount());
});
