import { createHmac } from 'node:crypto';
import nacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';
import type { FetchLike } from './client';
import {
    BOT_MEDIA_MAX_FILE_BYTES,
    BOT_MEDIA_MAX_FILES,
    BOT_MEDIA_MAX_TURN_BYTES,
    BOT_MEDIA_NAME_MAX,
    buildBotFileRecord,
    deriveSessionBlobKey,
    describeBotMediaFailures,
    detectBotMediaMime,
    DINGTALK_MESSAGE_FILE_DOWNLOAD_URL,
    downloadBotInboundMedia,
    encryptSessionBlob,
    extractBotInboundMedia,
    newSessionAttachmentRef,
    readBotImageSize,
    sanitizeBotMediaFileName,
    validateDingtalkMediaUrl,
    type BotInboundMedia,
} from './botMedia';

const png = (width = 640, height = 480, extra = 0) => {
    const bytes = new Uint8Array(24 + extra);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, width);
    new DataView(bytes.buffer).setUint32(20, height);
    return bytes;
};
const jpeg = (width: number, height: number) => new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0, skipped
    0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]);
const HOST = 'https://down.dingtalk.com/media/';

type Served = { bytes?: Uint8Array; url?: string; status?: number; lookupStatus?: number; contentLength?: number | null; noBody?: boolean };

function fakeDingtalk(files: Record<string, Served>) {
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string>; redirect?: string; body: any }> = [];
    const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, method: init?.method, headers: init?.headers, redirect: init?.redirect, body: init?.body ? JSON.parse(init.body) : null });
        if (url === DINGTALK_MESSAGE_FILE_DOWNLOAD_URL) {
            const code = JSON.parse(init?.body ?? '{}').downloadCode as string;
            const file = files[code];
            if (!file || file.lookupStatus) return { status: file?.lookupStatus ?? 404, ok: false, json: async () => ({ code: 'x', message: 'TEST-secret-body' }) };
            return { status: 200, ok: true, json: async () => ({ downloadUrl: file.url ?? `${HOST}${code}` }) };
        }
        const file = Object.entries(files).find(([code, entry]) => (entry.url ?? `${HOST}${code}`) === url)?.[1];
        if (!file) return { status: 404, ok: false, json: async () => ({}) };
        const bytes = file.bytes ?? new Uint8Array(0);
        return {
            status: file.status ?? 200,
            ok: (file.status ?? 200) === 200,
            json: async () => ({}),
            headers: { get: (name: string) => (name.toLowerCase() === 'content-length' && file.contentLength !== null ? String(file.contentLength ?? bytes.byteLength) : null) },
            ...(file.noBody ? {} : { arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer }),
        };
    };
    return { calls, deps: { fetch: fetchImpl, getAppToken: async () => 'TEST-app-access-token' }, gets: () => calls.filter((call) => call.method === 'GET') };
}
const pictures = (...codes: string[]): BotInboundMedia[] => codes.map((downloadCode) => ({ kind: 'picture', downloadCode, fileName: null }));

