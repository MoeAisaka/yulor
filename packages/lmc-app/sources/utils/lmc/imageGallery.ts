import * as React from 'react';
import { compareDisplayMessages } from '@/sync/messageDisplayOrder';

export type PreviewImage = { uri: string; label: string };
export type GalleryMessage = { id: string; createdAt: number; serverSeq?: number };
/** Where a picture stands: the message it belongs to, then its position inside that message, outermost first. */
type Place = { message: GalleryMessage | null; path: readonly number[] };
type Mounted = { sessionId: string; place: Place; image: PreviewImage };

const mounted = new Map<symbol, Mounted>();
const PlaceContext = React.createContext<Place>({ message: null, path: [] });

/** Opens a new message, or goes one step deeper into the current one. */
export function GalleryPlace({ message, at, children }: { message?: GalleryMessage; at?: number | readonly number[]; children?: React.ReactNode }) {
    const parent = React.useContext(PlaceContext);
    const step = at === undefined ? '' : String(at);
    const { id, createdAt, serverSeq } = message ?? {};
    const value = React.useMemo<Place>(() => (id !== undefined && createdAt !== undefined
        ? { message: { id, createdAt, serverSeq }, path: [] }
        : { message: parent.message, path: step ? [...parent.path, ...step.split(',').map(Number)] : parent.path }), [parent, step, id, createdAt, serverSeq]);
    return React.createElement(PlaceContext.Provider, { value }, children);
}

function comparePlaces(a: Place, b: Place): number {
    if (a.message && b.message) {
        // The chat list runs newest first, a gallery reads oldest first.
        const order = compareDisplayMessages(b.message, a.message) || (a.message.id < b.message.id ? -1 : a.message.id > b.message.id ? 1 : 0);
        if (order) return order;
    } else if (a.message || b.message) return a.message ? -1 : 1;
    for (let i = 0; i < Math.max(a.path.length, b.path.length); i++) {
        const step = (a.path[i] ?? -1) - (b.path[i] ?? -1);
        if (step) return step;
    }
    return 0;
}

/**
 * Registers a picture while it is on screen. The returned function lists its conversation's pictures in reading
 * order and says which of them is this one, so two copies of the same picture are never mixed up.
 */
export function useGalleryImage(sessionId: string | undefined, uri: string | null | undefined, label: string): () => [images: PreviewImage[], index: number] {
    const key = React.useRef(Symbol()).current;
    const place = React.useContext(PlaceContext);
    React.useEffect(() => {
        if (!sessionId || !uri) return;
        mounted.set(key, { sessionId, place, image: { uri, label } });
        return () => { mounted.delete(key); };
    }, [key, uri, sessionId, label, place]);
    return () => {
        const sorted = [...mounted].filter(([, entry]) => entry.sessionId === sessionId).sort(([, a], [, b]) => comparePlaces(a.place, b.place));
        const images: PreviewImage[] = [];
        let index = -1;
        let last: Mounted | null = null;
        for (const [id, entry] of sorted) {
            // The same conversation open in two panes shows each picture once.
            const repeated = last?.place.message && entry.image.uri === last.image.uri && comparePlaces(last.place, entry.place) === 0;
            if (!repeated) images.push(entry.image);
            if (id === key) index = images.length - 1;
            last = entry;
        }
        return [images, index];
    };
}

export function galleryIndex(index: number, delta: number, count: number) {
    return count ? (index + delta + count) % count : 0;
}

export const MAX_IMAGE_DOWNLOAD_BYTES = 32 * 1024 * 1024;
const HEAD_BYTES = 16;
const tooLarge = () => new Error('Image is too large');
const notAnImage = () => new Error('Not an image');

