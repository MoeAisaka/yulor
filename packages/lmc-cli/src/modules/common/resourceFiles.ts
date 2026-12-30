import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { realpath, stat, open } from 'node:fs/promises';
import { basename, extname, join, resolve, relative, isAbsolute, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { configuration } from '@/configuration';
import { isAbsoluteAnyOsPath, tryReadPersonalPcFile } from './personalPcFileFallback';
import { runSandboxedLinuxFsReadOp } from './sharedRpcGuards';
const execFileAsync = promisify(execFile);
export const RESOURCE_LIMIT = 100 * 1024 * 1024;
/** Maximum leading bytes returned by a `prefixOnly` resource-file head preview (even when file > RESOURCE_LIMIT). */
export const RESOURCE_PREFIX_PREVIEW_LIMIT = 256 * 1024;
/** Maximum single-shot base64 `readFile` RPC payload; larger files fall back to chunked/prefix reads. */
export const READ_FILE_SINGLE_SHOT_MAX_BYTES = 8 * 1024 * 1024;

const SAFE_MEMBER_ACCOUNT_ID_RE = /^[A-Za-z0-9._-]+$/;
export const SHARED_MEMBER_PLAN_ARTIFACT_REL_PATHS = [
    'agy-home/.gemini/antigravity-cli/brain',
    'claude-home/plans',
    'codex-home/plans',
] as const;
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
    /** When true, reads at most RESOURCE_PREFIX_PREVIEW_LIMIT leading bytes from offset 0 even if file > RESOURCE_LIMIT. */
    prefixOnly?: boolean;
}
export function getSharedConfinementRoots(): string[] {
    return [
        process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
        process.env.LMC_SHARED_USER_ROOT?.trim(),
    ].filter((v): v is string => Boolean(v));
}

export function isSharedIsolatedProcess(env: NodeJS.ProcessEnv = process.env): boolean {
    const roots = [
        env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
        env.LMC_SHARED_USER_ROOT?.trim(),
    ].filter((v): v is string => Boolean(v));
    return roots.length > 0 || Boolean(env.LMC_USER_SSH_BIN_DIR?.trim());
}

function extractSharedMemberAccountId(env: NodeJS.ProcessEnv, canonicalProfilesRoot: string): string | null {
    const explicit = env.LMC_SHARED_ACCOUNT_ID?.trim() || env.LMC_ISOLATED_BROWSER_ACCOUNT_ID?.trim();
    if (explicit && explicit !== '.' && explicit !== '..' && SAFE_MEMBER_ACCOUNT_ID_RE.test(explicit)) {
        return explicit;
    }
    for (const rawPath of [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME, env.HOME, env.USERPROFILE]) {
        const trimmed = rawPath?.trim();
        if (!trimmed || !isAbsolute(trimmed)) continue;
        const candidate = resolve(trimmed);
        if (!isWithinCanonicalRoot(candidate, canonicalProfilesRoot) || candidate === canonicalProfilesRoot) continue;
        const rel = relative(canonicalProfilesRoot, candidate).split(sep).join('/');
        const seg = rel.split('/')[0];
        if (seg && seg !== '.' && seg !== '..' && SAFE_MEMBER_ACCOUNT_ID_RE.test(seg)) {
            return seg;
        }
    }
    return null;
}

/**
 * Returns the narrow read-only plan/artifact subdirectories belonging strictly to the current
 * shared-account member (e.g., Antigravity `brain/` and Claude `plans/`), verifying every path
 * component beneath `shared-profiles/<accountId>` is a non-symlink directory so profile-level
 * credentials (`oauth_creds.json`, `mcp_config.json`, `.credentials.json`) and sibling profiles
 * are never exposed.
 */
