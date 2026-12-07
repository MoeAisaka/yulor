import { openMachineDetails } from '@/components/lmc/MachineDialog';
import { openWorkspaceDirDialog } from '@/components/lmc/WorkspaceDirDialog';
import { formatConcurrencySummary, openConcurrencySettingsDialog } from '@/components/lmc/ConcurrencySettingsDialog';
import { openLanSshGuide } from '@/components/lmc/LanSshGuideDialog';
import { openHostNetworkEnvDialog } from '@/components/lmc/HostNetworkEnvDialog';
import { openAgyStorageMaintenanceDialog } from '@/components/lmc/AgyStorageMaintenanceDialog';
import { OnboardingWorkbench } from '@/components/lmc/OnboardingWorkbench';
import { DeviceCliAuthRows } from '@/components/lmc/DeviceCliAuthSection';
import * as React from 'react';
import { Platform, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { RuntimeUpdatesRows } from '@/components/RuntimeUpdatesPanel';
import { Modal } from '@/modal';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useAllMachines } from '@/sync/storage';
import { machineStopDaemon } from '@/sync/ops';
import { sync } from '@/sync/sync';
import { getServerUrl } from '@/sync/serverConfig';
import { useConnectTerminal } from '@/hooks/useConnectTerminal';
import type { Machine } from '@/sync/storageTypes';
import { machineAgentVersion, machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { summarizeMachineCliAccounts } from '@/sync/quotaDisplay';
import { lmcColors } from '../lmcColors';
import { useSettingsNavigation } from './settingsNavigation';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';

/** Indent container for nested rows belonging to the device above them, keeping row hotspot padding symmetric. */
const NESTED_GROUP = { paddingLeft: 16 } as const;

/**
 * Devices and their upgrades.
 *
 * One line per device, and everything else behind it. The pane used to open
 * with three rows of detail and a full update panel for every paired Mac at
 * once — daemon PIDs, ports, per-engine detection times — which is a page of
 * text to read before finding the one button that upgrades anything. Now the
 * line says the name, whether it is online and which agent it runs, and opening
 * it reveals the versions and the actions. Only the open device polls.
 */
export function DevicesUpgradePane({ onNavigate }: { onNavigate?: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const settingsNav = useSettingsNavigation();
    const currentAccount = useCurrentLmcAccount();
    const canManageDevices = currentAccount.isAdmin || currentAccount.showQuota;
    const canManageHostNetwork = canManageDevices;
    const zh = isChineseLanguage(getCurrentLanguage());
    const buttonTextNoWrap = Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : undefined;
    const machines = useAllMachines({ includeOffline: true });
    const preferredMachineId = React.useMemo(
        () => machines.find((m) => m.active)?.id ?? machines[0]?.id,
        [machines],
    );
    const { connectTerminal, isLoading: pairing } = useConnectTerminal();
    const [open, setOpen] = React.useState<string | null>(null);

    const onlineCount = machines.filter((m) => m.active).length;
    const versions = Array.from(new Set(machines.map((m) => machineAgentVersion(m)).filter(Boolean))) as string[];
    const chipBorder = theme.dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.10)';
    const chipBg = theme.dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.03)';

    const copyQuickConnect = React.useCallback(async () => {
        const cmd = `yulor connect ${getServerUrl()}`;
        await Clipboard.setStringAsync(cmd);
        Modal.alert(t('common.copied'), t('lmc.account.quickConnectCopied', { command: cmd }));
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

    return (
        <View>
            {canManageDevices && (
                <>
                    <View
                        testID="devices-management-header"
                        style={{
                            marginHorizontal: 14,
                            marginTop: 10,
                            marginBottom: 8,
                            padding: 12,
                            borderRadius: 16,
                            borderWidth: 1,
                            borderColor: theme.dark ? 'rgba(255, 255, 255, 0.09)' : theme.colors.divider,
                            backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.03)' : theme.colors.surfaceHigh,
                            gap: 10,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: onlineCount > 0 ? '#22C55E' : colors.offline }} />
                                <Text style={{ fontSize: 13.5, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {`${onlineCount} / ${machines.length} ${t('status.online')}`}
                                </Text>
                            </View>
                            {versions.length > 0 && (
                                <View
                                    style={{
                                        paddingHorizontal: 8,
                                        paddingVertical: 2,
                                        borderRadius: 999,
                                        borderWidth: 1,
                                        borderColor: chipBorder,
                                        backgroundColor: chipBg,
                                    }}
                                >
                                    <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {versions.length === 1 ? `Agent ${versions[0]}` : `Agent ${versions.join(' / ')}`}
                                    </Text>
                                </View>
                            )}
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.account.connectDevice')}
                                disabled={pairing}
                                onPress={connectTerminal}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: chipBorder,
                                    backgroundColor: chipBg,
                                    opacity: pairing ? 0.5 : pressed ? 0.7 : 1,
                                })}
                            >
                                <Ionicons name="add-circle-outline" size={14} color={theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={[{ fontSize: 12.5, lineHeight: 16, color: theme.colors.text, ...Typography.default('semiBold') }, buttonTextNoWrap]}>
                                    {t('lmc.account.connectDevice')}
                                </Text>
                            </Pressable>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.account.quickConnectTitle')}
                                onPress={copyQuickConnect}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: chipBorder,
                                    backgroundColor: chipBg,
                                    opacity: pressed ? 0.7 : 1,
                                })}
                            >
                                <Ionicons name="terminal-outline" size={13} color={theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={[{ fontSize: 12.5, lineHeight: 16, color: theme.colors.text, ...Typography.default('semiBold') }, buttonTextNoWrap]}>
                                    {t('lmc.account.quickConnectTitle')}
                                </Text>
                            </Pressable>
                            <Pressable
                                testID="devices-open-setup-guide"
                                accessibilityRole="button"
                                accessibilityLabel={zh ? '部署与接入向导' : 'Guided Setup'}
                                onPress={openSetupGuide}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: chipBorder,
                                    backgroundColor: chipBg,
                                    opacity: pressed ? 0.7 : 1,
                                })}
                            >
                                <Ionicons name="sparkles-outline" size={13} color={theme.colors.textLink ?? colors.brand} />
                                <Text numberOfLines={1} style={[{ fontSize: 12.5, lineHeight: 16, color: theme.colors.text, ...Typography.default('semiBold') }, buttonTextNoWrap]}>
                                    {zh ? '接入向导' : 'Setup Guide'}
                                </Text>
                            </Pressable>
                        </View>
                    </View>
                    {machines.length === 0 ? (
                        <ItemGroup title={t('lmc.devices.section')}>
                            <Item title={t('lmc.devices.none')} subtitle={t('lmc.devices.noneHint')} showChevron={false} />
                        </ItemGroup>
                    ) : (
                        <ItemGroup title={t('lmc.devices.section')} footer={t('lmc.updates.footer')}>
                            {machines.map((machine) => (
                                <DeviceCard
                                    key={machine.id}
                                    machine={machine}
                                    expanded={open === machine.id}
                                    onToggle={() => setOpen((current) => (current === machine.id ? null : machine.id))}
                                    onNavigate={onNavigate}
                                />
                            ))}
                        </ItemGroup>
                    )}
                </>
            )}
            <View testID="devices-lan-ssh-section" {...(Platform.OS === 'web' ? { dataSet: { lmcTourAnchor: 'settings-lan-ssh' } } : {})}>
                <ItemGroup>
                    <Item
                        title={t('lmc.lanSsh.title')}
                        subtitle={t('lmc.lanSsh.entrySubtitle')}
                        showDivider={canManageHostNetwork}
                        onPress={() => (settingsNav ? settingsNav.openLanSshGuide() : openLanSshGuide())}
                    />
                    {canManageHostNetwork && (
                        <Item
                            title={zh ? '宿主机网络与风控配置' : 'Host Network & Anti-Risk'}
                            subtitle={zh
                                ? '实时防封风控体检（出口 IP / 时区 / 定位 / DNS / IPv6）与 FRP / Tailscale / Cloudflare 一键脚本'
                                : 'Live anti-risk audit (egress IP, timezone, location, DNS/IPv6) & FRP / Tailscale / Cloudflare scripts'}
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
        </View>
    );
}

