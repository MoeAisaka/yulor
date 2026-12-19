/** Text and byte conversions shared by the file parsers. */

/** Decodes with a declared charset; an unknown or missing label means UTF-8. */
export function decodeCharset(bytes: Uint8Array, charset?: string | null): string {
    const label = charset?.trim().toLowerCase();
    if (label) {
        // gb18030 is a superset of both older Chinese labels.
        try { return new TextDecoder(/^(gb2312|gbk|x-gbk)$/.test(label) ? 'gb18030' : label).decode(bytes); } catch { /* Unknown label. */ }
    }
    return new TextDecoder().decode(bytes);
}

/** Decodes a whole file: by its byte-order mark, then as UTF-8, then as GB18030 when it is not valid UTF-8. */
export function decodeTextBytes(bytes: Uint8Array): string {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch { /* Not UTF-8. */ }
    const legacy = new TextDecoder('gb18030').decode(bytes);
    const utf8 = new TextDecoder().decode(bytes);
    // A file cut mid-character, or with one bad byte, is still UTF-8.
    const damage = (text: string) => text.split('\uFFFD').length;
    return damage(legacy) < damage(utf8) ? legacy : utf8;
}

export function base64ToBytes(source: string): Uint8Array {
    const clean = source.replace(/[^A-Za-z0-9+/]/g, '');
    const binary = atob(clean.slice(0, clean.length - (clean.length % 4 === 1 ? 1 : 0)));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
}

export function bytesToBinary(bytes: Uint8Array): string {
    let out = '';
    for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return out;
}

export function binaryToBytes(binary: string): Uint8Array {
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
}

/** `data:` URL for a sandboxed frame, which cannot read the app's `blob:` URLs. */
export function toDataUrl(bytes: Uint8Array, mime: string): string {
    return `data:${mime};base64,${btoa(bytesToBinary(bytes))}`;
}

/** Quoted-printable to bytes. `underscoreIsSpace` is the header (RFC 2047 "Q") variant. */
export function decodeQuotedPrintable(source: string, underscoreIsSpace = false): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < source.length; i += 1) {
        const code = source.charCodeAt(i);
        if (code === 0x3d) {
            const hex = source.slice(i + 1, i + 3);
            if (/^[0-9a-f]{2}$/i.test(hex)) { out.push(parseInt(hex, 16)); i += 2; continue; }
            const soft = /^[ \t]*\r?\n/.exec(source.slice(i + 1, i + 80));
            if (soft) { i += soft[0].length; continue; }
        }
        out.push(underscoreIsSpace && code === 0x5f ? 0x20 : code & 0xff);
    }
    return new Uint8Array(out);
}

/** Joins the folded lines of mail headers, vCards and calendars. */
export function unfoldLines(text: string): string[] {
    const out: string[] = [];
    for (const line of text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)) {
        if (/^[ \t]/.test(line) && out.length) out[out.length - 1] += line.slice(1);
        else out.push(line);
    }
    return out;
}

/** Drops terminal colour and cursor sequences. */
export function stripAnsi(text: string): string {
    // eslint-disable-next-line no-control-regex
    return text.replace(/\u001b(?:\[[0-?]{0,32}[ -/]{0,8}[@-~]|\][^\u0007\u001b]{0,2048}(?:\u0007|\u001b\\)|[@-Z\\-_])/g, '');
}
