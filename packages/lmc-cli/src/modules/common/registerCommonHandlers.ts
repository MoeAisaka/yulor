import { registerResourceHandlers, isWithinCanonicalRoot } from './resourceFiles';
import { isAbsoluteAnyOsPath, tryReadPersonalPcFile } from './personalPcFileFallback';
import type { CodexServiceTier } from '@/codex/serviceTier';
import type { CodexContextLimits } from '@/codex/contextLimits';
import { logger } from '@/ui/logger';
import { exec, ExecOptions } from 'child_process';
import { promisify } from 'util';
import { readFile, writeFile, readdir, stat, realpath } from 'fs/promises';
import { createHash } from 'crypto';
import { delimiter, join, resolve } from 'path';
import { run as runRipgrep } from '@/modules/ripgrep/index';
import { run as runDifftastic } from '@/modules/difftastic/index';
import { RpcHandlerManager } from '../../api/rpc/RpcHandlerManager';
import { validatePath, PathValidationResult } from './pathSecurity';

const execAsync = promisify(exec);

interface BashRequest {
    command: string;
    cwd?: string;
    timeout?: number; // timeout in milliseconds
}

interface BashResponse {
    success: boolean;
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    error?: string;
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
    const checkReadPath = async (targetPath: string, sharedScope?: boolean): Promise<PathValidationResult> => {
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

    // Shell command handler - executes commands in the default shell
    rpcHandlerManager.registerHandler<BashRequest, BashResponse>('bash', async (data) => {
        logger.debug('Shell command request:', data.command);

        const isSharedIsolated = Boolean(
            workingDirectory !== null
            && (process.env.LMC_USER_SSH_BIN_DIR || process.env.LMC_SHARED_USER_ROOT),
        );

        // Validate cwd if provided.
        // On non-isolated host sessions, "/" is a legacy sentinel for "use shell default cwd"
        // (used by CLI detection). On isolated shared-account sessions, "/" is NEVER allowed to
        // bypass workspace containment; default to workingDirectory instead.
        if (isSharedIsolated) {
            const requestedCwd = data.cwd && data.cwd !== '/' ? data.cwd : workingDirectory!;
            const validation = checkPath(requestedCwd);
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
            // Build options with shell enabled by default
            // Note: ExecOptions doesn't support boolean for shell, but exec() uses the default shell when shell is undefined
            // If cwd is "/", use undefined to let shell use its default (respects user's PATH)
            const sharedUserRoot = process.env.LMC_SHARED_USER_ROOT?.trim();
            const bashEnv: NodeJS.ProcessEnv | undefined = isSharedIsolated
                ? {
                    ...process.env,
                    ...(process.env.LMC_USER_SSH_BIN_DIR
                        ? { PATH: `${process.env.LMC_USER_SSH_BIN_DIR}${delimiter}${process.env.PATH ?? ''}` }
                        : {}),
                    ...(sharedUserRoot
                        ? {
                            HOME: sharedUserRoot,
                            ...(process.platform === 'win32' ? { USERPROFILE: sharedUserRoot } : {}),
                        }
                        : {}),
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
                }
                : undefined;
            const options: ExecOptions = {
                cwd: data.cwd === '/' ? undefined : data.cwd,
                timeout: data.timeout || 30000, // Default 30 seconds timeout
                windowsHide: true, // Prevent cmd.exe popup on Windows for every RPC bash call
                ...(bashEnv ? { env: bashEnv } : {}),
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
            if (execError.code === 'ETIMEDOUT' || execError.killed) {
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
                error: execError.message || 'Command failed'
            };
            logger.debug('Shell command failed:', {
                success: false,
                exitCode: result.exitCode,
                error: result.error,
                stdoutLen: result.stdout.length,
                stderrLen: result.stderr.length
            });
            return result;
        }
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

        // Validate path is within working directory when shared/isolated
        const validation = await checkReadPath(data.path, data.__lmcSharedScope);
        if (!validation.valid) {
            return await tryPersonalPcFallback(validation.error || 'Access denied');
        }

        try {
            const buffer = await readFile(validation.resolvedPath!);
            const content = buffer.toString('base64');
            return { success: true, content };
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

        // Validate path is within working directory
        const validation = checkPath(data.path);
        if (!validation.valid) {
            return { success: false, error: validation.error };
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
            || Boolean(process.env.LMC_SHARED_WORKSPACE_ROOT || process.env.LMC_SHARED_USER_ROOT);

        // Validate cwd if provided (or default to workingDirectory when confined)
        if (confined) {
            const targetCwd = data.cwd || workingDirectory || '.';
            const validation = await checkReadPath(targetCwd, true);
            if (!validation.valid) {
                return { success: false, error: validation.error };
            }
            data.cwd = validation.resolvedPath;
            // Reject absolute paths, parent traversal, or symlink-following flags in shared ripgrep args.
            for (const arg of data.args ?? []) {
                if (typeof arg !== 'string') continue;
                if (arg === '-L' || arg === '--follow' || arg === '--pre' || arg.startsWith('--pre=')) {
                    return { success: false, error: '共享访问不允许使用该搜索参数' };
                }
                if (!arg.startsWith('-') && (arg.startsWith('/') || arg.startsWith('~') || arg.includes('..') || /^[a-z]:[\\/]/i.test(arg))) {
                    const argCheck = await checkReadPath(arg, true);
                    if (!argCheck.valid) {
                        return { success: false, error: argCheck.error };
                    }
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

        // Validate cwd if provided
        if (data.cwd) {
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
