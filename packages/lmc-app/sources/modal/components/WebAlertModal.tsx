import { Text } from '@/components/StyledText';
import { dialogAppearance, dialogButtonTokens } from './dialogAppearance';
import React from 'react';
import { Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BaseModal } from './BaseModal';
import { AlertModalConfig, ConfirmModalConfig } from '../types';
import { Typography } from '@/constants/Typography';
import { StyleSheet } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { MobileGlassSurface } from '@/components/MobileGlass';
import { t } from '@/text';

interface WebAlertModalProps {
    config: AlertModalConfig | ConfirmModalConfig;
    onClose: () => void;
    onConfirm?: (value: boolean) => void;
}

export function WebAlertModal({ config, onClose, onConfirm }: WebAlertModalProps) {
    const { theme } = useUnistyles();
    const isConfirm = config.type === 'confirm';
    
    const handleButtonPress = (buttonIndex: number) => {
        if (isConfirm && onConfirm) {
            onConfirm(buttonIndex === 1);
        } else if (!isConfirm && config.buttons?.[buttonIndex]?.onPress) {
            config.buttons[buttonIndex].onPress!();
        }
        onClose();
    };

    const buttons = isConfirm
        ? [
            { text: config.cancelText || t('common.cancel'), style: 'cancel' as const },
            { text: config.confirmText || t('common.ok'), style: config.destructive ? 'destructive' as const : 'default' as const }
        ]
        : config.buttons || [{ text: t('common.ok'), style: 'default' as const }];

    const appearance = dialogAppearance(theme);
    const buttonTokens = dialogButtonTokens(theme);
    const styles = StyleSheet.create({
        container: {
            backgroundColor: Platform.select({
                web: theme.colors.surface,
                ios: theme.colors.glass.overlay,
                android: theme.colors.glass.backgroundStrong,
                default: theme.colors.surface,
            }),
            borderRadius: 14,
            width: 270,
            overflow: 'hidden',
            borderWidth: Platform.OS === 'web' ? 0 : StyleSheet.hairlineWidth,
            borderColor: theme.colors.glass.border,
            shadowColor: theme.colors.shadow.color,
            shadowOffset: {
                width: 0,
                height: 2
            },
            shadowOpacity: 0.25,
            shadowRadius: 4,
            elevation: 5,
            ...appearance.container
        },
        content: {
            paddingHorizontal: 16,
            paddingTop: 20,
            paddingBottom: 16,
            alignItems: 'center',
            ...appearance.content
        },
        title: {
            fontSize: 17,
            textAlign: 'center',
            color: theme.colors.text,
            marginBottom: 4,
            ...appearance.title
        },
        message: {
            fontSize: 13,
            textAlign: 'center',
            color: theme.colors.text,
            marginTop: 4,
            lineHeight: 19.5,
            ...appearance.message
        },
        buttonContainer: {
            flexDirection: 'row',
            justifyContent: 'flex-end',
            alignItems: 'center',
            paddingHorizontal: 16,
            paddingBottom: 16,
            gap: 10,
            ...appearance.buttonContainer
        },
        button: {
            ...buttonTokens.baseButton,
            ...appearance.button
        },
        cancelButton: {
            ...buttonTokens.cancelButton,
        },
        primaryButton: {
            ...buttonTokens.primaryButton,
        },
        buttonPressed: {
            opacity: 0.84,
        },
        buttonSeparator: {
            display: 'none',
            ...appearance.buttonSeparator
        },
        buttonText: {
            ...buttonTokens.text,
            ...appearance.buttonText
        },
    });

    return (
        <BaseModal visible={true} onClose={onClose} closeOnBackdrop={false}>
            <MobileGlassSurface
                enabled={Platform.OS !== 'web'}
                nativeEffect
                glassEffectStyle="regular"
                intensity={88}
                tintColor={theme.colors.glass.overlayTint}
                style={styles.container}
            >
                <View style={styles.content}>
                    <Text selectable style={[styles.title, Typography.default('semiBold')]}>
                        {config.title}
                    </Text>
                    {config.message && (
                        <Text selectable style={[styles.message, Typography.default()]}>
                            {config.message}
                        </Text>
                    )}
                </View>
                
                <View style={styles.buttonContainer}>
                    {buttons.map((button, index) => {
                        const isCancel = buttons.length > 1 && button.style === 'cancel';
                        return (
                            <React.Fragment key={index}>
                                {index > 0 && <View style={styles.buttonSeparator} />}
                                <Pressable
                                    accessibilityRole="button"
                                    style={({ pressed }) => [
                                        styles.button,
                                        isCancel ? styles.cancelButton : styles.primaryButton,
                                        pressed && styles.buttonPressed,
                                    ]}
                                    onPress={() => handleButtonPress(index)}
                                >
                                    <Text
                                        numberOfLines={1}
                                        style={[
                                            styles.buttonText,
                                            Typography.default('semiBold'),
                                        ]}
                                    >
                                        {button.text}
                                    </Text>
                                </Pressable>
                            </React.Fragment>
                        );
                    })}
                </View>
            </MobileGlassSurface>
        </BaseModal>
    );
}
