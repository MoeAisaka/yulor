import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { createClusterPool, deleteClusterPool, updateClusterPool, type ClusterMultiPoolMode } from '@/sync/apiCluster';
import { dingtalkDepartments, syncDingtalkDepartments, type DingtalkDepartmentRow } from '@/sync/apiDingtalk';
import { t } from '@/text';
import {
    CLUSTER_POOL_NAME_MAX,
    clusterPoolLabel,
    countPoolMachines,
    departmentPoolOwner,
    sameDepartmentIds,
    toggleClusterPoolDepartment,
    validateClusterPoolName,
    type ClusterPoolNameProblem,
    type ClusterPoolView,
} from '@/utils/lmc/clusterPools';
import type { AuthorizedPoolView } from '@/utils/lmc/clusterOverview';
import { poolSubscriptionSlots } from '@/utils/lmc/computePoolLive';
import { usePaneInset } from '../settings/flatSettings';
import { SettingsBadge, SettingsButton, SettingsCard, useSettingsTokens } from '../settings/settingsPrimitives';

const nameProblemText = (problem: ClusterPoolNameProblem): string =>
    problem === 'empty' ? t('orgAccess.pools.nameEmpty')
        : problem === 'too_long' ? t('orgAccess.pools.nameTooLong', { max: CLUSTER_POOL_NAME_MAX })
            : t('orgAccess.pools.nameDuplicate');

type Editing = { kind: 'create' } | { kind: 'rename'; poolId: string } | { kind: 'bind'; poolId: string } | null;

/**
 * Named compute pools in the Devices pane: the default pool plus custom ones, each
 * with its capacity, bound DingTalk departments and emergency overflow. Administrators
 * create, rename, bind, switch overflow and delete; co-administrators read.
 */
