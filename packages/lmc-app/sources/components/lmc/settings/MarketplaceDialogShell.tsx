import * as React from 'react';
import { Modal as RNModal, Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcElevation, lmcSurfaceBorder } from '../elevation';

const ZERO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
const stopWebModalPropagation = (e: { stopPropagation: () => void }) => e.stopPropagation();
const webModalEventHandlers = Platform.OS === 'web'
    ? { onClick: stopWebModalPropagation, onPointerDown: stopWebModalPropagation, onTouchStart: stopWebModalPropagation }
    : {};
let resolvedUseSafeAreaInsets: (() => { top: number; right: number; bottom: number; left: number }) | null = null;
try {
    const mod = require('react-native-safe-area-context') as {
        useSafeAreaInsets?: () => { top: number; right: number; bottom: number; left: number };
    };
    if (typeof mod?.useSafeAreaInsets === 'function') {
        resolvedUseSafeAreaInsets = mod.useSafeAreaInsets;
    }
} catch {
    resolvedUseSafeAreaInsets = null;
}

/** The dialog every marketplace overlay opens in. */
export function FloatingBlurShell({
    visible,
    title,
    subtitle,
    onClose,
    maxWidth = 540,
    testID,
    footer,
    scrollableBody = true,
    children,
}: {
    visible: boolean;
    title: string;
    subtitle?: string;
    onClose: () => void;
    maxWidth?: number;
    testID?: string;
    /** Stays below the scrolling content. */
    footer?: React.ReactNode;
    /** Off: the dialog takes its full height and the content scrolls its own panes. */
    scrollableBody?: boolean;
    children: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const { width, height } = useWindowDimensions();
    const insets = resolvedUseSafeAreaInsets ? resolvedUseSafeAreaInsets() : ZERO_INSETS;

    if (!visible) return null;

    const card = (
        <View
            testID={testID}
            style={{
                width: Math.min(maxWidth, Math.max(0, width - insets.left - insets.right - 28)),
                [scrollableBody ? 'maxHeight' : 'height']: Math.min(680, Math.max(0, height - insets.top - insets.bottom - 48)),
                borderRadius: 16,
                overflow: 'hidden',
                backgroundColor: theme.colors.surface,
                zIndex: 1,
                ...lmcSurfaceBorder(theme),
                ...lmcElevation(theme, 3),
            }}
        >
            <View
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    borderBottomWidth: 1,
                    borderBottomColor: theme.colors.divider,
                }}
            >
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontSize: 16, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') }}>
                        {title}
                    </Text>
                    {subtitle ? (
                        <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, marginTop: 2, ...Typography.default() }}>
                            {subtitle}
                        </Text>
                    ) : null}
                </View>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Close"
                    onPress={onClose}
                    style={({ pressed }) => ({
                        width: 32,
                        height: 32,
                        borderRadius: 16,
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: pressed ? 0.65 : 1,
                    })}
                >
                    <Ionicons name="close" size={19} color={theme.colors.text} />
                </Pressable>
            </View>
            {scrollableBody ? <ScrollView
                style={{ flexGrow: 0, flexShrink: 1, minHeight: 0 }}
                contentContainerStyle={{ padding: 16, gap: 12 }}
                keyboardShouldPersistTaps="handled"
            >
                {children}
            </ScrollView> : <View style={{ flex: 1, minHeight: 0 }}>{children}</View>}
            {footer ? (
                <View style={{ flexShrink: 0, gap: 10, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.colors.divider }}>{footer}</View>
            ) : null}
        </View>
    );

    // Render through RNModal on Web as well so nested Marketplace overlays join
    // react-native-web's activeModalStack and hand off ModalFocusTrap from parent
    // BaseModal (LmcSettingsDialog). Portaling directly to document.body left the
    // parent ModalFocusTrap active and yanked focus out of TextInputs on click.
    return (
        <RNModal
            visible={visible}
            transparent
            animationType={Platform.OS === 'web' ? 'none' : 'fade'}
            onRequestClose={onClose}
        >
            <View
                {...(webModalEventHandlers as any)}
                style={{
                    flex: 1,
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 16,
                    backgroundColor: theme.dark
                        ? (Platform.OS === 'web' ? 'rgba(6, 10, 18, 0.56)' : 'rgba(6, 10, 18, 0.68)')
                        : (Platform.OS === 'web' ? 'rgba(15, 23, 42, 0.36)' : 'rgba(15, 23, 42, 0.44)'),
                    ...(Platform.OS === 'web'
                        ? ({
                            pointerEvents: 'auto',
                            backdropFilter: 'blur(8px)',
                            WebkitBackdropFilter: 'blur(8px)',
                        } as any)
                        : {}),
                }}
            >
                <Pressable
                    interaction="none"
                    accessible={false}
                    focusable={false}
                    {...(Platform.OS === 'web' ? ({ tabIndex: -1 } as any) : {})}
                    onPress={onClose}
                    style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
                />
                {card}
            </View>
        </RNModal>
    );
}
