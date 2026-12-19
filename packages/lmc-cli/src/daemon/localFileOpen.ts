import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MAX_LOCAL_OPEN_BYTES = 100 * 1024 * 1024;
const MAX_BROWSE_DIRS = 200;

export type LocalFileOpenMode = 'save' | 'reveal' | 'open';

export const BLOCKED_LOCAL_OPEN_EXTENSIONS = new Set([
    '.app', '.command', '.terminal', '.webloc', '.scpt', '.applescript',
    '.sh', '.bash', '.zsh', '.bat', '.cmd', '.ps1', '.exe', '.msi',
    '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.scr', '.com',
    '.pif', '.cpl', '.hta', '.pkg', '.dmg', '.jar', '.lnk', '.reg',
]);

export function sanitizeLocalFileName(raw: unknown): string {
    const str = typeof raw === 'string' ? raw : '';
    const base = str.split(/[/\\]/).pop() ?? '';
    const cleaned = base
        .replace(/[\x00-\x1f\x7f<>:"|?*&^%!;$\`]/g, '_')
        .replace(/^\.+/, '')
        .trim()
        .slice(0, 160);
    return cleaned || 'yulor-file';
}

export function isBlockedLocalOpenExtension(fileName: string): boolean {
    const ext = path.extname(fileName).toLowerCase();
    return Boolean(ext && BLOCKED_LOCAL_OPEN_EXTENSIONS.has(ext));
}

export function resolveMachineDefaultDownloadDir(
    configuredDir: string | undefined | null,
    hostHomeDir: string = os.homedir(),
    platform: NodeJS.Platform = process.platform,
): string {
    const trimmed = typeof configuredDir === 'string' ? configuredDir.trim() : '';
    if (trimmed) {
        const normalized = normalizeDownloadDirInput(trimmed, hostHomeDir, platform);
        if (normalized.ok) return normalized.path;
    }
    const pathMod = platform === 'win32' ? path.win32 : path.posix;
    return pathMod.join(hostHomeDir, 'Downloads', 'Yulor');
}

export function normalizeDownloadDirInput(
    rawInput: unknown,
    hostHomeDir: string = os.homedir(),
    platform: NodeJS.Platform = process.platform,
): { ok: true; path: string } | { ok: false; error: string } {
    if (typeof rawInput !== 'string') {
        return { ok: false, error: '请输入有效的下载目录路径' };
    }
    const trimmed = rawInput.trim();
    if (!trimmed) {
        return { ok: false, error: '下载目录路径不能为空' };
    }
    if (/[\0\r\n]/.test(trimmed)) {
        return { ok: false, error: '下载目录路径包含无效控制字符' };
    }
    // Reject UNC network paths (\\server\share or //server/share) to avoid outbound SMB exposure.
    if (/^(?:\\\\|\/\/)/.test(trimmed)) {
        return { ok: false, error: '出于安全限制，不支持网络共享 UNC 路径，请填写本机目录。' };
    }

    const pathMod = platform === 'win32' ? path.win32 : path.posix;
    let expanded = trimmed;
    if (trimmed === '~') {
        expanded = hostHomeDir;
    } else if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
        expanded = pathMod.join(hostHomeDir, trimmed.slice(2));
    }

    if (!pathMod.isAbsolute(expanded)) {
        return { ok: false, error: '请输入绝对路径或以 ~ 开头的目录路径' };
    }
    // On Windows reject drive-relative root paths like "\foo" without drive letter (C:\foo).
    if (platform === 'win32' && !/^[a-zA-Z]:[\\/]/.test(expanded)) {
        return { ok: false, error: 'Windows 路径请包含盘符，例如 C:\\Users\\你的用户名\\Downloads' };
    }

    return { ok: true, path: pathMod.resolve(expanded) };
}

export async function updateMachineDefaultDownloadDir(params: {
    targetPath: unknown;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
}): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
    const hostHomeDir = params.hostHomeDir ?? os.homedir();
    const platform = params.platform ?? process.platform;
    const normalized = normalizeDownloadDirInput(params.targetPath, hostHomeDir, platform);
    if (!normalized.ok) return normalized;

    try {
        const existing = await lstat(normalized.path).catch(() => null);
        if (existing && !existing.isDirectory()) {
            const st = await stat(normalized.path).catch(() => null);
            if (!st?.isDirectory()) {
                return { ok: false, error: '目标路径已存在且不是文件夹，请更换目录。' };
            }
        }
        await mkdir(normalized.path, { recursive: true });
        return { ok: true, path: normalized.path };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { ok: false, error: `无法创建或访问目录：${msg}` };
    }
}

