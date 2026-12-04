import { readSessionResource } from './readSessionResource';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { resolveFileImageMime } from '@/utils/lmc/fileKinds';
export {
    type ImageSource,
    isWindowsDrivePath,
    stripMarkdownImageTitle,
    parseMarkdownImageSource,
    isDirectImageDestination,
} from './markdownImageSource';

export class UnsupportedSavedImageError extends Error {
    constructor() {
        super('Saved file is not a supported image');
        this.name = 'UnsupportedSavedImageError';
    }
}

type ImageChunk = { success: boolean; content?: string; size?: number; revision?: string; nextOffset?: number | null };
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const inFlight = new Map<string, Promise<string>>();

async function readImage(sessionId: string, path: string, mime: string): Promise<string> {
    let offset = 0;
    let size: number | undefined;
    let revision: string | undefined;
    const chunks: Uint8Array[] = [];
    do {
        const part = await readSessionResource<ImageChunk>(
            sessionId, { path, action: 'download', ...(offset ? { offset, revision } : {}) },
        );
        if (!part.success || !part.content || !Number.isSafeInteger(part.size) || part.size! <= 0 || part.size! > MAX_IMAGE_BYTES) throw new Error('Image unavailable');
        if (size === undefined) { size = part.size; revision = part.revision; }
        if (part.size !== size || part.revision !== revision) throw new Error('Image changed during reading');
        const bytes = decodeBase64(part.content);
        if (!bytes.length || offset + bytes.length > size!) throw new Error('Invalid image chunk');
        chunks.push(bytes);
        offset += bytes.length;
        if (part.nextOffset == null) break;
        if (part.nextOffset !== offset || offset >= size!) throw new Error('Invalid image cursor');
    } while (offset < MAX_IMAGE_BYTES);
    if (size === undefined || offset !== size) throw new Error('Incomplete image');
    const bytes = new Uint8Array(size);
    let cursor = 0;
    for (const chunk of chunks) { bytes.set(chunk, cursor); cursor += chunk.length; }
    return `data:${mime};base64,${encodeBase64(bytes)}`;
}

async function readSavedImage(id: string): Promise<string> {
    const { getFileAsset, readFileAssetParts } = await import('@/sync/apiFileAssets');
    const file = await getFileAsset(id);
    const mime = resolveFileImageMime(file.manifest.name, file.manifest.mimeType);
    if (!mime) throw new UnsupportedSavedImageError();
    const size = file.manifest.size;
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_IMAGE_BYTES) throw new Error('Image unavailable');
    const bytes = new Uint8Array(size);
    let cursor = 0;
    await readFileAssetParts(file, async chunk => {
        if (!chunk.length || cursor + chunk.length > size) throw new Error('Invalid image chunk');
        bytes.set(chunk, cursor);
        cursor += chunk.length;
    });
    if (cursor !== size) throw new Error('Incomplete image');
    return `data:${mime};base64,${encodeBase64(bytes)}`;
}

/** Coalesce simultaneous views without retaining image bytes after unmount. */
export function loadMarkdownImage(sessionId: string, path: string, mime: string): Promise<string> {
    const key = JSON.stringify([sessionId, path, mime]);
    const existing = inFlight.get(key);
    if (existing) return existing;
    const promise = readImage(sessionId, path, mime).finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
}

/** Decrypt and assemble a published LMC FileAsset image for inline Markdown rendering. */
export function loadSavedFileImage(id: string): Promise<string> {
    const key = JSON.stringify(['saved-file', id]);
    const existing = inFlight.get(key);
    if (existing) return existing;
    const promise = readSavedImage(id).finally(() => inFlight.delete(key));
    inFlight.set(key, promise);
    return promise;
}
