import { describe, it, expect } from 'vitest';
import { deflateRawSync } from 'node:zlib';
import { OFFICE_LIMITS, OfficePreviewError, columnIndex, decodeXmlEntities, parseDocx, parseXlsx } from './officePreview';

/** Minimal ZIP writer for fixtures (method 8 unless `stored`). */
function zip(files: Record<string, string | Uint8Array>, opts: { stored?: boolean; lieSize?: number } = {}): Uint8Array {
    const enc = new TextEncoder();
    const locals: Uint8Array[] = [];
    const centrals: Uint8Array[] = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const data = typeof content === 'string' ? enc.encode(content) : content;
        const body = opts.stored ? data : new Uint8Array(deflateRawSync(data));
        const nameBytes = enc.encode(name);
        const local = new Uint8Array(30 + nameBytes.length + body.length);
        const lv = new DataView(local.buffer);
        lv.setUint32(0, 0x04034b50, true);
        lv.setUint16(8, opts.stored ? 0 : 8, true);
        lv.setUint32(18, body.length, true);
        lv.setUint32(22, opts.lieSize ?? data.length, true);
        lv.setUint16(26, nameBytes.length, true);
        local.set(nameBytes, 30);
        local.set(body, 30 + nameBytes.length);
        const central = new Uint8Array(46 + nameBytes.length);
        const cv = new DataView(central.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(10, opts.stored ? 0 : 8, true);
        cv.setUint32(20, body.length, true);
        cv.setUint32(24, opts.lieSize ?? data.length, true);
        cv.setUint16(28, nameBytes.length, true);
        cv.setUint32(42, offset, true);
        central.set(nameBytes, 46);
        locals.push(local);
        centrals.push(central);
        offset += local.length;
    }
    const dirSize = centrals.reduce((n, c) => n + c.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, centrals.length, true);
    ev.setUint16(10, centrals.length, true);
    ev.setUint32(12, dirSize, true);
    ev.setUint32(16, offset, true);
    const out = new Uint8Array(offset + dirSize + 22);
    let pos = 0;
    for (const part of [...locals, ...centrals, end]) { out.set(part, pos); pos += part.length; }
    return out;
}

const workbook = `<?xml version="1.0"?><workbook xmlns:r="r"><sheets><sheet name="Revenue &amp; Cost" sheetId="1" r:id="rId1"/><sheet name="Notes" sheetId="2" r:id="rId2"/></sheets></workbook>`;
const rels = `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/notes.xml"/></Relationships>`;
const shared = `<sst><si><t>Month</t></si><si><r><t>Tot</t></r><r><t>al</t></r><rPh><t>ignored</t></rPh></si></sst>`;
const sheet1 = `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Jan &lt;1&gt;</t></is></c><c r="B3"><v>12.5</v></c><c r="C3" t="b"><v>1</v></c></row></sheetData></worksheet>`;
const notes = `<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>&lt;script&gt;alert(1)&lt;/script&gt;</v></c></row></sheetData></worksheet>`;

