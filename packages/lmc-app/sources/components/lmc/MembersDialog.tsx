import React from 'react';
import { Platform, View, ScrollView, ActivityIndicator, TextInput } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import * as Clipboard from 'expo-clipboard';
import { Text } from '@/components/StyledText';
import { Modal } from '@/modal';
import { UtilityDialog } from './UtilityDialog';
import { lmcSurfaceBorder } from './elevation';
import { lmcColors } from './lmcColors';
import { SmoothCollapsible } from './SmoothCollapsible';
import { useSettingsNavigation } from './settings/settingsNavigation';
import {
    accountMe,
    accountList,
    accountRequest,
    accountUpdate,
    createInvitation,
    getOnboardingDefaults,
    putMemberNote,
    putOnboardingDefaults,
    type LmcAccount,
    type AccountInvitation,
    type EffortLevelName,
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
import {
    MemberPolicyFields,
    buildMemberGovernancePolicyPatch,
    summarizeOnboardingPolicyBadges,
} from './MemberPolicyFields';
import { hasModelRestrictions } from '@/utils/lmc/memberModelPolicy';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';

type ActionTone = 'primary' | 'secondary' | 'accent' | 'danger';

export function MembersDialog({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const { brandInk } = lmcColors(theme);
    const settingsNav = useSettingsNavigation();
    const locale = getDateLocale();
    const zh = isChineseLanguage(getCurrentLanguage());
    const machines = useAllMachines({ includeOffline: true });
    const [me, setMe] = React.useState<LmcAccount | null>(null);
    const [members, setMembers] = React.useState<LmcAccount[]>([]);
    const [invites, setInvites] = React.useState<AccountInvitation[]>([]);
    const [machinePresetActions, setMachinePresetActions] = React.useState<Record<string, OnboardingMachineAction[]>>({});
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
    const [defaultsSavedNotice, setDefaultsSavedNotice] = React.useState(false);
    const [onboardingSupported, setOnboardingSupported] = React.useState(false);
    const [error, setError] = React.useState('');
    const [busy, setBusy] = React.useState(true);
    const [link, setLink] = React.useState('');
    const [copied, setCopied] = React.useState(false);
    const [expandedPolicyMemberId, setExpandedPolicyMemberId] = React.useState<string | null>(null);
    const [editingNoteMemberId, setEditingNoteMemberId] = React.useState<string | null>(null);
    const [noteDraft, setNoteDraft] = React.useState('');
    const active = React.useRef(true);
    const working = React.useRef(false);

    const applyOnboardingPresetToState = React.useCallback((preset: OnboardingPreset) => {
        const nextActions: Record<string, OnboardingMachineAction[]> = {};
        for (const item of preset.machines) {
            nextActions[item.machineId] = item.actions.length > 0 ? item.actions : ['read', 'execute'];
        }
        setMachinePresetActions(nextActions);
        setSelectedExtensionIds(preset.extensions);
        setPresetPromptReviewLevel(preset.policy?.promptReviewLevel ?? 'strict');
        setPresetAllowFastMode(preset.policy?.modelPolicy?.allowFastMode !== false);
        setPresetAllowedEffortLevels(preset.policy?.modelPolicy?.allowedEffortLevels ?? []);
        setPresetAllowedModelsByEngine({
            claude: preset.policy?.modelPolicy?.allowedModels?.claude ?? [],
            codex: preset.policy?.modelPolicy?.allowedModels?.codex ?? [],
            agy: preset.policy?.modelPolicy?.allowedModels?.agy ?? [],
        });
    }, []);

    const load = async () => {
        const [self, list, invitations, defaults] = await Promise.all([
            accountMe(),
            accountList(),
            accountRequest<{ invitations: AccountInvitation[] }>('/v1/lmc/invitations'),
            getOnboardingDefaults().catch(() => null),
        ]);
        if (active.current) {
            setMe(self.account);
            setMembers(list.accounts);
            setInvites(invitations.invitations);
            if (defaults) {
                setOnboardingSupported(true);
                applyOnboardingPresetToState(defaults.preset);
                setAvailableExtensions(defaults.availableExtensions);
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
            }),
        }),
        [
            machinePresetActions,
            selectedExtensionIds,
            presetPromptReviewLevel,
            presetAllowFastMode,
            presetAllowedEffortLevels,
            presetAllowedModelsByEngine,
        ],
    );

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

    const enabledAdminCount = React.useMemo(
        () => members.filter((m) => m.role === 'admin' && m.enabled).length,
        [members],
    );

    const renderActionButton = (
        label: string,
        action: () => void,
        opts?: { icon?: React.ComponentProps<typeof Ionicons>['name']; tone?: ActionTone; compact?: boolean; disabled?: boolean },
    ) => {
        const tone = opts?.tone ?? 'secondary';
        const compact = opts?.compact ?? false;
        const isDisabled = busy || Boolean(opts?.disabled);
        const bg = (pressed: boolean) => {
            if (tone === 'primary') return pressed ? (theme.dark ? '#2352B0' : '#0052CC') : theme.colors.textLink;
            if (tone === 'accent') return pressed ? (theme.dark ? 'rgba(112,167,255,0.22)' : 'rgba(0,96,240,0.12)') : (theme.dark ? 'rgba(112,167,255,0.14)' : 'rgba(0,96,240,0.07)');
            if (tone === 'danger') return pressed ? (theme.dark ? 'rgba(255,69,58,0.22)' : 'rgba(244,67,54,0.11)') : (theme.dark ? 'rgba(255,69,58,0.12)' : 'rgba(244,67,54,0.05)');
            return pressed ? theme.colors.surfacePressed : theme.colors.surface;
        };
        const borderColor =
            tone === 'primary'
                ? theme.colors.textLink
                : tone === 'accent'
                  ? (theme.dark ? 'rgba(112,167,255,0.42)' : 'rgba(0,96,240,0.25)')
                  : tone === 'danger'
                    ? (theme.dark ? 'rgba(255,69,58,0.34)' : 'rgba(244,67,54,0.24)')
                    : theme.colors.divider;
        const fg =
            tone === 'primary'
                ? '#FFFFFF'
                : tone === 'accent'
                  ? brandInk
                  : tone === 'danger'
                    ? theme.colors.textDestructive
                    : theme.colors.text;

        return (
            <Pressable
                accessibilityRole="button"
                disabled={isDisabled}
                onPress={action}
                style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    minHeight: compact ? 32 : 36,
                    minWidth: compact ? 64 : 74,
                    paddingHorizontal: compact ? 12 : 15,
                    paddingVertical: compact ? 5 : 7,
                    borderRadius: compact ? 9 : 10,
                    borderWidth: 1,
                    borderColor,
                    backgroundColor: bg(pressed),
                    opacity: isDisabled ? 0.45 : 1,
                })}
            >
                {opts?.icon ? <Ionicons name={opts.icon} size={compact ? 14 : 16} color={fg} /> : null}
                <Text numberOfLines={1} style={{ fontSize: compact ? 12.5 : 13.5, lineHeight: compact ? 18 : 20, fontWeight: tone === 'primary' ? '600' : '500', color: fg, ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                    {label}
                </Text>
            </Pressable>
        );
    };

    const renderBadge = (label: string, tone: 'blue' | 'neutral' | 'danger' | 'green') => {
        const palette = {
            blue: {
                bg: theme.dark ? 'rgba(0,96,240,0.22)' : 'rgba(0,96,240,0.09)',
                fg: theme.dark ? '#85BAFF' : '#0055D4',
                border: theme.dark ? 'rgba(82,150,255,0.34)' : 'rgba(0,96,240,0.18)',
            },
            green: {
                bg: theme.dark ? 'rgba(50,215,75,0.18)' : 'rgba(52,199,89,0.11)',
                fg: theme.dark ? '#6EE787' : '#1A7F37',
                border: theme.dark ? 'rgba(50,215,75,0.3)' : 'rgba(52,199,89,0.24)',
            },
            danger: {
                bg: theme.dark ? 'rgba(255,69,58,0.18)' : 'rgba(244,67,54,0.09)',
                fg: theme.colors.textDestructive,
                border: theme.dark ? 'rgba(255,69,58,0.32)' : 'rgba(244,67,54,0.22)',
            },
            neutral: {
                bg: theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(16,24,40,0.05)',
                fg: theme.colors.textSecondary,
                border: theme.colors.divider,
            },
        }[tone];
        return (
            <View
                style={{
                    paddingHorizontal: 8,
                    paddingVertical: 2,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: palette.border,
                    backgroundColor: palette.bg,
                }}
            >
                <Text style={{ fontSize: 11.5, fontWeight: '600', color: palette.fg }}>{label}</Text>
            </View>
        );
    };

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

    const cardBg = theme.dark ? theme.colors.surfaceHigh : '#F8F9FB';

    return (
        <UtilityDialog title={t('lmc.sharing.membersTitle')} onClose={onClose} maxWidth={760} testID="members-dialog">
            <ScrollView contentContainerStyle={{ padding: 20, gap: 18 }}>
                <View
                    style={{
                        padding: 16,
                        borderRadius: 14,
                        backgroundColor: cardBg,
                        gap: 14,
                        ...lmcSurfaceBorder(theme),
                    }}
                >
                    <Text style={{ fontSize: 13.5, lineHeight: 20, color: theme.colors.textSecondary }}>
                        {t('lmc.sharing.membersIntro')}
                    </Text>
                    {onboardingSupported && (
                        <View
                            style={{
                                padding: 12,
                                borderRadius: 12,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.surface,
                                gap: 10,
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Ionicons name="sparkles-outline" size={15} color={brandInk} />
                                <Text style={{ fontSize: 13.5, fontWeight: '600', color: theme.colors.text }}>
                                    {t('lmc.sharing.onboardingTitle')}
                                </Text>
                                {defaultsSavedNotice ? renderBadge(t('lmc.sharing.onboardingDefaultsSaved'), 'green') : null}
                            </View>
                            <Text style={{ fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary }}>
                                {t('lmc.sharing.onboardingHint')}
                            </Text>
                            <View style={{ gap: 6 }}>
                                <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                    {t('lmc.sharing.onboardingMachinesLabel')}
                                </Text>
                                {machines.length === 0 ? (
                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                        {t('lmc.sharing.onboardingNoMachines')}
                                    </Text>
                                ) : (
                                    <View style={{ gap: 8 }}>
                                        {machines.map((machine) => {
                                            const presetActions = machinePresetActions[machine.id];
                                            const checked = Boolean(presetActions);
                                            const allowedEngines = checked ? resolveAllowedMachineEngines(presetActions) : [];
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
                                                            : cardBg,
                                                        gap: 8,
                                                    }}
                                                >
                                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                        <Pressable
                                                            accessibilityRole="checkbox"
                                                            accessibilityState={{ checked }}
                                                            disabled={busy}
                                                            onPress={() => toggleMachinePreset(machine.id)}
                                                            style={{
                                                                flexDirection: 'row',
                                                                alignItems: 'center',
                                                                gap: 7,
                                                                flex: 1,
                                                                minWidth: 0,
                                                            }}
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
                                                                borderRadius: 999,
                                                                borderWidth: 1,
                                                                borderColor: theme.colors.divider,
                                                                backgroundColor: theme.colors.surface,
                                                                opacity: !machine.active || busy ? 0.45 : pressed ? 0.72 : 1,
                                                            })}
                                                        >
                                                            <Ionicons name="options-outline" size={12} color={brandInk} />
                                                            <Text numberOfLines={1} style={{ fontSize: 11, fontWeight: '600', color: theme.colors.textSecondary }}>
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
                                                                            borderRadius: 999,
                                                                            borderWidth: 1,
                                                                            borderColor: selected
                                                                                ? (theme.dark ? 'rgba(112,167,255,0.52)' : theme.colors.textLink)
                                                                                : theme.colors.divider,
                                                                            backgroundColor: selected
                                                                                ? (theme.dark ? 'rgba(0,96,240,0.24)' : 'rgba(0,96,240,0.10)')
                                                                                : theme.colors.surface,
                                                                        }}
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
                            <View style={{ height: 1, backgroundColor: theme.colors.divider }} />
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
                                machines={machines}
                                disabled={busy}
                                testIDPrefix="onboarding-policy"
                            />
                            {availableExtensions.length > 0 && (
                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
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
                                                    style={({ pressed }) => ({
                                                        flexDirection: 'row',
                                                        alignItems: 'center',
                                                        gap: 6,
                                                        paddingHorizontal: 10,
                                                        paddingVertical: 6,
                                                        borderRadius: 9,
                                                        borderWidth: 1,
                                                        borderColor: checked
                                                            ? (theme.dark ? 'rgba(112,167,255,0.45)' : 'rgba(0,96,240,0.35)')
                                                            : theme.colors.divider,
                                                        backgroundColor: checked
                                                            ? (theme.dark ? 'rgba(112,167,255,0.14)' : 'rgba(0,96,240,0.07)')
                                                            : (pressed ? theme.colors.surfacePressed : cardBg),
                                                    })}
                                                >
                                                    <Ionicons
                                                        name={checked ? 'checkbox' : 'square-outline'}
                                                        size={16}
                                                        color={checked ? brandInk : theme.colors.textSecondary}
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
                    )}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                        {renderActionButton(
                            t('lmc.sharing.inviteMember'),
                            () =>
                                void run(async () => {
                                    const invitation = await createInvitation(onboardingSupported ? currentPreset : undefined);
                                    if (invitation.token && active.current) {
                                        setCopied(false);
                                        setLink(getServerUrl().replace(/\/$/, '') + '/#lmc-invite=' + encodeURIComponent(invitation.token));
                                    }
                                    await load();
                                }),
                            { icon: 'person-add-outline', tone: 'primary' },
                        )}
                        {onboardingSupported &&
                            renderActionButton(
                                t('lmc.sharing.onboardingSaveDefaults'),
                                () =>
                                    void run(async () => {
                                        const saved = await putOnboardingDefaults(currentPreset);
                                        if (active.current) {
                                            applyOnboardingPresetToState(saved.preset);
                                            setAvailableExtensions(saved.availableExtensions);
                                            setDefaultsSavedNotice(true);
                                        }
                                    }),
                                { icon: 'bookmark-outline', tone: 'secondary' },
                            )}
                        {renderActionButton(t('lmc.sharing.refresh'), () => void run(load), { icon: 'refresh-outline', tone: 'secondary' })}
                        {busy ? <ActivityIndicator style={{ marginLeft: 4 }} /> : null}
                    </View>
                </View>

                {!!error && (
                    <View
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 10,
                            paddingVertical: 11,
                            paddingHorizontal: 14,
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: theme.dark ? 'rgba(255,69,58,0.34)' : 'rgba(244,67,54,0.24)',
                            backgroundColor: theme.dark ? 'rgba(255,69,58,0.14)' : 'rgba(244,67,54,0.07)',
                        }}
                    >
                        <Ionicons name="alert-circle-outline" size={18} color={theme.colors.textDestructive} />
                        <Text accessibilityRole="alert" style={{ flex: 1, fontSize: 13, lineHeight: 19, color: theme.colors.textDestructive }}>
                            {error}
                        </Text>
                    </View>
                )}

                {!!link && (
                    <View
                        style={{
                            padding: 15,
                            borderRadius: 14,
                            borderWidth: 1,
                            borderColor: theme.dark ? 'rgba(82,150,255,0.36)' : 'rgba(0,96,240,0.2)',
                            backgroundColor: theme.dark ? 'rgba(112,167,255,0.12)' : 'rgba(0,96,240,0.045)',
                            gap: 10,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Ionicons name="link-outline" size={17} color={brandInk} />
                            <Text style={{ flex: 1, fontSize: 13, lineHeight: 19, color: theme.colors.text }}>
                                {t('lmc.sharing.inviteNotice')}
                            </Text>
                        </View>
                        <View
                            style={{
                                paddingVertical: 9,
                                paddingHorizontal: 12,
                                borderRadius: 10,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.surface,
                            }}
                        >
                            <Text selectable style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary }}>
                                {link}
                            </Text>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                            {renderActionButton(
                                copied ? t('lmc.sharing.inviteCopied') : t('lmc.sharing.copyInviteLink'),
                                () => void copyLink(),
                                { icon: copied ? 'checkmark-outline' : 'copy-outline', tone: 'accent', compact: true },
                            )}
                        </View>
                    </View>
                )}

                <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={{ fontSize: 14, fontWeight: '600', color: theme.colors.text }}>
                            {t('lmc.sharing.membersSection')}
                        </Text>
                        {renderBadge(String(members.length), 'neutral')}
                    </View>

                    <View style={{ gap: 10 }}>
                        {members.map((member) => {
                            const rawUsername = member.username ?? member.id;
                            const displayName = formatMemberUsernameWithNote(member.username, member.adminNote, member.id);
                            const initial = [...rawUsername.trim()].slice(0, 1).join('').toUpperCase() || '?';
                            const isSelf = member.id === me?.id;
                            const isEditingNote = editingNoteMemberId === member.id;
                            const isSoleEnabledAdmin = member.role === 'admin' && member.enabled && enabledAdminCount <= 1;
                            const avatarBg = !member.enabled
                                ? (theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(16,24,40,0.06)')
                                : member.role === 'admin'
                                  ? (theme.dark ? 'rgba(0,96,240,0.24)' : 'rgba(0,96,240,0.1)')
                                  : member.role === 'co_admin'
                                    ? (theme.dark ? 'rgba(22,163,74,0.24)' : 'rgba(22,163,74,0.12)')
                                    : (theme.dark ? 'rgba(255,255,255,0.1)' : 'rgba(16,24,40,0.07)');
                            const avatarFg = !member.enabled
                                ? theme.colors.textSecondary
                                : member.role === 'admin'
                                  ? (theme.dark ? '#85BAFF' : '#0055D4')
                                  : member.role === 'co_admin'
                                    ? (theme.dark ? '#86EFAC' : '#15803D')
                                    : theme.colors.text;

                            return (
                                <View
                                    key={member.id}
                                    style={{
                                        padding: 14,
                                        borderRadius: 14,
                                        backgroundColor: cardBg,
                                        gap: 12,
                                        opacity: member.enabled ? 1 : 0.84,
                                        ...lmcSurfaceBorder(theme),
                                    }}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                        <View
                                            style={{
                                                width: 38,
                                                height: 38,
                                                borderRadius: 19,
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                backgroundColor: avatarBg,
                                            }}
                                        >
                                            <Text style={{ fontSize: 15, fontWeight: '700', color: avatarFg }}>{initial}</Text>
                                        </View>
                                        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                                <Text numberOfLines={1} style={{ fontSize: 15, fontWeight: '600', color: theme.colors.text }}>
                                                    {displayName}
                                                </Text>
                                                {isSelf ? renderBadge(t('lmc.sharing.meBadge'), 'neutral') : null}
                                                {renderBadge(
                                                    member.role === 'admin'
                                                        ? t('lmc.sharing.roleAdmin')
                                                        : member.role === 'co_admin'
                                                            ? t('lmc.sharing.roleCoAdmin')
                                                            : t('lmc.sharing.roleMember'),
                                                    member.role === 'admin' ? 'blue' : member.role === 'co_admin' ? 'green' : 'neutral',
                                                )}
                                                {!member.enabled ? renderBadge(t('lmc.sharing.disabledBadge'), 'danger') : null}
                                                {member.effectivePolicy
                                                    ? renderBadge(
                                                          member.effectivePolicy.promptReviewLevel === 'strict'
                                                              ? t('lmc.sharing.promptReviewStrictBadge')
                                                              : t('lmc.sharing.promptReviewNoneBadge'),
                                                          member.effectivePolicy.promptReviewLevel === 'strict' ? 'green' : 'neutral',
                                                      )
                                                    : null}
                                                {hasModelRestrictions(member.effectivePolicy)
                                                    ? renderBadge(t('lmc.sharing.modelRestrictedBadge'), 'blue')
                                                    : null}
                                            </View>
                                        </View>
                                    </View>

                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                                        {renderActionButton(
                                            zh ? '备注' : 'Note',
                                            () => {
                                                if (isEditingNote) {
                                                    setEditingNoteMemberId(null);
                                                    setNoteDraft('');
                                                } else {
                                                    setEditingNoteMemberId(member.id);
                                                    setNoteDraft(member.adminNote ?? '');
                                                }
                                            },
                                            {
                                                icon: 'create-outline',
                                                tone: isEditingNote ? 'accent' : 'secondary',
                                                compact: true,
                                            },
                                        )}
                                        {renderActionButton(
                                            expandedPolicyMemberId === member.id
                                                ? t('lmc.sharing.collapseMemberPolicy')
                                                : t('lmc.sharing.configureMemberPolicy'),
                                            () =>
                                                setExpandedPolicyMemberId((cur) =>
                                                    cur === member.id ? null : member.id,
                                                ),
                                            {
                                                icon: 'options-outline',
                                                tone: expandedPolicyMemberId === member.id ? 'accent' : 'secondary',
                                                compact: true,
                                            },
                                        )}
                                        {renderActionButton(
                                            t('lmc.sharing.sharedResources'),
                                            () =>
                                                settingsNav
                                                    ? settingsNav.openResourceSharingList(member.id, displayName)
                                                    : openResourceSharingList(member.id),
                                            { icon: 'share-social-outline', tone: 'secondary', compact: true },
                                        )}
                                        <View
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                borderRadius: 10,
                                                borderWidth: 1,
                                                borderColor: theme.dark ? 'rgba(255,255,255,0.12)' : 'rgba(16,24,40,0.1)',
                                                backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : 'rgba(16,24,40,0.03)',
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
                                                            height: 28,
                                                            borderRadius: 8,
                                                            alignItems: 'center',
                                                            justifyContent: 'center',
                                                            backgroundColor: activeRole
                                                                ? (nextRole === 'admin'
                                                                    ? (theme.dark ? 'rgba(0,96,240,0.28)' : 'rgba(0,96,240,0.14)')
                                                                    : nextRole === 'co_admin'
                                                                        ? (theme.dark ? 'rgba(22,163,74,0.28)' : 'rgba(22,163,74,0.14)')
                                                                        : (theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(16,24,40,0.1)'))
                                                                : 'transparent',
                                                            opacity: !activeRole && roleDisabled ? 0.45 : pressed ? 0.72 : 1,
                                                        })}
                                                    >
                                                        <Text
                                                            style={{
                                                                fontSize: 12,
                                                                fontWeight: activeRole ? '600' : '500',
                                                                color: activeRole
                                                                    ? (nextRole === 'admin'
                                                                        ? (theme.dark ? '#85BAFF' : '#0055D4')
                                                                        : nextRole === 'co_admin'
                                                                            ? (theme.dark ? '#86EFAC' : '#15803D')
                                                                            : theme.colors.text)
                                                                    : theme.colors.textSecondary,
                                                            }}
                                                        >
                                                            {label}
                                                        </Text>
                                                    </Pressable>
                                                );
                                            })}
                                        </View>
                                        {renderActionButton(
                                            member.enabled ? t('lmc.sharing.disable') : t('lmc.sharing.enable'),
                                            () => void update(member, { role: member.role, enabled: !member.enabled }),
                                            {
                                                icon: member.enabled ? 'pause-circle-outline' : 'play-circle-outline',
                                                tone: member.enabled ? 'danger' : 'accent',
                                                compact: true,
                                                disabled: isSoleEnabledAdmin,
                                            },
                                        )}
                                    </View>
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
                                                borderColor: theme.dark ? 'rgba(112,167,255,0.34)' : 'rgba(0,96,240,0.22)',
                                                backgroundColor: theme.colors.surface,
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
                                                    borderColor: theme.colors.divider,
                                                    backgroundColor: cardBg,
                                                    color: theme.colors.text,
                                                    fontSize: 13,
                                                }}
                                            />
                                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                                {renderActionButton(
                                                    zh ? '保存' : 'Save',
                                                    () => void saveMemberNote(member, noteDraft),
                                                    { tone: 'primary', compact: true },
                                                )}
                                                {!!member.adminNote &&
                                                    renderActionButton(
                                                        zh ? '清除' : 'Clear',
                                                        () => void saveMemberNote(member, null),
                                                        { tone: 'danger', compact: true },
                                                    )}
                                                {renderActionButton(
                                                    zh ? '取消' : 'Cancel',
                                                    () => {
                                                        setEditingNoteMemberId(null);
                                                        setNoteDraft('');
                                                    },
                                                    { tone: 'secondary', compact: true },
                                                )}
                                            </View>
                                        </View>
                                    )}
                                    <SmoothCollapsible expanded={expandedPolicyMemberId === member.id} unmountWhenCollapsed>
                                        <MemberGovernanceEditor
                                            member={member}
                                            isSelf={isSelf}
                                            machines={machines}
                                            onSaved={() => run(load)}
                                            onClose={() => setExpandedPolicyMemberId(null)}
                                        />
                                    </SmoothCollapsible>
                                </View>
                            );
                        })}
                    </View>
                </View>

                <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text style={{ fontSize: 14, fontWeight: '600', color: theme.colors.text }}>
                            {t('lmc.sharing.inviteHistory')}
                        </Text>
                        {invites.length > 0 ? renderBadge(String(invites.length), 'neutral') : null}
                    </View>

                    {invites.length === 0 ? (
                        <View
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 10,
                                paddingVertical: 16,
                                paddingHorizontal: 14,
                                borderRadius: 13,
                                backgroundColor: cardBg,
                                ...lmcSurfaceBorder(theme),
                            }}
                        >
                            <Ionicons name="mail-open-outline" size={18} color={theme.colors.textSecondary} />
                            <Text style={{ flex: 1, fontSize: 13, lineHeight: 19, color: theme.colors.textSecondary }}>
                                {t('lmc.sharing.inviteHistoryEmpty')}
                            </Text>
                        </View>
                    ) : (
                        <View
                            style={{
                                borderRadius: 14,
                                overflow: 'hidden',
                                backgroundColor: cardBg,
                                ...lmcSurfaceBorder(theme),
                            }}
                        >
                            {invites.map((invite, idx) => {
                                const valid = !invite.consumedAt && !invite.revokedAt && new Date(invite.expiresAt).getTime() > Date.now();
                                const statusLabel = invite.consumedAt
                                    ? t('lmc.sharing.inviteUsed')
                                    : invite.revokedAt
                                      ? t('lmc.sharing.inviteRevoked')
                                      : valid
                                        ? t('lmc.sharing.invitePending')
                                        : t('lmc.sharing.inviteExpired');
                                const statusTone = valid ? 'green' : invite.consumedAt ? 'blue' : 'neutral';

                                return (
                                    <View
                                        key={invite.id}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            flexWrap: 'wrap',
                                            gap: 10,
                                            paddingVertical: 12,
                                            paddingHorizontal: 14,
                                            borderTopWidth: idx === 0 ? 0 : 1,
                                            borderTopColor: theme.colors.divider,
                                        }}
                                    >
                                        {renderBadge(statusLabel, statusTone)}
                                        {invite.preset && invite.preset.machines.length > 0
                                            ? renderBadge(t('lmc.sharing.onboardingInviteSummaryMachines', { count: invite.preset.machines.length }), 'neutral')
                                            : null}
                                        {invite.preset && invite.preset.extensions.length > 0
                                            ? renderBadge(t('lmc.sharing.onboardingInviteSummaryExtensions', { count: invite.preset.extensions.length }), 'neutral')
                                            : null}
                                        {summarizeOnboardingPolicyBadges(invite.preset?.policy, zh).map((badge) => (
                                            <React.Fragment key={badge}>{renderBadge(badge, 'neutral')}</React.Fragment>
                                        ))}
                                        <Text style={{ flex: 1, minWidth: 0, fontSize: 13, color: theme.colors.textSecondary }}>
                                            {new Date(invite.expiresAt).toLocaleString(locale)}
                                        </Text>
                                        {valid
                                            ? renderActionButton(
                                                  t('lmc.sharing.revoke'),
                                                  () =>
                                                      void run(async () => {
                                                          await accountRequest('/v1/lmc/invitations/' + invite.id, { method: 'DELETE' });
                                                          setLink('');
                                                          await load();
                                                      }),
                                                  { icon: 'close-circle-outline', tone: 'danger', compact: true },
                                              )
                                            : null}
                                    </View>
                                );
                            })}
                        </View>
                    )}
                </View>
            </ScrollView>
        </UtilityDialog>
    );
}

export const openMembers = () => Modal.show({ component: MembersDialog, props: {}, blurBackdrop: true });
