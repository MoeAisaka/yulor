import React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import {
    getMemberMachineGrants,
    getMemberPolicy,
    migrateMemberMachine,
    putMemberMachineGrants,
    putMemberPolicy,
    type EffortLevelName,
    type MemberClusterAccess,
    type MemberDingtalkBotAccess,
    type LmcAccount,
    type MachineDeviceRole,
    type MemberMachineMigrationResult,
    type PolicyEngine,
    type PromptReviewLevel,
} from '@/sync/apiAccounts';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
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
import {
    formatMachineRevocationDrainNotice,
    mergeClientDrainSummaries,
} from '@/utils/lmc/sessionDrainCopy';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    formatMachineRoleLabel,
    machineRoleTone,
    useSettingsTokens,
} from './settings/settingsPrimitives';
import { MemberManagedSecretsSection } from './MemberManagedSecretsSection';
import {
    MemberPolicyFields,
    buildMemberGovernancePolicyPatch,
    cloneModelEffortLevelsByEngine,
    cloneWorkerOnlyModelsByEngine,
    collectAuthorizedPolicyEngines,
    normalizeWorkerOnlyEngines,
    type WorkerOnlyModelsByEngine,
    type ModelEffortLevelsByEngine,
} from './MemberPolicyFields';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { normalizeClusterAccess, sameClusterAccess } from '@/utils/lmc/clusterAccess';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import { ClusterAccessSection } from './cluster/ClusterAccessSection';
import { getMemberApprovalCopy } from '@/utils/lmc/memberApprovalCopy';
import { buildPresetMachineSelection, presetIsEmpty } from './dingtalk/PendingApprovalPanel';
import type { OnboardingPreset } from '@/sync/apiAccounts';
import { fetchClusterPools } from '@/sync/apiCluster';
import {
    departmentClusterPoolId,
    normalizeClusterPools,
    supportsMultiPoolGrants,
    type ClusterPoolView,
} from '@/utils/lmc/clusterPools';
import { MemberBotAccessSection, normalizeBotAccess, sameBotAccess } from './dingtalk/MemberBotAccessSection';

