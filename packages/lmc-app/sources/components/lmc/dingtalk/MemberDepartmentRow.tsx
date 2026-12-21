import * as React from 'react';
import { TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { SettingsBadge, SettingsButton, useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import { putMemberDepartment, type AccountDepartmentInfo } from '@/sync/apiAccounts';
import { dingtalkDepartments, type DingtalkDepartmentRow } from '@/sync/apiDingtalk';
import { t } from '@/text';

const MAX_VISIBLE_DEPARTMENTS = 40;

/** Case-insensitive match on the path, so typing any level of the tree finds the department. */
export function filterDepartments(rows: readonly DingtalkDepartmentRow[], query: string): DingtalkDepartmentRow[] {
    const needle = query.trim().toLowerCase();
    const sorted = [...rows].sort((a, b) => (a.path || a.name).localeCompare(b.path || b.name));
    return needle ? sorted.filter((row) => `${row.path} ${row.name}`.toLowerCase().includes(needle)) : sorted;
}

/**
 * A member's department inside the member page: the path synced from DingTalk (or
 * "Unassigned"), and the administrator's manual override, set or cleared in place.
 */
export function MemberDepartmentRow({ accountId, department, disabled, onChanged }: {
    accountId: string;
    department: AccountDepartmentInfo | null;
    disabled?: boolean;
    onChanged: () => Promise<void> | void;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const [picking, setPicking] = React.useState(false);
    const [rows, setRows] = React.useState<DingtalkDepartmentRow[] | null>(null);
    const [query, setQuery] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');

    const openPicker = async () => {
        setPicking(true);
        setError('');
        if (rows) return;
        try {
            setRows((await dingtalkDepartments()).departments ?? []);
        } catch (e) {
            setRows([]);
            setError(e instanceof Error ? e.message : t('orgAccess.department.loadFailed'));
        }
    };

    const save = async (deptId: string | null) => {
        setBusy(true);
        setError('');
        try {
            await putMemberDepartment(accountId, deptId);
            setPicking(false);
            setQuery('');
            await onChanged();
            void import('../Toast').then((m) => m.showToast(t('orgAccess.department.saved'), 'info')).catch(() => {});
        } catch (e) {
            setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
        } finally {
            setBusy(false);
        }
    };

    const locked = disabled || busy;
    const matches = filterDepartments(rows ?? [], query);
    return (
        <View testID={`member-department-${accountId}`} style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Text
                    numberOfLines={2}
                    style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0, fontSize: 14, lineHeight: 20, color: department ? theme.colors.text : theme.colors.textSecondary }}
                >
                    {department ? department.deptPath || department.leafDeptName || department.topDeptName : t('orgAccess.department.unassigned')}
                </Text>
                {department ? (
                    <SettingsBadge
                        label={department.overridden ? t('orgAccess.department.overridden') : t('orgAccess.department.synced')}
                        tone={department.overridden ? 'warning' : 'neutral'}
                    />
                ) : null}
                {!picking ? (
                    <SettingsButton
                        testID={`member-department-edit-${accountId}`}
                        size="sm"
                        variant="secondary"
                        icon="git-network-outline"
                        disabled={locked}
                        label={department ? t('orgAccess.department.change') : t('orgAccess.department.set')}
                        onPress={() => void openPicker()}
                    />
                ) : null}
            </View>

            {picking ? (
                <View style={{ gap: 8 }}>
                    <TextInput
                        testID={`member-department-search-${accountId}`}
                        accessibilityLabel={t('orgAccess.department.searchPlaceholder')}
                        value={query}
                        onChangeText={setQuery}
                        editable={!locked}
                        autoCapitalize="none"
                        autoCorrect={false}
                        maxLength={64}
                        placeholder={t('orgAccess.department.searchPlaceholder')}
                        placeholderTextColor={theme.colors.textSecondary}
                        style={{
                            height: 34,
                            paddingHorizontal: 10,
                            borderRadius: tokens.radius.control,
                            borderWidth: 1,
                            borderColor: tokens.borderStrong,
                            backgroundColor: tokens.inputBg,
                            color: theme.colors.text,
                            fontSize: 13,
                        }}
                    />
                    {rows === null ? (
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{t('common.loading')}</Text>
                    ) : matches.length === 0 ? (
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                            {rows.length === 0 ? t('orgAccess.department.empty') : t('orgAccess.department.noMatch')}
                        </Text>
                    ) : (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {matches.slice(0, MAX_VISIBLE_DEPARTMENTS).map((row) => {
                                const selected = department?.leafDeptId === row.deptId;
                                return (
                                    <Pressable
                                        key={row.deptId}
                                        testID={`member-department-option-${accountId}-${row.deptId}`}
                                        accessibilityRole="radio"
                                        accessibilityLabel={row.path || row.name}
                                        accessibilityState={{ checked: selected, disabled: locked }}
                                        disabled={locked}
                                        hitSlop={4}
                                        onPress={() => void save(row.deptId)}
                                        style={({ pressed }) => ({
                                            maxWidth: '100%',
                                            minHeight: 28,
                                            justifyContent: 'center',
                                            paddingHorizontal: 10,
                                            paddingVertical: 4,
                                            borderRadius: tokens.radius.control,
                                            borderWidth: 1,
                                            borderColor: selected ? tokens.tones.accent.border : tokens.border,
                                            backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
                                            opacity: locked ? 0.5 : pressed ? 0.7 : 1,
                                        })}
                                    >
                                        <StableTabLabel
                                            label={row.path || row.name}
                                            active={selected}
                                            color={selected ? tokens.accentInk : theme.colors.text}
                                            style={{ fontSize: 12, lineHeight: 16 }}
                                        />
                                    </Pressable>
                                );
                            })}
                        </View>
                    )}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        {department?.overridden ? (
                            <SettingsButton
                                testID={`member-department-clear-${accountId}`}
                                size="sm"
                                variant="danger"
                                disabled={locked}
                                loading={busy}
                                label={t('orgAccess.department.clear')}
                                onPress={() => void save(null)}
                            />
                        ) : null}
                        <SettingsButton
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            label={t('common.cancel')}
                            onPress={() => { setPicking(false); setQuery(''); setError(''); }}
                        />
                    </View>
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{t('orgAccess.department.hint')}</Text>
                </View>
            ) : null}

            {error ? (
                <Text testID={`member-department-error-${accountId}`} style={{ fontSize: 12, lineHeight: 16, color: tokens.tones.danger.fg }}>{error}</Text>
            ) : null}
        </View>
    );
}
