/**
 * Pictures and files a member sends to the DingTalk robot in single chat or an approved company group.
 *
 * They enter the member's session the same way an attachment uploaded in the web app does: the
 * bytes are encrypted with the session's blob key (`deriveKey(sessionDataKey, 'Happy Blobs',
 * ['session'])`, NaCl secretbox, nonce first), stored at `sessions/<sid>/attachments/<uuid>.enc`,
 * and announced by an encrypted `file` event placed before the user's text message.
 *
 * Safety rules:
 *   - Company groups require a live allowlist check and a stricter format allowlist.
 *   - The download URL comes from DingTalk's API, and is still treated as untrusted: https only,
 *     a DingTalk or Alibaba Cloud storage host, never an IP literal, never a redirect.
 *   - Hard limits on count, per-file size and per-turn size, checked before and after reading.
 *   - File names from the chat never reach a storage path; they are only shown, after cleaning.
 *   - Errors never carry tokens, URLs or response bodies.
 */

import { isUtf8 } from 'node:buffer';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import nacl from 'tweetnacl';
import { VOICE_MAX_AUDIO_BYTES } from 'lmc-wire';
import { DINGTALK_API_BASE, type FetchLike } from './client';

export const DINGTALK_MESSAGE_FILE_DOWNLOAD_URL = `${DINGTALK_API_BASE}/v1.0/robot/messageFiles/download`;
export const BOT_MEDIA_MAX_FILES = 6;
export const BOT_MEDIA_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const BOT_MEDIA_MAX_TURN_BYTES = 30 * 1024 * 1024;
export const BOT_MEDIA_NAME_MAX = 120;
const DOWNLOAD_CODE_MAX = 2_048;
const MEDIA_HOST_SUFFIXES = ['dingtalk.com', 'dingtalkapps.com', 'dingtalk.cn', 'dingtalk.io', 'aliyuncs.com', 'alicdn.com'] as const;

export type BotInboundMedia = {
    kind: 'picture' | 'file';
    downloadCode: string;
    fallbackDownloadCode?: string | null;
    fileName: string | null;
};
export type BotMediaFile = { name: string; mimeType: string; bytes: Uint8Array; image?: { width: number; height: number } };

const object = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const code = (value: unknown): string | null =>
    typeof value === 'string' && value.length > 0 && value.length <= DOWNLOAD_CODE_MAX ? value : null;

/**
 * Downloadable parts of a robot message: a `picture`, a `file`, or the pictures inside a `richText`
 * message. At most `BOT_MEDIA_MAX_FILES`; `truncated` says more were sent than are kept.
 */
export function extractBotInboundMedia(payload: Record<string, unknown>): { media: BotInboundMedia[]; truncated: boolean } {
    const content = object(payload.content);
    const found: BotInboundMedia[] = [];
    if (payload.msgtype === 'picture') {
        const primary = code(content?.downloadCode) ?? code(content?.pictureDownloadCode);
        const secondary = code(content?.pictureDownloadCode);
        if (primary) {
            found.push({
                kind: 'picture',
                downloadCode: primary,
                ...(secondary && secondary !== primary ? { fallbackDownloadCode: secondary } : {}),
                fileName: null,
            });
        }
    } else if (payload.msgtype === 'file') {
        const downloadCode = code(content?.downloadCode);
        if (downloadCode) found.push({ kind: 'file', downloadCode, fileName: typeof content?.fileName === 'string' ? content.fileName : null });
    } else if (payload.msgtype === 'richText') {
        const runs = Array.isArray(content?.richText)
            ? content.richText
            : Array.isArray(payload.richText)
                ? payload.richText
                : null;
        if (runs) {
            for (const run of runs) {
                const item = object(run);
                const isPictureRun = Boolean(item) && (
                    item!.type === 'picture'
                    || item!.type === 'image'
                    || item!.type === 'img'
                    || item!.type === undefined
                );
                if (!isPictureRun || !item) continue;
                const primary = code(item.downloadCode) ?? code(item.pictureDownloadCode);
                const secondary = code(item.pictureDownloadCode);
                if (primary) {
                    found.push({
                        kind: 'picture',
                        downloadCode: primary,
                        ...(secondary && secondary !== primary ? { fallbackDownloadCode: secondary } : {}),
                        fileName: null,
                    });
                }
            }
        }
    }
    return { media: found.slice(0, BOT_MEDIA_MAX_FILES), truncated: found.length > BOT_MEDIA_MAX_FILES };
}

