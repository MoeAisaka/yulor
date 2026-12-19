import {
    OFFICE_LIMITS, OfficePreviewError, ZipArchive, clip, tokenize,
    type DocxBlock, type DocxPreview, type XlsxPreview, type XlsxSheet, type XmlToken,
} from './officePreview';
import { OfficeMediaReader } from './officeMedia';
import { RunBuilder, safeHttpUrl, type RunStyle } from './officeRuns';
import { MAX_SLIDES, resolveSlideImages, type PendingSlide, type PptxPreview, type SlideParagraph } from './pptxPreview';

/** Read-only OpenDocument (.odt / .ods / .odp) and RTF previews. Output is plain data in the shapes the OOXML viewers use. */

// ------------------------------------------------------------- OpenDocument

async function readContent(bytes: Uint8Array): Promise<{ zip: ZipArchive; xml: string; truncated: boolean }> {
    const zip = new ZipArchive(bytes);
    const content = await zip.readTextPrefix('content.xml');
    if (!content) throw new OfficePreviewError('Missing content');
    // An encrypted document keeps the part name but not readable XML.
    if (!content.text.includes('<office:document-content')) throw new OfficePreviewError('Unreadable content');
    return { zip, xml: content.text, truncated: content.truncated };
}

/** Subtrees whose text is not part of the page. */
const HIDDEN = new Set(['office:annotation', 'text:tracked-changes', 'svg:title', 'svg:desc', 'office:forms', 'text:sequence-decls', 'table:covered-table-cell', 'text:bookmark-ref']);

/**
 * Text handling shared by the three formats: styled runs, whitespace elements
 * and skipped subtrees. `feed` returns true when it has consumed the token.
 */
class OdfText {
    private readonly styles = new Map<string, RunStyle>();
    private currentStyle: string | null = null;
    private readonly spans: RunStyle[] = [];
    private hidden: string | null = null;
    private hiddenDepth = 0;
    private href: string | undefined;
    builder: RunBuilder | null = null;

    start() {
        this.builder = new RunBuilder(OFFICE_LIMITS.maxParagraphLength);
        this.spans.length = 0;
    }

    finish() {
        const result = this.builder?.finish() ?? { text: '' };
        this.builder = null;
        return result;
    }

    private add(text: string) {
        this.builder?.add(text, { ...Object.assign({}, ...this.spans), href: this.href });
    }

    feed(token: XmlToken): boolean {
        if (this.hidden) {
            if (token.type !== 'text' && token.name === this.hidden) {
                if (token.type === 'close') this.hiddenDepth -= 1;
                else if (!token.selfClosing) this.hiddenDepth += 1;
                if (!this.hiddenDepth) this.hidden = null;
            }
            return true;
        }
        if (token.type === 'text') {
            // XML line breaks and indentation are one space; real breaks have their own elements.
            if (this.builder) this.add(token.text.replace(/[ \t\r\n]+/g, ' '));
            return true;
        }
        if (token.type === 'open') {
            if (HIDDEN.has(token.name)) {
                if (!token.selfClosing) { this.hidden = token.name; this.hiddenDepth = 1; }
                return true;
            }
            switch (token.name) {
                case 'style:style':
                    this.currentStyle = token.attrs['style:family'] === 'text' && !token.selfClosing ? token.attrs['style:name'] ?? null : null;
                    return true;
                case 'style:text-properties':
                    if (this.currentStyle) {
                        const { attrs } = token;
                        const on = (value: string | undefined) => Boolean(value && value !== 'none');
                        this.styles.set(this.currentStyle, {
                            bold: /^(bold|[6-9]00)$/.test(attrs['fo:font-weight'] ?? ''),
                            italic: /^(italic|oblique)$/.test(attrs['fo:font-style'] ?? ''),
                            underline: on(attrs['style:text-underline-style']),
                            strike: on(attrs['style:text-line-through-style']),
                        });
                    }
                    return true;
                case 'text:span':
                    if (!token.selfClosing) this.spans.push(this.styles.get(token.attrs['text:style-name'] ?? '') ?? {});
                    return true;
                case 'text:a': this.href = safeHttpUrl(token.attrs['xlink:href']); return true;
                case 'text:s': this.add(' '.repeat(Math.min(Math.max(parseInt(token.attrs['text:c'] ?? '1', 10) || 1, 1), 200))); return true;
                case 'text:tab': this.add('\t'); return true;
                case 'text:line-break': this.add('\n'); return true;
            }
            return false;
        }
        if (token.name === 'text:span') { this.spans.pop(); return true; }
        if (token.name === 'text:a') { this.href = undefined; return true; }
        return false;
    }
}

