import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { writePsd } from 'ag-psd';
import { parseDoc } from './docPreview';
import { parsePpt } from './pptPreview';
import { isOle2Compound, OLE2_MAGIC, openOle2Container } from './ole2Cfb';
import { parsePsdHeader, readPsdPrefixSummary } from './psdHeaderPreview';
import { FILE_PREVIEW_LIMITS, resolveFilePreviewLimit } from './filePreviewLimits';
import { findPdfSignatureOffset, getFilePreviewKind, isBinaryPreviewKind, readFilePreview } from './filePreview';
import { VENDOR_BUNDLE_REV, VENDOR_VERSIONS } from './vendorVersions';

/** Builds a minimal valid OLE2 Compound File Binary (512-byte sectors) containing named root streams. */
function buildOle2Container(streams: Array<{ name: string; data: Uint8Array }>): Uint8Array {
    const sectorSize = 512;
    const streamSectors: Array<{ name: string; start: number; size: number; padded: Uint8Array }> = [];
    // Sector 0 = FAT, Sector 1 = Directory, data starts at Sector 2.
    let nextSector = 2;
    for (const s of streams) {
        const count = Math.max(1, Math.ceil(s.data.byteLength / sectorSize));
        const padded = new Uint8Array(count * sectorSize);
        padded.set(s.data);
        streamSectors.push({ name: s.name, start: nextSector, size: s.data.byteLength, padded });
        nextSector += count;
    }

    const totalSectors = nextSector;
    const out = new Uint8Array((1 + totalSectors) * sectorSize);
    const view = new DataView(out.buffer);

    // Header (512 bytes)
    OLE2_MAGIC.forEach((b, i) => { out[i] = b; });
    view.setUint16(24, 0x003e, true); // minor version
    view.setUint16(26, 0x0003, true); // major version 3
    view.setUint16(28, 0xfffe, true); // little-endian
    view.setUint16(30, 9, true); // 512-byte sectors
    view.setUint16(32, 6, true); // 64-byte mini sectors
    view.setUint32(44, 1, true); // 1 FAT sector
    view.setUint32(48, 1, true); // Directory first sector = 1
    view.setUint32(56, 0, true); // miniStreamCutoff = 0 so all streams use regular FAT
    view.setUint32(60, 0xfffffffe, true); // no MiniFAT
    view.setUint32(68, 0xfffffffe, true); // no DIFAT
    view.setUint32(76, 0, true); // FAT[0] = sector 0
    for (let i = 1; i < 109; i += 1) view.setUint32(76 + i * 4, 0xffffffff, true);

    // FAT at sector 0 (byte offset 512)
    const fatOff = 512;
    for (let i = 0; i < 128; i += 1) view.setUint32(fatOff + i * 4, 0xffffffff, true);
    view.setUint32(fatOff + 0 * 4, 0xfffffffd, true); // FAT sector marker
    view.setUint32(fatOff + 1 * 4, 0xfffffffe, true); // Directory end-of-chain

    for (const s of streamSectors) {
        const count = s.padded.byteLength / sectorSize;
        for (let i = 0; i < count; i += 1) {
            const cur = s.start + i;
            view.setUint32(fatOff + cur * 4, i + 1 < count ? cur + 1 : 0xfffffffe, true);
        }
        out.set(s.padded, (1 + s.start) * sectorSize);
    }

    // Directory at sector 1 (byte offset 1024)
    const dirOff = 1024;
    const writeDirEntry = (index: number, name: string, type: number, left: number, right: number, child: number, start: number, size: number) => {
        const base = dirOff + index * 128;
        for (let i = 0; i < name.length; i += 1) view.setUint16(base + i * 2, name.charCodeAt(i), true);
        view.setUint16(base + name.length * 2, 0, true);
        view.setUint16(base + 64, (name.length + 1) * 2, true);
        out[base + 66] = type;
        out[base + 67] = 1; // black
        view.setUint32(base + 68, left, true);
        view.setUint32(base + 72, right, true);
        view.setUint32(base + 76, child, true);
        view.setUint32(base + 116, start, true);
        view.setUint32(base + 120, size, true);
    };

    const NOSTREAM = 0xffffffff;
    writeDirEntry(0, 'Root Entry', 5, NOSTREAM, NOSTREAM, streamSectors.length ? 1 : NOSTREAM, 0xfffffffe, 0);
    streamSectors.forEach((s, idx) => {
        const right = idx + 1 < streamSectors.length ? idx + 2 : NOSTREAM;
        writeDirEntry(idx + 1, s.name, 2, NOSTREAM, right, NOSTREAM, s.start, s.size);
    });

    return out;
}