/** Returns the URL when it is a plain https URL on a DingTalk / Alibaba Cloud storage host, otherwise null. */
export function validateDingtalkMediaUrl(url: unknown): string | null {
    if (typeof url !== 'string' || url.length === 0 || url.length > 4_096) return null;
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443') return null;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    // No IP literal in any spelling: bracketed IPv6, dotted IPv4, or a bare number.
    if (host.startsWith('[') || isIP(host) !== 0 || /^[0-9.]+$/.test(host) || /^0x[0-9a-f]+$/.test(host)) return null;
    if (!MEDIA_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) return null;
    return parsed.toString();
}

const EXTENSION_MIME: Record<string, string> = {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
    pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
    doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const MIME_EXTENSION: Record<string, string> = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'application/pdf': 'pdf', 'application/zip': 'zip',
};
const OFFICE_ZIP = new Set(['docx', 'xlsx', 'pptx']);

const extensionOf = (name: string | null | undefined): string => {
    const match = /\.([A-Za-z0-9]{1,8})$/.exec(name ?? '');
    return match ? match[1].toLowerCase() : '';
};
const startsWith = (bytes: Uint8Array, signature: number[], offset = 0): boolean =>
    bytes.length >= offset + signature.length && signature.every((byte, index) => bytes[offset + index] === byte);

/**
 * MIME type from the first bytes of the content. The file name is consulted only where the bytes
 * cannot tell (an Office document is a zip; plain text has no signature), and never overrules them.
 */
export function detectBotMediaMime(bytes: Uint8Array, fileName?: string | null): string {
    const extension = extensionOf(fileName);
    if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
    if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
    if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
    if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
    if (startsWith(bytes, [0x42, 0x4d])) return 'image/bmp';
    if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf';
    if (startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) return 'application/zip'; // empty ZIP
    if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return OFFICE_ZIP.has(extension) ? EXTENSION_MIME[extension] : 'application/zip';
    if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) return ['doc', 'xls', 'ppt'].includes(extension) ? EXTENSION_MIME[extension] : 'application/octet-stream';
    const byName = EXTENSION_MIME[extension];
    // A name that claims a format with a signature, on bytes that do not carry it, is not believed.
    if (byName && (byName.startsWith('text/') || byName === 'application/json')) return byName;
    return 'application/octet-stream';
}

