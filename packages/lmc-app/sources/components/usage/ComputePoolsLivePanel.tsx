import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Text } from '@/components/StyledText';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { SettingsButton } from '@/components/lmc/settings/settingsPrimitives';
import { uiFont, uiRadius, uiSpace, uiTones, type UiTone } from '@/components/ui/tokens';
import { Modal } from '@/modal';
import type { ClusterOverviewState } from '@/hooks/useClusterOverview';
import {
    clearClusterMachineBinding,
    rebalanceClusterPool,
    resetClusterBreakers,
    updateClusterMachineBinding,
    updateClusterMachinePool,
    type ClusterPoolHealthStatus,
    type ClusterPoolSubscriptionSlotView,
} from '@/sync/apiCluster';
import { getCurrentLanguage, t } from '@/text';
import { canEditCluster, describeClusterBreaker, presentClusterNodeEgress, type ClusterBreakerView, type ClusterNodeView } from '@/utils/lmc/clusterOverview';
import { clusterPoolLabel, type ClusterPoolView } from '@/utils/lmc/clusterPools';
import {
    isNodeEngineReady,
    loadTone,
    nodeBreakers,
    poolBreakers,
    poolNodes,
    quotaRemainingTone,
    resolvePoolHealth,
    summarizePoolFleet,
} from '@/utils/lmc/computePoolLive';
import { SHARED_ENGINE_LABELS, type SharedMachineEngine } from '@/utils/lmc/machineEngineGrants';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import { DashboardCard } from './DashboardCard';
import { PoolChip, PoolMeter } from './PoolBits';
import { SlotBindingSection } from './SlotBindingSection';

const ENGINES: readonly SharedMachineEngine[] = ['claude', 'codex', 'agy'];
const HEALTH_TONE: Record<ClusterPoolHealthStatus, UiTone> = { healthy: 'success', degraded: 'warning', offline: 'danger', empty: 'neutral' };
const PLATFORM_LABEL: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
const engineLabel = (engine: SharedMachineEngine) => SHARED_ENGINE_LABELS[engine];
const figure = (value: number | null | undefined) => (value == null ? '—' : value.toLocaleString());

const toast = (message: string, tone: 'info' | 'error' = 'info') =>
    void import('@/components/lmc/Toast').then((m) => m.showToast(message, tone)).catch(() => {});

/** Administrator operations on pools and hosts, one at a time; every one ends in a fresh overview. */
function usePoolActions(refresh: () => Promise<void>) {
    const [busy, setBusy] = React.useState<string | null>(null);
    const running = React.useRef(false);
    const run = async (key: string, fallback: string, work: () => Promise<string | null>) => {
        if (running.current) return;
        running.current = true;
        setBusy(key);
        try {
            const done = await work();
            if (done) toast(done);
        } catch (error) {
            Modal.alert(t('common.error'), error instanceof Error && error.message ? error.message : fallback);
        } finally {
            // A partly finished batch changed the fleet too.
            await refresh();
            running.current = false;
            setBusy(null);
        }
    };
    return {
        busy,
        rebalance: (pool: ClusterPoolView) => run(`rebalance:${pool.id}`, t('orgAccess.poolLive.rebalanceFailed'), async () => {
            const res = await rebalanceClusterPool(pool.id);
            return res.failed > 0
                ? t('orgAccess.poolLive.rebalancePartial', { count: res.rebalanced, total: res.failed })
                : t('orgAccess.poolLive.rebalanceDone', { count: res.rebalanced, total: res.checked });
        }),
        reset: (id: string, breakers: readonly ClusterBreakerView[]) => run(`reset:${id}`, t('orgAccess.poolLive.resetFailed'), async () => {
            for (const breaker of breakers) await resetClusterBreakers(breaker.key);
            return t('orgAccess.poolLive.resetDone');
        }),
        move: (node: ClusterNodeView, poolId: string, label: string) => run(`move:${node.machineId}`, t('orgAccess.pools.saveFailed'), async () => {
            await updateClusterMachinePool(node.machineId, poolId);
            return t('orgAccess.poolLive.moved', { name: label });
        }),
        lockSlot: (machineId: string) => run(`bind:${machineId}`, t('orgAccess.slotBinding.saveFailed'), async () => {
            const { slotBinding } = await updateClusterMachineBinding(machineId, { captureCurrent: true });
            // The server stores a lock only for what the host reports; say so when that was nothing.
            if (!slotBinding?.lockedEgressId && !Object.keys(slotBinding?.expectedAccounts ?? {}).length) {
                throw new Error(t('orgAccess.slotBinding.nothingToLock'));
            }
            return t('orgAccess.slotBinding.lockDone');
        }),
        setDriftGuard: (machineId: string, enforceDriftGuard: boolean) => run(`guard:${machineId}`, t('orgAccess.slotBinding.saveFailed'), async () => {
            await updateClusterMachineBinding(machineId, { enforceDriftGuard });
            return t('orgAccess.slotBinding.guardSaved');
        }),
        unlockSlot: async (machineId: string, name: string) => {
            const confirmed = await Modal.confirm(
                t('orgAccess.slotBinding.unlockTitle'),
                t('orgAccess.slotBinding.unlockBody', { name }),
                { cancelText: t('common.cancel'), confirmText: t('orgAccess.slotBinding.unlock'), destructive: true },
            );
            if (!confirmed) return;
            await run(`unbind:${machineId}`, t('orgAccess.slotBinding.saveFailed'), async () => {
                await clearClusterMachineBinding(machineId);
                return t('orgAccess.slotBinding.unlockDone');
            });
        },
    };
}
export type PoolActions = ReturnType<typeof usePoolActions>;

