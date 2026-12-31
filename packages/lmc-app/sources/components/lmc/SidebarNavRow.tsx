import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useShellTheme } from './shellSkinContext';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { NavCountBadge, NavDot } from './NavBadge';

/** One destination in the open sidebar; the rail shows the same ones as icons. */
export const SidebarNavRow = React.memo(function SidebarNavRow({ testID, icon, label, accessibilityLabel, active = false, count = 0, dot, onPress }: {
    testID: string;
    icon: keyof typeof Ionicons.glyphMap;
    label: string;
    /** The label with its state in words, for screen readers. */
    accessibilityLabel?: string;
    active?: boolean;
    count?: number;
    dot?: 'accent' | 'success' | null;
    onPress: () => void;
}) {
    const theme = useShellTheme('sidebar');
    const accent = uiTones(theme).accent;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel ?? label}
            accessibilityState={{ selected: active }}
            onPress={() => onPress()}
            style={({ pressed }) => ({
                height: 36, borderRadius: 10, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 10,
                backgroundColor: active ? accent.bg : 'transparent', opacity: pressed ? 0.7 : 1,
            })}
        >
            <View style={{ width: 20, alignItems: 'center' }}><Ionicons name={icon} size={18} color={active ? accent.fg : theme.colors.textSecondary} /></View>
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, color: active ? accent.fg : theme.colors.text, ...Typography.default(active ? 'semiBold' : 'regular') }}>{label}</Text>
            {count > 0 ? <NavCountBadge testID={`${testID}-badge`} count={count} /> : dot ? <NavDot testID={`${testID}-dot`} tone={dot} inline /> : null}
        </Pressable>
    );
});