/** Width and height of a PNG, GIF or JPEG, for sizing the inline picture; null for anything else. */
export function readBotImageSize(bytes: Uint8Array, mimeType: string): { width: number; height: number } | null {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let size: { width: number; height: number } | null = null;
    if (mimeType === 'image/png' && bytes.length >= 24) size = { width: view.getUint32(16), height: view.getUint32(20) };
    else if (mimeType === 'image/gif' && bytes.length >= 10) size = { width: view.getUint16(6, true), height: view.getUint16(8, true) };
    else if (mimeType === 'image/jpeg') {
        let offset = 2;
        while (offset + 9 < bytes.length && bytes[offset] === 0xff) {
            const marker = bytes[offset + 1];
            const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
            if (isFrame) {
                size = { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
                break;
            }
            const segLen = view.getUint16(offset + 2);
            if (segLen < 2) break;
            offset += 2 + segLen;
        }
    }
    return size && size.width > 0 && size.height > 0 && size.width <= 65_535 && size.height <= 65_535 ? size : null;
}

/**
 * A display name that is safe to show and to hand to an agent: the last path segment only, no
 * control or path characters, no leading dots, bounded, and with an extension that matches the
 * detected type when the original had none.
 */
export function sanitizeBotMediaFileName(name: string | null | undefined, mimeType: string, index: number): string {
    const base = (name ?? '').normalize('NFKC').split(/[\\/]/).pop() ?? '';
    let clean = base
        .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/[<>:"|?*]/g, '_')
        .replace(/\s+/g, ' ')
        .replace(/^[.\s]+/, '')
        .trim();
    const fallbackExtension = MIME_EXTENSION[mimeType] ?? 'bin';
    if (!clean) clean = `dingtalk-${mimeType.startsWith('image/') ? 'image' : 'file'}-${index + 1}.${fallbackExtension}`;
    else if (!extensionOf(clean) && MIME_EXTENSION[mimeType]) clean = `${clean}.${fallbackExtension}`;
    if (Array.from(clean).length > BOT_MEDIA_NAME_MAX) {
        const extension = extensionOf(clean);
        const stem = Array.from(extension ? clean.slice(0, -(extension.length + 1)) : clean).slice(0, BOT_MEDIA_NAME_MAX - (extension ? extension.length + 1 : 0)).join('');
        clean = extension ? `${stem}.${extension}` : stem;
    }
    return clean;
}

export function safeGroupMedia(file: BotMediaFile) {
    if (!file.bytes.length || file.bytes.length > BOT_MEDIA_MAX_FILE_BYTES) return false;
    const mime = detectBotMediaMime(file.bytes, file.name);
    if (mime !== file.mimeType || EXTENSION_MIME[extensionOf(file.name)] !== mime) return false;
    if (mime.startsWith('image/')) {
        const size = readBotImageSize(file.bytes, mime);
        return !!size && size.width * size.height <= 40_000_000;
    }
    if (mime.startsWith('text/')) {
        try { new TextDecoder('utf-8', { fatal: true }).decode(file.bytes); } catch { return false; }
        return !file.bytes.includes(0);
    }
    // Reject generic ZIPs disguised as Office documents. Inspect only, never unpack chat files.
    if (mime.startsWith('application/vnd.openxmlformats-officedocument.')) {
        const entry = { xlsx: 'xl/workbook.xml', docx: 'word/document.xml', pptx: 'ppt/presentation.xml' }[extensionOf(file.name)];
        const archive = Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength);
        return !!entry && archive.includes('[Content_Types].xml') && archive.includes(entry);
    }
    return mime === 'application/pdf';
}

const nativeTextExtensions = new Set(['md', 'sql', 'txt', 'html', 'htm', 'csv', 'json']);

export function isBotUtf8TextAttachment(bytes: Uint8Array, name: string): boolean {
    return nativeTextExtensions.has(extensionOf(name)) && !bytes.includes(0) && isUtf8(bytes);
}

const officeMainPart: Record<string, string> = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };

/** Inspect directory and local file headers only. A main-part name in the payload is not an Office part. */
function validNativeZip(bytes: Uint8Array, mainPart?: string): boolean {
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // The optional end-of-directory comment has a 16-bit length.
    let end = buf.length - 22;
    const lower = Math.max(0, end - 0xffff);
    while (end >= lower && !(buf.readUInt32LE(end) === 0x06054b50 && end + 22 + buf.readUInt16LE(end + 20) === buf.length)) end--;
    if (end < lower || buf.readUInt32LE(end + 4) !== 0) return false;
    const entries = buf.readUInt16LE(end + 10);
    const directory = buf.readUInt32LE(end + 16);
    if (!entries && directory !== 0) return false;
    if (buf.readUInt16LE(end + 8) !== entries || directory + buf.readUInt32LE(end + 12) !== end) return false;
    let contentTypes = false;
    let main = false;
    let pos = directory;
    for (let i = 0; i < entries; i++) {
        if (pos + 46 > end || buf.readUInt32LE(pos) !== 0x02014b50) return false;
        const nameLength = buf.readUInt16LE(pos + 28);
        const next = pos + 46 + nameLength + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
        const local = buf.readUInt32LE(pos + 42);
        if (!nameLength || next > end || local + 30 > directory || buf.readUInt32LE(local) !== 0x04034b50) return false;
        const data = local + 30 + nameLength + buf.readUInt16LE(local + 28);
        const name = buf.subarray(pos + 46, pos + 46 + nameLength);
        if (buf.readUInt16LE(local + 26) !== nameLength || data + buf.readUInt32LE(pos + 20) > directory
            || !name.equals(buf.subarray(local + 30, local + 30 + nameLength))) return false;
        if (mainPart) {
            const part = name.toString('utf8');
            contentTypes ||= part === '[Content_Types].xml';
            main ||= part === mainPart;
        }
        pos = next;
    }
    return pos === end && (!mainPart || (contentTypes && main));
}

/** Only for Agent publications. Return the cleaned upload name once its actual bytes are accepted. */
export function nativeBotMediaName(file: BotMediaFile): string | null {
    const { bytes } = file;
    if (!bytes.length || bytes.length > BOT_MEDIA_MAX_FILE_BYTES) return null;
    const signature = detectBotMediaMime(bytes);
    const name = sanitizeBotMediaFileName(file.name, signature, 0);
    const ext = extensionOf(name);
    if (nativeTextExtensions.has(ext)) {
        // Short BMP/GIF signatures can also be the first letters of a plain-text report.
        const possibleText = signature === 'application/octet-stream' || signature === 'image/bmp' || signature === 'image/gif';
        return possibleText && isBotUtf8TextAttachment(bytes, name) ? name : null;
    }
    const mime = detectBotMediaMime(bytes, name);
    if (EXTENSION_MIME[ext] !== mime) return null;
    if (ext === 'png' || ext === 'jpg' || ext === 'jpeg') {
        if (bytes.length > 5 * 1024 * 1024 || (ext === 'png' && !startsWith(bytes, [0, 0, 0, 13, 73, 72, 68, 82], 8))) return null;
        const size = readBotImageSize(bytes, mime);
        return size && size.width * size.height <= 40_000_000 ? name : null;
    }
    if (ext === 'doc' || ext === 'xls' || ext === 'ppt') return startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) ? name : null;
    if (ext === 'zip' || OFFICE_ZIP.has(ext)) return validNativeZip(bytes, officeMainPart[ext]) ? name : null;
    return ext === 'pdf' ? name : null;
}

export type BotMediaFailure = 'unsupported' | 'unavailable' | 'too_large' | 'turn_too_large';

