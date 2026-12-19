import { OFFICE_LIMITS, OfficePreviewError, clip, parseDocx, tokenize, type DocxBlock, type DocxPreview } from './officePreview';
import { parseRtf } from './odfRtfPreview';
import { isOle2Compound, openOle2Container } from './ole2Cfb';

/**
 * Default built-in, zero-dependency, read-only preview of legacy `.doc`.
 *
 * In practice `.doc` files arrive in five shapes:
 *   1. True OLE2 Binary Word 97-2003 (`WordDocument` + `0Table`/`1Table` FIB + Piece Table)
 *   2. Legacy Word 6/95 (`nFib < 0x00C1`, direct `fcMin..fcMac` text span)
 *   3. Renamed `.docx` OOXML ZIP (`PK\x03\x04`)
 *   4. RTF saved with a `.doc` extension (`{\rtf`)
 *   5. Disguised HTML, MHTML, or WordprocessingML XML exported by OA / reporting tools
 *
 * Every path yields plain `DocxPreview` blocks (paragraphs, headings, tables);
 * nothing from the file is ever injected as HTML.
 */

const MAX_DOC_TEXT_CHARS = 2_000_000;
const MAX_PIECES = 100_000;

export async function parseDoc(bytes: Uint8Array): Promise<DocxPreview> {
    if (bytes.byteLength > OFFICE_LIMITS.maxArchiveBytes) throw new OfficePreviewError('File too large');
    if (bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
        return parseDocx(bytes);
    }
    if (isOle2Compound(bytes)) return parseOle2WordDoc(bytes);

    const headAscii = new TextDecoder('latin1').decode(bytes.subarray(0, 4096)).trimStart();
    if (headAscii.startsWith('{\\rtf')) return parseRtf(bytes);

    const decoded = decodeMarkupBytes(bytes);
    const headLower = decoded.slice(0, 4096).trimStart().toLowerCase();
    if (headLower.startsWith('mime-version:') || /^content-type:\s*multipart\/related/i.test(headLower)) {
        const htmlPart = extractMhtmlHtmlPart(decoded);
        if (htmlPart) return parseHtmlOrXmlDoc(htmlPart);
    }
    if (/<(\w+:)?worddocument[\s>]/i.test(headLower)) return parseWordMl(decoded);
    if (/^<(html|!doctype|meta|head|body|div|p|table|style|\?xml|!--)/.test(headLower)) {
        return parseHtmlOrXmlDoc(decoded);
    }
    // Plain text saved with a `.doc` extension.
    if (!bytes.subarray(0, Math.min(bytes.byteLength, 4096)).includes(0)) {
        return textToDocxBlocks(decoded);
    }
    throw new OfficePreviewError('Unsupported .doc format');
}

// --------------------------------------------------- OLE2 Binary MS-DOC (97-2003)

// Windows-1252 C1 control range (0x80..0x9F) used by compressed MS-DOC pieces.
const CP1252_HIGH: Record<number, number> = {
    0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
    0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
    0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019,
    0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
    0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153,
    0x9e: 0x017e, 0x9f: 0x0178,
};

function decodeCp1252(slice: Uint8Array): string {
    const out: string[] = [];
    for (let i = 0; i < slice.byteLength; i += 1) {
        const b = slice[i];
        out.push(String.fromCharCode(CP1252_HIGH[b] ?? b));
    }
    return out.join('');
}

