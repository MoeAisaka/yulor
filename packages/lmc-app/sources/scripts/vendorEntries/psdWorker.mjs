import { initializeCanvas, readPsd } from 'ag-psd';

// Workers have no `document`; register an OffscreenCanvas + ImageData factory so
// `ag-psd` can decode composite pixel data in every browser Worker and Node test.
initializeCanvas(
    (width, height) => {
        if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
        return { width, height, getContext: () => null };
    },
    (width, height) => {
        if (typeof ImageData !== 'undefined') return new ImageData(width, height);
        return { width, height, data: new Uint8ClampedArray(width * height * 4) };
    },
);

const MAX_PIXELS = 16_000_000; // 4096 x 4096 hard cap (<= 64 MiB RGBA)
const MAX_DIMENSION = 4096;
const MAX_LAYERS = 500;

function readPsdHeader(bytes) {
    if (bytes.byteLength < 26) throw new Error('Invalid PSD header');
    if (bytes[0] !== 0x38 || bytes[1] !== 0x42 || bytes[2] !== 0x50 || bytes[3] !== 0x53) {
        throw new Error('Not a PSD file (missing 8BPS signature)');
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = view.getUint16(4, false);
    if (version !== 1 && version !== 2) throw new Error('Unsupported PSD version');
    const channels = view.getUint16(12, false);
    const height = view.getUint32(14, false);
    const width = view.getUint32(18, false);
    const bitsPerChannel = view.getUint16(22, false);
    const colorMode = view.getUint16(24, false);
    return { version, channels, width, height, bitsPerChannel, colorMode };
}

function extractEmbeddedThumbnail(bytes) {
    if (bytes.byteLength < 34) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 26;
    if (pos + 4 > bytes.byteLength) return null;
    const colorModeLen = view.getUint32(pos, false);
    pos += 4 + colorModeLen;
    if (pos + 4 > bytes.byteLength) return null;
    const resourcesLen = view.getUint32(pos, false);
    pos += 4;
    const resourcesEnd = Math.min(bytes.byteLength, pos + resourcesLen);

    while (pos + 12 <= resourcesEnd) {
        // Signature '8BIM'
        if (bytes[pos] !== 0x38 || bytes[pos + 1] !== 0x42 || bytes[pos + 2] !== 0x49 || bytes[pos + 3] !== 0x4d) break;
        const resourceId = view.getUint16(pos + 4, false);
        const nameLen = bytes[pos + 6];
        const paddedNameLen = nameLen + ((nameLen + 1) % 2 === 0 ? 1 : 2);
        pos += 6 + paddedNameLen;
        if (pos + 4 > resourcesEnd) break;
        const dataLen = view.getUint32(pos, false);
        pos += 4;
        const dataEnd = pos + dataLen;
        if (dataEnd > resourcesEnd) break;

        // 1036 (RGB JPEG thumbnail) or 1033 (BGR JPEG thumbnail): 28-byte header followed by raw JPEG.
        if ((resourceId === 1036 || resourceId === 1033) && dataLen > 32) {
            const format = view.getUint32(pos, false);
            const thumbWidth = view.getUint32(pos + 4, false);
            const thumbHeight = view.getUint32(pos + 8, false);
            if (format === 1) {
                const jpeg = bytes.slice(pos + 28, dataEnd);
                if (jpeg.byteLength > 4 && jpeg[0] === 0xff && jpeg[1] === 0xd8) {
                    return { jpeg: jpeg.buffer, width: thumbWidth, height: thumbHeight };
                }
            }
        }
        pos = dataEnd + (dataLen % 2);
    }
    return null;
}

function collectLayers(children, state) {
    if (!Array.isArray(children) || !children.length) return [];
    const out = [];
    for (const layer of children) {
        if (state.count >= MAX_LAYERS) {
            state.truncated = true;
            break;
        }
        state.count += 1;
        const left = Number.isFinite(layer.left) ? layer.left : 0;
        const top = Number.isFinite(layer.top) ? layer.top : 0;
        const right = Number.isFinite(layer.right) ? layer.right : left;
        const bottom = Number.isFinite(layer.bottom) ? layer.bottom : top;
        const node = {
            name: String(layer.name ?? 'Layer').slice(0, 200),
            hidden: Boolean(layer.hidden),
            opacity: typeof layer.opacity === 'number' ? Math.round(layer.opacity * 100) : 100,
            blendMode: String(layer.blendMode ?? 'normal').slice(0, 40),
            width: Math.max(0, right - left),
            height: Math.max(0, bottom - top),
            isGroup: Array.isArray(layer.children) && layer.children.length > 0,
            children: [],
        };
        if (node.isGroup) {
            node.children = collectLayers(layer.children, state);
        }
        out.push(node);
    }
    return out;
}

self.onmessage = (event) => {
    const { id, buffer, thumbnailOnly } = event.data || {};
    try {
        const bytes = new Uint8Array(buffer);
        const header = readPsdHeader(bytes);
        const pixelCount = header.width * header.height;
        const oversized = Boolean(thumbnailOnly) || header.width > MAX_DIMENSION || header.height > MAX_DIMENSION || pixelCount > MAX_PIXELS;

        if (oversized) {
            const thumb = extractEmbeddedThumbnail(bytes);
            let layers = [];
            let layersTruncated = false;
            if (!thumbnailOnly) {
                try {
                    const meta = readPsd(bytes, {
                        skipCompositeImageData: true,
                        skipLayerImageData: true,
                        skipThumbnail: true,
                    });
                    const state = { count: 0, truncated: false };
                    layers = collectLayers(meta.children, state);
                    layersTruncated = state.truncated;
                } catch {
                    // Prefix-only or huge PSB metadata may be incomplete; thumbnail alone is still useful.
                }
            }
            const transfers = thumb ? [thumb.jpeg] : [];
            self.postMessage({
                id,
                ok: true,
                result: {
                    mode: thumb ? 'thumbnail' : 'metadata-only',
                    header,
                    thumbnailJpeg: thumb ? thumb.jpeg : null,
                    thumbnailWidth: thumb ? thumb.width : 0,
                    thumbnailHeight: thumb ? thumb.height : 0,
                    layers,
                    layersTruncated,
                    reason: thumbnailOnly ? 'file-size-limit' : 'dimension-limit',
                },
            }, transfers);
            return;
        }

        const psd = readPsd(bytes, {
            useImageData: true,
            skipLayerImageData: true,
            skipThumbnail: true,
        });
        const state = { count: 0, truncated: false };
        const layers = collectLayers(psd.children, state);
        const img = psd.imageData;

        if (img && img.data && img.width > 0 && img.height > 0 && img.width * img.height <= MAX_PIXELS) {
            const rgba = new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.byteLength).slice();
            self.postMessage({
                id,
                ok: true,
                result: {
                    mode: 'composite',
                    header,
                    width: img.width,
                    height: img.height,
                    rgba: rgba.buffer,
                    layers,
                    layersTruncated: state.truncated,
                },
            }, [rgba.buffer]);
            return;
        }

        const thumb = extractEmbeddedThumbnail(bytes);
        const transfers = thumb ? [thumb.jpeg] : [];
        self.postMessage({
            id,
            ok: true,
            result: {
                mode: thumb ? 'thumbnail' : 'metadata-only',
                header,
                thumbnailJpeg: thumb ? thumb.jpeg : null,
                thumbnailWidth: thumb ? thumb.width : 0,
                thumbnailHeight: thumb ? thumb.height : 0,
                layers,
                layersTruncated: state.truncated,
                reason: 'no-composite',
            },
        }, transfers);
    } catch (error) {
        self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
};
