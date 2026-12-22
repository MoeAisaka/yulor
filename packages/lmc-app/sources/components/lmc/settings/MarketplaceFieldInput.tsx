import * as React from 'react';
import { Platform, TextInput, View, type TextInputProps } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { uiFont, uiRadius, uiSpace } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '../lmcColors';

/** A labelled text input of the marketplace dialogs. */
export function FieldInput({ label, hint, style, ...props }: TextInputProps & { label: string; hint?: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: uiSpace.sm }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
                {hint ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
            </View>
            <TextInput
                accessibilityLabel={label}
                placeholderTextColor={colors.tertiary}
                {...props}
                style={[{
                    paddingHorizontal: uiSpace.md, paddingVertical: uiSpace.sm, borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider,
                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : theme.colors.surfaceHigh, color: theme.colors.text, fontSize: uiFont.bodySm.fontSize, ...Typography.default(),
                    ...(props.multiline ? { textAlignVertical: 'top' as const } : {}),
                    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}),
                }, style]}
            />
        </View>
    );
}