function parseOle2WordDoc(bytes: Uint8Array): DocxPreview {
    const container = openOle2Container(bytes, OFFICE_LIMITS.maxArchiveBytes);
    const wordDoc = container.readStream('worddocument');
    if (!wordDoc || wordDoc.byteLength < 68) throw new OfficePreviewError('Missing WordDocument stream');

    const view = new DataView(wordDoc.buffer, wordDoc.byteOffset, wordDoc.byteLength);
    const wIdent = view.getUint16(0, true);
    if (wIdent !== 0xa5ec && wIdent !== 0xa5dc && wIdent !== 0xa5db) {
        throw new OfficePreviewError('Not a Word binary document');
    }
    const nFib = view.getUint16(2, true);
    const flags = view.getUint16(10, true);
    const fEncrypted = (flags & 0x0100) !== 0;
    if (fEncrypted) throw new OfficePreviewError('Encrypted Word documents are not supported');

    const fWhichTblStm = (flags & 0x0200) !== 0;
    const tableStream = container.readStream(fWhichTblStm ? '1table' : '0table')
        ?? container.readStream(fWhichTblStm ? '0table' : '1table');

    let rawText = '';
    let truncated = false;

    if (nFib >= 0x00c1 && tableStream) {
        const extracted = extractPieceTableText(wordDoc, view, tableStream);
        if (extracted) {
            rawText = extracted.text;
            truncated = extracted.truncated;
        }
    }

    // Fallback for Word 6/95 or documents with stripped/legacy piece tables.
    if (!rawText) {
        const fcMin = wordDoc.byteLength >= 32 ? view.getUint32(24, true) : 0;
        const fcMac = wordDoc.byteLength >= 32 ? view.getUint32(28, true) : 0;
        if (fcMac > fcMin && fcMac <= wordDoc.byteLength) {
            const span = wordDoc.subarray(fcMin, Math.min(fcMac, fcMin + MAX_DOC_TEXT_CHARS));
            truncated = fcMac - fcMin > MAX_DOC_TEXT_CHARS;
            rawText = decodeCp1252(span);
        } else {
            throw new OfficePreviewError('No readable text found in .doc');
        }
    }

    const cleaned = stripWordFieldCodes(rawText);
    const parsed = wordTextToDocxBlocks(cleaned);
    return { kind: 'docx', blocks: parsed.blocks, truncated: truncated || parsed.truncated };
}

/**
 * Walks the MS-DOC FIB -> FibRgFcLcb (index 33: fcClx / lcbClx) -> Clx -> Pcdt -> PlcPcd.
 *
 * Section layout in WordDocument (MS-DOC 2.5.1):
 *   0..31: FibBase (32 bytes)
 *   32..33: csw (u16, count of 16-bit entries in FibRgW)
 *   34 .. 34 + 2*csw: FibRgW
 *   +0..1: cslw (u16, count of 32-bit entries in FibRgLw; index 3 is ccpText)
 *   +2 .. +2 + 4*cslw: FibRgLw
 *   +0..1: cbRgFcLcb (u16, count of 64-bit (fc,lcb) pairs; index 33 is fcClx/lcbClx)
 */
