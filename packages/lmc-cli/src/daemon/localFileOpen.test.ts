import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
    browseMachineDirectories,
    isBlockedLocalOpenExtension,
    launchOsFile,
    normalizeDownloadDirInput,
    resolveMachineDefaultDownloadDir,
    sanitizeLocalFileName,
    saveAndOpenLocalFile,
    updateMachineDefaultDownloadDir,
} from './localFileOpen';

describe('localFileOpen', () => {
    it('sanitizes traversal, separators, and shell/cmd metacharacters from filenames', () => {
        expect(sanitizeLocalFileName('../../evil/report<1>.html')).toBe('report_1_.html');
        expect(sanitizeLocalFileName('C:\\Users\\a\\demo.xlsx')).toBe('demo.xlsx');
        expect(sanitizeLocalFileName('...hidden')).toBe('hidden');
        expect(sanitizeLocalFileName('')).toBe('yulor-file');
        expect(sanitizeLocalFileName('a&calc^%PATH%!x(1);|$(id)`uname`.pdf')).toBe('a_calc__PATH__x(1)___(id)_uname_.pdf');
        expect(sanitizeLocalFileName('Q4 Report (Final).pdf')).toBe('Q4 Report (Final).pdf');
    });

    it('launches Windows files via PowerShell Start-Process -LiteralPath $env:YULOR_OPEN_TARGET (never cmd.exe /c start)', async () => {
        const execSpy = vi.fn().mockResolvedValue({ stdout: '', stderr: '' });
        const target = 'C:\\Users\\alice\\Downloads\\Yulor\\report & calc.pdf';
        await launchOsFile(target, false, 'win32', execSpy as any);
        expect(execSpy).toHaveBeenCalledTimes(1);
        const [bin, args, opts] = execSpy.mock.calls[0];
        expect(bin).toBe('powershell.exe');
        expect(args).toEqual(['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -LiteralPath $env:YULOR_OPEN_TARGET']);
        expect(opts.env.YULOR_OPEN_TARGET).toBe(target);
        expect(opts.windowsHide).toBe(true);
    });

    it('validates and expands POSIX and Windows download paths while rejecting relative, NUL, and UNC paths', () => {
        expect(normalizeDownloadDirInput('~/Downloads/Team', '/Users/alice', 'darwin')).toEqual({
            ok: true,
            path: '/Users/alice/Downloads/Team',
        });
        expect(normalizeDownloadDirInput('~\\Downloads\\Team', 'C:\\Users\\alice', 'win32')).toEqual({
            ok: true,
            path: 'C:\\Users\\alice\\Downloads\\Team',
        });
        expect(normalizeDownloadDirInput('D:\\Work\\Exports', 'C:\\Users\\alice', 'win32')).toEqual({
            ok: true,
            path: 'D:\\Work\\Exports',
        });
        expect(normalizeDownloadDirInput('relative/path', '/Users/alice', 'darwin').ok).toBe(false);
        expect(normalizeDownloadDirInput('/tmp/bad\0path', '/Users/alice', 'darwin').ok).toBe(false);
        expect(normalizeDownloadDirInput('\\\\fileserver\\share', 'C:\\Users\\alice', 'win32').ok).toBe(false);
        expect(normalizeDownloadDirInput('\\no-drive', 'C:\\Users\\alice', 'win32').ok).toBe(false);
        expect(resolveMachineDefaultDownloadDir(undefined, '/Users/alice', 'darwin')).toBe('/Users/alice/Downloads/Yulor');
    });

    it('blocks executable extensions for direct launch while allowing reveal and save-only modes', async () => {
        expect(isBlockedLocalOpenExtension('setup.exe')).toBe(true);
        expect(isBlockedLocalOpenExtension('run.ps1')).toBe(true);
        expect(isBlockedLocalOpenExtension('preview.html')).toBe(false);
        expect(isBlockedLocalOpenExtension('report.xlsx')).toBe(false);

        const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'yulor-open-test-'));
        const realTmpDir = await realpath(tmpDir);
        try {
            const launcher = vi.fn().mockResolvedValue(undefined);
            const blocked = await saveAndOpenLocalFile(
                { name: 'payload.exe', contentBase64: Buffer.from('MZ').toString('base64'), reveal: false },
                { downloadsDir: tmpDir, launcher },
            );
            expect(blocked.ok).toBe(false);
            if (!blocked.ok) expect(blocked.blocked).toBe(true);
            expect(launcher).not.toHaveBeenCalled();

            const savedOnly = await saveAndOpenLocalFile(
                { name: 'payload.exe', contentBase64: Buffer.from('MZ').toString('base64'), mode: 'save' },
                { downloadsDir: tmpDir, launcher },
            );
            expect(savedOnly.ok).toBe(true);
            if (savedOnly.ok) {
                expect(savedOnly.mode).toBe('save');
                expect(savedOnly.path).toBe(path.join(realTmpDir, 'payload.exe'));
            }
            expect(launcher).not.toHaveBeenCalled();

            const revealed = await saveAndOpenLocalFile(
                { name: 'payload.exe', contentBase64: Buffer.from('MZ2').toString('base64'), reveal: true },
                { downloadsDir: tmpDir, launcher },
            );
            expect(revealed.ok).toBe(true);
            if (revealed.ok) {
                expect(revealed.name).toBe('payload (1).exe');
                expect(revealed.path).toBe(path.join(realTmpDir, 'payload (1).exe'));
                expect(await readFile(path.join(realTmpDir, 'payload.exe'), 'utf8')).toBe('MZ');
                expect(await readFile(revealed.path, 'utf8')).toBe('MZ2');
            }
            expect(launcher).toHaveBeenCalledTimes(1);
            expect(launcher).toHaveBeenCalledWith(path.join(realTmpDir, 'payload (1).exe'), true);
        } finally {
            await rm(tmpDir, { recursive: true, force: true });
        }
    });

    it('writes to custom targetDir, rejects symlink overwrite, and launches OS opener when mode is open', async () => {
        const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'yulor-open-test-'));
        const customSubdir = path.join(tmpDir, 'custom', 'exports');
        try {
            const launcher = vi.fn().mockResolvedValue(undefined);
            const html = '<h1>Reference Library</h1>';
            const res = await saveAndOpenLocalFile(
                { name: 'ref.html', contentBase64: Buffer.from(html, 'utf8').toString('base64'), targetDir: customSubdir, mode: 'open' },
                { downloadsDir: tmpDir, launcher },
            );
            expect(res.ok).toBe(true);
            const realCustom = await realpath(customSubdir);
            if (res.ok) {
                expect(res.path).toBe(path.join(realCustom, 'ref.html'));
                expect(res.dir).toBe(realCustom);
                expect(await readFile(res.path, 'utf8')).toBe(html);
            }
            expect(launcher).toHaveBeenCalledWith(path.join(realCustom, 'ref.html'), false);

            // Reject overwriting an existing symlink at the target filename.
            const victim = path.join(tmpDir, 'victim.txt');
            await writeFile(victim, 'keep-me');
            await symlink(victim, path.join(realCustom, 'link.txt'));
            const symRes = await saveAndOpenLocalFile(
                { name: 'link.txt', contentBase64: Buffer.from('overwrite').toString('base64'), targetDir: customSubdir, mode: 'save' },
                { downloadsDir: tmpDir, launcher },
            );
            expect(symRes.ok).toBe(false);
            expect(await readFile(victim, 'utf8')).toBe('keep-me');
        } finally {
            await rm(tmpDir, { recursive: true, force: true });
        }
    });

    it('creates default download directories and browses subdirectories safely skipping hidden dot-folders', async () => {
        const tmpHome = await mkdtemp(path.join(os.tmpdir(), 'yulor-browse-test-'));
        try {
            const downloads = path.join(tmpHome, 'Downloads');
            await mkdir(path.join(downloads, 'Reports'), { recursive: true });
            await mkdir(path.join(downloads, 'Assets'), { recursive: true });
            await mkdir(path.join(downloads, '.hidden'), { recursive: true });
            await writeFile(path.join(downloads, 'readme.txt'), 'hi');

            const updated = await updateMachineDefaultDownloadDir({
                targetPath: path.join(downloads, 'YulorCustom'),
                hostHomeDir: tmpHome,
            });
            expect(updated).toEqual({ ok: true, path: path.join(downloads, 'YulorCustom') });

            const browsed = await browseMachineDirectories(
                { path: downloads },
                { hostHomeDir: tmpHome, defaultDownloadDir: path.join(downloads, 'YulorCustom') },
            );
            expect(browsed.ok).toBe(true);
            if (browsed.ok) {
                expect(browsed.currentPath).toBe(downloads);
                expect(browsed.parentPath).toBe(tmpHome);
                expect(browsed.dirs.map((d) => d.name)).toEqual(['Assets', 'Reports', 'YulorCustom']);
                expect(browsed.quickDirs.some((q) => q.id === 'default-download')).toBe(true);
            }
        } finally {
            await rm(tmpHome, { recursive: true, force: true });
        }
    });
});
