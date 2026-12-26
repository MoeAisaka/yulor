import * as React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Ionicons } from '@expo/vector-icons';
import type { UsageChannel } from 'lmc-wire';
import { Text } from '@/components/StyledText';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { DashboardCard } from '@/components/usage/DashboardCard';
import { lmcColors } from '@/components/lmc/lmcColors';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { uiSegmented } from '@/components/ui/tokens';
import { compactTokens, type UsageBucket, type UsageChannelTotals, type UsagePeriod } from '@/sync/usageAnalytics';
import { getDateLocale, t } from '@/text';
import {
    axisLabelIndexes,
    CHANNEL_COLORS,
    CHANNEL_ORDER,
    channelShares,
    channelSum,
    channelValue,
    formatChannelShare,
    roundedTopPath,
    stackChannelSegments,
    type ChannelMetric,
} from './channelUsageChart';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { playListSwap } from '@/utils/lmc/sessionListMotion';

export function channelLabel(channel: UsageChannel): string {
    return channel === 'dingtalk_dm'
        ? t('lmc.usage.channelDingtalkDm')
        : channel === 'dingtalk_group'
            ? t('lmc.usage.channelDingtalkGroup')
            : t('lmc.usage.channelYulorWeb');
}

function formatMetric(value: number, metric: ChannelMetric): string {
    return metric === 'tokens' ? compactTokens(value) : Math.round(value).toLocaleString(getDateLocale());
}

export type ChannelUsageChartCardProps = {
    /** Time slots of the active period, not filtered by channel. */
    buckets: UsageBucket[];
    /** Range totals per channel, not filtered by channel. */
    totals: UsageChannelTotals;
    period: UsagePeriod;
    channel: UsageChannel | '';
    onChannel: (channel: UsageChannel | '') => void;
    selectedAt: number | null;
    onSelectAt: (at: number | null) => void;
    ready: boolean;
    emptyLabel?: string;
    style?: StyleProp<ViewStyle>;
};

