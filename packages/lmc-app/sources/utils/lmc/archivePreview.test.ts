import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { ARCHIVE_LIMITS, buildArchiveTree, gunzip, listTar, parseArchive } from './archivePreview';
import { zip } from './zipFixture';

const enc = (text: string) => new TextEncoder().encode(text);

/** Minimal TAR writer. */
function tar(entries: { name: string; body?: Uint8Array; type?: string; prefix?: string; size?: number }[], end = true): Uint8Array {
    const blocks: Uint8Array[] = [];
    for (const { name, body = new Uint8Array(), type = '0', prefix = '', size = body.length } of entries) {
        const header = new Uint8Array(512);
        header.set(enc(name).subarray(0, 100));
        header.set(enc(`${size.toString(8).padStart(11, '0')}\0`), 124);
        header[156] = type.charCodeAt(0);
        header.set(enc('ustar\x0000'), 257);
        header.set(enc(prefix), 345);
        header.fill(32, 148, 156);
        header.set(enc(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `), 148);
        const padded = new Uint8Array(Math.ceil(body.length / 512) * 512);
        padded.set(body);
        blocks.push(header, padded);
    }
    if (end) blocks.push(new Uint8Array(1024));
    const out = new Uint8Array(blocks.reduce((sum, block) => sum + block.length, 0));
    let offset = 0;
    for (const block of blocks) { out.set(block, offset); offset += block.length; }
    return out;
}
const pax = (key: string, value: string) => {
    let length = key.length + enc(value).length + 3;
    while (String(length).length + key.length + enc(value).length + 3 !== length) length = String(length).length + key.length + enc(value).length + 3;
    return enc(`${length} ${key}=${value}\n`);
};

describe('parseArchive', () => {
    it('lists a ZIP without unpacking it and extracts one entry at a time', async () => {
        const archive = await parseArchive(zip({ 'docs/': '', 'docs/a.txt': 'hello', 'b.json': '{}' }), 'x.zip');
        expect(archive).toMatchObject({ format: 'zip', truncated: false });
        expect(archive.entries).toEqual([{ path: 'docs/', size: 0, isDirectory: true }, { path: 'docs/a.txt', size: 5, isDirectory: false }, { path: 'b.json', size: 2, isDirectory: false }]);
        expect(new TextDecoder().decode(await archive.extract('docs/a.txt'))).toBe('hello');
        await expect(archive.extract('nope')).rejects.toThrow();
    });

    it('names GBK entries from older Windows tools', async () => {
        const bytes = zip({ 'XXXX.txt': 'a' });
        for (let i = 0; i + 4 <= bytes.length; i += 1) if ([0, 1, 2, 3].every(j => bytes[i + j] === 0x58)) bytes.set([0xd6, 0xd0, 0xce, 0xc4], i);
        const archive = await parseArchive(bytes, 'x.zip');
        expect(archive.entries[0].path).toBe('中文.txt');
        expect(await archive.extract('中文.txt')).toHaveLength(1);
    });

    it('refuses to extract a ZIP entry that lies about its size', async () => {
        const archive = await parseArchive(zip({ 'bomb.txt': new Uint8Array(ARCHIVE_LIMITS.maxEntryBytes + 10) }, { lieSize: 10 }), 'x.zip');
        await expect(archive.extract('bomb.txt')).rejects.toThrow(/expands too far/);
    });

    it('reads TAR with prefixes, PAX and GNU long names, and never follows links', async () => {
        const long = `${'d/'.repeat(80)}file.txt`;
        const archive = await parseArchive(gzipSync(tar([
            { name: 'dir/', type: '5' }, { name: 'a.txt', prefix: 'pre/fix', body: enc('A') },
            { name: 'pax', type: 'x', body: pax('path', '文档/长名.txt') }, { name: 'short', body: enc('B') },
            { name: '././@LongLink', type: 'L', body: enc(`${long}\0`) }, { name: 'cut', body: enc('C') },
            { name: 'link', type: '2' }, { name: 'dev', type: '3' },
        ])), 'x.tar.gz');
        expect(archive.format).toBe('tar');
        expect(archive.entries.map(entry => [entry.path, entry.blocked])).toEqual([['dir/', undefined], ['pre/fix/a.txt', undefined], ['文档/长名.txt', undefined], [long, undefined], ['link', 'link'], ['dev', 'device']]);
        expect(new TextDecoder().decode(await archive.extract('文档/长名.txt'))).toBe('B');
        await expect(archive.extract('link')).rejects.toThrow();
    });

    it('treats a plain .gz as one file', async () => {
        const archive = await parseArchive(gzipSync(enc('line')), 'logs/app.log.gz');
        expect(archive).toMatchObject({ format: 'gzip', entries: [{ path: 'app.log', size: 4 }] });
        expect(new TextDecoder().decode(await archive.extract('app.log'))).toBe('line');
    });

    it('stops a gzip bomb at the cap and reports damaged files', async () => {
        const bomb = gzipSync(new Uint8Array(ARCHIVE_LIMITS.maxUnpackedBytes + 1));
        expect(bomb.length).toBeLessThan(100_000);
        expect(await parseArchive(bomb, 'x.gz')).toMatchObject({ problem: 'tooLarge', entries: [] });
        await expect(gunzip(gzipSync(new Uint8Array(100)), 50)).rejects.toThrow(/too far/);
        expect(await parseArchive(gzipSync(enc('x')).subarray(0, 12), 'x.gz')).toMatchObject({ problem: 'damaged' });
        expect(await parseArchive(enc('z'.repeat(600)), 'x.tar')).toMatchObject({ problem: 'damaged' });
    });

    it('caps TAR entries and marks files cut off at the end', () => {
        const many = tar(Array.from({ length: ARCHIVE_LIMITS.maxEntries + 5 }, (_, i) => ({ name: `f${i}` })));
        expect(listTar(many)).toMatchObject({ truncated: true });
        expect(listTar(many).entries).toHaveLength(ARCHIVE_LIMITS.maxEntries);
        expect(listTar(tar([{ name: 'big', size: 5000 }], false)).truncated).toBe(true);
    });
});

describe('buildArchiveTree', () => {
    it('creates implied folders, sums sizes and sorts folders first', () => {
        const root = buildArchiveTree([{ path: 'z.txt', size: 1, isDirectory: false }, { path: 'a/b/c.txt', size: 2, isDirectory: false }, { path: 'a/f10', size: 3, isDirectory: false }, { path: 'a/f2', size: 4, isDirectory: false }, { path: '../up.txt', size: 0, isDirectory: false }]);
        expect(root).toMatchObject({ files: 5, size: 10 });
        expect(root.children.map(node => node.name)).toEqual(['..', 'a', 'z.txt']);
        expect(root.children[1]).toMatchObject({ files: 3, size: 9 });
        expect(root.children[1].children.map(node => node.name)).toEqual(['b', 'f2', 'f10']);
    });
});
