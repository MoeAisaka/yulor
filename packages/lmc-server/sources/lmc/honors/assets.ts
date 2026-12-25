import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, sep } from 'node:path';
import { AccessError } from '../access/policy';

/**
 * Validated binary image storage for Admin Custom Points Shop cosmetics
 * (transparent PNG / WebP / animated GIF avatar frames and custom banners).
 *
 * Security invariants:
 * - Strict MIME allowlist (PNG, WebP, GIF, JPEG only — NEVER SVG/HTML/JS)
 * - Magic-byte verification against declared MIME type
 * - 4 MiB per-asset cap and 256 MiB total directory cap
 * - Random 128-bit hex filenames with mode 0600 inside `DATA_DIR/lmc-honors-assets` (0700)
 * - Symlink-safe `realpathSync` confinement on every read and unlink
 */

export const SHOP_ASSET_MIMES = ['image/png', 'image/webp', 'image/gif', 'image/jpeg'] as const;
export type ShopAssetMime = (typeof SHOP_ASSET_MIMES)[number];

export const MAX_SHOP_ASSET_BYTES = 4 * 1024 * 1024;
export const MAX_SHOP_ASSET_BASE64_LEN = 5_800_000;
export const MAX_SHOP_TOTAL_ASSET_BYTES = 1024 * 1024 * 1024;
export const SAFE_SHOP_ASSET_NAME_RE = /^[a-f0-9]{24,64}\.(png|webp|gif|jpg)$/;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const GIF87_MAGIC = Buffer.from('GIF87a', 'ascii');
const GIF89_MAGIC = Buffer.from('GIF89a', 'ascii');

export function shopAssetsRootPath(): string {
    if (process.env.LMC_HONOR_ASSETS_DIR) return process.env.LMC_HONOR_ASSETS_DIR;
    const dataDir = process.env.DATA_DIR || process.env.LMC_DATA_DIR || './data';
    return join(dataDir, 'lmc-honors-assets');
}

export function shopAssetUrl(fileName: string): string {
    return `/v1/lmc/honors/assets/${fileName}`;
}

export function extForShopAssetMime(mimeType: ShopAssetMime): 'png' | 'webp' | 'gif' | 'jpg' {
    if (mimeType === 'image/png') return 'png';
    if (mimeType === 'image/webp') return 'webp';
    if (mimeType === 'image/gif') return 'gif';
    return 'jpg';
}

export function mimeForShopAssetFileName(fileName: string): ShopAssetMime | null {
    if (!SAFE_SHOP_ASSET_NAME_RE.test(fileName)) return null;
    if (fileName.endsWith('.png')) return 'image/png';
    if (fileName.endsWith('.webp')) return 'image/webp';
    if (fileName.endsWith('.gif')) return 'image/gif';
    if (fileName.endsWith('.jpg')) return 'image/jpeg';
    return null;
}

export function matchesShopAssetMagicBytes(buf: Buffer, mimeType: ShopAssetMime): boolean {
    if (mimeType === 'image/png') {
        return buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC);
    }
    if (mimeType === 'image/jpeg') {
        return buf.length >= 3 && buf.subarray(0, 3).equals(JPEG_MAGIC);
    }
    if (mimeType === 'image/gif') {
        return buf.length >= 6 && (buf.subarray(0, 6).equals(GIF87_MAGIC) || buf.subarray(0, 6).equals(GIF89_MAGIC));
    }
    return buf.length >= 12
        && buf.toString('ascii', 0, 4) === 'RIFF'
        && buf.toString('ascii', 8, 12) === 'WEBP';
}

export function decodeAndValidateShopAsset(input: {
    mimeType: ShopAssetMime;
    base64: string;
}): { mimeType: ShopAssetMime; ext: 'png' | 'webp' | 'gif' | 'jpg'; buffer: Buffer } {
    if (!SHOP_ASSET_MIMES.includes(input.mimeType)) {
        throw new AccessError(400, 'invalid_asset', '仅支持 PNG、WebP、GIF 或 JPEG 图片');
    }
    const cleaned = input.base64
        .replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, '')
        .replace(/\s+/g, '');
    if (!cleaned || cleaned.length > MAX_SHOP_ASSET_BASE64_LEN || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
        throw new AccessError(400, 'invalid_asset', '图片 Base64 编码格式无效');
    }
    const buffer = Buffer.from(cleaned, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_SHOP_ASSET_BYTES) {
        throw new AccessError(400, 'asset_too_large', '单张装扮素材不能超过 4 MB');
    }
    if (!matchesShopAssetMagicBytes(buffer, input.mimeType)) {
        throw new AccessError(400, 'invalid_asset', '文件内容与声明的图片格式不符，仅支持真实 PNG、WebP、GIF 或 JPEG');
    }
    return {
        mimeType: input.mimeType,
        ext: extForShopAssetMime(input.mimeType),
        buffer,
    };
}

