import * as React from 'react';
import { Platform } from 'react-native';

/**
 * Raster data-URI pattern eligible for Web `blob:` URL conversion.
 * Intentionally excludes `image/svg+xml` so SVG content is never promoted to a same-origin blob URL.
 */
const RASTER_DATA_IMAGE_RE = /^data:(image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon));base64,([A-Za-z0-9+/=\s]+)$/i;

const BLOB_REVOKE_DELAY_MS = 5_000;
const MAX_CANVAS_EDGE = 8_192;

interface BlobCacheEntry {
    blobUrl: string;
    refs: number;
    revokeTimer: ReturnType<typeof setTimeout> | null;
}

const blobCache = new Map<string, BlobCacheEntry>();

function supportsWebBlobUrls(): boolean {
    return (
        Platform.OS === 'web'
        && typeof Blob !== 'undefined'
        && typeof atob === 'function'
        && typeof URL !== 'undefined'
        && typeof URL.createObjectURL === 'function'
        && typeof URL.revokeObjectURL === 'function'
    );
}

function normalizeImageMime(mime: string): string {
    const lower = mime.toLowerCase();
    return lower === 'image/jpg' ? 'image/jpeg' : lower;
}

function decodeRasterDataUriToBlob(uri: string): Blob | null {
    const match = RASTER_DATA_IMAGE_RE.exec(uri);
    if (!match) return null;
    const mime = normalizeImageMime(match[1]);
    const cleanBase64 = match[2].replace(/\s+/g, '');
    if (!cleanBase64) return null;
    try {
        const binary = atob(cleanBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
            bytes[i] = binary.charCodeAt(i);
        }
        return new Blob([bytes], { type: mime });
    } catch {
        return null;
    }
}

/**
 * Acquires a ref-counted `blob:` URL for a raster `data:image/...;base64,...` URI on Web.
 * Converting inline `data:` URIs to `blob:` URLs prevents browsers + Windows apps (e.g. DingTalk)
 * from turning right-click "Copy image" into a giant `dataimagepng;ba.txt` file paste.
 */
export function acquireWebImageBlobUrl(uri: string): string | null {
    if (!supportsWebBlobUrls()) return null;
    const existing = blobCache.get(uri);
    if (existing) {
        if (existing.revokeTimer !== null) {
            clearTimeout(existing.revokeTimer);
            existing.revokeTimer = null;
        }
        existing.refs += 1;
        return existing.blobUrl;
    }
    const blob = decodeRasterDataUriToBlob(uri);
    if (!blob) return null;
    try {
        const blobUrl = URL.createObjectURL(blob);
        blobCache.set(uri, { blobUrl, refs: 1, revokeTimer: null });
        return blobUrl;
    } catch {
        return null;
    }
}

/**
 * Releases a previously acquired ref-counted `blob:` URL.
 * Revocation is delayed slightly so inline -> lightbox handoffs and React StrictMode remounts
 * reuse the exact same object URL without flickering or breaking an in-flight decode.
 */
export function releaseWebImageBlobUrl(uri: string, delayMs = BLOB_REVOKE_DELAY_MS): void {
    const existing = blobCache.get(uri);
    if (!existing) return;
    existing.refs = Math.max(0, existing.refs - 1);
    if (existing.refs > 0 || existing.revokeTimer !== null) return;
    const revokeNow = () => {
        const current = blobCache.get(uri);
        if (!current || current.refs > 0) return;
        blobCache.delete(uri);
        try {
            URL.revokeObjectURL(current.blobUrl);
        } catch {
            // Best-effort cleanup
        }
    };
    if (delayMs <= 0) {
        revokeNow();
        return;
    }
    existing.revokeTimer = setTimeout(() => {
        existing.revokeTimer = null;
        revokeNow();
    }, delayMs);
}

/** Clears cached blob URLs; intended for unit tests only. */
export function resetWebImageBlobCacheForTests(): void {
    for (const entry of blobCache.values()) {
        if (entry.revokeTimer !== null) clearTimeout(entry.revokeTimer);
        try {
            if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                URL.revokeObjectURL(entry.blobUrl);
            }
        } catch {}
    }
    blobCache.clear();
}

/**
 * React hook returning a Web copy-friendly `blob:` URL when `uri` is a raster `data:image/...` URI,
 * and passing through `https:`, `blob:`, non-raster URIs, and native platforms untouched.
 */
