import { Platform } from 'react-native';
import { getFilePreviewKind } from './filePreview';
import { sessionReadFile } from '@/sync/ops';
import { openSessionFile } from '@/components/lmc/toolOverlayStore';
import { showToast } from '@/components/lmc/Toast';
import { deliverResourceFile } from '@/utils/deliverResourceFile';
import { decodeBase64ToBytes, fileName, isBinaryExtension, looksBinary } from './fileKinds';
import { t } from '@/text';
import { loadMarkdownImage, loadSavedFileImage, parseMarkdownImageSource } from '@/utils/markdownImage';
import { openImagePreview } from '@/components/ImagePreviewModal';
import { openSharedPublishedFile } from './openSharedPublishedFile';
import { formatSessionFileError, isMissingFileError } from './sessionFileErrors';

/**
 * What pressing a file path does.
 *
 * On the web, anything the floating viewer can preview (documents, sheets,
 * slides, media, text) goes straight to it. The viewer owns loading, size
 * limits, the download fallback and a plain-language "not found" message.
 *
 * Everything else is read first: a path that cannot be read says so in one
 * line and leaves the page alone, and a file the viewer could not render is
 * downloaded rather than refused.
 */
export async function openFileReference(sessionId: string | undefined, path: string, line?: number | null): Promise<void> {
    if (!sessionId) {
        // No session to read from — an embedded transcript, a notification.
        if (line) openSessionFile(path, undefined, line);
        else openSessionFile(path);
        return;
    }
    const name = fileName(path);
    try {
        if (openSharedPublishedFile(sessionId, path)) return;
        const previewKind = Platform.OS === 'web' ? getFilePreviewKind(name) : null;
        // SVG gets the viewer's zoom and backdrop controls; raster images keep the lightbox.
        const image = previewKind === 'svg' ? null : parseMarkdownImageSource(path);
        if (image) {
            const uri = image.kind === 'uri'
                ? image.uri
                : image.kind === 'saved-file'
                    ? await loadSavedFileImage(image.id)
                    : await loadMarkdownImage(sessionId, image.path, image.mime);
            openImagePreview(uri, name);
            return;
        }
        if (previewKind !== null) {
            const opened = line ? openSessionFile(path, sessionId, line) : openSessionFile(path, sessionId);
            if (!opened) showToast(t('lmc.files.noViewer'), 'error');
            return;
        }
        const response = await sessionReadFile(sessionId, path);
        if (!response.success || response.content === undefined) {
            showToast(cannotOpenMessage(name, response.error), 'error');
            return;
        }
        if (isBinaryExtension(name)) {
            await download(name, response.content);
            return;
        }
        const bytes = decodeBase64ToBytes(response.content);
        const decoded = new TextDecoder().decode(bytes);
        if (looksBinary(bytes, decoded)) {
            await download(name, response.content);
            return;
        }
        // The viewer reads it again: it owns editing, conflict detection and
        // polling, and threading one pre-read copy through that is worth less
        // than the second request costs.
        const opened = line ? openSessionFile(path, sessionId, line) : openSessionFile(path, sessionId);
        if (!opened) showToast(t('lmc.files.noViewer'), 'error');
    } catch (error) {
        showToast(cannotOpenMessage(name, error instanceof Error ? error.message : undefined), 'error');
    }
}

/** A missing file is a full sentence of its own; other failures keep the "Cannot open" prefix. */
function cannotOpenMessage(name: string, rawError: string | undefined): string {
    const reason = formatSessionFileError(rawError, name);
    return isMissingFileError(rawError) ? reason : t('lmc.files.cannotOpen', { name, reason });
}

async function download(name: string, content: string) {
    try {
        await deliverResourceFile({ name, content }, 'download');
        showToast(t('lmc.files.downloaded', { name }));
    } catch (error) {
        showToast(t('lmc.files.downloadFailed', { name: error instanceof Error ? error.message : name }), 'error');
    }
}
