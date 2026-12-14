/**
 * Files carried by a paste or a drop on web, turned into attachment previews.
 *
 * Not images only: a dropped archive or spreadsheet is as much an attachment as
 * a screenshot, and filtering them out left the drop silently doing nothing —
 * the event was accepted, `preventDefault` was called, and then the list came
 * back empty. What differs is only the preview: an image is measured and gets a
 * thumbhash, anything else has no dimensions to read.
 *
 * Dropped folders are expanded safely via `webkitGetAsEntry()` with bounded
 * depth/entry limits instead of queueing an unreadable directory `File` handle
 * that would later fail on Send with `TypeError: Failed to fetch`.
 */
import { snapshotWebFile } from '@/utils/webAttachmentBlob';

export const MAX_DROP_DIR_DEPTH = 4;
export const MAX_DROP_DIR_ENTRIES = 200;

export type DropEntryLike = {
    isFile: boolean;
    isDirectory: boolean;
    name: string;
    file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
    createReader?: () => {
        readEntries: (success: (entries: DropEntryLike[]) => void, error?: (err: unknown) => void) => void;
    };
};

type DataTransferItemWithEntry = DataTransferItem & {
    webkitGetAsEntry?: () => DropEntryLike | null;
};

export type CapturedDropItem =
    | { kind: 'entry'; entry: DropEntryLike }
    | { kind: 'file'; file: File };

export type CapturedDropPayload = {
    items: CapturedDropItem[];
};

export type ResolvedDropResult = {
    files: File[];
    directoryCount: number;
    unreadableCount: number;
    truncated: boolean;
};

const IGNORED_DROP_FILENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

function isIgnoredSystemFilename(name: string): boolean {
    const lower = name.trim().toLowerCase();
    return IGNORED_DROP_FILENAMES.has(lower) || lower.startsWith('._');
}

export function getFilesFromClipboard(event: ClipboardEvent): File[] {
    const items = event.clipboardData?.items;
    if (!items) return [];

    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind !== 'file') continue;
        const file = item.getAsFile();
        if (file) files.push(file);
    }
    return files;
}

export function getFilesFromDrop(event: DragEvent): File[] {
    const dropped = event.dataTransfer?.files;
    if (!dropped) return [];

    const files: File[] = [];
    for (let i = 0; i < dropped.length; i++) files.push(dropped[i]);
    return files;
}

/**
 * Synchronously capture dropped entries/files before the browser clears
 * `event.dataTransfer` after event dispatch.
 */
export function captureDropPayload(event: DragEvent): CapturedDropPayload {
    const captured: CapturedDropItem[] = [];
    const items = event.dataTransfer?.items;
    if (items && items.length > 0) {
        for (let i = 0; i < items.length; i++) {
            const item = items[i] as DataTransferItemWithEntry;
            if (item.kind !== 'file') continue;
            let entry: DropEntryLike | null = null;
            try {
                entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
            } catch {
                entry = null;
            }
            if (entry) {
                captured.push({ kind: 'entry', entry });
                continue;
            }
            const file = item.getAsFile();
            if (file) captured.push({ kind: 'file', file });
        }
    }
    if (captured.length === 0) {
        for (const file of getFilesFromDrop(event)) {
            captured.push({ kind: 'file', file });
        }
    }
    return { items: captured };
}

function readEntryFile(entry: DropEntryLike): Promise<File> {
    return new Promise((resolve, reject) => {
        if (typeof entry.file !== 'function') {
            reject(new Error('Entry does not expose file()'));
            return;
        }
        entry.file(resolve, reject);
    });
}

function readDirectoryBatch(reader: NonNullable<ReturnType<NonNullable<DropEntryLike['createReader']>>>): Promise<DropEntryLike[]> {
    return new Promise((resolve, reject) => {
        reader.readEntries(resolve, reject);
    });
}

/**
 * Resolve captured drop items into concrete `File` instances, recursively
 * expanding dropped folders with bounded depth and entry caps.
 */