function extractPieceTableText(
    wordDoc: Uint8Array,
    view: DataView,
    tableStream: Uint8Array,
): { text: string; truncated: boolean } | null {
    if (wordDoc.byteLength < 36) return null;
    let pos = 32;
    const csw = view.getUint16(pos, true);
    pos += 2 + csw * 2;
    if (pos + 2 > wordDoc.byteLength) return null;

    const cslw = view.getUint16(pos, true);
    const fibRgLwStart = pos + 2;
    const ccpText = cslw > 3 && fibRgLwStart + 16 <= wordDoc.byteLength
        ? view.getUint32(fibRgLwStart + 12, true)
        : 0;
    pos = fibRgLwStart + cslw * 4;
    if (pos + 2 > wordDoc.byteLength) return null;

    const cbRgFcLcb = view.getUint16(pos, true);
    const fcLcbStart = pos + 2;
    // fcClx is pair index 33 (offset 33 * 8 = 264 bytes into FibRgFcLcb).
    const clxPairOffset = fcLcbStart + 33 * 8;
    if (cbRgFcLcb <= 33 || clxPairOffset + 8 > wordDoc.byteLength) return null;

    const fcClx = view.getUint32(clxPairOffset, true);
    const lcbClx = view.getUint32(clxPairOffset + 4, true);
    if (!lcbClx || fcClx + lcbClx > tableStream.byteLength) return null;

    const tblView = new DataView(tableStream.buffer, tableStream.byteOffset, tableStream.byteLength);
    let clxPos = fcClx;
    const clxEnd = fcClx + lcbClx;

    // Skip optional Prc (0x01) property modifiers until Pcdt (0x02).
    let prcCount = 0;
    while (clxPos < clxEnd && tableStream[clxPos] === 0x01) {
        if (prcCount > 10_000 || clxPos + 3 > clxEnd) return null;
        const cbGrpprl = tblView.getUint16(clxPos + 1, true);
        clxPos += 3 + cbGrpprl;
        prcCount += 1;
    }
    if (clxPos + 5 > clxEnd || tableStream[clxPos] !== 0x02) return null;

    const lcbPcdt = tblView.getUint32(clxPos + 1, true);
    const plcStart = clxPos + 5;
    if (plcStart + lcbPcdt > clxEnd || lcbPcdt < 12) return null;

    // PlcPcd has (n + 1) 4-byte CPs followed by n 8-byte PCDs: lcbPcdt = 4*(n+1) + 8*n = 12*n + 4.
    const pieceCount = Math.floor((lcbPcdt - 4) / 12);
    if (pieceCount <= 0 || pieceCount > MAX_PIECES) return null;

    const pcdBase = plcStart + (pieceCount + 1) * 4;
    const chunks: string[] = [];
    let totalChars = 0;
    let truncated = false;
    const utf16 = new TextDecoder('utf-16le');

    // Only keep the main document text body (0 .. ccpText) when ccpText is valid,
    // avoiding raw footnote/header/textbox/macro glue trailing after the main body.
    const maxCp = ccpText > 0 ? ccpText : Number.POSITIVE_INFINITY;

    for (let i = 0; i < pieceCount; i += 1) {
        const cpStart = tblView.getUint32(plcStart + i * 4, true);
        const cpEnd = tblView.getUint32(plcStart + (i + 1) * 4, true);
        if (cpStart >= maxCp) break;
        const clampedEnd = Math.min(cpEnd, maxCp);
        if (clampedEnd <= cpStart) continue;

        let charCount = clampedEnd - cpStart;
        if (totalChars + charCount > MAX_DOC_TEXT_CHARS) {
            charCount = Math.max(0, MAX_DOC_TEXT_CHARS - totalChars);
            truncated = true;
        }
        if (charCount <= 0) break;

        // PCD is 8 bytes: [0..1] flags, [2..5] fc (with bit 30 = fCompressed), [6..7] prm.
        const rawFc = tblView.getUint32(pcdBase + i * 8 + 2, true);
        const compressed = (rawFc & 0x40000000) !== 0;
        const fc = rawFc & 0x3fffffff;

        if (compressed) {
            const byteStart = fc >>> 1;
            const byteEnd = Math.min(wordDoc.byteLength, byteStart + charCount);
            if (byteStart < wordDoc.byteLength && byteEnd > byteStart) {
                chunks.push(decodeCp1252(wordDoc.subarray(byteStart, byteEnd)));
                totalChars += byteEnd - byteStart;
            }
        } else {
            const byteStart = fc;
            const byteEnd = Math.min(wordDoc.byteLength, byteStart + charCount * 2);
            const alignedEnd = byteStart + Math.floor((byteEnd - byteStart) / 2) * 2;
            if (byteStart < wordDoc.byteLength && alignedEnd > byteStart) {
                chunks.push(utf16.decode(wordDoc.subarray(byteStart, alignedEnd)));
                totalChars += (alignedEnd - byteStart) / 2;
            }
        }

        if (truncated) break;
    }

    return chunks.length ? { text: chunks.join(''), truncated } : null;
}

/**
 * Strips MS-DOC field instructions (`\x13 code \x14 visible \x15`), keeping only
 * the visible result text while handling nested fields cleanly.
 */
function stripWordFieldCodes(raw: string): string {
    const out: string[] = [];
    // Stack states: true = currently inside field code (hidden), false = inside visible result.
    const stack: boolean[] = [];
    let hiddenDepth = 0;

    for (let i = 0; i < raw.length; i += 1) {
        const code = raw.charCodeAt(i);
        if (code === 0x13) {
            stack.push(true);
            hiddenDepth += 1;
            continue;
        }
        if (code === 0x14) {
            if (stack.length && stack[stack.length - 1]) {
                stack[stack.length - 1] = false;
                hiddenDepth = Math.max(0, hiddenDepth - 1);
            }
            continue;
        }
        if (code === 0x15) {
            if (stack.length) {
                const wasHidden = stack.pop()!;
                if (wasHidden) hiddenDepth = Math.max(0, hiddenDepth - 1);
            }
            continue;
        }
        if (hiddenDepth > 0) continue;
        // Drop embedded picture/shape placeholders and null bytes.
        if (code === 0x00 || code === 0x01 || code === 0x02 || code === 0x05 || code === 0x08) continue;
        // Page/section break -> paragraph break; vertical tab -> soft newline.
        if (code === 0x0c) { out.push('\r'); continue; }
        if (code === 0x0b) { out.push('\n'); continue; }
        out.push(raw[i]);
    }
    return out.join('');
}

