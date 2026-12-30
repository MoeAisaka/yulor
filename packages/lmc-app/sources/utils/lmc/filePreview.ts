import { isBinaryExtension, resolveFileImageMime } from './fileKinds';
import { parseDocx, parseXlsx, type DocxPreview, type XlsxPreview } from './officePreview';
import type { PptxPreview } from './pptxPreview';
import { isRichTextKind, type RichTextKind } from './richTextKinds';
import { looksLikeSvg } from './svgSniff';
import { decodeTextBytes } from './textBytes';
import type { ArchivePreview } from './archivePreview';
import type { EpubPreview } from './epubPreview';
import type { XmindPreview } from './xmindPreview';

import {
    PLAIN_TEXT_RENDER_MAX_CHARS,
    PLAIN_TEXT_RENDER_MAX_LINES,
} from './filePreviewLimits';
export {
    CODE_EDITOR_MAX_LINES,
    FILE_PREVIEW_LIMITS,
    LARGE_FILE_RICH_FEATURES_MAX_BYTES,
    PLAIN_TEXT_RENDER_MAX_CHARS,
    PLAIN_TEXT_RENDER_MAX_LINES,
    TEXT_PREFIX_PREVIEW_BYTES,
    formatPreviewLimit,
    resolveFilePreviewLimit,
} from './filePreviewLimits';
export { looksLikeSvg };

export interface TextPreviewTruncation {
    shownBytes: number;
    totalBytes: number;
    shownLines: number;
    reason: 'file_size' | 'line_count' | 'char_count';
}

type UrlKind = 'image' | 'pdf' | 'svg' | 'audio' | 'video';
type DocumentKind = 'xlsx' | 'docx' | 'pptx' | 'xls' | 'doc' | 'ppt' | 'odt' | 'ods' | 'odp' | 'rtf';
/** Containers and assets read as bytes. */
type PackageKind = 'archive' | 'xmind' | 'epub' | 'lottie' | 'font';
/** Phase 2 professional design, database, columnar, and 3D assets. */
type HeavyAssetKind = 'psd' | 'tiff' | 'heic' | 'sqlite' | 'parquet' | 'model3d' | 'ai';
type TextKind = 'markdown' | 'text' | 'html' | 'csv' | 'tsv';
export type FilePreviewKind = TextKind | 'json' | UrlKind | DocumentKind | PackageKind | HeavyAssetKind | RichTextKind;
export type Model3dFormat = 'glb' | 'gltf' | 'stl' | 'obj';
/**
 * Parsed preview. Several formats share one shape: `.xls`/`.ods` become an
 * `xlsx` workbook, `.doc`/`.odt`/`.rtf` a `docx` document, `.ppt`/`.odp` a
 * `pptx` deck, and PDF-compatible `.ai` becomes a `pdf` document.
 * `blob` lets the PDF viewer read the bytes without a second fetch.
 * Rich text kinds carry their source; the viewer parses it when it opens, so
 * the workspace panel can show the same preview for text being edited.
 */
export type FilePreviewData =
    | { kind: TextKind; text: string; truncation?: TextPreviewTruncation }
    | { kind: 'json'; text: string; value: unknown; valid: boolean; lines: boolean; truncation?: TextPreviewTruncation }
    | { kind: UrlKind; url: string; mime?: string; blob?: Blob }
    | { kind: RichTextKind; text: string; bytes?: Uint8Array; truncation?: TextPreviewTruncation }
    | { kind: 'lottie' | 'font'; data: ArrayBuffer }
    | { kind: 'psd'; data: ArrayBuffer; thumbnailOnly?: boolean; fileSizeBytes?: number }
    | { kind: 'tiff' | 'sqlite' | 'parquet'; data: ArrayBuffer }
    | { kind: 'heic'; data: ArrayBuffer; blobUrl: string; mime: string }
    | { kind: 'model3d'; data: ArrayBuffer; format: Model3dFormat }
    | { kind: 'ai-fallback'; name: string; fileSizeBytes: number }
    | XlsxPreview
    | DocxPreview
    | PptxPreview
    | ArchivePreview
    | XmindPreview
    | EpubPreview;

