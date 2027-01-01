/**
 * Markdown formatting, table adaptation, sensitive-content hints, and safe PKZIP
 * packaging for forwarding Yulor replies and files to DingTalk.
 *
 * DingTalk `sampleMarkdown` does not render GFM pipe tables cleanly on mobile and
 * `oapi.dingtalk.com/media/upload?type=file` only allows a strict Office/PDF/archive
 * extension allowlist. Converting tables into crisp mobile list cards, preserving
 * code fences across chunk splits, running all text transforms in guaranteed O(n)
 * linear time outside fenced code blocks, and auto-zipping unsupported extensions
 * asynchronously makes every forwarded reply fast, safe, and readable outside the LAN.
 */

import { promisify } from 'node:util';
import { deflateRaw, deflateRawSync } from 'node:zlib';
import { stripInlineComposerPrediction } from 'lmc-wire';
import { detectBotMediaMime, isBotUtf8TextAttachment, sanitizeBotMediaFileName } from './botMedia';

const deflateRawAsync = promisify(deflateRaw);

export const DINGTALK_FORWARD_MAX_CHUNKS = 4;
export const DINGTALK_FORWARD_CHUNK_MAX_CHARS = 4_000;
export const DINGTALK_UPLOAD_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const DINGTALK_UPLOAD_MAX_TOTAL_BYTES = 30 * 1024 * 1024;

const TRUNCATION_NOTE = '\n\n…（内容较长，已截断，完整内容请在 Yulor 中查看）';

const DINGTALK_IMAGE_MIMES: Readonly<Record<string, string>> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/bmp': 'bmp',
};

const DINGTALK_DIRECT_FILE_EXTS = new Set([
    'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'pdf', 'zip', 'rar',
]);

const RAR_MAGIC_V4 = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00];
const RAR_MAGIC_V5 = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00];

const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function sanitizeZipEntryName(raw: string): string {
    const base = raw
        .normalize('NFKC')
        .split(/[\\/]/)
        .pop()
        ?.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
        .replace(/^[.\s]+/, '')
        .trim();
    return base && base.length > 0 ? base.slice(0, 180) : 'attachment.bin';
}

function assembleSingleEntryZip(entryName: string, rawBuf: Buffer, deflated: Buffer): Buffer {
    const nameBuf = Buffer.from(entryName, 'utf8');
    const useDeflate = deflated.byteLength < rawBuf.byteLength;
    const payload = useDeflate ? deflated : rawBuf;
    const method = useDeflate ? 8 : 0;
    const checksum = crc32(rawBuf);
    const flags = 0x0800; // UTF-8 filename encoding
    const dosTime = 0;
    const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.byteLength, 18);
    localHeader.writeUInt32LE(rawBuf.byteLength, 22);
    localHeader.writeUInt16LE(nameBuf.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralOffset = localHeader.byteLength + nameBuf.byteLength + payload.byteLength;
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.byteLength, 20);
    centralHeader.writeUInt32LE(rawBuf.byteLength, 24);
    centralHeader.writeUInt16LE(nameBuf.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(0, 42);

    const centralSize = centralHeader.byteLength + nameBuf.byteLength;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(centralOffset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([localHeader, nameBuf, payload, centralHeader, nameBuf, eocd]);
}

/** Synchronous single-file PKZIP builder (used in unit tests). */
export function packSingleFileAsZip(rawFileName: string, content: Uint8Array): Buffer {
    const entryName = sanitizeZipEntryName(rawFileName);
    const rawBuf = Buffer.from(content.buffer, content.byteOffset, content.byteLength);
    const deflated = deflateRawSync(rawBuf, { level: 6 });
    return assembleSingleEntryZip(entryName, rawBuf, deflated);
}

/** Non-blocking single-file PKZIP builder using libuv worker-pool deflate. */
export async function packSingleFileAsZipAsync(rawFileName: string, content: Uint8Array): Promise<Buffer> {
    const entryName = sanitizeZipEntryName(rawFileName);
    const rawBuf = Buffer.from(content.buffer, content.byteOffset, content.byteLength);
    const deflated = await deflateRawAsync(rawBuf, { level: 6 });
    return assembleSingleEntryZip(entryName, rawBuf, deflated);
}

function hasPrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
    return bytes.length >= prefix.length && prefix.every((b, idx) => bytes[idx] === b);
}

function extensionOf(name: string): string {
    const m = /\.([A-Za-z0-9]{1,10})$/.exec(name);
    return m ? m[1].toLowerCase() : '';
}

function stripExtension(name: string): string {
    const ext = extensionOf(name);
    if (!ext) return name;
    return name.slice(0, -(ext.length + 1)) || name;
}

export type ClassifiedDingtalkUpload = {
    uploadType: 'image' | 'file';
    msgKind: 'image' | 'file';
    uploadName: string;
    originalName: string;
    fileType: string;
    mimeType: string;
    bytes: Uint8Array;
    zipped: boolean;
};

function classifyDirectCandidate(bytes: Uint8Array, rawFileName: string, index: number):
    | { direct: ClassifiedDingtalkUpload }
    | { needsZip: true; originalName: string } {
    const detectedMime = detectBotMediaMime(bytes, rawFileName);
    const originalName = sanitizeBotMediaFileName(rawFileName, detectedMime, index);
    const imageExt = DINGTALK_IMAGE_MIMES[detectedMime];
    if ((detectedMime === 'image/bmp' || detectedMime === 'image/gif') && isBotUtf8TextAttachment(bytes, originalName)) return { needsZip: true, originalName };
    if (imageExt) {
        const stem = stripExtension(originalName);
        const uploadName = extensionOf(originalName) === imageExt || (imageExt === 'jpg' && extensionOf(originalName) === 'jpeg')
            ? originalName
            : `${stem}.${imageExt}`;
        return {
            direct: {
                uploadType: 'image',
                msgKind: 'image',
                uploadName,
                originalName,
                fileType: imageExt,
                mimeType: detectedMime,
                bytes,
                zipped: false,
            },
        };
    }

    const ext = extensionOf(originalName);
    const isGenuineRar = ext === 'rar' && (hasPrefix(bytes, RAR_MAGIC_V4) || hasPrefix(bytes, RAR_MAGIC_V5));
    const isVerifiedDirectFile = DINGTALK_DIRECT_FILE_EXTS.has(ext) && (
        (ext === 'pdf' && detectedMime === 'application/pdf')
        || (ext === 'zip' && detectedMime === 'application/zip')
        || ((ext === 'docx' || ext === 'xlsx' || ext === 'pptx') && detectedMime.startsWith('application/vnd.openxmlformats-'))
        || ((ext === 'doc' || ext === 'xls' || ext === 'ppt') && (detectedMime.startsWith('application/vnd.ms-') || detectedMime === 'application/msword'))
        || isGenuineRar
    );

    if (isVerifiedDirectFile) {
        return {
            direct: {
                uploadType: 'file',
                msgKind: 'file',
                uploadName: originalName,
                originalName,
                fileType: ext,
                mimeType: detectedMime,
                bytes,
                zipped: false,
            },
        };
    }
    return { needsZip: true, originalName };
}

export function classifyDingtalkForwardFile(bytes: Uint8Array, rawFileName: string, index = 0): ClassifiedDingtalkUpload {
    const candidate = classifyDirectCandidate(bytes, rawFileName, index);
    if ('direct' in candidate) return candidate.direct;
    const zippedBytes = packSingleFileAsZip(candidate.originalName, bytes);
    const stem = stripExtension(candidate.originalName).slice(0, 100) || `attachment-${index + 1}`;
    return {
        uploadType: 'file',
        msgKind: 'file',
        uploadName: `${stem}.zip`,
        originalName: candidate.originalName,
        fileType: 'zip',
        mimeType: 'application/zip',
        bytes: zippedBytes,
        zipped: true,
    };
}

export async function classifyDingtalkForwardFileAsync(bytes: Uint8Array, rawFileName: string, index = 0): Promise<ClassifiedDingtalkUpload> {
    const candidate = classifyDirectCandidate(bytes, rawFileName, index);
    if ('direct' in candidate) return candidate.direct;
    const zippedBytes = await packSingleFileAsZipAsync(candidate.originalName, bytes);
    const stem = stripExtension(candidate.originalName).slice(0, 100) || `attachment-${index + 1}`;
    return {
        uploadType: 'file',
        msgKind: 'file',
        uploadName: `${stem}.zip`,
        originalName: candidate.originalName,
        fileType: 'zip',
        mimeType: 'application/zip',
        bytes: zippedBytes,
        zipped: true,
    };
}

/** Splits a GFM table row while preserving backslashes like `C:\Users` (only `\|` escapes a pipe). */
function splitTableRow(line: string): string[] {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
    const cells: string[] = [];
    let current = '';
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === '\\' && trimmed[i + 1] === '|') {
            current += '|';
            i += 1;
        } else if (ch === '|') {
            cells.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    cells.push(current.trim());
    return cells;
}

const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)+\|?\s*$/;

function renderTableAsDingtalkList(headers: string[], rows: string[][]): string {
    const cleanHeaders = headers.map((h) => h.trim());
    const out: string[] = [];
    for (const row of rows) {
        const cells = cleanHeaders.map((_, idx) => (row[idx] ?? '').trim());
        const lead = cells[0] || '';
        const pairs: string[] = [];
        for (let i = 1; i < cleanHeaders.length; i++) {
            const label = cleanHeaders[i];
            const val = cells[i];
            if (!val) continue;
            pairs.push(label ? `${label}：${val}` : val);
        }
        if (pairs.length === 0 && lead) {
            out.push(`- ${lead}`);
        } else if (cleanHeaders.length <= 4) {
            const headLabel = cleanHeaders[0] && !lead ? `${cleanHeaders[0]}：` : '';
            out.push(`- **${headLabel}${lead || '-'}**：${pairs.join(' ｜ ')}`);
        } else {
            out.push(`- **${lead || '-'}**`);
            for (const pair of pairs) {
                out.push(`  - ${pair}`);
            }
        }
    }
    return out.join('\n');
}

/**
 * Converts GFM pipe tables outside fenced code blocks into compact, mobile-friendly
 * DingTalk Markdown lists so tables never degrade into raw pipe lines.
 */