/** A repeat count from the file, held to what the caps can use. */
function repeat(value: string | undefined, max: number): number {
    return Math.min(Math.max(parseInt(value ?? '1', 10) || 1, 1), max);
}

const imagePath = (attrs: Record<string, string>) => {
    const href = (attrs['xlink:href'] ?? '').replace(/^\.\//, '');
    return /^(Pictures|media)\/[^/]+$/i.test(href) ? href : null;
};

/** Plain-text table collector for `.odt` and `.odp`. */
class OdfTable {
    private depth = 0;
    private rows: string[][] = [];
    private row: string[] | null = null;
    private cell: string[] | null = null;
    private columns = 1;
    truncated = false;

    get active() { return this.depth > 0; }

    open(name: string, attrs: Record<string, string>, selfClosing: boolean) {
        if (name === 'table:table') {
            if (selfClosing) return;
            this.depth += 1;
            if (this.depth === 1) this.rows = [];
        } else if (this.depth !== 1) return;
        else if (name === 'table:table-row') this.row = [];
        else if (name === 'table:table-cell') {
            this.columns = repeat(attrs['table:number-columns-repeated'], OFFICE_LIMITS.maxColumns);
            this.cell = [];
            if (selfClosing) this.endCell();
        }
    }

    paragraph(text: string) { this.cell?.push(text); }

    private endCell() {
        if (!this.row || !this.cell) return;
        const text = clip(this.cell.join('\n').trim(), OFFICE_LIMITS.maxCellLength);
        for (let i = 0; i < this.columns; i += 1) {
            if (this.row.length >= OFFICE_LIMITS.maxColumns) { this.truncated = true; break; }
            this.row.push(text);
        }
        this.cell = null;
    }

    /** Returns the finished rows when the outermost table closes. */
    close(name: string): string[][] | null {
        if (name === 'table:table' && this.depth) {
            this.depth -= 1;
            return this.depth === 0 && this.rows.length ? this.rows : null;
        }
        if (this.depth !== 1) return null;
        if (name === 'table:table-cell') this.endCell();
        else if (name === 'table:table-row' && this.row) {
            if (this.rows.length < OFFICE_LIMITS.maxRows) this.rows.push(this.row);
            else this.truncated = true;
            this.row = null;
        }
        return null;
    }
}

export async function parseOdt(bytes: Uint8Array): Promise<DocxPreview> {
    const { zip, xml, truncated: cut } = await readContent(bytes);
    type Pending = Exclude<DocxBlock, { type: 'image' }> | { type: 'pendingImage'; path: string };
    const pending: Pending[] = [];
    const text = new OdfText();
    const table = new OdfTable();
    let images: string[] = [];
    let heading: number | null = null;
    let listDepth = 0;
    let truncated = cut;
    let inBody = false;
    const push = (block: Pending) => {
        if (pending.length >= OFFICE_LIMITS.maxBlocks) truncated = true;
        else pending.push(block);
    };
    const flushImages = () => {
        for (const path of images) push({ type: 'pendingImage', path });
        images = [];
    };
    for (const token of tokenize(xml)) {
        if (pending.length >= OFFICE_LIMITS.maxBlocks) { truncated = true; break; }
        if (text.feed(token) || token.type === 'text') continue;
        if (token.type === 'open') {
            if (token.name === 'office:text') inBody = true;
            else if (!inBody) continue;
            else if (token.name === 'text:p' || token.name === 'text:h') {
                if (token.selfClosing) continue;
                // A frame inside a paragraph holds paragraphs of its own: keep what was read so far.
                if (text.builder?.text.trim() && !table.active) push({ type: 'paragraph', ...text.finish() });
                text.start();
                heading = token.name === 'text:h' ? repeat(token.attrs['text:outline-level'], 6) : null;
            } else if (token.name === 'text:list') { if (!token.selfClosing) listDepth += 1; }
            else if (token.name === 'draw:image') {
                const path = imagePath(token.attrs);
                if (path) images.push(path);
            } else if (token.name.startsWith('table:')) table.open(token.name, token.attrs, token.selfClosing);
        } else if (token.name === 'text:p' || token.name === 'text:h') {
            const content = text.finish();
            if (table.active) table.paragraph(content.text);
            else {
                if (content.text.trim()) {
                    if (heading) push({ type: 'heading', level: heading, ...content });
                    else if (listDepth) push({ type: 'listItem', level: Math.min(listDepth - 1, 8), ...content });
                    else push({ type: 'paragraph', ...content });
                }
                flushImages();
            }
            heading = null;
        } else if (token.name === 'text:list') listDepth = Math.max(0, listDepth - 1);
        else if (token.name.startsWith('table:')) {
            const rows = table.close(token.name);
            if (rows) push({ type: 'table', rows });
            if (!table.active) flushImages();
        }
    }
    const media = new OfficeMediaReader(zip);
    const blocks: DocxBlock[] = [];
    for (const block of pending) {
        if (block.type !== 'pendingImage') { blocks.push(block); continue; }
        const image = await media.read(block.path);
        if (image) blocks.push({ type: 'image', image });
    }
    return { kind: 'docx', blocks, truncated: truncated || table.truncated || media.truncated };
}

export async function parseOds(bytes: Uint8Array): Promise<XlsxPreview> {
    const { xml, truncated: cut } = await readContent(bytes);
    const sheets: XlsxSheet[] = [];
    const text = new OdfText();
    let truncated = cut;
    let sheet: XlsxSheet | null = null;
    let row: string[] = [];
    let rowRepeat = 1;
    let blankRows = 0;
    let column = 0;
    let cell: { lines: string[]; value: string; repeat: number } | null = null;
    const endCell = () => {
        if (!cell) return;
        const value = clip(cell.lines.length ? cell.lines.join('\n') : cell.value, OFFICE_LIMITS.maxCellLength);
        if (value) {
            for (let i = 0; i < cell.repeat; i += 1) {
                if (column + i >= OFFICE_LIMITS.maxColumns) { if (sheet) sheet.truncated = true; break; }
                while (row.length < column + i) row.push('');
                row.push(value);
            }
        }
        column += cell.repeat;
        cell = null;
    };
    for (const token of tokenize(xml)) {
        if (text.feed(token) || token.type === 'text') {
            // Merged-away cells still take up their columns.
            if (token.type === 'open' && token.name === 'table:covered-table-cell') column += repeat(token.attrs['table:number-columns-repeated'], OFFICE_LIMITS.maxColumns);
            continue;
        }
        if (token.type === 'open') {
            if (token.name === 'table:table' && !sheet) {
                if (sheets.length >= OFFICE_LIMITS.maxSheets) { truncated = true; break; }
                sheet = { name: clip(token.attrs['table:name'] || `Sheet${sheets.length + 1}`, 120), rows: [], truncated: false };
                blankRows = 0;
            } else if (token.name === 'table:table-row') {
                row = [];
                column = 0;
                rowRepeat = repeat(token.attrs['table:number-rows-repeated'], 1_048_576);
            } else if (token.name === 'table:table-cell') {
                const { attrs } = token;
                const value = attrs['office:boolean-value']?.toUpperCase() ?? attrs['office:date-value'] ?? attrs['office:string-value'] ?? attrs['office:value'] ?? '';
                cell = { lines: [], value, repeat: repeat(attrs['table:number-columns-repeated'], 16_384) };
                if (token.selfClosing) endCell();
            } else if (token.name === 'text:p' && cell) {
                if (token.selfClosing) cell.lines.push('');
                else text.start();
            }
        } else if (token.name === 'text:p' && cell) cell.lines.push(text.finish().text);
        else if (token.name === 'table:table-cell') endCell();
        else if (token.name === 'table:table-row' && sheet) {
            // Blank rows count only once something follows them: sheets end in a million-row blank repeat.
            if (!row.length) { blankRows += rowRepeat; continue; }
            while (blankRows > 0 && sheet.rows.length < OFFICE_LIMITS.maxRows) { sheet.rows.push([]); blankRows -= 1; }
            blankRows = 0;
            for (let i = 0; i < rowRepeat; i += 1) {
                if (sheet.rows.length >= OFFICE_LIMITS.maxRows) { sheet.truncated = true; break; }
                sheet.rows.push([...row]);
            }
            row = [];
        } else if (token.name === 'table:table' && sheet) {
            sheets.push(sheet);
            sheet = null;
        }
    }
    if (sheet) sheets.push({ ...sheet, truncated: true });
    return { kind: 'xlsx', sheets, truncated };
}

const SLIDE_CHROME = new Set(['date-time', 'footer', 'page-number', 'header', 'page']);

export async function parseOdp(bytes: Uint8Array): Promise<PptxPreview> {
    const { zip, xml, truncated: cut } = await readContent(bytes);
    const pending: PendingSlide[] = [];
    const text = new OdfText();
    const table = new OdfTable();
    let truncated = cut;
    let slide: PendingSlide | null = null;
    let shapeClass = '';
    let paragraphs: SlideParagraph[] = [];
    let notes: string[] = [];
    let inNotes = false;
    let listDepth = 0;
    const endShape = () => {
        if (slide && paragraphs.length && !SLIDE_CHROME.has(shapeClass)) {
            const joined = paragraphs.map(item => item.text).join('\n');
            if (inNotes) notes.push(joined);
            else if (shapeClass === 'title' && !slide.title) slide.title = clip(joined.trim(), 500);
            else if (slide.elements.length < OFFICE_LIMITS.maxBlocks) slide.elements.push({ type: 'text', paragraphs });
            else truncated = true;
        }
        paragraphs = [];
        shapeClass = '';
    };
    for (const token of tokenize(xml)) {
        if (text.feed(token) || token.type === 'text') continue;
        if (token.type === 'open') {
            if (token.name === 'draw:page') {
                if (pending.length >= MAX_SLIDES) { truncated = true; break; }
                slide = { title: '', elements: [], notes: '' };
                notes = [];
                if (token.selfClosing) { pending.push(slide); slide = null; }
            } else if (!slide) continue;
            else if (token.name === 'presentation:notes') { endShape(); inNotes = !token.selfClosing; }
            else if (token.name === 'draw:frame' || token.name === 'draw:custom-shape') {
                endShape();
                shapeClass = token.attrs['presentation:class'] ?? '';
            } else if (token.name === 'text:p' || token.name === 'text:h') {
                if (!token.selfClosing) text.start();
            } else if (token.name === 'text:list') { if (!token.selfClosing) listDepth += 1; }
            else if (token.name === 'draw:image') {
                const path = imagePath(token.attrs);
                if (path && !inNotes && !table.active) slide.elements.push({ type: 'pendingImage', path, alt: '' });
            } else if (token.name.startsWith('table:')) table.open(token.name, token.attrs, token.selfClosing);
        } else if (token.name === 'text:p' || token.name === 'text:h') {
            const content = text.finish();
            if (table.active) table.paragraph(content.text);
            else if (slide && content.text.trim()) paragraphs.push({ ...content, level: Math.min(Math.max(listDepth - 1, 0), 8), bullet: listDepth > 0 });
        } else if (token.name === 'text:list') listDepth = Math.max(0, listDepth - 1);
        else if (token.name === 'draw:frame' || token.name === 'draw:custom-shape') endShape();
        else if (token.name === 'presentation:notes') inNotes = false;
        else if (token.name.startsWith('table:')) {
            const rows = table.close(token.name);
            if (rows && slide) slide.elements.push({ type: 'table', rows });
        } else if (token.name === 'draw:page' && slide) {
            endShape();
            slide.notes = clip(notes.join('\n').trim(), OFFICE_LIMITS.maxParagraphLength * 2);
            pending.push(slide);
            slide = null;
        }
    }
    if (slide) { pending.push(slide); truncated = true; }
    const slides = await resolveSlideImages(zip, pending);
    return { kind: 'pptx', slides: slides.slides, truncated: truncated || table.truncated || slides.truncated };
}

// ---------------------------------------------------------------------- RTF

/** Groups that hold data about the document rather than its text. */
const SKIPPED_DESTINATIONS = new Set([
    'fonttbl', 'colortbl', 'stylesheet', 'pict', 'info', 'header', 'headerl', 'headerr', 'headerf', 'footer', 'footerl', 'footerr', 'footerf',
    'object', 'objdata', 'fldinst', 'listtable', 'listoverridetable', 'rsidtbl', 'generator', 'themedata', 'colorschememapping', 'datastore',
    'latentstyles', 'xmlnstbl', 'mmathpr', 'annotation', 'atnid', 'atnauthor', 'bkmkstart', 'bkmkend', 'filetbl', 'revtbl', 'private', 'nonshppict',
]);
const RTF_SYMBOLS: Record<string, string> = {
    emdash: '—', endash: '–', bullet: '•', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', emspace: '\u2003', enspace: '\u2002',
};
const ANSI_CODE_PAGES: Record<number, string> = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 65001: 'utf-8', 874: 'windows-874', 10000: 'macintosh' };
const MAX_GROUP_DEPTH = 500;

