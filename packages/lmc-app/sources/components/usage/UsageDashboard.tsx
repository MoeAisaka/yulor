import { DashboardCard, DashboardChevron, useSlidingPill } from '@/components/usage/DashboardCard';
import { IdentityBreakdownCard } from './IdentityBreakdownCard';
import { IdentityFilterPills } from '@/components/lmc/IdentityControls';
import type { IdentityFilter } from '@/utils/lmc/accountIdentity';
import type { IdentityBreakdown } from '@/utils/lmc/identityBreakdown';
import { SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { motionDuration } from '@/sync/personalization';
import { QuotaEfficiencyCard } from './QuotaEfficiencyCard';
import * as React from 'react';
import { Platform, ScrollView, View, type ViewStyle } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import Svg, { Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { lmcColors } from '@/components/lmc/lmcColors';
import { uiSegmented } from '@/components/ui/tokens';
import { lmcElevation, lmcSurfaceBorder } from '@/components/lmc/elevation';
import {
    compactTokens as fmt,
    computeHourlyConcurrency,
    fiveHourUsageRange,
    resolveOverviewAiTraffic,
    summarizeUsage,
    type HourlyConcurrencyBar,
    type UsageBucket,
    type UsagePeriod,
} from '@/sync/usageAnalytics';
import type { UsageAnalyticsState, UsageQueryScope } from '@/sync/useUsageAnalytics';
import type { UsageOverviewMetricsResponse } from '@/sync/apiUsage';
import { formatTraffic } from '@/utils/lmc/aiTraffic';
import { emptyUsage, usageTotal, type AccountQuotaSnapshot, type UsageChannel } from 'lmc-wire';
import { UsageSessionDetails } from './UsageSessionDetails';
import { AiTrafficCard, type AiTrafficMachine } from './AiTrafficCard';
import { UsageCalendar } from './UsageCalendar';
import { ChannelUsageChartCard } from './ChannelUsageChartCard';
import { DeviceStatusPanel } from './DeviceStatusPanel';
import type { MachineDispatchState } from './MachineDispatchSection';
import { useTrafficEgresses } from '@/sync/useTrafficEgresses';
import { DEFAULT_CLUSTER_POOL_ID } from '@/utils/lmc/clusterPools';
import { localizePools } from '@/utils/lmc/computePoolLive';
import type { UsageSessionRole } from '@/sync/usageSessionGroups';
import { getDateLocale, isChineseLanguage, t } from '@/text';
import { ProjectUsageSection, type ProjectUsagePinnedItem } from './ProjectUsageSection';
import type { ProjectUsageSessionLike } from '@/utils/lmc/projectKeyClient';
import { StableTabLabel } from '@/components/ui/StableTabLabel';

export type UsageDashboardTab = 'overview' | 'members' | 'pools' | 'details' | 'resources' | 'devices';

const palette = { input: '#0060F0', output: '#DE7358', cacheWrite: '#9981CF', cacheRead: '#4D9C78' };
const ENGINE_COLORS: Record<string, string> = {
    claude: '#DE7358',
    codex: '#0060F0',
    agy: '#4D9C78',
};
const categoryKeys = ['input', 'output', 'cacheWrite', 'cacheRead'] as const;

function formatMemoryMb(bytes: number | null): string {
    if (bytes === null || !Number.isFinite(bytes) || bytes <= 0) return '—';
    const mb = bytes / (1024 * 1024);
    return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`;
}
const getCategories = () => [
    ['input', t('lmc.usage.catInput')],
    ['output', t('lmc.usage.catOutput')],
    ['cacheWrite', t('lmc.usage.catCacheWrite')],
    ['cacheRead', t('lmc.usage.catCacheRead')],
] as const;

const styles = StyleSheet.create(theme => ({
    page: { width: '100%', maxWidth: 1380, alignSelf: 'center', padding: 18, gap: 14, flexShrink: 0 },
    text: { color: theme.colors.text, fontSize: 14, lineHeight: 20 },
    muted: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 18 },
    title: { color: theme.colors.text, fontSize: 15, fontWeight: '600', lineHeight: 22 },
    number: { color: theme.colors.text, fontSize: 26, lineHeight: 32, fontWeight: '600', letterSpacing: -0.6, fontVariant: ['tabular-nums'] },
    card: {
        borderRadius: 16,
        ...lmcSurfaceBorder(theme),
        ...lmcElevation(theme, 1),
        backgroundColor: theme.colors.surface,
        padding: 16,
        gap: 12,
        minWidth: 0,
        flexShrink: 0,
    },
    kpiCard: {
        borderRadius: 14,
        ...lmcSurfaceBorder(theme),
        ...lmcElevation(theme, 1),
        backgroundColor: theme.colors.surface,
        paddingHorizontal: 14,
        paddingVertical: 12,
        gap: 6,
        minWidth: 0,
        flexShrink: 0,
    },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
    chip: {
        minHeight: 34,
        borderRadius: 10,
        paddingHorizontal: 11,
        paddingVertical: 6,
        justifyContent: 'center',
        backgroundColor: lmcColors(theme).subtle,
    },
    chipActive: { backgroundColor: lmcColors(theme).brand },
    chipText: { fontSize: 12, color: theme.colors.text, fontWeight: '500' },
    chipTextActive: { color: lmcColors(theme).onBrand },
    scopeSwitch: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        padding: 3,
        borderRadius: 11,
        backgroundColor: lmcColors(theme).subtle,
    },
    scopeTab: { minHeight: 28, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 4, justifyContent: 'center' },
    periodTab: { minHeight: 28, borderRadius: uiSegmented.thumbRadius, paddingHorizontal: 11, paddingVertical: 4, justifyContent: 'center' },
    scopeTabActive: { backgroundColor: lmcColors(theme).brand },
    periodTrack: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 2, padding: 3, borderRadius: uiSegmented.trackRadius, backgroundColor: lmcColors(theme).subtle },
    scopeBadge: {
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: lmcColors(theme).border,
        backgroundColor: lmcColors(theme).subtle,
    },
    scopeBadgeTeam: {
        borderColor: lmcColors(theme).brand,
        backgroundColor: theme.dark ? 'rgba(0,96,240,0.22)' : 'rgba(0,96,240,0.08)',
    },
    scopeBadgeText: { fontSize: 11, fontWeight: '600', color: theme.colors.textSecondary },
    scopeBadgeTeamText: { color: lmcColors(theme).brandInk },
    engineFilters: { flexDirection: 'row', gap: 8 },
    engineFiltersNarrow: { flexDirection: 'column' },
    engineFilter: {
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
    engineFilterColumn: { flexGrow: 1, flexBasis: 0 },
    engineFilterText: { flexShrink: 1, minWidth: 0, fontSize: 12.5, fontWeight: '500', color: theme.colors.text },
    engineFilterValue: { marginLeft: 'auto', fontSize: 12.5, fontWeight: '600', color: theme.colors.text, fontVariant: ['tabular-nums'] },
    engineFilterShare: { fontSize: 11, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] },
    subTabBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        padding: 4,
        borderRadius: 13,
        backgroundColor: lmcColors(theme).subtle,
        flexWrap: 'wrap',
    },
    subTab: {
        flexGrow: 1,
        flexBasis: 0,
        minWidth: 74,
        minHeight: 34,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 9,
        alignItems: 'center',
        justifyContent: 'center',
    },
    subTabActive: {
        backgroundColor: theme.colors.surface,
        ...lmcElevation(theme, 1),
    },
    subTabText: { fontSize: 13, fontWeight: '500', color: theme.colors.textSecondary },
    subTabTextActive: { color: theme.colors.text, fontWeight: '600' },
    line: { height: 1, backgroundColor: lmcColors(theme).border, flexShrink: 0 },
}));

function Choice({ label, selected, onPress }: { label: string; selected?: boolean; onPress: () => void }) {
    return (
        <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: !!selected }}
            accessibilityLabel={label}
            onPress={onPress}
            style={({ pressed }) => [styles.chip, selected && styles.chipActive, pressed && { opacity: 0.75 }]}
        >
            <Text style={[styles.chipText, selected && styles.chipTextActive]}>{label}</Text>
        </Pressable>
    );
}

function Caption({ children }: { children: React.ReactNode }) {
    return <Text style={styles.muted}>{children}</Text>;
}

function Legend() {
    return (
        <View style={styles.row}>
            {getCategories().map(([key, label]) => (
                <View key={key} style={[styles.row, { gap: 5 }]}>
                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: palette[key] }} />
                    <Caption>{label}</Caption>
                </View>
            ))}
        </View>
    );
}

/** Web-only CSS transition that follows the personalization motion level; `off` pins it to none. */
function webTransition(duration: number, ...properties: string[]): ViewStyle | null {
    if (Platform.OS !== 'web') return null;
    return { transition: duration > 0
        ? properties.map(property => `${property} ${duration}ms cubic-bezier(.22,1,.36,1)`).join(', ')
        : 'none' } as ViewStyle;
}

/** Compact 30-minute activity sparkline embedded directly inside the Live Rate KPI card. */
function MiniPulseSparkline({ buckets, activeColor, emptyColor }: { buckets: Array<Pick<UsageBucket, 'at' | 'tokens' | 'count'>>; activeColor: string; emptyColor: string }) {
    const max = Math.max(1, ...buckets.map(b => usageTotal(b.tokens)));
    const count = Math.max(1, buckets.length);
    const w = 120, h = 22, gap = 1.2;
    const barW = Math.max(1.5, (w - gap * (count - 1)) / count);
    return (
        <View style={{ height: h, width: '100%' }} accessible={false}>
            <Svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
                {buckets.map((b, i) => {
                    const tot = usageTotal(b.tokens);
                    const bh = tot > 0 ? Math.max(3, Math.round((tot / max) * (h - 2))) : 2;
                    return (
                        <Rect
                            key={b.at}
                            x={i * (barW + gap)}
                            y={h - bh}
                            width={barW}
                            height={bh}
                            rx={1}
                            fill={tot > 0 ? activeColor : emptyColor}
                            fillOpacity={tot > 0 ? 0.85 : 0.45}
                        />
                    );
                })}
            </Svg>
        </View>
    );
}

/** Interactive bar chart of per-hour concurrent active sessions. */
function HourlyConcurrencyChart({
    bars,
    selectedIndex,
    onSelect,
    emptyLabel,
}: {
    bars: HourlyConcurrencyBar[];
    selectedIndex: number | null;
    onSelect: (index: number) => void;
    emptyLabel?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [width, setWidth] = React.useState(760);
    const height = 116, top = 16, bottom = 22;
    const max = Math.max(1, ...bars.map(b => b.sessions));
    if (!bars.some(b => b.sessions > 0)) {
        return (
            <View testID="usage-hourly-concurrency-empty" style={{ minHeight: 72, alignItems: 'center', justifyContent: 'center' }}>
                <Caption>{emptyLabel ?? t('lmc.usage.hourlyConcurrencyEmpty')}</Caption>
            </View>
        );
    }
    const count = Math.max(1, bars.length);
    const slotW = width / count;
    const barW = Math.max(4, Math.min(24, slotW * 0.62));
    const plotH = height - top - bottom;
    const labelStep = Math.max(1, Math.ceil(count / Math.max(4, Math.min(8, Math.floor(width / 64)))));
    const peakVal = Math.max(...bars.map(b => b.sessions));

    return (
        <View onLayout={e => setWidth(Math.max(1, e.nativeEvent.layout.width))} style={{ height, width: '100%', flexShrink: 0 }}>
            <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" accessible={false}>
                {[0, 0.5, 1].map(f => {
                    const yy = top + plotH * (1 - f);
                    const tickVal = Math.round(max * f);
                    return (
                        <React.Fragment key={f}>
                            <Line x1={0} y1={yy} x2={width} y2={yy} stroke={colors.border} strokeDasharray="3 5" />
                            {f > 0 && (
                                <SvgText x={2} y={yy - 4} fill={theme.colors.textSecondary} fontSize={10.5}>
                                    {tickVal}
                                </SvgText>
                            )}
                        </React.Fragment>
                    );
                })}
                {bars.map((bar, i) => {
                    const cx = i * slotW + slotW / 2;
                    const bh = bar.sessions > 0 ? Math.max(4, Math.round((bar.sessions / max) * plotH)) : 2;
                    const y = top + plotH - bh;
                    const isPeak = bar.sessions === peakVal && peakVal > 0;
                    const isSelected = selectedIndex === i;
                    const fill = bar.sessions <= 0
                        ? colors.border
                        : isSelected || isPeak
                            ? palette.cacheRead
                            : palette.input;
                    return (
                        <React.Fragment key={bar.key}>
                            <Rect
                                x={cx - barW / 2}
                                y={y}
                                width={barW}
                                height={bh}
                                rx={Math.min(4, barW / 2)}
                                fill={fill}
                                fillOpacity={bar.sessions <= 0 ? 0.35 : isSelected ? 1 : 0.82}
                            />
                            {(i % labelStep === 0 || i === count - 1) && (
                                <SvgText
                                    x={cx}
                                    y={height - 4}
                                    fill={theme.colors.textSecondary}
                                    fontSize={10.5}
                                    textAnchor={i === 0 ? 'start' : i === count - 1 ? 'end' : 'middle'}
                                >
                                    {`${String(bar.hourOfDay).padStart(2, '0')}:00`}
                                </SvgText>
                            )}
                        </React.Fragment>
                    );
                })}
            </Svg>
            <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom, flexDirection: 'row' }}>
                {bars.map((bar, i) => (
                    <Pressable
                        key={bar.key}
                        style={{ borderRadius: 6, flex: 1 }}
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.usage.hourlyConcurrencyBarCaption', {
                            hour: `${String(bar.hourOfDay).padStart(2, '0')}:00`,
                            sessions: bar.sessions,
                            requests: bar.requests,
                        })}
                        onPress={() => onSelect(i)}
                    />
                ))}
            </View>
        </View>
    );
}

function Trend({ buckets, daily, emptyLabel, onSelect, selected }: {
    buckets: UsageBucket[]; daily?: boolean; emptyLabel?: string;
    onSelect?: (index: number) => void; selected?: number | null;
}) {
    const { theme } = useUnistyles();
    const locale = getDateLocale();
    const [width, setWidth] = React.useState(800);
    const height = 232, bottom = 26, top = 22;
    const max = Math.max(2, ...buckets.map(b => usageTotal(b.tokens)));
    const x = (i: number) => buckets.length === 1 ? width / 2 : i * width / Math.max(1, buckets.length - 1);
    const y = (n: number) => height - bottom - (height - bottom - top) * n / max;
    const sums = buckets.map(() => 0);
    const labelCount = Math.min(buckets.length, Math.max(2, Math.min(6, Math.floor(width / 72))));
    const labelIndexes = new Set(Array.from({ length: labelCount }, (_, i) => Math.round(i * (buckets.length - 1) / Math.max(1, labelCount - 1))));
    if (!buckets.some(b => b.count > 0)) {
        return (
            <View testID="usage-trend-empty" style={{ minHeight: 144, width: '100%', flexShrink: 0, alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                <Ionicons name="bar-chart-outline" size={24} color={theme.colors.textSecondary} />
                <Caption>{emptyLabel ?? t('lmc.usage.emptySelectedRange')}</Caption>
            </View>
        );
    }
    return (
        <View onLayout={e => setWidth(Math.max(1, e.nativeEvent.layout.width))} style={{ height, flexShrink: 0, width: '100%' }} accessibilityLabel={t('lmc.usage.chartTrendA11y')}>
            <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" accessible={false}>
                {[0, 0.5, 1].map(f => (
                    <React.Fragment key={f}>
                        <Line x1={0} y1={y(max * f)} x2={width} y2={y(max * f)} stroke={lmcColors(theme).border} strokeDasharray="3 5" />
                        <SvgText x={2} y={y(max * f) - 6} fill={theme.colors.textSecondary} fontSize={11}>{fmt(max * f)}</SvgText>
                    </React.Fragment>
                ))}
                {categoryKeys.map((key) => {
                    const lower = [...sums]; buckets.forEach((b, i) => { sums[i] += b.tokens[key]; });
                    const upperPath = sums.map((v, i) => `${x(i)},${y(v)}`);
                    const lowerPath = lower.map((v, i) => `${x(i)},${y(v)}`).reverse();
                    const d = buckets.length === 1
                        ? `M 0 ${y(sums[0])} L ${width} ${y(sums[0])} L ${width} ${y(lower[0])} L 0 ${y(lower[0])} Z`
                        : `M ${upperPath.join(' L ')} L ${lowerPath.join(' L ')} Z`;
                    return <Path key={key} d={d} fill={palette[key]} fillOpacity={0.56} stroke={palette[key]} strokeWidth={1.4} />;
                })}
                {buckets.map((b, i) => labelIndexes.has(i) && (
                    <SvgText key={b.at} x={x(i)} y={height - 3} fill={theme.colors.textSecondary} fontSize={11} textAnchor={i === 0 ? 'start' : i === buckets.length - 1 ? 'end' : 'middle'}>
                        {new Date(b.at).toLocaleString(locale, daily ? { month: 'numeric', day: 'numeric' } : { hour: '2-digit', minute: '2-digit', hour12: false })}
                    </SvgText>
                ))}
                {selected != null && buckets[selected] && <Line x1={x(selected)} x2={x(selected)} y1={top} y2={height - bottom} stroke={theme.colors.text} strokeDasharray="4 4" />}
            </Svg>
            {onSelect && (
                <View style={{ position: 'absolute', top: 20, left: 0, right: 0, bottom, flexDirection: 'row' }}>
                    {buckets.map((b, i) => (
                        <Pressable
                            key={b.at}
                            style={{ borderRadius: 6, flex: 1 }}
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.usage.bucketA11y', { time: new Date(b.at).toLocaleString(locale), tokens: usageTotal(b.tokens).toLocaleString() })}
                            onPress={() => onSelect(i)}
                        />
                    ))}
                </View>
            )}
        </View>
    );
}

export type UsageDashboardProps = UsageAnalyticsState & {
    period: UsagePeriod; onPeriod: (period: UsagePeriod) => void; onRefresh: () => void;
    viewScope?: UsageQueryScope; onViewScope?: (scope: UsageQueryScope) => void;
    activeTab?: UsageDashboardTab; onActiveTab?: (tab: UsageDashboardTab) => void;
    overviewMetrics?: UsageOverviewMetricsResponse | null;
    monthOffset?: number; onMonth?: (offset: number) => void; quotaSnapshot?: AccountQuotaSnapshot | null;
    sessionNames: Record<string, string>;
    /** Decrypted session project metadata for client-side opaque HMAC project attribution. */
    projectSessions?: Readonly<Record<string, ProjectUsageSessionLike>>;
    pinnedProjects?: readonly ProjectUsagePinnedItem[];
    projectSecretBase64?: string | null; machineNames: Record<string, string>;
    sessionOwners?: Record<string, string>;
    ownedSessionIds?: ReadonlySet<string>;
    sessionRoles?: Record<string, UsageSessionRole>;
    onSession: (id: string) => void; quota?: React.ReactNode;
    /** Each machine's AI traffic ledger; when omitted, the Traffic & Efficiency tab is hidden. */
    aiTraffic?: AiTrafficMachine[];
    /** Admin-only per-user analytics breakdown section. */
    teamBreakdown?: React.ReactNode;
    /** Live compute-pool dashboard (admin / co-admin of a multi-account team); omitted hides the tab. */
    computePools?: React.ReactNode;
    /** Range and refresh tick for the machine-dispatch section of the Devices tab (admin / co-admin only). */
    dispatchRange?: { start: number; end: number };
    dispatchState?: MachineDispatchState;
    refreshTick?: number;
    /** Everyone, people or digital staff. The switch is there only when the server tells them apart. */
    identityFilter?: IdentityFilter;
    onIdentityFilter?: (next: IdentityFilter) => void;
    identityBreakdown?: IdentityBreakdown | null;
};

export function UsageDashboard(props: UsageDashboardProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const locale = getDateLocale();
    const [width, setWidth] = React.useState(1000);
    const [devicePickerOpen, setDevicePickerOpen] = React.useState(false);
    const [engine, setEngine] = React.useState('');
    const [channel, setChannel] = React.useState<UsageChannel | ''>('');
    const [machineId, setMachine] = React.useState('');
    const [pickedPoolId, setPool] = React.useState('');
    const [poolPickerOpen, setPoolPickerOpen] = React.useState(false);
    const [sessionId, setSession] = React.useState('');
    const [selectedAt, setSelectedAt] = React.useState<number | null>(null);
    const [selectedConcIdx, setSelectedConcIdx] = React.useState<number | null>(null);
    const [showAllModels, setShowAllModels] = React.useState(false);
    const [internalTab, setInternalTab] = React.useState<UsageDashboardTab>('overview');
    const motion = usePersonalizationMotion();
    const pillDuration = motionDuration(motion, uiSegmented.motion.duration);
    const barMotion = webTransition(motionDuration(motion, 420), 'width', 'flex-grow', 'background-color');
    // A label turning white waits for its pill rather than flashing ahead of it.
    const pillTextMotion = webTransition(pillDuration, 'color');
    const filterCardMotion = webTransition(motionDuration(motion, 200), 'background-color', 'border-color', 'opacity');

    const hasMembersTab = Boolean(props.teamBreakdown);
    const hasPoolsTab = Boolean(props.computePools);
    const hasResourcesTab = props.aiTraffic !== undefined;
    const hasDevicesTab = props.aiTraffic !== undefined;
    const rawTab = props.activeTab ?? internalTab;
    const activeTab: UsageDashboardTab = (
        (rawTab === 'members' && !hasMembersTab)
        || (rawTab === 'pools' && !hasPoolsTab)
        || (rawTab === 'resources' && !hasResourcesTab)
        || (rawTab === 'devices' && !hasDevicesTab)
            ? 'overview'
            : rawTab
    );
    const setActiveTab = React.useCallback((next: UsageDashboardTab) => {
        setInternalTab(next);
        props.onActiveTab?.(next);
    }, [props.onActiveTab]);

    const pools = React.useMemo(
        () => (props.viewScope === 'team' && (props.pools?.length ?? 0) > 1 ? localizePools(props.pools, t('orgAccess.pools.defaultPool')) : []),
        [props.viewScope, props.pools],
    );
    // A pool deleted meanwhile, or a scope without pools, simply stops filtering.
    const poolId = pools.some(pool => pool.id === pickedPoolId) ? pickedPoolId : '';
    const inPool = (id: string) => !poolId || (props.machinePools?.[id]?.poolId ?? DEFAULT_CLUSTER_POOL_ID) === poolId;
    const records = React.useMemo(
        () => (poolId ? props.records.filter(r => inPool(r.machineId)) : props.records),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [props.records, props.machinePools, poolId],
    );
    const choosePool = (id: string) => {
        setPool(id);
        setPoolPickerOpen(false);
        if (id && machineId && (props.machinePools?.[machineId]?.poolId ?? DEFAULT_CLUSTER_POOL_ID) !== id) setMachine('');
    };

    const phone = width < 640, wide = width >= 900;
    const stackEngineFilters = width < 480;
    const monthOffset = props.monthOffset ?? 0;
    const window = React.useMemo(() => fiveHourUsageRange(props.quotaSnapshot, engine, props.now), [props.quotaSnapshot, engine, props.now]);
    const scope = { engine, machineId, sessionId, channel, monthOffset, ...(props.period === '5hours' ? { range: window } : {}) };
    const summary = React.useMemo(
        () => summarizeUsage(records, props.period, props.now, scope),
        [records, props.period, props.now, engine, machineId, sessionId, channel, monthOffset, window],
    );
    // Unfiltered engine totals (still respects machineId & sessionId) so engine selector pills always display comparable totals.
    const engineSummary = React.useMemo(
        () => (engine ? summarizeUsage(records, props.period, props.now, { ...scope, engine: '' }) : summary),
        [records, props.period, props.now, engine, machineId, sessionId, channel, monthOffset, window, summary],
    );
    // Unfiltered channel view (still respects every other filter) so the stacked chart can dim rather than drop channels.
    const channelSummary = React.useMemo(
        () => (channel ? summarizeUsage(records, props.period, props.now, { ...scope, channel: '' }) : summary),
        [records, props.period, props.now, engine, machineId, sessionId, channel, monthOffset, window, summary],
    );

    React.useEffect(() => { setSelectedAt(null); setSelectedConcIdx(null); }, [engine, machineId, poolId, sessionId, props.period, monthOffset, props.viewScope]);
    React.useEffect(() => { setSession(''); setPool(''); setPoolPickerOpen(false); setShowAllModels(false); }, [props.viewScope]);

    const hourlyConcurrency = React.useMemo(
        () => computeHourlyConcurrency(summary.records, props.period, props.now, summary.range, props.sessionAccounts),
        [summary.records, props.period, props.now, summary.range, props.sessionAccounts],
    );
    const overviewAiTraffic = React.useMemo(
        () => resolveOverviewAiTraffic(
            !engine && !machineId && !poolId && !sessionId && !channel ? props.overviewMetrics?.traffic : null,
            summary.records,
        ),
        [props.overviewMetrics?.traffic, summary.records, engine, machineId, poolId, sessionId, channel],
    );
    const trafficSourceLabel = overviewAiTraffic.source === 'measured'
        ? t('lmc.usage.aiTrafficSourceMeasured')
        : overviewAiTraffic.source === 'hybrid'
            ? t('lmc.usage.aiTrafficSourceHybrid')
            : overviewAiTraffic.source === 'estimated'
                ? t('lmc.usage.aiTrafficSourceEstimated')
                : null;
    const inspectedConcBar = React.useMemo(() => {
        if (selectedConcIdx !== null && hourlyConcurrency.bars[selectedConcIdx]) {
            return hourlyConcurrency.bars[selectedConcIdx];
        }
        if (hourlyConcurrency.peakSessions <= 0) return null;
        return hourlyConcurrency.bars.find(b => b.sessions === hourlyConcurrency.peakSessions) ?? null;
    }, [selectedConcIdx, hourlyConcurrency]);
    const kpiCardWidth = phone ? '47%' : '31%';
    // The live counters cover the whole team; with a pool chosen the card falls back to its own records.
    const liveMetrics = poolId ? null : props.overviewMetrics;
    const runningNow = liveMetrics?.concurrency.running ?? null;
    const activeSessionsNow = liveMetrics?.concurrency.activeSessions ?? null;
    const totalSessionsAll = liveMetrics?.concurrency.totalSessions ?? null;
    const liveMemoryBytesNow = liveMetrics?.memory?.liveBytes ?? null;

    const viewScopeBadge = props.viewScope
        ? (props.viewScope === 'team' ? t('lmc.usage.viewScopeTeamBadge') : t('lmc.usage.viewScopeMineBadge'))
        : null;
    const machines = React.useMemo(() => [...new Set(records.map(r => r.machineId))], [records]);
    const sessionName = (id: string) => props.sessionNames[id] ?? t('lmc.usage.sessionFallback', { id: id.slice(-8) });
    const total = usageTotal(summary.total);
    const engineTotalSum = Math.max(1, usageTotal(engineSummary.total));
    const ready = props.updatedAt !== null;
    const display = (n: number) => ready ? fmt(n) : '—';
    const selected = summary.buckets.findIndex(b => b.at === selectedAt);
    const selectedBucket = selected < 0 ? null : summary.buckets[selected];
    const detailRecords = selectedBucket ? summary.records.filter(r => {
        const next = summary.buckets[selected + 1]?.at ?? summary.range.end;
        return r.occurredAt >= selectedBucket.at && r.occurredAt < next;
    }) : summary.records;
    const breakdown = selectedBucket ? summarizeUsage(detailRecords, props.period, props.now, scope) : summary;
    const timeLabel = (at: number) => new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
    const dayLabel = selectedBucket ? new Date(selectedBucket.at).toLocaleDateString(locale, { month: 'numeric', day: 'numeric' }) : '';
    const card = (horizontal = false, grow = 1) => [styles.card, horizontal ? { flexGrow: grow, flexBasis: 0 } : { width: '100%' as const }];
    const emptyChartLabel = ready ? undefined : props.loading ? t('lmc.usage.loadingShort') : t('lmc.usage.unavailableShort');
    const bucketLabel = selectedBucket ? `${dayLabel}${props.period === '5hours' || props.period === 'today' ? ` ${timeLabel(selectedBucket.at)}` : ''}` : '';

    const ioTotal = summary.total.input + summary.total.output;
    const inputPct = ioTotal > 0 ? Math.round((summary.total.input / ioTotal) * 100) : 0;
    const outputPct = ioTotal > 0 ? 100 - inputPct : 0;

    const tabs: Array<{ id: UsageDashboardTab; label: string }> = [
        { id: 'overview', label: t('lmc.usage.tabOverview') },
        ...(hasMembersTab ? [{ id: 'members' as const, label: t('lmc.usage.tabMembers') }] : []),
        ...(hasPoolsTab ? [{ id: 'pools' as const, label: t('orgAccess.poolLive.tab') }] : []),
        { id: 'details', label: t('lmc.usage.tabDetails') },
        ...(hasResourcesTab ? [{ id: 'resources' as const, label: t('lmc.usage.tabResources') }] : []),
        ...(hasDevicesTab ? [{ id: 'devices' as const, label: isChineseLanguage() ? '设备状态' : 'Devices' }] : []),
    ];

    const selectedDeviceLabel = machineId
        ? (props.machineNames[machineId] ?? t('lmc.usage.deviceFallback', { id: machineId.slice(-6) }))
        : t('lmc.usage.allDevices');
    const scopePill = useSlidingPill(props.viewScope ?? null, pillDuration, { borderRadius: 8, backgroundColor: colors.brand });
    const periodPill = useSlidingPill(props.period, pillDuration, { borderRadius: uiSegmented.thumbRadius, backgroundColor: colors.brand });
    const tabPill = useSlidingPill(activeTab, pillDuration, { borderRadius: 9, backgroundColor: theme.colors.surface, ...lmcElevation(theme, 1) } as ViewStyle);
    // The pane enters from the side its tab sits on; the first one shown simply appears.
    const tabIndex = tabs.findIndex(tab => tab.id === activeTab);
    const tabHistory = React.useRef<{ id: UsageDashboardTab; index: number; direction: 'left' | 'right' | null }>({ id: activeTab, index: tabIndex, direction: null });
    if (tabHistory.current.id !== activeTab) {
        tabHistory.current = { id: activeTab, index: tabIndex, direction: tabIndex > tabHistory.current.index ? 'right' : 'left' };
    }
    const tabEntrance = Platform.OS === 'web' && motion !== 'off' && tabHistory.current.direction
        ? { dataSet: { 'yulor-tab-panel': 'true', dir: tabHistory.current.direction } }
        : {};
    const quotaPoolNames = React.useMemo(() => {
        if ((props.pools?.length ?? 0) < 2 || !props.machinePools) return undefined;
        const names = new Map(localizePools(props.pools, t('orgAccess.pools.defaultPool')).map(pool => [pool.id, pool.name]));
        return Object.fromEntries(Object.entries(props.machinePools).map(([id, row]) => [id, names.get(row.poolId) ?? row.poolName]));
    }, [props.pools, props.machinePools]);
    const { egressByMachine } = useTrafficEgresses(activeTab === 'resources' && Boolean(props.aiTraffic));

    return (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}>
            <View testID="usage-dashboard" onLayout={e => setWidth(e.nativeEvent.layout.width)} style={[styles.page, phone && { padding: 14, gap: 12 }]}>
                {/* Streamlined top control bar: Scope + Device pill + Period + Refresh */}
                <View style={styles.spread}>
                    <View style={styles.row}>
                        {props.viewScope && props.onViewScope && (
                            <View ref={scopePill.containerRef} style={styles.scopeSwitch} testID="usage-view-scope-switch">
                                {scopePill.pill}
                                {([
                                    ['team', t('lmc.usage.viewScopeTeam')],
                                    ['mine', t('lmc.usage.viewScopeMine')],
                                ] as const).map(([value, label]) => {
                                    const active = props.viewScope === value;
                                    return (
                                        <Pressable
                                            key={value}
                                            ref={scopePill.itemRef(value)}
                                            testID={`usage-scope-${value}`}
                                            interaction="none"
                                            dataSet={{ yulorTab: 'true' }}
                                            accessibilityRole="button"
                                            accessibilityState={{ selected: active }}
                                            accessibilityLabel={label}
                                            onPress={() => props.onViewScope?.(value)}
                                            style={({ pressed }) => [styles.scopeTab, active && !scopePill.measured && styles.scopeTabActive, pressed && { opacity: 0.75 }]}
                                        >
                                            <Text style={[styles.chipText, active && styles.chipTextActive, pillTextMotion]}>{label}</Text>
                                        </Pressable>
                                    );
                                })}
                            </View>
                        )}
                        {pools.length > 1 && (
                            <Pressable
                                testID="usage-pool-filter-toggle"
                                accessibilityRole="button"
                                accessibilityState={{ expanded: poolPickerOpen }}
                                onPress={() => { setPoolPickerOpen(v => !v); setDevicePickerOpen(false); }}
                                style={({ pressed }) => [
                                    styles.chip,
                                    { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%' },
                                    !!poolId && styles.chipActive,
                                    pressed && { opacity: 0.75 },
                                ]}
                            >
                                <Ionicons name="layers-outline" size={14} color={poolId ? colors.onBrand : theme.colors.textSecondary} />
                                <Text style={[styles.chipText, { flexShrink: 1 }, !!poolId && styles.chipTextActive]}>
                                    {t('orgAccess.poolLive.filter', { name: pools.find(pool => pool.id === poolId)?.name ?? t('orgAccess.poolLive.allPools') })}
                                </Text>
                                <DashboardChevron expanded={poolPickerOpen} size={13} color={poolId ? colors.onBrand : theme.colors.textSecondary} />
                            </Pressable>
                        )}
                        {(machines.length > 1 || !!machineId) && (
                            <Pressable
                                testID="usage-device-filter-toggle"
                                accessibilityRole="button"
                                accessibilityState={{ expanded: devicePickerOpen }}
                                onPress={() => { setDevicePickerOpen(v => !v); setPoolPickerOpen(false); }}
                                style={({ pressed }) => [
                                    styles.chip,
                                    { flexDirection: 'row', alignItems: 'center', gap: 5 },
                                    !!machineId && styles.chipActive,
                                    pressed && { opacity: 0.75 },
                                ]}
                            >
                                <Ionicons name="desktop-outline" size={14} color={machineId ? '#FFFFFF' : theme.colors.textSecondary} />
                                <Text style={[styles.chipText, !!machineId && styles.chipTextActive]}>
                                    {t('lmc.usage.deviceFilterLabel', { name: selectedDeviceLabel })}
                                </Text>
                                <DashboardChevron expanded={devicePickerOpen} size={13} color={machineId ? '#FFFFFF' : theme.colors.textSecondary} />
                            </Pressable>
                        )}
                    </View>
                    <View style={styles.row}>
                        <View ref={periodPill.containerRef} style={styles.periodTrack} testID="usage-period-selector">
                            {periodPill.pill}
                            {([
                                ['5hours', t('lmc.usage.period5h')],
                                ['today', t('lmc.usage.periodToday')],
                                ['7days', t('lmc.usage.period7d')],
                                ['30days', t('lmc.usage.period30d')],
                                ['month', t('lmc.usage.periodMonth')],
                            ] as const).map(([value, label]) => {
                                const active = props.period === value;
                                return (
                                    <Pressable
                                        key={value}
                                        ref={periodPill.itemRef(value)}
                                        testID={`usage-period-${value}`}
                                        interaction="none"
                                        dataSet={{ yulorTab: 'true' }}
                                        accessibilityRole="button"
                                        accessibilityState={{ selected: active }}
                                        accessibilityLabel={label}
                                        onPress={() => props.onPeriod(value)}
                                        style={({ pressed }) => [styles.periodTab, active && !periodPill.measured && styles.scopeTabActive, pressed && { opacity: 0.75 }]}
                                    >
                                        <Text style={[styles.chipText, active && styles.chipTextActive, pillTextMotion]}>{label}</Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.usage.refreshA11y')}
                            onPress={props.onRefresh}
                            style={({ pressed }) => [styles.chip, { paddingHorizontal: 9 }, pressed && { opacity: 0.75 }]}
                        >
                            <BusySlot busy={props.loading} color={theme.colors.text}><Ionicons name="refresh-outline" size={16} color={theme.colors.text} /></BusySlot>
                        </Pressable>
                    </View>
                </View>

                {pools.length > 1 && (
                    <SmoothCollapsible expanded={poolPickerOpen} unmountWhenCollapsed contentStyle={styles.row} testID="usage-pool-filter-list">
                        {[{ id: '', name: t('orgAccess.poolLive.allPools') }, ...pools].map(pool => (
                            <Choice key={pool.id || 'all'} label={pool.name} selected={poolId === pool.id} onPress={() => choosePool(pool.id)} />
                        ))}
                    </SmoothCollapsible>
                )}

                {(machines.length > 1 || !!machineId) && (
                    <SmoothCollapsible expanded={devicePickerOpen} unmountWhenCollapsed contentStyle={styles.row} testID="usage-device-filter-list">
                        <Choice
                            label={t('lmc.usage.allDevices')}
                            selected={!machineId}
                            onPress={() => { setMachine(''); setDevicePickerOpen(false); }}
                        />
                        {machines.map(id => (
                            <Choice
                                key={id}
                                label={props.machineNames[id] ?? t('lmc.usage.deviceFallback', { id: id.slice(-6) })}
                                selected={machineId === id}
                                onPress={() => { setMachine(id); setDevicePickerOpen(false); }}
                            />
                        ))}
                    </SmoothCollapsible>
                )}

                {props.onIdentityFilter && <IdentityFilterPills testID="usage-identity-filter" value={props.identityFilter ?? 'all'} onChange={props.onIdentityFilter} />}
                {props.identityBreakdown && (activeTab === 'overview' || activeTab === 'members') && <IdentityBreakdownCard breakdown={props.identityBreakdown} />}

                {sessionId && (
                    <View style={styles.row}>
                        <Caption>{t('lmc.usage.filteredSession', { name: sessionName(sessionId) })}</Caption>
                        <Choice label={t('lmc.usage.clearSessionFilter')} onPress={() => setSession('')} />
                    </View>
                )}

                {props.period === '5hours' && (
                    <View testID="usage-window" style={styles.spread}>
                        <Text style={styles.text}>
                            {window.official
                                ? t('lmc.usage.official5hWindow', { engine: engine === 'claude' ? 'Claude' : 'Codex' })
                                : t('lmc.usage.rolling5hWindow')}
                        </Text>
                        <Caption>
                            {timeLabel(summary.range.start)} – {timeLabel(summary.range.end - 1)}
                            {window.official ? t('lmc.usage.windowUpToNow') : engine ? t('lmc.usage.windowNoOfficial') : t('lmc.usage.windowSelectSingleEngine')}
                        </Caption>
                    </View>
                )}

                {props.error && (
                    <DashboardCard accessibilityRole="alert" {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={[styles.card, { borderColor: colors.attention }]}>
                        <Text style={styles.text}>{props.error}{ready ? t('lmc.usage.errorKeepingPrevious') : ''}</Text>
                        <Choice label={t('lmc.usage.reload')} onPress={props.onRefresh} />
                    </DashboardCard>
                )}
                {!ready && props.loading && <Caption>{t('lmc.usage.loadingRecords')}</Caption>}
                {ready && !summary.count && (
                    <DashboardCard {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={styles.card}>
                        <Text style={styles.title}>{t('lmc.usage.emptyRangeTitle')}</Text>
                        <Caption>{t('lmc.usage.emptyRangeBody')}</Caption>
                    </DashboardCard>
                )}

                {/* 1. Account Quota Cards (no duplicate outer title; AccountQuotaCards already renders its own header) */}
                {props.quota && (
                    <View testID="usage-quota-card" style={{ gap: 4 }}>
                        {props.quota}
                        <Caption>{t('lmc.usage.accountQuotaCaption')}</Caption>
                    </View>
                )}

                {/* 2. Symmetrical 6-Card Consolidated KPI Grid (2x3 mobile / 3x2 desktop) */}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                    <DashboardCard testID="usage-total-card" style={[styles.kpiCard, { width: kpiCardWidth, flexGrow: 1 }]}>
                        <View style={styles.spread}>
                            <Caption>{t('lmc.usage.totalTokens')}</Caption>
                            {viewScopeBadge && <Caption>{viewScopeBadge}</Caption>}
                        </View>
                        <Text testID="usage-total" style={styles.number}>{display(total)}</Text>
                        <Caption>
                            {t('lmc.usage.sessionsCount', { count: summary.sessions.length })} · {t('lmc.usage.recordsShortCount', { count: summary.count.toLocaleString() })}
                        </Caption>
                    </DashboardCard>

                    <DashboardCard testID="usage-concurrency-card" style={[styles.kpiCard, { width: kpiCardWidth, flexGrow: 1 }]}>
                        <View style={styles.spread}>
                            <Caption>{t('lmc.usage.concurrencyCardTitle')}</Caption>
                            {!poolId && <View testID="usage-running-pill" style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 6,
                                paddingVertical: 1.5,
                                borderRadius: 999,
                                backgroundColor: runningNow && runningNow > 0
                                    ? (theme.dark ? 'rgba(77,156,120,0.22)' : 'rgba(77,156,120,0.12)')
                                    : colors.subtle,
                            }}>
                                <View style={{
                                    width: 6,
                                    height: 6,
                                    borderRadius: 3,
                                    backgroundColor: runningNow && runningNow > 0 ? palette.cacheRead : theme.colors.textSecondary,
                                }} />
                                <Text style={{
                                    fontSize: 10.5,
                                    fontWeight: '600',
                                    color: runningNow && runningNow > 0 ? palette.cacheRead : theme.colors.textSecondary,
                                    fontVariant: ['tabular-nums'],
                                }}>
                                    {t('lmc.usage.concurrencyRunningPill', { count: runningNow ?? 0 })}
                                </Text>
                            </View>}
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
                                <Text testID="usage-active-sessions" style={styles.number}>
                                    {activeSessionsNow !== null ? activeSessionsNow.toLocaleString() : ready ? summary.sessions.length.toLocaleString() : '—'}
                                </Text>
                                {totalSessionsAll !== null && (
                                    <Text style={[styles.muted, { fontSize: 13.5, fontWeight: '500', fontVariant: ['tabular-nums'] }]}>
                                        / {totalSessionsAll.toLocaleString()}
                                    </Text>
                                )}
                            </View>
                            {liveMemoryBytesNow !== null && (
                                <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
                                    <Text style={styles.muted}>{t('lmc.usage.teamColMemory')}</Text>
                                    <Text
                                        testID="usage-live-memory"
                                        style={{
                                            color: theme.colors.text,
                                            fontSize: 15,
                                            lineHeight: 20,
                                            fontWeight: '600',
                                            fontVariant: ['tabular-nums'],
                                        }}
                                    >
                                        {formatMemoryMb(liveMemoryBytesNow)}
                                    </Text>
                                </View>
                            )}
                        </View>
                        <Caption>
                            {activeSessionsNow !== null && totalSessionsAll !== null
                                ? `${t('lmc.usage.concurrencySessionsCaption', { active: activeSessionsNow, total: totalSessionsAll })} · ${t('lmc.usage.concurrencyHourlySummary', { peak: hourlyConcurrency.peakSessions, avg: hourlyConcurrency.avgSessions })}`
                                : t('lmc.usage.concurrencyHourlySummary', { peak: hourlyConcurrency.peakSessions, avg: hourlyConcurrency.avgSessions })}
                        </Caption>
                    </DashboardCard>

                    <DashboardCard testID="usage-ai-traffic-kpi-card" style={[styles.kpiCard, { width: kpiCardWidth, flexGrow: 1 }]}>
                        <View style={styles.spread}>
                            <Caption>{t('lmc.usage.aiTrafficCardTitle')}</Caption>
                            {trafficSourceLabel && <Caption>{trafficSourceLabel}</Caption>}
                        </View>
                        <Text testID="usage-ai-traffic-total" style={styles.number}>
                            {!ready && !props.overviewMetrics
                                ? '—'
                                : overviewAiTraffic.source === 'estimated'
                                    ? `~${formatTraffic(overviewAiTraffic.totalBytes)}`
                                    : formatTraffic(overviewAiTraffic.totalBytes)}
                        </Text>
                        <Caption>
                            {!ready && !props.overviewMetrics
                                ? '—'
                                : `↑ ${formatTraffic(overviewAiTraffic.upBytes)} · ↓ ${formatTraffic(overviewAiTraffic.downBytes)}`}
                        </Caption>
                    </DashboardCard>

                    {!(props.period === 'month' && monthOffset < 0) ? (
                        <DashboardCard testID="usage-live-card" style={[styles.kpiCard, { width: kpiCardWidth, flexGrow: 1 }]}>
                            <View style={styles.spread}>
                                <Caption>{t('lmc.usage.ratePerMinTitle')}</Caption>
                                <Caption>{t('lmc.usage.last10m')}</Caption>
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
                                <Text testID="usage-rate" style={styles.number}>{display(summary.perMinute)}</Text>
                                <Caption>{t('lmc.usage.tokensPerMinute')}</Caption>
                            </View>
                            <MiniPulseSparkline buckets={summary.pulse} activeColor={palette.input} emptyColor={colors.border} />
                        </DashboardCard>
                    ) : (
                        <DashboardCard testID="usage-live-card" style={[styles.kpiCard, { width: kpiCardWidth, flexGrow: 1 }]}>
                            <Caption>{t('lmc.usage.hourlyConcurrencyTitle')}</Caption>
                            <Text style={styles.number}>{ready ? `${hourlyConcurrency.peakSessions}/h` : '—'}</Text>
                            <Caption>{t('lmc.usage.concurrencyHourlySummary', { peak: hourlyConcurrency.peakSessions, avg: hourlyConcurrency.avgSessions })}</Caption>
                        </DashboardCard>
                    )}

                    <DashboardCard style={[styles.kpiCard, { width: kpiCardWidth, flexGrow: 1 }]}>
                        <Caption>{t('lmc.usage.cacheHitRate')}</Caption>
                        <Text style={styles.number}>
                            {summary.cacheRate === null || !ready ? '—' : `${(summary.cacheRate * 100).toFixed(1)}%`}
                        </Text>
                        <View style={{ height: 4, borderRadius: 3, backgroundColor: colors.border }}>
                            <View style={{ height: 4, borderRadius: 3, backgroundColor: palette.cacheRead, width: `${ready ? (summary.cacheRate ?? 0) * 100 : 0}%`, ...barMotion }} />
                        </View>
                        <Caption>
                            {t('lmc.usage.cacheReadWriteCompact', { read: display(summary.total.cacheRead), write: display(summary.total.cacheWrite) })}
                        </Caption>
                    </DashboardCard>

                    <DashboardCard style={[styles.kpiCard, { width: kpiCardWidth, flexGrow: 1 }]}>
                        <Caption>{t('lmc.usage.inputOutput')}</Caption>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', gap: 4 }}>
                            {[display(summary.total.input), '/', display(summary.total.output)].map((value, index) => (
                                <Text key={index} numberOfLines={1} style={[styles.number, { fontSize: phone ? 16 : 19, lineHeight: 26 }]}>{value}</Text>
                            ))}
                        </View>
                        <View style={{ height: 4, flexDirection: 'row', overflow: 'hidden', borderRadius: 3, backgroundColor: colors.border }}>
                            <View style={{ flex: summary.total.input || 0.001, backgroundColor: palette.input, ...barMotion }} />
                            <View style={{ flex: summary.total.output || 0.001, backgroundColor: palette.output, ...barMotion }} />
                        </View>
                        <Caption>
                            {ready && ioTotal > 0 ? `${t('lmc.usage.catInput')} ${inputPct}% · ${t('lmc.usage.catOutput')} ${outputPct}%` : '—'}
                        </Caption>
                    </DashboardCard>
                </View>

                {/* 3. Unified Engine Quick-Filter Strip (single source of truth for engine filtering + totals) */}
                <View style={[styles.engineFilters, stackEngineFilters && styles.engineFiltersNarrow]}>
                    {([['claude', 'Claude'], ['codex', 'Codex'], ['agy', 'Antigravity']] as const).map(([id, label]) => {
                        const stats = engineSummary.engines.find(e => e.id === id);
                        const tok = usageTotal(stats?.tokens ?? emptyUsage());
                        const share = ready && usageTotal(engineSummary.total) > 0 ? Math.round((tok / engineTotalSum) * 100) : null;
                        const accent = ENGINE_COLORS[id] ?? colors.brand;
                        const active = engine === id;
                        return (
                            <Pressable
                                key={id}
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                accessibilityLabel={t('lmc.usage.filterEngineA11y', { engine: label })}
                                onPress={() => setEngine(active ? '' : id)}
                                style={({ pressed }) => [
                                    styles.engineFilter,
                                    !stackEngineFilters && styles.engineFilterColumn,
                                    filterCardMotion,
                                    active && {
                                        borderColor: accent,
                                        backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : '#F8FAFF',
                                    },
                                    pressed && { opacity: 0.78 },
                                ]}
                            >
                                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: accent }} />
                                <ProviderIcon kind={id} size={15} />
                                <Text numberOfLines={1} style={styles.engineFilterText}>{label}</Text>
                                <Text numberOfLines={1} style={styles.engineFilterValue}>{display(tok)}</Text>
                                {share !== null && tok > 0 && <Text style={styles.engineFilterShare}>{share}%</Text>}
                            </Pressable>
                        );
                    })}
                </View>

                {/* 4. Focused Sub-Tabs replacing 6 stacked accordions */}
                <View ref={tabPill.containerRef} style={styles.subTabBar} testID="usage-subtabs" accessibilityRole="tablist">
                    {tabPill.pill}
                    {tabs.map(tab => {
                        const active = activeTab === tab.id;
                        return (
                            <Pressable
                                key={tab.id}
                                ref={tabPill.itemRef(tab.id)}
                                testID={`usage-tab-${tab.id}`}
                                interaction="none"
                                dataSet={{ yulorTab: 'true' }}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active }}
                                accessibilityLabel={tab.label}
                                onPress={() => setActiveTab(tab.id)}
                                style={({ pressed }) => [styles.subTab, active && !tabPill.measured && styles.subTabActive, pressed && { opacity: 0.8 }]}
                            >
                                <StableTabLabel
                                    label={tab.label}
                                    active={active}
                                    inactiveWeight="medium"
                                    activeWeight="semiBold"
                                    color={active ? theme.colors.text : theme.colors.textSecondary}
                                    style={{ fontSize: 13 }}
                                />
                            </Pressable>
                        );
                    })}
                </View>

                <View key={activeTab} testID="usage-tab-panel" {...tabEntrance}>
                    {/* Tab 1: Overview (Calendar + Trend + Model Breakdown) */}
                    {activeTab === 'overview' && (
                        <View style={{ gap: 14 }}>
                            {props.period === 'month' && (
                                <DashboardCard {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={styles.card}>
                                    <UsageCalendar
                                        buckets={summary.buckets}
                                        now={props.now}
                                        monthOffset={monthOffset}
                                        onMonth={offset => props.onMonth?.(offset)}
                                        selectedAt={selectedBucket?.at ?? null}
                                        onSelect={setSelectedAt}
                                        collectedSince={props.collectedSince}
                                        ready={ready}
                                    />
                                </DashboardCard>
                            )}
                            {selectedBucket && (
                                <View style={styles.spread} testID="usage-detail-scope">
                                    <Text style={styles.title}>
                                        {t('lmc.usage.selectedBucketTitle', { label: bucketLabel, tokens: fmt(usageTotal(breakdown.total)), count: breakdown.count })}
                                    </Text>
                                    <Choice
                                        label={props.period === 'month' ? t('lmc.usage.backToFullMonth') : t('lmc.usage.clearTimeFilter')}
                                        onPress={() => setSelectedAt(null)}
                                    />
                                </View>
                            )}
                            <View style={{ flexDirection: wide ? 'row' : 'column', gap: 14, alignItems: 'stretch' }}>
                                <DashboardCard testID="usage-trend-card" {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={card(wide, 2.2)}>
                                    <View style={styles.spread}>
                                        <Text style={styles.title}>{t('lmc.usage.usageTrend')}</Text>
                                        <Caption>
                                            {props.period === '5hours'
                                                ? t('lmc.usage.granularity15m')
                                                : props.period === 'today'
                                                    ? t('lmc.usage.granularityHourly')
                                                    : t('lmc.usage.granularityDaily')}
                                        </Caption>
                                    </View>
                                    <Legend />
                                    <Trend
                                        buckets={summary.buckets}
                                        daily={props.period !== 'today' && props.period !== '5hours'}
                                        selected={selected < 0 ? null : selected}
                                        onSelect={i => setSelectedAt(selected === i ? null : summary.buckets[i].at)}
                                        emptyLabel={emptyChartLabel}
                                    />
                                    {!!summary.count && (
                                        <Caption>
                                            {selectedBucket
                                                ? t('lmc.usage.selectedBucketCaption', {
                                                    time: new Date(selectedBucket.at).toLocaleString(locale),
                                                    tokens: fmt(usageTotal(selectedBucket.tokens)),
                                                    count: selectedBucket.count,
                                                })
                                                : t('lmc.usage.clickBarHint')}
                                        </Caption>
                                    )}
                                </DashboardCard>

                                <DashboardCard testID="usage-model-card" {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={card(wide, 1.1)}>
                                    <View style={styles.spread}>
                                        <Text style={styles.title}>
                                            {selectedBucket ? `${dayLabel} · ` : ''}{t('lmc.usage.modelDistribution')}
                                        </Text>
                                        {viewScopeBadge && (
                                            <View testID="usage-model-scope-badge" style={[styles.scopeBadge, props.viewScope === 'team' && styles.scopeBadgeTeam]}>
                                                <Text style={[styles.scopeBadgeText, props.viewScope === 'team' && styles.scopeBadgeTeamText]}>
                                                    {viewScopeBadge}
                                                </Text>
                                            </View>
                                        )}
                                    </View>
                                    {breakdown.models.length ? (
                                        <View style={{ gap: 10 }}>
                                            {(showAllModels ? breakdown.models : breakdown.models.slice(0, 5)).map(m => {
                                                const mTok = usageTotal(m.tokens);
                                                const pct = mTok / Math.max(1, usageTotal(breakdown.total)) * 100;
                                                const barColor = ENGINE_COLORS[m.engines[0]] ?? palette.input;
                                                return (
                                                    <View key={m.id} style={{ gap: 5 }}>
                                                        <View style={styles.spread}>
                                                            <Text numberOfLines={1} style={[styles.muted, { flex: 1, color: theme.colors.text }]}>{m.id}</Text>
                                                            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                                                                <Text style={[styles.text, { fontWeight: '600', fontVariant: ['tabular-nums'] }]}>{fmt(mTok)}</Text>
                                                                <Text style={[styles.muted, { fontVariant: ['tabular-nums'], minWidth: 32, textAlign: 'right' }]}>
                                                                    {pct >= 1 ? `${Math.round(pct)}%` : '<1%'}
                                                                </Text>
                                                            </View>
                                                        </View>
                                                        <View style={{ height: 5, backgroundColor: colors.border, borderRadius: 3, overflow: 'hidden' }}>
                                                            <View style={{ height: 5, width: `${Math.min(100, pct)}%`, backgroundColor: barColor, borderRadius: 3, ...barMotion }} />
                                                        </View>
                                                    </View>
                                                );
                                            })}
                                        </View>
                                    ) : (
                                        <Caption>{t('lmc.usage.noModelRecords')}</Caption>
                                    )}
                                    {breakdown.models.length > 5 && (
                                        <Pressable accessibilityRole="button" onPress={() => setShowAllModels(v => !v)} style={{ borderRadius: 6, alignSelf: 'flex-start', paddingVertical: 2 }}>
                                            <Text style={[styles.muted, { color: colors.brandInk, fontWeight: '500' }]}>
                                                {showAllModels ? t('lmc.usage.collapseModels') : t('lmc.usage.showAllModels', { count: breakdown.models.length })}
                                            </Text>
                                        </Pressable>
                                    )}
                                    <View style={styles.line} />
                                    <Caption>{t('lmc.usage.noCostEstimateNote')}</Caption>
                                </DashboardCard>
                            </View>

                            <ChannelUsageChartCard
                                buckets={channelSummary.buckets}
                                totals={channelSummary.channels}
                                period={props.period}
                                channel={channel}
                                onChannel={setChannel}
                                selectedAt={selectedBucket?.at ?? null}
                                onSelectAt={setSelectedAt}
                                ready={ready}
                                emptyLabel={emptyChartLabel}
                                style={styles.card}
                            />
                            <ProjectUsageSection
                                records={summary.records}
                                sessions={props.projectSessions}
                                pinnedProjects={props.pinnedProjects}
                                secretBase64={props.projectSecretBase64}
                                style={styles.card}
                            />

                            {/* Hourly Concurrency Distribution Card */}
                            <DashboardCard testID="usage-hourly-concurrency-card" {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={styles.card}>
                                <View style={styles.spread}>
                                    <View style={styles.row}>
                                        <Text style={styles.title}>{t('lmc.usage.hourlyConcurrencyTitle')}</Text>
                                        <Caption>
                                            {props.period === 'today' || props.period === '5hours'
                                                ? t('lmc.usage.hourlyConcurrencySubSingle')
                                                : t('lmc.usage.hourlyConcurrencySubMulti')}
                                        </Caption>
                                    </View>
                                    <Caption>
                                        {t('lmc.usage.concurrencyHourlySummary', {
                                            peak: hourlyConcurrency.peakSessions,
                                            avg: hourlyConcurrency.avgSessions,
                                        })}
                                    </Caption>
                                </View>
                                <HourlyConcurrencyChart
                                    bars={hourlyConcurrency.bars}
                                    selectedIndex={selectedConcIdx}
                                    onSelect={idx => setSelectedConcIdx(prev => (prev === idx ? null : idx))}
                                    emptyLabel={emptyChartLabel}
                                />
                                {inspectedConcBar && (
                                    <Caption>
                                        {t('lmc.usage.hourlyConcurrencyBarCaption', {
                                            hour: `${String(inspectedConcBar.hourOfDay).padStart(2, '0')}:00`,
                                            sessions: inspectedConcBar.sessions,
                                            requests: inspectedConcBar.requests,
                                        })}
                                    </Caption>
                                )}
                            </DashboardCard>
                        </View>
                    )}

                    {/* Tab 2: Members (Admin-only, flat card — no double-border accordion) */}
                    {activeTab === 'members' && props.teamBreakdown && (
                        <View testID="usage-team-breakdown-section">
                            {props.teamBreakdown}
                        </View>
                    )}

                    {activeTab === 'pools' && hasPoolsTab && (
                        <View testID="usage-pools-tab">{props.computePools}</View>
                    )}

                    {/* Tab 3: Unified Details (By Session | By Hub | Call Log) */}
                    {activeTab === 'details' && (
                        <DashboardCard testID="usage-session-card" {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={styles.card}>
                            <UsageSessionDetails
                                sessions={breakdown.sessions}
                                records={detailRecords}
                                roles={props.sessionRoles}
                                names={props.sessionNames}
                                sessionOwners={props.sessionOwners}
                                ownedSessionIds={props.ownedSessionIds}
                                total={usageTotal(breakdown.total)}
                                ready={ready}
                                scopeKey={`${props.viewScope ?? 'mine'}:${props.period}:${monthOffset}:${engine}:${poolId}:${machineId}:${sessionId}:${channel}:${selectedAt}`}
                                onSession={props.onSession}
                                onFilterSession={id => {
                                    setSession(id);
                                    setActiveTab('overview');
                                }}
                            />
                        </DashboardCard>
                    )}

                    {/* Tab 4: Traffic & Efficiency (Admin / Single-account) */}
                    {activeTab === 'resources' && hasResourcesTab && (
                        <View style={{ gap: 14 }}>
                            {props.aiTraffic && props.period !== '5hours' && props.period !== 'month' && (
                                <DashboardCard testID="usage-traffic-card" {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})} style={styles.card}>
                                    <AiTrafficCard
                                        machines={poolId ? props.aiTraffic.filter(machine => inPool(machine.id)) : props.aiTraffic}
                                        period={props.period}
                                        now={props.now}
                                        machineId={machineId}
                                        phone={phone}
                                        egressByMachine={egressByMachine}
                                    />
                                </DashboardCard>
                            )}
                            <View testID="usage-efficiency-section">
                                <QuotaEfficiencyCard records={props.records} range={summary.range} machineNames={props.machineNames} quotaSnapshot={props.quotaSnapshot} poolNames={quotaPoolNames} />
                            </View>
                        </View>
                    )}

                    {/* Tab 5: Device Health & Telemetry (CPU, Memory, Storage, Temperature) */}
                    {activeTab === 'devices' && hasDevicesTab && (
                        <DeviceStatusPanel enabled={activeTab === 'devices'} width={width} dispatchRange={props.dispatchRange} dispatchState={props.dispatchState} refreshTick={props.refreshTick} pools={props.pools} machinePools={props.machinePools} />
                    )}
                </View>

                {/* Compact single-line footer metadata */}
                <View style={{ gap: 4, paddingBottom: 12 }}>
                    <Caption>
                        {props.collectedSince
                            ? t('lmc.usage.collectedSinceNote', { since: new Date(props.collectedSince).toLocaleString(locale) })
                            : t('lmc.usage.waitingFirstRecordNote')}
                        {' · '}
                        {props.updatedAt
                            ? t('lmc.usage.lastSyncedNote', { time: new Date(props.updatedAt).toLocaleTimeString(locale) })
                            : t('lmc.usage.notSyncedYet')}
                    </Caption>
                    <Caption>{t('lmc.usage.methodologyNote')}</Caption>
                </View>
            </View>
        </ScrollView>
    );
}