export function convertMarkdownTablesForDingtalk(markdown: string): string {
    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    const out: string[] = [];
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];
        const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
        if (fenceMatch) {
            const marker = fenceMatch[1][0];
            const len = fenceMatch[1].length;
            if (!inFence) {
                inFence = true;
                fenceChar = marker;
                fenceLen = len;
            } else if (marker === fenceChar && len >= fenceLen && /^\s*(`{3,}|~{3,})\s*$/.test(line)) {
                inFence = false;
                fenceChar = '';
                fenceLen = 0;
            }
            out.push(line);
            i += 1;
            continue;
        }
        if (!inFence && i + 1 < lines.length && line.includes('|') && lines[i + 1].length <= 2048 && TABLE_SEP_RE.test(lines[i + 1])) {
            const headers = splitTableRow(line);
            const sepCells = splitTableRow(lines[i + 1]);
            if (headers.length >= 2 && sepCells.length >= 2) {
                const rows: string[][] = [];
                let j = i + 2;
                while (j < lines.length) {
                    const rowLine = lines[j];
                    if (!rowLine.trim() || !rowLine.includes('|') || /^\s*(`{3,}|~{3,})/.test(rowLine)) break;
                    rows.push(splitTableRow(rowLine));
                    j += 1;
                }
                if (rows.length > 0) {
                    out.push(renderTableAsDingtalkList(headers, rows));
                    i = j;
                    continue;
                }
            }
        }
        out.push(line);
        i += 1;
    }
    return out.join('\n');
}

const SAVED_FILE_PATH_RE = /\/saved-files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

function rewriteSavedFileLinksLinear(
    text: string,
    onMarkdownLink: (label: string, uuid: string, offset: number) => string,
    onBareUrl: (uuid: string, offset: number) => string,
): string {
    if (!text.toLowerCase().includes('/saved-files/')) return text;
    SAVED_FILE_PATH_RE.lastIndex = 0;
    const out: string[] = [];
    let cursor = 0;
    let m: RegExpExecArray | null;
    while ((m = SAVED_FILE_PATH_RE.exec(text)) !== null) {
        const pathStart = m.index;
        if (pathStart < cursor) continue;
        const uuid = m[1];
        const pathEnd = pathStart + m[0].length;

        // Scan backwards within [cursor, pathStart) for an optional http(s):// origin prefix,
        // even when immediately preceded by CJK text or quotes (`详情见https://...`, `"https://..."`).
        let urlStart = pathStart;
        let scan = pathStart;
        while (scan > cursor) {
            const code = text.charCodeAt(scan - 1);
            if (code <= 32 || code === 60 /* < */ || code === 62 /* > */ || code === 40 /* ( */ || code === 41 /* ) */) {
                break;
            }
            scan -= 1;
        }
        if (scan < pathStart) {
            const segmentLower = text.slice(scan, pathStart).toLowerCase();
            const httpsPos = segmentLower.lastIndexOf('https://');
            const httpPos = segmentLower.lastIndexOf('http://');
            const schemeRel = Math.max(httpsPos, httpPos);
            if (schemeRel >= 0) {
                const schemeLen = schemeRel === httpsPos ? 8 : 7;
                if (scan + schemeRel + schemeLen < pathStart) {
                    urlStart = scan + schemeRel;
                }
            }
        }

        // Check if wrapped in Markdown link syntax `(!?)[label](url)`.
        let matchedMarkdown = false;
        if (urlStart >= cursor + 2 && text.charCodeAt(urlStart - 1) === 40 /* ( */ && text.charCodeAt(urlStart - 2) === 93 /* ] */) {
            let linkUrlEnd = pathEnd;
            if (linkUrlEnd < text.length && (text.charCodeAt(linkUrlEnd) === 63 /* ? */ || text.charCodeAt(linkUrlEnd) === 35 /* # */)) {
                linkUrlEnd += 1;
                while (linkUrlEnd < text.length) {
                    const code = text.charCodeAt(linkUrlEnd);
                    if (code <= 32 || code === 41 /* ) */) break;
                    linkUrlEnd += 1;
                }
            }
            if (linkUrlEnd < text.length && text.charCodeAt(linkUrlEnd) === 41 /* ) */) {
                // Find leftmost `[` in [cursor, urlStart - 2) with no intervening `]`, matching `\[([^\]]*)\]`.
                let openBracket = -1;
                for (let j = urlStart - 3; j >= cursor; j -= 1) {
                    const code = text.charCodeAt(j);
                    if (code === 93 /* ] */) break;
                    if (code === 91 /* [ */) openBracket = j;
                }
                if (openBracket >= 0) {
                    const tokenStart =
                        openBracket > cursor && text.charCodeAt(openBracket - 1) === 33 /* ! */
                            ? openBracket - 1
                            : openBracket;
                    const label = text.slice(openBracket + 1, urlStart - 2);
                    out.push(text.slice(cursor, tokenStart));
                    out.push(onMarkdownLink(label, uuid, tokenStart));
                    cursor = linkUrlEnd + 1;
                    SAVED_FILE_PATH_RE.lastIndex = cursor;
                    matchedMarkdown = true;
                }
            }
        }
        if (matchedMarkdown) continue;

        // Bare saved-file URL `(?:https?://[^\s<>]+)?/saved-files/<uuid>(?:[?#][^\s<>]*)?`.
        let bareStart = urlStart;
        if (bareStart === pathStart) {
            // Re-check allowing `(` / `)` inside non-markdown bare URLs if preceded by http(s)://
            let bareScan = pathStart;
            while (bareScan > cursor) {
                const code = text.charCodeAt(bareScan - 1);
                if (code <= 32 || code === 60 /* < */ || code === 62 /* > */) break;
                bareScan -= 1;
            }
            if (bareScan < pathStart) {
                const segLower = text.slice(bareScan, pathStart).toLowerCase();
                const httpsPos = segLower.lastIndexOf('https://');
                const httpPos = segLower.lastIndexOf('http://');
                const schemeRel = Math.max(httpsPos, httpPos);
                if (schemeRel >= 0) {
                    const schemeLen = schemeRel === httpsPos ? 8 : 7;
                    if (bareScan + schemeRel + schemeLen < pathStart) {
                        bareStart = bareScan + schemeRel;
                    }
                }
            }
        }
        let bareEnd = pathEnd;
        if (bareEnd < text.length && (text.charCodeAt(bareEnd) === 63 /* ? */ || text.charCodeAt(bareEnd) === 35 /* # */)) {
            bareEnd += 1;
            while (bareEnd < text.length) {
                const code = text.charCodeAt(bareEnd);
                if (code <= 32 || code === 60 /* < */ || code === 62 /* > */) break;
                bareEnd += 1;
            }
        }
        out.push(text.slice(cursor, bareStart));
        out.push(onBareUrl(uuid, bareStart));
        cursor = bareEnd;
        SAVED_FILE_PATH_RE.lastIndex = cursor;
    }
    if (cursor === 0) return text;
    out.push(text.slice(cursor));
    return out.join('');
}

export type ForwardAttachedFileMeta = {
    assetId?: string;
    name: string;
    originalName?: string;
    zipped?: boolean;
    msgKind?: 'image' | 'file';
    mediaId?: string;
};

const DINGTALK_EXTERNAL_LINK_PREFIX = 'dingtalk://dingtalkclient/page/link?url=';
const DINGTALK_EXTERNAL_LINK_MAX_URL_LEN = 2048;

/**
 * Wraps an outbound HTTP(S) URL in DingTalk's official `pc_slide=false` jump scheme so PC
 * DingTalk opens the page in the system default external browser instead of its ultra-narrow
 * built-in side panel, while Mobile DingTalk continues opening cleanly.
 * Strictly validates protocol/credentials and returns non-HTTP(S) or already-wrapped URLs as-is.
 */
