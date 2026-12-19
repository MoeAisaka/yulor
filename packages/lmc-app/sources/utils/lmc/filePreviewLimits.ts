import type { FilePreviewKind } from './filePreview';

const MIB = 1024 * 1024;

/** Default text tier. Kept as one number for callers that predate the tiers. */
export const DEFAULT_FILE_PREVIEW_LIMIT = 32 * MIB;

/**
 * How much of a file the browser is asked to hold for a preview. Text is laid
 * out whole, documents are unpacked under their own caps, and media is handed
 * to a native decoder that streams from a Blob.
 */
export const FILE_PREVIEW_LIMITS = {
    text: DEFAULT_FILE_PREVIEW_LIMIT,
    document: 48 * MIB,
    media: 100 * MIB,
} as const;

const TIERS: Partial<Record<FilePreviewKind, keyof typeof FILE_PREVIEW_LIMITS>> = {
    docx: 'document', xlsx: 'document', pptx: 'document', xls: 'document',
    odt: 'document', ods: 'document', odp: 'document',
    archive: 'document', xmind: 'document', epub: 'document', lottie: 'document', font: 'document',
    pdf: 'media', image: 'media', svg: 'media', audio: 'media', video: 'media',
};

/**
 * Byte limit for one kind. `base` is the legacy single limit: when a caller
 * passes something other than the default, that explicit value wins.
 */
export function resolveFilePreviewLimit(kind: FilePreviewKind | null | undefined, base: number = DEFAULT_FILE_PREVIEW_LIMIT): number {
    if (base !== DEFAULT_FILE_PREVIEW_LIMIT) return base;
    return FILE_PREVIEW_LIMITS[(kind && TIERS[kind]) || 'text'];
}

/** Whole MiB for copy such as "File exceeds 48 MiB". */
export function formatPreviewLimit(bytes: number): string {
    return String(Math.max(1, Math.round(bytes / MIB)));
}