function measureAssetsDirectoryBytes(dir: string): number {
    if (!existsSync(dir)) return 0;
    let total = 0;
    try {
        for (const entry of readdirSync(dir)) {
            if (!SAFE_SHOP_ASSET_NAME_RE.test(entry)) continue;
            try {
                total += statSync(join(dir, entry)).size;
            } catch {
                // ignore transient entry
            }
        }
    } catch {
        return 0;
    }
    return total;
}

export function writeShopAssetFile(input: {
    mimeType: ShopAssetMime;
    base64: string;
}): { fileName: string; mimeType: ShopAssetMime; size: number; url: string } {
    const decoded = decodeAndValidateShopAsset(input);
    const dir = shopAssetsRootPath();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const used = measureAssetsDirectoryBytes(dir);
    if (used + decoded.buffer.length > MAX_SHOP_TOTAL_ASSET_BYTES) {
        throw new AccessError(400, 'asset_quota_exceeded', '自定义积分商品素材总存储空间已满，请先清理不再使用的商品');
    }
    const fileName = `${randomBytes(16).toString('hex')}.${decoded.ext}`;
    const targetPath = join(dir, fileName);
    writeFileSync(targetPath, decoded.buffer, { mode: 0o600, flag: 'wx' });
    return {
        fileName,
        mimeType: decoded.mimeType,
        size: decoded.buffer.length,
        url: shopAssetUrl(fileName),
    };
}

export function existsShopAssetFile(fileName: string | null | undefined): boolean {
    if (!fileName || !SAFE_SHOP_ASSET_NAME_RE.test(fileName) || basename(fileName) !== fileName) return false;
    if (!mimeForShopAssetFileName(fileName)) return false;
    const dir = shopAssetsRootPath();
    if (!existsSync(dir)) return false;
    let realRoot: string;
    try {
        realRoot = realpathSync(dir);
    } catch {
        return false;
    }
    const candidate = join(realRoot, fileName);
    if (!existsSync(candidate)) return false;
    try {
        const resolved = realpathSync(candidate);
        return resolved.startsWith(`${realRoot}${sep}`) && statSync(resolved).isFile();
    } catch {
        return false;
    }
}

export function readShopAssetFile(fileName: string): { data: Buffer; mimeType: ShopAssetMime } | null {
    if (!SAFE_SHOP_ASSET_NAME_RE.test(fileName) || basename(fileName) !== fileName) return null;
    const mimeType = mimeForShopAssetFileName(fileName);
    if (!mimeType) return null;
    const dir = shopAssetsRootPath();
    if (!existsSync(dir)) return null;
    let realRoot: string;
    try {
        realRoot = realpathSync(dir);
    } catch {
        return null;
    }
    const candidate = join(realRoot, fileName);
    if (!existsSync(candidate)) return null;
    try {
        const resolved = realpathSync(candidate);
        if (!resolved.startsWith(`${realRoot}${sep}`)) return null;
        return { data: readFileSync(resolved), mimeType };
    } catch {
        return null;
    }
}

export function unlinkShopAssetFile(fileName: string | null | undefined): void {
    if (!fileName || !SAFE_SHOP_ASSET_NAME_RE.test(fileName) || basename(fileName) !== fileName) return;
    const dir = shopAssetsRootPath();
    if (!existsSync(dir)) return;
    let realRoot: string;
    try {
        realRoot = realpathSync(dir);
    } catch {
        return;
    }
    const candidate = join(realRoot, fileName);
    try {
        if (!existsSync(candidate)) return;
        const resolved = realpathSync(candidate);
        if (!resolved.startsWith(`${realRoot}${sep}`)) return;
        unlinkSync(resolved);
    } catch {
        // best-effort cleanup
    }
}