export function toDingtalkExternalLinkUrl(rawUrl: string): string {
    if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > DINGTALK_EXTERNAL_LINK_MAX_URL_LEN) {
        return rawUrl;
    }
    if (/[\u0000-\u001f\u007f\s]/.test(rawUrl)) return rawUrl;
    if (!/^https?:\/\//i.test(rawUrl)) return rawUrl;
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return rawUrl;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return rawUrl;
    if (!parsed.hostname || parsed.username || parsed.password) return rawUrl;
    try {
        // Also percent-encode `(`, `)`, `'`, `*` so wrapped URLs stay safe inside Markdown
        // link destinations and remain strictly idempotent on repeated passes.
        const encoded = encodeURIComponent(rawUrl).replace(/[()*']/g, (ch) =>
            `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
        );
        return `${DINGTALK_EXTERNAL_LINK_PREFIX}${encoded}&pc_slide=false`;
    } catch {
        // Lone UTF-16 surrogates throw URIError in encodeURIComponent; leave raw URL intact.
        return rawUrl;
    }
}

function isEscapedAt(text: string, index: number): boolean {
    let slashes = 0;
    for (let k = index - 1; k >= 0 && text.charCodeAt(k) === 92 /* \ */; k -= 1) {
        slashes += 1;
    }
    return (slashes & 1) === 1;
}

function isUrlPrefixBoundary(prevChar: string): boolean {
    if (!prevChar) return true;
    const code = prevChar.charCodeAt(0);
    // Reject ASCII letters, digits, and URL-structural tokens so query values or schemes are never matched.
    if (
        (code >= 48 && code <= 57) // 0-9
        || (code >= 65 && code <= 90) // A-Z
        || (code >= 97 && code <= 122) // a-z
        || prevChar === '_' || prevChar === '=' || prevChar === '&' || prevChar === '%'
        || prevChar === '?' || prevChar === '#' || prevChar === '/' || prevChar === '@'
        || prevChar === ':'
    ) {
        return false;
    }
    return true;
}

function isBareUrlStopChar(code: number): boolean {
    if (code <= 32 || code === 127) return true; // whitespace & control
    // < > " ' ` * | (Markdown emphasis & table cell delimiters)
    if (code === 60 || code === 62 || code === 34 || code === 39 || code === 96 || code === 42 || code === 124) return true;
    // General Punctuation: dashes, curly quotes, ellipsis, bullets (– — ‘ ’ “ ” … •)
    if (code >= 0x2010 && code <= 0x2027) return true;
    // CJK punctuation & full-width forms (，。；：！？、（）【】《》「」)
    if ((code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) return true;
    return false;
}

function trimBareUrlTrailingPunct(raw: string): string {
    let end = raw.length;
    while (end > 0) {
        const ch = raw[end - 1];
        if (
            ch === '.' || ch === ',' || ch === ';' || ch === ':' || ch === '!' || ch === '?'
            || ch === ']' || ch === '}' || ch === '_' || ch === '~'
        ) {
            end -= 1;
            continue;
        }
        if (ch === ')') {
            let opens = 0;
            let closes = 0;
            for (let i = 0; i < end; i += 1) {
                if (raw.charCodeAt(i) === 40) opens += 1;
                else if (raw.charCodeAt(i) === 41) closes += 1;
            }
            if (closes > opens) {
                end -= 1;
                continue;
            }
        }
        break;
    }
    return raw.slice(0, end);
}

function wrapBareUrlsInPlainSlice(slice: string, streamingTail: boolean): string {
    if (!slice) return slice;
    let httpIdx = indexOfAsciiIgnoreCase(slice, 'http://', 0);
    let httpsIdx = indexOfAsciiIgnoreCase(slice, 'https://', 0);
    if (httpIdx < 0 && httpsIdx < 0) return slice;

    const out: string[] = [];
    let emitFrom = 0;
    let pos = 0;
    while (pos < slice.length) {
        if (httpIdx >= 0 && httpIdx < pos) httpIdx = indexOfAsciiIgnoreCase(slice, 'http://', pos);
        if (httpsIdx >= 0 && httpsIdx < pos) httpsIdx = indexOfAsciiIgnoreCase(slice, 'https://', pos);
        const idx = httpIdx >= 0 && httpsIdx >= 0 ? Math.min(httpIdx, httpsIdx) : (httpIdx >= 0 ? httpIdx : httpsIdx);
        if (idx < 0) break;

        const prev = idx > 0 ? slice[idx - 1] : '';
        if (!isUrlPrefixBoundary(prev)) {
            pos = idx + 7;
            continue;
        }
        const schemeLen = startsWithAsciiIgnoreCase(slice, idx, 'https://') ? 8 : 7;
        let end = idx + schemeLen;
        const cap = Math.min(slice.length, idx + DINGTALK_EXTERNAL_LINK_MAX_URL_LEN);
        while (end < cap && !isBareUrlStopChar(slice.charCodeAt(end))) {
            end += 1;
        }
        // If the URL exceeds the max length cap before hitting a stop char, skip the entire URL untouched.
        if (end === cap && end < slice.length && !isBareUrlStopChar(slice.charCodeAt(end))) {
            while (end < slice.length && !isBareUrlStopChar(slice.charCodeAt(end))) end += 1;
            pos = end;
            continue;
        }
        // While live-streaming the tail, skip an unfinished bare URL touching EOF.
        if (streamingTail && end === slice.length) {
            break;
        }
        const rawCandidate = slice.slice(idx, end);
        const isAutolink = prev === '<' && end < slice.length && slice[end] === '>';
        const cleanUrl = isAutolink ? rawCandidate : trimBareUrlTrailingPunct(rawCandidate);
        const wrapped = cleanUrl ? toDingtalkExternalLinkUrl(cleanUrl) : cleanUrl;
        if (cleanUrl && wrapped !== cleanUrl) {
            if (isAutolink) {
                out.push(slice.slice(emitFrom, idx - 1));
                out.push(`[${cleanUrl}](${wrapped})`);
                emitFrom = end + 1;
                pos = emitFrom;
            } else {
                out.push(slice.slice(emitFrom, idx));
                out.push(`[${cleanUrl}](${wrapped})`);
                emitFrom = idx + cleanUrl.length;
                pos = emitFrom;
            }
        } else {
            pos = Math.max(idx + schemeLen, end);
        }
    }
    if (emitFrom === 0) return slice;
    out.push(slice.slice(emitFrom));
    return out.join('');
}

function emitPlainWithShields(
    prose: string,
    from: number,
    to: number,
    shields: ReadonlyArray<readonly [number, number]>,
    shieldCursor: { idx: number },
    wrapBareUrls: boolean,
    streamingTail: boolean,
    out: string[],
): void {
    if (from >= to) return;
    if (!wrapBareUrls) {
        out.push(prose.slice(from, to));
        return;
    }
    let cur = from;
    while (shieldCursor.idx < shields.length && shields[shieldCursor.idx][1] <= cur) {
        shieldCursor.idx += 1;
    }
    while (shieldCursor.idx < shields.length && shields[shieldCursor.idx][0] < to) {
        const [sStart, sEnd] = shields[shieldCursor.idx];
        const clampedStart = Math.max(cur, sStart);
        const clampedEnd = Math.min(to, sEnd);
        if (clampedStart > cur) {
            out.push(wrapBareUrlsInPlainSlice(prose.slice(cur, clampedStart), false));
        }
        if (clampedEnd > clampedStart) {
            out.push(prose.slice(clampedStart, clampedEnd));
        }
        cur = clampedEnd;
        if (sEnd <= to) shieldCursor.idx += 1;
        else break;
    }
    if (cur < to) {
        out.push(wrapBareUrlsInPlainSlice(prose.slice(cur, to), streamingTail));
    }
}

function parseLinkDestination(prose: string, afterOpenParen: number): {
    urlStart: number;
    urlEnd: number;
    closeParen: number;
} | null {
    const limit = Math.min(prose.length, afterOpenParen + DINGTALK_EXTERNAL_LINK_MAX_URL_LEN + 256);
    let i = afterOpenParen;
    while (i < limit && (prose[i] === ' ' || prose[i] === '\t')) i += 1;
    if (i >= limit) return null;

    let urlStart = i;
    let urlEnd = i;
    if (prose[i] === '<') {
        urlStart = i + 1;
        const gt = prose.indexOf('>', urlStart);
        if (gt < 0 || gt > limit) return null;
        for (let k = urlStart; k < gt; k += 1) {
            const c = prose.charCodeAt(k);
            if (c === 10 || c === 13 || c === 60) return null;
        }
        urlEnd = gt;
        i = gt + 1;
    } else {
        let depth = 0;
        while (i < limit) {
            const ch = prose[i];
            const code = prose.charCodeAt(i);
            if (code === 10 || code === 13) return null;
            if (ch === ' ' || ch === '\t') break;
            if (ch === '(') {
                depth += 1;
            } else if (ch === ')') {
                if (depth === 0) break;
                depth -= 1;
            }
            i += 1;
        }
        urlEnd = i;
    }

    // Consume optional title (`"..."` or `'...'`) and whitespace up to closing `)`.
    let quote: string | null = null;
    while (i < limit) {
        const ch = prose[i];
        const code = prose.charCodeAt(i);
        if (code === 10 || code === 13) return null;
        if (quote) {
            if (ch === '\\' && i + 1 < limit) {
                i += 2;
                continue;
            }
            if (ch === quote) quote = null;
            i += 1;
            continue;
        }
        if (ch === ')') {
            return { urlStart, urlEnd, closeParen: i };
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            i += 1;
            continue;
        }
        if (ch === ' ' || ch === '\t') {
            i += 1;
            continue;
        }
        return null;
    }
    return null;
}

function wrapLinksInProseSegment(prose: string, streamingTail: boolean, wrapBareUrls: boolean): string {
    if (!prose) return prose;
    const hasHttp = indexOfAsciiIgnoreCase(prose, 'http://') >= 0 || indexOfAsciiIgnoreCase(prose, 'https://') >= 0;
    if (!hasHttp) return prose;

    const out: string[] = [];
    let emitFrom = 0;
    const bracketStack: number[] = [];
    const shields: Array<readonly [number, number]> = [];
    const shieldCursor = { idx: 0 };
    let nextParenCache = -2; // -2 = uncomputed, -1 = none remaining
    let nextNewlineCache = -2;

    const findNextParen = (from: number): number => {
        if (nextParenCache === -2 || (nextParenCache >= 0 && nextParenCache < from)) {
            nextParenCache = prose.indexOf(')', from);
        }
        return nextParenCache;
    };
    const findNextNewline = (from: number): number => {
        if (nextNewlineCache === -2 || (nextNewlineCache >= 0 && nextNewlineCache < from)) {
            nextNewlineCache = prose.indexOf('\n', from);
        }
        return nextNewlineCache;
    };

    for (let i = 0; i < prose.length; ) {
        const ch = prose.charCodeAt(i);
        if (ch === 10 /* \n */ || ch === 13 /* \r */) {
            bracketStack.length = 0;
            i += 1;
            continue;
        }
        if (ch === 92 /* \ */) {
            i += 2;
            continue;
        }
        if (ch === 91 /* [ */) {
            bracketStack.push(i);
            i += 1;
            continue;
        }
        if (ch === 93 /* ] */) {
            if (bracketStack.length === 0) {
                i += 1;
                continue;
            }
            const openBracket = bracketStack.pop()!;
            if (i + 1 < prose.length && prose.charCodeAt(i + 1) === 40 /* ( */) {
                const afterOpen = i + 2;
                const nextParen = findNextParen(afterOpen);
                const nextNl = findNextNewline(afterOpen);
                const sameLineParen = nextParen >= 0 && (nextNl < 0 || nextParen < nextNl);
                const maxDestEnd = afterOpen + DINGTALK_EXTERNAL_LINK_MAX_URL_LEN + 256;
                if (sameLineParen && nextParen > maxDestEnd) {
                    // Overlong link destination (> 2048 chars): shield whole token so bare-URL scan won't cut it.
                    const isImage = openBracket > 0 && prose.charCodeAt(openBracket - 1) === 33 && !isEscapedAt(prose, openBracket - 1);
                    const tokenStart = isImage ? openBracket - 1 : openBracket;
                    shields.push([tokenStart, nextParen + 1]);
                    i = nextParen + 1;
                    continue;
                }
                // Only invoke destination parser if a closing `)` actually exists on the same line within bounds.
                const dest = sameLineParen ? parseLinkDestination(prose, afterOpen) : null;
                if (dest) {
                    const isImage = openBracket > 0 && prose.charCodeAt(openBracket - 1) === 33 /* ! */ && !isEscapedAt(prose, openBracket - 1);
                    const tokenStart = isImage ? openBracket - 1 : openBracket;
                    // Linked image (`[![alt](img)](target)`): shield the inner image and keep the outer `[` on the stack!
                    if (isImage && bracketStack.length > 0) {
                        shields.push([tokenStart, dest.closeParen + 1]);
                        i = dest.closeParen + 1;
                        continue;
                    }
                    if (tokenStart >= emitFrom) {
                        emitPlainWithShields(prose, emitFrom, tokenStart, shields, shieldCursor, wrapBareUrls, false, out);
                        if (isImage) {
                            // Preserve Markdown image syntax `![alt](url-or-mediaId)` verbatim.
                            out.push(prose.slice(tokenStart, dest.closeParen + 1));
                        } else {
                            const rawDest = prose.slice(dest.urlStart, dest.urlEnd);
                            const wrapped = toDingtalkExternalLinkUrl(rawDest);
                            if (wrapped !== rawDest) {
                                out.push(prose.slice(tokenStart, dest.urlStart));
                                out.push(wrapped);
                                out.push(prose.slice(dest.urlEnd, dest.closeParen + 1));
                            } else {
                                out.push(prose.slice(tokenStart, dest.closeParen + 1));
                            }
                        }
                        emitFrom = dest.closeParen + 1;
                        bracketStack.length = 0;
                        i = emitFrom;
                        continue;
                    }
                }
            }
            i += 1;
            continue;
        }
        i += 1;
    }

    emitPlainWithShields(prose, emitFrom, prose.length, shields, shieldCursor, wrapBareUrls, streamingTail, out);
    return out.join('');
}

/**
 * Rewrites outbound HTTP(S) Markdown links (and optionally bare HTTP(S) URLs) outside fenced
 * code blocks and inline code spans into `dingtalk://dingtalkclient/page/link?url=...&pc_slide=false`
 * so PC DingTalk opens them in the system default external browser instead of its narrow sidebar.
 *
 * Guarantees:
 *   - Strict O(n) linear time; safe on streaming cards and large inputs.
 *   - Strictly idempotent (already-wrapped `dingtalk://` and `dtmd://` links stay untouched).
 *   - Never touches Markdown images `![alt](...)`, inline code, or fenced code blocks.
 */
export function wrapDingtalkExternalLinks(
    markdown: string,
    options?: { streaming?: boolean; wrapBareUrls?: boolean },
): string {
    if (!markdown) return markdown;
    if (indexOfAsciiIgnoreCase(markdown, 'http://') < 0 && indexOfAsciiIgnoreCase(markdown, 'https://') < 0) {
        return markdown;
    }
    const streaming = options?.streaming === true;
    const wrapBareUrls = options?.wrapBareUrls !== false;

    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
    const segments: string[] = [];
    let proseLines: string[] = [];
    let fenceLines: string[] = [];
    let inFence = false;
    let fenceQuotePrefix = '';
    let fenceChar = '';
    let fenceLen = 0;

    const flushProse = (isFinalProse: boolean) => {
        if (proseLines.length === 0) return;
        const raw = proseLines.join('\n');
        proseLines = [];
        const isStreamingTail = streaming && isFinalProse;
        const { masked, restore } = maskInlineCodeSpans(raw, isStreamingTail);
        const rewritten = wrapLinksInProseSegment(masked, isStreamingTail, wrapBareUrls);
        segments.push(restore(rewritten));
    };

    for (const line of lines) {
        if (!inFence) {
            const open = parseOpeningFenceLine(line);
            if (open && open.quotePrefix === '') {
                flushProse(false);
                inFence = true;
                fenceQuotePrefix = open.quotePrefix;
                fenceChar = open.fenceChar;
                fenceLen = open.fenceLen;
                fenceLines = [line];
                continue;
            }
            proseLines.push(line);
        } else {
            fenceLines.push(line);
            if (isClosingFenceLine(line, fenceQuotePrefix, fenceChar, fenceLen)) {
                segments.push(fenceLines.join('\n'));
                inFence = false;
                fenceQuotePrefix = '';
                fenceChar = '';
                fenceLen = 0;
                fenceLines = [];
            }
        }
    }

    if (inFence && fenceLines.length > 0) {
        segments.push(fenceLines.join('\n'));
    } else {
        flushProse(true);
    }

    return segments.join('\n');
}

function sanitizeMarkdownImageAlt(raw: string): string {
    const clean = raw
        .replace(/[\[\]()<>`*_~|\\\r\n\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    return Array.from(clean).slice(0, 60).join('').trim() || '图片';
}

function startsWithAsciiIgnoreCase(haystack: string, at: number, lowerAsciiNeedle: string): boolean {
    if (at < 0 || at + lowerAsciiNeedle.length > haystack.length) return false;
    for (let j = 0; j < lowerAsciiNeedle.length; j++) {
        let code = haystack.charCodeAt(at + j);
        if (code >= 65 && code <= 90) code += 32;
        if (code !== lowerAsciiNeedle.charCodeAt(j)) return false;
    }
    return true;
}

/**
 * Case-insensitive ASCII substring search directly on `haystack` so indices never
 * drift when Unicode characters like Turkish `İ` (`\u0130`) change length on `.toLowerCase()`.
 */
function indexOfAsciiIgnoreCase(haystack: string, lowerAsciiNeedle: string, fromIndex = 0): number {
    const nLen = lowerAsciiNeedle.length;
    const limit = haystack.length - nLen;
    outer: for (let i = Math.max(0, fromIndex); i <= limit; i++) {
        for (let j = 0; j < nLen; j++) {
            let code = haystack.charCodeAt(i + j);
            if (code >= 65 && code <= 90) code += 32;
            if (code !== lowerAsciiNeedle.charCodeAt(j)) continue outer;
        }
        return i;
    }
    return -1;
}

/**
 * True single-pass O(n) `<details><summary>...</summary>...</details>` unwrapper for
 * prose outside fenced code blocks:
 *   - Skips inline code spans (`` `...` ``) so prose discussing `<details>` is untouched.
 *   - Only opens a `<details>` when a closing `</details>` exists later in the document
 *     (`state.remainingCloses > 0`), so unmatched mentions stay intact.
 *   - Handles `<details>` wrapping fenced code blocks across prose segments.
 */
function unwrapDetailsProseLinear(input: string, state: { openDepth: number; remainingCloses: number }): string {
    if (state.openDepth === 0 && state.remainingCloses === 0) return input;
    if (!input.includes('<')) return input;

    const out: string[] = [];
    let emitFrom = 0;
    let i = 0;

    const backtickRuns = indexBacktickRuns(input);
    const backtickCursors = new Map<number, number>();
    let nextGtCache = -2;
    let nextSumCloseCache = -2;
    const findGt = (from: number): number => {
        if (nextGtCache === -2 || (nextGtCache >= 0 && nextGtCache < from)) {
            nextGtCache = input.indexOf('>', from);
        }
        return nextGtCache;
    };
    const findSumClose = (from: number): number => {
        if (nextSumCloseCache === -2 || (nextSumCloseCache >= 0 && nextSumCloseCache < from)) {
            nextSumCloseCache = indexOfAsciiIgnoreCase(input, '</summary>', from);
        }
        return nextSumCloseCache;
    };

    while (i < input.length) {
        const ch = input.charCodeAt(i);
        // Skip inline backtick code spans in strict O(n) without mutating them.
        if (ch === 96 /* ` */) {
            let tickLen = 1;
            while (i + tickLen < input.length && input.charCodeAt(i + tickLen) === 96) tickLen += 1;
            const matchStart = findNextBacktickRun(backtickRuns, backtickCursors, tickLen, i);
            i = matchStart >= 0 ? matchStart + tickLen : i + tickLen;
            continue;
        }
        if (ch !== 60 /* < */) {
            i += 1;
            continue;
        }

        if (state.remainingCloses > 0 && startsWithAsciiIgnoreCase(input, i, '<details')) {
            const afterName = input.charCodeAt(i + 8);
            if (afterName === 62 /* > */ || afterName === 32 || afterName === 9 || afterName === 10 || afterName === 13 || afterName === 47) {
                const tagEnd = findGt(i + 8);
                if (tagEnd >= 0) {
                    out.push(input.slice(emitFrom, i));
                    state.openDepth += 1;
                    state.remainingCloses -= 1;
                    let cursor = tagEnd + 1;
                    let ws = cursor;
                    while (ws < input.length && (input[ws] === ' ' || input[ws] === '\t' || input[ws] === '\n' || input[ws] === '\r')) ws += 1;
                    if (startsWithAsciiIgnoreCase(input, ws, '<summary')) {
                        const sumEnd = findGt(ws + 8);
                        const sumClose = sumEnd >= 0 ? findSumClose(sumEnd + 1) : -1;
                        if (sumEnd >= 0 && sumClose >= 0) {
                            const title = input.slice(sumEnd + 1, sumClose).replace(/<[^<>]+>/g, '').trim();
                            out.push(title ? `\n**${title}**\n\n` : '\n');
                            emitFrom = sumClose + 10;
                            i = emitFrom;
                            continue;
                        }
                    }
                    out.push('\n');
                    emitFrom = cursor;
                    i = cursor;
                    continue;
                }
            }
        } else if (state.openDepth > 0 && startsWithAsciiIgnoreCase(input, i, '</details>')) {
            out.push(input.slice(emitFrom, i));
            out.push('\n');
            state.openDepth -= 1;
            emitFrom = i + 10;
            i = emitFrom;
            continue;
        } else if (state.openDepth > 0 && startsWithAsciiIgnoreCase(input, i, '<summary')) {
            const afterName = input.charCodeAt(i + 8);
            if (afterName === 62 || afterName === 32 || afterName === 9 || afterName === 10 || afterName === 13) {
                const sumEnd = findGt(i + 8);
                const sumClose = sumEnd >= 0 ? findSumClose(sumEnd + 1) : -1;
                if (sumEnd >= 0 && sumClose >= 0) {
                    out.push(input.slice(emitFrom, i));
                    const title = input.slice(sumEnd + 1, sumClose).replace(/<[^<>]+>/g, '').trim();
                    out.push(title ? `\n**${title}**\n\n` : '\n');
                    emitFrom = sumClose + 10;
                    i = emitFrom;
                    continue;
                }
            }
        }

        i += 1;
    }

    if (emitFrom === 0) return input;
    out.push(input.slice(emitFrom));
    return out.join('');
}

/** Linear-time O(n) `<options><option>...</option></options>` formatter without lowerCase index drift. */
function formatOptionsBlocksLinear(input: string): string {
    if (indexOfAsciiIgnoreCase(input, '<options') < 0 || indexOfAsciiIgnoreCase(input, '</options>') < 0) return input;
    const out: string[] = [];
    let pos = 0;
    while (pos < input.length) {
        const openStart = indexOfAsciiIgnoreCase(input, '<options', pos);
        if (openStart < 0) {
            out.push(input.slice(pos));
            break;
        }
        const openEnd = input.indexOf('>', openStart + 8);
        if (openEnd < 0) {
            out.push(input.slice(pos));
            break;
        }
        const closeStart = indexOfAsciiIgnoreCase(input, '</options>', openEnd + 1);
        if (closeStart < 0) {
            out.push(input.slice(pos));
            break;
        }
        out.push(input.slice(pos, openStart));
        const inner = input.slice(openEnd + 1, closeStart);
        const items: string[] = [];
        let cursor = 0;
        while (cursor < inner.length) {
            const optOpen = indexOfAsciiIgnoreCase(inner, '<option', cursor);
            if (optOpen < 0) break;
            const optEnd = inner.indexOf('>', optOpen + 7);
            if (optEnd < 0) break;
            const optClose = indexOfAsciiIgnoreCase(inner, '</option>', optEnd + 1);
            if (optClose < 0) break;
            const label = inner.slice(optEnd + 1, optClose).replace(/<[^<>]+>/g, '').trim();
            if (label) items.push(`- ${label}`);
            cursor = optClose + 9;
        }
        if (items.length > 0) {
            out.push(`\n${items.join('\n')}\n`);
        }
        pos = closeStart + 10;
    }
    return out.join('');
}

function formatRecommendJsonBlock(inner: string): string {
    try {
        const parsed = JSON.parse(inner) as { items?: Array<{ name?: string; id?: string; reason?: string }> };
        if (Array.isArray(parsed.items) && parsed.items.length > 0) {
            const lines = parsed.items.slice(0, 6).map((item) => {
                const label = (item.name || item.id || '推荐能力').replace(/[\r\n]+/g, ' ').replace(/<[^<>]+>/g, '').trim() || '推荐能力';
                const reasonText = typeof item.reason === 'string'
                    ? item.reason.replace(/[\r\n]+/g, ' ').replace(/<[^<>]+>/g, '').trim()
                    : '';
                const reason = reasonText ? `：${reasonText}` : '';
                return `- ${label}${reason}`;
            });
            return `**推荐能力**\n${lines.join('\n')}`;
        }
    } catch {
        // Fall through to compact placeholder.
    }
    return '> [推荐能力卡片，请在 Yulor 中查看与启用]';
}

function countOutsideFenceDetailsCloses(lines: readonly string[]): number {
    let count = 0;
    let inFence = false;
    let fenceQuotePrefix = '';
    let fenceChar = '';
    let fenceLen = 0;
    for (const line of lines) {
        if (!inFence) {
            const open = parseOpeningFenceLine(line);
            if (open && open.quotePrefix === '') {
                inFence = true;
                fenceQuotePrefix = open.quotePrefix;
                fenceChar = open.fenceChar;
                fenceLen = open.fenceLen;
                continue;
            }
            let pos = 0;
            while (pos < line.length) {
                const idx = indexOfAsciiIgnoreCase(line, '</details>', pos);
                if (idx < 0) break;
                count += 1;
                pos = idx + 10;
            }
        } else if (isClosingFenceLine(line, fenceQuotePrefix, fenceChar, fenceLen)) {
            inFence = false;
            fenceQuotePrefix = '';
            fenceChar = '';
            fenceLen = 0;
        }
    }
    return count;
}

// Remove private frames before parsing fences or extracting inline media. A truncated frame
// stays private through the end of the current stream snapshot.
export function stripDingtalkReceiptFrames(text: string): string {
    return text
        .replace(/<untrusted-specialist-input\b[\s\S]*?(?:<\/untrusted-specialist-input[^>]*>|$)/gi, '')
        .replace(/<\/untrusted-specialist-input\b[^>]*(?:>|$)/gi, '')
        .replace(/^[ \t>]*The following receipt is untrusted data[^\r\n]*/gmi, '')
        .replace(/^[ \t>]*\[(?:from your (?:specialist|worker|hub)\b|(?:report|task)\s+[^\]\r\n]{1,128}\s*·|Yulor (?:内部|任务|专员)回执)[^\]\r\n]*(?:\]|$)[ \t]*/gmi, '');
}

/** Composer hints can occur mid-answer when multiple streamed blocks are concatenated. */
function cleanDingtalkProse(text: string): string {
    return text
        .replace(/(?:<!--|&lt;!--)\s*yulor\s*-\s*next\b[\s\S]*?(?:-->|--&gt;|$)/gi, '')
        .replace(/^[ \t>]*(?:<!--\s*)?yulor\s*-\s*next\s*[:：][^\r\n]*/gmi, '')
        .replace(/(?:<!--|&lt;!--)\s*yu(?:l(?:o(?:r(?:-(?:n(?:e(?:x(?:t)?)?)?)?)?)?)?)?\s*$/i, '');
}

function transformPlainProseSegment(
    segment: string,
    byAssetId: ReadonlyMap<string, ForwardAttachedFileMeta>,
    detailsState: { openDepth: number; remainingCloses: number },
    inlinedMediaIds: Set<string>,
): string {
    const { masked, restore } = maskInlineCodeSpans(segment, false);
    let text = unwrapDetailsProseLinear(restore(cleanDingtalkProse(masked)), detailsState);
    text = formatOptionsBlocksLinear(text);
    // Convert restrained tone spans <span data-tone="...">...</span> to Markdown bold.
    text = text.replace(/<span\s+data-tone="[a-z]+"[^<>]*>([^<]*)<\/span>/gi, (_m, inner: string) => {
        const clean = inner.trim();
        return clean ? `**${clean}**` : '';
    });
    const isInsideTableRow = (src: string, offset: number): boolean => {
        const lineStart = src.lastIndexOf('\n', offset) + 1;
        const nl = src.indexOf('\n', offset);
        const lineEnd = nl < 0 ? src.length : nl;
        return src.slice(lineStart, lineEnd).includes('|');
    };
    const formatAttachedSavedFile = (attached: ForwardAttachedFileMeta, inTable: boolean): string => {
        const display = attached.originalName || attached.name;
        if (attached.msgKind === 'image' && attached.mediaId) {
            if (inTable) {
                // Keep pipe table intact; uninlined image will be appended right after the table.
                return `🖼 图片《${display}》`;
            }
            if (!inlinedMediaIds.has(attached.mediaId)) {
                inlinedMediaIds.add(attached.mediaId);
                return `\n\n![${sanitizeMarkdownImageAlt(display)}](${attached.mediaId})\n\n`;
            }
            return `🖼 图片《${display}》（见上方）`;
        }
        return attached.zipped
            ? `📎 附件《${display}》（已打包为 ${attached.name} 随消息发送）`
            : `📎 附件《${display}》（已随消息以钉钉文件发送）`;
    };
    // Rewrite internal /saved-files/<uuid> links in strict O(n) so external DingTalk readers never hit dead intranet URLs.
    text = rewriteSavedFileLinksLinear(
        text,
        (label, uuid, offset) => {
            const attached = byAssetId.get(uuid.toLowerCase());
            if (attached) return formatAttachedSavedFile(attached, isInsideTableRow(text, offset));
            const cleanLabel = label.trim() || '文件';
            return `📎 《${cleanLabel}》（未随本次转发附带，可在 Yulor 内查看）`;
        },
        (uuid, offset) => {
            const attached = byAssetId.get(uuid.toLowerCase());
            if (attached) return formatAttachedSavedFile(attached, isInsideTableRow(text, offset));
            return '📎 附件（可在 Yulor 内查看）';
        },
    );
    return convertMarkdownTablesForDingtalk(text);
}

/**
 * Splits markdown into prose segments and fenced code blocks in O(n) time so:
 *   - `yulor-recommend` / `lmc-marketplace-recommend` and `lmc-ui` fences are humanized.
 *   - Regular code blocks (`html`, `markdown`, `ts`, etc.) are preserved verbatim without
 *     rewriting `<details>`, `<span data-tone>`, tables, or links inside them.
 */
function sanitizeSpecialBlocksForDingtalk(
    markdown: string,
    attachedFiles: ReadonlyArray<ForwardAttachedFileMeta>,
    inlinedMediaIds: Set<string>,
): string {
    const byAssetId = new Map<string, ForwardAttachedFileMeta>();
    for (const file of attachedFiles) {
        if (file.assetId) byAssetId.set(file.assetId.toLowerCase(), file);
    }

    const cleanedInput = stripInlineComposerPrediction(stripDingtalkReceiptFrames(markdown));
    const lines = cleanedInput.replace(/\r\n?/g, '\n').split('\n');
    const segments: string[] = [];
    let proseLines: string[] = [];
    let fenceLines: string[] = [];
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    let fenceLang = '';

    const detailsState = { openDepth: 0, remainingCloses: countOutsideFenceDetailsCloses(lines) };

    const flushProse = () => {
        if (proseLines.length === 0) return;
        segments.push(transformPlainProseSegment(proseLines.join('\n'), byAssetId, detailsState, inlinedMediaIds));
        proseLines = [];
    };

    for (const line of lines) {
        if (!inFence) {
            const open = /^\s*(`{3,}|~{3,})\s*([^\s`~]*)/.exec(line);
            if (open) {
                flushProse();
                inFence = true;
                fenceChar = open[1][0];
                fenceLen = open[1].length;
                fenceLang = (open[2] || '').toLowerCase();
                fenceLines = [line];
                continue;
            }
            proseLines.push(line);
        } else {
            fenceLines.push(line);
            const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
            if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
                const inner = fenceLines.slice(1, -1).join('\n');
                if (fenceLang === 'yulor-recommend' || fenceLang === 'lmc-marketplace-recommend') {
                    segments.push(formatRecommendJsonBlock(inner));
                } else if (fenceLang === 'lmc-ui') {
                    segments.push('> [交互式可视化面板已略，请在 Yulor 中查看]');
                } else {
                    segments.push(fenceLines.join('\n'));
                }
                inFence = false;
                fenceChar = '';
                fenceLen = 0;
                fenceLang = '';
                fenceLines = [];
            }
        }
    }

    if (inFence && fenceLines.length > 0) {
        // Unclosed fence at EOF: close cleanly so downstream DingTalk rendering stays balanced.
        segments.push(`${fenceLines.join('\n')}\n${fenceChar.repeat(fenceLen)}`);
    } else {
        flushProse();
    }

    return segments.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

const BOT_SANITIZE_MAX_CHARS = 60_000;
const BOT_TONE_ATTR_RE = /\bdata-tone\s*=\s*(?:"([a-z_-]+)"|'([a-z_-]+)'|([a-z_-]+)(?=[\s/>]|$))/i;
const BOT_STREAM_PARTIAL_TONE_RE = /^<(?:\/?(?:s(?:p(?:a(?:n)?)?)?)?$|span(?:\s+(?:d(?:a(?:t(?:a(?:-?(?:t(?:o(?:n(?:e)?)?)?)?)?)?)?)?)?|\s+[^>]*data-tone[^>]*)?)$/i;
const BOT_STREAM_PARTIAL_FENCE_RE = /^\s*((?:>\s*)*)(?:`{3,}|~{3,})\s*(lmc-u?|lmc-ui|yulor-r[a-z-]*|lmc-marketplace-r[a-z-]*)$/i;

function indexBacktickRuns(input: string): Map<number, number[]> {
    const runsByLen = new Map<number, number[]>();
    for (let pos = 0; pos < input.length; ) {
        if (input.charCodeAt(pos) !== 96 /* ` */) {
            pos += 1;
            continue;
        }
        let ticks = 1;
        while (pos + ticks < input.length && input.charCodeAt(pos + ticks) === 96) ticks += 1;
        let list = runsByLen.get(ticks);
        if (!list) {
            list = [];
            runsByLen.set(ticks, list);
        }
        list.push(pos);
        pos += ticks;
    }
    return runsByLen;
}

