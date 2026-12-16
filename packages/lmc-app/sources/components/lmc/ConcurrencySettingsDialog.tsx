import * as React from 'react';
import { ActivityIndicator, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { dialogButtonTokens } from '@/modal/components/dialogAppearance';
import { useAllSessions, useMachine } from '@/sync/storage';
import { machineSetConcurrencyLimits } from '@/sync/ops';
import { sync } from '@/sync/sync';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import {
    DEFAULT_MACHINE_TOTAL_CONCURRENCY_LIMIT,
    DEFAULT_OWNER_CONCURRENCY_LIMIT,
    DEFAULT_SHARED_ACCOUNT_CONCURRENCY_LIMIT,
} from '@/utils/lmc/sessionConcurrency';
import { isSessionArchived } from '@/sync/sessionArchive';
import { showToast } from './Toast';
import { UtilityDialog } from './UtilityDialog';
import { lmcColors } from './lmcColors';
import { t } from '@/text';

const MAX_LIMIT = 200;

export interface MachineConcurrencyValues {
    sharedAccount: number;
    owner: number;
    machineTotal: number;
}

export function resolveMachineConcurrencyValues(
    limits?: { sharedAccount?: number; owner?: number; machineTotal?: number } | null,
): MachineConcurrencyValues {
    return {
        sharedAccount: typeof limits?.sharedAccount === 'number' && limits.sharedAccount >= 0
            ? limits.sharedAccount
            : DEFAULT_SHARED_ACCOUNT_CONCURRENCY_LIMIT,
        owner: typeof limits?.owner === 'number' && limits.owner >= 0
            ? limits.owner
            : DEFAULT_OWNER_CONCURRENCY_LIMIT,
        machineTotal: typeof limits?.machineTotal === 'number' && limits.machineTotal >= 0
            ? limits.machineTotal
            : DEFAULT_MACHINE_TOTAL_CONCURRENCY_LIMIT,
    };
}

export function formatConcurrencySummary(
    limits?: { sharedAccount?: number; owner?: number; machineTotal?: number } | null,
): string {
    const resolved = resolveMachineConcurrencyValues(limits);
    const fmt = (n: number) => (n === 0 ? t('lmc.concurrency.settingsUnlimited') : String(n));
    return t('lmc.concurrency.settingsSummary', {
        member: fmt(resolved.sharedAccount),
        owner: fmt(resolved.owner),
        total: fmt(resolved.machineTotal),
    });
}

const PRESETS: Array<{
    key: 'conservative' | 'recommended' | 'generous';
    values: MachineConcurrencyValues;
}> = [
    { key: 'conservative', values: { sharedAccount: 4, owner: 8, machineTotal: 20 } },
    { key: 'recommended', values: { sharedAccount: 6, owner: 12, machineTotal: 30 } },
    { key: 'generous', values: { sharedAccount: 10, owner: 16, machineTotal: 40 } },
];

const styles = StyleSheet.create((theme) => ({
    body: {
        padding: 18,
        gap: 14,
    },
    summaryCard: {
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        padding: 12,
        gap: 4,
    },
    summaryHead: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
    },
    deviceName: {
        flex: 1,
        minWidth: 0,
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    livePill: {
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
    },
    livePillText: {
        fontSize: 11.5,
        ...Typography.default('semiBold'),
    },
    hintText: {
        fontSize: 12,
        lineHeight: 17,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    presetRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
    },
    presetBtn: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 999,
        borderWidth: 1,
    },
    presetText: {
        fontSize: 12,
        ...Typography.default('semiBold'),
    },
    fieldList: {
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.divider,
        overflow: 'hidden',
    },
    fieldRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        paddingHorizontal: 13,
        paddingVertical: 11,
    },
    fieldRowBorder: {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.divider,
    },
    fieldInfo: {
        flex: 1,
        minWidth: 0,
        gap: 2,
    },
    fieldLabel: {
        fontSize: 13.5,
        lineHeight: 18,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    fieldDesc: {
        fontSize: 11.5,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    stepper: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    stepBtn: {
        width: 30,
        height: 30,
        borderRadius: 8,
        borderWidth: 1,
        alignItems: 'center',
        justifyContent: 'center',
    },
    numInput: {
        width: 54,
        height: 30,
        borderRadius: 8,
        borderWidth: 1,
        textAlign: 'center',
        fontSize: 13.5,
        paddingHorizontal: 6,
        ...Typography.mono('semiBold'),
    },
    ramBox: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
        borderRadius: 10,
        borderWidth: 1,
        paddingHorizontal: 12,
        paddingVertical: 9,
    },
    errorText: {
        fontSize: 12.5,
        lineHeight: 18,
        color: theme.colors.textDestructive,
        ...Typography.default(),
    },
    footer: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 18,
        paddingVertical: 12,
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: theme.colors.divider,
    },
    footerRight: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
    },
}));

