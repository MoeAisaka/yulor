import { describe, expect, it } from 'vitest';
import { OfficePreviewError } from './officePreview';
import { decodeRk, parseXls, readWorkbookStream } from './xlsPreview';
import { zip } from './zipFixture';

const enc = (text: string) => new TextEncoder().encode(text);
const u16 = (...values: number[]) => values.flatMap(v => [v & 255, (v >> 8) & 255]);
const u32 = (...values: number[]) => values.flatMap(v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]);
const f64 = (value: number) => [...new Uint8Array(new Float64Array([value]).buffer)];
const record = (type: number, body: number[]) => [...u16(type, body.length), ...body];
const ascii = (text: string) => [...text].map(c => c.charCodeAt(0));
const wide = (text: string) => [...text].flatMap(c => u16(c.charCodeAt(0)));

/** A BIFF8 stream with one sheet, whose second shared string changes width across a CONTINUE record. */
function biff8(extraGlobals: number[] = []): number[] {
    const globals = (offset: number) => [
        ...record(0x809, u16(0x600, 5, 0, 0)),
        ...extraGlobals,
        ...record(0x22, u16(0)),
        ...record(0x41e, [...u16(164), ...u16(5), 0, ...ascii('0.0"x"').slice(0, 5)]),
        ...record(0xe0, u16(0, 0)), ...record(0xe0, u16(0, 14)), ...record(0xe0, u16(0, 10)),
        ...record(0x85, [...u32(offset), 0, 0, 2, 1, ...wide('表1')]),
        ...record(0xfc, [...u32(3, 3), ...u16(4), 0, ...ascii('Name'), ...u16(6), 0x08, ...u16(1), ...ascii('abc')]),
        ...record(0x3c, [1, ...wide('中文字'), ...u32(0), ...u16(2), 1, ...wide('末尾')]),
        ...record(0x0a, []),
    ];
    const start = globals(0).length;
    const cell = (row: number, column: number, xf = 0) => u16(row, column, xf);
    return [...globals(start),
        ...record(0x809, u16(0x600, 0x10, 0, 0)),
        ...record(0xfd, [...cell(0, 0), ...u32(0)]), ...record(0xfd, [...cell(0, 1), ...u32(1)]), ...record(0xfd, [...cell(0, 2), ...u32(2)]),
        ...record(0x203, [...cell(1, 0, 1), ...f64(45658)]),
        ...record(0x27e, [...cell(1, 1, 2), ...u32((25 << 2) | 3)]),
        ...record(0xbd, [...u16(2, 0), ...u16(0), ...u32((7 << 2) | 2), ...u16(0), ...u32((-3 << 2) | 2), ...u16(1)]),
        ...record(0x205, [...cell(3, 0), 1, 0]), ...record(0x205, [...cell(3, 1), 0x07, 1]),
        ...record(0x06, [...cell(4, 0), 0, 0, 0, 0, 0, 0, 0xff, 0xff, ...u16(0), ...u32(0)]),
        ...record(0x207, [...u16(2), 0, ...ascii('ok')]),
        ...record(0x06, [...cell(4, 1), ...f64(2.5), ...u16(0), ...u32(0)]),
        ...record(0x204, [...cell(5, 0), ...u16(3), 0, ...ascii('lbl')]),
        ...record(0x0a, []),
    ];
}

/** Wraps a stream in a compound file: header, FAT, directory, then the stream's sectors. */
function compound(stream: number[], opts: { loop?: boolean } = {}): Uint8Array {
    const padded = [...stream, ...new Array(Math.max(0, 4096 - stream.length)).fill(0)];
    const count = Math.ceil(padded.length / 512);
    const out = new Uint8Array(512 * (3 + count));
    const view = new DataView(out.buffer);
    out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    view.setUint16(30, 9, true);
    view.setUint16(32, 6, true);
    view.setUint32(44, 1, true);
    view.setUint32(48, 1, true);
    view.setUint32(56, 4096, true);
    view.setUint32(60, 0xfffffffe, true);
    view.setUint32(68, 0xfffffffe, true);
    for (let i = 0; i < 109; i += 1) view.setUint32(76 + i * 4, i ? 0xffffffff : 0, true);
    for (let i = 0; i < 128; i += 1) view.setUint32(512 + i * 4, 0xffffffff, true);
    view.setUint32(512, 0xfffffffd, true);
    view.setUint32(516, 0xfffffffe, true);
    for (let i = 0; i < count; i += 1) view.setUint32(512 + (2 + i) * 4, i === count - 1 ? (opts.loop ? 2 : 0xfffffffe) : 3 + i, true);
    const entry = (index: number, name: string, type: number, child: number, start: number, size: number) => {
        const base = 1024 + index * 128;
        out.set(wide(name), base);
        view.setUint16(base + 64, name.length * 2 + 2, true);
        out[base + 66] = type;
        view.setUint32(base + 68, 0xffffffff, true);
        view.setUint32(base + 72, 0xffffffff, true);
        view.setUint32(base + 76, child, true);
        view.setUint32(base + 116, start, true);
        view.setUint32(base + 120, size, true);
    };
    entry(0, 'Root Entry', 5, 1, 0xfffffffe, 0);
    entry(1, 'Workbook', 2, 0xffffffff, 2, padded.length);
    out.set(padded, 1536);
    return out;
}

