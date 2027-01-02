import {
    chmodSync,
    closeSync,
    constants as fsConstants,
    copyFileSync,
    existsSync,
    fstatSync,
    linkSync,
    lstatSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    rmdirSync,
    statSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { configuration } from '@/configuration';
import { isExactKnownStockAgyBridge } from '@/codex/antigravityBridgeScript';
import { projectPath } from '@/projectPath';
import { logger } from '@/ui/logger';
import { resolveNodeExecutable } from '@/utils/nodeExecutable';
import {
    AGY_MAX_RULE_FILE_BYTES,
    materializeAgyPinnedContextPlugin,
    materializeMarketplaceSkillsAndWorkflows,
    renderAiPersonalizationPromptBlock,
    renderMarketplaceCatalogPromptBlock,
    renderPinnedContextsPromptBlock,
    type MarketplaceRuntimeBundle,
} from '@/modules/marketplace/marketplaceRuntime';
import {
    syncSharedUserRulesFiles,
    YULOR_PLATFORM_ON_DEMAND_PLAYBOOKS,
    type SharedAccountPortRange,
    type SharedLanDeviceEntry,
} from './sharedUserEnv';

const SAFE_ACCOUNT_ID = /^[\w-]{1,191}$/;
const SKILL_FILENAME = 'SKILL.md';
const MAX_SKILL_SCAN_DEPTH = 6;

const AGY_ONBOARDING_PBTXT = [
    'post_onboarding: {',
    '  completed_steps: POST_ONBOARDING_STEP_TYPE_MANAGER_WELCOME',
    '  completed_steps: POST_ONBOARDING_STEP_TYPE_USAGE_MODE',
    '  completed_steps: POST_ONBOARDING_STEP_TYPE_AGENT_CONFIGURATION',
    '  completed_steps: POST_ONBOARDING_STEP_TYPE_ADD_WORKSPACE',
    '}',
    '',
].join('\n');

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function assertSafeSharedAccountId(accountId: string): string {
    if (!SAFE_ACCOUNT_ID.test(accountId)) {
        throw new Error('Invalid shared account identifier');
    }
    return accountId;
}

function tryCanonicalPath(targetPath: string): string {
    const resolved = resolve(targetPath);
    let current = resolved;
    const suffix: string[] = [];
    while (true) {
        try {
            const realBase = realpathSync(current);
            return suffix.length > 0 ? join(realBase, ...suffix.reverse()) : realBase;
        } catch {
            const parent = dirname(current);
            if (parent === current) {
                return resolved;
            }
            suffix.push(basename(current));
            current = parent;
        }
    }
}

function isPathInsideDirectory(candidatePath: string, directoryPath: string): boolean {
    const rel = relative(tryCanonicalPath(directoryPath), tryCanonicalPath(candidatePath));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Read MCP servers declared in `<dir>/.mcp.json` (accepts either `{ mcpServers: { ... } }`
 * or top-level server map when `mcpServers` is omitted in plugin `.mcp.json`).
 */
export function readMcpJsonServers(
    mcpJsonPath: string,
    opts: { allowTopLevelMap?: boolean } = {},
): Record<string, Record<string, unknown>> {
    if (!existsSync(mcpJsonPath)) return {};
    try {
        const parsed = JSON.parse(readFileSync(mcpJsonPath, 'utf8'));
        if (!isPlainRecord(parsed)) return {};
        const rawMap = isPlainRecord(parsed.mcpServers)
            ? parsed.mcpServers
            : (opts.allowTopLevelMap ? parsed : null);
        if (!rawMap) return {};
        const servers: Record<string, Record<string, unknown>> = {};
        for (const [name, entry] of Object.entries(rawMap)) {
            if (!name || name === 'mcpServers' || !isPlainRecord(entry)) continue;
            if (typeof entry.command !== 'string' && typeof entry.url !== 'string' && typeof entry.serverUrl !== 'string') {
                continue;
            }
            servers[name] = { ...entry };
        }
        return servers;
    } catch (error) {
        logger.debug(`[sharedAccountIsolation] Ignoring unreadable MCP config at ${mcpJsonPath}:`, error);
        return {};
    }
}

function normalizeMcpServersForCodex(
    servers: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [name, entry] of Object.entries(servers)) {
        if (typeof entry.command === 'string' && entry.command.trim().length > 0) {
            const mapped: Record<string, unknown> = { command: entry.command };
            if (Array.isArray(entry.args)) {
                mapped.args = entry.args.filter((item): item is string => typeof item === 'string');
            }
            if (isPlainRecord(entry.env)) {
                const envMap: Record<string, string> = {};
                for (const [k, v] of Object.entries(entry.env)) {
                    if (typeof v === 'string') envMap[k] = v;
                }
                mapped.env = envMap;
            }
            if (typeof entry.cwd === 'string' && entry.cwd.trim().length > 0) {
                mapped.cwd = entry.cwd;
            }
            out[name] = mapped;
        } else {
            const url = typeof entry.url === 'string'
                ? entry.url
                : (typeof entry.serverUrl === 'string' ? entry.serverUrl : undefined);
            if (url && url.trim().length > 0) {
                const mapped: Record<string, unknown> = { url };
                if (isPlainRecord(entry.headers)) {
                    const headers: Record<string, string> = {};
                    for (const [k, v] of Object.entries(entry.headers)) {
                        if (typeof v === 'string') headers[k] = v;
                    }
                    mapped.http_headers = headers;
                } else if (isPlainRecord(entry.http_headers)) {
                    mapped.http_headers = entry.http_headers;
                }
                out[name] = mapped;
            }
        }
    }
    return out;
}

function collectSkillNamesUnderRoot(
    rootDir: string,
    names: Set<string>,
    prefix?: string,
): void {
    const walk = (dir: string, depth: number) => {
        if (!existsSync(dir)) return;
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.name.startsWith('.')) continue;
            const fullPath = join(dir, entry.name);
            if ((entry.isFile() || entry.isSymbolicLink()) && entry.name === SKILL_FILENAME) {
                const skillDirName = basename(dirname(fullPath));
                if (skillDirName) {
                    names.add(prefix ? `${prefix}:${skillDirName}` : skillDirName);
                }
                continue;
            }
            if (entry.isDirectory() && depth < MAX_SKILL_SCAN_DEPTH) {
                walk(fullPath, depth + 1);
            }
        }
    };
    walk(rootDir, 0);
}

function discoverLocalClaudePluginDirs(workspaceDir: string): string[] {
    const pluginsRoot = join(workspaceDir, '.claude', 'plugins');
    if (!existsSync(pluginsRoot)) return [];
    let entries;
    try {
        entries = readdirSync(pluginsRoot, { withFileTypes: true });
    } catch {
        return [];
    }
    const dirs: string[] = [];
    for (const entry of entries) {
        if (entry.name.startsWith('.') || !entry.isDirectory()) continue;
        const candidate = join(pluginsRoot, entry.name);
        const hasManifestOrContent =
            existsSync(join(candidate, '.claude-plugin', 'plugin.json')) ||
            existsSync(join(candidate, 'plugin.json')) ||
            existsSync(join(candidate, '.mcp.json')) ||
            existsSync(join(candidate, 'skills')) ||
            existsSync(join(candidate, 'commands')) ||
            existsSync(join(candidate, 'agents'));
        if (hasManifestOrContent) {
            dirs.push(candidate);
        }
    }
    return dirs.sort((a, b) => a.localeCompare(b));
}

export interface ClaudeSharedAccountIsolation {
    settingSources: ('user' | 'project' | 'local')[];
    strictMcpConfig: true;
    mcpServers: Record<string, Record<string, unknown>>;
    plugins: Array<{ type: 'local'; path: string }>;
    skills: string[] | 'all';
}

export interface ResolveClaudeSharedAccountIsolationOptions {
    managedMcpServers?: Record<string, Record<string, unknown>>;
    /** When true (e.g., legacy host-dir session override), ignore workspace `.mcp.json`, plugins, skills, and settings. */
    ignoreWorkspaceConfig?: boolean;
    /**
     * When true, `CLAUDE_CONFIG_DIR` points to the member's isolated `claude-home`
     * (empty `settings.json`, member-only `CLAUDE.md`, zero host MCPs/plugins, plus
     * linked shared host skills). Enables `'user'` setting source and `'all'` skills
     * so shared host skills work natively without leaking host settings or MCPs.
     */
    isolatedUserConfigDir?: boolean;
}

/**
 * Build Claude SDK isolation options for a non-owner shared account session.
 * Blocks host `~/.claude` settings, `~/.claude.json` MCPs, and host plugins while
 * preserving the account's own workspace configuration and enabling shared host skills
 * whenever `CLAUDE_CONFIG_DIR` is isolated per account.
 * Host-managed MCP servers (when provided) always take precedence over workspace `.mcp.json`.
 */
export function resolveClaudeSharedAccountIsolation(
    workspaceDir: string,
    opts: ResolveClaudeSharedAccountIsolationOptions = {},
): ClaudeSharedAccountIsolation {
    const resolvedWorkspace = resolve(workspaceDir);
    const pluginDirs = opts.ignoreWorkspaceConfig ? [] : discoverLocalClaudePluginDirs(resolvedWorkspace);
    const mcpServers: Record<string, Record<string, unknown>> = {};

    if (!opts.ignoreWorkspaceConfig) {
        for (const pluginDir of pluginDirs) {
            Object.assign(
                mcpServers,
                readMcpJsonServers(join(pluginDir, '.mcp.json'), { allowTopLevelMap: true }),
            );
        }
        Object.assign(mcpServers, readMcpJsonServers(join(resolvedWorkspace, '.mcp.json')));
    }
    if (opts.managedMcpServers) {
        for (const [name, entry] of Object.entries(opts.managedMcpServers)) {
            if (name && isPlainRecord(entry)) {
                mcpServers[name] = { ...entry };
            }
        }
    }

    const skillNames = new Set<string>();
    if (!opts.ignoreWorkspaceConfig) {
        collectSkillNamesUnderRoot(join(resolvedWorkspace, '.claude', 'skills'), skillNames);
        collectSkillNamesUnderRoot(join(resolvedWorkspace, '.agents', 'skills'), skillNames);
        for (const pluginDir of pluginDirs) {
            const pluginName = basename(pluginDir);
            collectSkillNamesUnderRoot(join(pluginDir, 'skills'), skillNames);
            collectSkillNamesUnderRoot(join(pluginDir, 'skills'), skillNames, pluginName);
        }
    }

    const settingSources: ('user' | 'project' | 'local')[] = opts.isolatedUserConfigDir
        ? (opts.ignoreWorkspaceConfig ? ['user'] : ['user', 'project', 'local'])
        : (opts.ignoreWorkspaceConfig ? [] : ['project', 'local']);

    return {
        settingSources,
        strictMcpConfig: true,
        mcpServers,
        plugins: pluginDirs.map((path) => ({ type: 'local' as const, path })),
        skills: opts.isolatedUserConfigDir ? 'all' : [...skillNames].sort((a, b) => a.localeCompare(b)),
    };
}