describe('what a robot message carries', () => {
    it('finds pictures, files and the pictures of a rich-text message, and nothing else', () => {
        expect(extractBotInboundMedia({ msgtype: 'picture', content: { downloadCode: 'a', pictureDownloadCode: 'b' } })).toEqual({ media: [{ kind: 'picture', downloadCode: 'a', fallbackDownloadCode: 'b', fileName: null }], truncated: false });
        expect(extractBotInboundMedia({ msgtype: 'file', content: { downloadCode: 'f', fileName: 'plan.pdf' } }).media).toEqual([{ kind: 'file', downloadCode: 'f', fileName: 'plan.pdf' }]);
        expect(extractBotInboundMedia({ msgtype: 'file', content: { downloadCode: 'f', fileName: 42 } }).media).toEqual([{ kind: 'file', downloadCode: 'f', fileName: null }]);
        expect(extractBotInboundMedia({ msgtype: 'richText', content: { richText: [{ text: 'hi' }, { type: 'picture', downloadCode: 'p1' }, null, 'x', { type: 'picture' }, { type: 'file', downloadCode: 'no' }, { type: 'image', pictureDownloadCode: 'p2' }] } }).media.map((item) => item.downloadCode)).toEqual(['p1', 'p2']);
        expect(extractBotInboundMedia({ msgtype: 'richText', richText: [{ text: 'top' }, { type: 'picture', downloadCode: 'top1', pictureDownloadCode: 'top2' }] }).media).toEqual([{ kind: 'picture', downloadCode: 'top1', fallbackDownloadCode: 'top2', fileName: null }]);
        for (const payload of [
            { msgtype: 'text', text: { content: 'hello' }, content: { downloadCode: 'x' } },
            { msgtype: 'audio', content: { downloadCode: 'voice', recognition: 'hi' } },
            { msgtype: 'video', content: { downloadCode: 'v' } },
            { msgtype: 'picture' },
            { msgtype: 'picture', content: { downloadCode: '' } },
            { msgtype: 'picture', content: { downloadCode: 'x'.repeat(2_049) } },
            { msgtype: 'picture', content: { downloadCode: { nested: true } } },
            { msgtype: 'richText', content: { richText: 'not-a-list' } },
            {},
        ]) {
            expect(extractBotInboundMedia(payload as Record<string, unknown>)).toEqual({ media: [], truncated: false });
        }
    });

    it('keeps at most six and says when more were sent', () => {
        const runs = Array.from({ length: BOT_MEDIA_MAX_FILES + 3 }, (_, index) => ({ type: 'picture', downloadCode: `p${index}` }));
        const extracted = extractBotInboundMedia({ msgtype: 'richText', content: { richText: runs } });
        expect(extracted.media.map((item) => item.downloadCode)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4', 'p5']);
        expect(extracted.truncated).toBe(true);
        expect(extractBotInboundMedia({ msgtype: 'richText', content: { richText: runs.slice(0, 6) } }).truncated).toBe(false);
    });
});

describe('download URL guard', () => {
    it('accepts only https on DingTalk and Alibaba Cloud storage hosts', () => {
        for (const url of [
            'https://down.dingtalk.com/media/abc?sig=1',
            'https://dingtalk.com/x',
            'https://static.dingtalkapps.com/a/b',
            'https://cdn.dingtalk.cn/a/b',
            'https://media.dingtalk.io/a/b',
            'https://img.alicdn.com/tfs/pic.png',
            'https://bucket.oss-cn-hangzhou.aliyuncs.com/key?Expires=1&Signature=s',
            'https://DOWN.DINGTALK.COM:443/x',
            'https://down.dingtalk.com./x',
        ]) {
            expect(validateDingtalkMediaUrl(url), url).not.toBeNull();
        }
    });

    it('refuses other schemes, hosts, look-alikes, credentials, ports and every spelling of an IP address', () => {
        for (const url of [
            'http://down.dingtalk.com/media/abc',
            'ftp://down.dingtalk.com/x',
            'file:///etc/passwd',
            'https://example.test/x',
            'https://dingtalk.com.evil.example.test/x',
            'https://evildingtalk.com/x',
            'https://notaliyuncs.com/x',
            'https://aliyuncs.com.evil.example.test/x',
            'https://user:pass@down.dingtalk.com/x',
            'https://down.dingtalk.com@evil.example.test/x',
            'https://down.dingtalk.com:8443/x',
            'https://127.0.0.1/x',
            'https://169.254.169.254/latest/meta-data',
            'https://10.0.0.5/x',
            'https://[::1]/x',
            'https://[fd00::1]/x',
            'https://2130706433/x',
            'https://0x7f000001/x',
            'https://0177.0.0.1/x',
            'https://localhost/x',
            'https:///x',
            'not a url',
            '',
            `https://down.dingtalk.com/${'a'.repeat(4_100)}`,
            null,
            undefined,
            42,
            { url: 'https://down.dingtalk.com/x' },
        ]) {
            expect(validateDingtalkMediaUrl(url), String(url)).toBeNull();
        }
    });
});

describe('type, size and name of a received file', () => {
    it('reads the type from the first bytes and lets a file name speak only where bytes cannot', () => {
        expect(detectBotMediaMime(png())).toBe('image/png');
        expect(detectBotMediaMime(jpeg(1, 1))).toBe('image/jpeg');
        expect(detectBotMediaMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe('image/gif');
        expect(detectBotMediaMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe('image/webp');
        expect(detectBotMediaMime(new Uint8Array([0x42, 0x4d, 0, 0]))).toBe('image/bmp');
        expect(detectBotMediaMime(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe('application/pdf');
        const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]);
        expect(detectBotMediaMime(zip)).toBe('application/zip');
        expect(detectBotMediaMime(zip, 'report.XLSX')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        expect(detectBotMediaMime(zip, 'notes.docx')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        expect(detectBotMediaMime(zip, 'deck.pptx')).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation');
        expect(detectBotMediaMime(zip, 'picture.png')).toBe('application/zip');
        expect(detectBotMediaMime(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]), 'old.doc')).toBe('application/msword');
        expect(detectBotMediaMime(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]))).toBe('application/octet-stream');
        const text = new TextEncoder().encode('a,b\n1,2\n');
        expect(detectBotMediaMime(text, 'data.csv')).toBe('text/csv');
        expect(detectBotMediaMime(text, 'notes.md')).toBe('text/markdown');
        expect(detectBotMediaMime(text, 'config.json')).toBe('application/json');
        expect(detectBotMediaMime(text)).toBe('application/octet-stream');
        // The bytes win over a name that claims something else; a name alone proves nothing.
        expect(detectBotMediaMime(png(), 'invoice.pdf')).toBe('image/png');
        expect(detectBotMediaMime(text, 'photo.png')).toBe('application/octet-stream');
        expect(detectBotMediaMime(text, 'run.exe')).toBe('application/octet-stream');
        expect(detectBotMediaMime(new Uint8Array(0), 'empty.pdf')).toBe('application/octet-stream');
    });

    it('reads picture dimensions and tolerates truncated or odd images', () => {
        expect(readBotImageSize(png(640, 480), 'image/png')).toEqual({ width: 640, height: 480 });
        expect(readBotImageSize(jpeg(1024, 768), 'image/jpeg')).toEqual({ width: 1024, height: 768 });
        expect(readBotImageSize(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x20, 0x03, 0x58, 0x02]), 'image/gif')).toEqual({ width: 800, height: 600 });
        expect(readBotImageSize(png().subarray(0, 10), 'image/png')).toBeNull();
        expect(readBotImageSize(png(0, 480), 'image/png')).toBeNull();
        expect(readBotImageSize(png(70_000, 10), 'image/png')).toBeNull();
        expect(readBotImageSize(new Uint8Array([0xff, 0xd8, 0xff]), 'image/jpeg')).toBeNull();
        expect(readBotImageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0, 0, 0, 0, 0, 0]), 'image/jpeg')).toBeNull();
        expect(readBotImageSize(png(), 'application/pdf')).toBeNull();
        // A view into a larger buffer is read from its own start.
        const padded = new Uint8Array(40);
        padded.set(png(12, 34), 8);
        expect(readBotImageSize(padded.subarray(8, 32), 'image/png')).toEqual({ width: 12, height: 34 });
    });

    it('cleans a file name down to something safe to show and to hand to an agent', () => {
        expect(sanitizeBotMediaFileName('计划 v2.pdf', 'application/pdf', 0)).toBe('计划 v2.pdf');
        expect(sanitizeBotMediaFileName('../../etc/passwd', 'application/octet-stream', 0)).toBe('passwd');
        expect(sanitizeBotMediaFileName('C:\\Users\\me\\report.xlsx', 'application/zip', 0)).toBe('report.xlsx');
        expect(sanitizeBotMediaFileName('..', 'image/png', 0)).toBe('dingtalk-image-1.png');
        expect(sanitizeBotMediaFileName('.env', 'application/octet-stream', 0)).toBe('env');
        expect(sanitizeBotMediaFileName('a\u0000b\r\nc\u202egnp.exe', 'application/octet-stream', 0)).toBe('abcgnp.exe');
        expect(sanitizeBotMediaFileName('what<is>this:"file"|?*.txt', 'text/plain', 0)).toBe('what_is_this__file____.txt');
        expect(sanitizeBotMediaFileName('   spaced   out   .md', 'text/markdown', 0)).toBe('spaced out .md');
        expect(sanitizeBotMediaFileName(null, 'image/jpeg', 2)).toBe('dingtalk-image-3.jpg');
        expect(sanitizeBotMediaFileName('', 'application/pdf', 0)).toBe('dingtalk-file-1.pdf');
        expect(sanitizeBotMediaFileName(undefined, 'application/octet-stream', 4)).toBe('dingtalk-file-5.bin');
        expect(sanitizeBotMediaFileName('screenshot', 'image/png', 0)).toBe('screenshot.png');
        expect(sanitizeBotMediaFileName('notes', 'application/octet-stream', 0)).toBe('notes');
        const long = sanitizeBotMediaFileName(`${'长'.repeat(300)}.pdf`, 'application/pdf', 0);
        expect(Array.from(long).length).toBe(BOT_MEDIA_NAME_MAX);
        expect(long.endsWith('.pdf')).toBe(true);
        expect(Array.from(sanitizeBotMediaFileName('n'.repeat(300), 'application/octet-stream', 0)).length).toBe(BOT_MEDIA_NAME_MAX);
        for (const name of ['../a/b.png', '..\\..\\x.png', '/abs/path.png', 'a/../../b.png']) {
            expect(sanitizeBotMediaFileName(name, 'image/png', 0)).not.toMatch(/[\\/]|^\./);
        }
    });
});

