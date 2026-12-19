import { formatExcelNumber, type ExcelFormats } from './excelFormat';
import { OfficeMediaReader, type OfficeImage } from './officeMedia';
import { RunBuilder, safeHttpUrl, type DocxRun, type RunStyle } from './officeRuns';

export type { DocxRun, OfficeImage };

/**
 * Zero-dependency, read-only OOXML (.xlsx / .docx) preview.
 *
 * The ZIP container is read from its central directory; entries are inflated
 * with the platform `DecompressionStream('deflate-raw')` (or copied when
 * stored) under strict size caps so a zip bomb cannot exhaust memory. XML is
 * scanned with a tiny tokenizer and turned into plain data (strings, rows,
 * blocks): nothing from the file is ever injected as HTML.
 */

export const OFFICE_LIMITS = {
    maxArchiveBytes: 48 * 1024 * 1024,
    maxEntries: 4000,
    maxEntryBytes: 8 * 1024 * 1024,
    maxTotalBytes: 36 * 1024 * 1024,
    maxMediaTotalBytes: 16 * 1024 * 1024,
    maxMediaItems: 60,
    maxSheets: 20,
    maxRows: 2000,
    maxColumns: 40,
    maxCellLength: 512,
    maxSharedStrings: 200000,
    maxBlocks: 2000,
    maxParagraphLength: 4000,
} as const;

export interface XlsxSheet { name: string; rows: string[][]; truncated: boolean }
export interface XlsxPreview { kind: 'xlsx'; sheets: XlsxSheet[]; truncated: boolean }
export type DocxBlock =
    /** `runs` is present only when part of the text is formatted; `text` is always complete. */
    | { type: 'heading'; level: number; text: string; runs?: DocxRun[] }
    | { type: 'paragraph'; text: string; runs?: DocxRun[] }
    | { type: 'listItem'; level: number; text: string; runs?: DocxRun[] }
    | { type: 'table'; rows: string[][] }
    | { type: 'image'; image: OfficeImage };
export interface DocxPreview { kind: 'docx'; blocks: DocxBlock[]; truncated: boolean }

export class OfficePreviewError extends Error {}

// ---------------------------------------------------------------- ZIP reader

interface ZipEntry { name: string; method: number; compressedSize: number; size: number; offset: number; encrypted: boolean }
export interface ZipListing { name: string; size: number; compressedSize: number; isDirectory: boolean; encrypted: boolean }

/**
 * Entry names are UTF-8 when flagged so. Older Windows tools write the local
 * code page without saying which; in practice that is GBK.
 */
function decodeEntryName(bytes: Uint8Array, utf8: boolean): string {
    if (utf8) return new TextDecoder().decode(bytes);
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        return new TextDecoder('gb18030').decode(bytes);
    }
}

export class ZipArchive {
    private readonly view: DataView;
    private readonly entries = new Map<string, ZipEntry>();
    private inflatedTotal = 0;

    constructor(private readonly bytes: Uint8Array) {
        if (bytes.byteLength > OFFICE_LIMITS.maxArchiveBytes) throw new OfficePreviewError('Archive too large');
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        this.readDirectory();
    }