export function useWebCopyableImageUri(uri: string | null | undefined): string | null {
    const [resolved, setResolved] = React.useState<{ source: string; blobUrl: string } | null>(null);

    React.useEffect(() => {
        if (!uri || !supportsWebBlobUrls() || !uri.startsWith('data:')) {
            setResolved(null);
            return;
        }
        const blobUrl = acquireWebImageBlobUrl(uri);
        if (!blobUrl) {
            setResolved(null);
            return;
        }
        setResolved({ source: uri, blobUrl });
        return () => {
            releaseWebImageBlobUrl(uri);
        };
    }, [uri]);

    if (!uri) return null;
    if (resolved && resolved.source === uri) return resolved.blobUrl;
    return uri;
}

/** Whether the current Web browser exposes Async Clipboard API with `image/png` support. */
export function canCopyImageToClipboard(): boolean {
    if (Platform.OS !== 'web') return false;
    if (typeof navigator === 'undefined' || typeof ClipboardItem === 'undefined') return false;
    if (typeof navigator.clipboard?.write !== 'function') return false;
    const supports = (ClipboardItem as unknown as { supports?: (type: string) => boolean }).supports;
    return typeof supports === 'function' ? supports.call(ClipboardItem, 'image/png') : true;
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => {
            if (blob) {
                resolve(blob);
            } else {
                reject(new Error('Failed to encode PNG image'));
            }
        }, 'image/png');
    });
}

function fitWithinMaxEdge(rawWidth: number, rawHeight: number): { width: number; height: number } {
    const w = Math.max(1, rawWidth || 1);
    const h = Math.max(1, rawHeight || 1);
    const scale = Math.min(1, MAX_CANVAS_EDGE / w, MAX_CANVAS_EDGE / h);
    return {
        width: Math.max(1, Math.round(w * scale)),
        height: Math.max(1, Math.round(h * scale)),
    };
}

async function transcodeImageElementToPng(src: string, crossOrigin?: string): Promise<Blob> {
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
        throw new Error('Image transcoding requires a browser DOM');
    }
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        if (crossOrigin) el.crossOrigin = crossOrigin;
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to decode image for clipboard copy'));
        el.src = src;
    });
    const { width, height } = fitWithinMaxEdge(img.naturalWidth || img.width || 1, img.naturalHeight || img.height || 1);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(img, 0, 0, width, height);
    return canvasToPngBlob(canvas);
}

async function transcodeBlobToPng(blob: Blob): Promise<Blob> {
    if (blob.type === 'image/png') return blob;
    if (typeof createImageBitmap === 'function' && typeof document !== 'undefined') {
        try {
            const bitmap = await createImageBitmap(blob);
            try {
                const { width, height } = fitWithinMaxEdge(bitmap.width || 1, bitmap.height || 1);
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                if (!ctx) throw new Error('Canvas 2D context unavailable');
                ctx.drawImage(bitmap, 0, 0, width, height);
                return await canvasToPngBlob(canvas);
            } finally {
                bitmap.close?.();
            }
        } catch {
            // Some browsers reject SVG or unusual formats in createImageBitmap; fall back to <img>.
        }
    }
    const tempUrl = URL.createObjectURL(blob);
    try {
        return await transcodeImageElementToPng(tempUrl);
    } finally {
        URL.revokeObjectURL(tempUrl);
    }
}

/** Resolves any displayable image URI (`data:`, `blob:`, `http(s):`) into a pure `image/png` Blob. */
export async function resolveImageUriAsPngBlob(uri: string): Promise<Blob> {
    if (!uri) throw new Error('Image URI is empty');
    if (uri.startsWith('data:')) {
        const rasterBlob = decodeRasterDataUriToBlob(uri);
        if (rasterBlob) {
            return rasterBlob.type === 'image/png' ? rasterBlob : transcodeBlobToPng(rasterBlob);
        }
        return transcodeImageElementToPng(uri);
    }
    const res = await fetch(uri, { mode: uri.startsWith('blob:') ? undefined : 'cors' });
    if (!res.ok) {
        throw new Error(`Failed to fetch image (${res.status})`);
    }
    const blob = await res.blob();
    return blob.type === 'image/png' ? blob : transcodeBlobToPng(blob);
}

/**
 * Copies an image URI directly to the Web clipboard as a pure `image/png` `ClipboardItem`.
 * Passes the PNG Blob Promise directly into `ClipboardItem` before any `await` so Safari and
 * Chromium preserve transient user activation from the click event.
 */
export async function copyImageUriToClipboard(uri: string): Promise<void> {
    if (!canCopyImageToClipboard()) {
        throw new Error('Clipboard image copy is not supported in this browser');
    }
    const pngPromise = resolveImageUriAsPngBlob(uri);
    const item = new ClipboardItem({ 'image/png': pngPromise });
    await navigator.clipboard.write([item]);
}
