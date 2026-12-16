import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { touchTarget, uiFont, uiHeight, uiRadius, uiSpace, uiTones } from '@/components/ui/tokens';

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
        // The padding adds up to the same 40px on one line, and keeps the edges clear when controls wrap.
        <View style={[{ minHeight: PANE_TOOLBAR_HEIGHT, paddingVertical: (PANE_TOOLBAR_HEIGHT - PANE_CONTROL_SIZE) / 2, flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }, style]}>
            {children}
        </View>
    );
}

export function PaneIconButton({ icon, label, onPress, disabled = false, size = 15, testID, expanded, color }: {
    icon: keyof typeof Ionicons.glyphMap;
    label: string;
    onPress: () => void;
    disabled?: boolean;
    size?: number;
    testID?: string;
    /** For buttons that open something in place. */
    expanded?: boolean;
    color?: string;
}) {
    const { theme } = useUnistyles();
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled, expanded }}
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
                backgroundColor: expanded ? uiTones(theme).neutral.bg : 'transparent',
                opacity: disabled ? 0.4 : 1,
            }}
        >
            <Ionicons name={icon} size={size} color={color ?? theme.colors.textSecondary} />
        </Pressable>
    );
}
