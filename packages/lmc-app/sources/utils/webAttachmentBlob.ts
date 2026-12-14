/**
 * Web local attachment snapshotting & resilient reading.
 *
 * On desktop browsers, a `File` handed over by drag-and-drop, clipboard paste,
 * or `<input type="file">` is a live handle to the OS filesystem (or a
 * directory entry when a folder is dropped). If the user edits/moves the file
 * before pressing Send, or drops a folder, `fetch("blob:...")` throws a bare
 * `TypeError: Failed to fetch` before any request ever reaches the server.
 *
 * Snapshotting normal files (<= 10 MiB) into an immutable in-memory `Blob`
 * on attach both catches unreadable handles immediately and makes the upload
 * immune to OS file changes and object-URL / fetch failures. Larger files
 * (> 10 MiB) are readability-probed via a 1-byte slice and streamed directly
 * from the `File` handle without calling `fetch(blob:)`.
 */
import type { AttachmentPreview } from '@/sync/attachmentTypes';
import { MAX_FILE_SIZE } from '@/sync/attachmentTypes';
import { getAttachmentDiagnostic, errorMessageFromUnknown } from '@/sync/attachmentDiagnostics';
import { getAttachmentUploadCopy } from '@/utils/lmc/attachmentUploadCopy';

/** Files up to 10 MiB (all images and single-part docs) are snapshotted in memory. */
export const WEB_ATTACHMENT_SNAPSHOT_MAX_BYTES = MAX_FILE_SIZE;

/**
 * Snapshot a browser `File`/`Blob` on attach and verify that it is readable.
 * Returns `null` when the OS handle cannot be read (e.g. a dropped directory,
 * deleted/locked file, or evicted virtual placeholder).
 */
export async function snapshotWebFile(file: Blob): Promise<Blob | null> {
    if (!file || typeof file.arrayBuffer !== 'function') return null;
    try {
        if (file.size <= WEB_ATTACHMENT_SNAPSHOT_MAX_BYTES) {
            const buffer = await file.arrayBuffer();
            if (buffer.byteLength !== file.size && file.size > 0 && buffer.byteLength === 0) {
                return null;
            }
            return new Blob([buffer], { type: file.type || 'application/octet-stream' });
        }
        // Probe only the first byte for large multi-part files so we detect
        // unreadable handles immediately without buffering hundreds of MB.
        const probe = await file.slice(0, 1).arrayBuffer();
        if (probe.byteLength < 1) return null;
        return file;
    } catch {
        return null;
    }
}

/**
 * True when an error thrown outside server HTTP legs looks like a browser
 * local file / `blob:` read failure rather than a network upload failure.
 */
export function isLocalFileReadError(error: unknown): boolean {
    if (getAttachmentDiagnostic(error)) return false;
    const name = error instanceof Error ? error.name : '';
    if (name === 'NotReadableError' || name === 'NotFoundError' || name === 'InvalidStateError' || name === 'SecurityError') {
        return true;
    }
    const message = errorMessageFromUnknown(error).toLowerCase();
    return message === 'failed to fetch'
        || message === 'load failed'
        || message.includes('networkerror when attempting to fetch resource')
        || message.includes('readfilebytes:')
        || message.includes('file changed while it was being read')
        || message.includes('could not be read')
        || message.includes('notreadableerror')
        || message.includes('err_upload_file_changed');
}

function toLocalReadError(): Error {
    return new Error(getAttachmentUploadCopy().localReadFailed);
}

/**
 * Resolve a Web `Blob` for an attachment without calling `fetch(blob:)` when
 * `webBlob` is already attached.
 */
export async function readWebAttachmentBlob(
    attachment: Pick<AttachmentPreview, 'uri' | 'webBlob'>,
): Promise<Blob> {
    if (attachment.webBlob) {
        return attachment.webBlob;
    }
    try {
        const response = await fetch(attachment.uri);
        if (!response.ok) {
            throw new Error(`readFileBytes: fetch failed with status ${response.status}`);
        }
        return await response.blob();
    } catch (err) {
        if (isLocalFileReadError(err)) {
            throw toLocalReadError();
        }
        throw err;
    }
}

/**
 * Read bytes for an attachment, preferring the in-memory `webBlob` on Web and
 * converting bare local `blob:` read failures into an actionable message.
 */
export async function readWebAttachmentBytes(
    attachment: Pick<AttachmentPreview, 'uri' | 'webBlob'>,
    fallbackReadBytes: (uri: string) => Promise<Uint8Array>,
): Promise<Uint8Array> {
    if (attachment.webBlob) {
        try {
            const buffer = await attachment.webBlob.arrayBuffer();
            return new Uint8Array(buffer);
        } catch (err) {
            if (isLocalFileReadError(err)) {
                throw toLocalReadError();
            }
            throw err;
        }
    }
    try {
        return await fallbackReadBytes(attachment.uri);
    } catch (err) {
        if (isLocalFileReadError(err)) {
            throw toLocalReadError();
        }
        throw err;
    }
}
