import React from 'react';
import type { StyleProp, TextStyle } from 'react-native';
import { StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { ShimmerBand } from '@/components/ShimmerBand';
import { Text } from '@/components/StyledText';

export interface ShimmerTextProps {
    text: string;
    style?: StyleProp<TextStyle>;
    baseColor: string;
    highlightColor: string;
}

/** On web the highlight is a composited band over plain text; native masks a gradient instead. */
export const ShimmerText = React.memo(({
    text,
    style,
    baseColor,
    highlightColor,
}: ShimmerTextProps) => {
    const reduceMotion = useReducedMotion();

    return (
        <View style={styles.container}>
            <Text style={[style, { color: baseColor }]} numberOfLines={1}>{text}</Text>
            {!reduceMotion && <ShimmerBand kind="title" text={text} style={style} color={highlightColor} />}
        </View>
    );
});

const styles = StyleSheet.create({
    container: {
        alignSelf: 'flex-start',
        maxWidth: '100%',
    },
});
