/**
 * Shared types for image attachment upload pipeline.
 * Defined here (not in hooks/) to avoid circular dependencies:
 * hooks/ imports from sync/, so sync/ cannot import from hooks/.
 */

export type AttachmentPreview = {
    /** Stable unique identifier for use as React key and for removal. */
    id: string;
    uri: string;
    width: number;
    height: number;
    mimeType: string;
    /** May be 0 if the system did not provide the file size. */
    size: number;
    name: string;
    thumbhash?: string;
    /**
     * Web-only in-memory snapshot (<= 10 MiB) or File handle (> 10 MiB).
     * Keeps uploads immune to OS file edits, clipboard expiry, and blob: fetch errors.
     * Never serialized to the server.
     */
    webBlob?: Blob;
};

/** Result of a successful attachment upload — ready to build a file event. */
export type UploadedAttachment = {
    ref: string;
    name: string;
    size: number;
    width: number;
    height: number;
    thumbhash?: string;
    /** Ordered pieces of a large file; `ref` is the first. */
    parts?: string[];
};

export const MAX_IMAGES_PER_MESSAGE = 20;
/** Images are model input (25 MB accommodates high-res Retina PNGs and photos). */
export const MAX_FILE_SIZE = 25 * 1024 * 1024;
/** Anything else is delivered to the session's Mac; the center accepts 50MB. */
export const MAX_ATTACHMENT_FILE_SIZE = 50 * 1024 * 1024;

/**
 * How large this attachment may be, by what it is rather than by which button
 * picked it. The document picker used to apply the file limit to images too, so
 * the same photo passed through "+" and was refused when pasted.
 */
/**
 * Standard raster image MIME types sent inline as model vision input (25 MB cap).
 * Heavy design/3D texture formats (e.g. .psd, .tif, .exr, .hdr, .heic, .svg) and all
 * arbitrary files (.glb, .skp, .fbx, .pdf, .zip, scripts, etc.) travel as normal workspace
 * file attachments with full large-file chunked upload support (up to 2 GB on Web).
 */
const INLINE_VISION_IMAGE_MIMES = new Set([
    'image/png',
    'image/jpeg',
    'image/jpg',
    'image/webp',
    'image/gif',
]);

export function isInlineVisionImageMime(mimeType: string | null | undefined): boolean {
    const normalized = (mimeType || '').split(';', 1)[0].trim().toLowerCase();
    return INLINE_VISION_IMAGE_MIMES.has(normalized);
}

/** A file sent in pieces: bounded by patience and disk, not by memory. */
export const MAX_LARGE_FILE_SIZE = 2 * 1024 * 1024 * 1024;

export function attachmentSizeLimit(mimeType: string | null | undefined, largeFiles = false): number {
    if (isInlineVisionImageMime(mimeType)) return MAX_FILE_SIZE;
    return largeFiles ? MAX_LARGE_FILE_SIZE : MAX_ATTACHMENT_FILE_SIZE;
}

export function formatSizeLimit(bytes: number): string {
    return bytes >= 1024 * 1024 * 1024 ? `${bytes / 1024 / 1024 / 1024} GB` : `${bytes / 1024 / 1024} MB`;
}
