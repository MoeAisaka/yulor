import {
    getSharedMemberPlanArtifactReadOnlyRoots,
    isWithinCanonicalRoot,
    READ_FILE_SINGLE_SHOT_MAX_BYTES,
    registerResourceHandlers,
} from './resourceFiles';
import { isAbsoluteAnyOsPath, tryReadPersonalPcFile } from './personalPcFileFallback';
import type { CodexServiceTier } from '@/codex/serviceTier';
import type { CodexContextLimits } from '@/codex/contextLimits';
import { logger } from '@/ui/logger';
import { exec, execFile, ExecOptions } from 'child_process';
import { promisify } from 'util';
import { open, readFile, writeFile, readdir, stat, lstat, realpath } from 'fs/promises';
import { createHash } from 'crypto';
import { basename, dirname, join, resolve } from 'path';
import { getRipgrepRunnerPath, run as runRipgrep } from '@/modules/ripgrep/index';
import { getDifftasticBinaryPath, run as runDifftastic } from '@/modules/difftastic/index';
import { scrubSharedSandboxEnv, wrapCommandForSharedLinuxSandbox } from '@/daemon/linuxSandbox';
import { stripSharedMemberPathsFromEnv } from '@/daemon/sharedUserEnv';
import { RpcHandlerManager } from '../../api/rpc/RpcHandlerManager';
import { validatePath, PathValidationResult } from './pathSecurity';
import {
    runNoFollowWriteFile,
    runSandboxedLinuxFsReadOp,
    runSandboxedLinuxWriteFile,
    tryRunReadOnlyNonLinuxSharedQuery,
    validateSharedDifftasticArgs,
    validateSharedRipgrepArgs,
} from './sharedRpcGuards';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

interface BashRequest {
    command: string;
    cwd?: string;
    timeout?: number; // timeout in milliseconds
    __lmcSharedScope?: boolean;
}

interface BashResponse {
    truncated?: boolean;
    success: boolean;
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    error?: string;
}

// Bound JSON-escaped bytes, not UTF-16 units. Two streams plus encryption
// and base64 must fit the transport even for control characters.
export function boundShellOutput(value: string, limit = 512 * 1024): string {
    const fits = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2 <= limit;
    if (value.length <= limit && fits(value)) return value;
    let low = 0, high = Math.min(limit, value.length);
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (fits(value.slice(0, mid))) low = mid;
        else high = mid - 1;
    }
    return value.slice(0, low).replace(/[\uD800-\uDBFF]$/, '');
}

interface ReadFileRequest {
    path: string;
    __lmcSharedScope?: boolean;
    __lmcCallerIsOwner?: boolean;
}

interface ReadFileResponse {
    success: boolean;
    content?: string; // base64 encoded
    error?: string;
}

interface WriteFileRequest {
    path: string;
    content: string; // base64 encoded
    expectedHash?: string | null; // null for new files, hash for existing files
    __lmcSharedScope?: boolean;
}

interface WriteFileResponse {
    success: boolean;
    hash?: string; // hash of written file
    error?: string;
}

interface ListDirectoryRequest {
    path: string;
    __lmcSharedScope?: boolean;
}

interface DirectoryEntry {
    name: string;
    type: 'file' | 'directory' | 'other';
    size?: number;
    modified?: number; // timestamp
}

interface ListDirectoryResponse {
    success: boolean;
    entries?: DirectoryEntry[];
    error?: string;
}

interface GetDirectoryTreeRequest {
    path: string;
    maxDepth: number;
    __lmcSharedScope?: boolean;
}

interface TreeNode {
    name: string;
    path: string;
    type: 'file' | 'directory';
    size?: number;
    modified?: number;
    children?: TreeNode[]; // Only present for directories
}

interface GetDirectoryTreeResponse {
    success: boolean;
    tree?: TreeNode;
    error?: string;
}

interface RipgrepRequest {
    args: string[];
    cwd?: string;
    __lmcSharedScope?: boolean;
}

interface RipgrepResponse {
    success: boolean;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    error?: string;
}

interface DifftasticRequest {
    args: string[];
    cwd?: string;
    __lmcSharedScope?: boolean;
}

interface DifftasticResponse {
    success: boolean;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    error?: string;
}

/*
 * Spawn Session Options and Result
 * This rpc type is used by the daemon, all other RPCs here are for sessions
*/