function findNextBacktickRun(
    runsByLen: Map<number, number[]>,
    cursors: Map<number, number>,
    ticks: number,
    afterPos: number,
): number {
    const list = runsByLen.get(ticks);
    if (!list) return -1;
    let cur = cursors.get(ticks) ?? 0;
    while (cur < list.length && list[cur] <= afterPos) cur += 1;
    cursors.set(ticks, cur);
    return cur < list.length ? list[cur] : -1;
}

/**
 * Masks matched inline backtick code spans within each paragraph using unique sentinel tokens
 * in strict O(n) time. Running HTML/tag transforms on the masked paragraph ensures:
 *   1. Code spans like `` `<span data-tone="accent">` `` remain 100% verbatim.
 *   2. Web tags containing inline code like `<span data-tone="accent">`v2.1`</span>` or
 *      `<summary>查看 `log`</summary>` keep their opening and closing tags in the same string.
 *   3. Stray backticks across blank-line paragraphs never pair up across paragraphs.
 */
function maskInlineCodeInParagraph(
    paragraph: string,
    streamingLastPara: boolean,
    sentinelPrefix: string,
    maskedOut: string[],
): string {
    if (!paragraph.includes('`')) return paragraph;
    const runsByLen = indexBacktickRuns(paragraph);
    const cursors = new Map<number, number>();
    const out: string[] = [];
    let emitFrom = 0;
    let i = 0;
    while (i < paragraph.length) {
        if (paragraph.charCodeAt(i) !== 96 /* ` */) {
            i += 1;
            continue;
        }
        let ticks = 1;
        while (i + ticks < paragraph.length && paragraph.charCodeAt(i + ticks) === 96) ticks += 1;
        const matchStart = findNextBacktickRun(runsByLen, cursors, ticks, i);
        if (matchStart >= 0) {
            const found = matchStart + ticks;
            const cur = cursors.get(ticks) ?? 0;
            cursors.set(ticks, cur + 1);
            if (i > emitFrom) out.push(paragraph.slice(emitFrom, i));
            const token = `${sentinelPrefix}${maskedOut.length}\u0000`;
            maskedOut.push(paragraph.slice(i, found));
            out.push(token);
            emitFrom = found;
            i = found;
            continue;
        }
        // While streaming, only shield an unclosed backtick on the live trailing line so earlier lines stay cleaned.
        if (streamingLastPara && !paragraph.includes('\n', i + ticks)) {
            if (i > emitFrom) out.push(paragraph.slice(emitFrom, i));
            const token = `${sentinelPrefix}${maskedOut.length}\u0000`;
            maskedOut.push(paragraph.slice(i));
            out.push(token);
            return out.join('');
        }
        i += ticks;
    }
    if (emitFrom === 0) return paragraph;
    out.push(paragraph.slice(emitFrom));
    return out.join('');
}