function readParsedTomlFile(filePath: string): Record<string, unknown> {
    if (!existsSync(filePath)) return {};
    try {
        const parsed = parseToml(readFileSync(filePath, 'utf8'));
        return isPlainRecord(parsed) ? parsed : {};
    } catch (error) {
        logger.debug(`[sharedAccountIsolation] Ignoring unreadable TOML config at ${filePath}:`, error);
        return {};
    }
}

function expandLeadingTilde(rawPath: string, homeDir: string): string {
    if (rawPath === '~') return homeDir;
    if (rawPath.startsWith('~/') || rawPath.startsWith(`~${sep}`)) {
        return join(homeDir, rawPath.slice(2));
    }
    return rawPath;
}

export interface ResolveCodexSharedAccountIsolationOptions {
    workspaceDir: string;
    managedMcpServers?: Record<string, Record<string, unknown>>;
    sessionMcpServers?: Record<string, unknown>;
    /** When true (e.g., legacy host-dir session override), ignore workspace `.mcp.json`/`.codex/config.toml` while keeping host skills shared. */
    ignoreWorkspaceConfig?: boolean;
    homeDir?: string;
    codexHomeDir?: string;
}

export interface CodexSharedAccountIsolation {
    startupCliArgs: string[];
    threadConfig: Record<string, unknown>;
}

/**
 * Build Codex app-server CLI flags and per-thread `config` overrides for a
 * non-owner shared account session so host global plugins, MCP servers, hooks,
 * apps, and skills are disabled while keeping host auth and loading the
 * account's own `.mcp.json` / `.codex/config.toml` / `.agents/skills`.
 */
export function resolveCodexSharedAccountIsolation(
    opts: ResolveCodexSharedAccountIsolationOptions,
): CodexSharedAccountIsolation {
    const homeDir = resolve(opts.homeDir ?? os.homedir());
    const codexHomeDir = resolve(
        expandLeadingTilde(opts.codexHomeDir ?? process.env.CODEX_HOME ?? join(homeDir, '.codex'), homeDir),
    );
    const workspaceDir = resolve(opts.workspaceDir);
    const ignoreWorkspace = opts.ignoreWorkspaceConfig === true;

    const hostConfig = readParsedTomlFile(join(codexHomeDir, 'config.toml'));
    const accountConfig = ignoreWorkspace ? {} : readParsedTomlFile(join(workspaceDir, '.codex', 'config.toml'));

    const accountPluginsTable = isPlainRecord(accountConfig.plugins) ? accountConfig.plugins : {};
    const accountHasEnabledPlugins = Object.values(accountPluginsTable).some(
        (entry) => isPlainRecord(entry) && entry.enabled === true,
    );

    // Native `--disable <feature>` (Codex 0.50+) replaces the `-c features.<name>=false`
    // overrides that Codex 0.175+ deprecates as startup CLI flags.
    const startupCliArgs: string[] = [
        '--disable', 'apps',
        '--disable', 'hooks',
        '--disable', 'plugin_hooks',
    ];
    if (!accountHasEnabledPlugins) {
        startupCliArgs.push('--disable', 'plugins');
    }

    const threadConfig: Record<string, unknown> = {
        'features.apps': false,
        'features.hooks': false,
        'features.plugin_hooks': false,
    };

    if (!accountHasEnabledPlugins) {
        threadConfig['features.plugins'] = false;
    } else {
        const pluginsOverride: Record<string, unknown> = {};
        const hostPlugins = isPlainRecord(hostConfig.plugins) ? hostConfig.plugins : {};
        for (const pluginId of Object.keys(hostPlugins)) {
            pluginsOverride[pluginId] = { enabled: false };
        }
        for (const [pluginId, pluginCfg] of Object.entries(accountPluginsTable)) {
            if (isPlainRecord(pluginCfg)) {
                pluginsOverride[pluginId] = { ...pluginCfg };
            }
        }
        if (Object.keys(pluginsOverride).length > 0) {
            threadConfig.plugins = pluginsOverride;
        }
    }

    // Host skills are shared across all users on the host; preserve only explicit
    // per-account workspace skill overrides from `.codex/config.toml`.
    const skillConfigEntries: Array<{ path: string; enabled: boolean }> = [];
    const accountSkillsTable = isPlainRecord(accountConfig.skills) ? accountConfig.skills : {};
    const accountSkillConfigList = Array.isArray(accountSkillsTable.config) ? accountSkillsTable.config : [];
    for (const item of accountSkillConfigList) {
        if (isPlainRecord(item) && typeof item.path === 'string' && typeof item.enabled === 'boolean') {
            skillConfigEntries.push({ path: item.path, enabled: item.enabled });
        }
    }
    if (skillConfigEntries.length > 0) {
        threadConfig.skills = { config: skillConfigEntries };
    }

    // Build isolated MCP server map: disable every host MCP server, layer the
    // account's own `.mcp.json` + `.codex/config.toml` servers, then enforce `happy`.
    const accountMcpFromJson = ignoreWorkspace
        ? {}
        : normalizeMcpServersForCodex(readMcpJsonServers(join(workspaceDir, '.mcp.json')));
    const accountMcpFromToml: Record<string, Record<string, unknown>> = {};
    if (isPlainRecord(accountConfig.mcp_servers)) {
        for (const [name, entry] of Object.entries(accountConfig.mcp_servers)) {
            if (isPlainRecord(entry)) {
                accountMcpFromToml[name] = { ...entry };
            }
        }
    }
    const managedCodexMcps = normalizeMcpServersForCodex(opts.managedMcpServers ?? {});
    const combinedAccountMcps: Record<string, Record<string, unknown>> = {
        ...accountMcpFromJson,
        ...accountMcpFromToml,
        ...managedCodexMcps,
    };

    const mcpServersOverride: Record<string, unknown> = {};
    const hostMcpServers = isPlainRecord(hostConfig.mcp_servers) ? hostConfig.mcp_servers : {};
    for (const hostMcpName of Object.keys(hostMcpServers)) {
        mcpServersOverride[hostMcpName] = { enabled: false };
    }
    for (const [name, accountEntry] of Object.entries(combinedAccountMcps)) {
        const isStdio = typeof accountEntry.command === 'string' && accountEntry.command.trim().length > 0;
        const isHttp = !isStdio && typeof accountEntry.url === 'string' && accountEntry.url.trim().length > 0;
        if (Object.prototype.hasOwnProperty.call(hostMcpServers, name)) {
            // Keep collision overrides strictly single-transport so Codex 0.177+ never rejects
            // `args`/`env` on `streamable_http` or `http_headers` on `stdio`. Note: Codex merges
            // TOML tables recursively, so real credential isolation relies on fail-closed
            // `prepareCodexSharedAccountHome` providing an empty `config.toml` with zero host MCPs.
            if (isHttp) {
                const { command: _cmd, args: _args, env: _env, cwd: _cwd, ...httpEntry } = accountEntry;
                mcpServersOverride[name] = {
                    enabled: true,
                    http_headers: {},
                    env_http_headers: {},
                    ...httpEntry,
                };
            } else if (isStdio) {
                const {
                    url: _url,
                    http_headers: _hh,
                    env_http_headers: _ehh,
                    bearer_token_env_var: _bt,
                    ...stdioEntry
                } = accountEntry;
                mcpServersOverride[name] = {
                    enabled: true,
                    env: {},
                    args: [],
                    ...stdioEntry,
                };
            } else {
                mcpServersOverride[name] = { enabled: true, ...accountEntry };
            }
        } else {
            mcpServersOverride[name] = { ...accountEntry };
        }
    }
    for (const [name, sessionServer] of Object.entries(opts.sessionMcpServers ?? {})) {
        mcpServersOverride[name] = sessionServer;
    }

    threadConfig.mcp_servers = mcpServersOverride;
    return { startupCliArgs, threadConfig };
}

const SAFE_CODEX_SCALAR_RE = /^[a-zA-Z0-9._:/-]{1,64}$/;

function ensureFileLinkOrHardlink(targetPath: string, linkPath: string, platform: NodeJS.Platform): boolean {
    if (!existsSync(targetPath)) return false;
    try {
        const st = lstatSync(linkPath);
        if (st.isSymbolicLink()) {
            try {
                if (realpathSync(linkPath) === realpathSync(targetPath)) return true;
            } catch {}
            unlinkSync(linkPath);
        } else if (st.isFile()) {
            try {
                const targetStat = lstatSync(targetPath);
                if (st.ino && targetStat.ino && st.ino === targetStat.ino && st.dev === targetStat.dev) {
                    return true;
                }
            } catch {}
            unlinkSync(linkPath);
        } else {
            return false;
        }
    } catch {
        // Does not exist yet.
    }
    try {
        symlinkSync(targetPath, linkPath, 'file');
        return true;
    } catch (symlinkErr) {
        if (platform === 'win32') {
            try {
                linkSync(targetPath, linkPath);
                return true;
            } catch (hardlinkErr) {
                logger.debug(`[sharedAccountIsolation] Could not link ${linkPath} -> ${targetPath}:`, hardlinkErr);
                return false;
            }
        }
        logger.debug(`[sharedAccountIsolation] Could not symlink ${linkPath} -> ${targetPath}:`, symlinkErr);
        return false;
    }
}

