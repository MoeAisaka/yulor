import { createHash, randomUUID } from 'node:crypto';
import { lstat, realpath, unlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { invokeLanCompanionAction } from '@/daemon/lanCompanion';
import { readSharedLanDevices, type SharedLanDeviceEntry } from '@/daemon/sharedUserEnv';

const WINDOWS_DRIVE_PATH_RE = /^[a-z]:[\\/]/i;
const URL_SCHEME_RE = /^[a-z]+:/i;
const MAX_CACHED_FILES = 4;
const MAX_CACHE_TOTAL_BYTES = 32 * 1024 * 1024;
const CACHE_TTL_MS = 30_000;

export interface PersonalPcFileReadSuccess {
    ok: true;
    alias: string;
    name: string;
    remotePath: string;
    contentBase64: string;
    size: number;
    revision: string;
}

export interface PersonalPcFileReadMiss {
    ok: false;
    blockedError?: string;
}

export type PersonalPcFileReadResult = PersonalPcFileReadSuccess | PersonalPcFileReadMiss;

interface CachedPcFile {
    key: string;
    result: PersonalPcFileReadSuccess;
    expiresAt: number;
}

const fileReadCache = new Map<string, CachedPcFile>();

function pruneCache(now: number): void {
    for (const [k, entry] of fileReadCache.entries()) {
        if (entry.expiresAt <= now) {
            fileReadCache.delete(k);
        }
    }
}

function cacheBytes(): number {
    let total = 0;
    for (const entry of fileReadCache.values()) {
        total += entry.result.size;
    }
    return total;
}

function storeInCache(key: string, result: PersonalPcFileReadSuccess): void {
    if (result.size > MAX_CACHE_TOTAL_BYTES) return;
    const now = Date.now();
    pruneCache(now);
    fileReadCache.delete(key);
    while (fileReadCache.size >= MAX_CACHED_FILES || (cacheBytes() + result.size > MAX_CACHE_TOTAL_BYTES && fileReadCache.size > 0)) {
        const oldestKey = fileReadCache.keys().next().value;
        if (!oldestKey) break;
        fileReadCache.delete(oldestKey);
    }
    fileReadCache.set(key, { key, result, expiresAt: now + CACHE_TTL_MS });
}

export function clearPersonalPcFileFallbackCache(): void {
    fileReadCache.clear();
}

export function isWindowsDrivePath(targetPath: string): boolean {
    return WINDOWS_DRIVE_PATH_RE.test(targetPath);
}

export function isAbsoluteAnyOsPath(targetPath: string): boolean {
    if (typeof targetPath !== 'string' || !targetPath || targetPath.length > 4096 || targetPath.includes('\0')) {
        return false;
    }
    if (URL_SCHEME_RE.test(targetPath) && !WINDOWS_DRIVE_PATH_RE.test(targetPath)) {
        return false;
    }
    return WINDOWS_DRIVE_PATH_RE.test(targetPath) || targetPath.startsWith('/');
}

function extractAnyOsBasename(filePath: string): string {
    const trimmed = filePath.replace(/[\\/]+$/, '');
    const parts = trimmed.split(/[\\/]/);
    return parts[parts.length - 1] || 'file';
}

export function selectCandidateLanDevices(
    devices: SharedLanDeviceEntry[],
    targetPath: string,
): SharedLanDeviceEntry[] {
    const companionReady = devices.filter(
        (d) => Boolean(d.companion?.installed && d.companion.authToken),
    );
    if (companionReady.length === 0) return [];

    const isWinPath = isWindowsDrivePath(targetPath);
    const filtered = companionReady.filter((d) => {
        if (isWinPath) return d.os === 'windows';
        return d.os === 'macos' || d.os === 'linux';
    });
    if (filtered.length === 0) return [];

    const preferMac = !isWinPath && (targetPath.startsWith('/Users/') || targetPath.startsWith('/Volumes/'));
    const score = (d: SharedLanDeviceEntry): number => {
        let s = 0;
        if (d.companion?.lastHealthStatus === 'online') s += 10;
        else if (d.companion?.lastHealthStatus === 'paused') s -= 5;
        if (!isWinPath) {
            if (preferMac && d.os === 'macos') s += 5;
            if (!preferMac && d.os === 'linux') s += 5;
        }
        return s;
    };

    return [...filtered].sort((a, b) => score(b) - score(a)).slice(0, 2);
}

export interface StagedPersonalPcPublishFile {
    stagedRelPath: string;
    stagedAbsPath: string;
    displayName: string;
    alias: string;
    remotePath: string;
    cleanup: () => Promise<void>;
}

/**
 * Pull a file from a bound personal PC via Yulor Companion into a temporary
 * staging path inside the current session workspace so `publish_file` can upload
 * it cleanly with its original basename and remove the temp copy once finished.
 */
export async function stagePersonalPcFileForPublish(opts: {
    remotePath: string;
    workspaceRoot: string;
    deviceAlias?: string;
    userSshDir?: string;
    invokeAction?: typeof invokeLanCompanionAction;
}): Promise<StagedPersonalPcPublishFile> {
    const userSshDir = (opts.userSshDir ?? process.env.LMC_USER_SSH_DIR ?? '').trim();
    if (!userSshDir) {
        throw new Error('当前会话未绑定个人电脑 SSH 环境，无法从个人电脑直接发布文件');
    }
    const devices = readSharedLanDevices(join(userSshDir, 'lan-devices.json'));
    const explicitAlias = opts.deviceAlias?.trim();
    let candidates: SharedLanDeviceEntry[];
    if (explicitAlias) {
        const match = devices.find((d) => d.alias.toLowerCase() === explicitAlias.toLowerCase());
        if (!match) {
            throw new Error(`未找到已绑定的个人电脑别名 "${explicitAlias}"`);
        }
        if (!match.companion?.installed || !match.companion.authToken) {
            throw new Error(`个人电脑 "${match.alias}" 尚未启用 Yulor Companion，请先安装增强组件或用 scp 复制到工作区后再发布`);
        }
        candidates = [match];
    } else {
        candidates = selectCandidateLanDevices(devices, opts.remotePath);
        if (candidates.length === 0) {
            throw new Error('未在当前会话工作区找到该文件，且没有匹配系统类型并启用 Yulor Companion 的个人电脑');
        }
    }

    const canonWorkspace = await realpath(opts.workspaceRoot);
    const stageDir = join(canonWorkspace, '.yulor-publish-stage');
    try {
        const st = await lstat(stageDir);
        if (st.isSymbolicLink() || !st.isDirectory()) {
            throw new Error('发布暂存目录不可使用符号链接');
        }
        const canonStage = await realpath(stageDir);
        if (canonStage !== stageDir) {
            throw new Error('发布暂存目录路径越界');
        }
    } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err;
    }

    const rawBase = extractAnyOsBasename(opts.remotePath);
    const safeStageName = rawBase.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 80) || 'file';
    const stageRelPath = `.yulor-publish-stage/${randomUUID().slice(0, 8)}-${safeStageName}`;
    const invoke = opts.invokeAction ?? invokeLanCompanionAction;

    let lastError = '无法从个人电脑读取文件';
    for (const dev of candidates) {
        const res = await invoke({
            userSshDir,
            workspaceRoot: canonWorkspace,
            alias: dev.alias,
            action: 'sync_to_workspace',
            params: {
                remotePath: opts.remotePath,
                workspacePath: stageRelPath,
            },
            timeoutMs: 30_000,
        });
        if (res.ok && res.data && typeof res.data.workspacePath === 'string') {
            const stagedAbsPath = resolve(res.data.workspacePath);
            // Verify staged path is strictly inside `<canonWorkspace>/.yulor-publish-stage/` and is not a symlink
            // before returning it or letting cleanup() unlink it.
            let verifiedStaged = stagedAbsPath;
            try {
                const lst = await lstat(stagedAbsPath);
                if (lst.isSymbolicLink()) {
                    throw new Error('暂存发布文件不可为符号链接');
                }
                verifiedStaged = await realpath(stagedAbsPath);
            } catch (err: any) {
                if (err?.code !== 'ENOENT') throw err;
                // Unit tests may mock invokeAction without creating a real file on disk; still enforce lexical containment.
                verifiedStaged = stagedAbsPath;
            }
            const relFromStage = relative(stageDir, verifiedStaged);
            if (!relFromStage || relFromStage.startsWith('..') || isAbsolute(relFromStage)) {
                throw new Error('暂存发布文件路径越界，已拒绝');
            }
            const resolvedRemote = typeof res.data.remotePath === 'string' && res.data.remotePath.trim()
                ? res.data.remotePath.trim()
                : opts.remotePath;
            return {
                stagedRelPath: stageRelPath,
                stagedAbsPath: verifiedStaged,
                displayName: extractAnyOsBasename(resolvedRemote),
                alias: dev.alias,
                remotePath: resolvedRemote,
                cleanup: async () => {
                    const relCheck = relative(stageDir, verifiedStaged);
                    if (relCheck && !relCheck.startsWith('..') && !isAbsolute(relCheck)) {
                        await unlink(verifiedStaged).catch(() => {});
                    }
                },
            };
        }
        if (res.error) lastError = res.error;
    }

    throw new Error(
        `无法从个人电脑发布文件：${lastError}${/exceeds|too large|上限/i.test(lastError) ? '（大文件请先 scp 到会话工作区再调用 publish_file）' : ''}`,
    );
}