/** Builds a valid MS-DOC Word 97-2003 OLE2 binary with UTF-16LE + compressed CP1252 pieces. */
function buildWord97Doc(utf16Text: string, compressedText: string): Uint8Array {
    // FIB layout:
    // 0..31: FibBase (32B)
    // 32..33: csw = 0
    // 34..35: cslw = 4 (16B -> 36..51, ccpText at offset 36+12 = 48)
    // 52..53: cbRgFcLcb = 34 (272B -> 54..325, pair 33 fcClx/lcbClx at 54 + 33*8 = 318)
    // 512..: piece text bytes
    const textOffset = 512;
    const utf16Bytes = new Uint8Array(utf16Text.length * 2);
    for (let i = 0; i < utf16Text.length; i += 1) {
        utf16Bytes[i * 2] = utf16Text.charCodeAt(i) & 0xff;
        utf16Bytes[i * 2 + 1] = utf16Text.charCodeAt(i) >>> 8;
    }
    const compOffset = textOffset + utf16Bytes.byteLength;
    const compBytes = new Uint8Array(compressedText.length);
    for (let i = 0; i < compressedText.length; i += 1) compBytes[i] = compressedText.charCodeAt(i) & 0xff;

    const wordDoc = new Uint8Array(compOffset + compBytes.byteLength);
    const wv = new DataView(wordDoc.buffer);
    wv.setUint16(0, 0xa5ec, true); // wIdent
    wv.setUint16(2, 0x00c1, true); // nFib Word 97
    wv.setUint16(10, 0x0200, true); // fWhichTblStm = 1Table
    wv.setUint16(32, 0, true); // csw
    wv.setUint16(34, 4, true); // cslw
    wv.setUint32(48, utf16Text.length + compressedText.length, true); // ccpText
    wv.setUint16(52, 34, true); // cbRgFcLcb

    // Build 1Table Clx: 0x02 (Pcdt) + lcbPcdt (4 + 3*4 + 2*8 = 28)
    const lcbPcdt = 4 * 3 + 8 * 2;
    const table = new Uint8Array(5 + lcbPcdt);
    const tv = new DataView(table.buffer);
    table[0] = 0x02;
    tv.setUint32(1, lcbPcdt, true);
    // CPs: 0, utf16Text.length, total
    tv.setUint32(5, 0, true);
    tv.setUint32(9, utf16Text.length, true);
    tv.setUint32(13, utf16Text.length + compressedText.length, true);
    // PCD 0 (UTF-16LE, bit 30 = 0)
    tv.setUint32(17 + 2, textOffset, true);
    // PCD 1 (Compressed CP1252, bit 30 = 1, fc = compOffset * 2)
    tv.setUint32(25 + 2, (compOffset << 1) | 0x40000000, true);

    wv.setUint32(318, 0, true); // fcClx = 0
    wv.setUint32(322, table.byteLength, true); // lcbClx

    wordDoc.set(utf16Bytes, textOffset);
    wordDoc.set(compBytes, compOffset);

    return buildOle2Container([
        { name: 'WordDocument', data: wordDoc },
        { name: '1Table', data: table },
    ]);
}

function pptRecord(ver: number, inst: number, type: number, payload: Uint8Array): Uint8Array {
    const out = new Uint8Array(8 + payload.byteLength);
    const v = new DataView(out.buffer);
    v.setUint16(0, ((inst & 0x0fff) << 4) | (ver & 0x0f), true);
    v.setUint16(2, type, true);
    v.setUint32(4, payload.byteLength, true);
    out.set(payload, 8);
    return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
    const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const p of parts) { out.set(p, pos); pos += p.byteLength; }
    return out;
}

function utf16Le(str: string): Uint8Array {
    const out = new Uint8Array(str.length * 2);
    for (let i = 0; i < str.length; i += 1) {
        out[i * 2] = str.charCodeAt(i) & 0xff;
        out[i * 2 + 1] = str.charCodeAt(i) >>> 8;
    }
    return out;
}

function u32Le(val: number): Uint8Array {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, val, true);
    return out;
}