function wordTextToDocxBlocks(text: string): { blocks: DocxBlock[]; truncated: boolean } {
    const blocks: DocxBlock[] = [];
    let truncated = false;
    let currentTable: string[][] | null = null;
    let currentRow: string[] = [];

    const flushTable = () => {
        if (currentRow.length) {
            if (!currentTable) currentTable = [];
            if (currentTable.length < OFFICE_LIMITS.maxRows) currentTable.push(currentRow);
            else truncated = true;
            currentRow = [];
        }
        if (currentTable && currentTable.length) {
            if (blocks.length < OFFICE_LIMITS.maxBlocks) blocks.push({ type: 'table', rows: currentTable });
            else truncated = true;
        }
        currentTable = null;
    };

    const pushTextBlock = (line: string) => {
        const cleaned = line.replace(/\u0007/g, '').trim();
        if (!cleaned) return;
        if (blocks.length >= OFFICE_LIMITS.maxBlocks) { truncated = true; return; }
        blocks.push({ type: 'paragraph', text: clip(cleaned, OFFICE_LIMITS.maxParagraphLength) });
    };

    // In MS-DOC, table cells end with `\x07` and table rows end with an extra `\x07`.
    const normalized = text.replace(/\r\n/g, '\r');
    let i = 0;
    let cellBuf = '';
    while (i < normalized.length) {
        const ch = normalized[i];
        if (ch === '\x07') {
            if (!currentTable) currentTable = [];
            if (normalized[i + 1] === '\x07') {
                // Row terminator: if we have accumulated text before the double \x07, record last cell.
                if (cellBuf.trim()) {
                    if (currentRow.length < OFFICE_LIMITS.maxColumns) currentRow.push(clip(cellBuf.trim(), OFFICE_LIMITS.maxCellLength));
                    else truncated = true;
                    cellBuf = '';
                }
                if (currentRow.length) {
                    if (currentTable.length < OFFICE_LIMITS.maxRows) currentTable.push(currentRow);
                    else truncated = true;
                    currentRow = [];
                }
                i += 2;
                continue;
            }
            if (currentRow.length < OFFICE_LIMITS.maxColumns) currentRow.push(clip(cellBuf.trim(), OFFICE_LIMITS.maxCellLength));
            else truncated = true;
            cellBuf = '';
            i += 1;
            continue;
        }
        if (ch === '\r') {
            if (currentTable) {
                // Soft paragraph inside a cell vs end of table.
                if (normalized.indexOf('\x07', i + 1) !== -1 && normalized.indexOf('\x07', i + 1) - i < 2048) {
                    if (cellBuf) cellBuf += '\n';
                } else {
                    flushTable();
                    if (cellBuf.trim()) pushTextBlock(cellBuf);
                    cellBuf = '';
                }
            } else {
                pushTextBlock(cellBuf);
                cellBuf = '';
            }
            i += 1;
            continue;
        }
        if (cellBuf.length < OFFICE_LIMITS.maxParagraphLength) cellBuf += ch;
        else truncated = true;
        i += 1;
    }

    if (currentTable) {
        if (cellBuf.trim() && currentRow.length < OFFICE_LIMITS.maxColumns) {
            currentRow.push(clip(cellBuf.trim(), OFFICE_LIMITS.maxCellLength));
        }
        flushTable();
    } else if (cellBuf.trim()) {
        pushTextBlock(cellBuf);
    }

    return { blocks, truncated };
}

// --------------------------------------------------- Disguised HTML / MHTML / WordML / Text

