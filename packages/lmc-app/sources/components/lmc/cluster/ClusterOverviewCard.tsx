import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { Typography } from '@/constants/Typography';
import type { ClusterOverviewState } from '@/hooks/useClusterOverview';
import { Modal } from '@/modal';
import { resetClusterBreakers, updateClusterSettings, type ClusterMultiPoolMode } from '@/sync/apiCluster';
import { getCurrentLanguage, t } from '@/text';
import { canEditCluster, describeClusterBreaker, presentClusterNodeEgress, summarizeClusterNodes } from '@/utils/lmc/clusterOverview';
import { SHARED_ENGINE_LABELS } from '@/utils/lmc/machineEngineGrants';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import { usePaneInset } from '../settings/flatSettings';
import { SettingsBadge, SettingsButton, SettingsCard, SettingsSegmentedControl, useSettingsTokens } from '../settings/settingsPrimitives';

/** Cluster health at the top of the Devices pane. Only administrators can change it. */
export function ClusterOverviewCard({
    overview,
    canEdit: isAdmin,
    machineName,
}: {
    overview: ClusterOverviewState;
    canEdit: boolean;
    machineName: (machineId: string) => string;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const inset = usePaneInset();
    const copy = getV290Copy(getCurrentLanguage());
    const [saving, setSaving] = React.useState(false);
    const [resetting, setResetting] = React.useState(false);
    const [pendingRebalance, setPendingRebalance] = React.useState<boolean | null>(null);
    const [pendingMode, setPendingMode] = React.useState<ClusterMultiPoolMode | null>(null);

    if (overview.unavailable || (!overview.view && !overview.failed)) return null;

    const view = overview.view;
    const canEdit = canEditCluster(view, isAdmin);
    const summary = summarizeClusterNodes(view?.nodes ?? []);
    const breakers = view?.breakers ?? [];
    const rebalance = pendingRebalance ?? view?.settings?.rebalanceIdleSessions ?? false;
    // Undefined on servers without multi-pool grants: nothing to show or switch there.
    const routingMode = pendingMode ?? view?.settings?.multiPoolRoutingMode;
    const modeLabel = (mode: ClusterMultiPoolMode) => t(mode === 'best_fit' ? 'orgAccess.multiPool.bestFit' : 'orgAccess.multiPool.primaryFirst');

    const fail = (fallback: string, error: unknown) =>
        Modal.alert(t('common.error'), error instanceof Error ? error.message : fallback);

    const changeRebalance = async (next: boolean) => {
        setSaving(true);
        setPendingRebalance(next);
        try {
            await updateClusterSettings({ rebalanceIdleSessions: next });
            await overview.refresh();
        } catch (error) {
            fail(copy.overview.settingsFailed, error);
        } finally {
            setPendingRebalance(null);
            setSaving(false);
        }
    };

    const changeRoutingMode = async (next: ClusterMultiPoolMode) => {
        if (saving || next === routingMode) return;
        setSaving(true);
        setPendingMode(next);
        try {
            await updateClusterSettings({ multiPoolRoutingMode: next });
            await overview.refresh();
        } catch (error) {
            fail(copy.overview.settingsFailed, error);
        } finally {
            setPendingMode(null);
            setSaving(false);
        }
    };

    const resetBreakers = async () => {
        setResetting(true);
        try {
            await resetClusterBreakers();
            await overview.refresh();
            void import('../Toast').then((m) => m.showToast(copy.overview.resetDone, 'info')).catch(() => {});
        } catch (error) {
            fail(copy.overview.resetFailed, error);
        } finally {
            setResetting(false);
        }
    };

    return (
        <SettingsCard
            testID="devices-cluster-overview"
            style={{ marginHorizontal: inset, marginTop: 6, marginBottom: 4, paddingVertical: 12, paddingHorizontal: 14, gap: 10 }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Ionicons name="git-merge-outline" size={15} color={tokens.accentInk} />
                <Text style={{ flexGrow: 1, flexShrink: 1, fontSize: 13.5, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {copy.overview.title}
                </Text>
                {view && (
                    <SettingsBadge
                        label={copy.overview.nodes(summary.online, summary.total)}
                        tone={summary.online > 0 ? 'success' : 'neutral'}
                    />
                )}
            </View>

            {!view ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <Text style={{ flexShrink: 1, fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                        {copy.overview.loadFailed}
                    </Text>
                    <SettingsButton size="sm" label={copy.overview.retry} icon="refresh-outline" onPress={() => void overview.refresh()} />
                </View>
            ) : (
                <>
                    <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                        {summary.total === 0
                            ? copy.overview.empty
                            : `${copy.overview.activeSessions(summary.activeSessions)} · ${copy.overview.busyRequests(summary.busyRequests)}`}
                    </Text>

                    {view.settings && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                <Text style={{ fontSize: 12.5, lineHeight: 17, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {copy.overview.rebalanceTitle}
                                </Text>
                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                    {canEdit ? copy.overview.rebalanceHint : copy.overview.adminOnly}
                                </Text>
                            </View>
                            <Switch
                                testID="cluster-rebalance-toggle"
                                value={rebalance}
                                disabled={!canEdit || saving}
                                accessibilityLabel={copy.overview.rebalanceTitle}
                                onValueChange={(next: boolean) => void changeRebalance(next)}
                            />
                        </View>
                    )}

                    {routingMode && (
                        <View testID="cluster-routing-mode" style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10, rowGap: 8 }}>
                            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0, gap: 2 }}>
                                <Text style={{ fontSize: 12.5, lineHeight: 17, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {t('orgAccess.multiPool.defaultTitle')}
                                </Text>
                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                    {t(routingMode === 'best_fit' ? 'orgAccess.multiPool.bestFitHint' : 'orgAccess.multiPool.primaryFirstHint')}
                                </Text>
                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                    {t('orgAccess.multiPool.defaultHint')}
                                </Text>
                            </View>
                            {canEdit ? (
                                <View style={{ maxWidth: '100%', minWidth: 0 }}>
                                    <SettingsSegmentedControl<ClusterMultiPoolMode>
                                        testIDPrefix="cluster-routing-mode"
                                        size="sm"
                                        scrollable
                                        value={routingMode}
                                        disabled={saving}
                                        onChange={(next) => void changeRoutingMode(next)}
                                        options={[
                                            { value: 'primary_first', label: modeLabel('primary_first') },
                                            { value: 'best_fit', label: modeLabel('best_fit') },
                                        ]}
                                    />
                                </View>
                            ) : (
                                <SettingsBadge testID="cluster-routing-mode-badge" label={modeLabel(routingMode)} icon="shuffle-outline" />
                            )}
                        </View>
                    )}

                    {view.nodes.some((node) => node.mode === 'cluster' && node.active && node.egress && node.egress.overall !== 'unknown') && (
                        <View
                            testID="cluster-egress-health-list"
                            style={{ gap: 6, borderTopWidth: 1, borderTopColor: tokens.divider, paddingTop: 10 }}
                        >
                            <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {copy.overview.egressTitle}
                            </Text>
                            {view.nodes
                                .filter((node) => node.mode === 'cluster' && node.active && node.egress && node.egress.overall !== 'unknown')
                                .map((node) => {
                                    const pres = presentClusterNodeEgress(node.egress, copy, (eng) => SHARED_ENGINE_LABELS[eng]);
                                    return (
                                        <View
                                            key={node.machineId}
                                            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
                                        >
                                            <View style={{ flexShrink: 1, minWidth: 0, gap: 1 }}>
                                                <Text
                                                    numberOfLines={1}
                                                    style={{ fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.default('semiBold') }}
                                                >
                                                    {machineName(node.machineId)}
                                                </Text>
                                                {pres.detail && (
                                                    <Text style={{ fontSize: 11, lineHeight: 15, color: theme.colors.textSecondary }}>
                                                        {pres.detail}
                                                    </Text>
                                                )}
                                            </View>
                                            <SettingsBadge
                                                label={pres.badgeLabel}
                                                tone={pres.tone}
                                                icon={pres.tone === 'success' ? 'wifi-outline' : pres.tone === 'neutral' ? 'globe-outline' : 'warning-outline'}
                                            />
                                        </View>
                                    );
                                })}
                        </View>
                    )}

                    <View style={{ gap: 6, borderTopWidth: 1, borderTopColor: tokens.divider, paddingTop: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <Text style={{ flexShrink: 1, fontSize: 12, lineHeight: 17, color: breakers.length ? tokens.tones.warning.fg : theme.colors.textSecondary, ...Typography.default(breakers.length ? 'semiBold' : 'regular') }}>
                                {breakers.length ? copy.overview.breakersTitle(breakers.length) : copy.overview.breakersNone}
                            </Text>
                            {breakers.length > 0 && canEdit && (
                                <SettingsButton
                                    testID="cluster-reset-breakers"
                                    size="sm"
                                    label={copy.overview.reset}
                                    icon="refresh-outline"
                                    loading={resetting}
                                    disabled={resetting}
                                    onPress={() => void resetBreakers()}
                                />
                            )}
                        </View>
                        {breakers.map((breaker) => (
                            <Text key={breaker.key} style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                {describeClusterBreaker(breaker, copy, {
                                    machineName,
                                    engineLabel: (engine) => SHARED_ENGINE_LABELS[engine],
                                    now: Date.now(),
                                })}
                            </Text>
                        ))}
                    </View>
                </>
            )}
        </SettingsCard>
    );
}
