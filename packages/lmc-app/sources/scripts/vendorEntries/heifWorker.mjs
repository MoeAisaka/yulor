/* global importScripts, libheif */
/**
 * Optional standalone LGPL-3.0 HEIF/HEIC decoder worker.
 * Loads unmodified upstream `libheif.js` + `libheif.wasm` dynamically at runtime.
 */
importScripts('./libheif.js');

const MAX_DIMENSION = 4096;
const MAX_PIXELS = 16_000_000;

let heifPromise = null;

function getHeif() {
    if (!heifPromise) {
        heifPromise = Promise.resolve(libheif({
            locateFile: (file) => `./${file}`,
        }));
    }
    return heifPromise;
}

self.onmessage = async (event) => {
    const { id, buffer } = event.data || {};
    let ctx = null;
    let handle = null;
    let decoded = null;
    let mod = null;
    try {
        const bytes = new Uint8Array(buffer);
        mod = await getHeif();
        ctx = mod.heif_context_alloc();
        const readErr = mod.heif_context_read_from_memory(ctx, bytes);
        if (readErr && readErr.code && readErr.code !== mod.heif_error_code.heif_error_Ok) {
            throw new Error(readErr.message || 'Invalid HEIC/HEIF file');
        }
        handle = mod.heif_js_context_get_primary_image_handle(ctx);
        if (!handle || handle.code) {
            throw new Error('Missing primary HEIF image');
        }
        const width = Number(mod.heif_image_handle_get_width(handle));
        const height = Number(mod.heif_image_handle_get_height(handle));
        if (!width || !height) throw new Error('Invalid HEIF dimensions');
        if (width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > MAX_PIXELS) {
            throw new Error(`HEIC image exceeds ${MAX_DIMENSION}x${MAX_DIMENSION} safe decode cap (${width}x${height})`);
        }

        decoded = mod.heif_js_decode_image2(
            handle,
            mod.heif_colorspace.heif_colorspace_RGB,
            mod.heif_chroma.heif_chroma_interleaved_RGBA,
        );
        if (!decoded || decoded.code || !decoded.image) {
            throw new Error('Failed to decode HEIF image');
        }

        const out = new Uint8ClampedArray(width * height * 4);
        const channels = decoded.channels || [];
        const interleaved = channels.find((c) => c.id === mod.heif_channel.heif_channel_interleaved) || channels[0];
        if (!interleaved || !interleaved.data) {
            throw new Error('Missing RGBA plane in decoded HEIF');
        }
        const stride = Number(interleaved.stride) || width * 4;
        const src = interleaved.data;
        if (stride === width * 4 && src.byteLength >= out.byteLength) {
            out.set(src.subarray(0, out.byteLength));
        } else {
            for (let y = 0; y < height; y += 1) {
                const srcRow = y * stride;
                const dstRow = y * width * 4;
                out.set(src.subarray(srcRow, srcRow + width * 4), dstRow);
            }
        }

        self.postMessage({
            id,
            ok: true,
            result: { width, height, rgba: out.buffer },
        }, [out.buffer]);
    } catch (error) {
        self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
        try { if (decoded?.image && mod) mod.heif_image_release(decoded.image); } catch { /* ignore */ }
        try { if (handle && !handle.code && mod) mod.heif_image_handle_release(handle); } catch { /* ignore */ }
        try { if (ctx && mod) mod.heif_context_free(ctx); } catch { /* ignore */ }
    }
};
