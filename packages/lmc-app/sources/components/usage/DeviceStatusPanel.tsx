import * as React from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { DeviceMetricsSnapshot } from 'lmc-wire';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import { DashboardCard } from '@/components/usage/DashboardCard';
import { useDeviceMetrics } from '@/sync/useDeviceMetrics';
import { useTrafficEgresses } from '@/sync/useTrafficEgresses';
import { useAllSessions } from '@/sync/storage';
import { summarizeMachineCliAccounts } from '@/sync/quotaDisplay';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { isChineseLanguage, t } from '@/text';
import type { UsagePoolRef } from '@/sync/apiUsage';
import { DEFAULT_CLUSTER_POOL_ID } from '@/utils/lmc/clusterPools';
import { groupByPool, localizePools, type MachinePoolMap } from '@/utils/lmc/computePoolLive';
import { PoolChip, PoolFilterBar } from '@/components/usage/PoolBits';
import { MachineDispatchSection, type MachineDispatchState } from '@/components/usage/MachineDispatchSection';

const styles = StyleSheet.create((theme) => ({
    root: { gap: 12 },
    headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
    title: { fontSize: 15, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') },
    sub: { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() },
    grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'stretch' },
    card: {
        padding: 14,
        gap: 12,
        borderRadius: 16,
        backgroundColor: theme.colors.surface,
        borderWidth: 1,
        borderColor: lmcColors(theme).border,
    },
    cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
    cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0, flexShrink: 1 },
    deviceName: { fontSize: 15, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') },
    pill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
        backgroundColor: lmcColors(theme).subtle,
    },
    pillText: { fontSize: 11, lineHeight: 15, color: theme.colors.textSecondary, ...Typography.default('semiBold') },
    metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
    section: { gap: 6 },
    metricHeader: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
    metricLabel: { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') },
    metricValue: { fontSize: 13, lineHeight: 18, color: theme.colors.text, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    track: { height: 6, borderRadius: 3, backgroundColor: theme.dark ? '#38383D' : '#E5E7EB', overflow: 'hidden' },
    bar: { height: 6, borderRadius: 3 },
    tempRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    tempPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: lmcColors(theme).border,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : '#FAFAFA',
    },
    diskRow: { gap: 4 },
    refreshBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 10,
        backgroundColor: lmcColors(theme).subtle,
    },
}));

function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '—';
    const gb = bytes / (1024 ** 3);
    if (gb >= 1024) return `${(gb / 1024).toFixed(2)} TB`;
    if (gb >= 100) return `${gb.toFixed(0)} GB`;
    if (gb >= 10) return `${gb.toFixed(1)} GB`;
    return `${gb.toFixed(2)} GB`;
}