/** Per-time-slot stacked channel bars with metric switch, channel filter pills and slot inspection. */
export function ChannelUsageChartCard(props: ChannelUsageChartCardProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const locale = getDateLocale();
    const [metric, setMetric] = React.useState<ChannelMetric>('tokens');
    const [cardWidth, setCardWidth] = React.useState(800);
    const narrow = cardWidth < 480;
    const daily = props.period !== 'today' && props.period !== '5hours';
    const shares = channelShares(props.totals, metric);
    const selectedIndex = props.selectedAt === null ? -1 : props.buckets.findIndex(b => b.at === props.selectedAt);
    const selectedBucket = selectedIndex < 0 ? null : props.buckets[selectedIndex];
    const slotShares = selectedBucket ? channelShares(selectedBucket.channels, metric) : null;
    const slotLabel = (at: number) => daily
        ? new Date(at).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' })
        : new Date(at).toLocaleString(locale, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
    const granularity = props.period === '5hours'
        ? t('lmc.usage.granularity15m')
        : props.period === 'today'
            ? t('lmc.usage.granularityHourly')
            : t('lmc.usage.granularityDaily');
    const thumb = useSlidingThumb(metric, 'tokens|requests');
    const chart = React.useRef<View>(null);
    const lastMetric = React.useRef(metric);
    React.useLayoutEffect(() => {
        if (lastMetric.current === metric) return;
        lastMetric.current = metric;
        if (Platform.OS === 'web') playListSwap(chart.current as unknown as HTMLElement | null);
    }, [metric]);
    const metrics: Array<{ id: ChannelMetric; label: string }> = [
        { id: 'tokens', label: t('lmc.usage.channelMetricTokens') },
        { id: 'requests', label: t('lmc.usage.channelMetricRequests') },
    ];

    return (
        <DashboardCard
            testID="usage-channel-card"
            {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})}
            onLayout={e => setCardWidth(Math.max(1, e.nativeEvent.layout.width))}
            style={props.style}
        >
            <View style={styles.spread}>
                <View style={[styles.row, { flexShrink: 1 }]}>
                    <Text style={styles.title}>{t('lmc.usage.channelBreakdownTitle')}</Text>
                    <Text style={styles.muted}>{granularity}</Text>
                </View>
                <View style={styles.segmented} accessibilityRole="tablist">
                    <SlidingThumb testID="usage-channel-metric-thumb" state={thumb} style={{ top: 3, bottom: 3, borderRadius: uiSegmented.thumbRadius, backgroundColor: theme.colors.surface }} />
                    {metrics.map(m => {
                        const active = metric === m.id;
                        return (
                            <Pressable
                                key={m.id}
                                {...thumb.segmentProps(m.id)}
                                testID={`usage-channel-metric-${m.id}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active }}
                                accessibilityLabel={m.label}
                                onPress={() => setMetric(m.id)}
                                style={[styles.segment, { zIndex: 1 }, active && !thumb.box && { backgroundColor: theme.colors.surface }]}
                            >
                                <StableTabLabel label={m.label} active={active} color={active ? theme.colors.text : theme.colors.textSecondary} style={styles.segmentText} inactiveWeight="medium" />
                            </Pressable>
                        );
                    })}
                </View>
            </View>

            <View style={[styles.pills, narrow && { flexDirection: 'column' }]}>
                {CHANNEL_ORDER.map(c => {
                    const active = props.channel === c;
                    const dimmed = props.channel !== '' && !active;
                    const value = channelValue(props.totals, c, metric);
                    const share = formatChannelShare(shares[c], value);
                    return (
                        <Pressable
                            key={c}
                            testID={`usage-channel-pill-${c}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            accessibilityLabel={t('lmc.usage.channelPillA11y', { channel: channelLabel(c), value: formatMetric(value, metric), share })}
                            onPress={() => props.onChannel(active ? '' : c)}
                            style={({ pressed }) => [
                                styles.pill,
                                narrow ? { width: '100%' } : { flexGrow: 1, flexBasis: 0 },
                                active && { borderColor: CHANNEL_COLORS[c], backgroundColor: `${CHANNEL_COLORS[c]}${theme.dark ? '2E' : '14'}` },
                                dimmed && { opacity: 0.55 },
                                pressed && { opacity: 0.75 },
                            ]}
                        >
                            <View style={[styles.dot, { backgroundColor: CHANNEL_COLORS[c] }]} />
                            <Text numberOfLines={1} style={[styles.pillLabel, { flexShrink: 1 }]}>{channelLabel(c)}</Text>
                            <View style={styles.pillValues}>
                                <Text style={styles.pillValue}>{props.ready ? formatMetric(value, metric) : '—'}</Text>
                                <Text style={[styles.muted, styles.tabular, { minWidth: 34, textAlign: 'right' }]}>{props.ready ? share : ''}</Text>
                            </View>
                        </Pressable>
                    );
                })}
            </View>

            <View ref={chart}>
            <StackedChannelBars
                buckets={props.buckets}
                metric={metric}
                channel={props.channel}
                selectedIndex={selectedIndex < 0 ? null : selectedIndex}
                onSelect={i => props.onSelectAt(selectedIndex === i ? null : props.buckets[i].at)}
                slotLabel={slotLabel}
                axisLabel={at => daily
                    ? new Date(at).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' })
                    : new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false })}
                emptyLabel={props.emptyLabel}
            />
            </View>

            {selectedBucket ? (
                <View testID="usage-channel-slot-breakdown" style={styles.slotBox}>
                    <View style={styles.spread}>
                        <Text style={[styles.text, { fontWeight: '600' }]}>
                            {t('lmc.usage.channelSlotTotal', { time: slotLabel(selectedBucket.at), value: formatMetric(channelSum(selectedBucket.channels, metric), metric) })}
                        </Text>
                        <Pressable accessibilityRole="button" onPress={() => props.onSelectAt(null)} style={{ borderRadius: 6, paddingVertical: 2 }}>
                            <Text style={[styles.muted, { color: colors.brandInk, fontWeight: '500' }]}>{t('lmc.usage.clearTimeFilter')}</Text>
                        </Pressable>
                    </View>
                    {CHANNEL_ORDER.map(c => {
                        const value = channelValue(selectedBucket.channels, c, metric);
                        return (
                            <View key={c} testID={`usage-channel-slot-${c}`} style={[styles.slotRow, props.channel !== '' && props.channel !== c && { opacity: 0.55 }]}>
                                <View style={[styles.dot, { backgroundColor: CHANNEL_COLORS[c] }]} />
                                <Text numberOfLines={1} style={[styles.muted, { color: theme.colors.text, flex: 1 }]}>{channelLabel(c)}</Text>
                                <Text style={[styles.text, styles.tabular, { fontWeight: '600' }]}>{formatMetric(value, metric)}</Text>
                                <Text style={[styles.muted, styles.tabular, { minWidth: 38, textAlign: 'right' }]}>{formatChannelShare(slotShares?.[c] ?? 0, value)}</Text>
                            </View>
                        );
                    })}
                </View>
            ) : (
                <Text style={styles.muted}>
                    {props.channel
                        ? t('lmc.usage.channelFilterActive', { channel: channelLabel(props.channel) })
                        : t('lmc.usage.channelFilterHint')}
                </Text>
            )}
        </DashboardCard>
    );
}

