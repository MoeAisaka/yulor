// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPdfJs, openPdfDocument } from './pdfJsLoader';

const scripts = () => [...document.querySelectorAll('script')];
const ready = (lib: unknown) => {
    (window as any).__yulorPdfJs = lib;
    window.dispatchEvent(new CustomEvent('yulor:pdfjs-ready'));
};

describe('loadPdfJs', () => {
    afterEach(() => {
        delete (window as any).__yulorPdfJs;
        scripts().forEach(node => node.remove());
        vi.useRealTimers();
    });

    it('injects the same-origin module once, for any number of callers', async () => {
        const lib = { getDocument: vi.fn() };
        const both = Promise.all([loadPdfJs(), loadPdfJs()]);
        expect(scripts()).toHaveLength(1);
        expect(scripts()[0].type).toBe('module');
        expect(scripts()[0].getAttribute('src')).toBe('/vendor/pdfjs-6.5.438/loader.js');
        ready(lib);
        expect(await both).toEqual([lib, lib]);
        expect(await loadPdfJs()).toBe(lib);
        expect(scripts()).toHaveLength(1);
    });

    it('recovers after a failed download', async () => {
        delete (window as any).__yulorPdfJs;
        vi.resetModules();
        const fresh = await import('./pdfJsLoader');
        const first = fresh.loadPdfJs();
        scripts()[0].dispatchEvent(new Event('error'));
        await expect(first).rejects.toThrow(/failed to load/);
        expect(scripts()).toHaveLength(0);
        const second = fresh.loadPdfJs();
        ready({ ok: 1 });
        expect(await second).toEqual({ ok: 1 });
    });

    it('times out instead of waiting forever', async () => {
        vi.useFakeTimers();
        vi.resetModules();
        const attempt = (await import('./pdfJsLoader')).loadPdfJs(1000);
        const failed = expect(attempt).rejects.toThrow(/timed out/);
        await vi.advanceTimersByTimeAsync(1000);
        await failed;
        expect(scripts()).toHaveLength(0);
    });

    it('opens documents with the self-hosted character maps and fonts', () => {
        const getDocument = vi.fn();
        openPdfDocument({ getDocument }, { url: 'blob:x' });
        expect(getDocument).toHaveBeenCalledWith({
            url: 'blob:x', cMapUrl: '/vendor/pdfjs-6.5.438/cmaps/', cMapPacked: true, standardFontDataUrl: '/vendor/pdfjs-6.5.438/standard_fonts/', wasmUrl: '/vendor/pdfjs-6.5.438/wasm/', isEvalSupported: false, enableScripting: false,
        });
    });
});