/**
 * Live compute-pool dashboard: fleet totals, then one card per pool with its health,
 * subscription quota by engine and, on demand, its hosts. Administrators rebalance idle
 * sessions, clear breakers, move hosts and lock subscription slots from here;
 * co-administrators read.
 */
export function ComputePoolsLivePanel({ overview, canEdit: isAdmin, machineName }: {
    overview: ClusterOverviewState;
    canEdit: boolean;
    machineName: (machineId: string) => string | undefined;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const [refreshing, setRefreshing] = React.useState(false);
    const actions = usePoolActions(overview.refresh);
    const { view } = overview;
    const canEdit = canEditCluster(view, isAdmin);
    const fleet = React.useMemo(() => (view ? summarizePoolFleet(view) : null), [view]);
    const note = { ...uiFont.caption, color: theme.colors.textSecondary };

    const refresh = async () => {
        setRefreshing(true);
        try { await overview.refresh(); } finally { setRefreshing(false); }
    };

    const kpis: Array<[string, string, string, UiTone?]> = [
        ['pools', t('orgAccess.poolLive.kpiPools'), figure(fleet?.pools)],
        ['nodes', t('orgAccess.poolLive.kpiNodes'), fleet ? `${fleet.online}/${fleet.total}` : '—'],
        ['slots', t('orgAccess.poolLive.kpiSlots'), figure(fleet?.slots)],
        ['runs', t('orgAccess.poolLive.kpiRuns'), figure(fleet?.activeRuns)],
        ['breakers', t('orgAccess.poolLive.kpiBreakers'), figure(fleet?.breakers), fleet && fleet.breakers > 0 ? 'danger' : undefined],
    ];

    return (
        <View testID="compute-pools-live-panel" style={{ gap: uiSpace.md }}>
            <DashboardCard testID="compute-pools-kpis" style={{ borderRadius: uiRadius.dialog, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface, padding: uiSpace.lg, gap: uiSpace.lg }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: uiSpace.sm }}>
                    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 }}>
                        <Text style={{ ...uiFont.title, fontWeight: '600', color: theme.colors.text }}>{t('orgAccess.poolLive.title')}</Text>
                        <Text style={note}>{t('orgAccess.poolLive.subtitle')}</Text>
                    </View>
                    <SettingsButton
                        testID="compute-pools-refresh"
                        size="sm"
                        icon="refresh-outline"
                        label={t('orgAccess.poolLive.refresh')}
                        loading={refreshing}
                        disabled={refreshing || actions.busy !== null}
                        onPress={() => void refresh()}
                    />
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: uiSpace.md, columnGap: uiSpace.lg }}>
                    {kpis.map(([key, label, value, tone]) => (
                        <View key={key} style={{ flexGrow: 1, flexBasis: 104, minWidth: 0, gap: 2 }}>
                            <Text style={note}>{label}</Text>
                            <Text testID={`compute-pools-kpi-${key}`} style={{ ...uiFont.display, fontWeight: '600', color: tone ? tones[tone].fg : theme.colors.text, fontVariant: ['tabular-nums'] }}>{value}</Text>
                        </View>
                    ))}
                </View>
                {overview.failed ? (
                    <Text testID="compute-pools-error" accessibilityLiveRegion="polite" style={{ ...note, color: tones.danger.fg }}>{t('orgAccess.poolLive.loadFailed')}</Text>
                ) : null}
            </DashboardCard>

            {!view && !overview.settled ? <ActivityIndicator accessibilityLabel={t('common.loading')} color={colors.brandInk} /> : null}
            {view && view.pools.length === 0 ? <Text style={note}>{t('orgAccess.poolLive.none')}</Text> : null}
            {view ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: uiSpace.md }}>
                    {view.pools.map((pool) => (
                        <PoolCard
                            key={pool.id}
                            pool={pool}
                            pools={view.pools}
                            nodes={poolNodes(view.nodes, pool.id)}
                            breakers={view.breakers}
                            canEdit={canEdit}
                            actions={actions}
                            machineName={machineName}
                        />
                    ))}
                </View>
            ) : null}
        </View>
    );
}

