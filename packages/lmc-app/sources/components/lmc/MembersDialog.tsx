import React from 'react';
import { Platform, View, ScrollView, ActivityIndicator, TextInput } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import * as Clipboard from 'expo-clipboard';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { UtilityDialog } from './UtilityDialog';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import { useSettingsNavigation } from './settings/settingsNavigation';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    SettingsCard,
    SettingsRowIcon,
    formatMachineRoleLabel,
    isPortableRole,
    machineRoleTone,
    useSettingsTokens,
} from './settings/settingsPrimitives';
import {
    accountMe,
    accountList,
    approveMemberAccount,
    accountRequest,
    accountUpdate,
    createInvitation,
    fetchMachineRoles,
    getOnboardingDefaults,
    putMemberNote,
    putOnboardingDefaults,
    type LmcAccount,
    type AccountInvitation,
    type MemberClusterAccess,
    type ApproveMemberRequest,
    type EffortLevelName,
    type MachineDeviceRole,
    type OnboardingExtensionOption,
    type OnboardingPreset,
    type PolicyEngine,
    type PromptReviewLevel,
} from '@/sync/apiAccounts';
import { useAllMachines } from '@/sync/storage';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import {
    SHARED_ENGINE_LABELS,
    SHARED_MACHINE_ENGINES,
    resolveAllowedMachineEngines,
    toggleMachineGrantEngine,
    type OnboardingMachineAction,
    type SharedMachineEngine,
} from '@/utils/lmc/machineEngineGrants';
import { getServerUrl } from '@/sync/serverConfig';
import { t, getDateLocale, getCurrentLanguage, isChineseLanguage } from '@/text';
import { openResourceSharingList } from './ResourceSharingDialog';
import { formatConcurrencySummary, openConcurrencySettingsDialog } from './ConcurrencySettingsDialog';
import { MemberGovernanceEditor } from './MemberGovernanceEditor';
import { ClusterAccessSection } from './cluster/ClusterAccessSection';
import { DISABLED_CLUSTER_ACCESS, normalizeClusterAccess } from '@/utils/lmc/clusterAccess';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import type { YulorTierId } from '@/utils/lmc/yulorTier';
import { formatYulorMemberTierBadgeLabel, getYulorTierCopy } from '@/utils/lmc/yulorTierCopy';
import { YULOR_TIER_ICON, YULOR_TIER_TONE } from './yulorTierMeta';
import {
    MemberPolicyFields,
    buildMemberGovernancePolicyPatch,
    cloneModelEffortLevelsByEngine,
    summarizeOnboardingPolicyBadges,
    type ModelEffortLevelsByEngine,
} from './MemberPolicyFields';
import { hasModelRestrictions } from '@/utils/lmc/memberModelPolicy';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import { MemberDingtalkControls, useDingtalkBindings } from './dingtalk/MemberDingtalkControls';
import { PendingApprovalPanel, presetIsEmpty, summarizeDefaultPresetBadges } from './dingtalk/PendingApprovalPanel';
import { getMemberApprovalCopy } from '@/utils/lmc/memberApprovalCopy';