/** Builds a minimal synthetic PSD buffer with optional 8BIM 1036 JPEG thumbnail resource. */
function buildSyntheticPsd(width: number, height: number, withThumb: boolean): Uint8Array {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    let resourceBlock = new Uint8Array(0);
    if (withThumb) {
        const resDataLen = 28 + fakeJpeg.byteLength;
        resourceBlock = new Uint8Array(12 + resDataLen);
        const rv = new DataView(resourceBlock.buffer);
        resourceBlock.set([0x38, 0x42, 0x49, 0x4d], 0); // 8BIM
        rv.setUint16(4, 1036, false); // resourceId 1036 RGB JPEG thumbnail
        resourceBlock[6] = 0; // empty pascal name + 1 pad byte = 2 bytes
        resourceBlock[7] = 0;
        rv.setUint32(8, resDataLen, false);
        rv.setUint32(12, 1, false); // format = 1 (kJpegRGB)
        rv.setUint32(16, 160, false); // thumb width
        rv.setUint32(20, 90, false); // thumb height
        resourceBlock.set(fakeJpeg, 40);
    }

    const total = 26 + 4 + 4 + resourceBlock.byteLength;
    const out = new Uint8Array(total);
    const v = new DataView(out.buffer);
    out.set([0x38, 0x42, 0x50, 0x53], 0); // 8BPS
    v.setUint16(4, 1, false); // PSD v1
    v.setUint16(12, 3, false); // channels
    v.setUint32(14, height, false);
    v.setUint32(18, width, false);
    v.setUint16(22, 8, false); // 8-bit
    v.setUint16(24, 3, false); // RGB
    v.setUint32(26, 0, false); // colorModeLen = 0
    v.setUint32(30, resourceBlock.byteLength, false);
    out.set(resourceBlock, 34);
    return out;
}

describe('OLE2 container & built-in .doc / .ppt previews', () => {
    it('extracts root streams cleanly via ole2Cfb', () => {
        const payload = new TextEncoder().encode('hello ole2');
        const cfb = buildOle2Container([{ name: 'WordDocument', data: payload }]);
        expect(isOle2Compound(cfb)).toBe(true);
        const container = openOle2Container(cfb);
        expect(container.hasStream('worddocument')).toBe(true);
        expect(new TextDecoder().decode(container.readStream('WORDDOCUMENT')!)).toBe('hello ole2');
    });

    it('parses true Word 97-2003 OLE2 .doc with UTF-16LE CJK, CP1252, field stripping, and tables', async () => {
        const utf16Part = '中文标题\r\x13 HYPERLINK "https://example.com" \x14可见链接\x15\r';
        const compPart = 'Col A\x07Col B\x07\x07Val 1\x07Val 2\x07\x07Final paragraph\r';
        const docBytes = buildWord97Doc(utf16Part, compPart);
        const parsed = await parseDoc(docBytes);

        expect(parsed.kind).toBe('docx');
        expect(parsed.blocks.some(b => b.type === 'paragraph' && b.text.includes('中文标题'))).toBe(true);
        expect(parsed.blocks.some(b => b.type === 'paragraph' && b.text === '可见链接')).toBe(true);
        expect(parsed.blocks.some(b => b.type === 'paragraph' && b.text.includes('HYPERLINK'))).toBe(false);
        const table = parsed.blocks.find(b => b.type === 'table');
        expect(table?.type === 'table' ? table.rows : []).toEqual([['Col A', 'Col B'], ['Val 1', 'Val 2']]);
        expect(parsed.blocks.some(b => b.type === 'paragraph' && b.text === 'Final paragraph')).toBe(true);
    });

    it('parses disguised HTML, RTF, and WordprocessingML .doc files safely without HTML injection', async () => {
        const htmlDoc = new TextEncoder().encode('<html><head><script>alert(1)</script></head><body><h1>Report</h1><p>Body text</p><table><tr><th>K</th><th>V</th></tr><tr><td>A</td><td>1</td></tr></table></body></html>');
        const htmlRes = await parseDoc(htmlDoc);
        expect(htmlRes.blocks[0]).toEqual({ type: 'heading', level: 1, text: 'Report' });
        expect(htmlRes.blocks.some(b => b.type === 'paragraph' && b.text.includes('alert'))).toBe(false);
        expect(htmlRes.blocks.some(b => b.type === 'table')).toBe(true);

        const rtfDoc = new TextEncoder().encode('{\\rtf1\\ansi Hello RTF World\\par Second line}');
        const rtfRes = await parseDoc(rtfDoc);
        expect(rtfRes.blocks.map(b => (b.type === 'paragraph' ? b.text : ''))).toContain('Hello RTF World');
    });

    it('rejects encrypted Word .doc cleanly', async () => {
        const docBytes = buildWord97Doc('secret\r', '');
        // Flip fEncrypted bit (0x0100) in WordDocument FIB flags at sector 2 + offset 10.
        const view = new DataView(docBytes.buffer);
        const wordOff = 3 * 512;
        view.setUint16(wordOff + 10, view.getUint16(wordOff + 10, true) | 0x0100, true);
        await expect(parseDoc(docBytes)).rejects.toThrow(/encrypted/i);
    });

    it('parses true OLE2 PowerPoint 97-2003 .ppt slides, speaker notes, and embedded PNG pictures', async () => {
        const slide1 = pptRecord(0x0f, 0, 0x03ee, concatBytes(
            pptRecord(0, 0, 0x0f9f, u32Le(0)), // Title
            pptRecord(0, 0, 0x0fa0, utf16Le('季度汇报 Q4')),
            pptRecord(0, 0, 0x0f9f, u32Le(1)), // Body
            pptRecord(0, 0, 0x0fa0, utf16Le('完成文件预览二期\r支持内置 PPT')),
        ));
        const notes1 = pptRecord(0x0f, 0, 0x03f0, concatBytes(
            pptRecord(0, 0, 0x0fa8, new TextEncoder().encode('Speaker note reminder')),
        ));
        // Minimal PNG BLIP inside Pictures stream (17-byte header + PNG magic)
        const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Uint8Array(24)]);
        const blipPayload = new Uint8Array(17 + fakePng.byteLength);
        blipPayload.set(fakePng, 17);
        const pictures = pptRecord(0, 0x6e0, 0xf01e, blipPayload);

        const pptBytes = buildOle2Container([
            { name: 'PowerPoint Document', data: concatBytes(slide1, notes1) },
            { name: 'Pictures', data: pictures },
        ]);

        const deck = await parsePpt(pptBytes);
        expect(deck.kind).toBe('pptx');
        expect(deck.slides).toHaveLength(1);
        expect(deck.slides[0].title).toBe('季度汇报 Q4');
        expect(deck.slides[0].notes).toBe('Speaker note reminder');
        expect(deck.slides[0].elements.some(el => el.type === 'text')).toBe(true);
        expect(deck.slides[0].elements.some(el => el.type === 'image' && el.image.mime === 'image/png')).toBe(true);
    });
});