export async function resolveDropPayload(
    payload: CapturedDropPayload,
    options?: { maxFiles?: number; maxDepth?: number; maxEntries?: number },
): Promise<ResolvedDropResult> {
    const maxFiles = Math.max(1, options?.maxFiles ?? 20);
    const maxDepth = Math.max(0, options?.maxDepth ?? MAX_DROP_DIR_DEPTH);
    const maxEntries = Math.max(1, options?.maxEntries ?? MAX_DROP_DIR_ENTRIES);

    const files: File[] = [];
    let directoryCount = 0;
    let unreadableCount = 0;
    let truncated = false;
    let visitedEntries = 0;

    const visitEntry = async (entry: DropEntryLike, depth: number): Promise<void> => {
        if (entry.isFile) {
            if (isIgnoredSystemFilename(entry.name)) return;
            if (files.length >= maxFiles) {
                truncated = true;
                return;
            }
            try {
                const file = await readEntryFile(entry);
                files.push(file);
            } catch {
                unreadableCount++;
            }
            return;
        }
        if (entry.isDirectory) {
            directoryCount++;
            if (depth >= maxDepth || typeof entry.createReader !== 'function') {
                // Skip only this overly deep sub-folder; continue collecting sibling files.
                return;
            }
            const reader = entry.createReader();
            while (true) {
                let batch: DropEntryLike[];
                try {
                    batch = await readDirectoryBatch(reader);
                } catch {
                    unreadableCount++;
                    return;
                }
                if (!batch.length) break;
                for (const child of batch) {
                    if (visitedEntries >= maxEntries) {
                        truncated = true;
                        return;
                    }
                    visitedEntries++;
                    await visitEntry(child, depth + 1);
                    if (truncated) return;
                }
            }
        }
    };

    for (const item of payload.items) {
        if (item.kind === 'file') {
            if (isIgnoredSystemFilename(item.file.name)) continue;
            if (files.length >= maxFiles) {
                truncated = true;
                break;
            }
            files.push(item.file);
            continue;
        }
        await visitEntry(item.entry, 0);
        if (truncated) break;
    }

    return { files, directoryCount, unreadableCount, truncated };
}

async function measureImage(uri: string): Promise<{ width: number; height: number }> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        const timeout = setTimeout(() => reject(new Error('timeout')), 5000);
        image.onload = () => {
            clearTimeout(timeout);
            resolve({ width: image.naturalWidth, height: image.naturalHeight });
        };
        image.onerror = () => {
            clearTimeout(timeout);
            reject(new Error('load error'));
        };
        image.src = uri;
    });
}

export async function fileToAttachmentPreview(
    file: File,
    generateThumbhash: (uri: string, w: number, h: number) => Promise<string | undefined>,
): Promise<{
    uri: string;
    width: number;
    height: number;
    size: number;
    name: string;
    mimeType: string;
    thumbhash?: string;
    webBlob: Blob;
} | null> {
    let uri: string | null = null;
    try {
        const webBlob = await snapshotWebFile(file);
        if (!webBlob) return null;

        uri = URL.createObjectURL(webBlob);
        const mimeType = file.type || 'application/octet-stream';
        const named = file.name || `paste_${Date.now()}`;
        const size = webBlob.size;

        // Only an image can be measured. Loading anything else as one waits out
        // the timeout and then reports the file as unreadable.
        if (!mimeType.startsWith('image/')) {
            return { uri, width: 0, height: 0, size, name: named, mimeType, webBlob };
        }

        const { width, height } = await measureImage(uri);
        const thumbhash = (width > 0 && height > 0)
            ? await generateThumbhash(uri, width, height)
            : undefined;

        return {
            uri,
            width,
            height,
            size,
            name: file.name || `paste_${Date.now()}.png`,
            mimeType: file.type || 'image/png',
            thumbhash,
            webBlob,
        };
    } catch {
        if (uri && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(uri);
        }
        return null;
    }
}