function DeviceCard({ machine, expanded, onToggle, onNavigate }: {
    machine: Machine;
    expanded: boolean;
    onToggle: () => void;
    onNavigate?: () => void;
}) {
    const router = useRouter();
    const settingsNav = useSettingsNavigation();
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const [stopping, setStopping] = React.useState(false);

    const name = machineDisplayName(machine, machine.id.slice(0, 8));
    const online = machine.active;
    const meta = machine.metadata;
    const version = machineAgentVersion(machine);
    const cliAccountSummary = summarizeMachineCliAccounts(meta?.cliAccounts);

    // The body stays mounted and its height is animated, rather than being
    // unmounted behind a fade: an exiting element keeps its place in the layout
    // while it plays, so the rows below it sat under a block that was supposed
    // to be gone. Its own height is measured, so nothing has to be guessed.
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
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: online ? colors.brand : colors.offline }} />
                }
                showChevron={false}
                showDivider={!expanded}
                rightElement={
                    <Animated.View style={chevronStyle}>
                        <Ionicons name="chevron-down" size={16} color={theme.colors.groupped.chevron} />
                    </Animated.View>
                }
                onPress={onToggle}
            />
            <Animated.View
                style={[{ overflow: 'hidden' }, bodyStyle]}
                pointerEvents={expanded ? 'auto' : 'none'}
                accessibilityElementsHidden={!expanded}
                importantForAccessibility={expanded ? 'auto' : 'no-hide-descendants'}
            >
                <View style={NESTED_GROUP} onLayout={(event) => {
                    const next = Math.round(event.nativeEvent.layout.height);
                    setBodyHeight((current) => (Math.abs(current - next) < 1 ? current : next));
                }}>
                    <Item
                        title={t('localFeatures.workspaceDirTitle')}
                        subtitle={meta?.defaultWorkspaceDir || meta?.homeDir || '~'}
                        detail={online ? t('localFeatures.workspaceDirChange') : undefined}
                        disabled={!online}
                        showChevron={online}
                        onPress={online ? () => openWorkspaceDirDialog(machine.id) : undefined}
                    />
                    <Item
                        title={t('lmc.concurrency.settingsTitle')}
                        subtitle={formatConcurrencySummary(meta?.concurrencyLimits)}
                        detail={online ? t('lmc.concurrency.settingsAdjust') : undefined}
                        disabled={!online}
                        showChevron={online}
                        onPress={online ? () => openConcurrencySettingsDialog(machine.id) : undefined}
                    />
                    <DeviceCliAuthRows
                        machineId={machine.id}
                        online={online}
                        active={expanded}
                    />
                    <RuntimeUpdatesRows
                        machineId={machine.id}
                        supported={meta?.managedUpgrades === true}
                        online={online}
                        // A folded device is not worth a request every five
                        // seconds; its rows keep whatever they last showed.
                        polling={expanded}
                    />
                    <Item
                        title={zh ? 'Antigravity 会话存储' : 'Antigravity Storage'}
                        subtitle={zh ? '查看本地对话占用，无损压缩或按时间清理旧记录' : 'Inspect disk usage, lossless compact, or clean old sessions'}
                        detail={online ? (zh ? '维护' : 'Manage') : undefined}
                        disabled={!online}
                        showChevron={online}
                        onPress={online ? () => openAgyStorageMaintenanceDialog({ machineId: machine.id, machineName: name }) : undefined}
                    />
                    <Item
                        title={t('lmc.devices.detail')}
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
                            title={t('lmc.devices.stopDaemon')}
                            loading={stopping}
                            showChevron={false}
                            showDivider={false}
                            titleStyle={{ color: theme.colors.textDestructive }}
                            onPress={stopDaemon}
                        />
                    )}
                </View>
            </Animated.View>
        </View>
    );
}
