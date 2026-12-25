import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { lmcColors, uiDangerSolid, uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { formatNavCount } from './automationHub';

/** How many things wait; `corner` pins it to the top right of an icon button. */
export const NavCountBadge = React.memo(function NavCountBadge({ count, corner, testID }: { count: number; corner?: boolean; testID?: string }) {
    const { theme } = useUnistyles();
    const danger = uiDangerSolid(theme);
    return (
        <View
            testID={testID}
            pointerEvents="none"
            style={{
                minWidth: 16, height: 16, paddingHorizontal: 4, borderRadius: uiRadius.pill, alignItems: 'center', justifyContent: 'center', backgroundColor: danger.bg,
                ...(corner ? { position: 'absolute', top: 0, right: 0 } : null),
            }}
        >
            <Text style={{ ...uiFont.micro, ...Typography.mono('semiBold'), color: danger.fg }}>{formatNavCount(count)}</Text>
        </View>
    );
});

/** Something is new or running, without a figure. */
export const NavDot = React.memo(function NavDot({ tone, inline, testID }: { tone: 'accent' | 'success'; inline?: boolean; testID?: string }) {
    const { theme } = useUnistyles();
    return (
        <View
            testID={testID}
            pointerEvents="none"
            style={{
                width: 7, height: 7, borderRadius: uiRadius.pill, backgroundColor: tone === 'accent' ? lmcColors(theme).brand : uiTones(theme).success.fg,
                ...(inline ? null : { position: 'absolute', top: 6, right: 6 }),
            }}
        />
    );
});