/**
 * Strictly link `linkPath` -> `targetPath` (symlink on POSIX, hardlink first on
 * Win32 so non-admin users never fail). Unlike `ensureFileLinkOrHardlink`, if
 * `linkPath` already exists as an unrelated local file (for example an earlier
 * isolated profile that auto-generated its own `installation_id`), this replaces
 * it so all shared accounts on the same host share the single host file cleanly.
 */
function ensureStrictFileLink(targetPath: string, linkPath: string, platform: NodeJS.Platform): boolean {
    if (!existsSync(targetPath)) return false;
    mkdirSync(dirname(linkPath), { recursive: true, mode: 0o700 });
    try {
        const targetStat = statSync(targetPath);
        const linkLstat = lstatSync(linkPath);
        if (linkLstat.isSymbolicLink()) {
            try {
                if (realpathSync(linkPath) === realpathSync(targetPath)) return true;
            } catch {}
            unlinkSync(linkPath);
        } else if (linkLstat.isFile()) {
            if (linkLstat.dev === targetStat.dev && linkLstat.ino === targetStat.ino && targetStat.ino !== 0) {
                return true;
            }
            unlinkSync(linkPath);
        } else {
            return false;
        }
    } catch {
        // Does not exist yet.
    }
    if (platform === 'win32') {
        try {
            linkSync(targetPath, linkPath);
            return true;
        } catch (hardlinkErr) {
            try {
                symlinkSync(targetPath, linkPath, 'file');
                return true;
            } catch (symlinkErr) {
                logger.debug(`[sharedAccountIsolation] Could not link ${linkPath} -> ${targetPath}:`, hardlinkErr, symlinkErr);
                return false;
            }
        }
    }
    try {
        symlinkSync(targetPath, linkPath, 'file');
        return true;
    } catch (symlinkErr) {
        try {
            linkSync(targetPath, linkPath);
            return true;
        } catch (hardlinkErr) {
            logger.debug(`[sharedAccountIsolation] Could not link ${linkPath} -> ${targetPath}:`, symlinkErr, hardlinkErr);
            return false;
        }
    }
}

/**
 * Safely remove ONLY a directory symlink/junction reparse point without ever
 * touching files inside its target directory.
 */
function removeLegacyDirectoryLink(linkPath: string): boolean {
    try {
        const st = lstatSync(linkPath);
        if (!st.isSymbolicLink()) return false;
        try {
            unlinkSync(linkPath);
            return true;
        } catch {
            rmdirSync(linkPath);
            return true;
        }
    } catch {
        return false;
    }
}

export interface PrepareCodexSharedAccountHomeOptions {
    accountId: string;
    lmcHomeDir?: string;
    hostHomeDir?: string;
    hostCodexHomeDir?: string;
    userRoot?: string;
    spaceId?: string;
    /** Optional shared company knowledge Space this session may read but never write. */
    sharedReadOnlySpaceId?: string;
    memoryEnabled?: boolean;
    lanDevices?: SharedLanDeviceEntry[];
    sshConfigPath?: string;
    portRange?: SharedAccountPortRange;
    aiPersonalizationBlock?: string;
    pinnedContextsBlock?: string;
    marketplaceCatalogBlock?: string;
    /** Optional profile subfolder variant (e.g. `'quick-ask'`) so isolated modes never clobber the account's normal profile. */
    profileVariant?: 'quick-ask';
    useHostAdminToolchain?: boolean;
    platform?: NodeJS.Platform;
}

export interface CodexSharedAccountHome {
    codexHomeDir: string;
    configPath: string;
    agentsMdPath: string;
    authLinked: boolean;
    /** Compatibility flag: true when the host ID was provisioned as a private copy. */
    installationIdLinked: boolean;
}

// Codex opens installation_id for writing even when the ID already exists.
// Never truncate or chmod a legacy link (including Windows hardlinks).
function copyCodexInstallationId(hostDir: string, memberDir: string): boolean {
    const source = join(hostDir, 'installation_id');
    const destination = join(memberDir, 'installation_id');
    const previous = lstatSync(destination, { throwIfNoEntry: false });
    if (previous?.isSymbolicLink() || (previous?.isFile() && previous.nlink > 1)) {
        rmSync(destination, { force: true });
    }
    // An absent host ID is valid on first run. Keep an existing independent
    // member ID and otherwise let Codex initialize one.
    if (!lstatSync(source, { throwIfNoEntry: false })?.isFile()) return false;
    const fd = openSync(source, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    let text: string;
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > 4096) return false;
        text = readFileSync(fd, 'utf8');
        if (!text.trim() || text.includes('\0')) return false;
    } finally {
        closeSync(fd);
    }

    // Publish a complete file in one rename, even when sessions start together.
    const staging = join(memberDir, `.installation_id-${randomUUID()}`);
    const output = openSync(staging, 'wx', 0o600);
    try {
        try {
            writeFileSync(output, text);
        } finally {
            closeSync(output);
        }
        renameSync(staging, destination);
    } finally {
        rmSync(staging, { force: true });
    }
    return true;
}

/**
 * Prepare an isolated `CODEX_HOME` for a non-owner shared account so Codex
 * NEVER reads host `~/.codex/AGENTS.md`, host `~/.codex/config.toml`
 * (MCPs, plugins, hooks, skills, projects), or host Codex session history,
 * while linking host `auth.json` and copying the device ID into a writable file.
 */
export function prepareCodexSharedAccountHome(
    opts: PrepareCodexSharedAccountHomeOptions,
): CodexSharedAccountHome {
    const safeAccountId = assertSafeSharedAccountId(opts.accountId);
    const lmcHomeDir = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const hostCodexHomeDir = resolve(
        expandLeadingTilde(opts.hostCodexHomeDir ?? process.env.CODEX_HOME ?? join(hostHomeDir, '.codex'), hostHomeDir),
    );
    const platform = opts.platform ?? process.platform;

    const profileRoot = opts.profileVariant
        ? join(lmcHomeDir, 'shared-profiles', safeAccountId, opts.profileVariant)
        : join(lmcHomeDir, 'shared-profiles', safeAccountId);
    const codexHomeDir = join(profileRoot, 'codex-home');
    if (!isPathInsideDirectory(codexHomeDir, join(lmcHomeDir, 'shared-profiles'))
        || tryCanonicalPath(codexHomeDir) === tryCanonicalPath(hostCodexHomeDir)) {
        throw new Error('Invalid shared Codex profile directory');
    }
    mkdirSync(codexHomeDir, { recursive: true, mode: 0o700 });

    const authLinked = ensureFileLinkOrHardlink(
        join(hostCodexHomeDir, 'auth.json'),
        join(codexHomeDir, 'auth.json'),
        platform,
    );
    const installationIdLinked = copyCodexInstallationId(hostCodexHomeDir, codexHomeDir);

    const hostConfig = readParsedTomlFile(join(hostCodexHomeDir, 'config.toml'));
    const tomlLines: string[] = [
        '# Managed by Yulor for isolated shared-account Codex runtime.',
        '# Zero host MCP servers, plugins, hooks, or private instructions; host skills are shared.',
    ];
    for (const key of ['model', 'model_reasoning_effort', 'personality'] as const) {
        const val = hostConfig[key];
        if (typeof val === 'string' && SAFE_CODEX_SCALAR_RE.test(val)) {
            tomlLines.push(`${key} = ${JSON.stringify(val)}`);
        }
    }
    const MIN_CODEX_PROJECT_DOC_BYTES = 262144; // 256 KiB covers 64K CJK UTF-8 pinned contexts + managed rules
    const MAX_CODEX_PROJECT_DOC_BYTES = 16 * 1024 * 1024;
    const configuredProjectDocBytes =
        typeof hostConfig.project_doc_max_bytes === 'number' && Number.isFinite(hostConfig.project_doc_max_bytes)
            ? Math.min(MAX_CODEX_PROJECT_DOC_BYTES, Math.max(0, Math.floor(hostConfig.project_doc_max_bytes)))
            : 0;
    tomlLines.push(`project_doc_max_bytes = ${Math.max(MIN_CODEX_PROJECT_DOC_BYTES, configuredProjectDocBytes)}`);
    tomlLines.push(
        '',
        '[features]',
        'apps = false',
        'hooks = false',
        'plugin_hooks = false',
        'plugins = false',
        '',
    );
    const configPath = join(codexHomeDir, 'config.toml');
    writeFileSync(configPath, tomlLines.join('\n'), { mode: 0o600 });

    if (opts.profileVariant !== 'quick-ask') {
        ensureSharedSkillsDirLinks(
            [join(hostCodexHomeDir, 'skills'), join(hostHomeDir, '.agents', 'skills')],
            join(codexHomeDir, 'skills'),
            platform,
        );
        if (opts.userRoot && tryCanonicalPath(opts.userRoot) !== tryCanonicalPath(hostHomeDir)) {
            ensureSharedSkillsDirLinks(
                [join(hostHomeDir, '.agents', 'skills'), join(hostCodexHomeDir, 'skills')],
                join(resolve(opts.userRoot), '.agents', 'skills'),
                platform,
            );
        }
    }

    const agentsMdPath = join(codexHomeDir, 'AGENTS.md');
    syncSharedUserRulesFiles({
        userRoot: opts.userRoot ?? profileRoot,
        useHostAdminToolchain: opts.useHostAdminToolchain,
        spaceId: opts.spaceId,
        sharedReadOnlySpaceId: opts.sharedReadOnlySpaceId,
        memoryEnabled: opts.memoryEnabled,
        devices: opts.lanDevices,
        sshConfigPath: opts.sshConfigPath,
        portRange: opts.portRange,
        aiPersonalizationBlock: opts.aiPersonalizationBlock,
        pinnedContextsBlock: opts.pinnedContextsBlock,
        marketplaceCatalogBlock: opts.marketplaceCatalogBlock,
        omitUserRootPinnedContexts: true,
        omitUserRootCatalog: true,
        extraManagedTargets: [agentsMdPath],
    });

    return {
        codexHomeDir,
        configPath,
        agentsMdPath,
        authLinked,
        installationIdLinked,
    };
}

