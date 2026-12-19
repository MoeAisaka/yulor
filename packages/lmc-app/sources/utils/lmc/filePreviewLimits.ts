import type { FilePreviewKind } from './filePreview';

const MIB = 1024 * 1024;

/** Default text tier. Kept as one number for callers that predate the tiers. */
export const DEFAULT_FILE_PREVIEW_LIMIT = 32 * MIB;

/** Prefix bytes read for oversized PSD files to extract embedded thumbnails without loading full binaries. */
export const PSD_PREFIX_THUMBNAIL_BYTES = 2 * MIB;

/**
 * How much of a file the browser is asked to hold for a preview. Text is laid
 * out whole, documents are unpacked under their own caps, media is handed to a
 * native decoder that streams from a Blob, and WASM/JS-heap decoders (`wasmHeavy`)
 * hold tighter desktop/mobile caps so Safari/iOS PWA tabs never get OOM-killed.
 */
export const FILE_PREVIEW_LIMITS = {
    text: DEFAULT_FILE_PREVIEW_LIMIT,
    document: 48 * MIB,
    media: 100 * MIB,
    wasmHeavyDesktop: 32 * MIB,
    wasmHeavyMobile: 16 * MIB,
} as const;

type PreviewTier = 'text' | 'document' | 'media' | 'wasmHeavy';

const TIERS: Partial<Record<FilePreviewKind, PreviewTier>> = {
    docx: 'document', xlsx: 'document', pptx: 'document', xls: 'document',
    doc: 'document', ppt: 'document',
    odt: 'document', ods: 'document', odp: 'document',
    archive: 'document', xmind: 'document', epub: 'document', lottie: 'document', font: 'document',
    pdf: 'media', ai: 'media', image: 'media', svg: 'media', audio: 'media', video: 'media',
    psd: 'wasmHeavy', tiff: 'wasmHeavy', heic: 'wasmHeavy',
    sqlite: 'wasmHeavy', parquet: 'wasmHeavy', model3d: 'wasmHeavy',
};

/** Detects mobile browser / narrow touch PWA environments where WASM memory budgets are tighter. */
export function isMobilePreviewEnvironment(): boolean {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
    // iPadOS Safari reports Macintosh UA with multi-touch points.
    if (/Macintosh/i.test(ua) && typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1) {
        return true;
    }
    return false;
}

/**
 * Byte limit for one kind. `base` is the legacy single limit: when a caller
 * passes something other than the default, that explicit value wins.
 */
export function resolveFilePreviewLimit(
    kind: FilePreviewKind | null | undefined,
    base: number = DEFAULT_FILE_PREVIEW_LIMIT,
    options?: { mobile?: boolean },
): number {
    if (base !== DEFAULT_FILE_PREVIEW_LIMIT) return base;
    const tier: PreviewTier = (kind && TIERS[kind]) || 'text';
    if (tier === 'wasmHeavy') {
        const mobile = options?.mobile ?? isMobilePreviewEnvironment();
        return mobile ? FILE_PREVIEW_LIMITS.wasmHeavyMobile : FILE_PREVIEW_LIMITS.wasmHeavyDesktop;
    }
    return FILE_PREVIEW_LIMITS[tier];
}

/** Whole MiB for copy such as "File exceeds 48 MiB". */
export function formatPreviewLimit(bytes: number): string {
    return String(Math.max(1, Math.round(bytes / MIB)));
}
