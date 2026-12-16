import * as React from 'react';
import { uiTones } from '@/components/ui/tokens';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { dialogButtonTokens } from '@/modal/components/dialogAppearance';
import { useAllMachines, useAllSessions, useSharedMachines } from '@/sync/storage';
import { sessionArchive } from '@/sync/ops';
import { sync } from '@/sync/sync';
import { getSessionName } from '@/utils/sessionUtils';
import { engineKeyForSession, machineDisplayName, type LmcEngineKey } from '@/utils/lmc/deviceEngineGroups';
import {
    evaluateMachineConcurrency,
    type ConcurrencyLimitScope,
    type ParsedConcurrencyLimitError,
} from '@/utils/lmc/sessionConcurrency';
import { showToast } from './Toast';
import { UtilityDialog } from './UtilityDialog';
import { lmcColors } from './lmcColors';
import { t } from '@/text';

export interface ConcurrencyLimitDialogProps {
    machineId: string | null | undefined;
    machineName?: string;
    isSharedMachine: boolean;
    /** Optional parsed server/daemon concurrency error (e.g. machine-wide total limit). */
    limitError?: ParsedConcurrencyLimitError | null;
    /** Optional action label shown in header context ('create' | 'resume' | 'worker'). */
    actionKind?: 'create' | 'resume' | 'worker';
    /** Optional callback invoked when the user clicks "Continue" after freeing a slot. */
    onContinue?: () => void;
    onClose?: () => void;
}