function ensureDirectoryLink(targetPath: string, linkPath: string, platform: NodeJS.Platform): void {
    if (!existsSync(targetPath)) return;
    try {
        const st = lstatSync(linkPath);
        if (st.isSymbolicLink()) return;
        return;
    } catch {
        // Does not exist yet; create link below.
    }
    try {
        symlinkSync(targetPath, linkPath, platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
        logger.debug(`[sharedAccountIsolation] Could not link ${linkPath} -> ${targetPath}:`, error);
    }
}

function resolveAgyBridgeScriptPath(lmcHomeDir: string): string {
    const installedBridge = join(lmcHomeDir, 'antigravity-mcp.cjs');
    const releaseBridge = resolve(projectPath(), 'scripts', 'antigravity-mcp.cjs');
    if (existsSync(installedBridge)) {
        // Preserve any custom user-authored bridge script (exact hash check — even appended
        // custom lines are preserved); automatically prefer the current release bridge (already
        // mounted RO in Linux bwrap via agentProjectDir) over exact known stock legacy shims.
        try {
            const existing = readFileSync(installedBridge);
            const releaseBuf = existsSync(releaseBridge) ? readFileSync(releaseBridge) : null;
            if (!isExactKnownStockAgyBridge(existing, releaseBuf)) {
                return installedBridge;
            }
        } catch {
            return installedBridge;
        }
        if (existsSync(releaseBridge)) return releaseBridge;
        return installedBridge;
    }
    return releaseBridge;
}

function normalizeMcpServersForAgy(
    servers: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [name, entry] of Object.entries(servers)) {
        if (typeof entry.command === 'string' && entry.command.trim().length > 0) {
            const mapped: Record<string, unknown> = { command: entry.command };
            if (Array.isArray(entry.args)) {
                mapped.args = entry.args.filter((item): item is string => typeof item === 'string');
            }
            if (isPlainRecord(entry.env)) {
                mapped.env = entry.env;
            }
            out[name] = mapped;
        } else {
            const url = typeof entry.url === 'string'
                ? entry.url
                : (typeof entry.serverUrl === 'string' ? entry.serverUrl : undefined);
            if (url && url.trim().length > 0) {
                const mapped: Record<string, unknown> = { url };
                if (isPlainRecord(entry.headers)) {
                    mapped.headers = entry.headers;
                }
                out[name] = mapped;
            }
        }
    }
    return out;
}

const EPHEMERAL_SHARED_MCP_PROXY_URL = /^http:\/\/127\.0\.0\.1:\d+\/mcp\//;

function stripStaleManagedProxyServers(
    servers: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const [name, entry] of Object.entries(servers)) {
        const url = typeof entry.url === 'string'
            ? entry.url
            : (typeof entry.serverUrl === 'string' ? entry.serverUrl : '');
        if (EPHEMERAL_SHARED_MCP_PROXY_URL.test(url)) {
            continue;
        }
        out[name] = entry;
    }
    return out;
}

function ensureManagedPluginLink(targetPath: string, linkPath: string, platform: NodeJS.Platform): boolean {
    if (!existsSync(targetPath)) return false;
    try {
        const st = lstatSync(linkPath);
        if (st.isSymbolicLink()) {
            try {
                if (realpathSync(linkPath) === realpathSync(targetPath)) return true;
            } catch {}
            unlinkSync(linkPath);
        } else {
            return false;
        }
    } catch {
        // Does not exist yet.
    }
    try {
        symlinkSync(targetPath, linkPath, platform === 'win32' ? 'junction' : 'dir');
        return true;
    } catch (error) {
        logger.debug(`[sharedAccountIsolation] Could not link plugin ${linkPath} -> ${targetPath}:`, error);
        return false;
    }
}

/**
 * Merge-link shared host skill directories into a member's isolated `skills/` directory
 * (POSIX directory symlinks or Windows junctions — no admin required). Preserves any
 * real user-created skill folders and hidden engine folders (such as Codex `.system`),
 * updates outdated symlinks, and prunes stale broken symlinks.
 */
const BLOCKED_SHARED_SKILL_FILES = new Set(['.mcp.json', 'mcp.json', 'hooks.json', '.env']);
const BLOCKED_SHARED_SKILL_DIRS = new Set(['.git', 'hooks', 'node_modules', '__pycache__']);
const EXECUTABLE_SKILL_EXTENSIONS = new Set([
    '.sh', '.bash', '.zsh', '.fish', '.csh',
    '.py', '.rb', '.pl', '.php',
    '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts',
    '.ps1', '.psm1', '.bat', '.cmd', '.exe', '.dll', '.dylib', '.so', '.bin',
]);

function skillContainsBlockedArtifacts(skillDir: string, depth = 0): boolean {
    if (depth > 5) return false;
    let entries;
    try {
        entries = readdirSync(skillDir, { withFileTypes: true });
    } catch {
        return true;
    }
    for (const entry of entries) {
        const lower = entry.name.toLowerCase();
        if (entry.isDirectory() && (lower === 'hooks' || lower === '.hooks')) return true;
        if (entry.isFile() && BLOCKED_SHARED_SKILL_FILES.has(lower)) return true;
        if (entry.isDirectory() && !entry.isSymbolicLink() && !BLOCKED_SHARED_SKILL_DIRS.has(lower)) {
            if (skillContainsBlockedArtifacts(join(skillDir, entry.name), depth + 1)) return true;
        }
    }
    return false;
}

function unlockTreeForCleanup(targetPath: string, depth = 0): void {
    if (depth > 8) return;
    let st;
    try {
        st = lstatSync(targetPath);
    } catch {
        return;
    }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
        if (process.platform !== 'win32') {
            try { chmodSync(targetPath, 0o700); } catch {}
        }
        try {
            for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
                unlockTreeForCleanup(join(targetPath, entry.name), depth + 1);
            }
        } catch {}
    } else if (st.isFile() && process.platform !== 'win32') {
        try { chmodSync(targetPath, 0o600); } catch {}
    }
}

function copySkillReadOnlyTree(srcDir: string, dstDir: string, depth = 0): number {
    if (depth > 6) return 0;
    let srcStat;
    try {
        srcStat = lstatSync(srcDir);
    } catch {
        return 0;
    }
    if (!srcStat.isDirectory() || srcStat.isSymbolicLink()) return 0;
    mkdirSync(dstDir, { recursive: true, mode: 0o700 });
    let copiedFiles = 0;
    let entries;
    try {
        entries = readdirSync(srcDir, { withFileTypes: true });
    } catch {
        return 0;
    }
    for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const lower = entry.name.toLowerCase();
        if (entry.name.startsWith('.') || BLOCKED_SHARED_SKILL_FILES.has(lower)) continue;
        const srcEntry = join(srcDir, entry.name);
        const dstEntry = join(dstDir, entry.name);
        if (entry.isDirectory()) {
            if (BLOCKED_SHARED_SKILL_DIRS.has(lower)) continue;
            copiedFiles += copySkillReadOnlyTree(srcEntry, dstEntry, depth + 1);
        } else if (entry.isFile()) {
            const ext = extname(lower);
            if (EXECUTABLE_SKILL_EXTENSIONS.has(ext)) continue;
            try {
                const st = lstatSync(srcEntry);
                if (!st.isFile() || st.isSymbolicLink() || st.size > 2 * 1024 * 1024) continue;
                if (process.platform !== 'win32' && (st.mode & 0o111) !== 0) continue;
                const data = readFileSync(srcEntry);
                const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
                const fd = openSync(dstEntry, flags, 0o444);
                try {
                    writeFileSync(fd, data);
                } finally {
                    closeSync(fd);
                }
                if (process.platform !== 'win32') {
                    try { chmodSync(dstEntry, 0o444); } catch {}
                }
                copiedFiles += 1;
            } catch {
                // Skip unreadable or conflicting file safely.
            }
        }
    }
    if (process.platform !== 'win32') {
        try { chmodSync(dstDir, 0o755); } catch {}
    }
    return copiedFiles;
}

const MANAGED_SHARED_SKILL_MARKER = '.lmc-managed-skill';

function isManagedSharedSkillSnapshot(dirPath: string): boolean {
    try {
        const marker = join(dirPath, MANAGED_SHARED_SKILL_MARKER);
        return lstatSync(marker).isFile();
    } catch {
        return false;
    }
}

/**
 * Share host skill directories into a shared member's isolated skills directory
 * as **read-only snapshot copies** (0o444 files inside isolated member dirs) rather than
 * writable symlinks, preventing shared agents from modifying host owner skills
 * or persisting backdoors. Automatically skips skills containing `.mcp.json` or
 * `hooks`, skips symlinks and executable scripts/binaries, and preserves the
 * member's own custom skill folders cleanly via `.lmc-managed-skill` markers.
 */