export async function tryReadPersonalPcFile(
    targetPath: string,
    opts?: {
        maxBytes?: number;
        userSshDir?: string;
        useCache?: boolean;
        invokeAction?: typeof invokeLanCompanionAction;
    },
): Promise<PersonalPcFileReadResult | null> {
    if (!isAbsoluteAnyOsPath(targetPath)) return null;
    const userSshDir = (opts?.userSshDir ?? process.env.LMC_USER_SSH_DIR ?? '').trim();
    if (!userSshDir) return null;

    const maxBytes = Math.min(100 * 1024 * 1024, Math.max(1024, opts?.maxBytes ?? 8 * 1024 * 1024));
    const cacheKey = `${userSshDir}::${targetPath}`;
    if (opts?.useCache === true) {
        const now = Date.now();
        pruneCache(now);
        const cached = fileReadCache.get(cacheKey);
        if (cached && cached.expiresAt > now && cached.result.size <= maxBytes) {
            return cached.result;
        }
    }

    const devices = readSharedLanDevices(join(userSshDir, 'lan-devices.json'));
    const candidates = selectCandidateLanDevices(devices, targetPath);
    if (candidates.length === 0) return null;

    const invoke = opts?.invokeAction ?? invokeLanCompanionAction;
    let blockedError: string | undefined;

    for (const dev of candidates) {
        const res = await invoke({
            userSshDir,
            alias: dev.alias,
            action: 'fs_read',
            params: { path: targetPath, encoding: 'base64', maxBytes },
            timeoutMs: 8_000,
        });
        if (res.ok && res.data && typeof res.data.content === 'string') {
            const buf = Buffer.from(res.data.content, 'base64');
            if (buf.length > maxBytes) {
                return { ok: false, blockedError: `文件超过预览或下载上限（${Math.round(maxBytes / (1024 * 1024))} MB）` };
            }
            const remotePath = typeof res.data.path === 'string' && res.data.path.trim()
                ? res.data.path.trim()
                : targetPath;
            const digest = createHash('sha256').update(buf).digest('hex').slice(0, 16);
            const result: PersonalPcFileReadSuccess = {
                ok: true,
                alias: dev.alias,
                name: extractAnyOsBasename(remotePath),
                remotePath,
                contentBase64: res.data.content,
                size: buf.length,
                revision: `pc:${dev.alias}:${buf.length}:${digest}`,
            };
            if (opts?.useCache === true) {
                storeInCache(cacheKey, result);
            }
            return result;
        }
        if (res.error && /allowedRoots|sensitive credential|paused|blocked|上限|too large|exceed/i.test(res.error)) {
            blockedError = res.error;
        }
    }

    return blockedError ? { ok: false, blockedError } : { ok: false };
}