function decodeMarkupBytes(bytes: Uint8Array): string {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
    const declared = /(?:charset|encoding)\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1];
    for (const [label, fatal] of [['utf-8', true], [declared, false], ['gb18030', false]] as const) {
        if (!label) continue;
        try { return new TextDecoder(label, { fatal }).decode(bytes); } catch { /* Try next encoding. */ }
    }
    return new TextDecoder().decode(bytes);
}

function decodeQuotedPrintableBytes(body: string, charset: string): string {
    const cleaned = body.replace(/=\r?\n/g, '');
    const out: number[] = [];
    for (let i = 0; i < cleaned.length; i += 1) {
        if (cleaned[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
            out.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
            i += 2;
        } else {
            const code = cleaned.charCodeAt(i);
            if (code < 0x80) {
                out.push(code);
            } else {
                // Already decoded Unicode text (e.g. non-encoded UTF-8 characters in MHTML)
                const encoded = new TextEncoder().encode(cleaned[i]);
                for (const b of encoded) out.push(b);
            }
        }
    }
    const bytes = new Uint8Array(out);
    for (const [label, fatal] of [[charset, false], ['utf-8', true], ['gb18030', false]] as const) {
        if (!label) continue;
        try { return new TextDecoder(label, { fatal }).decode(bytes); } catch { /* Try next charset. */ }
    }
    return new TextDecoder().decode(bytes);
}

function decodeBase64Part(body: string, charset: string): string {
    const compact = body.replace(/\s+/g, '');
    const raw = atob(compact);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    for (const [label, fatal] of [[charset, false], ['utf-8', true], ['gb18030', false]] as const) {
        if (!label) continue;
        try { return new TextDecoder(label, { fatal }).decode(bytes); } catch { /* Try next charset. */ }
    }
    return new TextDecoder().decode(bytes);
}

function extractMhtmlHtmlPart(source: string): string | null {
    const boundaryMatch = /boundary\s*=\s*"?([^";\r\n]+)"?/i.exec(source.slice(0, 2048));
    if (!boundaryMatch) return null;
    const parts = source.split(`--${boundaryMatch[1]}`);
    for (const part of parts) {
        if (!/content-type:\s*text\/html/i.test(part.slice(0, 512))) continue;
        const splitIdx = part.search(/\r?\n\r?\n/);
        if (splitIdx < 0) continue;
        const headers = part.slice(0, splitIdx);
        const charset = /charset\s*=\s*"?([\w-]+)"?/i.exec(headers)?.[1] ?? 'utf-8';
        const body = part.slice(splitIdx).replace(/^\r?\n\r?\n/, '');
        if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) {
            return decodeQuotedPrintableBytes(body, charset);
        }
        if (/content-transfer-encoding:\s*base64/i.test(headers)) {
            try { return decodeBase64Part(body, charset); } catch { /* Fall back to raw body. */ }
        }
        return body;
    }
    return null;
}

const HTML_ENTITIES: Record<string, string> = {
    nbsp: ' ', copy: '©', reg: '®', yen: '¥', euro: '€', pound: '£',
    mdash: '—', ndash: '–', hellip: '…', middot: '·', times: '×',
};
const decodeHtmlEntities = (s: string) => s
    .replace(/&([a-z]+);/gi, (m, k: string) => HTML_ENTITIES[k.toLowerCase()] ?? m)
    .replace(/[ \t\r\n\u00a0]+/g, ' ');