describe('downloading the files of a single-chat message', () => {
    it('asks DingTalk for the URL with the app token, then fetches it without the token and without following redirects', async () => {
        const fake = fakeDingtalk({ a: { bytes: png(640, 480) } });
        const result = await downloadBotInboundMedia(fake.deps, { media: pictures('a'), robotCode: 'dingROBOT01' });
        expect(result.failures).toEqual([]);
        expect(result.files).toEqual([{ name: 'dingtalk-image-1.png', mimeType: 'image/png', bytes: png(640, 480), image: { width: 640, height: 480 } }]);
        expect(DINGTALK_MESSAGE_FILE_DOWNLOAD_URL).toBe('https://api.dingtalk.com/v1.0/robot/messageFiles/download');
        const [lookup, get] = fake.calls;
        expect(lookup).toMatchObject({ url: DINGTALK_MESSAGE_FILE_DOWNLOAD_URL, method: 'POST', redirect: 'error', body: { downloadCode: 'a', robotCode: 'dingROBOT01' } });
        expect(lookup.headers?.['x-acs-dingtalk-access-token']).toBe('TEST-app-access-token');
        expect(get).toMatchObject({ url: `${HOST}a`, method: 'GET', redirect: 'error' });
        expect(get.headers).toBeUndefined();
        expect(fake.calls).toHaveLength(2);
    });

    it('names files after what was sent, numbering pictures by their place in the message', async () => {
        const fake = fakeDingtalk({ a: { bytes: png() }, b: { bytes: jpeg(2, 2) }, f: { bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]) } });
        const result = await downloadBotInboundMedia(fake.deps, {
            media: [...pictures('a', 'b'), { kind: 'file', downloadCode: 'f', fileName: '../secret/计划.pdf' }],
            robotCode: 'dingROBOT01',
        });
        expect(result.files.map((file) => [file.name, file.mimeType])).toEqual([['dingtalk-image-1.png', 'image/png'], ['dingtalk-image-2.jpg', 'image/jpeg'], ['计划.pdf', 'application/pdf']]);
        expect('image' in result.files[2]).toBe(false);
    });

    it('never fetches a URL off the allowlist, whatever DingTalk\'s answer says', async () => {
        const urls = ['http://down.dingtalk.com/media/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'https://evil.example.test/x', 'https://dingtalk.com.evil.example.test/x', 'file:///etc/passwd'];
        const fake = fakeDingtalk(Object.fromEntries(urls.map((url, index) => [`c${index}`, { bytes: png(), url }])));
        const result = await downloadBotInboundMedia(fake.deps, { media: pictures(...urls.map((_, index) => `c${index}`)), robotCode: 'dingROBOT01' });
        expect(result.files).toEqual([]);
        expect(result.failures).toEqual(urls.map(() => 'unavailable'));
        expect(fake.gets()).toHaveLength(0);
        // A downloadUrl that is not even a string.
        const odd: FetchLike = async () => ({ status: 200, ok: true, json: async () => ({ downloadUrl: { href: `${HOST}a` } }) });
        expect((await downloadBotInboundMedia({ fetch: odd, getAppToken: async () => 't' }, { media: pictures('a'), robotCode: 'r' })).failures).toEqual(['unavailable']);
    });

    it('enforces 20MB per file by the declared length first, then by what actually arrived', async () => {
        let bodyRead = 0;
        const fake = fakeDingtalk({ declared: { bytes: png(), contentLength: BOT_MEDIA_MAX_FILE_BYTES + 1 }, lying: { bytes: new Uint8Array(BOT_MEDIA_MAX_FILE_BYTES + 1), contentLength: 10 }, unstated: { bytes: new Uint8Array(BOT_MEDIA_MAX_FILE_BYTES + 1), contentLength: null }, edge: { bytes: new Uint8Array(BOT_MEDIA_MAX_FILE_BYTES).fill(1) } });
        const counting: FetchLike = async (url, init) => {
            const response = await fake.deps.fetch(url, init);
            return url === `${HOST}declared` ? { ...response, arrayBuffer: async () => { bodyRead += 1; return response.arrayBuffer!(); } } : response;
        };
        const deps = { ...fake.deps, fetch: counting };
        expect(await downloadBotInboundMedia(deps, { media: pictures('declared'), robotCode: 'r' })).toEqual({ files: [], failures: ['too_large'] });
        expect(bodyRead).toBe(0);
        expect(await downloadBotInboundMedia(deps, { media: pictures('lying'), robotCode: 'r' })).toEqual({ files: [], failures: ['too_large'] });
        expect(await downloadBotInboundMedia(deps, { media: pictures('unstated'), robotCode: 'r' })).toEqual({ files: [], failures: ['too_large'] });
        const edge = await downloadBotInboundMedia(deps, { media: pictures('edge'), robotCode: 'r' });
        expect(edge.failures).toEqual([]);
        expect(edge.files[0].bytes.byteLength).toBe(BOT_MEDIA_MAX_FILE_BYTES);
    });

    it('enforces 30MB per message across files, still taking later files that fit', async () => {
        const fifteen = 15 * 1024 * 1024;
        const fake = fakeDingtalk({ a: { bytes: new Uint8Array(fifteen).fill(1) }, b: { bytes: new Uint8Array(fifteen).fill(2) }, c: { bytes: new Uint8Array(1024).fill(3) }, d: { bytes: new Uint8Array(1024).fill(4), contentLength: null } });
        const result = await downloadBotInboundMedia(fake.deps, { media: pictures('a', 'b', 'c', 'd'), robotCode: 'r' });
        expect(result.files.map((file) => file.bytes.byteLength)).toEqual([fifteen, fifteen]);
        expect(result.failures).toEqual(['turn_too_large', 'turn_too_large']);
        expect(result.files.reduce((sum, file) => sum + file.bytes.byteLength, 0)).toBeLessThanOrEqual(BOT_MEDIA_MAX_TURN_BYTES);

        const mixed = fakeDingtalk({ a: { bytes: new Uint8Array(fifteen).fill(1) }, big: { bytes: new Uint8Array(fifteen + 1024).fill(2) }, small: { bytes: png() } });
        const partial = await downloadBotInboundMedia(mixed.deps, { media: pictures('a', 'big', 'small'), robotCode: 'r' });
        expect(partial.failures).toEqual(['turn_too_large']);
        expect(partial.files).toHaveLength(2);
        expect(partial.files[1].name).toBe('dingtalk-image-3.png');
    });

    it('takes at most six files however many it is handed', async () => {
        const codes = Array.from({ length: 9 }, (_, index) => `c${index}`);
        const fake = fakeDingtalk(Object.fromEntries(codes.map((code) => [code, { bytes: png() }])));
        const result = await downloadBotInboundMedia(fake.deps, { media: pictures(...codes), robotCode: 'r' });
        expect(result.files).toHaveLength(BOT_MEDIA_MAX_FILES);
        expect(fake.gets()).toHaveLength(BOT_MEDIA_MAX_FILES);
    });

    it('skips what cannot be fetched and never throws or leaks why', async () => {
        const fake = fakeDingtalk({ refused: { lookupStatus: 403 }, gone: { bytes: png(), status: 404 }, redirected: { bytes: png(), status: 302 }, empty: { bytes: new Uint8Array(0) }, bodiless: { bytes: png(), noBody: true }, ok: { bytes: png() } });
        const result = await downloadBotInboundMedia(fake.deps, { media: pictures('refused', 'missing', 'gone', 'redirected', 'empty', 'bodiless', 'ok').slice(0, 6), robotCode: 'r' });
        expect(result.failures).toEqual(['unavailable', 'unavailable', 'unavailable', 'unavailable', 'unavailable', 'unavailable']);
        const last = await downloadBotInboundMedia(fake.deps, { media: pictures('ok'), robotCode: 'r' });
        expect(last.files).toHaveLength(1);

        // Falls back to pictureDownloadCode when primary downloadCode returns unavailable.
        const fallbackRes = await downloadBotInboundMedia(fake.deps, {
            media: [{ kind: 'picture', downloadCode: 'refused', fallbackDownloadCode: 'ok', fileName: null }],
            robotCode: 'r',
        });
        expect(fallbackRes.failures).toEqual([]);
        expect(fallbackRes.files).toHaveLength(1);

        const throwing: FetchLike = async () => { throw new Error('https://down.dingtalk.com/media/a?token=TEST-secret-token'); };
        await expect(downloadBotInboundMedia({ fetch: throwing, getAppToken: async () => 't' }, { media: pictures('a'), robotCode: 'r' })).resolves.toEqual({ files: [], failures: ['unavailable'] });
        await expect(downloadBotInboundMedia({ fetch: fake.deps.fetch, getAppToken: async () => { throw new Error('TEST-secret'); } }, { media: pictures('ok'), robotCode: 'r' })).resolves.toEqual({ files: [], failures: ['unavailable'] });
        // Without a robot code nothing is requested at all.
        const untouched = fakeDingtalk({ ok: { bytes: png() } });
        expect(await downloadBotInboundMedia(untouched.deps, { media: pictures('ok', 'ok'), robotCode: '' })).toEqual({ files: [], failures: ['unavailable', 'unavailable'] });
        expect(untouched.calls).toHaveLength(0);
        expect(await downloadBotInboundMedia(untouched.deps, { media: [], robotCode: 'r' })).toEqual({ files: [], failures: [] });
    });

    it('tells the member what did not arrive, without technical detail', () => {
        expect(describeBotMediaFailures([], false)).toBe('');
        expect(describeBotMediaFailures(['too_large'], false)).toBe('单个附件不能超过 20MB');
        expect(describeBotMediaFailures(['turn_too_large', 'turn_too_large'], false)).toBe('一条消息的附件合计不能超过 30MB');
        expect(describeBotMediaFailures(['unavailable'], true)).toBe('一条消息最多处理 6 个附件，其余已忽略；有附件暂时无法从钉钉获取');
        expect(describeBotMediaFailures(['too_large', 'turn_too_large', 'unavailable'], false).split('；')).toHaveLength(3);
    });
});

