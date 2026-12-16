import * as React from 'react';
import { ActivityIndicator, Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { MachineDeviceRole } from '@/sync/apiAccounts';
import { lmcColors } from '../lmcColors';

export type SettingsTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

function hexToRgba(hex: string, alpha: number): string {
    const clean = hex.trim().replace(/^#/, '');
    if (clean.length === 3) {
        const r = parseInt(clean[0] + clean[0], 16);
        const g = parseInt(clean[1] + clean[1], 16);
        const b = parseInt(clean[2] + clean[2], 16);
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    if (clean.length >= 6) {
        const r = parseInt(clean.slice(0, 2), 16);
        const g = parseInt(clean.slice(2, 4), 16);
        const b = parseInt(clean.slice(4, 6), 16);
        if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
            return `rgba(${r}, ${g}, ${b}, ${alpha})`;
        }
    }
    return `rgba(0, 96, 240, ${alpha})`;
}

export function useSettingsTokens() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const dark = theme.dark;

    const accent = colors.brand;
    const onAccent = colors.onBrand;
    const accentInk = colors.brandInk;

    return React.useMemo(() => {
        const tones: Record<SettingsTone, { fg: string; bg: string; border: string }> = {
            neutral: {
                fg: theme.colors.textSecondary,
                bg: dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.045)',
                border: dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.09)',
            },
            accent: {
                fg: accentInk,
                bg: hexToRgba(accent, dark ? 0.18 : 0.09),
                border: hexToRgba(accent, dark ? 0.42 : 0.28),
            },
            success: {
                fg: dark ? '#4ADE80' : '#15803D',
                bg: dark ? 'rgba(34, 197, 94, 0.14)' : 'rgba(22, 163, 74, 0.09)',
                border: dark ? 'rgba(74, 222, 128, 0.34)' : 'rgba(22, 163, 74, 0.26)',
            },
            warning: {
                fg: dark ? '#FBBF24' : '#B45309',
                bg: dark ? 'rgba(245, 158, 11, 0.14)' : 'rgba(217, 119, 6, 0.09)',
                border: dark ? 'rgba(251, 191, 36, 0.34)' : 'rgba(217, 119, 6, 0.26)',
            },
            danger: {
                fg: dark ? '#F87171' : '#DC2626',
                bg: dark ? 'rgba(239, 68, 68, 0.14)' : 'rgba(220, 38, 38, 0.08)',
                border: dark ? 'rgba(248, 113, 113, 0.34)' : 'rgba(220, 38, 38, 0.24)',
            },
        };

        return {
            dark,
            theme,
            accent,
            onAccent,
            accentInk,
            cardBg: dark ? 'rgba(255, 255, 255, 0.036)' : 'rgba(15, 23, 42, 0.025)',
            cardElevatedBg: dark ? 'rgba(255, 255, 255, 0.055)' : theme.colors.surface,
            trackBg: dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.055)',
            thumbBg: dark ? 'rgba(255, 255, 255, 0.13)' : theme.colors.surface,
            border: dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.075)',
            borderStrong: dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.13)',
            divider: dark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(15, 23, 42, 0.07)',
            inputBg: dark ? 'rgba(255, 255, 255, 0.045)' : theme.colors.surface,
            codeBg: dark ? 'rgba(0, 0, 0, 0.28)' : 'rgba(15, 23, 42, 0.035)',
            tones,
            radius: {
                card: 14,
                control: 9,
                pill: 999,
            },
        };
    }, [accent, accentInk, dark, onAccent, theme]);
}

/**
 * Restrained 28x28 rounded-8 icon badge for all Settings rows.
 * Replaces legacy 29px rainbow icons with a cohesive monochrome / theme-accented grammar.
 */
export const SettingsRowIcon = React.memo(function SettingsRowIcon({
    name,
    tone = 'neutral',
    size = 16,
}: {
    name: keyof typeof Ionicons.glyphMap;
    tone?: SettingsTone;
    size?: number;
}) {
    const tokens = useSettingsTokens();
    const palette = tokens.tones[tone];
    return (
        <View
            style={{
                width: 28,
                height: 28,
                borderRadius: 8,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: palette.bg,
                flexShrink: 0,
            }}
        >
            <Ionicons name={name} size={size} color={palette.fg} />
        </View>
    );
});