export interface DirectoryBrowseEntry {
    name: string;
    path: string;
}

export interface DirectoryQuickLink {
    id: string;
    label: string;
    labelEn: string;
    path: string;
}

export type BrowseDirectoriesResult =
    | {
        ok: true;
        currentPath: string;
        parentPath: string | null;
        homeDir: string;
        defaultDownloadDir: string;
        platform: NodeJS.Platform;
        quickDirs: DirectoryQuickLink[];
        dirs: DirectoryBrowseEntry[];
        truncated: boolean;
    }
    | {
        ok: false;
        error: string;
    };

async function isExistingDirectory(dirPath: string): Promise<boolean> {
    try {
        const st = await stat(dirPath);
        return st.isDirectory();
    } catch {
        return false;
    }
}

export async function browseMachineDirectories(
    params?: { path?: unknown; includeHidden?: unknown },
    options?: {
        hostHomeDir?: string;
        defaultDownloadDir?: string;
        defaultWorkspaceDir?: string;
        platform?: NodeJS.Platform;
    },
): Promise<BrowseDirectoriesResult> {
    const platform = options?.platform ?? process.platform;
    const pathMod = platform === 'win32' ? path.win32 : path.posix;
    const hostHomeDir = options?.hostHomeDir ?? os.homedir();
    const defaultDownloadDir = resolveMachineDefaultDownloadDir(options?.defaultDownloadDir, hostHomeDir, platform);
    const includeHidden = params?.includeHidden === true;

    let currentPath = defaultDownloadDir;
    if (typeof params?.path === 'string' && params.path.trim()) {
        const normalized = normalizeDownloadDirInput(params.path, hostHomeDir, platform);
        if (!normalized.ok) return normalized;
        currentPath = normalized.path;
    }

    // If the requested initial directory does not exist yet (e.g. default ~/Downloads/Yulor before first save),
    // walk up to the nearest existing parent so the user can browse immediately.
    if (!(await isExistingDirectory(currentPath))) {
        let probe = currentPath;
        let found: string | null = null;
        for (let depth = 0; depth < 8; depth += 1) {
            const parent = pathMod.dirname(probe);
            if (!parent || parent === probe) break;
            if (await isExistingDirectory(parent)) {
                found = parent;
                break;
            }
            probe = parent;
        }
        if (found) {
            currentPath = found;
        } else if (await isExistingDirectory(hostHomeDir)) {
            currentPath = hostHomeDir;
        } else {
            return { ok: false, error: `目录不存在：${currentPath}` };
        }
    }

    const dirs: DirectoryBrowseEntry[] = [];
    let truncated = false;
    try {
        const entries = await readdir(currentPath, { withFileTypes: true });
        const candidates: DirectoryBrowseEntry[] = [];
        for (const entry of entries) {
            if (!includeHidden && entry.name.startsWith('.')) continue;
            const fullPath = pathMod.join(currentPath, entry.name);
            let isDir = entry.isDirectory();
            if (!isDir && entry.isSymbolicLink()) {
                isDir = await isExistingDirectory(fullPath);
            }
            if (!isDir) continue;
            candidates.push({ name: entry.name, path: fullPath });
        }
        candidates.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        if (candidates.length > MAX_BROWSE_DIRS) {
            truncated = true;
            dirs.push(...candidates.slice(0, MAX_BROWSE_DIRS));
        } else {
            dirs.push(...candidates);
        }
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { ok: false, error: `无法读取目录：${msg}` };
    }

    const parsedRoot = pathMod.parse(currentPath).root;
    const rawParent = pathMod.dirname(currentPath);
    const parentPath = currentPath === parsedRoot || rawParent === currentPath ? null : rawParent;

    const quickCandidates: DirectoryQuickLink[] = [
        { id: 'default-download', label: '默认下载', labelEn: 'Default', path: defaultDownloadDir },
        { id: 'downloads', label: '下载', labelEn: 'Downloads', path: pathMod.join(hostHomeDir, 'Downloads') },
        { id: 'desktop', label: '桌面', labelEn: 'Desktop', path: pathMod.join(hostHomeDir, 'Desktop') },
        { id: 'documents', label: '文档', labelEn: 'Documents', path: pathMod.join(hostHomeDir, 'Documents') },
    ];
    if (options?.defaultWorkspaceDir?.trim()) {
        quickCandidates.push({
            id: 'workspace',
            label: '工作目录',
            labelEn: 'Workspace',
            path: options.defaultWorkspaceDir.trim(),
        });
    }
    quickCandidates.push({ id: 'home', label: '主目录', labelEn: 'Home', path: hostHomeDir });
    if (platform === 'darwin') {
        quickCandidates.push({ id: 'volumes', label: '外置卷', labelEn: 'Volumes', path: '/Volumes' });
    } else if (platform === 'win32') {
        for (const drive of ['C:\\', 'D:\\', 'E:\\', 'F:\\']) {
            if (await isExistingDirectory(drive)) {
                quickCandidates.push({ id: `drive-${drive[0].toLowerCase()}`, label: `${drive[0]} 盘`, labelEn: `${drive[0]}:`, path: drive });
            }
        }
    }

    const seen = new Set<string>();
    const quickDirs: DirectoryQuickLink[] = [];
    for (const item of quickCandidates) {
        const key = platform === 'win32' ? item.path.toLowerCase() : item.path;
        if (seen.has(key)) continue;
        if (item.id !== 'default-download' && !(await isExistingDirectory(item.path))) continue;
        seen.add(key);
        quickDirs.push(item);
    }

    return {
        ok: true,
        currentPath,
        parentPath,
        homeDir: hostHomeDir,
        defaultDownloadDir,
        platform,
        quickDirs,
        dirs,
        truncated,
    };
}

