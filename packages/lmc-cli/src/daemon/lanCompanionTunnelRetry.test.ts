import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import dns from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer as createNetServer, type Server as NetServer } from 'node:net';
import os from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const childProcessMock = vi.hoisted(() => ({
    execFile: vi.fn(),
    spawn: vi.fn(),
    killProcessTreeSync: vi.fn(),
    killProcessTreeAsync: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/utils/killProcessTree', () => ({
    killProcessTreeSync: childProcessMock.killProcessTreeSync,
    killProcessTreeAsync: childProcessMock.killProcessTreeAsync,
}));

vi.mock('node:child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    const wrappedExecFile = Object.assign(
        (...args: unknown[]) => childProcessMock.execFile(...args),
        {
            [promisify.custom]: (bin: string, args: string[], opts: unknown) =>
                new Promise((resolve, reject) => {
                    childProcessMock.execFile(bin, args, opts, (err: unknown, stdout: string, stderr: string) => {
                        if (err) reject(err);
                        else resolve({ stdout, stderr });
                    });
                }),
        },
    );
    return {
        ...actual,
        execFile: wrappedExecFile,
        spawn: childProcessMock.spawn,
    };
});

import {
    closeCompanionSshTunnel,
    checkLanCompanionStatus,
    invokeLanCompanionAction,
    uninstallLanCompanionViaSsh,
    installLanCompanionViaSsh,
} from './lanCompanion';
import {
    ensureSharedAccountSsh,
    testAndSaveSharedLanDevice,
    writeSharedLanDevices,
} from './sharedUserEnv';

class MockChildProcess extends EventEmitter {
    stderr = new EventEmitter();
    stdout = new EventEmitter();
    exitCode: number | null = null;
    killed = false;
    pid = 424242;
    unref() {
        return this;
    }
    kill() {
        this.killed = true;
        if (this.exitCode === null) {
            this.exitCode = 0;
            this.emit('exit', 0);
            this.emit('close', 0);
        }
        return true;
    }
}

function extractForwardedLocalPort(args: string[]): number {
    const idx = args.indexOf('-L');
    if (idx === -1 || !args[idx + 1]) return 0;
    const match = /^127\.0\.0\.1:(\d+):/.exec(args[idx + 1]);
    return match ? Number(match[1]) : 0;
}

