import { describe, expect, it } from 'vitest';
import { parseOdp, parseOds, parseOdt, parseRtf } from './odfRtfPreview';
import { OFFICE_LIMITS } from './officePreview';
import { zip } from './zipFixture';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const content = (body: string, styles = '') => `<?xml version="1.0"?><office:document-content><office:automatic-styles>${styles}</office:automatic-styles><office:body>${body}</office:body></office:document-content>`;
const rtf = (body: string) => parseRtf(new TextEncoder().encode(`{\\rtf1\\ansi${body}}`)).blocks;

describe('parseOdt', () => {
    it('reads headings, styled text, nested lists, tables and pictures', async () => {
        const body = `<office:text><text:h text:outline-level="2">Title</text:h>
            <text:p>a<text:s text:c="2"/><text:span text:style-name="T1">b</text:span><text:a xlink:href="https://example.com/">c</text:a><text:a xlink:href="javascript:1">d</text:a><office:annotation><text:p>hidden</text:p></office:annotation></text:p>
            <text:list><text:list-item><text:p>one</text:p><text:list><text:list-item><text:p>two</text:p></text:list-item></text:list></text:list-item></text:list>
            <table:table><table:table-row><table:table-cell><text:p>A</text:p></table:table-cell><table:table-cell table:number-columns-repeated="2"><text:p>B</text:p></table:table-cell></table:table-row></table:table>
            <text:p><draw:frame><draw:image xlink:href="Pictures/a.png"/></draw:frame><draw:frame><draw:image xlink:href="https://example.com/b.png"/></draw:frame></text:p></office:text>`;
        const styles = '<style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold" style:text-underline-style="none"/></style:style>';
        const { blocks } = await parseOdt(zip({ 'content.xml': content(body, styles), 'Pictures/a.png': PNG }));
        expect(blocks).toEqual([
            { type: 'heading', level: 2, text: 'Title' },
            { type: 'paragraph', text: 'a  bcd', runs: [{ text: 'a  ' }, { text: 'b', bold: true }, { text: 'c', href: 'https://example.com/' }, { text: 'd' }] },
            { type: 'listItem', level: 0, text: 'one' },
            { type: 'listItem', level: 1, text: 'two' },
            { type: 'table', rows: [['A', 'B', 'B']] },
            { type: 'image', image: { blob: expect.any(Blob), mime: 'image/png', alt: '' } },
        ]);
    });

    it('rejects encrypted or foreign content', async () => {
        await expect(parseOdt(zip({ 'content.xml': 'garbage' }))).rejects.toThrow(/Unreadable/);
        await expect(parseOdt(zip({ 'other.xml': 'x' }))).rejects.toThrow(/Missing/);
    });
});

describe('parseOds', () => {
    it('bounds repeated rows and columns, and drops the blank tail', async () => {
        const body = `<office:spreadsheet><table:table table:name="S1">
            <table:table-row><table:table-cell office:value-type="string"><text:p>h</text:p></table:table-cell><table:table-cell table:number-columns-repeated="2"/><table:table-cell office:value-type="float" office:value="5"/><table:table-cell table:number-columns-repeated="16380"/></table:table-row>
            <table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>
            <table:table-row><table:table-cell office:value-type="percentage" office:value="0.5"><text:p>50%</text:p></table:table-cell></table:table-row>
            <table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="16384"/></table:table-row></table:table>
            <table:table table:name="S2"><table:table-row table:number-rows-repeated="1000000"><table:table-cell table:number-columns-repeated="16384"><text:p>x</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet>`;
        const { sheets } = await parseOds(zip({ 'content.xml': content(body) }));
        expect(sheets[0]).toEqual({ name: 'S1', truncated: false, rows: [['h', '', '', '5'], [], [], ['50%']] });
        expect(sheets[1].rows).toHaveLength(OFFICE_LIMITS.maxRows);
        expect(sheets[1].rows[0]).toHaveLength(OFFICE_LIMITS.maxColumns);
        expect(sheets[1].truncated).toBe(true);
    });
});

describe('parseOdp', () => {
    it('reads titles, bullets, pictures and notes, without page furniture', async () => {
        const frame = (cls: string, body: string) => `<draw:frame presentation:class="${cls}"><draw:text-box>${body}</draw:text-box></draw:frame>`;
        const body = `<office:presentation><draw:page>${frame('title', '<text:p>Deck</text:p>')}${frame('outline', '<text:list><text:list-item><text:p>p1</text:p></text:list-item></text:list>')}
            ${frame('footer', '<text:p>foot</text:p>')}<draw:frame><draw:image xlink:href="Pictures/a.png"/></draw:frame>
            <presentation:notes>${frame('notes', '<text:p>remember</text:p>')}</presentation:notes></draw:page><draw:page/></office:presentation>`;
        const { slides } = await parseOdp(zip({ 'content.xml': content(body), 'Pictures/a.png': PNG }));
        expect(slides).toEqual([
            { title: 'Deck', notes: 'remember', elements: [{ type: 'text', paragraphs: [{ text: 'p1', level: 0, bullet: true }] }, { type: 'image', image: { blob: expect.any(Blob), mime: 'image/png', alt: '' } }] },
            { title: '', notes: '', elements: [] },
        ]);
    });
});

describe('parseRtf', () => {
    it('reads formatting, escapes and Unicode while skipping data groups', () => {
        expect(rtf('{\\fonttbl{\\f0 Arial;}}{\\*\\generator X;}{\\pict 89504e47}a \\b bold\\b0 {\\i it}\\line \\{x\\}\\par\\u20013?\\uc2\\u25991??!\\par')).toEqual([
            { type: 'paragraph', text: 'a boldit\n{x}', runs: [{ text: 'a ' }, { text: 'bold', bold: true }, { text: 'it', italic: true }, { text: '\n{x}' }] },
            { type: 'paragraph', text: '中文!' },
        ]);
    });

    it('decodes GBK bytes, including a trail byte written as a plain character', () => {
        expect(rtf("\\ansicpg936 \\'d6\\'d0\\'ce\\'c4 ok\\par \\'81@\\par")).toEqual([
            { type: 'paragraph', text: '中文 ok' }, { type: 'paragraph', text: new TextDecoder('gbk').decode(new Uint8Array([0x81, 0x40])) },
        ]);
    });

    it('reads Windows-1252 bytes, lists, headings and tables', () => {
        expect(rtf("\\ansicpg1252\\pard\\outlinelevel0 H\\par\\pard caf\\'e9\\par{\\listtext\\'95\\tab}item\\par\\trowd\\intbl A\\cell B\\cell\\row\\pard end\\par")).toEqual([
            { type: 'heading', level: 1, text: 'H' }, { type: 'paragraph', text: 'café' }, { type: 'listItem', level: 0, text: 'item' },
            { type: 'table', rows: [['A', 'B']] }, { type: 'paragraph', text: 'end' },
        ]);
    });

    it('stays linear on hostile input and rejects other files', () => {
        expect(() => parseRtf(new TextEncoder().encode('hello'))).toThrow(/Not an RTF/);
        expect(() => parseRtf(new TextEncoder().encode(`{\\rtf1${'{'.repeat(5000)}`))).toThrow(/nesting/);
        const started = Date.now();
        rtf("\\'d6".repeat(200_000));
        expect(Date.now() - started).toBeLessThan(2000);
    });
});