export const SettingsBadge = React.memo(function SettingsBadge({
    label,
    tone = 'neutral',
    icon,
    testID,
}: {
    label: string;
    tone?: SettingsTone;
    icon?: keyof typeof Ionicons.glyphMap;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    const palette = tokens.tones[tone];
    return (
        <View
            testID={testID}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                paddingHorizontal: 7,
                paddingVertical: 2,
                borderRadius: tokens.radius.pill,
                backgroundColor: palette.bg,
                borderWidth: 1,
                borderColor: palette.border,
                flexShrink: 0,
            }}
        >
            {icon ? <Ionicons name={icon} size={11} color={palette.fg} /> : null}
            <Text
                numberOfLines={1}
                style={{
                    fontSize: 11,
                    lineHeight: 15,
                    color: palette.fg,
                    ...Typography.default('semiBold'),
                    ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
                }}
            >
                {label}
            </Text>
        </View>
    );
});

export function SettingsSegmentedControl<T extends string>({
    value,
    options,
    onChange,
    disabled = false,
    size = 'md',
    testIDPrefix,
}: {
    value: T;
    options: ReadonlyArray<{ value: T; label: string; icon?: keyof typeof Ionicons.glyphMap }>;
    onChange: (next: T) => void;
    disabled?: boolean;
    size?: 'sm' | 'md';
    testIDPrefix?: string;
}) {
    const tokens = useSettingsTokens();
    const padY = size === 'sm' ? 4 : 6;
    const padX = size === 'sm' ? 9 : 12;
    const fontSize = size === 'sm' ? 12 : 12.5;
    return (
        <View
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                padding: 3,
                borderRadius: 10,
                backgroundColor: tokens.trackBg,
                borderWidth: 1,
                borderColor: tokens.border,
                alignSelf: 'flex-start',
                gap: 2,
                opacity: disabled ? 0.55 : 1,
            }}
        >
            {options.map((opt) => {
                const active = opt.value === value;
                return (
                    <Pressable
                        key={opt.value}
                        testID={testIDPrefix ? `${testIDPrefix}-${opt.value}` : undefined}
                        accessibilityRole="radio"
                        accessibilityState={{ checked: active, disabled }}
                        disabled={disabled}
                        onPress={() => {
                            if (!active) onChange(opt.value);
                        }}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: 5,
                            paddingHorizontal: padX,
                            paddingVertical: padY,
                            borderRadius: 7.5,
                            backgroundColor: active ? tokens.thumbBg : 'transparent',
                            borderWidth: active ? 1 : 1,
                            borderColor: active ? tokens.borderStrong : 'transparent',
                            opacity: pressed && !active ? 0.72 : 1,
                        })}
                    >
                        {opt.icon ? (
                            <Ionicons
                                name={opt.icon}
                                size={13}
                                color={active ? tokens.accentInk : tokens.theme.colors.textSecondary}
                            />
                        ) : null}
                        <Text
                            numberOfLines={1}
                            style={{
                                fontSize,
                                lineHeight: 16,
                                color: active ? tokens.theme.colors.text : tokens.theme.colors.textSecondary,
                                ...Typography.default(active ? 'semiBold' : 'regular'),
                                ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
                            }}
                        >
                            {opt.label}
                        </Text>
                    </Pressable>
                );
            })}
        </View>
    );
}

