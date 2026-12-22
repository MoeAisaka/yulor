import React from 'react';
import { Platform, View, ScrollView, ActivityIndicator, TextInput, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import * as Clipboard from 'expo-clipboard';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog, uiStableGutter } from '@/components/ui/tokens';
import { useSettingsNavigation } from './settings/settingsNavigation';
import { useDialogInset } from './settings/flatSettings';
import {
    SettingsSegmentedControl,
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
import { useTabPanel } from '@/hooks/useTabPanel';
import {
    accountMe,
    accountList,
    approveMemberAccount,
    accountRequest,
    accountUpdate,
    createInvitation,
    fetchMachineRoles,
    getOnboardingDefaults,
    listRoleProfiles,
    putMemberNote,
    updateMemberUsername,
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
    type RoleProfilesResponse,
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
import { openResourceSharingList } from './lazyDialogs';
import { formatConcurrencySummary, openConcurrencySettingsDialog } from './ConcurrencySettingsDialog';
import { TIER_UPDATE_DOT } from './yulorTierVisuals';
import { YulorTierMicroBadge } from './YulorTierMicroBadge';
import { MemberAvatar, MemberDetailView, memberRoleLabel } from './MemberDetailView';
import { getMembersDirectoryCopy } from '@/utils/lmc/membersDirectoryCopy';
import { ClusterAccessSection } from './cluster/ClusterAccessSection';
import { MemberPoolBadges } from './cluster/MemberPoolBadges';
import { fetchClusterPools } from '@/sync/apiCluster';
import { normalizeClusterPools, type ClusterPoolView } from '@/utils/lmc/clusterPools';
import { DISABLED_CLUSTER_ACCESS, normalizeClusterAccess } from '@/utils/lmc/clusterAccess';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import type { YulorTierId } from '@/utils/lmc/yulorTier';
import { formatYulorMemberTierBadgeLabel, getYulorTierCopy } from '@/utils/lmc/yulorTierCopy';
import { YULOR_TIER_ICON, YULOR_TIER_TONE } from './yulorTierMeta';
import {
    MemberPolicyFields,
    buildMemberGovernancePolicyPatch,
    cloneModelEffortLevelsByEngine,
    cloneWorkerOnlyModelsByEngine,
    collectAuthorizedPolicyEngines,
    normalizeWorkerOnlyEngines,
    type WorkerOnlyModelsByEngine,
    summarizeOnboardingPolicyBadges,
    type ModelEffortLevelsByEngine,
} from './MemberPolicyFields';
import { hasModelRestrictions } from '@/utils/lmc/memberModelPolicy';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import { useDingtalkBindings } from './dingtalk/MemberDingtalkControls';
import { useOidcBindings } from './oidc/MemberOidcControls';
import { currentOidcCopy } from '@/sync/apiOidc';
import { PendingApprovalPanel, presetIsEmpty, summarizeDefaultPresetBadges } from './dingtalk/PendingApprovalPanel';
import { getMemberApprovalCopy } from '@/utils/lmc/memberApprovalCopy';
import { getRoleProfileCopy } from '@/utils/lmc/roleProfileCopy';
import { RoleProfileBadge } from './RoleProfileBadge';
import { RoleProfilesPanel } from './RoleProfilesPanel';
import { LoginOnboardingSection } from './dingtalk/LoginOnboardingSection';

type MembersTab = 'members' | 'roles' | 'defaults' | 'invites';
const MEMBERS_TAB_ORDER: readonly MembersTab[] = ['members', 'roles', 'defaults', 'invites'];

export function MembersDialog({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const inset = useDialogInset();
    const settingsNav = useSettingsNavigation();
    const { width: windowWidth } = useWindowDimensions();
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
    const [presetAutoUpgradeModels, setPresetAutoUpgradeModels] = React.useState<boolean>(true);
    const [presetAllowedEffortLevels, setPresetAllowedEffortLevels] = React.useState<EffortLevelName[]>([]);
    const [presetAllowedModelsByEngine, setPresetAllowedModelsByEngine] = React.useState<Record<PolicyEngine, string[]>>({
        claude: [],
        codex: [],
        agy: [],
    });
    const [presetModelEffortLevelsByEngine, setPresetModelEffortLevelsByEngine] = React.useState<ModelEffortLevelsByEngine>(
        () => cloneModelEffortLevelsByEngine(),
    );
    const [presetWorkerOnlyEngines, setPresetWorkerOnlyEngines] = React.useState<PolicyEngine[]>([]);
    const [presetWorkerOnlyModelsByEngine, setPresetWorkerOnlyModelsByEngine] = React.useState<WorkerOnlyModelsByEngine>(
        () => cloneWorkerOnlyModelsByEngine(),
    );
    const [defaultsSavedNotice, setDefaultsSavedNotice] = React.useState(false);
    const [onboardingSupported, setOnboardingSupported] = React.useState(false);
    // Null on servers without Role Profiles, which hides every trace of them.
    const [roleProfiles, setRoleProfiles] = React.useState<RoleProfilesResponse | null>(null);
    const [error, setError] = React.useState('');
    const [busy, setBusy] = React.useState(true);
    const [link, setLink] = React.useState('');
    const [copied, setCopied] = React.useState(false);
    const tabPanel = useTabPanel<MembersTab>('members', MEMBERS_TAB_ORDER);
    const tab = tabPanel.tab;
    const [search, setSearch] = React.useState('');
    const [detailMemberId, setDetailMemberId] = React.useState<string | null>(null);
    const [listWidth, setListWidth] = React.useState<number | null>(null);
    const [approvingMemberId, setApprovingMemberId] = React.useState<string | null>(null);
    const [savedDefaultPreset, setSavedDefaultPreset] = React.useState<OnboardingPreset | null>(null);
    const active = React.useRef(true);
    const working = React.useRef(false);
    // DingTalk binding status per member; stays null (and unrequested) while the feature is off.
    const [dingtalkOn, setDingtalkOn] = React.useState(false);
    const dingtalk = useDingtalkBindings(dingtalkOn);
    // Single sign-on bindings behave the same way: requested only while an admin has it on.
    const [oidcOn, setOidcOn] = React.useState(false);
    const oidc = useOidcBindings(oidcOn);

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
        setPresetAutoUpgradeModels(preset.policy?.modelPolicy?.autoUpgradeModels !== false);
        setPresetAllowedEffortLevels(preset.policy?.modelPolicy?.allowedEffortLevels ?? []);
        setPresetAllowedModelsByEngine({
            claude: preset.policy?.modelPolicy?.allowedModels?.claude ?? [],
            codex: preset.policy?.modelPolicy?.allowedModels?.codex ?? [],
            agy: preset.policy?.modelPolicy?.allowedModels?.agy ?? [],
        });
        setPresetModelEffortLevelsByEngine(
            cloneModelEffortLevelsByEngine(preset.policy?.modelPolicy?.modelEffortLevels),
        );
        setPresetWorkerOnlyEngines(normalizeWorkerOnlyEngines(preset.policy?.modelPolicy?.workerOnlyEngines));
        setPresetWorkerOnlyModelsByEngine(cloneWorkerOnlyModelsByEngine(preset.policy?.modelPolicy?.workerOnlyModels));
    }, []);

    const load = async () => {
        const [self, list, invitations, defaults, rolesRes, profilesRes] = await Promise.all([
            accountMe(),
            accountList(),
            accountRequest<{ invitations: AccountInvitation[] }>('/v1/lmc/invitations'),
            getOnboardingDefaults().catch(() => null),
            fetchMachineRoles().catch(() => null),
            // A failed refresh keeps what is shown; only "no such feature" (null) takes it away.
            listRoleProfiles().catch(() => undefined),
        ]);
        if (active.current) {
            setMe(self.account);
            setDingtalkOn(self.capabilities?.dingtalkLogin === true);
            setOidcOn(self.capabilities?.oidcLogin === true);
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
            if (profilesRes !== undefined) {
                setRoleProfiles(profilesRes);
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
                autoUpgradeModels: presetAutoUpgradeModels,
                allowedEffortLevels: presetAllowedEffortLevels,
                allowedModelsByEngine: presetAllowedModelsByEngine,
                modelEffortLevelsByEngine: presetModelEffortLevelsByEngine,
                workerOnlyEngines: presetWorkerOnlyEngines,
                workerOnlyModelsByEngine: presetWorkerOnlyModelsByEngine,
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
            presetAutoUpgradeModels,
            presetAllowedEffortLevels,
            presetAllowedModelsByEngine,
            presetModelEffortLevelsByEngine,
            presetWorkerOnlyEngines,
            presetWorkerOnlyModelsByEngine,
        ],
    );

    const presetAuthorizedEngines = React.useMemo(
        () => collectAuthorizedPolicyEngines({
            clusterAccess: presetClusterAccess,
            machineActions: machinePresetActions,
            resolveMachineEngines: resolveAllowedMachineEngines,
        }),
        [machinePresetActions, presetClusterAccess],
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

    const run = async (work: () => Promise<unknown>): Promise<boolean> => {
        if (working.current) return false;
        working.current = true;
        setBusy(true);
        setError('');
        try {
            await work();
            return true;
        } catch (e) {
            if (active.current) setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
            return false;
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
    // Pool names for the directory; a server without pools reports none and is never asked.
    const [clusterPools, setClusterPools] = React.useState<ClusterPoolView[]>([]);
    const hasPoolData = members.some((m) => m.effectiveClusterPoolId !== undefined);
    React.useEffect(() => {
        if (!hasPoolData) return;
        let alive = true;
        void fetchClusterPools()
            .then((res) => { if (alive) setClusterPools(normalizeClusterPools(res.pools)); })
            .catch(() => { /* ids stand in for names */ });
        return () => { alive = false; };
    }, [hasPoolData, members]);
    const [tierFilter, setTierFilter] = React.useState<YulorTierId | 'all' | 'attention'>('all');
    const tierCopy = getYulorTierCopy(language);
    // Members awaiting approval live in the inbox above; everyone else is in the directory.
    const directoryMembers = React.useMemo(
        () => sortedMembers.filter((m) => !(m.approvalPending === true && m.enabled)),
        [sortedMembers],
    );
    const tierCounts = React.useMemo(() => {
        const counts: Record<YulorTierId, number> = { pro: 0, plus: 0, basic: 0 };
        let withTier = 0;
        for (const m of directoryMembers) {
            if (m.yulorTier?.tier) {
                counts[m.yulorTier.tier] += 1;
                withTier += 1;
            }
        }
        return { counts, hasTierData: withTier > 0 };
    }, [directoryMembers]);
    const isAttention = React.useCallback((m: LmcAccount) => {
        const binding = dingtalk.rows?.[m.id] ?? null;
        return !m.enabled
            || binding?.offboarded === true
            || (dingtalk.rows !== null && !binding)
            || (m.yulorTier?.outdatedCompanionCount ?? 0) > 0;
    }, [dingtalk.rows]);
    const boundRoleProfile = React.useCallback((m: LmcAccount) => (
        m.role === 'admin' ? undefined : roleProfiles?.profiles.find((item) => item.id === m.effectivePolicy?.roleProfileId)
    ), [roleProfiles]);
    const displayedMembers = React.useMemo(() => {
        const q = search.trim().toLowerCase();
        return directoryMembers.filter((m) => {
            if (tierFilter === 'attention' ? !isAttention(m) : tierFilter !== 'all' && m.yulorTier?.tier !== tierFilter) return false;
            if (!q) return true;
            return [m.adminNote, m.username, m.id, boundRoleProfile(m)?.name].some((v) => typeof v === 'string' && v.toLowerCase().includes(q));
        });
    }, [boundRoleProfile, directoryMembers, isAttention, search, tierFilter]);
    const pendingMembers = React.useMemo(
        () => sortedMembers.filter((m) => m.approvalPending === true && m.enabled),
        [sortedMembers],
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

    const saveMemberNote = async (member: LmcAccount, nextRaw: string | null): Promise<boolean> => {
        const trimmed = typeof nextRaw === 'string' ? nextRaw.trim() : '';
        return await run(async () => {
            await putMemberNote(member.id, trimmed || null);
            await load();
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

    const copy = getMembersDirectoryCopy(language);
    const detailMember = detailMemberId ? members.find((m) => m.id === detailMemberId) ?? null : null;
    const activeTab = (tab === 'defaults' && !onboardingSupported) || (tab === 'roles' && !roleProfiles) ? 'members' : tab;
    // Before the first measurement, estimate from the window so phones never flash the wide layout.
    const wide = (listWidth ?? windowWidth - 36) >= 560;
    const activeInviteCount = invites.filter(
        (invite) => !invite.consumedAt && !invite.revokedAt && new Date(invite.expiresAt).getTime() > Date.now(),
    ).length;
    const openSharedResources = (member: LmcAccount, displayName: string) =>
        settingsNav
            ? settingsNav.openResourceSharingList(member.id, displayName)
            : openResourceSharingList(member.id);

    /** One quiet line: @username · DingTalk · cluster · review level · model limits. */
    const memberSubtitle = (member: LmcAccount): string => {
        const binding = dingtalk.rows?.[member.id] ?? null;
        const parts: Array<string | null> = [member.username ? `@${member.username}` : null];
        if (!wide) parts.push(memberRoleLabel(member.role));
        if (dingtalk.rows) {
            parts.push(binding?.offboarded ? t('dingtalk.members.offboarded') : binding ? t('dingtalk.members.linked') : t('dingtalk.members.unlinked'));
        }
        if (oidc.rows?.[member.id]) parts.push(currentOidcCopy().members.label);
        if (member.role !== 'admin' && member.effectivePolicy?.clusterAccess?.enabled) parts.push(getV290Copy(language).access.badge);
        if (member.effectivePolicy) {
            parts.push(member.effectivePolicy.promptReviewLevel === 'strict' ? t('lmc.sharing.promptReviewStrictBadge') : t('lmc.sharing.promptReviewNoneBadge'));
        }
        if (hasModelRestrictions(member.effectivePolicy)) parts.push(t('lmc.sharing.modelRestrictedBadge'));
        return parts.filter(Boolean).join(' · ');
    };

    if (detailMember) {
        return (
            <UtilityDialog title={t('lmc.sharing.membersTitle')} onClose={onClose} maxWidth={uiDialog.workspaceWidth} testID="members-dialog">
                <MemberDetailView
                    member={detailMember}
                    isSelf={detailMember.id === me?.id}
                    isSoleEnabledAdmin={detailMember.role === 'admin' && detailMember.enabled && enabledAdminCount <= 1}
                    busy={busy}
                    error={error}
                    machines={sortedMachines}
                    machineRoles={machineRoles}
                    clusterPools={clusterPools}
                    savedDefaultPreset={savedDefaultPreset}
                    roleProfiles={roleProfiles?.profiles ?? null}
                    dingtalkRows={dingtalk.rows}
                    oidcRows={oidc.rows}
                    language={language}
                    onBack={() => { setError(''); setDetailMemberId(null); }}
                    onUpdate={update}
                    onSaveNote={saveMemberNote}
                    onRenameUsername={async (member, username) => {
                        await updateMemberUsername(member.id, username);
                        if (active.current) await load();
                    }}
                    onReload={async () => { await run(load); }}
                    onDingtalkChanged={async () => { await dingtalk.reload(); await load(); }}
                    onOidcChanged={async () => { await oidc.reload(); await load(); }}
                    onOpenSharedResources={openSharedResources}
                />
            </UtilityDialog>
        );
    }

    const tabs: Array<{ id: MembersTab; label: string; count?: number }> = [
        { id: 'members', label: copy.tabMembers, count: members.length },
        ...(roleProfiles ? [{ id: 'roles' as const, label: getRoleProfileCopy(language).tab, count: roleProfiles.profiles.length || undefined }] : []),
        ...(onboardingSupported ? [{ id: 'defaults' as const, label: copy.tabDefaults }] : []),
        { id: 'invites', label: copy.tabInvites, count: activeInviteCount > 0 ? activeInviteCount : undefined },
    ];
    const roleColumnWidth = 76;
    const tierColumnWidth = 124;

    const filterPill = (opts: { id: string; label: string; active: boolean; onPress: () => void; icon?: keyof typeof Ionicons.glyphMap; palette?: { fg: string; bg: string; border: string }; dim?: boolean }) => (
        <Pressable
            key={opts.id}
            testID={opts.id}
            accessibilityRole="button"
            accessibilityState={{ selected: opts.active }}
            accessibilityLabel={opts.label}
            onPress={opts.onPress}
            style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                minHeight: 26,
                paddingHorizontal: 9,
                borderRadius: tokens.radius.pill,
                borderWidth: 1,
                borderColor: opts.active ? (opts.palette?.border ?? tokens.borderStrong) : tokens.border,
                backgroundColor: opts.active ? (opts.palette?.bg ?? tokens.trackBg) : 'transparent',
                opacity: pressed ? 0.72 : opts.dim && !opts.active ? 0.6 : 1,
            })}
        >
            {opts.icon ? <Ionicons name={opts.icon} size={11} color={opts.active ? (opts.palette?.fg ?? theme.colors.text) : theme.colors.textSecondary} /> : null}
            <StableTabLabel
                label={opts.label}
                active={opts.active}
                color={opts.active ? (opts.palette?.fg ?? theme.colors.text) : theme.colors.textSecondary}
                style={{ fontSize: 12, lineHeight: 16 }}
            />
        </Pressable>
    );

    return (
        <UtilityDialog title={t('lmc.sharing.membersTitle')} onClose={onClose} maxWidth={uiDialog.workspaceWidth} testID="members-dialog">
            <ScrollView style={Platform.OS === 'web' ? uiStableGutter : undefined} contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
                {/* Command bar: tabs on the left, invite + refresh on the right */}
                <View testID="members-command-bar" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                    <SettingsSegmentedControl<MembersTab>
                        role="tab"
                        scrollable
                        testIDPrefix="members-tab"
                        value={activeTab}
                        onChange={tabPanel.select}
                        options={tabs.map((item) => ({ value: item.id, label: item.label, count: item.count }))}
                    />
                    <View style={{ flex: 1, minWidth: 0 }} />
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        {busy ? <ActivityIndicator size="small" color={tokens.accentInk} /> : null}
                        <Pressable
                            testID="members-refresh"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.sharing.refresh')}
                            disabled={busy}
                            onPress={() => void run(load)}
                            style={({ pressed }) => ({
                                width: 34,
                                height: 34,
                                borderRadius: tokens.radius.control,
                                borderWidth: 1,
                                borderColor: tokens.borderStrong,
                                backgroundColor: tokens.cardElevatedBg,
                                alignItems: 'center',
                                justifyContent: 'center',
                                opacity: busy ? 0.5 : pressed ? 0.72 : 1,
                            })}
                        >
                            <Ionicons name="refresh-outline" size={16} color={theme.colors.textSecondary} />
                        </Pressable>
                        <SettingsButton
                            testID="members-invite-button"
                            label={t('lmc.sharing.inviteMember')}
                            icon="add"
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
                    </View>
                </View>

                {!!error && <SettingsBanner tone="danger" icon="alert-circle-outline" message={error} />}

                {!!link && (
                    <View
                        testID="members-invite-link"
                        style={{
                            gap: 8,
                            padding: 12,
                            borderRadius: tokens.radius.card,
                            borderWidth: 1,
                            borderColor: tokens.tones.accent.border,
                            backgroundColor: tokens.tones.accent.bg,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Ionicons name="link-outline" size={16} color={tokens.accentInk} />
                            <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, color: theme.colors.text }}>
                                {t('lmc.sharing.inviteNotice')}
                            </Text>
                            <Pressable
                                testID="members-invite-link-dismiss"
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.menu.close')}
                                onPress={() => setLink('')}
                                style={{ borderRadius: 6, padding: 4 }}
                            >
                                <Ionicons name="close" size={16} color={theme.colors.textSecondary} />
                            </Pressable>
                        </View>
                        <View style={{ paddingVertical: 8, paddingHorizontal: 11, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.cardElevatedBg }}>
                            <Text selectable style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>
                                {link}
                            </Text>
                        </View>
                        <View style={{ flexDirection: 'row' }}>
                            <SettingsButton
                                size="sm"
                                variant="secondary"
                                icon={copied ? 'checkmark-outline' : 'copy-outline'}
                                label={copied ? t('lmc.sharing.inviteCopied') : t('lmc.sharing.copyInviteLink')}
                                onPress={() => void copyLink()}
                            />
                        </View>
                    </View>
                )}

                <View key={activeTab} testID="members-tab-panel" {...tabPanel.panelProps} style={{ gap: 16 }}>
                {activeTab === 'members' && (
                    <>
                        {/* Pending approvals: the only thing that needs a decision, so it comes first */}
                        {pendingMembers.length > 0 && (
                            <View
                                testID="members-pending-banner"
                                style={{
                                    borderRadius: tokens.radius.card,
                                    borderWidth: 1,
                                    borderColor: tokens.tones.warning.border,
                                    backgroundColor: tokens.cardBg,
                                    overflow: 'hidden',
                                }}
                            >
                                <View
                                    style={{
                                        flexDirection: 'row',
                                        flexWrap: 'wrap',
                                        alignItems: 'center',
                                        gap: 8,
                                        paddingHorizontal: 14,
                                        paddingVertical: 10,
                                        backgroundColor: tokens.tones.warning.bg,
                                    }}
                                >
                                    <Ionicons name="hourglass-outline" size={15} color={tokens.tones.warning.fg} />
                                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {t('dingtalk.approval.bannerTitle', { count: pendingMembers.length })}
                                    </Text>
                                    {hasSavedDefaultPreset && savedDefaultBadges.length > 0 ? (
                                        <>
                                            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{approvalCopy.defaultPresetPrefix}</Text>
                                            {savedDefaultBadges.map((badge) => (
                                                <SettingsBadge key={badge} label={badge} tone="neutral" />
                                            ))}
                                        </>
                                    ) : null}
                                </View>
                                {pendingMembers.map((member) => {
                                    const displayName = formatMemberUsernameWithNote(member.username, member.adminNote, member.id);
                                    const isApproving = approvingMemberId === member.id;
                                    return (
                                        <View
                                            key={member.id}
                                            testID={`member-pending-${member.id}`}
                                            style={{ gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderTopWidth: 1, borderTopColor: tokens.divider }}
                                        >
                                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                                                <MemberAvatar member={member} size={32} />
                                                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                                    <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold'), fontWeight: '500' }}>
                                                        {displayName}
                                                    </Text>
                                                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                                                        {t('dingtalk.approval.badge')}
                                                    </Text>
                                                </View>
                                            </View>
                                            {isApproving ? (
                                                <PendingApprovalPanel
                                                    member={member}
                                                    machines={sortedMachines}
                                                    defaultPreset={savedDefaultPreset}
                                                    roleProfiles={roleProfiles?.profiles}
                                                    busy={busy}
                                                    onApprove={(request) => void approveMember(member, request)}
                                                    onReject={() => void rejectMember(member)}
                                                    onCancel={() => setApprovingMemberId(null)}
                                                />
                                            ) : (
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
                                            )}
                                        </View>
                                    );
                                })}
                            </View>
                        )}

                        {/* Search + filters */}
                        <View style={{ gap: 8 }}>
                            <View
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 8,
                                    height: 38,
                                    paddingHorizontal: 11,
                                    borderRadius: tokens.radius.control + 1,
                                    borderWidth: 1,
                                    borderColor: tokens.borderStrong,
                                    backgroundColor: tokens.inputBg,
                                }}
                            >
                                <Ionicons name="search-outline" size={15} color={theme.colors.textSecondary} />
                                <TextInput
                                    testID="members-search-input"
                                    accessibilityLabel={copy.searchPlaceholder}
                                    value={search}
                                    onChangeText={setSearch}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder={copy.searchPlaceholder}
                                    placeholderTextColor={theme.colors.textSecondary}
                                    style={{ flex: 1, minWidth: 0, height: '100%', fontSize: 14, color: theme.colors.text, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}) }}
                                />
                                {search ? (
                                    <Pressable
                                        testID="members-search-clear"
                                        accessibilityRole="button"
                                        accessibilityLabel={copy.clearSearch}
                                        onPress={() => setSearch('')}
                                        style={{ borderRadius: 6, padding: 3 }}
                                    >
                                        <Ionicons name="close-circle" size={16} color={theme.colors.textSecondary} />
                                    </Pressable>
                                ) : null}
                            </View>
                            <View testID="members-tier-summary" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                {filterPill({ id: 'members-filter-all', label: copy.filterAll, active: tierFilter === 'all', onPress: () => setTierFilter('all') })}
                                {tierCounts.hasTierData
                                    ? (['pro', 'plus', 'basic'] as const).map((tierId) => {
                                        const count = tierCounts.counts[tierId];
                                        return filterPill({
                                            id: `members-tier-filter-${tierId}`,
                                            label: `${tierCopy.tiers[tierId].badge} ${count}`,
                                            active: tierFilter === tierId,
                                            onPress: () => setTierFilter((cur) => (cur === tierId ? 'all' : tierId)),
                                            icon: YULOR_TIER_ICON[tierId],
                                            palette: tokens.tones[YULOR_TIER_TONE[tierId]],
                                            dim: count === 0,
                                        });
                                    })
                                    : null}
                                {filterPill({
                                    id: 'members-filter-attention',
                                    label: copy.filterAttention,
                                    active: tierFilter === 'attention',
                                    onPress: () => setTierFilter((cur) => (cur === 'attention' ? 'all' : 'attention')),
                                    icon: 'alert-circle-outline',
                                    palette: tokens.tones.warning,
                                })}
                            </View>
                        </View>

                        {displayedMembers.length === 0 ? (
                            <SettingsBanner
                                testID="members-tier-filter-empty"
                                tone="neutral"
                                icon="people-outline"
                                message={copy.noMatches}
                                action={
                                    tierFilter !== 'all' || search ? (
                                        <SettingsButton
                                            size="sm"
                                            variant="secondary"
                                            label={copy.filterAll}
                                            onPress={() => { setTierFilter('all'); setSearch(''); }}
                                        />
                                    ) : undefined
                                }
                            />
                        ) : (
                            <SettingsCard
                                padded={false}
                                testID="members-directory"
                            >
                                <View onLayout={(event) => setListWidth(event.nativeEvent.layout.width)}>
                                    {wide && (
                                        <View
                                            testID="members-directory-header"
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 12,
                                                paddingHorizontal: 14,
                                                paddingVertical: 7,
                                                borderBottomWidth: 1,
                                                borderBottomColor: tokens.divider,
                                            }}
                                        >
                                            <View style={{ width: 32 }} />
                                            <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{copy.columnMember}</Text>
                                            <Text style={{ width: roleColumnWidth, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{copy.columnRole}</Text>
                                            <Text style={{ width: tierColumnWidth, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{copy.columnTier}</Text>
                                            <View style={{ width: 14 }} />
                                        </View>
                                    )}
                                    {displayedMembers.map((member, index) => {
                                        const displayName = formatMemberUsernameWithNote(member.username, member.adminNote, member.id);
                                        const isSelf = member.id === me?.id;
                                        const isLast = index === displayedMembers.length - 1;
                                        const binding = dingtalk.rows?.[member.id] ?? null;
                                        const offboarded = binding?.offboarded === true;
                                        const outdated = (member.yulorTier?.outdatedCompanionCount ?? 0) > 0;
                                        const roleProfile = boundRoleProfile(member);
                                        // Concentric with SettingsCard (radius 14 - 1px border - 4px inset = 9px)
                                        // and dividers kept outside Pressable so hover never clips card corners or rules.
                                        const rowRadius = Math.max(8, tokens.radius.card - 5);
                                        return (
                                            <React.Fragment key={member.id}>
                                                {index > 0 ? (
                                                    <View style={{ height: 1, backgroundColor: tokens.divider, marginHorizontal: 14 }} />
                                                ) : null}
                                                <Pressable
                                                    testID={`member-row-${member.id}`}
                                                    accessibilityRole="button"
                                                    accessibilityLabel={displayName}
                                                    onPress={() => { setError(''); setDetailMemberId(member.id); }}
                                                    style={({ pressed }) => ({
                                                        flexDirection: 'row',
                                                        alignItems: 'center',
                                                        gap: 12,
                                                        minHeight: 54,
                                                        marginHorizontal: 4,
                                                        marginTop: index === 0 ? (wide ? 3 : 4) : 2,
                                                        marginBottom: isLast ? 4 : 2,
                                                        paddingHorizontal: 10,
                                                        paddingVertical: 7,
                                                        borderRadius: rowRadius,
                                                        backgroundColor: pressed ? tokens.trackBg : 'transparent',
                                                        opacity: member.enabled ? 1 : 0.78,
                                                    })}
                                                >
                                                    <MemberAvatar member={member} size={32} />
                                                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                                            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold'), fontWeight: '500' }}>
                                                                {displayName}
                                                            </Text>
                                                            {roleProfile ? <RoleProfileBadge testID={`member-role-badge-${member.id}`} profile={roleProfile} /> : null}
                                                            {isSelf ? <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary }}>{t('lmc.sharing.meBadge')}</Text> : null}
                                                            {!member.enabled ? <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 11, lineHeight: 16, color: tokens.tones.danger.fg }}>{t('lmc.sharing.disabledBadge')}</Text> : null}
                                                            {offboarded ? <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 11, lineHeight: 16, color: tokens.tones.danger.fg }}>{t('dingtalk.members.offboarded')}</Text> : null}
                                                        </View>
                                                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                                                            {memberSubtitle(member)}
                                                        </Text>
                                                        <MemberPoolBadges member={member} pools={clusterPools} />
                                                    </View>
                                                    {wide && (
                                                        <Text numberOfLines={1} style={{ width: roleColumnWidth, fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>
                                                            {memberRoleLabel(member.role)}
                                                        </Text>
                                                    )}
                                                    <View style={{ width: wide ? tierColumnWidth : undefined, flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                                                        {member.yulorTier ? (
                                                            <YulorTierMicroBadge
                                                                testID={`member-tier-badge-${member.id}`}
                                                                tier={member.yulorTier.tier}
                                                                label={formatYulorMemberTierBadgeLabel(tierCopy, member.yulorTier)}
                                                            />
                                                        ) : null}
                                                        {outdated ? (
                                                            <View
                                                                testID={`member-tier-outdated-${member.id}`}
                                                                accessibilityLabel={tierCopy.pill.upgrade_companion}
                                                                style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: TIER_UPDATE_DOT }}
                                                            />
                                                        ) : null}
                                                    </View>
                                                    <Ionicons name="chevron-forward" size={14} color={theme.colors.textSecondary} />
                                                </Pressable>
                                            </React.Fragment>
                                        );
                                    })}
                                </View>
                            </SettingsCard>
                        )}
                    </>
                )}

                {/* Older servers have no defaults tab; sign-in settings then sit with the invitations. */}
                {activeTab === (onboardingSupported ? 'defaults' : 'invites') && me?.role === 'admin' && (
                    <LoginOnboardingSection
                        dingtalkEnabled={dingtalkOn}
                        oidcEnabled={oidcOn}
                        profiles={roleProfiles?.profiles ?? null}
                        onOpenRoles={roleProfiles ? () => tabPanel.select('roles') : undefined}
                    />
                )}

                {activeTab === 'roles' && roleProfiles && (
                    <RoleProfilesPanel
                        profiles={roleProfiles.profiles}
                        availableExtensions={roleProfiles.availableExtensions}
                        members={members}
                        machines={sortedMachines}
                        machineRoles={machineRoles}
                        dingtalkEnabled={dingtalkOn}
                        onReload={async () => { await run(load); }}
                    />
                )}

                {activeTab === 'defaults' && onboardingSupported && (
                    <SettingsCard testID="members-defaults-view" style={{ gap: 14 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                            <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold'), fontWeight: '500' }}>
                                {t('lmc.sharing.onboardingTitle')}
                            </Text>
                            {defaultsSavedNotice ? <SettingsBadge label={t('lmc.sharing.onboardingDefaultsSaved')} tone="success" /> : null}
                            {presetSummaryBadges.map((badge) => (
                                <SettingsBadge key={badge} label={badge} tone="neutral" />
                            ))}
                        </View>
                                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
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
                                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                            {t('lmc.sharing.onboardingMachinesLabel')}
                                        </Text>
                                        {sortedMachines.length === 0 ? (
                                            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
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
                                                                    style={{ borderRadius: 6, flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1, minWidth: 0 }}
                                                                >
                                                                    <Ionicons
                                                                        name={checked ? 'checkbox' : 'square-outline'}
                                                                        size={16}
                                                                        color={checked ? tokens.accentInk : theme.colors.textSecondary}
                                                                    />
                                                                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default(checked ? 'semiBold' : 'regular') }}>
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
                                                                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                                        {formatConcurrencySummary(machine.metadata?.concurrencyLimits)}
                                                                    </Text>
                                                                </Pressable>
                                                            </View>
                                                            {checked && (
                                                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingLeft: 23 }}>
                                                                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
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
                                                                                    justifyContent: 'center',
                                                                                    minHeight: 26,
                                                                                    gap: 5,
                                                                                    paddingHorizontal: 9,
                                                                                    paddingVertical: 4,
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
                                                                                <StableTabLabel
                                                                                    label={SHARED_ENGINE_LABELS[engine]}
                                                                                    active={selected}
                                                                                    color={selected ? tokens.accentInk : theme.colors.textSecondary}
                                                                                    style={{ fontSize: 12, lineHeight: 16 }}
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
                                        autoUpgradeModels={presetAutoUpgradeModels}
                                        onChangeAutoUpgradeModels={(enabled) => {
                                            setDefaultsSavedNotice(false);
                                            setPresetAutoUpgradeModels(enabled);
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
                                        workerOnlyEngines={presetWorkerOnlyEngines}
                                        onChangeWorkerOnlyEngines={(next) => {
                                            setDefaultsSavedNotice(false);
                                            setPresetWorkerOnlyEngines(next);
                                        }}
                                        workerOnlyModelsByEngine={presetWorkerOnlyModelsByEngine}
                                        onChangeWorkerOnlyModelsByEngine={(next) => {
                                            setDefaultsSavedNotice(false);
                                            setPresetWorkerOnlyModelsByEngine(next);
                                        }}
                                        machines={sortedMachines}
                                        authorizedEngines={presetAuthorizedEngines}
                                        disabled={busy}
                                        testIDPrefix="onboarding-policy"
                                    />

                                    {availableExtensions.length > 0 && (
                                        <View style={{ gap: 6 }}>
                                            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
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
                                                            <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text }}>
                                                                {ext.title}
                                                            </Text>
                                                        </Pressable>
                                                    );
                                                })}
                                            </View>
                                        </View>
                                    )}
                        <SettingsButton
                            testID="onboarding-save-defaults"
                            label={t('lmc.sharing.onboardingSaveDefaults')}
                            icon="bookmark-outline"
                            variant="primary"
                            disabled={busy}
                            onPress={() =>
                                void run(async () => {
                                    const saved = await putOnboardingDefaults(currentPreset);
                                    if (active.current) {
                                        applyOnboardingPresetToState(saved.preset);
                                        setSavedDefaultPreset(saved.preset);
                                        setAvailableExtensions(saved.availableExtensions);
                                        setDefaultsSavedNotice(true);
                                    }
                                })
                            }
                        />
                    </SettingsCard>
                )}

                {activeTab === 'invites' && (
                    invites.length === 0 ? (
                        <SettingsBanner
                            testID="members-invites-view"
                            tone="neutral"
                            icon="mail-open-outline"
                            message={t('lmc.sharing.inviteHistoryEmpty')}
                        />
                    ) : (
                        <SettingsCard padded={false} testID="members-invites-view">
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
                                        <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>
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
                    )
                )}
                </View>
            </ScrollView>
        </UtilityDialog>
    );
}

export const openMembers = () => Modal.show({ component: MembersDialog, props: {}, blurBackdrop: true });
