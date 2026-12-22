import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import {
    createRoleProfile,
    updateRoleProfile,
    type MachineDeviceRole,
    type OnboardingExtensionOption,
    type RoleProfile,
    type RoleProfileApplyResult,
    type RoleProfileTone,
} from '@/sync/apiAccounts';
import { fetchClusterPools } from '@/sync/apiCluster';
import type { Machine } from '@/sync/storageTypes';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { normalizeClusterPools, supportsMultiPoolGrants, type ClusterPoolView } from '@/utils/lmc/clusterPools';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import {
    SHARED_ENGINE_LABELS,
    SHARED_MACHINE_ENGINES,
    resolveAllowedMachineEngines,
    toggleMachineGrantEngine,
} from '@/utils/lmc/machineEngineGrants';
import { getRoleProfileCopy } from '@/utils/lmc/roleProfileCopy';
import { ClusterAccessSection } from './cluster/ClusterAccessSection';
import { MemberBotAccessSection } from './dingtalk/MemberBotAccessSection';
import { MemberPolicyFields, collectAuthorizedPolicyEngines } from './MemberPolicyFields';
import { createRoleProfileDraft, roleProfileInputFromDraft, type RoleProfileDraft } from './roleProfileDraft';
import { FloatingBlurShell } from './settings/MarketplaceDialogShell';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    formatMachineRoleLabel,
    machineRoleTone,
    useSettingsTokens,
} from './settings/settingsPrimitives';
import { dingtalkDepartments, type DingtalkDepartmentRow } from '@/sync/apiDingtalk';
import { RoleDepartmentPicker } from './RoleDepartmentPicker';
import { applyRolePreset, type RoleProfilePresetId } from './roleProfilePresets';

const TONES: readonly RoleProfileTone[] = ['accent', 'success', 'warning', 'danger', 'neutral'];