    private readDirectory() {
        const { view, bytes } = this;
        const minEnd = Math.max(0, bytes.byteLength - 22 - 0xffff);
        let eocd = -1;
        for (let i = bytes.byteLength - 22; i >= minEnd; i -= 1) {
            if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd < 0) throw new OfficePreviewError('Not a ZIP archive');
        const count = view.getUint16(eocd + 10, true);
        const dirSize = view.getUint32(eocd + 12, true);
        let pos = view.getUint32(eocd + 16, true);
        if (count === 0xffff || pos === 0xffffffff) throw new OfficePreviewError('ZIP64 is not supported');
        if (count > OFFICE_LIMITS.maxEntries) throw new OfficePreviewError('Too many entries');
        if (pos + dirSize > bytes.byteLength) throw new OfficePreviewError('Corrupt directory');
        for (let i = 0; i < count; i += 1) {
            if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) throw new OfficePreviewError('Corrupt directory');
            const flags = view.getUint16(pos + 8, true);
            const method = view.getUint16(pos + 10, true);
            const compressedSize = view.getUint32(pos + 20, true);
            const size = view.getUint32(pos + 24, true);
            const nameLength = view.getUint16(pos + 28, true);
            const extraLength = view.getUint16(pos + 30, true);
            const commentLength = view.getUint16(pos + 32, true);
            const offset = view.getUint32(pos + 42, true);
            if (pos + 46 + nameLength > bytes.byteLength) throw new OfficePreviewError('Corrupt directory');
            const name = decodeEntryName(bytes.subarray(pos + 46, pos + 46 + nameLength), (flags & 0x800) !== 0);
            this.entries.set(name, { name, method, compressedSize, size, offset, encrypted: (flags & 1) !== 0 });
            pos += 46 + nameLength + extraLength + commentLength;
        }
    }

    has(name: string) {
        return this.entries.has(name);
    }

    names(): string[] {
        return [...this.entries.keys()];
    }

    /** Central-directory listing, without unpacking anything. */
    list(): ZipListing[] {
        return [...this.entries.values()].map(({ name, size, compressedSize, encrypted }) => ({ name, size, compressedSize, encrypted, isDirectory: /[\\/]$/.test(name) }));
    }

    /**
     * Reads as much of a large part as the caps allow. A long sheet is still
     * worth its first rows; the caller reports that the rest is missing.
     */
    async readTextPrefix(name: string): Promise<{ text: string; truncated: boolean } | null> {
        const entry = this.entries.get(name);
        if (!entry) return null;
        const { raw, budget } = this.locate(entry);
        if (budget <= 0) return { text: '', truncated: true };
        let out: Uint8Array;
        if (entry.method === 0) out = raw.subarray(0, budget);
        else if (entry.method === 8) out = await inflateRaw(raw, budget, true);
        else throw new OfficePreviewError('Unsupported compression');
        this.inflatedTotal += out.byteLength;
        return { text: new TextDecoder().decode(out), truncated: out.byteLength >= budget };
    }

    async readText(name: string): Promise<string | null> {
        const data = await this.read(name);
        return data ? new TextDecoder().decode(data) : null;
    }

    async read(name: string): Promise<Uint8Array | null> {
        const entry = this.entries.get(name);
        if (!entry) return null;
        if (entry.size > OFFICE_LIMITS.maxEntryBytes) throw new OfficePreviewError('Entry too large');
        const { raw, budget } = this.locate(entry);
        let out: Uint8Array;
        if (entry.method === 0) {
            if (raw.byteLength > budget) throw new OfficePreviewError('Archive expands too far');
            out = raw.slice();
        } else if (entry.method === 8) {
            out = await inflateRaw(raw, budget);
        } else {
            throw new OfficePreviewError('Unsupported compression');
        }
        this.inflatedTotal += out.byteLength;
        return out;
    }

    /** Compressed bytes of an entry, and how many bytes it may still expand to. */
    private locate(entry: ZipEntry): { raw: Uint8Array; budget: number } {
        if (entry.encrypted) throw new OfficePreviewError('Encrypted entry');
        const { view, bytes } = this;
        const header = entry.offset;
        if (header + 30 > bytes.byteLength || view.getUint32(header, true) !== 0x04034b50) throw new OfficePreviewError('Corrupt entry');
        const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
        const end = start + entry.compressedSize;
        if (end > bytes.byteLength) throw new OfficePreviewError('Corrupt entry');
        return {
            raw: bytes.subarray(start, end),
            budget: Math.min(OFFICE_LIMITS.maxEntryBytes, OFFICE_LIMITS.maxTotalBytes - this.inflatedTotal),
        };
    }
}

/** Inflates raw DEFLATE data. Past `cap` bytes it aborts, or with `partial` returns the first `cap`. */
export async function inflateRaw(data: Uint8Array, cap: number, partial = false): Promise<Uint8Array> {
    if (typeof DecompressionStream === 'undefined') throw new OfficePreviewError('Decompression unavailable');
    const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw' as CompressionFormat));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > cap) {
                await reader.cancel().catch(() => undefined);
                if (partial) {
                    chunks.push(value.subarray(0, value.byteLength - (total - cap)));
                    total = cap;
                    break;
                }
                throw new OfficePreviewError('Archive expands too far');
            }
            chunks.push(value);
        }
    } catch (error) {
        if (error instanceof OfficePreviewError) throw error;
        throw new OfficePreviewError('Corrupt compressed data');
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return out;
}