describe('LAN SSH & Companion transient handshake retry and stale tunnel recovery', () => {
    const tempDirs: string[] = [];
    const httpServers: http.Server[] = [];
    const tcpServers: NetServer[] = [];
    const openTunnelKeys: Array<{ sshDir: string; alias: string }> = [];

    beforeEach(() => {
        childProcessMock.execFile.mockReset();
        childProcessMock.spawn.mockReset();
        childProcessMock.killProcessTreeSync.mockReset();
        childProcessMock.killProcessTreeAsync.mockReset().mockResolvedValue(undefined);
    });

    afterEach(async () => {
        while (openTunnelKeys.length > 0) {
            const k = openTunnelKeys.pop()!;
            closeCompanionSshTunnel(k.sshDir, k.alias);
        }
        vi.restoreAllMocks();
        while (httpServers.length > 0) {
            const s = httpServers.pop()!;
            await new Promise<void>((resolve) => s.close(() => resolve()));
        }
        while (tcpServers.length > 0) {
            const s = tcpServers.pop()!;
            await new Promise<void>((resolve) => s.close(() => resolve()));
        }
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    function setupAccount(accountId: string) {
        const root = mkdtempSync(join(os.tmpdir(), 'yulor-ssh-retry-'));
        tempDirs.push(root);
        const lmcHomeDir = join(root, 'lmc-home');
        const hostHomeDir = join(root, 'host-home');
        mkdirSync(lmcHomeDir, { recursive: true });
        mkdirSync(hostHomeDir, { recursive: true });
        const info = ensureSharedAccountSsh({
            accountId,
            accountUsername: 'tester',
            lmcHomeDir,
            hostHomeDir,
        });
        if (!existsSync(info.privateKeyPath)) {
            writeFileSync(info.privateKeyPath, '-----BEGIN OPENSSH PRIVATE KEY-----\ntest\n-----END OPENSSH PRIVATE KEY-----\n', { mode: 0o600 });
            writeFileSync(info.publicKeyPath, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKeyForUnitTestsOnly000000000000000000 tester@yulor\n', { mode: 0o644 });
        }
        return { root, lmcHomeDir, hostHomeDir, info };
    }

    it('retries testAndSaveSharedLanDevice once on transient Connection closed and succeeds on second attempt', async () => {
        const { lmcHomeDir, hostHomeDir } = setupAccount('acct-retry-ok');
        let calls = 0;
        childProcessMock.execFile.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: Function) => {
            calls += 1;
            if (calls === 1) {
                const err = Object.assign(
                    new Error('Command failed: ssh -F /dev/null -o ConnectTimeout=8 Administrator@192.168.0.12 echo YULOR_SSH_OK\nConnection closed by 192.168.0.12 port 22'),
                    { stderr: 'Connection closed by 192.168.0.12 port 22\n', stdout: '', code: 255 },
                );
                cb(err, '', err.stderr);
                return;
            }
            cb(null, 'YULOR_SSH_OK\n', '');
        });

        const res = await testAndSaveSharedLanDevice({
            accountId: 'acct-retry-ok',
            accountUsername: 'tester',
            lmcHomeDir,
            hostHomeDir,
            alias: 'my-pc',
            host: '192.168.0.12',
            port: 22,
            username: 'Administrator',
            os: 'windows',
        });

        expect(calls).toBe(2);
        expect(res.ok).toBe(true);
        expect(res.device?.host).toBe('192.168.0.12');
    });

    it('reports Connection closed accurately (not timeout) when both SSH probe attempts drop', async () => {
        const { lmcHomeDir, hostHomeDir } = setupAccount('acct-retry-fail');
        let calls = 0;
        childProcessMock.execFile.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: Function) => {
            calls += 1;
            const err = Object.assign(
                new Error('Command failed: ssh -F /dev/null -o ConnectTimeout=8 Administrator@192.168.0.12 echo YULOR_SSH_OK\nConnection closed by 192.168.0.12 port 22'),
                { stderr: 'Connection closed by 192.168.0.12 port 22\n', stdout: '', code: 255 },
            );
            cb(err, '', err.stderr);
        });

        const res = await testAndSaveSharedLanDevice({
            accountId: 'acct-retry-fail',
            accountUsername: 'tester',
            lmcHomeDir,
            hostHomeDir,
            alias: 'my-pc',
            host: '192.168.0.12',
            port: 22,
            username: 'Administrator',
            os: 'windows',
        });

        expect(calls).toBe(2);
        expect(res.ok).toBe(false);
        expect(res.error).toContain('Connection closed');
        expect(res.errorCode).toBe('connection_closed');
        expect(res.error).not.toContain('连接超时或网络不可达');
        expect(res.detail).toBe('Connection closed by 192.168.0.12 port 22');
    });

    it('fails fast without retrying on Permission denied (even combined with Connection closed), killed timeout, and never leaks raw argv', async () => {
        const { lmcHomeDir, hostHomeDir } = setupAccount('acct-no-retry');
        let permCalls = 0;
        childProcessMock.execFile.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: Function) => {
            permCalls += 1;
            const err = Object.assign(
                new Error('Command failed: ssh -i /secret/key -o ConnectTimeout=8 Administrator@192.168.0.12\nPermission denied (publickey).\nConnection closed by 192.168.0.12 port 22'),
                { stderr: 'Permission denied (publickey).\nConnection closed by 192.168.0.12 port 22\n', stdout: '', code: 255 },
            );
            cb(err, '', err.stderr);
        });

        const permRes = await testAndSaveSharedLanDevice({
            accountId: 'acct-no-retry',
            accountUsername: 'tester',
            lmcHomeDir,
            hostHomeDir,
            alias: 'my-pc',
            host: '192.168.0.12',
            port: 22,
            username: 'Administrator',
            os: 'windows',
        });
        expect(permCalls).toBe(1);
        expect(permRes.ok).toBe(false);
        expect(permRes.errorCode).toBe('permission_denied');
        expect(permRes.error).toContain('Permission denied');

        let timeoutCalls = 0;
        childProcessMock.execFile.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: Function) => {
            timeoutCalls += 1;
            const err = Object.assign(
                new Error('Command failed: ssh -i /secret/private_key -o ConnectTimeout=8 Administrator@192.168.0.12'),
                { stderr: '', stdout: '', killed: true, signal: 'SIGTERM' },
            );
            cb(err, '', '');
        });

        const timeoutRes = await testAndSaveSharedLanDevice({
            accountId: 'acct-no-retry',
            accountUsername: 'tester',
            lmcHomeDir,
            hostHomeDir,
            alias: 'my-pc',
            host: '192.168.0.12',
            port: 22,
            username: 'Administrator',
            os: 'windows',
        });
        expect(timeoutCalls).toBe(1);
        expect(timeoutRes.ok).toBe(false);
        expect(timeoutRes.errorCode).toBe('timeout_or_unreachable');
        expect(timeoutRes.error).toContain('连接超时或网络不可达');
        expect(timeoutRes.detail).toBe('SSH connection timed out');
        expect(timeoutRes.detail).not.toContain('/secret/private_key');

        // Empty stderr + non-timeout failure must omit raw Command failed argv line
        childProcessMock.execFile.mockImplementation((_bin: string, _args: string[], _opts: unknown, cb: Function) => {
            const err = Object.assign(
                new Error('Command failed: ssh -i /secret/private_key -o ConnectTimeout=8 Administrator@192.168.0.12'),
                { stderr: '', stdout: '', code: 255 },
            );
            cb(err, '', '');
        });
        const emptyStderrRes = await testAndSaveSharedLanDevice({
            accountId: 'acct-no-retry',
            accountUsername: 'tester',
            lmcHomeDir,
            hostHomeDir,
            alias: 'my-pc',
            host: '192.168.0.12',
            port: 22,
            username: 'Administrator',
            os: 'windows',
        });
        expect(emptyStderrRes.ok).toBe(false);
        expect(emptyStderrRes.errorCode).toBe('unknown');
        expect(emptyStderrRes.detail).toBeUndefined();
    });

    it.each(['install', 'uninstall'])('pins both SSH and SCP to the initial DNS answer for %s', async operation => {
        const accountId = 'acct-pin';
        const { lmcHomeDir, hostHomeDir, info } = setupAccount(accountId);
        const opts = { accountId, accountUsername: 'tester', lmcHomeDir, hostHomeDir, alias: 'test-pc' };
        writeSharedLanDevices(info.devicesPath, [{
            alias: opts.alias, host: 'pc.example.test', port: 2222, username: 'test', os: 'linux',
            verifiedAt: new Date().toISOString(), lastTestStatus: 'ok',
        }]);
        const lookup = vi.spyOn(dns as { lookup(host: string, options: { all: true }): Promise<LookupAddress[]> }, 'lookup')
            .mockResolvedValueOnce([{ address: '192.0.2.20', family: 4 }])
            .mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
        childProcessMock.execFile.mockImplementation((_bin, _args, _opts, cb) => {
            // Stop before the install health check.
            cb(operation === 'install' && childProcessMock.execFile.mock.calls.length >= 3 ? new Error('fixture') : null, '', '');
        });
        const run = operation === 'install' ? installLanCompanionViaSsh : uninstallLanCompanionViaSsh;
        await run(opts);
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(childProcessMock.execFile.mock.calls.some(([bin]) => bin.includes('scp'))).toBe(true);
        expect(childProcessMock.execFile.mock.calls.some(([bin]) => bin.includes('ssh'))).toBe(true);
        for (const [, args] of childProcessMock.execFile.mock.calls) {
            expect(args).toEqual(expect.arrayContaining(['HostName=192.0.2.20', 'HostKeyAlias=[pc.example.test]:2222']));
        }
        childProcessMock.execFile.mockClear();
        expect((await run(opts)).ok).toBe(false);
        expect(childProcessMock.execFile).not.toHaveBeenCalled();
    });

    it('never opens a tunnel for a loopback device, including in test mode', async () => {
        const accountId = 'acct-loopback';
        const { lmcHomeDir, info } = setupAccount(accountId);
        writeSharedLanDevices(info.devicesPath, [{
            alias: 'pc', host: '127.0.0.1', port: 22, username: 'test', os: 'linux',
            companion: { installed: true, version: '1.10.0', port: 39197, authToken: 'a'.repeat(64),
                transport: 'ssh_tunnel', installedAt: new Date().toISOString() },
        }]);
        const result = await invokeLanCompanionAction({ userSshDir: info.sshDir, accountId, lmcHomeDir, alias: 'pc', action: 'health' });
        expect(result.ok).toBe(false);
        expect(childProcessMock.spawn).not.toHaveBeenCalled();
        expect(childProcessMock.execFile).not.toHaveBeenCalled();
    });

    it('pins recovery tunnels and the auto-restart command to the same validated address', async () => {
        const accountId = 'acct-restart';
        const { lmcHomeDir, info } = setupAccount(accountId);
        writeSharedLanDevices(info.devicesPath, [{
            alias: 'pc', host: 'pc.example.test', port: 22, username: 'test', os: 'linux',
            companion: { installed: true, version: '1.10.0', port: 39197, authToken: 'a'.repeat(64),
                transport: 'ssh_tunnel', installedAt: new Date().toISOString() },
        }]);
        const lookup = vi.spyOn(dns as { lookup(host: string, options: { all: true }): Promise<LookupAddress[]> }, 'lookup')
            .mockResolvedValueOnce([{ address: '192.0.2.26', family: 4 }])
            .mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
        childProcessMock.spawn.mockImplementation(() => { throw new Error('offline fixture'); });
        childProcessMock.execFile.mockImplementation((_bin, _args, _opts, cb) => cb(null, '', ''));
        const result = await invokeLanCompanionAction({ userSshDir: info.sshDir, accountId, lmcHomeDir, alias: 'pc', action: 'health' });
        expect(result.ok).toBe(false);
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(childProcessMock.spawn).toHaveBeenCalledTimes(2);
        expect(childProcessMock.execFile).toHaveBeenCalledOnce();
        for (const [, args] of [...childProcessMock.spawn.mock.calls, ...childProcessMock.execFile.mock.calls]) {
            expect(args).toEqual(expect.arrayContaining(['HostName=192.0.2.26', 'HostKeyAlias=pc.example.test']));
        }
    });

    it('retries transient Connection closed during SSH tunnel startup and heals stale cached tunnels in checkLanCompanionStatus', async () => {
        const { lmcHomeDir, hostHomeDir, info } = setupAccount('acct-tunnel-heal');
        const authToken = 'a'.repeat(64);
        writeSharedLanDevices(info.devicesPath, [
            {
                alias: 'my-pc',
                host: '192.168.0.12',
                port: 22,
                username: 'Administrator',
                os: 'windows',
                verifiedAt: new Date().toISOString(),
                lastTestStatus: 'ok',
                companion: {
                    installed: true,
                    version: '1.10.0',
                    port: 39197,
                    transport: 'ssh_tunnel',
                    authToken,
                    installedAt: new Date().toISOString(),
                },
            },
        ]);
        openTunnelKeys.push({ sshDir: info.sshDir, alias: 'my-pc' });

        let spawnCalls = 0;
        let firstTunnelServer: http.Server | null = null;
        let firstTunnelHealthy = true;

        childProcessMock.spawn.mockImplementation((_bin: string, args: string[]) => {
            spawnCalls += 1;
            const child = new MockChildProcess();
            const localPort = extractForwardedLocalPort(args);
            if (spawnCalls === 1) {
                // Attempt 1: transient handshake close right after spawn
                setTimeout(() => {
                    child.stderr.emit('data', Buffer.from('Connection closed by 192.168.0.12 port 22\n'));
                    child.exitCode = 255;
                    child.emit('exit', 255);
                    child.emit('close', 255);
                }, 20);
                return child;
            }
            if (spawnCalls === 2) {
                // Attempt 2: tunnel #1 succeeds initially, then later goes stale (local port still bound, HTTP resets/502)
                const srv = http.createServer((req, res) => {
                    if (!firstTunnelHealthy) {
                        req.socket.destroy();
                        return;
                    }
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: true, version: '1.10.0', paused: false, capabilities: ['fs_read'] }));
                });
                firstTunnelServer = srv;
                httpServers.push(srv);
                srv.listen(localPort, '127.0.0.1');
                return child;
            }
            // Attempt 3: fresh replacement tunnel after stale tunnel #1 fails health check
            const srv = http.createServer((_req, res) => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, version: '1.10.1', paused: false, capabilities: ['fs_read'] }));
            });
            httpServers.push(srv);
            srv.listen(localPort, '127.0.0.1');
            return child;
        });

        // Step 1: initial check hits transient Connection closed on spawn #1, retries cleanly on spawn #2 -> online
        const firstStatus = await checkLanCompanionStatus({
            accountId: 'acct-tunnel-heal',
            accountUsername: 'tester',
            lmcHomeDir,
            hostHomeDir,
            alias: 'my-pc',
        });
        expect(spawnCalls).toBe(2);
        expect(childProcessMock.spawn.mock.calls[0][1]).toContain('HostName=192.168.0.12');
        expect(firstStatus.ok).toBe(true);
        expect(firstStatus.online).toBe(true);
        expect(firstStatus.device?.companion?.version).toBe('1.10.0');

        // Step 2: simulate remote leg dying while local forwarded port stays open (stale zombie tunnel)
        expect(firstTunnelServer).not.toBeNull();
        firstTunnelHealthy = false;
        const healedStatus = await checkLanCompanionStatus({
            accountId: 'acct-tunnel-heal',
            accountUsername: 'tester',
            lmcHomeDir,
            hostHomeDir,
            alias: 'my-pc',
        });
        expect(spawnCalls).toBe(3);
        expect(childProcessMock.killProcessTreeAsync).toHaveBeenCalledWith(424242);
        expect(healedStatus.ok).toBe(true);
        expect(healedStatus.online).toBe(true);
        expect(healedStatus.verifiedFingerprint).toBe(info.fingerprint);
        expect(healedStatus.device?.companion?.version).toBe('1.10.1');
    }, 20_000);
});