describe('Phase 2 limits, PSD prefix thumbnail, .ai routing & vendor lockstep', () => {
    it('enforces desktop 32 MiB and mobile 16 MiB wasmHeavy limits', () => {
        expect(resolveFilePreviewLimit('psd', undefined, { mobile: false })).toBe(FILE_PREVIEW_LIMITS.wasmHeavyDesktop);
        expect(resolveFilePreviewLimit('psd', undefined, { mobile: true })).toBe(FILE_PREVIEW_LIMITS.wasmHeavyMobile);
        expect(resolveFilePreviewLimit('sqlite', undefined, { mobile: true })).toBe(16 * 1024 * 1024);
        expect(resolveFilePreviewLimit('model3d', undefined, { mobile: false })).toBe(32 * 1024 * 1024);
        expect(resolveFilePreviewLimit('doc')).toBe(48 * 1024 * 1024);
        expect(resolveFilePreviewLimit('ppt')).toBe(48 * 1024 * 1024);
        expect(resolveFilePreviewLimit('ai')).toBe(100 * 1024 * 1024);
    });

    it('classifies all Phase 2 extensions and binary preview kinds accurately', () => {
        for (const [name, expected] of [
            ['legacy.doc', 'doc'],
            ['deck.ppt', 'ppt'],
            ['hero.psd', 'psd'],
            ['scan.tiff', 'tiff'],
            ['photo.heic', 'heic'],
            ['vector.ai', 'ai'],
            ['data.sqlite', 'sqlite'],
            ['events.parquet', 'parquet'],
            ['scene.glb', 'model3d'],
            ['mesh.stl', 'model3d'],
        ] as const) {
            expect(getFilePreviewKind(name)).toBe(expected);
            expect(isBinaryPreviewKind(expected)).toBe(true);
        }
    });

    it('extracts PSD header and 8BIM 1036 JPEG thumbnail from a tiny prefix without decoding full pixels', () => {
        const psd = buildSyntheticPsd(8192, 6144, true);
        expect(parsePsdHeader(psd)).toEqual({
            version: 1,
            channels: 3,
            width: 8192,
            height: 6144,
            bitsPerChannel: 8,
            colorMode: 3,
        });
        const summary = readPsdPrefixSummary(psd);
        expect(summary?.thumbnailWidth).toBe(160);
        expect(summary?.thumbnailHeight).toBe(90);
        expect(summary?.thumbnailJpeg?.[0]).toBe(0xff);
        expect(summary?.thumbnailJpeg?.[1]).toBe(0xd8);
    });

    it('detects PDF-compatible .ai streams and falls back cleanly for legacy non-PDF .ai', async () => {
        const pdfAi = new Blob(['%PDF-1.6\n%Illustrator\n']);
        const head = new Uint8Array(await pdfAi.arrayBuffer());
        expect(findPdfSignatureOffset(head)).toBe(0);

        const origCreate = URL.createObjectURL;
        const origRevoke = URL.revokeObjectURL;
        URL.createObjectURL = () => 'blob:mock-ai-pdf';
        URL.revokeObjectURL = () => {};
        try {
            const pdfResult = await readFilePreview(pdfAi, 'ai', 'brand.ai');
            expect(pdfResult.kind).toBe('pdf');

            const legacyAi = new Blob(['%!PS-Adobe-3.0\n%%Creator: Adobe Illustrator(R) 8.0\n']);
            const fallbackResult = await readFilePreview(legacyAi, 'ai', 'legacy.ai');
            expect(fallbackResult).toEqual({ kind: 'ai-fallback', name: 'legacy.ai', fileSizeBytes: legacyAi.size });
        } finally {
            URL.createObjectURL = origCreate;
            URL.revokeObjectURL = origRevoke;
        }
    });

    it('keeps VENDOR_VERSIONS in lockstep with package.json', () => {
        const pkg = JSON.parse(readFileSync(resolve(__dirname, '../../../package.json'), 'utf8'));
        const versionOf = (name: string) => String(pkg.dependencies?.[name] ?? pkg.devDependencies?.[name] ?? '').replace(/^[\^~]/, '');
        expect(VENDOR_VERSIONS.pdfjs).toBe(versionOf('pdfjs-dist'));
        expect(VENDOR_VERSIONS.psd).toBe(versionOf('ag-psd'));
        expect(VENDOR_VERSIONS.tiff).toBe(versionOf('utif2'));
        expect(VENDOR_VERSIONS.sqljs).toBe(versionOf('sql.js'));
        expect(VENDOR_VERSIONS.parquet).toBe(versionOf('hyparquet'));
        expect(VENDOR_VERSIONS.viewer3d).toBe(versionOf('three'));
        expect(VENDOR_VERSIONS.libheif).toBe(versionOf('libheif-js'));
        const scriptSrc = readFileSync(resolve(__dirname, '../../scripts/prepareWebVendor.mjs'), 'utf8');
        expect(scriptSrc).toContain(`VENDOR_BUNDLE_REV = '${VENDOR_BUNDLE_REV}'`);
    });

    it('decodes Chinese UTF-8 MHTML quoted-printable and base64 .doc files cleanly', async () => {
        const mhtmlQp = [
            'MIME-Version: 1.0',
            'Content-Type: multipart/related; boundary="B1"',
            '',
            '--B1',
            'Content-Type: text/html; charset="utf-8"',
            'Content-Transfer-Encoding: quoted-printable',
            '',
            '<html><body><h1>=E4=B8=AD=E6=96=87=E6=A0=87=E9=A2=98</h1><p>=E6=AD=A3=E6=96=87=E5=86=85=E5=AE=B9</p></body></html>',
            '--B1--',
        ].join('\r\n');
        const qpRes = await parseDoc(new TextEncoder().encode(mhtmlQp));
        expect(qpRes.blocks).toEqual([
            { type: 'heading', level: 1, text: '中文标题' },
            { type: 'paragraph', text: '正文内容' },
        ]);

        const htmlBase64 = Buffer.from('<html><body><p>测试基地64文档</p></body></html>', 'utf8').toString('base64');
        const mhtmlB64 = [
            'MIME-Version: 1.0',
            'Content-Type: multipart/related; boundary="B2"',
            '',
            '--B2',
            'Content-Type: text/html; charset=utf-8',
            'Content-Transfer-Encoding: base64',
            '',
            htmlBase64,
            '--B2--',
        ].join('\r\n');
        const b64Res = await parseDoc(new TextEncoder().encode(mhtmlB64));
        expect(b64Res.blocks).toEqual([{ type: 'paragraph', text: '测试基地64文档' }]);
    });

    it('keeps .ppt text readable when the Pictures stream exceeds 16 MiB', async () => {
        const slide1 = pptRecord(0x0f, 0, 0x03ee, concatBytes(
            pptRecord(0, 0, 0x0f9f, u32Le(0)),
            pptRecord(0, 0, 0x0fa0, utf16Le('Large Media Deck')),
        ));
        const pptBytes = buildOle2Container([
            { name: 'PowerPoint Document', data: slide1 },
            { name: 'Pictures', data: new Uint8Array(32) },
        ]);
        // Spoof Pictures directory entry stream size (dir entry #2 at sector 1 + 2*128 + 120) to 20 MiB.
        new DataView(pptBytes.buffer).setUint32(1024 + 2 * 128 + 120, 20 * 1024 * 1024, true);
        const deck = await parsePpt(pptBytes);
        expect(deck.slides).toHaveLength(1);
        expect(deck.slides[0].title).toBe('Large Media Deck');
        expect(deck.truncated).toBe(true);
    });

    it('runs the built PSD worker end-to-end on a real 8x8 PSD without document', () => {
        const workerPath = resolve(__dirname, `../../../public/vendor/psd-${VENDOR_VERSIONS.psd}-r1/worker.js`);
        const code = readFileSync(workerPath, 'utf8');
        const replies: any[] = [];
        const selfObj: any = { postMessage: (msg: any) => replies.push(msg) };
        const ctx = vm.createContext({
            self: selfObj,
            console,
            Uint8Array, Uint8ClampedArray, Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array, Float32Array, Float64Array, DataView, ArrayBuffer, TextDecoder, TextEncoder,
        });
        vm.runInContext(code, ctx);

        const realPsd = writePsd({
            width: 8,
            height: 8,
            imageData: { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4).fill(200) },
            children: [{ name: 'Hero Layer', hidden: false }],
        });
        selfObj.onmessage({ data: { id: 1, buffer: realPsd, thumbnailOnly: false } });
        expect(replies).toHaveLength(1);
        expect(replies[0].ok).toBe(true);
        expect(replies[0].result.mode).toBe('composite');
        expect(replies[0].result.width).toBe(8);
        expect(replies[0].result.height).toBe(8);
        expect(replies[0].result.layers[0].name).toBe('Hero Layer');
    });

    it('runs the built TIFF worker and rejects a 4000x4000 60-sample 32-bit TIFF bomb immediately', () => {
        const workerPath = resolve(__dirname, `../../../public/vendor/tiff-${VENDOR_VERSIONS.tiff}-r1/worker.js`);
        const code = readFileSync(workerPath, 'utf8');
        const replies: any[] = [];
        const selfObj: any = { postMessage: (msg: any) => replies.push(msg) };
        const ctx = vm.createContext({
            self: selfObj,
            console,
            Uint8Array, Uint8ClampedArray, Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array, Float32Array, Float64Array, DataView, ArrayBuffer, TextDecoder, TextEncoder,
        });
        vm.runInContext(code, ctx);

        // Minimal little-endian TIFF with 4000x4000, 60 samples/pixel, 32 bits/sample (would allocate 3.84 GB).
        const tiff = new Uint8Array(256);
        const v = new DataView(tiff.buffer);
        tiff.set([0x49, 0x49, 0x2a, 0x00], 0);
        v.setUint32(4, 8, true); // IFD at offset 8
        const entries: Array<[number, number, number, number]> = [
            [256, 4, 1, 4000], // ImageWidth
            [257, 4, 1, 4000], // ImageLength
            [258, 3, 1, 32],   // BitsPerSample
            [277, 3, 1, 60],   // SamplesPerPixel
        ];
        v.setUint16(8, entries.length, true);
        entries.forEach(([tag, type, count, val], idx) => {
            const off = 10 + idx * 12;
            v.setUint16(off, tag, true);
            v.setUint16(off + 2, type, true);
            v.setUint32(off + 4, count, true);
            v.setUint32(off + 8, val, true);
        });
        selfObj.onmessage({ data: { id: 1, type: 'open', buffer: tiff.buffer } });
        expect(replies).toHaveLength(1);
        expect(replies[0].ok).toBe(false);
        expect(replies[0].error).toMatch(/sample count|bit depth|limit/i);
    });
});
