import { formatExcelNumber } from './excelFormat';
import { OFFICE_LIMITS, OfficePreviewError, clip, parseXlsx, tokenize, type XlsxPreview, type XlsxSheet } from './officePreview';

/**
 * Read-only preview of `.xls`.
 *
 * The extension covers four different things in practice: a real binary
 * workbook (BIFF inside an OLE2 container), an HTML table or SpreadsheetML
 * saved by a reporting tool, tab-separated text, and a renamed `.xlsx`. The
 * content decides which; all of them end up as plain strings in rows.
 */
export async function parseXls(bytes: Uint8Array): Promise<XlsxPreview> {
    if (bytes.byteLength > OFFICE_LIMITS.maxArchiveBytes) throw new OfficePreviewError('File too large');
    if (OLE_MAGIC.every((byte, i) => bytes[i] === byte)) return parseBiff(readWorkbookStream(bytes));
    // Excel 2-4 wrote bare BIFF records; a bare BIFF5 stream reads the same way.
    if (bytes[0] === 0x09 && bytes[1] === 0x08) return parseBiff(bytes);
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) return parseXlsx(bytes);
    const text = decodeMarkup(bytes);
    const head = text.slice(0, 4096).trimStart().toLowerCase();
    if (/<(\w+:)?workbook[\s>]/.test(head)) return parseSpreadsheetMl(text);
    if (/^<(html|!doctype|table|meta|head|body|div|style|\?xml|!--)/.test(head)) return parseHtmlTables(text);
    if (!text.includes('\0') && /[\t,]/.test(head)) return parseDelimited(text);
    throw new OfficePreviewError('Not a spreadsheet');
}

// --------------------------------------------------------------- shared grid

/** Collects cells in any order under the row, column and length caps. */
class SheetGrid {
    private readonly rows: string[][] = [];
    truncated = false;

    set(row: number, column: number, text: string) {
        if (row >= OFFICE_LIMITS.maxRows || column >= OFFICE_LIMITS.maxColumns) { this.truncated = true; return; }
        while (this.rows.length <= row) this.rows.push([]);
        const target = this.rows[row];
        while (target.length < column) target.push('');
        target[column] = clip(text, OFFICE_LIMITS.maxCellLength);
    }

    finish(name: string): XlsxSheet {
        for (const row of this.rows) while (row.length && row[row.length - 1] === '') row.pop();
        while (this.rows.length && !this.rows[this.rows.length - 1].length) this.rows.pop();
        return { name: clip(name, 120), rows: this.rows, truncated: this.truncated };
    }
}

// ------------------------------------------------------ HTML, XML and text

function decodeMarkup(bytes: Uint8Array): string {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
    const declared = /(?:charset|encoding)\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1];
    for (const [label, fatal] of [['utf-8', true], [declared, false], ['gb18030', false]] as const) {
        if (!label) continue;
        try {
            return new TextDecoder(label, { fatal }).decode(bytes);
        } catch { /* Wrong or unknown encoding: try the next one. */ }
    }
    return new TextDecoder().decode(bytes);
}

const localName = (name: string) => name.slice(name.indexOf(':') + 1).toLowerCase();
const HTML_ENTITIES: Record<string, string> = { nbsp: ' ', copy: '©', reg: '®', yen: '¥', euro: '€', pound: '£', mdash: '—', ndash: '–', hellip: '…', middot: '·', times: '×' };
const htmlText = (text: string) => text.replace(/&([a-z]+);/gi, (match, name: string) => HTML_ENTITIES[name.toLowerCase()] ?? match).replace(/[ \t\r\n\u00a0]+/g, ' ');

