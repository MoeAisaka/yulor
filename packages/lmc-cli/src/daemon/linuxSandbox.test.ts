import { beforeEach, describe, expect, it } from 'vitest';
import {
    buildSharedLinuxSandboxArgs,
    resetLinuxSandboxProbeCacheForTest,
    resolveSharedLinuxSandboxMode,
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

        // Core isolation mounts, PID namespace, and session flag
        expect(joined).toContain('--ro-bind / /');
        expect(joined).toContain('--tmpfs /dev/shm');
        expect(joined).toContain('--bind /tmp /tmp');
        expect(joined).toContain('--die-with-parent');
        expect(joined).toContain('--unshare-pid');
        expect(joined).toContain('--new-session');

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
            probeAvailable: () => true,
        });

        expect(wrapped.sandboxed).toBe(true);
        const joined = wrapped.args.join(' ');
        // Managed release directory + runtime-releases are mounted RO so `.bin/codex` and native binary packages stay visible
        expect(joined).toContain(`--ro-bind ${codexRelease} ${codexRelease}`);
        // Symlinked auth.json is mounted RW (never RO!) so single-use refresh tokens persist safely
        expect(joined).toContain(`--bind ${hostHome}/.codex/auth.json ${hostHome}/.codex/auth.json`);
        expect(joined).not.toContain(`--ro-bind ${hostHome}/.codex/auth.json`);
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

    it('omits --unshare-pid and --new-session when attachTty is true for interactive PTY terminals', () => {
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
        expect(args).not.toContain('--unshare-pid');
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
});