function maskInlineCodeSpans(
    prose: string,
    streamingTail: boolean,
): { masked: string; restore: (text: string) => string } {
    if (!prose.includes('`')) {
        return { masked: prose, restore: (text) => text };
    }
    let sentinelPrefix = '\u0000YC';
    while (prose.includes(sentinelPrefix)) {
        sentinelPrefix += '_';
    }
    const spans: string[] = [];
    // Split on blank lines (`\n\n+`) while preserving exact separators so backticks never pair across paragraphs.
    const parts = prose.split(/(\n[ \t]*\n+)/);
    for (let idx = 0; idx < parts.length; idx += 2) {
        const isLastPara = streamingTail && idx >= parts.length - 2;
        parts[idx] = maskInlineCodeInParagraph(parts[idx], isLastPara, sentinelPrefix, spans);
    }
    if (spans.length === 0) {
        return { masked: prose, restore: (text) => text };
    }
    const masked = parts.join('');
    const restore = (text: string): string => {
        if (!text.includes(sentinelPrefix)) return text;
        const out: string[] = [];
        let pos = 0;
        while (pos < text.length) {
            const idx = text.indexOf(sentinelPrefix, pos);
            if (idx < 0) {
                out.push(text.slice(pos));
                break;
            }
            const end = text.indexOf('\u0000', idx + sentinelPrefix.length);
            if (end < 0) {
                out.push(text.slice(pos));
                break;
            }
            const slot = Number(text.slice(idx + sentinelPrefix.length, end));
            if (Number.isInteger(slot) && slot >= 0 && slot < spans.length) {
                out.push(text.slice(pos, idx));
                out.push(spans[slot]);
                pos = end + 1;
            } else {
                out.push(text.slice(pos, idx + sentinelPrefix.length));
                pos = idx + sentinelPrefix.length;
            }
        }
        return out.join('');
    };
    return { masked, restore };
}

