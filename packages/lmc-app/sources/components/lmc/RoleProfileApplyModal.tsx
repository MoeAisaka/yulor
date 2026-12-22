import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { applyRoleProfile, type LmcAccount, type RoleProfile, type RoleProfileApplyResult } from '@/sync/apiAccounts';
import { getCurrentLanguage } from '@/text';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import { formatRoleApplyResult, getRoleProfileCopy } from '@/utils/lmc/roleProfileCopy';
import { RoleProfileBadge } from './RoleProfileBadge';
import { FloatingBlurShell } from './settings/MarketplaceDialogShell';
import { SettingsBanner, SettingsButton, useSettingsTokens } from './settings/settingsPrimitives';

/** Members a role can be applied to: administrators keep everything, and waiting accounts are approved instead. */
export function roleProfileCandidates(members: readonly LmcAccount[]): LmcAccount[] {
    return members.filter((m) => m.role !== 'admin' && m.approvalPending !== true);
}

/** Choose members and give them one role. Mounted only while open. */
export function RoleProfileApplyModal({
    profile,
    profiles,
    members,
    onClose,
    onApplied,
}: {
    profile: RoleProfile;
    /** All roles, to show what each member has now. */
    profiles: readonly RoleProfile[];
    members: readonly LmcAccount[];
    onClose: () => void;
    onApplied: (result: RoleProfileApplyResult) => void;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const copy = getRoleProfileCopy(getCurrentLanguage());
    const [search, setSearch] = React.useState('');
    /** 'all', 'unbound' or a department id. */
    const [filter, setFilter] = React.useState('all');
    const [selected, setSelected] = React.useState<readonly string[]>([]);
    const [applying, setApplying] = React.useState(false);
    const [error, setError] = React.useState('');
    const [result, setResult] = React.useState<RoleProfileApplyResult | null>(null);
    const working = React.useRef(false);

    const candidates = React.useMemo(() => roleProfileCandidates(members), [members]);
    const departments = React.useMemo(() => {
        const byId = new Map<string, string>();
        for (const member of candidates) {
            if (member.department) byId.set(member.department.leafDeptId, member.department.leafDeptName);
        }
        return [...byId].sort((a, b) => a[1].localeCompare(b[1]));
    }, [candidates]);
    const boundTo = (member: LmcAccount) => profiles.find((item) => item.id === member.effectivePolicy?.roleProfileId);
    const query = search.trim().toLowerCase();
    const shown = candidates.filter((member) => {
        if (filter === 'unbound' ? Boolean(boundTo(member)) : filter !== 'all' && member.department?.leafDeptId !== filter) return false;
        if (!query) return true;
        return [member.username, member.adminNote, member.displayName, member.id, boundTo(member)?.name]
            .some((value) => typeof value === 'string' && value.toLowerCase().includes(query));
    });

    const apply = async () => {
        if (working.current || selected.length === 0) return;
        working.current = true;
        setApplying(true);
        setError('');
        try {
            const res = await applyRoleProfile(profile.id, [...selected]);
            setResult(res);
            onApplied(res);
        } catch (e) {
            setError(e instanceof Error ? e.message : copy.failed);
        } finally {
            working.current = false;
            setApplying(false);
        }
    };
    const close = () => { if (!working.current) onClose(); };

    const filters: Array<[string, string]> = [['all', copy.filterAll], ['unbound', copy.filterUnbound], ...departments];
    const locked = applying || result !== null;

    return (
        <FloatingBlurShell
            visible
            testID="role-apply"
            title={copy.applyTitle(profile.name)}
            subtitle={copy.applyHint}
            onClose={close}
            footer={(
                <>
                    {error ? <SettingsBanner testID="role-apply-error" tone="danger" icon="alert-circle-outline" message={error} /> : null}
                    {result ? <SettingsBanner testID="role-apply-result" tone="success" icon="checkmark-circle-outline" message={formatRoleApplyResult(copy, result)} /> : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
                        <Text style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{copy.selected(selected.length)}</Text>
                        <SettingsButton testID="role-apply-close" variant="ghost" label={result ? copy.close : copy.cancel} disabled={applying} onPress={close} />
                        {result ? null : (
                            <SettingsButton
                                testID="role-apply-confirm"
                                variant="primary"
                                icon="checkmark-outline"
                                label={copy.applyAction(selected.length)}
                                loading={applying}
                                disabled={applying || selected.length === 0}
                                onPress={() => void apply()}
                            />
                        )}
                    </View>
                </>
            )}
        >
            <TextInput
                testID="role-apply-search"
                accessibilityLabel={copy.search}
                value={search}
                onChangeText={setSearch}
                autoCapitalize="none"
                autoCorrect={false}
                placeholder={copy.search}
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
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {filters.map(([id, label]) => {
                    const active = filter === id;
                    return (
                        <Pressable
                            key={id}
                            testID={`role-apply-filter-${id}`}
                            accessibilityRole="button"
                            accessibilityLabel={label}
                            accessibilityState={{ selected: active }}
                            onPress={() => setFilter(id)}
                            style={{
                                minHeight: 28,
                                justifyContent: 'center',
                                paddingHorizontal: 10,
                                borderRadius: tokens.radius.pill,
                                borderWidth: 1,
                                borderColor: active ? tokens.tones.accent.border : tokens.border,
                                backgroundColor: active ? tokens.tones.accent.bg : 'transparent',
                            }}
                        >
                            <StableTabLabel label={label} active={active} color={active ? tokens.accentInk : theme.colors.textSecondary} style={{ fontSize: 12, lineHeight: 16 }} />
                        </Pressable>
                    );
                })}
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
                <SettingsButton
                    testID="role-apply-select-all"
                    size="sm"
                    label={copy.selectAll}
                    disabled={locked || shown.length === 0}
                    // The server takes at most this many members at once.
                    onPress={() => setSelected((prev) => [...new Set([...prev, ...shown.map((m) => m.id)])].slice(0, 200))}
                />
                <SettingsButton testID="role-apply-clear" size="sm" variant="ghost" label={copy.clearSelection} disabled={locked || selected.length === 0} onPress={() => setSelected([])} />
            </View>
            {shown.length === 0 ? (
                <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{copy.noCandidates}</Text>
            ) : (
                <View style={{ borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border, overflow: 'hidden' }}>
                    {shown.map((member, index) => {
                        const checked = selected.includes(member.id);
                        const name = formatMemberUsernameWithNote(member.username, member.adminNote, member.id);
                        const bound = boundTo(member);
                        return (
                            <Pressable
                                key={member.id}
                                testID={`role-apply-member-${member.id}`}
                                dataSet={{ yulorHover: 'inset' }}
                                accessibilityRole="checkbox"
                                accessibilityLabel={name}
                                accessibilityState={{ checked, disabled: locked }}
                                disabled={locked}
                                onPress={() => setSelected((prev) => (checked ? prev.filter((id) => id !== member.id) : [...prev, member.id]))}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 10,
                                    minHeight: 44,
                                    paddingHorizontal: 12,
                                    paddingVertical: 6,
                                    borderTopWidth: index === 0 ? 0 : 1,
                                    borderTopColor: tokens.divider,
                                    backgroundColor: checked ? tokens.tones.accent.bg : 'transparent',
                                }}
                            >
                                <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={16} color={checked ? tokens.accentInk : theme.colors.textSecondary} />
                                <View style={{ flex: 1, minWidth: 0 }}>
                                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text }}>{name}</Text>
                                    {member.department ? (
                                        <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary }}>{member.department.leafDeptName}</Text>
                                    ) : null}
                                </View>
                                {bound ? <RoleProfileBadge profile={bound} /> : null}
                            </Pressable>
                        );
                    })}
                </View>
            )}
        </FloatingBlurShell>
    );
}
