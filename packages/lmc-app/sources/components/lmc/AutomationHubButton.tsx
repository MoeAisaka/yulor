import * as React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { touchTarget, uiRadius } from '@/components/ui/tokens';
import { useAutomationAttention } from './automationHub';
import { NavCountBadge, NavDot } from './NavBadge';

/** Electronic employees, missions, routines and reviews behind one button in the phone drawer's header. */
export const AutomationHubButton = React.memo(function AutomationHubButton({ testID, onOpen, size, rowGap, style }: {
    testID: string;
    onOpen: () => void;
    /** Drawn size of the header's square buttons and the gap between them, for the touch area. */
    size: number;
    rowGap: number;
    style: StyleProp<ViewStyle>;
}) {
    const { theme } = useUnistyles();
    const { count, activeCrewCount, label } = useAutomationAttention();
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            tooltip={label}
            onPress={() => onOpen()}
            {...touchTarget(size, rowGap)}
            style={({ pressed }) => [style, { position: 'relative', borderRadius: uiRadius.control, opacity: pressed ? 0.6 : 0.85 }]}
        >
            <Ionicons name="rocket-outline" size={17} color={theme.colors.textSecondary} />
            {count > 0 ? <NavCountBadge testID={`${testID}-pending`} count={count} corner /> : activeCrewCount > 0 ? <NavDot testID={`${testID}-running`} tone="success" /> : null}
        </Pressable>
    );
});
