import { sniffImageMime } from './officeMedia';
import { base64ToBytes, binaryToBytes, bytesToBinary, decodeCharset, decodeQuotedPrintable, decodeTextBytes, toDataUrl } from './textBytes';

/** Read-only mail preview. Remote pictures are never fetched; pictures sent with the mail are inlined. */
export interface MailAttachment { name: string; mime: string; bytes: Uint8Array }
export interface MailDocument { subject: string; from: string; to: string; cc: string; date: string; text: string; html: string; attachments: MailAttachment[]; truncated: boolean }

const MAX_PARTS = 500;
const MAX_DEPTH = 20;
const MAX_INLINE_BYTES = 12 * 1024 * 1024;

type Headers = Map<string, string>;
interface Part { headers: Headers; type: string; params: Map<string, string>; body: string; parts: Part[] }

/** `=?charset?B|Q?text?=`. Neighbouring words join before decoding: one character may be split between them. */
export function decodeMimeWords(source: string): string {
    const words = /=\?([^?\s]{1,60})\?([bq])\?([^?]*)\?=/gi;
    let out = '';
    let last = 0;
    let pending: { charset: string; chunks: Uint8Array[] } | null = null;
    const flush = () => {
        if (!pending) return;
        const total = new Uint8Array(pending.chunks.reduce((sum, chunk) => sum + chunk.length, 0));
        let offset = 0;
        for (const chunk of pending.chunks) { total.set(chunk, offset); offset += chunk.length; }
        out += decodeCharset(total, pending.charset);
        pending = null;
    };
    for (let match = words.exec(source); match; match = words.exec(source)) {
        const between = source.slice(last, match.index);
        if (between.trim() || !pending) { flush(); out += between; }
        const charset = match[1].split('*')[0].toLowerCase();
        let bytes: Uint8Array;
        try { bytes = match[2].toLowerCase() === 'b' ? base64ToBytes(match[3]) : decodeQuotedPrintable(match[3], true); } catch { bytes = binaryToBytes(match[3]); }
        if (pending && (pending as { charset: string }).charset !== charset) flush();
        pending ??= { charset, chunks: [] };
        (pending as { chunks: Uint8Array[] }).chunks.push(bytes);
        last = match.index + match[0].length;
    }
    flush();
    return out + source.slice(last);
}

function splitHeaders(source: string): { headers: Headers; body: string } {
    const headers: Headers = new Map();
    const blank = /\r?\n\r?\n/.exec(source);
    // A part may start with its blank line, meaning it has no headers at all.
    const bare = /^\r?\n/.exec(source);
    const head = bare ? '' : blank ? source.slice(0, blank.index) : source;
    const body = bare ? source.slice(bare[0].length) : blank ? source.slice(blank.index + blank[0].length) : '';
    let name = '';
    for (const line of head.split(/\r?\n/)) {
        if (/^[ \t]/.test(line) && name) { headers.set(name, `${headers.get(name)} ${line.trim()}`); continue; }
        const colon = line.indexOf(':');
        if (colon <= 0) continue;
        name = line.slice(0, colon).trim().toLowerCase();
        if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
        else name = '';
    }
    return { headers, body };
}

/** Header text: encoded words, or raw UTF-8/GBK bytes from senders that skip the encoding. */
const headerText = (value: string | undefined) => {
    if (!value) return '';
    // eslint-disable-next-line no-control-regex
    return decodeMimeWords(/[\u0080-\u00ff]/.test(value) ? decodeTextBytes(binaryToBytes(value)) : value).replace(/[\u0000-\u001f]+/g, ' ').trim();
};

