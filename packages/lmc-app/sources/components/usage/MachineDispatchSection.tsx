import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { ProviderIcon } from '@/components/ProviderIcon';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { fetchMachineDispatchMetrics, type MachineDispatchMachine, type MachineDispatchResponse, type MachineDispatchSession } from '@/sync/apiUsage';
import { compactTokens } from '@/sync/usageAnalytics';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import { groupByPool, localizePools } from '@/utils/lmc/computePoolLive';
import { isChineseLanguage, t } from '@/text';
import { PoolChip, PoolFilterBar } from './PoolBits';

const MAX_DISPATCH_CACHE_ENTRIES = 8;

export interface MachineDispatchState {
    data: MachineDispatchResponse | null;
    refreshing: boolean;
    /** The server refused or does not know the endpoint (older server, not an admin): render nothing. */
    unavailable: boolean;
}

/**
 * Component-owned bounded LRU cache (max 8 entries) reset whenever `accountScope`
 * changes, preventing cross-account/cross-center data bleed and unbounded growth.
 */
export function useMachineDispatch(
    range: { start: number; end: number } | undefined,
    refreshTick: number,
    enabled: boolean,
    accountScope = '',
): MachineDispatchState {
    const cache = React.useRef(new Map<string, MachineDispatchResponse>());
    const lastDispatch = React.useRef<MachineDispatchResponse | null>(null);
    const lastScope = React.useRef(accountScope);
    if (lastScope.current !== accountScope) {
        lastScope.current = accountScope;
        cache.current.clear();
        lastDispatch.current = null;
    }

    const key = range ? `${range.start}:${range.end}` : '';
    const [, bump] = React.useState(0);
    const [fetching, setFetching] = React.useState(false);
    const [unavailable, setUnavailable] = React.useState(false);
    React.useEffect(() => {
        setUnavailable(false);
    }, [accountScope]);
    React.useEffect(() => {
        if (!enabled || !range) return;
        let alive = true;
        setFetching(true);
        void fetchMachineDispatchMetrics(range.start, range.end)
            .then((res) => {
                if (!alive) return;
                if (cache.current.has(key)) cache.current.delete(key);
                cache.current.set(key, res);
                while (cache.current.size > MAX_DISPATCH_CACHE_ENTRIES) {
                    const oldest = cache.current.keys().next().value;
                    if (oldest !== undefined) cache.current.delete(oldest);
                    else break;
                }
                lastDispatch.current = res;
                setUnavailable(false);
                bump((v) => v + 1);
            })
            .catch((e: unknown) => {
                if (!alive) return;
                const status = (e as { status?: number } | null)?.status;
                if (status === 403 || status === 404) setUnavailable(true);
                // Other failures keep the previous snapshot on screen.
            })
            .finally(() => { if (alive) setFetching(false); });
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled, key, refreshTick, accountScope]);
    const data = cache.current.get(key) ?? lastDispatch.current;
    return { data, refreshing: fetching && data !== null, unavailable };
}

function heatLevel(value: number, max: number): 0 | 1 | 2 | 3 | 4 {
    if (value <= 0 || max <= 0) return 0;
    return Math.min(4, Math.max(1, Math.ceil((value / max) * 4))) as 1 | 2 | 3 | 4;
}

/** Slate-neutral to cool teal-blue, readable in both themes. */
export function heatColor(level: number, dark: boolean): string {
    const light = ['#EEF0F3', '#CFE8EE', '#8FCBDB', '#4FA6C4', '#1F7CA3'];
    const night = ['rgba(255,255,255,0.06)', '#17434F', '#1E6A7F', '#2B8EA6', '#49B4CC'];
    return (dark ? night : light)[Math.max(0, Math.min(4, level))]!;
}

