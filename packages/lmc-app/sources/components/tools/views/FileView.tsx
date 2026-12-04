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
import { ActivityIndicator, Platform, View } from 'react-native';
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
import { resolveFileImageMime } from '@/utils/lmc/fileKinds';
import { fileSize } from '@/utils/fileSize';
import { encodeBase64 } from '@/encryption/base64';
import { deliverResourceFile } from '@/utils/deliverResourceFile';
import { showToast } from '@/components/lmc/Toast';
import { t } from '@/text';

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

export function isImageAttachmentInput(input: { name: string; image?: { width: number; height: number } }): boolean {
    if (input.image && input.image.width > 0 && input.image.height > 0) return true;
    return Boolean(resolveFileImageMime(input.name, '', true));
}

export const FileView = React.memo<ToolViewProps>((props) => {
    const saved = z.object({ assetId: z.string().uuid(), name: z.string(), size: z.number() }).safeParse(props.tool.input);
    if (saved.success) {
        return <SavedFileCard id={saved.data.assetId} name={saved.data.name} size={saved.data.size} />;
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

const GenericFileAttachmentCard = React.memo<{
    sessionId?: string;
    fileRef: string;
    name: string;
    size?: number;
}>(({ sessionId, fileRef, name, size }) => {
    const { theme } = useUnistyles();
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
                        {metaParts.join(' · ')}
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

    const placeholder = React.useMemo(() => {
        if (!image?.thumbhash) return undefined;
        const uri = thumbhashToDataUri(image.thumbhash);
        return uri ? { uri } : undefined;
    }, [image?.thumbhash]);

    const { uri, loading, error } = useAttachmentImage(sessionId ?? '', sessionId ? ref : undefined);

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
                onPress={() => { if (uri) openImagePreview(uri, name); }}
                style={[styles.inlineWrapper, { borderColor: theme.colors.divider, backgroundColor: theme.colors.surface }]}>
                <Image
                    source={uri ? { uri } : undefined}
                    placeholder={placeholder}
                    style={[{ width: displayW, height: displayH }, styles.inlineImage]}
                    contentFit="cover"
                    transition={150}
                />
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

const styles = StyleSheet.create(() => ({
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