function PoolCard({ pool, pools, nodes, breakers: allBreakers, canEdit, actions, machineName }: {
    pool: ClusterPoolView;
    pools: readonly ClusterPoolView[];
    nodes: readonly ClusterNodeView[];
    breakers: readonly ClusterBreakerView[];
    canEdit: boolean;
    actions: PoolActions;
    machineName: (machineId: string) => string | undefined;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [expanded, setExpanded] = React.useState(false);
    const breakers = poolBreakers(nodes, allBreakers);
    const health = resolvePoolHealth(pool, nodes, breakers);
    const online = pool.onlineNodeCount ?? nodes.filter((node) => node.active).length;
    const runs = pool.activeRuns ?? nodes.reduce((sum, node) => sum + node.activeSessions, 0);
    const locked = actions.busy !== null;
    const note = { ...uiFont.caption, color: theme.colors.textSecondary };
    const section = { ...uiFont.caption, fontWeight: '600' as const, color: theme.colors.textSecondary };
    const divider = { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: uiSpace.md } as const;

    return (
        <DashboardCard
            testID={`compute-pool-card-${pool.id}`}
            style={{ flexGrow: 1, flexShrink: 1, flexBasis: 440, minWidth: 0, maxWidth: '100%', borderRadius: uiRadius.dialog, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface, padding: uiSpace.lg, gap: uiSpace.md }}
        >
            <View style={{ gap: uiSpace.sm }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: uiSpace.sm }}>
                    <Text style={{ ...uiFont.title, flexShrink: 1, fontWeight: '600', color: theme.colors.text }}>
                        {clusterPoolLabel(pool, t('orgAccess.pools.defaultPool'))}
                    </Text>
                    <PoolChip testID={`compute-pool-health-${pool.id}`} dot tone={HEALTH_TONE[health]} label={t(`orgAccess.poolLive.${health}`)} />
                    {!pool.isDefault && pool.allowFallbackToDefault !== undefined ? (
                        <PoolChip
                            testID={`compute-pool-isolation-${pool.id}`}
                            tone={pool.allowFallbackToDefault ? 'accent' : 'neutral'}
                            icon={pool.allowFallbackToDefault ? 'git-branch-outline' : 'lock-closed-outline'}
                            label={pool.allowFallbackToDefault ? t('orgAccess.pools.overflowOn') : t('orgAccess.pools.strict')}
                        />
                    ) : null}
                    {pool.hardware && pool.hardware.tightNodes > 0 ? (
                        <PoolChip tone="warning" icon="speedometer-outline" label={t('orgAccess.poolLive.tight', { count: pool.hardware.tightNodes })} />
                    ) : null}
                    {pool.extraMemberCount ? (
                        <PoolChip testID={`compute-pool-extra-members-${pool.id}`} tone="accent" icon="person-add-outline" label={t('orgAccess.pools.extraMembers', { count: pool.extraMemberCount })} />
                    ) : null}
                    {pool.driftCount ? (
                        <PoolChip testID={`compute-pool-drift-${pool.id}`} tone="warning" icon="warning-outline" label={t('orgAccess.pools.drift', { count: pool.driftCount })} />
                    ) : null}
                </View>
                <Text style={{ ...note, fontVariant: ['tabular-nums'] }}>
                    {[
                        t('orgAccess.pools.hostsOnline', { active: online, total: nodes.length }),
                        t('orgAccess.poolLive.runs', { value: String(runs) }),
                        pool.memberCount === undefined ? null : t('orgAccess.pools.memberCount', { count: pool.memberCount }),
                    ].filter(Boolean).join(' · ')}
                </Text>
                {pool.isDefault ? (
                    <Text style={note}>{t('orgAccess.pools.defaultHint')}</Text>
                ) : pool.departmentIds.length === 0 ? (
                    <Text style={note}>{t('orgAccess.pools.noDepartments')}</Text>
                ) : (
                    <View testID={`compute-pool-departments-${pool.id}`} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {pool.departmentIds.map((deptId) => (
                            <PoolChip key={deptId} icon="people-outline" label={pool.departmentNames?.find((row) => row.deptId === deptId)?.path ?? deptId} />
                        ))}
                    </View>
                )}
                {canEdit && nodes.length > 0 ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm }}>
                        <SettingsButton
                            testID={`compute-pool-rebalance-${pool.id}`}
                            size="sm"
                            icon="shuffle-outline"
                            label={t('orgAccess.poolLive.rebalance')}
                            loading={actions.busy === `rebalance:${pool.id}`}
                            disabled={locked}
                            onPress={() => void actions.rebalance(pool)}
                        />
                        {breakers.length > 0 ? (
                            <SettingsButton
                                testID={`compute-pool-reset-${pool.id}`}
                                size="sm"
                                icon="flash-outline"
                                label={t('orgAccess.poolLive.resetBreakers')}
                                loading={actions.busy === `reset:${pool.id}`}
                                disabled={locked}
                                onPress={() => void actions.reset(pool.id, breakers)}
                            />
                        ) : null}
                    </View>
                ) : null}
            </View>

            {nodes.length > 0 ? (
                <View style={{ ...divider, gap: uiSpace.md }}>
                    <Text style={section}>{t('orgAccess.poolLive.capacity')}</Text>
                    {pool.engines
                        ? ENGINES.map((engine) => <EngineCapacityRow key={engine} pool={pool} engine={engine} />)
                        : <Text style={note}>{t('orgAccess.poolLive.noCapacity')}</Text>}
                </View>
            ) : null}

            <View style={divider}>
                {nodes.length === 0 ? <Text style={note}>{t('orgAccess.poolLive.noHosts')}</Text> : (
                    <Pressable
                        testID={`compute-pool-nodes-toggle-${pool.id}`}
                        accessibilityRole="button"
                        accessibilityState={{ expanded }}
                        hitSlop={8}
                        onPress={() => setExpanded((open) => !open)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28, borderRadius: uiRadius.tag }}
                    >
                        <Text style={{ ...section, flex: 1 }}>{t('orgAccess.poolLive.hosts', { count: nodes.length })}</Text>
                        <SmoothChevron expanded={expanded} mode="down-up" size={15} color={theme.colors.textSecondary} />
                    </Pressable>
                )}
                <SmoothCollapsible expanded={expanded && nodes.length > 0} unmountWhenCollapsed>
                    <View testID={`compute-pool-nodes-${pool.id}`} style={{ gap: uiSpace.sm, paddingTop: uiSpace.sm }}>
                        {[...nodes].sort((a, b) => Number(b.active) - Number(a.active) || (a.name ?? a.machineId).localeCompare(b.name ?? b.machineId)).map((node) => (
                            <PoolNodeRow key={node.machineId} node={node} slot={pool.subscriptionSlots?.find((slot) => slot.machineId === node.machineId)} pools={pools} breakers={allBreakers} canEdit={canEdit} actions={actions} machineName={machineName} />
                        ))}
                    </View>
                </SmoothCollapsible>
            </View>
        </DashboardCard>
    );
}

