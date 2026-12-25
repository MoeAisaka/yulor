import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { AccessError } from '../access/policy';

export const BRIEFING_ASSET_MIMES = {
    png: 'image/png',
    jpg: 'image/jpeg',
    webp: 'image/webp',
} as const;

export type BriefingAssetExt = keyof typeof BRIEFING_ASSET_MIMES;

export const MAX_BRIEFING_ASSET_BYTES = 12 * 1024 * 1024;
export const MAX_BRIEFING_ASSET_BASE64_LEN = Math.ceil((MAX_BRIEFING_ASSET_BYTES * 4) / 3) + 256;
export const SAFE_BRIEFING_ASSET_NAME_RE = /^[a-f0-9]{24,64}\.(png|jpg|webp)$/;

export function resolveBriefingAssetsDir(): string {
    const custom = process.env.LMC_BRIEFINGS_ASSETS_DIR?.trim();
    if (custom) return resolve(custom);
    const dataDir = process.env.DATA_DIR?.trim() || process.env.LMC_DATA_DIR?.trim() || './data';
    return resolve(dataDir, 'lmc-briefings-assets');
}

function sniffImageExt(buf: Buffer): BriefingAssetExt | null {
    if (buf.length < 12) return null;
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
        && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
        return 'png';
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return 'jpg';
    }
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
        return 'webp';
    }
    return null;
}

export function resolveBriefingAssetPath(filename: string): string | null {
    if (!SAFE_BRIEFING_ASSET_NAME_RE.test(filename) || basename(filename) !== filename) {
        return null;
    }
    const dir = resolveBriefingAssetsDir();
    const full = resolve(dir, filename);
    if (!full.startsWith(dir + sep)) return null;
    return full;
}

export function briefingAssetUrl(filename: string): string {
    return `/v1/lmc/briefings/assets/${encodeURIComponent(filename)}`;
}

export function briefingAssetMimeType(filename: string): string | null {
    const match = SAFE_BRIEFING_ASSET_NAME_RE.exec(filename);
    if (!match) return null;
    return BRIEFING_ASSET_MIMES[match[1] as BriefingAssetExt] ?? null;
}

export function saveBriefingAssetFromBase64(raw: string): {
    filename: string;
    url: string;
    bytes: number;
    mimeType: string;
} {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_BRIEFING_ASSET_BASE64_LEN) {
        throw new AccessError(400, 'invalid_briefing_asset', '图片体积超出限制或内容为空（最大 12 MB）');
    }
    const dataUrlMatch = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
    const base64Body = (dataUrlMatch ? dataUrlMatch[2] : trimmed).replace(/\s+/g, '');
    if (!base64Body || !/^[A-Za-z0-9+/=]+$/.test(base64Body)) {
        throw new AccessError(400, 'invalid_briefing_asset', '图片 Base64 编码格式无效');
    }
    const buf = Buffer.from(base64Body, 'base64');
    if (buf.length < 16 || buf.length > MAX_BRIEFING_ASSET_BYTES) {
        throw new AccessError(400, 'invalid_briefing_asset', '图片大小需在 16 字节至 12 MB 之间');
    }
    const ext = sniffImageExt(buf);
    if (!ext) {
        throw new AccessError(400, 'unsupported_briefing_asset', '仅支持 PNG、JPG 或 WebP 图片文件');
    }
    const hash = createHash('sha256').update(buf).digest('hex').slice(0, 32);
    const filename = `${hash}.${ext}`;
    const dir = resolveBriefingAssetsDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const dst = resolveBriefingAssetPath(filename);
    if (!dst) {
        throw new AccessError(500, 'invalid_briefing_asset_path', '无法写入图片资源');
    }
    if (!existsSync(dst)) {
        const tmp = `${dst}.${process.pid}.${Date.now()}.tmp`;
        writeFileSync(tmp, buf, { mode: 0o600 });
        renameSync(tmp, dst);
    }
    return {
        filename,
        url: briefingAssetUrl(filename),
        bytes: buf.length,
        mimeType: BRIEFING_ASSET_MIMES[ext],
    };
}

function resolveConfinedExistingFile(filename: string): string | null {
    const p = resolveBriefingAssetPath(filename);
    if (!p || !existsSync(p)) return null;
    try {
        const lstat = lstatSync(p);
        if (!lstat.isFile() || lstat.isSymbolicLink()) return null;
        const rootReal = realpathSync(resolveBriefingAssetsDir());
        const fileReal = realpathSync(p);
        if (!fileReal.startsWith(rootReal + sep)) return null;
        return fileReal;
    } catch {
        return null;
    }
}

export function existsBriefingAssetFile(filename: string): boolean {
    return resolveConfinedExistingFile(filename) !== null;
}

export function readBriefingAssetFile(filename: string): { buffer: Buffer; mimeType: string } | null {
    const fileReal = resolveConfinedExistingFile(filename);
    const mimeType = briefingAssetMimeType(filename);
    if (!fileReal || !mimeType) return null;
    try {
        return { buffer: readFileSync(fileReal), mimeType };
    } catch {
        return null;
    }
}

export function unlinkBriefingAssetFile(filename: string): boolean {
    const fileReal = resolveConfinedExistingFile(filename);
    if (!fileReal) return false;
    try {
        unlinkSync(fileReal);
        return true;
    } catch {
        return false;
    }
}
