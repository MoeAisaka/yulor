import * as React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { RoleProfile } from '@/sync/apiAccounts';
import { useSettingsTokens } from './settings/settingsPrimitives';

/** A member's role, tinted by the profile's tone. Unlike SettingsBadge it shrinks, so a long name never pushes the member's out. */
export function RoleProfileBadge({ profile, testID, maxWidth = 160 }: {
    profile: Pick<RoleProfile, 'name' | 'tone'>;
    testID?: string;
    /** Wider where the badge has the row to itself. */
    maxWidth?: number;
}) {
    const tokens = useSettingsTokens();
    const palette = tokens.tones[profile.tone ?? 'accent'];
    return (
        <View
            testID={testID}
            style={{
                flexShrink: 1,
                minWidth: 0,
                maxWidth,
                paddingHorizontal: 8,
                paddingVertical: 1,
                borderRadius: tokens.radius.pill,
                borderWidth: 1,
                borderColor: palette.border,
                backgroundColor: palette.bg,
            }}
        >
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: palette.fg, ...Typography.default('semiBold') }}>
                {profile.name}
            </Text>
        </View>
    );
}