/** Fetches one message file. Never throws; a refusal says only why, not where. */
async function downloadOne(deps: { fetch: FetchLike; getAppToken: () => Promise<string>; timeoutMs?: number }, input: {
    downloadCode: string;
    robotCode: string;
    budgetBytes: number;
}): Promise<{ bytes: Uint8Array } | { failure: BotMediaFailure }> {
    const unavailable = { failure: 'unavailable' as const };
    const timeoutMs = deps.timeoutMs ?? 20_000;
    try {
        const token = await deps.getAppToken();
        const lookup = await deps.fetch(DINGTALK_MESSAGE_FILE_DOWNLOAD_URL, {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'x-acs-dingtalk-access-token': token },
            body: JSON.stringify({ downloadCode: input.downloadCode, robotCode: input.robotCode }),
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (lookup.status !== 200) return unavailable;
        const url = validateDingtalkMediaUrl(object(await lookup.json())?.downloadUrl);
        if (!url) return unavailable;
        // No token goes to the storage host: the URL is its own short-lived credential.
        const response = await deps.fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
        if (response.status !== 200 || (!response.body?.getReader && !response.arrayBuffer)) return unavailable;
        const limit = Math.min(BOT_MEDIA_MAX_FILE_BYTES, input.budgetBytes);
        const tooLarge = { failure: (input.budgetBytes < BOT_MEDIA_MAX_FILE_BYTES ? 'turn_too_large' : 'too_large') as BotMediaFailure };
        const declared = Number(response.headers?.get('content-length') ?? '');
        if (Number.isFinite(declared) && declared > BOT_MEDIA_MAX_FILE_BYTES) return { failure: 'too_large' };
        if (Number.isFinite(declared) && declared > limit) return tooLarge;
        let bytes: Uint8Array;
        if (response.body?.getReader) {
            const reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let received = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (!value || value.byteLength === 0) continue;
                    received += value.byteLength;
                    if (received > BOT_MEDIA_MAX_FILE_BYTES) {
                        await reader.cancel?.().catch(() => {});
                        return { failure: 'too_large' };
                    }
                    if (received > limit) {
                        await reader.cancel?.().catch(() => {});
                        return tooLarge;
                    }
                    chunks.push(value);
                }
            } catch {
                await reader.cancel?.().catch(() => {});
                return unavailable;
            }
            bytes = Buffer.concat(chunks);
        } else {
            bytes = new Uint8Array(await response.arrayBuffer!());
        }
        if (bytes.byteLength === 0) return unavailable;
        if (bytes.byteLength > BOT_MEDIA_MAX_FILE_BYTES) return { failure: 'too_large' };
        if (bytes.byteLength > limit) return tooLarge;
        return { bytes };
    } catch {
        return unavailable;
    }
}

/**
 * Downloads the files of one authorized message, one after another, within the per-file and
 * per-turn limits. Files that cannot be fetched are skipped and counted by reason.
 */
export async function downloadBotInboundMedia(deps: { fetch: FetchLike; getAppToken: () => Promise<string>; timeoutMs?: number }, input: {
    media: readonly BotInboundMedia[];
    companyGroup?: boolean;
    robotCode: string;
}): Promise<{ files: BotMediaFile[]; failures: BotMediaFailure[] }> {
    const files: BotMediaFile[] = [];
    const failures: BotMediaFailure[] = [];
    let total = 0;
    if (!input.robotCode) return { files, failures: input.media.map(() => 'unavailable' as const) };
    for (const [index, item] of input.media.slice(0, BOT_MEDIA_MAX_FILES).entries()) {
        const budgetBytes = BOT_MEDIA_MAX_TURN_BYTES - total;
        let result = await downloadOne(deps, { downloadCode: item.downloadCode, robotCode: input.robotCode, budgetBytes });
        if ('failure' in result && result.failure === 'unavailable' && item.fallbackDownloadCode && item.fallbackDownloadCode !== item.downloadCode) {
            result = await downloadOne(deps, { downloadCode: item.fallbackDownloadCode, robotCode: input.robotCode, budgetBytes });
        }
        if ('failure' in result) {
            failures.push(result.failure);
            continue;
        }
        total += result.bytes.byteLength;
        const mimeType = detectBotMediaMime(result.bytes, item.fileName);
        const image = readBotImageSize(result.bytes, mimeType);
        const file = { name: sanitizeBotMediaFileName(item.fileName, mimeType, index), mimeType, bytes: result.bytes, ...(image ? { image } : {}) };
        if (input.companyGroup && (!safeGroupMedia(file) || (item.kind === 'picture' && !mimeType.startsWith('image/')))) {
            failures.push('unsupported');
            continue;
        }
        files.push(file);
    }
    return { files, failures };
}

/**
 * Downloads an admitted DingTalk voice clip strictly in memory within `VOICE_MAX_AUDIO_BYTES`
 * for server Whisper fallback when DingTalk's built-in `recognition` field is empty.
 */
