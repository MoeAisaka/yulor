import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useAllMachines, useSession } from '@/sync/storage';
import { useAccountQuota } from '@/sync/useAccountQuota';
import { formatMachineQuotaHint, type QuotaProviderEngine } from '@/sync/quotaDisplay';
import { isSwitchableEngine, type SwitchableEngine } from '@/sync/engineSwitch';
import {
    getMigrationTargetMachines,
    migrateSessionToMachine,
    type MigrationStage,
} from '@/sync/machineMigration';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { isChineseLanguage, t } from '@/text';
import { UtilityDialog } from './UtilityDialog';
import { lmcColors } from './lmcColors';
import { showToast } from './Toast';

const ENGINE_OPTIONS: ReadonlyArray<{ key: SwitchableEngine; label: string }> = [
    { key: 'agy', label: 'Antigravity' },
    { key: 'claude', label: 'Claude Code' },
    { key: 'codex', label: 'Codex' },
];

const styles = StyleSheet.create((theme) => ({
    body: { padding: 16, gap: 14 },
    intro: { fontSize: 13, lineHeight: 19, color: theme.colors.textSecondary, ...Typography.default() },
    sectionLabel: { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') },
    engineRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    engineChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 999,
        borderWidth: 1,
    },
    engineChipText: { fontSize: 12.5, lineHeight: 16, ...Typography.default('semiBold') },
    list: { gap: 8 },
    card: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: 12,
        borderWidth: 1,
    },
    dot: { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
    cardMain: { flex: 1, minWidth: 0, gap: 3 },
    cardTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    cardTitle: { flexShrink: 1, minWidth: 0, fontSize: 14.5, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') },
    platformBadge: {
        fontSize: 10.5,
        lineHeight: 14,
        color: theme.colors.textSecondary,
        paddingHorizontal: 5,
        paddingVertical: 1,
        borderRadius: 4,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)',
        ...Typography.default(),
    },
    cardSub: { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() },
    statusBanner: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 10,
        borderWidth: 1,
    },
    statusText: { flex: 1, fontSize: 12.5, lineHeight: 18, ...Typography.default() },
    empty: {
        paddingVertical: 20,
        alignItems: 'center',
        gap: 6,
    },
}));

