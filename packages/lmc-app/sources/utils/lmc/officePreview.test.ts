import { describe, it, expect } from 'vitest';
import { OFFICE_LIMITS, OfficePreviewError, columnIndex, decodeXmlEntities, parseDocx, parseXlsx } from './officePreview';
import { zip } from './zipFixture';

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
        const rows = Array.from({ length: 2100 }, (_, i) => `<row r="${i + 1}">${cells}</row>`).join('');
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

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

describe('parseXlsx number formats', () => {
    const styles = `<styleSheet><numFmts><numFmt numFmtId="164" formatCode="&quot;¥&quot;#,##0.00"/></numFmts>
        <cellStyleXfs><xf numFmtId="9"/></cellStyleXfs>
        <cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/><xf numFmtId="164"/></cellXfs></styleSheet>`;
    const book = (pr = '') => `<workbook>${pr}<sheets><sheet name="S" r:id="rId1"/></sheets></workbook>`;
    const sheet = '<worksheet><sheetData><row r="1"><c r="A1" s="1"><v>45658</v></c><c r="B1" s="2"><v>0.1234</v></c><c r="C1" s="3"><v>1234.5</v></c><c r="D1"><v>0.30000000000000004</v></c></row></sheetData></worksheet>';

    it('shows dates, percentages and money the way the cell is formatted', async () => {
        const preview = await parseXlsx(zip({ 'xl/workbook.xml': book(), 'xl/styles.xml': styles, 'xl/worksheets/sheet1.xml': sheet }));
        expect(preview.sheets[0].rows).toEqual([['2025-01-01', '12.34%', '¥1,234.50', '0.3']]);
    });

    it('honours the 1904 date system', async () => {
        const preview = await parseXlsx(zip({ 'xl/workbook.xml': book('<workbookPr date1904="1"/>'), 'xl/styles.xml': styles, 'xl/worksheets/sheet1.xml': sheet }));
        expect(preview.sheets[0].rows[0][0]).toBe('2029-01-02');
    });

    it('shows the first rows of a sheet too large to unpack and says it is cut short', async () => {
        const row = `<row><c t="inlineStr"><is><t>${'x'.repeat(400)}</t></is></c></row>`;
        const xml = `<worksheet><sheetData>${row.repeat(Math.ceil(OFFICE_LIMITS.maxEntryBytes / row.length) + 10)}</sheetData></worksheet>`;
        const preview = await parseXlsx(zip({ 'xl/workbook.xml': book(), 'xl/worksheets/sheet1.xml': xml }));
        expect(preview.sheets[0].rows).toHaveLength(OFFICE_LIMITS.maxRows);
        expect(preview.sheets[0].truncated).toBe(true);
    });
});

describe('parseDocx formatting and pictures', () => {
    const rels = `<Relationships>
        <Relationship Id="web" Target="https://example.com/a" TargetMode="External"/>
        <Relationship Id="js" Target="javascript:alert(1)" TargetMode="External"/>
        <Relationship Id="pic" Target="media/image1.png"/>
        <Relationship Id="fake" Target="media/fake.png"/>
        <Relationship Id="remote" Target="https://example.com/x.png" TargetMode="External"/></Relationships>`;

    it('keeps inline formatting and only http(s) links', async () => {
        const doc = `<w:document><w:body><w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs><w:rPr><w:b/></w:rPr></w:pPr>
            <w:r><w:t xml:space="preserve">a </w:t></w:r><w:r><w:rPr><w:b/><w:i w:val="0"/></w:rPr><w:t>b</w:t></w:r>
            <w:hyperlink r:id="web"><w:r><w:t>c</w:t></w:r></w:hyperlink><w:hyperlink r:id="js"><w:r><w:t>d</w:t></w:r></w:hyperlink>
            <w:r><w:rPr><w:rFonts w:ascii="Consolas"/><w:strike/></w:rPr><w:t>e</w:t></w:r></w:p></w:body></w:document>`;
        const { blocks } = await parseDocx(zip({ 'word/document.xml': doc, 'word/_rels/document.xml.rels': rels }));
        expect(blocks).toEqual([{
            type: 'paragraph', text: 'a bcde',
            runs: [{ text: 'a ' }, { text: 'b', bold: true }, { text: 'c', href: 'https://example.com/a' }, { text: 'd' }, { text: 'e', strike: true, code: true }],
        }]);
    });

    it('reads pictures by content, skipping disguised, external and fallback copies', async () => {
        const blip = (id: string) => `<w:drawing><wp:docPr descr="Chart"/><a:blip r:embed="${id}"/></w:drawing>`;
        const doc = `<w:document><w:body><w:p><w:r><w:t>Before</w:t><mc:AlternateContent><mc:Choice>${blip('pic')}</mc:Choice>
            <mc:Fallback><w:pict><v:imagedata r:id="pic"/></w:pict></mc:Fallback></mc:AlternateContent>${blip('fake')}${blip('remote')}</w:r></w:p></w:body></w:document>`;
        const { blocks } = await parseDocx(zip({
            'word/document.xml': doc, 'word/_rels/document.xml.rels': rels, 'word/media/image1.png': PNG, 'word/media/fake.png': '<html><script>1</script></html>',
        }));
        expect(blocks.map(block => block.type)).toEqual(['paragraph', 'image']);
        expect(blocks[1]).toMatchObject({ image: { mime: 'image/png', alt: 'Chart' } });
    });

    it('keeps the text when a picture is over the size cap', async () => {
        const huge = new Uint8Array(OFFICE_LIMITS.maxEntryBytes + 10);
        huge.set(PNG);
        const doc = '<w:document><w:body><w:p><w:r><w:t>Text</w:t><a:blip r:embed="pic"/></w:r></w:p></w:body></w:document>';
        const preview = await parseDocx(zip({ 'word/document.xml': doc, 'word/_rels/document.xml.rels': rels, 'word/media/image1.png': huge }));
        expect(preview).toMatchObject({ blocks: [{ type: 'paragraph', text: 'Text' }], truncated: true });
    });
});
