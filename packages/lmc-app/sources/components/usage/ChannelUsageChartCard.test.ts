import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'View' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-svg', () => ({ default: 'Svg', Line: 'Line', Path: 'Path', Rect: 'Rect', Text: 'SvgText' }));
const theme = vi.hoisted(() => ({ dark: true, colors: { surface: '#111827', text: '#F9FAFB', textSecondary: '#9CA3AF' } }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: (theme: any) => any) => fn(theme) },
    useUnistyles: () => ({ theme }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/usage/DashboardCard', () => ({ DashboardCard: 'DashboardCard' }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => ({ brand: '#0060F0', brandInk: '#60A5FA', border: '#1F2937', subtle: '#1F2937' }) }));

import { en as defaultEn } from '@/text/_default';
import { en } from '@/text/translations/en';
import { de } from '@/text/translations/de';
import { es } from '@/text/translations/es';
import { fr } from '@/text/translations/fr';
import { ja } from '@/text/translations/ja';
import { ru } from '@/text/translations/ru';
import { zhHans } from '@/text/translations/zh-Hans';
import { zhSG } from '@/text/translations/zh-SG';
import { zhTW } from '@/text/translations/zh-TW';
import { zhHK } from '@/text/translations/zh-HK';
import { zhMO } from '@/text/translations/zh-MO';
import { emptyChannelTotals, type UsageBucket, type UsageChannelTotals } from '@/sync/usageAnalytics';
import { emptyUsage } from 'lmc-wire';
import { axisLabelIndexes, channelShares, formatChannelShare, roundedTopPath, stackChannelSegments } from './channelUsageChart';
import { ChannelUsageChartCard } from './ChannelUsageChartCard';

const totals = (web: number, dm: number, group: number, counts: [number, number, number] = [1, 1, 1]): UsageChannelTotals => ({
    yulor_web: { tokens: web, count: web ? counts[0] : 0 },
    dingtalk_dm: { tokens: dm, count: dm ? counts[1] : 0 },
    dingtalk_group: { tokens: group, count: group ? counts[2] : 0 },
});

describe('channel stacked bar math', () => {
    it('stacks bottom-to-top in channel order and fills the plot at the max', () => {
        const segs = stackChannelSegments(totals(50, 30, 20), 'tokens', 100, 100, 120);
        expect(segs.map(s => s.channel)).toEqual(['yulor_web', 'dingtalk_dm', 'dingtalk_group']);
        expect(segs.map(s => s.height)).toEqual([50, 30, 20]);
        expect(segs.map(s => s.y)).toEqual([70, 40, 20]);
        expect(segs.map(s => s.isTop)).toEqual([false, false, true]);
    });
    it('rounds only the topmost non-zero segment and skips zero ones', () => {
        const segs = stackChannelSegments(totals(40, 10, 0), 'tokens', 100, 100, 100);
        expect(segs.map(s => [s.channel, s.isTop])).toEqual([['yulor_web', false], ['dingtalk_dm', true]]);
        expect(stackChannelSegments(totals(0, 0, 0), 'tokens', 100, 100, 100)).toEqual([]);
        expect(stackChannelSegments(totals(10, 0, 0), 'tokens', 0, 100, 100).every(s => s.height === 0)).toBe(true);
    });
    it('switches between token and request metrics', () => {
        const segs = stackChannelSegments(totals(900, 50, 50, [1, 2, 7]), 'requests', 10, 100, 100);
        expect(segs.map(s => s.height)).toEqual([10, 20, 70]);
    });
    it('computes shares that add up to 100% and labels tiny shares', () => {
        const shares = channelShares(totals(995, 4, 1), 'tokens');
        expect(shares.yulor_web + shares.dingtalk_dm + shares.dingtalk_group).toBeCloseTo(100);
        expect(formatChannelShare(shares.yulor_web, 995)).toBe('100%');
        expect(formatChannelShare(shares.dingtalk_group, 1)).toBe('<1%');
        expect(formatChannelShare(0, 0)).toBe('0%');
        expect(channelShares(totals(0, 0, 0), 'tokens')).toEqual({ yulor_web: 0, dingtalk_dm: 0, dingtalk_group: 0 });
    });
    it('draws a rounded-top path whose radius never exceeds the segment', () => {
        expect(roundedTopPath(0, 0, 10, 2, 4)).toContain('Q');
        expect(roundedTopPath(0, 0, 10, 0, 4)).not.toContain('Q');
    });
    it('keeps x-axis labels sparse on narrow screens', () => {
        expect([...axisLabelIndexes(30, 311)]).toHaveLength(4);
        expect(axisLabelIndexes(30, 1300).size).toBe(8);
        expect([...axisLabelIndexes(24, 1300)]).toContain(23);
        expect([...axisLabelIndexes(1, 300)]).toEqual([0]);
    });
});

const hour = (h: number) => new Date(2026, 9, 5, h).getTime();
const bucket = (at: number, channels: UsageChannelTotals): UsageBucket => ({
    at, tokens: { ...emptyUsage(), input: channels.yulor_web.tokens + channels.dingtalk_dm.tokens + channels.dingtalk_group.tokens },
    count: channels.yulor_web.count + channels.dingtalk_dm.count + channels.dingtalk_group.count, channels,
});

function render(props: Partial<React.ComponentProps<typeof ChannelUsageChartCard>> = {}) {
    const buckets = [bucket(hour(9), totals(600, 300, 100)), bucket(hour(10), emptyChannelTotals()), bucket(hour(11), totals(0, 0, 50))];
    const all = { buckets, totals: totals(600, 300, 150), period: 'today' as const, channel: '' as const, onChannel: vi.fn(), selectedAt: null, onSelectAt: vi.fn(), ready: true, ...props };
    let tree: any;
    act(() => { tree = create(React.createElement(ChannelUsageChartCard, all)); });
    return { tree, props: all };
}

describe('ChannelUsageChartCard', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    it('toggles the channel filter from its pill', () => {
        const { tree, props } = render();
        act(() => tree.root.findByProps({ testID: 'usage-channel-pill-dingtalk_dm' }).props.onPress());
        expect(props.onChannel).toHaveBeenCalledWith('dingtalk_dm');
        const { tree: active, props: activeProps } = render({ channel: 'dingtalk_dm' });
        act(() => active.root.findByProps({ testID: 'usage-channel-pill-dingtalk_dm' }).props.onPress());
        expect(activeProps.onChannel).toHaveBeenCalledWith('');
    });
    it('dims unselected channel segments and rounds only the bar top', () => {
        const { tree } = render({ channel: 'dingtalk_dm' });
        const paths = tree.root.findAllByType('Path');
        const rects = tree.root.findAllByType('Rect');
        expect(paths).toHaveLength(2); // one rounded top per non-empty slot
        const dm = rects.find((r: any) => r.props.fill === '#4D9C78');
        const web = rects.find((r: any) => r.props.fill === '#0060F0');
        expect(dm.props.fillOpacity).toBeGreaterThan(web.props.fillOpacity);
    });
    it('selects a time slot and shows its per-channel breakdown', () => {
        const { tree, props } = render();
        act(() => tree.root.findByProps({ testID: 'usage-channel-slot-bar-0' }).props.onPress());
        expect(props.onSelectAt).toHaveBeenCalledWith(hour(9));
        const { tree: picked } = render({ selectedAt: hour(9) });
        const row = picked.root.findByProps({ testID: 'usage-channel-slot-dingtalk_dm' });
        const texts = row.findAllByType('Text').map((n: any) => n.children.join(''));
        expect(texts).toContain('30%');
        expect(picked.root.findByProps({ testID: 'usage-channel-slot-dingtalk_group' }).findAllByType('Text').map((n: any) => n.children.join(''))).toContain('10%');
    });
    it('switches to request counts', () => {
        const { tree } = render({ selectedAt: hour(9) });
        act(() => tree.root.findByProps({ testID: 'usage-channel-metric-requests' }).props.onPress());
        const texts = tree.root.findByProps({ testID: 'usage-channel-slot-yulor_web' }).findAllByType('Text').map((n: any) => n.children.join(''));
        expect(texts).toContain('33%');
    });
    it('shows a clean empty state', () => {
        const { tree } = render({ buckets: [bucket(hour(9), emptyChannelTotals())], totals: emptyChannelTotals() });
        expect(tree.root.findByProps({ testID: 'usage-channel-empty' })).toBeTruthy();
    });
});

