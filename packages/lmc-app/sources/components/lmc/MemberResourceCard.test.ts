import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMyResourceCard, mockCommunityConfig } = vi.hoisted(() => ({
    fetchMyResourceCard: vi.fn(),
    mockCommunityConfig: { current: { memberWeeklyQuotaEnabled: true } as { memberWeeklyQuotaEnabled?: boolean } },
}));

vi.mock('react-native', () => ({
    View: 'View',
    Platform: { OS: 'web' },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
}));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ isChineseLanguage: () => true, getCurrentLanguage: () => 'zh-Hans' }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brandInk: '#2563eb', brandSoft: 'rgba(37,99,235,0.1)' }) }));
vi.mock('@/components/ui/tokens', () => ({
    uiTones: () => ({
        success: { fg: '#047857', bg: 'rgba(16,185,129,0.12)', border: '#10b981' },
        warning: { fg: '#b45309', bg: 'rgba(217,119,6,0.13)', border: '#f59e0b' },
    }),
}));
vi.mock('@/sync/useMemberHonors', () => ({
    useCommunityFeatures: () => mockCommunityConfig.current,
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                text: '#111827',
                textSecondary: '#6b7280',
                divider: '#e5e7eb',
            },
        },
    }),
}));
vi.mock('@/sync/apiUsage', () => ({
    fetchMyResourceCard,
}));

import {
    MemberResourceCard,
    formatCompactBytes,
    formatCompactTokens,
    formatWeeklyQuotaReset,
    resetMemberResourceCardCacheForTests,
} from './MemberResourceCard';

const sampleData = {
    windowHours: 72,
    range: { start: 1000, end: 2000 },
    tokens: {
        total: 12_450_000,
        input: 2_000_000,
        output: 450_000,
        cacheRead: 9_000_000,
        cacheWrite: 1_000_000,
        requests: 86,
    },
    concurrency: {
        running: 2,
        residentSessions: 5,
        onlineSessions: 4,
    },
    traffic: {
        totalBytes: 184 * 1024 * 1024,
        aiBytes: 180 * 1024 * 1024,
        syncBytes: 4 * 1024 * 1024,
        attachmentBytes: 10 * 1024 * 1024,
        aiSource: 'hybrid' as const,
    },
    memory: {
        liveBytes: 640 * 1024 * 1024,
        peakBytes: 1.5 * 1024 * 1024 * 1024,
    },
    generatedAt: 2000,
};

beforeEach(() => {
    vi.clearAllMocks();
    mockCommunityConfig.current = { memberWeeklyQuotaEnabled: true };
    resetMemberResourceCardCacheForTests();
});