/** Releases any Blob object URLs owned by a parsed preview payload. */
export function revokeFilePreviewUrls(preview: FilePreviewData | null | undefined): void {
    if (!preview) return;
    if ('url' in preview && preview.url) URL.revokeObjectURL(preview.url);
    if ('blobUrl' in preview && preview.blobUrl) URL.revokeObjectURL(preview.blobUrl);
}

const BINARY_KINDS: ReadonlySet<FilePreviewKind> = new Set<FilePreviewKind>([
    'image', 'pdf', 'svg', 'audio', 'video', 'xlsx', 'docx', 'pptx', 'xls', 'doc', 'ppt', 'odt', 'ods', 'odp', 'rtf',
    'archive', 'xmind', 'epub', 'lottie', 'font',
    'psd', 'tiff', 'heic', 'sqlite', 'parquet', 'model3d', 'ai',
]);

/** Kinds read as bytes (not UTF-8 text): callers must not route them through a text viewer. */
export function isBinaryPreviewKind(kind: FilePreviewKind | null | undefined): boolean {
    return Boolean(kind && BINARY_KINDS.has(kind));
}

/**
 * Text-like formats that can safely render a bounded leading head slice when a
 * multi-megabyte file exceeds the full-load browser text budget. Excludes HTML
 * (needs intact markup for sandboxed iframe rendering) and SVG/binary/media.
 */
export function isPrefixPreviewableTextKind(kind: FilePreviewKind | null | undefined): boolean {
    if (!kind || kind === 'html' || isBinaryPreviewKind(kind)) return false;
    return true;
}

/**
 * Clamps any string for safe rendering inside a non-virtualized DOM `<Text>` node,
 * scanning in O(renderedChars) without allocating a million-element `.split('\n')` array.
 */
export function clampPlainTextForDom(
    text: string,
    maxChars: number = PLAIN_TEXT_RENDER_MAX_CHARS,
    maxLines: number = PLAIN_TEXT_RENDER_MAX_LINES,
): { text: string; truncated: boolean; shownLines: number; reason?: 'char_count' | 'line_count' } {
    if (!text) return { text: '', truncated: false, shownLines: 1 };
    const limit = Math.min(text.length, Math.max(1, maxChars));
    let lines = 1;
    let cutAt = limit;
    let truncatedByLines = false;
    for (let i = 0; i < limit; i += 1) {
        if (text.charCodeAt(i) === 10) {
            if (lines >= maxLines) {
                cutAt = i;
                truncatedByLines = true;
                break;
            }
            lines += 1;
        }
    }
    const truncatedByChars = !truncatedByLines && text.length > limit;
    if (!truncatedByLines && !truncatedByChars) {
        return { text, truncated: false, shownLines: lines };
    }
    let slice = text.slice(0, cutAt);
    if (truncatedByChars) {
        // Trim partial trailing line when cutting by character budget so lines stay readable.
        const lastNl = slice.lastIndexOf('\n');
        if (lastNl > Math.floor(slice.length * 0.5)) {
            slice = slice.slice(0, lastNl);
        }
    }
    let shownLines = 1;
    for (let i = slice.indexOf('\n'); i >= 0; i = slice.indexOf('\n', i + 1)) shownLines += 1;
    return {
        text: slice,
        truncated: true,
        shownLines,
        reason: truncatedByLines ? 'line_count' : 'char_count',
    };
}

/**
 * Decodes a leading byte prefix of an oversized text file cleanly (dropping any
 * trailing broken multi-byte UTF-8 rune and partial final line) and clamps to safe
 * DOM char/line limits so multi-million-line files never hang or OOM the browser.
 */
