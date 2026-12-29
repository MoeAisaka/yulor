import { createHash } from 'node:crypto';
import {
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { dirname, extname, posix, resolve, sep } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

export const MAX_NATIVE_BUNDLE_ZIP_BYTES = 50 * 1024 * 1024;
export const MAX_NATIVE_BUNDLE_UNZIPPED_BYTES = 100 * 1024 * 1024;
export const MAX_NATIVE_BUNDLE_SINGLE_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_NATIVE_BUNDLE_FILES = 2_000;
export const SAFE_NATIVE_BUNDLE_ID_RE = /^[a-f0-9]{40}$/;

const MAX_RAW_ZIP_ENTRIES = MAX_NATIVE_BUNDLE_FILES * 2;
const MAX_ENTRY_PATH_LEN = 240;
const MAX_ENTRY_DEPTH = 16;
const MAX_BOMB_RATIO = 200;

const BLOCKED_BUNDLE_EXTENSIONS = new Set([
    '.php', '.phtml', '.phar', '.jsp', '.jspx', '.asp', '.aspx', '.cgi',
    '.exe', '.dll', '.so', '.dylib', '.sh', '.bash', '.zsh', '.bat', '.cmd',
    '.ps1', '.msi', '.dmg', '.pkg', '.deb', '.rpm', '.jar', '.war', '.class',
    '.py', '.pyc', '.rb', '.pl', '.com', '.scr', '.vbs',
]);

const BUNDLE_MIME_BY_EXT: Readonly<Record<string, string>> = Object.freeze({
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.cjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.map': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.eot': 'application/vnd.ms-fontobject',
    '.wasm': 'application/wasm',
    '.txt': 'text/plain; charset=utf-8',
    '.md': 'text/markdown; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.pdf': 'application/pdf',
});

export class NativeBundleError extends Error {
    readonly status: number;
    readonly code: string;

    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = 'NativeBundleError';
        this.status = status;
        this.code = code;
    }
}

const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

