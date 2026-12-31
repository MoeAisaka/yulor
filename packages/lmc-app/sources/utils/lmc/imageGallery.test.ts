import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { base64Bytes, downloadImage, GalleryPlace, MAX_IMAGE_DOWNLOAD_BYTES, sniffImageType, useGalleryImage, type GalleryMessage } from './imageGallery';

const native = vi.hoisted(() => ({ files: new Map<string, Uint8Array>(), grow: 0, writes: 0, shared: [] as string[], fetch: vi.fn() }));
vi.mock('expo-file-system', () => {
    class File {
        uri: string;
        constructor(...parts: string[]) { this.uri = parts.join('/'); }
        get exists() { return native.files.has(this.uri); }
        get size() { return native.files.get(this.uri)?.length ?? 0; }
        create() { native.files.set(this.uri, new Uint8Array(0)); }
        write(content: string) { native.writes++; native.files.set(this.uri, Buffer.concat([Buffer.from(content, 'base64'), Buffer.alloc(native.grow)])); }
        copy(to: File) { native.files.set(to.uri, native.files.get(this.uri)!); }
        move(to: File) { this.copy(to); this.delete(); this.uri = to.uri; }
        delete() { native.files.delete(this.uri); }
        open() {
            return { readBytes: (n: number) => native.files.get(this.uri)!.slice(0, n), writeBytes: (bytes: Uint8Array) => { native.files.set(this.uri, Buffer.concat([native.files.get(this.uri)!, bytes])); }, close: () => {} };
        }
    }
    return { File, Paths: { cache: 'cache' } };
});
vi.mock('expo-sharing', () => ({ shareAsync: async (uri: string) => { native.shared.push(uri + ':' + native.files.get(uri)!.length); } }));
vi.mock('expo/fetch', () => ({ fetch: native.fetch }));

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82];
const HTML = [...Buffer.from('<!doctype html><title>Sign in</title>')];
/** Answers in pieces and counts how many were asked for. */
function answer(type: string | null, chunks: number[][] | (() => Uint8Array | null), headers: Record<string, string> = {}) {
    const seen = { pulled: 0, cancelled: false };
    const queue = Array.isArray(chunks) ? chunks.map((chunk) => Uint8Array.from(chunk)) : null;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            const next = queue ? queue.shift() ?? null : (chunks as () => Uint8Array | null)();
            if (next) { seen.pulled++; controller.enqueue(next); } else controller.close();
        },
        cancel() { seen.cancelled = true; },
    }, { highWaterMark: 0 });
    return { seen, response: { ok: true, headers: new Headers({ ...(type ? { 'content-type': type } : {}), ...headers }), body } };
}

describe('what counts as a picture', () => {
    it('goes by the bytes', () => {
        const of = (text: string) => sniffImageType(Uint8Array.from([...text].map((c) => c.charCodeAt(0))));
        expect([sniffImageType(Uint8Array.from(PNG)), of('\xff\xd8\xff\xe0'), of('GIF89a'), of('RIFF\0\0\0\0WEBPVP8 '), of('\0\0\0\x20ftypavif'), of('\0\0\0\x20ftypheic'), of('BM\x10\0\0\0\0\0\0\0')])
            .toEqual(['png', 'jpeg', 'gif', 'webp', 'avif', 'heic', 'bmp']);
        expect([of('<!doctype html>'), of('<svg xmlns="">'), of('BMW is a car maker'), of('')]).toEqual([null, null, null, null]);
    });
});

