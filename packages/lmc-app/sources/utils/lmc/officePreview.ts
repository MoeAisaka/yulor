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
    maxArchiveBytes: 50 * 1024 * 1024,
    maxEntries: 4000,
    maxEntryBytes: 8 * 1024 * 1024,
    maxTotalBytes: 20 * 1024 * 1024,
    maxSheets: 20,
    maxRows: 200,
    maxColumns: 40,
    maxCellLength: 512,
    maxSharedStrings: 200000,
    maxBlocks: 2000,
    maxParagraphLength: 4000,
} as const;

export interface XlsxSheet { name: string; rows: string[][]; truncated: boolean }
export interface XlsxPreview { kind: 'xlsx'; sheets: XlsxSheet[]; truncated: boolean }
export type DocxBlock =
    | { type: 'heading'; level: number; text: string }
    | { type: 'paragraph'; text: string }
    | { type: 'listItem'; level: number; text: string }
    | { type: 'table'; rows: string[][] };
export interface DocxPreview { kind: 'docx'; blocks: DocxBlock[]; truncated: boolean }

export class OfficePreviewError extends Error {}

// ---------------------------------------------------------------- ZIP reader

interface ZipEntry { name: string; method: number; compressedSize: number; size: number; offset: number }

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
        const decoder = new TextDecoder();
        for (let i = 0; i < count; i += 1) {
            if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) throw new OfficePreviewError('Corrupt directory');
            const method = view.getUint16(pos + 10, true);
            const compressedSize = view.getUint32(pos + 20, true);
            const size = view.getUint32(pos + 24, true);
            const nameLength = view.getUint16(pos + 28, true);
            const extraLength = view.getUint16(pos + 30, true);
            const commentLength = view.getUint16(pos + 32, true);
            const offset = view.getUint32(pos + 42, true);
            if (pos + 46 + nameLength > bytes.byteLength) throw new OfficePreviewError('Corrupt directory');
            const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
            this.entries.set(name, { name, method, compressedSize, size, offset });
            pos += 46 + nameLength + extraLength + commentLength;
        }
    }

    has(name: string) {
        return this.entries.has(name);
    }

    async readText(name: string): Promise<string | null> {
        const data = await this.read(name);
        return data ? new TextDecoder().decode(data) : null;
    }

    async read(name: string): Promise<Uint8Array | null> {
        const entry = this.entries.get(name);
        if (!entry) return null;
        if (entry.size > OFFICE_LIMITS.maxEntryBytes) throw new OfficePreviewError('Entry too large');
        const { view, bytes } = this;
        const header = entry.offset;
        if (header + 30 > bytes.byteLength || view.getUint32(header, true) !== 0x04034b50) throw new OfficePreviewError('Corrupt entry');
        const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
        const end = start + entry.compressedSize;
        if (end > bytes.byteLength) throw new OfficePreviewError('Corrupt entry');
        const raw = bytes.subarray(start, end);
        const budget = Math.min(OFFICE_LIMITS.maxEntryBytes, OFFICE_LIMITS.maxTotalBytes - this.inflatedTotal);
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
}

