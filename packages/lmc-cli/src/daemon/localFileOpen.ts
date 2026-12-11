import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MAX_LOCAL_OPEN_BYTES = 48 * 1024 * 1024;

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
        .replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_')
        .replace(/^\.+/, '')
        .trim()
        .slice(0, 160);
    return cleaned || 'yulor-file';
}

export function isBlockedLocalOpenExtension(fileName: string): boolean {
    const ext = path.extname(fileName).toLowerCase();
    return Boolean(ext && BLOCKED_LOCAL_OPEN_EXTENSIONS.has(ext));
}

export async function launchOsFile(
    filePath: string,
    reveal: boolean,
    platform: NodeJS.Platform = process.platform,
): Promise<void> {
    if (platform === 'darwin') {
        await execFileAsync('open', reveal ? ['-R', filePath] : [filePath], { timeout: 10_000 });
        return;
    }
    if (platform === 'win32') {
        if (reveal) {
            // explorer.exe returns exit code 1 even when it opens cleanly; ignore non-zero on reveal.
            await execFileAsync('explorer.exe', [`/select,${filePath}`], { timeout: 10_000, windowsHide: true }).catch(() => {});
        } else {
            await execFileAsync('cmd.exe', ['/c', 'start', '', filePath], { timeout: 10_000, windowsHide: true });
        }
        return;
    }
    const target = reveal ? path.dirname(filePath) : filePath;
    await execFileAsync('xdg-open', [target], { timeout: 10_000 });
}

export async function saveAndOpenLocalFile(
    params: {
        name?: unknown;
        contentBase64?: unknown;
        reveal?: unknown;
    },
    options?: {
        downloadsDir?: string;
        launcher?: (filePath: string, reveal: boolean) => Promise<void>;
    },
): Promise<{ ok: true; path: string; name: string; bytes: number; revealed: boolean } | { ok: false; blocked?: boolean; error: string }> {
    const safeName = sanitizeLocalFileName(params.name);
    const reveal = params.reveal === true;

    if (!reveal && isBlockedLocalOpenExtension(safeName)) {
        return {
            ok: false,
            blocked: true,
            error: `出于安全限制，不支持直接用默认软件启动可执行文件（${path.extname(safeName)}），可改用「在文件夹中显示」或下载。`,
        };
    }

    if (typeof params.contentBase64 !== 'string' || !params.contentBase64.trim()) {
        return { ok: false, error: 'missing_content' };
    }

    const estimatedBytes = Math.floor((params.contentBase64.length * 3) / 4);
    if (estimatedBytes > MAX_LOCAL_OPEN_BYTES + 1024) {
        return { ok: false, error: '文件超过 48 MB 快捷打开上限，请改用普通下载。' };
    }

    const buf = Buffer.from(params.contentBase64, 'base64');
    if (buf.length > MAX_LOCAL_OPEN_BYTES) {
        return { ok: false, error: '文件超过 48 MB 快捷打开上限，请改用普通下载。' };
    }

    const targetDir = options?.downloadsDir ?? path.join(os.homedir(), 'Downloads', 'Yulor');
    await mkdir(targetDir, { recursive: true });
    const targetPath = path.join(targetDir, safeName);
    await writeFile(targetPath, buf);

    const launcher = options?.launcher ?? ((fp, rev) => launchOsFile(fp, rev));
    await launcher(targetPath, reveal);

    return {
        ok: true,
        path: targetPath,
        name: safeName,
        bytes: buf.length,
        revealed: reveal,
    };
}
