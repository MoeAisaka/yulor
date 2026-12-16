import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { uiFont, uiSpace } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';

/** The one way the new-session screen says the chosen device cannot run anything right now. */
export const OfflineNotice = React.memo(function OfflineNotice({ title, hint }: { title: string; hint: string }) {
    const { theme } = useUnistyles();
    return (
        <View testID="offline-notice" accessibilityLiveRegion="polite" style={styles.container}>
            <Ionicons name="cloud-offline-outline" size={14} color={theme.colors.textSecondary} style={styles.icon} />
            <View style={styles.body}>
                <Text style={styles.title}>{title}</Text>
                <Text style={styles.hint}>{hint}</Text>
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    container: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: uiSpace.sm,
        paddingHorizontal: uiSpace.md,
        paddingVertical: uiSpace.sm,
    },
    icon: { marginTop: 3 },
    body: { flex: 1, minWidth: 0 },
    title: { ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') },
    hint: { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() },
}));
