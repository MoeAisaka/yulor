import React from 'react';
import { Platform, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/StyledText';
import { lmcElevation, touchTarget, uiDialog } from '@/components/ui/tokens';
import { useSettingsNavigation } from './settings/settingsNavigation';
import { t } from '@/text';

/** Auxiliary tasks keep the underlying workspace mounted and its scroll position intact. */
export function UtilityDialog({ title, onClose, headerRight, children, maxWidth = uiDialog.workspaceWidth, fitContent = false, testID }: {
    title: string; onClose?: () => void; headerRight?: React.ReactNode; children: React.ReactNode; maxWidth?: number; fitContent?: boolean; testID?: string;
}) {
    const settingsNav = useSettingsNavigation();
    const { theme } = useUnistyles();
    const { width, height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    if (settingsNav?.isEmbeddedInSettings) {
        return <View testID={testID} style={{ flex: 1, minHeight: 0 }}>{children}</View>;
    }
    const maxDialogHeight = Math.min(860, (height - insets.top - insets.bottom) * 0.9);
    return <View testID={testID} {...(Platform.OS === 'web' ? { dataSet: { lmcDialog: 'true' } } : {})} style={{ width: Math.min(maxWidth, Math.max(0, width - insets.left - insets.right - 24)),
        ...(fitContent ? { maxHeight: maxDialogHeight } : { height: maxDialogHeight }), borderRadius: 16,
        overflow: 'hidden', backgroundColor: theme.colors.surface, borderWidth: 1,
        borderColor: theme.colors.divider, ...lmcElevation(theme, 3) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 20, paddingRight: 8,
            minHeight: 52, borderBottomWidth: 1, borderBottomColor: theme.colors.divider }}>
            <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, fontSize: 16, lineHeight: 24, fontWeight: '600', letterSpacing: -0.1, color: theme.colors.text }}>{title}</Text>
            {headerRight ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>{headerRight}</View> : null}
            <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.dialogs.closeDialog', { title })} onPress={onClose} {...touchTarget(36)}
                style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? theme.colors.surfaceHigh : 'transparent' })}>
                <Ionicons name="close" size={20} color={theme.colors.textSecondary} />
            </Pressable>
        </View>
        <View style={fitContent ? { flexShrink: 1, minHeight: 0 } : { flex: 1, minHeight: 0 }}>{children}</View>
    </View>;
}
