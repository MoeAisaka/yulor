import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' },
    ScrollView: 'ScrollView',
    View: 'View',
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Line: 'Line',
    Path: 'Path',
    Rect: 'Rect',
    Text: 'SvgText',
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: {
        create: (fn: (theme: any) => any) => fn({
            dark: true,
            colors: {
                surface: '#111827',
                surfaceHigh: '#0B101B',
                divider: '#1F2937',
                text: '#F9FAFB',
                textSecondary: '#9CA3AF',
                textDestructive: '#F87171',
                textLink: '#60A5FA',
            },
        }),
    },
    useUnistyles: () => ({
        theme: {
            dark: true,
            colors: {
                surface: '#111827',
                surfaceHigh: '#0B101B',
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
vi.mock('@/components/usage/DashboardCard', async importOriginal => ({ ...(await importOriginal<object>()), DashboardCard: 'DashboardCard', DashboardChevron: 'DashboardChevron' }));
const motionLevel = vi.hoisted(() => ({ current: 'full' as 'off' | 'gentle' | 'full' }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => motionLevel.current }));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({ SmoothCollapsible: ({ expanded, children }: { expanded: boolean; children: any }) => expanded ? children : null }));
vi.mock('./QuotaEfficiencyCard', () => ({ QuotaEfficiencyCard: 'QuotaEfficiencyCard' }));
vi.mock('./UsageSessionDetails', () => ({ UsageSessionDetails: 'UsageSessionDetails' }));
vi.mock('./AiTrafficCard', () => ({ AiTrafficCard: 'AiTrafficCard' }));
vi.mock('./UsageCalendar', () => ({ UsageCalendar: 'UsageCalendar' }));
vi.mock('./DeviceStatusPanel', () => ({ DeviceStatusPanel: 'DeviceStatusPanel' }));
vi.mock('@/sync/useTrafficEgresses', () => ({
    useTrafficEgresses: () => ({ egresses: [], bindings: {}, egressById: {}, egressByMachine: {}, loaded: true, loading: false, refresh: vi.fn() }),
}));
vi.mock('@/components/lmc/lmcColors', () => ({
    lmcColors: () => ({ brand: '#0060F0', brandInk: '#60A5FA', border: '#1F2937', subtle: '#1F2937', attention: '#F59E0B' }),
}));
vi.mock('@/components/lmc/elevation', () => ({
    lmcElevation: () => ({}),
    lmcSurfaceBorder: () => ({}),
}));
vi.mock('@/text', () => ({
    t: (key: string) => key,
    getDateLocale: () => 'zh-CN',
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));

import { UsageDashboard } from './UsageDashboard';

function baseProps(liveMemoryBytes: number | null) {
    const now = Date.now();
    return {
        records: [],
        sessionNames: {},
        sessionAccounts: {},
        machineNames: {},
        quotas: [],
        loading: false,
        error: null,
        updatedAt: now,
        collectedSince: now - 3600_000,
        period: 'today' as const,
        onPeriod: vi.fn(),
        onRefresh: vi.fn(),
        onSession: vi.fn(),
        now,
        overviewMetrics: liveMemoryBytes === null ? null : {
            scope: 'team' as const,
            range: { start: now - 3600_000, end: now },
            concurrency: { running: 2, activeSessions: 51, totalSessions: 478, onlineSessions: 15 },
            memory: { liveBytes: liveMemoryBytes },
            traffic: { aiUpBytes: 0, aiDownBytes: 0, aiTotalBytes: 0, syncBytes: 0, measuredAiHours: [] },
            generatedAt: now,
        },
    };
}

describe('UsageDashboard concurrency & live memory KPI card', () => {
    it('renders formatted GB live memory inside the concurrency card', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(UsageDashboard, baseProps(Math.round(1.69 * 1024 * 1024 * 1024))));
        });
        const memNode = tree.root.findByProps({ testID: 'usage-live-memory' });
        expect(memNode.children.join('')).toBe('1.69 GB');
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('renders MB and dash fallback cleanly for smaller or zero live memory', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(UsageDashboard, baseProps(97 * 1024 * 1024)));
        });
        expect(tree.root.findByProps({ testID: 'usage-live-memory' }).children.join('')).toBe('97 MB');

        await act(async () => {
            tree.update(React.createElement(UsageDashboard, baseProps(0)));
        });
        expect(tree.root.findByProps({ testID: 'usage-live-memory' }).children.join('')).toBe('—');
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});

describe('UsageDashboard sub-tab motion', () => {
    it.each([['full', true], ['off', false]] as const)('animates a switched pane only when motion is %s', async (level, animated) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        motionLevel.current = level;
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(UsageDashboard, baseProps(0)));
        });
        const panel = () => tree.root.findAll((node: any) => node.type === 'View' && node.props.testID === 'usage-tab-panel')[0];
        expect(panel().props.dataSet).toBeUndefined();
        await act(async () => tree.root.findByProps({ testID: 'usage-tab-details' }).props.onPress());
        expect(panel().props.dataSet).toEqual(animated ? { 'yulor-tab-panel': 'true', dir: 'right' } : undefined);
        await act(async () => tree.root.findByProps({ testID: 'usage-tab-overview' }).props.onPress());
        expect(panel().props.dataSet).toEqual(animated ? { 'yulor-tab-panel': 'true', dir: 'left' } : undefined);
        await act(async () => tree.unmount());
        motionLevel.current = 'full';
        vi.unstubAllGlobals();
    });
});