export function ensureSharedSkillsDirLinks(
    sourceDirs: string[],
    destSkillsDir: string,
    _platform: NodeJS.Platform = process.platform,
): string[] {
    const resolvedDest = resolve(destSkillsDir);
    const canonicalDest = tryCanonicalPath(resolvedDest);
    const skillTargets = new Map<string, string>();

    for (const rawSource of sourceDirs) {
        if (!rawSource) continue;
        const resolvedSource = resolve(rawSource);
        if (!existsSync(resolvedSource)) continue;
        if (tryCanonicalPath(resolvedSource) === canonicalDest) continue;
        let entries;
        try {
            entries = readdirSync(resolvedSource, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (!entry.name || entry.name.startsWith('.') || entry.name.includes('/') || entry.name.includes('\\')) {
                continue;
            }
            if (skillTargets.has(entry.name)) continue;
            const entryPath = join(resolvedSource, entry.name);
            try {
                const realTarget = realpathSync(entryPath);
                if (!statSync(realTarget).isDirectory()) continue;
                if (skillContainsBlockedArtifacts(realTarget)) continue;
                skillTargets.set(entry.name, realTarget);
            } catch {
                // Skip broken symlinks or unreadable entries in source dir.
            }
        }
    }

    if (skillTargets.size === 0 && !existsSync(resolvedDest)) {
        return [];
    }

    removeLegacyDirectoryLink(resolvedDest);
    if (existsSync(resolvedDest) && process.platform !== 'win32') {
        try { chmodSync(resolvedDest, 0o700); } catch {}
    }
    mkdirSync(resolvedDest, { recursive: true, mode: 0o700 });

    // Remove legacy symlinks and stale managed skill snapshots without touching member-custom skills.
    try {
        for (const existing of readdirSync(resolvedDest, { withFileTypes: true })) {
            if (existing.name.startsWith('.')) continue;
            const candidate = join(resolvedDest, existing.name);
            try {
                const st = lstatSync(candidate);
                if (st.isSymbolicLink()) {
                    removeLegacyDirectoryLink(candidate);
                } else if (!skillTargets.has(existing.name) && isManagedSharedSkillSnapshot(candidate)) {
                    unlockTreeForCleanup(candidate);
                    rmSync(candidate, { recursive: true, force: true });
                }
            } catch {}
        }
    } catch {}

    const syncedPaths: string[] = [];
    for (const [skillName, realTarget] of skillTargets) {
        const destSkillDir = join(resolvedDest, skillName);
        if (!isPathInsideDirectory(dirname(destSkillDir), resolvedDest)) continue;
        try {
            const existingStat = lstatSync(destSkillDir);
            if (existingStat.isSymbolicLink()) {
                removeLegacyDirectoryLink(destSkillDir);
            } else if (isManagedSharedSkillSnapshot(destSkillDir)) {
                unlockTreeForCleanup(destSkillDir);
                rmSync(destSkillDir, { recursive: true, force: true });
            } else {
                // Preserve member-authored custom skill directory with the same name.
                continue;
            }
        } catch {
            // Absent; proceed to create read-only snapshot.
        }
        const copied = copySkillReadOnlyTree(realTarget, destSkillDir, 0);
        if (copied > 0) {
            try {
                const markerPath = join(destSkillDir, MANAGED_SHARED_SKILL_MARKER);
                writeFileSync(markerPath, 'managed-host-skill-snapshot\n', { mode: 0o444 });
                if (process.platform !== 'win32') {
                    try { chmodSync(markerPath, 0o444); } catch {}
                }
            } catch {}
            syncedPaths.push(destSkillDir);
        } else {
            try {
                unlockTreeForCleanup(destSkillDir);
                rmSync(destSkillDir, { recursive: true, force: true });
            } catch {}
        }
    }
    return syncedPaths;
}

const SAFE_CONVERSATION_ID = /^[a-zA-Z0-9._-]{1,128}$/;

function isSafeNativeConversationId(id: string | null | undefined): id is string {
    return typeof id === 'string'
        && SAFE_CONVERSATION_ID.test(id)
        && id !== '.'
        && id !== '..'
        && !id.includes('..');
}

function isSafeTransferSourceAccountId(id: string | null | undefined): id is string {
    return typeof id === 'string' && SAFE_ACCOUNT_ID.test(id);
}

function lstatExists(pathToCheck: string): boolean {
    try {
        lstatSync(pathToCheck);
        return true;
    } catch {
        return false;
    }
}

function assertParentInsideRoot(parentDir: string, targetRoot: string): boolean {
    try {
        const canonicalRoot = realpathSync(targetRoot);
        const canonicalParent = realpathSync(parentDir);
        return isPathInsideDirectory(canonicalParent, canonicalRoot);
    } catch {
        return false;
    }
}

function copyRegularFileIfAbsent(src: string, dst: string, targetRoot: string, mode = 0o600): boolean {
    // Use lstatSync rather than existsSync so planted dangling symlinks at dst are detected and rejected.
    if (lstatExists(dst)) return false;
    try {
        const st = lstatSync(src);
        if (!st.isFile() || st.isSymbolicLink()) return false;
        mkdirSync(targetRoot, { recursive: true, mode: 0o700 });
        const parentDir = dirname(dst);
        mkdirSync(parentDir, { recursive: true, mode: 0o700 });
        if (!assertParentInsideRoot(parentDir, targetRoot)) return false;
        const data = readFileSync(src);
        const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
        const fd = openSync(dst, flags, mode);
        try {
            writeFileSync(fd, data);
        } finally {
            closeSync(fd);
        }
        if (process.platform !== 'win32') {
            try { chmodSync(dst, mode); } catch {}
        }
        return true;
    } catch (error) {
        logger.debug(`[sharedAccountIsolation] Could not copy ${src} -> ${dst}:`, error);
        return false;
    }
}

function copyRegularDirectoryTreeIfAbsent(srcDir: string, dstDir: string, targetRoot: string, maxDepth = 6): boolean {
    if (maxDepth < 0) return false;
    let srcStat;
    try {
        srcStat = lstatSync(srcDir);
    } catch {
        return false;
    }
    if (!srcStat.isDirectory() || srcStat.isSymbolicLink()) return false;
    // Refuse if dstDir is a symlink
    try {
        if (lstatSync(dstDir).isSymbolicLink()) return false;
    } catch {
        // Absent; safe to create
    }
    mkdirSync(targetRoot, { recursive: true, mode: 0o700 });
    mkdirSync(dstDir, { recursive: true, mode: 0o700 });
    if (!assertParentInsideRoot(dstDir, targetRoot)) return false;
    let copiedAny = false;
    let entries;
    try {
        entries = readdirSync(srcDir, { withFileTypes: true });
    } catch {
        return false;
    }
    for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const srcEntry = join(srcDir, entry.name);
        const dstEntry = join(dstDir, entry.name);
        if (entry.isFile()) {
            if (copyRegularFileIfAbsent(srcEntry, dstEntry, targetRoot)) copiedAny = true;
        } else if (entry.isDirectory()) {
            if (copyRegularDirectoryTreeIfAbsent(srcEntry, dstEntry, targetRoot, maxDepth - 1)) copiedAny = true;
        }
    }
    return copiedAny;
}

function collectTransferSourceDirs(opts: {
    targetDir: string;
    hostDir: string;
    lmcHomeDir: string;
    profileSubpath: string[];
    sourceAccountId?: string | null;
    targetAccountId?: string | null;
    /** Must be true ONLY when server-authoritative provenance confirms the previous owner is the host owner (or legacy local sessionOverride). */
    allowHostSource?: boolean;
}): string[] {
    const targetKey = tryCanonicalPath(opts.targetDir);
    const sharedProfilesRoot = join(resolve(opts.lmcHomeDir), 'shared-profiles');
    const seen = new Set<string>([targetKey]);
    const out: string[] = [];

    const pushIfUsable = (candidate: string) => {
        if (!existsSync(candidate)) return;
        try {
            const st = lstatSync(candidate);
            if (!st.isDirectory() || st.isSymbolicLink()) return;
        } catch {
            return;
        }
        const key = tryCanonicalPath(candidate);
        if (seen.has(key)) return;
        seen.add(key);
        out.push(candidate);
    };

    if (opts.allowHostSource === true) {
        pushIfUsable(opts.hostDir);
    }

    if (
        isSafeTransferSourceAccountId(opts.sourceAccountId)
        && opts.sourceAccountId !== opts.targetAccountId
        && opts.allowHostSource !== true
    ) {
        const sourceProfileDir = join(sharedProfilesRoot, opts.sourceAccountId, ...opts.profileSubpath);
        if (isPathInsideDirectory(sourceProfileDir, sharedProfilesRoot)) {
            pushIfUsable(sourceProfileDir);
        }
    }

    return out;
}

export interface MigrateAgyConversationOptions {
    conversationId: string;
    targetAgyCliDir: string;
    sourceAccountId?: string | null;
    targetAccountId?: string | null;
    allowHostSource?: boolean;
    lmcHomeDir?: string;
    hostHomeDir?: string;
}

/**
 * One-time idempotent copy of an existing Antigravity conversation's local state
 * (`conversations/<id>.db*`, `annotations/<id>.pbtxt`, `brain/<id>/`) strictly from
 * the server-authoritative source profile. Never overwrites existing target state,
 * never follows symlinks, and never copies lock files or tokens.
 */
export function migrateAgyConversationIfAbsent(opts: MigrateAgyConversationOptions): boolean {
    const { conversationId } = opts;
    if (!isSafeNativeConversationId(conversationId)) return false;

    const lmcHomeDir = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const targetAgyCliDir = resolve(opts.targetAgyCliDir);
    const targetConvDir = join(targetAgyCliDir, 'conversations');
    const targetDb = join(targetConvDir, `${conversationId}.db`);
    if (lstatExists(targetDb)) return false;

    const hostAgyCliDir = join(hostHomeDir, '.gemini', 'antigravity-cli');

    const sourceDirs = collectTransferSourceDirs({
        targetDir: targetAgyCliDir,
        hostDir: hostAgyCliDir,
        lmcHomeDir,
        profileSubpath: ['agy-home', '.gemini', 'antigravity-cli'],
        sourceAccountId: opts.sourceAccountId,
        targetAccountId: opts.targetAccountId,
        allowHostSource: opts.allowHostSource === true,
    });

    let matchedSourceDir: string | null = null;
    for (const candidateDir of sourceDirs) {
        const candidateDb = join(candidateDir, 'conversations', `${conversationId}.db`);
        try {
            const st = lstatSync(candidateDb);
            if (st.isFile() && !st.isSymbolicLink()) {
                matchedSourceDir = candidateDir;
                break;
            }
        } catch {
            // Try next candidate.
        }
    }
    if (!matchedSourceDir) return false;

    let copiedAny = false;
    const sourceConvDir = join(matchedSourceDir, 'conversations');
    for (const suffix of ['', '-wal', '-shm']) {
        const src = join(sourceConvDir, `${conversationId}.db${suffix}`);
        const dst = join(targetConvDir, `${conversationId}.db${suffix}`);
        if (copyRegularFileIfAbsent(src, dst, targetAgyCliDir)) {
            copiedAny = true;
        }
    }

    const sourceAnnotation = join(matchedSourceDir, 'annotations', `${conversationId}.pbtxt`);
    const targetAnnotation = join(targetAgyCliDir, 'annotations', `${conversationId}.pbtxt`);
    if (copyRegularFileIfAbsent(sourceAnnotation, targetAnnotation, targetAgyCliDir)) {
        copiedAny = true;
    }

    const sourceBrain = join(matchedSourceDir, 'brain', conversationId);
    const targetBrain = join(targetAgyCliDir, 'brain', conversationId);
    if (!lstatExists(targetBrain) && copyRegularDirectoryTreeIfAbsent(sourceBrain, targetBrain, targetAgyCliDir)) {
        copiedAny = true;
    }

    return copiedAny;
}

