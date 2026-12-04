import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';

export type WorkspaceDirUpdateMode = 'migrate' | 'new';

export type WorkspaceDirUpdateResult =
    | {
        ok: true;
        path: string;
        mode: WorkspaceDirUpdateMode;
        migratedCount: number;
        warning?: string;
    }
    | {
        ok: false;
        error: string;
    };

function canonicalPath(input: string): string {
    try {
        return realpathSync(input);
    } catch {
        const parent = dirname(input);
        if (parent === input) return input;
        return join(canonicalPath(parent), input.slice(parent.length).replace(/^[\\/]+/, ''));
    }
}

function normalizeForComparison(input: string): string {
    const resolved = canonicalPath(resolve(input));
    return process.platform === 'win32'
        ? resolved.toLowerCase()
        : resolved;
}

export function isPathSameOrNested(parent: string, child: string): boolean {
    const p = normalizeForComparison(parent);
    const c = normalizeForComparison(child);
    if (p === c) return true;
    const rel = relative(p, c);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

const isSameOrNested = isPathSameOrNested;

function isRootDirectory(resolvedPath: string): boolean {
    const parsed = parse(resolvedPath);
    return resolvedPath === parsed.root;
}

/**
 * Resolve the machine's active unique workspace path.
 * Already-bound machines with no saved setting keep `hostHomeDir` for backward compatibility;
 * newly bound machines default to `~/Yulor` via `authAndSetupMachineIfNeeded`.
 */
export function resolveMachineDefaultWorkspaceDir(
    configuredDir: string | undefined | null,
    hostHomeDir: string = homedir(),
): string {
    const trimmed = typeof configuredDir === 'string' ? configuredDir.trim() : '';
    return trimmed || hostHomeDir;
}

export function normalizeWorkspaceDirInput(
    rawInput: string,
    hostHomeDir: string = homedir(),
): { ok: true; path: string } | { ok: false; error: string } {
    if (typeof rawInput !== 'string') {
        return { ok: false, error: '请输入有效的存储路径' };
    }
    const trimmed = rawInput.trim();
    if (!trimmed) {
        return { ok: false, error: '存储路径不能为空' };
    }
    if (/[\0\r\n]/.test(trimmed)) {
        return { ok: false, error: '存储路径包含无效控制字符' };
    }

    let expanded = trimmed;
    if (trimmed === '~') {
        expanded = hostHomeDir;
    } else if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
        expanded = join(hostHomeDir, trimmed.slice(2));
    }

    if (!isAbsolute(expanded)) {
        return { ok: false, error: '请输入绝对路径，或以 ~/ 开头的路径' };
    }

    const resolved = resolve(expanded);
    if (isRootDirectory(resolved)) {
        return { ok: false, error: '不能将磁盘根目录设为默认存储路径' };
    }

    return { ok: true, path: resolved };
}

const PROTECTED_HOME_EXACT_SUBDIRS = [
    'Desktop',
    'Documents',
    'Downloads',
    'Applications',
];

const PROTECTED_HOME_PREFIX_SUBDIRS = [
    '.lmc',
    '.happy',
    '.ssh',
    '.gemini',
    '.claude',
    '.codex',
    '.gnupg',
    '.aws',
    'Library',
    'AppData',
];

const HOME_MARKER_ENTRIES = new Set([
    '.ssh',
    'Library',
    'AppData',
    'NTUSER.DAT',
]);

const PROTECTED_SYSTEM_EXACT_DIRS_POSIX = [
    '/',
    '/var',
    '/tmp',
    '/opt',
    '/Users',
    '/home',
    '/Volumes',
];

const PROTECTED_SYSTEM_PREFIX_DIRS_POSIX = [
    '/bin',
    '/sbin',
    '/usr',
    '/usr/local',
    '/etc',
    '/opt/homebrew',
    '/System',
    '/Library',
    '/Applications',
];

/**
 * Guardrail preventing whole-directory migration from moving a user's home directory,
 * dot-config directories, or OS system directories.
 */
