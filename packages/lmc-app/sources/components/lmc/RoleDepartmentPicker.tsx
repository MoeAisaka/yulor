import * as React from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { RoleProfile } from '@/sync/apiAccounts';
import type { DingtalkDepartmentRow } from '@/sync/apiDingtalk';
import { isChineseLanguage } from '@/text';
import { useSettingsTokens } from './settings/settingsPrimitives';

export function roleDepartmentCopy(language: string) {
    return isChineseLanguage(language)
        ? {
            label: '适用部门（钉钉）',
            hint: '部门自己的绑定优先于上级部门；没有单独绑定的子部门沿用最近的上级。',
            search: '搜索部门',
            empty: '还没有同步到部门，请先在钉钉设置中检查组织同步。',
            noMatch: '没有匹配的部门',
            claimed: (name: string) => `已绑定「${name}」`,
            unknown: (id: string) => `部门 ${id}`,
        }
        : {
            label: 'Departments (DingTalk)',
            hint: 'A department\'s own binding beats its parent\'s; sub-departments without one follow the nearest parent.',
            search: 'Search departments',
            empty: 'No departments have been synced yet; check organization sync in the DingTalk settings.',
            noMatch: 'No matching department',
            claimed: (name: string) => `Bound to "${name}"`,
            unknown: (id: string) => `Department ${id}`,
        };
}

/** Which departments a role applies to. A department belongs to at most one role. */
export function RoleDepartmentPicker({ departments, profiles, profileId, selected, onChange, disabled, language }: {
    departments: readonly DingtalkDepartmentRow[];
    profiles: readonly RoleProfile[];
    /** The role being edited, whose own departments are not "taken". */
    profileId: string | null;
    selected: readonly string[];
    onChange: (next: string[]) => void;
    disabled: boolean;
    language: string;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const copy = roleDepartmentCopy(language);
    const [query, setQuery] = React.useState('');
    const claimed = new Map<string, string>();
    for (const profile of profiles) {
        if (profile.id === profileId) continue;
        for (const id of profile.departmentIds ?? []) claimed.set(id, profile.name);
    }
    // A bound department the sync no longer returns must still be removable.
    const known = new Set(departments.map((row) => row.deptId));
    const rows = [
        ...departments.map((row) => ({ id: row.deptId, path: row.path || row.name })),
        ...selected.filter((id) => !known.has(id)).map((id) => ({ id, path: copy.unknown(id) })),
    ].sort((a, b) => a.path.localeCompare(b.path));
    const q = query.trim().toLowerCase();
    const visible = q ? rows.filter((row) => row.path.toLowerCase().includes(q)) : rows;
    const hint = { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary };

    return (
        <View testID="role-editor-departments" style={{ gap: 6 }}>
            <Text style={{ ...hint, ...Typography.default('semiBold') }}>{copy.label}</Text>
            <Text style={hint}>{copy.hint}</Text>
            {rows.length === 0 ? <Text style={hint}>{copy.empty}</Text> : (
                <>
                    {rows.length > 8 ? (
                        <TextInput
                            testID="role-editor-department-search"
                            accessibilityLabel={copy.search}
                            value={query}
                            onChangeText={setQuery}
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
                                color: theme.colors.text,
                            }}
                        />
                    ) : null}
                    <ScrollView nestedScrollEnabled style={{ maxHeight: 220, borderWidth: 1, borderColor: tokens.border, borderRadius: tokens.radius.control }}>
                        {visible.length === 0 ? <Text style={{ ...hint, padding: 10 }}>{copy.noMatch}</Text> : null}
                        {visible.map((row) => {
                            const owner = claimed.get(row.id);
                            const checked = selected.includes(row.id);
                            // A stale double binding can still be unticked, never ticked.
                            const locked = disabled || (Boolean(owner) && !checked);
                            return (
                                <Pressable
                                    key={row.id}
                                    testID={`role-editor-department-${row.id}`}
                                    accessibilityRole="checkbox"
                                    accessibilityLabel={row.path}
                                    accessibilityState={{ checked, disabled: locked }}
                                    disabled={locked}
                                    onPress={() => onChange(checked ? selected.filter((id) => id !== row.id) : [...selected, row.id])}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 6, opacity: locked ? 0.55 : 1 }}
                                >
                                    <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={16} color={checked ? tokens.accentInk : theme.colors.textSecondary} />
                                    <View style={{ flex: 1, minWidth: 0 }}>
                                        <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text }}>{row.path}</Text>
                                        {owner ? <Text style={hint}>{copy.claimed(owner)}</Text> : null}
                                    </View>
                                </Pressable>
                            );
                        })}
                    </ScrollView>
                </>
            )}
        </View>
    );
}