export function getSharedMemberPlanArtifactReadOnlyRoots(
    env: NodeJS.ProcessEnv = process.env,
    lmcHomeDir?: string,
): string[] {
    if (!isSharedIsolatedProcess(env)) return [];
    const effectiveLmcHome = lmcHomeDir?.trim() || env.LMC_HOME_DIR?.trim() || configuration.lmcHomeDir;
    let canonicalProfilesRoot: string;
    try {
        const profilesRoot = resolve(join(effectiveLmcHome, 'shared-profiles'));
        if (!existsSync(profilesRoot)) return [];
        canonicalProfilesRoot = realpathSync(profilesRoot);
    } catch {
        return [];
    }
    const accountId = extractSharedMemberAccountId(env, canonicalProfilesRoot);
    if (!accountId) return [];

    const profileDir = join(canonicalProfilesRoot, accountId);
    let canonicalProfileDir: string;
    try {
        const st = lstatSync(profileDir);
        if (st.isSymbolicLink() || !st.isDirectory()) return [];
        canonicalProfileDir = realpathSync(profileDir);
        if (!isWithinCanonicalRoot(canonicalProfileDir, canonicalProfilesRoot) || canonicalProfileDir === canonicalProfilesRoot) {
            return [];
        }
    } catch {
        return [];
    }

    const roots: string[] = [];
    for (const relSub of SHARED_MEMBER_PLAN_ARTIFACT_REL_PATHS) {
        let cur = canonicalProfileDir;
        let ok = true;
        for (const seg of relSub.split('/')) {
            cur = join(cur, seg);
            try {
                const st = lstatSync(cur);
                if (st.isSymbolicLink() || !st.isDirectory()) {
                    ok = false;
                    break;
                }
            } catch {
                ok = false;
                break;
            }
        }
        if (!ok) continue;
        try {
            const realSub = realpathSync(cur);
            if (isWithinCanonicalRoot(realSub, canonicalProfileDir) && !roots.includes(realSub)) {
                roots.push(realSub);
            }
        } catch {
            // Skip unreadable directory.
        }
    }
    return roots;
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
    const prefixOnly = opts?.prefixOnly === true;
    if (prefixOnly) {
        if (offset !== 0) throw new Error('头部预览仅支持从文件起始位置读取');
    } else if (!Number.isSafeInteger(offset) || offset < 0 || offset > RESOURCE_LIMIT) {
        throw new Error('无效的下载位置');
    }
    if (!prefixOnly && opts?.confineToRoot && offset > 0 && (!expectedRevision || !expectedRevision.trim())) {
        throw new Error('分段下载必须提供有效文件版本校验');
    }
    const effectiveChunkSize = prefixOnly
        ? Math.min(Math.max(1, chunkSize), RESOURCE_PREFIX_PREVIEW_LIMIT)
        : chunkSize;
    const path = await resolveResourceFile(root, target, opts);
    const handle = await open(path, 'r');
    try {
        const info = await handle.stat();
        const revision = `${info.ino}:${info.mtimeMs}:${info.size}`;
        if (!info.isFile()) throw new Error('仅支持普通文件');
        if (!prefixOnly && info.size > RESOURCE_LIMIT) throw new Error(`文件过大，请在会话设备上打开（下载上限 ${Math.round(RESOURCE_LIMIT / (1024 * 1024))} MB）`);
        if (expectedRevision !== undefined && expectedRevision !== revision) throw new Error('文件已变化，请重新下载');
        if (offset > info.size) throw new Error('无效的下载位置');
        const buffer = Buffer.alloc(Math.min(effectiveChunkSize, info.size - offset));
        let bytesRead = 0;
        while (bytesRead < buffer.length) {
            const part = await handle.read(buffer, bytesRead, buffer.length - bytesRead, offset + bytesRead);
            if (part.bytesRead === 0) break;
            bytesRead += part.bytesRead;
        }
        if (!prefixOnly) {
            const after = await handle.stat();
            if (after.mtimeMs !== info.mtimeMs || after.size !== info.size) throw new Error('文件已变化，请重新下载');
            if (bytesRead === 0 && offset < info.size) throw new Error('文件读取中断');
        }
        return {
            name: basename(path),
            content: buffer.subarray(0, bytesRead).toString('base64'),
            size: info.size,
            revision,
            nextOffset: (!prefixOnly && offset + bytesRead < info.size) ? offset + bytesRead : null,
        };
    } finally { await handle.close(); }
}
export function registerResourceHandlers(manager: RpcHandlerManager, root: string | null) {
    manager.registerHandler('resource-file', async (data: { path: string; action: 'download' | 'open-host'; offset?: number; revision?: string; prefixOnly?: boolean; __lmcSharedScope?: boolean; __lmcCallerIsOwner?: boolean }) => {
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
            const allowOwnPlanArtifactRead = !data?.__lmcSharedScope || data?.__lmcCallerIsOwner === true;
            const planArtifactRoots = isSharedIsolated && allowOwnPlanArtifactRead
                ? getSharedMemberPlanArtifactReadOnlyRoots()
                : [];
            const confineOpts: ResourceConfinementOptions | undefined = confined
                ? { confineToRoot: true, allowedRoots: sharedEnvRoots }
                : undefined;
            const prefixOnly = data?.prefixOnly === true;
            const downloadConfineOpts: ResourceConfinementOptions | undefined = confined
                ? { confineToRoot: true, allowedRoots: [...sharedEnvRoots, ...planArtifactRoots], ...(prefixOnly ? { prefixOnly: true } : {}) }
                : (prefixOnly ? { prefixOnly: true } : undefined);
            if (data?.action === 'download') {
                const offset = data.offset ?? 0;
                const chunkSize = prefixOnly ? RESOURCE_PREFIX_PREVIEW_LIMIT : 192 * 1024;
                try {
                    if (isSharedIsolated && process.platform === 'linux') {
                        if (typeof data.path !== 'string' || !data.path || data.path.length > 4096 || data.path.includes('\0') || isUrlLike(data.path)) {
                            throw new Error('无效的文件路径');
                        }
                        const sandboxed = await runSandboxedLinuxFsReadOp({
                            op: 'readResourceChunk',
                            targetPath: data.path,
                            workingDirectory: root!,
                            allowedRoots: [root!, ...sharedEnvRoots, ...planArtifactRoots],
                            extraReadOnlyMemberPlanRoots: planArtifactRoots,
                            offset,
                            expectedRevision: data.revision,
                            chunkSize,
                            limit: RESOURCE_LIMIT,
                            prefixOnly,
                        });
                        if (!sandboxed.success) {
                            throw new Error(sandboxed.error || '文件读取失败');
                        }
                        return sandboxed;
                    }
                    return { success: true, ...await readResourceChunk(root ?? '/', data.path, offset, data.revision, chunkSize, downloadConfineOpts) };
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