// --------------------------------------------------------------- XML tokens

export type XmlToken =
    | { type: 'open'; name: string; attrs: Record<string, string>; selfClosing: boolean }
    | { type: 'close'; name: string }
    | { type: 'text'; text: string };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const MAX_TAG_ATTR_CHARS = 64 * 1024;

export function decodeXmlEntities(text: string): string {
    return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, body: string) => {
        if (body[0] === '#') {
            const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
        }
        return Object.hasOwn(ENTITIES, body) ? ENTITIES[body] : match;
    });
}

/** Strictly linear O(N) attribute scanner bounded to 64 KiB per tag (immune to ReDoS). */
function parseXmlAttributes(source: string): Record<string, string> {
    const attrs: Record<string, string> = {};
    const len = Math.min(source.length, MAX_TAG_ATTR_CHARS);
    let i = 0;
    while (i < len) {
        while (i < len && source.charCodeAt(i) <= 32) i += 1;
        if (i >= len) break;
        const nameStart = i;
        while (i < len && source.charCodeAt(i) > 32 && source[i] !== '=' && source[i] !== '/') i += 1;
        const name = source.slice(nameStart, i);
        while (i < len && source.charCodeAt(i) <= 32) i += 1;
        if (!name || i >= len || source[i] !== '=') {
            if (i === nameStart) i += 1;
            continue;
        }
        i += 1;
        while (i < len && source.charCodeAt(i) <= 32) i += 1;
        if (i >= len) break;
        const quote = source[i];
        if (quote !== '"' && quote !== "'") {
            while (i < len && source.charCodeAt(i) > 32) i += 1;
            continue;
        }
        const valStart = i + 1;
        const valEnd = source.indexOf(quote, valStart);
        if (valEnd < 0 || valEnd >= len) break;
        attrs[name] = decodeXmlEntities(source.slice(valStart, valEnd));
        i = valEnd + 1;
    }
    return attrs;
}

export function* tokenize(xml: string): Generator<XmlToken> {
    let pos = 0;
    while (pos < xml.length) {
        const lt = xml.indexOf('<', pos);
        if (lt < 0) {
            yield { type: 'text', text: decodeXmlEntities(xml.slice(pos)) };
            return;
        }
        if (lt > pos) yield { type: 'text', text: decodeXmlEntities(xml.slice(pos, lt)) };
        if (xml.startsWith('<!--', lt)) {
            const end = xml.indexOf('-->', lt + 4);
            pos = end < 0 ? xml.length : end + 3;
            continue;
        }
        if (xml.startsWith('<![CDATA[', lt)) {
            const end = xml.indexOf(']]>', lt + 9);
            yield { type: 'text', text: xml.slice(lt + 9, end < 0 ? xml.length : end) };
            pos = end < 0 ? xml.length : end + 3;
            continue;
        }
        const gt = xml.indexOf('>', lt + 1);
        if (gt < 0) return;
        const body = xml.slice(lt + 1, gt);
        pos = gt + 1;
        if (body[0] === '?' || body[0] === '!') continue;
        if (body[0] === '/') {
            yield { type: 'close', name: body.slice(1).trim() };
            continue;
        }
        const selfClosing = body.endsWith('/');
        const inner = selfClosing ? body.slice(0, -1) : body;
        const nameMatch = /^[^\s/>]+/.exec(inner);
        if (!nameMatch) continue;
        const attrs = parseXmlAttributes(inner.slice(nameMatch[0].length));
        yield { type: 'open', name: nameMatch[0], attrs, selfClosing };
    }
}

