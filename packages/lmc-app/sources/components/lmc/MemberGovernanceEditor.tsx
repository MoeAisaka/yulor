import React from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import {
    getMemberMachineGrants,
    getMemberPolicy,
    migrateMemberMachine,
    putMemberMachineGrants,
    putMemberPolicy,
    type EffortLevelName,
    type LmcAccount,
    type MemberMachineMigrationResult,
    type PolicyEngine,
    type PromptReviewLevel,
} from '@/sync/apiAccounts';
import { Modal } from '@/modal';
import { isMachineOnline } from '@/utils/machineUtils';
import type { Machine } from '@/sync/storageTypes';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import {
    SHARED_ENGINE_LABELS,
    SHARED_MACHINE_ENGINES,
    resolveAllowedMachineEngines,
    toggleMachineGrantEngine,
    type OnboardingMachineAction,
    type SharedMachineEngine,
} from '@/utils/lmc/machineEngineGrants';
import { lmcColors } from './lmcColors';
import { MemberManagedSecretsSection } from './MemberManagedSecretsSection';
import { MemberPolicyFields, buildMemberGovernancePolicyPatch } from './MemberPolicyFields';
import { t } from '@/text';

export function MemberGovernanceEditor({
    member,
    isSelf,
    machines,
    onSaved,
    onClose,
}: {
    member: LmcAccount;
    isSelf: boolean;
    machines: readonly Machine[];
    onSaved: () => Promise<void> | void;
    onClose: () => void;
}) {
    const { theme } = useUnistyles();
    const { brandInk } = lmcColors(theme);
    const [loading, setLoading] = React.useState(true);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');

    // Machine & CLI grants state
    const [machineActions, setMachineActions] = React.useState<Record<string, OnboardingMachineAction[]>>({});
    // Prompt review level state
    const [promptReviewLevel, setPromptReviewLevel] = React.useState<PromptReviewLevel>(
        member.effectivePolicy?.promptReviewLevel ?? (member.role === 'admin' ? 'none' : 'strict'),
    );
    // Model policy state
    const [allowFastMode, setAllowFastMode] = React.useState<boolean>(
        member.effectivePolicy?.modelPolicy.allowFastMode !== false,
    );
    const [allowedEffortLevels, setAllowedEffortLevels] = React.useState<EffortLevelName[]>(
        member.effectivePolicy?.modelPolicy.allowedEffortLevels ?? [],
    );
    const [allowedModelsByEngine, setAllowedModelsByEngine] = React.useState<Record<PolicyEngine, string[]>>({
        claude: member.effectivePolicy?.modelPolicy.allowedModels.claude ?? [],
        codex: member.effectivePolicy?.modelPolicy.allowedModels.codex ?? [],
        agy: member.effectivePolicy?.modelPolicy.allowedModels.agy ?? [],
    });

    // Member cross-machine migration state
    const [migrateOpen, setMigrateOpen] = React.useState(false);
    const [migrateSourceId, setMigrateSourceId] = React.useState<string>('');
    const [migrateTargetId, setMigrateTargetId] = React.useState<string>('');
    const [migrateSsh, setMigrateSsh] = React.useState(true);
    const [migrateWorkspace, setMigrateWorkspace] = React.useState(true);
    const [migrateSessions, setMigrateSessions] = React.useState(true);
    const [migrateRevokeSource, setMigrateRevokeSource] = React.useState(true);
    const [migrating, setMigrating] = React.useState(false);
    const [migrationReceipt, setMigrationReceipt] = React.useState<MemberMachineMigrationResult | null>(null);

    React.useEffect(() => {
        let alive = true;
        setLoading(true);
        setError('');
        void Promise.all([
            getMemberPolicy(member.id),
            isSelf ? Promise.resolve(null) : getMemberMachineGrants(member.id),
        ])
            .then(([policyRes, grantsRes]) => {
                if (!alive) return;
                setPromptReviewLevel(policyRes.policy.promptReviewLevel);
                setAllowFastMode(policyRes.policy.modelPolicy.allowFastMode !== false);
                setAllowedEffortLevels(policyRes.policy.modelPolicy.allowedEffortLevels ?? []);
                setAllowedModelsByEngine({
                    claude: policyRes.policy.modelPolicy.allowedModels.claude ?? [],
                    codex: policyRes.policy.modelPolicy.allowedModels.codex ?? [],
                    agy: policyRes.policy.modelPolicy.allowedModels.agy ?? [],
                });
                if (grantsRes) {
                    const next: Record<string, OnboardingMachineAction[]> = {};
                    for (const g of grantsRes.grants) {
                        next[g.machineId] = g.actions.length > 0 ? g.actions : ['read', 'execute'];
                    }
                    setMachineActions(next);
                    const firstSource = grantsRes.grants[0]?.machineId ?? '';
                    setMigrateSourceId((cur) => (cur && next[cur] ? cur : firstSource));
                    const firstTarget = machines.find((m) => m.id !== firstSource && isMachineOnline(m))?.id
                        ?? machines.find((m) => m.id !== firstSource)?.id
                        ?? '';
                    setMigrateTargetId((cur) => (cur && cur !== firstSource ? cur : firstTarget));
                }
            })
            .catch((e) => {
                if (!alive) return;
                setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
            })
            .finally(() => {
                if (alive) setLoading(false);
            });
        return () => {
            alive = false;
        };
    }, [member.id, isSelf]);

    const toggleMachine = (machineId: string) => {
        setMachineActions((prev) => {
            if (prev[machineId]) {
                const next = { ...prev };
                delete next[machineId];
                return next;
            }
            return { ...prev, [machineId]: ['read', 'execute'] };
        });
    };

    const toggleMachineEngine = (machineId: string, engine: SharedMachineEngine) => {
        setMachineActions((prev) => {
            const existing = prev[machineId];
            if (!existing) return prev;
            return {
                ...prev,
                [machineId]: toggleMachineGrantEngine(existing, engine),
            };
        });
    };

    const handleMigrateMachine = async () => {
        if (migrating || !migrateSourceId || !migrateTargetId || migrateSourceId === migrateTargetId) return;
        const srcMachine = machines.find((m) => m.id === migrateSourceId);
        const dstMachine = machines.find((m) => m.id === migrateTargetId);
        const srcName = srcMachine ? machineDisplayName(srcMachine, migrateSourceId.slice(0, 8)) : migrateSourceId.slice(0, 8);
        const dstName = dstMachine ? machineDisplayName(dstMachine, migrateTargetId.slice(0, 8)) : migrateTargetId.slice(0, 8);
        const ok = await Modal.confirm(
            t('lmc.sharing.memberMigrateConfirmTitle'),
            t('lmc.sharing.memberMigrateConfirmBody', {
                member: formatMemberUsernameWithNote(member.username, member.adminNote, member.id),
                source: srcName,
                target: dstName,
            }),
            { confirmText: t('lmc.sharing.memberMigrateStart') },
        );
        if (!ok) return;

        setMigrating(true);
        setError('');
        setMigrationReceipt(null);
        try {
            const res = await migrateMemberMachine(member.id, {
                sourceMachineId: migrateSourceId,
                targetMachineId: migrateTargetId,
                includeSsh: migrateSsh,
                includeWorkspace: migrateWorkspace,
                includeSessions: migrateSessions,
                revokeSourceMachine: migrateRevokeSource,
            });
            setMigrationReceipt(res);
            // Refresh member machine grants immediately so checkboxes reflect the migrated state
            const grantsRes = await getMemberMachineGrants(member.id).catch(() => null);
            if (grantsRes) {
                const next: Record<string, OnboardingMachineAction[]> = {};
                for (const g of grantsRes.grants) {
                    next[g.machineId] = g.actions.length > 0 ? g.actions : ['read', 'execute'];
                }
                setMachineActions(next);
                setMigrateSourceId(migrateTargetId);
                const nextTarget = machines.find((m) => m.id !== migrateTargetId && isMachineOnline(m))?.id ?? '';
                setMigrateTargetId(nextTarget);
            }
            await onSaved();
            void import('./Toast').then((m) => m.showToast(t('lmc.sharing.memberMigrateSuccessToast'), 'info')).catch(() => {});
        } catch (e) {
            setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
        } finally {
            setMigrating(false);
        }
    };

    const handleSave = async () => {
        if (saving) return;
        setSaving(true);
        setError('');
        try {
            const tasks: Array<Promise<unknown>> = [
                putMemberPolicy(
                    member.id,
                    buildMemberGovernancePolicyPatch({
                        promptReviewLevel,
                        allowFastMode,
                        allowedEffortLevels,
                        allowedModelsByEngine,
                    }),
                ),
            ];
            if (!isSelf) {
                const grants = Object.entries(machineActions).map(([machineId, actions]) => ({
                    machineId,
                    actions,
                }));
                tasks.push(putMemberMachineGrants(member.id, grants));
            }
            await Promise.all(tasks);
            await onSaved();
            void import('./Toast').then((m) => m.showToast(t('lmc.sharing.memberPolicySaved'), 'info')).catch(() => {});
        } catch (e) {
            setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
        } finally {
            setSaving(false);
        }
    };

    const chipStyle = (selected: boolean) => ({
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: selected
            ? (theme.dark ? 'rgba(112,167,255,0.52)' : theme.colors.textLink)
            : theme.colors.divider,
        backgroundColor: selected
            ? (theme.dark ? 'rgba(0,96,240,0.24)' : 'rgba(0,96,240,0.10)')
            : theme.colors.surface,
    });

    if (loading) {
        return (
            <View
                style={{
                    padding: 14,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: theme.colors.divider,
                    backgroundColor: theme.colors.surface,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                }}
            >
                <ActivityIndicator size="small" />
                <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                    {t('common.loading')}
                </Text>
            </View>
        );
    }

    return (
        <View
            style={{
                padding: 14,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: theme.colors.divider,
                backgroundColor: theme.colors.surface,
                gap: 14,
            }}
        >
            {!!error && (
                <View
                    style={{
                        padding: 10,
                        borderRadius: 9,
                        borderWidth: 1,
                        borderColor: theme.dark ? 'rgba(255,69,58,0.34)' : 'rgba(244,67,54,0.24)',
                        backgroundColor: theme.dark ? 'rgba(255,69,58,0.14)' : 'rgba(244,67,54,0.07)',
                    }}
                >
                    <Text style={{ fontSize: 12.5, color: theme.colors.textDestructive }}>{error}</Text>
                </View>
            )}

            {/* 1. Machine & CLI Access (for existing non-self members) */}
            {!isSelf && (
                <View style={{ gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="hardware-chip-outline" size={14} color={brandInk} />
                        <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.colors.text }}>
                            {t('lmc.sharing.memberMachinesTitle')}
                        </Text>
                    </View>
                    {machines.length === 0 ? (
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {t('lmc.sharing.onboardingNoMachines')}
                        </Text>
                    ) : (
                        <View style={{ gap: 6 }}>
                            {machines.map((machine) => {
                                const actions = machineActions[machine.id];
                                const checked = Boolean(actions);
                                const allowedEngines = checked ? resolveAllowedMachineEngines(actions) : [];
                                const name = machineDisplayName(machine, machine.id.slice(0, 8));
                                return (
                                    <View
                                        key={machine.id}
                                        style={{
                                            paddingHorizontal: 10,
                                            paddingVertical: 8,
                                            borderRadius: 10,
                                            borderWidth: 1,
                                            borderColor: checked
                                                ? (theme.dark ? 'rgba(112,167,255,0.45)' : 'rgba(0,96,240,0.32)')
                                                : theme.colors.divider,
                                            backgroundColor: checked
                                                ? (theme.dark ? 'rgba(112,167,255,0.10)' : 'rgba(0,96,240,0.04)')
                                                : (theme.dark ? theme.colors.surfaceHigh : '#F8F9FB'),
                                            gap: 7,
                                        }}
                                    >
                                        <Pressable
                                            accessibilityRole="checkbox"
                                            accessibilityState={{ checked }}
                                            disabled={saving}
                                            onPress={() => toggleMachine(machine.id)}
                                            style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}
                                        >
                                            <Ionicons
                                                name={checked ? 'checkbox' : 'square-outline'}
                                                size={16}
                                                color={checked ? brandInk : theme.colors.textSecondary}
                                            />
                                            <Text numberOfLines={1} style={{ fontSize: 12.5, fontWeight: checked ? '600' : '500', color: theme.colors.text }}>
                                                {name}
                                            </Text>
                                        </Pressable>
                                        {checked && (
                                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingLeft: 23 }}>
                                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                                    {t('lmc.sharing.allowedClisLabel')}:
                                                </Text>
                                                {SHARED_MACHINE_ENGINES.map((engine) => {
                                                    const selected = allowedEngines.includes(engine);
                                                    const isLast = selected && allowedEngines.length <= 1;
                                                    return (
                                                        <Pressable
                                                            key={engine}
                                                            accessibilityRole="checkbox"
                                                            accessibilityState={{ checked: selected, disabled: saving || isLast }}
                                                            disabled={saving || isLast}
                                                            onPress={() => toggleMachineEngine(machine.id, engine)}
                                                            style={chipStyle(selected)}
                                                        >
                                                            <Ionicons
                                                                name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                                                                size={12}
                                                                color={selected ? brandInk : theme.colors.textSecondary}
                                                            />
                                                            <Text style={{ fontSize: 11.5, fontWeight: selected ? '600' : '500', color: selected ? brandInk : theme.colors.textSecondary }}>
                                                                {SHARED_ENGINE_LABELS[engine]}
                                                            </Text>
                                                        </Pressable>
                                                    );
                                                })}
                                            </View>
                                        )}
                                    </View>
                                );
                            })}
                        </View>
                    )}
                </View>
            )}

            {/* 1.5 Cross-Machine Member Migration (SSH, Workspace, 3-Engine Sessions & Grants) */}
            {!isSelf && machines.length >= 2 && Object.keys(machineActions).length > 0 && (
                <View
                    style={{
                        padding: 11,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: migrateOpen
                            ? (theme.dark ? 'rgba(112,167,255,0.42)' : 'rgba(0,96,240,0.28)')
                            : theme.colors.divider,
                        backgroundColor: theme.dark ? theme.colors.surfaceHigh : '#F8F9FB',
                        gap: 10,
                    }}
                >
                    <Pressable
                        accessibilityRole="button"
                        onPress={() => setMigrateOpen((v) => !v)}
                        style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Ionicons name="swap-horizontal-outline" size={15} color={brandInk} />
                            <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.colors.text }}>
                                {t('lmc.sharing.memberMigrateTitle')}
                            </Text>
                        </View>
                        <SmoothChevron
                            expanded={migrateOpen}
                            mode="down-up"
                            size={15}
                            color={theme.colors.textSecondary}
                        />
                    </Pressable>

                    <SmoothCollapsible expanded={migrateOpen} unmountWhenCollapsed>
                        <View style={{ gap: 10 }}>
                            <Text style={{ fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                                {t('lmc.sharing.memberMigrateHint')}
                            </Text>

                            {/* Source Machine */}
                            <View style={{ gap: 5 }}>
                                <Text style={{ fontSize: 11.5, fontWeight: '600', color: theme.colors.textSecondary }}>
                                    {t('lmc.sharing.memberMigrateSourceLabel')}
                                </Text>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                    {machines
                                        .filter((m) => Boolean(machineActions[m.id]))
                                        .map((m) => {
                                            const selected = migrateSourceId === m.id;
                                            const online = isMachineOnline(m);
                                            return (
                                                <Pressable
                                                    key={m.id}
                                                    disabled={migrating}
                                                    onPress={() => {
                                                        setMigrateSourceId(m.id);
                                                        if (migrateTargetId === m.id) {
                                                            const alt = machines.find((x) => x.id !== m.id && isMachineOnline(x))?.id
                                                                ?? machines.find((x) => x.id !== m.id)?.id
                                                                ?? '';
                                                            setMigrateTargetId(alt);
                                                        }
                                                    }}
                                                    style={chipStyle(selected)}
                                                >
                                                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: online ? '#22C55E' : '#9CA3AF' }} />
                                                    <Text style={{ fontSize: 11.5, fontWeight: selected ? '600' : '500', color: selected ? brandInk : theme.colors.text }}>
                                                        {machineDisplayName(m, m.id.slice(0, 8))}
                                                    </Text>
                                                </Pressable>
                                            );
                                        })}
                                </View>
                            </View>

                            {/* Target Machine */}
                            <View style={{ gap: 5 }}>
                                <Text style={{ fontSize: 11.5, fontWeight: '600', color: theme.colors.textSecondary }}>
                                    {t('lmc.sharing.memberMigrateTargetLabel')}
                                </Text>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                    {machines
                                        .filter((m) => m.id !== migrateSourceId)
                                        .map((m) => {
                                            const selected = migrateTargetId === m.id;
                                            const online = isMachineOnline(m);
                                            return (
                                                <Pressable
                                                    key={m.id}
                                                    disabled={migrating}
                                                    onPress={() => setMigrateTargetId(m.id)}
                                                    style={chipStyle(selected)}
                                                >
                                                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: online ? '#22C55E' : '#9CA3AF' }} />
                                                    <Text style={{ fontSize: 11.5, fontWeight: selected ? '600' : '500', color: selected ? brandInk : theme.colors.text }}>
                                                        {machineDisplayName(m, m.id.slice(0, 8))}
                                                    </Text>
                                                </Pressable>
                                            );
                                        })}
                                </View>
                            </View>

                            {/* Migration options */}
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {([
                                    [migrateSsh, setMigrateSsh, t('lmc.sharing.memberMigrateOptSsh')],
                                    [migrateWorkspace, setMigrateWorkspace, t('lmc.sharing.memberMigrateOptWorkspace')],
                                    [migrateSessions, setMigrateSessions, t('lmc.sharing.memberMigrateOptSessions')],
                                    [migrateRevokeSource, setMigrateRevokeSource, t('lmc.sharing.memberMigrateOptRevoke')],
                                ] as Array<[boolean, React.Dispatch<React.SetStateAction<boolean>>, string]>).map(([val, setter, label]) => (
                                    <Pressable
                                        key={label}
                                        accessibilityRole="checkbox"
                                        accessibilityState={{ checked: val }}
                                        disabled={migrating}
                                        onPress={() => setter((v) => !v)}
                                        style={chipStyle(val)}
                                    >
                                        <Ionicons
                                            name={val ? 'checkbox' : 'square-outline'}
                                            size={13}
                                            color={val ? brandInk : theme.colors.textSecondary}
                                        />
                                        <Text style={{ fontSize: 11.5, fontWeight: val ? '600' : '500', color: val ? brandInk : theme.colors.textSecondary }}>
                                            {label}
                                        </Text>
                                    </Pressable>
                                ))}
                            </View>

                            {migrationReceipt && (
                                <View
                                    style={{
                                        padding: 9,
                                        borderRadius: 8,
                                        borderWidth: 1,
                                        borderColor: theme.dark ? 'rgba(50,215,75,0.35)' : 'rgba(52,199,89,0.28)',
                                        backgroundColor: theme.dark ? 'rgba(50,215,75,0.12)' : 'rgba(52,199,89,0.08)',
                                        gap: 4,
                                    }}
                                >
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.dark ? '#6EE787' : '#1A7F37' }}>
                                        {t('lmc.sharing.memberMigrateReceiptSummary', {
                                            ssh: migrationReceipt.imported.sshDevicesCount ?? 0,
                                            files: migrationReceipt.imported.workspaceFiles ?? 0,
                                            sessions: migrationReceipt.reboundSessions,
                                        })}
                                    </Text>
                                    {migrationReceipt.warnings.map((w, i) => (
                                        <Text key={i} style={{ fontSize: 11, color: theme.colors.textSecondary }}>{w}</Text>
                                    ))}
                                </View>
                            )}

                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <Pressable
                                    accessibilityRole="button"
                                    disabled={migrating || saving || !migrateSourceId || !migrateTargetId || migrateSourceId === migrateTargetId}
                                    onPress={() => void handleMigrateMachine()}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 6,
                                        paddingHorizontal: 13,
                                        paddingVertical: 7,
                                        borderRadius: 9,
                                        backgroundColor: pressed ? (theme.dark ? '#2352B0' : '#0052CC') : theme.colors.textLink,
                                        opacity: (migrating || saving || !migrateSourceId || !migrateTargetId || migrateSourceId === migrateTargetId) ? 0.45 : 1,
                                    })}
                                >
                                    {migrating ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Ionicons name="swap-horizontal" size={14} color="#FFFFFF" />}
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: '#FFFFFF' }}>
                                        {migrating ? t('lmc.sharing.memberMigrateRunning') : t('lmc.sharing.memberMigrateStart')}
                                    </Text>
                                </Pressable>
                            </View>
                        </View>
                    </SmoothCollapsible>
                </View>
            )}

            {/* 2 & 3. Prompt Compliance Guardrails & Model Permissions */}
            <MemberPolicyFields
                promptReviewLevel={promptReviewLevel}
                onChangePromptReviewLevel={setPromptReviewLevel}
                allowFastMode={allowFastMode}
                onChangeAllowFastMode={setAllowFastMode}
                allowedEffortLevels={allowedEffortLevels}
                onChangeAllowedEffortLevels={setAllowedEffortLevels}
                allowedModelsByEngine={allowedModelsByEngine}
                onChangeAllowedModelsByEngine={setAllowedModelsByEngine}
                machines={machines}
                disabled={saving}
            />

            {/* Managed Secrets & Capability Provisioning */}
            <MemberManagedSecretsSection
                accountId={member.id}
                displayName={formatMemberUsernameWithNote(member.username, member.adminNote, member.id)}
            />

            {/* Footer actions */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 4 }}>
                <Pressable
                    accessibilityRole="button"
                    disabled={saving}
                    onPress={() => void handleSave()}
                    style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 14,
                        paddingVertical: 7,
                        borderRadius: 9,
                        backgroundColor: pressed ? (theme.dark ? '#2352B0' : '#0052CC') : theme.colors.textLink,
                        opacity: saving ? 0.55 : 1,
                    })}
                >
                    {saving ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Ionicons name="checkmark-outline" size={15} color="#FFFFFF" />}
                    <Text style={{ fontSize: 12.5, fontWeight: '600', color: '#FFFFFF', ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                        {t('lmc.sharing.saveMemberPolicy')}
                    </Text>
                </Pressable>
                <Pressable
                    accessibilityRole="button"
                    disabled={saving}
                    onPress={onClose}
                    style={{
                        paddingHorizontal: 12,
                        paddingVertical: 7,
                        borderRadius: 9,
                        borderWidth: 1,
                        borderColor: theme.colors.divider,
                        backgroundColor: theme.colors.surface,
                    }}
                >
                    <Text style={{ fontSize: 12.5, fontWeight: '500', color: theme.colors.textSecondary }}>
                        {t('lmc.sharing.collapseMemberPolicy')}
                    </Text>
                </Pressable>
            </View>
        </View>
    );
}