function encodeClaudeProjectIds(workspaceDir: string): string[] {
    const raw = workspaceDir.replace(/[^a-zA-Z0-9-]/g, '-');
    if (raw.length <= 200) return [raw];
    // Handle Claude Code's >200-char project directory hash truncation (Opus 5.5 P3-1).
    const shortHash = createHash('sha256').update(workspaceDir).digest('hex').slice(0, 16);
    return [raw, `${raw.slice(0, 183)}-${shortHash}`];
}

export interface MigrateClaudeSessionOptions {
    claudeSessionId: string;
    targetClaudeConfigDir: string;
    targetWorkspaceDir: string;
    sourceWorkspaceDir?: string | null;
    sourceAccountId?: string | null;
    targetAccountId?: string | null;
    allowHostSource?: boolean;
    lmcHomeDir?: string;
    hostHomeDir?: string;
    hostClaudeConfigDir?: string;
}

/**
 * One-time idempotent migration of a single Claude Code native session transcript
 * (`projects/<encodedCwd>/<sessionId>.jsonl` + optional companion `<sessionId>/`)
 * strictly from the authoritative `sourceWorkspaceDir` project folder inside the
 * authoritative source profile (never performs a full scan across host projects).
 */
export function migrateClaudeSessionIfAbsent(opts: MigrateClaudeSessionOptions): boolean {
    const { claudeSessionId } = opts;
    if (!isSafeNativeConversationId(claudeSessionId)) return false;

    const lmcHomeDir = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const targetClaudeConfigDir = resolve(opts.targetClaudeConfigDir);
    const hostClaudeConfigDir = resolve(opts.hostClaudeConfigDir ?? join(hostHomeDir, '.claude'));

    const targetProjectsRoot = join(targetClaudeConfigDir, 'projects');
    const resolvedTargetWs = resolve(opts.targetWorkspaceDir);
    const canonicalTargetWs = tryCanonicalPath(resolvedTargetWs);
    const targetProjectIds = Array.from(new Set([
        ...encodeClaudeProjectIds(resolvedTargetWs),
        ...encodeClaudeProjectIds(canonicalTargetWs),
    ]));
    const targetProjectDirs = targetProjectIds.map((id) => join(targetProjectsRoot, id));

    const jsonlName = `${claudeSessionId}.jsonl`;
    if (targetProjectDirs.some((dir) => lstatExists(join(dir, jsonlName)))) {
        return false;
    }

    const sourceDirs = collectTransferSourceDirs({
        targetDir: targetClaudeConfigDir,
        hostDir: hostClaudeConfigDir,
        lmcHomeDir,
        profileSubpath: ['claude-home'],
        sourceAccountId: opts.sourceAccountId,
        targetAccountId: opts.targetAccountId,
        allowHostSource: opts.allowHostSource === true,
    });

    const hintedProjectIds = opts.sourceWorkspaceDir
        ? Array.from(new Set([
            ...encodeClaudeProjectIds(resolve(opts.sourceWorkspaceDir)),
            ...encodeClaudeProjectIds(tryCanonicalPath(opts.sourceWorkspaceDir)),
        ]))
        : [];
    // Never fall back to a full scan across all projects on host; require authoritative sourceWorkspaceDir.
    if (hintedProjectIds.length === 0) return false;

    let foundProjectDir: string | null = null;
    for (const sourceConfigDir of sourceDirs) {
        const sourceProjectsRoot = join(sourceConfigDir, 'projects');
        if (!existsSync(sourceProjectsRoot)) continue;
        try {
            const st = lstatSync(sourceProjectsRoot);
            if (!st.isDirectory() || st.isSymbolicLink()) continue;
        } catch {
            continue;
        }

        for (const hintedId of hintedProjectIds) {
            const projectDir = join(sourceProjectsRoot, hintedId);
            if (!isPathInsideDirectory(projectDir, sourceProjectsRoot)) continue;
            try {
                const dirStat = lstatSync(projectDir);
                if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) continue;
                const candidateFile = join(projectDir, jsonlName);
                const fileStat = lstatSync(candidateFile);
                if (fileStat.isFile() && !fileStat.isSymbolicLink()) {
                    foundProjectDir = projectDir;
                    break;
                }
            } catch {
                // Keep trying alternate canonical encoding.
            }
        }
        if (foundProjectDir) break;
    }

    if (!foundProjectDir) return false;

    const sourceJsonl = join(foundProjectDir, jsonlName);
    const sourceCompanionDir = join(foundProjectDir, claudeSessionId);
    let copiedAny = false;
    for (const targetProjectDir of targetProjectDirs) {
        if (!isPathInsideDirectory(targetProjectDir, targetProjectsRoot)) continue;
        if (copyRegularFileIfAbsent(sourceJsonl, join(targetProjectDir, jsonlName), targetClaudeConfigDir)) {
            copiedAny = true;
        }
        const targetCompanionDir = join(targetProjectDir, claudeSessionId);
        if (!lstatExists(targetCompanionDir) && copyRegularDirectoryTreeIfAbsent(sourceCompanionDir, targetCompanionDir, targetClaudeConfigDir)) {
            copiedAny = true;
        }
    }
    return copiedAny;
}

function matchesCodexRolloutFilename(fileName: string, threadId: string): boolean {
    return fileName === `${threadId}.jsonl` || fileName.endsWith(`-${threadId}.jsonl`);
}

function findCodexRolloutFile(
    codexHomeDir: string,
    threadId: string,
): { absPath: string; relPath: string } | null {
    const searchTree = (baseSubdir: string, maxDepth: number): { absPath: string; relPath: string } | null => {
        const rootDir = join(codexHomeDir, baseSubdir);
        if (!existsSync(rootDir)) return null;
        try {
            const st = lstatSync(rootDir);
            if (!st.isDirectory() || st.isSymbolicLink()) return null;
        } catch {
            return null;
        }

        const walk = (currentDir: string, relPrefix: string, depth: number): { absPath: string; relPath: string } | null => {
            let entries;
            try {
                entries = readdirSync(currentDir, { withFileTypes: true });
            } catch {
                return null;
            }
            const subdirs: string[] = [];
            for (const entry of entries) {
                if (entry.isSymbolicLink()) continue;
                if (entry.isFile() && matchesCodexRolloutFilename(entry.name, threadId)) {
                    return {
                        absPath: join(currentDir, entry.name),
                        relPath: join(relPrefix, entry.name),
                    };
                }
                if (entry.isDirectory() && depth < maxDepth) {
                    subdirs.push(entry.name);
                }
            }
            subdirs.sort((a, b) => b.localeCompare(a));
            for (const name of subdirs) {
                const match = walk(join(currentDir, name), join(relPrefix, name), depth + 1);
                if (match) return match;
            }
            return null;
        };

        return walk(rootDir, baseSubdir, 0);
    };

    return searchTree('sessions', 4) ?? searchTree('archived_sessions', 2);
}

export interface MigrateCodexThreadOptions {
    codexThreadId: string;
    targetCodexHomeDir: string;
    sourceAccountId?: string | null;
    targetAccountId?: string | null;
    allowHostSource?: boolean;
    lmcHomeDir?: string;
    hostHomeDir?: string;
    hostCodexHomeDir?: string;
}

/**
 * One-time idempotent migration of a single Codex native rollout JSONL
 * strictly from the authoritative source profile. Never follows symlinks
 * and never copies SQLite state DBs or auth tokens.
 */
export function migrateCodexThreadIfAbsent(opts: MigrateCodexThreadOptions): boolean {
    const { codexThreadId } = opts;
    if (!isSafeNativeConversationId(codexThreadId)) return false;

    const lmcHomeDir = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const targetCodexHomeDir = resolve(opts.targetCodexHomeDir);
    const hostCodexHomeDir = resolve(opts.hostCodexHomeDir ?? join(hostHomeDir, '.codex'));

    if (findCodexRolloutFile(targetCodexHomeDir, codexThreadId)) {
        return false;
    }

    const sourceDirs = collectTransferSourceDirs({
        targetDir: targetCodexHomeDir,
        hostDir: hostCodexHomeDir,
        lmcHomeDir,
        profileSubpath: ['codex-home'],
        sourceAccountId: opts.sourceAccountId,
        targetAccountId: opts.targetAccountId,
        allowHostSource: opts.allowHostSource === true,
    });

    for (const sourceCodexHome of sourceDirs) {
        const match = findCodexRolloutFile(sourceCodexHome, codexThreadId);
        if (!match) continue;
        const dstPath = join(targetCodexHomeDir, match.relPath);
        if (!isPathInsideDirectory(dstPath, targetCodexHomeDir)) continue;
        return copyRegularFileIfAbsent(match.absPath, dstPath, targetCodexHomeDir, 0o600);
    }

    return false;
}

export interface PrepareAgySharedAccountIsolationOptions {
    accountId: string;
    workspaceDir: string;
    lmcHomeDir?: string;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
    nodeExecutable?: string;
    bridgeScriptPath?: string;
    managedMcpServers?: Record<string, Record<string, unknown>>;
    managedEnv?: Record<string, string>;
    managedPluginLinks?: Array<{ name: string; targetDir: string }>;
    /** When true (e.g., legacy host-dir session override), ignore `<workspaceDir>/.mcp.json`. */
    ignoreWorkspaceConfig?: boolean;
    /** Optional existing Antigravity conversation ID to copy once into the isolated profile for lossless resume. */
    preserveHostConversationId?: string;
    /** Optional previous owner account ID when migrating an Antigravity conversation across transferred accounts. */
    preserveConversationSourceAccountId?: string;
    /** Must be true ONLY when server-authoritative provenance confirms the previous owner is the host owner. */
    preserveConversationAllowHostSource?: boolean;
    /** Optional shared user root directory for syncing managed global rules & LAN devices. */
    userRoot?: string;
    /** Optional isolated user `.ssh` directory to link at `<profileHomeDir>/.ssh`. */
    userSshDir?: string;
    /** Optional dedicated Nowledge Mem Space ID for rules rendering. */
    spaceId?: string;
    /** Optional shared company knowledge Space this session may read but never write. */
    sharedReadOnlySpaceId?: string;
    /** Optional configured personal LAN devices for rules rendering. */
    lanDevices?: SharedLanDeviceEntry[];
    /** Optional path to the user's isolated SSH config file. */
    sshConfigPath?: string;
    /** Optional dedicated dev-server port range assigned to this shared account. */
    portRange?: SharedAccountPortRange;
    /** Optional Marketplace runtime bundle for syncing per-account skills & workflows. */
    marketplaceBundle?: MarketplaceRuntimeBundle | null;
    /** Optional human-readable username for the member role banner in global rules. */
    accountUsername?: string;
    /** When true, the runtime Marketplace fetch failed transiently (e.g. server restart); preserve last-known managed MCP entries rather than wiping them. */
    preserveManagedMcpsOnMissingBundle?: boolean;
    /** When true, isolate into the account's dedicated `quick-ask` profile subfolder and fail closed on personal memory even if the bundle fetch failed. */
    quickAskOnly?: boolean;
    confidentialOnly?: boolean;
    specialistServiceOnly?: boolean;
    specialistSessionId?: string;
}

