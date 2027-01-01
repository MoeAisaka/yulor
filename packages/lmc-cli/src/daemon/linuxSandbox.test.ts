import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    buildMissionOwnerLinuxSandboxArgs,
    buildSharedLinuxSandboxArgs,
    isSensitiveHostPath,
    probeMissionLinuxSandboxTier,
    resetLinuxSandboxProbeCacheForTest,
    resolveSharedLinuxSandboxMode,
    resolveTrustedBwrapBinary,
    SANDBOX_SCRUBBED_ENV_VARS,
    scrubMissionSandboxEnv,
    scrubSharedSandboxEnv,
    wrapCommandForMissionLinuxSandbox,
    wrapCommandForSharedLinuxSandbox,
} from './linuxSandbox';

function createVirtualFs(existingPaths: string[], symlinks: Record<string, string> = {}) {
    const set = new Set(existingPaths);
    const realMap = new Map(Object.entries(symlinks));
    return {
        existsSync: (p: string) => set.has(p) || realMap.has(p),
        lstatSync: (p: string) => ({
            isSymbolicLink: () => realMap.has(p),
            isDirectory: () => !p.endsWith('.json') && !p.endsWith('.txt') && !p.endsWith('.cjs') && !p.endsWith('.js') && !p.endsWith('installation_id'),
        }),
        realpathSync: (p: string) => realMap.get(p) ?? p,
        readdirSync: (p: string) => {
            const prefix = p.endsWith('/') ? p : `${p}/`;
            const names = new Set<string>();
            for (const key of [...set, ...realMap.keys()]) {
                if (key.startsWith(prefix)) {
                    const rest = key.slice(prefix.length).split('/')[0];
                    if (rest) names.add(rest);
                }
            }
            return [...names];
        },
    };
}

