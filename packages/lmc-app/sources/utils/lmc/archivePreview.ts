import { OFFICE_LIMITS, OfficePreviewError, ZipArchive } from './officePreview';

/**
 * Archive listing and single-entry extraction for .zip, .tar, .tar.gz and .gz.
 *
 * A listing never unpacks a ZIP. A gzip stream has to be unpacked to be read,
 * so it is cut off at a fixed size. Nothing is written anywhere and entry
 * names are only ever shown, so a path such as `../../x` has nowhere to go.
 */
export const ARCHIVE_LIMITS = {
    maxArchiveBytes: OFFICE_LIMITS.maxArchiveBytes,
    maxUnpackedBytes: 32 * 1024 * 1024,
    maxEntryBytes: OFFICE_LIMITS.maxEntryBytes,
    maxEntries: OFFICE_LIMITS.maxEntries,
} as const;

export interface ArchiveEntry {
    path: string;
    size: number;
    isDirectory: boolean;
    /** Why the entry cannot be opened or saved on its own. */
    blocked?: 'link' | 'device' | 'encrypted' | 'tooLarge';
}
export interface ArchivePreview {
    kind: 'archive';
    format: 'zip' | 'tar' | 'gzip';
    entries: ArchiveEntry[];
    /** Bytes of the archive itself, for the compression ratio. */
    archiveSize: number;
    truncated: boolean;
    /** Set when the contents could not be listed at all. */
    problem?: 'tooLarge' | 'damaged';
    extract(path: string): Promise<Uint8Array>;
}

export class ArchiveTooLargeError extends Error {}

/** Unpacks a gzip stream, stopping as soon as it passes `cap` bytes. */
export async function gunzip(data: Uint8Array, cap: number = ARCHIVE_LIMITS.maxUnpackedBytes): Promise<Uint8Array> {
    if (typeof DecompressionStream === 'undefined') throw new OfficePreviewError('Decompression unavailable');
    const reader = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > cap) {
                await reader.cancel().catch(() => undefined);
                throw new ArchiveTooLargeError('Archive expands too far');
            }
            chunks.push(value);
        }
    } catch (error) {
        if (error instanceof ArchiveTooLargeError) throw error;
        throw new OfficePreviewError('Corrupt compressed data');
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
    return out;
}

// ---------------------------------------------------------------------- TAR

const BLOCK = 512;
interface TarEntry extends ArchiveEntry { offset: number }

function tarString(bytes: Uint8Array): string {
    const end = bytes.indexOf(0);
    const raw = end < 0 ? bytes : bytes.subarray(0, end);
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
        return new TextDecoder('gb18030').decode(raw);
    }
}

/** Octal text, or big-endian binary when the top bit is set (GNU, for sizes past 8 GiB). */
function tarNumber(bytes: Uint8Array): number {
    if (bytes[0] & 0x80) {
        let value = bytes[0] & 0x7f;
        for (let i = 1; i < bytes.length; i += 1) value = value * 256 + bytes[i];
        return value;
    }
    const text = tarString(bytes).trim();
    return /^[0-7]+$/.test(text) ? parseInt(text, 8) : text === '' ? 0 : NaN;
}

function checksumMatches(header: Uint8Array): boolean {
    let sum = 0;
    for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 32 : header[i];
    return sum === tarNumber(header.subarray(148, 156));
}

/** `length key=value\n` records of a PAX header. */
function parsePax(bytes: Uint8Array): Map<string, string> {
    const out = new Map<string, string>();
    let pos = 0;
    while (pos < bytes.length) {
        const space = bytes.indexOf(32, pos);
        if (space < 0 || space - pos > 12) break;
        const length = parseInt(new TextDecoder().decode(bytes.subarray(pos, space)), 10);
        if (!(length > space - pos) || pos + length > bytes.length) break;
        const record = new TextDecoder().decode(bytes.subarray(space + 1, pos + length - 1));
        const equals = record.indexOf('=');
        if (equals > 0) out.set(record.slice(0, equals), record.slice(equals + 1));
        pos += length;
    }
    return out;
}