export function ClusterPoolsCard({
    pools,
    nodes,
    canEdit,
    onChanged,
}: {
    pools: readonly ClusterPoolView[];
    nodes: ReadonlyArray<{ poolId: string }>;
    canEdit: boolean;
    onChanged: () => Promise<void> | void;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const inset = usePaneInset();
    const [editing, setEditing] = React.useState<Editing>(null);
    const [name, setName] = React.useState('');
    const [draftDepts, setDraftDepts] = React.useState<string[]>([]);
    const [departments, setDepartments] = React.useState<DingtalkDepartmentRow[] | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const [syncing, setSyncing] = React.useState(false);
    /** The overflow choice being saved, shown at once and dropped when the overview answers. */
    const [pendingOverflow, setPendingOverflow] = React.useState<{ poolId: string; value: boolean } | null>(null);

    if (pools.length === 0) return null;

    const defaultLabel = t('orgAccess.pools.defaultPool');
    const toast = (message: string) =>
        void import('../Toast').then((m) => m.showToast(message, 'info')).catch(() => {});
    const deptName = (pool: ClusterPoolView, deptId: string) => {
        const found = departments?.find((row) => row.deptId === deptId) ?? pool.departmentNames?.find((row) => row.deptId === deptId);
        return found ? found.path || found.name : deptId;
    };
    const close = () => { setEditing(null); setName(''); setDraftDepts([]); setError(''); };

    const run = async (work: () => Promise<unknown>, done?: string) => {
        setBusy(true);
        setError('');
        try {
            await work();
            await onChanged();
            close();
            void import('../Toast').then((m) => m.showToast(done ?? t('orgAccess.pools.saved'), 'info')).catch(() => {});
        } catch (e) {
            setError(e instanceof Error ? e.message : t('orgAccess.pools.saveFailed'));
        } finally {
            setBusy(false);
        }
    };

    const loadDepartments = async () => {
        if (departments) return;
        try {
            setDepartments((await dingtalkDepartments()).departments ?? []);
        } catch (e) {
            setDepartments([]);
            setError(e instanceof Error ? e.message : t('orgAccess.department.loadFailed'));
        }
    };

    /** Re-reads the organization tree; the picker updates in place and the draft selection stays. */
    const syncDepartments = async () => {
        setSyncing(true);
        setError('');
        try {
            const res = await syncDingtalkDepartments();
            if (Array.isArray(res.departments)) setDepartments(res.departments);
            if (res.syncedCount === 0 && !res.complete) setError(t('orgAccess.pools.syncFailed'));
            else toast(t(res.complete && !res.truncated ? 'orgAccess.pools.syncDone' : 'orgAccess.pools.syncPartial', { count: res.syncedCount }));
        } catch (e) {
            setError(e instanceof Error ? e.message : t('orgAccess.pools.syncFailed'));
        } finally {
            setSyncing(false);
        }
    };

    const changeOverflow = async (pool: ClusterPoolView, value: boolean) => {
        setBusy(true);
        setError('');
        setPendingOverflow({ poolId: pool.id, value });
        try {
            await updateClusterPool(pool.id, { allowFallbackToDefault: value });
            await onChanged();
            toast(t('orgAccess.pools.saved'));
        } catch (e) {
            setError(e instanceof Error ? e.message : t('orgAccess.pools.saveFailed'));
        } finally {
            setPendingOverflow(null);
            setBusy(false);
        }
    };

    const submitName = () => {
        if (!editing || editing.kind === 'bind') return;
        const problem = validateClusterPoolName(name, pools, editing.kind === 'rename' ? editing.poolId : undefined);
        if (problem) { setError(nameProblemText(problem)); return; }
        const trimmed = name.trim();
        void run(() => editing.kind === 'create'
            ? createClusterPool({ name: trimmed })
            : updateClusterPool(editing.poolId, { name: trimmed }));
    };

    const remove = async (pool: ClusterPoolView) => {
        const ok = await Modal.confirm(
            t('orgAccess.pools.deleteConfirmTitle'),
            t('orgAccess.pools.deleteConfirmBody', { name: pool.name }),
            { cancelText: t('common.cancel'), confirmText: t('common.delete'), destructive: true },
        );
        if (!ok) return;
        setBusy(true);
        setError('');
        try {
            const res = await deleteClusterPool(pool.id);
            await onChanged();
            close();
            const moved = res.reassignedMachineIds?.length ?? 0;
            void import('../Toast').then((m) => m.showToast(t('orgAccess.pools.deleted', { count: moved }), 'info')).catch(() => {});
        } catch (e) {
            setError(e instanceof Error ? e.message : t('orgAccess.pools.saveFailed'));
        } finally {
            setBusy(false);
        }
    };

    const body = { fontSize: 13, lineHeight: 18, color: theme.colors.text };
    const note = { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary };
    const nameInput = (testID: string) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <TextInput
                testID={testID}
                accessibilityLabel={t('orgAccess.pools.namePlaceholder')}
                value={name}
                onChangeText={(value) => { setName(value); setError(''); }}
                onSubmitEditing={submitName}
                editable={!busy}
                autoFocus
                maxLength={CLUSTER_POOL_NAME_MAX}
                placeholder={t('orgAccess.pools.namePlaceholder')}
                placeholderTextColor={theme.colors.textSecondary}
                style={{
                    flexGrow: 1,
                    flexShrink: 1,
                    flexBasis: 180,
                    minWidth: 0,
                    height: 34,
                    paddingHorizontal: 10,
                    borderRadius: tokens.radius.control,
                    borderWidth: 1,
                    borderColor: tokens.borderStrong,
                    backgroundColor: tokens.inputBg,
                    color: theme.colors.text,
                    fontSize: 13,
                }}
            />
            <SettingsButton testID={`${testID}-save`} size="sm" variant="primary" label={t('common.save')} loading={busy} disabled={busy || !name.trim()} onPress={submitName} />
            <SettingsButton size="sm" variant="ghost" label={t('common.cancel')} disabled={busy} onPress={close} />
        </View>
    );

    return (
        <SettingsCard
            testID="devices-cluster-pools"
            style={{ marginHorizontal: inset, marginTop: 6, marginBottom: 4, paddingVertical: 12, paddingHorizontal: 14, gap: 10 }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Ionicons name="layers-outline" size={15} color={tokens.accentInk} />
                <Text style={{ flexGrow: 1, flexShrink: 1, fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {t('orgAccess.pools.title')}
                </Text>
                {canEdit && editing?.kind !== 'create' ? (
                    <SettingsButton
                        testID="cluster-pool-create"
                        size="sm"
                        icon="add"
                        label={t('orgAccess.pools.create')}
                        disabled={busy}
                        onPress={() => { setEditing({ kind: 'create' }); setName(''); setError(''); }}
                    />
                ) : null}
            </View>
            <Text style={note}>{canEdit ? t('orgAccess.pools.hint') : t('orgAccess.pools.adminOnly')}</Text>

            {editing?.kind === 'create' ? nameInput('cluster-pool-create-name') : null}
            {error ? (
                <Text testID="cluster-pool-error" accessibilityLiveRegion="polite" style={{ ...note, color: tokens.tones.danger.fg }}>{error}</Text>
            ) : null}

            {pools.map((pool) => {
                const renaming = editing?.kind === 'rename' && editing.poolId === pool.id;
                const binding = editing?.kind === 'bind' && editing.poolId === pool.id;
                const machines = countPoolMachines(pool, nodes);
                const slots = poolSubscriptionSlots(pool);
                // Undefined on servers that predate overflow: nothing to show or switch there.
                const overflow = pendingOverflow?.poolId === pool.id ? pendingOverflow.value : pool.allowFallbackToDefault;
                return (
                    <View
                        key={pool.id}
                        testID={`cluster-pool-${pool.id}`}
                        style={{ gap: 8, borderTopWidth: 1, borderTopColor: tokens.divider, paddingTop: 10 }}
                    >
                        {renaming ? nameInput(`cluster-pool-rename-${pool.id}`) : (
                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                <Text numberOfLines={1} style={{ ...body, flexShrink: 1, minWidth: 0, ...Typography.default('semiBold') }}>
                                    {clusterPoolLabel(pool, defaultLabel)}
                                </Text>
                                <SettingsBadge
                                    testID={`cluster-pool-hosts-${pool.id}`}
                                    label={pool.onlineNodeCount === undefined
                                        ? t('orgAccess.pools.machines', { count: machines })
                                        : t('orgAccess.pools.hostsOnline', { active: pool.onlineNodeCount, total: machines })}
                                    tone={machines > 0 ? 'accent' : 'neutral'}
                                    icon="hardware-chip-outline"
                                />
                                {pool.memberCount !== undefined ? (
                                    <SettingsBadge testID={`cluster-pool-members-${pool.id}`} label={t('orgAccess.pools.memberCount', { count: pool.memberCount })} icon="people-outline" />
                                ) : null}
                                {pool.extraMemberCount ? (
                                    <SettingsBadge testID={`cluster-pool-extra-members-${pool.id}`} label={t('orgAccess.pools.extraMembers', { count: pool.extraMemberCount })} tone="accent" icon="person-add-outline" />
                                ) : null}
                                {slots !== null ? (
                                    <SettingsBadge testID={`cluster-pool-slots-${pool.id}`} label={t('orgAccess.pools.slots', { count: slots })} icon="card-outline" />
                                ) : null}
                                {pool.driftCount ? (
                                    <SettingsBadge testID={`cluster-pool-drift-${pool.id}`} label={t('orgAccess.pools.drift', { count: pool.driftCount })} tone="warning" icon="warning-outline" />
                                ) : null}
                                {!pool.isDefault && overflow !== undefined && (overflow || !canEdit) ? (
                                    <SettingsBadge
                                        testID={`cluster-pool-overflow-badge-${pool.id}`}
                                        label={overflow ? t('orgAccess.pools.overflowOn') : t('orgAccess.pools.strict')}
                                        tone={overflow ? 'accent' : 'neutral'}
                                        icon={overflow ? 'git-branch-outline' : 'lock-closed-outline'}
                                    />
                                ) : null}
                                <View style={{ flexGrow: 1 }} />
                                {canEdit && !pool.isDefault ? (
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1, maxWidth: '100%', gap: 6 }}>
                                        <SettingsButton
                                            testID={`cluster-pool-rename-btn-${pool.id}`}
                                            size="sm"
                                            variant="ghost"
                                            icon="create-outline"
                                            label={t('common.rename')}
                                            disabled={busy}
                                            onPress={() => { setEditing({ kind: 'rename', poolId: pool.id }); setName(pool.name); setError(''); }}
                                        />
                                        <SettingsButton
                                            testID={`cluster-pool-bind-btn-${pool.id}`}
                                            size="sm"
                                            variant="ghost"
                                            icon="git-network-outline"
                                            label={t('orgAccess.pools.bind')}
                                            disabled={busy}
                                            onPress={() => {
                                                setEditing({ kind: 'bind', poolId: pool.id });
                                                setDraftDepts([...pool.departmentIds]);
                                                setError('');
                                                void loadDepartments();
                                            }}
                                        />
                                        <SettingsButton
                                            testID={`cluster-pool-delete-btn-${pool.id}`}
                                            size="sm"
                                            variant="danger"
                                            icon="trash-outline"
                                            label={t('common.delete')}
                                            disabled={busy}
                                            onPress={() => void remove(pool)}
                                        />
                                    </View>
                                ) : null}
                            </View>
                        )}

                        {pool.isDefault ? (
                            <Text style={note}>{t('orgAccess.pools.defaultHint')}</Text>
                        ) : binding ? (
                            <View style={{ gap: 8 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                    <Text style={{ ...note, flexShrink: 1 }}>{t('orgAccess.pools.bindHint')}</Text>
                                    <SettingsButton
                                        testID={`cluster-pool-sync-departments-${pool.id}`}
                                        size="sm"
                                        icon="sync-outline"
                                        label={t('orgAccess.pools.syncDepartments')}
                                        loading={syncing}
                                        disabled={busy || syncing}
                                        onPress={() => void syncDepartments()}
                                    />
                                </View>
                                {departments === null ? (
                                    <Text style={note}>{t('common.loading')}</Text>
                                ) : departments.length === 0 ? (
                                    <Text style={note}>{t('orgAccess.department.empty')}</Text>
                                ) : (
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                        {[...departments].sort((a, b) => (a.path || a.name).localeCompare(b.path || b.name)).map((row) => {
                                            const selected = draftDepts.includes(row.deptId);
                                            const owner = departmentPoolOwner(pools, row.deptId, pool.id);
                                            const locked = busy || Boolean(owner);
                                            return (
                                                <Pressable
                                                    key={row.deptId}
                                                    testID={`cluster-pool-dept-${pool.id}-${row.deptId}`}
                                                    accessibilityRole="checkbox"
                                                    accessibilityLabel={row.path || row.name}
                                                    accessibilityState={{ checked: selected, disabled: locked }}
                                                    disabled={locked}
                                                    hitSlop={4}
                                                    onPress={() => setDraftDepts((current) => toggleClusterPoolDepartment(current, row.deptId, pools, pool.id))}
                                                    style={({ pressed }) => ({
                                                        flexDirection: 'row',
                                                        alignItems: 'center',
                                                        gap: 5,
                                                        maxWidth: '100%',
                                                        minHeight: 28,
                                                        paddingHorizontal: 9,
                                                        paddingVertical: 4,
                                                        borderRadius: tokens.radius.control,
                                                        borderWidth: 1,
                                                        borderColor: selected ? tokens.tones.accent.border : tokens.border,
                                                        backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
                                                        opacity: owner ? 0.5 : pressed ? 0.7 : 1,
                                                    })}
                                                >
                                                    <Ionicons
                                                        name={selected ? 'checkbox' : 'square-outline'}
                                                        size={13}
                                                        color={selected ? tokens.accentInk : theme.colors.textSecondary}
                                                    />
                                                    <Text style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, color: selected ? tokens.accentInk : theme.colors.text }}>
                                                        {owner
                                                            ? `${row.path || row.name} · ${t('orgAccess.pools.boundElsewhere', { name: owner.name })}`
                                                            : `${row.path || row.name} · ${t('orgAccess.department.memberCount', { count: row.memberCount ?? 0 })}`}
                                                    </Text>
                                                </Pressable>
                                            );
                                        })}
                                    </View>
                                )}
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                    <SettingsButton
                                        testID={`cluster-pool-bind-save-${pool.id}`}
                                        size="sm"
                                        variant="primary"
                                        label={t('common.save')}
                                        loading={busy}
                                        disabled={busy || sameDepartmentIds(draftDepts, pool.departmentIds)}
                                        onPress={() => void run(() => updateClusterPool(pool.id, { departmentIds: draftDepts }))}
                                    />
                                    <SettingsButton size="sm" variant="ghost" label={t('common.cancel')} disabled={busy} onPress={close} />
                                </View>
                            </View>
                        ) : pool.departmentIds.length === 0 ? (
                            <Text style={note}>{t('orgAccess.pools.noDepartments')}</Text>
                        ) : (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {pool.departmentIds.map((deptId) => (
                                    <SettingsBadge key={deptId} label={deptName(pool, deptId)} tone="neutral" icon="people-outline" />
                                ))}
                            </View>
                        )}

                        {canEdit && !pool.isDefault && overflow !== undefined ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                <View style={{ flex: 1, minWidth: 0 }}>
                                    <Text style={body}>{t('orgAccess.pools.overflow')}</Text>
                                    <Text style={note}>{t('orgAccess.pools.overflowHint')}</Text>
                                </View>
                                <Switch
                                    testID={`cluster-pool-overflow-${pool.id}`}
                                    accessibilityLabel={t('orgAccess.pools.overflow')}
                                    value={overflow}
                                    disabled={busy}
                                    onValueChange={(value) => void changeOverflow(pool, value)}
                                />
                            </View>
                        ) : null}
                    </View>
                );
            })}
        </SettingsCard>
    );
}

