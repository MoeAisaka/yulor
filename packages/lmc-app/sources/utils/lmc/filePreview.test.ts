import { describe, it, expect } from 'vitest';
import { getFilePreviewKind, isBinaryPreviewKind, looksLikeSvg, parseJsonPreview, readFilePreview, resolveMediaMime } from './filePreview';

describe('getFilePreviewKind', () => {
    it('classifies the v2.8.0 rich kinds', () => {
        expect(getFilePreviewKind('report.xlsx')).toBe('xlsx');
        expect(getFilePreviewKind('x', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('docx');
        expect(getFilePreviewKind('logo.svg')).toBe('svg');
        expect(getFilePreviewKind('clip.mp3')).toBe('audio');
        expect(getFilePreviewKind('clip', 'audio/x-wav')).toBe('audio');
        expect(getFilePreviewKind('demo.webm')).toBe('video');
        expect(getFilePreviewKind('data.json')).toBe('json');
        expect(getFilePreviewKind('events.jsonl')).toBe('json');
    });

    it('keeps existing kinds stable', () => {
        expect(getFilePreviewKind('a.png')).toBe('image');
        expect(getFilePreviewKind('a.pdf')).toBe('pdf');
        expect(getFilePreviewKind('a.html')).toBe('html');
        expect(getFilePreviewKind('a.csv')).toBe('csv');
        expect(getFilePreviewKind('a.ts')).toBe('text');
        expect(getFilePreviewKind('a.zip')).toBeNull();
    });

    it('marks byte-based kinds', () => {
        expect(['svg', 'audio', 'video', 'xlsx', 'docx', 'image', 'pdf'].every(k => isBinaryPreviewKind(k as never))).toBe(true);
        expect(isBinaryPreviewKind('json')).toBe(false);
        expect(isBinaryPreviewKind(null)).toBe(false);
    });
});

describe('readFilePreview', () => {
    it('serves SVG only as an image/svg+xml blob URL and rejects non-SVG content', async () => {
        const ok = await readFilePreview(new Blob(['<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'], { type: 'text/html' }), 'svg', 'a.svg', 'text/html');
        expect(ok.kind).toBe('svg');
        expect('url' in ok && ok.url.startsWith('blob:')).toBe(true);
        expect('mime' in ok && ok.mime).toBe('image/svg+xml');
        await expect(readFilePreview(new Blob(['<html><script>x</script></html>']), 'svg', 'a.svg')).rejects.toThrow(/Invalid SVG/);
        // ReDoS guard: 60 repeated comments without <svg must finish in linear time.
        const t0 = Date.now();
        expect(looksLikeSvg('<!---->'.repeat(60) + '<div>not svg</div>')).toBe(false);
        expect(looksLikeSvg('\uFEFF<?xml version="1.0"?><!-- a --><!-- b --><!DOCTYPE svg><svg/>')).toBe(true);
        expect(Date.now() - t0).toBeLessThan(200);
    });

    it('validates media MIME types', async () => {
        const audio = await readFilePreview(new Blob([new Uint8Array([1, 2])]), 'audio', 'a.mp3', 'text/html');
        expect('mime' in audio && audio.mime).toBe('audio/mpeg');
        await expect(readFilePreview(new Blob(['x']), 'video', 'a.mp3')).rejects.toThrow();
        expect(resolveMediaMime('a.bin', 'text/html')).toBeUndefined();
    });

    it('parses JSON and JSON Lines with a raw fallback', async () => {
        const json = await readFilePreview(new Blob(['{"a":[1,2]}']), 'json', 'a.json');
        expect(json).toMatchObject({ kind: 'json', valid: true, value: { a: [1, 2] }, lines: false });
        const lines = await readFilePreview(new Blob(['{"a":1}\n\n{"b":2}\n']), 'json', 'a.jsonl');
        expect(lines).toMatchObject({ valid: true, lines: true, value: [{ a: 1 }, { b: 2 }] });
        expect(parseJsonPreview('{oops', false)).toEqual({ value: undefined, valid: false });
    });
});
