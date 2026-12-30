import { readSessionResource } from '@/utils/readSessionResource';

export class SessionFileTooLargeError extends Error {}

interface ResourceChunk { success: boolean; content?: string; error?: string; size?: number; nextOffset?: number | null; revision?: string }

const decodedLength = (base64: string) => base64.length * 3 / 4 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);

/**
 * Reads a session file in base64 chunks, never holding more than `maxBytes`.
 * For files one `readFile` reply cannot carry. The first reply's revision is
 * pinned, so a file that changes midway fails instead of mixing two versions.
 */
export async function readSessionFileChunks(sessionId: string, path: string, maxBytes: number, isCancelled: () => boolean = () => false): Promise<string[]> {
    const chunks: string[] = [];
    let total = 0;
    let offset: number | undefined;
    let revision: string | undefined;
    while (true) {
        const part: ResourceChunk = await readSessionResource<ResourceChunk>(sessionId, {
            path, action: 'download', ...(offset === undefined ? {} : { offset, revision }),
        });
        if (!part.success) throw new Error(part.error || 'Download failed');
        if (typeof part.size === 'number' && part.size > maxBytes) throw new SessionFileTooLargeError('File too large');
        const content = part.content ?? '';
        total += decodedLength(content);
        if (total > maxBytes) throw new SessionFileTooLargeError('File too large');
        chunks.push(content);
        if (typeof part.nextOffset !== 'number' || isCancelled()) return chunks;
        if (part.nextOffset <= (offset ?? 0)) throw new Error('Download did not advance');
        offset = part.nextOffset;
        revision ??= part.revision;
    }
}

/**
 * Reads only the leading prefix chunks (up to `maxPrefixBytes`) of a potentially
 * oversized file — used for extracting PSD headers and embedded JPEG thumbnails
 * without pulling multi-hundred-megabyte binaries into browser memory.
 */
const RESOURCE_PREFIX_ONLY_MAX_BYTES = 256 * 1024;

export async function readSessionFilePrefix(
    sessionId: string,
    path: string,
    maxPrefixBytes: number,
    isCancelled: () => boolean = () => false,
): Promise<{ chunks: string[]; totalSize?: number; truncated: boolean }> {
    const chunks: string[] = [];
    let total = 0;
    let totalSize: number | undefined;
    let offset: number | undefined;
    let revision: string | undefined;
    const usePrefixOnly = maxPrefixBytes <= RESOURCE_PREFIX_ONLY_MAX_BYTES;
    while (true) {
        const part: ResourceChunk = await readSessionResource<ResourceChunk>(sessionId, {
            path,
            action: 'download',
            ...(offset === undefined ? (usePrefixOnly ? { prefixOnly: true } : {}) : { offset, revision }),
        });
        if (!part.success) throw new Error(part.error || 'Download failed');
        if (typeof part.size === 'number') totalSize = part.size;
        const content = part.content ?? '';
        const chunkBytes = decodedLength(content);
        if (total + chunkBytes >= maxPrefixBytes) {
            // Trim the final base64 chunk cleanly to an exact 3-byte boundary so total decoded bytes never exceed maxPrefixBytes.
            const remainingBytes = Math.max(0, maxPrefixBytes - total);
            const maxChars = Math.floor(remainingBytes / 3) * 4;
            if (maxChars > 0) chunks.push(content.slice(0, maxChars));
            return { chunks, totalSize, truncated: true };
        }
        chunks.push(content);
        total += chunkBytes;
        if (typeof part.nextOffset !== 'number' || isCancelled()) {
            const truncated = typeof totalSize === 'number' && total < totalSize;
            return { chunks, totalSize, truncated };
        }
        if (part.nextOffset <= (offset ?? 0)) throw new Error('Download did not advance');
        offset = part.nextOffset;
        revision ??= part.revision;
    }
}