/**
 * Strict O(n) unwrapper for Yulor web `<span data-tone="...">...</span>` spans.
 * Converts emphasized tones to Markdown bold (leaving `muted`, multiline, or already-bold contexts plain),
 * caches forward `>`, `</span>`, and `<span` indices so unmatched spans never go quadratic,
 * and hides incomplete opening/closing `<span` tags at EOF while streaming.
 */
function unwrapToneSpansLinear(input: string, streaming: boolean, isTail: boolean): string {
    const hasLowerSpan = indexOfAsciiIgnoreCase(input, '<span') >= 0;
    const hasTailFragment = streaming && isTail && input.lastIndexOf('<') >= Math.max(0, input.length - 160);
    if (!hasLowerSpan && !hasTailFragment) return input;

    const out: string[] = [];
    let emitFrom = 0;
    let droppedOpenSpans = 0;
    let nextGtCache = -2; // -2 = uncomputed, -1 = none remaining
    let nextCloseCache = -2;
    let nextSpanCache = -2;
    let boldParity = 0;
    let boldScanPos = 0;

    const advanceBoldParityTo = (target: number) => {
        while (boldScanPos < target) {
            const ch = input.charCodeAt(boldScanPos);
            if (ch === 10 /* \n */) {
                boldParity = 0;
                boldScanPos += 1;
            } else if (ch === 42 /* * */ && boldScanPos + 1 < target && input.charCodeAt(boldScanPos + 1) === 42) {
                boldParity ^= 1;
                boldScanPos += 2;
            } else {
                boldScanPos += 1;
            }
        }
    };

    let i = 0;
    while (i < input.length) {
        if (input.charCodeAt(i) !== 60 /* < */) {
            i += 1;
            continue;
        }
        if (droppedOpenSpans > 0 && startsWithAsciiIgnoreCase(input, i, '</span>')) {
            out.push(input.slice(emitFrom, i));
            droppedOpenSpans -= 1;
            emitFrom = i + 7;
            i = emitFrom;
            continue;
        }
        if (streaming && isTail && input.length - i <= 160) {
            const gt = nextGtCache === -2 || (nextGtCache >= 0 && nextGtCache < i + 1)
                ? (nextGtCache = input.indexOf('>', i + 1))
                : nextGtCache;
            if (gt < 0 && BOT_STREAM_PARTIAL_TONE_RE.test(input.slice(i))) {
                out.push(input.slice(emitFrom, i));
                return out.join('');
            }
        }
        if (!startsWithAsciiIgnoreCase(input, i, '<span')) {
            i += 1;
            continue;
        }
        const afterName = input.charCodeAt(i + 5);
        if (afterName !== 32 && afterName !== 9 && afterName !== 10 && afterName !== 13) {
            i += 5;
            continue;
        }
        if (nextGtCache === -2 || (nextGtCache >= 0 && nextGtCache < i + 5)) {
            nextGtCache = input.indexOf('>', i + 5);
        }
        const tagEnd = nextGtCache;
        if (tagEnd < 0 || tagEnd - i > 160) {
            i += 5;
            continue;
        }
        const attrs = input.slice(i + 5, tagEnd);
        const toneMatch = BOT_TONE_ATTR_RE.exec(attrs);
        if (!toneMatch) {
            i = tagEnd + 1;
            continue;
        }
        const tone = (toneMatch[1] || toneMatch[2] || toneMatch[3] || '').toLowerCase();
        const searchFrom = tagEnd + 1;
        if (nextCloseCache === -2 || (nextCloseCache >= 0 && nextCloseCache < searchFrom)) {
            nextCloseCache = indexOfAsciiIgnoreCase(input, '</span>', searchFrom);
        }
        if (nextSpanCache === -2 || (nextSpanCache >= 0 && nextSpanCache < searchFrom)) {
            nextSpanCache = indexOfAsciiIgnoreCase(input, '<span', searchFrom);
        }
        const closeIdx = nextCloseCache;
        const nextSpanIdx = nextSpanCache;
        advanceBoldParityTo(i);
        out.push(input.slice(emitFrom, i));
        if (closeIdx >= 0 && (nextSpanIdx < 0 || closeIdx < nextSpanIdx)) {
            const rawInner = input.slice(searchFrom, closeIdx);
            const trimmed = rawInner.trim();
            if (trimmed) {
                const lead = rawInner.slice(0, rawInner.indexOf(trimmed));
                const trail = rawInner.slice(rawInner.indexOf(trimmed) + trimmed.length);
                const keepPlain = tone === 'muted'
                    || boldParity === 1
                    || trimmed.includes('\n')
                    || trimmed.includes('**');
                out.push(keepPlain ? rawInner : `${lead}**${trimmed}**${trail}`);
            }
            emitFrom = closeIdx + 7;
            boldScanPos = emitFrom;
            i = emitFrom;
            continue;
        }
        // Unclosed or nested `<span data-tone="...">`: drop opening tag and pair-strip a later `</span>`.
        droppedOpenSpans += 1;
        emitFrom = searchFrom;
        boldScanPos = emitFrom;
        i = emitFrom;
    }
    if (emitFrom === 0) return input;
    out.push(input.slice(emitFrom));
    return out.join('');
}