export async function downloadBotInboundAudio(
    deps: { fetch: FetchLike; getAppToken: () => Promise<string>; timeoutMs?: number },
    input: { downloadCode: string; robotCode: string },
): Promise<{ bytes: Uint8Array } | null> {
    if (!input.downloadCode || !input.robotCode) return null;
    const result = await downloadOne(deps, {
        downloadCode: input.downloadCode,
        robotCode: input.robotCode,
        budgetBytes: Math.min(BOT_MEDIA_MAX_FILE_BYTES, VOICE_MAX_AUDIO_BYTES),
    });
    return 'bytes' in result ? result : null;
}

/** What the member is told about files that did not make it; empty when all did. */
export function describeBotMediaFailures(failures: readonly BotMediaFailure[], truncated: boolean): string {
    const notes: string[] = [];
    if (truncated) notes.push(`一条消息最多处理 ${BOT_MEDIA_MAX_FILES} 个附件，其余已忽略`);
    if (failures.includes('unsupported')) notes.push('群聊仅接收可识别的图片、PDF、Office 文档和文本');
    if (failures.includes('too_large')) notes.push('单个附件不能超过 20MB');
    if (failures.includes('turn_too_large')) notes.push('一条消息的附件合计不能超过 30MB');
    if (failures.includes('unavailable')) notes.push('有附件暂时无法从钉钉获取');
    return notes.join('；');
}

// ---------------------------------------------------------------------------------------------
// Session attachment encryption (same derivation and wire format as the web app and the agent)
// ---------------------------------------------------------------------------------------------

/**
 * `deriveKey(sessionDataKey, 'Happy Blobs', ['session'])`: HMAC-SHA512 keyed by
 * `'Happy Blobs Master Seed'` over the data key gives the root; the child is HMAC-SHA512 keyed by
 * the root's chain code over `0x00 || 'session'`, and its first 32 bytes are the blob key.
 */
export function deriveSessionBlobKey(sessionDataKey: Uint8Array): Uint8Array {
    const root = createHmac('sha512', Buffer.from('Happy Blobs Master Seed', 'utf8')).update(sessionDataKey).digest();
    const child = createHmac('sha512', root.subarray(32)).update(Buffer.concat([Buffer.from([0x00]), Buffer.from('session', 'utf8')])).digest();
    const key = new Uint8Array(child.subarray(0, 32));
    root.fill(0);
    child.fill(0);
    return key;
}

/** `nonce (24 bytes) || secretbox(data)`, the layout `decryptBlob` reads on every client. */
export function encryptSessionBlob(data: Uint8Array, blobKey: Uint8Array): Uint8Array {
    const nonce = new Uint8Array(randomBytes(nacl.secretbox.nonceLength));
    const box = nacl.secretbox(data, nonce, blobKey);
    const out = new Uint8Array(nonce.length + box.length);
    out.set(nonce, 0);
    out.set(box, nonce.length);
    return out;
}

/** `sessions/<sid>/attachments/<uuid>.enc`: the name is ours, never the sender's. */
export function newSessionAttachmentRef(sessionId: string): string {
    if (!/^[\w-]{1,191}$/.test(sessionId)) throw new Error('Invalid session id');
    return `sessions/${sessionId}/attachments/${randomUUID()}.enc`;
}

/** The `file` event a client writes after uploading an attachment; `size` is the plaintext size. */
export function buildBotFileRecord(input: { ref: string; file: Pick<BotMediaFile, 'name' | 'mimeType' | 'image'>; size: number; now: number }) {
    return {
        role: 'session' as const,
        content: {
            type: 'session' as const,
            data: {
                id: randomUUID(),
                time: input.now,
                role: 'user' as const,
                ev: {
                    t: 'file' as const,
                    ref: input.ref,
                    name: input.file.name,
                    size: input.size,
                    mimeType: input.file.mimeType,
                    ...(input.file.image ? { image: { width: input.file.image.width, height: input.file.image.height } } : {}),
                },
            },
        },
    };
}
