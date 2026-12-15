import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { writeSharedLanDevices, type SharedLanDeviceEntry } from '@/daemon/sharedUserEnv';
import {
    clearPersonalPcFileFallbackCache,
    isAbsoluteAnyOsPath,
    isWindowsDrivePath,
    selectCandidateLanDevices,
    stagePersonalPcFileForPublish,
    tryReadPersonalPcFile,
} from './personalPcFileFallback';
import { registerResourceHandlers } from './resourceFiles';
import { registerCommonHandlers } from './registerCommonHandlers';
import * as lanCompanionModule from '@/daemon/lanCompanion';

describe('personalPcFileFallback', () => {
    const tempDirs: string[] = [];
    const origUserSshDir = process.env.LMC_USER_SSH_DIR;

    afterEach(() => {
        clearPersonalPcFileFallbackCache();
        if (origUserSshDir === undefined) delete process.env.LMC_USER_SSH_DIR;
        else process.env.LMC_USER_SSH_DIR = origUserSshDir;
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('detects Windows and POSIX absolute paths while rejecting URLs and relative paths', () => {
        expect(isWindowsDrivePath('C:/workspace/demo/App.php')).toBe(true);
        expect(isWindowsDrivePath('D:\\code\\index.ts')).toBe(true);
        expect(isWindowsDrivePath('/Users/demo/a.ts')).toBe(false);
        expect(isAbsoluteAnyOsPath('C:/workspace/demo/App.php')).toBe(true);
        expect(isAbsoluteAnyOsPath('/Users/demo/a.ts')).toBe(true);
        expect(isAbsoluteAnyOsPath('relative/path.ts')).toBe(false);
        expect(isAbsoluteAnyOsPath('https://example.com/file.ts')).toBe(false);
        expect(isAbsoluteAnyOsPath('file:///etc/passwd')).toBe(false);
        expect(isAbsoluteAnyOsPath('/bad\0path')).toBe(false);
    });

    it('strictly filters candidate Companion devices by OS affinity and health', () => {
        const mkDev = (alias: string, osKind: SharedLanDeviceEntry['os'], status: 'online' | 'offline', hasComp = true): SharedLanDeviceEntry => ({
            alias,
            host: '127.0.0.1',
            port: 22,
            username: 'dev',
            os: osKind,
            verifiedAt: new Date().toISOString(),
            lastTestStatus: 'ok',
            ...(hasComp ? {
                companion: {
                    installed: true,
                    version: '1.5.0',
                    port: 39100,
                    transport: 'ssh_tunnel',
                    authToken: 'a'.repeat(64),
                    installedAt: new Date().toISOString(),
                    lastHealthStatus: status,
                },
            } : {}),
        });
        const devices = [
            mkDev('mac-pc', 'macos', 'online'),
            mkDev('win-off', 'windows', 'offline'),
            mkDev('win-on', 'windows', 'online'),
            mkDev('win-ssh-only', 'windows', 'online', false),
            mkDev('linux-pc', 'linux', 'online'),
        ];

        expect(selectCandidateLanDevices(devices, 'C:/workspace/a.php').map((d) => d.alias)).toEqual(['win-on', 'win-off']);
        expect(selectCandidateLanDevices(devices, '/Users/dev/a.ts').map((d) => d.alias)).toEqual(['mac-pc', 'linux-pc']);
        expect(selectCandidateLanDevices(devices, '/home/dev/a.ts').map((d) => d.alias)).toEqual(['linux-pc', 'mac-pc']);
    });

    it('reads files via matching Companion device, caches chunked reads, and surfaces policy blocks', async () => {
        const root = mkdtempSync(join(os.tmpdir(), 'yulor-pc-fallback-'));
        tempDirs.push(root);
        const sshDir = join(root, 'ssh');
        mkdirSync(sshDir, { recursive: true });
        writeSharedLanDevices(join(sshDir, 'lan-devices.json'), [
            {
                alias: 'win-dev',
                host: '127.0.0.1',
                port: 22,
                username: 'dev',
                os: 'windows',
                verifiedAt: new Date().toISOString(),
                lastTestStatus: 'ok',
                companion: {
                    installed: true,
                    version: '1.5.0',
                    port: 39100,
                    transport: 'ssh_tunnel',
                    authToken: 'b'.repeat(64),
                    installedAt: new Date().toISOString(),
                    lastHealthStatus: 'online',
                },
            },
        ]);

        const payloadText = '<?php echo "hello personal pc";';
        const invokeMock = vi.fn(async () => ({
            ok: true,
            data: {
                ok: true,
                path: 'C:\\workspace\\demo\\Service.php',
                content: Buffer.from(payloadText, 'utf8').toString('base64'),
            },
        }));

        const first = await tryReadPersonalPcFile('C:/workspace/demo/Service.php', {
            userSshDir: sshDir,
            useCache: true,
            invokeAction: invokeMock as any,
        });
        expect(first?.ok).toBe(true);
        if (first?.ok) {
            expect(first.name).toBe('Service.php');
            expect(first.alias).toBe('win-dev');
            expect(Buffer.from(first.contentBase64, 'base64').toString('utf8')).toBe(payloadText);
        }

        const second = await tryReadPersonalPcFile('C:/workspace/demo/Service.php', {
            userSshDir: sshDir,
            useCache: true,
            invokeAction: invokeMock as any,
        });
        expect(second?.ok).toBe(true);
        expect(invokeMock).toHaveBeenCalledTimes(1);

        // Policy block propagates clear error
        clearPersonalPcFileFallbackCache();
        const blockedInvoke = vi.fn(async () => ({
            ok: false,
            error: 'Path is outside configured companion allowedRoots: C:/secret/file.txt',
        }));
        const blockedRes = await tryReadPersonalPcFile('C:/secret/file.txt', {
            userSshDir: sshDir,
            invokeAction: blockedInvoke as any,
        });
        expect(blockedRes?.ok).toBe(false);
        if (blockedRes && !blockedRes.ok) {
            expect(blockedRes.blockedError).toContain('allowedRoots');
        }
    });

    it('falls back cleanly inside resource-file download handler when local path is missing', async () => {
        const root = mkdtempSync(join(os.tmpdir(), 'yulor-res-fallback-'));
        tempDirs.push(root);
        const ws = join(root, 'ws');
        mkdirSync(ws, { recursive: true });
        delete process.env.LMC_USER_SSH_DIR;

        let handler!: (data: any) => Promise<any>;
        registerResourceHandlers({ registerHandler: (_name: string, fn: any) => { handler = fn; } } as any, ws);

        // Without LMC_USER_SSH_DIR configured, cross-OS path still returns original failure cleanly
        const res = await handler({ path: 'C:/workspace/missing.php', action: 'download', __lmcSharedScope: true });
        expect(res.success).toBe(false);
    });

    it('denies shared collaborators from falling back to the session owner personal PC while allowing the owner', async () => {
        const root = mkdtempSync(join(os.tmpdir(), 'yulor-collab-deny-'));
        tempDirs.push(root);
        const ws = join(root, 'ws');
        const sshDir = join(root, 'ssh');
        mkdirSync(ws, { recursive: true });
        mkdirSync(sshDir, { recursive: true });
        writeSharedLanDevices(join(sshDir, 'lan-devices.json'), [
            {
                alias: 'owner-pc',
                host: '127.0.0.1',
                port: 22,
                username: 'owner',
                os: 'windows',
                verifiedAt: new Date().toISOString(),
                lastTestStatus: 'ok',
                companion: {
                    installed: true,
                    version: '1.5.0',
                    port: 39100,
                    transport: 'ssh_tunnel',
                    authToken: 'c'.repeat(64),
                    installedAt: new Date().toISOString(),
                    lastHealthStatus: 'online',
                },
            },
        ]);
        process.env.LMC_USER_SSH_DIR = sshDir;

        const spy = vi.spyOn(lanCompanionModule, 'invokeLanCompanionAction').mockResolvedValue({
            ok: true,
            data: {
                ok: true,
                path: 'C:\\workspace\\secret.php',
                content: Buffer.from('OWNER_PC_SECRET', 'utf8').toString('base64'),
            },
        });

        try {
            const handlers = new Map<string, (data: any) => Promise<any>>();
            registerCommonHandlers({ registerHandler: (name: string, fn: any) => { handlers.set(name, fn); } } as any, ws);

            const readFileHandler = handlers.get('readFile')!;
            const resourceHandler = handlers.get('resource-file')!;

            // Collaborator (__lmcSharedScope: true WITHOUT __lmcCallerIsOwner: true) must NEVER read owner's PC
            const collabRead = await readFileHandler({ path: 'C:/workspace/secret.php', __lmcSharedScope: true });
            expect(collabRead.success).toBe(false);
            const collabDownload = await resourceHandler({ path: 'C:/workspace/secret.php', action: 'download', __lmcSharedScope: true });
            expect(collabDownload.success).toBe(false);
            expect(spy).not.toHaveBeenCalled();

            // Session owner (__lmcSharedScope: true WITH __lmcCallerIsOwner: true) is permitted to fall back
            const ownerRead = await readFileHandler({ path: 'C:/workspace/secret.php', __lmcSharedScope: true, __lmcCallerIsOwner: true });
            expect(ownerRead.success).toBe(true);
            expect(Buffer.from(ownerRead.content, 'base64').toString('utf8')).toBe('OWNER_PC_SECRET');

            const ownerDownload = await resourceHandler({ path: 'C:/workspace/secret.php', action: 'download', __lmcSharedScope: true, __lmcCallerIsOwner: true });
            expect(ownerDownload.success).toBe(true);
            expect(ownerDownload.name).toBe('secret.php');
            expect(Buffer.from(ownerDownload.content, 'base64').toString('utf8')).toBe('OWNER_PC_SECRET');
        } finally {
            spy.mockRestore();
        }
    });

    it('stages a personal PC file for publish_file with clean Unicode displayName and removes temp copy on cleanup', async () => {
        const root = mkdtempSync(join(os.tmpdir(), 'yulor-stage-publish-'));
        tempDirs.push(root);
        const ws = join(root, 'ws');
        const sshDir = join(root, 'ssh');
        mkdirSync(ws, { recursive: true });
        mkdirSync(sshDir, { recursive: true });
        writeSharedLanDevices(join(sshDir, 'lan-devices.json'), [
            {
                alias: 'office-win',
                host: '10.0.0.5',
                port: 22,
                username: 'alice',
                os: 'windows',
                verifiedAt: new Date().toISOString(),
                lastTestStatus: 'ok',
                companion: {
                    installed: true,
                    version: '1.6.0',
                    port: 39100,
                    transport: 'ssh_tunnel',
                    authToken: 'd'.repeat(64),
                    installedAt: new Date().toISOString(),
                    lastHealthStatus: 'online',
                },
            },
        ]);

        const mockInvoke = vi.fn(async (opts: any) => {
            expect(opts.action).toBe('sync_to_workspace');
            expect(opts.alias).toBe('office-win');
            const absPath = join(ws, opts.params.workspacePath);
            mkdirSync(join(ws, '.yulor-publish-stage'), { recursive: true });
            writeFileSync(absPath, 'REPORT_BYTES', 'utf8');
            return {
                ok: true,
                data: {
                    ok: true,
                    remotePath: opts.params.remotePath,
                    workspacePath: absPath,
                    bytes: 12,
                },
            };
        });

        const staged = await stagePersonalPcFileForPublish({
            remotePath: 'C:\\Users\\alice\\Desktop\\季度分析报告.xlsx',
            workspaceRoot: ws,
            deviceAlias: 'office-win',
            userSshDir: sshDir,
            invokeAction: mockInvoke as any,
        });
        expect(staged.alias).toBe('office-win');
        expect(staged.displayName).toBe('季度分析报告.xlsx');
        expect(staged.stagedRelPath).toMatch(/^\.yulor-publish-stage\/[a-f0-9]{8}-.*\.xlsx$/);
        expect(existsSync(staged.stagedAbsPath)).toBe(true);

        await staged.cleanup();
        expect(existsSync(staged.stagedAbsPath)).toBe(false);

        await expect(stagePersonalPcFileForPublish({
            remotePath: 'C:\\Users\\alice\\Desktop\\missing.xlsx',
            workspaceRoot: ws,
            deviceAlias: 'non-existent',
            userSshDir: sshDir,
            invokeAction: mockInvoke as any,
        })).rejects.toThrow('non-existent');
    });
});
