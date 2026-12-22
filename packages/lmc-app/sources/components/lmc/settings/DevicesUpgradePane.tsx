import { openMachineDetails } from '@/components/lmc/MachineDialog';
import { openWorkspaceDirDialog } from '@/components/lmc/WorkspaceDirDialog';
import { formatConcurrencySummary, openConcurrencySettingsDialog } from '@/components/lmc/ConcurrencySettingsDialog';
import { openAdminMachineSessionsDialog } from '@/components/lmc/AdminMachineSessionsDialog';
import { openLanSshGuide } from '@/components/lmc/lazyDialogs';
import { YulorTierCard } from '@/components/lmc/YulorTierCard';
import { openHostNetworkEnvDialog } from '@/components/lmc/HostNetworkEnvDialog';
import { openAgyStorageMaintenanceDialog } from '@/components/lmc/AgyStorageMaintenanceDialog';
import { openTrafficEgressManageDialog } from '@/components/lmc/settings/TrafficEgressManageDialog';
import { OnboardingWorkbench } from '@/components/lmc/OnboardingWorkbench';
import { DeviceCliAuthRows } from '@/components/lmc/DeviceCliAuthSection';
import * as React from 'react';
import { ActivityIndicator, Platform, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { usePaneInset } from './flatSettings';
import { useTabPanel } from '@/hooks/useTabPanel';
import { Switch } from '@/components/Switch';
import { Typography } from '@/constants/Typography';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { RuntimeUpdatesRows } from '@/components/RuntimeUpdatesPanel';
import { Modal } from '@/modal';
import {
    fetchStaleRefreshStatus,
    runStaleRefreshNow,
    updateStaleRefreshSchedule,
    type StaleRefreshScope,
    type StaleRefreshStatusView,
} from '@/sync/adminOpsApi';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { fetchMachineRoles, updateMachineRole, type MachineDeviceRole } from '@/sync/apiAccounts';
import {
    bindMachineTrafficEgress,
    type MachineTrafficEgressBinding,
    type TrafficEgressMode,
    type TrafficEgressProfile,
} from '@/sync/apiTrafficEgress';
import { useTrafficEgresses } from '@/sync/useTrafficEgresses';
import { useAllMachines, useSetting } from '@/sync/storage';
import { updateClusterMachinePool, updateClusterMachineTags, updateMachineClusterMode, type MachineClusterMode } from '@/sync/apiCluster';
import { formatMachineRevocationDrainNotice } from '@/utils/lmc/sessionDrainCopy';
import { useClusterOverview } from '@/hooks/useClusterOverview';
import { ClusterOverviewCard } from '@/components/lmc/cluster/ClusterOverviewCard';
import { canEditCluster } from '@/utils/lmc/clusterOverview';
import { ClusterMachineTagsRow } from '@/components/lmc/cluster/ClusterMachineTagsRow';
import { ClusterMachinePoolRow } from '@/components/lmc/cluster/ClusterMachinePoolRow';
import { ClusterPoolsCard, MemberClusterPoolCard } from '@/components/lmc/cluster/ClusterPoolsCard';
import { DEFAULT_CLUSTER_POOL_ID, type ClusterPoolView } from '@/utils/lmc/clusterPools';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import { presentClusterNodeEgress, type ClusterNodeEgressView } from '@/utils/lmc/clusterOverview';
import { SHARED_ENGINE_LABELS } from '@/utils/lmc/machineEngineGrants';
import { machineStopDaemon } from '@/sync/ops';
import { sync } from '@/sync/sync';
import { getServerUrl } from '@/sync/serverConfig';
import { useConnectTerminal } from '@/hooks/useConnectTerminal';
import type { Machine } from '@/sync/storageTypes';
import { machineAgentVersion, machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { summarizeMachineCliAccounts } from '@/sync/quotaDisplay';
import { useSettingsNavigation } from './settingsNavigation';
import { PlatformNoticeAdminSection } from './PlatformNoticeAdminSection';
import { ServerHealthCard } from './ServerHealthCard';
import { VoiceAdminCard } from '@/components/lmc/VoiceAdminCard';
import {
    SettingsBadge,
    SettingsButton,
    SettingsCard,
    SettingsRowIcon,
    SettingsSegmentedControl,
    formatMachineRoleLabel,
    isPortableRole,
    machineRoleIcon,
    machineRoleTone,
    useSettingsTokens,
} from './settingsPrimitives';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';

/** Indent container for nested rows belonging to the device above them, keeping row hotspot padding symmetric. */
const NESTED_GROUP = { paddingLeft: 16 } as const;

/** The administrator's device page, split so each job has its own screen. */
type DevicesTab = 'compute' | 'network' | 'ops';
const DEVICES_TABS: readonly DevicesTab[] = ['compute', 'network', 'ops'];

const DEVICE_ROLE_OPTIONS = (zh: boolean): ReadonlyArray<{
    value: MachineDeviceRole;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
}> => [
    { value: 'personal', label: zh ? '个人机' : 'Personal', icon: 'person-outline' },
    { value: 'work', label: zh ? '工作机' : 'Work', icon: 'briefcase-outline' },
    { value: 'shared', label: zh ? '共用' : 'Shared', icon: 'people-outline' },
];

/**
 * Devices, roles, and runtime management.
 *
 * One concise row per paired machine showing online state, version, CLI auth
 * summary, and customizable device role (personal / work / shared). Expanding
 * reveals role switching, workspace, concurrency, managed upgrades, and tools.
 */
export function DevicesUpgradePane({ onNavigate }: { onNavigate?: () => void }) {
    const inset = usePaneInset();
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const settingsNav = useSettingsNavigation();
    const currentAccount = useCurrentLmcAccount();
    const canManageDevices = currentAccount.canManageDevices;
    const canManageHostNetwork = canManageDevices;
    const zh = isChineseLanguage(getCurrentLanguage());
    const machines = useAllMachines({ includeOffline: true });
    const preferredMachineId = React.useMemo(
        () => machines.find((m) => m.active)?.id ?? machines[0]?.id,
        [machines],
    );
    const { connectTerminal, isLoading: pairing } = useConnectTerminal();
    const [open, setOpen] = React.useState<string | null>(null);
    const tabPanel = useTabPanel<DevicesTab>('compute', DEVICES_TABS);
    const tab = tabPanel.tab;
    const [rolesMap, setRolesMap] = React.useState<Record<string, MachineDeviceRole>>({});
    const [savingRoleId, setSavingRoleId] = React.useState<string | null>(null);
    const [savingEgressMachineId, setSavingEgressMachineId] = React.useState<string | null>(null);
    const {
        egresses: trafficEgresses,
        bindings: egressBindings,
        egressById,
        refresh: refreshEgresses,
    } = useTrafficEgresses(canManageDevices);

    // Co-administrators cannot manage devices here but may read cluster health.
    // Members with cluster access read it once, for the pool their sessions are scheduled in.
    const canReadClusterHealth = canManageDevices || currentAccount.isCoAdmin;
    const memberHasCluster = !canReadClusterHealth && currentAccount.effectivePolicy?.clusterAccess?.enabled === true;
    const clusterOverview = useClusterOverview(canReadClusterHealth || memberHasCluster, canReadClusterHealth ? 20_000 : undefined);
    const [savingPoolId, setSavingPoolId] = React.useState<string | null>(null);
    const [modeOverrides, setModeOverrides] = React.useState<Record<string, MachineClusterMode>>({});
    const [savingModeId, setSavingModeId] = React.useState<string | null>(null);
    const [savingTagsId, setSavingTagsId] = React.useState<string | null>(null);
    const clusterModes = React.useMemo(() => {
        const modes: Record<string, MachineClusterMode> = {};
        for (const node of clusterOverview.view?.nodes ?? []) modes[node.machineId] = node.mode;
        return { ...modes, ...modeOverrides };
    }, [clusterOverview.view, modeOverrides]);
    const refreshClusterOverview = clusterOverview.refresh;

    const handleClusterModeChange = React.useCallback(async (machineId: string, mode: MachineClusterMode) => {
        setSavingModeId(machineId);
        setModeOverrides((current) => ({ ...current, [machineId]: mode }));
        try {
            const modeRes = await updateMachineClusterMode(machineId, mode);
            await refreshClusterOverview();
            await sync.refreshMachines().catch(() => {});
            setModeOverrides(({ [machineId]: _saved, ...rest }) => ({ ...rest, [machineId]: mode }));
            const drainToast = formatMachineRevocationDrainNotice(modeRes?.drainSummary);
            if (drainToast) {
                void import('../Toast').then((m) => m.showToast(drainToast, 'info')).catch(() => {});
            }
        } catch (err) {
            setModeOverrides(({ [machineId]: _failed, ...rest }) => rest);
            Modal.alert(
                t('common.error'),
                err instanceof Error ? err.message : getV290Copy(getCurrentLanguage()).mode.saveFailed,
            );
        } finally {
            setSavingModeId((cur) => (cur === machineId ? null : cur));
        }
    }, [refreshClusterOverview]);

    /** Persists the full tag list; the chips re-read the refreshed overview, so a failure changes nothing. */
    const handleClusterTagsChange = React.useCallback(async (machineId: string, tags: string[]): Promise<boolean> => {
        setSavingTagsId(machineId);
        try {
            await updateClusterMachineTags(machineId, tags);
            await refreshClusterOverview();
            return true;
        } catch (err) {
            Modal.alert(
                t('common.error'),
                err instanceof Error ? err.message : (zh ? '保存网络亲和标签失败' : 'Failed to save affinity tags'),
            );
            return false;
        } finally {
            setSavingTagsId((cur) => (cur === machineId ? null : cur));
        }
    }, [refreshClusterOverview, zh]);

    /** Moves one host into a pool; the selector re-reads the refreshed overview, so a failure changes nothing. */
    const handleClusterPoolChange = React.useCallback(async (machineId: string, poolId: string) => {
        setSavingPoolId(machineId);
        try {
            await updateClusterMachinePool(machineId, poolId);
            await refreshClusterOverview();
        } catch (err) {
            Modal.alert(t('common.error'), err instanceof Error ? err.message : t('orgAccess.pools.saveFailed'));
        } finally {
            setSavingPoolId((cur) => (cur === machineId ? null : cur));
        }
    }, [refreshClusterOverview]);

    const boundCountByEgressId = React.useMemo(() => {
        const counts: Record<string, number> = {};
        for (const binding of Object.values(egressBindings)) {
            counts[binding.egressId] = (counts[binding.egressId] ?? 0) + 1;
        }
        return counts;
    }, [egressBindings]);

    const handleBindEgress = React.useCallback(async (machineId: string, egressId: string | null) => {
        setSavingEgressMachineId(machineId);
        try {
            const res = await bindMachineTrafficEgress(machineId, egressId, true);
            await refreshEgresses();
            const toastText = res.applyResult?.detail
                || (egressId ? (zh ? '已更新流量出口绑定' : 'Traffic egress updated') : (zh ? '已解除流量出口绑定' : 'Traffic egress unbound'));
            const toastKind = res.applyResult?.status === 'failed' ? 'error' : 'info';
            void import('../Toast').then((m) => m.showToast(toastText, toastKind)).catch(() => {});
        } catch (err) {
            Modal.alert(
                t('common.error'),
                err instanceof Error ? err.message : (zh ? '更新流量出口绑定失败，请重试' : 'Failed to bind traffic egress.'),
            );
        } finally {
            setSavingEgressMachineId((cur) => (cur === machineId ? null : cur));
        }
    }, [refreshEgresses, zh]);

    React.useEffect(() => {
        if (!canManageDevices) return;
        let alive = true;
        void fetchMachineRoles()
            .then((res) => {
                if (alive && res?.roles) {
                    setRolesMap(res.roles);
                }
            })
            .catch(() => {});
        return () => {
            alive = false;
        };
    }, [canManageDevices, machines.length]);

    const handleRoleChange = React.useCallback(async (machineId: string, nextRole: MachineDeviceRole) => {
        const previous = rolesMap[machineId] ?? 'personal';
        setRolesMap((prev) => ({ ...prev, [machineId]: nextRole }));
        setSavingRoleId(machineId);
        try {
            const res = await updateMachineRole(machineId, nextRole);
            setRolesMap((prev) => ({ ...prev, [machineId]: res.role }));
            void import('../Toast').then((m) =>
                m.showToast(
                    zh
                        ? `已切换为「${formatMachineRoleLabel(res.role, true)}」${isPortableRole(res.role) ? ' · 成员 SSH 绑定将自动跨机同步' : ''}`
                        : `Switched to ${formatMachineRoleLabel(res.role, false)}${isPortableRole(res.role) ? ' · portable SSH sync enabled' : ''}`,
                    'info',
                ),
            ).catch(() => {});
        } catch (err) {
            setRolesMap((prev) => ({ ...prev, [machineId]: previous }));
            Modal.alert(
                t('common.error'),
                err instanceof Error ? err.message : (zh ? '更新设备用途失败，请重试' : 'Failed to update device role.'),
            );
        } finally {
            setSavingRoleId((cur) => (cur === machineId ? null : cur));
        }
    }, [rolesMap, zh]);

    const onlineCount = machines.filter((m) => m.active).length;
    const portableCount = machines.filter((m) => isPortableRole(rolesMap[m.id])).length;
    const versions = Array.from(new Set(machines.map((m) => machineAgentVersion(m)).filter(Boolean))) as string[];

    const copyQuickConnect = React.useCallback(async () => {
        const cmd = `yulor connect ${getServerUrl()}`;
        await Clipboard.setStringAsync(cmd);
        void import('../Toast').then((m) => m.showToast(t('common.copied'), 'success')).catch(() => {});
    }, []);

    const openSetupGuide = React.useCallback(() => {
        const title = zh ? '部署与接入向导' : 'Guided Setup';
        if (settingsNav) {
            settingsNav.pushSubpage({
                key: 'onboarding-workbench',
                title,
                render: () => <OnboardingWorkbench embedded onClose={settingsNav.closeSettings} />,
            });
            return;
        }
        Modal.show({
            component: ({ onClose }: { onClose?: () => void }) => (
                <View style={{ width: '92%', maxWidth: 820, maxHeight: '88%', borderRadius: 20, overflow: 'hidden', backgroundColor: theme.colors.surface }}>
                    <OnboardingWorkbench embedded onClose={onClose} />
                </View>
            ),
            props: {},
            blurBackdrop: true,
        });
    }, [settingsNav, theme.colors.surface, zh]);

    const clusterCard = (
        <ClusterOverviewCard
            overview={clusterOverview}
            canEdit={currentAccount.isAdmin}
            machineName={(machineId) => {
                const found = machines.find((m) => m.id === machineId);
                return found
                    ? machineDisplayName(found, machineId.slice(0, 8))
                    : clusterOverview.view?.nodes.find((node) => node.machineId === machineId)?.name ?? machineId.slice(0, 8);
            }}
        />
    );

    const clusterPools = clusterOverview.view?.pools ?? [];
    const poolsCard = (
        <ClusterPoolsCard
            pools={clusterPools}
            nodes={clusterOverview.view?.nodes ?? []}
            canEdit={canEditCluster(clusterOverview.view, currentAccount.isAdmin)}
            onChanged={refreshClusterOverview}
        />
    );

    const tier = (
        // Inset to line up with the grouped cards of the settings sheet.
        <YulorTierCard style={{ marginHorizontal: inset, marginTop: 12 }} />
    );
    const health = <ServerHealthCard />;
    const connectivity = (
            <View testID="devices-lan-ssh-section" {...(Platform.OS === 'web' ? { dataSet: { lmcTourAnchor: 'settings-lan-ssh' } } : {})}>
                <ItemGroup title={zh ? '连接与网络' : 'Connectivity & Network'}>
                    <Item
                        icon={<SettingsRowIcon name="key-outline" tone="accent" />}
                        title={t('lmc.lanSsh.title')}
                        subtitle={
                            !canManageDevices
                                ? (zh
                                    ? '绑定个人电脑与增强组件，一次配置即可在你的所有会话中自动通用，动态调度无需重复绑定'
                                    : 'Bind your personal PCs & Yulor Companion once; works automatically across all your sessions')
                                : (zh
                                    ? '账号级通用免密密钥与增强组件，在所有工作机 / 共用机间自动同步，切换宿主机无需重复绑定'
                                    : 'Universal account SSH key & Yulor Companion bindings, auto-synced across all Work & Shared hosts')
                        }
                        showDivider={canManageHostNetwork}
                        onPress={() => (settingsNav ? settingsNav.openLanSshGuide() : openLanSshGuide())}
                    />
                    {canManageHostNetwork && (
                        <Item
                            icon={<SettingsRowIcon name="shield-checkmark-outline" />}
                            title={zh ? '宿主机网络与风控配置' : 'Host Network & Anti-Risk'}
                            subtitle={zh
                                ? '实时防封风控体检（出口 IP / 时区 / 定位 / DNS / IPv6）与隧道一键脚本'
                                : 'Live anti-risk audit (egress IP, timezone, DNS/IPv6) & tunnel scripts'}
                            showDivider={false}
                            onPress={() =>
                                openHostNetworkEnvDialog({
                                    initialMachineId: preferredMachineId,
                                })
                            }
                        />
                    )}
                </ItemGroup>
            </View>
    );

    if (!canManageDevices) {
        return (
            <View>
                {currentAccount.isCoAdmin && health}
                {currentAccount.isCoAdmin && clusterOverview.view?.nodes.some((node) => node.mode === 'cluster') && clusterCard}
                {currentAccount.isCoAdmin && poolsCard}
                {(memberHasCluster || (currentAccount.isCoAdmin && currentAccount.effectivePolicy?.clusterAccess?.enabled)) && (
                    <MemberClusterPoolCard
                        pool={clusterOverview.view?.memberPool ?? null}
                        authorizedPools={clusterOverview.view?.authorizedPools}
                        multiPoolMode={clusterOverview.view?.multiPoolMode}
                    />
                )}
                {tier}
                {connectivity}
                {/* Renders nothing unless this browser has a voice option of its own. */}
                <VoiceAdminCard />
            </View>
        );
    }

    return (
        <View>
            <View style={{ paddingHorizontal: inset, paddingTop: 10 }}>
                <SettingsSegmentedControl<DevicesTab>
                    role="tab"
                    scrollable
                    testIDPrefix="devices-tab"
                    value={tab}
                    onChange={tabPanel.select}
                    options={[
                        { value: 'compute', label: zh ? '计算节点与算力池' : 'Compute & Pools' },
                        { value: 'network', label: zh ? '网络与出口' : 'Network & Egress' },
                        { value: 'ops', label: zh ? '平台运维' : 'Platform Ops' },
                    ]}
                />
            </View>
            <View key={tab} testID={`devices-panel-${tab}`} {...tabPanel.panelProps}>
                {tab === 'compute' && (
                    <>
                        {(memberHasCluster || (currentAccount.isCoAdmin && currentAccount.effectivePolicy?.clusterAccess?.enabled)) && (
                            <MemberClusterPoolCard
                                pool={clusterOverview.view?.memberPool ?? null}
                                authorizedPools={clusterOverview.view?.authorizedPools}
                                multiPoolMode={clusterOverview.view?.multiPoolMode}
                            />
                        )}
                        <SettingsCard
                            testID="devices-management-header"
                            style={{
                                marginHorizontal: inset,
                                marginTop: 10,
                                marginBottom: 4,
                                paddingVertical: 12,
                                paddingHorizontal: 16,
                                gap: 10,
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <View
                                        style={{
                                            width: 8,
                                            height: 8,
                                            borderRadius: 4,
                                            backgroundColor: onlineCount > 0 ? tokens.tones.success.fg : theme.colors.textSecondary,
                                        }}
                                    />
                                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {`${onlineCount} / ${machines.length} ${t('status.online')}`}
                                    </Text>
                                    {portableCount > 0 && (
                                        <SettingsBadge
                                            label={zh ? `${portableCount} 台工作/共用` : `${portableCount} work/shared`}
                                            tone="accent"
                                            icon="sync-outline"
                                        />
                                    )}
                                </View>
                                {versions.length > 0 && (
                                    <SettingsBadge
                                        label={versions.length === 1 ? `Agent ${versions[0]}` : `Agent ${versions.join(' / ')}`}
                                        tone="neutral"
                                    />
                                )}
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                <SettingsButton
                                    label={t('lmc.account.connectDevice')}
                                    icon="add-circle-outline"
                                    variant="secondary"
                                    size="sm"
                                    disabled={pairing}
                                    loading={pairing}
                                    onPress={connectTerminal}
                                />
                                <SettingsButton
                                    label={t('lmc.account.quickConnectTitle')}
                                    icon="terminal-outline"
                                    variant="secondary"
                                    size="sm"
                                    onPress={() => void copyQuickConnect()}
                                />
                                <SettingsButton
                                    testID="devices-open-setup-guide"
                                    label={zh ? '接入向导' : 'Setup Guide'}
                                    icon="sparkles-outline"
                                    variant="secondary"
                                    size="sm"
                                    onPress={openSetupGuide}
                                />
                            </View>
                        </SettingsCard>

                        {machines.length > 0 && clusterCard}
                        {machines.length > 0 && poolsCard}

                        {machines.length === 0 ? (
                            <ItemGroup title={t('lmc.devices.section')}>
                                <Item
                                    icon={<SettingsRowIcon name="desktop-outline" />}
                                    title={t('lmc.devices.none')}
                                    subtitle={t('lmc.devices.noneHint')}
                                    showChevron={false}
                                />
                            </ItemGroup>
                        ) : (
                            <ItemGroup
                                title={t('lmc.devices.section')}
                                footer={
                                    zh
                                        ? '点击设备展开详情与用途设置；设为「工作机」或「共用」的宿主机支持成员分配，并自动跨机同步成员的 SSH 密钥与个人电脑绑定。'
                                        : 'Expand a device to set its role and manage runtimes. Work and Shared hosts auto-sync member SSH keys and LAN PC bindings across hosts.'
                                }
                            >
                                {machines.map((machine, idx) => {
                                    const binding = egressBindings[machine.id] ?? null;
                                    const boundEgress = binding ? (egressById[binding.egressId] ?? null) : null;
                                    const clusterNode = clusterOverview.view?.nodes.find((node) => node.machineId === machine.id) ?? null;
                                    return (
                                        <DeviceCard
                                            key={machine.id}
                                            machine={machine}
                                            role={rolesMap[machine.id] ?? 'personal'}
                                            savingRole={savingRoleId === machine.id}
                                            onChangeRole={(nextRole) => void handleRoleChange(machine.id, nextRole)}
                                            clusterMode={clusterOverview.unavailable || !clusterOverview.view ? null : (clusterModes[machine.id] ?? 'pinned')}
                                            clusterEgress={clusterNode?.egress ?? null}
                                            savingClusterMode={savingModeId === machine.id}
                                            onChangeClusterMode={(mode) => void handleClusterModeChange(machine.id, mode)}
                                            clusterTags={clusterNode?.tags ?? []}
                                            savingClusterTags={savingTagsId === machine.id}
                                            onChangeClusterTags={canManageDevices ? (tags) => handleClusterTagsChange(machine.id, tags) : undefined}
                                            clusterPools={clusterPools}
                                            clusterPoolId={clusterNode?.poolId ?? DEFAULT_CLUSTER_POOL_ID}
                                            savingClusterPool={savingPoolId === machine.id}
                                            onChangeClusterPool={canManageDevices ? (poolId) => void handleClusterPoolChange(machine.id, poolId) : undefined}
                                            egresses={trafficEgresses}
                                            egressBinding={binding}
                                            boundEgress={boundEgress}
                                            savingEgress={savingEgressMachineId === machine.id}
                                            onBindEgress={(egressId) => void handleBindEgress(machine.id, egressId)}
                                            onAddEgress={() => openTrafficEgressManageDialog()}
                                            canManageHostNetwork={canManageHostNetwork}
                                            expanded={open === machine.id}
                                            isLast={idx === machines.length - 1}
                                            onToggle={() => setOpen((current) => (current === machine.id ? null : machine.id))}
                                            onNavigate={onNavigate}
                                        />
                                    );
                                })}
                            </ItemGroup>
                        )}
                        {tier}
                    </>
                )}
                {tab === 'network' && (
                    <>
                    <ItemGroup
                        title={zh ? '自定义流量出口' : 'Custom Traffic Egresses'}
                        footer={
                            zh
                                ? '先在此维护自定义流量出口（仅作归属标记、或配置代理地址 / Clash 策略组直切），即可在上方设备展开面板中随时手动绑定或切换。'
                                : 'Define custom traffic egresses here (label-only, Proxy URL, or Clash policy group switch), then bind or switch each device above.'
                        }
                    >
                        <View
                            testID="devices-traffic-egress-manager"
                            style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 10 }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                    <SettingsRowIcon name="git-network-outline" tone="accent" size={15} />
                                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {trafficEgresses.length > 0
                                            ? (zh ? `已配置 ${trafficEgresses.length} 个流量出口` : `${trafficEgresses.length} configured egresses`)
                                            : (zh ? '尚未配置自定义流量出口' : 'No custom traffic egresses yet')}
                                    </Text>
                                </View>
                                <SettingsButton
                                    testID="devices-add-traffic-egress-btn"
                                    label={zh ? '新增出口' : 'Add Egress'}
                                    icon="add-outline"
                                    variant="secondary"
                                    size="sm"
                                    onPress={() => openTrafficEgressManageDialog()}
                                />
                            </View>
                            {trafficEgresses.length > 0 && (
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                    {trafficEgresses.map((eg) => {
                                        const count = boundCountByEgressId[eg.id] ?? 0;
                                        const modeIcon: keyof typeof Ionicons.glyphMap = eg.mode === 'clash'
                                            ? 'git-network-outline'
                                            : eg.mode === 'proxy'
                                                ? 'globe-outline'
                                                : 'pricetag-outline';
                                        const modeText = eg.mode === 'clash'
                                            ? `Clash · ${eg.clashNode || eg.clashGroup || ''}`
                                            : eg.mode === 'proxy'
                                                ? (eg.proxyUrl || (zh ? '代理' : 'Proxy'))
                                                : (zh ? '仅标记' : 'Label');
                                        return (
                                            <Pressable
                                                key={eg.id}
                                                testID={`traffic-egress-chip-${eg.id}`}
                                                accessibilityRole="button"
                                                onPress={() => openTrafficEgressManageDialog({
                                                    existing: eg,
                                                    boundMachineCount: count,
                                                })}
                                                style={({ pressed }) => [{
                                                    flexDirection: 'row',
                                                    alignItems: 'center',
                                                    gap: 6,
                                                    paddingHorizontal: 10,
                                                    paddingVertical: 8,
                                                    borderRadius: 10,
                                                    borderWidth: 1,
                                                    borderColor: tokens.divider,
                                                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : '#FAFAFA',
                                                    maxWidth: '100%',
                                                }, pressed && { opacity: 0.72 }]}
                                            >
                                                <Ionicons name={modeIcon} size={13} color={tokens.tones.accent.fg} />
                                                <View style={{ gap: 1, minWidth: 0, flexShrink: 1 }}>
                                                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                        {eg.name}
                                                        {count > 0 ? ` · ${count}${zh ? '台' : ''}` : ''}
                                                    </Text>
                                                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary }}>
                                                        {eg.note ? `${modeText} · ${eg.note}` : modeText}
                                                    </Text>
                                                </View>
                                                <Ionicons name="create-outline" size={13} color={theme.colors.textSecondary} />
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            )}
                        </View>
                    </ItemGroup>
                        {connectivity}
                    </>
                )}
                {tab === 'ops' && (
                    <>
                        {health}
                        {currentAccount.role === 'admin' && <PlatformNoticeAdminSection />}
                        {currentAccount.isAdmin && <StaleRefreshMaintenanceSection zh={zh} />}
                        <VoiceAdminCard />
                    </>
                )}
            </View>
        </View>
    );
}

const STALE_WINDOW_PRESETS: ReadonlyArray<{ label: string; hour: number; minute: number; duration: number }> = [
    { label: '01:15–01:20', hour: 1, minute: 15, duration: 5 },
    { label: '02:30–02:35', hour: 2, minute: 30, duration: 5 },
    { label: '04:00–04:05', hour: 4, minute: 0, duration: 5 },
];

const STALE_SCOPE_OPTIONS = (zh: boolean): ReadonlyArray<{ value: StaleRefreshScope; label: string }> => [
    { value: 'all', label: zh ? '全部会话' : 'All' },
    { value: 'owner', label: zh ? '仅主账号' : 'Owner' },
    { value: 'shared', label: zh ? '仅成员' : 'Members' },
];

function StaleRefreshMaintenanceSection({ zh }: { zh: boolean }) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const [status, setStatus] = React.useState<StaleRefreshStatusView | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [saving, setSaving] = React.useState(false);
    const [runningNow, setRunningNow] = React.useState(false);
    const [timeDraft, setTimeDraft] = React.useState('01:15');

    const syncFromStatus = React.useCallback((next: StaleRefreshStatusView) => {
        setStatus(next);
        const hh = String(next.config.windowStartHour).padStart(2, '0');
        const mm = String(next.config.windowStartMinute).padStart(2, '0');
        setTimeDraft(`${hh}:${mm}`);
    }, []);

    React.useEffect(() => {
        let alive = true;
        void fetchStaleRefreshStatus()
            .then((res) => {
                if (alive) syncFromStatus(res);
            })
            .catch(() => {})
            .finally(() => {
                if (alive) setLoading(false);
            });
        return () => {
            alive = false;
        };
    }, [syncFromStatus]);

    const applyPatch = React.useCallback(async (
        patch: Parameters<typeof updateStaleRefreshSchedule>[0],
        toastMsg?: string,
    ) => {
        setSaving(true);
        try {
            const next = await updateStaleRefreshSchedule(patch);
            syncFromStatus(next);
            if (toastMsg) {
                void import('../Toast').then((m) => m.showToast(toastMsg, 'info')).catch(() => {});
            }
        } catch (err) {
            Modal.alert(
                t('common.error'),
                err instanceof Error ? err.message : (zh ? '保存定时维护配置失败' : 'Failed to save schedule.'),
            );
        } finally {
            setSaving(false);
        }
    }, [syncFromStatus, zh]);

    const handleSaveCustomTime = React.useCallback(() => {
        const match = timeDraft.trim().match(/^(\d{1,2}):(\d{2})$/);
        if (!match) {
            Modal.alert(
                t('common.error'),
                zh ? '请输入 24 小时制时间，例如 01:15' : 'Enter a 24-hour time such as 01:15.',
            );
            return;
        }
        const hour = Number(match[1]);
        const minute = Number(match[2]);
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
            Modal.alert(
                t('common.error'),
                zh ? '时间范围需在 00:00–23:59 之间' : 'Time must be between 00:00 and 23:59.',
            );
            return;
        }
        void applyPatch(
            { windowStartHour: hour, windowStartMinute: minute },
            zh ? `已更新每日自动刷新窗口为 ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} 起` : 'Updated daily auto-refresh window',
        );
    }, [applyPatch, timeDraft, zh]);

    const handleRunNow = React.useCallback(async () => {
        setRunningNow(true);
        try {
            const res = await runStaleRefreshNow();
            syncFromStatus(res.status);
            const s = res.summary;
            void import('../Toast').then((m) =>
                m.showToast(
                    zh
                        ? `巡检完成：刷新 ${s.refreshed} 个旧会话，跳过运行中 ${s.skippedBusy} 个${s.failed > 0 ? `，失败 ${s.failed} 个` : ''}`
                        : `Sweep done: refreshed ${s.refreshed}, skipped busy ${s.skippedBusy}${s.failed > 0 ? `, failed ${s.failed}` : ''}`,
                    s.failed > 0 ? 'error' : 'info',
                ),
            ).catch(() => {});
        } catch (err) {
            Modal.alert(
                t('common.error'),
                err instanceof Error ? err.message : (zh ? '执行旧会话版本对齐失败' : 'Failed to run stale-session sweep.'),
            );
        } finally {
            setRunningNow(false);
        }
    }, [syncFromStatus, zh]);

    if (loading || !status) return null;

    const cfg = status.config;
    const last = status.lastRunSummary;
    const lastRunTimeText = status.lastRunAt
        ? new Date(status.lastRunAt).toLocaleString(zh ? 'zh-CN' : 'en-US', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        })
        : null;

    return (
        <ItemGroup
            title={zh ? '夜间自动维护' : 'Nightly Maintenance'}
            footer={
                zh
                    ? '由服务端原生调度：仅对齐版本落后的闲置活跃会话，全程 0 Token 消耗；自动跳过正在回复中的会话，不唤醒已归档会话。'
                    : 'Server-native scheduler: refreshes only idle active sessions running an older Agent version (0 AI tokens). Always skips busy turns and never wakes archived sessions.'
            }
        >
            <Item
                icon={<SettingsRowIcon name="refresh-circle-outline" tone={cfg.enabled ? 'accent' : 'neutral'} />}
                title={zh ? '每日自动刷新旧版闲置会话' : 'Daily stale-session version sync'}
                subtitle={cfg.enabled
                    ? (zh ? `已开启 · 每日 ${status.windowLabel}` : `Enabled · Daily ${status.windowLabel}`)
                    : (zh ? '已关闭 · 仅手动巡检' : 'Disabled · manual only')}
                rightElement={(
                    <Switch
                        testID="stale-refresh-enabled-switch"
                        value={cfg.enabled}
                        disabled={saving}
                        onValueChange={(val) => void applyPatch(
                            { enabled: val },
                            val
                                ? (zh ? '已开启每日旧版闲置会话自动刷新' : 'Daily stale-session sync enabled')
                                : (zh ? '已关闭每日旧版闲置会话自动刷新' : 'Daily stale-session sync disabled'),
                        )}
                    />
                )}
                showChevron={false}
                showDivider
            />
            <View
                style={{
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    gap: 10,
                }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '执行窗口（北京时间 · 5 分钟窗）' : 'Daily window (Asia/Shanghai · 5m)'}
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        {STALE_WINDOW_PRESETS.map((preset) => {
                            const active = cfg.windowStartHour === preset.hour && cfg.windowStartMinute === preset.minute;
                            return (
                                <SettingsButton
                                    key={preset.label}
                                    label={preset.label}
                                    size="sm"
                                    variant={active ? 'primary' : 'secondary'}
                                    disabled={saving}
                                    onPress={() => void applyPatch(
                                        { windowStartHour: preset.hour, windowStartMinute: preset.minute, windowDurationMinutes: preset.duration, timezone: 'Asia/Shanghai' },
                                        zh ? `执行窗口已设为 ${preset.label}` : `Window set to ${preset.label}`,
                                    )}
                                />
                            );
                        })}
                        <TextInput
                            value={timeDraft}
                            onChangeText={setTimeDraft}
                            onSubmitEditing={handleSaveCustomTime}
                            placeholder="01:15"
                            placeholderTextColor={theme.colors.textSecondary}
                            maxLength={5}
                            style={{
                                width: 62,
                                height: 28,
                                paddingHorizontal: 8,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: tokens.borderStrong,
                                backgroundColor: tokens.inputBg,
                                color: theme.colors.text,
                                fontSize: 13,
                                textAlign: 'center',
                                ...Typography.mono(),
                            }}
                        />
                        <SettingsButton
                            label={zh ? '应用' : 'Set'}
                            size="sm"
                            variant="secondary"
                            disabled={saving}
                            onPress={handleSaveCustomTime}
                        />
                    </View>
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '刷新范围' : 'Scope'}
                    </Text>
                    <SettingsSegmentedControl
                        value={cfg.scope}
                        options={STALE_SCOPE_OPTIONS(zh)}
                        disabled={saving}
                        onChange={(nextScope) => void applyPatch({ scope: nextScope })}
                    />
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, paddingTop: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', flex: 1 }}>
                        {last && lastRunTimeText ? (
                            <SettingsBadge
                                label={
                                    zh
                                        ? `上次 ${lastRunTimeText} · 刷新 ${last.refreshed} / 跳过运行中 ${last.skippedBusy}${last.failed > 0 ? ` / 失败 ${last.failed}` : ''}`
                                        : `Last ${lastRunTimeText} · refreshed ${last.refreshed} / busy ${last.skippedBusy}${last.failed > 0 ? ` / failed ${last.failed}` : ''}`
                                }
                                tone={last.failed > 0 ? 'warning' : 'success'}
                                icon={last.failed > 0 ? 'alert-circle-outline' : 'checkmark-circle-outline'}
                            />
                        ) : (
                            <SettingsBadge
                                label={zh ? '尚未执行过巡检' : 'No sweep recorded yet'}
                                tone="neutral"
                                icon="time-outline"
                            />
                        )}
                    </View>
                    <SettingsButton
                        testID="stale-refresh-run-now-btn"
                        label={zh ? '立即巡检刷新' : 'Run now'}
                        icon="play-outline"
                        variant="secondary"
                        size="sm"
                        loading={runningNow || status.running}
                        disabled={runningNow || status.running || saving}
                        onPress={() => void handleRunNow()}
                    />
                </View>
            </View>
        </ItemGroup>
    );
}

function DeviceCard({
    machine,
    role,
    savingRole,
    onChangeRole,
    clusterMode,
    clusterEgress,
    savingClusterMode,
    onChangeClusterMode,
    clusterTags,
    savingClusterTags,
    onChangeClusterTags,
    clusterPools,
    clusterPoolId,
    savingClusterPool,
    onChangeClusterPool,
    egresses,
    egressBinding,
    boundEgress,
    savingEgress,
    onBindEgress,
    onAddEgress,
    canManageHostNetwork,
    expanded,
    isLast,
    onToggle,
    onNavigate,
}: {
    machine: Machine;
    role: MachineDeviceRole;
    savingRole: boolean;
    onChangeRole: (next: MachineDeviceRole) => void;
    /** Null while the cluster API is unavailable or still loading. */
    clusterMode: MachineClusterMode | null;
    clusterEgress: ClusterNodeEgressView | null;
    savingClusterMode: boolean;
    onChangeClusterMode: (next: MachineClusterMode) => void;
    clusterTags: string[];
    savingClusterTags: boolean;
    /** Only passed for administrators who may manage devices. */
    onChangeClusterTags?: (tags: string[]) => Promise<boolean>;
    /** Empty on servers without compute pools. */
    clusterPools: readonly ClusterPoolView[];
    clusterPoolId: string;
    savingClusterPool: boolean;
    /** Only passed for administrators who may manage devices. */
    onChangeClusterPool?: (poolId: string) => void;
    egresses: TrafficEgressProfile[];
    egressBinding: MachineTrafficEgressBinding | null;
    boundEgress: TrafficEgressProfile | null;
    savingEgress: boolean;
    onBindEgress: (egressId: string | null) => void;
    onAddEgress: () => void;
    canManageHostNetwork: boolean;
    expanded: boolean;
    isLast: boolean;
    onToggle: () => void;
    onNavigate?: () => void;
}) {
    const settingsNav = useSettingsNavigation();
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const zh = isChineseLanguage(getCurrentLanguage());
    const v290Copy = getV290Copy(getCurrentLanguage());
    const modeCopy = v290Copy.mode;
    const egressPres = clusterMode === 'cluster' && machine.active && clusterEgress && clusterEgress.overall !== 'unknown'
        ? presentClusterNodeEgress(clusterEgress, v290Copy, (eng) => SHARED_ENGINE_LABELS[eng])
        : null;
    const [stopping, setStopping] = React.useState(false);

    const name = machineDisplayName(machine, machine.id.slice(0, 8));
    const online = machine.active;
    const meta = machine.metadata;
    const version = machineAgentVersion(machine);
    const cliAccountSummary = summarizeMachineCliAccounts(meta?.cliAccounts);
    const platformLower = String(meta?.platform ?? '').toLowerCase();
    const deviceIcon: keyof typeof Ionicons.glyphMap = platformLower.includes('darwin')
        ? 'laptop-outline'
        : platformLower.includes('win')
            ? 'desktop-outline'
            : 'server-outline';

    const [bodyHeight, setBodyHeight] = React.useState(0);
    const progress = useSharedValue(expanded ? 1 : 0);
    React.useEffect(() => {
        progress.value = withTiming(expanded ? 1 : 0, {
            duration: expanded ? 240 : 180,
            easing: Easing.out(Easing.cubic),
        });
    }, [expanded, progress]);
    const bodyStyle = useAnimatedStyle(() => ({
        height: progress.value * bodyHeight,
        opacity: progress.value,
    }));
    const chevronStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${progress.value * 180}deg` }] }));

    const stopDaemon = () => {
        Modal.alert(t('lmc.devices.stopTitle'), t('lmc.devices.stopBody', { name }), [
            { text: t('common.cancel'), style: 'cancel' },
            { text: t('lmc.devices.stop'), style: 'destructive', onPress: async () => {
                setStopping(true);
                try { const result = await machineStopDaemon(machine.id); Modal.alert(t('lmc.devices.stopped'), result.message); await sync.refreshMachines(); }
                catch { Modal.alert(t('lmc.devices.stopFailed'), t('lmc.devices.stopFailedHint')); }
                finally { setStopping(false); }
            } },
        ]);
    };

    const roleOptions = React.useMemo(() => DEVICE_ROLE_OPTIONS(zh), [zh]);
    const portable = isPortableRole(role);

    return (
        <View>
            <Item
                title={name}
                subtitle={[
                    online ? t('status.online') : t('lmc.devices.offline'),
                    version ? `Agent ${version}` : null,
                    meta?.platform,
                    cliAccountSummary,
                ].filter(Boolean).join(' · ')}
                leftElement={
                    <View style={{ position: 'relative' }}>
                        <SettingsRowIcon name={deviceIcon} tone={online ? 'accent' : 'neutral'} />
                        <View
                            style={{
                                position: 'absolute',
                                right: -1,
                                bottom: -1,
                                width: 8,
                                height: 8,
                                borderRadius: 4,
                                backgroundColor: online ? tokens.tones.success.fg : theme.colors.textSecondary,
                                borderWidth: 1.5,
                                borderColor: theme.colors.surface,
                            }}
                        />
                    </View>
                }
                showChevron={false}
                showDivider={!expanded && !isLast}
                rightElement={
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {boundEgress && (
                            <SettingsBadge
                                label={boundEgress.name}
                                tone={egressPres && (egressPres.tone === 'danger' || egressPres.tone === 'warning')
                                    ? egressPres.tone
                                    : egressBinding?.lastApplyStatus === 'failed'
                                        ? 'warning'
                                        : egressBinding?.lastApplyStatus === 'applied'
                                            ? 'success'
                                            : 'neutral'}
                                icon={boundEgress.mode === 'clash'
                                    ? 'git-network-outline'
                                    : boundEgress.mode === 'proxy'
                                        ? 'globe-outline'
                                        : 'pricetag-outline'}
                            />
                        )}
                        {!boundEgress && egressPres && (egressPres.tone === 'danger' || egressPres.tone === 'warning') && (
                            <SettingsBadge
                                label={egressPres.badgeLabel}
                                tone={egressPres.tone}
                                icon="warning-outline"
                            />
                        )}
                        {clusterMode === 'cluster' && (
                            <SettingsBadge label={modeCopy.badge} tone="accent" icon="git-merge-outline" />
                        )}
                        <SettingsBadge
                            label={formatMachineRoleLabel(role, zh)}
                            tone={machineRoleTone(role)}
                            icon={machineRoleIcon(role)}
                        />
                        <Animated.View style={chevronStyle}>
                            <Ionicons name="chevron-down" size={16} color={theme.colors.groupped.chevron} />
                        </Animated.View>
                    </View>
                }
                onPress={onToggle}
            />
            <Animated.View
                style={[{ overflow: 'hidden' }, bodyStyle]}
                pointerEvents={expanded ? 'auto' : 'none'}
                accessibilityElementsHidden={!expanded}
                importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}
            >
                <View
                    style={NESTED_GROUP}
                    onLayout={(event) => {
                        const next = Math.round(event.nativeEvent.layout.height);
                        setBodyHeight((current) => (Math.abs(current - next) < 1 ? current : next));
                    }}
                >
                    {/* Device Role selector */}
                    <View
                        testID={`device-role-row-${machine.id}`}
                        style={{
                            paddingHorizontal: 16,
                            paddingVertical: 12,
                            gap: 8,
                            borderBottomWidth: 1,
                            borderBottomColor: tokens.divider,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <SettingsRowIcon name={machineRoleIcon(role)} tone={machineRoleTone(role)} size={15} />
                                <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold'), fontWeight: '500' }}>
                                    {zh ? '设备用途' : 'Device Role'}
                                </Text>
                            </View>
                            <SettingsSegmentedControl
                                value={role}
                                options={roleOptions}
                                onChange={onChangeRole}
                                disabled={savingRole}
                                size="sm"
                                testIDPrefix={`machine-role-${machine.id}`}
                            />
                        </View>
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, paddingLeft: 36 }}>
                            {portable
                                ? (zh
                                    ? '可分配给团队成员使用；成员的个人电脑 SSH 密钥与增强组件配置会自动跨所有工作机/共用机同步，换机无需重新绑定。'
                                    : 'Assignable to team members. Member SSH keys and Companion bindings automatically sync across all Work & Shared hosts.')
                                : (zh
                                    ? '仅作个人主机使用；不会参与共享成员的跨机 SSH 自动同步。'
                                    : 'Personal host only; excluded from automatic cross-host member SSH syncing.')}
                        </Text>
                    </View>

                    {clusterMode && (
                        <View
                            testID={`device-cluster-row-${machine.id}`}
                            style={{
                                paddingHorizontal: 16,
                                paddingVertical: 12,
                                gap: 8,
                                borderBottomWidth: 1,
                                borderBottomColor: tokens.divider,
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                    <SettingsRowIcon name="git-merge-outline" tone={clusterMode === 'cluster' ? 'accent' : 'neutral'} size={15} />
                                    <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold'), fontWeight: '500' }}>
                                        {modeCopy.title}
                                    </Text>
                                </View>
                                <SettingsSegmentedControl
                                    value={clusterMode}
                                    options={[
                                        { value: 'pinned', label: modeCopy.pinned },
                                        { value: 'cluster', label: modeCopy.cluster },
                                    ]}
                                    onChange={onChangeClusterMode}
                                    disabled={savingClusterMode}
                                    size="sm"
                                    testIDPrefix={`machine-cluster-mode-${machine.id}`}
                                />
                            </View>
                            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, paddingLeft: 36 }}>
                                {clusterMode === 'cluster' ? modeCopy.clusterHint : modeCopy.pinnedHint}
                            </Text>
                        </View>
                    )}

                    {clusterMode && onChangeClusterTags && (
                        <ClusterMachineTagsRow
                            machineId={machine.id}
                            tags={clusterTags}
                            saving={savingClusterTags}
                            zh={zh}
                            onChange={onChangeClusterTags}
                        />
                    )}

                    {clusterMode === 'cluster' && onChangeClusterPool && clusterPools.length > 0 && (
                        <ClusterMachinePoolRow
                            machineId={machine.id}
                            poolId={clusterPoolId}
                            pools={clusterPools}
                            saving={savingClusterPool}
                            onChange={onChangeClusterPool}
                        />
                    )}

                    {/* Custom Traffic Egress Binding selector */}
                    <View
                        testID={`device-egress-row-${machine.id}`}
                        style={{
                            paddingHorizontal: 16,
                            paddingVertical: 12,
                            gap: 8,
                            borderBottomWidth: 1,
                            borderBottomColor: tokens.divider,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <SettingsRowIcon name="git-network-outline" tone={boundEgress ? 'accent' : 'neutral'} size={15} />
                                <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold'), fontWeight: '500' }}>
                                    {zh ? '流量出口' : 'Traffic Egress'}
                                </Text>
                                {savingEgress && <ActivityIndicator size="small" color={tokens.tones.accent.fg} />}
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                {boundEgress && boundEgress.mode !== 'label' && online && (egressBinding?.lastApplyStatus === 'pending_offline' || egressBinding?.lastApplyStatus === 'failed') && (
                                    <SettingsButton
                                        label={zh ? '重新下发' : 'Re-apply'}
                                        icon="refresh-outline"
                                        variant="secondary"
                                        size="sm"
                                        disabled={savingEgress}
                                        onPress={() => onBindEgress(boundEgress.id)}
                                    />
                                )}
                                <SettingsButton
                                    label={zh ? '新增出口' : 'New Egress'}
                                    icon="add-outline"
                                    variant="ghost"
                                    size="sm"
                                    disabled={savingEgress}
                                    onPress={onAddEgress}
                                />
                            </View>
                        </View>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingLeft: 36 }}>
                            {[
                                { id: null as string | null, name: zh ? '未绑定' : 'Unbound', mode: 'label' as TrafficEgressMode },
                                ...egresses.map((e) => ({ id: e.id as string | null, name: e.name, mode: e.mode })),
                            ].map((opt) => {
                                const selected = (boundEgress?.id ?? null) === opt.id;
                                return (
                                    <Pressable
                                        key={opt.id ?? '__none__'}
                                        testID={`device-egress-opt-${machine.id}-${opt.id ?? 'none'}`}
                                        accessibilityRole="button"
                                        accessibilityState={{ selected }}
                                        disabled={savingEgress}
                                        onPress={() => {
                                            if (selected) return;
                                            onBindEgress(opt.id);
                                        }}
                                        style={({ pressed }) => [{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 4,
                                            paddingHorizontal: 10,
                                            paddingVertical: 4,
                                            borderRadius: 999,
                                            borderWidth: 1,
                                            borderColor: selected ? tokens.tones.accent.fg : tokens.divider,
                                            backgroundColor: selected
                                                ? tokens.tones.accent.bg
                                                : (theme.dark ? 'rgba(255,255,255,0.04)' : '#FAFAFA'),
                                            opacity: savingEgress ? 0.6 : pressed ? 0.72 : 1,
                                        }]}
                                    >
                                        {opt.id !== null && (
                                            <Ionicons
                                                name={opt.mode === 'clash' ? 'git-network-outline' : opt.mode === 'proxy' ? 'globe-outline' : 'pricetag-outline'}
                                                size={12}
                                                color={selected ? tokens.tones.accent.fg : theme.colors.textSecondary}
                                            />
                                        )}
                                        <StableTabLabel
                                            label={opt.name}
                                            active={selected}
                                            color={selected ? tokens.tones.accent.fg : theme.colors.text}
                                            style={{ fontSize: 12, lineHeight: 16 }}
                                        />
                                    </Pressable>
                                );
                            })}
                        </View>
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, paddingLeft: 36 }}>
                            {boundEgress
                                ? (egressBinding?.lastApplyDetail
                                    || (boundEgress.mode === 'clash'
                                        ? `Clash ${boundEgress.clashGroup} → ${boundEgress.clashNode}`
                                        : boundEgress.mode === 'proxy'
                                            ? `${zh ? '代理' : 'Proxy'}: ${boundEgress.proxyUrl}`
                                            : (boundEgress.note || (zh ? '仅标记流量归属（不修改宿主机代理）' : 'Label-only attribution (host proxy unchanged)'))))
                                : (egresses.length > 0
                                    ? (zh ? '点选上方出口即可手动绑定；带代理或 Clash 配置的出口将自动下发至在线宿主机生效。' : 'Pick an egress above to bind; proxy/Clash egresses automatically apply on online hosts.')
                                    : (zh ? '点击「新增出口」创建自定义流量出口后即可为本机绑定。' : 'Click "New Egress" to create a custom traffic egress and bind it here.'))}
                        </Text>
                    </View>

                    <Item
                        icon={<SettingsRowIcon name="folder-outline" />}
                        title={t('localFeatures.workspaceDirTitle')}
                        subtitle={meta?.defaultWorkspaceDir || meta?.homeDir || '~'}
                        detail={online ? t('localFeatures.workspaceDirChange') : undefined}
                        disabled={!online}
                        showChevron={online}
                        onPress={online ? () => openWorkspaceDirDialog(machine.id) : undefined}
                    />
                    <Item
                        icon={<SettingsRowIcon name="speedometer-outline" />}
                        title={t('lmc.concurrency.settingsTitle')}
                        subtitle={formatConcurrencySummary(meta?.concurrencyLimits)}
                        detail={online ? t('lmc.concurrency.settingsAdjust') : undefined}
                        disabled={!online}
                        showChevron={online}
                        onPress={online ? () => openConcurrencySettingsDialog(machine.id) : undefined}
                    />
                    {canManageHostNetwork && (
                        <Item
                            icon={<SettingsRowIcon name="layers-outline" />}
                            title={zh ? '活跃会话治理 · 一键刷新旧会话' : 'Active Sessions & Batch Refresh'}
                            subtitle={zh ? '按账号查看全员活跃会话与版本，一键安全刷新旧版本或归档空闲会话' : 'Inspect active sessions by account, batch-refresh stale sessions, or archive idle ones'}
                            detail={online ? (zh ? '治理' : 'Manage') : undefined}
                            disabled={!online}
                            showChevron={online}
                            onPress={online ? () => openAdminMachineSessionsDialog({ machineId: machine.id, machineName: name }) : undefined}
                        />
                    )}
                    <DeviceCliAuthRows
                        machineId={machine.id}
                        online={online}
                        active={expanded}
                    />
                    <RuntimeUpdatesRows
                        machineId={machine.id}
                        supported={meta?.managedUpgrades === true}
                        online={online}
                        polling={expanded}
                    />
                    {canManageHostNetwork && (
                        <Item
                            icon={<SettingsRowIcon name="globe-outline" />}
                            title={zh ? '网络与风控体检' : 'Network & Anti-Risk Audit'}
                            subtitle={zh ? '查看该宿主机的出口 IP、时区/DNS 与隧道脚本' : 'Inspect egress IP, DNS/timezone & tunnel scripts'}
                            detail={online ? (zh ? '配置' : 'Open') : undefined}
                            disabled={!online}
                            showChevron={online}
                            onPress={online ? () => openHostNetworkEnvDialog({ initialMachineId: machine.id }) : undefined}
                        />
                    )}
                    <Item
                        icon={<SettingsRowIcon name="archive-outline" />}
                        title={zh ? 'Antigravity 会话存储' : 'Antigravity Storage'}
                        subtitle={zh ? '查看本地对话占用，无损压缩或按时间清理旧记录' : 'Inspect disk usage, lossless compact, or clean old sessions'}
                        detail={online ? (zh ? '维护' : 'Manage') : undefined}
                        disabled={!online}
                        showChevron={online}
                        onPress={online ? () => openAgyStorageMaintenanceDialog({ machineId: machine.id, machineName: name }) : undefined}
                    />
                    <Item
                        icon={<SettingsRowIcon name="information-circle-outline" />}
                        title={t('lmc.devices.detail')}
                        showDivider={online}
                        onPress={() => {
                            if (settingsNav) {
                                settingsNav.openMachineDetails(machine.id);
                            } else {
                                onNavigate?.();
                                openMachineDetails(machine.id);
                            }
                        }}
                    />
                    {online && (
                        <Item
                            icon={<SettingsRowIcon name="stop-circle-outline" tone="danger" />}
                            title={t('lmc.devices.stopDaemon')}
                            loading={stopping}
                            showChevron={false}
                            showDivider={!isLast}
                            titleStyle={{ color: theme.colors.textDestructive }}
                            onPress={stopDaemon}
                        />
                    )}
                </View>
            </Animated.View>
        </View>
    );
}
