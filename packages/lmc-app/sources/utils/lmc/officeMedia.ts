import { OFFICE_LIMITS, type ZipArchive } from './officePreview';
import { looksLikeSvg } from './svgSniff';

/**
 * A picture stored inside a document. It stays a Blob until it is on screen:
 * the component that shows it creates the object URL and revokes it on
 * unmount, so a preview that is dropped early cannot leak one.
 */
export interface OfficeImage { blob: Blob; mime: string; alt: string }

/** MIME from the leading bytes only. The declared type and file name are never trusted. */
export function sniffImageMime(bytes: Uint8Array): string | null {
    const ascii = (start: number, text: string) => [...text].every((char, i) => bytes[start + i] === char.charCodeAt(0));
    if (bytes[0] === 0x89 && ascii(1, 'PNG\r\n')) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif';
    if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
    if (ascii(0, 'BM') && bytes.length > 26) return 'image/bmp';
    // Shown through <img>, where SVG scripts and external loads never run.
    if (looksLikeSvg(new TextDecoder().decode(bytes.subarray(0, 4096)))) return 'image/svg+xml';
    return null;
}

/** Reads embedded pictures under count and size caps. Unsupported ones (EMF, TIFF…) are left out. */
export class OfficeMediaReader {
    private readonly cache = new Map<string, { blob: Blob; mime: string } | null>();
    private bytes = 0;
    private items = 0;
    truncated = false;

    constructor(private readonly zip: ZipArchive) {}

    async read(path: string, alt = ''): Promise<OfficeImage | null> {
        let found = this.cache.get(path);
        if (found === undefined) {
            found = await this.load(path);
            this.cache.set(path, found);
        }
        return found ? { ...found, alt } : null;
    }

    private async load(path: string) {
        if (!this.zip.has(path)) return null;
        if (this.items >= OFFICE_LIMITS.maxMediaItems || this.bytes >= OFFICE_LIMITS.maxMediaTotalBytes) {
            this.truncated = true;
            return null;
        }
        this.items += 1;
        let data: Uint8Array | null;
        try {
            data = await this.zip.read(path);
        } catch {
            // One oversized or damaged picture must not cost the reader the text.
            this.truncated = true;
            return null;
        }
        if (!data) return null;
        this.bytes += data.byteLength;
        if (this.bytes > OFFICE_LIMITS.maxMediaTotalBytes) {
            this.truncated = true;
            return null;
        }
        const mime = sniffImageMime(data);
        return mime ? { blob: new Blob([data as BlobPart], { type: mime }), mime } : null;
    }
}