/** One engine of a pool: how many separate subscriptions back it and how much of them is left. */
function EngineCapacityRow({ pool, engine }: { pool: ClusterPoolView; engine: SharedMachineEngine }) {
    const { theme } = useUnistyles();
    const metrics = pool.engines?.[engine];
    const absent = !metrics || (metrics.distinctSubscriptionPools === 0 && metrics.trippedNodes === 0);
    const note = { ...uiFont.micro, color: theme.colors.textSecondary };
    const meter = (key: '5h' | '7d', label: string, average: number | null, lowest: number | null) => (
        <PoolMeter
            testID={`compute-pool-quota-${pool.id}-${engine}-${key}`}
            label={label}
            value={average}
            tone={quotaRemainingTone(average)}
            accessibilityLabel={t('orgAccess.poolLive.remaining', { name: `${engineLabel(engine)} ${label}`, value: average === null ? '—' : `${Math.round(average)}%` })}
            // The average hides a subscription about to run out; name it once it differs.
            detail={average !== null && lowest !== null && average - lowest >= 1 ? t('orgAccess.poolLive.lowest', { value: `${Math.round(lowest)}%` }) : undefined}
        />
    );
    return (
        <View testID={`compute-pool-engine-${pool.id}-${engine}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: uiSpace.lg, rowGap: 6, opacity: absent ? 0.55 : 1 }}>
            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <ProviderIcon kind={engine} size={14} />
                    <Text style={{ ...uiFont.bodySm, fontWeight: '600', color: theme.colors.text }}>{engineLabel(engine)}</Text>
                </View>
                <Text style={note}>
                    {absent ? t('orgAccess.poolLive.noCapacity') : `${t('orgAccess.pools.slots', { count: metrics.distinctSubscriptionPools })} · ${t('orgAccess.poolLive.ready', { count: metrics.readyNodes })}`}
                </Text>
                {metrics && metrics.egressLabels.length > 0 ? <Text style={note}>{metrics.egressLabels.join(' · ')}</Text> : null}
                {metrics && metrics.trippedNodes > 0 ? (
                    <View style={{ flexDirection: 'row' }}>
                        <PoolChip testID={`compute-pool-tripped-${pool.id}-${engine}`} tone="danger" icon="flash-outline" label={t('orgAccess.poolLive.tripped', { count: metrics.trippedNodes })} />
                    </View>
                ) : null}
            </View>
            {absent ? null : (
                <View style={{ flexGrow: 2, flexShrink: 1, flexBasis: 210, minWidth: 0, gap: 4 }}>
                    {meter('5h', t('orgAccess.poolLive.window5h'), metrics.avgFiveHourRemainingPct, metrics.minFiveHourRemainingPct)}
                    {meter('7d', t('orgAccess.poolLive.window7d'), metrics.avgSevenDayRemainingPct, metrics.minSevenDayRemainingPct)}
                </View>
            )}
        </View>
    );
}

function PoolNodeRow({ node, slot, pools, breakers: allBreakers, canEdit, actions, machineName }: {
    node: ClusterNodeView;
    slot: ClusterPoolSubscriptionSlotView | undefined;
    pools: readonly ClusterPoolView[];
    breakers: readonly ClusterBreakerView[];
    canEdit: boolean;
    actions: PoolActions;
    machineName: (machineId: string) => string | undefined;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const copy = getV290Copy(getCurrentLanguage());
    const [moving, setMoving] = React.useState(false);
    const breakers = nodeBreakers(node, allBreakers);
    const nameOf = (id: string) => machineName(id) ?? (id === node.machineId ? node.name : null) ?? id.slice(0, 8);
    const egress = presentClusterNodeEgress(node.egress, copy, engineLabel);
    const locked = actions.busy !== null;
    const runs = node.sessionCap ? `${node.activeSessions}/${node.sessionCap}` : String(node.activeSessions);

    return (
        <View testID={`compute-pool-node-${node.machineId}`} style={{ gap: uiSpace.sm, padding: uiSpace.md, borderRadius: uiRadius.card, backgroundColor: colors.subtle }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: uiSpace.sm }}>
                <View
                    accessible
                    accessibilityLabel={node.active ? t('status.online') : t('status.offline')}
                    style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: node.active ? tones.success.fg : colors.idle }}
                />
                <Text style={{ ...uiFont.bodySm, flexShrink: 1, fontWeight: '600', color: theme.colors.text }}>{nameOf(node.machineId)}</Text>
                <Text style={{ ...uiFont.micro, flexGrow: 1, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                    {[node.platform ? PLATFORM_LABEL[node.platform] ?? node.platform : null, t('orgAccess.poolLive.runs', { value: runs })].filter(Boolean).join(' · ')}
                </Text>
                {canEdit && pools.length > 1 ? (
                    <SettingsButton
                        testID={`compute-pool-move-${node.machineId}`}
                        size="sm"
                        variant="ghost"
                        icon="swap-horizontal-outline"
                        label={t('orgAccess.poolLive.move')}
                        loading={actions.busy === `move:${node.machineId}`}
                        disabled={locked}
                        onPress={() => setMoving((open) => !open)}
                    />
                ) : null}
            </View>
            {/* An offline host's last readings are not its state; leave them out. */}
            {node.active ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: uiSpace.lg, rowGap: 4 }}>
                {([['cpu', t('orgAccess.poolLive.cpu'), node.cpuUsagePct], ['memory', t('orgAccess.poolLive.memory'), node.memoryUsedPct]] as const).map(([key, label, value]) => (
                    <View key={key} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0 }}>
                        <PoolMeter testID={`compute-pool-${key}-${node.machineId}`} label={label} value={value} tone={loadTone(value)} />
                    </View>
                ))}
            </View> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {node.active
                    ? <PoolChip testID={`compute-pool-egress-${node.machineId}`} tone={egress.tone} icon="globe-outline" label={[egress.badgeLabel, egress.detail].filter(Boolean).join(' · ')} />
                    : <PoolChip label={t('status.offline')} />}
                {ENGINES.filter((engine) => node.engines.includes(engine)).map((engine) => {
                    const ready = isNodeEngineReady(node, engine, allBreakers);
                    return (
                        <PoolChip
                            key={engine}
                            testID={`compute-pool-node-engine-${node.machineId}-${engine}`}
                            tone={ready ? 'success' : 'neutral'}
                            icon={ready ? 'checkmark-circle-outline' : 'remove-circle-outline'}
                            label={engineLabel(engine)}
                        />
                    );
                })}
            </View>
            {breakers.map((breaker) => {
                const label = describeClusterBreaker(breaker, copy, { machineName: nameOf, engineLabel, now: Date.now() });
                return (
                    <View key={breaker.key} testID={`compute-pool-breaker-${node.machineId}-${breaker.key}`} style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: uiSpace.sm }}>
                        <View style={{ flexShrink: 1 }}><PoolChip tone="danger" icon="flash-outline" label={label} /></View>
                        {canEdit ? (
                            <Pressable
                                testID={`compute-pool-breaker-reset-${node.machineId}-${breaker.key}`}
                                accessibilityRole="button"
                                accessibilityLabel={t('orgAccess.poolLive.resetOne', { name: label })}
                                accessibilityState={{ disabled: locked }}
                                disabled={locked}
                                hitSlop={10}
                                onPress={() => void actions.reset(breaker.key, [breaker])}
                                style={({ pressed }) => ({ borderRadius: uiRadius.tag, paddingHorizontal: 4, opacity: locked ? 0.5 : pressed ? 0.7 : 1 })}
                            >
                                <Text style={{ ...uiFont.micro, fontWeight: '600', color: colors.brandInk }}>{t('orgAccess.poolLive.resetBreakers')}</Text>
                            </Pressable>
                        ) : null}
                    </View>
                );
            })}
            {node.slotBinding ? (
                <SlotBindingSection node={node} binding={node.slotBinding} slot={slot} name={nameOf(node.machineId)} canEdit={canEdit} actions={actions} />
            ) : null}
            <SmoothCollapsible expanded={moving && canEdit} unmountWhenCollapsed>
                <View accessibilityRole="radiogroup" accessibilityLabel={t('orgAccess.poolLive.move')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {pools.map((pool) => {
                        const current = pool.id === node.poolId;
                        const label = clusterPoolLabel(pool, t('orgAccess.pools.defaultPool'));
                        return (
                            <Pressable
                                key={pool.id}
                                testID={`compute-pool-move-${node.machineId}-${pool.id}`}
                                accessibilityRole="radio"
                                accessibilityLabel={label}
                                accessibilityState={{ checked: current, disabled: locked || current }}
                                disabled={locked || current}
                                hitSlop={4}
                                onPress={() => { setMoving(false); void actions.move(node, pool.id, label); }}
                                style={({ pressed }) => ({
                                    maxWidth: '100%',
                                    minHeight: 28,
                                    justifyContent: 'center',
                                    paddingHorizontal: 10,
                                    borderRadius: uiRadius.control,
                                    borderWidth: 1,
                                    borderColor: current ? tones.accent.border : colors.border,
                                    backgroundColor: current ? tones.accent.bg : theme.colors.surface,
                                    opacity: locked ? 0.5 : pressed ? 0.7 : 1,
                                })}
                            >
                                <Text style={{ ...uiFont.caption, fontWeight: '500', color: current ? tones.accent.fg : theme.colors.text }}>{label}</Text>
                            </Pressable>
                        );
                    })}
                </View>
            </SmoothCollapsible>
        </View>
    );
}
