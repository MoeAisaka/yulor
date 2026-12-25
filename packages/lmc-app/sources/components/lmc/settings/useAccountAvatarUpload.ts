import * as React from 'react';
import { Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useAuth } from '@/auth/AuthContext';
import { ProjectAvatarCropModal } from '@/components/ProjectAvatarCropModal';
import { encodeBase64 } from '@/encryption/base64';
import { Modal } from '@/modal';
import { updateAccountProfile } from '@/sync/apiProfile';
import { sync } from '@/sync/sync';
import { refreshHonorDirectory, refreshMyHonors } from '@/sync/useMemberHonors';
import { t } from '@/text';
import { prepareProjectAvatarImage, revokeAvatarBlobUrl } from '@/utils/projectAvatarImage';

type ProfileUpdate = Parameters<typeof updateAccountProfile>[1];

/**
 * Changing the signed-in account's name and avatar, shared by the account page and the community
 * card. The avatar reuses the project cropper and is sent as one already-resized data URI. A new
 * avatar also reloads the member directory, so leaderboard, chat and community show it at once.
 */
export function useAccountAvatarUpload() {
    const auth = useAuth();
    const [busy, setBusy] = React.useState(false);

    const save = React.useCallback(async (update: ProfileUpdate) => {
        if (!auth.credentials) return;
        setBusy(true);
        try {
            await updateAccountProfile(auth.credentials, update);
            await sync.refreshProfile();
            // The avatar is saved by now; a directory that fails to reload is not a failed save.
            if ('avatar' in update) await Promise.allSettled([refreshHonorDirectory(true), refreshMyHonors()]);
        } catch (error) {
            Modal.alert(t('lmc.profile.saveFailed'), error instanceof Error ? error.message : t('lmc.profile.retryLater'));
        } finally {
            setBusy(false);
        }
    }, [auth.credentials]);

    const pickAvatar = React.useCallback(async () => {
        if (Platform.OS !== 'web') {
            const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
            if (permission.status !== 'granted') return;
        }
        const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: false, quality: 1, exif: false });
        if (result.canceled || !result.assets.length) return;
        const asset = result.assets[0];
        if (!(asset.width > 0) || !(asset.height > 0)) {
            if (Platform.OS === 'web') revokeAvatarBlobUrl(asset.uri);
            Modal.alert(t('lmc.profile.imageFailed'), t('lmc.profile.imageFailedHint'));
            return;
        }
        Modal.show({
            component: ProjectAvatarCropModal,
            props: {
                asset: { uri: asset.uri, width: asset.width, height: asset.height },
                title: t('lmc.profile.changeAvatar'),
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

    return { busy, save, pickAvatar, removeAvatar };
}