function formatUptime(sec: number, zh: boolean): string {
    if (!Number.isFinite(sec) || sec <= 0) return '—';
    const days = Math.floor(sec / 86400);
    const hours = Math.floor((sec % 86400) / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    if (days > 0) return zh ? `${days}天 ${hours}小时` : `${days}d ${hours}h`;
    if (hours > 0) return zh ? `${hours}小时 ${mins}分` : `${hours}h ${mins}m`;
    return zh ? `${Math.max(1, mins)}分钟` : `${Math.max(1, mins)}m`;
}

function usageColor(pct: number | null | undefined, dark: boolean): string {
    if (pct == null || !Number.isFinite(pct)) return dark ? '#5A5A60' : '#C7C7C7';
    if (pct >= 85) return dark ? '#F07378' : '#E3484D';
    if (pct >= 65) return dark ? '#F0B84A' : '#E09A0D';
    return dark ? '#3DBE8B' : '#21A06B';
}

function tempColor(celsius: number, dark: boolean): string {
    if (celsius >= 80) return dark ? '#F07378' : '#E3484D';
    if (celsius >= 65) return dark ? '#F0B84A' : '#E09A0D';
    return dark ? '#3DBE8B' : '#21A06B';
}

function platformLabel(platform: DeviceMetricsSnapshot['platform'] | string | undefined, arch?: string): string {
    const p = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : (platform || 'Host');
    return arch ? `${p} · ${arch}` : p;
}

function thermalStateLabel(state: DeviceMetricsSnapshot['thermalState'], zh: boolean): { text: string; tone: 'good' | 'warn' | 'low' } | null {
    if (!state) return null;
    if (state === 'nominal') return { text: zh ? '散热正常' : 'Thermal nominal', tone: 'good' };
    if (state === 'fair') return { text: zh ? '温度偏高' : 'Thermal fair', tone: 'warn' };
    if (state === 'serious') return { text: zh ? '触发降频保护' : 'Thermal serious', tone: 'low' };
    return { text: zh ? '严重过热' : 'Thermal critical', tone: 'low' };
}

export const DeviceStatusPanel = React.memo(function DeviceStatusPanel({
    enabled,
    width,
    dispatchRange,
    dispatchState,
    refreshTick = 0,
    pools: knownPools,
    machinePools,
}: {
    enabled: boolean;
    width: number;
    /** Time range for the machine-dispatch section (admin / co-admin only; omit to hide it). */
    dispatchRange?: { start: number; end: number };
    /** Hoisted dispatch state owned by UsageAnalyticsPanel so switching tabs preserves cache without cross-account bleed. */
    dispatchState?: MachineDispatchState;
    refreshTick?: number;
    /** Every compute pool and the pool each host serves; omitted on servers without pools. */
    pools?: readonly UsagePoolRef[];
    machinePools?: MachinePoolMap;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage();
    const { machines: allMachines, byMachine, refreshing, refresh } = useDeviceMetrics(enabled);
    const [pickedPoolId, setPickedPoolId] = React.useState('');
    const dispatchData = dispatchState?.data;
    const pools = React.useMemo(() => {
        const source = knownPools && knownPools.length > 0 ? knownPools : dispatchData?.pools;
        return source && source.length > 1 ? localizePools(source, t('orgAccess.pools.defaultPool')) : [];
    }, [knownPools, dispatchData?.pools]);
    const poolIdByMachine = React.useMemo(() => {
        const out: Record<string, string> = {};
        for (const row of dispatchData?.machines ?? []) if (row.poolId) out[row.machineId] = row.poolId;
        for (const [machineId, row] of Object.entries(machinePools ?? {})) out[machineId] = row.poolId;
        return out;
    }, [dispatchData?.machines, machinePools]);
    const poolId = pools.some((pool) => pool.id === pickedPoolId) ? pickedPoolId : '';
    /** Every figure below counts the hosts of the chosen pool only. */
    const machines = React.useMemo(
        () => (poolId ? allMachines.filter((m) => (poolIdByMachine[m.id] ?? DEFAULT_CLUSTER_POOL_ID) === poolId) : allMachines),
        [allMachines, poolId, poolIdByMachine],
    );
    const { egressByMachine } = useTrafficEgresses(enabled);
    const sessions = useAllSessions();
    const [platformFilter, setPlatformFilter] = React.useState<'all' | 'online' | 'darwin' | 'linux' | 'win32'>('all');

    const activeSessionsByMachine = React.useMemo(() => {
        const map = new Map<string, number>();
        for (const s of sessions) {
            if (!s.active) continue;
            const mid = s.metadata?.machineId;
            if (!mid) continue;
            map.set(mid, (map.get(mid) ?? 0) + 1);
        }
        return map;
    }, [sessions]);

    const sortedMachines = React.useMemo(
        () => [...machines].sort((a, b) => {
            if (a.active !== b.active) return a.active ? -1 : 1;
            return machineDisplayName(a, a.id).localeCompare(machineDisplayName(b, b.id));
        }),
        [machines],
    );

    const visibleMachines = React.useMemo(() => {
        if (platformFilter === 'all') return sortedMachines;
        if (platformFilter === 'online') return sortedMachines.filter((m) => m.active);
        return sortedMachines.filter((m) => (byMachine[m.id]?.snapshot?.platform ?? m.metadata?.platform) === platformFilter);
    }, [sortedMachines, platformFilter, byMachine]);

    const onlineCount = sortedMachines.filter((m) => m.active).length;
    const totalActiveSessions = sortedMachines.reduce((sum, m) => sum + (activeSessionsByMachine.get(m.id) ?? 0), 0);
    const fleetStats = React.useMemo(() => {
        let cpuSum = 0;
        let cpuCount = 0;
        let memUsed = 0;
        let memTotal = 0;
        for (const m of sortedMachines) {
            const snap = byMachine[m.id]?.snapshot;
            if (!snap) continue;
            if (snap.cpu.usagePercent != null) {
                cpuSum += snap.cpu.usagePercent;
                cpuCount += 1;
            }
            memUsed += snap.memory.usedBytes;
            memTotal += snap.memory.totalBytes;
        }
        return {
            avgCpu: cpuCount > 0 ? cpuSum / cpuCount : null,
            memUsed,
            memTotal,
        };
    }, [sortedMachines, byMachine]);

    const deviceRows = React.useMemo(
        () => (pools.length === 0
            ? visibleMachines.map((machine) => ({ machine, pool: null, first: false }))
            : groupByPool(visibleMachines, pools, (m) => poolIdByMachine[m.id])
                .flatMap(({ pool, rows }) => rows.map((machine, index) => ({ machine, pool, first: index === 0 })))),
        [visibleMachines, pools, poolIdByMachine],
    );
    const twoCol = width >= 780 && visibleMachines.length > 1;
    const cardWidth = twoCol ? '48.8%' : '100%';

    return (
        <View style={styles.root} testID="usage-devices-panel">
            <PoolFilterBar pools={pools} value={poolId} onChange={setPickedPoolId} testIDPrefix="device-pool-filter" />
            <MachineDispatchSection poolId={pools.length > 0 ? poolId : undefined} range={dispatchRange} dispatchState={dispatchState} refreshTick={refreshTick} enabled={enabled && Boolean(dispatchRange)} />
            <View style={styles.headerRow}>
                <View>
                    <Text style={styles.title}>{zh ? 'Yulor 设备运行状态' : 'Yulor Device Health'}</Text>
                    <Text style={styles.sub}>
                        {zh
                            ? `在线 ${onlineCount} / ${sortedMachines.length} 台 · 总活跃会话 ${totalActiveSessions}${fleetStats.avgCpu != null ? ` · 平均 CPU ${fleetStats.avgCpu.toFixed(0)}%` : ''}${fleetStats.memTotal > 0 ? ` · 总内存 ${formatBytes(fleetStats.memUsed)} / ${formatBytes(fleetStats.memTotal)}` : ''}`
                            : `${onlineCount} / ${sortedMachines.length} online · ${totalActiveSessions} active sessions${fleetStats.avgCpu != null ? ` · Avg CPU ${fleetStats.avgCpu.toFixed(0)}%` : ''}${fleetStats.memTotal > 0 ? ` · RAM ${formatBytes(fleetStats.memUsed)} / ${formatBytes(fleetStats.memTotal)}` : ''}`}
                    </Text>
                </View>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={zh ? '刷新设备状态' : 'Refresh device status'}
                    onPress={refresh}
                    disabled={refreshing}
                    style={({ pressed }) => [styles.refreshBtn, pressed && { opacity: 0.72 }]}
                >
                    {refreshing
                        ? <ActivityIndicator size="small" color={colors.brandInk} />
                        : <Ionicons name="refresh-outline" size={14} color={theme.colors.text} />}
                    <Text style={[styles.pillText, { color: theme.colors.text }]}>{zh ? '刷新' : 'Refresh'}</Text>
                </Pressable>
            </View>

            {sortedMachines.length >= 3 && (
                <View style={styles.metaRow} testID="device-platform-filters">
                    {([
                        ['all', zh ? `全部 (${sortedMachines.length})` : `All (${sortedMachines.length})`],
                        ['online', zh ? `在线 (${onlineCount})` : `Online (${onlineCount})`],
                        ['darwin', 'macOS'],
                        ['linux', 'Linux'],
                        ['win32', 'Windows'],
                    ] as const).map(([key, label]) => {
                        const active = platformFilter === key;
                        return (
                            <Pressable
                                key={key}
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                onPress={() => setPlatformFilter(key)}
                                style={({ pressed }) => [
                                    styles.pill,
                                    {
                                        paddingHorizontal: 10,
                                        paddingVertical: 5,
                                        backgroundColor: active ? colors.brandSoft : colors.subtle,
                                        borderWidth: 1,
                                        borderColor: active ? colors.brandInk : 'transparent',
                                    },
                                    pressed && { opacity: 0.72 },
                                ]}
                            >
                                <Text style={[styles.pillText, active && { color: colors.brandInk }]}>{label}</Text>
                            </Pressable>
                        );
                    })}
                </View>
            )}

            {visibleMachines.length === 0 && (
                <DashboardCard style={styles.card}>
                    <Text style={styles.sub}>{zh ? '当前筛选下暂无设备' : 'No matching devices.'}</Text>
                </DashboardCard>
            )}

            <View style={styles.grid}>
                {deviceRows.map(({ machine, pool, first }) => {
                    const name = machineDisplayName(machine, machine.id.slice(-6));
                    const entry = byMachine[machine.id];
                    const snap = entry?.snapshot ?? null;
                    const activeSessions = activeSessionsByMachine.get(machine.id) ?? 0;
                    const cliVersion = machine.metadata?.happyCliVersion;
                    const cliAccountSummary = summarizeMachineCliAccounts(machine.metadata?.cliAccounts);
                    const boundEgress = egressByMachine[machine.id] ?? null;
                    const thermalBadge = thermalStateLabel(snap?.thermalState, zh);

                    return (
                        <React.Fragment key={machine.id}>
                        {first && pool && !poolId ? (
                            <View testID={`device-pool-header-${pool.id}`} style={{ width: '100%', flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Ionicons name="layers-outline" size={14} color={theme.colors.textSecondary} />
                                <Text style={styles.metricLabel}>{pool.name}</Text>
                            </View>
                        ) : null}
                        <DashboardCard
                            testID={`device-status-card-${machine.id}`}
                            {...(Platform.OS === 'web' ? { dataSet: { lmcChromeSurface: 'true' } } : {})}
                            style={[styles.card, { width: cardWidth, flexGrow: twoCol ? 1 : 0 }]}
                        >
                            {/* Header */}
                            <View style={styles.cardHeader}>
                                <View style={styles.cardTitleRow}>
                                    <Ionicons
                                        name={machine.metadata?.platform === 'darwin' ? 'laptop-outline' : machine.metadata?.platform === 'win32' ? 'desktop-outline' : 'server-outline'}
                                        size={17}
                                        color={machine.active ? colors.brandInk : theme.colors.textSecondary}
                                    />
                                    <Text numberOfLines={1} style={styles.deviceName}>{name}</Text>
                                </View>
                                <View style={[
                                    styles.pill,
                                    { backgroundColor: machine.active ? (theme.dark ? 'rgba(61,190,139,0.18)' : 'rgba(33,160,107,0.12)') : colors.subtle },
                                ]}>
                                    <View style={{
                                        width: 6,
                                        height: 6,
                                        borderRadius: 3,
                                        backgroundColor: machine.active ? (theme.dark ? '#3DBE8B' : '#21A06B') : theme.colors.textSecondary,
                                    }} />
                                    <Text style={[
                                        styles.pillText,
                                        { color: machine.active ? (theme.dark ? '#3DBE8B' : '#21A06B') : theme.colors.textSecondary },
                                    ]}>
                                        {machine.active ? (zh ? '在线' : 'Online') : (zh ? '离线' : 'Offline')}
                                    </Text>
                                </View>
                            </View>

                            {/* Basic metadata pills */}
                            <View style={styles.metaRow}>
                                {pool && <PoolChip testID={`device-pool-${machine.id}`} icon="layers-outline" tone={pool.isDefault ? 'neutral' : 'accent'} label={pool.name} />}
                                <View style={styles.pill}>
                                    <Text style={styles.pillText}>{platformLabel(snap?.platform ?? machine.metadata?.platform, snap?.arch)}</Text>
                                </View>
                                {cliVersion && (
                                    <View style={styles.pill}>
                                        <Text style={styles.pillText}>Agent {cliVersion}</Text>
                                    </View>
                                )}
                                <View style={styles.pill}>
                                    <Text style={styles.pillText}>{zh ? `活跃会话 ${activeSessions}` : `${activeSessions} active`}</Text>
                                </View>
                                {snap && (
                                    <View style={styles.pill}>
                                        <Text style={styles.pillText}>{zh ? `运行 ${formatUptime(snap.uptimeSec, true)}` : `Up ${formatUptime(snap.uptimeSec, false)}`}</Text>
                                    </View>
                                )}
                                {cliAccountSummary && (
                                    <View style={[styles.pill, { backgroundColor: colors.brandSoft }]}>
                                        <Text numberOfLines={1} style={[styles.pillText, { color: colors.brandInk }]}>{cliAccountSummary}</Text>
                                    </View>
                                )}
                                {boundEgress && (
                                    <View
                                        testID={`device-status-egress-${machine.id}`}
                                        style={[
                                            styles.pill,
                                            {
                                                backgroundColor: theme.dark ? 'rgba(61,190,139,0.16)' : 'rgba(33,160,107,0.11)',
                                            },
                                        ]}
                                    >
                                        <Ionicons
                                            name={boundEgress.mode === 'clash'
                                                ? 'git-network-outline'
                                                : boundEgress.mode === 'proxy'
                                                    ? 'globe-outline'
                                                    : 'pricetag-outline'}
                                            size={11}
                                            color={theme.dark ? '#3DBE8B' : '#21A06B'}
                                        />
                                        <Text numberOfLines={1} style={[styles.pillText, { color: theme.dark ? '#3DBE8B' : '#21A06B' }]}>
                                            {boundEgress.name}
                                        </Text>
                                    </View>
                                )}
                            </View>

                            {!machine.active && (
                                <Text style={styles.sub}>{zh ? '设备当前离线，上线后自动恢复硬件遥测。' : 'Device is offline; hardware telemetry resumes when online.'}</Text>
                            )}

                            {machine.active && !snap && entry?.loading && (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 }}>
                                    <ActivityIndicator size="small" color={colors.brandInk} />
                                    <Text style={styles.sub}>{zh ? '正在采集实时硬件状态…' : 'Sampling live hardware telemetry…'}</Text>
                                </View>
                            )}

                            {machine.active && !snap && !entry?.loading && entry?.error && (
                                <Text style={styles.sub}>
                                    {zh
                                        ? `暂未获取到硬件状态（请确认该机 Agent 已升级至 1.2.245+）：${entry.error}`
                                        : `Telemetry unavailable (requires Agent 1.2.245+): ${entry.error}`}
                                </Text>
                            )}

                            {snap && (
                                <>
                                    {/* CPU */}
                                    <View style={styles.section}>
                                        <View style={styles.metricHeader}>
                                            <Text style={styles.metricLabel}>
                                                CPU · {snap.cpu.cores} {zh ? '核' : 'cores'}
                                                {snap.cpu.loadAvg ? ` · Load ${snap.cpu.loadAvg[0].toFixed(1)}` : ''}
                                            </Text>
                                            <Text style={[styles.metricValue, { color: usageColor(snap.cpu.usagePercent, theme.dark) }]}>
                                                {snap.cpu.usagePercent != null ? `${snap.cpu.usagePercent.toFixed(1)}%` : '—'}
                                            </Text>
                                        </View>
                                        <View style={styles.track}>
                                            <View style={[
                                                styles.bar,
                                                {
                                                    width: `${snap.cpu.usagePercent ?? 0}%`,
                                                    backgroundColor: usageColor(snap.cpu.usagePercent, theme.dark),
                                                },
                                            ]} />
                                        </View>
                                        <Text numberOfLines={1} style={styles.sub}>{snap.cpu.model}</Text>
                                    </View>

                                    {/* Memory */}
                                    <View style={styles.section}>
                                        <View style={styles.metricHeader}>
                                            <Text style={styles.metricLabel}>{zh ? '内存' : 'Memory'}</Text>
                                            <Text style={styles.metricValue}>
                                                {formatBytes(snap.memory.usedBytes)} / {formatBytes(snap.memory.totalBytes)} ({snap.memory.usagePercent.toFixed(0)}%)
                                            </Text>
                                        </View>
                                        <View style={styles.track}>
                                            <View style={[
                                                styles.bar,
                                                {
                                                    width: `${snap.memory.usagePercent}%`,
                                                    backgroundColor: usageColor(snap.memory.usagePercent, theme.dark),
                                                },
                                            ]} />
                                        </View>
                                    </View>

                                    {/* Temperatures */}
                                    <View style={styles.section}>
                                        <View style={styles.metricHeader}>
                                            <Text style={styles.metricLabel}>{zh ? '温度与散热' : 'Temperature & Thermal'}</Text>
                                            {thermalBadge && (
                                                <Text style={[
                                                    styles.sub,
                                                    {
                                                        fontWeight: '600',
                                                        color: thermalBadge.tone === 'good'
                                                            ? (theme.dark ? '#3DBE8B' : '#21A06B')
                                                            : thermalBadge.tone === 'warn'
                                                                ? (theme.dark ? '#F0B84A' : '#E09A0D')
                                                                : (theme.dark ? '#F07378' : '#E3484D'),
                                                    },
                                                ]}>
                                                    {thermalBadge.text}
                                                </Text>
                                            )}
                                        </View>
                                        {snap.temperatures.length > 0 ? (
                                            <View style={styles.tempRow}>
                                                {snap.temperatures.map((reading, idx) => (
                                                    <View key={`${reading.label}-${idx}`} style={styles.tempPill}>
                                                        <Ionicons name="thermometer-outline" size={12} color={tempColor(reading.celsius, theme.dark)} />
                                                        <Text style={styles.sub}>{reading.label}</Text>
                                                        <Text style={[styles.metricValue, { fontSize: 12, color: tempColor(reading.celsius, theme.dark) }]}>
                                                            {reading.celsius.toFixed(1)}°C
                                                        </Text>
                                                    </View>
                                                ))}
                                            </View>
                                        ) : (
                                            <Text style={styles.sub}>
                                                {zh
                                                    ? (thermalBadge ? '系统未暴露独立温度传感器读数' : '当前平台/权限未暴露温度传感器')
                                                    : (thermalBadge ? 'No individual sensor readings exposed' : 'Temperature sensors not exposed on this host')}
                                            </Text>
                                        )}
                                    </View>

                                    {/* Storage */}
                                    {snap.disks.length > 0 && (
                                        <View style={styles.section}>
                                            <Text style={styles.metricLabel}>{zh ? '存储空间' : 'Storage'}</Text>
                                            {snap.disks.map((disk) => (
                                                <View key={disk.mount} style={styles.diskRow}>
                                                    <View style={styles.metricHeader}>
                                                        <Text numberOfLines={1} style={[styles.sub, { color: theme.colors.text, flexShrink: 1 }]}>
                                                            {disk.mount}
                                                        </Text>
                                                        <Text style={[styles.sub, { fontVariant: ['tabular-nums'] }]}>
                                                            {formatBytes(disk.usedBytes)} / {formatBytes(disk.totalBytes)} · {zh ? `剩 ${formatBytes(disk.availableBytes)}` : `${formatBytes(disk.availableBytes)} free`} ({disk.usagePercent.toFixed(0)}%)
                                                        </Text>
                                                    </View>
                                                    <View style={styles.track}>
                                                        <View style={[
                                                            styles.bar,
                                                            {
                                                                width: `${disk.usagePercent}%`,
                                                                backgroundColor: usageColor(disk.usagePercent, theme.dark),
                                                            },
                                                        ]} />
                                                    </View>
                                                </View>
                                            ))}
                                        </View>
                                    )}
                                </>
                            )}
                        </DashboardCard>
                        </React.Fragment>
                    );
                })}
            </View>
        </View>
    );
});