describe('downloading in a browser', () => {
    const fetchMock = vi.fn();
    const anchor = { href: '', download: '', click: vi.fn() };
    let blobs: Blob[];
    beforeEach(() => {
        vi.clearAllMocks();
        blobs = [];
        vi.stubGlobal('fetch', fetchMock);
        vi.stubGlobal('document', { createElement: () => anchor });
        vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => { blobs.push(blob as Blob); return 'blob:x'; });
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
    const get = (uri = 'https://host.example/a.png', label = 'My shot.webp') => downloadImage({ uri, label });

    it('saves under the format the bytes have, whatever the name said', async () => {
        fetchMock.mockResolvedValue(answer('image/jpeg', [PNG.slice(0, 5), PNG.slice(5)]).response);
        await get();
        expect([anchor.download, blobs[0].type, blobs[0].size, anchor.click.mock.calls.length]).toEqual(['My shot.png', 'image/png', PNG.length, 1]);
        expect(fetchMock).toHaveBeenCalledWith('https://host.example/a.png', { credentials: 'omit', referrerPolicy: 'no-referrer' });
    });

    it.each([['text/html; charset=utf-8', HTML], ['image/png', HTML], [null, HTML], ['text/html', PNG], ['image/svg+xml', PNG], ['image/png', []], ['image/png', [0x89, 0x50]]])('refuses %s that is not a picture', async (type, bytes) => {
        fetchMock.mockResolvedValue(answer(type, [bytes]).response);
        await expect(get()).rejects.toThrow('Not an image');
        expect(anchor.click).not.toHaveBeenCalled();
    });

    it('stops at the limit instead of reading on, and at once when the size is announced', async () => {
        let first = true;
        const endless = answer('image/png', () => { const chunk = new Uint8Array(8 * 1024 * 1024); if (first) chunk.set(PNG); first = false; return chunk; });
        fetchMock.mockResolvedValueOnce(endless.response);
        await expect(get()).rejects.toThrow('too large');
        expect(endless.seen).toEqual({ pulled: 5, cancelled: true });
        const announced = answer('image/png', [PNG], { 'content-length': String(MAX_IMAGE_DOWNLOAD_BYTES + 1) });
        fetchMock.mockResolvedValueOnce(announced.response);
        await expect(get()).rejects.toThrow('too large');
        expect(announced.seen.pulled).toBe(0);
        await expect(get('data:image/png;base64,' + 'A'.repeat(MAX_IMAGE_DOWNLOAD_BYTES * 1.4))).rejects.toThrow('too large');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('reads a body without a stream only when its size was announced and allowed', async () => {
        const blob = vi.fn(async () => new Blob([Uint8Array.from(PNG)]));
        const whole = (headers: Record<string, string>) => ({ ok: true, headers: new Headers({ 'content-type': 'image/png', ...headers }), body: null, blob });
        for (const length of [null, '', '0', '-5', 'many', '1e3', '16, 16', String(MAX_IMAGE_DOWNLOAD_BYTES + 1)]) {
            fetchMock.mockResolvedValueOnce(whole(length === null ? {} : { 'content-length': length }));
            await expect(get()).rejects.toThrow(/size unknown|too large/);
        }
        expect(blob).not.toHaveBeenCalled();
        fetchMock.mockResolvedValueOnce(whole({ 'content-length': String(PNG.length) }));
        await get();
        expect([blob.mock.calls.length, anchor.click.mock.calls.length]).toEqual([1, 1]);
        blob.mockResolvedValueOnce({ size: MAX_IMAGE_DOWNLOAD_BYTES + 1 } as Blob);
        fetchMock.mockResolvedValueOnce(whole({ 'content-length': '16' }));
        await expect(get()).rejects.toThrow('too large');
    });

    it('fetches once for presses in a row, and again afterwards, also after a failure', async () => {
        fetchMock.mockImplementation(async () => answer('image/png', [PNG]).response);
        await Promise.all([get(), get(), get()]);
        expect([fetchMock.mock.calls.length, anchor.click.mock.calls.length]).toEqual([1, 1]);
        fetchMock.mockRejectedValueOnce(new Error('offline'));
        await expect(get()).rejects.toThrow('offline');
        await get();
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('never follows an address that is not a picture’s', async () => {
        await expect(get('javascript:alert(1)')).rejects.toThrow('Unsupported');
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('downloading on a phone', () => {
    beforeEach(() => { vi.clearAllMocks(); native.files.clear(); native.shared.length = 0; native.grow = 0; native.writes = 0; });

    it('streams straight into a file, shares it and leaves nothing behind', async () => {
        native.fetch.mockResolvedValue(answer('image/png', [PNG.slice(0, 4), PNG.slice(4)]).response);
        await downloadImage({ uri: 'https://host.example/a', label: 'Shot' });
        expect(native.shared).toEqual([expect.stringMatching(/^cache\/\d+-Shot\.png:16$/)]);
        expect(native.files.size).toBe(0);
    });

    it('writes an inline picture without a request', async () => {
        await downloadImage({ uri: 'data:image/png;base64,' + Buffer.from(PNG).toString('base64'), label: 'Shot' });
        expect([native.shared.length, native.files.size, native.fetch.mock.calls.length]).toEqual([1, 0, 0]);
    });

    it('works out the exact size of base64', () => {
        for (const text of ['', 'a', 'ab', 'abc', 'abcd', 'abcde']) expect(base64Bytes(Buffer.from(text).toString('base64'))).toBe(text.length);
        expect(base64Bytes(Buffer.from('ab').toString('base64url'))).toBe(2);
    });

    it('takes an inline picture of exactly the limit and not one byte more', async () => {
        const inline = (size: number) => { const bytes = Buffer.alloc(size); bytes.set(PNG); return 'data:image/png;base64,' + bytes.toString('base64'); };
        await downloadImage({ uri: inline(MAX_IMAGE_DOWNLOAD_BYTES), label: 'Shot' });
        expect(native.shared).toEqual([expect.stringMatching(new RegExp(`:${MAX_IMAGE_DOWNLOAD_BYTES}$`))]);
        await expect(downloadImage({ uri: inline(MAX_IMAGE_DOWNLOAD_BYTES + 1), label: 'Shot' })).rejects.toThrow('too large');
        // Turned away by the arithmetic alone, before anything reached the disk.
        expect([native.shared.length, native.files.size, native.writes]).toEqual([1, 0, 1]);
    });

    it('trusts the size on disk over the one worked out, and cleans up', async () => {
        native.grow = MAX_IMAGE_DOWNLOAD_BYTES;
        await expect(downloadImage({ uri: 'data:image/png;base64,' + Buffer.from(PNG).toString('base64'), label: 'Shot' })).rejects.toThrow('too large');
        expect([native.shared.length, native.files.size]).toEqual([0, 0]);
    });

    it('leaves nothing behind when the answer is a web page', async () => {
        native.fetch.mockResolvedValue(answer('image/png', [HTML]).response);
        await expect(downloadImage({ uri: 'https://host.example/a', label: 'Shot' })).rejects.toThrow('Not an image');
        expect([native.shared.length, native.files.size]).toEqual([0, 0]);
    });
});

describe('gallery order', () => {
    let root: any;
    const galleries: Record<string, ReturnType<typeof useGalleryImage>> = {};
    function Picture({ name, uri = name, sessionId = 's' }: { name: string; uri?: string; sessionId?: string }) {
        galleries[name] = useGalleryImage(sessionId, uri, name);
        return null;
    }
    const h = React.createElement;
    const at = (index: number | number[], child: React.ReactNode) => h(GalleryPlace, { at: index, key: String(index) }, child);
    const message = (id: string, createdAt: number, children: React.ReactNode, serverSeq?: number) => h(GalleryPlace, { key: id, message: { id, createdAt, serverSeq } as GalleryMessage }, children);
    const draw = (children: React.ReactNode) => act(() => { const tree = h(React.Fragment, null, children); if (root) root.update(tree); else root = create(tree); });
    const labels = (name: string) => galleries[name]()[0].map((image) => image.label);
    beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
    afterEach(() => { act(() => root?.unmount()); root = undefined; vi.unstubAllGlobals(); });

    it('reads by message and place, not by when a picture was mounted', () => {
        const newer = message('b', 2, [at(2, h(Picture, { name: 'b2' })), at(0, at([1, 0], h(Picture, { name: 'b0' })))]);
        draw([newer]);
        // Scrolling back mounts the older message last.
        draw([newer, message('a', 1, [at(10, h(Picture, { name: 'a10' })), at(9, h(Picture, { name: 'a9' }))])]);
        expect(labels('b2')).toEqual(['a9', 'a10', 'b0', 'b2']);
        expect(['a9', 'a10', 'b0', 'b2'].map((name) => galleries[name]()[1])).toEqual([0, 1, 2, 3]);
    });

    it('follows the server’s order over device clocks', () => {
        draw([message('late', 1, h(Picture, { name: 'second' }), 8), message('early', 9, h(Picture, { name: 'first' }), 7)]);
        expect(labels('first')).toEqual(['first', 'second']);
    });

    it('tells copies of the same picture apart', () => {
        draw([message('b', 2, h(Picture, { name: 'copy', uri: 'same' })), message('a', 1, h(Picture, { name: 'original', uri: 'same' })), message('c', 3, h(Picture, { name: 'other', sessionId: 'elsewhere' }))]);
        expect([galleries.original()[1], galleries.copy()[1], labels('copy')]).toEqual([0, 1, ['original', 'copy']]);
        expect(labels('other')).toEqual(['other']);
    });

    it('counts a conversation shown in two panes once', () => {
        draw([h(React.Fragment, { key: 1 }, message('a', 1, h(Picture, { name: 'left', uri: 'same' }))), h(React.Fragment, { key: 2 }, message('a', 1, h(Picture, { name: 'right', uri: 'same' })))]);
        expect([galleries.left()[0].length, galleries.left()[1], galleries.right()[1]]).toEqual([1, 0, 0]);
    });
});