export async function launchOsFile(
    filePath: string,
    reveal: boolean,
    platform: NodeJS.Platform = process.platform,
    execFn: typeof execFileAsync = execFileAsync,
): Promise<void> {
    if (platform === 'darwin') {
        await execFn('open', reveal ? ['-R', filePath] : [filePath], { timeout: 10_000 });
        return;
    }
    if (platform === 'win32') {
        if (reveal) {
            // explorer.exe returns exit code 1 even when it opens cleanly; ignore non-zero on reveal.
            await execFn('explorer.exe', [`/select,${filePath}`], { timeout: 10_000, windowsHide: true }).catch(() => {});
        } else {
            await execFn(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -LiteralPath $env:YULOR_OPEN_TARGET'],
                { env: { ...process.env, YULOR_OPEN_TARGET: filePath }, timeout: 10_000, windowsHide: true },
            );
        }
        return;
    }
    const target = reveal ? path.dirname(filePath) : filePath;
    await execFn('xdg-open', [target], { timeout: 10_000 });
}

export async function saveAndOpenLocalFile(
    params: {
        name?: unknown;
        contentBase64?: unknown;
        reveal?: unknown;
        targetDir?: unknown;
        mode?: unknown;
    },
    options?: {
        downloadsDir?: string;
        hostHomeDir?: string;
        platform?: NodeJS.Platform;
        launcher?: (filePath: string, reveal: boolean) => Promise<void>;
    },
): Promise<
    | { ok: true; path: string; dir: string; name: string; bytes: number; revealed: boolean; mode: LocalFileOpenMode }
    | { ok: false; blocked?: boolean; error: string }
