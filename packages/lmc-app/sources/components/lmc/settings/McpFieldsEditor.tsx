import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Text } from '@/components/StyledText';
import { uiFont, uiHeight, uiRadius, uiSpace } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import type { MarketplaceFieldSpec, McpTransport } from '@/sync/apiMarketplace';
import { lmcColors } from '../lmcColors';
import { FieldInput } from './MarketplaceFieldInput';
import {
    MCP_FIELDS_MAX,
    createPresetField,
    deriveFieldKey,
    fieldTargetsFor,
    hasUrlField,
    patchField,
    presetLabel,
    presetsFor,
    type McpFieldPreset,
    type McpFieldTarget,
} from './mcpFields';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';

const plainText = { autoCapitalize: 'none', autoCorrect: false, autoComplete: 'off' } as const;

function targetLabel(target: McpFieldTarget, zh: boolean): string {
    if (target === 'url') return zh ? '服务地址' : 'Server URL';
    if (target === 'header') return zh ? '请求头' : 'Header';
    if (target === 'env') return zh ? '环境变量' : 'Env variable';
    if (target === 'arg_template') return zh ? '命令参数' : 'Argument';
    return zh ? '启动命令' : 'Command';
}

/** Rows keep their identity while keys are typed, and remember whether the key still follows the label. */
type Row = { id: number; isNew: boolean; autoKey: boolean };
let nextRowId = 0;
const storedRow = (): Row => ({ id: (nextRowId += 1), isNew: false, autoKey: false });