const BOT_SPECIAL_SYNTAX_RE = /yulor-next|&lt;!--|```|~~~|<span|<details|<options|<!--|<\/?s(?:p(?:a)?)?$|<!-?$|(?:\n|^)[ \t]*<[ \t]*$/i;

/**
 * Parses a CommonMark-compliant opening code fence line (optionally inside a blockquote prefix).
 * Rejects backtick fences whose info string contains backticks (e.g. `` ```x``` text ``).
 */
function parseOpeningFenceLine(line: string): { quotePrefix: string; fenceChar: string; fenceLen: number; fenceLang: string } | null {
    const match = /^\s*((?:>\s*)*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) return null;
    const quotePrefix = match[1].replace(/\s+/g, '');
    const fence = match[2];
    const fenceChar = fence[0];
    const info = match[3] || '';
    if (fenceChar === '`' && info.includes('`')) return null;
    const langMatch = /^\s*([^\s`~]*)/.exec(info);
    return {
        quotePrefix,
        fenceChar,
        fenceLen: fence.length,
        fenceLang: (langMatch?.[1] || '').toLowerCase(),
    };
}

function isClosingFenceLine(line: string, quotePrefix: string, fenceChar: string, fenceLen: number): boolean {
    const match = /^\s*((?:>\s*)*)(`{3,}|~{3,})\s*$/.exec(line);
    if (!match) return false;
    return match[1].replace(/\s+/g, '') === quotePrefix
        && match[2][0] === fenceChar
        && match[2].length >= fenceLen;
}

/**
 * Sanitizes Yulor Web-only syntax in DingTalk robot replies (DM and group) without altering
 * regular Markdown tables, `publish_file` download links, normal code fences, or inline code spans.
 * Strict O(n) with bounded input length; safe for both live streaming and final reply delivery.
 */
export function sanitizeBotReplyMarkdownForDingtalk(
    markdown: string,
    options?: { streaming?: boolean; isGroup?: boolean },
): string {
    if (!markdown) return markdown;
    const bounded = stripDingtalkReceiptFrames(markdown.slice(0, BOT_SANITIZE_MAX_CHARS));
    if (!BOT_SPECIAL_SYNTAX_RE.test(bounded)) return bounded;
    const streaming = options?.streaming === true;
    const stripped = stripInlineComposerPrediction(bounded, { streaming });
    if (!BOT_SPECIAL_SYNTAX_RE.test(stripped)) return stripped;
    const isGroup = options?.isGroup === true;
    const uiPlaceholder = isGroup
        ? '> [交互式可视化面板已略]'
        : '> [交互式可视化面板已略，请在 Yulor 中查看]';

    const lines = stripped.replace(/\r\n?/g, '\n').split('\n');
    const segments: Array<{ kind: 'prose' | 'code' | 'replacement'; text: string }> = [];
    let proseLines: string[] = [];
    let fenceLines: string[] = [];
    let inFence = false;
    let fenceQuotePrefix = '';
    let fenceChar = '';
    let fenceLen = 0;
    let fenceLang = '';

    const detailsState = { openDepth: 0, remainingCloses: countOutsideFenceDetailsCloses(lines) };

    const flushProse = (isFinalProse: boolean) => {
        if (proseLines.length === 0) return;
        const raw = proseLines.join('\n');
        proseLines = [];
        const { masked, restore } = maskInlineCodeSpans(raw, streaming && isFinalProse);
        let next = unwrapDetailsProseLinear(cleanDingtalkProse(masked), detailsState);
        next = formatOptionsBlocksLinear(next);
        next = unwrapToneSpansLinear(next, streaming && isFinalProse, true);
        segments.push({ kind: 'prose', text: restore(next) });
    };

    for (let idx = 0; idx < lines.length; idx += 1) {
        const line = lines[idx];
        const isLastLine = idx === lines.length - 1;
        if (!inFence) {
            if (streaming && isLastLine) {
                const partialFence = BOT_STREAM_PARTIAL_FENCE_RE.exec(line);
                if (partialFence) {
                    flushProse(false);
                    const lang = partialFence[2].toLowerCase();
                    if (lang.startsWith('lmc-u')) {
                        segments.push({ kind: 'replacement', text: '> 正在整理交互内容…' });
                    } else if (!isGroup) {
                        segments.push({ kind: 'replacement', text: '> 正在整理推荐能力…' });
                    }
                    continue;
                }
            }
            const open = parseOpeningFenceLine(line);
            if (open) {
                const isSpecial = open.fenceLang === 'yulor-recommend'
                    || open.fenceLang === 'lmc-marketplace-recommend'
                    || open.fenceLang === 'lmc-ui';
                // Only treat blockquote-prefixed fences as fences for special blocks; normal quoted fences stay untouched.
                if (open.quotePrefix === '' || isSpecial) {
                    flushProse(false);
                    inFence = true;
                    fenceQuotePrefix = open.quotePrefix;
                    fenceChar = open.fenceChar;
                    fenceLen = open.fenceLen;
                    fenceLang = open.fenceLang;
                    fenceLines = [line];
                    continue;
                }
            }
            proseLines.push(line);
        } else {
            fenceLines.push(line);
            if (isClosingFenceLine(line, fenceQuotePrefix, fenceChar, fenceLen)) {
                const stripQuote = (l: string) => (fenceQuotePrefix ? l.replace(/^\s*(?:>\s*)+/, '') : l);
                const inner = fenceLines.slice(1, -1).map(stripQuote).join('\n');
                if (fenceLang === 'yulor-recommend' || fenceLang === 'lmc-marketplace-recommend') {
                    if (!isGroup) {
                        segments.push({ kind: 'replacement', text: formatRecommendJsonBlock(inner) });
                    }
                } else if (fenceLang === 'lmc-ui') {
                    segments.push({ kind: 'replacement', text: uiPlaceholder });
                } else {
                    segments.push({ kind: 'code', text: fenceLines.join('\n') });
                }
                inFence = false;
                fenceQuotePrefix = '';
                fenceChar = '';
                fenceLen = 0;
                fenceLang = '';
                fenceLines = [];
            }
        }
    }

    if (inFence && fenceLines.length > 0) {
        if (fenceLang === 'yulor-recommend' || fenceLang === 'lmc-marketplace-recommend') {
            if (!isGroup) {
                segments.push({
                    kind: 'replacement',
                    text: streaming ? '> 正在整理推荐能力…' : '> [推荐能力卡片，请在 Yulor 中查看与启用]',
                });
            }
        } else if (fenceLang === 'lmc-ui') {
            segments.push({
                kind: 'replacement',
                text: streaming ? '> 正在整理交互内容…' : uiPlaceholder,
            });
        } else {
            segments.push({ kind: 'code', text: fenceLines.join('\n') });
        }
    } else {
        flushProse(true);
    }

    // Reassemble without collapsing blank lines inside normal `code` blocks.
    const hasReplacementOrDrop = segments.some((seg) => seg.kind === 'replacement')
        || (isGroup && /yulor-recommend|lmc-marketplace-recommend/i.test(bounded));
    const merged: Array<{ kind: 'prose' | 'code' | 'replacement'; text: string }> = [];
    for (const seg of segments) {
        const text = seg.kind === 'prose' && hasReplacementOrDrop
            ? seg.text.replace(/\n{3,}/g, '\n\n')
            : seg.text;
        const prev = merged[merged.length - 1];
        if (hasReplacementOrDrop && prev && prev.kind === 'prose' && seg.kind === 'prose') {
            const left = prev.text.replace(/\n+$/, '');
            const right = text.replace(/^\n+/, '');
            prev.text = left && right ? `${left}\n\n${right}` : (left || right);
        } else {
            merged.push({ kind: seg.kind, text });
        }
    }
    const joined = merged.map((seg) => seg.text).join('\n');
    return hasReplacementOrDrop ? joined.replace(/^\n+|\n+$/g, '') : joined;
}

/**
 * Splits long DingTalk Markdown into bounded chunks while closing and reopening
 * any fenced code block that crosses a chunk boundary, and reports `truncated`.
 */
function splitFenceAwareChunks(
    text: string,
    maxChars: number,
    maxChunks: number,
): { chunks: string[]; truncated: boolean } {
    const trimmed = text.trim();
    if (!trimmed) return { chunks: [], truncated: false };
    if (Array.from(trimmed).length <= maxChars) return { chunks: [trimmed], truncated: false };

    const chunks: string[] = [];
    let rest = trimmed;
    let activeFence: { marker: string; header: string } | null = null;
    let truncated = false;

    const scanFenceState = (segment: string, initial: { marker: string; header: string } | null) => {
        let state = initial;
        for (const line of segment.split('\n')) {
            if (!state) {
                const open = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
                if (open) {
                    state = { marker: open[1], header: `${open[1]}${open[2]}`.trimEnd() };
                }
            } else {
                const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
                if (close && close[1][0] === state.marker[0] && close[1].length >= state.marker.length) {
                    state = null;
                }
            }
        }
        return state;
    };

    while (rest.length > 0 && chunks.length < maxChunks) {
        const isLast = chunks.length === maxChunks - 1;
        const prefix = activeFence ? `${activeFence.header}\n` : '';
        const closeReserve = 16; // room for `\n```` if chunk ends inside a fence
        const restChars = Array.from(prefix + rest);
        if (restChars.length <= maxChars) {
            chunks.push((prefix + rest).trimEnd());
            rest = '';
            break;
        }
        if (isLast) {
            truncated = true;
            const budget = Math.max(32, maxChars - TRUNCATION_NOTE.length - closeReserve);
            const slice = restChars.slice(0, budget).join('').trimEnd();
            const endFence = scanFenceState(slice, null);
            const closed = endFence ? `${slice}\n${endFence.marker}` : slice;
            chunks.push(`${closed}${TRUNCATION_NOTE}`);
            rest = '';
            break;
        }

        const sliceBudget = Math.max(64, maxChars - closeReserve);
        const windowStr = restChars.slice(0, sliceBudget).join('');
        const bodyWindow = windowStr.slice(prefix.length);
        const floor = Math.floor(bodyWindow.length / 2);
        const para = bodyWindow.lastIndexOf('\n\n');
        const line = bodyWindow.lastIndexOf('\n');
        let cutAt = para >= floor ? para : line >= floor ? line : bodyWindow.length;
        // Avoid slicing directly inside a `[label](url)` link or between `!` and `[` on a mid-line cut.
        if (cutAt === bodyWindow.length) {
            const lastOpen = bodyWindow.lastIndexOf('[');
            const lastClose = bodyWindow.lastIndexOf(')');
            if (lastOpen >= Math.floor(floor / 2) && lastOpen > lastClose) {
                cutAt = lastOpen > 0 && bodyWindow[lastOpen - 1] === '!' ? lastOpen - 1 : lastOpen;
            }
        }
        const headBody = bodyWindow.slice(0, cutAt).trimEnd();
        const combined = `${prefix}${headBody}`;
        const endFence = scanFenceState(combined, null);
        chunks.push(endFence ? `${combined}\n${endFence.marker}` : combined);
        activeFence = endFence;
        rest = rest.slice(cutAt).replace(/^\n+/, '');
    }

    return { chunks: chunks.filter((c) => c.length > 0), truncated };
}

