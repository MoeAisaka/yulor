import * as React from 'react';
import { View, type StyleProp, type TextStyle } from 'react-native';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';

export type StableTabWeight = 'regular' | 'medium' | 'semiBold' | 'bold';

function resolveWeightStyle(weight: StableTabWeight): TextStyle {
    switch (weight) {
        case 'regular':
            return Typography.default() as TextStyle;
        case 'medium':
            return { ...(Typography.default() as TextStyle), fontWeight: '500' };
        case 'semiBold':
            return Typography.default('semiBold') as TextStyle;
        case 'bold':
            return { ...(Typography.default('semiBold') as TextStyle), fontWeight: '700' };
    }
}

const WEIGHT_STYLES: Record<StableTabWeight, TextStyle> = {
    regular: resolveWeightStyle('regular'),
    medium: resolveWeightStyle('medium'),
    semiBold: resolveWeightStyle('semiBold'),
    bold: resolveWeightStyle('bold'),
};

const FIT: TextStyle = { maxWidth: '100%' };

/**
 * A tab, filter pill, or chip label that changes font weight when selected without shifting width.
 * Zero-height hidden copies in both inactive and active weights reserve the wider measure at all
 * times (some glyphs are wider in regular weight than semibold in system fonts), keeping sibling
 * chips and sliding thumbs completely stationary on toggle.
 *
 * `truncate` is for a label that may be longer than its tab, such as a file name: the label gives way
 * and ends in an ellipsis, and the hidden copies never ask for more room than it has.
 */
export function StableTabLabel({
    label,
    active,
    color,
    style,
    inactiveWeight = 'regular',
    activeWeight = 'semiBold',
    align = 'center',
    truncate = false,
}: {
    label: string;
    active: boolean;
    color?: string;
    style?: StyleProp<TextStyle>;
    inactiveWeight?: StableTabWeight;
    activeWeight?: StableTabWeight;
    align?: 'center' | 'flex-start';
    truncate?: boolean;
}) {
    const inactiveStyle = WEIGHT_STYLES[inactiveWeight];
    const activeStyle = WEIGHT_STYLES[activeWeight];
    const fit = truncate ? FIT : undefined;
    const colorStyle = color !== undefined ? { color } : undefined;
    return (
        <View style={[{ alignItems: align, justifyContent: 'center' }, truncate ? { flexShrink: 1, minWidth: 0, maxWidth: '100%' } : { flexShrink: 0 }]}>
            <Text numberOfLines={1} ellipsizeMode={truncate ? 'tail' : undefined} style={[style, colorStyle, active ? activeStyle : inactiveStyle, fit]}>{label}</Text>
            {[inactiveStyle, activeStyle].map((weight, index) => (
                <Text
                    key={index}
                    aria-hidden
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    numberOfLines={1}
                    style={[style, weight, { height: 0, opacity: 0, userSelect: 'none' }, fit]}
                >
                    {label}
                </Text>
            ))}
        </View>
    );
}
