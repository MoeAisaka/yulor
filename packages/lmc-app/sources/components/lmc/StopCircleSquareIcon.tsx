import * as React from 'react';
import { View } from 'react-native';

/** Refined crimson stop fill matching the filled circular Send button language. */
export const STOP_BUTTON_RED = '#E5484D';

/**
 * Crisp solid rounded-square stop glyph placed directly inside a circular stop
 * button (no nested double ring).
 */
export const StopSquareGlyph = React.memo(function StopSquareGlyph({
    size = 10,
    color = '#FFFFFF',
}: {
    size?: number;
    color?: string;
}) {
    const radius = Math.max(2, Math.round(size * 0.25 * 10) / 10);
    return (
        <View
            style={{
                width: size,
                height: size,
                borderRadius: radius,
                backgroundColor: color,
            }}
        />
    );
});