> {
    const safeName = sanitizeLocalFileName(params.name);
    const mode: LocalFileOpenMode = params.mode === 'save' || params.mode === 'reveal' || params.mode === 'open'
        ? params.mode
        : (params.reveal === true ? 'reveal' : 'open');
    const reveal = mode === 'reveal';

    if (mode === 'open' && isBlockedLocalOpenExtension(safeName)) {
        return {
            ok: false,
            blocked: true,
            error: `出于安全限制，不支持直接用默认软件启动可执行文件（${path.extname(safeName)}），可改用「仅保存」或「打开文件夹」。`,
        };
    }

    if (typeof params.contentBase64 !== 'string' || !params.contentBase64.trim()) {
        return { ok: false, error: 'missing_content' };
    }

    const estimatedBytes = Math.floor((params.contentBase64.length * 3) / 4);
    if (estimatedBytes > MAX_LOCAL_OPEN_BYTES + 1024) {
        return { ok: false, error: '文件超过 100 MB 快捷打开上限，请改用浏览器直接下载。' };
    }

    const buf = Buffer.from(params.contentBase64, 'base64');
    if (buf.length > MAX_LOCAL_OPEN_BYTES) {
        return { ok: false, error: '文件超过 100 MB 快捷打开上限，请改用浏览器直接下载。' };
    }

    const platform = options?.platform ?? process.platform;
    const hostHomeDir = options?.hostHomeDir ?? os.homedir();
    let targetDir: string;
    if (params.targetDir !== undefined && params.targetDir !== null && String(params.targetDir).trim() !== '') {
        const normalized = normalizeDownloadDirInput(params.targetDir, hostHomeDir, platform);
        if (!normalized.ok) return normalized;
        targetDir = normalized.path;
    } else {
        targetDir = options?.downloadsDir ?? resolveMachineDefaultDownloadDir(undefined, hostHomeDir, platform);
    }

    await mkdir(targetDir, { recursive: true });
    const resolvedDir = await realpath(targetDir);
    const writeResult = await writeExclusiveNoFollow(resolvedDir, safeName, buf);
    if (!writeResult.ok) {
        return writeResult;
    }
    const { filePath: targetPath, fileName: finalName } = writeResult;

    if (mode !== 'save') {
        const launcher = options?.launcher ?? ((fp, rev) => launchOsFile(fp, rev));
        await launcher(targetPath, reveal);
    }

    return {
        ok: true,
        path: targetPath,
        dir: resolvedDir,
        name: finalName,
        bytes: buf.length,
        revealed: reveal,
        mode,
    };
}

function buildDisambiguatedFileName(baseName: string, index: number): string {
    const ext = path.extname(baseName);
    const stem = ext ? baseName.slice(0, -ext.length) : baseName;
    const suffix = ` (${index})`;
    const maxStemLen = Math.max(1, 160 - ext.length - suffix.length);
    return `${stem.slice(0, maxStemLen)}${suffix}${ext}`;
}

async function writeExclusiveNoFollow(
    resolvedDir: string,
    safeName: string,
    buf: Buffer,
): Promise<{ ok: true; filePath: string; fileName: string } | { ok: false; error: string }> {
    const openFlags =
        fsConstants.O_WRONLY |
        fsConstants.O_CREAT |
        fsConstants.O_EXCL |
        (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0);

    for (let attempt = 0; attempt <= 99; attempt += 1) {
        const candidateName = attempt === 0 ? safeName : buildDisambiguatedFileName(safeName, attempt);
        const candidatePath = path.join(resolvedDir, candidateName);
        if (path.dirname(candidatePath) !== resolvedDir) {
            return { ok: false, error: 'invalid_target_path' };
        }
        try {
            const handle = await open(candidatePath, openFlags, 0o600);
            try {
                await handle.writeFile(buf);
            } finally {
                await handle.close();
            }
            return { ok: true, filePath: candidatePath, fileName: candidateName };
        } catch (err) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code === 'ELOOP') {
                return { ok: false, error: '目标位置存在符号链接，已拒绝覆盖写入。' };
            }
            if (code === 'EEXIST') {
                const existing = await lstat(candidatePath).catch(() => null);
                if (attempt === 0) {
                    if (existing?.isSymbolicLink()) {
                        return { ok: false, error: '目标位置存在符号链接，已拒绝覆盖写入。' };
                    }
                    if (existing?.isDirectory()) {
                        return { ok: false, error: '目标位置存在同名文件夹，无法写入文件。' };
                    }
                }
                continue;
            }
            throw err;
        }
    }
    return { ok: false, error: '目标目录下同名文件过多，请更换保存路径后重试。' };
}
