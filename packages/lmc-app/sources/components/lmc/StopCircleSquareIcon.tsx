import * as React from 'react';
import { View } from 'react-native';

/** Refined crimson stop glyph color for the inner rounded square. */
export const STOP_BUTTON_RED = '#E5484D';

/** Clean white circular button surface so the red inner square stands out crisply. */
export const STOP_BUTTON_BG = '#FFFFFF';

/** Neutral grey outer ring border for the single-circle stop button. */
export const STOP_BUTTON_BORDER_LIGHT = '#B8B8BE';
export const STOP_BUTTON_BORDER_DARK = '#8E8E93';
export const STOP_BUTTON_BORDER_WIDTH = 1.5;

/**
 * Crisp solid rounded-square stop glyph placed directly inside a single white
 * circular stop button with a grey border (no nested double ring).
 */
export const StopSquareGlyph = React.memo(function StopSquareGlyph({
    size = 10,
    color = STOP_BUTTON_RED,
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