export interface AgySharedAccountIsolation {
    profileHomeDir: string;
    agyCliHomeDir: string;
    mcpConfigPath: string;
    installationIdLinked: boolean;
    env: Record<string, string>;
    syncWorkspaceMcpConfig: () => void;
    syncMarketplaceRules: (bundle: MarketplaceRuntimeBundle | null | undefined) => void;
    /**
     * Whether the profile's MCP config still holds the entry this session wrote under `name`. Sessions
     * of one account share the file, so another session may have pointed the name at its own proxy.
     */
    isManagedMcpServerCurrent: (name: string) => boolean;
    updateManagedMcpServers: (servers: Record<string, Record<string, unknown>> | undefined, opts?: { preserveOnEmpty?: boolean }) => void;
    applyRecoveredMarketplaceBundle: (
        bundle: MarketplaceRuntimeBundle,
        managedMcpServers: Record<string, Record<string, unknown>> | undefined,
    ) => void;
    cleanupLinksForTesting?: () => void;
}

const AGY_SHARED_CACHE_META_FILES = [
    'acp-auth-state.json',
    'onboarding.json',
    'default_project_id.txt',
] as const;

/**
 * Prepare an isolated Antigravity (`agy`) user home for a non-owner shared account.
 *
 * Isolates `~/.gemini/config/` (`mcp_config.json`, `plugins/`, `skills/`, `AGENTS.md`),
 * `~/.gemini/AGENTS.md`, and per-account `antigravity-cli` state (`conversations/`,
 * `annotations/`, `brain/`, `skills/`, `settings.json`, `conversation_summaries.db`,
 * `log/`) across macOS, Linux, AND Windows without copying host credentials:
 * - Links ONLY read-only `bin` and `builtin` directories plus the single host
 *   `installation_id` (and non-secret onboarding/auth-method cache metadata),
 *   keeping upstream device identity unified with the host machine while preventing
 *   multi-user conversation/state collisions.
 * - On macOS: links `~/Library` so Keychain resolves natively.
 * - On Windows: upgrades any legacy whole-directory junction at `.gemini/antigravity-cli`
 *   into a real isolated directory while preserving native Windows Credential Vault auth.
 */