export function getUnsafeMigrationSourceReason(
    currentDir: string,
    hostHomeDir: string = homedir(),
): string | null {
    const resolvedCurrent = resolve(currentDir);
    if (isRootDirectory(resolvedCurrent)) {
        return '当前路径是磁盘根目录，不能整目录迁移，请选择「新建」直接切换到新的专用目录。';
    }

    const normalizedCurrent = normalizeForComparison(resolvedCurrent);
    const normalizedHome = normalizeForComparison(hostHomeDir);

    if (normalizedCurrent === normalizedHome) {
        return '当前路径是系统主目录，不能整目录迁移。请先选择「新建」切换到专用工作目录，之后在工作目录之间即可随时迁移。';
    }

    // Refuse migrating a parent of homeDir (e.g. /Users or C:\Users)
    if (isSameOrNested(resolvedCurrent, hostHomeDir)) {
        return '当前路径包含系统主目录，不能整目录迁移，请选择「新建」直接切换。';
    }

    // Refuse migrating OS system directories (exact or nested under protected system prefixes)
    for (const sysDir of PROTECTED_SYSTEM_EXACT_DIRS_POSIX) {
        if (normalizedCurrent === normalizeForComparison(sysDir)) {
            return '当前路径是系统目录，不能整目录迁移，请选择「新建」直接切换。';
        }
    }
    for (const sysPrefix of PROTECTED_SYSTEM_PREFIX_DIRS_POSIX) {
        if (isSameOrNested(sysPrefix, resolvedCurrent)) {
            return '当前路径属于系统目录，不能整目录迁移，请选择「新建」直接切换。';
        }
    }

    if (process.platform === 'win32') {
        const winProtected = [
            process.env.SystemRoot,
            process.env.ProgramFiles,
            process.env['ProgramFiles(x86)'],
            process.env.ProgramData,
        ].filter((v): v is string => Boolean(v));
        for (const winDir of winProtected) {
            if (isSameOrNested(winDir, resolvedCurrent) || isSameOrNested(resolvedCurrent, winDir)) {
                return '当前路径属于系统目录，不能整目录迁移，请选择「新建」直接切换。';
            }
        }
    }

    // Refuse migrating sensitive home subdirectories (or anything nested under sensitive config/key dirs)
    for (const subdir of PROTECTED_HOME_EXACT_SUBDIRS) {
        const protectedPath = join(hostHomeDir, subdir);
        if (normalizedCurrent === normalizeForComparison(protectedPath)) {
            return '当前路径是系统或配置目录，不能整目录迁移，请选择「新建」直接切换。';
        }
    }
    for (const subdir of PROTECTED_HOME_PREFIX_SUBDIRS) {
        const protectedPath = join(hostHomeDir, subdir);
        if (isSameOrNested(protectedPath, resolvedCurrent)) {
            return '当前路径属于系统或敏感配置目录，不能整目录迁移，请选择「新建」直接切换。';
        }
    }

    // Defense in depth: inspect top-level entries for home/OS markers
    try {
        const entries = readdirSync(resolvedCurrent);
        if (entries.some((entry) => HOME_MARKER_ENTRIES.has(entry))) {
            return '当前路径包含系统或主目录关键配置，不能整目录迁移，请选择「新建」直接切换。';
        }
    } catch {
        // Directory may not exist yet; handled later.
    }

    return null;
}

function measureTreeInventory(dirPath: string): { entryCount: number; fileCount: number; totalBytes: number } {
    let entryCount = 0;
    let fileCount = 0;
    let totalBytes = 0;

    const walk = (current: string) => {
        const names = readdirSync(current);
        for (const name of names) {
            const fullPath = join(current, name);
            const stat = lstatSync(fullPath);
            entryCount += 1;
            if (stat.isDirectory()) {
                walk(fullPath);
            } else if (stat.isFile()) {
                fileCount += 1;
                totalBytes += stat.size;
            }
        }
    };

    walk(dirPath);
    return { entryCount, fileCount, totalBytes };
}

