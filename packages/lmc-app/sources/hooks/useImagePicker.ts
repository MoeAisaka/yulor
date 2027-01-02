/**
 * Image picker hook for attaching images to messages.
 *
 * Wraps expo-image-picker with permission handling and thumbhash generation.
 * Enforces limits: max 20 images per message, 25MB per image, 50MB per file.
 *
 * Note: fileSize from expo-image-picker is optional — some platforms do not
 * provide it (returns undefined → size=0). Such files pass the client-side
 * size check; the server enforces the limit on upload. Phase 5 should handle
 * 413 responses gracefully.
 */
import { useState, useCallback, useRef, useEffect } from 'react';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { Platform } from 'react-native';
import { Modal } from '@/modal';
import { generateThumbhash } from '@/utils/thumbhash';
import { t } from '@/text';
import { attachmentSizeLimit, formatSizeLimit, MAX_ATTACHMENT_FILE_SIZE, MAX_FILE_SIZE, MAX_IMAGES_PER_MESSAGE, type AttachmentPreview } from '@/sync/attachmentTypes';
import { snapshotWebFile } from '@/utils/webAttachmentBlob';
import { getAttachmentUploadCopy } from '@/utils/lmc/attachmentUploadCopy';

export { attachmentSizeLimit, MAX_ATTACHMENT_FILE_SIZE, MAX_FILE_SIZE, MAX_IMAGES_PER_MESSAGE };

const IOS_ATTACHMENT_JPEG_QUALITY = 0.92;

export type { AttachmentPreview };

type UseImagePickerResult = {
    selectedImages: AttachmentPreview[];
    pickImages: () => Promise<void>;
    pickFiles: () => Promise<void>;
    removeImage: (id: string) => void;
    clearImages: () => void;
    addImages: (images: AttachmentPreview[]) => void;
    /** Only for reclaiming a failed send alongside newer draft attachments. */
    restoreImages: (images: AttachmentPreview[]) => void;
};

function withJpegExtension(fileName: string | null | undefined): string {
    const fallback = `image_${Date.now()}.jpg`;
    const name = fileName?.trim() || fallback;
    const extensionIndex = name.lastIndexOf('.');
    const stem = extensionIndex > 0 ? name.slice(0, extensionIndex) : name;
    return `${stem}.jpg`;
}

function isPickedVideoAsset(asset: Pick<ImagePicker.ImagePickerAsset, 'type' | 'mimeType' | 'fileName'>): boolean {
    if (asset.type === 'video') return true;
    if ((asset.mimeType ?? '').toLowerCase().startsWith('video/')) return true;
    return /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(asset.fileName ?? '');
}

export async function normalizePickedAssetForUpload(asset: ImagePicker.ImagePickerAsset): Promise<{
    uri: string;
    width: number;
    height: number;
    mimeType: string;
    name: string;
}> {
    if (isPickedVideoAsset(asset)) {
        return {
            uri: asset.uri,
            width: 0,
            height: 0,
            mimeType: asset.mimeType || 'video/mp4',
            name: asset.fileName?.trim() || `video_${Date.now()}.mp4`,
        };
    }

    if (Platform.OS !== 'ios') {
        return {
            uri: asset.uri,
            width: asset.width,
            height: asset.height,
            mimeType: asset.mimeType ?? 'image/jpeg',
            name: asset.fileName ?? `image_${Date.now()}.jpg`,
        };
    }

    const converted = await manipulateAsync(asset.uri, [], {
        compress: IOS_ATTACHMENT_JPEG_QUALITY,
        format: SaveFormat.JPEG,
    });

    return {
        uri: converted.uri,
        width: converted.width || asset.width,
        height: converted.height || asset.height,
        mimeType: 'image/jpeg',
        name: withJpegExtension(asset.fileName),
    };
}

/**
 * Unsent attachments, per session, for as long as this page lives. The
 * composer unmounts when the person switches to another session; without this
 * a picked file vanished on the way back while the typed text (a synced
 * draft) survived. Previews are blob/file URIs that stay valid until the page
 * unloads, so a reload still starts empty.
 */
const attachmentDrafts = new Map<string, AttachmentPreview[]>();

