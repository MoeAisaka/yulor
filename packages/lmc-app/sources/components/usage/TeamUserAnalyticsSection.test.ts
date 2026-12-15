import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchTeamUsageBreakdownMock, mockOverview } = vi.hoisted(() => ({
    fetchTeamUsageBreakdownMock: vi.fn(),
    mockOverview: {
        current: {
            loaded: true,
            memberNameById: {} as Record<string, string>,
        },
    },
}));

vi.mock('react-native', () => ({
    ActivityIndicator: 'ActivityIndicator',
    View: 'View',
    Platform: { OS: 'web' },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: true,
            colors: {
                surface: '#111827',
                divider: '#1F2937',
                text: '#F9FAFB',
                textSecondary: '#9CA3AF',
                textDestructive: '#F87171',
                textLink: '#60A5FA',
            },
        },
    }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: 'ProviderIcon' }));
vi.mock('@/components/lmc/lmcColors', () => ({
    lmcColors: () => ({ brand: '#0060F0', brandInk: '#60A5FA', border: '#1F2937' }),
}));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({
    SmoothChevron: 'SmoothChevron',
    SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null),
}));
vi.mock('@/sync/usageAnalytics', () => ({
    compactTokens: (n: number) => String(n),
}));
vi.mock('@/sync/apiUsage', () => ({
    fetchTeamUsageBreakdown: fetchTeamUsageBreakdownMock,
}));
vi.mock('@/sync/adminSharingOverview', () => ({
    useAdminSharingOverview: () => mockOverview.current,
}));
vi.mock('@/text', () => ({
    t: (key: string) => key,
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));

import { TeamUserAnalyticsSection } from './TeamUserAnalyticsSection';

function makeUserRow(overrides: Record<string, unknown>) {
    return {
        accountId: 'acc-1',
        username: 'zhouzhenjie',
        role: 'member' as const,
        enabled: true,
        totals: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, totalTokens: 150, requests: 2, sessions: 1 },
        engines: {},
        models: [],
        hourlyActivity: Array.from({ length: 24 }, (_, hour) => ({ hour, requests: 0, tokens: 0 })),
        frequency: { requestsPerHour: 1, peakRequestsPerHour: 1, requestsLastHour: 1 },
        memory: { activeSessions: 1, liveMemoryBytes: 0, peakMemoryBytes: 0 },
        traffic: { rxBytes: 0, txBytes: 0, attachmentBytes: 0, totalBytes: 0 },
        ...overrides,
    };
}