const styles = StyleSheet.create((theme) => ({
    body: {
        padding: 18,
        gap: 14,
    },
    banner: {
        borderRadius: 12,
        borderWidth: 1,
        padding: 13,
        gap: 6,
    },
    bannerHead: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    bannerTitle: {
        flex: 1,
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    bannerDesc: {
        fontSize: 12.5,
        lineHeight: 18,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    sectionHead: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
    },
    sectionTitle: {
        fontSize: 12.5,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    list: {
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.divider,
        overflow: 'hidden',
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
    },
    rowBorder: {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.divider,
    },
    rowInfo: {
        flex: 1,
        minWidth: 0,
        gap: 2,
    },
    rowTitle: {
        fontSize: 13.5,
        lineHeight: 18,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    rowMeta: {
        fontSize: 11.5,
        lineHeight: 15,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    archiveBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        height: 30,
        paddingHorizontal: 10,
        borderRadius: 8,
        borderWidth: 1,
    },
    archiveBtnText: {
        fontSize: 12,
        ...Typography.default('semiBold'),
    },
    emptyBox: {
        padding: 14,
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.divider,
    },
    footer: {
        flexDirection: 'row',
        justifyContent: 'flex-end',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 18,
        paddingVertical: 12,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.divider,
    },
}));

function engineDisplayLabel(key: LmcEngineKey): string {
    switch (key) {
        case 'claude': return 'Claude';
        case 'codex': return 'Codex';
        case 'agy': return 'Antigravity';
        default: return t('lmc.common.otherEngine');
    }
}

export const ConcurrencyLimitDialog = React.memo(function ConcurrencyLimitDialog({
    machineId,
    machineName,
    isSharedMachine,
    limitError,
    onContinue,
    onClose,
}: ConcurrencyLimitDialogProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const sessions = useAllSessions();
    const ownMachines = useAllMachines({ includeOffline: true });
    const sharedMachines = useSharedMachines({ includeOffline: true });

    const [archivingIds, setArchivingIds] = React.useState<Set<string>>(() => new Set());
    const [freedCount, setFreedCount] = React.useState(0);

    React.useEffect(() => {
        void sync.refreshSessions().catch(() => {});
    }, []);

    const ownMachine = machineId ? ownMachines.find((m) => m.id === machineId) : undefined;
    const sharedMachine = machineId ? sharedMachines.find((m) => m.id === machineId) : undefined;
    const resolvedMachineName = machineName
        || (ownMachine ? machineDisplayName(ownMachine, machineId ?? '') : undefined)
        || sharedMachine?.name
        || t('lmc.concurrency.thisDevice');

    const status = React.useMemo(() => evaluateMachineConcurrency({
        machineId,
        sessions,
        isSharedMachine,
        machineMetadata: ownMachine?.metadata ?? null,
        sharedMachine: sharedMachine ?? null,
    }), [machineId, sessions, isSharedMachine, ownMachine?.metadata, sharedMachine]);

    const scope: ConcurrencyLimitScope = limitError?.scope
        ?? (isSharedMachine ? 'account' : 'owner');
    const isMachineScope = scope === 'machine';
    const displayLimit = isMachineScope
        ? (limitError?.limit !== undefined && limitError.limit >= 0 ? limitError.limit : status.machineTotalLimit)
        : (limitError?.limit !== undefined && limitError.limit >= 0 ? limitError.limit : status.limit);
    const serverObservedCurrent = limitError?.current !== undefined
        ? Math.max(0, limitError.current - freedCount)
        : Math.max(0, displayLimit - freedCount);
    const displayCurrent = isMachineScope
        ? serverObservedCurrent
        : (limitError ? Math.max(status.activeCount, serverObservedCurrent) : status.activeCount);

    const slotAvailable = displayLimit === 0
        ? true
        : isMachineScope
            ? (freedCount > 0 && displayCurrent < displayLimit)
            : displayCurrent < displayLimit;

    const handleArchive = React.useCallback(async (sessionId: string) => {
        setArchivingIds((prev) => {
            if (prev.has(sessionId)) return prev;
            const next = new Set(prev);
            next.add(sessionId);
            return next;
        });
        try {
            const res = await sessionArchive(sessionId);
            if (!res.success) {
                showToast(res.message || t('sessionInfo.failedToArchiveSession'), 'error');
                return;
            }
            setFreedCount((n) => n + 1);
            await sync.refreshSessions().catch(() => {});
        } finally {
            setArchivingIds((prev) => {
                if (!prev.has(sessionId)) return prev;
                const next = new Set(prev);
                next.delete(sessionId);
                return next;
            });
        }
    }, []);

    const handleContinue = React.useCallback(() => {
        onClose?.();
        onContinue?.();
    }, [onClose, onContinue]);

    const visibleSessions = status.archivableSessions.slice(0, 8);
    const toneBg = slotAvailable
        ? (theme.dark ? 'rgba(34, 197, 94, 0.12)' : 'rgba(22, 163, 74, 0.08)')
        : (theme.dark ? 'rgba(245, 158, 11, 0.14)' : 'rgba(217, 119, 6, 0.08)');
    const toneBorder = slotAvailable
        ? (theme.dark ? 'rgba(74, 222, 128, 0.34)' : 'rgba(22, 163, 74, 0.28)')
        : (theme.dark ? 'rgba(251, 191, 36, 0.36)' : 'rgba(217, 119, 6, 0.28)');
    const toneIconColor = slotAvailable
        ? (theme.dark ? '#4ADE80' : '#16A34A')
        : uiTones(theme).warning.fg;

    return (
        <UtilityDialog title={t('lmc.concurrency.dialogTitle')} onClose={onClose} maxWidth={540} fitContent>
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={styles.body}>
                <View style={[styles.banner, { backgroundColor: toneBg, borderColor: toneBorder }]}>
                    <View style={styles.bannerHead}>
                        <Ionicons
                            name={slotAvailable ? 'checkmark-circle-outline' : 'alert-circle-outline'}
                            size={18}
                            color={toneIconColor}
                        />
                        <Text style={styles.bannerTitle}>
                            {slotAvailable
                                ? t('lmc.concurrency.slotFreedTitle', { current: displayCurrent, limit: displayLimit })
                                : isMachineScope
                                    ? t('lmc.concurrency.machineLimitTitle', { device: resolvedMachineName, current: displayCurrent, limit: displayLimit })
                                    : t('lmc.concurrency.accountLimitTitle', { device: resolvedMachineName, current: displayCurrent, limit: displayLimit })}
                        </Text>
                    </View>
                    <Text style={styles.bannerDesc}>
                        {slotAvailable
                            ? t('lmc.concurrency.slotFreedBody')
                            : t('lmc.concurrency.archiveGuidanceBody')}
                    </Text>
                    {!slotAvailable && (
                        <Text style={styles.bannerDesc}>
                            {t('lmc.concurrency.archiveSafeNote')}
                        </Text>
                    )}
                </View>

                <View style={styles.sectionHead}>
                    <Text style={styles.sectionTitle}>
                        {t('lmc.concurrency.activeSessionsHeading', { count: status.activeCount })}
                    </Text>
                </View>

                {visibleSessions.length === 0 ? (
                    <View style={styles.emptyBox}>
                        <Text style={styles.bannerDesc}>{t('lmc.concurrency.noOwnActiveSessions')}</Text>
                    </View>
                ) : (
                    <View style={styles.list}>
                        {visibleSessions.map((session, idx) => {
                            const busy = archivingIds.has(session.id);
                            const name = getSessionName(session);
                            const engine = engineDisplayLabel(engineKeyForSession(session));
                            const stateLabel = session.thinking
                                ? t('lmc.concurrency.sessionBusy')
                                : t('lmc.concurrency.sessionIdle');
                            return (
                                <View key={session.id} style={[styles.row, idx > 0 && styles.rowBorder]}>
                                    <View style={styles.rowInfo}>
                                        <Text numberOfLines={1} style={styles.rowTitle}>{name}</Text>
                                        <Text numberOfLines={1} style={styles.rowMeta}>{`${engine} · ${stateLabel}`}</Text>
                                    </View>
                                    <Pressable
                                        accessibilityRole="button"
                                        disabled={busy}
                                        onPress={() => { void handleArchive(session.id); }}
                                        style={({ pressed }) => [
                                            styles.archiveBtn,
                                            {
                                                borderColor: colors.border,
                                                backgroundColor: theme.dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.03)',
                                                opacity: busy ? 0.55 : pressed ? 0.72 : 1,
                                            },
                                        ]}
                                    >
                                        {busy ? (
                                            <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                                        ) : (
                                            <>
                                                <Ionicons name="archive-outline" size={14} color={theme.colors.text} />
                                                <Text style={[styles.archiveBtnText, { color: theme.colors.text }]}>
                                                    {t('lmc.concurrency.archiveToFree')}
                                                </Text>
                                            </>
                                        )}
                                    </Pressable>
                                </View>
                            );
                        })}
                    </View>
                )}
            </ScrollView>

            <View style={styles.footer}>
                <Pressable
                    accessibilityRole="button"
                    onPress={onClose}
                    style={({ pressed }) => ({
                        ...dialogButtonTokens(theme).baseButton,
                        ...dialogButtonTokens(theme).cancelButton,
                        opacity: pressed ? 0.8 : 1,
                    })}
                >
                    <Text numberOfLines={1} style={{ ...dialogButtonTokens(theme).text, fontWeight: '600' }}>
                        {t('lmc.common.close')}
                    </Text>
                </Pressable>
                {onContinue && slotAvailable && (
                    <Pressable
                        accessibilityRole="button"
                        onPress={handleContinue}
                        style={({ pressed }) => ({
                            ...dialogButtonTokens(theme).baseButton,
                            ...dialogButtonTokens(theme).primaryButton,
                            opacity: pressed ? 0.85 : 1,
                        })}
                    >
                        <Text numberOfLines={1} style={{ ...dialogButtonTokens(theme).text, color: '#FFFFFF', fontWeight: '600' }}>
                            {t('lmc.concurrency.continueAction')}
                        </Text>
                    </Pressable>
                )}
            </View>
        </UtilityDialog>
    );
});

export function openConcurrencyLimitDialog(props: Omit<ConcurrencyLimitDialogProps, 'onClose'>) {
    Modal.show({
        component: ConcurrencyLimitDialog,
        props,
        blurBackdrop: true,
        animateExit: true,
    });
}
