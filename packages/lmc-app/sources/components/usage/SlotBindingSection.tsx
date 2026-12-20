import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SettingsButton } from '@/components/lmc/settings/settingsPrimitives';
import { uiFont, uiSpace, uiTones } from '@/components/ui/tokens';
import type { ClusterNodeSlotBindingEvaluation, ClusterPoolSubscriptionSlotView } from '@/sync/apiCluster';
import { t } from '@/text';
import { CLUSTER_ACCESS_ENGINES } from '@/utils/lmc/clusterAccess';
import type { ClusterNodeView } from '@/utils/lmc/clusterOverview';
import { shortFingerprint, slotDriftIssues, type SlotDriftIssue } from '@/utils/lmc/computePoolLive';
import { SHARED_ENGINE_LABELS, type SharedMachineEngine } from '@/utils/lmc/machineEngineGrants';
import type { PoolActions } from './ComputePoolsLivePanel';
import { PoolChip } from './PoolBits';

function issueText(issue: SlotDriftIssue): string {
    if (issue.kind === 'egress_unbound') return t('orgAccess.slotBinding.egressUnbound', { name: issue.expected });
    if (issue.kind === 'egress_mismatch') return t('orgAccess.slotBinding.egressMismatch', { from: issue.expected, to: issue.actual });
    const engine = SHARED_ENGINE_LABELS[issue.engine];
    if (issue.kind === 'account_mismatch') return t('orgAccess.slotBinding.accountMismatch', { engine, from: issue.expected, to: issue.actual });
    if (issue.kind === 'account_missing') return t('orgAccess.slotBinding.accountMissing', { engine, name: issue.expected });
    return issue.hosts.length > 0
        ? t('orgAccess.slotBinding.collisionOn', { engine, host: issue.hosts.join(', ') })
        : t('orgAccess.slotBinding.collision', { engine });
}

/**
 * Which subscription accounts and egress one host runs, whether they are locked, and what has
 * drifted. Administrators lock, re-lock, unlock and switch the drift guard; others read.
 */