export function buildTruncatedTextPreview(
    prefixBytes: Uint8Array,
    totalBytes: number,
    maxChars: number = PLAIN_TEXT_RENDER_MAX_CHARS,
    maxLines: number = PLAIN_TEXT_RENDER_MAX_LINES,
): { text: string; truncation: TextPreviewTruncation } {
    let decoded = decodeTextBytes(prefixBytes);
    // Drop trailing replacement characters produced by slicing mid-UTF-8 codepoint.
    decoded = decoded.replace(/\uFFFD+$/, '');
    if (totalBytes > prefixBytes.byteLength) {
        const lastNl = decoded.lastIndexOf('\n');
        if (lastNl > 0) {
            decoded = decoded.slice(0, lastNl);
        }
    }
    const clamped = clampPlainTextForDom(decoded, maxChars, maxLines);
    const shownBytes = Math.min(totalBytes, new TextEncoder().encode(clamped.text).byteLength);
    return {
        text: clamped.text,
        truncation: {
            shownBytes,
            totalBytes: Math.max(totalBytes, shownBytes),
            shownLines: clamped.shownLines,
            reason: totalBytes > prefixBytes.byteLength ? 'file_size' : (clamped.reason ?? 'file_size'),
        },
    };
}

const DOCUMENT_MIMES: Record<string, DocumentKind> = {
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
    'application/vnd.ms-excel': 'xls',
    'application/msword': 'doc',
    'application/vnd.ms-powerpoint': 'ppt',
    'application/vnd.oasis.opendocument.text': 'odt',
    'application/vnd.oasis.opendocument.spreadsheet': 'ods',
    'application/vnd.oasis.opendocument.presentation': 'odp',
    'application/rtf': 'rtf',
    'text/rtf': 'rtf',
};
const DOCUMENT_EXTENSIONS: Record<string, DocumentKind> = {
    xlsx: 'xlsx', xlsm: 'xlsx', docx: 'docx', docm: 'docx', pptx: 'pptx', pptm: 'pptx', ppsx: 'pptx',
    xls: 'xls', doc: 'doc', ppt: 'ppt', pps: 'ppt', odt: 'odt', ods: 'ods', odp: 'odp', rtf: 'rtf',
};
const HEAVY_ASSET_EXTENSIONS: Record<string, HeavyAssetKind> = {
    psd: 'psd', psb: 'psd',
    tif: 'tiff', tiff: 'tiff',
    heic: 'heic', heif: 'heic',
    ai: 'ai',
    sqlite: 'sqlite', sqlite3: 'sqlite', db: 'sqlite',
    parquet: 'parquet',
    glb: 'model3d', gltf: 'model3d', stl: 'model3d', obj: 'model3d',
};
const HEAVY_ASSET_MIMES: Record<string, HeavyAssetKind> = {
    'image/vnd.adobe.photoshop': 'psd',
    'application/x-photoshop': 'psd',
    'image/tiff': 'tiff',
    'image/heic': 'heic',
    'image/heif': 'heic',
    'image/heic-sequence': 'heic',
    'image/heif-sequence': 'heic',
    'application/vnd.sqlite3': 'sqlite',
    'application/x-sqlite3': 'sqlite',
    'application/vnd.apache.parquet': 'parquet',
    'model/gltf-binary': 'model3d',
    'model/gltf+json': 'model3d',
    'model/stl': 'model3d',
    'model/obj': 'model3d',
};
const PACKAGE_EXTENSIONS: Record<string, PackageKind> = {
    zip: 'archive', tar: 'archive', tgz: 'archive', gz: 'archive',
    xmind: 'xmind', epub: 'epub', lottie: 'lottie', woff: 'font', woff2: 'font', ttf: 'font', otf: 'font',
};
const PACKAGE_MIMES: Record<string, PackageKind> = {
    'application/zip': 'archive', 'application/x-zip-compressed': 'archive', 'application/x-tar': 'archive',
    'application/gzip': 'archive', 'application/x-gzip': 'archive', 'application/epub+zip': 'epub',
    'font/woff': 'font', 'font/woff2': 'font', 'font/ttf': 'font', 'font/otf': 'font',
};
const RICH_TEXT_EXTENSIONS: Record<string, RichTextKind> = {
    ipynb: 'ipynb', har: 'har', diff: 'diff', patch: 'diff', yaml: 'structured', yml: 'structured', toml: 'structured', xml: 'structured', plist: 'structured',
    log: 'log', mmd: 'mermaid', mermaid: 'mermaid', excalidraw: 'excalidraw', drawio: 'drawio', dio: 'drawio',
    eml: 'eml', ics: 'ics', vcf: 'vcf', srt: 'subtitle', vtt: 'subtitle', ass: 'subtitle', ssa: 'subtitle',
};
const RICH_TEXT_MIMES: Record<string, RichTextKind> = {
    'message/rfc822': 'eml', 'text/calendar': 'ics', 'text/vcard': 'vcf', 'text/x-vcard': 'vcf', 'text/vtt': 'subtitle', 'application/x-subrip': 'subtitle',
    'application/x-ipynb+json': 'ipynb', 'application/xml': 'structured', 'text/xml': 'structured', 'application/yaml': 'structured', 'application/x-yaml': 'structured', 'application/toml': 'structured',
};
const AUDIO_TYPES: Record<string, string> = {
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg',
    m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', weba: 'audio/webm',
};
const VIDEO_TYPES: Record<string, string> = {
    mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
};
const MEDIA_MIME_ALIASES: Record<string, string> = { 'audio/mp3': 'audio/mpeg', 'audio/x-wav': 'audio/wav', 'audio/wave': 'audio/wav', 'audio/x-m4a': 'audio/mp4', 'audio/x-flac': 'audio/flac' };
const ALLOWED_MEDIA = new Set([...Object.values(AUDIO_TYPES), ...Object.values(VIDEO_TYPES)]);
const MAX_JSON_TREE_CHARS = 5 * 1024 * 1024;
const MAX_JSONL_LINES = 5000;

