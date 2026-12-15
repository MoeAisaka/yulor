import * as React from 'react';
import { View, type ViewStyle } from 'react-native';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { YulorTierId } from '@/utils/lmc/yulorTier';
import { useSettingsTokens } from './settings/settingsPrimitives';
import { inkSurfaceStyle, tierBadgeVisual } from './yulorTierVisuals';

/** Non-interactive tier mark for member rows: the same architectural micro-typography as the sidebar badge. */
export const YulorTierMicroBadge = React.memo(function YulorTierMicroBadge({
    tier,
    label,
    testID,
}: {
    tier: YulorTierId;
    label: string;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    const visual = tierBadgeVisual(tier, tokens.dark ? 'dark' : 'light');
    return (
        <View
            testID={testID}
            accessibilityLabel={label}
            style={{
                height: 20,
                flexDirection: 'row',
                alignItems: 'center',
                paddingHorizontal: 7,
                borderRadius: tokens.radius.pill,
                borderWidth: 1,
                flexShrink: 1,
                minWidth: 0,
                ...(inkSurfaceStyle(visual) as ViewStyle),
            }}
        >
            <Text
                numberOfLines={1}
                style={{ fontSize: 10.5, lineHeight: 14, letterSpacing: 0.4, color: visual.fg, flexShrink: 1, ...Typography.default('semiBold') }}
            >
                {label}
            </Text>
        </View>
    );
});
