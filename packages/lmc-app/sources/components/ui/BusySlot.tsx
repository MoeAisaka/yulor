import * as React from 'react';
import { ActivityIndicator, Platform, View, type ColorValue, type StyleProp, type ViewStyle } from 'react-native';

/**
 * Button content that turns into a spinner without changing the button's size. The idle content
 * stays in place, invisible, and the spinner is laid over it: a spinner put in its place would be
 * 20px against a 14 to 16px icon, or far narrower than a label, and the button would jump.
 *
 * Hidden text also keeps naming the button for screen readers.
 */
export function BusySlot({ busy, color, size = 16, gap, style, children }: {
    busy: boolean;
    color?: ColorValue;
    /** Drawn size of the spinner; it never affects layout. */
    size?: number;
    /** Between several children, such as an icon and its label. */
    gap?: number;
    style?: StyleProp<ViewStyle>;
    children: React.ReactNode;
}) {
    return (
        <View style={[{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }, style]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', flexShrink: 1, minWidth: 0, gap, opacity: busy ? 0 : 1 }}>{children}</View>
            {busy ? (
                <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' }}>
                    {/* iOS draws its own fixed sizes only. */}
                    <ActivityIndicator size={Platform.OS === 'ios' ? 'small' : size} color={color} />
                </View>
            ) : null}
        </View>
    );
}
