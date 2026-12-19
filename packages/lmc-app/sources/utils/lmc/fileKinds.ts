/**
 * What a file is, as far as showing it goes.
 *
 * Shared by the viewer and by whatever opens a file reference, so a path that
 * would only ever render as mojibake is downloaded instead of opened, and both
 * make that call the same way.
 */

const BINARY_EXTENSIONS = [
    'png', 'jpg', 'jpeg', 'gif', 'bmp', 'svg', 'ico',
    'mp4', 'avi', 'mov', 'wmv', 'flv', 'webm',
    'mp3', 'wav', 'flac', 'aac', 'ogg',
    'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'ai',
    'psd', 'psb', 'tif', 'tiff', 'heic', 'heif',
    'zip', 'tar', 'gz', 'rar', '7z',
    'exe', 'dmg', 'deb', 'rpm',
    'woff', 'woff2', 'ttf', 'otf',
    'db', 'sqlite', 'sqlite3', 'parquet',
    'glb', 'gltf', 'stl', 'obj',
];

function extractExtension(path: string): string | undefined {
    const trimmed = path.replace(/[\\/]+$/, '');
    const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
    const base = trimmed.slice(slash + 1);
    const dot = base.lastIndexOf('.');
    // Require a non-empty stem before the dot so bare extensions like `.png` or `.jpeg`
    // are not misclassified as image/binary filenames.
    if (dot <= 0 || dot === base.length - 1) return undefined;
    return base.slice(dot + 1).toLowerCase();
}

export function isBinaryExtension(path: string): boolean {
    const extension = extractExtension(path);
    return extension ? BINARY_EXTENSIONS.includes(extension) : false;
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

/**
 * Whether decoded bytes are text after all. An extension is only a hint — a
 * `.log` can be a core dump and a `.bin` can be a config — so the content
 * decides once it is in hand.
 */
export function looksBinary(bytes: Uint8Array, decoded: string): boolean {
    if (decoded.length === 0) return false;
    if (bytes.some((byte) => byte === 0)) return true;
    let unprintable = 0;
    for (const character of decoded) {
        const code = character.charCodeAt(0);
        if (code < 32 && code !== 9 && code !== 10 && code !== 13) unprintable += 1;
    }
    return unprintable / decoded.length > 0.1;
}

export function fileName(path: string): string {
    const trimmed = path.replace(/\/+$/, '');
    return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed;
}

const imageTypes = new Map(Object.entries({
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon',
}));
const allowedImageMimes = new Set<string>(imageTypes.values());
const imageMimeAliases = new Map(Object.entries({
    'image/jpg': 'image/jpeg',
    'image/x-png': 'image/png',
    'image/vnd.microsoft.icon': 'image/x-icon',
}));

/** Normalize supported image types and recover names sent with generic MIME metadata. */
export function resolveFileImageMime(name: string, mimeType = '', inferFromName = false): string | undefined {
    const raw = mimeType.split(';', 1)[0].trim().toLowerCase();
    const normalized = imageMimeAliases.get(raw) ?? raw;
    if (allowedImageMimes.has(normalized)) return normalized;
    if (!normalized || normalized === 'application/octet-stream' || inferFromName) {
        const ext = extractExtension(name);
        return ext ? imageTypes.get(ext) : undefined;
    }
    return undefined;
}
