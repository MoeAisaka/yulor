import UTIF from 'utif2';

const MAX_PAGES = 50;
const MAX_DIMENSION = 4096;
const MAX_PIXELS = 16_000_000;
const MAX_SAMPLES_PER_PIXEL = 4;
const MAX_BITS_PER_SAMPLE = 16;
const MAX_DECODED_BYTES = 64 * 1024 * 1024; // 64 MiB hard cap before allocation

let cachedBuffer = null;
let cachedIfds = [];

function isTiffMagic(bytes) {
    if (bytes.byteLength < 4) return false;
    const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
    const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
    return le || be;
}

function pageMeta(ifd) {
    const width = Number(ifd.width || (Array.isArray(ifd.t256) ? ifd.t256[0] : 0) || 0);
    const height = Number(ifd.height || (Array.isArray(ifd.t257) ? ifd.t257[0] : 0) || 0);
    const rawSamples = Array.isArray(ifd.t277) ? ifd.t277[0] : ifd.t277;
    const samples = rawSamples === undefined ? 1 : Number(rawSamples);
    const rawBits = Array.isArray(ifd.t258) ? ifd.t258 : (ifd.t258 !== undefined ? [ifd.t258] : [8]);
    const bitsList = rawBits.map((v) => Number(v));
    const maxBits = bitsList.length ? Math.max(...bitsList) : 8;
    const bitsPerPixel = bitsList.length >= samples
        ? bitsList.slice(0, samples).reduce((sum, b) => sum + (Number.isFinite(b) ? b : 8), 0)
        : samples * maxBits;
    return { width, height, samples, maxBits, bitsPerPixel };
}

function assertSafePageBudget(meta) {
    const { width, height, samples, maxBits, bitsPerPixel } = meta;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new Error('Invalid TIFF dimensions');
    }
    if (width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
        throw new Error(`TIFF page exceeds ${MAX_DIMENSION}x${MAX_DIMENSION} limit (${width}x${height})`);
    }
    if (!Number.isFinite(samples) || samples < 1 || samples > MAX_SAMPLES_PER_PIXEL) {
        throw new Error(`TIFF page has unsupported sample count (${samples})`);
    }
    if (!Number.isFinite(maxBits) || maxBits < 1 || maxBits > MAX_BITS_PER_SAMPLE) {
        throw new Error(`TIFF page has unsupported bit depth (${maxBits}-bit)`);
    }
    const rawDecodedBytes = Math.ceil((width * height * Math.max(bitsPerPixel, samples * maxBits)) / 8);
    const rgbaBytes = width * height * 4;
    if (rawDecodedBytes > MAX_DECODED_BYTES || rgbaBytes > MAX_DECODED_BYTES) {
        throw new Error(`TIFF page decoded memory exceeds safe 64 MiB limit`);
    }
}

function renderPage(pageIndex) {
    const ifd = cachedIfds[pageIndex];
    if (!ifd || !cachedBuffer) throw new Error('TIFF page out of range');
    const pre = pageMeta(ifd);
    assertSafePageBudget(pre);
    UTIF.decodeImage(cachedBuffer, ifd);
    const width = Number(ifd.width || pre.width);
    const height = Number(ifd.height || pre.height);
    assertSafePageBudget({ ...pre, width, height });
    const rgba = UTIF.toRGBA8(ifd);
    if (rgba.byteLength > MAX_DECODED_BYTES) {
        throw new Error('TIFF output exceeds safe 64 MiB limit');
    }
    const copy = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength).slice();
    return { width, height, rgba: copy.buffer };
}

self.onmessage = (event) => {
    const { id, type, buffer, pageIndex } = event.data || {};
    try {
        if (type === 'open') {
            const bytes = new Uint8Array(buffer);
            if (!isTiffMagic(bytes)) throw new Error('Not a TIFF image');
            const ifds = UTIF.decode(buffer);
            if (!ifds || !ifds.length) throw new Error('No pages found in TIFF');
            cachedBuffer = buffer;
            cachedIfds = ifds.slice(0, MAX_PAGES);
            const first = renderPage(0);
            self.postMessage({
                id,
                ok: true,
                result: {
                    pageCount: cachedIfds.length,
                    truncatedPages: ifds.length > MAX_PAGES,
                    pageIndex: 0,
                    width: first.width,
                    height: first.height,
                    rgba: first.rgba,
                },
            }, [first.rgba]);
            return;
        }
        if (type === 'page') {
            const idx = Math.max(0, Math.min(Number(pageIndex) || 0, cachedIfds.length - 1));
            const rendered = renderPage(idx);
            self.postMessage({
                id,
                ok: true,
                result: {
                    pageIndex: idx,
                    width: rendered.width,
                    height: rendered.height,
                    rgba: rendered.rgba,
                },
            }, [rendered.rgba]);
            return;
        }
        if (type === 'close') {
            cachedBuffer = null;
            cachedIfds = [];
            self.postMessage({ id, ok: true });
            return;
        }
        throw new Error('Unknown TIFF worker command');
    } catch (error) {
        self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
};
