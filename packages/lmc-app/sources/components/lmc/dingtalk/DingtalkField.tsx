import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Text } from '@/components/StyledText';
import { uiSettingsFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';

/** Labelled form field shared by the DingTalk admin cards. An error takes the place of the hint. */
export function Field({ label, hint, error, style, children }: {
    label: string;
    hint?: string;
    error?: string;
    style?: StyleProp<ViewStyle>;
    children: React.ReactNode;
}) {
    const tokens = useSettingsTokens();
    const note = error || hint;
    return (
        <View style={[{ gap: 6 }, style]}>
            <Text style={{ ...uiSettingsFont.body, color: tokens.theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
            {children}
            {note ? (
                <Text style={{ ...uiSettingsFont.meta, color: error ? tokens.tones.danger.fg : tokens.theme.colors.textSecondary }}>{note}</Text>
            ) : null}
        </View>
    );
}

export function useFieldInputStyle() {
    const tokens = useSettingsTokens();
    return {
        borderWidth: 1,
        borderColor: tokens.borderStrong,
        borderRadius: tokens.radius.control,
        backgroundColor: tokens.inputBg,
        paddingHorizontal: 12,
        paddingVertical: 9,
        fontSize: uiSettingsFont.item.fontSize,
        color: tokens.theme.colors.text,
        minWidth: 0,
        width: '100%',
    } as const;
}