function parseHtmlTables(html: string): XlsxPreview {
    const sheets: XlsxSheet[] = [];
    let truncated = false;
    let grid: SheetGrid | null = null;
    let depth = 0;
    let row = -1;
    let column = 0;
    let span = 1;
    let cell: string | null = null;
    let hidden: string | null = null;
    const endCell = () => {
        if (cell === null || !grid) return;
        grid.set(Math.max(row, 0), column, cell.trim());
        column += span;
        cell = null;
    };
    for (const token of tokenize(html)) {
        if (token.type === 'text') {
            if (hidden === null && cell !== null && cell.length <= OFFICE_LIMITS.maxCellLength) cell += htmlText(token.text);
            continue;
        }
        const name = token.name.toLowerCase();
        if (hidden !== null) {
            if (token.type === 'close' && name === hidden) hidden = null;
            continue;
        }
        if (token.type === 'open') {
            if ((name === 'script' || name === 'style' || name === 'title') && !token.selfClosing) hidden = name;
            else if (name === 'table') {
                depth += 1;
                if (depth > 1) continue;
                if (sheets.length >= OFFICE_LIMITS.maxSheets) { truncated = true; break; }
                grid = new SheetGrid();
                row = -1;
                column = 0;
            } else if (depth !== 1) {
                // A nested table reads as part of the cell that holds it.
                if (cell !== null && (name === 'td' || name === 'th' || name === 'br' || name === 'tr')) cell += ' ';
            } else if (name === 'tr') {
                endCell();
                row += 1;
                column = 0;
                if (row >= OFFICE_LIMITS.maxRows) { grid!.truncated = true; break; }
            } else if (name === 'td' || name === 'th') {
                endCell();
                if (row < 0) row = 0;
                span = Math.min(Math.max(parseInt(token.attrs.colspan ?? '1', 10) || 1, 1), OFFICE_LIMITS.maxColumns);
                cell = token.selfClosing ? null : '';
                if (token.selfClosing) column += span;
            } else if (name === 'br' || name === 'p' || name === 'div') {
                if (cell) cell += '\n';
            }
        } else if (name === 'table' && depth > 0) {
            depth -= 1;
            if (depth) continue;
            endCell();
            const sheet = grid!.finish(`Sheet${sheets.length + 1}`);
            if (sheet.rows.length) sheets.push(sheet);
            grid = null;
        } else if (depth === 1 && (name === 'td' || name === 'th' || name === 'tr')) endCell();
    }
    if (grid) {
        endCell();
        const sheet = grid.finish(`Sheet${sheets.length + 1}`);
        if (sheet.rows.length) sheets.push(sheet);
    }
    if (!sheets.length) throw new OfficePreviewError('No table found');
    return { kind: 'xlsx', sheets, truncated };
}

function parseSpreadsheetMl(xml: string): XlsxPreview {
    const sheets: XlsxSheet[] = [];
    let truncated = false;
    let grid: SheetGrid | null = null;
    let name = '';
    let row = -1;
    let column = -1;
    let across = 0;
    let type = '';
    let data: string | null = null;
    const attribute = (attrs: Record<string, string>, key: string) => attrs[`ss:${key}`] ?? attrs[key];
    for (const token of tokenize(xml)) {
        if (token.type === 'text') {
            if (data !== null && data.length <= OFFICE_LIMITS.maxCellLength) data += token.text;
            continue;
        }
        const tag = localName(token.name);
        if (token.type === 'open') {
            if (tag === 'worksheet') {
                if (sheets.length >= OFFICE_LIMITS.maxSheets) { truncated = true; break; }
                grid = new SheetGrid();
                name = attribute(token.attrs, 'Name') ?? `Sheet${sheets.length + 1}`;
                row = -1;
            } else if (tag === 'row' && grid) {
                const index = parseInt(attribute(token.attrs, 'Index') ?? '', 10);
                row = index > 0 ? index - 1 : row + 1;
                column = -1;
                across = 0;
            } else if (tag === 'cell' && grid) {
                const index = parseInt(attribute(token.attrs, 'Index') ?? '', 10);
                column = index > 0 ? index - 1 : column + 1 + across;
                across = Math.max(parseInt(attribute(token.attrs, 'MergeAcross') ?? '0', 10) || 0, 0);
            } else if (tag === 'data' && !token.selfClosing) {
                type = attribute(token.attrs, 'Type') ?? '';
                data = '';
            }
        } else if (tag === 'data' && data !== null) {
            const text = type === 'DateTime' ? data.replace(/T00:00:00(\.0+)?$/, '').replace('T', ' ').replace(/\.0+$/, '')
                : type === 'Boolean' ? (data.trim() === '1' ? 'TRUE' : 'FALSE') : data;
            if (grid && text) grid.set(Math.max(row, 0), Math.max(column, 0), text);
            data = null;
        } else if (tag === 'worksheet' && grid) {
            sheets.push(grid.finish(name));
            grid = null;
        }
    }
    return { kind: 'xlsx', sheets, truncated };
}

