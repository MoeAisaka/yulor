import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { lmcColors, uiTones } from '@/components/ui/tokens';
import { t } from '@/text';

/** Autopilot in the composer's action row: tinted while a mission runs here, a dot when it needs approval. */
export function ComposerAutopilotButton({ active, pendingApproval, onPress, style }: {
    active?: boolean;
    pendingApproval?: boolean;
    onPress: () => void;
    style: StyleProp<ViewStyle>;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const label = pendingApproval
        ? `${t('lmc.missions.composerButton')} · ${t('lmc.missions.statusAwaitingApproval')}`
        : t('lmc.missions.composerButton');
    return (
        <Pressable
            testID="composer-autopilot-button"
            interaction="control"
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: Boolean(active) }}
            tooltip={label}
            hitSlop={6}
            onPress={onPress}
            style={[style, { borderRadius: 999, position: 'relative' }, active && { backgroundColor: colors.brandSoft }]}
        >
            <Ionicons name={active ? 'rocket' : 'rocket-outline'} size={15} color={active ? colors.brandInk : theme.colors.textSecondary} />
            {pendingApproval ? (
                <View
                    testID="composer-autopilot-pending"
                    pointerEvents="none"
                    style={{ position: 'absolute', top: 0, right: 0, width: 8, height: 8, borderRadius: 999, backgroundColor: uiTones(theme).danger.fg }}
                />
            ) : null}
        </Pressable>
    );
}