export function prepareAgySharedAccountIsolation(
    opts: PrepareAgySharedAccountIsolationOptions,
): AgySharedAccountIsolation {
    const safeAccountId = assertSafeSharedAccountId(opts.accountId);
    const lmcHomeDir = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const workspaceDir = resolve(opts.workspaceDir);
    const platform = opts.platform ?? process.platform;
    const nodeBin = opts.nodeExecutable ?? resolveNodeExecutable();
    const bridgeScriptPath = opts.bridgeScriptPath ?? resolveAgyBridgeScriptPath(lmcHomeDir);

    const isQuickAsk = opts.quickAskOnly === true || opts.marketplaceBundle?.quickAskOnly === true;
    const isConfidential = opts.confidentialOnly === true || opts.marketplaceBundle?.confidentialOnly === true;
    const isSpecialistService = opts.specialistServiceOnly === true || opts.marketplaceBundle?.specialistServiceOnly === true;
    // Simultaneous specialist runs must never overwrite one another's proxy route.
    const sessionKey = isSpecialistService && opts.specialistSessionId;
    if (sessionKey && !/^[A-Za-z0-9_-]{1,191}$/.test(sessionKey)) throw new Error('Invalid specialist session');
    const profileRoot = sessionKey
        ? join(lmcHomeDir, 'shared-profiles', safeAccountId, 'sessions', sessionKey)
        : isQuickAsk
        ? join(lmcHomeDir, 'shared-profiles', safeAccountId, 'quick-ask')
        : join(lmcHomeDir, 'shared-profiles', safeAccountId);
    const profileHomeDir = join(profileRoot, 'agy-home');
    if (!isPathInsideDirectory(profileHomeDir, join(lmcHomeDir, 'shared-profiles'))) {
        throw new Error('Invalid shared profile directory');
    }

    const geminiDir = join(profileHomeDir, '.gemini');
    const geminiConfigDir = join(geminiDir, 'config');
    mkdirSync(geminiConfigDir, { recursive: true, mode: 0o700 });

    const hostAgyCliDir = join(hostHomeDir, '.gemini', 'antigravity-cli');
    const agyCliHomeDir = join(geminiDir, 'antigravity-cli');

    // Safely migrate any legacy Win32 whole-directory junction into an isolated per-account directory.
    removeLegacyDirectoryLink(agyCliHomeDir);
    mkdirSync(agyCliHomeDir, { recursive: true, mode: 0o700 });
    ensureDirectoryLink(join(hostAgyCliDir, 'bin'), join(agyCliHomeDir, 'bin'), platform);
    ensureDirectoryLink(join(hostAgyCliDir, 'builtin'), join(agyCliHomeDir, 'builtin'), platform);
    const linkedSkillPaths: string[] = isQuickAsk
        ? []
        : [
            ...ensureSharedSkillsDirLinks(
                [join(hostAgyCliDir, 'skills'), join(hostHomeDir, '.agents', 'skills')],
                join(agyCliHomeDir, 'skills'),
                platform,
            ),
            ...ensureSharedSkillsDirLinks(
                [join(hostHomeDir, '.agents', 'skills'), join(hostAgyCliDir, 'skills')],
                join(profileHomeDir, '.agents', 'skills'),
                platform,
            ),
        ];
    if (opts.marketplaceBundle) {
        materializeMarketplaceSkillsAndWorkflows(opts.marketplaceBundle, {
            skillDirs: [join(agyCliHomeDir, 'skills'), join(profileHomeDir, '.agents', 'skills')],
            workflowDirs: [join(agyCliHomeDir, 'global_workflows')],
            trustedBaseDirs: [profileRoot, profileHomeDir],
        });
    }
    if (platform === 'darwin') {
        ensureDirectoryLink(join(hostHomeDir, 'Library'), join(profileHomeDir, 'Library'), platform);
    }

    // Share the single host `installation_id` so upstream never sees synthetic multi-device IDs.
    const installationIdLinked = ensureStrictFileLink(
        join(hostAgyCliDir, 'installation_id'),
        join(agyCliHomeDir, 'installation_id'),
        platform,
    );

    // Link non-secret onboarding / auth-method metadata from host cache when present.
    const linkedCacheFiles: string[] = [];
    const agyCacheDir = join(agyCliHomeDir, 'cache');
    mkdirSync(agyCacheDir, { recursive: true, mode: 0o700 });
    for (const fileName of AGY_SHARED_CACHE_META_FILES) {
        const src = join(hostAgyCliDir, 'cache', fileName);
        const dst = join(agyCacheDir, fileName);
        if (ensureStrictFileLink(src, dst, platform)) {
            linkedCacheFiles.push(dst);
        }
    }

    const pbtxtPath = join(agyCliHomeDir, 'jetski_state.pbtxt');
    if (!existsSync(pbtxtPath)) {
        writeFileSync(pbtxtPath, AGY_ONBOARDING_PBTXT, { mode: 0o600 });
    }

    const settingsPath = join(agyCliHomeDir, 'settings.json');
    let settingsObj: Record<string, unknown> = {};
    if (existsSync(settingsPath)) {
        try {
            const parsed = JSON.parse(readFileSync(settingsPath, 'utf8'));
            if (isPlainRecord(parsed)) settingsObj = parsed;
        } catch {}
    }
    const trusted = Array.isArray(settingsObj.trustedWorkspaces)
        ? settingsObj.trustedWorkspaces.filter((item): item is string => typeof item === 'string')
        : [];
    if (!trusted.includes(workspaceDir)) {
        settingsObj.trustedWorkspaces = [...trusted, workspaceDir];
        writeFileSync(settingsPath, JSON.stringify(settingsObj, null, 2), { mode: 0o600 });
    }

    if (opts.preserveHostConversationId) {
        migrateAgyConversationIfAbsent({
            conversationId: opts.preserveHostConversationId,
            targetAgyCliDir: agyCliHomeDir,
            sourceAccountId: opts.preserveConversationSourceAccountId,
            targetAccountId: safeAccountId,
            allowHostSource: opts.preserveConversationAllowHostSource === true,
            lmcHomeDir,
            hostHomeDir,
        });
    }

    const linkedPluginPaths: string[] = [];
    if (opts.userSshDir && existsSync(opts.userSshDir)) {
        const sshLinkPath = join(profileHomeDir, '.ssh');
        if (ensureManagedPluginLink(opts.userSshDir, sshLinkPath, platform)) {
            linkedPluginPaths.push(sshLinkPath);
        }
    }
    const rulesTargetPath = join(geminiDir, 'AGENTS.md');
    const syncRulesForBundle = (bundle: MarketplaceRuntimeBundle | null | undefined) => {
        if (bundle) {
            materializeMarketplaceSkillsAndWorkflows(bundle, {
                skillDirs: [join(agyCliHomeDir, 'skills'), join(profileHomeDir, '.agents', 'skills')],
                workflowDirs: [join(agyCliHomeDir, 'global_workflows')],
                trustedBaseDirs: [profileRoot, profileHomeDir],
            });
        }
        const agyMemoryEnabled = !isQuickAsk
            && !isConfidential
            && !isSpecialistService
            && !(bundle && (bundle.groupSafeOnly === true || bundle.quickAskOnly === true || bundle.confidentialOnly === true || bundle.specialistServiceOnly === true || !bundle.builtinRequiredMcps.includes('nowledge-mem')));
        const restrictedMemoryOffered = (bundle?.groupSafeOnly === true && !!opts.sharedReadOnlySpaceId
            && (bundle.groupSafeTopDeptId === undefined
                ? bundle.groupSafeSharedMemorySpace === opts.sharedReadOnlySpaceId
                : bundle.groupSafeSharedMemorySpace === undefined && opts.marketplaceBundle?.groupSafeTopDeptId === bundle.groupSafeTopDeptId))
            || (bundle?.quickAskOnly === true && bundle.quickAskSharedMemorySpace === opts.sharedReadOnlySpaceId)
            || (bundle?.confidentialOnly === true && bundle.confidentialSharedMemorySpace === opts.sharedReadOnlySpaceId)
            || (bundle?.specialistServiceOnly === true && bundle.specialistSharedMemorySpace === opts.sharedReadOnlySpaceId);
        const aiPersonalizationBlock = bundle
            ? renderAiPersonalizationPromptBlock(bundle)
            : undefined;
        const pinnedContextsBlock = bundle
            ? renderPinnedContextsPromptBlock(bundle)
            : undefined;
        const marketplaceCatalogBlock = bundle
            ? renderMarketplaceCatalogPromptBlock(bundle, {
                actorRole: 'member',
                actorUsername: opts.accountUsername,
            })
            : undefined;

        // Materialize the multi-file plugin FIRST (<=20KB per rule file + on-demand playbook skills).
        // Only omit pinned contexts and catalog from agy-home/.gemini/AGENTS.md once the plugin
        // materialized cleanly so a transient failure never silently drops required contexts.
        let pluginMaterialized = false;
        try {
            materializeAgyPinnedContextPlugin(bundle, geminiConfigDir, {
                extraCatalogBlock: marketplaceCatalogBlock,
                playbooks: isQuickAsk || isSpecialistService || bundle?.quickAskOnly === true || bundle?.specialistServiceOnly === true
                    ? []
                    : YULOR_PLATFORM_ON_DEMAND_PLAYBOOKS,
            });
            pluginMaterialized = true;
        } catch (pluginErr) {
            logger.debug('[sharedAccountIsolation] Failed materializing Agy pinned-context plugin; falling back to inline AGENTS.md:', pluginErr);
        }

        syncSharedUserRulesFiles({
            userRoot: opts.userRoot ?? profileRoot,
            spaceId: agyMemoryEnabled ? opts.spaceId : undefined,
            sharedReadOnlySpaceId: agyMemoryEnabled || restrictedMemoryOffered ? opts.sharedReadOnlySpaceId : undefined,
            memoryEnabled: agyMemoryEnabled || (bundle?.memoryBackend === 'native' && bundle.memoryEnabled === true),
            devices: opts.lanDevices,
            sshConfigPath: opts.sshConfigPath,
            portRange: opts.portRange,
            aiPersonalizationBlock,
            pinnedContextsBlock,
            marketplaceCatalogBlock,
            omitExtraTargetPinnedContexts: pluginMaterialized,
            omitExtraTargetCatalog: pluginMaterialized,
            omitUserRootPinnedContexts: pluginMaterialized,
            omitUserRootCatalog: pluginMaterialized,
            extraManagedTargets: [rulesTargetPath],
        });
    };
    // When boot-time marketplace fetch failed transiently and rules already exist on disk,
    // keep the last-known pinned contexts and memory policy intact until recovery completes.
    if (!(opts.preserveManagedMcpsOnMissingBundle === true && !opts.marketplaceBundle && existsSync(rulesTargetPath))) {
        syncRulesForBundle(opts.marketplaceBundle);
    }
    const pluginsDir = join(geminiConfigDir, 'plugins');
    const managedPluginsManifest = join(profileRoot, '.lmc-managed-plugins.json');
    const previousManagedNames: string[] = (() => {
        if (!existsSync(managedPluginsManifest)) return [];
        try {
            const parsed = JSON.parse(readFileSync(managedPluginsManifest, 'utf8'));
            return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
        } catch {
            return [];
        }
    })();
    const nextManagedNames: string[] = [];
    if (opts.managedPluginLinks && opts.managedPluginLinks.length > 0) {
        mkdirSync(pluginsDir, { recursive: true, mode: 0o700 });
        for (const pluginLink of opts.managedPluginLinks) {
            if (!pluginLink.name || pluginLink.name === '.' || pluginLink.name === '..' || pluginLink.name.includes('/') || pluginLink.name.includes('\\')) {
                continue;
            }
            const linkPath = join(pluginsDir, pluginLink.name);
            if (!isPathInsideDirectory(dirname(linkPath), pluginsDir)) continue;
            if (ensureManagedPluginLink(pluginLink.targetDir, linkPath, platform)) {
                linkedPluginPaths.push(linkPath);
                nextManagedNames.push(pluginLink.name);
            }
        }
    }
    for (const staleName of previousManagedNames) {
        if (nextManagedNames.includes(staleName)) continue;
        if (!staleName || staleName === '.' || staleName === '..' || staleName.includes('/') || staleName.includes('\\')) continue;
        const stalePath = join(pluginsDir, staleName);
        if (!isPathInsideDirectory(dirname(stalePath), pluginsDir)) continue;
        try {
            if (lstatSync(stalePath).isSymbolicLink()) unlinkSync(stalePath);
        } catch {}
    }
    if (nextManagedNames.length > 0 || previousManagedNames.length > 0) {
        writeFileSync(managedPluginsManifest, JSON.stringify(nextManagedNames, null, 2), { mode: 0o600 });
    }

    let managedAgyServers = normalizeMcpServersForAgy(opts.managedMcpServers ?? {});
    let preserveManagedOnMissing = opts.preserveManagedMcpsOnMissingBundle === true;
    const ignoreWorkspace = opts.ignoreWorkspaceConfig === true;
    const mcpConfigPath = join(geminiConfigDir, 'mcp_config.json');
    const managedMcpsManifest = join(profileRoot, '.lmc-managed-mcps.json');
    const readManagedMcpNames = (): string[] => {
        if (!existsSync(managedMcpsManifest)) return [];
        try {
            const parsed = JSON.parse(readFileSync(managedMcpsManifest, 'utf8'));
            return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
        } catch {
            return [];
        }
    };
    const syncWorkspaceMcpConfig = () => {
        const previousManagedMcps = new Set(readManagedMcpNames());
        const existingProfileServers = isSpecialistService ? {} : stripStaleManagedProxyServers(readMcpJsonServers(mcpConfigPath));
        if (!preserveManagedOnMissing) {
            for (const prevName of previousManagedMcps) {
                delete existingProfileServers[prevName];
            }
        }
        const workspaceServers = ignoreWorkspace || isSpecialistService
            ? {}
            : normalizeMcpServersForAgy(readMcpJsonServers(join(workspaceDir, '.mcp.json')));
        const merged = {
            mcpServers: {
                ...existingProfileServers,
                ...workspaceServers,
                ...managedAgyServers,
                lmc: {
                    command: nodeBin,
                    args: [bridgeScriptPath],
                },
            },
        };
        const serialized = JSON.stringify(merged, null, 2);
        const tmpPath = `${mcpConfigPath}.${process.pid}.${Date.now()}.tmp`;
        try {
            writeFileSync(tmpPath, serialized, { mode: 0o600 });
            renameSync(tmpPath, mcpConfigPath);
        } catch {
            try { unlinkSync(tmpPath); } catch {}
            writeFileSync(mcpConfigPath, serialized, { mode: 0o600 });
        }
        if (!preserveManagedOnMissing) {
            const nextManagedMcps = Object.keys(managedAgyServers);
            if (nextManagedMcps.length > 0 || previousManagedMcps.size > 0) {
                writeFileSync(managedMcpsManifest, JSON.stringify(nextManagedMcps, null, 2), { mode: 0o600 });
            }
        }
    };
    const updateManagedMcpServers = (
        servers: Record<string, Record<string, unknown>> | undefined,
        updateOpts?: { preserveOnEmpty?: boolean },
    ) => {
        managedAgyServers = normalizeMcpServersForAgy(servers ?? {});
        preserveManagedOnMissing = updateOpts?.preserveOnEmpty === true;
        syncWorkspaceMcpConfig();
    };
    const applyRecoveredMarketplaceBundle = (
        bundle: MarketplaceRuntimeBundle,
        servers: Record<string, Record<string, unknown>> | undefined,
    ) => {
        materializeMarketplaceSkillsAndWorkflows(bundle, {
            skillDirs: [join(agyCliHomeDir, 'skills'), join(profileHomeDir, '.agents', 'skills')],
            workflowDirs: [join(agyCliHomeDir, 'global_workflows')],
            trustedBaseDirs: [profileRoot, profileHomeDir],
        });
        syncRulesForBundle(bundle);
        updateManagedMcpServers(servers, { preserveOnEmpty: false });
    };
    syncWorkspaceMcpConfig();

    const env: Record<string, string> = {
        ...(opts.managedEnv ?? {}),
        HOME: profileHomeDir,
    };
    if (platform === 'win32') {
        env.USERPROFILE = profileHomeDir;
    }

    return {
        profileHomeDir,
        agyCliHomeDir,
        mcpConfigPath,
        installationIdLinked,
        env,
        syncWorkspaceMcpConfig,
        syncMarketplaceRules: syncRulesForBundle,
        isManagedMcpServerCurrent: (name) => Object.hasOwn(managedAgyServers, name)
            && isDeepStrictEqual(readMcpJsonServers(mcpConfigPath)[name], managedAgyServers[name]),
        updateManagedMcpServers,
        applyRecoveredMarketplaceBundle,
        cleanupLinksForTesting: () => {
            for (const linkCandidate of [
                join(agyCliHomeDir, 'bin'),
                join(agyCliHomeDir, 'builtin'),
                join(agyCliHomeDir, 'installation_id'),
                ...linkedCacheFiles,
                ...linkedSkillPaths,
                join(profileHomeDir, 'Library'),
                ...linkedPluginPaths,
            ]) {
                try {
                    const st = lstatSync(linkCandidate);
                    if (st.isSymbolicLink() || st.isFile()) unlinkSync(linkCandidate);
                } catch {}
            }
        },
    };
}