export function SlotBindingSection({ node, binding, slot, name, canEdit, actions }: {
    node: ClusterNodeView;
    binding: ClusterNodeSlotBindingEvaluation;
    /** The pool's row for this host, for the quota behind each account. */
    slot: ClusterPoolSubscriptionSlotView | undefined;
    name: string;
    canEdit: boolean;
    actions: PoolActions;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const id = node.machineId;
    const busy = actions.busy !== null;
    const note = { ...uiFont.micro, color: theme.colors.textSecondary };
    const issues = slotDriftIssues(binding);
    const currentEgress = binding.currentEgressName ?? binding.currentEgressId;
    const lockedEgress = binding.lockedEgressName ?? binding.lockedEgressId;
    const showCurrentEgress = !lockedEgress || binding.egressDrift !== 'ok';
    // An installed engine matters first; a host-wide block names the engines it really stops.
    const stopped = CLUSTER_ACCESS_ENGINES.filter((engine) => binding.blockedEngines.includes(engine));
    const installed = stopped.filter((engine) => node.engines.includes(engine));
    const blockedNames = (installed.length > 0 ? installed : stopped).map((engine) => SHARED_ENGINE_LABELS[engine]).join(', ');

    const account = (engine: SharedMachineEngine): string | null => {
        const drift = binding.engineDrifts[engine];
        const label = drift?.accountLabel ?? node.accountLabels?.[engine] ?? slot?.engines[engine]?.accountLabel;
        const fingerprint = drift?.actualPoolId ?? node.subscriptions?.[engine] ?? slot?.engines[engine]?.poolId;
        if (!label && !fingerprint) return null;
        const quota = node.active ? ([
            [t('orgAccess.poolLive.window5h'), slot?.engines[engine]?.fiveHourRemainingPct],
            [t('orgAccess.poolLive.window7d'), slot?.engines[engine]?.sevenDayRemainingPct],
        ] as const).flatMap(([window, left]) => (left == null ? [] : [`${window} ${Math.round(left)}%`])) : [];
        return [
            SHARED_ENGINE_LABELS[engine],
            label ? (fingerprint ? `${label} (${shortFingerprint(fingerprint)})` : label) : shortFingerprint(fingerprint!),
            ...quota,
        ].join(' · ');
    };
    const accounts = CLUSTER_ACCESS_ENGINES.flatMap((engine) => {
        const label = account(engine);
        return label ? [{ engine, label, drifted: binding.engineDrifts[engine]?.status === 'mismatch' || binding.engineDrifts[engine]?.crossEgressCollision === true }] : [];
    });

    return (
        <View testID={`compute-pool-slot-${id}`} style={{ gap: 6, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: uiSpace.sm }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <Text style={{ ...uiFont.micro, flexShrink: 1, fontWeight: '600', color: theme.colors.textSecondary }}>
                    {[t('orgAccess.slotBinding.title'), binding.label].filter(Boolean).join(' · ')}
                </Text>
                <PoolChip
                    testID={`compute-pool-slot-lock-${id}`}
                    tone={binding.locked ? 'success' : 'neutral'}
                    icon={binding.locked ? 'lock-closed-outline' : 'lock-open-outline'}
                    label={binding.locked ? t('orgAccess.slotBinding.locked') : t('orgAccess.slotBinding.unlocked')}
                />
                {binding.driftStatus === 'blocked' ? (
                    <PoolChip
                        testID={`compute-pool-slot-drift-${id}`}
                        tone="danger"
                        icon="hand-left-outline"
                        label={t('orgAccess.slotBinding.blocked', { name: blockedNames })}
                    />
                ) : binding.driftStatus === 'warn' ? (
                    <PoolChip testID={`compute-pool-slot-drift-${id}`} tone="warning" icon="warning-outline" label={t('orgAccess.slotBinding.drifted')} />
                ) : null}
                {binding.enforceDriftGuard && !canEdit ? (
                    <PoolChip testID={`compute-pool-slot-guard-on-${id}`} icon="shield-checkmark-outline" label={t('orgAccess.slotBinding.guardOn')} />
                ) : null}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {lockedEgress ? (
                    <PoolChip testID={`compute-pool-slot-egress-${id}`} icon="lock-closed-outline" label={t('orgAccess.slotBinding.lockedEgress', { name: lockedEgress })} />
                ) : null}
                {showCurrentEgress ? (
                    <PoolChip
                        testID={`compute-pool-slot-current-egress-${id}`}
                        icon="globe-outline"
                        tone={lockedEgress ? 'warning' : 'neutral'}
                        label={currentEgress ? t('orgAccess.slotBinding.currentEgress', { name: currentEgress }) : t('orgAccess.slotBinding.noEgress')}
                    />
                ) : null}
                {accounts.map(({ engine, label, drifted }) => (
                    <PoolChip key={engine} testID={`compute-pool-slot-account-${id}-${engine}`} icon="card-outline" tone={drifted ? 'warning' : 'neutral'} label={label} />
                ))}
            </View>
            {accounts.length === 0 ? <Text style={note}>{t('orgAccess.slotBinding.noAccounts')}</Text> : null}
            {issues.length > 0 ? (
                <View testID={`compute-pool-slot-issues-${id}`} style={{ gap: 2 }}>
                    {issues.map((issue, index) => (
                        <View key={index} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 4 }}>
                            <Ionicons name="alert-circle-outline" size={12} color={tones.warning.fg} style={{ marginTop: 2 }} />
                            <Text style={{ ...uiFont.micro, flex: 1, minWidth: 0, color: tones.warning.fg }}>{issueText(issue)}</Text>
                        </View>
                    ))}
                </View>
            ) : null}
            {canEdit ? (
                <>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: uiSpace.sm }}>
                        <SettingsButton
                            testID={`compute-pool-slot-save-${id}`}
                            size="sm"
                            icon={binding.locked ? 'refresh-outline' : 'lock-closed-outline'}
                            label={binding.locked ? t('orgAccess.slotBinding.update') : t('orgAccess.slotBinding.lock')}
                            loading={actions.busy === `bind:${id}`}
                            // Locking records what runs now; an offline host only has old readings.
                            disabled={busy || !node.active}
                            onPress={() => void actions.lockSlot(id)}
                        />
                        {binding.locked || binding.enforceDriftGuard ? (
                            <SettingsButton
                                testID={`compute-pool-slot-unlock-${id}`}
                                size="sm"
                                variant="ghost"
                                icon="lock-open-outline"
                                label={t('orgAccess.slotBinding.unlock')}
                                loading={actions.busy === `unbind:${id}`}
                                disabled={busy}
                                onPress={() => void actions.unlockSlot(id, name)}
                            />
                        ) : null}
                        {!node.active ? <Text style={{ ...note, flexShrink: 1 }}>{t('orgAccess.slotBinding.offline')}</Text> : null}
                    </View>
                    {binding.locked || binding.enforceDriftGuard ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.md }}>
                            <View style={{ flex: 1, minWidth: 0 }}>
                                <Text style={{ ...uiFont.caption, color: theme.colors.text }}>{t('orgAccess.slotBinding.guard')}</Text>
                                <Text style={note}>{t('orgAccess.slotBinding.guardHint')}</Text>
                            </View>
                            <Switch
                                testID={`compute-pool-slot-guard-${id}`}
                                accessibilityLabel={t('orgAccess.slotBinding.guard')}
                                value={binding.enforceDriftGuard}
                                disabled={busy}
                                onValueChange={(next: boolean) => void actions.setDriftGuard(id, next)}
                            />
                        </View>
                    ) : null}
                </>
            ) : null}
        </View>
    );
}