describe('parseXlsx', () => {
    it('reads multiple sheets with shared, inline, numeric and boolean cells', async () => {
        const preview = await parseXlsx(zip({ 'xl/workbook.xml': workbook, 'xl/_rels/workbook.xml.rels': rels, 'xl/sharedStrings.xml': shared, 'xl/worksheets/sheet1.xml': sheet1, 'xl/worksheets/notes.xml': notes }));
        expect(preview.sheets.map(s => s.name)).toEqual(['Revenue & Cost', 'Notes']);
        expect(preview.sheets[0].rows).toEqual([['Month', '', 'Total'], [], ['Jan <1>', '12.5', 'TRUE']]);
        expect(preview.sheets[1].rows[0][0]).toBe('<script>alert(1)</script>');
    });

    it('also reads stored (method 0) entries', async () => {
        const preview = await parseXlsx(zip({ 'xl/workbook.xml': workbook, 'xl/_rels/workbook.xml.rels': rels, 'xl/worksheets/sheet1.xml': sheet1 }, { stored: true }));
        expect(preview.sheets[0].rows[2][1]).toBe('12.5');
        expect(preview.sheets[1].rows).toEqual([]);
    });

    it('caps rows, columns and sheets', async () => {
        const cells = Array.from({ length: 60 }, (_, i) => `<c><v>${i}</v></c>`).join('');
        const rows = Array.from({ length: 300 }, (_, i) => `<row r="${i + 1}">${cells}</row>`).join('');
        const sheets = Array.from({ length: 25 }, (_, i) => `<sheet name="S${i}" r:id="rId${i}"/>`).join('');
        const relXml = `<Relationships>${Array.from({ length: 25 }, (_, i) => `<Relationship Id="rId${i}" Target="worksheets/s.xml"/>`).join('')}</Relationships>`;
        const preview = await parseXlsx(zip({ 'xl/workbook.xml': `<workbook><sheets>${sheets}</sheets></workbook>`, 'xl/_rels/workbook.xml.rels': relXml, 'xl/worksheets/s.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>` }));
        expect(preview.truncated).toBe(true);
        expect(preview.sheets).toHaveLength(OFFICE_LIMITS.maxSheets);
        expect(preview.sheets[0].rows).toHaveLength(OFFICE_LIMITS.maxRows);
        expect(preview.sheets[0].rows[0]).toHaveLength(OFFICE_LIMITS.maxColumns);
        expect(preview.sheets[0].truncated).toBe(true);
    }, 20000);
});

describe('zip safety', () => {
    it('rejects non-zip input', async () => {
        await expect(parseXlsx(new TextEncoder().encode('not a zip at all, just text padding here'))).rejects.toBeInstanceOf(OfficePreviewError);
    });

    it('aborts a zip bomb whose real output exceeds the per-entry cap even when the header lies', async () => {
        const bomb = new Uint8Array(OFFICE_LIMITS.maxEntryBytes + 1024);
        await expect(parseDocx(zip({ 'word/document.xml': bomb }, { lieSize: 100 }))).rejects.toThrow(/expands too far/);
    });

    it('rejects entries that declare an oversized size', async () => {
        await expect(parseDocx(zip({ 'word/document.xml': '<w:document/>' }, { lieSize: OFFICE_LIMITS.maxEntryBytes + 1 }))).rejects.toThrow(/too large/);
    });
});

describe('parseDocx', () => {
    it('produces structured headings, paragraphs, list items and tables', async () => {
        const doc = `<w:document><w:body>
            <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Plan</w:t></w:r></w:p>
            <w:p><w:r><w:t xml:space="preserve">Hello </w:t></w:r><w:r><w:t>&lt;b&gt;world&lt;/b&gt;</w:t></w:r></w:p>
            <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="3"/></w:numPr></w:pPr><w:r><w:t>Item</w:t></w:r></w:p>
            <w:p/>
            <w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
            <w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Top</w:t></w:r></w:p>
        </w:body></w:document>`;
        const preview = await parseDocx(zip({ 'word/document.xml': doc }));
        expect(preview.blocks).toEqual([
            { type: 'heading', level: 1, text: 'Plan' },
            { type: 'paragraph', text: 'Hello <b>world</b>' },
            { type: 'listItem', level: 1, text: 'Item' },
            { type: 'table', rows: [['A', 'B']] },
            { type: 'heading', level: 1, text: 'Top' },
        ]);
    });

    it('fails on archives without a document part', async () => {
        await expect(parseDocx(zip({ 'other.xml': '<x/>' }))).rejects.toThrow(/Missing document/);
    });
});

describe('helpers', () => {
    it('maps column letters and decodes entities safely without prototype pollution', () => {
        expect(columnIndex('A1')).toBe(0);
        expect(columnIndex('AB12')).toBe(27);
        expect(decodeXmlEntities('&#x41;&#66;&amp;&unknown;&constructor;&__proto__;')).toBe('AB&&unknown;&constructor;&__proto__;');
    });

    it('parses pathological long attribute-less tags in linear time (no ReDoS)', async () => {
        const hugeTag = `<w:document><w:body><w:p><w:r><w:t ${'a'.repeat(160_000)}>ok</w:t></w:r></w:p></w:body></w:document>`;
        const t0 = Date.now();
        const preview = await parseDocx(zip({ 'word/document.xml': hugeTag }));
        expect(Date.now() - t0).toBeLessThan(500);
        expect(preview.blocks).toEqual([{ type: 'paragraph', text: 'ok' }]);
    });
});