/** The picture format the bytes themselves announce. What a server calls them proves nothing. */
export function sniffImageType(head: Uint8Array): 'png' | 'jpeg' | 'gif' | 'webp' | 'avif' | 'heic' | 'bmp' | null {
    const text = String.fromCharCode(...head.subarray(0, HEAD_BYTES));
    if (text.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
    if (text.startsWith('\xff\xd8\xff')) return 'jpeg';
    if (/^GIF8[79]a/.test(text)) return 'gif';
    if (/^RIFF[\s\S]{4}WEBP/.test(text)) return 'webp';
    if (/^[\s\S]{4}ftypavi[fs]/.test(text)) return 'avif';
    if (/^[\s\S]{4}ftyp(hei[cxms]|mif1)/.test(text)) return 'heic';
    // A bitmap's reserved bytes are zero, which keeps ordinary text starting with "BM" out.
    if (/^BM[\s\S]{4}\0\0\0\0/.test(text)) return 'bmp';
    return null;
}

/** Reads a response piece by piece and stops at the first sign that it is too large or not a picture. */
async function readImage(response: Response, take: (chunk: Uint8Array<ArrayBuffer>) => void) {
    if (!response.ok) throw new Error('Download failed');
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (type && !/^(image\/(?!svg)|(application|binary)\/octet-stream$)/.test(type)) throw notAnImage();
    const announced = response.headers.get('content-length')?.trim() ?? '';
    if (Number(announced) > MAX_IMAGE_DOWNLOAD_BYTES) throw tooLarge();
    let total = 0;
    let head: number[] = [];
    let ext: ReturnType<typeof sniffImageType> = null;
    const accept = (chunk: Uint8Array<ArrayBuffer>) => {
        total += chunk.byteLength;
        if (total > MAX_IMAGE_DOWNLOAD_BYTES) throw tooLarge();
        if (!ext) {
            if (head.length < HEAD_BYTES) head = [...head, ...chunk.subarray(0, HEAD_BYTES - head.length)];
            ext = sniffImageType(Uint8Array.from(head));
            if (!ext && head.length >= HEAD_BYTES) throw notAnImage();
        }
        take(chunk);
    };
    const reader = response.body?.getReader();
    if (reader) {
        try {
            for (let part = await reader.read(); !part.done; part = await reader.read()) accept(part.value as Uint8Array<ArrayBuffer>);
        } catch (error) {
            void reader.cancel().catch(() => {});
            throw error;
        }
    } else {
        // Without a stream the whole body arrives at once, so its size must be known before asking for it.
        if (!/^[1-9]\d*$/.test(announced)) throw new Error('Image size unknown');
        const blob = await response.blob();
        if (blob.size > MAX_IMAGE_DOWNLOAD_BYTES) throw tooLarge();
        accept(new Uint8Array(await blob.arrayBuffer()));
    }
    if (!ext) throw notAnImage();
    return ext;
}

const fileName = (label: string, ext: string) => (label.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 80) || 'image') + '.' + ext;
const request = { credentials: 'omit', referrerPolicy: 'no-referrer' } as const;

async function saveOnWeb({ uri, label }: PreviewImage) {
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    const ext = await readImage(await fetch(uri, request), (chunk) => { chunks.push(chunk); });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(chunks, { type: 'image/' + ext }));
    a.download = fileName(label, ext);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

/** How many bytes a base64 text stands for: four characters spell three, less what the padding fills up. */
export function base64Bytes(text: string): number {
    const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
    return Math.floor((text.length - padding) * 3 / 4);
}

/** Bytes go straight to a temporary file, so a large picture is never held in memory twice. */
async function shareOnNative({ uri, label }: PreviewImage) {
    const { File, Paths } = await import('expo-file-system');
    const { shareAsync } = await import('expo-sharing');
    const stem = Date.now() + '-';
    const part = new File(Paths.cache, stem + 'image.part');
    const written: { delete: () => void; exists: boolean }[] = [part];
    try {
        let ext: ReturnType<typeof sniffImageType>;
        if (/^(data|file):/i.test(uri)) {
            if (/^data:/i.test(uri)) {
                const comma = uri.indexOf(',');
                if (comma < 0 || !/;base64$/i.test(uri.slice(0, comma))) throw notAnImage();
                part.write(uri.slice(comma + 1), { encoding: 'base64' });
            } else {
                const source = new File(uri);
                if (source.size > MAX_IMAGE_DOWNLOAD_BYTES) throw tooLarge();
                source.copy(part);
            }
            const handle = part.open();
            try { ext = sniffImageType(handle.readBytes(HEAD_BYTES)); } finally { handle.close(); }
            if (!ext) throw notAnImage();
        } else {
            // Only this fetch streams on a phone; a blob: address is known to the built-in one alone.
            const get = /^https?:/i.test(uri) ? (await import('expo/fetch')).fetch as unknown as typeof fetch : fetch;
            part.create();
            const handle = part.open();
            try { ext = await readImage(await get(uri, request), (chunk) => handle.writeBytes(chunk)); } finally { handle.close(); }
        }
        // What counts is what was really written, whatever was announced or worked out before.
        if (part.size > MAX_IMAGE_DOWNLOAD_BYTES) throw tooLarge();
        const file = new File(Paths.cache, stem + fileName(label, ext));
        written.push(file);
        part.move(file);
        await shareAsync(file.uri);
    } finally {
        for (const file of written) if (file.exists) file.delete();
    }
}

const downloading = new Map<string, Promise<void>>();

/** Saves a picture; pressing again while it is still being fetched joins the download under way. */
export function downloadImage(image: PreviewImage): Promise<void> {
    const { uri } = image;
    const running = downloading.get(uri);
    if (running) return running;
    if (!/^(data:image\/|blob:|https?:\/\/|file:\/\/)/i.test(uri)) return Promise.reject(new Error('Unsupported image'));
    if (/^data:[^,]*;base64,/i.test(uri) && base64Bytes(uri.slice(uri.indexOf(',') + 1)) > MAX_IMAGE_DOWNLOAD_BYTES) return Promise.reject(tooLarge());
    const task = (typeof document === 'undefined' ? shareOnNative(image) : saveOnWeb(image)).finally(() => { downloading.delete(uri); });
    downloading.set(uri, task);
    return task;
}