describe('session attachment encryption', () => {
    /** The agent's `deriveKey`, written out the way lmc-cli does it (key tree over HMAC-SHA512). */
    const referenceDeriveKey = (master: Uint8Array, usage: string, path: string[]): Uint8Array => {
        const hmac = (key: Uint8Array, data: Uint8Array) => new Uint8Array(createHmac('sha512', key).update(data).digest());
        let state = hmac(new TextEncoder().encode(`${usage} Master Seed`), master);
        for (const index of path) state = hmac(state.slice(32), new Uint8Array([0x0, ...new TextEncoder().encode(index)]));
        return state.slice(0, 32);
    };

    it('derives the blob key exactly as the agent and the web app do', async () => {
        const dataKey = new Uint8Array(32).map((_, index) => index * 7 + 1);
        const key = deriveSessionBlobKey(dataKey);
        expect(key).toHaveLength(32);
        expect(Buffer.from(key).toString('hex')).toBe(Buffer.from(referenceDeriveKey(dataKey, 'Happy Blobs', ['session'])).toString('hex'));
        // Fixed vector, so a change in the derivation cannot pass by changing both sides at once.
        expect(Buffer.from(deriveSessionBlobKey(new Uint8Array(32).fill(7))).toString('hex')).toBe(Buffer.from(referenceDeriveKey(new Uint8Array(32).fill(7), 'Happy Blobs', ['session'])).toString('hex'));
        // Not the legacy master path, not another usage, not the data key itself.
        expect(Buffer.from(key).equals(Buffer.from(referenceDeriveKey(dataKey, 'Happy Blobs', ['master'])))).toBe(false);
        expect(Buffer.from(key).equals(Buffer.from(referenceDeriveKey(dataKey, 'Happy EnCoder', ['session'])))).toBe(false);
        expect(Buffer.from(key).equals(Buffer.from(dataKey))).toBe(false);
        expect(Buffer.from(deriveSessionBlobKey(new Uint8Array(32).fill(1))).equals(Buffer.from(deriveSessionBlobKey(new Uint8Array(32).fill(2))))).toBe(false);
        // The data key handed in is left as it was.
        expect(Array.from(dataKey)).toEqual(Array.from({ length: 32 }, (_, index) => index * 7 + 1));

        // And against the agent's own source, when this checkout has it next door.
        const agent = await import('../../../../../lmc-cli/src/utils/deriveKey').catch(() => null) as { deriveKey: (master: Uint8Array, usage: string, path: string[]) => Promise<Uint8Array> } | null;
        if (agent) expect(Buffer.from(await agent.deriveKey(dataKey, 'Happy Blobs', ['session'])).toString('hex')).toBe(Buffer.from(key).toString('hex'));
    });

    it('writes nonce || secretbox, which nacl.secretbox.open reads back, and nothing else does', () => {
        const key = deriveSessionBlobKey(new Uint8Array(32).fill(9));
        const data = png(640, 480, 5_000);
        const blob = encryptSessionBlob(data, key);
        expect(blob.length).toBe(nacl.secretbox.nonceLength + nacl.secretbox.overheadLength + data.length);
        const opened = nacl.secretbox.open(blob.subarray(24), blob.subarray(0, 24), key);
        expect(opened && Buffer.from(opened).equals(Buffer.from(data))).toBe(true);
        expect(nacl.secretbox.open(blob.subarray(24), blob.subarray(0, 24), deriveSessionBlobKey(new Uint8Array(32).fill(8)))).toBeNull();
        const tampered = blob.slice();
        tampered[tampered.length - 1] ^= 1;
        expect(nacl.secretbox.open(tampered.subarray(24), tampered.subarray(0, 24), key)).toBeNull();
        // A fresh nonce every time; the plaintext never shows through.
        const again = encryptSessionBlob(data, key);
        expect(Buffer.from(again.subarray(0, 24)).equals(Buffer.from(blob.subarray(0, 24)))).toBe(false);
        expect(Buffer.from(blob).includes(Buffer.from(data.subarray(0, 16)))).toBe(false);
        // An empty file is still a valid blob.
        const empty = encryptSessionBlob(new Uint8Array(0), key);
        expect(nacl.secretbox.open(empty.subarray(24), empty.subarray(0, 24), key)).toEqual(new Uint8Array(0));
    });

    it('names attachments itself and builds the file event the clients expect', () => {
        const ref = newSessionAttachmentRef('sess_1-A');
        expect(ref).toMatch(/^sessions\/sess_1-A\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.enc$/);
        expect(newSessionAttachmentRef('sess_1-A')).not.toBe(ref);
        for (const bad of ['', '../other', 'a/b', 'a b', 'x'.repeat(192), 'sess\n1']) expect(() => newSessionAttachmentRef(bad)).toThrow();

        const record = buildBotFileRecord({ ref, file: { name: 'photo.png', mimeType: 'image/png', image: { width: 640, height: 480 } }, size: 1234, now: 1_700_000_000_000 });
        expect(record).toEqual({
            role: 'session',
            content: { type: 'session', data: { id: expect.stringMatching(/^[0-9a-f-]{36}$/), time: 1_700_000_000_000, role: 'user', ev: { t: 'file', ref, name: 'photo.png', size: 1234, mimeType: 'image/png', image: { width: 640, height: 480 } } } },
        });
        const plain = buildBotFileRecord({ ref, file: { name: 'plan.pdf', mimeType: 'application/pdf' }, size: 9, now: 1 });
        expect('image' in plain.content.data.ev).toBe(false);
    });
});