export function clip(text: string, max: number) {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// ---------------------------------------------------------------------- XLSX

function parseSharedStrings(xml: string): string[] {
    const out: string[] = [];
    let current: string | null = null;
    let inText = false;
    let phonetic = 0;
    for (const token of tokenize(xml)) {
        if (token.type === 'open') {
            if (token.name === 'si' && !token.selfClosing) current = '';
            else if (token.name === 'si') out.push('');
            else if (token.name === 'rPh' && !token.selfClosing) phonetic += 1;
            else if (token.name === 't' && !token.selfClosing && current !== null && !phonetic) inText = true;
        } else if (token.type === 'close') {
            if (token.name === 't') inText = false;
            else if (token.name === 'rPh') phonetic = Math.max(0, phonetic - 1);
            else if (token.name === 'si' && current !== null) {
                out.push(clip(current, OFFICE_LIMITS.maxCellLength));
                current = null;
                if (out.length >= OFFICE_LIMITS.maxSharedStrings) break;
            }
        } else if (inText && current !== null && current.length <= OFFICE_LIMITS.maxCellLength) {
            current += token.text;
        }
    }
    return out;
}

/** `A` -> 0, `AB12` -> 27. */
export function columnIndex(reference: string): number {
    const letters = /^[A-Z]+/i.exec(reference)?.[0].toUpperCase() ?? '';
    let index = 0;
    for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
    return index - 1;
}

/** Cell formats: `xf` index -> number format id, plus the workbook's own codes. */
interface SheetStyles extends ExcelFormats { cellFormats: number[] }

function parseStyles(xml: string | null, date1904: boolean): SheetStyles {
    const codes = new Map<number, string>();
    const cellFormats: number[] = [];
    let inCellXfs = false;
    for (const token of xml ? tokenize(xml) : []) {
        if (token.type === 'open') {
            if (token.name === 'numFmt' && token.attrs.formatCode !== undefined) codes.set(parseInt(token.attrs.numFmtId ?? '', 10), token.attrs.formatCode);
            else if (token.name === 'cellXfs') inCellXfs = !token.selfClosing;
            else if (token.name === 'xf' && inCellXfs) cellFormats.push(parseInt(token.attrs.numFmtId ?? '0', 10) || 0);
        } else if (token.type === 'close' && token.name === 'cellXfs') break;
    }
    return { codes, cellFormats, date1904 };
}

function parseSheet(xml: string, shared: string[], styles: SheetStyles): { rows: string[][]; truncated: boolean } {
    const rows: string[][] = [];
    let truncated = false;
    let row: string[] | null = null;
    let cell: { column: number; type: string; style: number; value: string } | null = null;
    let capture = false;
    let nextColumn = 0;
    const finishRow = () => {
        if (!row) return;
        while (row.length && row[row.length - 1] === '') row.pop();
        rows.push(row);
        row = null;
    };
    for (const token of tokenize(xml)) {
        if (token.type === 'open') {
            if (token.name === 'row') {
                if (rows.length >= OFFICE_LIMITS.maxRows) { truncated = true; break; }
                const index = parseInt(token.attrs.r ?? '', 10);
                // Keep blank rows that the file skips so row numbers line up.
                while (Number.isFinite(index) && rows.length < Math.min(index - 1, OFFICE_LIMITS.maxRows)) rows.push([]);
                if (rows.length >= OFFICE_LIMITS.maxRows) { truncated = true; break; }
                row = [];
                nextColumn = 0;
                if (token.selfClosing) finishRow();
            } else if (token.name === 'c' && row) {
                const column = token.attrs.r ? columnIndex(token.attrs.r) : nextColumn;
                nextColumn = column + 1;
                cell = token.selfClosing ? null : { column, type: token.attrs.t ?? 'n', style: parseInt(token.attrs.s ?? '0', 10) || 0, value: '' };
            } else if ((token.name === 'v' || token.name === 't') && cell && !token.selfClosing) {
                capture = true;
            }
        } else if (token.type === 'close') {
            if (token.name === 'v' || token.name === 't') capture = false;
            else if (token.name === 'c' && cell && row) {
                const current: { column: number; type: string; style: number; value: string } = cell;
                cell = null;
                if (current.column >= OFFICE_LIMITS.maxColumns) { truncated = true; continue; }
                let text = current.value;
                if (current.type === 's') text = shared[parseInt(text, 10)] ?? '';
                else if (current.type === 'b') text = text === '1' ? 'TRUE' : text === '0' ? 'FALSE' : text;
                else if (current.type === 'n') text = formatExcelNumber(text, styles.cellFormats[current.style] ?? 0, styles);
                const target: string[] = row;
                while (target.length < current.column) target.push('');
                target[current.column] = clip(text, OFFICE_LIMITS.maxCellLength);
            } else if (token.name === 'row') {
                finishRow();
            }
        } else if (capture && cell && cell.value.length <= OFFICE_LIMITS.maxCellLength) {
            cell.value += token.text;
        }
    }
    finishRow();
    while (rows.length && rows[rows.length - 1].length === 0) rows.pop();
    return { rows, truncated };
}

export function resolveTarget(base: string, target: string): string {
    if (target.startsWith('/')) return target.slice(1);
    const parts = base.split('/').slice(0, -1);
    for (const piece of target.split('/')) {
        if (piece === '..') parts.pop();
        else if (piece && piece !== '.') parts.push(piece);
    }
    return parts.join('/');
}

export function parseRelationships(xml: string | null): Map<string, string> {
    const map = new Map<string, string>();
    if (!xml) return map;
    for (const token of tokenize(xml)) {
        if (token.type === 'open' && token.name === 'Relationship' && token.attrs.Id && token.attrs.Target) {
            map.set(token.attrs.Id, token.attrs.Target);
        }
    }
    return map;
}

export async function parseXlsx(bytes: Uint8Array): Promise<XlsxPreview> {
    const zip = new ZipArchive(bytes);
    const workbook = await zip.readText('xl/workbook.xml');
    if (!workbook) throw new OfficePreviewError('Missing workbook');
    const rels = parseRelationships(await zip.readText('xl/_rels/workbook.xml.rels'));
    const sharedXml = await zip.readTextPrefix('xl/sharedStrings.xml');
    const shared = sharedXml ? parseSharedStrings(sharedXml.text) : [];
    const declared: { name: string; path: string }[] = [];
    let date1904 = false;
    for (const token of tokenize(workbook)) {
        if (token.type === 'open' && token.name === 'workbookPr') date1904 = /^(1|true|on)$/i.test(token.attrs.date1904 ?? '');
        if (token.type !== 'open' || token.name !== 'sheet') continue;
        const relId = token.attrs['r:id'] ?? Object.entries(token.attrs).find(([key]) => key.endsWith(':id'))?.[1];
        const target = relId ? rels.get(relId) : undefined;
        const path = target ? resolveTarget('xl/workbook.xml', target) : `xl/worksheets/sheet${declared.length + 1}.xml`;
        declared.push({ name: clip(token.attrs.name || `Sheet${declared.length + 1}`, 120), path });
    }
    const styles = parseStyles(await zip.readText('xl/styles.xml').catch(() => null), date1904);
    const sheets: XlsxSheet[] = [];
    for (const sheet of declared.slice(0, OFFICE_LIMITS.maxSheets)) {
        const xml = await zip.readTextPrefix(sheet.path);
        const parsed = xml ? parseSheet(xml.text, shared, styles) : { rows: [], truncated: false };
        sheets.push({ name: sheet.name, rows: parsed.rows, truncated: parsed.truncated || Boolean(xml?.truncated) });
    }
    return { kind: 'xlsx', sheets, truncated: declared.length > OFFICE_LIMITS.maxSheets || Boolean(sharedXml?.truncated) };
}

// ---------------------------------------------------------------------- DOCX

function headingLevel(style: string | undefined): number | null {
    if (!style) return null;
    if (/^title$/i.test(style)) return 1;
    const match = /(?:heading|berschrift|titre|titulo|заголовок)([1-6])$/i.exec(style.replace(/[^\p{L}\d]/gu, ''));
    return match ? parseInt(match[1], 10) : null;
}

const MONOSPACE_FONT = /^(consolas|courier|menlo|monaco|source code|jetbrains mono|fira code|cascadia|sf mono|lucida console|dejavu sans mono)/i;

/** OOXML on/off property: present means on unless `w:val` says otherwise. */
function isOn(value: string | undefined): boolean {
    return value === undefined || !/^(0|false|off|none)$/i.test(value);
}

interface DocxParagraph { builder: RunBuilder; style?: string; listLevel: number | null; outline: number | null; images: PendingImage[] }
interface PendingImage { path: string; alt: string }
type PendingBlock = Exclude<DocxBlock, { type: 'image' }> | { type: 'pendingImage'; image: PendingImage };

export async function parseDocx(bytes: Uint8Array): Promise<DocxPreview> {
    const zip = new ZipArchive(bytes);
    const xml = await zip.readText('word/document.xml');
    if (!xml) throw new OfficePreviewError('Missing document');
    const rels = parseRelationships(await zip.readText('word/_rels/document.xml.rels').catch(() => null));
    const pending: PendingBlock[] = [];
    let truncated = false;
    // Text boxes nest a paragraph inside a run of another one.
    const outer: DocxParagraph[] = [];
    let paragraph: DocxParagraph | null = null;
    let runStyle: RunStyle = {};
    let inRun = false;
    let inRunProps = false;
    let href: string | undefined;
    let inText = false;
    let fallbackDepth = 0;
    let drawingAlt = '';
    let tableDepth = 0;
    let table: string[][] | null = null;
    let tableRow: string[] | null = null;
    let cellText: string[] | null = null;
    let tableImages: PendingImage[] = [];

    const push = (block: PendingBlock) => {
        if (pending.length >= OFFICE_LIMITS.maxBlocks) { truncated = true; return; }
        pending.push(block);
    };
    const addImage = (relId: string | undefined) => {
        const target = relId ? rels.get(relId) : undefined;
        if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) return;
        const image = { path: resolveTarget('word/document.xml', target), alt: drawingAlt };
        if (tableDepth > 0) tableImages.push(image);
        else if (paragraph) paragraph.images.push(image);
        else push({ type: 'pendingImage', image });
    };

    for (const token of tokenize(xml)) {
        if (pending.length >= OFFICE_LIMITS.maxBlocks) { truncated = true; break; }
        // Word writes shapes twice (a modern form and a legacy fallback); read the first only.
        if (token.type !== 'text' && token.name === 'mc:Fallback') {
            if (token.type === 'close') fallbackDepth = Math.max(0, fallbackDepth - 1);
            else if (!token.selfClosing) fallbackDepth += 1;
            continue;
        }
        if (fallbackDepth) continue;
        if (token.type === 'open') {
            if (inRunProps) {
                const value = token.attrs['w:val'];
                switch (token.name) {
                    case 'w:b': runStyle.bold = isOn(value); break;
                    case 'w:i': runStyle.italic = isOn(value); break;
                    case 'w:u': runStyle.underline = isOn(value); break;
                    case 'w:strike':
                    case 'w:dstrike': runStyle.strike = isOn(value); break;
                    case 'w:rStyle': if (/code|verbatim/i.test(value ?? '')) runStyle.code = true; break;
                    case 'w:rFonts': if (MONOSPACE_FONT.test(token.attrs['w:ascii'] ?? '')) runStyle.code = true; break;
                }
                continue;
            }
            switch (token.name) {
                case 'w:tbl':
                    tableDepth += 1;
                    if (tableDepth === 1) table = [];
                    break;
                case 'w:tr':
                    if (tableDepth === 1 && !token.selfClosing) tableRow = [];
                    break;
                case 'w:tc':
                    if (tableDepth === 1 && !token.selfClosing) cellText = [];
                    break;
                case 'w:p':
                    if (token.selfClosing) {
                        if (cellText) cellText.push('');
                        break;
                    }
                    if (paragraph) outer.push(paragraph);
                    paragraph = { builder: new RunBuilder(OFFICE_LIMITS.maxParagraphLength), listLevel: null, outline: null, images: [] };
                    break;
                case 'w:pStyle':
                    if (paragraph) paragraph.style = token.attrs['w:val'];
                    break;
                case 'w:ilvl':
                    if (paragraph) paragraph.listLevel = parseInt(token.attrs['w:val'] ?? '0', 10) || 0;
                    break;
                case 'w:numPr':
                    if (paragraph && paragraph.listLevel === null) paragraph.listLevel = 0;
                    break;
                case 'w:outlineLvl':
                    if (paragraph) paragraph.outline = parseInt(token.attrs['w:val'] ?? '', 10);
                    break;
                case 'w:r':
                    inRun = !token.selfClosing;
                    runStyle = {};
                    break;
                case 'w:rPr':
                    inRunProps = inRun && !token.selfClosing;
                    break;
                case 'w:hyperlink':
                    if (!token.selfClosing) href = safeHttpUrl(rels.get(token.attrs['r:id'] ?? ''));
                    break;
                case 'w:t':
                    if (!token.selfClosing) inText = true;
                    break;
                case 'w:tab':
                    // `w:tab` inside paragraph properties defines a tab stop, not a character.
                    if (inRun) paragraph?.builder.add('\t', { ...runStyle, href });
                    break;
                case 'w:br':
                case 'w:cr':
                    paragraph?.builder.add('\n', { ...runStyle, href });
                    break;
                case 'wp:docPr':
                    drawingAlt = clip(token.attrs.descr || '', 200);
                    break;
                case 'a:blip':
                    addImage(token.attrs['r:embed']);
                    break;
                case 'v:imagedata':
                    addImage(token.attrs['r:id']);
                    break;
            }
        } else if (token.type === 'close') {
            switch (token.name) {
                case 'w:t':
                    inText = false;
                    break;
                case 'w:rPr':
                    inRunProps = false;
                    break;
                case 'w:r':
                    inRun = false;
                    break;
                case 'w:hyperlink':
                    href = undefined;
                    break;
                case 'w:p': {
                    if (!paragraph) break;
                    const { text, runs } = paragraph.builder.finish();
                    const formatted = runs ? { text, runs } : { text };
                    if (cellText) cellText.push(text);
                    else if (tableDepth === 0) {
                        if (text.trim()) {
                            const level = headingLevel(paragraph.style)
                                ?? (Number.isFinite(paragraph.outline) && paragraph.outline !== null && paragraph.outline < 6 ? paragraph.outline + 1 : null);
                            if (level) push({ type: 'heading', level, ...formatted });
                            else if (paragraph.listLevel !== null || /list/i.test(paragraph.style ?? '')) {
                                push({ type: 'listItem', level: Math.min(paragraph.listLevel ?? 0, 8), ...formatted });
                            } else push({ type: 'paragraph', ...formatted });
                        }
                        for (const image of paragraph.images) push({ type: 'pendingImage', image });
                    }
                    paragraph = outer.pop() ?? null;
                    break;
                }
                case 'w:tc':
                    if (tableDepth === 1 && tableRow && cellText) {
                        if (tableRow.length < OFFICE_LIMITS.maxColumns) tableRow.push(clip(cellText.join('\n').trim(), OFFICE_LIMITS.maxCellLength));
                        else truncated = true;
                        cellText = null;
                    }
                    break;
                case 'w:tr':
                    if (tableDepth === 1 && table && tableRow) {
                        if (table.length < OFFICE_LIMITS.maxRows) table.push(tableRow);
                        else truncated = true;
                        tableRow = null;
                    }
                    break;
                case 'w:tbl':
                    tableDepth = Math.max(0, tableDepth - 1);
                    if (tableDepth === 0 && table) {
                        if (table.length) push({ type: 'table', rows: table });
                        table = null;
                        // Table cells are plain text, so their pictures follow the table.
                        for (const image of tableImages) push({ type: 'pendingImage', image });
                        tableImages = [];
                    }
                    break;
            }
        } else if (inText && paragraph) {
            paragraph.builder.add(token.text, { ...runStyle, href });
        }
    }
    // Pictures come last so they can never use up the budget the text needs.
    const media = new OfficeMediaReader(zip);
    const blocks: DocxBlock[] = [];
    for (const block of pending) {
        if (block.type !== 'pendingImage') blocks.push(block);
        else {
            const image = await media.read(block.image.path, block.image.alt);
            if (image) blocks.push({ type: 'image', image });
        }
    }
    return { kind: 'docx', blocks, truncated: truncated || media.truncated };
}