/** `type; name="x"; name*0*=utf-8''…` with RFC 2231 continuations joined. */
export function parseParameters(value: string): { type: string; params: Map<string, string> } {
    // Capped: the pattern retries on unbalanced quotes.
    const [type = '', ...rest] = value.slice(0, 8192).match(/(?:[^;"]|"(?:\\.|[^"\\])*")+/g) ?? [];
    const params = new Map<string, string>();
    const pieces = new Map<string, { index: number; text: string; encoded: boolean }[]>();
    for (const item of rest) {
        const equals = item.indexOf('=');
        if (equals < 0) continue;
        const raw = item.slice(equals + 1).trim();
        const text = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
        const key = /^([^*]+)(?:\*(\d+))?(\*)?$/.exec(item.slice(0, equals).trim().toLowerCase());
        if (!key) continue;
        if (!key[2] && !key[3]) { params.set(key[1], text); continue; }
        const list = pieces.get(key[1]) ?? [];
        list.push({ index: Number(key[2] ?? 0), text, encoded: Boolean(key[3]) });
        pieces.set(key[1], list);
    }
    for (const [key, list] of pieces) {
        list.sort((a, b) => a.index - b.index);
        const charset = list[0].encoded ? /^([^']*)'[^']*'/.exec(list[0].text) : null;
        const joined = list.map((piece, i) => (i === 0 && charset ? piece.text.slice(charset[0].length) : piece.text)).join('');
        const binary = list.some(piece => piece.encoded) ? joined.replace(/%([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16))) : joined;
        // Already decoded text goes under `name*`; plain values still hold raw bytes.
        if (charset) params.set(`${key}*`, decodeCharset(binaryToBytes(binary), charset[1]));
        else params.set(key, binary);
    }
    return { type: type.trim().toLowerCase(), params };
}

function parsePart(source: string, budget: { left: number }, depth: number): Part {
    const { headers, body } = splitHeaders(source);
    const { type, params } = parseParameters(headers.get('content-type') ?? 'text/plain');
    const part: Part = { headers, type: type || 'text/plain', params, body, parts: [] };
    const boundary = params.get('boundary');
    if (!part.type.startsWith('multipart/') || !boundary || depth >= MAX_DEPTH) return part;
    const marker = `--${boundary}`;
    let start = -1;
    let pos = body.startsWith(marker) ? 0 : body.indexOf(`\n${marker}`);
    while (pos >= 0) {
        const at = body[pos] === '\n' ? pos + 1 : pos;
        if (start >= 0) {
            if (budget.left <= 0) break;
            budget.left -= 1;
            part.parts.push(parsePart(body.slice(start, pos).replace(/\r$/, ''), budget, depth + 1));
        }
        if (body.startsWith('--', at + marker.length)) { start = -1; break; }
        const lineEnd = body.indexOf('\n', at + marker.length);
        if (lineEnd < 0) { start = -1; break; }
        start = lineEnd + 1;
        // The next marker may follow at once, so look again from this line's end.
        pos = body.indexOf(`\n${marker}`, lineEnd);
    }
    // Cut-off mail: the last part has no closing marker.
    if (start >= 0 && budget.left > 0) part.parts.push(parsePart(body.slice(start), budget, depth + 1));
    return part;
}

function partBytes(part: Part): Uint8Array {
    const encoding = (part.headers.get('content-transfer-encoding') ?? '').trim().toLowerCase();
    try {
        if (encoding === 'base64') return base64ToBytes(part.body);
    } catch { /* Damaged encoding: keep the raw text. */ }
    return encoding === 'quoted-printable' ? decodeQuotedPrintable(part.body) : binaryToBytes(part.body);
}

export function parseMail(source: Uint8Array | string): MailDocument {
    // One character per byte keeps every part's original encoding intact.
    const binary = bytesToBinary(typeof source === 'string' ? new TextEncoder().encode(source) : source).replace(/^(?:\u00ef\u00bb\u00bf)?(?:From [^\n]*\n)?/, '');
    const budget = { left: MAX_PARTS };
    const root = parsePart(binary, budget, 0);
    const mail: MailDocument = {
        subject: headerText(root.headers.get('subject')), from: headerText(root.headers.get('from')), to: headerText(root.headers.get('to')), cc: headerText(root.headers.get('cc')),
        date: headerText(root.headers.get('date')), text: '', html: '', attachments: [], truncated: false,
    };
    const related = new Map<string, { bytes: Uint8Array; mime: string }>();
    const visit = (part: Part) => {
        if (part.parts.length) { part.parts.forEach(visit); return; }
        if (part.type.startsWith('multipart/')) return;
        const disposition = parseParameters(part.headers.get('content-disposition') ?? '');
        const name = disposition.params.get('filename*') ?? part.params.get('name*') ?? headerText(disposition.params.get('filename') ?? part.params.get('name'));
        const isBody = (part.type === 'text/plain' || part.type === 'text/html') && disposition.type !== 'attachment' && !name;
        const bytes = partBytes(part);
        if (isBody) {
            const charset = part.params.get('charset');
            const text = charset ? decodeCharset(bytes, charset) : decodeTextBytes(bytes);
            if (part.type === 'text/html') mail.html += text;
            else mail.text += (mail.text ? '\n' : '') + text;
            return;
        }
        const id = part.headers.get('content-id')?.replace(/^<|>$/g, '');
        const image = sniffImageMime(bytes);
        if (id && image) related.set(id, { bytes, mime: image });
        if (id && image && disposition.type !== 'attachment' && root.type !== 'multipart/mixed' && !name) return;
        mail.attachments.push({ name: name || (part.type === 'message/rfc822' ? 'message.eml' : 'attachment'), mime: part.type, bytes });
    };
    visit(root);
    mail.truncated = budget.left <= 0;
    if (mail.html && related.size) {
        let used = 0;
        mail.html = mail.html.replace(/(["'(])cid:([^"')\s>]{1,400})/gi, (match, before: string, id: string) => {
            let key = id;
            try { key = decodeURIComponent(id); } catch { /* Use it as written. */ }
            const found = related.get(key);
            if (!found || used + found.bytes.length > MAX_INLINE_BYTES) return match;
            used += found.bytes.length;
            return before + toDataUrl(found.bytes, found.mime);
        });
    }
    return mail;
}