function parseDelimited(text: string): XlsxPreview {
    const grid = new SheetGrid();
    const source = text.replace(/^\uFEFF/, '');
    const separator = source.slice(0, 4096).includes('\t') ? '\t' : ',';
    let start = 0;
    for (let row = 0; start < source.length; row += 1) {
        if (row >= OFFICE_LIMITS.maxRows) { grid.truncated = true; break; }
        let end = source.indexOf('\n', start);
        if (end < 0) end = source.length;
        source.slice(start, end).replace(/\r$/, '').split(separator, OFFICE_LIMITS.maxColumns + 1)
            .forEach((value, column) => grid.set(row, column, value.replace(/^"(.*)"$/, '$1').replace(/""/g, '"')));
        start = end + 1;
    }
    return { kind: 'xlsx', sheets: [grid.finish('Sheet1')], truncated: false };
}

// ------------------------------------------------- OLE2 compound file (CFB)

const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const FREE_SECTOR = 0xfffffffa; // This value and above are markers, not sector numbers.
const MAX_DIRECTORY_ENTRIES = 20_000;

/** Extracts the workbook stream. Every chain is bounded by the table it walks, so a loop is an error, not a hang. */
export function readWorkbookStream(bytes: Uint8Array): Uint8Array {
    const corrupt = () => new OfficePreviewError('Corrupt compound file');
    if (bytes.byteLength < 512) throw corrupt();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sectorShift = view.getUint16(30, true);
    const miniShift = view.getUint16(32, true);
    if ((sectorShift !== 9 && sectorShift !== 12) || miniShift !== 6) throw corrupt();
    const sectorSize = 1 << sectorShift;
    const perSector = sectorSize / 4;
    const sectorCount = Math.ceil(bytes.byteLength / sectorSize);
    const offsetOf = (sector: number) => {
        const offset = (sector + 1) * sectorSize;
        if (sector >= FREE_SECTOR || offset >= bytes.byteLength) throw corrupt();
        return offset;
    };
    const u32 = (offset: number) => {
        if (offset + 4 > bytes.byteLength) throw corrupt();
        return view.getUint32(offset, true);
    };

    // The FAT's own sectors are listed in the header, then in a DIFAT chain.
    const fatSectors: number[] = [];
    for (let i = 0; i < 109; i += 1) {
        const sector = u32(76 + i * 4);
        if (sector < FREE_SECTOR) fatSectors.push(sector);
    }
    let difat = u32(68);
    for (let hops = 0; difat < FREE_SECTOR; hops += 1) {
        if (hops > sectorCount) throw corrupt();
        const base = offsetOf(difat);
        for (let i = 0; i < perSector - 1; i += 1) {
            const sector = u32(base + i * 4);
            if (sector < FREE_SECTOR) fatSectors.push(sector);
        }
        if (fatSectors.length > sectorCount) throw corrupt();
        difat = u32(base + (perSector - 1) * 4);
    }
    const fat = new Uint32Array(fatSectors.length * perSector).fill(0xffffffff);
    fatSectors.forEach((sector, index) => {
        const base = offsetOf(sector);
        for (let i = 0; i < perSector && base + i * 4 + 4 <= bytes.byteLength; i += 1) fat[index * perSector + i] = view.getUint32(base + i * 4, true);
    });

    const chain = (start: number, table: Uint32Array, maxSector = table.length): number[] => {
        const limit = Math.min(table.length, maxSector);
        const out: number[] = [];
        const seen = new Uint8Array(limit);
        for (let sector = start; sector < FREE_SECTOR; sector = table[sector]) {
            if (sector >= limit || seen[sector]) throw corrupt();
            seen[sector] = 1;
            out.push(sector);
        }
        return out;
    };
    const readChain = (start: number, size: number): Uint8Array => {
        if (size > OFFICE_LIMITS.maxArchiveBytes) throw new OfficePreviewError('Stream too large');
        const sectors = chain(start, fat, sectorCount);
        const targetSize = Math.min(size, sectors.length * sectorSize);
        const out = new Uint8Array(targetSize);
        let written = 0;
        for (const sector of sectors) {
            if (written >= targetSize) break;
            const offset = offsetOf(sector);
            const part = bytes.subarray(offset, Math.min(offset + sectorSize, offset + targetSize - written, bytes.byteLength));
            out.set(part, written);
            written += part.byteLength;
        }
        return written === out.byteLength ? out : out.slice(0, written);
    };

    const directoryChain = chain(u32(48), fat, sectorCount);
    const perDirectorySector = sectorSize / 128;
    const entryCount = Math.min(directoryChain.length * perDirectorySector, MAX_DIRECTORY_ENTRIES);
    const entryAt = (index: number) => {
        const base = offsetOf(directoryChain[Math.floor(index / perDirectorySector)]) + (index % perDirectorySector) * 128;
        if (base + 128 > bytes.byteLength) throw corrupt();
        const nameBytes = Math.min(Math.max(view.getUint16(base + 64, true) - 2, 0), 62);
        return {
            name: new TextDecoder('utf-16le').decode(bytes.subarray(base, base + nameBytes)).toLowerCase(),
            type: bytes[base + 66], left: u32(base + 68), right: u32(base + 72), child: u32(base + 76),
            start: u32(base + 116), size: u32(base + 120),
        };
    };
    if (!entryCount) throw corrupt();
    const root = entryAt(0);
    // Only the root's own children: embedded objects carry workbooks of their own.
    let workbook: ReturnType<typeof entryAt> | null = null;
    const seen = new Uint8Array(entryCount);
    const stack = [root.child];
    while (stack.length) {
        const index = stack.pop()!;
        if (index >= entryCount || seen[index]) continue;
        seen[index] = 1;
        const entry = entryAt(index);
        if (entry.type === 2 && (entry.name === 'workbook' || (entry.name === 'book' && !workbook))) workbook = entry;
        stack.push(entry.left, entry.right);
    }
    if (!workbook) throw new OfficePreviewError('Missing workbook');
    if (workbook.size > OFFICE_LIMITS.maxArchiveBytes) throw new OfficePreviewError('Stream too large');
    if (workbook.size >= u32(56)) return readChain(workbook.start, workbook.size);

    // Small streams live in 64-byte slices of the root entry's stream.
    const miniStream = readChain(root.start, root.size);
    const miniFatBytes = chain(u32(60), fat, sectorCount);
    const miniFat = new Uint32Array(miniFatBytes.length * perSector).fill(0xffffffff);
    miniFatBytes.forEach((sector, index) => {
        const base = offsetOf(sector);
        for (let i = 0; i < perSector && base + i * 4 + 4 <= bytes.byteLength; i += 1) miniFat[index * perSector + i] = view.getUint32(base + i * 4, true);
    });
    const maxMiniSectors = Math.ceil(miniStream.byteLength / 64);
    const miniSectors = chain(workbook.start, miniFat, maxMiniSectors);
    const targetSize = Math.min(workbook.size, miniSectors.length * 64, miniStream.byteLength);
    const out = new Uint8Array(targetSize);
    let written = 0;
    for (const sector of miniSectors) {
        if (written >= targetSize) break;
        const part = miniStream.subarray(sector * 64, Math.min(sector * 64 + 64, sector * 64 + targetSize - written));
        out.set(part, written);
        written += part.byteLength;
    }
    return written === out.byteLength ? out : out.slice(0, written);
}