export function MigrateMachineDialog({ sessionId, onClose }: { sessionId: string; onClose?: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const session = useSession(sessionId);
    const machines = useAllMachines({ includeOffline: true });
    const accountQuota = useAccountQuota();

    const currentFlavor: SwitchableEngine = isSwitchableEngine(session?.metadata?.flavor)
        ? (session!.metadata!.flavor as SwitchableEngine)
        : 'agy';
    const [targetFlavor, setTargetFlavor] = React.useState<SwitchableEngine>(currentFlavor);
    const [busyMachineId, setBusyMachineId] = React.useState<string | null>(null);
    const [stage, setStage] = React.useState<MigrationStage | null>(null);
    const [errorText, setErrorText] = React.useState<string | null>(null);

    const targets = React.useMemo(
        () => getMigrationTargetMachines(session, machines),
        [session, machines],
    );

    const sourceMachine = machines.find((m) => m.id === session?.metadata?.machineId);
    const sourceName = sourceMachine
        ? machineDisplayName(sourceMachine, sourceMachine.id.slice(0, 8))
        : (session?.metadata?.host ?? '');

    const stageLabel = stage === 'probing'
        ? t('sessionInfo.migrateStageProbing')
        : stage === 'releasing'
            ? t('sessionInfo.migrateStageReleasing')
            : stage === 'transferring'
                ? (isChineseLanguage() ? '正在无损加密传输原生会话上下文…' : 'Transferring encrypted native session context…')
                : stage === 'adopting'
                    ? t('sessionInfo.migrateStageAdopting')
                    : null;

    const handleSelectMachine = async (targetMachineId: string) => {
        if (busyMachineId) return;
        setErrorText(null);
        setBusyMachineId(targetMachineId);
        setStage('probing');
        try {
            const result = await migrateSessionToMachine({
                sessionId,
                targetMachineId,
                targetFlavor,
                onStage: setStage,
            });
            showToast(
                t('sessionInfo.migrateSuccess', {
                    machine: result.targetMachineName,
                    note: result.syncNote || result.resolvedPath,
                }),
                'info',
            );
            onClose?.();
        } catch (error) {
            setErrorText(error instanceof Error ? error.message : t('sessionInfo.migrateFailed'));
        } finally {
            setBusyMachineId(null);
            setStage(null);
        }
    };

    return (
        <UtilityDialog
            title={t('sessionInfo.migrateMachine')}
            onClose={busyMachineId ? undefined : onClose}
            maxWidth={540}
            fitContent
            testID="migrate-machine-dialog"
        >
            <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={styles.body}>
                <Text style={styles.intro}>
                    {t('sessionInfo.migrateMachineIntro', { machine: sourceName || t('status.unknown') })}
                </Text>

                <View style={{ gap: 6 }}>
                    <Text style={styles.sectionLabel}>{t('sessionInfo.migrateTargetEngine')}</Text>
                    <View style={styles.engineRow}>
                        {ENGINE_OPTIONS.map((opt) => {
                            const active = targetFlavor === opt.key;
                            return (
                                <Pressable
                                    key={opt.key}
                                    disabled={Boolean(busyMachineId)}
                                    accessibilityRole="radio"
                                    accessibilityState={{ selected: active }}
                                    onPress={() => setTargetFlavor(opt.key)}
                                    style={({ pressed }) => [
                                        styles.engineChip,
                                        {
                                            borderColor: active
                                                ? (theme.dark ? 'rgba(112,167,255,0.5)' : 'rgba(0,96,240,0.4)')
                                                : theme.colors.divider,
                                            backgroundColor: active
                                                ? (theme.dark ? 'rgba(112,167,255,0.14)' : 'rgba(0,96,240,0.08)')
                                                : (pressed ? theme.colors.surfacePressed : theme.colors.surfaceHigh),
                                        },
                                    ]}
                                >
                                    <ProviderIcon kind={opt.key} size={13} />
                                    <Text style={[styles.engineChipText, { color: active ? colors.brandInk : theme.colors.text }]}>
                                        {opt.label}{opt.key === currentFlavor ? ` (${t('sessionInfo.migrateCurrent')})` : ''}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>
                </View>

                <View style={{ gap: 6 }}>
                    <Text style={styles.sectionLabel}>{t('sessionInfo.migrateSelectMachine')}</Text>
                    {targets.length === 0 ? (
                        <View style={styles.empty}>
                            <Ionicons name="desktop-outline" size={24} color={theme.colors.textSecondary} />
                            <Text style={styles.intro}>{t('sessionInfo.migrateNoOtherMachines')}</Text>
                        </View>
                    ) : (
                        <View style={styles.list}>
                            {targets.map((candidate) => {
                                const disabled = Boolean(candidate.disabledReason || busyMachineId);
                                const isRunningThis = busyMachineId === candidate.machine.id;
                                const quotaEngine: QuotaProviderEngine = targetFlavor;
                                const quotaHint = formatMachineQuotaHint({
                                    engine: quotaEngine,
                                    slot: candidate.machine.metadata?.cliAccounts?.[quotaEngine],
                                    snapshot: accountQuota.byMachine[candidate.machine.id] ?? null,
                                    now: accountQuota.now,
                                    online: candidate.online,
                                });
                                const statusSub = candidate.disabledReason === 'offline'
                                    ? t('lmc.devices.offline')
                                    : candidate.disabledReason === 'upgrade-required'
                                        ? t('sessionInfo.migrateUpgradeRequired')
                                        : t('status.online');
                                const subtitle = [statusSub, quotaHint].filter(Boolean).join(' · ');
                                return (
                                    <Pressable
                                        key={candidate.machine.id}
                                        testID={`migrate-target-${candidate.machine.id}`}
                                        accessibilityRole="button"
                                        disabled={disabled}
                                        onPress={() => { void handleSelectMachine(candidate.machine.id); }}
                                        style={({ pressed }) => [
                                            styles.card,
                                            {
                                                borderColor: isRunningThis
                                                    ? colors.brandInk
                                                    : theme.colors.divider,
                                                backgroundColor: pressed && !disabled
                                                    ? theme.colors.surfacePressed
                                                    : theme.colors.surfaceHigh,
                                                opacity: candidate.disabledReason ? 0.55 : 1,
                                            },
                                        ]}
                                    >
                                        <View style={[styles.dot, { backgroundColor: candidate.online ? colors.brandInk : colors.offline }]} />
                                        <View style={styles.cardMain}>
                                            <View style={styles.cardTitleRow}>
                                                <Text numberOfLines={1} style={styles.cardTitle}>{candidate.name}</Text>
                                                {candidate.machine.metadata?.platform && (
                                                    <Text style={styles.platformBadge}>{candidate.machine.metadata.platform}</Text>
                                                )}
                                            </View>
                                            <Text numberOfLines={2} style={styles.cardSub}>{subtitle}</Text>
                                        </View>
                                        {isRunningThis ? (
                                            <ActivityIndicator size="small" color={colors.brandInk} />
                                        ) : (
                                            <Ionicons
                                                name="arrow-forward-circle-outline"
                                                size={20}
                                                color={candidate.disabledReason ? theme.colors.textSecondary : colors.brandInk}
                                            />
                                        )}
                                    </Pressable>
                                );
                            })}
                        </View>
                    )}
                </View>

                {stageLabel && (
                    <View style={[styles.statusBanner, { borderColor: colors.border, backgroundColor: theme.colors.surfaceHigh }]}>
                        <ActivityIndicator size="small" color={colors.brandInk} />
                        <Text style={[styles.statusText, { color: theme.colors.text }]}>{stageLabel}</Text>
                    </View>
                )}

                {errorText && (
                    <View style={[styles.statusBanner, { borderColor: theme.colors.status.error, backgroundColor: theme.dark ? 'rgba(255,69,58,0.12)' : 'rgba(244,67,54,0.06)' }]}>
                        <Ionicons name="alert-circle-outline" size={16} color={theme.colors.status.error} />
                        <Text style={[styles.statusText, { color: theme.colors.status.error }]}>{errorText}</Text>
                    </View>
                )}
            </ScrollView>
        </UtilityDialog>
    );
}

export function openMigrateMachineDialog(sessionId: string) {
    Modal.show({
        component: MigrateMachineDialog,
        props: { sessionId },
        blurBackdrop: true,
    });
}
