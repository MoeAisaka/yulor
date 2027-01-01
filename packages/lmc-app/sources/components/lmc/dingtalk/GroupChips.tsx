import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiSettingsFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { useFieldInputStyle } from './DingtalkField';

/** The server keeps at most this many characters of a group name. */
export const GROUP_NAME_MAX = 64;

export function groupNameCopy() {
    return isChineseLanguage(getCurrentLanguage())
        ? {
            rename: (name: string) => `重命名群聊 ${name}`,
            name: '群名称',
            namePlaceholder: '群名称（可选）',
            save: '保存群名称',
            cancel: '取消重命名',
        }
        : {
            rename: (name: string) => `Rename group ${name}`,
            name: 'Group name',
            namePlaceholder: 'Group name (optional)',
            save: 'Save group name',
            cancel: 'Cancel renaming',
        };
}

/** conversationIds are long and opaque; the ends are enough to tell two apart. */
export function shortGroupId(id: string): string {
    return id.length > 16 ? `${id.slice(0, 9)}…${id.slice(-4)}` : id;
}

function IconButton({ testID, label, icon, disabled, onPress }: {
    testID: string;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
    disabled: boolean;
    onPress: () => void;
}) {
    const tokens = useSettingsTokens();
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            disabled={disabled}
            hitSlop={6}
            onPress={onPress}
            style={({ pressed }) => ({
                width: 24,
                height: 24,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 6,
                flexShrink: 0,
                opacity: disabled ? 0.4 : pressed ? 0.6 : 1,
            })}
        >
            <Ionicons name={icon} size={14} color={tokens.theme.colors.textSecondary} />
        </Pressable>
    );
}

function GroupChip({ id, name, department, onDepartment, testIDPrefix, disabled, onRemove, onRename }: {
    id: string;
    name?: string;
    department?: string;
    onDepartment?: (department: string) => void;
    testIDPrefix: string;
    disabled: boolean;
    onRemove?: () => void;
    onRename?: (name: string | null) => void;
}) {
    const tokens = useSettingsTokens();
    const input = useFieldInputStyle();
    const copy = groupNameCopy();
    const [draft, setDraft] = React.useState<string | null>(null);
    const [deptDraft, setDeptDraft] = React.useState<string | null>(null);
    const editing = draft !== null;
    const commitDept = () => {
        if (deptDraft === null || disabled) return;
        const next = deptDraft.trim();
        setDeptDraft(null);
        if (next !== (department ?? '')) onDepartment?.(next);
    };

    const commit = () => {
        if (draft === null) return;
        const next = draft.trim();
        setDraft(null);
        if (next !== (name ?? '')) onRename?.(next || null);
    };

    return (
        <View
            testID={`${testIDPrefix}-group-${id}`}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                maxWidth: '100%',
                paddingLeft: 10,
                paddingRight: onRemove || onRename ? 4 : 10,
                paddingVertical: 4,
                borderRadius: tokens.radius.control,
                borderWidth: 1,
                borderColor: tokens.border,
                backgroundColor: tokens.cardElevatedBg,
            }}
        >
            {deptDraft !== null ? (
                <View style={{ flexShrink: 1, gap: 4 }}>
                    <Text style={{ ...uiSettingsFont.meta, color: tokens.theme.colors.textSecondary }}>{t('dingtalk.bot.groupDepartment')}</Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <TextInput
                            testID={`${testIDPrefix}-group-dept-input-${id}`}
                            accessibilityLabel={t('dingtalk.bot.groupDepartment')}
                            value={deptDraft}
                            onChangeText={setDeptDraft}
                            onSubmitEditing={commitDept}
                            autoFocus
                            autoCapitalize="none"
                            autoCorrect={false}
                            maxLength={64}
                            style={[input, { width: 160, flexShrink: 1 }]}
                        />
                        <IconButton testID={`${testIDPrefix}-group-dept-save-${id}`} label={t('common.save')} icon="checkmark" disabled={disabled} onPress={commitDept} />
                        <IconButton testID={`${testIDPrefix}-group-dept-cancel-${id}`} label={t('common.cancel')} icon="arrow-undo" disabled={false} onPress={() => setDeptDraft(null)} />
                    </View>
                </View>
            ) : editing ? (
                <>
                    <TextInput
                        testID={`${testIDPrefix}-group-name-input-${id}`}
                        accessibilityLabel={copy.name}
                        value={draft}
                        onChangeText={setDraft}
                        onSubmitEditing={commit}
                        autoFocus
                        maxLength={GROUP_NAME_MAX}
                        placeholder={copy.namePlaceholder}
                        placeholderTextColor={tokens.theme.colors.textSecondary}
                        style={[input, { width: 200, maxWidth: '100%', flexShrink: 1 }]}
                    />
                    <IconButton testID={`${testIDPrefix}-group-name-save-${id}`} label={copy.save} icon="checkmark" disabled={disabled} onPress={commit} />
                    <IconButton testID={`${testIDPrefix}-group-name-cancel-${id}`} label={copy.cancel} icon="arrow-undo" disabled={false} onPress={() => setDraft(null)} />
                </>
            ) : (
                <>
                    <View style={{ flexShrink: 1, minWidth: 0 }} accessibilityLabel={name ? `${name} ${id}` : id}>
                        <Text numberOfLines={1} style={{ ...uiSettingsFont.meta, color: tokens.theme.colors.text, ...(name ? Typography.default('semiBold') : {}) }}>
                            {name ?? shortGroupId(id)}
                        </Text>
                        {name ? (
                            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 14, color: tokens.theme.colors.textSecondary }}>{shortGroupId(id)}</Text>
                        ) : null}
                    </View>
                    {onDepartment ? (
                        <IconButton testID={`${testIDPrefix}-group-dept-${id}`} label={`${name ?? shortGroupId(id)} · ${t('dingtalk.bot.groupDepartment')} ${department ?? ''}`} icon={department ? 'business' : 'business-outline'} disabled={disabled} onPress={() => setDeptDraft(department ?? '')} />
                    ) : null}
                    {onRename ? (
                        <IconButton testID={`${testIDPrefix}-group-rename-${id}`} label={copy.rename(name ?? shortGroupId(id))} icon="pencil" disabled={disabled} onPress={() => setDraft(name ?? '')} />
                    ) : null}
                    {onRemove ? (
                        <IconButton testID={`${testIDPrefix}-group-remove-${id}`} label={t('dingtalk.bot.removeGroup', { id: name ?? id })} icon="close" disabled={disabled} onPress={onRemove} />
                    ) : null}
                </>
            )}
        </View>
    );
}

/** Allowed group chats, named where a name is known. Leave a handler out to make it read-only. */
export function GroupChips({ ids, names, departments, onDepartment, testIDPrefix, disabled = false, onRemove, onRename }: {
    ids: readonly string[];
    names?: Record<string, string>;
    departments?: Record<string, string>;
    onDepartment?: (id: string, department: string) => void;
    testIDPrefix: string;
    disabled?: boolean;
    onRemove?: (id: string) => void;
    onRename?: (id: string, name: string | null) => void;
}) {
    if (ids.length === 0) return null;
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {ids.map((id) => (
                <GroupChip
                    key={id}
                    id={id}
                    name={names?.[id]}
                    department={departments?.[id]}
                    onDepartment={onDepartment && ((dept) => onDepartment(id, dept))}
                    testIDPrefix={testIDPrefix}
                    disabled={disabled}
                    onRemove={onRemove && (() => onRemove(id))}
                    onRename={onRename && ((name) => onRename(id, name))}
                />
            ))}
        </View>
    );
}
