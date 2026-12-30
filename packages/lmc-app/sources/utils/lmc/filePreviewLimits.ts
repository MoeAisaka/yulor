import type { FilePreviewKind } from './filePreview';

const MIB = 1024 * 1024;

/** Default legacy single limit (kept for callers that pass an explicit legacy constant). */
export const DEFAULT_FILE_PREVIEW_LIMIT = 32 * MIB;

/** Prefix bytes read for oversized PSD files to extract embedded thumbnails without loading full binaries. */
export const PSD_PREFIX_THUMBNAIL_BYTES = 2 * MIB;

/** Safe leading prefix read for oversized text/code/log/csv/json files so previews stay instant without OOM. */
export const TEXT_PREFIX_PREVIEW_BYTES = 256 * 1024;

/** Hard DOM safety caps whenever text falls back to a non-virtualized plain `<Text>` node. */
export const PLAIN_TEXT_RENDER_MAX_CHARS = 200_000;
export const PLAIN_TEXT_RENDER_MAX_LINES = 2_000;

/** Maximum line count handed to CodeMirror before falling back to bounded head preview. */
export const CODE_EDITOR_MAX_LINES = 30_000;

/** Above this size, skip 5-second background polling, regex symbol outlines, and full Markdown AST rendering. */
export const LARGE_FILE_RICH_FEATURES_MAX_BYTES = 512 * 1024;

/**
 * How much of a file the browser is asked to hold for a full preview. Text is
 * bounded at 2 MiB (larger text files automatically switch to a 256 KiB head
 * preview so multi-million-line logs/ID dumps never freeze or OOM the tab),
 * self-contained HTML reports get 16 MiB, documents 48 MiB, streaming media
 * 100 MiB, and WASM/JS-heap decoders (`wasmHeavy`) tighter desktop/mobile caps.
 */
export const FILE_PREVIEW_LIMITS = {
    text: 2 * MIB,
    html: 16 * MIB,
    document: 48 * MIB,
    media: 100 * MIB,
    wasmHeavyDesktop: 32 * MIB,
    wasmHeavyMobile: 16 * MIB,
} as const;

type PreviewTier = 'text' | 'html' | 'document' | 'media' | 'wasmHeavy';

const TIERS: Partial<Record<FilePreviewKind, PreviewTier>> = {
    html: 'html',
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