export function updateMachineDefaultWorkspaceDir(params: {
    currentDir: string;
    targetPath: string;
    mode: WorkspaceDirUpdateMode;
    hostHomeDir?: string;
}): WorkspaceDirUpdateResult {
    const hostHomeDir = params.hostHomeDir ?? homedir();
    const normalized = normalizeWorkspaceDirInput(params.targetPath, hostHomeDir);
    if (!normalized.ok) {
        return normalized;
    }

    const resolvedTarget = normalized.path;
    const resolvedCurrent = resolve(params.currentDir);

    if (normalizeForComparison(resolvedTarget) === normalizeForComparison(resolvedCurrent)) {
        return { ok: false, error: '新路径与当前存储路径相同' };
    }

    if (existsSync(resolvedTarget)) {
        const stat = lstatSync(resolvedTarget);
        if (!stat.isDirectory()) {
            return { ok: false, error: '目标路径已存在且不是目录' };
        }
    }

    if (params.mode === 'new') {
        try {
            mkdirSync(resolvedTarget, { recursive: true });
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            return { ok: false, error: `创建目标目录失败：${msg}` };
        }
        return {
            ok: true,
            path: resolvedTarget,
            mode: 'new',
            migratedCount: 0,
        };
    }

    // mode === 'migrate'
    const unsafeReason = getUnsafeMigrationSourceReason(resolvedCurrent, hostHomeDir);
    if (unsafeReason) {
        return { ok: false, error: unsafeReason };
    }

    if (isSameOrNested(resolvedCurrent, resolvedTarget) || isSameOrNested(resolvedTarget, resolvedCurrent)) {
        return { ok: false, error: '新路径与当前路径存在父子包含关系，无法迁移，请换一个独立目录' };
    }

    if (!existsSync(resolvedCurrent)) {
        // Source directory doesn't exist yet — create target cleanly
        try {
            mkdirSync(resolvedTarget, { recursive: true });
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            return { ok: false, error: `创建目标目录失败：${msg}` };
        }
        return {
            ok: true,
            path: resolvedTarget,
            mode: 'migrate',
            migratedCount: 0,
        };
    }

    const currentStat = lstatSync(resolvedCurrent);
    if (!currentStat.isDirectory()) {
        return { ok: false, error: '当前存储路径不是有效目录，请选择「新建」切换到新目录' };
    }

    if (existsSync(resolvedTarget)) {
        const existingEntries = readdirSync(resolvedTarget);
        if (existingEntries.length > 0) {
            return { ok: false, error: '目标目录已存在且非空，请指定一个空目录，或选择「新建」直接切换' };
        }
    }

    const entries = readdirSync(resolvedCurrent);
    const migratedCount = entries.length;

    try {
        mkdirSync(dirname(resolvedTarget), { recursive: true });

        // Fast path: atomic same-filesystem directory move when target does not exist yet
        if (!existsSync(resolvedTarget)) {
            try {
                renameSync(resolvedCurrent, resolvedTarget);
                return {
                    ok: true,
                    path: resolvedTarget,
                    mode: 'migrate',
                    migratedCount,
                };
            } catch (renameErr: any) {
                if (renameErr?.code !== 'EXDEV' && renameErr?.code !== 'EPERM' && renameErr?.code !== 'EBUSY') {
                    throw renameErr;
                }
                // Fall through to cross-volume copy + verify + cleanup
            }
        }

        const sourceInventory = measureTreeInventory(resolvedCurrent);
        const targetParent = dirname(resolvedTarget);
        const stagingDir = join(
            targetParent,
            `.${basename(resolvedTarget)}.lmc-migrate-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        );

        mkdirSync(stagingDir, { recursive: true });
        try {
            for (const entry of entries) {
                const src = join(resolvedCurrent, entry);
                const dst = join(stagingDir, entry);
                cpSync(src, dst, {
                    recursive: true,
                    preserveTimestamps: true,
                    verbatimSymlinks: true,
                    errorOnExist: true,
                });
            }

            // Deep recursive integrity verification (entry count, file count, and byte totals)
            for (const entry of entries) {
                const dst = join(stagingDir, entry);
                try {
                    lstatSync(dst);
                } catch {
                    rmSync(stagingDir, { recursive: true, force: true });
                    return {
                        ok: false,
                        error: `迁移校验失败（缺少 ${entry}），原目录已完整保留`,
                    };
                }
            }
            const stagedInventory = measureTreeInventory(stagingDir);
            if (
                stagedInventory.entryCount !== sourceInventory.entryCount
                || stagedInventory.fileCount !== sourceInventory.fileCount
                || stagedInventory.totalBytes !== sourceInventory.totalBytes
            ) {
                rmSync(stagingDir, { recursive: true, force: true });
                return {
                    ok: false,
                    error: '迁移完整性校验失败（文件数或大小不一致），原目录已完整保留',
                };
            }

            // Atomically promote verified staging directory into resolvedTarget
            if (existsSync(resolvedTarget)) {
                rmdirSync(resolvedTarget);
            }
            renameSync(stagingDir, resolvedTarget);
        } catch (stageErr) {
            try {
                rmSync(stagingDir, { recursive: true, force: true });
            } catch {}
            throw stageErr;
        }

        let cleanupWarning: string | undefined;
        for (const entry of entries) {
            try {
                rmSync(join(resolvedCurrent, entry), { recursive: true, force: true });
            } catch {
                cleanupWarning = '已复制全部内容到新路径，但原目录有部分文件正在被占用未能删除，可稍后手动清理。';
            }
        }
        try {
            if (readdirSync(resolvedCurrent).length === 0) {
                rmSync(resolvedCurrent, { recursive: true, force: true });
            }
        } catch {
            // Keep warning minimal if source folder itself is still held open by a running session
            cleanupWarning ??= '已迁移全部内容到新路径，原空目录正在被占用，会话结束后可自行删除。';
        }

        return {
            ok: true,
            path: resolvedTarget,
            mode: 'migrate',
            migratedCount,
            ...(cleanupWarning ? { warning: cleanupWarning } : {}),
        };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { ok: false, error: `迁移失败：${msg}` };
    }
}
