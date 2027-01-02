/** Small presentational pieces shared by the mission dashboard, approval card and voice settings. */
import * as React from 'react';
import { Platform, TextInput, View, type TextInputProps } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors, touchTarget, uiFont, uiRadius, uiTones, type UiTone } from '@/components/ui/tokens';

export type MissionButtonKind = 'primary' | 'secondary' | 'danger' | 'cancel';

export function MissionButton({ label, onPress, kind = 'secondary', icon, glyph, disabled, busy, shrink, testID }: {
    label: string;
    onPress: () => void;
    kind?: MissionButtonKind;
    icon?: keyof typeof Ionicons.glyphMap;
    /** Drawn in place of `icon`, for one that moves. */
    glyph?: React.ReactNode;
    disabled?: boolean;
    busy?: boolean;
    /** Gives way where its row is short of room: the label is cut with an ellipsis and stays whole for a screen reader. */
    shrink?: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const danger = uiTones(theme).danger;
    const fill = kind === 'primary' ? colors.brand
        : kind === 'cancel' ? (theme.dark ? '#D9383A' : '#DC2626')
            : kind === 'danger' ? danger.bg : theme.colors.surface;
    const ink = kind === 'primary' ? colors.onBrand
        : kind === 'cancel' ? '#FFFFFF'
            : kind === 'danger' ? danger.fg : theme.colors.text;
    const border = kind === 'secondary' ? colors.border : kind === 'danger' ? danger.border : fill;
    const blocked = Boolean(disabled || busy);
    const text = <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: ink, ...Typography.default('semiBold'), ...(shrink ? { flexShrink: 1, minWidth: 0 } : {}) }}>{label}</Text>;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled: blocked, busy }}
            disabled={blocked}
            onPress={onPress}
            {...touchTarget(36, 8)}
            style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                minHeight: 36,
                paddingHorizontal: 14,
                borderRadius: uiRadius.control,
                borderWidth: 1,
                borderColor: border,
                backgroundColor: fill,
                flexShrink: shrink ? 1 : 0,
                ...(shrink ? { minWidth: 0 } : {}),
                opacity: blocked ? 0.45 : pressed ? 0.82 : 1,
            })}
        >
            {glyph || icon ? <BusySlot busy={Boolean(busy)} color={ink}>{glyph ?? <Ionicons name={icon!} size={15} color={ink} />}</BusySlot> : null}
            {glyph || icon ? text : <BusySlot busy={Boolean(busy)} color={ink}>{text}</BusySlot>}
        </Pressable>
    );
}

export function MissionBadge({ label, tone, testID }: { label: string; tone: UiTone; testID?: string }) {
    const { theme } = useUnistyles();
    const palette = uiTones(theme)[tone];
    return (
        <View testID={testID} style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.bg, maxWidth: '100%' }}>
            <Text numberOfLines={1} style={{ ...uiFont.micro, color: palette.fg, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
}

export function MissionNotice({ children, tone = 'neutral', icon = 'information-circle-outline', testID }: {
    children: React.ReactNode;
    tone?: UiTone;
    icon?: keyof typeof Ionicons.glyphMap;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const palette = uiTones(theme)[tone];
    return (
        <View testID={testID} style={{ flexDirection: 'row', gap: 8, padding: 10, borderRadius: uiRadius.control, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.bg }}>
            <Ionicons name={icon} size={15} color={palette.fg} style={{ marginTop: 2 }} />
            <Text style={{ flex: 1, minWidth: 0, ...uiFont.caption, color: palette.fg, ...Typography.default() }}>{children}</Text>
        </View>
    );
}

export function MissionCheckbox({ checked, label, onToggle, testID }: {
    checked: boolean;
    label: string;
    onToggle: () => void;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Pressable
            testID={testID}
            accessibilityRole="checkbox"
            accessibilityLabel={label}
            accessibilityState={{ checked }}
            aria-checked={checked}
            onPress={onToggle}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, borderRadius: uiRadius.control, opacity: pressed ? 0.75 : 1 })}
        >
            <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={19} color={checked ? colors.brandInk : theme.colors.textSecondary} />
            <Text style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{label}</Text>
        </Pressable>
    );
}

export function MissionField({ label, hint, style, ...input }: TextInputProps & { label: string; hint?: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View style={{ gap: 4, minWidth: 0 }}>
            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
            <TextInput
                accessibilityLabel={label}
                placeholderTextColor={colors.tertiary}
                {...input}
                style={[{
                    borderRadius: uiRadius.control,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: theme.colors.surface,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    minHeight: 36,
                    fontSize: uiFont.bodySm.fontSize,
                    color: theme.colors.text,
                    ...Typography.default(),
                    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}),
                }, style]}
            />
            {hint ? <Text style={{ ...uiFont.micro, color: colors.tertiary, ...Typography.default() }}>{hint}</Text> : null}
        </View>
    );
}

/** The label's ink follows the thumb. The variable is 0ms with motion off. */
const INK_FADE = (Platform.OS === 'web' ? { transitionProperty: 'color', transitionDuration: 'var(--lmc-motion-duration, 0ms)' } : {}) as object;

/** Equal-width segments with one shared thumb, so switching never changes any button's size. */
export function MissionSegmented<T extends string>({ options, value, onChange, testID, fit }: {
    options: ReadonlyArray<{ value: T; label: string; disabled?: boolean; badge?: number }>;
    value: T;
    onChange: (value: T) => void;
    testID?: string;
    /** Longer labels take more of the row, for four tabs on a phone. */
    fit?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const thumb = useSlidingThumb(value, options.map((option) => `${option.value}:${option.label}`).join('|'));
    return (
        <View testID={testID} accessibilityRole="tablist" style={{ position: 'relative', flexDirection: 'row', gap: 2, padding: 2, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surfaceHigh }}>
            {/* Native measures segments from outside the border, and places the thumb inside it. */}
            <SlidingThumb testID={testID ? `${testID}-thumb` : undefined} state={thumb} style={{ left: Platform.OS === 'web' ? 0 : -1, top: 2, bottom: 2, borderRadius: uiRadius.control, backgroundColor: colors.brand }} />
            {options.map((option) => {
                const active = option.value === value;
                const ink = active ? colors.onBrand : theme.colors.textSecondary;
                return (
                    <Pressable
                        key={option.value}
                        {...thumb.segmentProps(option.value)}
                        testID={testID ? `${testID}-${option.value}` : undefined}
                        accessibilityRole="tab"
                        accessibilityLabel={option.label}
                        accessibilityState={{ selected: active, disabled: option.disabled }}
                        disabled={option.disabled}
                        onPress={() => onChange(option.value)}
                        style={{
                            ...(fit ? { flexGrow: 1, flexShrink: 1, flexBasis: 'auto' as const } : { flex: 1 }),
                            minWidth: 0,
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 5,
                            minHeight: 32,
                            paddingHorizontal: fit ? 4 : 8,
                            borderRadius: uiRadius.control,
                            backgroundColor: active && !thumb.box ? colors.brand : 'transparent',
                            opacity: option.disabled ? 0.4 : 1,
                        }}
                    >
                        <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.caption, color: ink, ...Typography.default('semiBold'), ...INK_FADE }}>{option.label}</Text>
                        {option.badge ? (
                            <View style={{ minWidth: 16, paddingHorizontal: 4, borderRadius: uiRadius.pill, backgroundColor: colors.attention }}>
                                <Text style={{ ...uiFont.micro, color: '#FFFFFF', textAlign: 'center', ...Typography.default('semiBold') }}>{option.badge}</Text>
                            </View>
                        ) : null}
                    </Pressable>
                );
            })}
        </View>
    );
}
