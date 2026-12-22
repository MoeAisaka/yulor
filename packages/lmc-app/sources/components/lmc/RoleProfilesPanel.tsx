import * as React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import {
    deleteRoleProfile,
    syncRoleProfileMembers,
    type LmcAccount,
    type MachineDeviceRole,
    type OnboardingExtensionOption,
    type RoleProfile,
} from '@/sync/apiAccounts';
import type { Machine } from '@/sync/storageTypes';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { formatRoleApplyResult, getRoleProfileCopy, type RoleProfileCopy } from '@/utils/lmc/roleProfileCopy';
import { summarizeOnboardingPolicyBadges } from './MemberPolicyFields';
import { RoleProfileApplyModal } from './RoleProfileApplyModal';
import { RoleProfileBadge } from './RoleProfileBadge';
import { roleDepartmentCopy } from './RoleDepartmentPicker';
import { ROLE_PROFILE_PRESET_IDS, rolePresetCopy, type RoleProfilePresetId } from './roleProfilePresets';
import { dingtalkDepartments } from '@/sync/apiDingtalk';
import { RoleProfileEditorModal } from './RoleProfileEditorModal';
import { RoleProfileFromMemberModal } from './RoleProfileFromMemberModal';
import { FloatingBlurShell } from './settings/MarketplaceDialogShell';
import { SettingsBadge, SettingsBanner, SettingsButton, SettingsCard, useSettingsTokens } from './settings/settingsPrimitives';

export function summarizeRoleProfileBadges(profile: RoleProfile, copy: RoleProfileCopy, zh: boolean): string[] {
    return [
        profile.syncMachines ? copy.hosts(profile.machines.length) : copy.keepsMachines,
        ...(profile.extensions.length > 0 ? [copy.extensions(profile.extensions.length)] : []),
        ...summarizeOnboardingPolicyBadges(profile.policy, zh),
    ];
}

type Open =
    | { kind: 'edit'; profile: RoleProfile | null; preset?: RoleProfilePresetId }
    | { kind: 'apply'; profile: RoleProfile }
    | { kind: 'delete'; profile: RoleProfile }
    | { kind: 'fromMember' }
    | null;

