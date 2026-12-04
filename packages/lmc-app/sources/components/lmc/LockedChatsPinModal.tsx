import * as React from 'react';
import { Platform, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { storage } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { UtilityDialog } from './UtilityDialog';
import { lmcColors } from './lmcColors';
import { dialogButtonTokens } from '@/modal/components/dialogAppearance';
import { hashLockPin, isValidLockPin, useLockedChatsStore, verifyLockPin } from '@/utils/lmc/lockedChats';

export interface LockedChatsPinModalProps {
    mode: 'setup' | 'verify';
    onSuccess?: () => void;
    onClose?: () => void;
}

export const LockedChatsPinModal = React.memo(function LockedChatsPinModal({
    mode,
    onSuccess,
    onClose,
}: LockedChatsPinModalProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [pin, setPin] = React.useState('');
    const [error, setError] = React.useState<string | null>(null);

    const handleSubmit = React.useCallback(() => {
        const cleaned = pin.trim();
        if (!isValidLockPin(cleaned)) {
            setError(t('lmc.workspace.lockedChatsPinInvalid'));
            return;
        }
        if (mode === 'setup') {
            const hash = hashLockPin(cleaned);
            sync.applySettings({ lockedChatsPinHash: hash });
            useLockedChatsStore.getState().unlock();
            onClose?.();
            onSuccess?.();
            return;
        }
        const storedHash = storage.getState().settings.lockedChatsPinHash;
        if (!verifyLockPin(cleaned, storedHash)) {
            setError(t('lmc.workspace.lockedChatsPinWrong'));
            setPin('');
            return;
        }
        useLockedChatsStore.getState().unlock();
        onClose?.();
        onSuccess?.();
    }, [pin, mode, onClose, onSuccess]);

    const title = mode === 'setup'
        ? t('lmc.workspace.lockedChatsSetPinTitle')
        : t('lmc.workspace.lockedChatsEnterPinTitle');
    const body = mode === 'setup'
        ? t('lmc.workspace.lockedChatsSetPinBody')
        : t('lmc.workspace.lockedChatsEnterPinBody');

    return (
        <UtilityDialog title={title} onClose={onClose} maxWidth={400} fitContent testID="locked-chats-pin-modal">
            <View style={{ padding: 20, gap: 14 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View
                        style={{
                            width: 36,
                            height: 36,
                            borderRadius: 10,
                            backgroundColor: colors.subtle,
                            alignItems: 'center',
                            justifyContent: 'center',
                        }}
                    >
                        <Ionicons name="lock-closed-outline" size={18} color={colors.brand} />
                    </View>
                    <Text style={{ flex: 1, fontSize: 13.5, lineHeight: 19, color: theme.colors.textSecondary, ...Typography.default() }}>
                        {body}
                    </Text>
                </View>

                <TextInput
                    testID="locked-chats-pin-input"
                    value={pin}
                    onChangeText={(text) => {
                        setError(null);
                        setPin(text.replace(/[^\d]/g, '').slice(0, 6));
                    }}
                    placeholder={t('lmc.workspace.lockedChatsPinPlaceholder')}
                    placeholderTextColor={colors.tertiary}
                    keyboardType="number-pad"
                    secureTextEntry
                    maxLength={6}
                    autoFocus
                    onSubmitEditing={handleSubmit}
                    style={{
                        height: 44,
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: error ? theme.colors.status.error : colors.border,
                        backgroundColor: theme.colors.surfaceHigh,
                        paddingHorizontal: 14,
                        fontSize: 18,
                        letterSpacing: 6,
                        textAlign: 'center',
                        color: theme.colors.text,
                        ...Typography.mono('semiBold'),
                        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
                    }}
                />

                {error && (
                    <Text testID="locked-chats-pin-error" style={{ fontSize: 12.5, color: theme.colors.status.error, textAlign: 'center', ...Typography.default() }}>
                        {error}
                    </Text>
                )}

                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 10, marginTop: 4 }}>
                    <Pressable
                        onPress={onClose}
                        style={({ pressed }) => ({
                            ...dialogButtonTokens(theme).baseButton,
                            ...dialogButtonTokens(theme).cancelButton,
                            opacity: pressed ? 0.84 : 1,
                        })}
                    >
                        <Text numberOfLines={1} style={{ ...dialogButtonTokens(theme).text, ...Typography.default('semiBold') }}>
                            {t('common.cancel')}
                        </Text>
                    </Pressable>
                    <Pressable
                        testID="locked-chats-pin-submit"
                        onPress={handleSubmit}
                        style={({ pressed }) => ({
                            ...dialogButtonTokens(theme).baseButton,
                            ...dialogButtonTokens(theme).primaryButton,
                            opacity: pressed ? 0.84 : 1,
                        })}
                    >
                        <Text numberOfLines={1} style={{ ...dialogButtonTokens(theme).text, ...Typography.default('semiBold') }}>
                            {mode === 'setup' ? t('common.save') : t('lmc.workspace.lockedGateAction')}
                        </Text>
                    </Pressable>
                </View>
            </View>
        </UtilityDialog>
    );
});

export function openLockedChatsPinModal(options: { mode: 'setup' | 'verify'; onSuccess?: () => void }) {
    Modal.show({
        component: LockedChatsPinModal,
        props: options,
        blurBackdrop: true,
    });
}