describe('channel i18n parity', () => {
    const usage = (dict: any) => dict.lmc.usage as Record<string, unknown>;
    const keys = Object.keys(usage(defaultEn)).filter(k => k.startsWith('channel')).sort();
    const locales = { en, de, es, fr, ja, ru, zhHans, zhSG, zhTW, zhHK, zhMO } as Record<string, any>;
    const nonCjk = new Set(['en', 'de', 'es', 'fr', 'ru']);
    const args = { channel: 'X', value: '1', share: '1%', time: '09:00' };
    it('defines the channel keys', () => {
        expect(keys).toEqual(expect.arrayContaining(['channelBreakdownTitle', 'channelDingtalkDm', 'channelDingtalkGroup', 'channelYulorWeb', 'channelPillA11y', 'channelSlotTotal']));
    });
    it.each(Object.keys(locales))('%s has every channel key with no CJK leaking into non-CJK locales', name => {
        const dict = usage(locales[name]);
        expect(Object.keys(dict).filter(k => k.startsWith('channel')).sort()).toEqual(keys);
        for (const k of keys) {
            const v = dict[k];
            const text = typeof v === 'function' ? (v as (a: typeof args) => string)(args) : v;
            expect(typeof text).toBe('string');
            expect((text as string).length).toBeGreaterThan(0);
            if (nonCjk.has(name)) expect(/[\u3040-\u30ff\u4e00-\u9fff]/.test(text as string)).toBe(false);
        }
    });
});
