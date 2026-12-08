import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMyResourceCard } = vi.hoisted(() => ({
    fetchMyResourceCard: vi.fn(),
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
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brandInk: '#2563eb' }) }));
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
});
