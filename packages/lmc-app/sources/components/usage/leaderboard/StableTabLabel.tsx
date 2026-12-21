import * as React from 'react';
import { View, type StyleProp, type TextStyle } from 'react-native';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';

/**
 * A tab or chip label that turns semibold when selected without changing width: unseen copies in
 * both weights always hold the wider measure, so neighbours and the sliding thumb stay put.
 * Both, because in some fonts the regular weight is the wider one for some labels.
 */
export function StableTabLabel({ label, active, color, style }: {
    label: string;
    active: boolean;
    color: string;
    style: StyleProp<TextStyle>;
}) {
    return (
        <View style={{ alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <Text numberOfLines={1} style={[style, { color }, active ? SEMIBOLD : REGULAR]}>{label}</Text>
            {[REGULAR, SEMIBOLD].map((weight, index) => (
                <Text
                    key={index}
                    aria-hidden
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    numberOfLines={1}
                    style={[style, weight, { height: 0, opacity: 0, userSelect: 'none' }]}
                >
                    {label}
                </Text>
            ))}
        </View>
    );
}

const REGULAR = Typography.default() as TextStyle;
const SEMIBOLD = Typography.default('semiBold') as TextStyle;
