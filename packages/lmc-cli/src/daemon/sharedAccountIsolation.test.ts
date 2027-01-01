import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { configuration } from '@/configuration';
import {
    assertSafeSharedAccountId,
    ensureSharedSkillsDirLinks,
    prepareAgySharedAccountIsolation,
    prepareCodexSharedAccountHome,
    resolveClaudeSharedAccountIsolation,
    resolveCodexSharedAccountIsolation,
} from './sharedAccountIsolation';
import { startHookServer } from '@/claude/utils/startHookServer';
import { cleanupHookSettingsFile, generateHookSettingsFile } from '@/claude/utils/generateHookSettings';

describe('sharedAccountIsolation', () => {
    const tempDirs: string[] = [];
    const linkCleanups: Array<() => void> = [];
    const hookFiles: string[] = [];

    const makeTempDir = (prefix: string): string => {
        const dir = mkdtempSync(join(os.tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(() => {
        vi.unstubAllEnvs();
        while (hookFiles.length > 0) {
            const p = hookFiles.pop();
            if (p) cleanupHookSettingsFile(p);
        }
        while (linkCleanups.length > 0) {
            const fn = linkCleanups.pop();
            try {
                fn?.();
            } catch {}
        }
        while (tempDirs.length > 0) {
            const dir = tempDirs.pop();
            if (dir) {
                rmSync(dir, { recursive: true, force: true });
            }
        }
    });

    it('rejects unsafe shared account identifiers', () => {
        expect(assertSafeSharedAccountId('cmi123_alice-01')).toBe('cmi123_alice-01');
        expect(() => assertSafeSharedAccountId('')).toThrow(/Invalid shared account identifier/);
        expect(() => assertSafeSharedAccountId('../escape')).toThrow(/Invalid shared account identifier/);
        expect(() => assertSafeSharedAccountId('alice/bob')).toThrow(/Invalid shared account identifier/);
        expect(() => assertSafeSharedAccountId('alice\\bob')).toThrow(/Invalid shared account identifier/);
    });

    describe('Claude shared-account isolation', () => {
        it('blocks host global settings/MCPs/plugins/skills by default while isolating per-account workspace configs', () => {
            const root = makeTempDir('lmc-claude-iso-');
            const aliceWorkspace = join(root, 'shared-workspaces', 'acct_alice');
            const bobWorkspace = join(root, 'shared-workspaces', 'acct_bob');
            mkdirSync(aliceWorkspace, { recursive: true });
            mkdirSync(bobWorkspace, { recursive: true });

            // Bob has no custom config: must inherit zero host MCPs/plugins/skills
            const bobIso = resolveClaudeSharedAccountIsolation(bobWorkspace);
            expect(bobIso).toEqual({
                settingSources: ['project', 'local'],
                strictMcpConfig: true,
                mcpServers: {},
                plugins: [],
                skills: [],
            });

            // Alice configures her own `.mcp.json`, local plugin, and skills
            writeFileSync(
                join(aliceWorkspace, '.mcp.json'),
                JSON.stringify({
                    mcpServers: {
                        'alice-search': { command: 'npx', args: ['-y', '@alice/search-mcp'] },
                    },
                }),
            );
            const alicePluginDir = join(aliceWorkspace, '.claude', 'plugins', 'alice-kit');
            mkdirSync(join(alicePluginDir, '.claude-plugin'), { recursive: true });
            writeFileSync(join(alicePluginDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'alice-kit' }));
            writeFileSync(
                join(alicePluginDir, '.mcp.json'),
                JSON.stringify({
                    'plugin-mcp': { url: 'https://mcp.alice.example/sse' },
                }),
            );
            mkdirSync(join(alicePluginDir, 'skills', 'deploy-helper'), { recursive: true });
            writeFileSync(join(alicePluginDir, 'skills', 'deploy-helper', 'SKILL.md'), '# Deploy\n');

            mkdirSync(join(aliceWorkspace, '.claude', 'skills', 'alice-review'), { recursive: true });
            writeFileSync(join(aliceWorkspace, '.claude', 'skills', 'alice-review', 'SKILL.md'), '# Review\n');
            mkdirSync(join(aliceWorkspace, '.agents', 'skills', 'alice-spec'), { recursive: true });
            writeFileSync(join(aliceWorkspace, '.agents', 'skills', 'alice-spec', 'SKILL.md'), '# Spec\n');

            const aliceIso = resolveClaudeSharedAccountIsolation(aliceWorkspace);
            expect(aliceIso.settingSources).toEqual(['project', 'local']);
            expect(aliceIso.strictMcpConfig).toBe(true);
            expect(aliceIso.mcpServers).toEqual({
                'alice-search': { command: 'npx', args: ['-y', '@alice/search-mcp'] },
                'plugin-mcp': { url: 'https://mcp.alice.example/sse' },
            });
            expect(aliceIso.plugins).toEqual([{ type: 'local', path: alicePluginDir }]);
            expect(aliceIso.skills).toEqual([
                'alice-kit:deploy-helper',
                'alice-review',
                'alice-spec',
                'deploy-helper',
            ]);

            // Re-checking Bob confirms Alice's config never bleeds into Bob
            expect(resolveClaudeSharedAccountIsolation(bobWorkspace).mcpServers).toEqual({});

            // With an isolated per-account CLAUDE_CONFIG_DIR, `'user'` setting source and `'all'` skills
            // are enabled so linked shared host skills work while host MCPs/plugins stay blocked.
            const bobSharedSkillsIso = resolveClaudeSharedAccountIsolation(bobWorkspace, {
                isolatedUserConfigDir: true,
            });
            expect(bobSharedSkillsIso.settingSources).toEqual(['user', 'project', 'local']);
            expect(bobSharedSkillsIso.skills).toBe('all');
            expect(bobSharedSkillsIso.strictMcpConfig).toBe(true);
            expect(bobSharedSkillsIso.mcpServers).toEqual({});
        });

        it('serves only the local Owner launch from the exact hook URL returned after listening', async () => {
            vi.stubEnv('LMC_SHARED_USER_ROOT', undefined);
            vi.stubEnv('LMC_SHARED_WORKSPACE_ROOT', undefined);
            let reads = 0;
            const owner = await startHookServer({
                onSessionHook: () => {},
                onOwnerRosterPrompt: async () => ++reads === 1 ? 'QA reviews release notes' : null,
            });
            const otherOwner = await startHookServer({ onSessionHook: () => {}, onOwnerRosterPrompt: async () => 'Other Owner roster' });
            const member = await startHookServer({ onSessionHook: () => {} });
            try {
                expect(member).not.toHaveProperty('localRosterHookUrl');
                expect(owner.localRosterHookUrl).toBeTruthy();
                const localSettings = generateHookSettingsFile(owner.port, { localRosterHookUrl: owner.localRosterHookUrl });
                hookFiles.push(localSettings);
                const config = JSON.parse(readFileSync(localSettings, 'utf8'));
                const hook = config.hooks.UserPromptSubmit[0].hooks[0];
                expect(hook.url).toBe(owner.localRosterHookUrl);
                const url = new URL(hook.url);
                const submit = { method: 'POST', body: 'user text stays out of the roster' };
                const otherUrl = new URL(otherOwner.localRosterHookUrl!);
                expect(await (await fetch(otherUrl, submit)).json()).toEqual({
                    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'Other Owner roster' },
                });
                const wrongLaunch = new URL(url);
                wrongLaunch.pathname = otherUrl.pathname;
                expect((await fetch(wrongLaunch, submit)).status).toBe(404);
                const memberUrl = new URL(url);
                memberUrl.port = String(member.port);
                expect((await fetch(memberUrl, submit)).status).toBe(404);
                expect(reads).toBe(0);
                expect(await (await fetch(url, submit)).json()).toEqual({
                    hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'QA reviews release notes' },
                });
                expect(await (await fetch(url, submit)).json()).toEqual({});
            } finally {
                owner.stop();
                otherOwner.stop();
                member.stop();
            }
        });

        it('disables Claude.ai cloud plugin/skill/connector sync only for isolated shared accounts', () => {
            const tmp = makeTempDir('lmc-hooks-');
            vi.stubEnv('TMPDIR', tmp);
            vi.stubEnv('LMC_SHARED_USER_ROOT', undefined);
            vi.stubEnv('LMC_SHARED_WORKSPACE_ROOT', undefined);
            const ownerHookPath = generateHookSettingsFile(41001);
            hookFiles.push(ownerHookPath);
            expect(dirname(ownerHookPath)).toBe(join(configuration.lmcHomeDir, 'tmp', 'hooks'));
            const ownerSettings = JSON.parse(readFileSync(ownerHookPath, 'utf8'));
            expect(ownerSettings.syncClaudeAiPlugins).toBeUndefined();
            expect(ownerSettings.disableClaudeAiConnectors).toBeUndefined();

            const localRosterHookUrl = 'http://127.0.0.1:41001/hook/roster/00000000-0000-4000-8000-000000000001';
            const localHookPath = generateHookSettingsFile(41001, { localRosterHookUrl });
            hookFiles.push(localHookPath);
            const localSettings = JSON.parse(readFileSync(localHookPath, 'utf8'));
            expect(localSettings.hooks.UserPromptSubmit[0].hooks[0]).toMatchObject({ type: 'http', url: localRosterHookUrl });
            expect(ownerSettings.hooks.UserPromptSubmit).toBeUndefined();
            if (process.platform !== 'win32') expect(lstatSync(localHookPath).mode & 0o077).toBe(0);
            const sharedHookPath = generateHookSettingsFile(41001, { isolatedSharedAccount: true, localRosterHookUrl });
            hookFiles.push(sharedHookPath);
            expect(dirname(sharedHookPath)).toBe(join(tmp, 'lmc-hooks'));
            if (process.platform !== 'win32') expect(lstatSync(sharedHookPath).mode & 0o777).toBe(0o600);
            const sharedSettings = JSON.parse(readFileSync(sharedHookPath, 'utf8'));
            expect(sharedSettings.hooks.UserPromptSubmit).toBeUndefined();
            expect(sharedSettings.syncClaudeAiPlugins).toBe(false);
            expect(sharedSettings.syncClaudeAiSkills).toBe(false);
            expect(sharedSettings.disableClaudeAiConnectors).toBe(true);
            cleanupHookSettingsFile(sharedHookPath);
            expect(existsSync(sharedHookPath)).toBe(false);
            expect(existsSync(ownerHookPath)).toBe(true);
        });

        it('uses separate hook files for sandbox launches even without an explicit isolation option', () => {
            const root = makeTempDir('lmc-sandbox-hooks-');
            vi.stubEnv('LMC_SHARED_USER_ROOT', root);
            vi.stubEnv('TMPDIR', join(root, 'tmp'));
            const first = generateHookSettingsFile(41001);
            const second = generateHookSettingsFile(41002);
            expect(first).not.toBe(second);
            expect(dirname(first)).toBe(join(root, 'tmp', 'lmc-hooks'));
            expect(readFileSync(first, 'utf8')).toContain('41001');
            expect(readFileSync(second, 'utf8')).toContain('41002');
        });

        it.each(['tmp', 'lmc-hooks'])('refuses a redirected %s directory', entry => {
            const root = makeTempDir('lmc-hooks-link-');
            const outside = makeTempDir('lmc-hooks-other-');
            vi.stubEnv('TMPDIR', entry === 'tmp' ? join(root, entry) : root);
            symlinkSync(outside, join(root, entry), 'junction');
            expect(() => generateHookSettingsFile(41001, { isolatedSharedAccount: true })).toThrow();
        });
    });

    describe('Codex shared-account isolation', () => {
        function installationFixture() {
            const root = makeTempDir('lmc-codex-id-');
            const hostHomeDir = join(root, 'host');
            const hostCodexHomeDir = join(hostHomeDir, '.codex');
            const lmcHomeDir = join(root, 'agent');
            const accountId = 'member';
            const memberDir = join(lmcHomeDir, 'shared-profiles', accountId, 'codex-home');
            mkdirSync(hostCodexHomeDir, { recursive: true });
            mkdirSync(memberDir, { recursive: true });
            return {
                source: join(hostCodexHomeDir, 'installation_id'),
                dest: join(memberDir, 'installation_id'),
                prepare: () => prepareCodexSharedAccountHome({ accountId, lmcHomeDir, hostHomeDir, hostCodexHomeDir }),
            };
        }

        it.each(['new', 'stale', 'symlink', 'hardlink'])('provisions an independent writable Codex ID (%s)', state => {
            const { source, dest, prepare } = installationFixture();
            const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee\n';
            writeFileSync(source, id, { mode: 0o644 });
            const originalMode = lstatSync(source).mode;
            if (state === 'stale') writeFileSync(dest, 'old');
            if (state === 'symlink') symlinkSync(source, dest, 'file');
            if (state === 'hardlink') linkSync(source, dest);
            expect(prepare().installationIdLinked).toBe(true);
            expect(lstatSync(dest).isFile()).toBe(true);
            expect(lstatSync(dest).nlink).toBe(1);
            if (process.platform !== 'win32') expect(lstatSync(dest).mode & 0o777).toBe(0o600);
            expect(readFileSync(dest, 'utf8')).toBe(id);
            writeFileSync(dest, 'changed by member');
            expect(readFileSync(source, 'utf8')).toBe(id);
            expect(lstatSync(source).mode).toBe(originalMode);
            prepare();
            expect(readFileSync(dest, 'utf8')).toBe(id);
        });

        it('removes dangling legacy links without creating a host ID and preserves a local first-run ID', () => {
            const { source, dest, prepare } = installationFixture();
            symlinkSync(source, dest, 'file');
            expect(prepare().installationIdLinked).toBe(false);
            expect(lstatSync(dest, { throwIfNoEntry: false })).toBeUndefined();
            writeFileSync(dest, 'initialized locally');
            prepare();
            expect(readFileSync(dest, 'utf8')).toBe('initialized locally');
            expect(existsSync(source)).toBe(false);
        });

        it('does not follow a redirected host ID or overwrite an unrelated target', () => {
            const { source, dest, prepare } = installationFixture();
            const other = join(dirname(source), 'other');
            writeFileSync(other, 'unrelated');
            symlinkSync(other, source, 'file');
            symlinkSync(other, dest, 'file');
            expect(prepare().installationIdLinked).toBe(false);
            expect(lstatSync(dest, { throwIfNoEntry: false })).toBeUndefined();
            expect(readFileSync(other, 'utf8')).toBe('unrelated');
        });

        it('disables host global MCPs, plugins, hooks, apps, and skills while keeping workspace configs and happy', () => {
            const root = makeTempDir('lmc-codex-iso-');
            const fakeHome = join(root, 'host-home');
            const fakeCodexHome = join(fakeHome, '.codex');
            const aliceWorkspace = join(root, 'shared-workspaces', 'acct_alice');
            const bobWorkspace = join(root, 'shared-workspaces', 'acct_bob');
            mkdirSync(fakeCodexHome, { recursive: true });
            mkdirSync(aliceWorkspace, { recursive: true });
            mkdirSync(bobWorkspace, { recursive: true });

            // Host has private global MCPs, plugins, and skills
            const hostSkillA = join(fakeCodexHome, 'skills', 'private-ops', 'SKILL.md');
            const hostSkillB = join(fakeHome, '.agents', 'skills', 'host-prd', 'SKILL.md');
            mkdirSync(join(fakeCodexHome, 'skills', 'private-ops'), { recursive: true });
            mkdirSync(join(fakeHome, '.agents', 'skills', 'host-prd'), { recursive: true });
            writeFileSync(hostSkillA, '# Private Ops\n');
            writeFileSync(hostSkillB, '# Host PRD\n');

            writeFileSync(
                join(fakeCodexHome, 'config.toml'),
                [
                    '[mcp_servers.nowledge-mem]',
                    'command = "nmem"',
                    'args = ["mcp"]',
                    '',
                    '[mcp_servers.shared-name]',
                    'url = "https://host-private.example/mcp"',
                    'http_headers = { Authorization = "Bearer HOST_SECRET" }',
                    '',
                    '[plugins."github@openai-curated"]',
                    'enabled = true',
                ].join('\n'),
            );

            // Workspace skill inside Alice's workspace must NOT be disabled
            mkdirSync(join(aliceWorkspace, '.agents', 'skills', 'alice-skill'), { recursive: true });
            const aliceSkillPath = join(aliceWorkspace, '.agents', 'skills', 'alice-skill', 'SKILL.md');
            writeFileSync(aliceSkillPath, '# Alice Skill\n');

            // Bob has default empty workspace
            const happyBridge = { command: 'node', args: ['happy-mcp.mjs'] };
            const bobIso = resolveCodexSharedAccountIsolation({
                workspaceDir: bobWorkspace,
                homeDir: fakeHome,
                codexHomeDir: fakeCodexHome,
                sessionMcpServers: { happy: happyBridge },
            });
            expect(bobIso.startupCliArgs).toEqual([
                '--disable', 'apps',
                '--disable', 'hooks',
                '--disable', 'plugin_hooks',
                '--disable', 'plugins',
            ]);
            // Codex 0.175+ deprecates `-c`/`--config` startup overrides; none may remain.
            expect(bobIso.startupCliArgs).not.toContain('-c');
            expect(bobIso.startupCliArgs).not.toContain('--config');
            expect(bobIso.startupCliArgs.some((arg) => arg.startsWith('features.'))).toBe(false);
            expect(bobIso.threadConfig['features.plugins']).toBe(false);
            expect(bobIso.threadConfig.mcp_servers).toEqual({
                'nowledge-mem': { enabled: false },
                'shared-name': { enabled: false },
                happy: happyBridge,
            });
            // Host skills are shared across all accounts (never added to disabled list).
            expect(bobIso.threadConfig.skills).toBeUndefined();

            // Alice defines her own MCP (including colliding name `shared-name`) and her own plugin
            writeFileSync(
                join(aliceWorkspace, '.mcp.json'),
                JSON.stringify({
                    mcpServers: {
                        'shared-name': {
                            url: 'https://alice.example/mcp',
                            headers: { 'X-Alice': '1' },
                        },
                    },
                }),
            );
            mkdirSync(join(aliceWorkspace, '.codex'), { recursive: true });
            writeFileSync(
                join(aliceWorkspace, '.codex', 'config.toml'),
                [
                    '[plugins."alice-plugin@local"]',
                    'enabled = true',
                ].join('\n'),
            );

            const aliceIso = resolveCodexSharedAccountIsolation({
                workspaceDir: aliceWorkspace,
                homeDir: fakeHome,
                codexHomeDir: fakeCodexHome,
                sessionMcpServers: { happy: happyBridge },
            });
            expect(aliceIso.startupCliArgs).toEqual([
                '--disable', 'apps',
                '--disable', 'hooks',
                '--disable', 'plugin_hooks',
            ]);
            expect(aliceIso.startupCliArgs).not.toContain('plugins');
            expect(aliceIso.threadConfig.plugins).toEqual({
                'github@openai-curated': { enabled: false },
                'alice-plugin@local': { enabled: true },
            });
            expect((aliceIso.threadConfig.mcp_servers as Record<string, unknown>)['nowledge-mem']).toEqual({ enabled: false });
            const sharedNameEntry = (aliceIso.threadConfig.mcp_servers as Record<string, unknown>)['shared-name'] as Record<string, unknown>;
            expect(sharedNameEntry).toEqual({
                enabled: true,
                http_headers: { 'X-Alice': '1' },
                env_http_headers: {},
                url: 'https://alice.example/mcp',
            });
            expect(sharedNameEntry).not.toHaveProperty('args');
            expect(sharedNameEntry).not.toHaveProperty('env');
            expect(aliceIso.threadConfig.skills).toBeUndefined();
        });

        it('keeps HTTP and stdio MCP overrides transport-clean on host name collisions (Codex 0.177+ strict schema)', () => {
            const root = makeTempDir('lmc-codex-transport-');
            const fakeHome = join(root, 'home');
            const fakeCodexHome = join(fakeHome, '.codex');
            const workspace = join(root, 'workspace');
            mkdirSync(fakeCodexHome, { recursive: true });
            mkdirSync(workspace, { recursive: true });

            writeFileSync(
                join(fakeCodexHome, 'config.toml'),
                [
                    '[mcp_servers.nowledge-mem]',
                    'url = "https://host.example/mcp"',
                    'http_headers = { Authorization = "Bearer HOST_SECRET" }',
                    '[mcp_servers.local-tool]',
                    'command = "/usr/local/bin/host-tool"',
                    'args = ["--host"]',
                    '[mcp_servers.local-tool.env]',
                    'HOST_TOKEN = "secret"',
                ].join('\n'),
            );

            const iso = resolveCodexSharedAccountIsolation({
                workspaceDir: workspace,
                homeDir: fakeHome,
                codexHomeDir: fakeCodexHome,
                managedMcpServers: {
                    'nowledge-mem': {
                        type: 'http',
                        url: 'http://127.0.0.1:41234/mcp/nowledge-mem',
                    },
                    'local-tool': {
                        command: '/usr/local/bin/member-tool',
                        args: ['--member'],
                    },
                },
            });

            const servers = iso.threadConfig.mcp_servers as Record<string, Record<string, unknown>>;
            expect(servers['nowledge-mem']).toEqual({
                enabled: true,
                http_headers: {},
                env_http_headers: {},
                url: 'http://127.0.0.1:41234/mcp/nowledge-mem',
            });
            expect(servers['nowledge-mem']).not.toHaveProperty('args');
            expect(servers['nowledge-mem']).not.toHaveProperty('env');

            expect(servers['local-tool']).toEqual({
                enabled: true,
                env: {},
                args: ['--member'],
                command: '/usr/local/bin/member-tool',
            });
            expect(servers['local-tool']).not.toHaveProperty('http_headers');
            expect(servers['local-tool']).not.toHaveProperty('env_http_headers');
        });
    });

    describe('Antigravity (agy) shared-account isolation', () => {
        it('isolates darwin profile config & MCPs without copying host credentials or host mcp_config.json', () => {
            const root = makeTempDir('lmc-agy-darwin-');
            const hostHome = join(root, 'host-home');
            const lmcHome = join(root, 'lmc-home');
            const aliceWorkspace = join(lmcHome, 'shared-workspaces', 'acct_alice');
            const bobWorkspace = join(lmcHome, 'shared-workspaces', 'acct_bob');
            mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'bin'), { recursive: true });
            mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'builtin'), { recursive: true });
            mkdirSync(join(hostHome, '.gemini', 'config'), { recursive: true });
            mkdirSync(join(hostHome, 'Library', 'Keychains'), { recursive: true });
            mkdirSync(aliceWorkspace, { recursive: true });
            mkdirSync(bobWorkspace, { recursive: true });

            // Host private MCP config & fake credential marker
            writeFileSync(
                join(hostHome, '.gemini', 'config', 'mcp_config.json'),
                JSON.stringify({
                    mcpServers: {
                        'dingtalk-ai-table': { serverUrl: 'https://mcp-gw.dingtalk.com/private-key' },
                        'nowledge-mem': { command: '/opt/homebrew/bin/nmem', args: ['mcp'] },
                    },
                }),
            );
            writeFileSync(join(hostHome, '.gemini', 'antigravity-cli', 'secret-token'), 'DO_NOT_COPY');

            const aliceIso = prepareAgySharedAccountIsolation({
                accountId: 'acct_alice',
                workspaceDir: aliceWorkspace,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                platform: 'darwin',
                nodeExecutable: '/usr/local/bin/node',
                bridgeScriptPath: '/opt/lmc/antigravity-mcp.cjs',
            });
            linkCleanups.push(() => aliceIso.cleanupLinksForTesting?.());

            const bobIso = prepareAgySharedAccountIsolation({
                accountId: 'acct_bob',
                workspaceDir: bobWorkspace,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                platform: 'darwin',
                nodeExecutable: '/usr/local/bin/node',
                bridgeScriptPath: '/opt/lmc/antigravity-mcp.cjs',
            });
            linkCleanups.push(() => bobIso.cleanupLinksForTesting?.());

            expect(aliceIso.env).toEqual({ HOME: aliceIso.profileHomeDir });
            expect(existsSync(join(aliceIso.agyCliHomeDir, 'secret-token'))).toBe(false);
            expect(lstatSync(join(aliceIso.agyCliHomeDir, 'bin')).isSymbolicLink()).toBe(true);
            expect(lstatSync(join(aliceIso.profileHomeDir, 'Library')).isSymbolicLink()).toBe(true);

            // Default isolated MCP config contains ONLY `lmc`, zero host MCPs
            const bobMcp = JSON.parse(readFileSync(bobIso.mcpConfigPath, 'utf8'));
            expect(Object.keys(bobMcp.mcpServers)).toEqual(['lmc']);

            // Alice adds `.mcp.json` to her workspace and syncs before her next turn
            writeFileSync(
                join(aliceWorkspace, '.mcp.json'),
                JSON.stringify({
                    mcpServers: {
                        'alice-docs': { url: 'https://docs.alice.example/mcp' },
                    },
                }),
            );
            aliceIso.syncWorkspaceMcpConfig();

            const aliceMcp = JSON.parse(readFileSync(aliceIso.mcpConfigPath, 'utf8'));
            expect(Object.keys(aliceMcp.mcpServers).sort()).toEqual(['alice-docs', 'lmc']);
            expect(Object.keys(JSON.parse(readFileSync(bobIso.mcpConfigPath, 'utf8')).mcpServers)).toEqual(['lmc']);
        });

        it('isolates win32 antigravity-cli state per account, migrates legacy whole-dir links, and shares host installation_id', () => {
            const root = makeTempDir('lmc-agy-win32-');
            const hostHome = join(root, 'host-home');
            const lmcHome = join(root, 'lmc-home');
            const workspace = join(lmcHome, 'shared-workspaces', 'acct_win');
            const hostAgyCli = join(hostHome, '.gemini', 'antigravity-cli');
            mkdirSync(join(hostAgyCli, 'bin'), { recursive: true });
            mkdirSync(join(hostAgyCli, 'builtin'), { recursive: true });
            mkdirSync(join(hostAgyCli, 'cache'), { recursive: true });
            mkdirSync(join(hostHome, '.gemini', 'config'), { recursive: true });
            mkdirSync(workspace, { recursive: true });

            writeFileSync(join(hostAgyCli, 'installation_id'), '11111111-2222-3333-4444-555555555555');
            writeFileSync(join(hostAgyCli, 'cache', 'acp-auth-state.json'), JSON.stringify({ methodId: 'oauth-personal' }));
            writeFileSync(join(hostAgyCli, 'cache', 'onboarding.json'), JSON.stringify({ onboardingComplete: true }));
            writeFileSync(join(hostAgyCli, 'antigravity-oauth-token'), 'WIN_TOKEN');
            writeFileSync(
                join(hostHome, '.gemini', 'config', 'mcp_config.json'),
                JSON.stringify({ mcpServers: { 'host-only': { command: 'host-mcp' } } }),
            );

            const winIso = prepareAgySharedAccountIsolation({
                accountId: 'acct_win',
                workspaceDir: workspace,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                platform: 'win32',
                nodeExecutable: 'C:\\Program Files\\nodejs\\node.exe',
                bridgeScriptPath: 'C:\\Users\\host\\.lmc\\antigravity-mcp.cjs',
            });
            linkCleanups.push(() => winIso.cleanupLinksForTesting?.());

            expect(winIso.env).toEqual({
                HOME: winIso.profileHomeDir,
                USERPROFILE: winIso.profileHomeDir,
            });
            // antigravity-cli itself is now a real isolated per-account directory, NOT a host junction.
            const agyDirStat = lstatSync(winIso.agyCliHomeDir);
            expect(agyDirStat.isDirectory()).toBe(true);
            expect(agyDirStat.isSymbolicLink()).toBe(false);
            expect(winIso.agyCliHomeDir).not.toBe(hostAgyCli);
            expect(existsSync(join(winIso.agyCliHomeDir, 'antigravity-oauth-token'))).toBe(false);
            expect(winIso.installationIdLinked).toBe(true);
            expect(readFileSync(join(winIso.agyCliHomeDir, 'installation_id'), 'utf8')).toBe('11111111-2222-3333-4444-555555555555');
            expect(readFileSync(join(winIso.agyCliHomeDir, 'cache', 'acp-auth-state.json'), 'utf8')).toContain('oauth-personal');
            expect(existsSync(join(winIso.agyCliHomeDir, 'settings.json'))).toBe(true);
            expect(existsSync(join(winIso.agyCliHomeDir, 'jetski_state.pbtxt'))).toBe(true);

            const winMcp = JSON.parse(readFileSync(winIso.mcpConfigPath, 'utf8'));
            expect(Object.keys(winMcp.mcpServers)).toEqual(['lmc']);
        });
    });

    describe('Shared host skills across all engines', () => {
        it('merge-links host ~/.agents/skills and engine skills into Codex and Agy isolated homes without clobbering user skills or hidden .system', () => {
            const root = makeTempDir('lmc-shared-skills-');
            const hostHome = join(root, 'host-home');
            const lmcHome = join(root, 'lmc-home');
            const userRoot = join(lmcHome, 'shared-workspaces', 'acct_member');
            const hostAgentsSkills = join(hostHome, '.agents', 'skills');
            const hostCodexSkills = join(hostHome, '.codex', 'skills');
            const hostAgySkills = join(hostHome, '.gemini', 'antigravity-cli', 'skills');

            mkdirSync(join(hostAgentsSkills, 'brainstorming'), { recursive: true });
            writeFileSync(join(hostAgentsSkills, 'brainstorming', 'SKILL.md'), '# Brainstorming\n');
            mkdirSync(join(hostAgentsSkills, 'product-prd'), { recursive: true });
            writeFileSync(join(hostAgentsSkills, 'product-prd', 'SKILL.md'), '# PRD\n');

            mkdirSync(join(hostCodexSkills, 'archify'), { recursive: true });
            writeFileSync(join(hostCodexSkills, 'archify', 'SKILL.md'), '# Archify\n');
            mkdirSync(join(hostCodexSkills, '.system', 'internal'), { recursive: true });
            writeFileSync(join(hostCodexSkills, '.system', 'internal', 'SKILL.md'), '# System\n');

            mkdirSync(hostAgySkills, { recursive: true });
            symlinkSync(join(hostAgentsSkills, 'brainstorming'), join(hostAgySkills, 'brainstorming'), 'dir');
            mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'bin'), { recursive: true });
            mkdirSync(join(hostHome, '.gemini', 'antigravity-cli', 'builtin'), { recursive: true });
            mkdirSync(userRoot, { recursive: true });

            // Pre-create a custom member skill and Codex .system folder to verify neither is clobbered
            const codexSkillsDir = join(lmcHome, 'shared-profiles', 'acct_member', 'codex-home', 'skills');
            mkdirSync(join(codexSkillsDir, 'member-custom'), { recursive: true });
            writeFileSync(join(codexSkillsDir, 'member-custom', 'SKILL.md'), '# Custom\n');
            mkdirSync(join(codexSkillsDir, '.system'), { recursive: true });
            writeFileSync(join(codexSkillsDir, '.system', 'keep.txt'), 'ok');

            const homeOptions = {
                accountId: 'acct_member',
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                hostCodexHomeDir: join(hostHome, '.codex'),
                userRoot,
            };
            const codexHome = prepareCodexSharedAccountHome(homeOptions);
            expect(readFileSync(join(codexHome.codexHomeDir, 'skills', 'archify', 'SKILL.md'), 'utf8')).toBe('# Archify\n');
            expect(readFileSync(join(codexHome.codexHomeDir, 'skills', 'brainstorming', 'SKILL.md'), 'utf8')).toBe('# Brainstorming\n');
            expect(readFileSync(join(codexHome.codexHomeDir, 'skills', 'product-prd', 'SKILL.md'), 'utf8')).toBe('# PRD\n');
            expect(readFileSync(join(codexHome.codexHomeDir, 'skills', 'member-custom', 'SKILL.md'), 'utf8')).toBe('# Custom\n');
            expect(readFileSync(join(codexHome.codexHomeDir, 'skills', '.system', 'keep.txt'), 'utf8')).toBe('ok');
            expect(existsSync(join(userRoot, '.agents', 'skills', 'product-prd', 'SKILL.md'))).toBe(true);

            const agyIso = prepareAgySharedAccountIsolation({
                accountId: 'acct_member',
                workspaceDir: userRoot,
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                nodeExecutable: '/usr/local/bin/node',
                bridgeScriptPath: '/opt/lmc/antigravity-mcp.cjs',
            });
            linkCleanups.push(() => agyIso.cleanupLinksForTesting?.());
            expect(readFileSync(join(agyIso.agyCliHomeDir, 'skills', 'brainstorming', 'SKILL.md'), 'utf8')).toBe('# Brainstorming\n');
            expect(readFileSync(join(agyIso.agyCliHomeDir, 'skills', 'product-prd', 'SKILL.md'), 'utf8')).toBe('# PRD\n');
            expect(readFileSync(join(agyIso.profileHomeDir, '.agents', 'skills', 'product-prd', 'SKILL.md'), 'utf8')).toBe('# PRD\n');

            // Deleting a host skill prunes the stale symlink on the next sync without touching user folders
            rmSync(join(hostAgentsSkills, 'product-prd'), { recursive: true, force: true });
            ensureSharedSkillsDirLinks([hostCodexSkills, hostAgentsSkills], join(codexHome.codexHomeDir, 'skills'));
            expect(() => lstatSync(join(codexHome.codexHomeDir, 'skills', 'product-prd'))).toThrow();
            expect(existsSync(join(codexHome.codexHomeDir, 'skills', 'member-custom', 'SKILL.md'))).toBe(true);

            // Default Codex isolated config enforces at least 256 KiB project_doc_max_bytes for 64K CJK UTF-8 pinned contexts
            const defaultConfig = readFileSync(join(codexHome.codexHomeDir, 'config.toml'), 'utf8');
            expect(defaultConfig).toContain('project_doc_max_bytes = 262144');

            // Smaller host value is bumped to 262144; larger host value is preserved without duplicate keys; huge values are clamped
            writeFileSync(join(hostHome, '.codex', 'config.toml'), 'model = "gpt-5.4"\nproject_doc_max_bytes = 32768\n');
            prepareCodexSharedAccountHome(homeOptions);
            const bumpedConfig = readFileSync(join(codexHome.codexHomeDir, 'config.toml'), 'utf8');
            expect(bumpedConfig.match(/project_doc_max_bytes/g)).toHaveLength(1);
            expect(bumpedConfig).toContain('project_doc_max_bytes = 262144');

            writeFileSync(join(hostHome, '.codex', 'config.toml'), 'model = "gpt-5.4"\nproject_doc_max_bytes = 524288\n');
            prepareCodexSharedAccountHome(homeOptions);
            const preservedConfig = readFileSync(join(codexHome.codexHomeDir, 'config.toml'), 'utf8');
            expect(preservedConfig.match(/project_doc_max_bytes/g)).toHaveLength(1);
            expect(preservedConfig).toContain('project_doc_max_bytes = 524288');

            writeFileSync(join(hostHome, '.codex', 'config.toml'), 'model = "gpt-5.4"\nproject_doc_max_bytes = 1e21\n');
            prepareCodexSharedAccountHome(homeOptions);
            const clampedConfig = readFileSync(join(codexHome.codexHomeDir, 'config.toml'), 'utf8');
            expect(clampedConfig.match(/project_doc_max_bytes/g)).toHaveLength(1);
            expect(clampedConfig).toContain('project_doc_max_bytes = 16777216');
        });
    });
});