export const SettingsButton = React.memo(function SettingsButton({
    label,
    onPress,
    variant = 'secondary',
    size = 'md',
    icon,
    disabled = false,
    loading = false,
    testID,
}: {
    label: string;
    onPress: () => void;
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
    size?: 'sm' | 'md';
    icon?: keyof typeof Ionicons.glyphMap;
    disabled?: boolean;
    loading?: boolean;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    const isPrimary = variant === 'primary';
    const isDanger = variant === 'danger';
    const isGhost = variant === 'ghost';

    const bg = isPrimary
        ? tokens.accent
        : isDanger
            ? tokens.tones.danger.bg
            : isGhost
                ? 'transparent'
                : tokens.cardElevatedBg;
    const borderColor = isPrimary
        ? tokens.accent
        : isDanger
            ? tokens.tones.danger.border
            : isGhost
                ? 'transparent'
                : tokens.borderStrong;
    const textColor = isPrimary
        ? tokens.onAccent
        : isDanger
            ? tokens.tones.danger.fg
            : tokens.theme.colors.text;
    const iconColor = isPrimary
        ? tokens.onAccent
        : isDanger
            ? tokens.tones.danger.fg
            : tokens.theme.colors.textSecondary;

    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            disabled={disabled || loading}
            onPress={onPress}
            style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 5,
                minHeight: size === 'sm' ? 28 : 34,
                paddingHorizontal: size === 'sm' ? 10 : 12,
                paddingVertical: size === 'sm' ? 4 : 6,
                borderRadius: tokens.radius.control,
                borderWidth: isGhost ? 0 : 1,
                borderColor,
                backgroundColor: bg,
                opacity: disabled || loading ? 0.5 : pressed ? 0.78 : 1,
                flexShrink: 0,
            })}
        >
            {loading ? (
                <ActivityIndicator size="small" color={textColor} />
            ) : icon ? (
                <Ionicons name={icon} size={size === 'sm' ? 13 : 14} color={iconColor} />
            ) : null}
            <Text
                numberOfLines={1}
                style={{
                    fontSize: size === 'sm' ? 12 : 12.5,
                    lineHeight: 16,
                    color: textColor,
                    ...Typography.default('semiBold'),
                    ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
                }}
            >
                {label}
            </Text>
        </Pressable>
    );
});

export const SettingsCard = React.memo(function SettingsCard({
    children,
    style,
    padded = true,
    testID,
}: {
    children: React.ReactNode;
    style?: StyleProp<ViewStyle>;
    padded?: boolean;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    return (
        <View
            testID={testID}
            style={[
                {
                    borderRadius: tokens.radius.card,
                    borderWidth: 1,
                    borderColor: tokens.border,
                    backgroundColor: tokens.cardBg,
                    ...(padded ? { padding: 14, gap: 10 } : {}),
                    overflow: 'hidden',
                },
                style,
            ]}
        >
            {children}
        </View>
    );
});

export const SettingsBanner = React.memo(function SettingsBanner({
    tone = 'neutral',
    icon,
    title,
    message,
    action,
    testID,
}: {
    tone?: SettingsTone;
    icon?: keyof typeof Ionicons.glyphMap;
    title?: string;
    message: string;
    action?: React.ReactNode;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    const palette = tokens.tones[tone];
    return (
        <View
            testID={testID}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderRadius: 11,
                borderWidth: 1,
                borderColor: palette.border,
                backgroundColor: palette.bg,
            }}
        >
            {icon ? <Ionicons name={icon} size={16} color={palette.fg} style={{ flexShrink: 0 }} /> : null}
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                {title ? (
                    <Text style={{ fontSize: 12.5, lineHeight: 17, color: tokens.theme.colors.text, ...Typography.default('semiBold') }}>
                        {title}
                    </Text>
                ) : null}
                <Text style={{ fontSize: 12, lineHeight: 17, color: tone === 'danger' ? palette.fg : tokens.theme.colors.textSecondary }}>
                    {message}
                </Text>
            </View>
            {action}
        </View>
    );
});

export function formatMachineRoleLabel(role: MachineDeviceRole | undefined, zh: boolean): string {
    if (role === 'work') return zh ? '工作机' : 'Work';
    if (role === 'shared') return zh ? '共用' : 'Shared';
    return zh ? '个人机' : 'Personal';
}

export function machineRoleTone(role: MachineDeviceRole | undefined): SettingsTone {
    if (role === 'shared') return 'success';
    if (role === 'work') return 'accent';
    return 'neutral';
}

export function machineRoleIcon(role: MachineDeviceRole | undefined): keyof typeof Ionicons.glyphMap {
    if (role === 'shared') return 'people-outline';
    if (role === 'work') return 'briefcase-outline';
    return 'person-outline';
}

export function isPortableRole(role: MachineDeviceRole | undefined): boolean {
    return role === 'work' || role === 'shared';
}
