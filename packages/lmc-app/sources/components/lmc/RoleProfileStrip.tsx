import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { Typography } from '@/constants/Typography';
import { applyRoleProfile, type LmcAccount, type RoleProfile } from '@/sync/apiAccounts';
import { getCurrentLanguage } from '@/text';
import { formatRoleApplyResult, getRoleProfileCopy } from '@/utils/lmc/roleProfileCopy';
import { RoleProfileBadge } from './RoleProfileBadge';
import { RoleProfileFromMemberModal } from './RoleProfileFromMemberModal';
import { SmoothCollapsible } from './SmoothCollapsible';
import { SettingsBanner, SettingsButton, SettingsCard, useSettingsTokens } from './settings/settingsPrimitives';

/** The member's role on their detail page: what it is, one press to apply another, or save theirs as a new one. */
export function RoleProfileStrip({
    member,
    profiles,
    disabled = false,
    onApplied,
    onCreated,
}: {
    member: LmcAccount;
    profiles: readonly RoleProfile[];
    disabled?: boolean;
    /** The member's permissions changed on the server. */
    onApplied: () => Promise<void> | void;
    /** A role was added from this member; their permissions did not change. */
    onCreated: () => Promise<void> | void;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const copy = getRoleProfileCopy(getCurrentLanguage());
    const [choosing, setChoosing] = React.useState(false);
    const [saveAs, setSaveAs] = React.useState(false);
    const [applyingId, setApplyingId] = React.useState('');
    const [notice, setNotice] = React.useState('');
    const [error, setError] = React.useState('');
    const working = React.useRef(false);
    const boundId = member.effectivePolicy?.roleProfileId ?? null;
    const bound = profiles.find((item) => item.id === boundId);

    const apply = async (profile: RoleProfile) => {
        if (working.current) return;
        working.current = true;
        setApplyingId(profile.id);
        setError('');
        setNotice('');
        try {
            const result = await applyRoleProfile(profile.id, [member.id]);
            await onApplied();
            setNotice(formatRoleApplyResult(copy, result));
            setChoosing(false);
        } catch (e) {
            setError(e instanceof Error ? e.message : copy.failed);
        } finally {
            working.current = false;
            setApplyingId('');
        }
    };
    const busy = disabled || applyingId !== '';

    return (
        <SettingsCard testID={`member-role-strip-${member.id}`} style={{ padding: 12, gap: 8 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <View style={{ flexDirection: 'row', flexGrow: 1, flexShrink: 1, minWidth: 0, alignItems: 'center', gap: 8 }}>
                    <Ionicons name="id-card-outline" size={16} color={tokens.accentInk} />
                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{copy.stripTitle}</Text>
                    {bound ? (
                        <RoleProfileBadge testID={`member-role-bound-${member.id}`} profile={bound} />
                    ) : (
                        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                            {boundId ? copy.stripUnknown : copy.stripNone}
                        </Text>
                    )}
                </View>
                {profiles.length > 0 ? (
                    <SettingsButton
                        testID={`member-role-switch-${member.id}`}
                        size="sm"
                        icon={choosing ? 'chevron-up' : 'swap-horizontal-outline'}
                        label={copy.stripSwitch}
                        disabled={busy}
                        onPress={() => setChoosing((value) => !value)}
                    />
                ) : null}
                <SettingsButton testID={`member-role-save-as-${member.id}`} size="sm" icon="bookmark-outline" label={copy.stripSaveAs} disabled={busy} onPress={() => { setNotice(''); setSaveAs(true); }} />
            </View>
            <SmoothCollapsible expanded={choosing} unmountWhenCollapsed>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 2 }}>
                    {profiles.map((profile) => (
                        <Pressable
                            key={profile.id}
                            testID={`member-role-apply-${profile.id}`}
                            accessibilityRole="button"
                            accessibilityLabel={`${copy.stripSwitch} ${profile.name}`}
                            accessibilityState={{ selected: profile.id === boundId, disabled: busy }}
                            disabled={busy}
                            onPress={() => void apply(profile)}
                            style={({ pressed }) => ({
                                minHeight: 28,
                                maxWidth: '100%',
                                justifyContent: 'center',
                                paddingHorizontal: 8,
                                borderRadius: tokens.radius.pill,
                                borderWidth: 1,
                                borderColor: profile.id === boundId ? tokens.borderStrong : tokens.border,
                                backgroundColor: tokens.cardElevatedBg,
                                opacity: pressed ? 0.72 : 1,
                            })}
                        >
                            <BusySlot busy={applyingId === profile.id} color={tokens.accentInk}>
                                <RoleProfileBadge profile={profile} />
                            </BusySlot>
                        </Pressable>
                    ))}
                </View>
            </SmoothCollapsible>
            {bound ? <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary }}>{copy.stripBoundHint}</Text> : null}
            {error ? <SettingsBanner testID={`member-role-error-${member.id}`} tone="danger" icon="alert-circle-outline" message={error} /> : null}
            {notice ? <SettingsBanner testID={`member-role-notice-${member.id}`} tone="success" icon="checkmark-circle-outline" message={notice} /> : null}
            {saveAs ? (
                <RoleProfileFromMemberModal
                    member={member}
                    onClose={() => setSaveAs(false)}
                    onCreated={(created) => {
                        setSaveAs(false);
                        setNotice(copy.created(created.name));
                        void onCreated();
                    }}
                />
            ) : null}
        </SettingsCard>
    );
}
