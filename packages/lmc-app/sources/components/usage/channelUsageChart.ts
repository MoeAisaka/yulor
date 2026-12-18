import { USAGE_CHANNELS, type UsageChannel } from 'lmc-wire';
import type { UsageChannelTotals } from '@/sync/usageAnalytics';

export type ChannelMetric = 'tokens' | 'requests';

/** Stacked bottom-to-top in this order. */
export const CHANNEL_ORDER: readonly UsageChannel[] = USAGE_CHANNELS;
export const CHANNEL_COLORS: Record<UsageChannel, string> = {
    yulor_web: '#0060F0',
    dingtalk_dm: '#4D9C78',
    dingtalk_group: '#DE7358',
};

export function channelValue(totals: UsageChannelTotals, channel: UsageChannel, metric: ChannelMetric): number {
    const entry = totals[channel];
    if (!entry) return 0;
    const value = metric === 'tokens' ? entry.tokens : entry.count;
    return Number.isFinite(value) && value > 0 ? value : 0;
}

export function channelSum(totals: UsageChannelTotals, metric: ChannelMetric): number {
    return CHANNEL_ORDER.reduce((sum, c) => sum + channelValue(totals, c, metric), 0);
}

/** Each channel's share of the total in percent (0..100); all zero when nothing was used. */
export function channelShares(totals: UsageChannelTotals, metric: ChannelMetric): Record<UsageChannel, number> {
    const sum = channelSum(totals, metric);
    return Object.fromEntries(CHANNEL_ORDER.map(c => [c, sum > 0 ? channelValue(totals, c, metric) / sum * 100 : 0])) as Record<UsageChannel, number>;
}

/** "<1%" keeps a tiny but real share from reading as nothing. */
export function formatChannelShare(pct: number, value: number): string {
    if (value <= 0 || !(pct > 0)) return '0%';
    return pct < 1 ? '<1%' : `${Math.round(pct)}%`;
}

export type ChannelSegment = { channel: UsageChannel; value: number; y: number; height: number; isTop: boolean };

/**
 * Stacked segments of one bar in plot coordinates (y grows downwards, `baseline` is the bottom).
 * Zero segments are omitted, and only the topmost non-zero segment is marked for rounded corners.
 */
export function stackChannelSegments(totals: UsageChannelTotals, metric: ChannelMetric, max: number, plotHeight: number, baseline: number): ChannelSegment[] {
    const scale = max > 0 && plotHeight > 0 ? plotHeight / max : 0;
    const segments: ChannelSegment[] = [];
    let cursor = baseline;
    for (const channel of CHANNEL_ORDER) {
        const value = channelValue(totals, channel, metric);
        if (value <= 0) continue;
        const height = value * scale;
        cursor -= height;
        segments.push({ channel, value, y: cursor, height, isTop: false });
    }
    if (segments.length) segments[segments.length - 1].isTop = true;
    return segments;
}

/** A rectangle whose two top corners alone are rounded. */
export function roundedTopPath(x: number, y: number, width: number, height: number, radius: number): string {
    const r = Math.max(0, Math.min(radius, width / 2, height));
    if (r <= 0) return `M ${x} ${y} H ${x + width} V ${y + height} H ${x} Z`;
    return `M ${x} ${y + height} V ${y + r} Q ${x} ${y} ${x + r} ${y} H ${x + width - r} Q ${x + width} ${y} ${x + width} ${y + r} V ${y + height} Z`;
}

/** Evenly spread x-axis label indexes that never crowd: about one label per `minGap` pixels, always first and last. */
export function axisLabelIndexes(count: number, width: number, minGap = 72): Set<number> {
    if (count <= 0) return new Set();
    if (count === 1) return new Set([0]);
    const labels = Math.min(count, Math.max(2, Math.min(8, Math.floor(width / minGap))));
    return new Set(Array.from({ length: labels }, (_, i) => Math.round(i * (count - 1) / Math.max(1, labels - 1))));
}