function formatDuration(ms: number, zh: boolean): string {
    const minutes = Math.max(0, Math.floor(ms / 60000));
    if (minutes < 1) return zh ? '<1 分钟' : '<1m';
    if (minutes < 60) return zh ? `${minutes} 分钟` : `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return zh ? `${hours} 小时 ${minutes % 60} 分` : `${hours}h ${minutes % 60}m`;
    return zh ? `${Math.floor(hours / 24)} 天 ${hours % 24} 小时` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function formatRss(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '—';
    const mb = bytes / (1024 * 1024);
    return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

function limitLabel(machine: MachineDispatchMachine, zh: boolean): string {
    const { activeTotal, maxMachineTotal } = machine.concurrency;
    return maxMachineTotal > 0 ? `${activeTotal}/${maxMachineTotal}` : `${activeTotal} · ${zh ? '不限' : 'no cap'}`;
}

const ROW_H = 22;
const CELL = 20;
const CELL_GAP = 3;
const LABEL_W = 138;

export function MachineDispatchSection({
    range,
    refreshTick,
    enabled,
    accountScope = '',
    dispatchState,
    poolId: controlledPoolId,
    now = Date.now(),
}: {
    range?: { start: number; end: number };
    refreshTick: number;
    enabled: boolean;
    accountScope?: string;
    /** Optional hoisted state owned by UsageAnalyticsPanel so switching tabs never drops cached data. */
    dispatchState?: MachineDispatchState;
    /** Pool chosen by a parent's filter bar ('' = all); omit it and the section shows its own bar. */
    poolId?: string;
    now?: number;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage();
    const internal = useMachineDispatch(range, refreshTick, enabled && !dispatchState, accountScope);
    const { data, refreshing, unavailable } = dispatchState ?? internal;
    const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
    const [pickedPoolId, setPickedPoolId] = React.useState('');
    if (!range || unavailable || !data || data.machines.length === 0) return null;

    // Older servers send no pools: one unnamed group, drawn exactly as before.
    const pools = data.pools && data.pools.length > 1 ? localizePools(data.pools, t('orgAccess.pools.defaultPool')) : [];
    const requestedPoolId = controlledPoolId ?? pickedPoolId;
    const poolId = pools.some((pool) => pool.id === requestedPoolId) ? requestedPoolId : '';
    const groups = pools.length === 0
        ? [{ pool: null, rows: data.machines }]
        : groupByPool(data.machines, pools, (machine) => machine.poolId).filter((group) => !poolId || group.pool.id === poolId);

    const maxSessions = Math.max(0, ...data.machines.flatMap((m) => m.heatmap.map((h) => h.sessions)));
    const labelStep = data.slotLabels.length > 12 ? 3 : 1;
    const muted = theme.colors.textSecondary;
    const card = { borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface, padding: 14, gap: 12 } as const;
    const roleLabel = (m: MachineDispatchMachine) => (m.clusterMode === 'cluster' ? (zh ? '均衡' : 'Balanced') : m.clusterMode === 'pinned' ? (zh ? '固定' : 'Pinned') : null);
    const modeLabel = (s: MachineDispatchSession) => (s.dispatchMode === 'cluster' ? (zh ? '均衡' : 'Balanced') : s.dispatchMode === 'pinned' ? (zh ? '固定' : 'Pinned') : s.dispatchMode === 'owner' ? (zh ? '机主' : 'Owner') : null);

    return (
        <View testID="machine-dispatch-section" accessibilityState={{ busy: refreshing }} style={{ gap: 12 }}>
            <View>
                <Text style={{ fontSize: 15, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {zh ? '机器调度与实时会话' : 'Machine dispatch & live sessions'}
                </Text>
                <Text style={{ fontSize: 12, lineHeight: 16, color: muted }}>
                    {zh ? '各机器在所选时间范围内的负载分布，以及此刻正在运行的会话' : 'Load by machine over the selected range, and the sessions running right now'}
                </Text>
            </View>

            {controlledPoolId === undefined && pools.length > 0 ? (
                <PoolFilterBar pools={pools} value={poolId} onChange={setPickedPoolId} testIDPrefix="dispatch-pool-filter" />
            ) : null}
            {groups.length === 0 ? (
                <Text testID="dispatch-pool-empty" style={{ fontSize: 12.5, color: muted }}>{t('orgAccess.poolLive.noHosts')}</Text>
            ) : null}

            {/* Heatmap */}
            {groups.length > 0 ? <View testID="machine-dispatch-heatmap" style={card}>
                <Text style={{ fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {zh ? '动态调度热力图' : 'Dispatch load heatmap'}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                    <View style={{ width: LABEL_W, paddingTop: ROW_H + 4, gap: 4 }}>
                        {groups.map((group) => (
                            <React.Fragment key={group.pool?.id ?? 'all'}>
                            {group.pool ? (
                                <View testID={`dispatch-heatmap-pool-${group.pool.id}`} style={{ height: ROW_H, justifyContent: 'flex-end' }}>
                                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: muted, ...Typography.default('semiBold') }}>{group.pool.name}</Text>
                                </View>
                            ) : null}
                            {group.rows.map((m) => (
                            <View key={m.machineId} style={{ height: ROW_H, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: m.online ? '#22C55E' : muted, opacity: m.online ? 1 : 0.5 }} />
                                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, color: theme.colors.text }}>{m.machineName}</Text>
                                <View style={{ paddingHorizontal: 5, borderRadius: 6, backgroundColor: colors.subtle }}>
                                    <Text style={{ fontSize: 10.5, lineHeight: 15, color: muted, fontVariant: ['tabular-nums'] }}>{limitLabel(m, zh)}</Text>
                                </View>
                            </View>
                            ))}
                            </React.Fragment>
                        ))}
                    </View>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 2 }}>
                        <View style={{ gap: 4 }}>
                            <View style={{ flexDirection: 'row', gap: CELL_GAP, height: ROW_H, alignItems: 'flex-end', paddingBottom: 2 }}>
                                {data.slotLabels.map((label, i) => (
                                    <View key={`${label}-${i}`} style={{ width: CELL, alignItems: 'flex-start' }}>
                                        {i % labelStep === 0 ? <Text numberOfLines={1} style={{ fontSize: 10, color: muted, width: CELL * 2 }}>{label}</Text> : null}
                                    </View>
                                ))}
                            </View>
                            {groups.map((group) => (
                                <React.Fragment key={group.pool?.id ?? 'all'}>
                                {/* Same height as the pool name beside it, so rows stay level. */}
                                {group.pool ? <View style={{ height: ROW_H }} /> : null}
                                {group.rows.map((m) => {
                                const slotByIndex = new Map(m.heatmap.map((h) => [h.slot, h] as const));
                                return (
                                    <View key={m.machineId} style={{ flexDirection: 'row', gap: CELL_GAP, height: ROW_H }}>
                                        {data.slotLabels.map((label, i) => {
                                            const slot = slotByIndex.get(i);
                                            const sessions = slot?.sessions ?? 0;
                                            const level = heatLevel(sessions, maxSessions);
                                            const tip = `${m.machineName} · ${label} · ${zh ? `${sessions} 个会话 · ${slot?.requests ?? 0} 次请求 · ${compactTokens(slot?.tokens ?? 0)} tokens` : `${sessions} sessions · ${slot?.requests ?? 0} requests · ${compactTokens(slot?.tokens ?? 0)} tokens`}`;
                                            return (
                                                <View
                                                    key={`${m.machineId}-${i}`}
                                                    testID={`dispatch-cell-${m.machineId}-${i}`}
                                                    accessible
                                                    accessibilityLabel={tip}
                                                    {...(Platform.OS === 'web' ? ({ title: tip } as object) : {})}
                                                    style={{ width: CELL, height: ROW_H, borderRadius: 5, backgroundColor: heatColor(level, theme.dark) }}
                                                />
                                            );
                                        })}
                                    </View>
                                );
                                })}
                                </React.Fragment>
                            ))}
                        </View>
                    </ScrollView>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 10.5, color: muted }}>{zh ? '少' : 'Less'}</Text>
                    {[0, 1, 2, 3, 4].map((l) => (
                        <View key={l} style={{ width: 14, height: 10, borderRadius: 3, backgroundColor: heatColor(l, theme.dark) }} />
                    ))}
                    <Text style={{ fontSize: 10.5, color: muted }}>{zh ? '多' : 'More'}</Text>
                </View>
            </View> : null}

            {/* Live sessions per machine */}
            {groups.length > 0 ? <View testID="machine-dispatch-sessions" style={{ gap: 8 }}>
                <Text style={{ fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {zh ? '各机器实时会话明细' : 'Live sessions by machine'}
                </Text>
                {groups.flatMap((group) => group.rows.map((m) => ({ m, pool: group.pool }))).map(({ m, pool }) => {
                    const open = expanded[m.machineId] === true;
                    const cap = m.concurrency.maxMachineTotal;
                    const pct = cap > 0 ? Math.min(100, (m.concurrency.activeTotal / cap) * 100) : m.concurrency.activeTotal > 0 ? 100 : 0;
                    const mode = roleLabel(m);
                    return (
                        <View key={m.machineId} style={{ borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface, overflow: 'hidden' }}>
                            <Pressable
                                testID={`dispatch-machine-${m.machineId}`}
                                accessibilityRole="button"
                                accessibilityState={{ expanded: open }}
                                onPress={() => setExpanded((cur) => ({ ...cur, [m.machineId]: !open }))}
                                style={({ pressed }) => ({
                                    padding: 12,
                                    gap: 8,
                                    opacity: pressed ? 0.8 : 1,
                                    ...(open
                                        ? { borderTopLeftRadius: 13, borderTopRightRadius: 13, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }
                                        : { borderRadius: 13 }),
                                })}
                            >
                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: m.online ? '#22C55E' : muted, opacity: m.online ? 1 : 0.5 }} />
                                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>{m.machineName}</Text>
                                    {mode ? (
                                        <View style={{ paddingHorizontal: 7, borderRadius: 999, backgroundColor: colors.subtle }}>
                                            <Text style={{ fontSize: 11, lineHeight: 17, color: muted, ...Typography.default('semiBold') }}>{mode}</Text>
                                        </View>
                                    ) : null}
                                    {pool ? <PoolChip testID={`dispatch-machine-pool-${m.machineId}`} icon="layers-outline" label={pool.name} /> : null}
                                    <View style={{ flex: 1 }} />
                                    <Text style={{ fontSize: 12, color: muted, fontVariant: ['tabular-nums'] }}>
                                        {zh ? `运行 ${m.concurrency.running}` : `${m.concurrency.running} running`}
                                    </Text>
                                    <SmoothChevron expanded={open} mode="down-up" size={15} color={muted} />
                                </View>
                                <View style={{ gap: 4 }}>
                                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                                        <Text style={{ fontSize: 11.5, color: muted }}>{zh ? '并发会话' : 'Concurrent sessions'}</Text>
                                        <Text testID={`dispatch-gauge-label-${m.machineId}`} style={{ fontSize: 12, color: theme.colors.text, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{limitLabel(m, zh)}</Text>
                                    </View>
                                    <View style={{ height: 6, borderRadius: 3, backgroundColor: theme.dark ? '#38383D' : '#E5E7EB', overflow: 'hidden' }}>
                                        <View testID={`dispatch-gauge-${m.machineId}`} style={{ height: 6, borderRadius: 3, width: `${pct}%`, backgroundColor: pct >= 90 && cap > 0 ? '#E8590C' : colors.brandInk, opacity: cap > 0 ? 1 : 0.45 }} />
                                    </View>
                                </View>
                            </Pressable>
                            <SmoothCollapsible expanded={open} unmountWhenCollapsed>
                                <View style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
                                    {m.sessions.length === 0 ? (
                                        <Text style={{ padding: 12, fontSize: 12.5, color: muted }}>{zh ? '当前没有活跃会话' : 'No active sessions right now'}</Text>
                                    ) : m.sessions.map((s, idx) => (
                                        <View
                                            key={s.sessionId}
                                            testID={`dispatch-session-${s.sessionId}`}
                                            style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderTopWidth: idx === 0 ? 0 : 1, borderTopColor: colors.border }}
                                        >
                                            <View
                                                testID={`dispatch-session-dot-${s.sessionId}`}
                                                accessibilityLabel={s.thinking ? (zh ? '思考中' : 'Thinking') : (zh ? '空闲' : 'Idle')}
                                                style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: s.thinking ? '#22C55E' : muted, opacity: s.thinking ? 1 : 0.45 }}
                                            />
                                            <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 80, fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                {formatMemberUsernameWithNote(s.username, s.adminNote, s.accountId)}
                                            </Text>
                                            <ProviderIcon kind={s.engine} size={13} />
                                            {s.model ? (
                                                <View style={{ paddingHorizontal: 6, borderRadius: 6, backgroundColor: colors.subtle, maxWidth: 160 }}>
                                                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 17, color: muted }}>{s.model}</Text>
                                                </View>
                                            ) : null}
                                            {modeLabel(s) ? <Text style={{ fontSize: 11.5, color: muted }}>{modeLabel(s)}</Text> : null}
                                            <View style={{ flex: 1 }} />
                                            <Text style={{ fontSize: 11.5, color: muted, fontVariant: ['tabular-nums'] }}>{formatDuration(now - s.startedAt, zh)}</Text>
                                            <Text style={{ fontSize: 11.5, color: muted, fontVariant: ['tabular-nums'] }}>{formatRss(s.liveMemoryBytes)}</Text>
                                        </View>
                                    ))}
                                </View>
                            </SmoothCollapsible>
                        </View>
                    );
                })}
            </View> : null}
        </View>
    );
}