/** Validated audio/video MIME from metadata or, failing that, the file name. */
export function resolveMediaMime(name: string, mimeType = ''): string | undefined {
    const raw = normalizedMime(mimeType);
    const mime = MEDIA_MIME_ALIASES[raw] ?? raw;
    if (ALLOWED_MEDIA.has(mime)) return mime;
    const ext = extension(name);
    return AUDIO_TYPES[ext] ?? VIDEO_TYPES[ext];
}

/** Parses JSON or JSON Lines; on failure the raw text is still shown. */
export function parseJsonPreview(text: string, lines: boolean): { value: unknown; valid: boolean } {
    const source = text.replace(/^\uFEFF/, '');
    if (source.length > MAX_JSON_TREE_CHARS) return { value: undefined, valid: false };
    try {
        if (!lines) return { value: JSON.parse(source), valid: true };
        const rows = source.split(/\r?\n/).filter(line => line.trim());
        if (rows.length > MAX_JSONL_LINES) return { value: undefined, valid: false };
        return { value: rows.map(line => JSON.parse(line)), valid: true };
    } catch {
        return { value: undefined, valid: false };
    }
}

const literalExtensions = new Set((
    'txt json jsonl ini conf cfg css scss less js jsx mjs cjs mts cts ts tsx py sh bash zsh sql go rs java kt kts swift'
    + ' c h cc cxx cpp hpp php rb rst vue svelte prisma proto graphql gql tf hcl env properties lock gradle cmake nix zig lua r dart'
    + ' scala ex exs clj hs ml sol wgsl glsl'
).split(' '));
const literalNames = new Set(['dockerfile', 'makefile', '.gitignore', '.gitattributes', '.editorconfig', '.npmrc', '.dockerignore']);

function normalizedMime(mime: string) {
    return mime.split(';', 1)[0].trim().toLowerCase();
}

function extension(path: string) {
    return /\.([^./\\]+)$/.exec(path.toLowerCase())?.[1] ?? '';
}

/** Finds `%PDF-` within the leading header slice of PDF-compatible Adobe Illustrator `.ai` files. */
export function findPdfSignatureOffset(head: Uint8Array): number {
    for (let i = 0; i + 5 <= head.byteLength; i += 1) {
        if (head[i] === 0x25 && head[i + 1] === 0x50 && head[i + 2] === 0x44 && head[i + 3] === 0x46 && head[i + 4] === 0x2d) {
            return i;
        }
    }
    return -1;
}