// ---------------------------------------------------------------- BIFF 5 / 8

const ERRORS: Record<number, string> = { 0x00: '#NULL!', 0x07: '#DIV/0!', 0x0f: '#VALUE!', 0x17: '#REF!', 0x1d: '#NAME?', 0x24: '#NUM!', 0x2a: '#N/A' };
const CODE_PAGES: Record<number, string> = { 874: 'windows-874', 932: 'shift_jis', 936: 'gb18030', 949: 'euc-kr', 950: 'big5', 1200: 'utf-16le', 10000: 'macintosh', 65001: 'utf-8' };

function decoderFor(codePage: number): TextDecoder {
    const label = CODE_PAGES[codePage] ?? (codePage >= 1250 && codePage <= 1258 ? `windows-${codePage}` : 'windows-1252');
    try { return new TextDecoder(label); } catch { return new TextDecoder('windows-1252'); }
}

interface BiffRecord { type: number; start: number; end: number }

class BiffReader {
    readonly view: DataView;
    constructor(readonly bytes: Uint8Array) {
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    *records(offset: number): Generator<BiffRecord> {
        let pos = offset;
        while (pos + 4 <= this.bytes.byteLength) {
            const type = this.view.getUint16(pos, true);
            const start = pos + 4;
            const end = start + this.view.getUint16(pos + 2, true);
            if (end > this.bytes.byteLength) return;
            yield { type, start, end };
            pos = end;
        }
    }

    u16(record: BiffRecord, offset: number) {
        return record.start + offset + 2 <= record.end ? this.view.getUint16(record.start + offset, true) : 0;
    }

    /** BIFF8 string at `offset`: length, flags, then one or two bytes per character. */
    unicode(record: BiffRecord, offset: number, lengthBytes: 1 | 2): string {
        const base = record.start + offset;
        if (base + lengthBytes + 1 > record.end) return '';
        const count = lengthBytes === 1 ? this.bytes[base] : this.view.getUint16(base, true);
        const flags = this.bytes[base + lengthBytes];
        const start = base + lengthBytes + 1 + (flags & 8 ? 2 : 0) + (flags & 4 ? 4 : 0);
        return this.characters(start, record.end, count, (flags & 1) === 1);
    }

    characters(start: number, end: number, count: number, wide: boolean): string {
        const part = this.bytes.subarray(start, Math.min(end, start + (wide ? count * 2 : count)));
        // One-byte text holds the low half of UTF-16 units, which is Latin-1 and not Windows-1252.
        return wide ? new TextDecoder('utf-16le').decode(part) : latin1(part);
    }
}

function latin1(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return out;
}

/**
 * Shared strings, which run on across CONTINUE records. A break inside the
 * characters of a string restarts with a fresh flags byte, so the width can
 * change midway; breaks anywhere else do not.
 */
function readSharedStrings(reader: BiffReader, segments: BiffRecord[]): string[] {
    const out: string[] = [];
    const { bytes, view } = reader;
    let index = 0;
    let pos = segments[0].start + 8;
    const advance = () => {
        while (index < segments.length && pos >= segments[index].end) {
            index += 1;
            if (index >= segments.length) return false;
            pos = segments[index].start;
        }
        return index < segments.length;
    };
    const u16 = () => {
        if (!advance() || pos + 2 > segments[index].end) return null;
        pos += 2;
        return view.getUint16(pos - 2, true);
    };
    const skip = (count: number) => {
        let left = count;
        while (left > 0 && advance()) {
            const step = Math.min(left, segments[index].end - pos);
            pos += step;
            left -= step;
        }
    };
    const total = view.getUint32(segments[0].start + 4, true);
    while (out.length < total && out.length < OFFICE_LIMITS.maxSharedStrings) {
        const count = u16();
        if (count === null || !advance()) break;
        const flags = bytes[pos];
        pos += 1;
        const runs = flags & 8 ? u16() ?? 0 : 0;
        let extra = 0;
        if (flags & 4) {
            const low = u16() ?? 0;
            extra = low + (u16() ?? 0) * 0x10000;
        }
        let wide = (flags & 1) === 1;
        let left = count;
        let text = '';
        while (left > 0) {
            if (pos >= segments[index].end) {
                if (!advance()) break;
                wide = (bytes[pos] & 1) === 1;
                pos += 1;
            }
            const size = wide ? 2 : 1;
            const take = Math.min(left, Math.floor((segments[index].end - pos) / size));
            if (take <= 0) break;
            if (text.length <= OFFICE_LIMITS.maxCellLength) text += reader.characters(pos, segments[index].end, take, wide);
            pos += take * size;
            left -= take;
        }
        out.push(clip(text, OFFICE_LIMITS.maxCellLength));
        skip(runs * 4 + extra);
    }
    return out;
}

const scratch = new DataView(new ArrayBuffer(8));

/** RK: a 30-bit integer or the top of a double, optionally divided by 100. */
export function decodeRk(rk: number): number {
    let value: number;
    if (rk & 2) value = rk >> 2;
    else {
        scratch.setUint32(0, rk & 0xfffffffc);
        scratch.setUint32(4, 0);
        value = scratch.getFloat64(0);
    }
    return rk & 1 ? value / 100 : value;
}

function parseBiff(stream: Uint8Array): XlsxPreview {
    const reader = new BiffReader(stream);
    const { view, bytes } = reader;
    const codes = new Map<number, string>();
    const cellFormats: number[] = [];
    const declared: { name: string; offset: number }[] = [];
    let shared: string[] = [];
    let sharedSegments: BiffRecord[] | null = null;
    let date1904 = false;
    let biff8 = true;
    let decoder = decoderFor(1252);
    const shortText = (record: BiffRecord, offset: number) => {
        const start = record.start + offset + 1;
        return biff8 ? reader.unicode(record, offset, 1) : decoder.decode(bytes.subarray(start, Math.min(record.end, start + bytes[start - 1])));
    };
    const longText = (record: BiffRecord, offset: number) => {
        const start = record.start + offset + 2;
        return biff8 ? reader.unicode(record, offset, 2) : decoder.decode(bytes.subarray(start, Math.min(record.end, start + reader.u16(record, offset))));
    };

    let first = true;
    for (const record of reader.records(0)) {
        const { type, start } = record;
        if (first) {
            if (type !== 0x0809) throw new OfficePreviewError('Unsupported workbook version');
            const version = reader.u16(record, 0);
            if (version !== 0x0600 && version !== 0x0500) throw new OfficePreviewError('Unsupported workbook version');
            biff8 = version === 0x0600;
            first = false;
            continue;
        }
        if (type === 0x003c) { sharedSegments?.push(record); continue; }
        if (sharedSegments) { shared = readSharedStrings(reader, sharedSegments); sharedSegments = null; }
        if (type === 0x000a) break;
        if (type === 0x002f) throw new OfficePreviewError('Password protected');
        if (type === 0x0042) decoder = decoderFor(reader.u16(record, 0));
        else if (type === 0x0022) date1904 = reader.u16(record, 0) === 1;
        else if (type === 0x041e) codes.set(reader.u16(record, 0), biff8 ? longText(record, 2) : shortText(record, 2));
        else if (type === 0x00e0) cellFormats.push(reader.u16(record, 2));
        else if (type === 0x00fc && record.end - start >= 8) sharedSegments = [record];
        else if (type === 0x0085 && record.end - start > 6 && bytes[start + 5] === 0) {
            declared.push({ offset: view.getUint32(start, true), name: shortText(record, 6) || `Sheet${declared.length + 1}` });
        }
    }
    if (sharedSegments) shared = readSharedStrings(reader, sharedSegments);

    const formats = { codes, date1904 };
    const sheets = declared.slice(0, OFFICE_LIMITS.maxSheets).map(({ name, offset }) => {
        const grid = new SheetGrid();
        const number = (value: number, xf: number) => formatExcelNumber(String(value), cellFormats[xf] ?? 0, formats);
        let depth = 0;
        let formulaCell: { row: number; column: number } | null = null;
        for (const record of reader.records(offset)) {
            const { type, start } = record;
            const size = record.end - start;
            if (type === 0x0809) { depth += 1; continue; }
            if (type === 0x000a) { depth -= 1; if (depth <= 0) break; continue; }
            if (depth !== 1) { if (!depth) break; continue; } // An embedded chart has records of its own.
            if (type === 0x0207) {
                if (formulaCell) grid.set(formulaCell.row, formulaCell.column, longText(record, 0));
                formulaCell = null;
                continue;
            }
            if (size < 6) continue;
            const row = reader.u16(record, 0);
            const column = reader.u16(record, 2);
            const xf = reader.u16(record, 4);
            if (type === 0x0203 && size >= 14) grid.set(row, column, number(view.getFloat64(start + 6, true), xf));
            else if (type === 0x027e && size >= 10) grid.set(row, column, number(decodeRk(view.getInt32(start + 6, true)), xf));
            else if (type === 0x00bd) {
                for (let i = 0; 4 + i * 6 + 6 <= size - 2; i += 1) {
                    grid.set(row, column + i, number(decodeRk(view.getInt32(start + 6 + i * 6, true)), reader.u16(record, 4 + i * 6)));
                }
            } else if (type === 0x00fd && size >= 10) grid.set(row, column, shared[view.getUint32(start + 6, true)] ?? '');
            else if (type === 0x0204 || type === 0x00d6) grid.set(row, column, longText(record, 6));
            else if (type === 0x0205 && size >= 8) grid.set(row, column, bytes[start + 7] ? ERRORS[bytes[start + 6]] ?? '#ERR' : bytes[start + 6] ? 'TRUE' : 'FALSE');
            else if (type === 0x0006 && size >= 14) {
                formulaCell = null;
                if (view.getUint16(start + 12, true) !== 0xffff) grid.set(row, column, number(view.getFloat64(start + 6, true), xf));
                else if (bytes[start + 6] === 0) formulaCell = { row, column };
                else if (bytes[start + 6] === 1) grid.set(row, column, bytes[start + 8] ? 'TRUE' : 'FALSE');
                else if (bytes[start + 6] === 2) grid.set(row, column, ERRORS[bytes[start + 8]] ?? '#ERR');
            }
        }
        return grid.finish(name);
    });
    if (!sheets.length) throw new OfficePreviewError('Missing workbook');
    return { kind: 'xlsx', sheets, truncated: declared.length > OFFICE_LIMITS.maxSheets };
}