export function computeCrc32(buf: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

export function resolveNativeBundlesDir(): string {
    const custom = process.env.LMC_RESOURCE_HUB_BUNDLES_DIR?.trim();
    if (custom) return resolve(custom);
    const dataDir = process.env.DATA_DIR?.trim() || process.env.LMC_DATA_DIR?.trim() || './data';
    return resolve(dataDir, 'lmc-resource-hub-bundles');
}

function resolveBundleDirPath(bundleId: string): string | null {
    if (!SAFE_NATIVE_BUNDLE_ID_RE.test(bundleId)) return null;
    const root = resolveNativeBundlesDir();
    const full = resolve(root, bundleId);
    if (!full.startsWith(root + sep)) return null;
    return full;
}

function resolveBundleZipPath(bundleId: string): string | null {
    if (!SAFE_NATIVE_BUNDLE_ID_RE.test(bundleId)) return null;
    const root = resolveNativeBundlesDir();
    const full = resolve(root, `${bundleId}.zip`);
    if (!full.startsWith(root + sep)) return null;
    return full;
}

export interface BundleManifest {
    entryFile: string;
    fileCount: number;
    totalUncompressedBytes: number;
    files: string[];
}

interface ParsedZipEntry {
    rawName: string;
    bytes: Buffer;
}

function isIgnorableMetadataPath(rawName: string): boolean {
    const parts = rawName.split('/').filter(Boolean);
    if (parts.length === 0) return true;
    if (parts[0] === '__MACOSX') return true;
    const leaf = parts[parts.length - 1];
    if (leaf === '.DS_Store' || leaf === 'Thumbs.db' || leaf.startsWith('._')) return true;
    return false;
}

function validateAndSplitZipPath(rawName: string): string[] {
    if (!rawName || rawName.length > MAX_ENTRY_PATH_LEN) {
        throw new NativeBundleError(400, 'invalid_bundle_path', '压缩包内包含超长或无效文件路径');
    }
    if (/[\x00-\x1f\x7f\\]/.test(rawName)) {
        throw new NativeBundleError(400, 'invalid_bundle_path', '压缩包内包含非法字符或反斜杠路径');
    }
    if (rawName.startsWith('/') || /^[A-Za-z]:/.test(rawName)) {
        throw new NativeBundleError(400, 'invalid_bundle_path', '压缩包内禁止包含绝对路径');
    }
    const parts = rawName.split('/');
    if (parts.length > MAX_ENTRY_DEPTH) {
        throw new NativeBundleError(400, 'invalid_bundle_path', `压缩包目录层级过深（最多 ${MAX_ENTRY_DEPTH} 层）`);
    }
    for (const seg of parts) {
        if (!seg || seg === '.' || seg === '..') {
            throw new NativeBundleError(400, 'invalid_bundle_path', '压缩包内禁止包含路径穿越（..）或空路径段');
        }
        if (seg.startsWith('.')) {
            throw new NativeBundleError(400, 'hidden_bundle_file', `压缩包禁止包含隐藏文件或目录：${seg}`);
        }
    }
    return parts;
}

function parseZipArchive(zipBytes: Buffer): ParsedZipEntry[] {
    if (zipBytes.length < 22) {
        throw new NativeBundleError(400, 'invalid_zip', '无效的 ZIP 压缩包');
    }
    if (zipBytes.length > MAX_NATIVE_BUNDLE_ZIP_BYTES) {
        throw new NativeBundleError(413, 'bundle_too_large', `项目包大小超过上限 ${Math.round(MAX_NATIVE_BUNDLE_ZIP_BYTES / (1024 * 1024))} MB`);
    }

    // Locate End of Central Directory (EOCD) signature PK\x05\x06 from tail.
    const minOffset = Math.max(0, zipBytes.length - 65557);
    let eocdOffset = -1;
    for (let i = zipBytes.length - 22; i >= minOffset; i -= 1) {
        if (
            zipBytes[i] === 0x50
            && zipBytes[i + 1] === 0x4b
            && zipBytes[i + 2] === 0x05
            && zipBytes[i + 3] === 0x06
        ) {
            const commentLen = zipBytes.readUInt16LE(i + 20);
            if (i + 22 + commentLen === zipBytes.length) {
                eocdOffset = i;
                break;
            }
        }
    }
    if (eocdOffset < 0) {
        throw new NativeBundleError(400, 'invalid_zip', '无法识别 ZIP 目录结构，请确认上传标准 .zip 文件');
    }

    const diskNumber = zipBytes.readUInt16LE(eocdOffset + 4);
    const cdStartDisk = zipBytes.readUInt16LE(eocdOffset + 6);
    const entriesOnDisk = zipBytes.readUInt16LE(eocdOffset + 8);
    const totalEntries = zipBytes.readUInt16LE(eocdOffset + 10);
    const cdSize = zipBytes.readUInt32LE(eocdOffset + 12);
    const cdOffset = zipBytes.readUInt32LE(eocdOffset + 16);

    if (diskNumber !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
        throw new NativeBundleError(400, 'unsupported_zip', '暂不支持分卷 ZIP 压缩包');
    }
    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
        throw new NativeBundleError(400, 'unsupported_zip', '暂不支持 Zip64 格式，请使用标准 ZIP 打包');
    }
    if (totalEntries > MAX_RAW_ZIP_ENTRIES) {
        throw new NativeBundleError(400, 'too_many_bundle_files', `压缩包文件条目过多（最多支持 ${MAX_NATIVE_BUNDLE_FILES} 个文件）`);
    }
    if (cdOffset + cdSize > eocdOffset) {
        throw new NativeBundleError(400, 'invalid_zip', 'ZIP 中央目录边界损坏');
    }

    const entries: ParsedZipEntry[] = [];
    let cursor = cdOffset;
    let totalUncompressed = 0;

    for (let idx = 0; idx < totalEntries; idx += 1) {
        if (cursor + 46 > cdOffset + cdSize) {
            throw new NativeBundleError(400, 'invalid_zip', 'ZIP 中央目录条目截断');
        }
        if (zipBytes.readUInt32LE(cursor) !== 0x02014b50) {
            throw new NativeBundleError(400, 'invalid_zip', 'ZIP 中央目录签名无效');
        }
        const versionMadeBy = zipBytes.readUInt16LE(cursor + 4);
        const flags = zipBytes.readUInt16LE(cursor + 8);
        const method = zipBytes.readUInt16LE(cursor + 10);
        const expectedCrc = zipBytes.readUInt32LE(cursor + 16);
        const compSize = zipBytes.readUInt32LE(cursor + 20);
        const uncompSize = zipBytes.readUInt32LE(cursor + 24);
        const nameLen = zipBytes.readUInt16LE(cursor + 28);
        const extraLen = zipBytes.readUInt16LE(cursor + 30);
        const commentLen = zipBytes.readUInt16LE(cursor + 32);
        const externalAttr = zipBytes.readUInt32LE(cursor + 38);
        const localHeaderOffset = zipBytes.readUInt32LE(cursor + 42);

        const nameStart = cursor + 46;
        const nextCursor = nameStart + nameLen + extraLen + commentLen;
        if (nextCursor > cdOffset + cdSize) {
            throw new NativeBundleError(400, 'invalid_zip', 'ZIP 文件名元数据越界');
        }
        const rawName = zipBytes.subarray(nameStart, nameStart + nameLen).toString('utf8');
        cursor = nextCursor;

        if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0) {
            throw new NativeBundleError(400, 'encrypted_zip', '暂不支持加密 ZIP 压缩包');
        }

        // Check Unix mode bits (when creator OS is Unix = 3, or mode bits present in upper 16 bits).
        const creatorOs = versionMadeBy >>> 8;
        const unixMode = (externalAttr >>> 16) & 0o170000;
        if (creatorOs === 3 || unixMode !== 0) {
            if (unixMode === 0o120000) {
                throw new NativeBundleError(400, 'symlink_forbidden', `压缩包禁止包含符号链接：${rawName}`);
            }
            if (
                unixMode !== 0
                && unixMode !== 0o100000
                && unixMode !== 0o040000
            ) {
                throw new NativeBundleError(400, 'special_file_forbidden', `压缩包包含不允许的特殊文件类型：${rawName}`);
            }
        }

        // Skip explicit directory entries & OS metadata files.
        if (rawName.endsWith('/') || unixMode === 0o040000) {
            continue;
        }
        if (isIgnorableMetadataPath(rawName)) {
            continue;
        }

        if (entries.length >= MAX_NATIVE_BUNDLE_FILES) {
            throw new NativeBundleError(400, 'too_many_bundle_files', `压缩包内文件数超过上限 ${MAX_NATIVE_BUNDLE_FILES} 个`);
        }
        if (compSize === 0xffffffff || uncompSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
            throw new NativeBundleError(400, 'unsupported_zip', '暂不支持 Zip64 扩展条目');
        }
        if (uncompSize > MAX_NATIVE_BUNDLE_SINGLE_FILE_BYTES) {
            throw new NativeBundleError(413, 'bundle_file_too_large', `单文件体积超过上限 ${Math.round(MAX_NATIVE_BUNDLE_SINGLE_FILE_BYTES / (1024 * 1024))} MB：${rawName}`);
        }
        if (totalUncompressed + uncompSize > MAX_NATIVE_BUNDLE_UNZIPPED_BYTES) {
            throw new NativeBundleError(413, 'bundle_uncompressed_too_large', `解压后总大小超过上限 ${Math.round(MAX_NATIVE_BUNDLE_UNZIPPED_BYTES / (1024 * 1024))} MB`);
        }
        if (compSize > 0 && uncompSize > 1024 * 1024 && uncompSize / compSize > MAX_BOMB_RATIO) {
            throw new NativeBundleError(400, 'suspicious_compression_ratio', `压缩比异常（疑似压缩炸弹）：${rawName}`);
        }

        // Verify local file header matches bounds.
        if (localHeaderOffset + 30 > cdOffset) {
            throw new NativeBundleError(400, 'invalid_zip', 'ZIP 本地文件头越界');
        }
        if (zipBytes.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
            throw new NativeBundleError(400, 'invalid_zip', 'ZIP 本地文件头签名无效');
        }
        const lfhNameLen = zipBytes.readUInt16LE(localHeaderOffset + 26);
        const lfhExtraLen = zipBytes.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
        const dataEnd = dataStart + compSize;
        if (dataEnd > cdOffset) {
            throw new NativeBundleError(400, 'invalid_zip', 'ZIP 文件数据区越界');
        }
        const compSlice = zipBytes.subarray(dataStart, dataEnd);

        let fileBytes: Buffer;
        if (method === 0) {
            if (compSize !== uncompSize) {
                throw new NativeBundleError(400, 'invalid_zip', 'ZIP 未压缩条目长度不一致');
            }
            fileBytes = Buffer.from(compSlice);
        } else if (method === 8) {
            const maxAllowed = Math.min(
                MAX_NATIVE_BUNDLE_SINGLE_FILE_BYTES,
                MAX_NATIVE_BUNDLE_UNZIPPED_BYTES - totalUncompressed,
            );
            try {
                fileBytes = inflateRawSync(compSlice, { maxOutputLength: maxAllowed });
            } catch {
                throw new NativeBundleError(400, 'zip_inflate_failed', `解压失败或超出体积上限：${rawName}`);
            }
        } else {
            throw new NativeBundleError(400, 'unsupported_zip_method', `不支持的 ZIP 压缩算法（${method}）：请使用标准 Deflate 压缩`);
        }

        if (fileBytes.length !== uncompSize) {
            throw new NativeBundleError(400, 'invalid_zip', `文件解压长度与头信息不匹配：${rawName}`);
        }
        if (computeCrc32(fileBytes) !== expectedCrc) {
            throw new NativeBundleError(400, 'invalid_zip_crc', `文件 CRC32 校验失败：${rawName}`);
        }
        totalUncompressed += fileBytes.length;
        entries.push({ rawName, bytes: fileBytes });
    }

    if (entries.length === 0) {
        throw new NativeBundleError(400, 'empty_bundle', 'ZIP 压缩包内没有可用文件');
    }
    return entries;
}

