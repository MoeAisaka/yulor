import * as React from 'react';
import { Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import * as ImagePicker from 'expo-image-picker';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { uiSettingsCardRadius } from '@/components/ui/tokens';
import { usePaneInset } from './flatSettings';
import { Typography } from '@/constants/Typography';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { Modal } from '@/modal';
import { useAuth } from '@/auth/AuthContext';
import { useProfile } from '@/sync/storage';
import { getAvatarUrl, getDisplayName } from '@/sync/profile';
import { sync } from '@/sync/sync';
import { updateAccountProfile } from '@/sync/apiProfile';
import { prepareProjectAvatarImage, revokeAvatarBlobUrl } from '@/utils/projectAvatarImage';
import { ProjectAvatarCropModal } from '@/components/ProjectAvatarCropModal';
import { encodeBase64 } from '@/encryption/base64';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { TierAvatar } from '../YulorTierCard';
import { holidayFrameCopy } from './holidayFrameCopy';
import { useOwnTierAvatar } from './holidayFrameState';
import { useHolidayFramesEntry } from './HolidayFrameModal';

/**
 * Name and avatar of the signed-in account. The avatar reuses the project
 * cropper, so a portrait is framed the same way everywhere in the app, and is
 * sent as one already-resized data URI rather than a multi-step upload.
 */
export function ProfileSection({
    username,
    role,
    serverUrl,
}: {
    username?: string;
    role?: 'admin' | 'co_admin' | 'member';
    serverUrl?: string;
} = {}) {
    const inset = usePaneInset();
    const { theme } = useUnistyles();
    const auth = useAuth();
    const profile = useProfile();
    const [busy, setBusy] = React.useState(false);
    const displayName = getDisplayName(profile) || '';
    const avatarUrl = getAvatarUrl(profile);
    const ownAvatar = useOwnTierAvatar();
    const holidayFrames = useHolidayFramesEntry();
    const frameCopy = holidayFrameCopy(isChineseLanguage(getCurrentLanguage()));

    const save = React.useCallback(async (update: Parameters<typeof updateAccountProfile>[1]) => {
        if (!auth.credentials) return;
        setBusy(true);
        try {
            await updateAccountProfile(auth.credentials, update);
            await sync.refreshProfile();
        } catch (error) {
            Modal.alert(t('lmc.profile.saveFailed'), error instanceof Error ? error.message : t('lmc.profile.retryLater'));
        } finally {
            setBusy(false);
        }
    }, [auth.credentials]);

    const rename = React.useCallback(async () => {
        const next = await Modal.prompt(t('lmc.profile.name'), t('lmc.profile.nameHint'), {
            defaultValue: displayName,
            placeholder: t('lmc.profile.namePlaceholder'),
            cancelText: t('common.cancel'),
            confirmText: t('lmc.profile.save'),
        });
        if (next === null) return;
        const trimmed = next.trim();
        const [first, ...rest] = trimmed.split(/\s+/);
        await save({ firstName: first || null, lastName: rest.join(' ') || null });
    }, [displayName, save]);

    const pickAvatar = React.useCallback(async () => {
        if (Platform.OS !== 'web') {
            const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
            if (permission.status !== 'granted') return;
        }
        const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: false, quality: 1, exif: false });
        if (result.canceled || !result.assets.length) return;
        const asset = result.assets[0];
        if (!(asset.width > 0) || !(asset.height > 0)) {
            Modal.alert(t('lmc.profile.imageFailed'), t('lmc.profile.imageFailedHint'));
            return;
        }
        Modal.show({
            component: ProjectAvatarCropModal,
            props: {
                asset: { uri: asset.uri, width: asset.width, height: asset.height },
                onSave: async (crop: Parameters<typeof prepareProjectAvatarImage>[0]['crop']) => {
                    const image = await prepareProjectAvatarImage({ uri: asset.uri, imageWidth: asset.width, imageHeight: asset.height, crop });
                    if (Platform.OS === 'web') revokeAvatarBlobUrl(asset.uri);
                    await save({
                        avatar: {
                            dataUri: `data:${image.mimeType};base64,${encodeBase64(image.bytes)}`,
                            width: 256,
                            height: 256,
                            thumbhash: image.thumbhash,
                        },
                    });
                },
            },
            dismissible: false,
        });
    }, [save]);

    const removeAvatar = React.useCallback(async () => {
        if (!await Modal.confirm(t('lmc.profile.removeAvatar'), t('lmc.profile.removeAvatarHint'), { cancelText: t('common.cancel'), confirmText: t('lmc.profile.remove'), destructive: true })) return;
        await save({ avatar: null });
    }, [save]);

    const trimmedUsername = username?.trim() || '';
    const resolvedName = displayName || trimmedUsername || t('lmc.profile.noName');
    const roleLabel = role === 'admin'
        ? t('lmc.sharing.roleAdmin')
        : role === 'co_admin'
            ? t('lmc.sharing.roleCoAdmin')
            : role === 'member'
                ? t('lmc.sharing.roleMember')
                : null;
    const chipBorder = theme.dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.10)';
    const chipBg = theme.dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.03)';

    return (
        <View
            style={{
                marginHorizontal: inset,
                marginTop: 10,
                marginBottom: 8,
                padding: 16,
                borderRadius: uiSettingsCardRadius,
                borderWidth: 1,
                borderColor: theme.dark ? 'rgba(255, 255, 255, 0.09)' : theme.colors.divider,
                backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.03)' : theme.colors.surfaceHigh,
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.profile.changeAvatar')}
                    disabled={busy}
                    onPress={pickAvatar}
                    style={({ pressed }) => ({ borderRadius: 999, opacity: busy ? 0.5 : pressed ? 0.72 : 1 })}
                >
                    <View style={{ position: 'relative', width: 58, height: 58 }}>
                        <TierAvatar
                            size={52}
                            {...ownAvatar}
                            fallbackInitial={resolvedName.trim().charAt(0).toUpperCase()}
                            testID="profile-section-avatar"
                        />
                        <View
                            style={{
                                position: 'absolute',
                                right: 0,
                                bottom: 0,
                                width: 18,
                                height: 18,
                                borderRadius: 9,
                                alignItems: 'center',
                                justifyContent: 'center',
                                backgroundColor: theme.colors.surface,
                                borderWidth: 1,
                                borderColor: chipBorder,
                            }}
                        >
                            <Ionicons name="camera-outline" size={10} color={theme.colors.textSecondary} />
                        </View>
                    </View>
                </Pressable>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <Text numberOfLines={1} style={{ fontSize: 16, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold'), flexShrink: 1 }}>
                            {resolvedName}
                        </Text>
                        {roleLabel && (
                            <View
                                style={{
                                    paddingHorizontal: 8,
                                    paddingVertical: 1.5,
                                    borderRadius: 999,
                                    backgroundColor: role === 'admin'
                                        ? (theme.dark ? 'rgba(99, 102, 241, 0.18)' : 'rgba(79, 70, 229, 0.10)')
                                        : chipBg,
                                }}
                            >
                                <Text
                                    style={{
                                        fontSize: 11,
                                        lineHeight: 16,
                                        color: role === 'admin'
                                            ? (theme.dark ? '#A5B4FC' : '#4338CA')
                                            : theme.colors.textSecondary,
                                        ...Typography.default('semiBold'),
                                    }}
                                >
                                    {roleLabel}
                                </Text>
                            </View>
                        )}
                    </View>
                    {!!trimmedUsername && trimmedUsername !== resolvedName && (
                        <Text
                            testID="profile-section-username"
                            numberOfLines={1}
                            style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}
                        >
                            @{trimmedUsername}
                        </Text>
                    )}
                    {!!serverUrl && (
                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {serverUrl}
                        </Text>
                    )}
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
                        <Pressable
                            testID="profile-section-rename"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.profile.name')}
                            disabled={busy}
                            onPress={rename}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 10,
                                paddingVertical: 4,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: chipBorder,
                                backgroundColor: chipBg,
                                opacity: busy ? 0.5 : pressed ? 0.7 : 1,
                            })}
                        >
                            <Ionicons name="create-outline" size={13} color={theme.colors.textSecondary} />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {t('lmc.profile.name')}
                            </Text>
                        </Pressable>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.profile.changeAvatar')}
                            disabled={busy}
                            onPress={pickAvatar}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 10,
                                paddingVertical: 4,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: chipBorder,
                                backgroundColor: chipBg,
                                opacity: busy ? 0.5 : pressed ? 0.7 : 1,
                            })}
                        >
                            <Ionicons name="image-outline" size={13} color={theme.colors.textSecondary} />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {t('lmc.profile.changeAvatar')}
                            </Text>
                        </Pressable>
                        <Pressable
                            testID="profile-section-holiday-frame"
                            accessibilityRole="button"
                            accessibilityLabel={frameCopy.entryChip}
                            onPress={holidayFrames.open}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 10,
                                paddingVertical: 4,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: chipBorder,
                                backgroundColor: chipBg,
                                opacity: pressed ? 0.7 : 1,
                            })}
                        >
                            <Ionicons name="sparkles-outline" size={13} color={theme.colors.textSecondary} />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {frameCopy.entryChip}
                            </Text>
                        </Pressable>
                        {!!avatarUrl && (
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.profile.removeAvatar')}
                                disabled={busy}
                                onPress={removeAvatar}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    borderRadius: 8,
                                    opacity: busy ? 0.5 : pressed ? 0.65 : 0.85,
                                })}
                            >
                                <Ionicons name="trash-outline" size={13} color={theme.colors.textDestructive} />
                                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textDestructive, ...Typography.default() }}>
                                    {t('lmc.profile.remove')}
                                </Text>
                            </Pressable>
                        )}
                    </View>
                </View>
            </View>
            {holidayFrames.modal}
        </View>
    );
}