function StackedChannelBars({ buckets, metric, channel, selectedIndex, onSelect, slotLabel, axisLabel, emptyLabel }: {
    buckets: UsageBucket[];
    metric: ChannelMetric;
    channel: UsageChannel | '';
    selectedIndex: number | null;
    onSelect: (index: number) => void;
    slotLabel: (at: number) => string;
    axisLabel: (at: number) => string;
    emptyLabel?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [width, setWidth] = React.useState(760);
    const height = 188, top = 18, bottom = 24;
    const plotH = height - top - bottom;
    const baseline = top + plotH;
    const sums = buckets.map(b => channelSum(b.channels, metric));
    const max = Math.max(metric === 'tokens' ? 2 : 1, ...sums);
    if (!buckets.some(b => b.count > 0)) {
        return (
            <View testID="usage-channel-empty" style={{ minHeight: 120, width: '100%', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                <Ionicons name="bar-chart-outline" size={24} color={theme.colors.textSecondary} />
                <Text style={styles.muted}>{emptyLabel ?? t('lmc.usage.channelEmpty')}</Text>
            </View>
        );
    }
    const count = Math.max(1, buckets.length);
    const slotW = width / count;
    const barW = Math.max(3, Math.min(28, slotW * 0.64));
    const labels = axisLabelIndexes(buckets.length, width);
    const tick = (n: number) => metric === 'tokens' ? compactTokens(n) : String(Math.round(n));

    return (
        <View onLayout={e => setWidth(Math.max(1, e.nativeEvent.layout.width))} style={{ height, width: '100%', flexShrink: 0 }} accessibilityLabel={t('lmc.usage.channelBreakdownTitle')}>
            <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" accessible={false}>
                {[0, 0.5, 1].map(f => {
                    const yy = top + plotH * (1 - f);
                    return (
                        <React.Fragment key={f}>
                            <Line x1={0} y1={yy} x2={width} y2={yy} stroke={colors.border} strokeDasharray={f === 0 ? undefined : '3 5'} />
                            {f > 0 && <SvgText x={2} y={yy - 5} fill={theme.colors.textSecondary} fontSize={10.5}>{tick(max * f)}</SvgText>}
                        </React.Fragment>
                    );
                })}
                {buckets.map((b, i) => {
                    const x = i * slotW + (slotW - barW) / 2;
                    const slotDimmed = selectedIndex !== null && selectedIndex !== i;
                    return (
                        <React.Fragment key={b.at}>
                            {stackChannelSegments(b.channels, metric, max, plotH, baseline).map(seg => {
                                const segH = Math.max(seg.height, 1);
                                const segY = seg.y + seg.height - segH;
                                const opacity = (channel !== '' && channel !== seg.channel ? 0.18 : 0.92) * (slotDimmed ? 0.5 : 1);
                                return seg.isTop
                                    ? <Path key={seg.channel} d={roundedTopPath(x, segY, barW, segH, 4)} fill={CHANNEL_COLORS[seg.channel]} fillOpacity={opacity} />
                                    : <Rect key={seg.channel} x={x} y={segY} width={barW} height={segH} fill={CHANNEL_COLORS[seg.channel]} fillOpacity={opacity} />;
                            })}
                            {labels.has(i) && (
                                <SvgText
                                    x={i === 0 ? 0 : i === buckets.length - 1 ? width : i * slotW + slotW / 2}
                                    y={height - 5}
                                    fill={theme.colors.textSecondary}
                                    fontSize={10.5}
                                    textAnchor={buckets.length === 1 ? 'middle' : i === 0 ? 'start' : i === buckets.length - 1 ? 'end' : 'middle'}
                                >
                                    {axisLabel(b.at)}
                                </SvgText>
                            )}
                        </React.Fragment>
                    );
                })}
            </Svg>
            <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom, flexDirection: 'row' }}>
                {buckets.map((b, i) => (
                    <Pressable
                        key={b.at}
                        testID={`usage-channel-slot-bar-${i}`}
                        style={{ borderRadius: 6, flex: 1 }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: selectedIndex === i }}
                        accessibilityLabel={t('lmc.usage.channelSlotA11y', { time: slotLabel(b.at), value: metric === 'tokens' ? compactTokens(sums[i]) : String(sums[i]) })}
                        onPress={() => onSelect(i)}
                    />
                ))}
            </View>
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    text: { color: theme.colors.text, fontSize: 14, lineHeight: 20 },
    muted: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 18 },
    title: { color: theme.colors.text, fontSize: 15, fontWeight: '600', lineHeight: 22 },
    tabular: { fontVariant: ['tabular-nums'] },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
    segmented: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        padding: 3,
        borderRadius: uiSegmented.trackRadius,
        backgroundColor: lmcColors(theme).subtle,
    },
    segment: { minHeight: 28, minWidth: 72, borderRadius: uiSegmented.thumbRadius, paddingHorizontal: 11, paddingVertical: 4, alignItems: 'center', justifyContent: 'center' },
    segmentText: { fontSize: 12, lineHeight: 16 },
    pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    pill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        minHeight: 38,
        minWidth: 0,
        paddingHorizontal: 12,
        paddingVertical: 7,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: lmcColors(theme).border,
        backgroundColor: theme.colors.surface,
    },
    pillLabel: { color: theme.colors.text, fontSize: 12, fontWeight: '500' },
    pillValues: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'baseline', gap: 6 },
    pillValue: { color: theme.colors.text, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
    dot: { width: 8, height: 8, borderRadius: 4 },
    slotBox: {
        gap: 8,
        padding: 12,
        borderRadius: 12,
        backgroundColor: lmcColors(theme).subtle,
    },
    slotRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
}));