// Restoring a failed send must not discard files picked while it was in flight.
// Apply the per-message limit when sending, not while recovering a draft.
function mergeRecovered(images: AttachmentPreview[], current: AttachmentPreview[]) {
    return [...images.filter(image => !current.some(item => item.id === image.id)), ...current];
}

export function restoreAttachmentDraft(key: string, images: AttachmentPreview[]) {
    attachmentDrafts.set(key, mergeRecovered(images, attachmentDrafts.get(key) ?? []));
}

/** How many picked files are waiting unsent in session composers; a reload loses them. */
export function countAttachmentDrafts(): number {
    let count = 0;
    for (const drafts of attachmentDrafts.values()) count += drafts.length;
    return count;
}

/**
 * Native Web all-files picker without an `accept` filter so OS dialogs (especially
 * Windows File Explorer) always default to `All Files (*.*)` and expose 3D/CAD
 * models (.glb, .skp, .fbx, .dwg), scripts, docs, archives, and media immediately.
 */
function openNativeWebFilePicker(multiple: boolean): Promise<File[] | null> {
    if (typeof document === 'undefined') return Promise.resolve(null);
    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.style.display = 'none';
        if (multiple) input.multiple = true;
        const supportsCancelEvent = 'oncancel' in input;
        let settled = false;
        let focusTimer: ReturnType<typeof setTimeout> | null = null;
        const finish = (files: File[] | null) => {
            if (settled) return;
            settled = true;
            if (focusTimer !== null) {
                clearTimeout(focusTimer);
                focusTimer = null;
            }
            if (typeof window !== 'undefined') {
                window.removeEventListener('focus', handleWindowFocus);
            }
            if (input.parentNode) input.parentNode.removeChild(input);
            resolve(files);
        };
        const handleWindowFocus = () => {
            // Legacy browsers without `cancel` on <input type="file"> need a focus fallback;
            // give slow media preparation / network-drive file statting ample time before cancelling.
            if (focusTimer !== null) clearTimeout(focusTimer);
            focusTimer = setTimeout(() => {
                if (!settled) finish(input.files && input.files.length > 0 ? Array.from(input.files) : null);
            }, 1500);
        };
        input.addEventListener('change', () => {
            finish(input.files && input.files.length > 0 ? Array.from(input.files) : null);
        });
        input.addEventListener('cancel', () => finish(null));
        if (!supportsCancelEvent && typeof window !== 'undefined') {
            window.addEventListener('focus', handleWindowFocus, { once: true });
        }
        document.body.appendChild(input);
        input.click();
    });
}

function inferImageMimeFromName(name: string): string | null {
    const ext = /\.([^./\\]+)$/.exec(name.toLowerCase())?.[1] ?? '';
    if (ext === 'png') return 'image/png';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'gif') return 'image/gif';
    return null;
}

