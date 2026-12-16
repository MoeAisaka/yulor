import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { touchTarget, uiFont, uiHeight, uiRadius, uiSpace } from '@/components/ui/tokens';

/** Browser and preview panes share one toolbar: 40px rows holding 28px controls. */
export const PANE_TOOLBAR_HEIGHT = uiHeight.lg;
export const PANE_CONTROL_SIZE = uiHeight.sm;
export const PANE_CONTROL_GAP = uiSpace.xs;

/** Frame for text buttons and fields that sit in a toolbar row. */
export const paneControlFrame = {
    height: PANE_CONTROL_SIZE,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: uiSpace.xs,
    paddingHorizontal: uiSpace.sm,
    borderRadius: uiRadius.control,
} satisfies ViewStyle;

export const paneControlText = uiFont.caption;

/** Touch props for any 28px control packed into a toolbar row. */
export const paneControlTouch = touchTarget(PANE_CONTROL_SIZE, PANE_CONTROL_GAP);

export function PaneToolbarRow({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
    return (
        <View style={[{ minHeight: PANE_TOOLBAR_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }, style]}>
            {children}
        </View>
    );
}

export function PaneIconButton({ icon, label, onPress, disabled = false, size = 15, testID }: {
    icon: keyof typeof Ionicons.glyphMap;
    label: string;
    onPress: () => void;
    disabled?: boolean;
    size?: number;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled }}
            tooltip={label}
            disabled={disabled}
            {...paneControlTouch}
            onPress={onPress}
            style={{
                width: PANE_CONTROL_SIZE,
                height: PANE_CONTROL_SIZE,
                borderRadius: uiRadius.control,
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                opacity: disabled ? 0.4 : 1,
            }}
        >
            <Ionicons name={icon} size={size} color={theme.colors.textSecondary} />
        </Pressable>
    );
}
