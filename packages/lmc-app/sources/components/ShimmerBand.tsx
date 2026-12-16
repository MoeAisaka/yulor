import * as React from 'react';
import type { StyleProp, TextStyle } from 'react-native';
import { Platform, View } from 'react-native';

import { Text } from '@/components/StyledText';

/**
 * A gleam that crosses one line of text using nothing but transforms.
 *
 * A soft-edged window slides over the line while its content slides back by the
 * same amount, so the brighter glyphs stay exactly on top of the real ones and
 * only the lit part moves. The browser composites both layers; moving a
 * `background-clip: text` gradient repaints the glyphs on every frame.
 *
 * Put it after the text inside a `position: relative` box. The copy lives in an
 * attribute, so search, selection and screen readers still see the line once.
 * Motion rules, timing and the reduced-motion fallback are in theme.css.
 */
export const ShimmerBand = React.memo(function ShimmerBand({ kind, text, style, color }: {
    kind: 'title' | 'worker';
    text: string;
    /** The same text style as the line underneath. */
    style?: StyleProp<TextStyle>;
    /** Colour at the crest; the worker gleam takes its colour from theme.css. */
    color?: string;
}) {
    if (Platform.OS !== 'web') return null;
    return (
        // The outer box clips: the window travels past both ends of the line, and
        // without this a scrolling ancestor would grow a horizontal scrollbar.
        <View aria-hidden pointerEvents="none" {...({ dataSet: { lmcShimmer: 'true' } } as object)}>
            <View {...({ dataSet: { lmcShimmerBand: kind } } as object)}>
                <Text numberOfLines={1} {...({ dataSet: { lmcShimmerCopy: text } } as object)} style={[style, { width: '100%' }, color ? { color } : null]} />
            </View>
        </View>
    );
});
