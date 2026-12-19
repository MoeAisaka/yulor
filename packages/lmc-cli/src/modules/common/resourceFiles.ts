import { realpath, stat, open } from 'node:fs/promises';
import { basename, extname, resolve, relative, isAbsolute } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { isAbsoluteAnyOsPath, tryReadPersonalPcFile } from './personalPcFileFallback';
import { runSandboxedLinuxFsReadOp } from './sharedRpcGuards';
const execFileAsync = promisify(execFile);
export const RESOURCE_LIMIT = 100 * 1024 * 1024;
const BLOCKED_SHARED_OPEN_EXTENSIONS = new Set([
    '.app', '.command', '.terminal', '.webloc', '.scpt', '.applescript',
    '.sh', '.bash', '.zsh', '.bat', '.cmd', '.ps1', '.exe', '.msi', '.vbs', '.pkg', '.dmg', '.jar',
]);
/**
 * Relative paths resolve against the session's project directory; absolute ones
 * are allowed for direct owner access and strictly confined to allowed session/user
 * roots whenever a request arrives via the shared-collaboration route (`__lmcSharedScope`)
 * or inside an isolated shared-account runtime.
 */
/**
 * A scheme is a URL, never a file. One letter followed by a separator is a
 * Windows drive (`D:\\dir\\a.png`, `D:/dir/a.png`), which is how every absolute
 * path on a Windows host begins; refusing it hid all images there.
 */
export function isUrlLike(target: string): boolean {
    return /^[a-z]+:/i.test(target) && !/^[a-z]:[\\/]/i.test(target);
}
export function isWithinCanonicalRoot(candidatePath: string, canonicalRoot: string): boolean {
    const rel = relative(canonicalRoot, candidatePath);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}
export interface ResourceConfinementOptions {
    confineToRoot?: boolean;
    allowedRoots?: string[];
}
export function getSharedConfinementRoots(): string[] {
    return [
        process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
        process.env.LMC_SHARED_USER_ROOT?.trim(),
    ].filter((v): v is string => Boolean(v));
}

export function isSharedIsolatedProcess(): boolean {
    return getSharedConfinementRoots().length > 0 || Boolean(process.env.LMC_USER_SSH_BIN_DIR?.trim());
}