export function getFilePreviewKind(name: string, mimeType = ''): FilePreviewKind | null {
    const mime = normalizedMime(mimeType);
    const ext = extension(name);
    if (mime === 'application/pdf') return 'pdf';
    if (mime === 'image/svg+xml' || ext === 'svg') return 'svg';
    // Windows registers `application/vnd.ms-excel` for .csv too, so a known
    // document extension wins and the legacy MIME never overrides a text name.
    if (Object.hasOwn(DOCUMENT_EXTENSIONS, ext)) return DOCUMENT_EXTENSIONS[ext];
    if (Object.hasOwn(DOCUMENT_MIMES, mime) && !['csv', 'tsv', 'txt'].includes(ext)) return DOCUMENT_MIMES[mime];
    if (Object.hasOwn(HEAVY_ASSET_EXTENSIONS, ext)) return HEAVY_ASSET_EXTENSIONS[ext];
    if (Object.hasOwn(PACKAGE_EXTENSIONS, ext)) return PACKAGE_EXTENSIONS[ext];
    if (/\.(drawio|dio)\.xml$/i.test(name)) return 'drawio';
    if (Object.hasOwn(RICH_TEXT_EXTENSIONS, ext)) return RICH_TEXT_EXTENSIONS[ext];
    const media = resolveMediaMime(name, mimeType);
    if (media) return media.startsWith('video/') ? 'video' : 'audio';
    if (resolveFileImageMime('', mime)) return 'image';
    if (ext === 'pdf') return 'pdf';
    if (resolveFileImageMime(name, mime, true)) return 'image';
    if (mime === 'text/html' || mime === 'application/xhtml+xml' || ['html', 'htm', 'xhtml'].includes(ext)) return 'html';
    if (['md', 'markdown'].includes(ext) || /^text\/(markdown|x-markdown)$/.test(mime)) return 'markdown';
    if (ext === 'tsv' || mime === 'text/tab-separated-values') return 'tsv';
    if (ext === 'csv' || mime === 'text/csv') return 'csv';
    if (['json', 'jsonl', 'ndjson'].includes(ext) || mime === 'application/json' || mime === 'application/x-ndjson') return 'json';
    if (isBinaryExtension(name)) return null;
    // Generic metadata only decides for names that say nothing themselves.
    if (!literalExtensions.has(ext)) {
        if (Object.hasOwn(HEAVY_ASSET_MIMES, mime)) return HEAVY_ASSET_MIMES[mime];
        if (Object.hasOwn(PACKAGE_MIMES, mime)) return PACKAGE_MIMES[mime];
        if (Object.hasOwn(RICH_TEXT_MIMES, mime)) return RICH_TEXT_MIMES[mime];
    }
    const base = name.split(/[/\\]/).pop()?.toLowerCase() ?? '';
    if (mime.startsWith('text/') ||
        literalExtensions.has(ext) || literalNames.has(base) || base.startsWith('.env.')) return 'text';
    return null;
}