export interface SpawnSessionOptions {
    /** Internal daemon-only context; never accepted from ordinary spawn RPC. */
    sharedRuntimeFile?: string;
    /** Internal daemon-only Autopilot Mission context; never accepted from ordinary spawn RPC. */
    missionContext?: {
        missionId: string;
        daemonInstanceId: string;
        canonicalRepoRoot?: string;
    };
    /** Internal daemon-only Digital Specialist context; never accepted from ordinary spawn RPC. */
    specialistContext?: {
        isHrSpecialist?: true;
        allowChildWorkers?: true;
        specialistChildWorker?: true;
        specialistId: string;
        runId: string;
        permissionMode?: 'default' | 'read-only' | 'yolo';
        allowedMarketplaceItemIds?: string[];
    };
    /** Internal daemon-only flag: forces forwarding `--permission-mode` even when `'default'` (e.g. bot-trigger/specialist). */
    forceExplicitPermissionMode?: boolean;
    /** Internal daemon-only flag: marks a turn-boundary automatic MCP reload relaunch. */
    autoReloadMcp?: boolean;
    /** Internal daemon-only revision string carried across auto-reload for rollback latch. */
    expectedMcpRevision?: string;
    /** Internal daemon-only flag: forces rollback to the session's last-known-good MCP snapshot. */
    useLkgMcpSnapshot?: boolean;
    machineId?: string;
    directory: string;
    sessionId?: string;
    approvedNewDirectoryCreation?: boolean;
    agent?: 'claude' | 'codex' | 'gemini' | 'openclaw' | 'agy';
    permissionMode?: string;
    modelMode?: string;
    effortLevel?: string;
    fastMode?: boolean;
    codexServiceTier?: CodexServiceTier; codexContextLimits?: CodexContextLimits;
    environmentVariables?: Record<string, string>;
    token?: string;
    /**
     * If set, the daemon spawns the agent with `--resume <id>` so the new
     * LMC session continues from an existing Claude conversation file.
     * Used by the session fork / duplicate flow: the fork RPC produces a
     * new Claude JSONL on disk, the spawn RPC then attaches a fresh Happy
     * session to it.
     */
    resumeClaudeSessionId?: string;
    /**
     * If set, the daemon spawns Codex with `--resume <id>` so a fresh Happy
     * session attaches to a forked Codex app-server thread.
     */
    resumeCodexThreadId?: string;
    /**
     * If set, the daemon spawns Antigravity (`agy`) with `--resume <id>` so a fresh
     * LMC session attaches to a natively forked ACP conversation (`session/fork`).
     */
    resumeAgyConversationId?: string;
    /** LMC session id this fork was branched from (lineage). */
    parentSessionId?: string;
    /** Start the session bound as this hub's worker (auto binding, written at birth). */
    hubSessionId?: string;
    /** Initial title, duty prefix included: 【编码】…  */
    title?: string;
    /** Happy message id used as the rewind point (only set for "duplicate"). */
    forkedFromMessageId?: string;
    /**
     * Marks the spawned session as a hidden "side chat" of `parentSessionId`.
     * Side chats are forked from a parent session but never surface in the
     * top-level session list — they are only rendered inside the parent's
     * sidebar panel. See the app-side `useSideChatSession` lookup.
     */
    isSideChat?: boolean;
}

export type SpawnSessionResult =
    | { type: 'success'; sessionId: string }
    | { type: 'requestToApproveDirectoryCreation'; directory: string }
    | { type: 'error'; errorMessage: string };

/**
 * Register all RPC handlers with the session
 *
 * workingDirectory scopes file/shell RPCs to a workspace. Session-scoped
 * handlers pass the session's path; machine-scoped (daemon) handlers pass
 * null — the daemon serves the whole machine and its process.cwd() is just
 * wherever it happened to be started from, not a meaningful boundary.
 */
