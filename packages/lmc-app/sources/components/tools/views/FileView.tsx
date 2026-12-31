import { GalleryPlace, useGalleryImage } from '@/utils/lmc/imageGallery';
import { Text } from '@/components/StyledText';
/**
 * View for 'file' tool calls (image or generic file attachments sent by user,
 * or persistent SavedFileCards published via publish_file).
 *
 * - Saved assets (`assetId`) render `SavedFileCard`.
 * - Image attachments (with `image` dimensions or image filename extension)
 *   download/decrypt via `useAttachmentImage` and render inline with zoom preview.
 * - Non-image attachments (`.rar`, `.zip`, `.pdf`, `.docx`, `.xlsx`, etc.)
 *   render a compact attachment card with a format-specific `FileIcon`, metadata,
 *   and one-click decrypted download — never a blank image box.
 */
import * as React from 'react';
import { ActivityIndicator, Platform, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { ToolViewProps } from './_all';
import { z } from 'zod';
import { downloadDecryptedAttachmentBytes, useAttachmentImage } from '@/hooks/useAttachmentImage';
import { thumbhashToDataUri } from '@/utils/thumbhash';
import { openImagePreview } from '@/components/ImagePreviewModal';
import { SavedFileCard } from '@/components/SavedFileCard';
import { FileIcon } from '@/components/FileIcon';
import { isImageAttachmentInput } from '@/utils/lmc/isImageAttachment';
import { fileSize } from '@/utils/fileSize';
import { encodeBase64 } from '@/encryption/base64';
import { deliverResourceFile } from '@/utils/deliverResourceFile';
import { showToast } from '@/components/lmc/Toast';
import { useWebCopyableImageUri } from '@/utils/lmc/webImageClipboard';
import { t } from '@/text';
import type { ToolCallMessage } from '@/sync/typesMessage';

const fileInputSchema = z.object({
    ref: z.string(),
    name: z.string(),
    size: z.number().optional(),
    image: z.object({
        width: z.number(),
        height: z.number(),
        thumbhash: z.string().optional(),
    }).optional(),
});

const BORDER_RADIUS = 8;
const MAX_IMAGE_WIDTH = 280;
const MAX_IMAGE_HEIGHT = 360;
const DEFAULT_ASPECT = 4 / 3; // when wire-format omits image{} dimensions

export { isImageAttachmentInput };

export const FileView = React.memo<ToolViewProps>((props) => {
    const saved = z.object({ assetId: z.string().uuid(), name: z.string(), size: z.number() }).safeParse(props.tool.input);
    if (saved.success) {
        return <SavedFileCard id={saved.data.assetId} name={saved.data.name} size={saved.data.size} sessionId={props.sessionId} messageId={props.messageId} />;
    }
    const parsed = fileInputSchema.safeParse(props.tool.input);
    if (!parsed.success) return null;
    if (!isImageAttachmentInput(parsed.data)) {
        return (
            <GenericFileAttachmentCard
                sessionId={props.sessionId}
                fileRef={parsed.data.ref}
                name={parsed.data.name}
                size={parsed.data.size}
            />
        );
    }
    return <ImageFileView {...props} />;
});

/** Caption and decrypted Web download shared by the standalone and in-bubble file cards. */
function useFileAttachment(sessionId: string | undefined, fileRef: string, name: string, size?: number) {
    const [downloading, setDownloading] = React.useState(false);
    const extension = name.match(/\.([a-z0-9]{1,10})$/i)?.[1]?.toUpperCase();
    const metaParts = [extension || t('lmc.savedFiles.fileFallback')];
    if (typeof size === 'number' && Number.isFinite(size) && size > 0) {
        metaParts.push(fileSize(size));
    }

    const canDownload = Platform.OS === 'web' && Boolean(sessionId && fileRef);

    const handleDownload = React.useCallback(async () => {
        if (!canDownload || !sessionId || downloading) return;
        setDownloading(true);
        try {
            const bytes = await downloadDecryptedAttachmentBytes(sessionId, fileRef);
            if (!bytes) {
                showToast(t('lmc.files.downloadFailed', { name }));
                return;
            }
            await deliverResourceFile({ name, content: encodeBase64(bytes) }, 'download');
        } catch {
            showToast(t('lmc.files.downloadFailed', { name }));
        } finally {
            setDownloading(false);
        }
    }, [canDownload, sessionId, downloading, fileRef, name]);

    return { meta: metaParts.join(' · '), canDownload, downloading, handleDownload };
}

/** Decrypted picture plus its instant thumbhash placeholder. */
function useAttachmentPicture(sessionId: string | undefined, fileRef: string, thumbhash?: string) {
    const placeholder = React.useMemo(() => {
        if (!thumbhash) return undefined;
        const uri = thumbhashToDataUri(thumbhash);
        return uri ? { uri } : undefined;
    }, [thumbhash]);
    const state = useAttachmentImage(sessionId ?? '', sessionId ? fileRef : undefined);
    return { ...state, placeholder };
}

const GenericFileAttachmentCard = React.memo<{
    sessionId?: string;
    fileRef: string;
    name: string;
    size?: number;
}>(({ sessionId, fileRef, name, size }) => {
    const { theme } = useUnistyles();
    const { meta, canDownload, downloading, handleDownload } = useFileAttachment(sessionId, fileRef, name, size);

    return (
        <View style={styles.inlineContainer}>
            <Pressable
                accessibilityRole={canDownload ? 'button' : undefined}
                accessibilityLabel={name}
                disabled={!canDownload || downloading}
                onPress={handleDownload}
                style={({ pressed }) => [
                    styles.fileCard,
                    {
                        borderColor: theme.colors.divider,
                        backgroundColor: theme.colors.surface,
                        opacity: pressed && canDownload ? 0.78 : 1,
                    },
                ]}
            >
                <View style={[styles.fileCardIconBox, { backgroundColor: theme.colors.surfaceHigh }]}>
                    <FileIcon fileName={name} size={26} />
                </View>
                <View style={styles.fileCardBody}>
                    <Text numberOfLines={2} style={[styles.fileCardName, { color: theme.colors.text }]}>
                        {name}
                    </Text>
                    <Text numberOfLines={1} style={[styles.fileCardMeta, { color: theme.colors.textSecondary }]}>
                        {meta}
                    </Text>
                </View>
                {canDownload ? (
                    <View style={styles.fileCardAction}>
                        {downloading ? (
                            <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                        ) : (
                            <Ionicons name="download-outline" size={16} color={theme.colors.textSecondary} />
                        )}
                    </View>
                ) : null}
            </Pressable>
        </View>
    );
});

const ImageFileView = React.memo<ToolViewProps>(({ tool, sessionId }) => {
    const { theme } = useUnistyles();
    const parsed = fileInputSchema.safeParse(tool.input);
    if (!parsed.success) return null;

    const { name, image, ref } = parsed.data;

    const { uri, loading, error, placeholder } = useAttachmentPicture(sessionId, ref, image?.thumbhash);
    const gallery = useGalleryImage(sessionId, uri, name);
    const displayUri = useWebCopyableImageUri(uri);

    // Pick display dimensions. Real w/h drives the aspect ratio when present,
    // but a missing image{} block (older messages, iOS picker that didn't
    // report dimensions) shouldn't downgrade to a compact filename row —
    // the user attached an image, render it inline. Default to 4:3 at the
    // bubble's max width; expo-image's contentFit="cover" handles the
    // mismatch once the real image arrives.
    const aspect = image && image.width > 0 && image.height > 0
        ? image.width / image.height
        : DEFAULT_ASPECT;
    let displayW = Math.min(image?.width && image.width > 0 ? image.width : MAX_IMAGE_WIDTH, MAX_IMAGE_WIDTH);
    let displayH = displayW / aspect;
    if (displayH > MAX_IMAGE_HEIGHT) {
        displayH = MAX_IMAGE_HEIGHT;
        displayW = displayH * aspect;
    }

    return (
        <View style={styles.inlineContainer}>
            <Pressable accessibilityRole="button" accessibilityLabel={name} disabled={!uri}
                onPress={() => { if (uri) openImagePreview(uri, name, ...gallery()); }}
                style={[styles.inlineWrapper, { borderColor: theme.colors.divider, backgroundColor: theme.colors.surface }]}>
                {Platform.OS === 'web' && displayUri ? (
                    <img
                        src={displayUri}
                        alt={name}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        style={{ width: displayW, height: displayH, objectFit: 'cover', display: 'block' }}
                    />
                ) : (
                    <Image
                        source={uri ? { uri } : undefined}
                        placeholder={placeholder}
                        style={[{ width: displayW, height: displayH }, styles.inlineImage]}
                        contentFit="cover"
                        transition={150}
                    />
                )}
                {!uri && !placeholder && (
                    <View style={styles.placeholderCenter} pointerEvents="none">
                        {loading ? (
                            <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                        ) : (
                            <FileIcon fileName={name} size={32} />
                        )}
                    </View>
                )}
                {error && !uri && (
                    <View style={[styles.errorOverlay, { backgroundColor: theme.colors.surfaceHigh }]}>
                        <Ionicons name="alert-circle-outline" size={20} color={theme.colors.textSecondary} />
                    </View>
                )}
            </Pressable>
            <Text style={[styles.filename, { color: theme.colors.textSecondary }]} numberOfLines={1}>{name}</Text>
        </View>
    );
});

//
// Attachments drawn inside the user's own message bubble
//

const BUBBLE_IMAGE_WIDTH = 260;
const BUBBLE_IMAGE_HEIGHT = 320;
const BUBBLE_GRID_GAP = 4;

type BubbleFile = z.infer<typeof fileInputSchema> & { id: string };

function BubblePicture({ sessionId, file, width, height }: { sessionId: string; file: BubbleFile; width: number; height: number }) {
    const { theme } = useUnistyles();
    const { uri, loading, error, placeholder } = useAttachmentPicture(sessionId, file.ref, file.image?.thumbhash);
    const gallery = useGalleryImage(sessionId, uri, file.name);
    const displayUri = useWebCopyableImageUri(uri);
    return (
        <Pressable
            testID={`bubble-image-${file.id}`}
            accessibilityRole="imagebutton"
            accessibilityLabel={file.name}
            disabled={!uri}
            onPress={() => { if (uri) openImagePreview(uri, file.name, ...gallery()); }}
            style={[styles.bubblePicture, { width, height }]}
        >
            {Platform.OS === 'web' && displayUri ? (
                <img
                    src={displayUri}
                    alt={file.name}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                />
            ) : (
                <Image source={uri ? { uri } : undefined} placeholder={placeholder} style={{ width: '100%', height: '100%' }} contentFit="cover" transition={150} />
            )}
            {!uri && !placeholder && !error ? (
                <View style={styles.placeholderCenter} pointerEvents="none">
                    {loading ? <ActivityIndicator size="small" color={theme.colors.textSecondary} /> : <FileIcon fileName={file.name} size={24} />}
                </View>
            ) : null}
            {error && !uri ? (
                // Only a picture that cannot be shown needs its name.
                <View style={[styles.placeholderCenter, styles.bubblePictureError, { backgroundColor: theme.colors.surfaceHigh }]} pointerEvents="none">
                    <Ionicons name="alert-circle-outline" size={18} color={theme.colors.textSecondary} />
                    <Text numberOfLines={1} style={[styles.fileCardMeta, { color: theme.colors.textSecondary }]}>{file.name}</Text>
                </View>
            ) : null}
        </Pressable>
    );
}

function BubbleFileCard({ sessionId, file }: { sessionId: string; file: BubbleFile }) {
    const { theme } = useUnistyles();
    const { meta, canDownload, downloading, handleDownload } = useFileAttachment(sessionId, file.ref, file.name, file.size);
    return (
        <Pressable
            testID={`bubble-file-${file.id}`}
            accessibilityRole={canDownload ? 'button' : undefined}
            accessibilityLabel={file.name}
            disabled={!canDownload || downloading}
            onPress={handleDownload}
            // A bubble may be any colour, picture or photo, light even in dark mode. The card brings
            // its own opaque surface, so theme text always sits on the surface it was chosen for.
            style={({ pressed }) => [styles.bubbleFile, {
                backgroundColor: pressed && canDownload ? theme.colors.surfaceHigh : theme.colors.surface,
                borderColor: theme.colors.divider,
                ...(Platform.OS === 'web' ? { boxShadow: theme.dark ? '0 2px 8px rgba(0,0,0,0.24)' : '0 1px 4px rgba(15,23,42,0.08)' } : null),
            }]}
        >
            <FileIcon fileName={file.name} size={24} />
            <View style={styles.fileCardBody}>
                <Text numberOfLines={2} style={[styles.fileCardName, { color: theme.colors.text }]}>{file.name}</Text>
                <Text numberOfLines={1} style={[styles.fileCardMeta, { color: theme.colors.textSecondary }]}>{meta}</Text>
            </View>
            {canDownload ? (
                <View style={styles.fileCardAction}>
                    {downloading
                        ? <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                        : <Ionicons name="download-outline" size={16} color={theme.colors.textSecondary} />}
                </View>
            ) : null}
        </Pressable>
    );
}

/** Pictures first (one large, several as a grid), then the other files. */
export const BubbleAttachments = React.memo(function BubbleAttachments({ sessionId, files }: { sessionId: string; files: readonly ToolCallMessage[] }) {
    const { width: windowWidth } = useWindowDimensions();
    // Reserve room for transcript horizontal padding (32px) and bubble borders/padding on narrow phones.
    // User avatars live in the outer right margin and auto-hide on narrow screens, so they consume 0px here.
    const maxWidth = Math.min(BUBBLE_IMAGE_WIDTH, Math.max(150, Math.round((windowWidth - 32) * 0.88) - 18));
    const parsed = files.flatMap((message): BubbleFile[] => {
        const input = fileInputSchema.safeParse(message.tool.input);
        return input.success ? [{ ...input.data, id: message.id }] : [];
    });
    const pictures = parsed.filter(isImageAttachmentInput);
    const others = parsed.filter((file) => !isImageAttachmentInput(file));
    const columns = pictures.length === 2 || pictures.length === 4 ? 2 : 3;
    const cell = Math.floor((maxWidth - BUBBLE_GRID_GAP * (columns - 1)) / columns);

    let single: React.ReactNode = null;
    if (pictures.length === 1) {
        const { image } = pictures[0];
        const sized = image && image.width > 0 && image.height > 0 ? image : null;
        const aspect = sized ? sized.width / sized.height : DEFAULT_ASPECT;
        let width = Math.min(sized?.width ?? maxWidth, maxWidth);
        let height = width / aspect;
        if (height > BUBBLE_IMAGE_HEIGHT) {
            height = BUBBLE_IMAGE_HEIGHT;
            width = height * aspect;
        }
        single = <BubblePicture sessionId={sessionId} file={pictures[0]} width={Math.round(width)} height={Math.round(height)} />;
    }

    return (
        <View testID="bubble-attachments" style={styles.bubbleAttachments}>
            {single}
            {pictures.length > 1 ? (
                <View testID="bubble-image-grid" style={[styles.bubbleGrid, { width: cell * columns + BUBBLE_GRID_GAP * (columns - 1) }]}>
                    {pictures.map((file, index) => <GalleryPlace key={file.id} at={index}><BubblePicture sessionId={sessionId} file={file} width={cell} height={cell} /></GalleryPlace>)}
                </View>
            ) : null}
            {others.length > 0 ? (
                <View style={[styles.bubbleFiles, { width: maxWidth }]}>
                    {others.map((file) => <BubbleFileCard key={file.id} sessionId={sessionId} file={file} />)}
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    bubbleAttachments: {
        alignItems: 'flex-end',
        gap: 6,
        maxWidth: '100%',
    },
    bubbleGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: BUBBLE_GRID_GAP,
    },
    bubblePicture: {
        borderRadius: 10,
        overflow: 'hidden',
        maxWidth: '100%',
    },
    bubblePictureError: {
        gap: 4,
        paddingHorizontal: 6,
    },
    bubbleFiles: {
        gap: 4,
        maxWidth: '100%',
    },
    bubbleFile: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderRadius: 10,
        borderWidth: 1,
    },
    inlineContainer: {
        alignItems: 'flex-end',
        paddingHorizontal: 0,
        paddingVertical: 8,
        gap: 4,
    },
    fileCard: {
        maxWidth: 340,
        minWidth: 210,
        alignSelf: 'flex-end',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 12,
        borderWidth: 1,
    },
    fileCardIconBox: {
        width: 40,
        height: 40,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    fileCardBody: {
        flex: 1,
        minWidth: 0,
        gap: 2,
    },
    fileCardName: {
        fontSize: 13.5,
        lineHeight: 18,
        fontWeight: '500',
    },
    fileCardMeta: {
        fontSize: 11.5,
        lineHeight: 15,
    },
    fileCardAction: {
        width: 24,
        height: 24,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    inlineWrapper: {
        borderRadius: BORDER_RADIUS,
        borderWidth: 1,
        overflow: 'hidden',
        alignSelf: 'flex-end',
        position: 'relative',
    },
    inlineImage: {
        borderRadius: BORDER_RADIUS,
    },
    placeholderCenter: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        alignItems: 'center',
        justifyContent: 'center',
    },
    errorOverlay: {
        position: 'absolute',
        top: 4,
        right: 4,
        width: 24,
        height: 24,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
    },
    filename: {
        textAlign: 'right',
        maxWidth: MAX_IMAGE_WIDTH,
        fontSize: 13,
        fontWeight: '500',
    },
}));