describe('parseXls binary workbooks', () => {
    it('reads every common cell type, including strings split across records', async () => {
        const preview = await parseXls(compound(biff8()));
        expect(preview.kind).toBe('xlsx');
        expect(preview.sheets).toEqual([{
            name: '表1', truncated: false,
            rows: [['Name', 'abc中文字', '末尾'], ['2025-01-01', '25.00%'], ['7', '-3'], ['TRUE', '#DIV/0!'], ['ok', '2.5'], ['lbl']],
        }]);
    });

    it('decodes RK numbers', () => {
        expect(decodeRk((1234 << 2) | 3)).toBe(12.34);
        expect(decodeRk(0x3ff00000)).toBe(1);
    });

    it('refuses looping sector chains, spoofed mini-stream/miniFat bombs, encrypted books and damaged files instead of hanging or OOMing', async () => {
        expect(() => readWorkbookStream(compound(biff8(), { loop: true }))).toThrow(/Corrupt/);
        // Spoofed miniStreamCutoffSize (u32(56)=0xffffffff) with a 2 GiB workbook.size must throw immediately without allocating.
        const spoofedCutoff = compound(biff8()).slice();
        const spoofView = new DataView(spoofedCutoff.buffer, spoofedCutoff.byteOffset, spoofedCutoff.byteLength);
        spoofView.setUint32(56, 0xffffffff, true);
        // Directory sits in sector 1 (offset 512 + 512 = 1024); entry 1 is Workbook at +128, size at +120.
        spoofView.setUint32(1024 + 128 + 120, 0x7fffffff, true);
        expect(() => readWorkbookStream(spoofedCutoff)).toThrow(/Stream too large/);
        // Out-of-bounds miniFat sector (>= sectorCount) must be rejected before allocating miniFat.
        const badMiniFat = compound(biff8()).slice();
        const badMiniView = new DataView(badMiniFat.buffer, badMiniFat.byteOffset, badMiniFat.byteLength);
        badMiniView.setUint32(56, 0x100000, true); // force mini-stream branch on small workbook
        badMiniView.setUint32(60, 99, true); // miniFat start sector 99 >= sectorCount
        expect(() => readWorkbookStream(badMiniFat)).toThrow(/Corrupt/);
        await expect(parseXls(compound(biff8(record(0x2f, [1, 0]))))).rejects.toThrow(/Password/);
        await expect(parseXls(compound(biff8()).subarray(0, 700))).rejects.toBeInstanceOf(OfficePreviewError);
        await expect(parseXls(enc('plain words'))).rejects.toBeInstanceOf(OfficePreviewError);
    });
});

describe('parseXls text in disguise', () => {
    it('reads an HTML table as text only', async () => {
        const html = '\uFEFF<html><head><style>td{}</style></head><body><table><tr><th colspan="2">A&nbsp;&amp;&nbsp;B</th><th>C</th></tr><tr><td>1<br>2<td>x<script>alert(1)</script><td><b>甲</b></table><table><tr><td>T2</td></tr></table></body></html>';
        const { sheets } = await parseXls(enc(html));
        expect(sheets.map(sheet => sheet.rows)).toEqual([[['A & B', '', 'C'], ['1\n2', 'x', '甲']], [['T2']]]);
    });

    it('honours a declared legacy encoding', async () => {
        const bytes = new Uint8Array([...enc('<html><meta charset="gb2312"><table><tr><td>'), 0xd6, 0xd0, 0xce, 0xc4, ...enc('</td></tr></table></html>')]);
        expect((await parseXls(bytes)).sheets[0].rows).toEqual([['中文']]);
    });

    it('reads SpreadsheetML with skipped rows and cells', async () => {
        const xml = '<?xml version="1.0"?><Workbook xmlns:ss="x"><Worksheet ss:Name="Q1"><Table><Row><Cell ss:MergeAcross="1"><Data ss:Type="String">a</Data></Cell><Cell><Data ss:Type="Number">3</Data></Cell></Row><Row ss:Index="3"><Cell ss:Index="2"><Data ss:Type="DateTime">2025-01-02T00:00:00.000</Data></Cell></Row></Table></Worksheet></Workbook>';
        expect((await parseXls(enc(xml))).sheets).toEqual([{ name: 'Q1', truncated: false, rows: [['a', '', '3'], [], ['', '2025-01-02']] }]);
    });

    it('reads tab-separated text and a renamed .xlsx', async () => {
        expect((await parseXls(enc('a\tb\r\n"1 ""q"""\t2'))).sheets[0].rows).toEqual([['a', 'b'], ['1 "q"', '2']]);
        const book = zip({ 'xl/workbook.xml': '<workbook><sheets><sheet name="N"/></sheets></workbook>', 'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c><v>5</v></c></row></sheetData></worksheet>' });
        expect((await parseXls(book)).sheets[0]).toMatchObject({ name: 'N', rows: [['5']] });
    });
});
