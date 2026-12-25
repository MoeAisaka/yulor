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
import { detectBotMediaMime, sanitizeBotMediaFileName } from './botMedia';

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

const SAVED_FILE_LINK_RE = /(!?)\[([^\]]*)\]\(((?:https?:\/\/[^)\s]+)?\/saved-files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?#][^)\s]*)?)\)/gi;
const BARE_SAVED_FILE_URL_RE = /(?:https?:\/\/[^\s<>]+)?\/saved-files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?#][^\s<>]*)?/gi;

export type ForwardAttachedFileMeta = {
    assetId?: string;
    name: string;
    originalName?: string;
    zipped?: boolean;
};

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

    while (i < input.length) {
        const ch = input.charCodeAt(i);
        // Skip inline backtick code spans cleanly without mutating them.
        if (ch === 96 /* ` */) {
            let tickLen = 1;
            while (i + tickLen < input.length && input.charCodeAt(i + tickLen) === 96) tickLen += 1;
            let j = i + tickLen;
            let matchedEnd = -1;
            while (j < input.length) {
                if (input.charCodeAt(j) === 96) {
                    let run = 1;
                    while (j + run < input.length && input.charCodeAt(j + run) === 96) run += 1;
                    if (run === tickLen) {
                        matchedEnd = j + run;
                        break;
                    }
                    j += run;
                } else {
                    j += 1;
                }
            }
            i = matchedEnd >= 0 ? matchedEnd : i + tickLen;
            continue;
        }
        if (ch !== 60 /* < */) {
            i += 1;
            continue;
        }

        if (state.remainingCloses > 0 && startsWithAsciiIgnoreCase(input, i, '<details')) {
            const afterName = input.charCodeAt(i + 8);
            if (afterName === 62 /* > */ || afterName === 32 || afterName === 9 || afterName === 10 || afterName === 13 || afterName === 47) {
                const tagEnd = input.indexOf('>', i + 8);
                if (tagEnd >= 0) {
                    out.push(input.slice(emitFrom, i));
                    state.openDepth += 1;
                    state.remainingCloses -= 1;
                    let cursor = tagEnd + 1;
                    let ws = cursor;
                    while (ws < input.length && (input[ws] === ' ' || input[ws] === '\t' || input[ws] === '\n' || input[ws] === '\r')) ws += 1;
                    if (startsWithAsciiIgnoreCase(input, ws, '<summary')) {
                        const sumEnd = input.indexOf('>', ws + 8);
                        const sumClose = sumEnd >= 0 ? indexOfAsciiIgnoreCase(input, '</summary>', sumEnd + 1) : -1;
                        if (sumEnd >= 0 && sumClose >= 0) {
                            const title = input.slice(sumEnd + 1, sumClose).replace(/<[^>]+>/g, '').trim();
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
                const sumEnd = input.indexOf('>', i + 8);
                const sumClose = sumEnd >= 0 ? indexOfAsciiIgnoreCase(input, '</summary>', sumEnd + 1) : -1;
                if (sumEnd >= 0 && sumClose >= 0) {
                    out.push(input.slice(emitFrom, i));
                    const title = input.slice(sumEnd + 1, sumClose).replace(/<[^>]+>/g, '').trim();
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
            const label = inner.slice(optEnd + 1, optClose).replace(/<[^>]+>/g, '').trim();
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
                const label = (item.name || item.id || '推荐能力').trim();
                const reason = typeof item.reason === 'string' && item.reason.trim() ? `：${item.reason.trim()}` : '';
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
    let fenceChar = '';
    let fenceLen = 0;
    for (const line of lines) {
        if (!inFence) {
            const open = /^\s*(`{3,}|~{3,})/.exec(line);
            if (open) {
                inFence = true;
                fenceChar = open[1][0];
                fenceLen = open[1].length;
                continue;
            }
            let pos = 0;
            while (pos < line.length) {
                const idx = indexOfAsciiIgnoreCase(line, '</details>', pos);
                if (idx < 0) break;
                count += 1;
                pos = idx + 10;
            }
        } else {
            const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
            if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
                inFence = false;
                fenceChar = '';
                fenceLen = 0;
            }
        }
    }
    return count;
}

function transformPlainProseSegment(
    segment: string,
    byAssetId: ReadonlyMap<string, ForwardAttachedFileMeta>,
    detailsState: { openDepth: number; remainingCloses: number },
): string {
    let text = unwrapDetailsProseLinear(segment, detailsState);
    text = formatOptionsBlocksLinear(text);
    // Convert restrained tone spans <span data-tone="...">...</span> to Markdown bold.
    text = text.replace(/<span\s+data-tone="[a-z]+"[^>]*>([^<]*)<\/span>/gi, (_m, inner: string) => {
        const clean = inner.trim();
        return clean ? `**${clean}**` : '';
    });
    // Rewrite internal /saved-files/<uuid> links so external DingTalk readers never hit dead intranet URLs.
    text = text.replace(SAVED_FILE_LINK_RE, (_m, _bang: string, label: string, _url: string, uuid: string) => {
        const attached = byAssetId.get(uuid.toLowerCase());
        if (attached) {
            const display = attached.originalName || attached.name;
            return attached.zipped
                ? `📎 附件《${display}》（已打包为 ${attached.name} 随消息发送）`
                : `📎 附件《${display}》（已随消息以钉钉文件发送）`;
        }
        const cleanLabel = label.trim() || '文件';
        return `📎 《${cleanLabel}》（未随本次转发附带，可在 Yulor 内查看）`;
    });
    text = text.replace(BARE_SAVED_FILE_URL_RE, (_m, uuid: string) => {
        const attached = byAssetId.get(uuid.toLowerCase());
        if (attached) {
            const display = attached.originalName || attached.name;
            return attached.zipped
                ? `📎 附件《${display}》（已打包为 ${attached.name} 随消息发送）`
                : `📎 附件《${display}》（已随消息以钉钉文件发送）`;
        }
        return '📎 附件（可在 Yulor 内查看）';
    });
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
): string {
    const byAssetId = new Map<string, ForwardAttachedFileMeta>();
    for (const file of attachedFiles) {
        if (file.assetId) byAssetId.set(file.assetId.toLowerCase(), file);
    }

    const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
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
        segments.push(transformPlainProseSegment(proseLines.join('\n'), byAssetId, detailsState));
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
        const cutAt = para >= floor ? para : line >= floor ? line : bodyWindow.length;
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

function deriveTitle(markdown: string, senderName: string, overrideTitle?: string | null): string {
    const manual = cleanSingleLine(overrideTitle, 64);
    if (manual) return manual;
    for (const rawLine of markdown.split('\n')) {
        const stripped = rawLine
            .replace(/^\s{0,3}#{1,6}\s+/, '')
            .replace(/^\s*>\s*/, '')
            .replace(/^\s*[-*+]\s+/, '')
            .replace(/\*\*|__|`/g, '')
            .trim();
        if (stripped.length >= 2) {
            return cleanSingleLine(stripped, 48);
        }
    }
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
}): { title: string; chunks: string[]; truncated: boolean } {
    const senderName = cleanSingleLine(input.senderName, 40) || '同事';
    const senderDept = cleanSingleLine(input.senderDepartment, 40);
    const note = input.note ? input.note.replace(/\r\n?/g, '\n').trim().slice(0, 500) : '';
    const attachedFiles = input.attachedFiles ?? [];
    const headerLines = [
        `> **${senderName}${senderDept ? ` · ${senderDept}` : ''}** 通过 Yulor 转发`,
    ];
    if (note) {
        headerLines.push(`> 留言：${note.replace(/\n+/g, ' ')}`);
    }
    const header = headerLines.join('\n');

    let body = '';
    if (input.contentMode === 'files_only') {
        const fileLines = attachedFiles.map((f) => {
            const display = f.originalName || f.name;
            return f.zipped ? `- ${display}（已打包为 ${f.name}）` : `- ${display}`;
        });
        body = fileLines.length > 0
            ? `已转发 ${fileLines.length} 个文件：\n${fileLines.join('\n')}`
            : '已转发文件';
    } else {
        body = sanitizeSpecialBlocksForDingtalk(input.markdown, attachedFiles);
        if (attachedFiles.length > 0 && !body.includes('📎 附件《')) {
            const fileSummary = attachedFiles
                .map((f) => {
                    const display = f.originalName || f.name;
                    return f.zipped ? `- ${display}（已打包为 ${f.name}）` : `- ${display}`;
                })
                .join('\n');
            body = `${body}\n\n---\n**随消息发送的文件**\n${fileSummary}`;
        }
    }

    const full = body ? `${header}\n\n---\n\n${body}` : header;
    const title = deriveTitle(
        input.contentMode === 'files_only'
            ? (note || (attachedFiles[0]?.originalName || attachedFiles[0]?.name || `来自 ${senderName} 的文件`))
            : body,
        senderName,
        input.title,
    );
    const maxChars = input.maxChars ?? DINGTALK_FORWARD_CHUNK_MAX_CHARS;
    const maxChunks = input.maxChunks ?? DINGTALK_FORWARD_MAX_CHUNKS;
    const { chunks, truncated } = splitFenceAwareChunks(full, maxChars, maxChunks);
    return { title, chunks: chunks.length > 0 ? chunks : [header], truncated };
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