export function listTar(bytes: Uint8Array): { entries: TarEntry[]; truncated: boolean } {
    const entries: TarEntry[] = [];
    let pos = 0;
    let longName: string | null = null;
    let pax = new Map<string, string>();
    while (pos + BLOCK <= bytes.length) {
        const header = bytes.subarray(pos, pos + BLOCK);
        if (header.every(byte => byte === 0)) return { entries, truncated: false };
        if (!checksumMatches(header)) {
            if (!entries.length) throw new OfficePreviewError('Not a TAR archive');
            return { entries, truncated: true };
        }
        const type = String.fromCharCode(header[156] || 48);
        const size = pax.has('size') && !'xgLK'.includes(type) ? Number(pax.get('size')) : tarNumber(header.subarray(124, 136));
        const offset = pos + BLOCK;
        if (!Number.isSafeInteger(size) || size < 0) throw new OfficePreviewError('Corrupt TAR header');
        const next = offset + Math.ceil(size / BLOCK) * BLOCK;
        const body = () => bytes.subarray(offset, Math.min(offset + size, bytes.length));
        if (type === 'x') pax = parsePax(body());
        else if (type === 'L') longName = tarString(body());
        else if (type !== 'g' && type !== 'K') {
            const name = tarString(header.subarray(0, 100));
            // Only POSIX ustar has a prefix field; GNU reuses those bytes.
            const prefix = tarString(header.subarray(257, 263)) === 'ustar' && header[262] === 0 ? tarString(header.subarray(345, 500)) : '';
            const path = pax.get('path') ?? longName ?? (prefix ? `${prefix}/${name}` : name);
            const isDirectory = type === '5' || path.endsWith('/');
            const isFile = type === '0' || type === '7';
            if (entries.length >= ARCHIVE_LIMITS.maxEntries) return { entries, truncated: true };
            entries.push({
                path, isDirectory, offset, size: isDirectory ? 0 : size,
                ...(isDirectory || (isFile && size <= ARCHIVE_LIMITS.maxEntryBytes) ? {} : { blocked: isFile ? 'tooLarge' : type === '1' || type === '2' ? 'link' : 'device' }),
            });
            longName = null;
            pax = new Map();
        }
        if (next > bytes.length) return { entries, truncated: true };
        pos = next;
    }
    return { entries, truncated: pos < bytes.length };
}

// ----------------------------------------------------------------- entry API

function openTar(bytes: Uint8Array, archiveSize: number): ArchivePreview {
    const { entries, truncated } = listTar(bytes);
    const byPath = new Map(entries.map(entry => [entry.path, entry]));
    return {
        kind: 'archive', format: 'tar', archiveSize, truncated,
        entries: entries.map(({ offset: _offset, ...entry }) => entry),
        extract: async path => {
            const entry = byPath.get(path);
            if (!entry || entry.isDirectory || entry.blocked) throw new OfficePreviewError('Entry unavailable');
            if (entry.offset + entry.size > bytes.length) throw new OfficePreviewError('Corrupt entry');
            return bytes.slice(entry.offset, entry.offset + entry.size);
        },
    };
}

function openZip(bytes: Uint8Array): ArchivePreview {
    const entries = new ZipArchive(bytes).list().map<ArchiveEntry>(({ name, size, isDirectory, encrypted }) => ({
        path: name.replace(/\\/g, '/'), size, isDirectory,
        ...(encrypted ? { blocked: 'encrypted' } : size > ARCHIVE_LIMITS.maxEntryBytes ? { blocked: 'tooLarge' } : {}),
    }));
    return {
        kind: 'archive', format: 'zip', archiveSize: bytes.byteLength, truncated: false, entries,
        extract: async path => {
            // A fresh reader per entry: its running total limits one request, not a whole browsing session.
            const zip = new ZipArchive(bytes);
            const name = zip.has(path) ? path : zip.names().find(item => item.replace(/\\/g, '/') === path);
            const data = name === undefined ? null : await zip.read(name);
            if (!data) throw new OfficePreviewError('Entry unavailable');
            return data;
        },
    };
}