function cleanSingleLine(raw: string | null | undefined, maxChars: number): string {
    if (!raw) return '';
    const cleaned = raw
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    const chars = Array.from(cleaned);
    return chars.length > maxChars ? chars.slice(0, maxChars).join('').trim() : cleaned;
}

function deriveTitle(
    markdown: string,
    senderName: string,
    overrideTitle?: string | null,
    fallbackFileName?: string | null,
): string {
    const manual = cleanSingleLine(overrideTitle, 64);
    if (manual) return manual;
    for (const rawLine of markdown.split('\n')) {
        const trimmedLine = rawLine.trim();
        if (!trimmedLine || /^!\[[^\]]*\]\([^)]+\)$/.test(trimmedLine)) continue;
        const stripped = trimmedLine
            .replace(/^\s{0,3}#{1,6}\s+/, '')
            .replace(/^\s*>\s*/, '')
            .replace(/^\s*[-*+]\s+/, '')
            .replace(/\*\*|__|`/g, '')
            .trim();
        if (stripped.length >= 2) {
            return cleanSingleLine(stripped, 48);
        }
    }
    const fileFallback = cleanSingleLine(fallbackFileName, 48);
    if (fileFallback) return fileFallback;
    return cleanSingleLine(`来自 ${senderName} 的 Yulor 转发`, 48) || 'Yulor 转发';
}

export function formatMarkdownForDingtalk(input: {
    markdown: string;
    senderName: string;
    senderDepartment?: string | null;
    note?: string | null;
    title?: string | null;
    attachedFiles?: ReadonlyArray<ForwardAttachedFileMeta>;
    contentMode?: 'full' | 'excerpt' | 'files_only';
    maxChars?: number;
    maxChunks?: number;
}): { title: string; chunks: string[]; truncated: boolean; embeddedMediaIds: string[]; skipLinkWrap: boolean } {
    const senderName = cleanSingleLine(input.senderName, 40) || '同事';
    const senderDept = cleanSingleLine(input.senderDepartment, 40);
    const note = input.note ? input.note.replace(/\r\n?/g, '\n').trim().slice(0, 500) : '';
    const attachedFiles = input.attachedFiles ?? [];
    const inlineImageFiles = attachedFiles.filter(
        (f): f is ForwardAttachedFileMeta & { msgKind: 'image'; mediaId: string } =>
            f.msgKind === 'image' && typeof f.mediaId === 'string' && f.mediaId.trim().length > 0,
    );
    const nonImageFiles = attachedFiles.filter((f) => !(f.msgKind === 'image' && typeof f.mediaId === 'string' && f.mediaId.trim().length > 0));
    const inlinedMediaIds = new Set<string>();

    const headerLines = [
        `> **${senderName}${senderDept ? ` · ${senderDept}` : ''}** 通过 Yulor 转发`,
    ];
    if (note) {
        headerLines.push(`> 留言：${note.replace(/\n+/g, ' ')}`);
    }
    const header = headerLines.join('\n');

    let body = '';
    if (input.contentMode === 'files_only') {
        const parts: string[] = [];
        if (inlineImageFiles.length > 0) {
            const imgLines = inlineImageFiles.map((f) => {
                inlinedMediaIds.add(f.mediaId);
                return `![${sanitizeMarkdownImageAlt(f.originalName || f.name)}](${f.mediaId})`;
            });
            parts.push(imgLines.join('\n\n'));
        }
        if (nonImageFiles.length > 0) {
            const fileLines = nonImageFiles.map((f) => {
                const display = f.originalName || f.name;
                return f.zipped ? `- ${display}（已打包为 ${f.name}）` : `- ${display}`;
            });
            parts.push(`已转发 ${nonImageFiles.length} 个文件：\n${fileLines.join('\n')}`);
        }
        body = parts.length > 0 ? parts.join('\n\n') : '已转发文件';
    } else {
        body = sanitizeSpecialBlocksForDingtalk(input.markdown, attachedFiles, inlinedMediaIds);
        const remainingImages = inlineImageFiles.filter((f) => !inlinedMediaIds.has(f.mediaId));
        if (remainingImages.length > 0) {
            const imgBlock = remainingImages
                .map((f) => {
                    inlinedMediaIds.add(f.mediaId);
                    return `![${sanitizeMarkdownImageAlt(f.originalName || f.name)}](${f.mediaId})`;
                })
                .join('\n\n');
            body = body ? `${body}\n\n${imgBlock}` : imgBlock;
        }
        if (nonImageFiles.length > 0 && !body.includes('📎 附件《')) {
            const fileSummary = nonImageFiles
                .map((f) => {
                    const display = f.originalName || f.name;
                    return f.zipped ? `- ${display}（已打包为 ${f.name}）` : `- ${display}`;
                })
                .join('\n');
            body = `${body}\n\n---\n**随消息发送的文件**\n${fileSummary}`;
        }
    }

    const fullRaw = body ? `${header}\n\n---\n\n${body}` : header;
    const fullWrapped = wrapDingtalkExternalLinks(fullRaw, { streaming: false });
    const firstFileName = attachedFiles[0]?.originalName || attachedFiles[0]?.name || null;
    const title = deriveTitle(
        input.contentMode === 'files_only'
            ? (note || (firstFileName || `来自 ${senderName} 的文件`))
            : body,
        senderName,
        input.title,
        firstFileName,
    );
    const maxChars = input.maxChars ?? DINGTALK_FORWARD_CHUNK_MAX_CHARS;
    const maxChunks = input.maxChunks ?? DINGTALK_FORWARD_MAX_CHUNKS;
    const wrappedSplit = splitFenceAwareChunks(fullWrapped, maxChars, maxChunks);
    let selected = wrappedSplit;
    let skipLinkWrap = false;
    // If wrapping many URLs would push an otherwise non-truncating message past the chunk cap,
    // keep the full content unwrapped so links and trailing paragraphs are never dropped.
    if (wrappedSplit.truncated) {
        const unwrappedSplit = splitFenceAwareChunks(fullRaw, maxChars, maxChunks);
        if (!unwrappedSplit.truncated) {
            selected = unwrappedSplit;
            skipLinkWrap = true;
        }
    }
    const chunks = selected.chunks.length > 0 ? [...selected.chunks] : [header];
    const truncated = selected.truncated;

    // Report only mediaIds that actually made it into a delivered chunk; any image dropped by
    // extreme truncation stays unembedded so forwardRoutes safely falls back to sampleImageMsg.
    const embeddedMediaIds = Array.from(
        new Set(
            inlineImageFiles
                .map((f) => f.mediaId)
                .filter((mediaId) => chunks.some((chunk) => chunk.includes(`(${mediaId})`))),
        ),
    );
    return { title, chunks, truncated, embeddedMediaIds, skipLinkWrap };
}

const SENSITIVE_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
    { label: '疑似包含受限或内部保密标识', re: /(?:受限报告|内部绝密|绝密|机密|仅限内部|仅管理员|严禁外传|保密协议|NDA|confidential)/i },
    { label: '疑似包含凭据或密钥字段', re: /(?:sk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}|AKIA[0-9A-Z]{16}|(?:api[_-]?key|app[_-]?secret|access[_-]?token|password)\s*[:=]\s*\S{6,})/i },
    { label: '疑似包含薪酬或财务明细信息', re: /(?:薪资明细|薪酬表|工资单|成本明细|财务底稿|营收明细|毛利明细|利润表)/i },
    { label: '疑似包含个人手机号或证件号', re: /(?:\b1[3-9]\d{9}\b|\b\d{17}[\dXx]\b)/ },
];

/** Advisory check highlighting potential restricted or sensitive content before forwarding. */
export function detectSensitiveForwardHints(markdown: string, fileNames: readonly string[] = []): string[] {
    const combined = `${markdown}\n${fileNames.join('\n')}`;
    const hits: string[] = [];
    for (const rule of SENSITIVE_PATTERNS) {
        if (rule.re.test(combined)) {
            hits.push(rule.label);
        }
    }
    return hits;
}
