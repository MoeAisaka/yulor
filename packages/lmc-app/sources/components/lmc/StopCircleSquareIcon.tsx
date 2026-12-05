import * as React from 'react';
import { View } from 'react-native';

/**
 * Minimal icon-only stop glyph: a crisp circular outer ring with a solid
 * rounded square centered inside (shared across composer and Living Desk cards).
 */
export const StopCircleSquareIcon = React.memo(function StopCircleSquareIcon({
    size = 18,
    color,
    ringWidth = 1.6,
}: {
    size?: number;
    color: string;
    ringWidth?: number;
}) {
    const squareSize = Math.max(5, Math.round(size * 0.36));
    const squareRadius = Math.max(1.5, Math.round(squareSize * 0.24 * 10) / 10);
    return (
        <View
            style={{
                width: size,
                height: size,
                borderRadius: size / 2,
                borderWidth: ringWidth,
                borderColor: color,
                alignItems: 'center',
                justifyContent: 'center',
            }}
        >
            <View
                style={{
                    width: squareSize,
                    height: squareSize,
                    borderRadius: squareRadius,
                    backgroundColor: color,
                }}
            />
        </View>
    );
});