export function MemberGovernanceEditor({
    member,
    isSelf,
    machines,
    machineRoles,
    defaultPreset,
    dingtalkEnabled = false,
    onSaved,
    onClose,
}: {
    member: LmcAccount;
    isSelf: boolean;
    machines: readonly Machine[];
    machineRoles?: Record<string, MachineDeviceRole>;
    defaultPreset?: OnboardingPreset | null;
    /** DingTalk sign-in is on, so the robot permissions apply. */
    dingtalkEnabled?: boolean;
    onSaved: () => Promise<void> | void;
    /** Omit when the editor is embedded inline (member detail page): no collapse action is shown. */
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const zh = isChineseLanguage(getCurrentLanguage());
    const [loading, setLoading] = React.useState(true);
    const [loadFailed, setLoadFailed] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');

    // Machine & CLI grants state
    const [machineActions, setMachineActions] = React.useState<Record<string, OnboardingMachineAction[]>>({});
    // Dynamic cluster access; only written back when the admin changes it.
    const [clusterAccess, setClusterAccess] = React.useState<MemberClusterAccess>(
        () => normalizeClusterAccess(member.effectivePolicy?.clusterAccess),
    );
    const savedClusterAccess = React.useRef(clusterAccess);
    const showClusterAccess = !isSelf && member.role !== 'admin';
    // DingTalk robot permissions; only written back when the admin changes them.
    const [botAccess, setBotAccess] = React.useState<MemberDingtalkBotAccess>(
        () => normalizeBotAccess(member.effectivePolicy?.dingtalkBotAccess),
    );
    const savedBotAccess = React.useRef(botAccess);
    const showBotAccess = dingtalkEnabled && member.role !== 'admin';
    const [executiveBriefing, setExecutiveBriefing] = React.useState(member.effectivePolicy?.executiveBriefing === true);
    const savedExecutiveBriefing = React.useRef(executiveBriefing);
    // Each module has its own administrators; both only written back when changed.
    const [briefingsAdmin, setBriefingsAdmin] = React.useState(member.effectivePolicy?.briefingsAdmin === true);
    const savedBriefingsAdmin = React.useRef(briefingsAdmin);
    const [resourceHubAdmin, setResourceHubAdmin] = React.useState(member.effectivePolicy?.resourceHubAdmin === true);
    const savedResourceHubAdmin = React.useRef(resourceHubAdmin);
    // On by default; only written back when the admin changes it.
    const [teamLiaison, setTeamLiaison] = React.useState(member.effectivePolicy?.teamLiaisonEnabled !== false);
    const savedTeamLiaison = React.useRef(teamLiaison);
    const showTeamLiaison = useCurrentLmcAccount().canUseTeamLiaison && member.role !== 'admin';
    // Compute pools for the member-level override; stays empty on servers without pools.
    const [clusterPools, setClusterPools] = React.useState<ClusterPoolView[]>([]);
    React.useEffect(() => {
        if (!showClusterAccess) return;
        let alive = true;
        void fetchClusterPools()
            .then((res) => { if (alive) setClusterPools(normalizeClusterPools(res.pools)); })
            .catch(() => { if (alive) setClusterPools([]); });
        return () => { alive = false; };
    }, [showClusterAccess]);
    // Prompt review level state
    const [promptReviewLevel, setPromptReviewLevel] = React.useState<PromptReviewLevel>(
        member.effectivePolicy?.promptReviewLevel ?? (member.role === 'admin' ? 'none' : 'strict'),
    );
    // Model policy state
    const [allowFastMode, setAllowFastMode] = React.useState<boolean>(
        member.effectivePolicy?.modelPolicy.allowFastMode !== false,
    );
    const [autoUpgradeModels, setAutoUpgradeModels] = React.useState<boolean>(
        member.effectivePolicy?.modelPolicy.autoUpgradeModels !== false,
    );
    const [allowedEffortLevels, setAllowedEffortLevels] = React.useState<EffortLevelName[]>(
        member.effectivePolicy?.modelPolicy.allowedEffortLevels ?? [],
    );
    const [workerMaxEffort, setWorkerMaxEffort] = React.useState<'low' | 'medium' | 'high' | null>(
        member.effectivePolicy?.modelPolicy.workerMaxEffort ?? null,
    );
    const [allowedModelsByEngine, setAllowedModelsByEngine] = React.useState<Record<PolicyEngine, string[]>>({
        claude: member.effectivePolicy?.modelPolicy.allowedModels.claude ?? [],
        codex: member.effectivePolicy?.modelPolicy.allowedModels.codex ?? [],
        agy: member.effectivePolicy?.modelPolicy.allowedModels.agy ?? [],
    });
    const [modelEffortLevelsByEngine, setModelEffortLevelsByEngine] = React.useState<ModelEffortLevelsByEngine>(
        () => cloneModelEffortLevelsByEngine(member.effectivePolicy?.modelPolicy.modelEffortLevels),
    );
    // Engines and models reserved for delegated Worker sessions (older servers omit both).
    const [workerOnlyEngines, setWorkerOnlyEngines] = React.useState<PolicyEngine[]>(
        () => normalizeWorkerOnlyEngines(member.effectivePolicy?.modelPolicy.workerOnlyEngines),
    );
    const [workerOnlyModelsByEngine, setWorkerOnlyModelsByEngine] = React.useState<WorkerOnlyModelsByEngine>(
        () => cloneWorkerOnlyModelsByEngine(member.effectivePolicy?.modelPolicy.workerOnlyModels),
    );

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
        setLoadFailed(false);
        setError('');
        void Promise.all([
            getMemberPolicy(member.id),
            isSelf ? Promise.resolve(null) : getMemberMachineGrants(member.id),
        ])
            .then(([policyRes, grantsRes]) => {
                if (!alive) return;
                const loadedClusterAccess = normalizeClusterAccess(policyRes.policy.clusterAccess);
                savedClusterAccess.current = loadedClusterAccess;
                setClusterAccess(loadedClusterAccess);
                const loadedBotAccess = normalizeBotAccess(policyRes.policy.dingtalkBotAccess);
                savedBotAccess.current = loadedBotAccess;
                setBotAccess(loadedBotAccess);
                savedExecutiveBriefing.current = policyRes.policy.executiveBriefing === true;
                setExecutiveBriefing(savedExecutiveBriefing.current);
                savedBriefingsAdmin.current = policyRes.policy.briefingsAdmin === true;
                setBriefingsAdmin(savedBriefingsAdmin.current);
                savedResourceHubAdmin.current = policyRes.policy.resourceHubAdmin === true;
                setResourceHubAdmin(savedResourceHubAdmin.current);
                savedTeamLiaison.current = policyRes.policy.teamLiaisonEnabled !== false;
                setTeamLiaison(savedTeamLiaison.current);
                setPromptReviewLevel(policyRes.policy.promptReviewLevel);
                setAllowFastMode(policyRes.policy.modelPolicy.allowFastMode !== false);
                setAutoUpgradeModels(policyRes.policy.modelPolicy.autoUpgradeModels !== false);
                setAllowedEffortLevels(policyRes.policy.modelPolicy.allowedEffortLevels ?? []);
                setWorkerMaxEffort(policyRes.policy.modelPolicy.workerMaxEffort ?? null);
                setAllowedModelsByEngine({
                    claude: policyRes.policy.modelPolicy.allowedModels.claude ?? [],
                    codex: policyRes.policy.modelPolicy.allowedModels.codex ?? [],
                    agy: policyRes.policy.modelPolicy.allowedModels.agy ?? [],
                });
                setModelEffortLevelsByEngine(
                    cloneModelEffortLevelsByEngine(policyRes.policy.modelPolicy.modelEffortLevels),
                );
                setWorkerOnlyEngines(
                    normalizeWorkerOnlyEngines(policyRes.policy.modelPolicy.workerOnlyEngines),
                );
                setWorkerOnlyModelsByEngine(
                    cloneWorkerOnlyModelsByEngine(policyRes.policy.modelPolicy.workerOnlyModels),
                );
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
                setLoadFailed(true);
                setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
            })
            .finally(() => {
                if (alive) setLoading(false);
            });
        return () => {
            alive = false;
        };
    }, [member.id, isSelf]);

    const authorizedEngines = React.useMemo(
        () => (isSelf || member.role === 'admin' || loading || loadFailed)
            ? undefined
            : collectAuthorizedPolicyEngines({
                clusterAccess,
                machineActions,
                resolveMachineEngines: resolveAllowedMachineEngines,
            }),
        [clusterAccess, isSelf, loadFailed, loading, machineActions, member.role],
    );

    const multiPool = supportsMultiPoolGrants(clusterPools) || member.effectiveMultiPoolMode !== undefined;
    const storedPoolPolicy = member.effectivePolicy?.clusterAccess;
    // Where the member lands without an override. The account row names the pool in force, which is
    // only the same thing while no override is stored; the department decides wherever it is known.
    const inheritedPoolId = clusterPools.length > 0 && member.department !== undefined
        ? departmentClusterPoolId(clusterPools, member.department)
        : storedPoolPolicy?.poolId ? null : member.effectiveClusterPoolId ?? null;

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
            const clusterChanged = showClusterAccess && !sameClusterAccess(clusterAccess, savedClusterAccess.current);
            const prevClusterEngines = savedClusterAccess.current.enabled ? savedClusterAccess.current.engines : [];
            const nextClusterEngines = clusterAccess.enabled ? clusterAccess.engines : [];
            const expandingCluster = clusterChanged && nextClusterEngines.some((eng) => !prevClusterEngines.includes(eng));
            const botAccessChanged = showBotAccess && !sameBotAccess(botAccess, savedBotAccess.current);

            const savePolicy = () =>
                putMemberPolicy(
                    member.id,
                    buildMemberGovernancePolicyPatch({
                        promptReviewLevel,
                        allowFastMode,
                        autoUpgradeModels,
                        allowedEffortLevels,
                        workerMaxEffort,
                        allowedModelsByEngine,
                        modelEffortLevelsByEngine,
                        workerOnlyEngines,
                        workerOnlyModelsByEngine,
                        ...(clusterChanged ? { clusterAccess, previousClusterAccess: savedClusterAccess.current } : {}),
                        ...(botAccessChanged ? { dingtalkBotAccess: botAccess } : {}),
                        ...(executiveBriefing !== savedExecutiveBriefing.current ? { executiveBriefing } : {}),
                        ...(briefingsAdmin !== savedBriefingsAdmin.current ? { briefingsAdmin } : {}),
                        ...(resourceHubAdmin !== savedResourceHubAdmin.current ? { resourceHubAdmin } : {}),
                        ...(showTeamLiaison && teamLiaison !== savedTeamLiaison.current ? { teamLiaison } : {}),
                    }),
                );
            const saveGrants = () => {
                const grants = Object.entries(machineActions).map(([machineId, actions]) => ({
                    machineId,
                    actions,
                }));
                return putMemberMachineGrants(member.id, grants);
            };

            let policyRes: Awaited<ReturnType<typeof putMemberPolicy>> | null = null;
            let grantsRes: Awaited<ReturnType<typeof putMemberMachineGrants>> | null = null;
            if (!isSelf && expandingCluster) {
                // Save newly expanded cluster access first so revoking pinned machine grants immediately drains onto cluster nodes.
                policyRes = await savePolicy();
                grantsRes = await saveGrants();
            } else if (!isSelf) {
                // Save pinned machine grants first so narrowing cluster access can immediately drain onto newly granted pinned machines.
                grantsRes = await saveGrants();
                policyRes = await savePolicy();
            } else {
                policyRes = await savePolicy();
            }
            savedClusterAccess.current = clusterAccess;
            savedBotAccess.current = botAccess;
            savedExecutiveBriefing.current = executiveBriefing;
            savedBriefingsAdmin.current = briefingsAdmin;
            savedResourceHubAdmin.current = resourceHubAdmin;
            savedTeamLiaison.current = teamLiaison;
            await onSaved();
            const mergedDrain = mergeClientDrainSummaries(policyRes?.drainSummary, grantsRes?.drainSummary);
            const drainToast = formatMachineRevocationDrainNotice(mergedDrain);
            const toastText = drainToast || t('lmc.sharing.memberPolicySaved');
            const toastTone = mergedDrain && mergedDrain.stranded > 0 && mergedDrain.drained === 0 && mergedDrain.deferredBusy === 0
                ? 'error'
                : 'info';
            void import('./Toast').then((m) => m.showToast(toastText, toastTone)).catch(() => {});
        } catch (e) {
            setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
        } finally {
            setSaving(false);
        }
    };

    const chipStyle = (selected: boolean) => ({
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
        minHeight: 26,
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: tokens.radius.pill,
        borderWidth: 1,
        borderColor: selected ? tokens.tones.accent.border : tokens.border,
        backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
    });

    if (loading) {
        return (
            <View
                style={{
                    padding: 14,
                    borderRadius: 11,
                    borderWidth: 1,
                    borderColor: tokens.border,
                    backgroundColor: tokens.cardElevatedBg,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                }}
            >
                <ActivityIndicator size="small" color={tokens.accentInk} />
                <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                    {t('common.loading')}
                </Text>
            </View>
        );
    }

    const canApplyDefaultPreset = !isSelf && member.role !== 'admin' && !presetIsEmpty(defaultPreset ?? null);
    const applyDefaultPreset = () => {
        if (!defaultPreset) return;
        const visibleIds = new Set(machines.map((m) => m.id));
        const nextMachines = buildPresetMachineSelection(defaultPreset);
        const filteredMachines: Record<string, OnboardingMachineAction[]> = {};
        for (const [id, actions] of Object.entries(nextMachines)) {
            if (visibleIds.has(id)) filteredMachines[id] = actions;
        }
        setMachineActions(filteredMachines);
        // Presets carry no pools; the member keeps the ones granted to them even if a legacy preset carries pool fields.
        setClusterAccess((current) => {
            const presetAccess = normalizeClusterAccess(defaultPreset.policy?.clusterAccess);
            return normalizeClusterAccess({
                ...presetAccess,
                poolId: current.poolId ?? null,
                extraPoolIds: current.extraPoolIds ? [...current.extraPoolIds] : null,
                multiPoolMode: current.multiPoolMode ?? null,
            });
        });
        if (defaultPreset.policy) {
            if (defaultPreset.policy.promptReviewLevel) {
                setPromptReviewLevel(defaultPreset.policy.promptReviewLevel);
            }
            const mp = defaultPreset.policy.modelPolicy;
            if (mp) {
                setAllowFastMode(mp.allowFastMode !== false);
                setAutoUpgradeModels(mp.autoUpgradeModels !== false);
                setAllowedEffortLevels(mp.allowedEffortLevels ? [...mp.allowedEffortLevels] : []);
                setAllowedModelsByEngine({
                    claude: [...(mp.allowedModels?.claude ?? [])],
                    codex: [...(mp.allowedModels?.codex ?? [])],
                    agy: [...(mp.allowedModels?.agy ?? [])],
                });
                setModelEffortLevelsByEngine(cloneModelEffortLevelsByEngine(mp.modelEffortLevels));
            }
        }
        const copy = getMemberApprovalCopy(getCurrentLanguage());
        void import('./Toast').then((m) => m.showToast(copy.appliedDefaultsToast, 'info')).catch(() => {});
    };

    return (
        <View
            style={{
                padding: 14,
                borderRadius: 11,
                borderWidth: 1,
                borderColor: tokens.border,
                backgroundColor: tokens.cardElevatedBg,
                gap: 14,
            }}
        >
            {!!error && (
                <SettingsBanner tone="danger" icon="alert-circle-outline" message={error} />
            )}

            {canApplyDefaultPreset && (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                        {getMemberApprovalCopy(getCurrentLanguage()).defaultPresetPrefix}
                    </Text>
                    <SettingsButton
                        testID={`member-policy-apply-defaults-${member.id}`}
                        size="sm"
                        variant="secondary"
                        icon="sync-outline"
                        disabled={saving}
                        label={getMemberApprovalCopy(getCurrentLanguage()).applyDefaultsToMember}
                        onPress={applyDefaultPreset}
                    />
                </View>
            )}

            {showClusterAccess && (
                <ClusterAccessSection
                    value={clusterAccess}
                    onChange={setClusterAccess}
                    disabled={saving}
                    testIDPrefix={`member-cluster-${member.id}`}
                    pools={clusterPools}
                    resolvedPoolId={inheritedPoolId}
                    multiPool={multiPool}
                    clusterDefaultMode={storedPoolPolicy?.multiPoolMode ? null : member.effectiveMultiPoolMode ?? null}
                    note={multiPool && member.role === 'co_admin' ? t('orgAccess.multiPool.coAdminNote') : undefined}
                />
            )}

            {member.role === 'executive' && (
                <SettingsBanner
                    tone="neutral"
                    icon="sparkles-outline"
                    message={isChineseLanguage(getCurrentLanguage())
                        ? '高管角色享有全模型与思考层级无限制、Yulor 决策台访问权，以及只读查阅除管理员外全员非机密会话上下文的能力；非管理员，不具备系统设置管理与审批权限。'
                        : 'Executive role grants unrestricted model & effort access, Yulor Executive Desk access, and read-only cross-member non-confidential session context (excluding admins). Not an admin: no system settings, governance, or approval privileges.'}
                />
            )}

            {showBotAccess && (
                <MemberBotAccessSection
                    value={botAccess}
                    onChange={setBotAccess}
                    disabled={saving}
                    testIDPrefix={`member-bot-access-${member.id}`}
                />
            )}

            {dingtalkEnabled && member.role === 'admin' && (
                <SettingsBanner tone="neutral" icon="chatbubbles-outline" message={t('orgAccess.botAccess.adminNote')} />
            )}

            {/* 1. Machine & CLI Access (for existing non-self members) */}
            {!isSelf && (
                <View style={{ gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="hardware-chip-outline" size={14} color={tokens.accentInk} />
                        <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {clusterAccess.enabled && showClusterAccess
                                ? getV290Copy(getCurrentLanguage()).access.pinnedHeading
                                : t('lmc.sharing.memberMachinesTitle')}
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
                                const role = machineRoles?.[machine.id];
                                return (
                                    <View
                                        key={machine.id}
                                        style={{
                                            paddingHorizontal: 10,
                                            paddingVertical: 8,
                                            borderRadius: tokens.radius.control,
                                            borderWidth: 1,
                                            borderColor: checked ? tokens.tones.accent.border : tokens.border,
                                            backgroundColor: checked ? tokens.tones.accent.bg : tokens.cardBg,
                                            gap: 7,
                                        }}
                                    >
                                        <Pressable
                                            accessibilityRole="checkbox"
                                            accessibilityState={{ checked }}
                                            disabled={saving}
                                            onPress={() => toggleMachine(machine.id)}
                                            style={{ borderRadius: 6, flexDirection: 'row', alignItems: 'center', gap: 7 }}
                                        >
                                            <Ionicons
                                                name={checked ? 'checkbox' : 'square-outline'}
                                                size={16}
                                                color={checked ? tokens.accentInk : theme.colors.textSecondary}
                                            />
                                            <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default(checked ? 'semiBold' : 'regular') }}>
                                                {name}
                                            </Text>
                                            {role && (
                                                <SettingsBadge
                                                    label={formatMachineRoleLabel(role, zh)}
                                                    tone={machineRoleTone(role)}
                                                />
                                            )}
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
                                                                color={selected ? tokens.accentInk : theme.colors.textSecondary}
                                                            />
                                                            <StableTabLabel
                                                                label={SHARED_ENGINE_LABELS[engine]}
                                                                active={selected}
                                                                color={selected ? tokens.accentInk : theme.colors.textSecondary}
                                                                style={{ fontSize: 11.5, lineHeight: 16 }}
                                                            />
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

            {/* 1.5 Cross-Machine Member Migration */}
            {!isSelf && machines.length >= 2 && Object.keys(machineActions).length > 0 && (
                <View
                    style={{
                        padding: 11,
                        borderRadius: tokens.radius.control,
                        borderWidth: 1,
                        borderColor: migrateOpen ? tokens.tones.accent.border : tokens.border,
                        backgroundColor: tokens.cardBg,
                        gap: 10,
                    }}
                >
                    <Pressable
                        accessibilityRole="button"
                        onPress={() => setMigrateOpen((v) => !v)}
                        style={{ borderRadius: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Ionicons name="swap-horizontal-outline" size={15} color={tokens.accentInk} />
                            <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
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

                            <View style={{ gap: 5 }}>
                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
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
                                                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: online ? tokens.tones.success.fg : theme.colors.textSecondary }} />
                                                    <StableTabLabel
                                                        label={machineDisplayName(m, m.id.slice(0, 8))}
                                                        active={selected}
                                                        color={selected ? tokens.accentInk : theme.colors.text}
                                                        style={{ fontSize: 11.5, lineHeight: 16 }}
                                                    />
                                                </Pressable>
                                            );
                                        })}
                                </View>
                            </View>

                            <View style={{ gap: 5 }}>
                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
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
                                                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: online ? tokens.tones.success.fg : theme.colors.textSecondary }} />
                                                    <StableTabLabel
                                                        label={machineDisplayName(m, m.id.slice(0, 8))}
                                                        active={selected}
                                                        color={selected ? tokens.accentInk : theme.colors.text}
                                                        style={{ fontSize: 11.5, lineHeight: 16 }}
                                                    />
                                                </Pressable>
                                            );
                                        })}
                                </View>
                            </View>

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
                                            color={val ? tokens.accentInk : theme.colors.textSecondary}
                                        />
                                        <StableTabLabel
                                            label={label}
                                            active={val}
                                            color={val ? tokens.accentInk : theme.colors.textSecondary}
                                            style={{ fontSize: 11.5, lineHeight: 16 }}
                                        />
                                    </Pressable>
                                ))}
                            </View>

                            {migrationReceipt && (
                                <SettingsBanner
                                    tone="success"
                                    icon="checkmark-circle-outline"
                                    message={[
                                        t('lmc.sharing.memberMigrateReceiptSummary', {
                                            ssh: migrationReceipt.imported.sshDevicesCount ?? 0,
                                            files: migrationReceipt.imported.workspaceFiles ?? 0,
                                            sessions: migrationReceipt.reboundSessions,
                                        }),
                                        ...migrationReceipt.warnings,
                                    ].join('\n')}
                                />
                            )}

                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <SettingsButton
                                    size="sm"
                                    variant="primary"
                                    icon="swap-horizontal"
                                    loading={migrating}
                                    disabled={migrating || saving || !migrateSourceId || !migrateTargetId || migrateSourceId === migrateTargetId}
                                    label={migrating ? t('lmc.sharing.memberMigrateRunning') : t('lmc.sharing.memberMigrateStart')}
                                    onPress={() => void handleMigrateMachine()}
                                />
                            </View>
                        </View>
                    </SmoothCollapsible>
                </View>
            )}

            {member.role === 'admin' && (
                <View
                    testID="member-governance-admin-note"
                    style={{
                        flexDirection: 'row',
                        alignItems: 'flex-start',
                        gap: 8,
                        paddingHorizontal: 11,
                        paddingVertical: 9,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: tokens.tones.neutral.border,
                        backgroundColor: tokens.tones.neutral.bg,
                    }}
                >
                    <Ionicons name="shield-checkmark-outline" size={14} color={theme.colors.textSecondary} style={{ marginTop: 1 }} />
                    <Text style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                        {zh
                            ? '管理员拥有最高权限：下方的模型限制与「仅执行节点」策略不会对管理员生效。'
                            : 'Administrators are superordinate: the model limits and Worker-only rules below never restrict an administrator.'}
                    </Text>
                </View>
            )}

            {/* 2 & 3. Prompt Compliance Guardrails & Model Permissions */}
            <MemberPolicyFields
                promptReviewLevel={promptReviewLevel}
                onChangePromptReviewLevel={setPromptReviewLevel}
                allowFastMode={allowFastMode}
                onChangeAllowFastMode={setAllowFastMode}
                autoUpgradeModels={autoUpgradeModels}
                onChangeAutoUpgradeModels={setAutoUpgradeModels}
                allowedEffortLevels={allowedEffortLevels}
                onChangeAllowedEffortLevels={setAllowedEffortLevels}
                workerMaxEffort={workerMaxEffort}
                onChangeWorkerMaxEffort={setWorkerMaxEffort}
                allowedModelsByEngine={allowedModelsByEngine}
                onChangeAllowedModelsByEngine={setAllowedModelsByEngine}
                modelEffortLevelsByEngine={modelEffortLevelsByEngine}
                onChangeModelEffortLevelsByEngine={setModelEffortLevelsByEngine}
                workerOnlyEngines={workerOnlyEngines}
                onChangeWorkerOnlyEngines={setWorkerOnlyEngines}
                workerOnlyModelsByEngine={workerOnlyModelsByEngine}
                onChangeWorkerOnlyModelsByEngine={setWorkerOnlyModelsByEngine}
                machines={machines}
                authorizedEngines={authorizedEngines}
                executiveBriefing={executiveBriefing}
                onChangeExecutiveBriefing={member.role === 'admin' ? undefined : setExecutiveBriefing}
                // An administrator runs every module already.
                briefingsAdmin={briefingsAdmin}
                onChangeBriefingsAdmin={member.role === 'admin' ? undefined : setBriefingsAdmin}
                resourceHubAdmin={resourceHubAdmin}
                onChangeResourceHubAdmin={member.role === 'admin' ? undefined : setResourceHubAdmin}
                teamLiaison={teamLiaison}
                onChangeTeamLiaison={showTeamLiaison ? setTeamLiaison : undefined}
                disabled={saving}
                testIDPrefix="member-policy"
            />

            {/* Managed Secrets & Capability Provisioning */}
            <MemberManagedSecretsSection
                accountId={member.id}
                displayName={formatMemberUsernameWithNote(member.username, member.adminNote, member.id)}
            />

            {/* Footer actions */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 4 }}>
                <SettingsButton
                    testID="member-policy-save"
                    size="sm"
                    variant="primary"
                    icon="checkmark-outline"
                    loading={saving}
                    disabled={saving}
                    label={t('lmc.sharing.saveMemberPolicy')}
                    onPress={() => void handleSave()}
                />
                {onClose ? (
                    <SettingsButton
                        size="sm"
                        variant="secondary"
                        disabled={saving}
                        label={t('lmc.sharing.collapseMemberPolicy')}
                        onPress={onClose}
                    />
                ) : null}
            </View>
        </View>
    );
}