describe('TeamUserAnalyticsSection member remark display', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockOverview.current = {
            loaded: true,
            memberNameById: {
                'u-active': '镇杰（zhouzhenjie）',
            },
        };
    });

    it('displays parenthetical member remarks for active, disabled, and plain accounts', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        fetchTeamUsageBreakdownMock.mockResolvedValueOnce({
            users: [
                makeUserRow({ accountId: 'u-active', username: 'zhouzhenjie', adminNote: '旧备注' }),
                makeUserRow({ accountId: 'u-disabled', username: 'candidate-web-check', adminNote: '测试号', enabled: false }),
                makeUserRow({ accountId: 'u-plain', username: 'lyjly888' }),
            ],
            range: { start: 1, end: 2 },
            generatedAt: 2,
        });

        let tree: any;
        await act(async () => {
            tree = create(
                React.createElement(TeamUserAnalyticsSection, {
                    range: { start: 1, end: 2 } as any,
                    refreshTick: 1,
                }),
            );
            await Promise.resolve();
        });

        const texts = tree.root.findAllByType('Text').map((n: any) => n.children.join(''));
        // Active user prefers live synced memberNameById
        expect(texts).toContain('镇杰（zhouzhenjie）');
        // Disabled user (absent from active directory) uses server adminNote from team-breakdown
        expect(texts).toContain('测试号（candidate-web-check）');
        // Unannotated user remains plain username
        expect(texts).toContain('lyjly888');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('keeps all member cards collapsed by default, shows aggregated team memory, and reveals traffic breakdown when expanded', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        fetchTeamUsageBreakdownMock.mockResolvedValueOnce({
            users: [
                makeUserRow({
                    accountId: 'u-measured',
                    username: 'Yukina',
                    memory: { activeSessions: 2, liveMemoryBytes: Math.round(1.69 * 1024 * 1024 * 1024), peakMemoryBytes: Math.round(1.78 * 1024 * 1024 * 1024) },
                    traffic: {
                        aiUpBytes: 15 * 1024 * 1024,
                        aiDownBytes: 512 * 1024,
                        aiTotalBytes: 15.5 * 1024 * 1024,
                        estimatedAiBytes: 0,
                        effectiveAiUpBytes: 15 * 1024 * 1024,
                        effectiveAiDownBytes: 512 * 1024,
                        effectiveAiBytes: 15.5 * 1024 * 1024,
                        aiSource: 'measured',
                        syncRxBytes: 4096,
                        syncTxBytes: 8192,
                        attachmentBytes: 170 * 1024 * 1024,
                        rxBytes: 15 * 1024 * 1024,
                        txBytes: 512 * 1024,
                        totalBytes: 15.5 * 1024 * 1024,
                    },
                }),
                makeUserRow({
                    accountId: 'u-est',
                    username: 'zhouzhenjie',
                    memory: { activeSessions: 1, liveMemoryBytes: 97 * 1024 * 1024, peakMemoryBytes: 120 * 1024 * 1024 },
                    traffic: {
                        aiUpBytes: 0,
                        aiDownBytes: 0,
                        aiTotalBytes: 0,
                        estimatedAiUpBytes: 300 * 1024 * 1024,
                        estimatedAiDownBytes: 4 * 1024 * 1024,
                        estimatedAiBytes: 304 * 1024 * 1024,
                        effectiveAiUpBytes: 300 * 1024 * 1024,
                        effectiveAiDownBytes: 4 * 1024 * 1024,
                        effectiveAiBytes: 304 * 1024 * 1024,
                        aiSource: 'estimated',
                        attachmentBytes: 8 * 1024 * 1024,
                        rxBytes: 300 * 1024 * 1024,
                        txBytes: 4 * 1024 * 1024,
                        totalBytes: 304 * 1024 * 1024,
                    },
                }),
            ],
            range: { start: 1, end: 2 },
            generatedAt: 2,
        });

        let tree: any;
        await act(async () => {
            tree = create(
                React.createElement(TeamUserAnalyticsSection, {
                    range: { start: 1, end: 2 } as any,
                    refreshTick: 1,
                }),
            );
            await Promise.resolve();
        });

        // All member cards start collapsed by default; summary bar aggregates team live memory (1.69 GB + 97 MB ≈ 1.78 GB)
        const collapsedJoined = tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join(' | ');
        expect(collapsedJoined).toContain('1.78 GB');
        expect(collapsedJoined).toContain('15.5 MB');
        expect(collapsedJoined).toContain('~304.0 MB');
        expect(collapsedJoined).not.toContain('实测 · 上行 15.0 MB · 下行 512.0 KB');
        expect(collapsedJoined).not.toContain('附件 170.0 MB（独立）');

        // Expanding the first member row reveals the measured traffic & attachment separation
        const memberToggles = tree.root.findAllByType('Pressable').filter((p: any) => p.props.accessibilityState?.expanded !== undefined);
        expect(memberToggles.length).toBe(2);
        expect(memberToggles[0].props.accessibilityState.expanded).toBe(false);
        expect(memberToggles[1].props.accessibilityState.expanded).toBe(false);

        await act(async () => {
            memberToggles[0].props.onPress();
        });

        const expandedJoined = tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join(' | ');
        expect(expandedJoined).toContain('实测 · 上行 15.0 MB · 下行 512.0 KB');
        expect(expandedJoined).toContain('附件 170.0 MB（独立）');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('renders cached rows from the parent on the first frame with no fetch, and a calm skeleton on a cold load', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const range = { start: 1, end: 2 } as any;
        const rows = [makeUserRow({ accountId: 'u-1', username: 'bob', displayName: '李四' })];

        let tree: any;
        // Cold: no rows yet -> skeleton, never a one-line spinner.
        await act(async () => {
            tree = create(React.createElement(TeamUserAnalyticsSection, { range, refreshTick: 1, users: null, loading: true }));
        });
        expect(tree.root.findAllByProps({ testID: 'team-usage-skeleton' })).toHaveLength(1);
        expect(tree.root.findAllByType('ActivityIndicator')).toHaveLength(0);

        // Warm: rows on frame one even while a refresh runs; display name leads in parentheses when there is no remark.
        await act(async () => {
            tree.update(React.createElement(TeamUserAnalyticsSection, { range, refreshTick: 2, users: rows as any, loading: false, refreshing: true }));
        });
        expect(tree.root.findAllByProps({ testID: 'team-usage-skeleton' })).toHaveLength(0);
        expect(tree.root.findByProps({ testID: 'team-user-analytics-section' }).props.accessibilityState).toMatchObject({ busy: true });
        const texts = tree.root.findAllByType('Text').map((n: any) => n.children.join(''));
        expect(texts).toContain('李四（bob）');
        expect(fetchTeamUsageBreakdownMock).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
