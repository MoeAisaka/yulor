import { Text } from '@/components/StyledText';
import React from 'react';
import { View, Platform } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { Typography } from '@/constants/Typography';
import { RoundButton } from '@/components/RoundButton';
import { useConnectTerminal } from '@/hooks/useConnectTerminal';
import { Modal } from '@/modal';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useAllMachines, useSharedMachines } from '@/sync/storage';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { collectMachineChoices } from '@/sync/machineChoices';
import { useOfflineMachineTroubleshooting } from '@/hooks/useOfflineMachineTroubleshooting';
import { OnboardingWorkbench } from '@/components/lmc/OnboardingWorkbench';
import { useRouter } from 'expo-router';

const stylesheet = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 32,
    },
    title: {
        marginBottom: 16,
        textAlign: 'center',
        fontSize: 24,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    stateIcon: {
        marginBottom: 20,
    },
    stateTitle: {
        marginBottom: 8,
        paddingHorizontal: 24,
        textAlign: 'center',
        fontSize: 24,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    stateDescription: {
        maxWidth: 360,
        marginBottom: 24,
        paddingHorizontal: 24,
        textAlign: 'center',
        fontSize: 16,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    terminalBlock: {
        backgroundColor: Platform.select({ web: theme.colors.surfaceHighest, default: theme.colors.surfaceHigh }),
        borderRadius: Platform.select({ web: 8, default: 12 }),
        padding: 20,
        marginHorizontal: 24,
        marginBottom: 20,
        borderWidth: 1,
        borderColor: theme.colors.divider,
    },
    terminalText: {
        ...Typography.mono(),
        fontSize: 16,
        color: theme.colors.status.connected,
    },
    terminalTextFirst: {
        marginBottom: 8,
    },
    stepsContainer: {
        marginTop: 12,
        marginHorizontal: 24,
        marginBottom: 48,
        width: 250,
    },
    stepRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 8,
    },
    stepRowLast: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    stepNumber: {
        width: 24,
        height: 24,
        borderRadius: 12,
        backgroundColor: Platform.select({ web: theme.colors.surfaceHigh, default: theme.colors.surfaceHighest }),
        borderWidth: Platform.OS === 'web' ? 0 : 1,
        borderColor: theme.colors.divider,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: 12,
    },
    stepNumberText: {
        ...Typography.default('semiBold'),
        fontSize: 14,
        color: theme.colors.text,
    },
    stepText: {
        ...Typography.default(),
        fontSize: 18,
        color: theme.colors.textSecondary,
    },
    buttonsContainer: {
        alignItems: 'center',
        width: '100%',
    },
    buttonWrapper: {
        width: 240,
        marginBottom: 12,
    },
    manualUrlButton: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 7,
        minHeight: 40,
        paddingHorizontal: 14,
        borderRadius: 20,
    },
    manualUrlButtonPressed: {
        backgroundColor: theme.colors.surfacePressedOverlay,
    },
    manualUrlButtonText: {
        fontSize: 15,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    secondaryAction: {
        minHeight: 40,
        marginTop: 4,
        paddingHorizontal: 14,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 20,
    },
    secondaryActionPressed: {
        backgroundColor: theme.colors.surfacePressedOverlay,
    },
    secondaryActionText: {
        fontSize: 15,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
}));

export function EmptyMainScreen({
    hasArchivedSessions = false,
    onShowArchived,
}: {
    hasArchivedSessions?: boolean;
    onShowArchived?: () => void;
}) {
    const { connectTerminal, connectWithUrl, isLoading } = useConnectTerminal();
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const router = useRouter();
    const machines = useAllMachines({ includeOffline: true });
    const sharedMachines = useSharedMachines({ includeOffline: true });
    const currentAccount = useCurrentLmcAccount();
    const canManageDevices = currentAccount.isAdmin || currentAccount.showQuota;
    const zh = isChineseLanguage(getCurrentLanguage());
    const machineChoices = React.useMemo(() => collectMachineChoices(machines), [machines]);
    const hasOnlineMachines = machineChoices.some((machine) => machine.online) || sharedMachines.some((machine) => machine.active);
    const hasAnyMachines = machineChoices.length > 0 || sharedMachines.length > 0;
    const troubleshoot = useOfflineMachineTroubleshooting(machineChoices);
    const showArchivedAction = hasArchivedSessions && onShowArchived ? (
        <Pressable
            onPress={onShowArchived}
            accessibilityRole="button"
            style={({ pressed }) => [
                styles.secondaryAction,
                pressed && styles.secondaryActionPressed,
            ]}
        >
            <Text style={styles.secondaryActionText}>{t('sidebar.showArchived')}</Text>
        </Pressable>
    ) : null;
    const enterUrlManually = React.useCallback(async () => {
        const url = await Modal.prompt(
            t('modals.authenticateTerminal'),
            t('modals.pasteUrlFromTerminal'),
            {
                placeholder: t('lmc.empty.pairingTitle'),
                cancelText: t('common.cancel'),
                confirmText: t('common.authenticate'),
            },
        );

        if (url?.trim()) {
            connectWithUrl(url.trim());
        }
    }, [connectWithUrl]);

    if (hasAnyMachines) {
        if (hasOnlineMachines) {
            return (
                <View style={styles.container}>
                    <Ionicons name="terminal-outline" size={56} color={theme.colors.textSecondary} style={styles.stateIcon} />
                    <Text style={styles.stateTitle}>{t('lmc.empty.noSessions')}</Text>
                    <Text style={styles.stateDescription}>{t('lmc.empty.noSessionsHint')}</Text>
                    <RoundButton title={t('lmc.empty.newSession')} size="large" onPress={() => router.navigate('/new')} />
                    {showArchivedAction}
                </View>
            );
        }

        const title = machineChoices.length === 1
            ? t('lmc.empty.unreachable', { name: machineChoices[0].name })
            : t('lmc.empty.noDevices');
        return (
            <View style={styles.container}>
                <Ionicons name="cloud-offline-outline" size={56} color={theme.colors.textSecondary} style={styles.stateIcon} />
                <Text style={styles.stateTitle}>{title}</Text>
                <Text style={styles.stateDescription}>
                    {canManageDevices
                        ? t('lmc.empty.deviceHint')
                        : (zh ? '共享执行设备当前离线，请稍后再试或联系管理员检查。' : 'Shared execution devices are currently offline. Please try again later or contact your administrator.')}
                </Text>
                {canManageDevices && (
                    <RoundButton title={t('lmc.empty.checkConnection')} size="large" onPress={troubleshoot} />
                )}
                {showArchivedAction}
            </View>
        );
    }

    if (!canManageDevices) {
        return (
            <View style={styles.container}>
                <Ionicons name="laptop-outline" size={56} color={theme.colors.textSecondary} style={styles.stateIcon} />
                <Text style={styles.stateTitle}>{zh ? '暂无可用设备' : 'No devices available'}</Text>
                <Text style={styles.stateDescription}>
                    {zh
                        ? '当前账号尚未分配共享执行设备，请联系管理员在成员设置中为你开启设备权限。'
                        : 'No shared execution devices are assigned to your account yet. Ask an administrator to grant access.'}
                </Text>
                {showArchivedAction}
            </View>
        );
    }

    return (
        <OnboardingWorkbench
            onEnterUrlManually={enterUrlManually}
            hasArchivedSessions={hasArchivedSessions}
            onShowArchived={onShowArchived}
        />
    );
}