export async function readFilePreview(blob: Blob, kind: FilePreviewKind, name: string, mimeType = ''): Promise<FilePreviewData> {
    if (kind === 'pdf') {
        // The native PDF reader requires a non-sandboxed frame. Never send it
        // arbitrary HTML or a Blob whose active content type came from metadata.
        if (await blob.slice(0, 5).text() !== '%PDF-') throw new Error('Invalid PDF');
        const pdf = blob.slice(0, blob.size, 'application/pdf');
        return { kind, url: URL.createObjectURL(pdf), blob: pdf };
    }
    if (kind === 'image') {
        const mime = resolveFileImageMime(name, mimeType, true);
        if (!mime) throw new Error('Unsupported image');
        return { kind, url: URL.createObjectURL(blob.slice(0, blob.size, mime)) };
    }
    if (kind === 'svg') {
        // Rendered only through <img>, where SVG scripts and external loads never run.
        if (!looksLikeSvg(await blob.slice(0, 4096).text())) throw new Error('Invalid SVG');
        return { kind, url: URL.createObjectURL(blob.slice(0, blob.size, 'image/svg+xml')), mime: 'image/svg+xml' };
    }
    if (kind === 'audio' || kind === 'video') {
        const mime = resolveMediaMime(name, mimeType);
        if (!mime || (kind === 'video') !== mime.startsWith('video/')) throw new Error('Unsupported media');
        return { kind, url: URL.createObjectURL(blob.slice(0, blob.size, mime)), mime };
    }
    if (kind === 'xlsx') return parseXlsx(new Uint8Array(await blob.arrayBuffer()));
    if (kind === 'docx') return parseDocx(new Uint8Array(await blob.arrayBuffer()));
    // The rarer parsers load only when a file of that kind is opened.
    if (kind === 'pptx') return (await import('./pptxPreview')).parsePptx(new Uint8Array(await blob.arrayBuffer()));
    if (kind === 'xls') return (await import('./xlsPreview')).parseXls(new Uint8Array(await blob.arrayBuffer()));
    if (kind === 'doc') return (await import('./docPreview')).parseDoc(new Uint8Array(await blob.arrayBuffer()));
    if (kind === 'ppt') return (await import('./pptPreview')).parsePpt(new Uint8Array(await blob.arrayBuffer()));
    if (kind === 'ai') {
        const head = new Uint8Array(await blob.slice(0, 16 * 1024).arrayBuffer());
        const pdfOffset = findPdfSignatureOffset(head);
        if (pdfOffset >= 0) {
            const pdf = blob.slice(pdfOffset, blob.size, 'application/pdf');
            return { kind: 'pdf', url: URL.createObjectURL(pdf), blob: pdf };
        }
        return { kind: 'ai-fallback', name, fileSizeBytes: blob.size };
    }
    if (kind === 'psd') return { kind: 'psd', data: await blob.arrayBuffer(), fileSizeBytes: blob.size };
    if (kind === 'tiff' || kind === 'sqlite' || kind === 'parquet') return { kind, data: await blob.arrayBuffer() };
    if (kind === 'heic') {
        const mime = normalizedMime(mimeType) === 'image/heif' || extension(name) === 'heif' ? 'image/heif' : 'image/heic';
        const data = await blob.arrayBuffer();
        const typedBlob = new Blob([data], { type: mime });
        return { kind: 'heic', data, blobUrl: URL.createObjectURL(typedBlob), mime };
    }
    if (kind === 'model3d') {
        const ext = extension(name);
        const format: Model3dFormat = ext === 'gltf' ? 'gltf' : ext === 'stl' ? 'stl' : ext === 'obj' ? 'obj' : 'glb';
        return { kind: 'model3d', data: await blob.arrayBuffer(), format };
    }
    if (kind === 'odt' || kind === 'ods' || kind === 'odp') {
        const odf = await import('./odfRtfPreview');
        const bytes = new Uint8Array(await blob.arrayBuffer());
        return kind === 'odt' ? odf.parseOdt(bytes) : kind === 'ods' ? odf.parseOds(bytes) : odf.parseOdp(bytes);
    }
    if (kind === 'rtf') return (await import('./odfRtfPreview')).parseRtf(new Uint8Array(await blob.arrayBuffer()));
    if (kind === 'archive') return (await import('./archivePreview')).parseArchive(new Uint8Array(await blob.arrayBuffer()), name);
    if (kind === 'xmind') return (await import('./xmindPreview')).parseXmind(new Uint8Array(await blob.arrayBuffer()));
    if (kind === 'epub') return (await import('./epubPreview')).parseEpub(new Uint8Array(await blob.arrayBuffer()));
    if (kind === 'lottie' || kind === 'font') return { kind, data: await blob.arrayBuffer() };
    if (isRichTextKind(kind)) {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        // Mail parts declare their own encodings, so the parser needs the original bytes.
        return kind === 'eml' ? { kind, text: decodeTextBytes(bytes), bytes } : { kind, text: decodeTextBytes(bytes) };
    }
    if (kind === 'json') {
        const text = await blob.text();
        const lines = /\.(jsonl|ndjson)$/i.test(name) || normalizedMime(mimeType) === 'application/x-ndjson';
        return { kind, text, lines, ...parseJsonPreview(text, lines) };
    }
    return { kind, text: await blob.text() };
}

const MAX_ROWS = 200;
const MAX_COLUMNS = 40;
const MAX_FIELD_LENGTH = 512;
const MAX_SCAN_LENGTH = 1024 * 1024;