/** Inflates raw DEFLATE data, aborting as soon as the output passes `cap` bytes. */
export async function inflateRaw(data: Uint8Array, cap: number): Promise<Uint8Array> {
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

type XmlToken =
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

function* tokenize(xml: string): Generator<XmlToken> {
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

function clip(text: string, max: number) {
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

function parseSheet(xml: string, shared: string[]): { rows: string[][]; truncated: boolean } {
    const rows: string[][] = [];
    let truncated = false;
    let row: string[] | null = null;
    let cell: { column: number; type: string; value: string } | null = null;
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
                cell = token.selfClosing ? null : { column, type: token.attrs.t ?? 'n', value: '' };
            } else if ((token.name === 'v' || token.name === 't') && cell && !token.selfClosing) {
                capture = true;
            }
        } else if (token.type === 'close') {
            if (token.name === 'v' || token.name === 't') capture = false;
            else if (token.name === 'c' && cell && row) {
                const current: { column: number; type: string; value: string } = cell;
                cell = null;
                if (current.column >= OFFICE_LIMITS.maxColumns) { truncated = true; continue; }
                let text = current.value;
                if (current.type === 's') text = shared[parseInt(text, 10)] ?? '';
                else if (current.type === 'b') text = text === '1' ? 'TRUE' : text === '0' ? 'FALSE' : text;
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

function resolveTarget(base: string, target: string): string {
    if (target.startsWith('/')) return target.slice(1);
    const parts = base.split('/').slice(0, -1);
    for (const piece of target.split('/')) {
        if (piece === '..') parts.pop();
        else if (piece && piece !== '.') parts.push(piece);
    }
    return parts.join('/');
}

function parseRelationships(xml: string | null): Map<string, string> {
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
    const sharedXml = await zip.readText('xl/sharedStrings.xml');
    const shared = sharedXml ? parseSharedStrings(sharedXml) : [];
    const declared: { name: string; path: string }[] = [];
    for (const token of tokenize(workbook)) {
        if (token.type !== 'open' || token.name !== 'sheet') continue;
        const relId = token.attrs['r:id'] ?? Object.entries(token.attrs).find(([key]) => key.endsWith(':id'))?.[1];
        const target = relId ? rels.get(relId) : undefined;
        const path = target ? resolveTarget('xl/workbook.xml', target) : `xl/worksheets/sheet${declared.length + 1}.xml`;
        declared.push({ name: clip(token.attrs.name || `Sheet${declared.length + 1}`, 120), path });
    }
    const sheets: XlsxSheet[] = [];
    for (const sheet of declared.slice(0, OFFICE_LIMITS.maxSheets)) {
        const xml = zip.has(sheet.path) ? await zip.readText(sheet.path) : null;
        const parsed = xml ? parseSheet(xml, shared) : { rows: [], truncated: false };
        sheets.push({ name: sheet.name, ...parsed });
    }
    return { kind: 'xlsx', sheets, truncated: declared.length > OFFICE_LIMITS.maxSheets };
}

// ---------------------------------------------------------------------- DOCX

function headingLevel(style: string | undefined): number | null {
    if (!style) return null;
    if (/^title$/i.test(style)) return 1;
    const match = /(?:heading|berschrift|titre|titulo|заголовок)([1-6])$/i.exec(style.replace(/[^\p{L}\d]/gu, ''));
    return match ? parseInt(match[1], 10) : null;
}

export async function parseDocx(bytes: Uint8Array): Promise<DocxPreview> {
    const zip = new ZipArchive(bytes);
    const xml = await zip.readText('word/document.xml');
    if (!xml) throw new OfficePreviewError('Missing document');
    const blocks: DocxBlock[] = [];
    let truncated = false;
    let paragraph: { text: string; style?: string; listLevel: number | null; outline: number | null } | null = null;
    let inText = false;
    let tableDepth = 0;
    let table: string[][] | null = null;
    let tableRow: string[] | null = null;
    let cellText: string[] | null = null;

    const push = (block: DocxBlock) => {
        if (blocks.length >= OFFICE_LIMITS.maxBlocks) { truncated = true; return; }
        blocks.push(block);
    };

    for (const token of tokenize(xml)) {
        if (blocks.length >= OFFICE_LIMITS.maxBlocks) { truncated = true; break; }
        if (token.type === 'open') {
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
                    paragraph = { text: '', listLevel: null, outline: null };
                    if (token.selfClosing) {
                        if (cellText) cellText.push('');
                        paragraph = null;
                    }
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
                case 'w:t':
                    if (!token.selfClosing) inText = true;
                    break;
                case 'w:tab':
                    if (paragraph) paragraph.text += '\t';
                    break;
                case 'w:br':
                case 'w:cr':
                    if (paragraph) paragraph.text += '\n';
                    break;
            }
        } else if (token.type === 'close') {
            switch (token.name) {
                case 'w:t':
                    inText = false;
                    break;
                case 'w:p': {
                    if (!paragraph) break;
                    const text = clip(paragraph.text, OFFICE_LIMITS.maxParagraphLength);
                    if (cellText) cellText.push(text);
                    else if (tableDepth === 0 && text.trim()) {
                        const level = headingLevel(paragraph.style)
                            ?? (Number.isFinite(paragraph.outline) && paragraph.outline !== null && paragraph.outline < 6 ? paragraph.outline + 1 : null);
                        if (level) push({ type: 'heading', level, text });
                        else if (paragraph.listLevel !== null || /list/i.test(paragraph.style ?? '')) {
                            push({ type: 'listItem', level: Math.min(paragraph.listLevel ?? 0, 8), text });
                        } else push({ type: 'paragraph', text });
                    }
                    paragraph = null;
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
                    }
                    break;
            }
        } else if (inText && paragraph && paragraph.text.length <= OFFICE_LIMITS.maxParagraphLength) {
            paragraph.text += token.text;
        }
    }
    return { kind: 'docx', blocks, truncated };
}