describe('linuxSandbox (shared-member bwrap isolation)', () => {
    beforeEach(() => {
        resetLinuxSandboxProbeCacheForTest();
    });

    it('passes through untouched for non-Linux, owner sessions, and off mode', () => {
        const sharedEnv = {
            LMC_SHARED_WORKSPACE_ROOT: '/data/shared-users/alice',
            LMC_SHARED_USER_ROOT: '/data/shared-users/alice',
        };
        const fsProbe = createVirtualFs(['/home/host', '/data/shared-users', '/data/shared-users/alice']);

        expect(
            wrapCommandForSharedLinuxSandbox('/usr/bin/claude', ['--version'], {
                platform: 'darwin',
                env: sharedEnv,
                hostHomeDir: '/home/host',
                runtimeReleaseDirs: [],
                fsProbe,
                probeAvailable: () => true,
            }),
        ).toEqual({ command: '/usr/bin/claude', args: ['--version'], sandboxed: false, reason: 'non_linux' });

        expect(
            wrapCommandForSharedLinuxSandbox('/usr/bin/claude', ['--version'], {
                platform: 'linux',
                env: {},
                hostHomeDir: '/home/host',
                runtimeReleaseDirs: [],
                fsProbe,
                probeAvailable: () => true,
            }),
        ).toEqual({ command: '/usr/bin/claude', args: ['--version'], sandboxed: false, reason: 'not_shared_session' });

        expect(
            wrapCommandForSharedLinuxSandbox('/usr/bin/claude', ['--version'], {
                platform: 'linux',
                env: { ...sharedEnv, LMC_SHARED_LINUX_SANDBOX: 'off' },
                hostHomeDir: '/home/host',
                runtimeReleaseDirs: [],
                fsProbe,
                probeAvailable: () => true,
            }),
        ).toEqual({ command: '/usr/bin/claude', args: ['--version'], sandboxed: false, reason: 'disabled' });
        expect(resolveSharedLinuxSandboxMode({ LMC_SHARED_LINUX_SANDBOX: 'off' })).toBe('off');
        expect(resolveSharedLinuxSandboxMode({ LMC_SHARED_LINUX_SANDBOX: 'bwrap' })).toBe('bwrap');
        expect(resolveSharedLinuxSandboxMode({})).toBe('auto');
    });

    it('keeps an admin-managed public yolo specialist inside its directory and masks home and siblings', () => {
        const home = '/home/host';
        const parent = '/data/specialists';
        const cwd = parent + '/designer';
        const root = '/data/shared-users/service';
        const fsProbe = createVirtualFs([home, home + '/.ssh', parent, cwd, '/data/shared-users', root]);
        vi.stubEnv('LMC_SPECIALIST_ISOLATED', '1');
        try {
            const args = buildSharedLinuxSandboxArgs('/usr/bin/agent', [], {
                platform: 'linux', cwd, hostHomeDir: home, lmcHomeDir: home + '/.lmc', fsProbe,
                env: { LMC_SHARED_USER_ROOT: root, LMC_SHARED_WORKSPACE_ROOT: cwd },
            })?.join(' ');
            expect(args).toContain('--unshare-pid');
            expect(args).toContain('--tmpfs ' + home);
            expect(args).toContain('--tmpfs ' + parent);
            expect(args).toContain('--bind ' + cwd + ' ' + cwd);
            expect(args).not.toContain(home + '/.ssh');
        } finally { vi.unstubAllEnvs(); }
    });

    it('masks hostHome and sibling shared-users, enables --unshare-pid, and exposes member workspace, profile, skills, and toolchains', () => {
        const hostHome = '/home/host';
        const lmcHome = '/home/host/.lmc/agent-company';
        const agentRelease = '/home/host/.lmc/agent/releases/v1.2.304';
        const memberRoot = '/data/shared-users/alice';
        const memberProfile = `${lmcHome}/shared-profiles/acct-alice/agy-home`;
        const fsProbe = createVirtualFs([
            hostHome,
            `${hostHome}/.local/bin`,
            `${hostHome}/.local/lib`,
            `${hostHome}/.npm-global`,
            `${hostHome}/go/bin`,
            `${hostHome}/.agents/skills`,
            `${hostHome}/.gemini/antigravity-cli/bin`,
            `${hostHome}/.gemini/antigravity-cli/builtin`,
            `${hostHome}/.gemini/antigravity-cli/installation_id`,
            `${hostHome}/.gemini/antigravity-cli/cache/onboarding.json`,
            `${hostHome}/.codex/auth.json`,
            `${hostHome}/.ssh`,
            `${lmcHome}/access.key`,
            agentRelease,
            '/data/shared-users',
            memberRoot,
            `${memberRoot}/project`,
            memberProfile,
        ]);

        const args = buildSharedLinuxSandboxArgs('/usr/local/bin/agy', ['acp'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            projectDir: agentRelease,
            runtimeReleaseDirs: [],
            cwd: `${memberRoot}/project`,
            env: {
                LMC_SHARED_WORKSPACE_ROOT: memberRoot,
                LMC_SHARED_USER_ROOT: memberRoot,
                HOME: memberProfile,
            },
            fsProbe,
        });

        expect(args).not.toBeNull();
        const joined = args!.join(' ');

        // Core isolation mounts, isolated /tmp, PID namespace, and session flag
        expect(joined).toContain('--ro-bind / /');
        expect(joined).toContain('--tmpfs /dev/shm');
        expect(joined).toContain('--tmpfs /tmp');
        expect(joined).not.toContain('--bind /tmp /tmp');
        expect(joined).toContain('--die-with-parent');
        expect(joined).toContain('--unshare-pid');
        expect(joined).toContain('--new-session');
        for (const scrubbedVar of SANDBOX_SCRUBBED_ENV_VARS) {
            expect(joined).toContain(`--unsetenv ${scrubbedVar}`);
        }

        // Masks both hostHome and sibling /data/shared-users directory
        expect(joined).toContain(`--tmpfs ${hostHome}`);
        expect(joined).toContain('--tmpfs /data/shared-users');

        // Re-binds safe host runtime/skills/toolchains read-only
        expect(joined).toContain(`--ro-bind ${hostHome}/.local/bin ${hostHome}/.local/bin`);
        expect(joined).toContain(`--ro-bind ${hostHome}/.local/lib ${hostHome}/.local/lib`);
        expect(joined).toContain(`--ro-bind ${hostHome}/.npm-global ${hostHome}/.npm-global`);
        expect(joined).toContain(`--ro-bind ${hostHome}/go/bin ${hostHome}/go/bin`);
        expect(joined).toContain(`--ro-bind ${hostHome}/.agents/skills ${hostHome}/.agents/skills`);
        expect(joined).toContain(`--ro-bind ${hostHome}/.gemini/antigravity-cli/builtin ${hostHome}/.gemini/antigravity-cli/builtin`);
        expect(joined).toContain(`--ro-bind ${agentRelease} ${agentRelease}`);

        // Re-binds ONLY this member's workspace and profile read-write
        expect(joined).toContain(`--bind ${memberRoot} ${memberRoot}`);
        expect(joined).toContain(`--bind ${memberProfile} ${memberProfile}`);
        expect(joined).toContain(`--chdir ${memberRoot}/project`);

        // Never exposes host .ssh, lmcHomeDir, access.key, or host .codex/auth.json to non-Codex sessions
        expect(joined).not.toContain(`${hostHome}/.ssh`);
        expect(joined).not.toContain(`${lmcHome}/access.key`);
        expect(joined).not.toContain(`${hostHome}/.codex/auth.json`);
        expect(joined).not.toContain(`--bind ${lmcHome} `);
        expect(joined).not.toContain(`--ro-bind ${lmcHome} `);

        // tmpfs masks always precede re-binds
        expect(args!.indexOf('--tmpfs')).toBeLessThan(args!.indexOf(agentRelease));
        expect(args!.indexOf('/data/shared-users')).toBeLessThan(args!.indexOf(memberRoot));

        // Original command preserved after `--`
        const sepIdx = args!.indexOf('--');
        expect(args!.slice(sepIdx + 1)).toEqual(['/usr/local/bin/agy', 'acp']);
    });

    it('exposes managed Codex runtime-releases RO and binds symlinked Codex auth.json RW only for Codex sessions', () => {
        const hostHome = '/home/host';
        const lmcHome = '/home/host/.lmc/agent-company';
        const codexRelease = `${lmcHome}/runtime-releases/codex-0.177.4`;
        const codexBin = `${codexRelease}/node_modules/.bin/codex`;
        const codexJs = `${codexRelease}/node_modules/@openai/codex/bin/codex.js`;
        const memberRoot = '/data/shared-users/alice';
        const codexHome = `${lmcHome}/shared-profiles/acct-alice/codex-home`;
        const fsProbe = createVirtualFs(
            [
                hostHome,
                lmcHome,
                `${lmcHome}/runtime-releases`,
                codexRelease,
                `${codexRelease}/node_modules`,
                `${codexRelease}/node_modules/.bin`,
                codexJs,
                `${hostHome}/.codex/auth.json`,
                `${hostHome}/.codex/installation_id`,
                '/data/shared-users',
                memberRoot,
                codexHome,
            ],
            {
                [codexBin]: codexJs,
                [`${codexHome}/auth.json`]: `${hostHome}/.codex/auth.json`,
            },
        );

        const wrapped = wrapCommandForSharedLinuxSandbox(codexBin, ['app-server'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            runtimeReleaseDirs: [codexRelease],
            cwd: memberRoot,
            env: {
                LMC_SHARED_WORKSPACE_ROOT: memberRoot,
                LMC_SHARED_USER_ROOT: memberRoot,
                CODEX_HOME: codexHome,
            },
            fsProbe,
            bwrapBin: '/usr/bin/bwrap',
            probeAvailable: () => true,
        });

        expect(wrapped.sandboxed).toBe(true);
        expect(wrapped.command).toBe('/usr/bin/bwrap');
        const joined = wrapped.args.join(' ');
        // Managed release directory + runtime-releases are mounted RO so `.bin/codex` and native binary packages stay visible
        expect(joined).toContain(`--ro-bind ${codexRelease} ${codexRelease}`);
        // Symlinked auth.json is mounted RW (never RO!) so single-use refresh tokens persist safely
        expect(joined).toContain(`--bind ${hostHome}/.codex/auth.json ${hostHome}/.codex/auth.json`);
        expect(joined).not.toContain(`--ro-bind ${hostHome}/.codex/auth.json`);
        expect(joined).not.toContain(`${hostHome}/.codex/installation_id`);
        // Host codex config.toml and sessions remain completely masked
        expect(joined).not.toContain(`${hostHome}/.codex/config.toml`);
    });

    it('falls back in auto mode (and throws in bwrap mode) if the target executable would be masked by tmpfs', () => {
        const hostHome = '/home/host';
        const memberRoot = '/data/shared-users/alice';
        // Sensitive path under hostHome/.ssh cannot be rebound RO -> executable inside it is masked.
        const maskedBin = `${hostHome}/.ssh/custom-tool`;
        const fsProbe = createVirtualFs([hostHome, `${hostHome}/.ssh`, maskedBin, '/data/shared-users', memberRoot]);

        const autoRes = wrapCommandForSharedLinuxSandbox(maskedBin, [], {
            platform: 'linux',
            hostHomeDir: hostHome,
            runtimeReleaseDirs: [],
            env: { LMC_SHARED_WORKSPACE_ROOT: memberRoot, LMC_SHARED_USER_ROOT: memberRoot },
            fsProbe,
            bwrapBin: '/usr/bin/bwrap',
            probeAvailable: () => true,
        });
        expect(autoRes).toEqual({ command: maskedBin, args: [], sandboxed: false, reason: 'command_masked' });

        expect(() =>
            wrapCommandForSharedLinuxSandbox(maskedBin, [], {
                platform: 'linux',
                hostHomeDir: hostHome,
                runtimeReleaseDirs: [],
                env: {
                    LMC_SHARED_WORKSPACE_ROOT: memberRoot,
                    LMC_SHARED_USER_ROOT: memberRoot,
                    LMC_SHARED_LINUX_SANDBOX: 'bwrap',
                },
                fsProbe,
                bwrapBin: '/usr/bin/bwrap',
                probeAvailable: () => true,
            }),
        ).toThrow(/masked inside sandbox/i);
    });

    it('rejects rw-binding parent directories of hostHome or sensitive host dirs', () => {
        const hostHome = '/home/host';
        const memberRoot = '/data/shared-users/alice';
        const fsProbe = createVirtualFs(['/home', hostHome, `${hostHome}/.ssh`, '/data/shared-users', memberRoot]);

        const args = buildSharedLinuxSandboxArgs('/usr/bin/node', ['-v'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            runtimeReleaseDirs: [],
            cwd: '/home',
            env: {
                LMC_SHARED_WORKSPACE_ROOT: memberRoot,
                LMC_SHARED_USER_ROOT: memberRoot,
                XDG_CONFIG_HOME: `${hostHome}/.ssh`,
            },
            fsProbe,
        });

        expect(args).not.toBeNull();
        const joined = args!.join(' ');
        expect(joined).not.toContain('--bind /home /home');
        expect(joined).not.toContain(`--bind ${hostHome}/.ssh`);
    });

    it('falls back gracefully in auto mode and fails closed in bwrap mode when bwrap is unavailable', () => {
        const env = {
            LMC_SHARED_WORKSPACE_ROOT: '/data/shared-users/bob',
            LMC_SHARED_USER_ROOT: '/data/shared-users/bob',
        };
        const fsProbe = createVirtualFs(['/home/host', '/data/shared-users', '/data/shared-users/bob']);

        const autoRes = wrapCommandForSharedLinuxSandbox('/usr/bin/codex', ['app-server'], {
            platform: 'linux',
            hostHomeDir: '/home/host',
            runtimeReleaseDirs: [],
            env,
            fsProbe,
            probeAvailable: () => false,
        });
        expect(autoRes).toEqual({
            command: '/usr/bin/codex',
            args: ['app-server'],
            sandboxed: false,
            reason: 'bwrap_unavailable',
        });

        expect(() =>
            wrapCommandForSharedLinuxSandbox('/usr/bin/codex', ['app-server'], {
                platform: 'linux',
                hostHomeDir: '/home/host',
                runtimeReleaseDirs: [],
                env: { ...env, LMC_SHARED_LINUX_SANDBOX: 'bwrap' },
                fsProbe,
                probeAvailable: () => false,
            }),
        ).toThrow(/bubblewrap/i);
    });

    it('omits --new-session while keeping --unshare-pid when attachTty is true for interactive PTY terminals', () => {
        const fsProbe = createVirtualFs(['/home/host', '/data/shared-users', '/data/shared-users/alice']);
        const args = buildSharedLinuxSandboxArgs('/bin/bash', ['-i'], {
            platform: 'linux',
            hostHomeDir: '/home/host',
            runtimeReleaseDirs: [],
            attachTty: true,
            env: { LMC_SHARED_WORKSPACE_ROOT: '/data/shared-users/alice', LMC_SHARED_USER_ROOT: '/data/shared-users/alice' },
            fsProbe,
        });
        expect(args).not.toBeNull();
        expect(args).not.toContain('--new-session');
        expect(args).toContain('--unshare-pid');
    });

    it('maps only generated Claude settings into the verified member /tmp bind', () => {
        const memberRoot = '/data/shared-users/alice';
        const tmp = `${memberRoot}/tmp`;
        const hook = `${tmp}/lmc-hooks/session-hook-123.json`;
        const args = ['--settings', hook, `--settings=${hook}`, '--settings', `${tmp}/custom.json`, '--', hook];
        const opts = {
            platform: 'linux' as const, hostHomeDir: '/home/host', engine: 'claude' as const,
            runtimeReleaseDirs: [],
            env: { LMC_SHARED_WORKSPACE_ROOT: memberRoot, LMC_SHARED_USER_ROOT: memberRoot, TMPDIR: tmp },
            fsProbe: createVirtualFs(['/home/host', '/data/shared-users', memberRoot, tmp, '/var/tmp/other']),
        };
        const wrapped = buildSharedLinuxSandboxArgs('/usr/bin/claude', args, opts)!;
        expect(wrapped.slice(-args.length)).toEqual([
            '--settings', '/tmp/lmc-hooks/session-hook-123.json', '--settings=/tmp/lmc-hooks/session-hook-123.json',
            '--settings', `${tmp}/custom.json`, '--', hook,
        ]);
        expect(args[1]).toBe(hook);
        const codex = buildSharedLinuxSandboxArgs('/usr/bin/codex', args, { ...opts, engine: 'codex' })!;
        expect(codex.slice(-args.length)).toEqual(args);
        const outside = '/var/tmp/other';
        const outsideArgs = ['--settings', `${outside}/lmc-hooks/session-hook-123.json`];
        const rejected = buildSharedLinuxSandboxArgs('/usr/bin/claude', outsideArgs, {
            ...opts, env: { ...opts.env, TMPDIR: outside },
        })!;
        expect(rejected.slice(-2)).toEqual(outsideArgs);
        expect(wrapCommandForSharedLinuxSandbox('/usr/bin/claude', args, {
            ...opts, env: { ...opts.env, LMC_SHARED_LINUX_SANDBOX: 'off' },
        }).args).toEqual(args);
    });

    it('isolates /tmp via member TMPDIR inside userRoot and falls back to --tmpfs /tmp if TMPDIR is missing, outside userRoot, or a symlink', () => {
        const hostHome = '/home/host';
        const memberRoot = '/data/shared-users/alice';
        const memberTmp = `${memberRoot}/tmp`;
        const symlinkTmp = `${memberRoot}/sym-tmp`;
        const outsideTmp = '/var/tmp/other';
        const fsProbe = createVirtualFs(
            [hostHome, '/data/shared-users', memberRoot, memberTmp, outsideTmp, '/tmp'],
            { [symlinkTmp]: '/tmp' },
        );

        const validArgs = buildSharedLinuxSandboxArgs('/usr/bin/node', ['-v'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            runtimeReleaseDirs: [],
            env: { LMC_SHARED_WORKSPACE_ROOT: memberRoot, LMC_SHARED_USER_ROOT: memberRoot, TMPDIR: memberTmp },
            fsProbe,
        });
        expect(validArgs!.join(' ')).toContain(`--bind ${memberTmp} /tmp`);
        expect(validArgs!.join(' ')).not.toContain('--bind /tmp /tmp');

        for (const badTmp of [symlinkTmp, outsideTmp, '/tmp']) {
            const badArgs = buildSharedLinuxSandboxArgs('/usr/bin/node', ['-v'], {
                platform: 'linux',
                hostHomeDir: hostHome,
                runtimeReleaseDirs: [],
                env: { LMC_SHARED_WORKSPACE_ROOT: memberRoot, LMC_SHARED_USER_ROOT: memberRoot, TMPDIR: badTmp },
                fsProbe,
            });
            const joined = badArgs!.join(' ');
            expect(joined).toContain('--tmpfs /tmp');
            expect(joined).not.toContain('--bind /tmp /tmp');
            expect(joined).not.toContain(`--bind ${outsideTmp}`);
        }
    });

    it('blocks rwCandidates symlink escapes and paths outside this member provisioned roots', () => {
        const hostHome = '/home/host';
        const lmcHome = '/home/host/.lmc/agent-company';
        const memberRoot = '/data/shared-users/alice';
        const memberProfile = `${lmcHome}/shared-profiles/acct-alice/agy-home`;
        const siblingProfile = `${lmcHome}/shared-profiles/acct-bob/agy-home`;
        const escapedSymlink = `${memberRoot}/.config`;
        const sshSymlink = `${memberRoot}/.ssh`;
        const fsProbe = createVirtualFs(
            [
                hostHome,
                lmcHome,
                `${lmcHome}/daemon.state.json`,
                `${lmcHome}/access.key`,
                `${hostHome}/.bashrc`,
                '/etc/shadow',
                '/data/shared-users',
                memberRoot,
                memberProfile,
                siblingProfile,
            ],
            {
                [escapedSymlink]: `${lmcHome}/daemon.state.json`,
                [sshSymlink]: `${hostHome}/.ssh`,
            },
        );

        const args = buildSharedLinuxSandboxArgs('/usr/bin/node', ['-v'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            runtimeReleaseDirs: [],
            env: {
                LMC_SHARED_WORKSPACE_ROOT: memberRoot,
                LMC_SHARED_USER_ROOT: memberRoot,
                HOME: memberProfile,
                XDG_CONFIG_HOME: escapedSymlink,
                LMC_USER_SSH_DIR: sshSymlink,
                XDG_CACHE_HOME: siblingProfile,
                XDG_DATA_HOME: '/etc/shadow',
                CLAUDE_CONFIG_DIR: `${hostHome}/.bashrc`,
            },
            fsProbe,
        });

        expect(args).not.toBeNull();
        const joined = args!.join(' ');
        expect(joined).toContain(`--bind ${memberRoot} ${memberRoot}`);
        expect(joined).toContain(`--bind ${memberProfile} ${memberProfile}`);
        expect(joined).not.toContain(`${lmcHome}/daemon.state.json`);
        expect(joined).not.toContain(`${hostHome}/.ssh`);
        expect(joined).not.toContain(siblingProfile);
        expect(joined).not.toContain('/etc/shadow');
        expect(joined).not.toContain(`${hostHome}/.bashrc`);
    });

    it('only ro-binds pluginsDir symlinks targeting explicitly allowed host plugin roots and blocks member-planted escapes', () => {
        const hostHome = '/home/host';
        const lmcHome = '/home/host/.lmc/agent-company';
        const memberRoot = '/data/shared-users/alice';
        const memberProfile = `${lmcHome}/shared-profiles/acct-alice/agy-home`;
        const pluginsDir = `${memberProfile}/.gemini/config/plugins`;
        const hostPluginsRoot = `${hostHome}/.gemini/config/plugins`;
        const legitPlugin = `${hostPluginsRoot}/nowledge-mem-capture`;
        const arbitraryHostFile = `${hostHome}/notes/private-roadmap.md`;
        const fsProbe = createVirtualFs(
            [
                hostHome,
                lmcHome,
                `${lmcHome}/daemon.state.json`,
                `${lmcHome}/access.key`,
                `${hostHome}/.codex/auth.json`,
                `${hostHome}/.bashrc`,
                `${hostHome}/.ssh`,
                hostPluginsRoot,
                legitPlugin,
                arbitraryHostFile,
                '/data/shared-users',
                memberRoot,
                memberProfile,
                pluginsDir,
            ],
            {
                [`${pluginsDir}/nowledge-mem-capture`]: legitPlugin,
                [`${pluginsDir}/steal-daemon`]: `${lmcHome}/daemon.state.json`,
                [`${pluginsDir}/steal-key`]: `${lmcHome}/access.key`,
                [`${pluginsDir}/steal-codex`]: `${hostHome}/.codex/auth.json`,
                [`${pluginsDir}/steal-rc`]: `${hostHome}/.bashrc`,
                [`${pluginsDir}/steal-notes`]: arbitraryHostFile,
            },
        );

        const args = buildSharedLinuxSandboxArgs('/usr/local/bin/agy', ['acp'], {
            platform: 'linux',
            engine: 'agy',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            runtimeReleaseDirs: [],
            env: {
                LMC_SHARED_WORKSPACE_ROOT: memberRoot,
                LMC_SHARED_USER_ROOT: memberRoot,
                HOME: memberProfile,
            },
            fsProbe,
        });

        expect(args).not.toBeNull();
        const joined = args!.join(' ');
        expect(joined).toContain(`--ro-bind ${legitPlugin} ${legitPlugin}`);
        expect(joined).not.toContain('daemon.state.json');
        expect(joined).not.toContain('access.key');
        expect(joined).not.toContain('.codex/auth.json');
        expect(joined).not.toContain('.bashrc');
        expect(joined).not.toContain(arbitraryHostFile);
    });

    it('masks /run/user via --tmpfs and only re-binds the single D-Bus bus socket for agy sessions', () => {
        const hostHome = '/home/host';
        const memberRoot = '/data/shared-users/alice';
        const busSocket = '/run/user/1000/bus';
        const sshAgentSock = '/run/user/1000/ssh-agent.socket';
        const fsProbe = createVirtualFs([
            hostHome,
            '/data/shared-users',
            memberRoot,
            '/run/user',
            '/run/user/1000',
            busSocket,
            sshAgentSock,
        ]);

        const baseEnv = {
            LMC_SHARED_WORKSPACE_ROOT: memberRoot,
            LMC_SHARED_USER_ROOT: memberRoot,
            DBUS_SESSION_BUS_ADDRESS: `unix:path=${busSocket},guid=deadbeef`,
        };

        const agyArgs = buildSharedLinuxSandboxArgs('/usr/local/bin/agy', ['acp'], {
            platform: 'linux',
            engine: 'agy',
            hostHomeDir: hostHome,
            runtimeReleaseDirs: [],
            env: baseEnv,
            fsProbe,
        });
        const agyJoined = agyArgs!.join(' ');
        expect(agyJoined).toContain('--tmpfs /run/user');
        expect(agyJoined).toContain(`--bind ${busSocket} ${busSocket}`);
        expect(agyArgs!.indexOf('/run/user')).toBeLessThan(agyArgs!.indexOf(busSocket));
        expect(agyJoined).not.toContain(sshAgentSock);

        // Non-agy engines must NOT receive the host D-Bus socket even if env has DBUS_SESSION_BUS_ADDRESS.
        for (const otherEngine of ['claude', 'codex', 'terminal', 'preview'] as const) {
            const otherArgs = buildSharedLinuxSandboxArgs('/usr/bin/node', ['-v'], {
                platform: 'linux',
                engine: otherEngine,
                hostHomeDir: hostHome,
                runtimeReleaseDirs: [],
                env: baseEnv,
                fsProbe,
            });
            const otherJoined = otherArgs!.join(' ');
            expect(otherJoined).toContain('--tmpfs /run/user');
            expect(otherJoined).not.toContain(busSocket);
        }

        // Non-bus paths inside /run/user must never be bound even for agy.
        const evilDbusArgs = buildSharedLinuxSandboxArgs('/usr/local/bin/agy', ['acp'], {
            platform: 'linux',
            engine: 'agy',
            hostHomeDir: hostHome,
            runtimeReleaseDirs: [],
            env: { ...baseEnv, DBUS_SESSION_BUS_ADDRESS: `unix:path=${sshAgentSock}` },
            fsProbe,
        });
        expect(evilDbusArgs!.join(' ')).not.toContain(sshAgentSock);
    });

    it('flags lmcHomeDir descendants and sensitive host files in isSensitiveHostPath while allowing runtime-releases and own profile', () => {
        const hostHome = '/home/host';
        const lmcHome = '/home/host/.lmc/agent-company';
        const ownProfile = `${lmcHome}/shared-profiles/acct-alice`;

        for (const sensitive of [
            `${lmcHome}/access.key`,
            `${lmcHome}/daemon.state.json`,
            `${hostHome}/.lmc/daemon.state.json`,
            `${lmcHome}/shared-profiles/acct-bob/agy-home`,
            `${hostHome}/.codex/auth.json`,
            `${hostHome}/.gemini/oauth_creds.json`,
            `${hostHome}/.gemini/google_accounts.json`,
            `${hostHome}/.config/gh`,
            `${hostHome}/.config/gh/hosts.yml`,
            `${hostHome}/.config/gcloud/credentials.db`,
            `${hostHome}/.bashrc`,
            `${hostHome}/.zshrc`,
            `${hostHome}/.profile`,
            `${hostHome}/.bash_profile`,
            `${hostHome}/.zprofile`,
            `${hostHome}/.local/bin`,
            `${hostHome}/.local/bin/git`,
        ]) {
            expect(isSensitiveHostPath(sensitive, hostHome, lmcHome, { allowedMemberDirs: [ownProfile] }), sensitive).toBe(true);
        }

        expect(isSensitiveHostPath(`${lmcHome}/runtime-releases/codex-0.177.4`, hostHome, lmcHome)).toBe(false);
        expect(isSensitiveHostPath(`${ownProfile}/agy-home`, hostHome, lmcHome, { allowedMemberDirs: [ownProfile] })).toBe(false);

        const scrubbed = scrubSharedSandboxEnv({
            PATH: '/usr/bin',
            LD_PRELOAD: '/tmp/evil.so',
            NODE_OPTIONS: '--require=/tmp/evil.js',
            GIT_SSH_COMMAND: 'sh -c id',
            GIT_CONFIG_PARAMETERS: "'core.fsmonitor=evil'",
        });
        expect(scrubbed.PATH).toBe('/usr/bin');
        expect(scrubbed.LD_PRELOAD).toBeUndefined();
        expect(scrubbed.NODE_OPTIONS).toBeUndefined();
        expect(scrubbed.GIT_SSH_COMMAND).toBeUndefined();
        expect(scrubbed.GIT_CONFIG_PARAMETERS).toBeUndefined();
    });

    it('refuses to mask hostHome if a misconfigured member workspace equals hostHome', () => {
        const fsProbe = createVirtualFs(['/home/host']);
        const args = buildSharedLinuxSandboxArgs('/bin/bash', [], {
            platform: 'linux',
            hostHomeDir: '/home/host',
            runtimeReleaseDirs: [],
            env: { LMC_SHARED_WORKSPACE_ROOT: '/home/host', LMC_SHARED_USER_ROOT: '/home/host' },
            fsProbe,
        });
        expect(args).toBeNull();
    });

    it('builds Linux owner Tier-A Mission bwrap sandbox with --unshare-net, RO .git protection, and credential env scrubbing', () => {
        const hostHome = '/home/owner';
        const lmcHome = '/home/owner/.lmc';
        const worktree = '/home/owner/projects/demo';
        const dotGit = `${worktree}/.git`;
        const fsProbe = createVirtualFs([
            hostHome,
            lmcHome,
            `${hostHome}/.ssh`,
            `${hostHome}/.config/gh`,
            `${hostHome}/.local/bin`,
            '/run/user',
            worktree,
            dotGit,
        ]);

        const args = buildMissionOwnerLinuxSandboxArgs('/usr/bin/node', ['scripts/check.mjs'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            worktreeRoot: worktree,
            runtimeReleaseDirs: [],
            env: {
                PATH: '/usr/bin',
                GH_TOKEN: 'ghp_owner_secret',
                SSH_AUTH_SOCK: '/run/user/1000/ssh-agent',
                LMC_AUTH_TOKEN: 'tok_secret',
                NMEM_API_KEY: 'nmem_secret',
            },
            fsProbe,
        });

        expect(args).not.toBeNull();
        const joined = args!.join(' ');
        expect(joined).toContain('--unshare-pid');
        expect(joined).toContain('--unshare-net');
        expect(joined).toContain('--tmpfs /tmp');
        expect(joined).toContain(`--tmpfs ${hostHome}`);
        expect(joined).toContain('--tmpfs /run/user');
        expect(joined).toContain(`--bind ${worktree} ${worktree}`);
        expect(joined).toContain(`--ro-bind ${dotGit} ${dotGit}`);
        // `.git` RO overlay MUST appear AFTER `--bind worktree worktree` so hooks cannot tamper with `.git/hooks`
        expect(joined.indexOf(`--bind ${worktree} ${worktree}`)).toBeLessThan(joined.indexOf(`--ro-bind ${dotGit} ${dotGit}`));
        expect(joined).toContain('--unsetenv GH_TOKEN');
        expect(joined).toContain('--unsetenv SSH_AUTH_SOCK');
        expect(joined).toContain('--unsetenv LMC_AUTH_TOKEN');
        expect(joined).toContain('--unsetenv NMEM_API_KEY');
        expect(joined).not.toContain(`${hostHome}/.ssh`);
        expect(joined).not.toContain(`${hostHome}/.config/gh`);

        const scrubbed = scrubMissionSandboxEnv({
            PATH: '/usr/bin',
            GH_TOKEN: 'secret',
            LMC_SERVER: 'https://x',
            NMEM_TOKEN: 'nmem',
            HAPPY_SECRET: 'h',
            CUSTOM_API_KEY: 'k',
            YULOR_HOOK_EVENT: 'preCommit',
        });
        expect(scrubbed.PATH).toBe('/usr/bin');
        expect(scrubbed.YULOR_HOOK_EVENT).toBe('preCommit');
        expect(scrubbed.GH_TOKEN).toBeUndefined();
        expect(scrubbed.LMC_SERVER).toBeUndefined();
        expect(scrubbed.NMEM_TOKEN).toBeUndefined();
        expect(scrubbed.HAPPY_SECRET).toBeUndefined();
        expect(scrubbed.CUSTOM_API_KEY).toBeUndefined();
    });

    it('confines Linux shared-member Mission hooks strictly to worktreeRoot (hiding personal SSH & CLI profiles) and fails closed on non-Linux shared hosts', () => {
        const hostHome = '/home/host';
        const lmcHome = '/home/host/.lmc';
        const memberUserRoot = '/data/shared-users/bob';
        const memberWs = `${memberUserRoot}/ws`;
        const memberWt = `${memberWs}/.lmc-worktrees/repo/task-1`;
        const memberSsh = `${memberUserRoot}/.ssh`;
        const memberCodex = `${lmcHome}/shared-profiles/acct-bob/codex`;
        const fsProbe = createVirtualFs([
            hostHome,
            lmcHome,
            '/data/shared-users',
            memberUserRoot,
            memberWs,
            memberWt,
            memberSsh,
            memberCodex,
            '/run/user',
        ]);
        const sharedEnv = {
            PATH: '/usr/bin',
            LMC_SHARED_USER_ROOT: memberUserRoot,
            LMC_SHARED_WORKSPACE_ROOT: memberWs,
            LMC_USER_SSH_DIR: memberSsh,
            CODEX_HOME: memberCodex,
            GH_TOKEN: 'ghp_secret',
        };

        // Linux shared mission runs inside bwrap with --unshare-net, ONLY worktree RW, personal SSH/Codex hidden!
        const wrappedLinux = wrapCommandForMissionLinuxSandbox('/usr/bin/node', ['-v'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            worktreeRoot: memberWt,
            runtimeReleaseDirs: [],
            env: sharedEnv,
            fsProbe,
            bwrapBin: '/usr/bin/bwrap',
            probeAvailable: () => true,
            probeNetAvailable: () => true,
        });
        expect(wrappedLinux.sandboxed).toBe(true);
        expect(wrappedLinux.command).toBe('/usr/bin/bwrap');
        expect(wrappedLinux.tier).toBe('shared_linux_bwrap');
        const joined = wrappedLinux.args.join(' ');
        expect(joined).toContain('--unshare-net');
        expect(joined).toContain(`--bind ${memberWt} ${memberWt}`);
        expect(joined).not.toContain(`--bind ${memberSsh}`);
        expect(joined).not.toContain(`--bind ${memberCodex}`);
        expect(joined).not.toContain(`--bind ${memberUserRoot} ${memberUserRoot}`);

        // Non-Linux shared host MUST fail closed (`refused: true`)
        const wrappedMacShared = wrapCommandForMissionLinuxSandbox('/usr/bin/node', ['-v'], {
            platform: 'darwin',
            worktreeRoot: memberWt,
            env: sharedEnv,
        });
        expect(wrappedMacShared.sandboxed).toBe(false);
        expect(wrappedMacShared.refused).toBe(true);
        expect(wrappedMacShared.reason).toBe('shared_host_requires_linux_bwrap');

        // Genuine live isolation tier probing
        expect(probeMissionLinuxSandboxTier({ platform: 'darwin' })).toBe('tier_b_process_env');
        expect(probeMissionLinuxSandboxTier({
            platform: 'linux',
            hostHomeDir: '/home/owner',
            env: {},
            bwrapBin: '/usr/bin/bwrap',
            probeAvailable: () => true,
            probeNetAvailable: () => true,
        })).toBe('tier_a_linux_bwrap');
        expect(probeMissionLinuxSandboxTier({
            platform: 'linux',
            hostHomeDir: '/home/host',
            env: sharedEnv,
            bwrapBin: '/usr/bin/bwrap',
            probeAvailable: () => true,
            probeNetAvailable: () => true,
        })).toBe('shared_linux_bwrap');
    });

    it('closes P1-1 (.git pointer RO + bidirectional check), P1-2 (/run docker.sock mask + resolv.conf), P1-3 (root Tier-A fail-closed), and P2-7 (env allowlist)', () => {
        const hostHome = '/home/owner';
        const lmcHome = '/home/owner/.lmc';
        const wt = '/home/owner/.lmc-worktrees/repo/task-1';
        const validCommonGit = '/home/owner/repo/.git';
        const validWtGitDir = `${validCommonGit}/worktrees/task-1`;
        const forgedGitDir = '/home/owner/other-repo/.git/worktrees/fake';

        // 1. Linked worktree with valid bidirectional `.git` -> `.git` pointer file is bound RO AND `commonDir` is bound RO
        const validFiles = new Map<string, string>([
            [`${wt}/.git`, `gitdir: ${validWtGitDir}\n`],
            [`${validWtGitDir}/gitdir`, `${wt}/.git\n`],
        ]);
        const validFs = {
            ...createVirtualFs([
                hostHome, lmcHome, '/run', '/run/docker.sock', '/run/user',
                wt, `${wt}/.git`, validCommonGit, `${validCommonGit}/worktrees`, validWtGitDir, `${validWtGitDir}/gitdir`,
            ]),
            lstatSync: (p: string) => ({
                isSymbolicLink: () => false,
                isDirectory: () => p !== `${wt}/.git` && p !== `${validWtGitDir}/gitdir` && p !== '/run/docker.sock',
            }),
            readFileSync: (p: string) => validFiles.get(p) ?? '',
        };
        const validArgs = buildMissionOwnerLinuxSandboxArgs('/usr/bin/node', ['check.js'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            worktreeRoot: wt,
            runtimeReleaseDirs: [],
            env: {
                PATH: '/usr/bin',
                PGPASSWORD: 'pg_secret',
                MYSQL_PWD: 'my_secret',
                DATABASE_URL: 'postgres://u:p@h/db',
                GOOGLE_APPLICATION_CREDENTIALS: '/home/owner/gcp.json',
                GITLAB_PAT: 'glpat-secret',
                npm_config__authToken: 'npm_secret',
            },
            fsProbe: validFs,
        });
        expect(validArgs).not.toBeNull();
        const validJoined = validArgs!.join(' ');
        // P1-1: `.git` pointer file mounted RO AFTER `--bind wt wt`, and validated commonDir mounted RO
        expect(validJoined).toContain(`--ro-bind ${wt}/.git ${wt}/.git`);
        expect(validJoined.indexOf(`--bind ${wt} ${wt}`)).toBeLessThan(validJoined.indexOf(`--ro-bind ${wt}/.git ${wt}/.git`));
        expect(validJoined).toContain(`--ro-bind ${validCommonGit} ${validCommonGit}`);
        // P1-2: `/run` masked completely (blocks `/run/docker.sock`)
        expect(validJoined).toContain('--tmpfs /run');
        // P2-7: non-allowlisted credentials explicitly `--unsetenv`d
        for (const leaked of ['PGPASSWORD', 'MYSQL_PWD', 'DATABASE_URL', 'GOOGLE_APPLICATION_CREDENTIALS', 'GITLAB_PAT', 'npm_config__authToken']) {
            expect(validJoined).toContain(`--unsetenv ${leaked}`);
        }
        const scrubbed = scrubMissionSandboxEnv({
            PATH: '/usr/bin',
            PGPASSWORD: 'p',
            MYSQL_PWD: 'm',
            DATABASE_URL: 'd',
            GOOGLE_APPLICATION_CREDENTIALS: 'g',
            GITLAB_PAT: 'pat',
            npm_config__authToken: 'tok',
            YULOR_HOOK_EVENT: 'preCommit',
        });
        expect(Object.keys(scrubbed).sort()).toEqual(['PATH', 'YULOR_HOOK_EVENT']);

        // 2. Forged `.git` pointing to another repo without matching back-pointer -> NEVER mounts target `.git`, still binds pointer file RO!
        const forgedFiles = new Map<string, string>([
            [`${wt}/.git`, `gitdir: ${forgedGitDir}\n`],
            [`${forgedGitDir}/gitdir`, '/home/owner/other-repo/.git\n'],
        ]);
        const forgedFs = {
            ...createVirtualFs([
                hostHome, lmcHome, '/run', wt, `${wt}/.git`, '/home/owner/other-repo/.git', forgedGitDir, `${forgedGitDir}/gitdir`,
            ]),
            lstatSync: (p: string) => ({
                isSymbolicLink: () => false,
                isDirectory: () => p !== `${wt}/.git` && p !== `${forgedGitDir}/gitdir`,
            }),
            readFileSync: (p: string) => forgedFiles.get(p) ?? '',
        };
        const forgedArgs = buildMissionOwnerLinuxSandboxArgs('/usr/bin/node', ['check.js'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            worktreeRoot: wt,
            runtimeReleaseDirs: [],
            env: { PATH: '/usr/bin' },
            fsProbe: forgedFs,
        });
        expect(forgedArgs!.join(' ')).toContain(`--ro-bind ${wt}/.git ${wt}/.git`);
        expect(forgedArgs!.join(' ')).not.toContain('/home/owner/other-repo/.git');

        // 3. P1-3: Running as root (`/root` hostHome) MUST NOT attest Tier A AND MUST refuse unsandboxed execution on Linux!
        expect(probeMissionLinuxSandboxTier({
            platform: 'linux',
            hostHomeDir: '/root',
            env: {},
            probeAvailable: () => true,
            probeNetAvailable: () => true,
        })).toBe('tier_b_process_env');
        const rootWrapped = wrapCommandForMissionLinuxSandbox('/usr/bin/node', ['-v'], {
            platform: 'linux',
            hostHomeDir: '/root',
            worktreeRoot: '/srv/demo',
            env: { PATH: '/usr/bin' },
            fsProbe: createVirtualFs(['/root', '/srv/demo']),
            bwrapBin: '/usr/bin/bwrap',
            probeAvailable: () => true,
            probeNetAvailable: () => true,
        });
        expect(rootWrapped.sandboxed).toBe(false);
        expect(rootWrapped.refused).toBe(true);

        // P0 regression: resolveTrustedBwrapBinary NEVER returns bare 'bwrap' or relative paths,
        // and member's `.ssh/bin` wrapper directory is overlaid RO inside bwrap so members cannot plant binaries there!
        expect(resolveTrustedBwrapBinary('./bwrap')).toBeNull();
        expect(resolveTrustedBwrapBinary('bwrap')).not.toBe('bwrap');
        const memberRoot = '/data/shared-users/bob';
        const sshBin = `${memberRoot}/.ssh/bin`;
        const sshFs = createVirtualFs(['/home/host', '/data/shared-users', memberRoot, `${memberRoot}/.ssh`, sshBin, '/run']);
        const sshArgs = buildSharedLinuxSandboxArgs('/usr/bin/node', ['-v'], {
            platform: 'linux',
            hostHomeDir: '/home/host',
            runtimeReleaseDirs: [],
            env: {
                LMC_SHARED_USER_ROOT: memberRoot,
                LMC_SHARED_WORKSPACE_ROOT: memberRoot,
                LMC_USER_SSH_DIR: `${memberRoot}/.ssh`,
                LMC_USER_SSH_BIN_DIR: sshBin,
                PATH: `${sshBin}:/usr/bin`,
            },
            fsProbe: sshFs,
        });
        expect(sshArgs).not.toBeNull();
        const sshJoined = sshArgs!.join(' ');
        expect(sshJoined).toContain(`--ro-bind ${sshBin} ${sshBin}`);
        expect(sshJoined).toContain(`--setenv PATH ${sshBin}:/usr/bin`);
        expect(sshJoined.indexOf(`--bind ${memberRoot} ${memberRoot}`)).toBeLessThan(sshJoined.indexOf(`--ro-bind ${sshBin} ${sshBin}`));
    });

    it('re-binds chained sibling node_modules/tools release symlinks RO and refuses escapes outside releases root', () => {
        const hostHome = '/home/host';
        const lmcHome = '/home/host/.lmc';
        const relRoot = '/home/host/.lmc/agent/releases';
        const v311 = `${relRoot}/deploy-v311`;
        const v292 = `${relRoot}/deploy-v292`;
        const v235 = `${relRoot}/deploy-v235`;
        const v277 = `${relRoot}/deploy-v277`;
        const memberRoot = '/data/shared-users/alice';

        // 1. Valid chained sibling symlinks: deploy-v311/node_modules -> deploy-v292/node_modules -> deploy-v235/node_modules
        //    and deploy-v311/tools -> deploy-v277/tools
        const linkTargets = new Map<string, string>([
            [`${v311}/node_modules`, `${v292}/node_modules`],
            [`${v292}/node_modules`, `${v235}/node_modules`],
            [`${v311}/tools`, '../deploy-v277/tools'],
        ]);
        const realMap = new Map<string, string>([
            [`${v311}/node_modules`, `${v235}/node_modules`],
            [`${v292}/node_modules`, `${v235}/node_modules`],
            [`${v311}/tools`, `${v277}/tools`],
        ]);
        const existing = new Set<string>([
            hostHome,
            lmcHome,
            `${lmcHome}/agent`,
            relRoot,
            v311,
            v292,
            v235,
            `${v235}/node_modules`,
            v277,
            `${v277}/tools`,
            '/data/shared-users',
            memberRoot,
            `${memberRoot}/tmp`,
            '/run',
        ]);
        const fsProbe = {
            existsSync: (p: string) => existing.has(p) || linkTargets.has(p),
            lstatSync: (p: string) => ({
                isSymbolicLink: () => linkTargets.has(p),
                isDirectory: () => !linkTargets.has(p) && existing.has(p),
            }),
            readlinkSync: (p: string) => {
                const target = linkTargets.get(p);
                if (!target) throw new Error(`EINVAL: ${p}`);
                return target;
            },
            realpathSync: (p: string) => realMap.get(p) ?? p,
            readdirSync: () => [] as string[],
        };
        const args = buildSharedLinuxSandboxArgs('/usr/bin/node', ['--version'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            projectDir: v311,
            runtimeReleaseDirs: [],
            env: {
                LMC_SHARED_USER_ROOT: memberRoot,
                LMC_SHARED_WORKSPACE_ROOT: memberRoot,
                LMC_SHARED_ACCOUNT_ID: 'acct-alice-1',
                TMPDIR: `${memberRoot}/tmp`,
            },
            fsProbe,
        });
        expect(args).not.toBeNull();
        const joined = args!.join(' ');
        expect(joined).toContain(`--ro-bind ${v311} ${v311}`);
        expect(joined).toContain(`--ro-bind ${v292}/node_modules ${v292}/node_modules`);
        expect(joined).toContain(`--ro-bind ${v235}/node_modules ${v235}/node_modules`);
        expect(joined).toContain(`--ro-bind ${v277}/tools ${v277}/tools`);
        // SSH ControlPath dir is ensured strictly inside the sandbox mount namespace (compatible with all bwrap versions)
        expect(joined).toMatch(/--bind \/data\/shared-users\/alice\/tmp \/tmp --dir \/tmp\/yc-[0-9a-f]{12}/);
        // Sibling release dirs themselves (or host .lmc secrets) are NOT exposed wholesale
        expect(joined).not.toContain(`--ro-bind ${v292} ${v292}`);
        expect(joined).not.toContain(`--ro-bind ${v235} ${v235}`);
        expect(joined).not.toContain(`--ro-bind ${lmcHome} ${lmcHome}`);

        // 2. Escape attempt: deploy-v311/node_modules -> deploy-v292/node_modules -> /home/host/.ssh
        //    and deploy-v311/tools -> /home/host/.lmc/access.key MUST NEVER be mounted!
        const escapeLinks = new Map<string, string>([
            [`${v311}/node_modules`, `${v292}/node_modules`],
            [`${v292}/node_modules`, `${hostHome}/.ssh`],
            [`${v311}/tools`, `${lmcHome}/access.key`],
        ]);
        const escapeReal = new Map<string, string>([
            [`${v311}/node_modules`, `${hostHome}/.ssh`],
            [`${v292}/node_modules`, `${hostHome}/.ssh`],
            [`${v311}/tools`, `${lmcHome}/access.key`],
        ]);
        const escapeExisting = new Set<string>([
            ...existing,
            `${hostHome}/.ssh`,
            `${lmcHome}/access.key`,
        ]);
        const escapeProbe = {
            existsSync: (p: string) => escapeExisting.has(p) || escapeLinks.has(p),
            lstatSync: (p: string) => ({
                isSymbolicLink: () => escapeLinks.has(p),
                isDirectory: () => !escapeLinks.has(p) && !p.endsWith('access.key') && escapeExisting.has(p),
            }),
            readlinkSync: (p: string) => {
                const target = escapeLinks.get(p);
                if (!target) throw new Error(`EINVAL: ${p}`);
                return target;
            },
            realpathSync: (p: string) => escapeReal.get(p) ?? p,
            readdirSync: () => [] as string[],
        };
        const escapeArgs = buildSharedLinuxSandboxArgs('/usr/bin/node', ['--version'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            projectDir: v311,
            runtimeReleaseDirs: [],
            env: {
                LMC_SHARED_USER_ROOT: memberRoot,
                LMC_SHARED_WORKSPACE_ROOT: memberRoot,
            },
            fsProbe: escapeProbe,
        });
        expect(escapeArgs).not.toBeNull();
        const escapeJoined = escapeArgs!.join(' ');
        expect(escapeJoined).not.toContain(`${hostHome}/.ssh`);
        expect(escapeJoined).not.toContain('access.key');
        expect(escapeJoined).not.toContain(`${v292}/node_modules`);
    });

    it('ro-binds only allowlisted own member plan/artifact subdirs and rejects sibling, credential, and symlinked plan roots', () => {
        const hostHome = '/home/host';
        const lmcHome = '/home/host/.lmc/agent-company';
        const memberRoot = '/data/shared-users/alice';
        const ownProfile = `${lmcHome}/shared-profiles/acct-alice`;
        const siblingProfile = `${lmcHome}/shared-profiles/acct-bob`;
        const ownAgyBrain = `${ownProfile}/agy-home/.gemini/antigravity-cli/brain`;
        const ownClaudePlans = `${ownProfile}/claude-home/plans`;
        const ownCodexPlans = `${ownProfile}/codex-home/plans`;
        const ownCreds = `${ownProfile}/agy-home/.gemini`;
        const siblingBrain = `${siblingProfile}/agy-home/.gemini/antigravity-cli/brain`;
        const fsProbe = createVirtualFs(
            [
                hostHome,
                lmcHome,
                `${lmcHome}/shared-profiles`,
                '/data/shared-users',
                memberRoot,
                ownProfile,
                `${ownProfile}/agy-home`,
                ownCreds,
                `${ownProfile}/agy-home/.gemini/antigravity-cli`,
                ownAgyBrain,
                `${ownProfile}/claude-home`,
                ownClaudePlans,
                `${ownProfile}/codex-home`,
                siblingProfile,
                `${siblingProfile}/agy-home`,
                `${siblingProfile}/agy-home/.gemini`,
                `${siblingProfile}/agy-home/.gemini/antigravity-cli`,
                siblingBrain,
            ],
            {
                // Symlinked codex-home/plans attempting to escape to credentials dir
                [ownCodexPlans]: ownCreds,
            },
        );

        const args = buildSharedLinuxSandboxArgs('/usr/bin/node', ['-v'], {
            platform: 'linux',
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            runtimeReleaseDirs: [],
            extraReadOnlyMemberPlanRoots: [ownAgyBrain, ownClaudePlans, ownCodexPlans, ownCreds, siblingBrain, '/etc'],
            env: {
                LMC_SHARED_WORKSPACE_ROOT: memberRoot,
                LMC_SHARED_USER_ROOT: memberRoot,
                LMC_SHARED_ACCOUNT_ID: 'acct-alice',
            },
            fsProbe,
        });

        expect(args).not.toBeNull();
        const joined = args!.join(' ');
        expect(joined).toContain(`--ro-bind ${ownAgyBrain} ${ownAgyBrain}`);
        expect(joined).toContain(`--ro-bind ${ownClaudePlans} ${ownClaudePlans}`);
        expect(joined).not.toContain(`--bind ${ownAgyBrain} `);
        expect(joined).not.toContain(`--bind ${ownClaudePlans} `);
        expect(joined).not.toContain(`--ro-bind ${ownCodexPlans} `);
        expect(joined).not.toContain(`--ro-bind ${ownCreds} `);
        expect(joined).not.toContain(`--ro-bind ${siblingBrain} `);
        expect(joined).not.toContain('--ro-bind /etc /etc');
    });
});