/** Create or edit one role. Mounted only while open, so each opening starts from the stored profile. */
export function RoleProfileEditorModal({
    profile,
    machines,
    machineRoles,
    availableExtensions,
    dingtalkEnabled,
    profiles = [],
    preset,
    onClose,
    onSaved,
}: {
    /** Null creates a new role. */
    profile: RoleProfile | null;
    machines: readonly Machine[];
    machineRoles: Record<string, MachineDeviceRole>;
    availableExtensions: readonly OnboardingExtensionOption[];
    dingtalkEnabled: boolean;
    /** Every role, to show which departments are already taken. */
    profiles?: readonly RoleProfile[];
    /** Starting values for a new role. */
    preset?: RoleProfilePresetId;
    onClose: () => void;
    onSaved: (profile: RoleProfile, syncResult?: RoleProfileApplyResult) => void;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const language = getCurrentLanguage();
    const copy = getRoleProfileCopy(language);
    const zh = isChineseLanguage(language);
    const [draft, setDraft] = React.useState<RoleProfileDraft>(() => {
        const initial = createRoleProfileDraft(profile);
        return preset && !profile ? applyRolePreset(initial, preset, language) : initial;
    });
    const [saving, setSaving] = React.useState<'save' | 'sync' | null>(null);
    const [error, setError] = React.useState('');
    const [pools, setPools] = React.useState<ClusterPoolView[]>([]);
    const savingRef = React.useRef(false);
    const [departments, setDepartments] = React.useState<DingtalkDepartmentRow[] | null>(null);
    // A role without the field comes from a server that cannot bind departments.
    const departmentsSupported = dingtalkEnabled && profiles.every((item) => item.departmentIds !== undefined);

    React.useEffect(() => {
        if (!departmentsSupported) return;
        let alive = true;
        void dingtalkDepartments()
            .then((res) => { if (alive) setDepartments(res.departments); })
            .catch(() => { /* no synced organization, no department choice */ });
        return () => { alive = false; };
    }, [departmentsSupported]);

    React.useEffect(() => {
        let alive = true;
        void fetchClusterPools()
            .then((res) => { if (alive) setPools(normalizeClusterPools(res.pools)); })
            .catch(() => { /* servers without pools offer no pool choice */ });
        return () => { alive = false; };
    }, []);

    /** One setter per field that also takes an updater, which the shared controls pass. */
    const field = <K extends keyof RoleProfileDraft>(key: K) =>
        (next: RoleProfileDraft[K] | ((prev: RoleProfileDraft[K]) => RoleProfileDraft[K])) =>
            setDraft((current) => ({
                ...current,
                [key]: typeof next === 'function'
                    ? (next as (prev: RoleProfileDraft[K]) => RoleProfileDraft[K])(current[key])
                    : next,
            }));

    const save = async (sync: boolean) => {
        if (savingRef.current) return;
        if (!draft.name.trim()) {
            setError(copy.nameRequired);
            return;
        }
        savingRef.current = true;
        setSaving(sync ? 'sync' : 'save');
        setError('');
        try {
            const input = roleProfileInputFromDraft(draft, { profile, dingtalkEnabled, availableExtensions });
            if (profile) {
                const res = await updateRoleProfile(profile.id, sync ? { ...input, syncAssignedMembers: true } : input);
                onSaved(res.profile, res.syncResult);
            } else {
                const res = await createRoleProfile(input);
                onSaved(res.profile);
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : copy.failed);
        } finally {
            savingRef.current = false;
            setSaving(null);
        }
    };

    const close = () => { if (!savingRef.current) onClose(); };
    const busy = saving !== null;
    const label = { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') };
    const hint = { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary };
    const input = {
        borderWidth: 1,
        borderColor: tokens.borderStrong,
        borderRadius: tokens.radius.control,
        backgroundColor: tokens.inputBg,
        paddingHorizontal: 12,
        paddingVertical: 8,
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text,
        width: '100%' as const,
        minWidth: 0,
    };
    const chip = (selected: boolean) => ({
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 5,
        minHeight: 28,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: tokens.radius.pill,
        borderWidth: 1,
        borderColor: selected ? tokens.tones.accent.border : tokens.border,
        backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
    });
    const unlisted = Object.keys(draft.machineActions).filter((id) => !machines.some((m) => m.id === id));
    const rows: Array<{ id: string; name: string; role?: MachineDeviceRole }> = [
        ...machines.map((m) => ({ id: m.id, name: machineDisplayName(m, m.id.slice(0, 8)), role: machineRoles[m.id] })),
        ...unlisted.map((id) => ({ id, name: copy.unknownMachine(id.slice(0, 8)) })),
    ];
    const toggleMachine = (id: string) => field('machineActions')((prev) => {
        if (!prev[id]) return { ...prev, [id]: ['read', 'execute'] };
        const next = { ...prev };
        delete next[id];
        return next;
    });

    return (
        <FloatingBlurShell
            visible
            testID="role-editor"
            maxWidth={720}
            title={profile ? copy.editTitle : copy.createTitle}
            subtitle={profile ? copy.memberCount(profile.memberCount) : undefined}
            onClose={close}
            footer={(
                <>
                    {error ? <SettingsBanner testID="role-editor-error" tone="danger" icon="alert-circle-outline" message={error} /> : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
                        <SettingsButton testID="role-editor-cancel" variant="ghost" label={copy.cancel} disabled={busy} onPress={close} />
                        {profile && profile.memberCount > 0 ? (
                            <SettingsButton
                                testID="role-editor-save-sync"
                                label={copy.saveAndSync(profile.memberCount)}
                                icon="sync-outline"
                                loading={saving === 'sync'}
                                disabled={busy}
                                onPress={() => void save(true)}
                            />
                        ) : null}
                        <SettingsButton
                            testID="role-editor-save"
                            variant="primary"
                            label={copy.save}
                            icon="checkmark-outline"
                            loading={saving === 'save'}
                            disabled={busy}
                            onPress={() => void save(false)}
                        />
                    </View>
                </>
            )}
        >
            <View style={{ gap: 6 }}>
                <Text style={label}>{copy.name}</Text>
                <TextInput
                    testID="role-editor-name"
                    accessibilityLabel={copy.name}
                    value={draft.name}
                    onChangeText={field('name')}
                    maxLength={48}
                    editable={!busy}
                    placeholder={copy.namePlaceholder}
                    placeholderTextColor={theme.colors.textSecondary}
                    style={input}
                />
            </View>
            <View style={{ gap: 6 }}>
                <Text style={label}>{copy.description}</Text>
                <TextInput
                    testID="role-editor-description"
                    accessibilityLabel={copy.description}
                    value={draft.description}
                    onChangeText={field('description')}
                    maxLength={160}
                    editable={!busy}
                    placeholder={copy.descriptionPlaceholder}
                    placeholderTextColor={theme.colors.textSecondary}
                    style={input}
                />
            </View>
            <View style={{ gap: 6 }}>
                <Text style={label}>{copy.tone}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {TONES.map((tone) => {
                        const selected = draft.tone === tone;
                        return (
                            <Pressable
                                key={tone}
                                testID={`role-editor-tone-${tone}`}
                                accessibilityRole="radio"
                                accessibilityLabel={copy.tones[tone]}
                                accessibilityState={{ checked: selected, disabled: busy }}
                                disabled={busy}
                                onPress={() => field('tone')(tone)}
                                style={{ ...chip(false), borderColor: selected ? tokens.tones[tone].fg : tokens.border, backgroundColor: selected ? tokens.tones[tone].bg : tokens.cardElevatedBg }}
                            >
                                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tokens.tones[tone].fg }} />
                                <StableTabLabel
                                    label={copy.tones[tone]}
                                    active={selected}
                                    color={selected ? theme.colors.text : theme.colors.textSecondary}
                                    style={{ fontSize: 12, lineHeight: 16 }}
                                />
                            </Pressable>
                        );
                    })}
                </View>
            </View>

            {departmentsSupported && departments ? (
                <RoleDepartmentPicker
                    departments={departments}
                    profiles={profiles}
                    profileId={profile?.id ?? null}
                    selected={draft.departmentIds}
                    onChange={field('departmentIds')}
                    disabled={busy}
                    language={language}
                />
            ) : null}

            <ClusterAccessSection
                value={draft.clusterAccess}
                onChange={field('clusterAccess')}
                disabled={busy}
                testIDPrefix="role-cluster"
                pools={pools.length > 0 ? pools : undefined}
                multiPool={supportsMultiPoolGrants(pools)}
            />

            <View style={{ gap: 8 }}>
                <Text style={label}>{copy.machines}</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text }}>{copy.syncMachines}</Text>
                        <Text style={hint}>{copy.syncMachinesHint}</Text>
                    </View>
                    <Switch
                        testID="role-editor-sync-machines"
                        value={draft.syncMachines}
                        disabled={busy}
                        accessibilityLabel={copy.syncMachines}
                        onValueChange={field('syncMachines')}
                    />
                </View>
                {rows.length === 0 ? <Text style={hint}>{copy.noMachines}</Text> : rows.map((machine) => {
                    const actions = draft.machineActions[machine.id];
                    const checked = Boolean(actions);
                    const engines = checked ? resolveAllowedMachineEngines(actions) : [];
                    return (
                        <View
                            key={machine.id}
                            style={{
                                gap: 8,
                                paddingHorizontal: 10,
                                paddingVertical: 8,
                                borderRadius: tokens.radius.control,
                                borderWidth: 1,
                                borderColor: checked ? tokens.tones.accent.border : tokens.border,
                                backgroundColor: checked ? tokens.tones.accent.bg : tokens.cardBg,
                            }}
                        >
                            <Pressable
                                testID={`role-editor-machine-${machine.id}`}
                                accessibilityRole="checkbox"
                                accessibilityLabel={machine.name}
                                accessibilityState={{ checked, disabled: busy }}
                                disabled={busy}
                                onPress={() => toggleMachine(machine.id)}
                                style={{ borderRadius: 6, flexDirection: 'row', alignItems: 'center', gap: 7 }}
                            >
                                <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={16} color={checked ? tokens.accentInk : theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: theme.colors.text }}>{machine.name}</Text>
                                {machine.role ? <SettingsBadge label={formatMachineRoleLabel(machine.role, zh)} tone={machineRoleTone(machine.role)} /> : null}
                            </Pressable>
                            {checked ? (
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingLeft: 23 }}>
                                    <Text style={hint}>{t('lmc.sharing.allowedClisLabel')}:</Text>
                                    {SHARED_MACHINE_ENGINES.map((engine) => {
                                        const selected = engines.includes(engine);
                                        const last = selected && engines.length <= 1;
                                        return (
                                            <Pressable
                                                key={engine}
                                                accessibilityRole="checkbox"
                                                accessibilityState={{ checked: selected, disabled: busy || last }}
                                                disabled={busy || last}
                                                onPress={() => field('machineActions')((prev) => ({ ...prev, [machine.id]: toggleMachineGrantEngine(prev[machine.id], engine) }))}
                                                style={chip(selected)}
                                            >
                                                <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={12} color={selected ? tokens.accentInk : theme.colors.textSecondary} />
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
                            ) : null}
                        </View>
                    );
                })}
            </View>

            {dingtalkEnabled ? (
                <MemberBotAccessSection value={draft.botAccess} onChange={field('botAccess')} disabled={busy} testIDPrefix="role-bot-access" />
            ) : null}

            <MemberPolicyFields
                promptReviewLevel={draft.promptReviewLevel}
                onChangePromptReviewLevel={field('promptReviewLevel')}
                allowFastMode={draft.allowFastMode}
                onChangeAllowFastMode={field('allowFastMode')}
                autoUpgradeModels={draft.autoUpgradeModels}
                onChangeAutoUpgradeModels={field('autoUpgradeModels')}
                allowedEffortLevels={draft.allowedEffortLevels}
                onChangeAllowedEffortLevels={field('allowedEffortLevels')}
                workerMaxEffort={draft.workerMaxEffort}
                onChangeWorkerMaxEffort={field('workerMaxEffort')}
                allowedModelsByEngine={draft.allowedModelsByEngine}
                onChangeAllowedModelsByEngine={field('allowedModelsByEngine')}
                modelEffortLevelsByEngine={draft.modelEffortLevelsByEngine}
                onChangeModelEffortLevelsByEngine={field('modelEffortLevelsByEngine')}
                workerOnlyEngines={draft.workerOnlyEngines}
                onChangeWorkerOnlyEngines={field('workerOnlyEngines')}
                workerOnlyModelsByEngine={draft.workerOnlyModelsByEngine}
                onChangeWorkerOnlyModelsByEngine={field('workerOnlyModelsByEngine')}
                machines={machines}
                // Members keep their own device grants unless the role sets them, so nothing can be called unauthorized then.
                authorizedEngines={draft.syncMachines
                    ? collectAuthorizedPolicyEngines({
                        clusterAccess: draft.clusterAccess,
                        machineActions: draft.machineActions,
                        resolveMachineEngines: resolveAllowedMachineEngines,
                    })
                    : undefined}
                disabled={busy}
                testIDPrefix="role-policy"
            />

            {availableExtensions.length > 0 ? (
                <View style={{ gap: 6 }}>
                    <Text style={label}>{copy.extensionsLabel}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {availableExtensions.map((extension) => {
                            const checked = draft.extensions.includes(extension.id);
                            return (
                                <Pressable
                                    key={extension.id}
                                    testID={`role-editor-extension-${extension.id}`}
                                    accessibilityRole="checkbox"
                                    accessibilityLabel={extension.title}
                                    accessibilityState={{ checked, disabled: busy }}
                                    disabled={busy}
                                    onPress={() => field('extensions')((prev) => checked ? prev.filter((id) => id !== extension.id) : [...prev, extension.id])}
                                    style={chip(checked)}
                                >
                                    <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={14} color={checked ? tokens.accentInk : theme.colors.textSecondary} />
                                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, color: theme.colors.text }}>{extension.title}</Text>
                                </Pressable>
                            );
                        })}
                    </View>
                </View>
            ) : null}
        </FloatingBlurShell>
    );
}
