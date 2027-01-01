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
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060f0', dark: '#60a5fa' } }, motionDuration: () => 0 }));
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
vi.mock('@/components/lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/text', () => ({
    t: (key: string) => key,
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));

import { TeamUserAnalyticsSection } from './TeamUserAnalyticsSection';

function makeUserRow(overrides: Record<string, unknown>) {
    return {
        accountId: 'acc-1',
        username: 'chenming',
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
                'u-active': '陈明（chenming）',
            },
        };
    });

    it('displays parenthetical member remarks for active, disabled, and plain accounts', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        fetchTeamUsageBreakdownMock.mockResolvedValueOnce({
            users: [
                makeUserRow({ accountId: 'u-active', username: 'chenming', adminNote: '旧备注' }),
                makeUserRow({ accountId: 'u-disabled', username: 'candidate-web-check', adminNote: '测试号', enabled: false }),
                makeUserRow({ accountId: 'u-plain', username: 'member-plain' }),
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
        expect(texts).toContain('陈明（chenming）');
        // Disabled user (absent from active directory) uses server adminNote from team-breakdown
        expect(texts).toContain('测试号（candidate-web-check）');
        // Unannotated user remains plain username
        expect(texts).toContain('member-plain');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('keeps all member cards collapsed by default, shows aggregated team memory, and reveals traffic breakdown when expanded', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        fetchTeamUsageBreakdownMock.mockResolvedValueOnce({
            users: [
                makeUserRow({
                    accountId: 'u-measured',
                    username: 'Sample',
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
                    username: 'chenming',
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
    it('leads with departments when any account has one, switches depth and view, and exports the range on screen', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const dept = (top: string, leaf: string) => ({
            primaryDeptId: leaf, topDeptId: top, topDeptName: `Top ${top}`, leafDeptId: leaf, leafDeptName: `Leaf ${leaf}`,
            deptPath: `Top ${top} / Leaf ${leaf}`, ancestorIds: [leaf, top],
        });
        const totals = (totalTokens: number) => ({ input: totalTokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens, requests: 1, sessions: 1 });
        const rows = [
            makeUserRow({ accountId: 'd-1', username: 'alice', department: dept('10', '11'), totals: totals(300) }),
            makeUserRow({ accountId: 'd-2', username: 'bob', department: dept('10', '12'), totals: totals(100) }),
            makeUserRow({ accountId: 'd-3', username: 'carol', department: null, totals: totals(100) }),
        ];
        const downloads: string[] = [];
        const blobs: string[] = [];
        vi.stubGlobal('Blob', class { constructor(parts: string[]) { blobs.push(parts.join('')); } });
        vi.stubGlobal('URL', { createObjectURL: () => 'blob:1', revokeObjectURL: () => undefined });
        vi.stubGlobal('document', {
            createElement: () => {
                const link = { href: '', download: '', click: () => downloads.push(link.download), remove: () => undefined };
                return link;
            },
            body: { appendChild: () => undefined },
        });

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(TeamUserAnalyticsSection, {
                range: { start: new Date(2026, 11, 1).getTime(), end: new Date(2026, 11, 18).getTime() } as any,
                refreshTick: 1,
                users: rows as any,
            }));
        });
        const texts = () => tree.root.findAllByType('Text').map((n: any) => n.children.join(''));
        const press = async (testID: string) => {
            await act(async () => { tree.root.findByProps({ testID }).props.onPress(); });
        };

        // Top-level departments first, with the unassigned bucket last so the cards add up to the team.
        expect(tree.root.findByProps({ testID: 'team-usage-view-department' }).props.accessibilityState).toEqual({ checked: true });
        expect(tree.root.findByProps({ testID: 'team-usage-depth-top' }).props.accessibilityState).toEqual({ checked: true });
        expect(tree.root.findAllByProps({ testID: 'team-department-card-10' }).length).toBeGreaterThan(0);
        expect(tree.root.findAllByProps({ testID: 'team-department-card-__unassigned__' }).length).toBeGreaterThan(0);
        expect(texts()).toEqual(expect.arrayContaining(['Top 10', 'orgAccess.department.unassigned', '80.0%', '20.0%']));
        expect(texts()).not.toContain('alice');

        await press('team-usage-depth-leaf');
        expect(texts()).toEqual(expect.arrayContaining(['Top 10 / Leaf 11', 'Top 10 / Leaf 12', '60.0%']));

        await press('team-usage-export-summary');
        await press('team-usage-export-members');
        expect(downloads).toEqual(['yulor-department-summary-20261201-20261217.csv', 'yulor-department-members-20261201-20261217.csv']);
        expect(blobs).toHaveLength(2);
        expect(blobs.every((content) => content.charCodeAt(0) === 0xFEFF)).toBe(true);
        expect(blobs[0]).toContain('Top 10,,Top 10,2,2,400');
        expect(blobs[1]).toContain('alice');

        await press('team-usage-view-member');
        expect(texts()).toEqual(expect.arrayContaining(['alice', 'bob', 'carol']));
        expect(tree.root.findAllByProps({ testID: 'team-department-usage-view' })).toHaveLength(0);

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});

describe('TeamUserAnalyticsSection compute pools', () => {
    const poolRow = (poolId: string, accountIds: string[]) => ({
        poolId, poolName: poolId === 'default' ? 'server name' : 'Design', isDefault: poolId === 'default', allowFallbackToDefault: false, departmentIds: [],
        machineCount: 1, memberCount: accountIds.length, activeMemberCount: accountIds.length,
        totals: { input: 150, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 150, requests: 2, sessions: 1 },
        engines: {}, models: [], aiTrafficBytes: 0, sharePct: 50, accountIds,
    });
    const users = [
        makeUserRow({ accountId: 'u1', username: 'one', computePool: { id: 'design', name: 'Design', isDefault: false, source: 'department' } }),
        makeUserRow({ accountId: 'u2', username: 'two', computePool: { id: 'default', name: 'server name', isDefault: true, source: 'default' } }),
    ];
    const render = async (computePools: unknown) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(TeamUserAnalyticsSection, { range: { start: 1, end: 2 }, refreshTick: 1, users, departments: null, computePools } as any));
        });
        return tree;
    };

    it('offers pool, department and member views, leading with pools, and labels each member\u2019s pool', async () => {
        const tree = await render([poolRow('design', ['u1']), poolRow('default', ['u2'])]);
        const options = tree.root.findAll((n: any) => n.type === 'Pressable' && String(n.props.testID ?? '').startsWith('team-usage-view-')).map((n: any) => n.props.testID);
        expect(options).toEqual(['team-usage-view-pool', 'team-usage-view-department', 'team-usage-view-member']);
        expect(tree.root.findAllByProps({ testID: 'team-pool-usage-view' }).length).toBeGreaterThan(0);
        expect(tree.root.findByProps({ testID: 'team-usage-export-summary' }).props.accessibilityLabel).toBe('orgAccess.usage.exportPoolSummary');
        await act(async () => tree.root.findByProps({ testID: 'team-usage-view-member' }).props.onPress());
        expect(tree.root.findAllByProps({ testID: 'team-pool-usage-view' })).toHaveLength(0);
        const pill = (id: string) => tree.root.findAllByProps({ testID: `team-member-pool-${id}` })[0].props.label;
        expect([pill('u1'), pill('u2')]).toEqual(['Design', 'orgAccess.pools.defaultPool']);
        expect(tree.root.findByProps({ testID: 'team-usage-export-summary' }).props.accessibilityLabel).toBe('orgAccess.usage.exportSummary');
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('keeps the two-way switch when the server sends no pools', async () => {
        const tree = await render(null);
        expect(tree.root.findAllByProps({ testID: 'team-usage-view-pool' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'team-member-pool-u1' })).toHaveLength(0);
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});

describe('TeamUserAnalyticsSection people and digital staff', () => {
    const draw = async (users: unknown[]) => {
        fetchTeamUsageBreakdownMock.mockResolvedValueOnce({ users, range: { start: 1, end: 2 }, generatedAt: 2 });
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(TeamUserAnalyticsSection, { range: { start: 1, end: 2 } as any, refreshTick: 1 }));
            await Promise.resolve();
        });
        return tree;
    };

    it('tags the staff, names who answers for them, and counts them apart from people', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const tree = await draw([
            makeUserRow({ accountId: 'ada', username: 'ada', identityKind: 'human' }),
            makeUserRow({ accountId: 'bot', username: 'bot', identityKind: 'specialist', specialistId: 'sp_1', badgeNumber: 7, ownerDisplayName: 'Ada' }),
        ]);
        expect(tree.root.findByProps({ testID: 'team-member-specialist-bot' }).findByType('Text').children).toEqual(['AI · NO.0007']);
        expect(tree.root.findAllByProps({ testID: 'team-member-specialist-ada' })).toHaveLength(0);
        expect(tree.root.findAllByType('Text').some((node: any) => node.children.join('') === 'lmc.identity.owner')).toBe(true);
        expect(tree.root.findByProps({ testID: 'team-usage-active-specialists' }).children.join('')).toBe('lmc.identity.specialists 1 · lmc.identity.humansOnly');
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('looks as before without identity fields', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const tree = await draw([makeUserRow({ accountId: 'ada', username: 'ada' })]);
        for (const id of ['team-usage-active-specialists', 'team-member-specialist-ada']) expect(tree.root.findAllByProps({ testID: id })).toHaveLength(0);
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