export async function parseArchive(bytes: Uint8Array, name: string): Promise<ArchivePreview> {
    const archiveSize = bytes.byteLength;
    const failed = (problem: 'tooLarge' | 'damaged', format: ArchivePreview['format']): ArchivePreview => ({
        kind: 'archive', format, entries: [], archiveSize, truncated: false, problem, extract: () => Promise.reject(new OfficePreviewError('Entry unavailable')),
    });
    if (archiveSize > ARCHIVE_LIMITS.maxArchiveBytes) return failed('tooLarge', 'zip');
    const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
    const format = gzip ? 'gzip' : bytes[0] === 0x50 && bytes[1] === 0x4b ? 'zip' : 'tar';
    try {
        if (format === 'zip') return openZip(bytes);
        if (format === 'tar') return openTar(bytes, archiveSize);
        const unpacked = await gunzip(bytes);
        if (/\.(tgz|tar\.gz)$/i.test(name) || (unpacked.length >= BLOCK && checksumMatches(unpacked.subarray(0, BLOCK)))) return openTar(unpacked, archiveSize);
        const inner = name.split(/[\\/]/).pop()!.replace(/\.gz$/i, '') || 'data';
        const blocked = unpacked.byteLength > ARCHIVE_LIMITS.maxEntryBytes;
        return {
            kind: 'archive', format: 'gzip', archiveSize, truncated: false,
            entries: [{ path: inner, size: unpacked.byteLength, isDirectory: false, ...(blocked ? { blocked: 'tooLarge' as const } : {}) }],
            extract: async path => {
                if (path !== inner || blocked) throw new OfficePreviewError('Entry unavailable');
                return unpacked;
            },
        };
    } catch (error) {
        if (error instanceof ArchiveTooLargeError) return failed('tooLarge', format);
        if (error instanceof OfficePreviewError) return failed('damaged', format);
        throw error;
    }
}

// --------------------------------------------------------------- folder tree

export interface ArchiveNode { name: string; path: string; entry?: ArchiveEntry; children: ArchiveNode[]; files: number; size: number }

/** Builds the folder tree. Folders that only appear inside file paths are created on the way. */
export function buildArchiveTree(entries: ArchiveEntry[]): ArchiveNode {
    const root: ArchiveNode = { name: '', path: '', children: [], files: 0, size: 0 };
    const folders = new Map<string, ArchiveNode>([['', root]]);
    const folder = (parts: string[]): ArchiveNode => {
        let current = root;
        let path = '';
        for (const part of parts) {
            path = path ? `${path}/${part}` : part;
            let next = folders.get(path);
            if (!next) {
                next = { name: part, path, children: [], files: 0, size: 0 };
                folders.set(path, next);
                current.children.push(next);
            }
            current = next;
        }
        return current;
    };
    for (const entry of entries) {
        const all = entry.path.split('/').filter(part => part && part !== '.');
        if (!all.length) continue;
        // Absurdly deep paths keep their tail in one name instead of thousands of folders.
        const parts = all.length > 64 ? [...all.slice(0, 63), all.slice(63).join('/')] : all;
        if (entry.isDirectory) { folder(parts); continue; }
        const parents = parts.slice(0, -1);
        folder(parents).children.push({ name: parts[parts.length - 1], path: entry.path, entry, children: [], files: 1, size: entry.size });
        for (let i = 0; i <= parents.length; i += 1) {
            const node = folders.get(parents.slice(0, i).join('/'))!;
            node.files += 1;
            node.size += entry.size;
        }
    }
    const compare = (a: ArchiveNode, b: ArchiveNode) => Number(Boolean(a.entry)) - Number(Boolean(b.entry)) || a.name.localeCompare(b.name, undefined, { numeric: true });
    for (const node of folders.values()) node.children.sort(compare);
    return root;
}