/** The role library: every reusable permission template and what can be done with it. */
export function RoleProfilesPanel({
    profiles,
    availableExtensions,
    members,
    machines,
    machineRoles,
    dingtalkEnabled,
    onReload,
}: {
    profiles: readonly RoleProfile[];
    availableExtensions: readonly OnboardingExtensionOption[];
    members: readonly LmcAccount[];
    machines: readonly Machine[];
    machineRoles: Record<string, MachineDeviceRole>;
    dingtalkEnabled: boolean;
    onReload: () => Promise<void> | void;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const language = getCurrentLanguage();
    const copy = getRoleProfileCopy(language);
    const zh = isChineseLanguage(language);
    const [open, setOpen] = React.useState<Open>(null);
    /** `sync:<id>` or `delete:<id>` while that request runs. */
    const [busy, setBusy] = React.useState('');
    const [notice, setNotice] = React.useState('');
    const [error, setError] = React.useState('');
    const working = React.useRef(false);
    const presetCopy = rolePresetCopy(language);
    const departmentCopy = roleDepartmentCopy(language);
    const [departmentPaths, setDepartmentPaths] = React.useState<Record<string, string>>({});
    const anyBound = dingtalkEnabled && profiles.some((item) => (item.departmentIds?.length ?? 0) > 0);
    React.useEffect(() => {
        if (!anyBound) return;
        let alive = true;
        void dingtalkDepartments()
            .then((res) => { if (alive) setDepartmentPaths(Object.fromEntries(res.departments.map((row) => [row.deptId, row.path || row.name]))); })
            .catch(() => { /* the badges fall back to the department ids */ });
        return () => { alive = false; };
    }, [anyBound]);

    const run = async (key: string, work: () => Promise<string>) => {
        if (working.current) return;
        working.current = true;
        setBusy(key);
        setError('');
        setNotice('');
        try {
            setNotice(await work());
            await onReload();
        } catch (e) {
            setError(e instanceof Error ? e.message : copy.failed);
        } finally {
            working.current = false;
            setBusy('');
        }
    };
    const start = (next: Open) => {
        setError('');
        setNotice('');
        setOpen(next);
    };
    const deleting = open?.kind === 'delete' ? open.profile : null;

    return (
        <View testID="role-profiles-panel" style={{ gap: 12 }}>
            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{copy.intro}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <SettingsButton testID="role-create" size="sm" variant="primary" icon="add" label={copy.create} onPress={() => start({ kind: 'edit', profile: null })} />
                <SettingsButton testID="role-from-member-open" size="sm" icon="copy-outline" label={copy.fromMember} onPress={() => start({ kind: 'fromMember' })} />
            </View>
            <View testID="role-presets" style={{ gap: 6 }}>
                <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{presetCopy.title}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {ROLE_PROFILE_PRESET_IDS.map((id) => (
                        <SettingsButton
                            key={id}
                            testID={`role-preset-${id}`}
                            size="sm"
                            variant="ghost"
                            icon="sparkles-outline"
                            label={presetCopy.presets[id].name}
                            onPress={() => start({ kind: 'edit', profile: null, preset: id })}
                        />
                    ))}
                </View>
            </View>
            {error ? <SettingsBanner testID="role-profiles-error" tone="danger" icon="alert-circle-outline" message={error} /> : null}
            {notice ? <SettingsBanner testID="role-profiles-notice" tone="success" icon="checkmark-circle-outline" message={notice} /> : null}
            {profiles.length === 0 ? (
                <SettingsBanner testID="role-profiles-empty" tone="neutral" icon="id-card-outline" message={copy.empty} />
            ) : profiles.map((profile) => (
                <SettingsCard key={profile.id} testID={`role-card-${profile.id}`} style={{ gap: 8, padding: 14 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <RoleProfileBadge profile={profile} maxWidth={440} />
                        <View style={{ flex: 1 }} />
                        <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                            {copy.memberCount(profile.memberCount)}
                        </Text>
                    </View>
                    {profile.description ? (
                        <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>{profile.description}</Text>
                    ) : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {summarizeRoleProfileBadges(profile, copy, zh).map((badge) => <SettingsBadge key={badge} label={badge} tone="neutral" />)}
                    </View>
                    {(profile.departmentIds?.length ?? 0) > 0 ? (
                        <View testID={`role-departments-${profile.id}`} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {profile.departmentIds!.map((id) => (
                                <SettingsBadge key={id} label={departmentPaths[id] ?? departmentCopy.unknown(id)} tone="accent" icon="git-network-outline" />
                            ))}
                        </View>
                    ) : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <SettingsButton testID={`role-apply-open-${profile.id}`} size="sm" variant="primary" icon="people-outline" label={copy.apply} disabled={busy !== ''} onPress={() => start({ kind: 'apply', profile })} />
                        <SettingsButton
                            testID={`role-sync-${profile.id}`}
                            size="sm"
                            icon="sync-outline"
                            label={copy.sync}
                            loading={busy === `sync:${profile.id}`}
                            disabled={busy !== '' || profile.memberCount === 0}
                            onPress={() => void run(`sync:${profile.id}`, async () => formatRoleApplyResult(copy, await syncRoleProfileMembers(profile.id)))}
                        />
                        <SettingsButton testID={`role-edit-${profile.id}`} size="sm" icon="create-outline" label={copy.edit} disabled={busy !== ''} onPress={() => start({ kind: 'edit', profile })} />
                        <SettingsButton
                            testID={`role-delete-${profile.id}`}
                            size="sm"
                            variant="danger"
                            icon="trash-outline"
                            label={copy.remove}
                            loading={busy === `delete:${profile.id}`}
                            disabled={busy !== ''}
                            onPress={() => start({ kind: 'delete', profile })}
                        />
                    </View>
                </SettingsCard>
            ))}

            {open?.kind === 'edit' ? (
                <RoleProfileEditorModal
                    profile={open.profile}
                    machines={machines}
                    machineRoles={machineRoles}
                    availableExtensions={availableExtensions}
                    dingtalkEnabled={dingtalkEnabled}
                    profiles={profiles}
                    preset={open.preset}
                    onClose={() => setOpen(null)}
                    onSaved={(saved, syncResult) => {
                        const message = open.profile ? copy.saved(saved.name) : copy.created(saved.name);
                        setNotice(syncResult ? `${message} · ${formatRoleApplyResult(copy, syncResult)}` : message);
                        setOpen(null);
                        void onReload();
                    }}
                />
            ) : null}
            {open?.kind === 'apply' ? (
                <RoleProfileApplyModal
                    profile={open.profile}
                    profiles={profiles}
                    members={members}
                    onClose={() => setOpen(null)}
                    // The dialog stays up to show what happened.
                    onApplied={() => void onReload()}
                />
            ) : null}
            {open?.kind === 'fromMember' ? (
                <RoleProfileFromMemberModal
                    members={members}
                    onClose={() => setOpen(null)}
                    onCreated={(created) => {
                        setNotice(copy.created(created.name));
                        setOpen(null);
                        void onReload();
                    }}
                />
            ) : null}
            {/* An overlay, not Modal.confirm: that replaces the settings dialog and unmounts this panel mid-request. */}
            {deleting ? (
                <FloatingBlurShell
                    visible
                    testID="role-delete-confirm"
                    maxWidth={420}
                    title={copy.deleteTitle(deleting.name)}
                    onClose={() => setOpen(null)}
                    footer={(
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                            <SettingsButton testID="role-delete-cancel" variant="ghost" label={copy.cancel} onPress={() => setOpen(null)} />
                            <SettingsButton
                                testID="role-delete-confirm-button"
                                variant="danger"
                                icon="trash-outline"
                                label={copy.deleteConfirm}
                                onPress={() => {
                                    setOpen(null);
                                    void run(`delete:${deleting.id}`, async () => {
                                        await deleteRoleProfile(deleting.id);
                                        return copy.deleted(deleting.name);
                                    });
                                }}
                            />
                        </View>
                    )}
                >
                    {/* The title is one line; a long name has to be readable in full before deleting it. */}
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{deleting.name}</Text>
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>{copy.deleteBody(deleting.memberCount)}</Text>
                </FloatingBlurShell>
            ) : null}
        </View>
    );
}
