/** A field that opens into its own list, for one choice or several. Works the same by mouse and touch. */
import * as React from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

export type PickerOption = { id: string; label: string; detail?: string | null; online?: boolean };

const SEARCH_FROM = 8;
/** Past this many, searching is faster than scrolling. */
const ROWS = 60;

export function SpecialistPicker({ label, hint, placeholder, options, value, onChange, multiple = false, max, testID }: {
    label: string;
    hint?: string;
    /** Shown while nothing is chosen. */
    placeholder: string;
    options: readonly PickerOption[];
    value: readonly string[];
    onChange: (value: string[]) => void;
    multiple?: boolean;
    max?: number;
    testID: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [open, setOpen] = React.useState(false);
    const [query, setQuery] = React.useState('');
    const chosen = new Set(value);
    const byId = React.useMemo(() => new Map(options.map((option) => [option.id, option])), [options]);
    // Something chosen earlier that is no longer offered keeps its place under its id, so it can be taken out.
    const all = React.useMemo(() => [...value.filter((id) => !byId.has(id)).map((id): PickerOption => ({ id, label: id })), ...options], [options, byId, value]);
    const needle = query.trim().toLowerCase();
    const found = needle ? all.filter((option) => `${option.label} ${option.detail ?? ''}`.toLowerCase().includes(needle)) : all;
    const single = !multiple && value[0] ? byId.get(value[0]) ?? { id: value[0], label: value[0] } as PickerOption : null;
    const summary = value.length === 0 ? placeholder : single ? single.label : value.map((id) => byId.get(id)?.label ?? id).join(', ');
    const full = max !== undefined && value.length >= max;
    const dot = (online: boolean) => <View style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0, backgroundColor: online ? theme.colors.status.connected : theme.colors.status.disconnected }} />;

    const toggle = (id: string) => {
        if (!multiple) { onChange([id]); setOpen(false); setQuery(''); return; }
        onChange(chosen.has(id) ? value.filter((other) => other !== id) : [...value, id]);
    };

    return (
        <View style={{ gap: 4, minWidth: 0 }}>
            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
            <View style={{ borderRadius: uiRadius.control, borderWidth: 1, borderColor: open ? colors.brandInk : colors.border, backgroundColor: theme.colors.surface, overflow: 'hidden' }}>
                <Pressable
                    testID={testID}
                    accessibilityRole="button"
                    accessibilityLabel={`${label}: ${summary}`}
                    accessibilityState={{ expanded: open }}
                    aria-expanded={open}
                    onPress={() => { setOpen(!open); setQuery(''); }}
                    {...(Platform.OS === 'web' ? { dataSet: { yulorHover: 'inset' } } : {})}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingHorizontal: 10, paddingVertical: 7, borderRadius: uiRadius.control }}
                >
                    {single?.online !== undefined ? dot(single.online) : null}
                    <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: value.length === 0 ? theme.colors.textSecondary : theme.colors.text, ...Typography.default() }}>{summary}</Text>
                    {multiple && value.length > 0 ? <Text style={{ ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>{max !== undefined ? `${value.length}/${max}` : value.length}</Text> : null}
                    <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={14} color={theme.colors.textSecondary} />
                </Pressable>
                {open ? (
                    <View testID={`${testID}-list`} style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
                        {all.length > SEARCH_FROM ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                                <Ionicons name="search-outline" size={14} color={theme.colors.textSecondary} />
                                <TextInput
                                    testID={`${testID}-search`}
                                    value={query}
                                    onChangeText={setQuery}
                                    accessibilityLabel={t('lmc.specialists.search')}
                                    placeholder={t('lmc.specialists.search')}
                                    placeholderTextColor={theme.colors.textSecondary}
                                    style={{ flex: 1, minWidth: 0, height: 36, fontSize: uiFont.bodySm.fontSize, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }}
                                />
                            </View>
                        ) : null}
                        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 216 }} contentContainerStyle={{ padding: 4 }} accessibilityRole={multiple ? undefined : 'radiogroup'} accessibilityLabel={label}>
                            {found.length === 0 ? <Text style={{ padding: 10, ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.liaison.noMatch')}</Text> : null}
                            {found.slice(0, ROWS).map((option) => {
                                const active = chosen.has(option.id);
                                const blocked = multiple && !active && full;
                                return (
                                    <Pressable
                                        key={option.id}
                                        testID={`${testID}-${option.id}`}
                                        accessibilityRole={multiple ? 'checkbox' : 'radio'}
                                        accessibilityLabel={option.label}
                                        accessibilityState={{ checked: active, disabled: blocked }}
                                        aria-checked={active}
                                        disabled={blocked}
                                        onPress={() => toggle(option.id)}
                                        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingHorizontal: 8, paddingVertical: 5, borderRadius: uiRadius.control, opacity: blocked ? 0.45 : 1, backgroundColor: active && !multiple ? colors.brandSoft : 'transparent' }}
                                    >
                                        <Ionicons name={multiple ? (active ? 'checkbox' : 'square-outline') : (active ? 'radio-button-on' : 'radio-button-off')} size={16} color={active ? colors.brandInk : theme.colors.textSecondary} />
                                        {option.online !== undefined ? dot(option.online) : null}
                                        <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{option.label}</Text>
                                        {option.detail ? <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, marginLeft: 'auto', ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{option.detail}</Text> : null}
                                    </Pressable>
                                );
                            })}
                            {found.length > ROWS ? <Text style={{ padding: 8, ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.specialists.narrowSearch', { count: found.length - ROWS })}</Text> : null}
                        </ScrollView>
                    </View>
                ) : null}
            </View>
            {hint ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
        </View>
    );
}