// Keep the displayed sample bounded. Quoted fields can contain separators,
// escaped quotes or line breaks. Keep empty fields in their original columns.
export function readTableSample(text: string, separator: ',' | '\t') {
    const source = text.replace(/^\uFEFF/, '');
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    let rowStart = 0;
    const scanEnd = Math.min(source.length, MAX_SCAN_LENGTH);
    let truncated = scanEnd < source.length;

    const append = (character: string) => {
        if (field.length < MAX_FIELD_LENGTH) field += character;
        else truncated = true;
    };
    const finishField = () => {
        if (row.length < MAX_COLUMNS) row.push(field);
        else truncated = true;
        field = '';
    };
    const finishRow = () => {
        finishField();
        rows.push(row);
        row = [];
    };

    for (let i = 0; i < scanEnd; i += 1) {
        const character = source[i];
        if (quoted) {
            if (character !== '"') append(character);
            else if (source[i + 1] === '"') {
                append('"');
                i += 1;
            } else quoted = false;
        } else if (character === '"' && !field) {
            quoted = true;
        } else if (character === separator) {
            finishField();
        } else if (character === '\r' || character === '\n') {
            if (character === '\r' && source[i + 1] === '\n') i += 1;
            finishRow();
            rowStart = i + 1;
            if (rows.length === MAX_ROWS) return { rows, truncated: truncated || i + 1 < source.length };
        } else {
            append(character);
        }
    }
    if (scanEnd === source.length && rowStart < scanEnd) finishRow();
    return { rows, truncated };
}

export function staticHtmlPreview(source: string): string {
    // Parse inside inert template contents. The resulting document is rendered
    // with a separate opaque origin and a CSP that blocks external resources.
    const template = document.createElement('template');
    template.innerHTML = source;
    template.content.querySelectorAll('base, meta, link, script, iframe, frame, object, embed, portal, fencedframe, template').forEach(node => node.remove());
    template.content.querySelectorAll('[href], [xlink\\:href]').forEach(node => {
        node.removeAttribute('href');
        node.removeAttribute('xlink:href');
    });
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'"></head><body>${template.innerHTML}</body></html>`;
}

/**
 * Opaque-origin CSP for interactive HTML previews. Inline/blob/data scripts and
 * styles run (self-contained `data:` ES module URIs are required because an
 * opaque-origin `srcdoc` frame cannot import parent-origin `blob:` modules),
 * while subresource/network/form exfiltration paths (fetch, XHR, WebSocket,
 * remote images, frames, forms) stay closed. `base-uri about:` permits only our
 * injected `<base href="about:srcdoc">` (author `<base>` tags are stripped
 * below), preventing `#fragment` anchors and relative `location` updates from
 * resolving against the parent app URL and hitting `X-Frame-Options: DENY` /
 * `frame-ancestors 'none'`. Note that browser `allow-scripts` iframes
 * inherently retain script-driven `location.href` self-navigation within the
 * opaque frame.
 */
export const INTERACTIVE_HTML_CSP = "default-src 'none'; script-src 'unsafe-inline' blob: data:; style-src 'unsafe-inline' blob:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri about:";

const INTERACTIVE_STRIPPED_SELECTOR = 'base, link, meta[http-equiv], iframe, frame, frameset, object, embed, portal, fencedframe';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const INTERACTIVE_FORM_SUBMIT_GUARD = "document.addEventListener('submit',function(e){if(e.defaultPrevented)return;var s=e.submitter,t=e.target;var m=(s&&s.getAttribute&&s.getAttribute('formmethod'))||(t&&t.getAttribute&&t.getAttribute('method'))||'';if(String(m).toLowerCase()==='dialog')return;e.preventDefault();},false);";
const DARK_CANVAS_STYLE = ':root{color-scheme:dark}html,body{background:#111111;color:#EDEDED}';