describe('MemberResourceCard', () => {
    it('formats token counts in 亿/万 for Chinese locales and byte sizes cleanly', () => {
        expect(formatCompactTokens(0)).toBe('0');
        expect(formatCompactTokens(950)).toBe('950');
        expect(formatCompactTokens(12_400)).toBe('1.2万');
        expect(formatCompactTokens(12_450_000)).toBe('0.12亿');
        expect(formatCompactTokens(168_000_000)).toBe('1.68亿');
        expect(formatCompactTokens(168_000_000, 'en')).toBe('168.00M');
        expect(formatCompactBytes(0)).toBe('0 B');
        expect(formatCompactBytes(512 * 1024)).toBe('512 KB');
        expect(formatCompactBytes(184 * 1024 * 1024)).toBe('184 MB');
        expect(formatCompactBytes(1.5 * 1024 * 1024 * 1024)).toBe('1.50 GB');
    });

    it('renders 72h tokens, running concurrency, resident sessions, traffic, and memory and supports force refresh', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        fetchMyResourceCard.mockResolvedValueOnce(sampleData);

        const onOpenUsage = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MemberResourceCard, { accountId: 'member-1', onOpenUsage }));
        });

        const text = tree.root
            .findAllByType('Text')
            .map((n: any) => (Array.isArray(n.props.children) ? n.props.children.join('') : String(n.props.children ?? '')))
            .join('\n');

        expect(text).toContain('近 72h 资源概览');
        expect(text).toContain('0.12亿');
        expect(text).toContain('86 次请求');
        expect(text).toContain('当前并发');
        expect(text).toContain('任务运行中');
        expect(text).toContain('常驻会话');
        expect(text).toContain('在线 4');
        expect(text).toContain('184 MB');
        expect(text).toContain('640 MB');
        expect(text).toContain('峰值 1.50 GB');
        expect(fetchMyResourceCard).toHaveBeenCalledWith(false);

        fetchMyResourceCard.mockResolvedValueOnce({
            ...sampleData,
            concurrency: { running: 0, residentSessions: 3, onlineSessions: 2 },
        });
        const refreshBtn = tree.root.findByProps({ testID: 'member-resource-refresh' });
        await act(async () => {
            await refreshBtn.props.onPress();
        });
        expect(fetchMyResourceCard).toHaveBeenLastCalledWith(true);

        const refreshedText = tree.root
            .findAllByType('Text')
            .map((n: any) => (Array.isArray(n.props.children) ? n.props.children.join('') : String(n.props.children ?? '')))
            .join('\n');
        expect(refreshedText).toContain('当前空闲');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('renders embedded merged weekly quota bars above 72h stats and respects memberWeeklyQuotaEnabled switch', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const now = new Date(2026, 11, 25, 8, 0, 0).getTime();
        const todayReset = new Date(2026, 11, 25, 15, 42, 0).getTime();
        const tomorrowReset = new Date(2026, 11, 26, 9, 5, 0).getTime();
        expect(formatWeeklyQuotaReset(todayReset, now, true)).toBe('今日 15:42 补充');
        expect(formatWeeklyQuotaReset(tomorrowReset, now, true)).toBe('明天 09:05 补充');
        expect(formatWeeklyQuotaReset(todayReset, now, false)).toBe('Today 15:42');
        expect(formatWeeklyQuotaReset(now - 1000, now, true)).toBeNull();

        fetchMyResourceCard.mockResolvedValueOnce({
            ...sampleData,
            weeklyQuota: {
                overallStatus: 'steady' as const,
                updatedAt: now,
                engines: [
                    { engine: 'gemini' as const, remainingPct: 42, status: 'steady' as const, nextResetAt: todayReset },
                    { engine: 'claude' as const, remainingPct: 99, status: 'plenty' as const, nextResetAt: null },
                ],
            },
        });

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(MemberResourceCard, { accountId: 'member-quota' }));
        });
        const text = tree.root
            .findAllByType('Text')
            .map((n: any) => (Array.isArray(n.props.children) ? n.props.children.join('') : String(n.props.children ?? '')))
            .join('\n');
        expect(text).toContain('Yulor 本周额度');
        expect(text).toContain('平稳');
        expect(text).toContain('Gemini');
        expect(text).toContain('42%');
        expect(text).toContain('Claude');
        expect(text).toContain('99%');
        expect(text).toContain('近 72h 资源概览');
        expect(tree.root.findAllByProps({ testID: 'member-weekly-quota-section' })).toHaveLength(1);
        await act(async () => tree.unmount());

        // When admin turns off memberWeeklyQuotaEnabled (or omitted/default-off), section stays hidden even with cached payload
        mockCommunityConfig.current = { memberWeeklyQuotaEnabled: false };
        await act(async () => {
            tree = create(React.createElement(MemberResourceCard, { accountId: 'member-quota' }));
        });
        expect(tree.root.findAllByProps({ testID: 'member-weekly-quota-section' })).toHaveLength(0);
        await act(async () => tree.unmount());

        mockCommunityConfig.current = {};
        await act(async () => {
            tree = create(React.createElement(MemberResourceCard, { accountId: 'member-quota' }));
        });
        expect(tree.root.findAllByProps({ testID: 'member-weekly-quota-section' })).toHaveLength(0);
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
