/**
 * Lightweight, zero-WASM binary header and embedded thumbnail extractor for PSD/PSB files.
 *
 * Works on a small prefix buffer (e.g. first 2 MiB) so oversized PSD files
 * (>32 MiB desktop / >16 MiB mobile) can display dimensions and their embedded
 * JPEG thumbnail without ever loading the full multi-hundred-megabyte binary.
 */

export interface PsdHeaderInfo {
    version: 1 | 2;
    channels: number;
    width: number;
    height: number;
    bitsPerChannel: number;
    colorMode: number;
}

export interface PsdPrefixSummary {
    header: PsdHeaderInfo;
    thumbnailJpeg: Uint8Array | null;
    thumbnailWidth: number;
    thumbnailHeight: number;
}

export const PSD_COLOR_MODES: Record<number, string> = {
    0: 'Bitmap',
    1: 'Grayscale',
    2: 'Indexed',
    3: 'RGB',
    4: 'CMYK',
    7: 'Multichannel',
    8: 'Duotone',
    9: 'Lab',
};

export function parsePsdHeader(bytes: Uint8Array): PsdHeaderInfo | null {
    if (bytes.byteLength < 26) return null;
    if (bytes[0] !== 0x38 || bytes[1] !== 0x42 || bytes[2] !== 0x50 || bytes[3] !== 0x53) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = view.getUint16(4, false);
    if (version !== 1 && version !== 2) return null;
    return {
        version,
        channels: view.getUint16(12, false),
        height: view.getUint32(14, false),
        width: view.getUint32(18, false),
        bitsPerChannel: view.getUint16(22, false),
        colorMode: view.getUint16(24, false),
    };
}

export function readPsdPrefixSummary(bytes: Uint8Array): PsdPrefixSummary | null {
    const header = parsePsdHeader(bytes);
    if (!header) return null;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 26;
    if (pos + 4 > bytes.byteLength) {
        return { header, thumbnailJpeg: null, thumbnailWidth: 0, thumbnailHeight: 0 };
    }
    const colorModeLen = view.getUint32(pos, false);
    pos += 4 + colorModeLen;
    if (pos + 4 > bytes.byteLength) {
        return { header, thumbnailJpeg: null, thumbnailWidth: 0, thumbnailHeight: 0 };
    }
    const resourcesLen = view.getUint32(pos, false);
    pos += 4;
    const resourcesEnd = Math.min(bytes.byteLength, pos + resourcesLen);

    while (pos + 12 <= resourcesEnd) {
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

        if ((resourceId === 1036 || resourceId === 1033) && dataLen > 32) {
            const format = view.getUint32(pos, false);
            const thumbnailWidth = view.getUint32(pos + 4, false);
            const thumbnailHeight = view.getUint32(pos + 8, false);
            if (format === 1) {
                const jpeg = bytes.subarray(pos + 28, dataEnd);
                if (jpeg.byteLength > 4 && jpeg[0] === 0xff && jpeg[1] === 0xd8) {
                    return {
                        header,
                        thumbnailJpeg: new Uint8Array(jpeg),
                        thumbnailWidth,
                        thumbnailHeight,
                    };
                }
            }
        }
        pos = dataEnd + (dataLen % 2);
    }

    return { header, thumbnailJpeg: null, thumbnailWidth: 0, thumbnailHeight: 0 };
}
