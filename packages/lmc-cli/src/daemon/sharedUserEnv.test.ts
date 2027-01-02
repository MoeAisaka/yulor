import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import {
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import {
    prepareAgySharedAccountIsolation,
    prepareCodexSharedAccountHome,
} from './sharedAccountIsolation';
import { startSharedAccountPolicyRuntime, type SharedAccountPolicyRuntime } from './sharedAccountPolicyProxy';
import {
    ALL_MEMBER_GLOBAL_RULES_MD,
    YULOR_PLATFORM_ON_DEMAND_PLAYBOOKS,
    applySharedRuntimeProcessEnv,
    buildIsolatedSshEnv,
    classifySshFailure,
    computeSshPublicKeyFingerprint,
    ensureMemberSandboxControlSocketDir,
    ensureSharedAccountSsh,
    exportSharedAccountSshProfile,
    isTransientSshHandshakeDrop,
    normalizeLanCompanionSecurityPolicy,
    refreshExistingSharedUserSshWrappers,
    removeSharedLanDevice,
    resolvePosixControlSocketDir,
    SHARED_LAN_DEVICES_BEGIN,
    SHARED_RULES_BEGIN,
    syncSharedAccountSshProfile,
    syncSharedUserRulesFiles,
    clearForbiddenAgentHostsCache,
    clearValidatedLanTargetCacheForTests,
    validateLanSshTarget,
    writeForbiddenAgentHostsCache,
    readForbiddenAgentHostsCache,
    writeSharedLanDevices,
} from './sharedUserEnv';

describe('sharedUserEnv & 3-engine global rules / SSH isolation', () => {
    it('keeps routine specialist completion consistent across global rules and the on-demand playbook', () => {
        const playbook = YULOR_PLATFORM_ON_DEMAND_PLAYBOOKS.find(p => p.slug === 'yulor-platform-features-and-shortcuts');
        for (const text of [ALL_MEMBER_GLOBAL_RULES_MD, playbook?.content]) {
            expect(text).toContain('finish with `report_complete`');
            expect(text).toContain('Never use `request_approval` for routine authorized work');
            expect(text).toContain('irreversible production damage');
        }
    });

    it('never accepts host passthrough from environment flags or for an isolated launch', () => {
        const flags = { LMC_SPECIALIST_ADMIN_EXCLUSIVE: '1', LMC_SPECIALIST_ID: 'sp_12345678', GH_TOKEN: 'fixture' };
        const forged = { ...flags };
        applySharedRuntimeProcessEnv(flags, forged);
        expect(forged.GH_TOKEN).toBe('');
        const sandboxed = { ...flags, LMC_SPECIALIST_ISOLATED: '1' };
        applySharedRuntimeProcessEnv({}, sandboxed, { preserveHostToolchain: true });
        expect(sandboxed.GH_TOKEN).toBe('');
        const confined = { ...flags };
        applySharedRuntimeProcessEnv({ LMC_SHARED_USER_ROOT: '/member' }, confined, { preserveHostToolchain: true });
        expect(confined.GH_TOKEN).toBe('');
    });

    const tempDirs: string[] = [];
    const runtimes: SharedAccountPolicyRuntime[] = [];
    const cleanups: Array<() => void> = [];

    const makeTempDir = (prefix: string): string => {
        const dir = mkdtempSync(join(os.tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(async () => {
        while (runtimes.length > 0) {
            await runtimes.pop()!.stop();
        }
        while (cleanups.length > 0) {
            try {
                cleanups.pop()!();
            } catch {}
        }
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it.each(['linux', 'win32'] as const)('checks every SSH destination and pins the selected address on %s', platform => {
        const root = makeTempDir('ssh-target-');
        const options = { accountId: 'test-ssh', lmcHomeDir: join(root, 'state'), hostHomeDir: join(root, 'home'), platform, skipKeygen: true };
        writeForbiddenAgentHostsCache(options.lmcHomeDir, options.accountId, ['192.0.2.17', 'node.example.test']);
        const info = ensureSharedAccountSsh(options);
        const guard = join(info.binDir, 'ssh-guard.cjs');
        expect(readFileSync(guard, 'utf8')).not.toContain('node.example.test');
        writeFileSync(info.configPath, [
            'Host blocked', '  HostName 192.0.2.17', 'Host personal', '  HostName pc.example.test', '  Port 2222',
        ].join('\n'));
        // Exercise the generated program without making any network connections.
        const stub = join(root, 'stub.cjs');
        writeFileSync(stub, [
            "require('node:os').networkInterfaces = () => ({ test: [{address: '192.0.2.16'}] });",
            "require('node:dns/promises').lookup = async name => {",
            "  if (name === 'pc.example.test') return [{address:'192.0.2.15'}];",
            "  if (name === 'mixed.example.test') return [{address:'192.0.2.15'}, {address:'::1'}];",
            "  throw new Error('unresolved');",
            "};",
            "require('node:child_process').spawn = (_, args) => { console.log(JSON.stringify(args)); process.exit(0); };",
        ].join('\n'));
        const run = (...args: string[]) => spawnSync(process.execPath, ['--require', stub, guard, ...args], { encoding: 'utf8' });
        writeForbiddenAgentHostsCache(options.lmcHomeDir, options.accountId, ['192.0.2.17', '192.0.2.18', 'node.example.test']);
        for (const args of [
            ['ssh', '-p', '22', 'user@127.5.6.7'], ['ssh', '--', '::1'], ['ssh', '-G', '100.127.255.255'],
            ['ssh', '-oHostName=127.0.0.1', 'personal'], ['ssh', 'mixed.example.test'], ['ssh', 'unknown.example.test'],
            ['scp', 'user@blocked:/f', 'file'], ['scp', '-P22', 'file', '192.0.2.16:path'],
            ['scp', '--', 'a', 'user@192.0.2.18:path'], ['scp', 'personal:f', 'blocked:/dest'],
            ['scp', 'file', 'scp://user@169.254.1.1/path'], ['sftp', 'user@[fe80::1]:/path'],
            ['sftp', 'sftp://user@node.example.test/dir'], ['ssh', 'ssh://user@[::ffff:7f00:1]'],
            ['ssh', '::ffff:6440:1'], ['ssh', '100.64.0.1'],
        ]) {
            const result = run(...args);
            expect(result.status, JSON.stringify(args)).toBe(255);
            expect(result.stderr).toContain('403 agent_host_takeover_forbidden');
            expect(result.stdout).toBe('');
        }
        for (const args of [
            ['ssh', '-p', '2222', 'user@personal', 'ls', '-R'], ['scp', '-p', 'file', 'personal:dest'],
            ['scp', 'personal:/file', './dest'], ['sftp', '-P2222', 'personal'],
        ]) {
            const result = run(...args);
            expect(result.status, result.stderr).toBe(0);
            expect(JSON.parse(result.stdout)).toEqual(expect.arrayContaining(['HostName=192.0.2.15', 'HostKeyAlias=[pc.example.test]:2222']));
        }
        expect(run('ssh', '192.0.2.19').status).toBe(0);
        refreshExistingSharedUserSshWrappers(options);
        writeForbiddenAgentHostsCache(options.lmcHomeDir, options.accountId, ['192.0.2.19']);
        expect(run('ssh', '192.0.2.19').status).toBe(255);
    });

    it('generates dedicated per-user Ed25519 keypair, isolated SSH config, and blocking wrappers', () => {
        const root = makeTempDir('lmc-ssh-iso-');
        const lmcHome = join(root, 'lmc-home');
        const hostHome = join(root, 'host-home');
        const sharedRoot = join(root, 'SharedUsers');
        mkdirSync(lmcHome, { recursive: true });
        mkdirSync(join(hostHome, '.ssh'), { recursive: true });
        writeFileSync(join(hostHome, '.ssh', 'id_ed25519'), 'HOST_OWNER_PRIVATE_KEY');
        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({ schemaVersion: 2, defaultPolicy: { workspaceRoot: sharedRoot } }),
        );

        const first = ensureSharedAccountSsh({
            accountId: 'acct_alice_01',
            accountUsername: 'alice',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        });
        expect(first.keyGenerated).toBe(true);
        expect(first.publicKey).toMatch(/^ssh-ed25519\s+[A-Za-z0-9+/=]+\s+yulor-alice$/);
        expect(first.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]+$/);
        expect(computeSshPublicKeyFingerprint(first.publicKey)).toBe(first.fingerprint);
        expect(existsSync(first.privateKeyPath)).toBe(true);
        expect(readFileSync(first.privateKeyPath, 'utf8')).not.toContain('HOST_OWNER_PRIVATE_KEY');

        const cfg = readFileSync(first.configPath, 'utf8');
        expect(cfg).toContain('IdentitiesOnly yes');
        expect(cfg).toContain('IdentityAgent none');
        expect(cfg).toContain('ForwardAgent no');
        expect(cfg).toContain(first.privateKeyPath.replace(/\\/g, '/'));

        // Idempotent second call keeps the same keypair.
        const second = ensureSharedAccountSsh({
            accountId: 'acct_alice_01',
            accountUsername: 'alice',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        });
        expect(second.keyGenerated).toBe(false);
        expect(second.publicKey).toBe(first.publicKey);

        // Isolated SSH env prepends wrapper binDir and clears SSH_AUTH_SOCK.
        const sshEnv = buildIsolatedSshEnv(first, { basePath: '/usr/bin:/bin' });
        expect(sshEnv.PATH.startsWith(first.binDir)).toBe(true);
        expect(sshEnv.SSH_AUTH_SOCK).toBe('');
        expect(sshEnv.GIT_SSH_COMMAND).toContain(first.binDir);

        // POSIX wrapper actively refuses host ~/.ssh access and -A agent forwarding.
        if (process.platform !== 'win32') {
            const sshWrapper = join(first.binDir, 'ssh');
            let blockedCode = 0;
            let blockedErr = '';
            try {
                execFileSync(sshWrapper, ['-i', join(hostHome, '.ssh', 'id_ed25519'), 'user@192.0.2.10'], {
                    stdio: 'pipe',
                });
            } catch (err: any) {
                blockedCode = err.status;
                blockedErr = String(err.stderr ?? '');
            }
            expect(blockedCode).toBe(126);
            expect(blockedErr).toContain('Refused');

            let agentCode = 0;
            try {
                execFileSync(sshWrapper, ['-A', 'user@192.0.2.10'], { stdio: 'pipe' });
            } catch (err: any) {
                agentCode = err.status;
            }
            expect(agentCode).toBe(126);

            // Plant a symlink inside the member's own .ssh dir pointing to host's private key.
            const symlinkKey = join(first.sshDir, 'stolen_link');
            symlinkSync(join(hostHome, '.ssh', 'id_ed25519'), symlinkKey);

            // Space-separated -o options, -J ProxyJump, reverse/SOCKS/local tunnels (-R/-D/-W/-L),
            // combined short-flag bypasses (-4o/-4i/-4F/-4L/-4R/-4D/-4W/-4S/-4J), inline values,
            // symlinked identity files, and .. traversal must all be blocked.
            for (const bypassArgs of [
                ['-o', 'IdentityFile ~/.ssh/id_ed25519', 'user@192.0.2.10'],
                ['-o', 'ProxyCommand sh -c id', 'user@192.0.2.10'],
                ['-oProxyCommand=id', 'user@192.0.2.10'],
                ['-4o', 'ProxyCommand=id', 'user@192.0.2.10'],
                ['-4oProxyCommand=id', 'user@192.0.2.10'],
                ['-4i', symlinkKey, 'user@192.0.2.10'],
                [`-4i${symlinkKey}`, 'user@192.0.2.10'],
                ['-i', symlinkKey, 'user@192.0.2.10'],
                ['-i/etc/passwd', 'user@192.0.2.10'],
                ['-4F', '/tmp/evil_ssh_config', 'user@192.0.2.10'],
                ['-4L', '8080:127.0.0.1:80', 'user@192.0.2.10'],
                ['-4R', '8080:127.0.0.1:3000', 'user@192.0.2.10'],
                ['-4D', '1080', 'user@192.0.2.10'],
                ['-4W', '127.0.0.1:80', 'user@192.0.2.10'],
                ['-4S', '/tmp/ctrl.sock', 'user@192.0.2.10'],
                ['-4J', 'jump@192.0.2.20', 'user@192.0.2.10'],
                ['-o', 'RemoteForward 8080 127.0.0.1:80', 'user@192.0.2.10'],
                ['-o', 'LocalForward 8080 127.0.0.1:80', 'user@192.0.2.10'],
                ['-o', 'DynamicForward 1080', 'user@192.0.2.10'],
                ['-o', 'GatewayPorts yes', 'user@192.0.2.10'],
                ['-J', 'jump@192.0.2.20', 'user@192.0.2.10'],
                ['-R', '8080:127.0.0.1:3000', 'user@192.0.2.10'],
                ['-D', '1080', 'user@192.0.2.10'],
                ['-W', '127.0.0.1:80', 'user@192.0.2.10'],
                ['-fNR', '8080:127.0.0.1:3000', 'user@192.0.2.10'],
                ['-p', '2222', '-R', '8080:127.0.0.1:3000', 'user@192.0.2.10'],
                ['-i', `${first.sshDir}/../../.ssh/id_ed25519`, 'user@192.0.2.10'],
                // Post-destination GNU-getopt style options (OpenSSH on Linux/glibc parses these as ssh flags!)
                ['user@192.0.2.10', '-R', '8080:127.0.0.1:3000'],
                ['user@192.0.2.10', '-D', '1080'],
                ['user@192.0.2.10', '-L', '8080:127.0.0.1:80'],
                ['user@192.0.2.10', '-o', 'ProxyCommand=id'],
                ['user@192.0.2.10', '-A'],
                ['user@192.0.2.10', '-fNR', '8080:127.0.0.1:3000'],
                ['-I', '/tmp/evil.so', 'user@192.0.2.10'],
                ['-o', 'KnownHostsCommand=id', 'user@192.0.2.10'],
                ['-o', 'PKCS11Provider=/tmp/evil.so', 'user@192.0.2.10'],
                ['-P', 'tag', 'user@192.0.2.10', '-oProxyCommand=id'],
            ]) {
                let code = 0;
                try {
                    execFileSync(sshWrapper, bypassArgs, { stdio: 'pipe' });
                } catch (err: any) {
                    code = err.status;
                }
                expect(code, JSON.stringify(bypassArgs)).toBe(126);
            }

            // Normal ssh -G (resolve config without network) with benign flags -4 and -o ConnectTimeout=5 must succeed.
            let benignCode = 0;
            let benignErr = '';
            try {
                execFileSync(sshWrapper, ['-4', '-o', 'ConnectTimeout=5', '-G', 'user@192.0.2.10'], { stdio: 'pipe' });
            } catch (err: any) {
                benignCode = err.status;
                benignErr = String(err.stderr ?? '');
            }
            expect(benignCode).not.toBe(126);
            expect(benignErr).not.toContain('Refused');

            // Legitimate remote command containing `-R` after destination (e.g. `ls -R`) is allowed, AND post-host options like `-p 2222` still parse cleanly.
            let remoteFlagCode = 0;
            let remoteFlagOut = '';
            try {
                remoteFlagOut = execFileSync(sshWrapper, ['-G', 'user@192.0.2.10', 'ls', '-R'], { stdio: 'pipe' }).toString('utf8');
            } catch (err: any) {
                remoteFlagCode = err.status;
            }
            expect(remoteFlagCode).not.toBe(126);
            expect(remoteFlagOut).not.toMatch(/^remoteforward\b/im);

            const postHostPortOut = execFileSync(sshWrapper, ['-G', 'user@192.0.2.10', '-p', '2222', 'uptime'], { stdio: 'pipe' }).toString('utf8');
            expect(postHostPortOut).toMatch(/^port 2222$/m);

            // R5: scp/sftp non-value flags (-p, -O, -B) must NOT swallow a following `-oProxyCommand=...`!
            const scpWrapper = join(first.binDir, 'scp');
            const sftpWrapper = join(first.binDir, 'sftp');
            for (const [bin, badArgs] of [
                [scpWrapper, ['-p', '-oProxyCommand=id', 'f', 'host:b']],
                [scpWrapper, ['-O', '-oProxyCommand=id', 'f', 'host:b']],
                [scpWrapper, ['-B', '-oProxyCommand=id', 'f', 'host:b']],
                [sftpWrapper, ['-p', '-oProxyCommand=id', 'host']],
            ] as const) {
                let c = 0;
                try { execFileSync(bin, [...badArgs], { stdio: 'pipe' }); } catch (err: any) { c = err.status; }
                expect(c, JSON.stringify(badArgs)).toBe(126);
            }

            // POSIX config includes short-path isolated ControlMaster multiplexing (< 104 bytes).
            expect(cfg).toContain('ControlMaster auto');
            expect(cfg).toContain('GatewayPorts no');
            const cmMatch = cfg.match(/ControlPath "([^"]+)"/);
            expect(cmMatch?.[1]).toBeTruthy();
            expect(cmMatch![1].length).toBeLessThan(80);
        }

        // Windows ssh-guard.cjs: verify reverse-tunnel blocks AND confirm remote commands containing ".." are NOT false-blocked!
        const winInfo = ensureSharedAccountSsh({
            accountId: 'acct_alice_win',
            accountUsername: 'alice-win',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            platform: 'win32',
            skipKeygen: true,
        });
        const winGuard = join(winInfo.binDir, 'ssh-guard.cjs');
        expect(existsSync(winGuard)).toBe(true);
        for (const blockedWinArgs of [
            ['-R', '8080:127.0.0.1:3000', 'my-pc'],
            ['-p', '2222', '-R', '8080:127.0.0.1:3000', 'my-pc'],
            ['-D', '1080', 'my-pc'],
            ['-fNR', '8080:127.0.0.1:3000', 'my-pc'],
            ['-4o', 'ProxyCommand=id', 'my-pc'],
            ['-4oProxyCommand=id', 'my-pc'],
            ['-4i', '/etc/passwd', 'my-pc'],
            ['-4L', '8080:127.0.0.1:80', 'my-pc'],
            ['-o', 'RemoteForward=8080 127.0.0.1:3000', 'my-pc'],
            ['-i', `${winInfo.sshDir}/../../.ssh/id_ed25519`, 'my-pc'],
            // Post-destination options must also be blocked on Windows ssh-guard.cjs
            ['my-pc', '-R', '8080:127.0.0.1:3000'],
            ['my-pc', '-D', '1080'],
            ['my-pc', '-o', 'ProxyCommand=id'],
            ['my-pc', '-A'],
            ['-I', '/tmp/evil.so', 'my-pc'],
            ['-o', 'KnownHostsCommand=id', 'my-pc'],
            ['-P', 'tag', 'my-pc', '-oProxyCommand=id'],
        ]) {
            let code = 0;
            try {
                execFileSync(process.execPath, [winGuard, 'ssh', ...blockedWinArgs], { stdio: 'pipe' });
            } catch (err: any) {
                code = err.status;
            }
            expect(code).toBe(126);
        }
        // Legitimate remote command containing ".." (e.g. git log HEAD~3..HEAD) must NOT exit 126 from the guard!
        // Use -G (print resolved SSH config without opening a socket or triggering 7.5s Windows LLMNR/NetBIOS lookup).
        let dotDotCode = 0;
        let dotDotErr = '';
        try {
            execFileSync(process.execPath, [winGuard, 'ssh', '-G', 'my-pc', 'git log HEAD~3..HEAD'], { stdio: 'pipe' });
        } catch (err: any) {
            dotDotCode = err.status;
            dotDotErr = String(err.stderr ?? '');
        }
        expect(dotDotCode).not.toBe(126);
        expect(dotDotErr).not.toContain('Refused');

        // R5 on Windows guard: scp -p / -O / -B and sftp -p must NOT skip a following -oProxyCommand!
        for (const [winTool, badArgs] of [
            ['scp', ['-p', '-oProxyCommand=id', 'f', 'host:b']],
            ['scp', ['-O', '-oProxyCommand=id', 'f', 'host:b']],
            ['scp', ['-B', '-oProxyCommand=id', 'f', 'host:b']],
            ['sftp', ['-p', '-oProxyCommand=id', 'host']],
        ] as const) {
            let c = 0;
            try { execFileSync(process.execPath, [winGuard, winTool, ...badArgs], { stdio: 'pipe' }); } catch (err: any) { c = err.status; }
            expect(c, `${winTool} ${JSON.stringify(badArgs)}`).toBe(126);
        }
    });

    it('rejects loopback, link-local, and host-local targets in LAN SSH validation', async () => {
        const ownIps = new Set(['127.0.0.1', '::1', '192.0.2.50', '198.51.100.12']);
        for (const badHost of ['localhost', '127.0.0.1', '127.0.1.1', '::1', '0::1', '::0:1', '::ffff:7f00:1', '::127.0.0.1', '::ffff:192.0.2.50', 'fe80::1', '0.0.0.0', '100.64.0.1', '100.127.255.255', '::ffff:6440:1', '169.254.1.2', '192.0.2.50', 'my-host', 'my-host.local']) {
            const res = await validateLanSshTarget({
                alias: 'my-pc',
                host: badHost,
                username: 'alice',
                hostOwnIps: ownIps,
                hostName: 'my-host',
                skipDnsCheck: true,
            });
            expect(res.ok).toBe(false);
        }

        // Cross-cluster registered Agent host IPs & hostnames must also be refused
        for (const agentHost of ['192.0.2.88', 'agent-node-2', 'agent-node-2.local']) {
            const blocked = await validateLanSshTarget({
                alias: 'other-node',
                host: agentHost,
                username: 'alice',
                hostOwnIps: ownIps,
                hostName: 'my-host',
                extraBlockedHosts: ['192.0.2.88', 'agent-node-2.lan'],
                skipDnsCheck: true,
            });
            expect(blocked.ok).toBe(false);
        }

        const okRes = await validateLanSshTarget({
            alias: 'work-pc',
            host: '192.0.2.99',
            port: 2222,
            username: 'alice',
            os: 'windows',
            hostOwnIps: ownIps,
            hostName: 'my-host',
            extraBlockedHosts: ['192.0.2.88', 'agent-node-2.lan'],
            skipDnsCheck: true,
        });
        expect(okRes).toEqual({
            ok: true,
            alias: 'work-pc',
            host: '192.0.2.99',
            resolvedIp: '192.0.2.99',
            port: 2222,
            username: 'alice',
            os: 'windows',
        });
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('No Agent Host Takeover');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('No Reverse-Proxying Yulor or Egress Abuse');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('Console-Worker Architecture');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('yield the turn back to the user immediately');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('Shared Runtime Hygiene');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('bare `nmem` CLI');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('Windows PowerShell');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('能力市场 → 数字员工');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('hrGateEnforced');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('hrSpecialistId');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('duplicate checks');
        expect(ALL_MEMBER_GLOBAL_RULES_MD).toContain('Only if no HR is enabled');
        expect(Buffer.byteLength(ALL_MEMBER_GLOBAL_RULES_MD, 'utf8')).toBeLessThan(7000);

        // Per-account host-owned forbidden-agent-hosts cache isolates member A from member B and admins
        const cacheRoot = makeTempDir('lmc-forbidden-cache-');
        writeForbiddenAgentHostsCache(cacheRoot, 'acct-a', ['192.0.2.77', 'cluster-node-3.lan']);
        expect(readForbiddenAgentHostsCache(cacheRoot, 'acct-a')).toEqual(['192.0.2.77', 'cluster-node-3.lan']);
        expect(readForbiddenAgentHostsCache(cacheRoot, 'acct-b')).toEqual([]);
        const cachedIpBlockedA = await validateLanSshTarget({
            alias: 'cached-node',
            host: '192.0.2.77',
            username: 'alice',
            hostOwnIps: ownIps,
            hostName: 'my-host',
            lmcHomeDir: cacheRoot,
            accountId: 'acct-a',
            skipDnsCheck: true,
        });
        expect(cachedIpBlockedA.ok).toBe(false);
        // Member B and full admins (no account cache) are NOT blocked by Member A's list
        const notBlockedB = await validateLanSshTarget({
            alias: 'b-own-pc',
            host: '192.0.2.77',
            username: 'bob',
            hostOwnIps: ownIps,
            hostName: 'my-host',
            lmcHomeDir: cacheRoot,
            accountId: 'acct-b',
            skipDnsCheck: true,
        });
        expect(notBlockedB.ok).toBe(true);
        const notBlockedAdmin = await validateLanSshTarget({
            alias: 'admin-pc',
            host: '192.0.2.77',
            username: 'admin',
            hostOwnIps: ownIps,
            hostName: 'my-host',
            lmcHomeDir: cacheRoot,
            skipDnsCheck: true,
        });
        expect(notBlockedAdmin.ok).toBe(true);
        const cachedNameBlocked = await validateLanSshTarget({
            alias: 'cached-name',
            host: 'cluster-node-3.local',
            username: 'alice',
            hostOwnIps: ownIps,
            hostName: 'my-host',
            lmcHomeDir: cacheRoot,
            accountId: 'acct-a',
            skipDnsCheck: true,
        });
        expect(cachedNameBlocked.ok).toBe(false);
        clearForbiddenAgentHostsCache(cacheRoot, 'acct-a');
        expect(readForbiddenAgentHostsCache(cacheRoot, 'acct-a')).toEqual([]);
        const personalAllowed = await validateLanSshTarget({
            alias: 'alice-pc',
            host: '192.0.2.101',
            username: 'alice',
            hostOwnIps: ownIps,
            hostName: 'my-host',
            lmcHomeDir: cacheRoot,
            accountId: 'acct-a',
            skipDnsCheck: true,
        });
        expect(personalAllowed.ok).toBe(true);

        // Memoized DNS resolution for blocked hostnames makes subsequent calls near-instant (<50ms)
        await validateLanSshTarget({
            alias: 'dns-warm',
            host: '192.0.2.101',
            username: 'alice',
            hostOwnIps: ownIps,
            hostName: 'my-host',
            extraBlockedHosts: ['nonexistent-cluster-node.invalid'],
        });
        const tStart = Date.now();
        const fastRes = await validateLanSshTarget({
            alias: 'dns-hit',
            host: '192.0.2.101',
            username: 'alice',
            hostOwnIps: ownIps,
            hostName: 'my-host',
            extraBlockedHosts: ['nonexistent-cluster-node.invalid'],
        });
        expect(fastRes.ok).toBe(true);
        expect(Date.now() - tStart).toBeLessThan(50);
    });

    it.each(['repository', 'worktree'])('preserves owner specialist instructions in a %s while refreshing engine rules', kind => {
        const root = makeTempDir('lmc-specialist-rules-');
        const repo = join(root, 'repo');
        mkdirSync(repo);
        if (kind === 'repository') execFileSync('git', ['init', '--quiet', repo]);
        else writeFileSync(join(repo, '.git'), 'gitdir: ../control');
        const subdir = join(repo, 'packages', 'sub');
        mkdirSync(subdir, { recursive: true });
        const subAgents = join(subdir, 'AGENTS.md');
        writeFileSync(subAgents, 'Subdir instructions\n');
        const files = ['AGENTS.md', 'CLAUDE.md'].map(name => join(repo, name));
        for (const file of files) writeFileSync(file, 'Versioned instructions\n');
        if (kind === 'repository') execFileSync('git', ['add', '--', 'AGENTS.md', 'CLAUDE.md', 'packages/sub/AGENTS.md'], { cwd: repo });
        const engine = join(root, 'engine', 'AGENTS.md');
        syncSharedUserRulesFiles({ userRoot: repo, extraManagedTargets: [engine, ...files, subAgents] });
        syncSharedUserRulesFiles({ userRoot: subdir, workspaceAgentsPath: subAgents });
        syncSharedUserRulesFiles({ userRoot: join(root, 'profile'), workspaceAgentsPath: files[0] });
        for (const file of files) expect(readFileSync(file, 'utf8')).toBe('Versioned instructions\n');
        expect(readFileSync(subAgents, 'utf8')).toBe('Subdir instructions\n');
        expect(readFileSync(engine, 'utf8')).toContain('Global Engineering Guidelines');
        if (kind === 'repository') execFileSync('git', ['diff', '--exit-code', '--', 'AGENTS.md', 'CLAUDE.md', 'packages/sub/AGENTS.md'], { cwd: repo });
    });

    it('syncs clean all-member rules into AGENTS.md and CLAUDE.md while preserving user custom notes', () => {
        const root = makeTempDir('lmc-rules-sync-');
        const userRoot = join(root, 'alice-user');
        mkdirSync(userRoot, { recursive: true });

        const customFooter = '\n## My Custom Team Rule\nAlways use pnpm in my projects.\n';
        writeFileSync(join(userRoot, 'AGENTS.md'), customFooter);

        const synced = syncSharedUserRulesFiles({
            userRoot,
            spaceId: 'member-alice',
            devices: [
                {
                    alias: 'alice-pc',
                    host: '192.0.2.42',
                    port: 22,
                    username: 'alice',
                    os: 'windows',
                    verifiedAt: '2026-12-02T12:00:00.000Z',
                    lastTestStatus: 'ok',
                },
            ],
            sshConfigPath: join(userRoot, '.ssh', 'config'),
        });

        const agentsText = readFileSync(synced.agentsMdPath, 'utf8');
        const claudeText = readFileSync(synced.claudeMdPath, 'utf8');
        expect(agentsText).toContain(SHARED_RULES_BEGIN);
        expect(agentsText).toContain('No Reverse-Proxying Yulor');
        expect(agentsText).toContain('No Agent Host Takeover');
        expect(agentsText).toContain('Yulor Companion');
        expect(agentsText).toContain('install_companion');
        expect(agentsText).toContain('migrating prior AI context/Skills');
        expect(agentsText).toContain('manage_extensions');
        for (const rules of [agentsText, claudeText]) {
            const dispatch = rules.split('YULOR-HUB-AUTO-DISPATCH v8 BEGIN')[1]?.split('YULOR-HUB-AUTO-DISPATCH END')[0];
            expect(dispatch).toContain('fill gaps');
            expect(dispatch).toContain('dispatch long work directly to bound Workers');
            expect(dispatch).toContain('Never self-review');
            expect(dispatch).not.toContain('CR/质检专员优先');
            expect(dispatch).not.toContain('禁止绕开该专员另派通用 CR Worker');
        }
        expect(agentsText).toContain('Dual-Delivery File Card Rule');
        expect(agentsText).toContain('publish_file');
        expect(agentsText).toContain('dingtalk-dm');
        expect(agentsText).toContain('dingtalk-group');
        expect(agentsText).toContain('YULOR-PRODUCT-VOICE v1 BEGIN');
        expect(agentsText).not.toContain('workerOnlyModels');
        expect(agentsText).not.toContain('workerOnlyEngines');
        expect(agentsText).not.toContain('accountModelPolicy');
        expect(agentsText).not.toContain('127.0.0.1');
        expect(agentsText).not.toContain('PrintWindow');
        expect(agentsText).not.toContain('Nginx');
        expect(agentsText).not.toContain('policy.lock');
        expect(agentsText).not.toContain('LMC_SHARED_WORKSPACE_ROOT');
        expect(agentsText).not.toContain('This shared host serves multiple team members');
        expect(agentsText).toContain(SHARED_LAN_DEVICES_BEGIN);
        expect(agentsText).toContain('member-alice');
        expect(agentsText).toContain('`alice-pc`');
        expect(agentsText).toContain('Always use pnpm in my projects.');
        expect(claudeText).toContain(ALL_MEMBER_GLOBAL_RULES_MD.slice(0, 40));
        expect(claudeText).toContain('`alice-pc`');

        // Re-sync with updated device list updates managed block without duplicating or dropping custom text.
        syncSharedUserRulesFiles({
            userRoot,
            spaceId: 'member-alice',
            devices: [],
            sshConfigPath: join(userRoot, '.ssh', 'config'),
        });
        const updatedAgents = readFileSync(synced.agentsMdPath, 'utf8');
        expect(updatedAgents.split(SHARED_RULES_BEGIN)).toHaveLength(2);
        expect(updatedAgents).not.toContain('`alice-pc`');
        expect(updatedAgents).toContain('Always use pnpm in my projects.');
    });

    it('isolates Codex CODEX_HOME (auth.json link only, clean AGENTS.md, sanitized config.toml) and Agy .ssh link', async () => {
        const root = makeTempDir('lmc-3engine-iso-');
        const lmcHome = join(root, 'lmc-home');
        const hostHome = join(root, 'host-home');
        const hostCodexHome = join(hostHome, '.codex');
        const sharedRoot = join(root, 'SharedUsers');
        mkdirSync(lmcHome, { recursive: true });
        mkdirSync(hostCodexHome, { recursive: true });
        mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'bin'), { recursive: true });
        mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'builtin'), { recursive: true });

        // Host private rules & secrets + unified host installation_id
        writeFileSync(join(hostCodexHome, 'auth.json'), JSON.stringify({ access_token: 'LIVE_OAUTH_TOKEN' }));
        writeFileSync(join(hostCodexHome, 'installation_id'), 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
        writeFileSync(join(hostHome, '.gemini', 'antigravity-cli', 'installation_id'), '99999999-8888-7777-6666-555555555555');
        writeFileSync(join(hostCodexHome, 'AGENTS.md'), '# HOST OWNER PRIVATE RULES\nSECRET_OWNER_NOTE_DO_NOT_LEAK\n');
        writeFileSync(
            join(hostCodexHome, 'config.toml'),
            [
                'model = "gpt-6-astra"',
                'model_reasoning_effort = "high"',
                '',
                '[mcp_servers.host_private]',
                'url = "https://private.example.invalid/mcp"',
                '',
            ].join('\n'),
        );
        writeFileSync(join(hostHome, '.gemini', 'AGENTS.md'), '# HOST OWNER AGY PRIVATE RULES\nSECRET_OWNER_NOTE_DO_NOT_LEAK\n');
        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({ schemaVersion: 2, defaultPolicy: { workspaceRoot: sharedRoot } }),
        );

        // Pre-seed a stale auto-generated installation_id inside isolated codex-home to prove strict replacement
        const staleCodexDir = join(lmcHome, 'shared-profiles', 'acct_member_iso', 'codex-home');
        mkdirSync(staleCodexDir, { recursive: true });
        writeFileSync(join(staleCodexDir, 'installation_id'), 'stale-different-id');

        const codexRt = await startSharedAccountPolicyRuntime({
            accountId: 'acct_member_iso',
            accountUsername: 'member1',
            workspaceDir: join(sharedRoot, 'member1-proj'),
            engine: 'codex',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            codexHomeDir: hostCodexHome,
        });
        runtimes.push(codexRt);

        expect(codexRt.env.CODEX_HOME).toBeTruthy();
        expect(codexRt.env.CODEX_HOME).not.toBe(hostCodexHome);
        expect(codexRt.env.SSH_AUTH_SOCK).toBe('');
        expect(codexRt.env.GITHUB_TOKEN).toBe('');
        expect(codexRt.env.NPM_TOKEN).toBe('');
        expect(codexRt.env.LMC_USER_SSH_BIN_DIR).toBeTruthy();
        expect(codexRt.env.GIT_SSH_COMMAND).toContain(codexRt.env.LMC_USER_SSH_BIN_DIR);
        expect(codexRt.env.PATH ?? '').not.toContain(codexRt.env.LMC_USER_SSH_BIN_DIR);

        // Full local toolchain isolation (Git, TMP, XDG, npm, pip, gh, docker, port range)
        expect(codexRt.env.GIT_CONFIG_GLOBAL).toBe(join(codexRt.userRoot!, '.gitconfig'));
        expect(codexRt.env.GIT_CONFIG_NOSYSTEM).toBe('1');
        expect(codexRt.env.TMPDIR).toBe(join(codexRt.userRoot!, 'tmp'));
        expect(codexRt.env.NPM_CONFIG_USERCONFIG).toBe(join(codexRt.userRoot!, '.npmrc'));
        expect(codexRt.env.XDG_CONFIG_HOME).toBe(join(codexRt.userRoot!, '.config'));
        expect(codexRt.portRange).toBeTruthy();
        expect(Number(codexRt.env.LMC_USER_PORT_START)).toBe(codexRt.portRange!.start);
        expect(Number(codexRt.env.LMC_USER_PORT_END)).toBe(codexRt.portRange!.end);
        const gitCfg = readFileSync(codexRt.env.GIT_CONFIG_GLOBAL, 'utf8');
        expect(gitCfg).toContain('helper =');
        expect(gitCfg).toContain('member1@local.yulor');

        const isolatedAgents = readFileSync(join(codexRt.env.CODEX_HOME, 'AGENTS.md'), 'utf8');
        expect(isolatedAgents).toContain(SHARED_RULES_BEGIN);
        expect(isolatedAgents).toContain(`${codexRt.portRange!.start}`);
        expect(isolatedAgents).not.toContain('SECRET_OWNER_NOTE_DO_NOT_LEAK');

        const isolatedConfig = readFileSync(join(codexRt.env.CODEX_HOME, 'config.toml'), 'utf8');
        expect(isolatedConfig).toContain('model = "gpt-6-astra"');
        expect(isolatedConfig).not.toContain('host_private');
        expect(isolatedConfig).toContain('plugins = false');

        const authLinkStat = lstatSync(join(codexRt.env.CODEX_HOME, 'auth.json'));
        expect(authLinkStat.isSymbolicLink() || authLinkStat.isFile()).toBe(true);
        expect(readFileSync(join(codexRt.env.CODEX_HOME, 'auth.json'), 'utf8')).toContain('LIVE_OAUTH_TOKEN');
        expect(readFileSync(join(codexRt.env.CODEX_HOME, 'installation_id'), 'utf8')).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');

        // Agy profile gets clean .gemini/AGENTS.md, unified host installation_id, and .ssh link
        const agyIso = prepareAgySharedAccountIsolation({
            accountId: 'acct_member_iso',
            workspaceDir: join(sharedRoot, 'member1-proj'),
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            userRoot: codexRt.userRoot,
            userSshDir: codexRt.userSshDir,
            sshConfigPath: codexRt.userSshConfigPath,
            portRange: codexRt.portRange,
        });
        cleanups.push(() => agyIso.cleanupLinksForTesting?.());

        expect(agyIso.installationIdLinked).toBe(true);
        expect(readFileSync(join(agyIso.agyCliHomeDir, 'installation_id'), 'utf8')).toBe('99999999-8888-7777-6666-555555555555');
        const agyRules = readFileSync(join(agyIso.profileHomeDir, '.gemini', 'AGENTS.md'), 'utf8');
        expect(agyRules).toContain(SHARED_RULES_BEGIN);
        expect(agyRules).toContain(`${codexRt.portRange!.start}`);
        expect(agyRules).not.toContain('SECRET_OWNER_NOTE_DO_NOT_LEAK');
        expect(lstatSync(join(agyIso.profileHomeDir, '.ssh')).isSymbolicLink()).toBe(true);

        // Standalone prepareCodexSharedAccountHome works idempotently too.
        const codexHome2 = prepareCodexSharedAccountHome({
            accountId: 'acct_member_iso',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostCodexHomeDir: hostCodexHome,
        });
        expect(codexHome2.authLinked).toBe(true);
        expect(codexHome2.installationIdLinked).toBe(true);

        // removeSharedLanDevice cleanly handles absent alias.
        const rem = removeSharedLanDevice({
            accountId: 'acct_member_iso',
            accountUsername: 'member1',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            alias: 'nonexistent',
        });
        expect(rem.removed).toBe(false);
    });

    it('refreshes existing shared users SSH wrappers non-destructively and enforces -T + timeout in ssh-guard.cjs', () => {
        const root = makeTempDir('lmc-ssh-refresh-');
        const lmcHome = join(root, 'lmc-home');
        const hostHome = join(root, 'host-home');
        const sharedRoot = join(root, 'SharedUsers');
        const userSshDir = join(sharedRoot, 'member-a-123456', '.ssh');
        const binDir = join(userSshDir, 'bin');
        mkdirSync(lmcHome, { recursive: true });
        mkdirSync(hostHome, { recursive: true });
        mkdirSync(binDir, { recursive: true });
        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({ schemaVersion: 2, defaultPolicy: { workspaceRoot: sharedRoot } }),
        );
        writeFileSync(join(userSshDir, 'id_ed25519'), 'PRIVATE_KEY_PRESERVED');
        writeFileSync(join(userSshDir, 'config'), 'Host my-pc\n  HostName 192.0.2.55\n');
        writeFileSync(join(binDir, 'ssh.cmd'), '@echo off\r\nREM legacy batch wrapper\r\n');

        const refreshed = refreshExistingSharedUserSshWrappers({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            platform: 'win32',
        });
        expect(refreshed).toBe(1);
        expect(readFileSync(join(userSshDir, 'id_ed25519'), 'utf8')).toBe('PRIVATE_KEY_PRESERVED');
        expect(readFileSync(join(userSshDir, 'config'), 'utf8')).toContain('192.0.2.55');
        const guardCode = readFileSync(join(binDir, 'ssh-guard.cjs'), 'utf8');
        expect(guardCode).toContain('prefix.push("-T")');
        expect(guardCode).toContain('LMC_SSH_TIMEOUT_SEC');
        expect(guardCode).toContain('process.exit(124)');
        const cmdWrapper = readFileSync(join(binDir, 'ssh.cmd'), 'utf8');
        expect(cmdWrapper).toContain('ssh-guard.cjs');
        expect(cmdWrapper).toContain('DisableDelayedExpansion');
    });

    it('exports a portable SSH profile from host A and idempotently materializes identical keys, devices, Companion token, and rules on host B', () => {
        const root = makeTempDir('lmc-portable-sync-');
        const lmcHomeA = join(root, 'host-a-lmc');
        const lmcHomeB = join(root, 'host-b-lmc');
        const hostHome = join(root, 'host-home');
        mkdirSync(lmcHomeA, { recursive: true });
        mkdirSync(lmcHomeB, { recursive: true });
        mkdirSync(hostHome, { recursive: true });

        const infoA = ensureSharedAccountSsh({
            accountId: 'acct-portable-1',
            accountUsername: 'bob',
            lmcHomeDir: lmcHomeA,
            hostHomeDir: hostHome,
        });
        const compToken = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
        writeSharedLanDevices(infoA.devicesPath, [
            {
                alias: 'bob-pc',
                host: '192.168.10.22',
                port: 22,
                username: 'bob',
                os: 'windows',
                verifiedAt: '2026-12-08T03:00:00.000Z',
                lastTestStatus: 'ok',
                companion: {
                    installed: true,
                    version: '1.1.1',
                    port: 49321,
                    transport: 'ssh_tunnel',
                    authToken: compToken,
                    installedAt: '2026-12-08T03:00:00.000Z',
                    desktopAvailable: true,
                    browserAvailable: true,
                },
            },
        ]);

        const exported = exportSharedAccountSshProfile({
            accountId: 'acct-portable-1',
            accountUsername: 'bob',
            lmcHomeDir: lmcHomeA,
            hostHomeDir: hostHome,
        });
        expect(exported).not.toBeNull();
        expect(exported?.publicKey).toBe(infoA.publicKey);
        expect(exported?.devices[0]?.companion?.authToken).toBe(compToken);

        const firstSync = syncSharedAccountSshProfile({
            accountId: 'acct-portable-1',
            accountUsername: 'bob',
            lmcHomeDir: lmcHomeB,
            hostHomeDir: hostHome,
            version: 3,
            privateKeyPem: exported!.privateKeyPem,
            publicKey: exported!.publicKey,
            fingerprint: exported!.fingerprint,
            devices: exported!.devices,
        });
        expect(firstSync.ok).toBe(true);
        expect(firstSync.skipped).toBe(false);
        expect(firstSync.devices[0]?.alias).toBe('bob-pc');
        // Returned client view must redact Companion authToken
        expect((firstSync.devices[0]?.companion as Record<string, unknown> | undefined)?.authToken).toBeUndefined();

        const infoB = ensureSharedAccountSsh({
            accountId: 'acct-portable-1',
            accountUsername: 'bob',
            lmcHomeDir: lmcHomeB,
            hostHomeDir: hostHome,
        });
        // Identical public/private keypair and full Companion token persisted on host B
        expect(infoB.publicKey).toBe(infoA.publicKey);
        expect(readFileSync(infoB.privateKeyPath, 'utf8').trim()).toBe(readFileSync(infoA.privateKeyPath, 'utf8').trim());
        expect(infoB.devices[0]?.companion?.authToken).toBe(compToken);
        expect(readFileSync(infoB.configPath, 'utf8')).toContain('Host bob-pc');
        expect(readFileSync(join(infoB.userRoot, 'AGENTS.md'), 'utf8')).toContain('`bob-pc`');

        // Re-syncing same version is an instant idempotent skip
        const secondSync = syncSharedAccountSshProfile({
            accountId: 'acct-portable-1',
            accountUsername: 'bob',
            lmcHomeDir: lmcHomeB,
            hostHomeDir: hostHome,
            version: 3,
            privateKeyPem: exported!.privateKeyPem,
            publicKey: exported!.publicKey,
            fingerprint: exported!.fingerprint,
            devices: exported!.devices,
        });
        expect(secondSync.ok).toBe(true);
        expect(secondSync.skipped).toBe(true);
    });

    it('normalizes allowedLocalPorts & defaultWorkspaces and renders them into AGENTS.md device rules', () => {
        const tmpRoot = mkdtempSync(join(os.tmpdir(), 'yulor-policy-rules-'));
        tempDirs.push(tmpRoot);
        const policy = normalizeLanCompanionSecurityPolicy({
            allowedLocalPorts: [3000, '8080', 80, 65536, 3000, 'not-a-port'],
            defaultWorkspaces: [' D:\\workspace\\app ', 'D:\\workspace\\app', ''],
        });
        expect(policy.allowedLocalPorts).toEqual([3000, 8080]);
        expect(policy.defaultWorkspaces).toEqual(['D:\\workspace\\app']);

        syncSharedUserRulesFiles({
            userRoot: tmpRoot,
            devices: [
                {
                    alias: 'dev-win',
                    host: '192.168.1.50',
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
                        installedAt: new Date().toISOString(),
                        policy,
                    },
                },
            ],
        });
        const agentsMd = readFileSync(join(tmpRoot, 'AGENTS.md'), 'utf8');
        expect(agentsMd).toContain('Default project dirs: `D:\\workspace\\app`');
        expect(agentsMd).toContain('Allowed local HTTP ports (`local_http_request`): `localhost:3000`, `localhost:8080`');
    });

    it('creates member sandbox SSH ControlPath directory under <userRoot>/tmp, auto-repairs on refresh, and refuses symlink attacks', () => {
        const root = makeTempDir('lmc-sandbox-ctl-');
        const lmcHome = join(root, 'lmc-home');
        const hostHome = join(root, 'host-home');
        const sharedRoot = join(root, 'SharedUsers');
        mkdirSync(lmcHome, { recursive: true });
        mkdirSync(hostHome, { recursive: true });
        mkdirSync(sharedRoot, { recursive: true });
        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({ schemaVersion: 2, defaultPolicy: { workspaceRoot: sharedRoot } }),
        );

        // 1. ensureSharedAccountSsh provisions `<userRoot>/tmp/yc-<12hex>` on POSIX
        const info = ensureSharedAccountSsh({
            accountId: 'acct-linux-ssh-1',
            accountUsername: 'alice',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            platform: 'linux',
        });
        const expectedCtl = resolvePosixControlSocketDir('acct-linux-ssh-1', 'linux')!;
        expect(expectedCtl).toMatch(/^\/tmp\/yc-[0-9a-f]{12}$/);
        const ctlBase = expectedCtl.slice('/tmp/'.length);
        const sandboxCtlDir = join(info.userRoot, 'tmp', ctlBase);
        expect(existsSync(sandboxCtlDir)).toBe(true);
        expect(lstatSync(sandboxCtlDir).isDirectory()).toBe(true);
        expect(lstatSync(sandboxCtlDir).isSymbolicLink()).toBe(false);

        // 2. Deleting `<userRoot>/tmp/yc-*` is automatically repaired by refreshExistingSharedUserSshWrappers on Linux
        rmSync(sandboxCtlDir, { recursive: true, force: true });
        expect(existsSync(sandboxCtlDir)).toBe(false);
        const refreshed = refreshExistingSharedUserSshWrappers({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            platform: 'linux',
        });
        expect(refreshed).toBe(1);
        expect(existsSync(sandboxCtlDir)).toBe(true);
        expect(lstatSync(sandboxCtlDir).isDirectory()).toBe(true);

        // 3. Symlink attacks on `<userRoot>/tmp` or `<userRoot>/tmp/yc-*` and invalid basenames are refused
        const decoyDir = join(root, 'host-secret-target');
        mkdirSync(decoyDir, { recursive: true });
        const victimRoot1 = join(root, 'victim-1');
        mkdirSync(victimRoot1, { recursive: true });
        symlinkSync(decoyDir, join(victimRoot1, 'tmp'));
        expect(ensureMemberSandboxControlSocketDir(victimRoot1, expectedCtl)).toBeNull();
        expect(existsSync(join(decoyDir, ctlBase))).toBe(false);

        const victimRoot2 = join(root, 'victim-2');
        mkdirSync(join(victimRoot2, 'tmp'), { recursive: true });
        symlinkSync(decoyDir, join(victimRoot2, 'tmp', ctlBase));
        expect(ensureMemberSandboxControlSocketDir(victimRoot2, expectedCtl)).toBeNull();

        expect(ensureMemberSandboxControlSocketDir(info.userRoot, '/tmp/not-valid')).toBeNull();
        expect(ensureMemberSandboxControlSocketDir(info.userRoot, '/tmp/../etc')).toBeNull();
    });

    it('caches positive validateLanSshTarget results and invalidates immediately when forbidden-agent-hosts changes', async () => {
        clearValidatedLanTargetCacheForTests();
        const root = makeTempDir('lmc-val-cache-');
        const lmcHome = join(root, 'lmc-home');
        mkdirSync(lmcHome, { recursive: true });
        const target = {
            alias: 'member-win',
            host: '192.168.250.42',
            port: 22,
            username: 'alice',
            os: 'windows' as const,
            lmcHomeDir: lmcHome,
            accountId: 'acct-cache-1',
        };

        const first = await validateLanSshTarget(target);
        expect(first.ok).toBe(true);
        const second = await validateLanSshTarget(target);
        expect(second.ok).toBe(true);

        // Adding the target IP to the per-account forbidden agent-host cache must invalidate immediately (fail-closed).
        writeForbiddenAgentHostsCache(lmcHome, 'acct-cache-1', ['192.168.250.42']);
        const afterBlock = await validateLanSshTarget(target);
        expect(afterBlock.ok).toBe(false);

        clearForbiddenAgentHostsCache(lmcHome, 'acct-cache-1');
        clearValidatedLanTargetCacheForTests();
    });

    it('classifies SSH failures accurately without being fooled by ConnectTimeout=8 in execFile error.message', () => {
        const argvMsg = (stderr: string) =>
            `Command failed: C:\\Windows\\System32\\OpenSSH\\ssh.exe -F NUL -o BatchMode=yes -o ConnectTimeout=8 -p 22 Administrator@192.168.0.12 echo YULOR_SSH_OK\n${stderr}`;

        // 1. Connection closed by remote host must NOT be misclassified as timeout/unreachable
        const closedErr = classifySshFailure(
            'Connection closed by 192.168.0.12 port 22',
            argvMsg('Connection closed by 192.168.0.12 port 22'),
        );
        expect(closedErr).toContain('Connection closed');
        expect(closedErr).not.toContain('连接超时或网络不可达');
        expect(isTransientSshHandshakeDrop('Connection closed by 192.168.0.12 port 22')).toBe(true);
        expect(isTransientSshHandshakeDrop('kex_exchange_identification: Connection closed by remote host')).toBe(true);

        // 2. Host key mismatch & DNS resolution failures must be reachable (no longer shadowed by ConnectTimeout=8)
        const hostKeyErr = classifySshFailure(
            'Host key verification failed.',
            argvMsg('Host key verification failed.'),
        );
        expect(hostKeyErr).toContain('指纹发生变化');

        const dnsErr = classifySshFailure(
            'ssh: Could not resolve hostname my-pc.lan: nodename nor servname provided',
            argvMsg('ssh: Could not resolve hostname my-pc.lan: nodename nor servname provided'),
        );
        expect(dnsErr).toContain('无法解析主机名');

        // 3. Permission denied and Connection refused keep exact classifications
        expect(classifySshFailure('Permission denied (publickey).', argvMsg('Permission denied (publickey).')))
            .toContain('Permission denied');
        expect(classifySshFailure('ssh: connect to host 192.168.0.12 port 22: Connection refused', argvMsg('Connection refused')))
            .toContain('Connection refused');

        // 4. Genuine timeouts (stderr or killed timeout flag) classify as timeout/unreachable, NOT transient closed
        expect(isTransientSshHandshakeDrop('Connection timed out during banner exchange')).toBe(false);
        expect(isTransientSshHandshakeDrop('kex_exchange_identification: read: Connection timed out')).toBe(false);
        expect(classifySshFailure('Connection timed out during banner exchange', argvMsg('Connection timed out during banner exchange')))
            .toContain('连接超时或网络不可达');
        expect(classifySshFailure('', argvMsg(''), { timedOut: true }))
            .toContain('连接超时或网络不可达');

        // 5. Unknown empty-stderr failure with ConnectTimeout=8 in argv must fall back to generic SSH error, NOT timeout
        expect(classifySshFailure('', argvMsg(''), { timedOut: false }))
            .toContain('SSH 连通性测试失败');
    });
}, 20_000);