/** Edits what each subscriber fills in for themselves. Folded while there is nothing to show. */
export function McpFieldsEditor({ fields, onChange, transport, zh, testID }: {
    fields: MarketplaceFieldSpec[];
    onChange: (next: MarketplaceFieldSpec[]) => void;
    transport: McpTransport;
    zh: boolean;
    testID: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [open, setOpen] = React.useState<boolean | null>(null);
    const expanded = open ?? fields.length > 0;
    const rows = React.useRef<Row[]>([]);
    // Fields replaced from outside (a template, a reset) get fresh rows.
    while (rows.current.length < fields.length) rows.current.push(storedRow());
    rows.current.length = fields.length;

    const full = fields.length >= MCP_FIELDS_MAX;
    const urlTaken = hasUrlField(fields);
    const keys = (except = -1) => fields.filter((_, i) => i !== except).map((field) => field.key);

    const add = (preset: McpFieldPreset) => {
        if (full || (preset === 'url' && urlTaken)) return;
        rows.current = [...rows.current, { id: (nextRowId += 1), isNew: true, autoKey: preset === 'custom' }];
        setOpen(true);
        onChange([...fields, createPresetField(preset, transport, keys(), zh)]);
    };
    const remove = (index: number) => {
        rows.current = rows.current.filter((_, i) => i !== index);
        onChange(fields.filter((_, i) => i !== index));
    };
    const update = (index: number, patch: Partial<MarketplaceFieldSpec>) => {
        const row = rows.current[index];
        const next = patchField(fields[index], patch, row.isNew);
        if (patch.key !== undefined) row.autoKey = false;
        else if (patch.label !== undefined && row.autoKey) next.key = deriveFieldKey(patch.label, keys(index));
        onChange(fields.map((field, i) => (i === index ? next : field)));
    };

    const small = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    const pill = (active: boolean, disabled = false) => ({
        flexDirection: 'row' as const, alignItems: 'center' as const, gap: 4, paddingHorizontal: uiSpace.md, paddingVertical: 5,
        borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brand : theme.colors.divider, opacity: disabled ? 0.4 : 1,
    });
    // Two inputs share a line when the dialog is wide enough, and stack on a phone.
    const half = { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 };
    const pair = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: uiSpace.sm };

    const quickAdd = (
        <View testID={`${testID}-presets`} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {presetsFor(transport).map((preset) => {
                const disabled = full || (preset === 'url' && urlTaken);
                const label = presetLabel(preset, zh);
                return (
                    <Pressable
                        key={preset}
                        testID={`${testID}-add-${preset}`}
                        accessibilityRole="button"
                        accessibilityLabel={zh ? `添加${label}` : `Add ${label}`}
                        accessibilityState={{ disabled }}
                        disabled={disabled}
                        onPress={() => add(preset)}
                        style={pill(false, disabled)}
                    >
                        <Ionicons name="add" size={13} color={theme.colors.text} />
                        <Text style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default() }}>{label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );

    return (
        <View testID={testID} style={{ gap: uiSpace.sm, padding: uiSpace.md, borderRadius: uiRadius.card, borderWidth: 1, borderColor: theme.colors.divider }}>
            <Pressable
                testID={`${testID}-toggle`}
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                onPress={() => setOpen(!expanded)}
                style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, borderRadius: uiRadius.tag }}
            >
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '订阅者配置项' : 'Subscriber Fields'}</Text>
                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, ...small }}>
                    {fields.length > 0 ? (zh ? `${fields.length} 项` : `${fields.length}`) : (zh ? '每人填自己的值（可选）' : 'Each person fills their own (optional)')}
                </Text>
                <SmoothChevron expanded={expanded} mode="down-up" size={15} color={theme.colors.textSecondary} />
            </Pressable>

            <SmoothCollapsible expanded={expanded && fields.length > 0} unmountWhenCollapsed style={{ marginTop: -uiSpace.sm }}>
            <View style={{ gap: uiSpace.sm, paddingTop: uiSpace.sm }}>
            {fields.map((field, index) => {
                const id = `${testID}-field-${index}`;
                const targets = fieldTargetsFor(transport);
                const options = targets.includes(field.target) ? targets : [...targets, field.target];
                const injected = field.target === 'header' || field.target === 'env';
                return (
                    <View key={rows.current[index].id} testID={id} style={{ gap: uiSpace.sm, padding: uiSpace.md, borderRadius: uiRadius.control, backgroundColor: theme.dark ? 'rgba(255,255,255,0.035)' : 'rgba(15,23,42,0.03)' }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {field.label.trim() || (zh ? `配置项 ${index + 1}` : `Field ${index + 1}`)}
                            </Text>
                            <Pressable
                                testID={`${id}-remove`}
                                accessibilityRole="button"
                                accessibilityLabel={zh ? `删除配置项 ${field.label || index + 1}` : `Delete field ${field.label || index + 1}`}
                                onPress={() => remove(index)}
                                style={{ width: uiHeight.sm, height: uiHeight.sm, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center' }}
                            >
                                <Ionicons name="trash-outline" size={15} color={theme.colors.textSecondary} />
                            </Pressable>
                        </View>
                        <View style={pair}>
                            <View style={half}>
                                <FieldInput testID={`${id}-label`} label={zh ? '名称 *' : 'Label *'} value={field.label} maxLength={80} onChangeText={(label) => update(index, { label })} placeholder={zh ? '订阅者看到的名称' : 'What subscribers see'} />
                            </View>
                            <View style={half}>
                                <FieldInput {...plainText} testID={`${id}-key`} label={zh ? '标识' : 'Key'} value={field.key} maxLength={64} onChangeText={(key) => update(index, { key })} />
                            </View>
                        </View>
                        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                            <Text style={small}>{zh ? '注入位置' : 'Goes into'}</Text>
                            {options.map((target) => {
                                const active = field.target === target;
                                const disabled = target === 'url' && !active && urlTaken;
                                return (
                                    <Pressable
                                        key={target}
                                        testID={`${id}-target-${target}`}
                                        accessibilityRole="radio"
                                        accessibilityState={{ checked: active, disabled }}
                                        disabled={disabled}
                                        onPress={() => update(index, { target })}
                                        style={pill(active, disabled)}
                                    >
                                        <StableTabLabel label={targetLabel(target, zh)} active={active} color={active ? colors.brandInk : theme.colors.text} style={uiFont.caption} />
                                    </Pressable>
                                );
                            })}
                        </View>
                        {injected ? (
                            <View style={pair}>
                                <View style={half}>
                                    <FieldInput
                                        {...plainText}
                                        testID={`${id}-target-name`}
                                        label={field.target === 'header' ? (zh ? '请求头名称 *' : 'Header name *') : (zh ? '变量名' : 'Variable name')}
                                        value={field.targetName ?? ''}
                                        maxLength={128}
                                        onChangeText={(targetName) => update(index, { targetName })}
                                        placeholder={field.target === 'header' ? 'X-API-Key' : field.key}
                                    />
                                </View>
                                {field.target === 'header' ? (
                                    <View style={half}>
                                        <FieldInput {...plainText} testID={`${id}-prefix`} label={zh ? '值前缀' : 'Value prefix'} value={field.valuePrefix ?? ''} maxLength={64} onChangeText={(valuePrefix) => update(index, { valuePrefix })} placeholder="Bearer " />
                                    </View>
                                ) : null}
                            </View>
                        ) : null}
                        <View style={pair}>
                            <View style={half}>
                                <FieldInput {...plainText} testID={`${id}-placeholder`} label={zh ? '输入框示例' : 'Placeholder'} value={field.placeholder ?? ''} maxLength={240} onChangeText={(placeholder) => update(index, { placeholder })} />
                            </View>
                            <View style={half}>
                                <FieldInput testID={`${id}-help`} label={zh ? '填写说明' : 'Help text'} value={field.helpText ?? ''} maxLength={320} onChangeText={(helpText) => update(index, { helpText })} />
                            </View>
                        </View>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {([['required', zh ? '必填' : 'Required'], ['secret', zh ? '加密保存' : 'Secret']] as const).map(([name, label]) => {
                                const active = field[name];
                                return (
                                    <Pressable
                                        key={name}
                                        testID={`${id}-${name}`}
                                        accessibilityRole="checkbox"
                                        accessibilityLabel={label}
                                        accessibilityState={{ checked: active }}
                                        aria-checked={active}
                                        onPress={() => update(index, { [name]: !active })}
                                        style={pill(active)}
                                    >
                                        <Ionicons name={active ? 'checkbox' : 'square-outline'} size={14} color={active ? colors.brandInk : theme.colors.textSecondary} />
                                        <StableTabLabel label={label} active={active} color={active ? colors.brandInk : theme.colors.text} style={uiFont.caption} />
                                    </Pressable>
                                );
                            })}
                        </View>
                    </View>
                );
            })}
            </View>
            </SmoothCollapsible>

            {expanded || fields.length === 0 ? quickAdd : null}
        </View>
    );
}
