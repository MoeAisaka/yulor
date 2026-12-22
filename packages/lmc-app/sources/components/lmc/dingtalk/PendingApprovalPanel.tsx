import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { SettingsBadge, SettingsButton, useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import { Switch } from '@/components/Switch';
import type { ApproveMemberRequest, LmcAccount, OnboardingMachineGrantPreset, OnboardingPreset, RoleProfile } from '@/sync/apiAccounts';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { getRoleProfileCopy } from '@/utils/lmc/roleProfileCopy';
import type { OnboardingMachineAction } from '@/utils/lmc/machineEngineGrants';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import type { Machine } from '@/sync/storageTypes';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { buildApprovalClusterPolicy, normalizeClusterAccess, sameClusterAccess } from '@/utils/lmc/clusterAccess';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import { getMemberApprovalCopy } from '@/utils/lmc/memberApprovalCopy';
import { summarizeOnboardingPolicyBadges } from '@/components/lmc/MemberPolicyFields';
import { ClusterAccessSection } from '../cluster/ClusterAccessSection';

const DEFAULT_ACTIONS: OnboardingMachineAction[] = ['read', 'execute'];

export function presetIsEmpty(preset: OnboardingPreset | null): boolean {
    if (!preset) return true;
    return preset.machines.length === 0 && preset.extensions.length === 0 && !preset.policy;
}

export function buildPresetMachineSelection(preset: OnboardingPreset | null): Record<string, OnboardingMachineAction[]> {
    const out: Record<string, OnboardingMachineAction[]> = {};
    for (const grant of preset?.machines ?? []) {
        out[grant.machineId] = grant.actions.length ? [...grant.actions] : [...DEFAULT_ACTIONS];
    }
    return out;
}

function sameMachineSelection(
    selected: Record<string, OnboardingMachineAction[]>,
    preset: OnboardingPreset | null,
    visibleIds: ReadonlySet<string>,
): boolean {
    const currentEntries = Object.entries(selected).filter(([id]) => visibleIds.has(id));
    const presetEntries = (preset?.machines ?? []).filter((g) => visibleIds.has(g.machineId));
    if (currentEntries.length !== presetEntries.length) return false;
    const presetMap = new Map(
        presetEntries.map((g) => [g.machineId, [...(g.actions.length ? g.actions : DEFAULT_ACTIONS)].sort().join(',')]),
    );
    for (const [id, actions] of currentEntries) {
        const expected = presetMap.get(id);
        if (expected === undefined) return false;
        if ([...actions].sort().join(',') !== expected) return false;
    }
    return true;
}

export function summarizeDefaultPresetBadges(preset: OnboardingPreset | null, language = getCurrentLanguage()): string[] {
    if (!preset || presetIsEmpty(preset)) return [];
    const copy = getMemberApprovalCopy(language);
    const zh = isChineseLanguage(language);
    const badges: string[] = [];
    if (preset.machines.length > 0) badges.push(copy.hostsCount(preset.machines.length));
    if (preset.extensions.length > 0) badges.push(copy.extensionsCount(preset.extensions.length));
    badges.push(...summarizeOnboardingPolicyBadges(preset.policy, zh));
    return badges;
}

/**
 * Inline "assign permissions and activate" panel for a member awaiting approval.
 * Supports one-click sync back to the team's saved default onboarding preset,
 * clean progressive disclosure of optional note editing, and direct approve/reject.
 */
export function PendingApprovalPanel({
    member,
    machines,
    defaultPreset,
    roleProfiles,
    busy,
    onApprove,
    onReject,
    onCancel,
}: {
    member: LmcAccount;
    machines: Machine[];
    defaultPreset: OnboardingPreset | null;
    /** Absent on servers without Role Profiles. */
    roleProfiles?: readonly RoleProfile[];
    busy: boolean;
    onApprove: (request: ApproveMemberRequest) => void;
    onReject: () => void;
    onCancel: () => void;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const lang = getCurrentLanguage();
    const copy = getMemberApprovalCopy(lang);
    const hasPreset = !presetIsEmpty(defaultPreset);
    const [useDefault, setUseDefault] = React.useState(hasPreset);
    const [roleProfileId, setRoleProfileId] = React.useState('');
    // A role decides permissions, devices and extensions by itself, so the manual controls give way to it.
    const role = roleProfiles?.find((item) => item.id === roleProfileId);
    const roleCopy = getRoleProfileCopy(lang);
    const [note, setNote] = React.useState(member.adminNote ?? '');
    const shareable = machines;
    const [selected, setSelected] = React.useState<Record<string, OnboardingMachineAction[]>>(
        () => buildPresetMachineSelection(defaultPreset),
    );
    const [clusterAccess, setClusterAccess] = React.useState(
        () => normalizeClusterAccess(defaultPreset?.policy?.clusterAccess),
    );

    const visibleIds = React.useMemo(() => new Set(shareable.map((m) => m.id)), [shareable]);
    const presetCluster = React.useMemo(
        () => normalizeClusterAccess(defaultPreset?.policy?.clusterAccess),
        [defaultPreset],
    );
    const matchesPreset = hasPreset
        && useDefault
        && sameClusterAccess(clusterAccess, presetCluster)
        && sameMachineSelection(selected, defaultPreset, visibleIds);
    const presetBadges = React.useMemo(
        () => summarizeDefaultPresetBadges(defaultPreset, lang),
        [defaultPreset, lang],
    );

    const syncToDefaults = () => {
        if (!hasPreset) return;
        setUseDefault(true);
        setSelected(buildPresetMachineSelection(defaultPreset));
        setClusterAccess(normalizeClusterAccess(defaultPreset?.policy?.clusterAccess));
    };

    const handleToggleDefault = (value: boolean) => {
        if (value) {
            syncToDefaults();
        } else {
            setUseDefault(false);
        }
    };

    const toggle = (machineId: string) => {
        setSelected((prev) => {
            const next = { ...prev };
            if (next[machineId]) delete next[machineId];
            else next[machineId] = [...DEFAULT_ACTIONS];
            return next;
        });
    };

    const submit = () => {
        const trimmed = note.trim();
        const adminNote = trimmed ? trimmed.slice(0, 64) : null;
        if (role) {
            onApprove({ roleProfileId: role.id, adminNote });
            return;
        }
        // When matching the saved default preset unchanged, let the server apply
        // the complete preset verbatim without overriding grants or policy.
        if (matchesPreset) {
            onApprove({
                useDefaultPreset: true,
                adminNote,
            });
            return;
        }
        const grants: OnboardingMachineGrantPreset[] = Object.entries(selected)
            .filter(([machineId]) => visibleIds.has(machineId))
            .map(([machineId, actions]) => ({ machineId, actions }));
        const policy = buildApprovalClusterPolicy({
            useDefaultPreset: useDefault && hasPreset,
            presetPolicy: defaultPreset?.policy,
            access: clusterAccess,
        });
        onApprove({
            ...(useDefault && hasPreset ? { useDefaultPreset: true } : {}),
            ...(policy ? { policy } : {}),
            grants,
            adminNote,
        });
    };

    const name = member.username ?? member.id;
    const amber = tokens.tones.warning;

    return (
        <View
            testID={`member-approval-panel-${member.id}`}
            style={{
                gap: 12,
                padding: 12,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: amber.border,
                backgroundColor: tokens.cardElevatedBg,
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="key-outline" size={16} color={amber.fg} />
                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {t('dingtalk.approval.panelTitle', { name })}
                </Text>
                {hasPreset && !matchesPreset && !role ? (
                    <SettingsButton
                        testID={`member-approval-sync-defaults-${member.id}`}
                        size="sm"
                        variant="secondary"
                        icon="sync-outline"
                        disabled={busy}
                        label={copy.syncDefaultsChip}
                        onPress={syncToDefaults}
                    />
                ) : null}
            </View>

            {roleProfiles && roleProfiles.length > 0 ? (
                <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {roleCopy.approvalTitle}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {[{ id: '', name: roleCopy.approvalNone }, ...roleProfiles].map((option) => {
                            const checked = (role?.id ?? '') === option.id;
                            return (
                                <Pressable
                                    key={option.id}
                                    testID={`member-approval-role-${option.id || 'none'}`}
                                    accessibilityRole="radio"
                                    accessibilityLabel={option.name}
                                    accessibilityState={{ checked, disabled: busy }}
                                    disabled={busy}
                                    onPress={() => setRoleProfileId(option.id)}
                                    style={{
                                        justifyContent: 'center',
                                        maxWidth: '100%',
                                        minHeight: 32,
                                        paddingHorizontal: 10,
                                        borderRadius: tokens.radius.control,
                                        borderWidth: 1,
                                        borderColor: checked ? tokens.tones.accent.border : tokens.border,
                                        backgroundColor: checked ? tokens.tones.accent.bg : tokens.cardBg,
                                    }}
                                >
                                    <StableTabLabel label={option.name} active={checked} color={checked ? tokens.accentInk : theme.colors.text} style={{ fontSize: 12, lineHeight: 16 }} />
                                </Pressable>
                            );
                        })}
                    </View>
                    {role ? (
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{roleCopy.approvalHint(role.name)}</Text>
                    ) : null}
                </View>
            ) : null}

            {role ? null : (
                <>
                <View
                    style={{
                        gap: 8,
                        padding: 10,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: matchesPreset ? tokens.tones.accent.border : tokens.border,
                        backgroundColor: matchesPreset ? tokens.tones.accent.bg : tokens.cardBg,
                    }}
                >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {t('dingtalk.approval.useDefaultPreset')}
                            </Text>
                            <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                {!hasPreset
                                    ? t('dingtalk.approval.noDefaultPreset')
                                    : matchesPreset
                                        ? copy.syncedWithDefaults
                                        : useDefault
                                            ? copy.customizedFromDefaults
                                            : t('dingtalk.approval.useDefaultPresetHint')}
                            </Text>
                        </View>
                        <Switch
                            testID={`member-approval-default-${member.id}`}
                            value={useDefault && hasPreset}
                            disabled={busy || !hasPreset}
                            accessibilityLabel={t('dingtalk.approval.useDefaultPreset')}
                            onValueChange={handleToggleDefault}
                        />
                    </View>
                    {hasPreset && presetBadges.length > 0 ? (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {presetBadges.map((badge) => (
                                <SettingsBadge key={badge} label={badge} tone={matchesPreset ? 'accent' : 'neutral'} />
                            ))}
                        </View>
                    ) : null}
                </View>

                <ClusterAccessSection
                    value={clusterAccess}
                    onChange={setClusterAccess}
                    disabled={busy}
                    testIDPrefix={`member-approval-cluster-${member.id}`}
                />

                <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {clusterAccess.enabled ? getV290Copy(lang).access.pinnedHeading : t('dingtalk.approval.machines')}
                    </Text>
                    {shareable.length === 0 ? (
                        <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>{t('dingtalk.approval.noMachines')}</Text>
                    ) : (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            {shareable.map((machine) => {
                                const checked = Boolean(selected[machine.id]);
                                const label = machineDisplayName(machine, machine.id.slice(0, 8));
                                return (
                                    <Pressable
                                        key={machine.id}
                                        testID={`member-approval-machine-${machine.id}`}
                                        accessibilityRole="checkbox"
                                        accessibilityLabel={label}
                                        accessibilityState={{ checked, disabled: busy }}
                                        disabled={busy}
                                        hitSlop={4}
                                        onPress={() => toggle(machine.id)}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 6,
                                            maxWidth: '100%',
                                            minHeight: 32,
                                            paddingHorizontal: 10,
                                            paddingVertical: 6,
                                            borderRadius: tokens.radius.control,
                                            borderWidth: 1,
                                            borderColor: checked ? tokens.tones.accent.border : tokens.border,
                                            backgroundColor: checked ? tokens.tones.accent.bg : tokens.cardBg,
                                        }}
                                    >
                                        <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={15} color={checked ? tokens.accentInk : theme.colors.textSecondary} />
                                        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12.5, color: theme.colors.text, ...Typography.default(checked ? 'semiBold' : 'regular') }}>
                                            {label}
                                        </Text>
                                        {!machine.active ? <Ionicons name="cloud-offline-outline" size={12} color={theme.colors.textSecondary} /> : null}
                                    </Pressable>
                                );
                            })}
                        </View>
                    )}
                </View>
                </>
            )}

            <View style={{ gap: 6 }}>
                <Text style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                    {t('dingtalk.approval.note')}
                </Text>
                <TextInput
                    testID={`member-approval-note-${member.id}`}
                    accessibilityLabel={t('dingtalk.approval.note')}
                    value={note}
                    onChangeText={setNote}
                    maxLength={64}
                    editable={!busy}
                    placeholder={t('dingtalk.approval.notePlaceholder')}
                    placeholderTextColor={theme.colors.textSecondary}
                    style={{
                        borderWidth: 1,
                        borderColor: tokens.borderStrong,
                        borderRadius: tokens.radius.control,
                        backgroundColor: tokens.inputBg,
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        fontSize: 13.5,
                        color: theme.colors.text,
                        width: '100%',
                        minWidth: 0,
                    }}
                />
            </View>

            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <SettingsButton
                    testID={`member-approval-confirm-${member.id}`}
                    size="sm"
                    variant="primary"
                    icon="checkmark-circle-outline"
                    label={t('dingtalk.approval.confirm')}
                    loading={busy}
                    disabled={busy}
                    onPress={submit}
                />
                <SettingsButton
                    size="sm"
                    variant="secondary"
                    label={t('common.cancel')}
                    disabled={busy}
                    onPress={onCancel}
                />
                <View style={{ flex: 1 }} />
                <SettingsButton
                    testID={`member-approval-reject-${member.id}`}
                    size="sm"
                    variant="danger"
                    icon="close-circle-outline"
                    label={t('dingtalk.approval.reject')}
                    disabled={busy}
                    onPress={onReject}
                />
            </View>
        </View>
    );
}
