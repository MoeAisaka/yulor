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
                'u-active': 'zhouzhenjie（镇杰）',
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
        expect(texts).toContain('zhouzhenjie（镇杰）');
        // Disabled user (absent from active directory) uses server adminNote from team-breakdown
        expect(texts).toContain('candidate-web-check（测试号）');
        // Unannotated user remains plain username
        expect(texts).toContain('lyjly888');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
