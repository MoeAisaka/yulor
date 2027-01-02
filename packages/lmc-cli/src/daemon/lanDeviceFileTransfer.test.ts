import { execSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import dns from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { ensureSharedAccountSsh, writeSharedLanDevices } from './sharedUserEnv';

import {
    browseBoundLanDeviceDirectories,
    buildPosixBrowseCommand,
    buildPosixSaveCommand,
    buildWindowsBrowseScript,
    buildWindowsSaveScript,
    encodePowerShellCommand,
    runSshCommand,
} from './lanDeviceFileTransfer';

vi.mock('node:child_process', async importOriginal => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    return { ...actual, spawn: vi.fn(actual.spawn) };
});

describe('lanDeviceFileTransfer remote scripts', () => {
    it('browses POSIX subdirectories cleanly and skips hidden dot folders', async () => {
        const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'yulor-ssh-browse-'));
        const realTmp = await realpath(tmpDir);
        try {
            await mkdir(path.join(tmpDir, 'Exports'), { recursive: true });
            await mkdir(path.join(tmpDir, 'Reports'), { recursive: true });
            await mkdir(path.join(tmpDir, '.secret'), { recursive: true });
            await writeFile(path.join(tmpDir, 'note.txt'), 'hi');

            const cmd = buildPosixBrowseCommand({ targetPath: tmpDir, defaultDownloadDir: path.join(tmpDir, 'Exports') });
            const out = execSync(cmd, { encoding: 'utf8' });
            const line = out.split(/\r?\n/).find((l) => l.startsWith('YULOR_JSON:'))!;
            const parsed = JSON.parse(line.slice('YULOR_JSON:'.length));
            expect(parsed.ok).toBe(true);
            expect(parsed.currentPath).toBe(realTmp);
            expect(parsed.dirs.map((d: { name: string }) => d.name)).toEqual(['Exports', 'Reports']);
            expect(parsed.quickDirs.some((q: { id: string }) => q.id === 'default-download')).toBe(true);
        } finally {
            await rm(tmpDir, { recursive: true, force: true });
        }
    });

    it('writes atomically via POSIX base64 stdin, disambiguates duplicates, and rejects symlink overwrite', async () => {
        const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'yulor-ssh-save-'));
        const realTmp = await realpath(tmpDir);
        try {
            const targetSub = path.join(tmpDir, 'Custom Folder');
            const cmd1 = buildPosixSaveCommand({ safeName: 'Q4 报表.xlsx', targetDir: targetSub });
            const out1 = execSync(cmd1, { input: Buffer.from('first-bytes').toString('base64'), encoding: 'utf8' });
            const r1 = JSON.parse(out1.split(/\r?\n/).find((l) => l.startsWith('YULOR_JSON:'))!.slice('YULOR_JSON:'.length));
            expect(r1.ok).toBe(true);
            expect(r1.name).toBe('Q4 报表.xlsx');
            expect(await readFile(r1.path, 'utf8')).toBe('first-bytes');

            // Second write with identical filename disambiguates without clobbering original
            const out2 = execSync(cmd1, { input: Buffer.from('second-bytes').toString('base64'), encoding: 'utf8' });
            const r2 = JSON.parse(out2.split(/\r?\n/).find((l) => l.startsWith('YULOR_JSON:'))!.slice('YULOR_JSON:'.length));
            expect(r2.ok).toBe(true);
            expect(r2.name).toBe('Q4 报表 (1).xlsx');
            expect(await readFile(r1.path, 'utf8')).toBe('first-bytes');
            expect(await readFile(r2.path, 'utf8')).toBe('second-bytes');

            // Symlink at exact destination is rejected
            const victim = path.join(realTmp, 'victim.txt');
            await writeFile(victim, 'protected');
            await symlink(victim, path.join(r1.dir, 'link.txt'));
            const cmdSym = buildPosixSaveCommand({ safeName: 'link.txt', targetDir: targetSub });
            const outSym = execSync(cmdSym, { input: Buffer.from('evil').toString('base64'), encoding: 'utf8' });
            const rSym = JSON.parse(outSym.split(/\r?\n/).find((l) => l.startsWith('YULOR_JSON:'))!.slice('YULOR_JSON:'.length));
            expect(rSym.ok).toBe(false);
            expect(await readFile(victim, 'utf8')).toBe('protected');
        } finally {
            await rm(tmpDir, { recursive: true, force: true });
        }
    });

    it('builds safe UTF-8/base64 Windows PowerShell scripts under cmd.exe 8191-char limit', () => {
        const browsePs = buildWindowsBrowseScript({ targetPath: 'D:\\Work\\Exports', defaultDownloadDir: 'C:\\Users\\alex\\Downloads\\Yulor' });
        expect(browsePs).toContain('GetDrives()');
        expect(browsePs).toContain('YULOR_JSON:');
        expect(encodePowerShellCommand(browsePs).length).toBeLessThan(6000);

        const savePs = buildWindowsSaveScript({ safeName: 'report.xlsx', targetDir: 'D:\\Work\\Exports' });
        expect(savePs).toContain('FileMode]::CreateNew');
        expect(savePs).toContain('ReparsePoint');
        expect(savePs).toContain('YULOR_JSON:');
        expect(encodePowerShellCommand(savePs).length).toBeLessThan(6000);
    });

    it('pins the file transfer fallback and refuses subsequent lookups returning blocked addresses', async () => {
        const lmcHomeDir = await mkdtemp(path.join(os.tmpdir(), 'ssh-pin-'));
        const opts = { accountId: 'acct-transfer', lmcHomeDir, alias: 'test-pc' };
        const lookup = vi.spyOn(dns as { lookup(host: string, options: { all: true }): Promise<LookupAddress[]> }, 'lookup')
            .mockResolvedValueOnce([{ address: '192.0.2.24', family: 4 }])
            .mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
        try {
            const info = ensureSharedAccountSsh(opts);
            writeSharedLanDevices(info.devicesPath, [{
                alias: opts.alias, host: 'pc.example.test', port: 22, username: 'test', os: 'linux',
            }]);
            const child = vi.mocked(spawn).mockClear().mockImplementation(() => { throw new Error('fixture spawn'); });
            await expect(browseBoundLanDeviceDirectories(opts)).rejects.toThrow('fixture spawn');
            expect(child.mock.calls[0][1]).toEqual(expect.arrayContaining(['HostName=192.0.2.24', 'HostKeyAlias=pc.example.test']));
            expect((await browseBoundLanDeviceDirectories(opts)).ok).toBe(false);
            expect(child).toHaveBeenCalledOnce();
        } finally {
            vi.mocked(spawn).mockReset();
            lookup.mockRestore();
            await rm(lmcHomeDir, { recursive: true, force: true });
        }
    });

    it('absorbs stdin EPIPE without crashing when ssh exits before an 8 MiB payload drains', async () => {
        const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'yulor-ssh-epipe-'));
        const cfgPath = path.join(tmpDir, 'ssh_config');
        try {
            await writeFile(cfgPath, [
                'Host epipe-dead-host',
                '  HostName 127.0.0.1',
                '  Port 1',
                '  User nobody',
                '  BatchMode yes',
                '  ConnectTimeout 2',
                '',
            ].join('\n'), { mode: 0o600 });
            const bigPayload = 'A'.repeat(8 * 1024 * 1024);
            const res = await runSshCommand({
                configPath: cfgPath,
                alias: 'epipe-dead-host',
                target: { host: '127.0.0.1', port: 1, resolvedIp: '127.0.0.1' },
                remoteCommand: 'true',
                stdinText: bigPayload,
                timeoutMs: 10_000,
            });
            expect(res.code).not.toBe(0);
            expect(res.timedOut).toBe(false);
        } finally {
            await rm(tmpDir, { recursive: true, force: true });
        }
    });
});