export function saveNativeBundleZip(zipBytes: Buffer): {
    bundleId: string;
    sha256: string;
    size: number;
    entryFile: string;
    fileCount: number;
    totalUncompressedBytes: number;
} {
    const rawEntries = parseZipArchive(zipBytes);
    const splitEntries = rawEntries.map((entry) => ({
        parts: validateAndSplitZipPath(entry.rawName),
        bytes: entry.bytes,
    }));

    // Auto-strip a single common wrapper top-level folder (e.g. `dist/index.html`, `dist/assets/a.js`).
    const stripCommonRoot = splitEntries.length > 0
        && splitEntries.every((e) => e.parts.length >= 2 && e.parts[0] === splitEntries[0].parts[0]);

    const seenLower = new Set<string>();
    const normalized: Array<{ relPath: string; bytes: Buffer }> = [];
    let totalUncompressedBytes = 0;

    for (const entry of splitEntries) {
        const parts = stripCommonRoot ? entry.parts.slice(1) : entry.parts;
        const relPath = parts.join('/');
        const lower = relPath.toLowerCase();
        if (seenLower.has(lower)) {
            throw new NativeBundleError(400, 'duplicate_bundle_path', `压缩包存在重复或大小写冲突路径：${relPath}`);
        }
        seenLower.add(lower);
        const ext = extname(relPath).toLowerCase();
        if (BLOCKED_BUNDLE_EXTENSIONS.has(ext)) {
            throw new NativeBundleError(400, 'blocked_bundle_file_type', `静态项目包禁止包含服务端脚本或可执行文件：${relPath}`);
        }
        totalUncompressedBytes += entry.bytes.length;
        normalized.push({ relPath, bytes: entry.bytes });
    }

    // Resolve root HTML entry file.
    const rootFiles = normalized.filter((f) => !f.relPath.includes('/'));
    const exactIndex = rootFiles.find((f) => f.relPath.toLowerCase() === 'index.html')
        ?? rootFiles.find((f) => f.relPath.toLowerCase() === 'index.htm');
    const rootHtmls = rootFiles.filter((f) => /\.html?$/i.test(f.relPath));
    const entryFile = exactIndex?.relPath ?? (rootHtmls.length === 1 ? rootHtmls[0].relPath : null);
    if (!entryFile) {
        throw new NativeBundleError(400, 'missing_bundle_entry', '静态项目包根目录必须包含 index.html（或唯一 HTML 入口文件）');
    }

    const sha256 = createHash('sha256').update(zipBytes).digest('hex');
    const bundleId = sha256.slice(0, 40);
    const rootDir = resolveNativeBundlesDir();
    mkdirSync(rootDir, { recursive: true, mode: 0o700 });

    const targetDir = resolveBundleDirPath(bundleId);
    const targetZip = resolveBundleZipPath(bundleId);
    if (!targetDir || !targetZip) {
        throw new NativeBundleError(500, 'bundle_path_error', '无法解析项目包存储路径');
    }

    const manifest: BundleManifest = {
        entryFile,
        fileCount: normalized.length,
        totalUncompressedBytes,
        files: normalized.map((f) => f.relPath).sort(),
    };

    const needDir = !existsSync(targetDir);
    const needZip = !existsSync(targetZip);
    if (needDir || needZip) {
        const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
        const tmpDir = `${targetDir}.${suffix}`;
        const tmpZip = `${targetZip}.${suffix}`;
        let createdTargetDir = false;
        let createdTargetZip = false;
        try {
            if (needDir) {
                mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
                for (const file of normalized) {
                    const dst = resolve(tmpDir, file.relPath);
                    if (!dst.startsWith(tmpDir + sep)) {
                        throw new NativeBundleError(400, 'invalid_bundle_path', '文件路径越界');
                    }
                    mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
                    writeFileSync(dst, file.bytes, { mode: 0o600 });
                }
                writeFileSync(resolve(tmpDir, '.yulor-manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
            }
            if (needZip) {
                writeFileSync(tmpZip, zipBytes, { mode: 0o600 });
            }
            // Commit extracted directory first, then ZIP archive; on any failure roll back both.
            if (needDir) {
                try {
                    renameSync(tmpDir, targetDir);
                    createdTargetDir = true;
                } catch (renameErr) {
                    if (existsSync(targetDir)) {
                        rmSync(tmpDir, { recursive: true, force: true });
                    } else {
                        throw renameErr;
                    }
                }
            }
            if (needZip) {
                try {
                    renameSync(tmpZip, targetZip);
                    createdTargetZip = true;
                } catch (renameErr) {
                    if (existsSync(targetZip)) {
                        try { unlinkSync(tmpZip); } catch { /* ignore */ }
                    } else {
                        throw renameErr;
                    }
                }
            }
        } catch (err) {
            try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
            try { unlinkSync(tmpZip); } catch { /* ignore */ }
            if (createdTargetDir && !createdTargetZip) {
                try { rmSync(targetDir, { recursive: true, force: true }); } catch { /* ignore */ }
            }
            throw err;
        }
    }

    return {
        bundleId,
        sha256,
        size: zipBytes.length,
        entryFile,
        fileCount: normalized.length,
        totalUncompressedBytes,
    };
}

export function readNativeBundleManifest(bundleId: string): BundleManifest | null {
    const dir = resolveBundleDirPath(bundleId);
    if (!dir || !existsSync(dir)) return null;
    try {
        const rootReal = realpathSync(resolveNativeBundlesDir());
        const dirReal = realpathSync(dir);
        if (!dirReal.startsWith(rootReal + sep)) return null;
        const manifestPath = resolve(dirReal, '.yulor-manifest.json');
        if (!existsSync(manifestPath)) return null;
        const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as Partial<BundleManifest>;
        if (typeof parsed.entryFile !== 'string' || !Array.isArray(parsed.files)) return null;
        return {
            entryFile: parsed.entryFile,
            fileCount: typeof parsed.fileCount === 'number' ? parsed.fileCount : parsed.files.length,
            totalUncompressedBytes: typeof parsed.totalUncompressedBytes === 'number' ? parsed.totalUncompressedBytes : 0,
            files: parsed.files.filter((x): x is string => typeof x === 'string'),
        };
    } catch {
        return null;
    }
}

export function existsNativeBundle(bundleId: string): boolean {
    const dir = resolveBundleDirPath(bundleId);
    const zip = resolveBundleZipPath(bundleId);
    if (!dir || !zip) return false;
    return existsSync(dir) && existsSync(zip);
}

export function readNativeBundleZip(bundleId: string): Buffer | null {
    const zip = resolveBundleZipPath(bundleId);
    if (!zip || !existsSync(zip)) return null;
    try {
        const ls = lstatSync(zip);
        if (!ls.isFile() || ls.isSymbolicLink()) return null;
        const rootReal = realpathSync(resolveNativeBundlesDir());
        const zipReal = realpathSync(zip);
        if (!zipReal.startsWith(rootReal + sep)) return null;
        return readFileSync(zipReal);
    } catch {
        return null;
    }
}

export function unlinkNativeBundle(bundleId: string): void {
    const dir = resolveBundleDirPath(bundleId);
    const zip = resolveBundleZipPath(bundleId);
    if (dir && existsSync(dir)) {
        try {
            const rootReal = realpathSync(resolveNativeBundlesDir());
            const dirReal = realpathSync(dir);
            if (dirReal.startsWith(rootReal + sep)) {
                rmSync(dirReal, { recursive: true, force: true });
            }
        } catch { /* ignore */ }
    }
    if (zip && existsSync(zip)) {
        try {
            const rootReal = realpathSync(resolveNativeBundlesDir());
            const zipReal = realpathSync(zip);
            if (zipReal.startsWith(rootReal + sep)) {
                unlinkSync(zipReal);
            }
        } catch { /* ignore */ }
    }
}

function readConfinedFileInBundle(bundleDirReal: string, relPath: string): Buffer | null {
    if (!relPath || relPath.startsWith('.') || relPath.includes('/.') || relPath.includes('\0') || relPath.includes('\\')) {
        return null;
    }
    const normalized = posix.normalize(relPath).replace(/^\/+/, '');
    if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
        return null;
    }
    const full = resolve(bundleDirReal, normalized);
    if (!full.startsWith(bundleDirReal + sep)) return null;
    if (!existsSync(full)) return null;
    try {
        const st = lstatSync(full);
        if (!st.isFile() || st.isSymbolicLink()) return null;
        const real = realpathSync(full);
        if (!real.startsWith(bundleDirReal + sep)) return null;
        return readFileSync(real);
    } catch {
        return null;
    }
}

export function mimeTypeForBundlePath(relPath: string): string {
    const ext = extname(relPath).toLowerCase();
    return BUNDLE_MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

/**
 * Rewrites root-relative asset references (`src="/assets/..."`, `href="/favicon.svg"`) inside an
 * HTML document when served under a non-root prefix (`appPrefix`), skipping `<script>`, `<style>`,
 * HTML comments, and attribute values that are already prefixed or use URI schemes (`data:`, `http:`, `//`).
 * Under wildcard per-app subdomains (`appPrefix === ''`), bundles are served natively at `/` with zero rewriting.
 */
export function rewriteBundleHtmlAssetUrls(
    html: string,
    appPrefix: string,
    bundleFiles: ReadonlySet<string>,
): string {
    const cleanPrefix = appPrefix.replace(/\/+$/, '');
    if (!cleanPrefix) return html;
    const prefixRel = `${cleanPrefix.replace(/^\/+/, '')}/`;

    const REWRITABLE_ATTRS = new Set(['src', 'href', 'poster', 'data-src']);

    const rewriteTagAttributes = (tag: string): string => {
        // Parse attributes sequentially with proper quote state so inner attribute-like strings
        // inside quoted values (e.g., `src="data:image/svg+xml,<svg><a href='/logo.svg'/></svg>"`)
        // are NEVER scanned or rewritten.
        const n = tag.length;
        let idx = 1;
        // Skip tag name
        while (idx < n && !/[\s/>]/.test(tag[idx])) idx += 1;
        let rebuilt = tag.slice(0, idx);
        while (idx < n) {
            const wsStart = idx;
            while (idx < n && /\s/.test(tag[idx])) idx += 1;
            rebuilt += tag.slice(wsStart, idx);
            if (idx >= n || tag[idx] === '>' || tag[idx] === '/') {
                rebuilt += tag.slice(idx);
                break;
            }
            const nameStart = idx;
            while (idx < n && !/[\s=/>]/.test(tag[idx])) idx += 1;
            const attrName = tag.slice(nameStart, idx);
            const afterName = idx;
            while (idx < n && /\s/.test(tag[idx])) idx += 1;
            if (idx >= n || tag[idx] !== '=') {
                rebuilt += tag.slice(nameStart, idx);
                continue;
            }
            idx += 1; // skip '='
            while (idx < n && /\s/.test(tag[idx])) idx += 1;
            const lhs = tag.slice(nameStart, idx);
            if (idx >= n) {
                rebuilt += lhs;
                break;
            }
            const ch = tag[idx];
            if (ch === '"' || ch === "'") {
                const quote = ch;
                const valStart = idx + 1;
                const valEnd = tag.indexOf(quote, valStart);
                if (valEnd < 0) {
                    rebuilt += tag.slice(nameStart);
                    break;
                }
                const rawVal = tag.slice(valStart, valEnd);
                let nextVal = rawVal;
                if (REWRITABLE_ATTRS.has(attrName.toLowerCase()) && rawVal.startsWith('/') && !rawVal.startsWith('//')) {
                    const tail = rawVal.slice(1);
                    const pathOnly = tail.split(/[?#]/, 1)[0];
                    if (pathOnly && !pathOnly.startsWith(prefixRel)) {
                        const decoded = (() => {
                            try { return decodeURIComponent(pathOnly); } catch { return pathOnly; }
                        })();
                        if (bundleFiles.has(decoded) || bundleFiles.has(pathOnly)) {
                            nextVal = `${cleanPrefix}/${tail}`;
                        }
                    }
                }
                rebuilt += `${lhs}${quote}${nextVal}${quote}`;
                idx = valEnd + 1;
            } else {
                const valStart = idx;
                while (idx < n && !/[\s>]/.test(tag[idx])) idx += 1;
                rebuilt += tag.slice(nameStart, idx);
            }
            void afterName;
        }
        return rebuilt;
    };

    // Walk HTML skipping comments, <script>...</script>, and <style>...</style> blocks cleanly.
    let out = '';
    let i = 0;
    const len = html.length;
    while (i < len) {
        const lt = html.indexOf('<', i);
        if (lt < 0) {
            out += html.slice(i);
            break;
        }
        out += html.slice(i, lt);
        if (html.startsWith('<!--', lt)) {
            const endComment = html.indexOf('-->', lt + 4);
            const end = endComment >= 0 ? endComment + 3 : len;
            out += html.slice(lt, end);
            i = end;
            continue;
        }
        const rawBlockMatch = /^<(script|style)\b/i.exec(html.slice(lt, lt + 16));
        if (rawBlockMatch) {
            const tagName = rawBlockMatch[1].toLowerCase();
            // Find end of opening tag respecting quoted attribute values
            let pos = lt + 1;
            let inQuote: string | null = null;
            while (pos < len) {
                const ch = html[pos];
                if (inQuote) {
                    if (ch === inQuote) inQuote = null;
                } else if (ch === '"' || ch === "'") {
                    inQuote = ch;
                } else if (ch === '>') {
                    pos += 1;
                    break;
                }
                pos += 1;
            }
            const openTag = html.slice(lt, pos);
            out += tagName === 'script' ? rewriteTagAttributes(openTag) : openTag;
            const closeRe = new RegExp(`</${tagName}\\s*>`, 'i');
            const rest = html.slice(pos);
            const closeMatch = closeRe.exec(rest);
            if (!closeMatch) {
                out += rest;
                break;
            }
            const bodyEnd = pos + closeMatch.index + closeMatch[0].length;
            out += html.slice(pos, bodyEnd);
            i = bodyEnd;
            continue;
        }
        // Regular HTML tag: scan to closing '>' while respecting quotes so '>' inside attributes never splits early.
        let pos = lt + 1;
        let inQuote: string | null = null;
        while (pos < len) {
            const ch = html[pos];
            if (inQuote) {
                if (ch === inQuote) inQuote = null;
            } else if (ch === '"' || ch === "'") {
                inQuote = ch;
            } else if (ch === '>') {
                pos += 1;
                break;
            }
            pos += 1;
        }
        out += rewriteTagAttributes(html.slice(lt, pos));
        i = pos;
    }
    return out;
}

export function rewriteBundleCssAssetUrls(
    css: string,
    appPrefix: string,
    bundleFiles: ReadonlySet<string>,
): string {
    const cleanPrefix = appPrefix.replace(/\/+$/, '');
    if (!cleanPrefix) return css;
    const prefixRel = `${cleanPrefix.replace(/^\/+/, '')}/`;
    return css.replace(
        /url\(\s*(["']?)\/([^"'/#?)\s][^"')]*)\1\s*\)/gi,
        (full, quote: string, tail: string) => {
            const pathOnly = tail.split(/[?#]/, 1)[0];
            if (!pathOnly || pathOnly.startsWith(prefixRel)) return full;
            const decoded = (() => {
                try { return decodeURIComponent(pathOnly); } catch { return pathOnly; }
            })();
            if (!bundleFiles.has(decoded) && !bundleFiles.has(pathOnly)) {
                return full;
            }
            return `url(${quote}${cleanPrefix}/${tail}${quote})`;
        },
    );
}

export function readNativeBundleResponseFile(
    bundleId: string,
    rawSubPath: string,
    opts?: { allowSpaFallback?: boolean; appPrefix?: string },
): {
    bytes: Buffer;
    contentType: string;
    isHtml: boolean;
    resolvedPath: string;
} | null {
    const dir = resolveBundleDirPath(bundleId);
    if (!dir || !existsSync(dir)) return null;
    let dirReal: string;
    try {
        const rootReal = realpathSync(resolveNativeBundlesDir());
        dirReal = realpathSync(dir);
        if (!dirReal.startsWith(rootReal + sep)) return null;
    } catch {
        return null;
    }
    const manifest = readNativeBundleManifest(bundleId);
    const entryFile = manifest?.entryFile || 'index.html';
    const cleanSub = rawSubPath.replace(/^\/+/, '');
    const candidates: string[] = [];
    if (!cleanSub) {
        candidates.push(entryFile);
    } else {
        candidates.push(cleanSub);
        if (!extname(cleanSub)) {
            candidates.push(`${cleanSub.replace(/\/+$/, '')}/index.html`);
        }
    }

    let resolvedPath: string | null = null;
    let bytes: Buffer | null = null;
    for (const candidate of candidates) {
        const found = readConfinedFileInBundle(dirReal, candidate);
        if (found) {
            resolvedPath = candidate;
            bytes = found;
            break;
        }
    }
    if (!bytes && opts?.allowSpaFallback && !extname(cleanSub)) {
        const fallback = readConfinedFileInBundle(dirReal, entryFile);
        if (fallback) {
            resolvedPath = entryFile;
            bytes = fallback;
        }
    }
    if (!bytes || !resolvedPath) return null;

    const contentType = mimeTypeForBundlePath(resolvedPath);
    const isHtml = contentType.startsWith('text/html');
    if (opts?.appPrefix && manifest) {
        const fileSet = new Set(manifest.files);
        if (isHtml) {
            bytes = Buffer.from(rewriteBundleHtmlAssetUrls(bytes.toString('utf8'), opts.appPrefix, fileSet), 'utf8');
        } else if (contentType.startsWith('text/css')) {
            bytes = Buffer.from(rewriteBundleCssAssetUrls(bytes.toString('utf8'), opts.appPrefix, fileSet), 'utf8');
        }
    }
    return { bytes, contentType, isHtml, resolvedPath };
}

export function buildZipDownloadDisposition(rawFilename: string | undefined, fallbackId: string): string {
    const base = (rawFilename ?? '')
        .replace(/[\r\n\x00-\x1f\x7f"\\/;]+/g, ' ')
        .trim();
    const cleaned = /\.zip$/i.test(base)
        ? base.slice(0, 150)
        : `${(base || fallbackId.replace(/[^A-Za-z0-9._-]/g, '_')).slice(0, 144)}.zip`;
    const asciiFallback = cleaned.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_').trim() || 'bundle.zip';
    const encoded = encodeURIComponent(cleaned).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
    return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/** Pure-Node standard Deflate ZIP builder (useful for tests and directory packaging). */
export function createStandardZip(files: ReadonlyArray<{ name: string; data: Buffer | string }>): Buffer {
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;

    for (const file of files) {
        const nameBuf = Buffer.from(file.name, 'utf8');
        const raw = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8');
        const crc = computeCrc32(raw);
        const deflated = deflateRawSync(raw);
        const useDeflate = deflated.length < raw.length;
        const payload = useDeflate ? deflated : raw;
        const method = useDeflate ? 8 : 0;

        const lfh = Buffer.alloc(30);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4); // version needed
        lfh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
        lfh.writeUInt16LE(method, 8);
        lfh.writeUInt16LE(0, 10);
        lfh.writeUInt16LE(0, 12);
        lfh.writeUInt32LE(crc, 14);
        lfh.writeUInt32LE(payload.length, 18);
        lfh.writeUInt32LE(raw.length, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        lfh.writeUInt16LE(0, 28);
        localParts.push(lfh, nameBuf, payload);

        const cdh = Buffer.alloc(46);
        cdh.writeUInt32LE(0x02014b50, 0);
        cdh.writeUInt16LE((3 << 8) | 20, 4); // Unix + v2.0
        cdh.writeUInt16LE(20, 6);
        cdh.writeUInt16LE(0x0800, 8);
        cdh.writeUInt16LE(method, 10);
        cdh.writeUInt16LE(0, 12);
        cdh.writeUInt16LE(0, 14);
        cdh.writeUInt32LE(crc, 16);
        cdh.writeUInt32LE(payload.length, 20);
        cdh.writeUInt32LE(raw.length, 24);
        cdh.writeUInt16LE(nameBuf.length, 28);
        cdh.writeUInt16LE(0, 30);
        cdh.writeUInt16LE(0, 32);
        cdh.writeUInt16LE(0, 34);
        cdh.writeUInt16LE(0, 36);
        cdh.writeUInt32LE((0o100644 << 16) >>> 0, 38);
        cdh.writeUInt32LE(offset, 42);
        centralParts.push(cdh, nameBuf);

        offset += lfh.length + nameBuf.length + payload.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralBuf, eocd]);
}

export function listBundleRootFiles(bundleId: string): string[] {
    const dir = resolveBundleDirPath(bundleId);
    if (!dir || !existsSync(dir)) return [];
    try {
        return readdirSync(dir).filter((f) => !f.startsWith('.'));
    } catch {
        return [];
    }
}