export function MembersDialog({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const settingsNav = useSettingsNavigation();
    const locale = getDateLocale();
    const language = getCurrentLanguage();
    const zh = isChineseLanguage(language);
    const machines = useAllMachines({ includeOffline: true });
    const [machineRoles, setMachineRoles] = React.useState<Record<string, MachineDeviceRole>>({});
    const [me, setMe] = React.useState<LmcAccount | null>(null);
    const [members, setMembers] = React.useState<LmcAccount[]>([]);
    const [invites, setInvites] = React.useState<AccountInvitation[]>([]);
    const [machinePresetActions, setMachinePresetActions] = React.useState<Record<string, OnboardingMachineAction[]>>({});
    const [presetClusterAccess, setPresetClusterAccess] = React.useState<MemberClusterAccess>(DISABLED_CLUSTER_ACCESS);
    const [selectedExtensionIds, setSelectedExtensionIds] = React.useState<string[]>([]);
    const [availableExtensions, setAvailableExtensions] = React.useState<OnboardingExtensionOption[]>([]);
    const [presetPromptReviewLevel, setPresetPromptReviewLevel] = React.useState<PromptReviewLevel>('strict');
    const [presetAllowFastMode, setPresetAllowFastMode] = React.useState<boolean>(true);
    const [presetAllowedEffortLevels, setPresetAllowedEffortLevels] = React.useState<EffortLevelName[]>([]);
    const [presetAllowedModelsByEngine, setPresetAllowedModelsByEngine] = React.useState<Record<PolicyEngine, string[]>>({
        claude: [],
        codex: [],
        agy: [],
    });
    const [presetModelEffortLevelsByEngine, setPresetModelEffortLevelsByEngine] = React.useState<ModelEffortLevelsByEngine>(
        () => cloneModelEffortLevelsByEngine(),
    );
    const [defaultsSavedNotice, setDefaultsSavedNotice] = React.useState(false);
    const [onboardingSupported, setOnboardingSupported] = React.useState(false);
    const [onboardingExpanded, setOnboardingExpanded] = React.useState(false);
    const [error, setError] = React.useState('');
    const [busy, setBusy] = React.useState(true);
    const [link, setLink] = React.useState('');
    const [copied, setCopied] = React.useState(false);
    const [expandedPolicyMemberId, setExpandedPolicyMemberId] = React.useState<string | null>(null);
    const [editingNoteMemberId, setEditingNoteMemberId] = React.useState<string | null>(null);
    const [noteDraft, setNoteDraft] = React.useState('');
    const [approvingMemberId, setApprovingMemberId] = React.useState<string | null>(null);
    const [savedDefaultPreset, setSavedDefaultPreset] = React.useState<OnboardingPreset | null>(null);
    const active = React.useRef(true);
    const working = React.useRef(false);
    // DingTalk binding status per member; stays null (and unrequested) while the feature is off.
    const [dingtalkOn, setDingtalkOn] = React.useState(false);
    const dingtalk = useDingtalkBindings(dingtalkOn);

    const sortedMachines = React.useMemo(() => {
        return [...machines].sort((a, b) => {
            const aPortable = isPortableRole(machineRoles[a.id]);
            const bPortable = isPortableRole(machineRoles[b.id]);
            if (aPortable !== bPortable) return aPortable ? -1 : 1;
            if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
            return machineDisplayName(a, a.id).localeCompare(machineDisplayName(b, b.id));
        });
    }, [machines, machineRoles]);

    const applyOnboardingPresetToState = React.useCallback((preset: OnboardingPreset) => {
        const nextActions: Record<string, OnboardingMachineAction[]> = {};
        for (const item of preset.machines) {
            nextActions[item.machineId] = item.actions.length > 0 ? item.actions : ['read', 'execute'];
        }
        setMachinePresetActions(nextActions);
        setSelectedExtensionIds(preset.extensions);
        setPresetClusterAccess(normalizeClusterAccess(preset.policy?.clusterAccess));
        setPresetPromptReviewLevel(preset.policy?.promptReviewLevel ?? 'strict');
        setPresetAllowFastMode(preset.policy?.modelPolicy?.allowFastMode !== false);
        setPresetAllowedEffortLevels(preset.policy?.modelPolicy?.allowedEffortLevels ?? []);
        setPresetAllowedModelsByEngine({
            claude: preset.policy?.modelPolicy?.allowedModels?.claude ?? [],
            codex: preset.policy?.modelPolicy?.allowedModels?.codex ?? [],
            agy: preset.policy?.modelPolicy?.allowedModels?.agy ?? [],
        });
        setPresetModelEffortLevelsByEngine(
            cloneModelEffortLevelsByEngine(preset.policy?.modelPolicy?.modelEffortLevels),
        );
    }, []);

    const load = async () => {
        const [self, list, invitations, defaults, rolesRes] = await Promise.all([
            accountMe(),
            accountList(),
            accountRequest<{ invitations: AccountInvitation[] }>('/v1/lmc/invitations'),
            getOnboardingDefaults().catch(() => null),
            fetchMachineRoles().catch(() => null),
        ]);
        if (active.current) {
            setMe(self.account);
            setDingtalkOn(self.capabilities?.dingtalkLogin === true);
            setMembers(list.accounts);
            setInvites(invitations.invitations);
            if (defaults) {
                setOnboardingSupported(true);
                setSavedDefaultPreset(defaults.preset);
                applyOnboardingPresetToState(defaults.preset);
                setAvailableExtensions(defaults.availableExtensions);
            }
            if (rolesRes?.roles) {
                setMachineRoles(rolesRes.roles);
            }
        }
    };

    const currentPreset: OnboardingPreset = React.useMemo(
        () => ({
            machines: Object.entries(machinePresetActions).map(([machineId, actions]) => ({ machineId, actions })),
            extensions: selectedExtensionIds,
            policy: buildMemberGovernancePolicyPatch({
                promptReviewLevel: presetPromptReviewLevel,
                allowFastMode: presetAllowFastMode,
                allowedEffortLevels: presetAllowedEffortLevels,
                allowedModelsByEngine: presetAllowedModelsByEngine,
                modelEffortLevelsByEngine: presetModelEffortLevelsByEngine,
                // A preset is saved whole, so absence already means no cluster access.
                ...(presetClusterAccess.enabled ? { clusterAccess: presetClusterAccess } : {}),
            }),
        }),
        [
            machinePresetActions,
            presetClusterAccess,
            selectedExtensionIds,
            presetPromptReviewLevel,
            presetAllowFastMode,
            presetAllowedEffortLevels,
            presetAllowedModelsByEngine,
            presetModelEffortLevelsByEngine,
        ],
    );

    const presetSummaryBadges = React.useMemo(() => {
        const out: string[] = [];
        const machineCount = Object.keys(machinePresetActions).length;
        if (machineCount > 0) {
            out.push(zh ? `${machineCount} 台宿主机` : `${machineCount} hosts`);
        }
        if (selectedExtensionIds.length > 0) {
            out.push(zh ? `${selectedExtensionIds.length} 项扩展` : `${selectedExtensionIds.length} ext`);
        }
        out.push(...summarizeOnboardingPolicyBadges(currentPreset.policy, zh));
        return out;
    }, [currentPreset.policy, machinePresetActions, selectedExtensionIds.length, zh]);

    const toggleMachinePreset = (machineId: string) => {
        setDefaultsSavedNotice(false);
        setMachinePresetActions((prev) => {
            if (prev[machineId]) {
                const next = { ...prev };
                delete next[machineId];
                return next;
            }
            return { ...prev, [machineId]: ['read', 'execute'] };
        });
    };

    const toggleMachinePresetEngine = (machineId: string, engine: SharedMachineEngine) => {
        setDefaultsSavedNotice(false);
        setMachinePresetActions((prev) => {
            const existing = prev[machineId];
            if (!existing) return prev;
            return {
                ...prev,
                [machineId]: toggleMachineGrantEngine(existing, engine),
            };
        });
    };

    const toggleExtensionPreset = (extId: string) => {
        setDefaultsSavedNotice(false);
        setSelectedExtensionIds((prev) =>
            prev.includes(extId) ? prev.filter((id) => id !== extId) : [...prev, extId],
        );
    };

    const run = async (work: () => Promise<unknown>) => {
        if (working.current) return;
        working.current = true;
        setBusy(true);
        setError('');
        try {
            await work();
        } catch (e) {
            if (active.current) setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
        } finally {
            working.current = false;
            if (active.current) setBusy(false);
        }
    };

    React.useEffect(() => {
        active.current = true;
        void run(load);
        return () => {
            active.current = false;
        };
    }, []);

    // Members awaiting approval (DingTalk self-onboarding) float to the top.
    const sortedMembers = React.useMemo(
        () => [...members].sort((a, b) => Number(b.approvalPending === true) - Number(a.approvalPending === true)),
        [members],
    );
    const [tierFilter, setTierFilter] = React.useState<YulorTierId | 'all'>('all');
    const tierCopy = getYulorTierCopy(language);
    const tierCounts = React.useMemo(() => {
        const counts: Record<YulorTierId, number> = { pro: 0, plus: 0, basic: 0 };
        let withTier = 0;
        for (const m of members) {
            if (m.yulorTier?.tier) {
                counts[m.yulorTier.tier] += 1;
                withTier += 1;
            }
        }
        return { counts, hasTierData: withTier > 0 };
    }, [members]);
    const displayedMembers = React.useMemo(
        () => (tierFilter === 'all' ? sortedMembers : sortedMembers.filter((m) => m.yulorTier?.tier === tierFilter)),
        [sortedMembers, tierFilter],
    );
    const pendingCount = React.useMemo(
        () => members.filter((m) => m.approvalPending === true && m.enabled).length,
        [members],
    );

    const approveMember = async (member: LmcAccount, request: ApproveMemberRequest) => {
        await run(async () => {
            await approveMemberAccount(member.id, request);
            await load();
            if (active.current) setApprovingMemberId(null);
        });
    };

    const hasSavedDefaultPreset = !presetIsEmpty(savedDefaultPreset);
    const savedDefaultBadges = React.useMemo(
        () => summarizeDefaultPresetBadges(savedDefaultPreset, language),
        [savedDefaultPreset, language],
    );
    const approvalCopy = getMemberApprovalCopy(language);

    const quickApproveWithDefaults = async (member: LmcAccount) => {
        const trimmed = (member.adminNote ?? '').trim();
        await approveMember(member, {
            useDefaultPreset: true,
            adminNote: trimmed ? trimmed.slice(0, 64) : null,
        });
    };

    const rejectMember = async (member: LmcAccount) => {
        if (!await Modal.confirm(t('dingtalk.approval.rejectConfirmTitle'), t('dingtalk.approval.rejectConfirmBody'), { confirmText: t('dingtalk.approval.reject'), destructive: true })) return;
        await run(async () => {
            await accountUpdate(member, { role: member.role, enabled: false });
            await load();
            if (active.current) setApprovingMemberId(null);
        });
    };

    const enabledAdminCount = React.useMemo(
        () => members.filter((m) => m.role === 'admin' && m.enabled).length,
        [members],
    );

    const update = async (member: LmcAccount, patch: Pick<LmcAccount, 'role' | 'enabled'>) => {
        if (!await Modal.confirm(t('lmc.sharing.updateMemberConfirmTitle'), t('lmc.sharing.updateMemberConfirmBody'), { confirmText: t('lmc.sharing.applyChanges') })) return;
        await run(async () => {
            await accountUpdate(member, patch);
            await load();
        });
    };

    const saveMemberNote = async (member: LmcAccount, nextRaw: string | null) => {
        const trimmed = typeof nextRaw === 'string' ? nextRaw.trim() : '';
        await run(async () => {
            await putMemberNote(member.id, trimmed || null);
            await load();
            if (active.current) {
                setEditingNoteMemberId(null);
                setNoteDraft('');
            }
        });
    };

    const copyLink = async () => {
        if (!link) return;
        await Clipboard.setStringAsync(link);
        if (active.current) {
            setCopied(true);
            setTimeout(() => {
                if (active.current) setCopied(false);
            }, 2000);
        }
    };

    return (
        <UtilityDialog title={t('lmc.sharing.membersTitle')} onClose={onClose} maxWidth={760} testID="members-dialog">
            <ScrollView contentContainerStyle={{ padding: 18, gap: 16 }}>
                {/* Top Invite & Collapsible Onboarding Defaults Card */}
                <SettingsCard style={{ gap: 12 }}>
                    <Text style={{ fontSize: 13, lineHeight: 19, color: theme.colors.textSecondary }}>
                        {t('lmc.sharing.membersIntro')}
                    </Text>

                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        <SettingsButton
                            label={t('lmc.sharing.inviteMember')}
                            icon="person-add-outline"
                            variant="primary"
                            disabled={busy}
                            onPress={() =>
                                void run(async () => {
                                    const invitation = await createInvitation(onboardingSupported ? currentPreset : undefined);
                                    if (invitation.token && active.current) {
                                        setCopied(false);
                                        setLink(getServerUrl().replace(/\/$/, '') + '/#lmc-invite=' + encodeURIComponent(invitation.token));
                                    }
                                    await load();
                                })
                            }
                        />
                        {onboardingSupported && onboardingExpanded && (
                            <SettingsButton
                                label={t('lmc.sharing.onboardingSaveDefaults')}
                                icon="bookmark-outline"
                                variant="secondary"
                                disabled={busy}
                                onPress={() =>
                                    void run(async () => {
                                        const saved = await putOnboardingDefaults(currentPreset);
                                        if (active.current) {
                                            applyOnboardingPresetToState(saved.preset);
                                            setAvailableExtensions(saved.availableExtensions);
                                            setDefaultsSavedNotice(true);
                                        }
                                    })
                                }
                            />
                        )}
                        <SettingsButton
                            label={t('lmc.sharing.refresh')}
                            icon="refresh-outline"
                            variant="secondary"
                            disabled={busy}
                            onPress={() => void run(load)}
                        />
                        {busy ? <ActivityIndicator size="small" color={tokens.accentInk} style={{ marginLeft: 4 }} /> : null}
                    </View>

                    {onboardingSupported && (
                        <View
                            style={{
                                borderRadius: 11,
                                borderWidth: 1,
                                borderColor: onboardingExpanded ? tokens.tones.accent.border : tokens.border,
                                backgroundColor: tokens.cardElevatedBg,
                                overflow: 'hidden',
                            }}
                        >
                            <Pressable
                                testID="onboarding-defaults-toggle"
                                accessibilityRole="button"
                                onPress={() => setOnboardingExpanded((v) => !v)}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 10,
                                    paddingHorizontal: 12,
                                    paddingVertical: 10,
                                }}
                            >
                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, flex: 1, minWidth: 0 }}>
                                    <SettingsRowIcon name="sparkles-outline" tone="accent" size={14} />
                                    <Text style={{ fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {t('lmc.sharing.onboardingTitle')}
                                    </Text>
                                    {defaultsSavedNotice ? <SettingsBadge label={t('lmc.sharing.onboardingDefaultsSaved')} tone="success" /> : null}
                                    {presetSummaryBadges.length > 0 ? (
                                        presetSummaryBadges.map((badge) => (
                                            <SettingsBadge key={badge} label={badge} tone="neutral" />
                                        ))
                                    ) : (
                                        <SettingsBadge label={zh ? '默认策略' : 'Default'} tone="neutral" />
                                    )}
                                </View>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                        {onboardingExpanded ? (zh ? '收起' : 'Hide') : (zh ? '配置' : 'Edit')}
                                    </Text>
                                    <SmoothChevron expanded={onboardingExpanded} mode="down-up" size={15} color={theme.colors.textSecondary} />
                                </View>
                            </Pressable>

                            <SmoothCollapsible expanded={onboardingExpanded} unmountWhenCollapsed>
                                <View
                                    style={{
                                        paddingHorizontal: 12,
                                        paddingBottom: 12,
                                        paddingTop: 10,
                                        gap: 12,
                                        borderTopWidth: 1,
                                        borderTopColor: tokens.divider,
                                    }}
                                >
                                    <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                                        {t('lmc.sharing.onboardingHint')}
                                    </Text>

                                    <ClusterAccessSection
                                        value={presetClusterAccess}
                                        onChange={(next) => {
                                            setPresetClusterAccess(next);
                                            setDefaultsSavedNotice(false);
                                        }}
                                        testIDPrefix="onboarding-cluster"
                                    />

                                    {/* Machines preset */}
                                    <View style={{ gap: 6 }}>
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                            {t('lmc.sharing.onboardingMachinesLabel')}
                                        </Text>
                                        {sortedMachines.length === 0 ? (
                                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                                {t('lmc.sharing.onboardingNoMachines')}
                                            </Text>
                                        ) : (
                                            <View style={{ gap: 8 }}>
                                                {sortedMachines.map((machine) => {
                                                    const presetActions = machinePresetActions[machine.id];
                                                    const checked = Boolean(presetActions);
                                                    const allowedEngines = checked ? resolveAllowedMachineEngines(presetActions) : [];
                                                    const name = machineDisplayName(machine, machine.id.slice(0, 8));
                                                    const role = machineRoles[machine.id];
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
                                                                gap: 8,
                                                            }}
                                                        >
                                                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                                <Pressable
                                                                    accessibilityRole="checkbox"
                                                                    accessibilityState={{ checked }}
                                                                    disabled={busy}
                                                                    onPress={() => toggleMachinePreset(machine.id)}
                                                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1, minWidth: 0 }}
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
                                                                <Pressable
                                                                    accessibilityRole="button"
                                                                    disabled={!machine.active || busy}
                                                                    onPress={() => openConcurrencySettingsDialog(machine.id)}
                                                                    style={({ pressed }) => ({
                                                                        flexDirection: 'row',
                                                                        alignItems: 'center',
                                                                        gap: 4,
                                                                        paddingHorizontal: 8,
                                                                        paddingVertical: 3,
                                                                        borderRadius: tokens.radius.pill,
                                                                        borderWidth: 1,
                                                                        borderColor: tokens.border,
                                                                        backgroundColor: tokens.cardElevatedBg,
                                                                        opacity: !machine.active || busy ? 0.45 : pressed ? 0.72 : 1,
                                                                    })}
                                                                >
                                                                    <Ionicons name="options-outline" size={12} color={tokens.accentInk} />
                                                                    <Text numberOfLines={1} style={{ fontSize: 11, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                                        {formatConcurrencySummary(machine.metadata?.concurrencyLimits)}
                                                                    </Text>
                                                                </Pressable>
                                                            </View>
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
                                                                                accessibilityState={{ checked: selected, disabled: busy || isLast }}
                                                                                disabled={busy || isLast}
                                                                                onPress={() => toggleMachinePresetEngine(machine.id, engine)}
                                                                                style={{
                                                                                    flexDirection: 'row',
                                                                                    alignItems: 'center',
                                                                                    gap: 4,
                                                                                    paddingHorizontal: 8,
                                                                                    paddingVertical: 3,
                                                                                    borderRadius: tokens.radius.pill,
                                                                                    borderWidth: 1,
                                                                                    borderColor: selected ? tokens.tones.accent.border : tokens.border,
                                                                                    backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
                                                                                }}
                                                                            >
                                                                                <Ionicons
                                                                                    name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                                                                                    size={12}
                                                                                    color={selected ? tokens.accentInk : theme.colors.textSecondary}
                                                                                />
                                                                                <Text style={{ fontSize: 11.5, color: selected ? tokens.accentInk : theme.colors.textSecondary, ...Typography.default(selected ? 'semiBold' : 'regular') }}>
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

                                    <View style={{ height: 1, backgroundColor: tokens.divider }} />

                                    <MemberPolicyFields
                                        promptReviewLevel={presetPromptReviewLevel}
                                        onChangePromptReviewLevel={(level) => {
                                            setDefaultsSavedNotice(false);
                                            setPresetPromptReviewLevel(level);
                                        }}
                                        allowFastMode={presetAllowFastMode}
                                        onChangeAllowFastMode={(allowed) => {
                                            setDefaultsSavedNotice(false);
                                            setPresetAllowFastMode(allowed);
                                        }}
                                        allowedEffortLevels={presetAllowedEffortLevels}
                                        onChangeAllowedEffortLevels={(levels) => {
                                            setDefaultsSavedNotice(false);
                                            setPresetAllowedEffortLevels(levels);
                                        }}
                                        allowedModelsByEngine={presetAllowedModelsByEngine}
                                        onChangeAllowedModelsByEngine={(next) => {
                                            setDefaultsSavedNotice(false);
                                            setPresetAllowedModelsByEngine(next);
                                        }}
                                        modelEffortLevelsByEngine={presetModelEffortLevelsByEngine}
                                        onChangeModelEffortLevelsByEngine={(next) => {
                                            setDefaultsSavedNotice(false);
                                            setPresetModelEffortLevelsByEngine(next);
                                        }}
                                        machines={sortedMachines}
                                        disabled={busy}
                                        testIDPrefix="onboarding-policy"
                                    />

                                    {availableExtensions.length > 0 && (
                                        <View style={{ gap: 6 }}>
                                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                {t('lmc.sharing.onboardingExtensionsLabel')}
                                            </Text>
                                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                                {availableExtensions.map((ext) => {
                                                    const checked = selectedExtensionIds.includes(ext.id);
                                                    return (
                                                        <Pressable
                                                            key={ext.id}
                                                            accessibilityRole="checkbox"
                                                            accessibilityState={{ checked }}
                                                            disabled={busy}
                                                            onPress={() => toggleExtensionPreset(ext.id)}
                                                            style={{
                                                                flexDirection: 'row',
                                                                alignItems: 'center',
                                                                gap: 6,
                                                                paddingHorizontal: 10,
                                                                paddingVertical: 5,
                                                                borderRadius: tokens.radius.control,
                                                                borderWidth: 1,
                                                                borderColor: checked ? tokens.tones.accent.border : tokens.border,
                                                                backgroundColor: checked ? tokens.tones.accent.bg : tokens.cardBg,
                                                            }}
                                                        >
                                                            <Ionicons
                                                                name={checked ? 'checkbox' : 'square-outline'}
                                                                size={15}
                                                                color={checked ? tokens.accentInk : theme.colors.textSecondary}
                                                            />
                                                            <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.text }}>
                                                                {ext.title}
                                                            </Text>
                                                        </Pressable>
                                                    );
                                                })}
                                            </View>
                                        </View>
                                    )}
                                </View>
                            </SmoothCollapsible>
                        </View>
                    )}
                </SettingsCard>

                {!!error && (
                    <SettingsBanner tone="danger" icon="alert-circle-outline" message={error} />
                )}

                {!!link && (
                    <SettingsCard style={{ borderColor: tokens.tones.accent.border, backgroundColor: tokens.tones.accent.bg, gap: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Ionicons name="link-outline" size={16} color={tokens.accentInk} />
                            <Text style={{ flex: 1, fontSize: 13, lineHeight: 19, color: theme.colors.text }}>
                                {t('lmc.sharing.inviteNotice')}
                            </Text>
                        </View>
                        <View
                            style={{
                                paddingVertical: 9,
                                paddingHorizontal: 12,
                                borderRadius: tokens.radius.control,
                                borderWidth: 1,
                                borderColor: tokens.border,
                                backgroundColor: tokens.cardElevatedBg,
                            }}
                        >
                            <Text selectable style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary }}>
                                {link}
                            </Text>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                            <SettingsButton
                                size="sm"
                                variant="secondary"
                                icon={copied ? 'checkmark-outline' : 'copy-outline'}
                                label={copied ? t('lmc.sharing.inviteCopied') : t('lmc.sharing.copyInviteLink')}
                                onPress={() => void copyLink()}
                            />
                        </View>
                    </SettingsCard>
                )}

                {pendingCount > 0 && (
                    <View testID="members-pending-banner">
                        <SettingsBanner
                            tone="warning"
                            icon="hourglass-outline"
                            title={t('dingtalk.approval.bannerTitle', { count: pendingCount })}
                            message={t('dingtalk.approval.bannerBody')}
                        />
                    </View>
                )}

                {/* Members List */}
                <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {t('lmc.sharing.membersSection')}
                            </Text>
                            <SettingsBadge
                                label={tierFilter === 'all' ? String(members.length) : `${displayedMembers.length}/${members.length}`}
                                tone="neutral"
                            />
                        </View>
                        {tierCounts.hasTierData ? (
                            <View testID="members-tier-summary" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                {(['pro', 'plus', 'basic'] as const).map((tierId) => {
                                    const active = tierFilter === tierId;
                                    const count = tierCounts.counts[tierId];
                                    const palette = tokens.tones[YULOR_TIER_TONE[tierId]];
                                    const label = `${tierCopy.tiers[tierId].badge} ${count}`;
                                    return (
                                        <Pressable
                                            key={tierId}
                                            testID={`members-tier-filter-${tierId}`}
                                            accessibilityRole="button"
                                            accessibilityState={{ selected: active }}
                                            accessibilityLabel={label}
                                            onPress={() => setTierFilter((cur) => (cur === tierId ? 'all' : tierId))}
                                            style={({ pressed }) => ({
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 4,
                                                paddingHorizontal: 8,
                                                paddingVertical: 3,
                                                borderRadius: tokens.radius.pill,
                                                borderWidth: 1,
                                                borderColor: active ? palette.border : tokens.border,
                                                backgroundColor: active ? palette.bg : tokens.cardBg,
                                                opacity: pressed ? 0.72 : count === 0 && !active ? 0.6 : 1,
                                            })}
                                        >
                                            <Ionicons
                                                name={YULOR_TIER_ICON[tierId]}
                                                size={11}
                                                color={active ? palette.fg : theme.colors.textSecondary}
                                            />
                                            <Text
                                                numberOfLines={1}
                                                style={{
                                                    fontSize: 11.5,
                                                    lineHeight: 15,
                                                    color: active ? palette.fg : theme.colors.textSecondary,
                                                    ...Typography.default(active ? 'semiBold' : 'regular'),
                                                }}
                                            >
                                                {label}
                                            </Text>
                                        </Pressable>
                                    );
                                })}
                            </View>
                        ) : null}
                    </View>

                    <View style={{ gap: 10 }}>
                        {displayedMembers.length === 0 && tierFilter !== 'all' ? (
                            <SettingsBanner
                                testID="members-tier-filter-empty"
                                tone="neutral"
                                icon={YULOR_TIER_ICON[tierFilter]}
                                message={
                                    zh
                                        ? `当前没有处于「${tierCopy.tiers[tierFilter].badge}」的成员`
                                        : `No members in ${tierCopy.tiers[tierFilter].title}`
                                }
                                action={
                                    <SettingsButton
                                        size="sm"
                                        variant="secondary"
                                        label={zh ? '查看全部' : 'Show all'}
                                        onPress={() => setTierFilter('all')}
                                    />
                                }
                            />
                        ) : null}
                        {displayedMembers.map((member) => {
                            const rawUsername = member.username ?? member.id;
                            const displayName = formatMemberUsernameWithNote(member.username, member.adminNote, member.id);
                            const initial = [...rawUsername.trim()].slice(0, 1).join('').toUpperCase() || '?';
                            const isSelf = member.id === me?.id;
                            const isEditingNote = editingNoteMemberId === member.id;
                            const isPending = member.approvalPending === true;
                            const isApproving = approvingMemberId === member.id;
                            const isSoleEnabledAdmin = member.role === 'admin' && member.enabled && enabledAdminCount <= 1;
                            const avatarTone = !member.enabled
                                ? tokens.tones.neutral
                                : member.role === 'admin'
                                    ? tokens.tones.accent
                                    : member.role === 'co_admin'
                                        ? tokens.tones.success
                                        : tokens.tones.neutral;

                            return (
                                <SettingsCard
                                    key={member.id}
                                    style={{
                                        gap: 12,
                                        opacity: member.enabled ? 1 : 0.82,
                                        ...(isPending && member.enabled ? { borderColor: tokens.tones.warning.border } : {}),
                                    }}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                        <View
                                            style={{
                                                width: 36,
                                                height: 36,
                                                borderRadius: 18,
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                backgroundColor: avatarTone.bg,
                                                borderWidth: 1,
                                                borderColor: avatarTone.border,
                                            }}
                                        >
                                            <Text style={{ fontSize: 14.5, color: avatarTone.fg, ...Typography.default('semiBold') }}>
                                                {initial}
                                            </Text>
                                        </View>
                                        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                                <Text numberOfLines={1} style={{ fontSize: 14.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                    {displayName}
                                                </Text>
                                                {isSelf ? <SettingsBadge label={t('lmc.sharing.meBadge')} tone="neutral" /> : null}
                                                <SettingsBadge
                                                    label={
                                                        member.role === 'admin'
                                                            ? t('lmc.sharing.roleAdmin')
                                                            : member.role === 'co_admin'
                                                                ? t('lmc.sharing.roleCoAdmin')
                                                                : t('lmc.sharing.roleMember')
                                                    }
                                                    tone={member.role === 'admin' ? 'accent' : member.role === 'co_admin' ? 'success' : 'neutral'}
                                                />
                                                {isPending ? <SettingsBadge label={t('dingtalk.approval.badge')} tone="warning" icon="hourglass-outline" /> : null}
                                                {!member.enabled ? <SettingsBadge label={t('lmc.sharing.disabledBadge')} tone="danger" /> : null}
                                                {member.yulorTier ? (
                                                    <SettingsBadge
                                                        testID={`member-tier-badge-${member.id}`}
                                                        label={formatYulorMemberTierBadgeLabel(tierCopy, member.yulorTier)}
                                                        tone={YULOR_TIER_TONE[member.yulorTier.tier]}
                                                        icon={YULOR_TIER_ICON[member.yulorTier.tier]}
                                                    />
                                                ) : null}
                                                {member.yulorTier && member.yulorTier.outdatedCompanionCount > 0 ? (
                                                    <SettingsBadge
                                                        testID={`member-tier-outdated-${member.id}`}
                                                        label={tierCopy.pill.upgrade_companion}
                                                        tone="warning"
                                                        icon="arrow-up-circle-outline"
                                                    />
                                                ) : null}
                                                {member.effectivePolicy ? (
                                                    <SettingsBadge
                                                        label={
                                                            member.effectivePolicy.promptReviewLevel === 'strict'
                                                                ? t('lmc.sharing.promptReviewStrictBadge')
                                                                : t('lmc.sharing.promptReviewNoneBadge')
                                                        }
                                                        tone={member.effectivePolicy.promptReviewLevel === 'strict' ? 'success' : 'neutral'}
                                                    />
                                                ) : null}
                                                {member.role !== 'admin' && member.effectivePolicy?.clusterAccess?.enabled ? (
                                                    <SettingsBadge label={getV290Copy(getCurrentLanguage()).access.badge} tone="accent" icon="git-merge-outline" />
                                                ) : null}
                                                {hasModelRestrictions(member.effectivePolicy) ? (
                                                    <SettingsBadge label={t('lmc.sharing.modelRestrictedBadge')} tone="accent" />
                                                ) : null}
                                            </View>
                                        </View>
                                    </View>

                                    {isPending && member.enabled && !isApproving && (
                                        <View style={{ gap: 8 }}>
                                            {hasSavedDefaultPreset && savedDefaultBadges.length > 0 ? (
                                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                        {approvalCopy.defaultPresetPrefix}
                                                    </Text>
                                                    {savedDefaultBadges.map((badge) => (
                                                        <SettingsBadge key={badge} label={badge} tone="neutral" />
                                                    ))}
                                                </View>
                                            ) : null}
                                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                                                {hasSavedDefaultPreset ? (
                                                    <SettingsButton
                                                        testID={`member-quick-approve-${member.id}`}
                                                        size="sm"
                                                        variant="primary"
                                                        icon="checkmark-circle-outline"
                                                        disabled={busy}
                                                        label={approvalCopy.quickApprove}
                                                        onPress={() => void quickApproveWithDefaults(member)}
                                                    />
                                                ) : null}
                                                <SettingsButton
                                                    testID={`member-approve-${member.id}`}
                                                    size="sm"
                                                    variant={hasSavedDefaultPreset ? 'secondary' : 'primary'}
                                                    icon={hasSavedDefaultPreset ? 'options-outline' : 'key-outline'}
                                                    disabled={busy}
                                                    label={hasSavedDefaultPreset ? approvalCopy.customizeApprove : t('dingtalk.approval.approve')}
                                                    onPress={() => setApprovingMemberId(member.id)}
                                                />
                                                <SettingsButton
                                                    testID={`member-quick-reject-${member.id}`}
                                                    size="sm"
                                                    variant="danger"
                                                    icon="close-circle-outline"
                                                    disabled={busy}
                                                    label={approvalCopy.quickReject}
                                                    onPress={() => void rejectMember(member)}
                                                />
                                            </View>
                                        </View>
                                    )}

                                    {isPending && member.enabled && isApproving && (
                                        <PendingApprovalPanel
                                            member={member}
                                            machines={sortedMachines}
                                            defaultPreset={savedDefaultPreset}
                                            busy={busy}
                                            onApprove={(request) => void approveMember(member, request)}
                                            onReject={() => void rejectMember(member)}
                                            onCancel={() => setApprovingMemberId(null)}
                                        />
                                    )}

                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                                        <SettingsButton
                                            size="sm"
                                            variant="secondary"
                                            icon="create-outline"
                                            disabled={busy}
                                            label={zh ? '备注' : 'Note'}
                                            onPress={() => {
                                                if (isEditingNote) {
                                                    setEditingNoteMemberId(null);
                                                    setNoteDraft('');
                                                } else {
                                                    setEditingNoteMemberId(member.id);
                                                    setNoteDraft(member.adminNote ?? '');
                                                }
                                            }}
                                        />
                                        <SettingsButton
                                            size="sm"
                                            variant="secondary"
                                            icon="options-outline"
                                            disabled={busy}
                                            label={
                                                expandedPolicyMemberId === member.id
                                                    ? t('lmc.sharing.collapseMemberPolicy')
                                                    : t('lmc.sharing.configureMemberPolicy')
                                            }
                                            onPress={() =>
                                                setExpandedPolicyMemberId((cur) => (cur === member.id ? null : member.id))
                                            }
                                        />
                                        <SettingsButton
                                            size="sm"
                                            variant="secondary"
                                            icon="share-social-outline"
                                            disabled={busy}
                                            label={t('lmc.sharing.sharedResources')}
                                            onPress={() =>
                                                settingsNav
                                                    ? settingsNav.openResourceSharingList(member.id, displayName)
                                                    : openResourceSharingList(member.id)
                                            }
                                        />
                                        {/* Role 3-way segmented control */}
                                        <View
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                borderRadius: 10,
                                                borderWidth: 1,
                                                borderColor: tokens.border,
                                                backgroundColor: tokens.trackBg,
                                                padding: 2,
                                                gap: 2,
                                            }}
                                        >
                                            {(['member', 'co_admin', 'admin'] as const).map((nextRole) => {
                                                const activeRole = member.role === nextRole;
                                                const roleDisabled = activeRole || (isSoleEnabledAdmin && nextRole !== 'admin') || busy;
                                                const label = nextRole === 'admin'
                                                    ? t('lmc.sharing.roleAdmin')
                                                    : nextRole === 'co_admin'
                                                        ? t('lmc.sharing.roleCoAdmin')
                                                        : t('lmc.sharing.roleMember');
                                                return (
                                                    <Pressable
                                                        key={nextRole}
                                                        testID={`member-role-${member.id}-${nextRole}`}
                                                        accessibilityRole="button"
                                                        accessibilityState={{ selected: activeRole, disabled: roleDisabled }}
                                                        disabled={roleDisabled}
                                                        onPress={() => void update(member, { role: nextRole, enabled: member.enabled })}
                                                        style={({ pressed }) => ({
                                                            paddingHorizontal: 9,
                                                            height: 26,
                                                            borderRadius: 7.5,
                                                            alignItems: 'center',
                                                            justifyContent: 'center',
                                                            backgroundColor: activeRole ? tokens.thumbBg : 'transparent',
                                                            borderWidth: 1,
                                                            borderColor: activeRole ? tokens.borderStrong : 'transparent',
                                                            opacity: !activeRole && roleDisabled ? 0.45 : pressed ? 0.72 : 1,
                                                        })}
                                                    >
                                                        <Text
                                                            style={{
                                                                fontSize: 12,
                                                                color: activeRole ? theme.colors.text : theme.colors.textSecondary,
                                                                ...Typography.default(activeRole ? 'semiBold' : 'regular'),
                                                            }}
                                                        >
                                                            {label}
                                                        </Text>
                                                    </Pressable>
                                                );
                                            })}
                                        </View>
                                        <SettingsButton
                                            size="sm"
                                            variant={member.enabled ? 'danger' : 'secondary'}
                                            icon={member.enabled ? 'pause-circle-outline' : 'play-circle-outline'}
                                            disabled={busy || isSoleEnabledAdmin}
                                            label={member.enabled ? t('lmc.sharing.disable') : t('lmc.sharing.enable')}
                                            onPress={() => void update(member, { role: member.role, enabled: !member.enabled })}
                                        />
                                    </View>

                                    {dingtalk.rows && (
                                        <MemberDingtalkControls
                                            accountId={member.id}
                                            binding={dingtalk.rows[member.id] ?? null}
                                            disabled={busy}
                                            onChanged={async () => { await dingtalk.reload(); await load(); }}
                                        />
                                    )}

                                    {isEditingNote && (
                                        <View
                                            testID={`member-note-editor-${member.id}`}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                flexWrap: 'wrap',
                                                gap: 8,
                                                padding: 10,
                                                borderRadius: 11,
                                                borderWidth: 1,
                                                borderColor: tokens.tones.accent.border,
                                                backgroundColor: tokens.cardElevatedBg,
                                            }}
                                        >
                                            <TextInput
                                                testID={`member-note-input-${member.id}`}
                                                value={noteDraft}
                                                onChangeText={setNoteDraft}
                                                maxLength={64}
                                                autoFocus
                                                editable={!busy}
                                                placeholder={zh ? '成员备注（显示在用户名后括号内）' : 'Member note (shown in parentheses)'}
                                                placeholderTextColor={theme.colors.textSecondary}
                                                returnKeyType="done"
                                                onSubmitEditing={() => void saveMemberNote(member, noteDraft)}
                                                style={{
                                                    flex: 1,
                                                    minWidth: 160,
                                                    height: 32,
                                                    paddingHorizontal: 10,
                                                    borderRadius: 8,
                                                    borderWidth: 1,
                                                    borderColor: tokens.borderStrong,
                                                    backgroundColor: tokens.inputBg,
                                                    color: theme.colors.text,
                                                    fontSize: 13,
                                                }}
                                            />
                                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                                <SettingsButton
                                                    size="sm"
                                                    variant="primary"
                                                    disabled={busy}
                                                    label={zh ? '保存' : 'Save'}
                                                    onPress={() => void saveMemberNote(member, noteDraft)}
                                                />
                                                {!!member.adminNote && (
                                                    <SettingsButton
                                                        size="sm"
                                                        variant="danger"
                                                        disabled={busy}
                                                        label={zh ? '清除' : 'Clear'}
                                                        onPress={() => void saveMemberNote(member, null)}
                                                    />
                                                )}
                                                <SettingsButton
                                                    size="sm"
                                                    variant="secondary"
                                                    disabled={busy}
                                                    label={zh ? '取消' : 'Cancel'}
                                                    onPress={() => {
                                                        setEditingNoteMemberId(null);
                                                        setNoteDraft('');
                                                    }}
                                                />
                                            </View>
                                        </View>
                                    )}

                                    <SmoothCollapsible expanded={expandedPolicyMemberId === member.id} unmountWhenCollapsed>
                                        <MemberGovernanceEditor
                                            member={member}
                                            isSelf={isSelf}
                                            machines={sortedMachines}
                                            machineRoles={machineRoles}
                                            defaultPreset={savedDefaultPreset}
                                            onSaved={() => run(load)}
                                            onClose={() => setExpandedPolicyMemberId(null)}
                                        />
                                    </SmoothCollapsible>
                                </SettingsCard>
                            );
                        })}
                    </View>
                </View>

                {/* Invite History */}
                <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {t('lmc.sharing.inviteHistory')}
                        </Text>
                        {invites.length > 0 ? <SettingsBadge label={String(invites.length)} tone="neutral" /> : null}
                    </View>

                    {invites.length === 0 ? (
                        <SettingsBanner
                            tone="neutral"
                            icon="mail-open-outline"
                            message={t('lmc.sharing.inviteHistoryEmpty')}
                        />
                    ) : (
                        <SettingsCard padded={false}>
                            {invites.map((invite, idx) => {
                                const valid = !invite.consumedAt && !invite.revokedAt && new Date(invite.expiresAt).getTime() > Date.now();
                                const statusLabel = invite.consumedAt
                                    ? t('lmc.sharing.inviteUsed')
                                    : invite.revokedAt
                                        ? t('lmc.sharing.inviteRevoked')
                                        : valid
                                            ? t('lmc.sharing.invitePending')
                                            : t('lmc.sharing.inviteExpired');
                                const statusTone = valid ? 'success' : invite.consumedAt ? 'accent' : 'neutral';

                                return (
                                    <View
                                        key={invite.id}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            flexWrap: 'wrap',
                                            gap: 8,
                                            paddingVertical: 12,
                                            paddingHorizontal: 14,
                                            borderTopWidth: idx === 0 ? 0 : 1,
                                            borderTopColor: tokens.divider,
                                        }}
                                    >
                                        <SettingsBadge label={statusLabel} tone={statusTone} />
                                        {invite.preset && invite.preset.machines.length > 0 ? (
                                            <SettingsBadge label={t('lmc.sharing.onboardingInviteSummaryMachines', { count: invite.preset.machines.length })} tone="neutral" />
                                        ) : null}
                                        {invite.preset && invite.preset.extensions.length > 0 ? (
                                            <SettingsBadge label={t('lmc.sharing.onboardingInviteSummaryExtensions', { count: invite.preset.extensions.length })} tone="neutral" />
                                        ) : null}
                                        {summarizeOnboardingPolicyBadges(invite.preset?.policy, zh).map((badge) => (
                                            <SettingsBadge key={badge} label={badge} tone="neutral" />
                                        ))}
                                        <Text style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: theme.colors.textSecondary }}>
                                            {new Date(invite.expiresAt).toLocaleString(locale)}
                                        </Text>
                                        {valid ? (
                                            <SettingsButton
                                                size="sm"
                                                variant="danger"
                                                icon="close-circle-outline"
                                                disabled={busy}
                                                label={t('lmc.sharing.revoke')}
                                                onPress={() =>
                                                    void run(async () => {
                                                        await accountRequest('/v1/lmc/invitations/' + invite.id, { method: 'DELETE' });
                                                        setLink('');
                                                        await load();
                                                    })
                                                }
                                            />
                                        ) : null}
                                    </View>
                                );
                            })}
                        </SettingsCard>
                    )}
                </View>
            </ScrollView>
        </UtilityDialog>
    );
}

export const openMembers = () => Modal.show({ component: MembersDialog, props: {}, blurBackdrop: true });
