import { deflateRawSync } from 'node:zlib';

/** Test helper. Minimal ZIP writer for fixtures (method 8 unless `stored`). */
export function zip(files: Record<string, string | Uint8Array>, opts: { stored?: boolean; lieSize?: number } = {}): Uint8Array {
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