export async function resolveResourceFile(
    root: string,
    target: string,
    opts?: ResourceConfinementOptions,
): Promise<string> {
    if (typeof target !== 'string' || !target || target.length > 4096 || target.includes('\0') || isUrlLike(target)) throw new Error('无效的文件路径');
    const canonicalBase = await realpath(root);
    const path = await realpath(resolve(canonicalBase, target));
    const sharedRoots = getSharedConfinementRoots();
    const mustConfine = opts?.confineToRoot === true || isSharedIsolatedProcess();
    if (mustConfine) {
        const canonicalRoots: string[] = [canonicalBase];
        for (const extra of [...(opts?.allowedRoots ?? []), ...sharedRoots]) {
            if (!extra) continue;
            try {
                canonicalRoots.push(await realpath(extra));
            } catch {
                // Skip non-existent optional root.
            }
        }
        const permitted = canonicalRoots.some((allowed) => isWithinCanonicalRoot(path, allowed));
        if (!permitted) {
            throw new Error('共享访问仅允许读取当前会话工作目录内的文件');
        }
    }
    if (!(await stat(path)).isFile()) throw new Error('仅支持普通文件');
    return path;
}
export async function readResourceFile(
    root: string,
    target: string,
    limit = RESOURCE_LIMIT,
    opts?: ResourceConfinementOptions,
) {
    const path = await resolveResourceFile(root, target, opts);
    const handle = await open(path, 'r');
    try {
        const info = await handle.stat();
        if (!info.isFile()) throw new Error('仅支持普通文件');
        if (info.size > limit) throw new Error(`文件过大，请在会话设备上打开（下载上限 ${Math.round(limit / (1024 * 1024))} MB）`);
        // Bounded read also covers files that grow after stat.
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
            size += chunk.length;
            if (size > limit) throw new Error(`文件过大，请在会话设备上打开（下载上限 ${Math.round(limit / (1024 * 1024))} MB）`);
            chunks.push(Buffer.from(chunk));
        }
        return { name: basename(path), content: Buffer.concat(chunks).toString('base64'), size };
    } finally { await handle.close(); }
}
export async function readResourceChunk(
    root: string,
    target: string,
    offset = 0,
    expectedRevision?: string,
    chunkSize = 192 * 1024,
    opts?: ResourceConfinementOptions,
) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > RESOURCE_LIMIT) throw new Error('无效的下载位置');
    if (opts?.confineToRoot && offset > 0 && (!expectedRevision || !expectedRevision.trim())) {
        throw new Error('分段下载必须提供有效文件版本校验');
    }
    const path = await resolveResourceFile(root, target, opts);
    const handle = await open(path, 'r');
    try {
        const info = await handle.stat();
        const revision = `${info.ino}:${info.mtimeMs}:${info.size}`;
        if (!info.isFile() || info.size > RESOURCE_LIMIT) throw new Error(`文件过大，请在会话设备上打开（下载上限 ${Math.round(RESOURCE_LIMIT / (1024 * 1024))} MB）`);
        if (expectedRevision !== undefined && expectedRevision !== revision) throw new Error('文件已变化，请重新下载');
        if (offset > info.size) throw new Error('无效的下载位置');
        const buffer = Buffer.alloc(Math.min(chunkSize, info.size - offset));
        let bytesRead = 0;
        while (bytesRead < buffer.length) {
            const part = await handle.read(buffer, bytesRead, buffer.length - bytesRead, offset + bytesRead);
            if (part.bytesRead === 0) throw new Error('文件读取中断');
            bytesRead += part.bytesRead;
        }
        const after = await handle.stat();
        if (after.mtimeMs !== info.mtimeMs || after.size !== info.size) throw new Error('文件已变化，请重新下载');
        if (bytesRead === 0 && offset < info.size) throw new Error('文件读取中断');
        return {
            name: basename(path),
            content: buffer.subarray(0, bytesRead).toString('base64'),
            size: info.size,
            revision,
            nextOffset: offset + bytesRead < info.size ? offset + bytesRead : null,
        };
    } finally { await handle.close(); }
}
export function registerResourceHandlers(manager: RpcHandlerManager, root: string | null) {
    manager.registerHandler('resource-file', async (data: { path: string; action: 'download' | 'open-host'; offset?: number; revision?: string; __lmcSharedScope?: boolean; __lmcCallerIsOwner?: boolean }) => {
        try {
            const sharedEnvRoots = [
                process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
                process.env.LMC_SHARED_USER_ROOT?.trim(),
            ].filter((v): v is string => Boolean(v));
            const isSharedIsolated = sharedEnvRoots.length > 0 || Boolean(process.env.LMC_USER_SSH_BIN_DIR?.trim());
            const confined = Boolean(data?.__lmcSharedScope) || isSharedIsolated;
            if (root === null && confined) {
                throw new Error('共享访问仅允许通过会话工作目录读取文件');
            }
            // The daemon has no session cwd. Only accept explicit absolute reads;
            // opening applications stays attached to a live session.
            if (root === null && (data?.action !== 'download' || typeof data.path !== 'string' || !isAbsolute(data.path))) {
                throw new Error('设备文件接口仅支持绝对路径下载');
            }
            const confineOpts: ResourceConfinementOptions | undefined = confined
                ? { confineToRoot: true, allowedRoots: sharedEnvRoots }
                : undefined;
            if (data?.action === 'download') {
                const offset = data.offset ?? 0;
                const chunkSize = 192 * 1024;
                try {
                    if (isSharedIsolated && process.platform === 'linux') {
                        if (typeof data.path !== 'string' || !data.path || data.path.length > 4096 || data.path.includes('\0') || isUrlLike(data.path)) {
                            throw new Error('无效的文件路径');
                        }
                        const sandboxed = await runSandboxedLinuxFsReadOp({
                            op: 'readResourceChunk',
                            targetPath: data.path,
                            workingDirectory: root!,
                            allowedRoots: [root!, ...sharedEnvRoots],
                            offset,
                            expectedRevision: data.revision,
                            chunkSize,
                            limit: RESOURCE_LIMIT,
                        });
                        if (!sandboxed.success) {
                            throw new Error(sandboxed.error || '文件读取失败');
                        }
                        return sandboxed;
                    }
                    return { success: true, ...await readResourceChunk(root ?? '/', data.path, offset, data.revision, chunkSize, confineOpts) };
                } catch (localErr) {
                    // Only the session owner may fall back to their own personal-PC Companion;
                    // shared collaborators stay strictly confined to the session root.
                    const allowPersonalPcFallback = !data?.__lmcSharedScope || data?.__lmcCallerIsOwner === true;
                    if (allowPersonalPcFallback && isAbsoluteAnyOsPath(data.path)) {
                        if (!Number.isSafeInteger(offset) || offset < 0 || offset > RESOURCE_LIMIT) {
                            throw new Error('无效的下载位置');
                        }
                        if (confined && offset > 0 && (!data.revision || !data.revision.trim())) {
                            throw new Error('分段下载必须提供有效文件版本校验');
                        }
                        const pcRes = await tryReadPersonalPcFile(data.path, { maxBytes: RESOURCE_LIMIT, useCache: true });
                        if (pcRes?.ok) {
                            if (data.revision !== undefined && data.revision !== pcRes.revision) {
                                throw new Error('文件已变化，请重新下载');
                            }
                            const buf = Buffer.from(pcRes.contentBase64, 'base64');
                            if (offset > buf.length) throw new Error('无效的下载位置');
                            const slice = buf.subarray(offset, Math.min(buf.length, offset + chunkSize));
                            return {
                                success: true,
                                name: pcRes.name,
                                content: slice.toString('base64'),
                                size: buf.length,
                                revision: pcRes.revision,
                                nextOffset: offset + slice.length < buf.length ? offset + slice.length : null,
                            };
                        }
                        if (pcRes && !pcRes.ok && pcRes.blockedError) {
                            throw new Error(pcRes.blockedError);
                        }
                    }
                    throw localErr;
                }
            }
            if (data?.action !== 'open-host') throw new Error('不支持的文件操作');
            if (process.platform !== 'darwin') throw new Error('当前设备尚不支持默认应用打开，请下载文件');
            const path = await resolveResourceFile(root!, data.path, confineOpts);
            if (confined) {
                const ext = extname(path).toLowerCase();
                if (BLOCKED_SHARED_OPEN_EXTENSIONS.has(ext)) {
                    throw new Error('共享协作会话不允许在宿主机直接打开可执行或脚本文件，请改用下载');
                }
            }
            await execFileAsync('/usr/bin/open', [path], { timeout: 10000, maxBuffer: 8192 });
            return { success: true };
        } catch (error) { return { success: false, error: error instanceof Error ? error.message : '文件操作失败' }; }
    });
}