export function registerCommonHandlers(rpcHandlerManager: RpcHandlerManager, workingDirectory: string | null) {
    registerResourceHandlers(rpcHandlerManager, workingDirectory);

    const checkPath = (targetPath: string): PathValidationResult =>
        workingDirectory === null
            ? { valid: true, resolvedPath: resolve(targetPath) }
            : validatePath(targetPath, workingDirectory);

    /**
     * Direct owner reads stay unconstrained so operators can inspect outputs in
     * `/tmp` or sibling repos, whereas shared-route collaborator requests
     * (`__lmcSharedScope === true`) and isolated shared-account sessions are
     * strictly realpath-confined to the session/member workspace root.
     */
    const checkReadPath = async (
        targetPath: string,
        sharedScope?: boolean,
        extraReadOnlyRoots?: readonly string[],
    ): Promise<PathValidationResult> => {
        const sharedRoots = [
            process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
            process.env.LMC_SHARED_USER_ROOT?.trim(),
        ].filter((v): v is string => Boolean(v));
        const confined = Boolean(sharedScope) || sharedRoots.length > 0;
        const resolved = resolve(workingDirectory ?? '.', targetPath);
        if (!confined) {
            return { valid: true, resolvedPath: resolved };
        }
        if (workingDirectory === null) {
            return { valid: false, error: '共享访问仅允许读取当前会话工作目录内的文件' };
        }
        const rawRoots = [workingDirectory, ...sharedRoots, ...(extraReadOnlyRoots ?? [])];
        const canonicalRoots: string[] = [];
        for (const r of rawRoots) {
            try {
                canonicalRoots.push(await realpath(r));
            } catch {
                // Skip non-existent optional root.
            }
        }
        if (canonicalRoots.length === 0) {
            return { valid: false, error: '会话工作目录不可用' };
        }
        try {
            const canonicalTarget = await realpath(resolved);
            if (!canonicalRoots.some((allowed) => isWithinCanonicalRoot(canonicalTarget, allowed))) {
                return { valid: false, error: '共享访问仅允许读取当前会话工作目录内的文件' };
            }
            return { valid: true, resolvedPath: canonicalTarget };
        } catch {
            return { valid: false, error: '目标路径不存在或不可访问' };
        }
    };

    /**
     * Realpath-confined write path validation for shared-route collaborator requests
     * (`__lmcSharedScope === true`) and isolated shared-account sessions. Refuses
     * symlink targets, escaping parent directories, and writes into `.ssh/bin`.
     */
    const checkWritePath = async (targetPath: string, sharedScope?: boolean): Promise<PathValidationResult> => {
        const sharedRoots = [
            process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
            process.env.LMC_SHARED_USER_ROOT?.trim(),
        ].filter((v): v is string => Boolean(v));
        const confined = Boolean(sharedScope) || sharedRoots.length > 0 || Boolean(process.env.LMC_USER_SSH_BIN_DIR?.trim());
        const basic = checkPath(targetPath);
        if (!basic.valid || !basic.resolvedPath) {
            return basic;
        }
        if (!confined) {
            return basic;
        }
        if (workingDirectory === null) {
            return { valid: false, error: '共享访问仅允许写入当前会话工作目录内的文件' };
        }
        const rawRoots = [workingDirectory, ...sharedRoots];
        const canonicalRoots: string[] = [];
        for (const r of rawRoots) {
            try {
                canonicalRoots.push(await realpath(r));
            } catch {
                // Skip non-existent optional root.
            }
        }
        if (canonicalRoots.length === 0) {
            return { valid: false, error: '会话工作目录不可用' };
        }
        const parentDir = dirname(basic.resolvedPath);
        let canonicalParent: string;
        try {
            canonicalParent = await realpath(parentDir);
        } catch {
            return { valid: false, error: '目标目录不存在或不可访问' };
        }
        if (!canonicalRoots.some((allowed) => isWithinCanonicalRoot(canonicalParent, allowed))) {
            return { valid: false, error: '共享访问仅允许写入当前会话工作目录内的文件' };
        }
        const safeTarget = join(canonicalParent, basename(basic.resolvedPath));
        const sshBinRaw = process.env.LMC_USER_SSH_BIN_DIR?.trim();
        if (sshBinRaw) {
            try {
                const canonicalSshBin = await realpath(sshBinRaw);
                if (isWithinCanonicalRoot(safeTarget, canonicalSshBin)) {
                    return { valid: false, error: '禁止修改受保护的 SSH 隔离封装目录' };
                }
            } catch {
                if (isWithinCanonicalRoot(safeTarget, resolve(sshBinRaw))) {
                    return { valid: false, error: '禁止修改受保护的 SSH 隔离封装目录' };
                }
            }
        }
        try {
            const st = await lstat(safeTarget);
            if (st.isSymbolicLink()) {
                return { valid: false, error: '共享访问禁止通过符号链接写入文件' };
            }
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
                return { valid: false, error: '无法校验目标写入路径' };
            }
        }
        return { valid: true, resolvedPath: safeTarget };
    };

    // Shell command handler - executes commands in the default shell
    const executeBash = async (data: BashRequest): Promise<BashResponse> => {
        logger.debug('Shell command request:', data.command);

        const isSharedIsolated = Boolean(
            process.env.LMC_SHARED_WORKSPACE_ROOT?.trim()
            || process.env.LMC_SHARED_USER_ROOT?.trim()
            || process.env.LMC_USER_SSH_BIN_DIR?.trim(),
        );
        const confined = Boolean(data.__lmcSharedScope) || isSharedIsolated;

        // Validate cwd if provided.
        // On non-isolated host sessions, "/" is a legacy sentinel for "use shell default cwd"
        // (used by CLI detection). On isolated shared-account sessions, "/" is NEVER allowed to
        // bypass workspace containment; default to workingDirectory and require canonical confinement.
        if (confined) {
            const requestedCwd = data.cwd && data.cwd !== '/' ? data.cwd : (workingDirectory ?? '.');
            const validation = await checkReadPath(requestedCwd, true);
            if (!validation.valid) {
                return { success: false, error: validation.error };
            }
            data.cwd = validation.resolvedPath;
        } else if (data.cwd && data.cwd !== '/') {
            const validation = checkPath(data.cwd);
            if (!validation.valid) {
                return { success: false, error: validation.error };
            }
            data.cwd = validation.resolvedPath;
        }

        try {
            if (confined) {
                if (isSharedIsolated && process.platform === 'linux') {
                    const sharedUserRoot = process.env.LMC_SHARED_USER_ROOT?.trim();
                    const cleanHostEnv = stripSharedMemberPathsFromEnv(process.env);
                    const bashEnv: NodeJS.ProcessEnv = {
                        ...scrubSharedSandboxEnv(cleanHostEnv),
                        ...(sharedUserRoot ? { HOME: sharedUserRoot } : {}),
                        SSH_AUTH_SOCK: '',
                        SSH_AGENT_PID: '',
                        GITHUB_TOKEN: '',
                        GH_TOKEN: '',
                        GITLAB_TOKEN: '',
                        NPM_TOKEN: '',
                        AWS_ACCESS_KEY_ID: '',
                        AWS_SECRET_ACCESS_KEY: '',
                        AWS_SESSION_TOKEN: '',
                        DOCKER_AUTH_CONFIG: '',
                    };
                    // Fail-closed on Linux: shared sessions MUST execute `bash` RPC strictly inside bwrap.
                    const wrapped = wrapCommandForSharedLinuxSandbox('/bin/sh', ['-c', data.command], {
                        engine: 'terminal',
                        cwd: data.cwd,
                        env: bashEnv,
                    });
                    if (!wrapped.sandboxed) {
                        return {
                            success: false,
                            error: '共享会话命令必须在 Linux 沙箱 (bwrap) 中执行，当前主机沙箱不可用',
                        };
                    }
                    const { stdout, stderr } = await execFileAsync(wrapped.command, wrapped.args, {
                        cwd: data.cwd,
                        timeout: data.timeout || 30000,
                        maxBuffer: 10 * 1024 * 1024,
                        windowsHide: true,
                        env: bashEnv,
                    });
                    return {
                        success: true,
                        stdout: stdout ? stdout.toString() : '',
                        stderr: stderr ? stderr.toString() : '',
                        exitCode: 0,
                    };
                }

                // Non-Linux shared hosts (macOS/Windows lack bwrap): refuse arbitrary shell commands,
                // while serving the narrow shell-free read-only Git/file UI queries so Git views stay functional.
                const roResult = await tryRunReadOnlyNonLinuxSharedQuery(
                    data.command,
                    data.cwd!,
                    data.timeout || 30000,
                    checkReadPath,
                );
                if (roResult.matched) {
                    return roResult.response;
                }
                return {
                    success: false,
                    error: '非 Linux 共享主机不支持任意 bash RPC，仅放行工作区只读 Git 视图查询',
                };
            }

            // Owner host sessions: keep existing shell behavior untouched.
            const options: ExecOptions = {
                cwd: data.cwd === '/' ? undefined : data.cwd,
                // Match the sandbox buffer. The RPC wrapper bounds both streams before encryption.
                maxBuffer: 10 * 1024 * 1024,
                timeout: data.timeout || 30000, // Default 30 seconds timeout
                windowsHide: true, // Prevent cmd.exe popup on Windows for every RPC bash call
            };

            logger.debug('Shell command executing...', { cwd: options.cwd, timeout: options.timeout });
            const { stdout, stderr } = await execAsync(data.command, options);
            logger.debug('Shell command executed, processing result...');

            const result = {
                success: true,
                stdout: stdout ? stdout.toString() : '',
                stderr: stderr ? stderr.toString() : '',
                exitCode: 0
            };
            logger.debug('Shell command result:', {
                success: true,
                exitCode: 0,
                stdoutLen: result.stdout.length,
                stderrLen: result.stderr.length
            });
            return result;
        } catch (error) {
            const execError = error as NodeJS.ErrnoException & {
                stdout?: string;
                stderr?: string;
                code?: number | string;
                killed?: boolean;
            };

            // Check if the error was due to timeout
            if (execError.code === 'ETIMEDOUT' || (execError.killed && execError.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) {
                const result = {
                    success: false,
                    stdout: execError.stdout || '',
                    stderr: execError.stderr || '',
                    exitCode: typeof execError.code === 'number' ? execError.code : -1,
                    error: 'Command timed out'
                };
                logger.debug('Shell command timed out:', {
                    success: false,
                    exitCode: result.exitCode,
                    error: 'Command timed out'
                });
                return result;
            }

            // If exec fails, it includes stdout/stderr in the error
            const result = {
                success: false,
                stdout: execError.stdout ? execError.stdout.toString() : '',
                stderr: execError.stderr ? execError.stderr.toString() : execError.message || 'Command failed',
                exitCode: typeof execError.code === 'number' ? execError.code : 1,
                truncated: execError.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
                error: execError.message || 'Command failed'
            };
            const isExpectedGitRepoProbe = data.command.trim() === 'git rev-parse --is-inside-work-tree' && result.exitCode === 128;
            if (isExpectedGitRepoProbe) {
                logger.debug('Git work-tree probe: not a git repository');
            } else {
                logger.debug('Shell command failed:', {
                    success: false,
                    exitCode: result.exitCode,
                    stdoutLen: result.stdout.length,
                    stderrLen: result.stderr.length
                });
            }
            return result;
        }
    };
    rpcHandlerManager.registerHandler<BashRequest, BashResponse>('bash', async data => {
        const result = await executeBash(data);
        // Never append diagnostic markers to paths, NUL-delimited records or base64.
        result.truncated ??= false;
        for (const field of ['stdout', 'stderr', 'error'] as const) {
            const value = result[field];
            if (!value) continue;
            const limit = field === 'error' ? 4096 : field === 'stdout' && result.success ? 512 * 1024 : 64 * 1024;
            result[field] = boundShellOutput(value, limit);
            if (result[field] !== value) result.truncated = true;
        }
        return result;
    });

    // Read file handler - returns base64 encoded content
    rpcHandlerManager.registerHandler<ReadFileRequest, ReadFileResponse>('readFile', async (data) => {
        logger.debug('Read file request:', data.path);

        // Only the session owner may fall back to their own personal-PC Companion;
        // shared collaborators (`__lmcSharedScope: true` without `__lmcCallerIsOwner: true`) stay strictly confined.
        const allowPersonalPcFallback = !data?.__lmcSharedScope || data?.__lmcCallerIsOwner === true;

        const tryPersonalPcFallback = async (localError: string): Promise<ReadFileResponse> => {
            if (allowPersonalPcFallback && isAbsoluteAnyOsPath(data.path)) {
                try {
                    const pcRes = await tryReadPersonalPcFile(data.path, { maxBytes: 8 * 1024 * 1024 });
                    if (pcRes?.ok) {
                        return { success: true, content: pcRes.contentBase64 };
                    }
                    if (pcRes && !pcRes.ok && pcRes.blockedError) {
                        return { success: false, error: pcRes.blockedError };
                    }
                } catch (fallbackErr) {
                    logger.debug('Personal PC file read fallback failed:', fallbackErr);
                }
            }
            return { success: false, error: localError };
        };

        const sharedRoots = [
            process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
            process.env.LMC_SHARED_USER_ROOT?.trim(),
        ].filter((v): v is string => Boolean(v));
        const isSharedIsolated = sharedRoots.length > 0 || Boolean(process.env.LMC_USER_SSH_BIN_DIR?.trim());
        const planArtifactRoots = isSharedIsolated && allowPersonalPcFallback
            ? getSharedMemberPlanArtifactReadOnlyRoots()
            : [];

        if (isSharedIsolated && process.platform === 'linux') {
            if (workingDirectory === null) {
                return { success: false, error: '共享访问仅允许读取当前会话工作目录内的文件' };
            }
            const res = await runSandboxedLinuxFsReadOp({
                op: 'readFile',
                targetPath: data.path,
                workingDirectory,
                allowedRoots: [workingDirectory, ...sharedRoots, ...planArtifactRoots],
                extraReadOnlyMemberPlanRoots: planArtifactRoots,
                maxBytes: READ_FILE_SINGLE_SHOT_MAX_BYTES,
            });
            if (!res.success && !res.error?.includes('文件过大') && allowPersonalPcFallback && isAbsoluteAnyOsPath(data.path)) {
                return await tryPersonalPcFallback(res.error || 'Access denied');
            }
            return res;
        }

        // Validate path is within working directory when shared/isolated
        const validation = await checkReadPath(data.path, data.__lmcSharedScope, planArtifactRoots);
        if (!validation.valid) {
            return await tryPersonalPcFallback(validation.error || 'Access denied');
        }

        try {
            const fh = await open(validation.resolvedPath!, 'r');
            try {
                const info = await fh.stat();
                if (!info.isFile()) {
                    return { success: false, error: '仅支持普通文件' };
                }
                if (info.size > READ_FILE_SINGLE_SHOT_MAX_BYTES) {
                    return {
                        success: false,
                        error: `文件过大，请使用分段预览或下载（单次读取上限 ${Math.round(READ_FILE_SINGLE_SHOT_MAX_BYTES / (1024 * 1024))} MB）`,
                    };
                }
                const chunks: Buffer[] = [];
                let totalRead = 0;
                const step = 64 * 1024;
                while (true) {
                    const toRead = Math.min(step, READ_FILE_SINGLE_SHOT_MAX_BYTES + 1 - totalRead);
                    const part = Buffer.alloc(toRead);
                    const { bytesRead } = await fh.read(part, 0, toRead, totalRead);
                    if (bytesRead === 0) break;
                    totalRead += bytesRead;
                    if (totalRead > READ_FILE_SINGLE_SHOT_MAX_BYTES) {
                        return {
                            success: false,
                            error: `文件过大，请使用分段预览或下载（单次读取上限 ${Math.round(READ_FILE_SINGLE_SHOT_MAX_BYTES / (1024 * 1024))} MB）`,
                        };
                    }
                    chunks.push(bytesRead === toRead ? part : part.subarray(0, bytesRead));
                }
                const buffer = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalRead);
                return { success: true, content: buffer.toString('base64') };
            } finally {
                await fh.close();
            }
        } catch (error) {
            const code = (error as NodeJS.ErrnoException | undefined)?.code;
            const localErr = error instanceof Error ? error.message : 'Failed to read file';
            if (code === 'ENOENT' || code === 'ENOTDIR') {
                return await tryPersonalPcFallback(localErr);
            }
            logger.debug('Failed to read file:', error);
            return { success: false, error: localErr };
        }
    });

    // Write file handler - with hash verification
    rpcHandlerManager.registerHandler<WriteFileRequest, WriteFileResponse>('writeFile', async (data) => {
        logger.debug('Write file request:', data.path);

        const sharedRoots = [
            process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
            process.env.LMC_SHARED_USER_ROOT?.trim(),
        ].filter((v): v is string => Boolean(v));
        const isSharedIsolated = sharedRoots.length > 0 || Boolean(process.env.LMC_USER_SSH_BIN_DIR?.trim());
        const confined = Boolean(data.__lmcSharedScope) || isSharedIsolated;

        if (isSharedIsolated && process.platform === 'linux') {
            if (workingDirectory === null) {
                return { success: false, error: '共享访问仅允许写入当前会话工作目录内的文件' };
            }
            const basic = checkPath(data.path);
            if (!basic.valid || !basic.resolvedPath) {
                return { success: false, error: basic.error };
            }
            // Execute entire hash-check + O_NOFOLLOW write inside Linux bwrap so folder-swap TOCTOU
            // races can never touch host owner files outside the member's mounted workspace.
            return await runSandboxedLinuxWriteFile({
                targetPath: basic.resolvedPath,
                contentBase64: data.content,
                expectedHash: data.expectedHash,
                workingDirectory,
                allowedRoots: [workingDirectory, ...sharedRoots],
                sshBinDir: process.env.LMC_USER_SSH_BIN_DIR?.trim(),
            });
        }

        // Validate path is within working directory (and realpath-confined / no-symlink when shared)
        const validation = await checkWritePath(data.path, data.__lmcSharedScope);
        if (!validation.valid) {
            return { success: false, error: validation.error };
        }

        if (confined) {
            const canonicalRoots: string[] = [];
            for (const r of [workingDirectory, ...sharedRoots].filter((v): v is string => Boolean(v))) {
                try { canonicalRoots.push(await realpath(r)); } catch {}
            }
            return await runNoFollowWriteFile({
                resolvedPath: validation.resolvedPath!,
                contentBase64: data.content,
                expectedHash: data.expectedHash,
                canonicalRoots,
            });
        }

        try {
            // If expectedHash is provided (not null), verify existing file
            if (data.expectedHash !== null && data.expectedHash !== undefined) {
                try {
                    const existingBuffer = await readFile(validation.resolvedPath!);
                    const existingHash = createHash('sha256').update(existingBuffer).digest('hex');

                    if (existingHash !== data.expectedHash) {
                        return {
                            success: false,
                            error: `File hash mismatch. Expected: ${data.expectedHash}, Actual: ${existingHash}`
                        };
                    }
                } catch (error) {
                    const nodeError = error as NodeJS.ErrnoException;
                    if (nodeError.code !== 'ENOENT') {
                        throw error;
                    }
                    // File doesn't exist but hash was provided
                    return {
                        success: false,
                        error: 'File does not exist but hash was provided'
                    };
                }
            } else {
                // expectedHash is null - expecting new file
                try {
                    await stat(validation.resolvedPath!);
                    // File exists but we expected it to be new
                    return {
                        success: false,
                        error: 'File already exists but was expected to be new'
                    };
                } catch (error) {
                    const nodeError = error as NodeJS.ErrnoException;
                    if (nodeError.code !== 'ENOENT') {
                        throw error;
                    }
                    // File doesn't exist - this is expected
                }
            }

            // Write the file
            const buffer = Buffer.from(data.content, 'base64');
            await writeFile(validation.resolvedPath!, buffer);

            // Calculate and return hash of written file
            const hash = createHash('sha256').update(buffer).digest('hex');

            return { success: true, hash };
        } catch (error) {
            logger.debug('Failed to write file:', error);
            return { success: false, error: error instanceof Error ? error.message : 'Failed to write file' };
        }
    });

    // List directory handler
    rpcHandlerManager.registerHandler<ListDirectoryRequest, ListDirectoryResponse>('listDirectory', async (data) => {
        logger.debug('List directory request:', data.path);

        const sharedRoots = [
            process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
            process.env.LMC_SHARED_USER_ROOT?.trim(),
        ].filter((v): v is string => Boolean(v));
        const isSharedIsolated = sharedRoots.length > 0 || Boolean(process.env.LMC_USER_SSH_BIN_DIR?.trim());

        if (isSharedIsolated && process.platform === 'linux') {
            if (workingDirectory === null) {
                return { success: false, error: '共享访问仅允许读取当前会话工作目录内的文件' };
            }
            return await runSandboxedLinuxFsReadOp({
                op: 'listDirectory',
                targetPath: data.path,
                workingDirectory,
                allowedRoots: [workingDirectory, ...sharedRoots],
            });
        }

        // Validate path is within working directory when shared/isolated
        const validation = await checkReadPath(data.path, data.__lmcSharedScope);
        if (!validation.valid) {
            return { success: false, error: validation.error };
        }

        try {
            const directoryPath = validation.resolvedPath!;
            const entries = await readdir(directoryPath, { withFileTypes: true });

            const directoryEntries: DirectoryEntry[] = await Promise.all(
                entries.map(async (entry) => {
                    const fullPath = join(directoryPath, entry.name);
                    let type: 'file' | 'directory' | 'other' = 'other';
                    let size: number | undefined;
                    let modified: number | undefined;

                    if (entry.isDirectory()) {
                        type = 'directory';
                    } else if (entry.isFile()) {
                        type = 'file';
                    }

                    try {
                        const stats = await stat(fullPath);
                        size = stats.size;
                        modified = stats.mtime.getTime();
                    } catch (error) {
                        // Ignore stat errors for individual files
                        logger.debug(`Failed to stat ${fullPath}:`, error);
                    }

                    return {
                        name: entry.name,
                        type,
                        size,
                        modified
                    };
                })
            );

            // Sort entries: directories first, then files, alphabetically
            directoryEntries.sort((a, b) => {
                if (a.type === 'directory' && b.type !== 'directory') return -1;
                if (a.type !== 'directory' && b.type === 'directory') return 1;
                return a.name.localeCompare(b.name);
            });

            return { success: true, entries: directoryEntries };
        } catch (error) {
            logger.debug('Failed to list directory:', error);
            return { success: false, error: error instanceof Error ? error.message : 'Failed to list directory' };
        }
    });

    // Get directory tree handler - recursive with depth control
    rpcHandlerManager.registerHandler<GetDirectoryTreeRequest, GetDirectoryTreeResponse>('getDirectoryTree', async (data) => {
        logger.debug('Get directory tree request:', data.path, 'maxDepth:', data.maxDepth);

        const sharedRoots = [
            process.env.LMC_SHARED_WORKSPACE_ROOT?.trim(),
            process.env.LMC_SHARED_USER_ROOT?.trim(),
        ].filter((v): v is string => Boolean(v));
        const isSharedIsolated = sharedRoots.length > 0 || Boolean(process.env.LMC_USER_SSH_BIN_DIR?.trim());

        if (isSharedIsolated && process.platform === 'linux') {
            if (workingDirectory === null) {
                return { success: false, error: '共享访问仅允许读取当前会话工作目录内的文件' };
            }
            return await runSandboxedLinuxFsReadOp({
                op: 'getDirectoryTree',
                targetPath: data.path,
                workingDirectory,
                allowedRoots: [workingDirectory, ...sharedRoots],
                maxDepth: data.maxDepth,
            });
        }

        // Validate path is within working directory when shared/isolated
        const validation = await checkReadPath(data.path, data.__lmcSharedScope);
        if (!validation.valid) {
            return { success: false, error: validation.error };
        }

        // Helper function to build tree recursively
        async function buildTree(path: string, name: string, currentDepth: number): Promise<TreeNode | null> {
            try {
                const stats = await stat(path);

                // Base node information
                const node: TreeNode = {
                    name,
                    path,
                    type: stats.isDirectory() ? 'directory' : 'file',
                    size: stats.size,
                    modified: stats.mtime.getTime()
                };

                // If it's a directory and we haven't reached max depth, get children
                if (stats.isDirectory() && currentDepth < data.maxDepth) {
                    const entries = await readdir(path, { withFileTypes: true });
                    const children: TreeNode[] = [];

                    // Process entries in parallel, filtering out symlinks
                    await Promise.all(
                        entries.map(async (entry) => {
                            // Skip symbolic links completely
                            if (entry.isSymbolicLink()) {
                                logger.debug(`Skipping symlink: ${join(path, entry.name)}`);
                                return;
                            }

                            const childPath = join(path, entry.name);
                            const childNode = await buildTree(childPath, entry.name, currentDepth + 1);
                            if (childNode) {
                                children.push(childNode);
                            }
                        })
                    );

                    // Sort children: directories first, then files, alphabetically
                    children.sort((a, b) => {
                        if (a.type === 'directory' && b.type !== 'directory') return -1;
                        if (a.type !== 'directory' && b.type === 'directory') return 1;
                        return a.name.localeCompare(b.name);
                    });

                    node.children = children;
                }

                return node;
            } catch (error) {
                // Log error but continue traversal
                logger.debug(`Failed to process ${path}:`, error instanceof Error ? error.message : String(error));
                return null;
            }
        }

        try {
            // Validate maxDepth
            if (data.maxDepth < 0) {
                return { success: false, error: 'maxDepth must be non-negative' };
            }

            // Get the base name for the root node
            const rootPath = validation.resolvedPath!;
            const baseName = rootPath === '/' ? '/' : rootPath.split('/').pop() || rootPath;
            const tree = await buildTree(rootPath, baseName, 0);

            if (!tree) {
                return { success: false, error: 'Failed to access the specified path' };
            }

            return { success: true, tree };
        } catch (error) {
            logger.debug('Failed to get directory tree:', error);
            return { success: false, error: error instanceof Error ? error.message : 'Failed to get directory tree' };
        }
    });

    // Ripgrep handler - raw interface to ripgrep
    rpcHandlerManager.registerHandler<RipgrepRequest, RipgrepResponse>('ripgrep', async (data) => {
        logger.debug('Ripgrep request with args:', data.args, 'cwd:', data.cwd);
        const confined = Boolean(data.__lmcSharedScope)
            || Boolean(process.env.LMC_SHARED_WORKSPACE_ROOT || process.env.LMC_SHARED_USER_ROOT || process.env.LMC_USER_SSH_BIN_DIR);

        // Validate cwd if provided (or default to workingDirectory when confined)
        if (confined) {
            const targetCwd = data.cwd || workingDirectory || '.';
            const validation = await checkReadPath(targetCwd, true);
            if (!validation.valid) {
                return { success: false, error: validation.error };
            }
            data.cwd = validation.resolvedPath;
            const argCheck = await validateSharedRipgrepArgs(data.args ?? [], data.cwd!, checkReadPath);
            if (!argCheck.ok) {
                return { success: false, error: argCheck.error };
            }
            if (Boolean(process.env.LMC_SHARED_WORKSPACE_ROOT || process.env.LMC_SHARED_USER_ROOT || process.env.LMC_USER_SSH_BIN_DIR) && process.platform === 'linux') {
                const cleanHostEnv = scrubSharedSandboxEnv(stripSharedMemberPathsFromEnv(process.env));
                const runnerPath = getRipgrepRunnerPath();
                const wrapped = wrapCommandForSharedLinuxSandbox(
                    process.execPath,
                    [runnerPath, JSON.stringify(data.args ?? [])],
                    { engine: 'terminal', cwd: data.cwd, env: cleanHostEnv },
                );
                if (!wrapped.sandboxed) {
                    return { success: false, error: '共享会话搜索必须在 Linux 沙箱 (bwrap) 中执行，当前主机沙箱不可用' };
                }
                try {
                    const res = await execFileAsync(wrapped.command, wrapped.args, {
                        cwd: data.cwd,
                        timeout: 30_000,
                        maxBuffer: 10 * 1024 * 1024,
                        windowsHide: true,
                        env: cleanHostEnv,
                    });
                    return { success: true, exitCode: 0, stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
                } catch (err: any) {
                    if (typeof err?.code === 'number') {
                        return { success: true, exitCode: err.code, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
                    }
                    return { success: false, error: err instanceof Error ? err.message : 'Failed to run ripgrep' };
                }
            }
        } else if (data.cwd) {
            const validation = checkPath(data.cwd);
            if (!validation.valid) {
                return { success: false, error: validation.error };
            }
            data.cwd = validation.resolvedPath;
        }

        try {
            const result = await runRipgrep(data.args, { cwd: data.cwd });
            return {
                success: true,
                exitCode: result.exitCode,
                stdout: result.stdout.toString(),
                stderr: result.stderr.toString()
            };
        } catch (error) {
            logger.debug('Failed to run ripgrep:', error);
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Failed to run ripgrep'
            };
        }
    });

    // Difftastic handler - raw interface to difftastic
    rpcHandlerManager.registerHandler<DifftasticRequest, DifftasticResponse>('difftastic', async (data) => {
        logger.debug('Difftastic request with args:', data.args, 'cwd:', data.cwd);
        const confined = Boolean(data.__lmcSharedScope)
            || Boolean(process.env.LMC_SHARED_WORKSPACE_ROOT || process.env.LMC_SHARED_USER_ROOT || process.env.LMC_USER_SSH_BIN_DIR);

        if (confined) {
            const targetCwd = data.cwd || workingDirectory || '.';
            const validation = await checkReadPath(targetCwd, true);
            if (!validation.valid) {
                return { success: false, error: validation.error };
            }
            data.cwd = validation.resolvedPath;
            const argCheck = await validateSharedDifftasticArgs(data.args ?? [], data.cwd!, checkReadPath);
            if (!argCheck.ok) {
                return { success: false, error: argCheck.error };
            }
            if (Boolean(process.env.LMC_SHARED_WORKSPACE_ROOT || process.env.LMC_SHARED_USER_ROOT || process.env.LMC_USER_SSH_BIN_DIR) && process.platform === 'linux') {
                const cleanHostEnv = scrubSharedSandboxEnv(stripSharedMemberPathsFromEnv(process.env));
                const binaryPath = getDifftasticBinaryPath();
                const wrapped = wrapCommandForSharedLinuxSandbox(
                    binaryPath,
                    data.args ?? [],
                    { engine: 'terminal', cwd: data.cwd, env: cleanHostEnv },
                );
                if (!wrapped.sandboxed) {
                    return { success: false, error: '共享会话对比必须在 Linux 沙箱 (bwrap) 中执行，当前主机沙箱不可用' };
                }
                try {
                    const res = await execFileAsync(wrapped.command, wrapped.args, {
                        cwd: data.cwd,
                        timeout: 30_000,
                        maxBuffer: 10 * 1024 * 1024,
                        windowsHide: true,
                        env: { ...cleanHostEnv, FORCE_COLOR: '1' },
                    });
                    return { success: true, exitCode: 0, stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
                } catch (err: any) {
                    if (typeof err?.code === 'number') {
                        return { success: true, exitCode: err.code, stdout: String(err.stdout ?? ''), stderr: String(err.stderr ?? '') };
                    }
                    return { success: false, error: err instanceof Error ? err.message : 'Failed to run difftastic' };
                }
            }
        } else if (data.cwd) {
            const validation = checkPath(data.cwd);
            if (!validation.valid) {
                return { success: false, error: validation.error };
            }
            data.cwd = validation.resolvedPath;
        }

        try {
            const result = await runDifftastic(data.args, { cwd: data.cwd });
            return {
                success: true,
                exitCode: result.exitCode,
                stdout: result.stdout.toString(),
                stderr: result.stderr.toString()
            };
        } catch (error) {
            logger.debug('Failed to run difftastic:', error);
            return {
                success: false,
                error: error instanceof Error ? error.message : 'Failed to run difftastic'
            };
        }
    });
}