interface RtfState { bold: boolean; italic: boolean; underline: boolean; strike: boolean; skip: boolean; list: boolean; unicodeSkip: number }

/** One forward pass over the bytes; groups push and pop character state. */
export function parseRtf(bytes: Uint8Array): DocxPreview {
    let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
    if (latin(bytes, i, i + 5) !== '{\\rtf') throw new OfficePreviewError('Not an RTF document');
    const blocks: DocxBlock[] = [];
    const stack: RtfState[] = [];
    let state: RtfState = { bold: false, italic: false, underline: false, strike: false, skip: false, list: false, unicodeSkip: 1 };
    let builder = new RunBuilder(OFFICE_LIMITS.maxParagraphLength);
    let listItem = false;
    let level = 0;
    let outline: number | null = null;
    let inTable = false;
    let cellLines: string[] = [];
    let row: string[] = [];
    let rows: string[][] = [];
    let truncated = false;
    let decoder = new TextDecoder('windows-1252');
    let doubleByte = false;
    let pendingBytes: number[] = [];
    let pendingSkip = 0;

    const add = (text: string) => builder.add(text, { bold: state.bold, italic: state.italic, underline: state.underline, strike: state.strike });
    const flushBytes = () => {
        if (!pendingBytes.length) return;
        add(decoder.decode(new Uint8Array(pendingBytes)));
        pendingBytes = [];
    };
    /** True while the last byte is the first half of a two-byte character. */
    const awaitsTrail = () => {
        if (!doubleByte) return false;
        let half = false;
        for (const byte of pendingBytes) half = !half && byte >= 0x81;
        return half;
    };
    const addByte = (byte: number) => {
        if (pendingSkip > 0) { pendingSkip -= 1; return; }
        if (state.skip) return;
        if (byte >= 0x80 || awaitsTrail()) pendingBytes.push(byte);
        else { flushBytes(); add(String.fromCharCode(byte)); }
        if (pendingBytes.length >= 4096 && !awaitsTrail()) flushBytes();
    };
    const push = (block: DocxBlock) => {
        if (blocks.length >= OFFICE_LIMITS.maxBlocks) truncated = true;
        else blocks.push(block);
    };
    const flushTable = () => {
        if (rows.length) push({ type: 'table', rows });
        rows = [];
        row = [];
    };
    const endParagraph = () => {
        flushBytes();
        const content = builder.finish();
        builder = new RunBuilder(OFFICE_LIMITS.maxParagraphLength);
        if (inTable) { cellLines.push(content.text); return; }
        flushTable();
        if (content.text.trim()) {
            if (outline !== null && outline < 6) push({ type: 'heading', level: outline + 1, ...content });
            else if (listItem) push({ type: 'listItem', level: Math.min(level, 8), ...content });
            else push({ type: 'paragraph', ...content });
        }
        // `\listtext` precedes each item, so the marker never carries over.
        listItem = false;
    };

    while (i < bytes.length) {
        if (blocks.length >= OFFICE_LIMITS.maxBlocks) { truncated = true; break; }
        const byte = bytes[i];
        if (byte === 0x7b) { // {
            flushBytes();
            if (stack.length >= MAX_GROUP_DEPTH) throw new OfficePreviewError('RTF nesting too deep');
            stack.push({ ...state });
            pendingSkip = 0;
            i += 1;
        } else if (byte === 0x7d) { // }
            flushBytes();
            const previous = stack.pop();
            if (!previous) break;
            state = previous;
            pendingSkip = 0;
            i += 1;
            if (!stack.length) break;
        } else if (byte === 0x0d || byte === 0x0a || byte === 0) {
            i += 1;
        } else if (byte !== 0x5c) {
            addByte(byte);
            i += 1;
        } else {
            const next = bytes[i + 1];
            if (next === 0x27) { // \'hh
                const value = parseInt(latin(bytes, i + 2, i + 4), 16);
                if (Number.isFinite(value)) addByte(value);
                i += 4;
                continue;
            }
            if (!isLetter(next)) {
                i += 2;
                if (pendingSkip > 0) { pendingSkip -= 1; continue; }
                if (next === 0x2a) state.skip = true; // \* marks a destination older readers must ignore
                else if (next === 0x0a || next === 0x0d) { if (!state.skip) endParagraph(); }
                else if (!state.skip) {
                    flushBytes();
                    if (next === 0x5c || next === 0x7b || next === 0x7d) add(String.fromCharCode(next));
                    else if (next === 0x7e) add('\u00a0');
                    else if (next === 0x5f) add('-');
                }
                continue;
            }
            let end = i + 1;
            while (end < bytes.length && isLetter(bytes[end]) && end - i <= 32) end += 1;
            const word = latin(bytes, i + 1, end);
            const digits = end;
            if (bytes[end] === 0x2d) end += 1;
            while (end < bytes.length && bytes[end] >= 0x30 && bytes[end] <= 0x39 && end - digits <= 11) end += 1;
            const parameter = end > digits ? parseInt(latin(bytes, digits, end), 10) : null;
            if (bytes[end] === 0x20) end += 1;
            i = end;
            if (word === 'bin') { i += Math.max(parameter ?? 0, 0); continue; }
            if (pendingSkip > 0) { pendingSkip -= 1; continue; }
            if (word === 'uc') { state.unicodeSkip = Math.min(Math.max(parameter ?? 1, 0), 16); continue; }
            if (word === 'u' && parameter !== null) {
                if (!state.skip) {
                    flushBytes();
                    add(String.fromCharCode(parameter < 0 ? parameter + 65536 : parameter));
                }
                pendingSkip = state.unicodeSkip;
                continue;
            }
            if (word === 'ansicpg' && parameter) {
                const label = ANSI_CODE_PAGES[parameter] ?? `windows-${parameter}`;
                try { decoder = new TextDecoder(label); } catch { decoder = new TextDecoder('windows-1252'); }
                doubleByte = [932, 936, 949, 950].includes(parameter);
                continue;
            }
            if (word === 'listtext' || word === 'pntext') { listItem = true; state.skip = true; continue; }
            if (SKIPPED_DESTINATIONS.has(word)) { state.skip = true; continue; }
            if (state.skip) continue;
            flushBytes();
            const on = parameter !== 0;
            switch (word) {
                case 'par': case 'sect': case 'page': endParagraph(); break;
                case 'line': add('\n'); break;
                case 'tab': add('\t'); break;
                case 'pard': outline = null; inTable = false; level = 0; break;
                case 'plain': state.bold = state.italic = state.underline = state.strike = false; break;
                case 'b': state.bold = on; break;
                case 'i': state.italic = on; break;
                case 'ul': state.underline = on; break;
                case 'ulnone': state.underline = false; break;
                case 'strike': state.strike = on; break;
                case 'ilvl': level = Math.max(parameter ?? 0, 0); break;
                case 'outlinelevel': outline = parameter; break;
                case 'intbl': inTable = true; break;
                case 'cell': {
                    inTable = true;
                    cellLines.push(builder.finish().text);
                    builder = new RunBuilder(OFFICE_LIMITS.maxParagraphLength);
                    if (row.length < OFFICE_LIMITS.maxColumns) row.push(clip(cellLines.join('\n').trim(), OFFICE_LIMITS.maxCellLength));
                    else truncated = true;
                    cellLines = [];
                    break;
                }
                case 'row':
                    if (rows.length < OFFICE_LIMITS.maxRows) rows.push(row);
                    else truncated = true;
                    row = [];
                    break;
                default: if (Object.hasOwn(RTF_SYMBOLS, word)) add(RTF_SYMBOLS[word]);
            }
        }
    }
    inTable = false;
    endParagraph();
    flushTable();
    return { kind: 'docx', blocks, truncated };
}

function isLetter(byte: number | undefined): boolean {
    return byte !== undefined && ((byte >= 0x61 && byte <= 0x7a) || (byte >= 0x41 && byte <= 0x5a));
}

function latin(bytes: Uint8Array, start: number, end: number): string {
    let out = '';
    for (let i = start; i < Math.min(end, bytes.length); i += 1) out += String.fromCharCode(bytes[i]);
    return out;
}
