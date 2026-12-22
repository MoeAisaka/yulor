import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { createRoleProfileFromMember, type LmcAccount, type RoleProfile } from '@/sync/apiAccounts';
import { getCurrentLanguage } from '@/text';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import { getRoleProfileCopy } from '@/utils/lmc/roleProfileCopy';
import { roleProfileCandidates } from './RoleProfileApplyModal';
import { FloatingBlurShell } from './settings/MarketplaceDialogShell';
import { SettingsBanner, SettingsButton, useSettingsTokens } from './settings/settingsPrimitives';

/** Turn one member's saved permissions into a new role. Mounted only while open. */
export function RoleProfileFromMemberModal({
    members,
    member,
    onClose,
    onCreated,
}: {
    /** Pick from these when no member is fixed. */
    members?: readonly LmcAccount[];
    member?: LmcAccount;
    onClose: () => void;
    onCreated: (profile: RoleProfile) => void;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const copy = getRoleProfileCopy(getCurrentLanguage());
    const [sourceId, setSourceId] = React.useState(member?.id ?? '');
    const [name, setName] = React.useState('');
    const [bind, setBind] = React.useState(true);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');
    const working = React.useRef(false);
    const choices = member ? [] : roleProfileCandidates(members ?? []);

    const create = async () => {
        if (working.current || !sourceId) return;
        if (!name.trim()) {
            setError(copy.nameRequired);
            return;
        }
        working.current = true;
        setSaving(true);
        setError('');
        try {
            const res = await createRoleProfileFromMember(sourceId, { name: name.trim(), bindSourceMember: bind });
            onCreated(res.profile);
        } catch (e) {
            setError(e instanceof Error ? e.message : copy.failed);
        } finally {
            working.current = false;
            setSaving(false);
        }
    };
    const close = () => { if (!working.current) onClose(); };

    return (
        <FloatingBlurShell
            visible
            testID="role-from-member"
            title={member ? copy.stripSaveAs : copy.fromMemberTitle}
            subtitle={copy.fromMemberHint}
            onClose={close}
            footer={(
                <>
                    {error ? <SettingsBanner testID="role-from-member-error" tone="danger" icon="alert-circle-outline" message={error} /> : null}
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                        <SettingsButton testID="role-from-member-cancel" variant="ghost" label={copy.cancel} disabled={saving} onPress={close} />
                        <SettingsButton
                            testID="role-from-member-save"
                            variant="primary"
                            icon="checkmark-outline"
                            label={copy.save}
                            loading={saving}
                            disabled={saving || !sourceId}
                            onPress={() => void create()}
                        />
                    </View>
                </>
            )}
        >
            <TextInput
                testID="role-from-member-name"
                accessibilityLabel={copy.name}
                value={name}
                onChangeText={setName}
                maxLength={48}
                editable={!saving}
                placeholder={copy.namePlaceholder}
                placeholderTextColor={theme.colors.textSecondary}
                style={{
                    borderWidth: 1,
                    borderColor: tokens.borderStrong,
                    borderRadius: tokens.radius.control,
                    backgroundColor: tokens.inputBg,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    fontSize: 13,
                    lineHeight: 18,
                    color: theme.colors.text,
                    width: '100%',
                    minWidth: 0,
                }}
            />
            {member ? null : (
                <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{copy.pickSource}</Text>
                    {choices.length === 0 ? (
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{copy.noCandidates}</Text>
                    ) : (
                        <View style={{ borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border, overflow: 'hidden' }}>
                            {choices.map((choice, index) => {
                                const checked = choice.id === sourceId;
                                const label = formatMemberUsernameWithNote(choice.username, choice.adminNote, choice.id);
                                return (
                                    <Pressable
                                        key={choice.id}
                                        testID={`role-from-member-source-${choice.id}`}
                                        dataSet={{ yulorHover: 'inset' }}
                                        accessibilityRole="radio"
                                        accessibilityLabel={label}
                                        accessibilityState={{ checked, disabled: saving }}
                                        disabled={saving}
                                        onPress={() => setSourceId(choice.id)}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 10,
                                            minHeight: 40,
                                            paddingHorizontal: 12,
                                            borderTopWidth: index === 0 ? 0 : 1,
                                            borderTopColor: tokens.divider,
                                            backgroundColor: checked ? tokens.tones.accent.bg : 'transparent',
                                        }}
                                    >
                                        <Ionicons name={checked ? 'radio-button-on' : 'radio-button-off'} size={16} color={checked ? tokens.accentInk : theme.colors.textSecondary} />
                                        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: theme.colors.text }}>{label}</Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                    )}
                </View>
            )}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: theme.colors.text }}>
                    {member ? `${copy.bindSource} · ${formatMemberUsernameWithNote(member.username, member.adminNote, member.id)}` : copy.bindSource}
                </Text>
                <Switch testID="role-from-member-bind" value={bind} disabled={saving} accessibilityLabel={copy.bindSource} onValueChange={setBind} />
            </View>
        </FloatingBlurShell>
    );
}