/** What a member sees: the pool their cluster sessions are scheduled in, and any extra ones granted to them. */
export function MemberClusterPoolCard({ pool: reportedPool, authorizedPools = [], multiPoolMode }: {
    pool: { id: string; name: string } | null;
    /** Absent on older servers; primary first. */
    authorizedPools?: readonly AuthorizedPoolView[];
    multiPoolMode?: ClusterMultiPoolMode;
}) {
    const pool = authorizedPools.find((item) => item.isPrimary) ?? reportedPool;
    const extras = authorizedPools.filter((item) => item.id !== pool?.id);
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const inset = usePaneInset();
    if (!pool) return null;
    return (
        <SettingsCard
            testID="devices-member-cluster-pool"
            style={{ marginHorizontal: inset, marginTop: 10, marginBottom: 4, paddingVertical: 12, paddingHorizontal: 14, gap: 4 }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Ionicons name="layers-outline" size={15} color={tokens.accentInk} />
                <Text style={{ flexGrow: 1, flexShrink: 1, fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {t('orgAccess.pools.yourPool')}
                </Text>
                <SettingsBadge
                    testID="devices-member-cluster-pool-badge"
                    label={clusterPoolLabel(pool, t('orgAccess.pools.defaultPool'))}
                    tone="accent"
                    icon="layers-outline"
                />
            </View>
            {extras.length > 0 ? (
                <View testID="devices-member-extra-pools" style={{ gap: 6, paddingVertical: 4 }}>
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{t('orgAccess.multiPool.extraLabel')}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {extras.map((item) => <SettingsBadge key={item.id} label={clusterPoolLabel(item, t('orgAccess.pools.defaultPool'))} icon="layers-outline" />)}
                    </View>
                </View>
            ) : null}
            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                {extras.length === 0
                    ? t('orgAccess.pools.yourPoolHint')
                    : t(multiPoolMode === 'best_fit' ? 'orgAccess.multiPool.bestFitHint' : 'orgAccess.multiPool.primaryFirstHint')}
            </Text>
        </SettingsCard>
    );
}