export function useImagePicker(draftKey?: string): UseImagePickerResult {
    const [selectedImages, setSelectedImages] = useState<AttachmentPreview[]>(() => (draftKey && attachmentDrafts.get(draftKey)) || []);
    const shownKey = useRef(draftKey);
    useEffect(() => {
        if (shownKey.current === draftKey) return;
        shownKey.current = draftKey;
        setSelectedImages((draftKey && attachmentDrafts.get(draftKey)) || []);
    }, [draftKey]);
    useEffect(() => {
        if (!draftKey || shownKey.current !== draftKey) return;
        if (selectedImages.length) attachmentDrafts.set(draftKey, selectedImages);
        else attachmentDrafts.delete(draftKey);
    }, [draftKey, selectedImages]);
    // Ref tracks current count to avoid stale closures on rapid taps.
    const selectedCountRef = useRef(0);
    useEffect(() => {
        selectedCountRef.current = selectedImages.length;
    }, [selectedImages]);

    const requestPermission = useCallback(async (): Promise<boolean> => {
        if (Platform.OS === 'web') return true;

        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status !== 'granted') {
            Modal.alert(
                t('imageUpload.permissionTitle'),
                t('imageUpload.permissionMessage'),
                [{ text: t('common.ok') }],
            );
            return false;
        }
        return true;
    }, []);

    const addImages = useCallback((images: AttachmentPreview[]) => {
        setSelectedImages(prev => {
            if (prev.length >= MAX_IMAGES_PER_MESSAGE) return prev;
            const ids = new Set(prev.map(item => item.id));
            const next = [...prev];
            for (const image of images) {
                if (ids.has(image.id)) continue;
                ids.add(image.id);
                next.push(image);
                if (next.length === MAX_IMAGES_PER_MESSAGE) break;
            }
            return next;
        });
    }, []);

    const pickImages = useCallback(async () => {
        const hasPermission = await requestPermission();
        if (!hasPermission) return;

        const remaining = MAX_IMAGES_PER_MESSAGE - selectedCountRef.current;
        if (remaining <= 0) {
            Modal.alert(
                t('imageUpload.limitTitle'),
                t('imageUpload.limitMessage', { max: MAX_IMAGES_PER_MESSAGE }),
                [{ text: t('common.ok') }],
            );
            return;
        }

        const result = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ['images', 'videos'], // allow picking both photos and screen recordings/videos from the album
            allowsMultipleSelection: true,
            selectionLimit: remaining,
            quality: 1, // request full-resolution source; iOS image upload is normalized below
            exif: false,
        });

        if (result.canceled || !result.assets.length) return;

        // On web, selectionLimit is not enforced by the browser — clamp here.
        const assets = result.assets.slice(0, remaining);
        const previews: AttachmentPreview[] = [];
        let unreadableCount = 0;

        for (const asset of assets) {
            const size = asset.fileSize ?? 0;
            const isVideo = isPickedVideoAsset(asset);
            const inferredMime = asset.mimeType ?? (isVideo ? 'video/mp4' : 'image/jpeg');
            const limit = attachmentSizeLimit(inferredMime, Platform.OS === 'web');

            if (size > limit) {
                if (isVideo) {
                    Modal.alert(
                        t('lmc.common.fileTooLarge'),
                        t('lmc.common.fileTooLargeBody', { name: asset.fileName ?? 'video', limit: formatSizeLimit(limit) }),
                        [{ text: t('common.ok') }],
                    );
                } else {
                    Modal.alert(
                        t('imageUpload.fileTooLargeTitle'),
                        t('imageUpload.fileTooLargeMessage', { name: asset.fileName ?? 'image', maxMb: 10 }),
                        [{ text: t('common.ok') }],
                    );
                }
                continue;
            }

            const normalized = await normalizePickedAssetForUpload(asset);
            let finalUri = normalized.uri;
            let webBlob: Blob | undefined;
            if (Platform.OS === 'web') {
                const rawWebFile = (asset as { file?: Blob }).file;
                if (rawWebFile) {
                    const snapped = await snapshotWebFile(rawWebFile);
                    if (!snapped) {
                        unreadableCount++;
                        continue;
                    }
                    webBlob = snapped;
                    if (snapped !== rawWebFile && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                        finalUri = URL.createObjectURL(snapped);
                        if (normalized.uri.startsWith('blob:') && typeof URL.revokeObjectURL === 'function') {
                            URL.revokeObjectURL(normalized.uri);
                        }
                    }
                }
            }

            // Skip thumbhash for videos or when dimensions are unavailable.
            const thumbhash = (!isVideo && normalized.width > 0 && normalized.height > 0)
                ? await generateThumbhash(finalUri, normalized.width, normalized.height)
                : undefined;

            previews.push({
                id: `${Date.now()}_${Math.random().toString(36).slice(2)}`,
                uri: finalUri,
                width: normalized.width,
                height: normalized.height,
                mimeType: normalized.mimeType,
                size: webBlob?.size ?? size,
                name: normalized.name,
                thumbhash,
                ...(webBlob ? { webBlob } : {}),
            });
        }

        if (previews.length > 0) addImages(previews);
        if (unreadableCount > 0) {
            const copy = getAttachmentUploadCopy();
            Modal.alert(copy.unreadableTitle, copy.unreadableMessage(unreadableCount), [{ text: t('common.ok') }]);
        }
    }, [addImages, requestPermission]);

    /**
     * Any file, not just images. Files are uploaded through the same encrypted
     * attachment channel and land in the session workspace `.lmc-inbox/` as a local path;
     * standard raster images picked this way still show as thumbnails and reach the model as images.
     */
    const pickFiles = useCallback(async () => {
        const remaining = MAX_IMAGES_PER_MESSAGE - selectedCountRef.current;
        if (remaining <= 0) {
            Modal.alert(t('imageUpload.limitTitle'), t('imageUpload.limitMessage', { max: MAX_IMAGES_PER_MESSAGE }), [{ text: t('common.ok') }]);
            return;
        }
        const rawAssets: Array<{ name: string; size: number; mimeType: string; uri: string; file?: Blob }> = [];
        if (Platform.OS === 'web' && typeof document !== 'undefined') {
            const picked = await openNativeWebFilePicker(true);
            if (!picked || picked.length === 0) return;
            for (const file of picked.slice(0, remaining)) {
                const name = file.name || 'file';
                const mimeType = file.type || inferImageMimeFromName(name) || 'application/octet-stream';
                const uri = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
                    ? URL.createObjectURL(file)
                    : '';
                rawAssets.push({ name, size: file.size ?? 0, mimeType, uri, file });
            }
        } else {
            const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
            if (result.canceled || !result.assets?.length) return;
            for (const asset of result.assets.slice(0, remaining)) {
                const name = asset.name || 'file';
                const mimeType = asset.mimeType || inferImageMimeFromName(name) || 'application/octet-stream';
                rawAssets.push({
                    name,
                    size: asset.size ?? 0,
                    mimeType,
                    uri: asset.uri,
                    file: (asset as { file?: Blob }).file,
                });
            }
        }
        const previews: AttachmentPreview[] = [];
        let unreadableCount = 0;
        for (const asset of rawAssets) {
            const size = asset.size;
            const mimeType = asset.mimeType;
            // Only the web build can read a file piece by piece.
            const limit = attachmentSizeLimit(mimeType, Platform.OS === 'web');
            if (size > limit) {
                if (asset.uri.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                    URL.revokeObjectURL(asset.uri);
                }
                Modal.alert(t('lmc.common.fileTooLarge'), t('lmc.common.fileTooLargeBody', { name: asset.name, limit: formatSizeLimit(limit) }), [{ text: t('common.ok') }]);
                continue;
            }
            let finalUri = asset.uri;
            let webBlob: Blob | undefined;
            if (Platform.OS === 'web' && asset.file) {
                const snapped = await snapshotWebFile(asset.file);
                if (!snapped) {
                    if (asset.uri.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                        URL.revokeObjectURL(asset.uri);
                    }
                    unreadableCount++;
                    continue;
                }
                webBlob = snapped;
                if (snapped !== asset.file && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                    finalUri = URL.createObjectURL(snapped);
                    if (asset.uri.startsWith('blob:') && typeof URL.revokeObjectURL === 'function') {
                        URL.revokeObjectURL(asset.uri);
                    }
                }
            }
            previews.push({
                id: `${Date.now()}_${Math.random().toString(36).slice(2)}`,
                uri: finalUri,
                width: 0,
                height: 0,
                mimeType,
                size: webBlob?.size ?? size,
                name: asset.name,
                ...(webBlob ? { webBlob } : {}),
            });
        }
        if (previews.length > 0) addImages(previews);
        if (unreadableCount > 0) {
            const copy = getAttachmentUploadCopy();
            Modal.alert(copy.unreadableTitle, copy.unreadableMessage(unreadableCount), [{ text: t('common.ok') }]);
        }
    }, [addImages]);

    const removeImage = useCallback((id: string) => {
        setSelectedImages((prev) => {
            if (Platform.OS === 'web' && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                const removed = prev.find((img) => img.id === id);
                if (removed?.webBlob && removed.uri.startsWith('blob:')) {
                    URL.revokeObjectURL(removed.uri);
                }
            }
            return prev.filter((img) => img.id !== id);
        });
    }, []);

    const clearImages = useCallback(() => {
        setSelectedImages([]);
    }, []);

    const restoreImages = useCallback((images: AttachmentPreview[]) => {
        setSelectedImages(prev => mergeRecovered(images, prev));
    }, []);

    return { selectedImages, pickImages, pickFiles, removeImage, clearImages, addImages, restoreImages };
}
