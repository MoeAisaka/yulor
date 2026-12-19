import { OFFICE_LIMITS, OfficePreviewError } from './officePreview';

/**
 * Hardened, read-only OLE2 Compound File Binary (CFB) container reader.
 *
 * Shared across `.xls`, `.doc`, and `.ppt` parsers. Every FAT, DIFAT,
 * directory, and MiniFAT chain walk is bounded by the physical sector table
 * and container byte size so crafted files with cycles, spoofed cutoff sizes,
 * or absurd stream lengths fail fast instead of looping or exhausting memory.
 */
export const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;

const FREE_SECTOR = 0xfffffffa; // This value and above are markers, not sector numbers.
const MAX_DIRECTORY_ENTRIES = 20_000;

export function isOle2Compound(bytes: Uint8Array): boolean {
    if (bytes.byteLength < OLE2_MAGIC.length) return false;
    for (let i = 0; i < OLE2_MAGIC.length; i += 1) {
        if (bytes[i] !== OLE2_MAGIC[i]) return false;
    }
    return true;
}

interface DirectoryEntry {
    name: string;
    type: number;
    left: number;
    right: number;
    child: number;
    start: number;
    size: number;
}

export interface Ole2Container {
    /** Lists lowercase names of direct stream children under Root Entry. */
    listRootStreams(): string[];
    /** Reads a direct child stream under Root Entry by case-insensitive name. */
    readStream(name: string, maxBytes?: number): Uint8Array | null;
    /** Checks whether a direct child stream exists under Root Entry. */
    hasStream(name: string): boolean;
}