function parseHtmlOrXmlDoc(html: string): DocxPreview {
    const blocks: DocxBlock[] = [];
    let truncated = false;
    let hidden: string | null = null;
    let headingLevel = 0;
    let inListItem = false;
    let tableDepth = 0;
    let table: string[][] | null = null;
    let row: string[] | null = null;
    let cell: string | null = null;
    let buf = '';

    const pushBlock = (block: DocxBlock) => {
        if (blocks.length >= OFFICE_LIMITS.maxBlocks) { truncated = true; return; }
        blocks.push(block);
    };
    const flushBuf = () => {
        const text = buf.trim();
        buf = '';
        if (!text) return;
        const clipped = clip(text, OFFICE_LIMITS.maxParagraphLength);
        if (headingLevel > 0) pushBlock({ type: 'heading', level: headingLevel, text: clipped });
        else if (inListItem) pushBlock({ type: 'listItem', level: 0, text: clipped });
        else pushBlock({ type: 'paragraph', text: clipped });
    };

    for (const token of tokenize(html)) {
        if (token.type === 'text') {
            if (hidden) continue;
            const clean = decodeHtmlEntities(token.text);
            if (cell !== null) {
                if (cell.length < OFFICE_LIMITS.maxCellLength) cell += clean;
            } else if (buf.length < OFFICE_LIMITS.maxParagraphLength) {
                buf += clean;
            }
            continue;
        }
        const tag = token.name.toLowerCase();
        if (hidden) {
            if (token.type === 'close' && tag === hidden) hidden = null;
            continue;
        }
        if (token.type === 'open') {
            if ((tag === 'script' || tag === 'style' || tag === 'head' || tag === 'title') && !token.selfClosing) {
                hidden = tag;
            } else if (/^h[1-6]$/.test(tag)) {
                flushBuf();
                headingLevel = Number(tag[1]);
            } else if (tag === 'li') {
                flushBuf();
                inListItem = true;
            } else if (tag === 'p' || tag === 'div' || tag === 'blockquote') {
                if (tableDepth === 0) flushBuf();
            } else if (tag === 'br') {
                if (cell !== null) cell += '\n';
                else buf += '\n';
            } else if (tag === 'table') {
                if (tableDepth === 0) { flushBuf(); table = []; }
                tableDepth += 1;
            } else if (tableDepth === 1 && tag === 'tr') {
                row = [];
            } else if (tableDepth === 1 && (tag === 'td' || tag === 'th')) {
                cell = '';
            }
        } else {
            if (/^h[1-6]$/.test(tag)) { flushBuf(); headingLevel = 0; }
            else if (tag === 'li') { flushBuf(); inListItem = false; }
            else if (tag === 'p' || tag === 'div' || tag === 'blockquote') { if (tableDepth === 0) flushBuf(); }
            else if (tableDepth === 1 && (tag === 'td' || tag === 'th')) {
                if (row && cell !== null) {
                    if (row.length < OFFICE_LIMITS.maxColumns) row.push(clip(cell.trim(), OFFICE_LIMITS.maxCellLength));
                    else truncated = true;
                }
                cell = null;
            } else if (tableDepth === 1 && tag === 'tr') {
                if (table && row && row.length) {
                    if (table.length < OFFICE_LIMITS.maxRows) table.push(row);
                    else truncated = true;
                }
                row = null;
            } else if (tag === 'table' && tableDepth > 0) {
                tableDepth -= 1;
                if (tableDepth === 0 && table?.length) pushBlock({ type: 'table', rows: table });
                if (tableDepth === 0) table = null;
            }
        }
    }
    flushBuf();
    return { kind: 'docx', blocks, truncated };
}

function parseWordMl(xml: string): DocxPreview {
    const blocks: DocxBlock[] = [];
    let truncated = false;
    let inText = false;
    let para: string[] | null = null;
    for (const token of tokenize(xml)) {
        if (token.type === 'text') {
            if (inText && para) para.push(token.text);
            continue;
        }
        const local = token.name.slice(token.name.indexOf(':') + 1).toLowerCase();
        if (token.type === 'open') {
            if (local === 'p') para = [];
            else if (local === 't') inText = !token.selfClosing;
            else if (local === 'br' && para) para.push('\n');
            else if (local === 'tab' && para) para.push('\t');
        } else {
            if (local === 't') inText = false;
            else if (local === 'p' && para) {
                const text = para.join('').trim();
                para = null;
                if (text) {
                    if (blocks.length < OFFICE_LIMITS.maxBlocks) {
                        blocks.push({ type: 'paragraph', text: clip(text, OFFICE_LIMITS.maxParagraphLength) });
                    } else truncated = true;
                }
            }
        }
    }
    return { kind: 'docx', blocks, truncated };
}

function textToDocxBlocks(text: string): DocxPreview {
    const blocks: DocxBlock[] = [];
    let truncated = false;
    for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (blocks.length >= OFFICE_LIMITS.maxBlocks) { truncated = true; break; }
        blocks.push({ type: 'paragraph', text: clip(trimmed, OFFICE_LIMITS.maxParagraphLength) });
    }
    return { kind: 'docx', blocks, truncated };
}