/** True when the markup requests a script from a remote URL (`http(s):` or protocol-relative). Pure text scan, nothing is executed. */
export function detectExternalScriptRefs(source: string): boolean {
    const tag = /<script\b[^>]*>/gi;
    let match: RegExpExecArray | null;
    while ((match = tag.exec(source))) {
        const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[0]);
        const value = (src?.[1] ?? src?.[2] ?? src?.[3] ?? '').trim();
        if (/^(?:https?:)?\/\//i.test(value)) return true;
    }
    return false;
}

function isSafeFragmentHref(raw: string | null): boolean {
    if (!raw) return false;
    return raw.trim().startsWith('#');
}

/**
 * Builds a self-contained interactive document for a sandboxed iframe
 * (`sandbox="allow-scripts allow-forms"`, no same-origin). Framing, `<link>`,
 * document-policy tags, navigation targets, form action URLs and non-fragment
 * anchor URLs are removed; `<base href="about:srcdoc">` pins `#fragment` links
 * to the srcdoc frame instead of the parent app URL; scripts, styles, inline
 * handlers, `#fragment` TOC anchors, SVG, canvas and forms are kept. Works for
 * full documents and bare fragments.
 */
export function interactiveHtmlPreview(source: string, opts: { dark?: boolean } = {}): string {
    // DOMParser keeps parsed scripts inert, so nothing runs while sanitising.
    const parsed = new DOMParser().parseFromString(source, 'text/html');
    parsed.querySelectorAll(INTERACTIVE_STRIPPED_SELECTOR).forEach(node => node.remove());
    parsed.querySelectorAll('a, area').forEach(node => {
        if (node.hasAttribute('href') && !isSafeFragmentHref(node.getAttribute('href'))) {
            node.removeAttribute('href');
        }
        if (node.hasAttribute('xlink:href') && !isSafeFragmentHref(node.getAttribute('xlink:href'))) {
            node.removeAttribute('xlink:href');
        }
        if (node.hasAttributeNS?.(XLINK_NS, 'href') && !isSafeFragmentHref(node.getAttributeNS(XLINK_NS, 'href'))) {
            node.removeAttributeNS(XLINK_NS, 'href');
        }
    });
    parsed.querySelectorAll('a[target], area[target], form[target]').forEach(node => {
        node.removeAttribute('target');
    });
    parsed.querySelectorAll('form[action]').forEach(node => {
        node.removeAttribute('action');
    });
    parsed.querySelectorAll('button[formaction], input[formaction], button[formtarget], input[formtarget]').forEach(node => {
        node.removeAttribute('formaction');
        node.removeAttribute('formtarget');
    });
    const head = parsed.head;
    const policy = parsed.createElement('meta');
    policy.setAttribute('http-equiv', 'Content-Security-Policy');
    policy.setAttribute('content', INTERACTIVE_HTML_CSP);
    const charset = parsed.createElement('meta');
    charset.setAttribute('charset', 'utf-8');
    // Pin base URI to about:srcdoc so #fragment links and relative location
    // updates stay inside the preview document instead of inheriting the parent
    // Yulor URL (which refuses framing via X-Frame-Options: DENY).
    const base = parsed.createElement('base');
    base.setAttribute('href', 'about:srcdoc');
    // Keep bare form submits from reloading about:srcdoc? while still running
    // any author onsubmit listeners first (bubble phase).
    const guard = parsed.createElement('script');
    guard.setAttribute('data-yulor-preview-guard', 'true');
    guard.textContent = INTERACTIVE_FORM_SUBMIT_GUARD;
    // The policy must come first so it covers every script that follows.
    head.insertBefore(charset, head.firstChild);
    head.insertBefore(policy, charset.nextSibling);
    head.insertBefore(base, policy.nextSibling);
    head.insertBefore(guard, base.nextSibling);
    if (!head.querySelector('meta[name="viewport"]')) {
        const viewport = parsed.createElement('meta');
        viewport.setAttribute('name', 'viewport');
        viewport.setAttribute('content', 'width=device-width,initial-scale=1');
        head.insertBefore(viewport, guard.nextSibling);
    }
    if (opts.dark) {
        const style = parsed.createElement('style');
        style.textContent = DARK_CANVAS_STYLE;
        head.appendChild(style);
    }
    return `<!doctype html>${parsed.documentElement.outerHTML}`;
}