export function openOle2Container(
    bytes: Uint8Array,
    maxStreamBytes: number = OFFICE_LIMITS.maxArchiveBytes,
): Ole2Container {
    const corrupt = () => new OfficePreviewError('Corrupt compound file');
    if (bytes.byteLength < 512 || !isOle2Compound(bytes)) throw corrupt();
    if (bytes.byteLength > OFFICE_LIMITS.maxArchiveBytes) throw new OfficePreviewError('File too large');

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sectorShift = view.getUint16(30, true);
    const miniShift = view.getUint16(32, true);
    if ((sectorShift !== 9 && sectorShift !== 12) || miniShift !== 6) throw corrupt();

    const sectorSize = 1 << sectorShift;
    const perSector = sectorSize / 4;
    const sectorCount = Math.ceil(bytes.byteLength / sectorSize);
    const miniCutoff = view.getUint32(56, true);

    const offsetOf = (sector: number) => {
        const offset = (sector + 1) * sectorSize;
        if (sector >= FREE_SECTOR || offset >= bytes.byteLength) throw corrupt();
        return offset;
    };
    const u32 = (offset: number) => {
        if (offset + 4 > bytes.byteLength) throw corrupt();
        return view.getUint32(offset, true);
    };

    // FAT sectors listed in the header (109 entries), then in the DIFAT chain.
    const fatSectors: number[] = [];
    for (let i = 0; i < 109; i += 1) {
        const sector = u32(76 + i * 4);
        if (sector < FREE_SECTOR) fatSectors.push(sector);
    }
    let difat = u32(68);
    for (let hops = 0; difat < FREE_SECTOR; hops += 1) {
        if (hops > sectorCount) throw corrupt();
        const base = offsetOf(difat);
        for (let i = 0; i < perSector - 1; i += 1) {
            const sector = u32(base + i * 4);
            if (sector < FREE_SECTOR) fatSectors.push(sector);
        }
        if (fatSectors.length > sectorCount) throw corrupt();
        difat = u32(base + (perSector - 1) * 4);
    }

    const fat = new Uint32Array(fatSectors.length * perSector).fill(0xffffffff);
    fatSectors.forEach((sector, index) => {
        const base = offsetOf(sector);
        for (let i = 0; i < perSector && base + i * 4 + 4 <= bytes.byteLength; i += 1) {
            fat[index * perSector + i] = view.getUint32(base + i * 4, true);
        }
    });

    const chain = (start: number, table: Uint32Array, maxSector = table.length): number[] => {
        const limit = Math.min(table.length, maxSector);
        const out: number[] = [];
        const seen = new Uint8Array(limit);
        for (let sector = start; sector < FREE_SECTOR; sector = table[sector]) {
            if (sector >= limit || seen[sector]) throw corrupt();
            seen[sector] = 1;
            out.push(sector);
        }
        return out;
    };

    const readChain = (start: number, size: number, cap: number): Uint8Array => {
        if (size > cap) throw new OfficePreviewError('Stream too large');
        const sectors = chain(start, fat, sectorCount);
        const targetSize = Math.min(size, sectors.length * sectorSize);
        const out = new Uint8Array(targetSize);
        let written = 0;
        for (const sector of sectors) {
            if (written >= targetSize) break;
            const offset = offsetOf(sector);
            const part = bytes.subarray(
                offset,
                Math.min(offset + sectorSize, offset + targetSize - written, bytes.byteLength),
            );
            out.set(part, written);
            written += part.byteLength;
        }
        return written === out.byteLength ? out : out.slice(0, written);
    };

    const directoryChain = chain(u32(48), fat, sectorCount);
    const perDirectorySector = sectorSize / 128;
    const entryCount = Math.min(directoryChain.length * perDirectorySector, MAX_DIRECTORY_ENTRIES);
    if (!entryCount) throw corrupt();

    const entryAt = (index: number): DirectoryEntry => {
        const base = offsetOf(directoryChain[Math.floor(index / perDirectorySector)]) + (index % perDirectorySector) * 128;
        if (base + 128 > bytes.byteLength) throw corrupt();
        const nameBytes = Math.min(Math.max(view.getUint16(base + 64, true) - 2, 0), 62);
        return {
            name: new TextDecoder('utf-16le').decode(bytes.subarray(base, base + nameBytes)).toLowerCase(),
            type: bytes[base + 66],
            left: u32(base + 68),
            right: u32(base + 72),
            child: u32(base + 76),
            start: u32(base + 116),
            size: u32(base + 120),
        };
    };

    const root = entryAt(0);
    // Only the root entry's direct stream children (embedded storages carry their own sub-documents).
    const rootStreams = new Map<string, DirectoryEntry>();
    const seen = new Uint8Array(entryCount);
    const stack = [root.child];
    while (stack.length) {
        const index = stack.pop()!;
        if (index >= entryCount || seen[index]) continue;
        seen[index] = 1;
        const entry = entryAt(index);
        if (entry.type === 2 && entry.name && !rootStreams.has(entry.name)) {
            rootStreams.set(entry.name, entry);
        }
        stack.push(entry.left, entry.right);
    }

    // Lazy MiniStream + MiniFAT initialization (only constructed if a small stream is actually read).
    let cachedMiniStream: Uint8Array | null = null;
    let cachedMiniFat: Uint32Array | null = null;
    const ensureMini = () => {
        if (!cachedMiniStream) {
            cachedMiniStream = readChain(root.start, root.size, maxStreamBytes);
        }
        if (!cachedMiniFat) {
            const miniFatSectors = chain(u32(60), fat, sectorCount);
            const table = new Uint32Array(miniFatSectors.length * perSector).fill(0xffffffff);
            miniFatSectors.forEach((sector, index) => {
                const base = offsetOf(sector);
                for (let i = 0; i < perSector && base + i * 4 + 4 <= bytes.byteLength; i += 1) {
                    table[index * perSector + i] = view.getUint32(base + i * 4, true);
                }
            });
            cachedMiniFat = table;
        }
        return { miniStream: cachedMiniStream, miniFat: cachedMiniFat };
    };

    return {
        listRootStreams: () => [...rootStreams.keys()],
        hasStream: (name: string) => rootStreams.has(name.toLowerCase()),
        readStream: (name: string, cap = maxStreamBytes): Uint8Array | null => {
            const entry = rootStreams.get(name.toLowerCase());
            if (!entry) return null;
            const effectiveCap = Math.min(cap, maxStreamBytes);
            if (entry.size > effectiveCap) throw new OfficePreviewError('Stream too large');
            if (entry.size === 0) return new Uint8Array(0);
            if (entry.size >= miniCutoff) return readChain(entry.start, entry.size, effectiveCap);

            const { miniStream, miniFat } = ensureMini();
            const maxMiniSectors = Math.ceil(miniStream.byteLength / 64);
            const miniSectors = chain(entry.start, miniFat, maxMiniSectors);
            const targetSize = Math.min(entry.size, miniSectors.length * 64, miniStream.byteLength);
            const out = new Uint8Array(targetSize);
            let written = 0;
            for (const sector of miniSectors) {
                if (written >= targetSize) break;
                const part = miniStream.subarray(sector * 64, Math.min(sector * 64 + 64, sector * 64 + targetSize - written));
                out.set(part, written);
                written += part.byteLength;
            }
            return written === out.byteLength ? out : out.slice(0, written);
        },
    };
}