function clampLimit(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(MAX_LIMIT, Math.round(value)));
}

export const ConcurrencySettingsDialog = React.memo(function ConcurrencySettingsDialog({
    machineId,
    onClose,
}: {
    machineId: string;
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const machine = useMachine(machineId);
    const allSessions = useAllSessions();

    const initial = React.useMemo(
        () => resolveMachineConcurrencyValues(machine?.metadata?.concurrencyLimits),
        [machine?.metadata?.concurrencyLimits],
    );

    const [sharedAccount, setSharedAccount] = React.useState<number>(initial.sharedAccount);
    const [owner, setOwner] = React.useState<number>(initial.owner);
    const [machineTotal, setMachineTotal] = React.useState<number>(initial.machineTotal);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');

    // Sync local state if machine metadata refreshes before the user edits.
    const dirtyRef = React.useRef(false);
    React.useEffect(() => {
        if (!dirtyRef.current) {
            setSharedAccount(initial.sharedAccount);
            setOwner(initial.owner);
            setMachineTotal(initial.machineTotal);
        }
    }, [initial.machineTotal, initial.owner, initial.sharedAccount]);

    const liveActiveOnMachine = React.useMemo(() => {
        const localCount = allSessions.filter((s) =>
            s.active
            && !s.metadata?.isSideChat
            && !isSessionArchived(s)
            && s.metadata?.machineId === machineId,
        ).length;
        const pools = machine?.daemonState?.clusterPools;
        if (!pools || typeof pools !== 'object') return localCount;
        const reportedTotal = typeof pools.hostActiveTotal === 'number' && Number.isFinite(pools.hostActiveTotal) && pools.hostActiveTotal >= 0
            ? Math.floor(pools.hostActiveTotal)
            : 0;
        let engineSum = 0;
        for (const eng of ['claude', 'codex', 'agy'] as const) {
            const n = pools[eng]?.activeSessions;
            if (typeof n === 'number' && Number.isFinite(n) && n > 0) engineSum += Math.floor(n);
        }
        return Math.max(localCount, reportedTotal, engineSum);
    }, [allSessions, machine?.daemonState?.clusterPools, machineId]);

    const online = Boolean(machine?.active);
    const deviceName = machine ? machineDisplayName(machine, machineId.slice(0, 8)) : machineId;
    const unchanged = sharedAccount === initial.sharedAccount
        && owner === initial.owner
        && machineTotal === initial.machineTotal;

    const applyValues = (next: MachineConcurrencyValues) => {
        dirtyRef.current = true;
        setSharedAccount(clampLimit(next.sharedAccount));
        setOwner(clampLimit(next.owner));
        setMachineTotal(clampLimit(next.machineTotal));
        setError('');
    };

    const handleSave = async () => {
        if (!online || saving) return;
        setSaving(true);
        setError('');
        try {
            const res = await machineSetConcurrencyLimits(machineId, {
                sharedAccount: clampLimit(sharedAccount),
                owner: clampLimit(owner),
                machineTotal: clampLimit(machineTotal),
            });
            if (!res.ok) {
                setError(res.error);
                return;
            }
            await sync.refreshMachines().catch(() => {});
            showToast(t('lmc.concurrency.settingsSaved'), 'info');
            onClose?.();
        } finally {
            setSaving(false);
        }
    };

    const rows: Array<{
        key: string;
        label: string;
        desc: string;
        value: number;
        onChange: (next: number) => void;
    }> = [
        {
            key: 'sharedAccount',
            label: t('lmc.concurrency.settingsMemberLabel'),
            desc: t('lmc.concurrency.settingsMemberDesc'),
            value: sharedAccount,
            onChange: (n) => { dirtyRef.current = true; setSharedAccount(clampLimit(n)); setError(''); },
        },
        {
            key: 'owner',
            label: t('lmc.concurrency.settingsOwnerLabel'),
            desc: t('lmc.concurrency.settingsOwnerDesc'),
            value: owner,
            onChange: (n) => { dirtyRef.current = true; setOwner(clampLimit(n)); setError(''); },
        },
        {
            key: 'machineTotal',
            label: t('lmc.concurrency.settingsTotalLabel'),
            desc: t('lmc.concurrency.settingsTotalDesc'),
            value: machineTotal,
            onChange: (n) => { dirtyRef.current = true; setMachineTotal(clampLimit(n)); setError(''); },
        },
    ];

    const perAccountExceedsTotal = machineTotal > 0 && (sharedAccount > machineTotal || owner > machineTotal);
    const estRamGb = (machineTotal * 0.5).toFixed(1);
    const mutedBg = theme.dark ? 'rgba(255,255,255,0.035)' : 'rgba(15,23,42,0.025)';

    return (
        <UtilityDialog title={t('lmc.concurrency.settingsDialogTitle')} onClose={onClose} maxWidth={540} fitContent>
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
                <View style={[styles.summaryCard, { backgroundColor: mutedBg }]}>
                    <View style={styles.summaryHead}>
                        <Text numberOfLines={1} style={styles.deviceName}>{deviceName}</Text>
                        <View style={[styles.livePill, {
                            borderColor: online
                                ? (theme.dark ? 'rgba(74,222,128,0.34)' : 'rgba(22,163,74,0.28)')
                                : colors.border,
                            backgroundColor: online
                                ? (theme.dark ? 'rgba(34,197,94,0.12)' : 'rgba(22,163,74,0.08)')
                                : mutedBg,
                        }]}>
                            <Text style={[styles.livePillText, {
                                color: online ? (theme.dark ? '#4ADE80' : '#16A34A') : theme.colors.textSecondary,
                            }]}>
                                {t('lmc.concurrency.settingsLiveActive', { count: liveActiveOnMachine })}
                            </Text>
                        </View>
                    </View>
                    <Text style={styles.hintText}>{t('lmc.concurrency.settingsIntro')}</Text>
                </View>

                <View style={styles.presetRow}>
                    {PRESETS.map((preset) => {
                        const active = sharedAccount === preset.values.sharedAccount
                            && owner === preset.values.owner
                            && machineTotal === preset.values.machineTotal;
                        const labelKey = preset.key === 'conservative'
                            ? 'lmc.concurrency.settingsPresetConservative'
                            : preset.key === 'recommended'
                                ? 'lmc.concurrency.settingsPresetRecommended'
                                : 'lmc.concurrency.settingsPresetGenerous';
                        return (
                            <Pressable
                                key={preset.key}
                                accessibilityRole="button"
                                disabled={saving}
                                onPress={() => applyValues(preset.values)}
                                style={({ pressed }) => [
                                    styles.presetBtn,
                                    {
                                        borderColor: active ? colors.brandInk : colors.border,
                                        backgroundColor: active
                                            ? (theme.dark ? 'rgba(0,96,240,0.22)' : 'rgba(0,96,240,0.09)')
                                            : mutedBg,
                                        opacity: pressed ? 0.72 : 1,
                                    },
                                ]}
                            >
                                <Text style={[styles.presetText, { color: active ? colors.brandInk : theme.colors.text }]}>
                                    {t(labelKey)}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>

                <View style={styles.fieldList}>
                    {rows.map((row, idx) => (
                        <View key={row.key} style={[styles.fieldRow, idx > 0 && styles.fieldRowBorder]}>
                            <View style={styles.fieldInfo}>
                                <Text style={styles.fieldLabel}>{row.label}</Text>
                                <Text style={styles.fieldDesc}>
                                    {row.value === 0
                                        ? `${row.desc} · ${t('lmc.concurrency.settingsUnlimited')}`
                                        : row.desc}
                                </Text>
                            </View>
                            <View style={styles.stepper}>
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={`- ${row.label}`}
                                    disabled={saving || row.value <= 0}
                                    onPress={() => row.onChange(row.value - 1)}
                                    style={({ pressed }) => [
                                        styles.stepBtn,
                                        {
                                            borderColor: colors.border,
                                            backgroundColor: mutedBg,
                                            opacity: saving || row.value <= 0 ? 0.35 : pressed ? 0.7 : 1,
                                        },
                                    ]}
                                >
                                    <Ionicons name="remove" size={16} color={theme.colors.text} />
                                </Pressable>
                                <TextInput
                                    accessibilityLabel={row.label}
                                    value={String(row.value)}
                                    keyboardType="number-pad"
                                    editable={!saving}
                                    onChangeText={(text) => {
                                        const cleaned = text.replace(/[^0-9]/g, '');
                                        row.onChange(cleaned === '' ? 0 : Number(cleaned));
                                    }}
                                    style={[
                                        styles.numInput,
                                        {
                                            borderColor: colors.border,
                                            color: theme.colors.text,
                                            backgroundColor: theme.colors.surface,
                                        },
                                    ]}
                                />
                                <Pressable
                                    accessibilityRole="button"
                                    accessibilityLabel={`+ ${row.label}`}
                                    disabled={saving || row.value >= MAX_LIMIT}
                                    onPress={() => row.onChange(row.value + 1)}
                                    style={({ pressed }) => [
                                        styles.stepBtn,
                                        {
                                            borderColor: colors.border,
                                            backgroundColor: mutedBg,
                                            opacity: saving || row.value >= MAX_LIMIT ? 0.35 : pressed ? 0.7 : 1,
                                        },
                                    ]}
                                >
                                    <Ionicons name="add" size={16} color={theme.colors.text} />
                                </Pressable>
                            </View>
                        </View>
                    ))}
                </View>

                <View style={[styles.ramBox, {
                    borderColor: perAccountExceedsTotal
                        ? (theme.dark ? 'rgba(251,191,36,0.36)' : 'rgba(217,119,6,0.28)')
                        : theme.colors.divider,
                    backgroundColor: perAccountExceedsTotal
                        ? (theme.dark ? 'rgba(245,158,11,0.12)' : 'rgba(217,119,6,0.07)')
                        : mutedBg,
                }]}>
                    <Ionicons
                        name={perAccountExceedsTotal ? 'warning-outline' : 'hardware-chip-outline'}
                        size={16}
                        color={perAccountExceedsTotal ? (theme.dark ? '#FBBF24' : '#D97706') : theme.colors.textSecondary}
                        style={{ marginTop: 1 }}
                    />
                    <View style={{ flex: 1, gap: 3 }}>
                        <Text style={styles.hintText}>
                            {machineTotal === 0
                                ? t('lmc.concurrency.settingsRamUnlimitedNote')
                                : t('lmc.concurrency.settingsRamEstimate', { gb: estRamGb, total: machineTotal })}
                        </Text>
                        {perAccountExceedsTotal && (
                            <Text style={[styles.hintText, { color: theme.dark ? '#FDE68A' : '#B45309' }]}>
                                {t('lmc.concurrency.settingsTotalOrderWarning')}
                            </Text>
                        )}
                    </View>
                </View>

                {!!error && <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text>}
            </ScrollView>

            <View style={styles.footer}>
                <Pressable
                    accessibilityRole="button"
                    disabled={saving}
                    onPress={() => applyValues({
                        sharedAccount: DEFAULT_SHARED_ACCOUNT_CONCURRENCY_LIMIT,
                        owner: DEFAULT_OWNER_CONCURRENCY_LIMIT,
                        machineTotal: DEFAULT_MACHINE_TOTAL_CONCURRENCY_LIMIT,
                    })}
                    style={({ pressed }) => ({ borderRadius: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 6,
                        opacity: saving ? 0.4 : pressed ? 0.7 : 1,
                    })}
                >
                    <Text style={{ fontSize: 12.5, color: colors.brandInk, ...Typography.default('semiBold') }}>
                        {t('lmc.concurrency.settingsResetDefault')}
                    </Text>
                </Pressable>
                <View style={styles.footerRight}>
                    <Pressable
                        accessibilityRole="button"
                        disabled={saving}
                        onPress={onClose}
                        style={({ pressed }) => ({
                            ...dialogButtonTokens(theme).baseButton,
                            ...dialogButtonTokens(theme).cancelButton,
                            opacity: saving ? 0.45 : pressed ? 0.8 : 1,
                        })}
                    >
                        <Text numberOfLines={1} style={{ ...dialogButtonTokens(theme).text, fontWeight: '600' }}>
                            {t('common.cancel')}
                        </Text>
                    </Pressable>
                    <Pressable
                        accessibilityRole="button"
                        disabled={!online || saving || unchanged}
                        onPress={() => { void handleSave(); }}
                        style={({ pressed }) => ({
                            ...dialogButtonTokens(theme).baseButton,
                            ...dialogButtonTokens(theme).primaryButton,
                            opacity: !online || saving || unchanged ? 0.45 : pressed ? 0.85 : 1,
                        })}
                    >
                        {saving ? (
                            <ActivityIndicator size="small" color="#FFFFFF" />
                        ) : (
                            <Text numberOfLines={1} style={{ ...dialogButtonTokens(theme).text, color: '#FFFFFF', fontWeight: '600' }}>
                                {t('common.save')}
                            </Text>
                        )}
                    </Pressable>
                </View>
            </View>
        </UtilityDialog>
    );
});

export function openConcurrencySettingsDialog(machineId: string) {
    Modal.show({
        component: ConcurrencySettingsDialog,
        props: { machineId },
        blurBackdrop: true,
        animateExit: true,
    });
}
