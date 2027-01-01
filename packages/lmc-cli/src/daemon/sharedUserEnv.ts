import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import dns from 'node:dns/promises';
import {
    accessSync,
    chmodSync,
    constants as fsConstants,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
    deriveSharedAccountSlugPure,
    isInsideRoot,
    resolveSharedAccountWorkspacePaths,
} from './sharedAccountWorkspace';
import {
    AI_PERSONALIZATION_BEGIN,
    AI_PERSONALIZATION_END,
    MARKETPLACE_CATALOG_BEGIN,
    MARKETPLACE_CATALOG_END,
    PINNED_CONTEXTS_BEGIN,
    PINNED_CONTEXTS_END,
} from '@/modules/marketplace/marketplaceMarkers';

import { SPECIALIST_FIRST_RULE } from '@/modules/marketplace/specialistRoster';

const execFileAsync = promisify(execFile);

const SAFE_ALIAS_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
const SAFE_HOST_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}$/;
const SAFE_USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}$/;

export const SHARED_RULES_BEGIN = '<!-- YULOR-SHARED-GLOBAL-RULES BEGIN -->';
export const SHARED_RULES_END = '<!-- YULOR-SHARED-GLOBAL-RULES END -->';
export const SHARED_LAN_DEVICES_BEGIN = '<!-- YULOR-LAN-DEVICES BEGIN -->';
export const SHARED_LAN_DEVICES_END = '<!-- YULOR-LAN-DEVICES END -->';
export const LATEST_YULOR_COMPANION_VERSION = '1.10.1';

export type SharedLanDeviceOs = 'windows' | 'macos' | 'linux';

export type LanCompanionSecurityPreset = 'strict' | 'unrestricted' | 'readonly' | 'custom';
export type LanCompanionExecMode = 'shell' | 'argv-allowlist';

export interface LanCompanionSecurityPolicy {
    preset: LanCompanionSecurityPreset;
    allowExec: boolean;
    execMode?: LanCompanionExecMode;
    allowedExecBinaries?: string[];
    blockDangerousCommands: boolean;
    allowFsWrite: boolean;
    allowDesktop: boolean;
    allowClipboard: boolean;
    allowBrowser: boolean;
    showVisualOverlay?: boolean;
    auditLog: boolean;
    allowedRoots: string[];
    allowedLocalPorts?: number[];
    defaultWorkspaces?: string[];
    customDenyPatterns: string[];
    customAllowPatterns: string[];
}

export interface LanCompanionAuditEntry {
    ts: string;
    endpoint: string;
    decision: 'allow' | 'blocked' | 'error';
    ruleId?: string;
    reason?: string;
    summary?: string;
    cwd?: string;
    exitCode?: number;
    durationMs?: number;
}

export const DEFAULT_LAN_COMPANION_SECURITY_POLICY: LanCompanionSecurityPolicy = {
    preset: 'strict',
    allowExec: true,
    execMode: 'shell',
    allowedExecBinaries: [],
    blockDangerousCommands: true,
    allowFsWrite: true,
    allowDesktop: true,
    allowClipboard: true,
    allowBrowser: true,
    showVisualOverlay: true,
    auditLog: true,
    allowedRoots: [],
    allowedLocalPorts: [],
    defaultWorkspaces: [],
    customDenyPatterns: [],
    customAllowPatterns: [],
};

const SAFE_EXEC_BINARY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;

function normalizePolicyBinaryList(raw: unknown, maxItems = 32): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const clean = item.trim().toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '');
        if (!clean || !SAFE_EXEC_BINARY_RE.test(clean) || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
}

function normalizePolicyPortList(raw: unknown, maxItems = 16): number[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<number>();
    const out: number[] = [];
    for (const item of raw) {
        const n = typeof item === 'number'
            ? item
            : (typeof item === 'string' && item.trim() !== '' ? Number(item.trim()) : NaN);
        if (!Number.isInteger(n) || n < 1024 || n > 65535 || seen.has(n)) continue;
        seen.add(n);
        out.push(n);
        if (out.length >= maxItems) break;
    }
    return out;
}

function normalizePolicyStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const clean = item.trim().slice(0, maxLen);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
}

export function normalizeLanCompanionSecurityPolicy(
    raw: Partial<LanCompanionSecurityPolicy> | Record<string, unknown> | null | undefined,
    fallback?: Partial<LanCompanionSecurityPolicy>,
): LanCompanionSecurityPolicy {
    const base: LanCompanionSecurityPolicy = {
        ...DEFAULT_LAN_COMPANION_SECURITY_POLICY,
        ...(fallback ?? {}),
    };
    const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const requestedPreset = obj.preset;
    let preset: LanCompanionSecurityPreset =
        requestedPreset === 'strict' || requestedPreset === 'unrestricted' || requestedPreset === 'readonly' || requestedPreset === 'custom'
            ? requestedPreset
            : base.preset;

    let allowExec = typeof obj.allowExec === 'boolean' ? obj.allowExec : base.allowExec;
    const execMode: LanCompanionExecMode = obj.execMode === 'argv-allowlist'
        ? 'argv-allowlist'
        : obj.execMode === 'shell'
            ? 'shell'
            : (base.execMode === 'argv-allowlist' ? 'argv-allowlist' : 'shell');
    const allowedExecBinaries = obj.allowedExecBinaries !== undefined
        ? normalizePolicyBinaryList(obj.allowedExecBinaries, 32)
        : normalizePolicyBinaryList(base.allowedExecBinaries, 32);
    let blockDangerousCommands = typeof obj.blockDangerousCommands === 'boolean' ? obj.blockDangerousCommands : base.blockDangerousCommands;
    let allowFsWrite = typeof obj.allowFsWrite === 'boolean' ? obj.allowFsWrite : base.allowFsWrite;
    let allowDesktop = typeof obj.allowDesktop === 'boolean' ? obj.allowDesktop : base.allowDesktop;
    let allowClipboard = typeof obj.allowClipboard === 'boolean' ? obj.allowClipboard : base.allowClipboard;
    let allowBrowser = typeof obj.allowBrowser === 'boolean' ? obj.allowBrowser : base.allowBrowser;
    const showVisualOverlay = typeof obj.showVisualOverlay === 'boolean'
        ? obj.showVisualOverlay
        : (base.showVisualOverlay !== false);
    const auditLog = typeof obj.auditLog === 'boolean' ? obj.auditLog : base.auditLog;
    const allowedRoots = obj.allowedRoots !== undefined
        ? normalizePolicyStringList(obj.allowedRoots, 20, 300)
        : normalizePolicyStringList(base.allowedRoots, 20, 300);
    const allowedLocalPorts = obj.allowedLocalPorts !== undefined
        ? normalizePolicyPortList(obj.allowedLocalPorts, 16)
        : normalizePolicyPortList(base.allowedLocalPorts, 16);
    const defaultWorkspaces = obj.defaultWorkspaces !== undefined
        ? normalizePolicyStringList(obj.defaultWorkspaces, 8, 300)
        : normalizePolicyStringList(base.defaultWorkspaces, 8, 300);
    const customDenyPatterns = obj.customDenyPatterns !== undefined
        ? normalizePolicyStringList(obj.customDenyPatterns, 40, 200)
        : normalizePolicyStringList(base.customDenyPatterns, 40, 200);
    const customAllowPatterns = obj.customAllowPatterns !== undefined
        ? normalizePolicyStringList(obj.customAllowPatterns, 40, 200)
        : normalizePolicyStringList(base.customAllowPatterns, 40, 200);

    // Derive accurate preset label if flags differ from preset defaults
    const matchesStrict = allowExec && execMode === 'shell' && blockDangerousCommands && allowFsWrite && allowDesktop && allowClipboard && allowBrowser;
    const matchesUnrestricted = allowExec && execMode === 'shell' && !blockDangerousCommands && allowFsWrite && allowDesktop && allowClipboard && allowBrowser && allowedRoots.length === 0 && customDenyPatterns.length === 0;
    const matchesReadonly = !allowExec && !allowFsWrite && !allowDesktop && !allowClipboard && allowBrowser;
    if (preset === 'strict' && !matchesStrict) preset = 'custom';
    else if (preset === 'unrestricted' && !matchesUnrestricted) preset = 'custom';
    else if (preset === 'readonly' && !matchesReadonly) preset = 'custom';

    return {
        preset,
        allowExec,
        execMode,
        allowedExecBinaries,
        blockDangerousCommands,
        allowFsWrite,
        allowDesktop,
        allowClipboard,
        allowBrowser,
        showVisualOverlay,
        auditLog,
        allowedRoots,
        allowedLocalPorts,
        defaultWorkspaces,
        customDenyPatterns,
        customAllowPatterns,
    };
}

export interface SharedLanDeviceCompanionMeta {
    installed: boolean;
    version: string;
    port: number;
    /** Transport mode: 'ssh_tunnel' binds strictly 127.0.0.1 over host-managed SSH -L (default in v1.1.0+); 'direct' preserves legacy LAN direct mode. */
    transport?: 'ssh_tunnel' | 'direct';
    /** 256-bit per-device shared secret stored strictly on host (0600) and client PC (0600); never sent to Web UI or prompts. */
    authToken?: string;
    installedAt: string;
    capabilities?: string[];
    desktopAvailable?: boolean;
    browserAvailable?: boolean;
    policy?: LanCompanionSecurityPolicy;
    policyLocked?: boolean;
    auditLogPath?: string;
    lastHealthAt?: string;
    lastHealthStatus?: 'online' | 'offline' | 'paused';
}

export interface SharedLanDeviceEntry {
    alias: string;
    host: string;
    port: number;
    username: string;
    os: SharedLanDeviceOs;
    verifiedAt?: string;
    lastTestStatus?: 'ok' | 'failed';
    companion?: SharedLanDeviceCompanionMeta;
}

export function sanitizeLanDeviceForClient(dev: SharedLanDeviceEntry): SharedLanDeviceEntry {
    if (!dev.companion) return { ...dev };
    const { authToken: _redacted, ...publicCompanion } = dev.companion;
    return {
        ...dev,
        companion: publicCompanion,
    };
}

export function sanitizeLanDevicesForClient(devices: SharedLanDeviceEntry[]): SharedLanDeviceEntry[] {
    return devices.map(sanitizeLanDeviceForClient);
}

export interface SharedAccountPortRange {
    start: number;
    end: number;
}

export interface SharedAccountToolchainEnv {
    userRoot: string;
    tmpDir: string;
    configDir: string;
    cacheDir: string;
    dataDir: string;
    gitConfigPath: string;
    npmrcPath: string;
    portRange: SharedAccountPortRange;
    env: Record<string, string>;
}

/**
 * Env vars propagated into the session process and child bash/terminal processes
 * so every CLI, shell command, git invocation, and package manager stays isolated
 * inside the member's own root without leaking or overwriting host config/tokens.
 */
export const SHARED_PROPAGATED_ENV_KEYS = [
    'LMC_SHARED_WORKSPACE_ROOT',
    'LMC_USER_SSH_DIR',
    'LMC_USER_SSH_BIN_DIR',
    'LMC_USER_SSH_KEY',
    'LMC_USER_SSH_CONFIG',
    'GIT_SSH_COMMAND',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_NOSYSTEM',
    'GIT_TERMINAL_PROMPT',
    'GCM_INTERACTIVE',
    'TMPDIR',
    'TEMP',
    'TMP',
    'XDG_CONFIG_HOME',
    'XDG_CACHE_HOME',
    'XDG_DATA_HOME',
    'NPM_CONFIG_USERCONFIG',
    'NPM_CONFIG_CACHE',
    'PIP_CACHE_DIR',
    'UV_CACHE_DIR',
    'YARN_CACHE_FOLDER',
    'PNPM_HOME',
    'GH_CONFIG_DIR',
    'DOCKER_CONFIG',
    'KUBECONFIG',
    'AWS_SHARED_CREDENTIALS_FILE',
    'AWS_CONFIG_FILE',
    'LMC_USER_PORT_START',
    'LMC_USER_PORT_END',
    'LMC_SHARED_USER_ROOT',
    'LMC_SHARED_ACCOUNT_ID',
    'LMC_ISOLATED_BROWSER_ACCOUNT_ID',
    'GIT_SSH_VARIANT',
    'CLAUDE_CONFIG_DIR',
] as const;

export const SHARED_CLEARED_HOST_TOKEN_KEYS = [
    'SSH_AUTH_SOCK',
    'SSH_AGENT_PID',
    'GITHUB_TOKEN',
    'GH_TOKEN',
    'GITLAB_TOKEN',
    'NPM_TOKEN',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'DOCKER_AUTH_CONFIG',
] as const;

/**
 * Removes `<memberRoot>/.ssh/bin` and any PATH segment pointing inside a shared member's
 * writable workspace/user root so unsandboxed host-side processes (`git`, `ps`, `bwrap`,
 * engine launchers, etc.) can NEVER execute member-planted binaries via bare-name lookup.
 */
export function stripSharedMemberPathsFromEnv(
    env: NodeJS.ProcessEnv,
    opts: { platform?: NodeJS.Platform } = {},
): NodeJS.ProcessEnv {
    const platform = opts.platform ?? process.platform;
    const sepChar = platform === 'win32' ? ';' : delimiter;
    const sshBinRaw = env.LMC_USER_SSH_BIN_DIR?.trim();
    const userRootRaw = env.LMC_SHARED_USER_ROOT?.trim();
    const wsRootRaw = env.LMC_SHARED_WORKSPACE_ROOT?.trim();
    if (!sshBinRaw && !userRootRaw && !wsRootRaw) {
        return { ...env };
    }
    const normSshBin = sshBinRaw ? resolve(sshBinRaw) : null;
    const confinedRoots = [userRootRaw, wsRootRaw]
        .filter((v): v is string => Boolean(v))
        .map((v) => resolve(v));

    const isMemberSegment = (rawSeg: string): boolean => {
        const trimmed = rawSeg.trim();
        if (!trimmed) return false;
        const normSeg = resolve(trimmed);
        if (normSshBin && normSeg === normSshBin) return true;
        return confinedRoots.some((root) => isInsideRoot(normSeg, root));
    };

    const next: NodeJS.ProcessEnv = { ...env };
    for (const key of ['PATH', 'Path'] as const) {
        const val = next[key];
        if (typeof val !== 'string' || !val) continue;
        next[key] = val
            .split(sepChar)
            .filter((seg) => seg && !isMemberSegment(seg))
            .join(sepChar);
    }
    return next;
}

/**
 * Resolves a bare executable name strictly against the host-clean PATH (excluding member
 * `.ssh/bin` and member workspace paths) so a child process can subsequently receive
 * `LMC_USER_SSH_BIN_DIR` on its own PATH without letting member-planted binaries hijack
 * the engine or shell launch itself.
 */
export function resolveExecutableFromCleanPath(
    command: string,
    env: NodeJS.ProcessEnv = process.env,
    opts: { platform?: NodeJS.Platform } = {},
): string {
    const trimmed = command.trim();
    if (!trimmed || trimmed.includes('/') || trimmed.includes('\\')) return command;
    const platform = opts.platform ?? process.platform;
    const sepChar = platform === 'win32' ? ';' : delimiter;
    const cleaned = stripSharedMemberPathsFromEnv(env, { platform });
    const pathVal = cleaned.PATH ?? cleaned.Path ?? '';
    const dirs = pathVal.split(sepChar).filter(Boolean);
    const exts = platform === 'win32'
        ? (cleaned.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
        : [''];
    for (const dir of dirs) {
        for (const ext of exts) {
            const candidate = join(dir, ext && !trimmed.toLowerCase().endsWith(ext.toLowerCase()) ? `${trimmed}${ext}` : trimmed);
            try {
                const st = statSync(candidate);
                if (!st.isFile()) continue;
                if (platform !== 'win32') {
                    accessSync(candidate, fsConstants.X_OK);
                }
                return candidate;
            } catch {
                // ignore missing or non-executable candidate
            }
        }
    }
    return command;
}

/**
 * Builds a child-only environment with `LMC_USER_SSH_BIN_DIR` prepended to PATH so unsandboxed
 * shared-session children on macOS / Windows / fallback hosts still intercept `ssh`/`scp`/`sftp`
 * via the member's blocking wrappers without polluting the host session process's `process.env.PATH`.
 */
export function buildSharedChildSshPathEnv(
    env: NodeJS.ProcessEnv,
    opts: { platform?: NodeJS.Platform } = {},
): NodeJS.ProcessEnv {
    const sshBin = env.LMC_USER_SSH_BIN_DIR?.trim();
    if (!sshBin) return env;
    const platform = opts.platform ?? process.platform;
    const sepChar = platform === 'win32' ? ';' : delimiter;
    const pathKey = platform === 'win32' && !('PATH' in env) && 'Path' in env ? 'Path' : 'PATH';
    const base = env[pathKey] ?? env.PATH ?? env.Path ?? '';
    const normBin = resolve(sshBin);
    const filtered = base
        .split(sepChar)
        .filter((seg) => seg && resolve(seg) !== normBin);
    return {
        ...env,
        [pathKey]: [sshBin, ...filtered].join(sepChar),
    };
}

export function applySharedRuntimeProcessEnv(
    envMap: Record<string, string>,
    target: NodeJS.ProcessEnv = process.env,
    options: { preserveHostToolchain?: boolean } = {},
): void {
    for (const key of SHARED_PROPAGATED_ENV_KEYS) {
        if (typeof envMap[key] === 'string' && envMap[key].length > 0) {
            target[key] = envMap[key];
        }
    }
    const preserve = options.preserveHostToolchain === true && target.LMC_SPECIALIST_ISOLATED !== '1'
        && !envMap.LMC_SHARED_WORKSPACE_ROOT && !envMap.LMC_SHARED_USER_ROOT;
    if (!preserve) {
        for (const key of SHARED_CLEARED_HOST_TOKEN_KEYS) target[key] = '';
    }
    const sanitized = stripSharedMemberPathsFromEnv(target);
    if (typeof sanitized.PATH === 'string') target.PATH = sanitized.PATH;
    if (typeof sanitized.Path === 'string') target.Path = sanitized.Path;
    if (preserve) {
        delete target.LMC_SHARED_WORKSPACE_ROOT;
        delete target.LMC_SHARED_USER_ROOT;
    }
}

const PORT_BLOCK_SIZE = 100;
const PORT_BLOCK_BASE = 18000;
const PORT_BLOCK_SLOTS = 400; // [18000, 57999] -> 400 non-overlapping 100-port blocks

/**
 * Collision-free 100-port block per account inside [18000, 57999].
 * When `lmcHomeDir` is provided, persists slot allocation in `shared-port-registry.json`
 * so two accounts never collide even across hash collisions.
 */
export function deriveSharedAccountPortRange(accountId: string, lmcHomeDir?: string): SharedAccountPortRange {
    const hash = createHash('sha256').update(accountId).digest();
    const preferredSlot = hash.readUInt16BE(0) % PORT_BLOCK_SLOTS;
    if (!lmcHomeDir) {
        const start = PORT_BLOCK_BASE + preferredSlot * PORT_BLOCK_SIZE;
        return { start, end: start + PORT_BLOCK_SIZE - 1 };
    }
    const resolvedHome = resolve(lmcHomeDir);
    const registryPath = join(resolvedHome, 'shared-port-registry.json');
    const registry: Record<string, number> = {};
    if (existsSync(registryPath)) {
        try {
            const parsed = JSON.parse(readFileSync(registryPath, 'utf8'));
            if (isPlainRecord(parsed)) {
                for (const [k, v] of Object.entries(parsed)) {
                    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < PORT_BLOCK_SLOTS) {
                        registry[k] = v;
                    }
                }
            }
        } catch {
            // Rebuild registry on corrupted JSON.
        }
    }
    let slot = Object.hasOwn(registry, accountId) ? registry[accountId] : -1;
    if (slot < 0) {
        const used = new Set<number>(Object.values(registry));
        for (let offset = 0; offset < PORT_BLOCK_SLOTS; offset += 1) {
            const candidate = (preferredSlot + offset) % PORT_BLOCK_SLOTS;
            if (!used.has(candidate)) {
                slot = candidate;
                break;
            }
        }
        if (slot < 0) slot = preferredSlot;
        registry[accountId] = slot;
        try {
            mkdirSync(resolvedHome, { recursive: true, mode: 0o700 });
            const tmpPath = `${registryPath}.${process.pid}.${Date.now()}.tmp`;
            writeFileSync(tmpPath, JSON.stringify(registry, null, 2) + '\n', { mode: 0o600 });
            try {
                renameSync(tmpPath, registryPath);
            } catch {
                writeFileSync(registryPath, JSON.stringify(registry, null, 2) + '\n', { mode: 0o600 });
                try { unlinkSync(tmpPath); } catch {}
            }
            safeChmod(registryPath, 0o600);
        } catch {
            // Non-fatal; return allocated slot in memory.
        }
    }
    const start = PORT_BLOCK_BASE + slot * PORT_BLOCK_SIZE;
    return { start, end: start + PORT_BLOCK_SIZE - 1 };
}

/**
 * Provision per-account isolated toolchain directories, Git config, npmrc, temp
 * directory, XDG directories, and blanked host third-party CLI tokens.
 */
export function ensureSharedAccountToolchainEnv(opts: {
    accountId: string;
    accountUsername?: string;
    userRoot: string;
    lmcHomeDir?: string;
}): SharedAccountToolchainEnv {
    const userRoot = resolve(opts.userRoot);
    const slug = deriveSharedAccountSlugPure(opts.accountId, opts.accountUsername);
    const tmpDir = join(userRoot, 'tmp');
    const configDir = join(userRoot, '.config');
    const ghConfigDir = join(configDir, 'gh');
    const cacheDir = join(userRoot, '.cache');
    const npmCacheDir = join(cacheDir, 'npm');
    const pipCacheDir = join(cacheDir, 'pip');
    const uvCacheDir = join(cacheDir, 'uv');
    const yarnCacheDir = join(cacheDir, 'yarn');
    const dataDir = join(userRoot, '.local', 'share');
    const pnpmHomeDir = join(dataDir, 'pnpm');
    const dockerDir = join(userRoot, '.docker');
    const kubeDir = join(userRoot, '.kube');
    const awsDir = join(userRoot, '.aws');
    const gitConfigPath = join(userRoot, '.gitconfig');
    const npmrcPath = join(userRoot, '.npmrc');

    for (const dir of [
        userRoot,
        tmpDir,
        configDir,
        ghConfigDir,
        cacheDir,
        npmCacheDir,
        pipCacheDir,
        uvCacheDir,
        yarnCacheDir,
        dataDir,
        pnpmHomeDir,
        dockerDir,
        kubeDir,
        awsDir,
    ]) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        safeChmod(dir, 0o700);
    }

    if (!existsSync(gitConfigPath)) {
        const gitContent = [
            '# Managed initial Git config for isolated Yulor account.',
            '# Disables fallback to host OS credential helpers / Keychain / Credential Manager.',
            '[user]',
            `\tname = ${slug}`,
            `\temail = ${slug}@local.yulor`,
            '[credential]',
            '\thelper =',
            '[init]',
            '\tdefaultBranch = main',
            '',
        ].join('\n');
        writeFileSync(gitConfigPath, gitContent, { mode: 0o600 });
        safeChmod(gitConfigPath, 0o600);
    }

    if (!existsSync(npmrcPath)) {
        writeFileSync(npmrcPath, '# Isolated per-account npm config (never inherits host ~/.npmrc)\n', { mode: 0o600 });
        safeChmod(npmrcPath, 0o600);
    }

    const portRange = deriveSharedAccountPortRange(opts.accountId, opts.lmcHomeDir);
    const env: Record<string, string> = {
        LMC_SHARED_USER_ROOT: userRoot,
        LMC_SHARED_ACCOUNT_ID: opts.accountId,
        TMPDIR: tmpDir,
        TEMP: tmpDir,
        TMP: tmpDir,
        XDG_CONFIG_HOME: configDir,
        XDG_CACHE_HOME: cacheDir,
        XDG_DATA_HOME: dataDir,
        GIT_CONFIG_GLOBAL: gitConfigPath,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        NPM_CONFIG_USERCONFIG: npmrcPath,
        NPM_CONFIG_CACHE: npmCacheDir,
        PIP_CACHE_DIR: pipCacheDir,
        UV_CACHE_DIR: uvCacheDir,
        YARN_CACHE_FOLDER: yarnCacheDir,
        PNPM_HOME: pnpmHomeDir,
        GH_CONFIG_DIR: ghConfigDir,
        DOCKER_CONFIG: dockerDir,
        KUBECONFIG: join(kubeDir, 'config'),
        AWS_SHARED_CREDENTIALS_FILE: join(awsDir, 'credentials'),
        AWS_CONFIG_FILE: join(awsDir, 'config'),
        LMC_USER_PORT_START: String(portRange.start),
        LMC_USER_PORT_END: String(portRange.end),
    };
    for (const key of SHARED_CLEARED_HOST_TOKEN_KEYS) {
        env[key] = '';
    }

    return {
        userRoot,
        tmpDir,
        configDir,
        cacheDir,
        dataDir,
        gitConfigPath,
        npmrcPath,
        portRange,
        env,
    };
}

export interface SharedAccountSshInfo {
    accountId: string;
    accountSlug: string;
    userRoot: string;
    sshDir: string;
    binDir: string;
    privateKeyPath: string;
    publicKeyPath: string;
    knownHostsPath: string;
    configPath: string;
    devicesPath: string;
    publicKey: string;
    fingerprint: string;
    keyGenerated: boolean;
    devices: SharedLanDeviceEntry[];
}

export type SshFailureCode =
    | 'permission_denied'
    | 'host_key_mismatch'
    | 'dns_failed'
    | 'connection_refused'
    | 'connection_closed'
    | 'timeout_or_unreachable'
    | 'unknown';

export interface SharedLanSshTestResult {
    ok: boolean;
    device?: SharedLanDeviceEntry;
    devices: SharedLanDeviceEntry[];
    error?: string;
    errorCode?: SshFailureCode;
    detail?: string;
    latencyMs: number;
}

/**
 * Clean, all-member generic global rules synced across Codex, Antigravity (`agy`),
 * and Claude Code for shared accounts. Strictly contains zero host-owner personal,
 * family, private-repo, credential, or internal LAN IP information.
 */
const SPECIALIST_COMPLETION_RULE = 'Specialists work end-to-end within read-only limits. For workspace reads/writes, MCP queries, reports, public delivery and HR creation authorized by order or role, finish with `report_complete`. Never use `request_approval` for routine authorized work. Only escalate irreversible production damage, funds changes or external sharing beyond scope without explicit authorization.';

export const ALL_MEMBER_GLOBAL_RULES_MD = [
    '## Yulor Workspace & Collaboration Standards',
    '',
    '<!-- YULOR-PRODUCT-VOICE v1 BEGIN -->',
    '- **Quiet Architecture**: Speak strictly at product-capability level. NEVER expose internal hostnames, server OS paths, PIDs, ports, env vars, proxy/tunnel/sandbox mechanics, internal memory Space IDs, or policy fields. Frame collaborating Workers as scheduling specialized models and personal-PC tools as running locally on the user\'s PC.',
    '<!-- YULOR-PRODUCT-VOICE END -->',
    '',
    '<!-- PROACTIVE-WEB-SEARCH v1 BEGIN -->',
    '- **Verify External Facts Live**: Verify mutable external info (CLI/SDK/model releases, APIs, flags, deprecations, third-party errors, policies/pricing) on the live web before answering from memory and cite versions/URLs. Never put secrets or confidential data in search queries.',
    '<!-- PROACTIVE-WEB-SEARCH END -->',
    '',
    '<!-- LMC-ANTIGRAVITY-PROGRESS v2 BEGIN -->',
    '- **Progress Updates**: For multi-step tasks, state a brief plan before the first tool call and share concise 1–3 sentence milestone updates as stages advance. Report blockers promptly; never invent percentages/ETAs or busy-poll.',
    '<!-- LMC-ANTIGRAVITY-PROGRESS END -->',
    '',
    '<!-- YULOR-HUB-AUTO-DISPATCH v7 BEGIN -->',
    '- **Console-Worker Architecture (Keep Hub Free to Talk)**: ' + SPECIALIST_FIRST_RULE,
    '- Reserve the Hub for planning, discussion and quick unmatched tasks. For longer fallback work check `list_machines` / `get_quota_status` for capacity, catalogs and `workerDispatchCapabilities`. Reuse idle/archived same-duty Workers (max 2). Use `spawn_worker` / `assign_task`, yield without `await_report`, then close promptly via `review_report`. No hidden CLI subagents. On 403 refresh machines once and honor access.',
    '- **CR/质检专员优先** 若在岗数字专员已承接代码审查（CR）、质检或发版职责（如交付小严），中枢必须优先派给该专员统筹独立跨模型 CR，禁止绕开该专员另派通用 CR Worker。',
    '- **Cross-Model Review** Prefer Gemini/Antigravity for planning, orchestration and browser/regression tests, Codex for backend/systems/scripts, Claude for UI and architecture. For non-trivial code or plans, use a different healthy model for one focused review. Never self-review.',
    '<!-- YULOR-HUB-AUTO-DISPATCH END -->',
    '',
    '<!-- YULOR-TEAM-COLLABORATION v2 BEGIN -->',
    '- **Digital Specialists**: Dispatch matching work via `team_specialist` and honor explicit `@` mentions. To create or customize a specialist, call `team_specialist(action="list")` first. If `hrGateEnforced`, dispatch to Cyber HR (赛博人事, [HR]) using `hrSpecialistId` for duplicate checks, reuse or upgrade recommendations and governed creation. Only if no HR is enabled, use **自动化中心 → 数字专员** or **能力市场 → 数字员工**. Public sharing follows platform review rules.',
    '- ' + SPECIALIST_COMPLETION_RULE,
    '- **Colleague AI Liaison (`team_liaison`)**: When an answer depends on a teammate\'s service, API, schema, metrics, or progress, call `team_liaison(action="directory")` then `action="ask"` (read-only open work) or `action="coordinate"` (edits/commitments needing owner confirmation).',
    '<!-- YULOR-TEAM-COLLABORATION END -->',
    '',
    '<!-- YULOR-WORKSPACE-STANDARDS v4 BEGIN -->',
    '- **Strict Safety Red Lines**: (1) Stay inside your workspace and bound personal PCs; do NOT install OS-level packages (`brew`/`apt`/`winget`/`npm -g`) in cloud workspaces — offer `manage_lan_ssh` (+ Yulor Companion) on the user\'s PC. (2) **No Reverse-Proxying Yulor or Egress Abuse**: never proxy, tunnel, wrap, or re-expose Yulor; never run tunnel/VPN tools (`frp`/`ngrok`/`cloudflared`/`socat`/`gost`/`chisel`/`ssh -D/-R`) or divert egress. (3) **No Agent Host Takeover**: never SSH into, install Companion on, reverse-tunnel to, or control ANY Yulor Agent host or cluster node. (4) **No Credential Leaks**: never copy keys/tokens/cookies; use `request_browser_handoff` for external logins/2FA/CAPTCHA. (5) **Respectful Collaboration**: calmly decline abuse/threats. (6) **Scoped Process Control**: never run `pkill -f`/`killall`/`taskkill /IM`; only stop this session\'s processes on localhost inside your assigned port range.',
    '- **Shared Runtime Hygiene (Memory & Windows Shell)**: NEVER invoke the bare `nmem` CLI binary on shared workspaces (returns `403` on capture routes) — always use the mounted `nowledge-mem` MCP (`memory_search`/`memory_add`). On Windows PowerShell, avoid fragile single-line quoting/escaping (`$var`, nested JSON/SQL/regex inside `node -e`/`python -c`); write a short temporary `.mjs`/`.py` file inside the workspace and execute it directly.',
    '- **Capability Discovery & Delivery**: Check mounted MCPs, `list_marketplace`, `manage_lan_ssh`/`lan_companion`, and `list_machines` before saying unavailable; offer `manage_extensions` (`yulor-recommend` in Web). **Always deliver files via `publish_file`** (`share_file` only for explicit external sharing). Call `resource_hub_sync(action="search" | "read")` before authoring reports (`auto_sync_html` strictly for opted-in finalized HTML). Use `yulor-browser`, `yulor-desktop`, `create_checkpoint`, `manage_routines`, `manage_feedback`, `manage_shop_workshop`, `executive_intel_search` (admins/executives, 8 sources), and `nowledge-mem` MCP.',
    '- **Workflows & UI Shortcuts**: (1) Recommend Companion `v' + LATEST_YULOR_COMPANION_VERSION + '` for personal PCs & migrating prior AI context/Skills (never secrets). (2) Use `propose_autopilot` / `manage_missions` / `manage_routines` (never shell `sleep`); point users to the top-header **Orchestration Capsule & Collaboration Stack** and 64px nav rail (**资源中心**, **自动化中心**, **能力市场**, **消息盒子**, **Yulor 决策台**). (3) `dingtalk-dm` delivers end-to-end with `publish_file`; `dingtalk-group` supports approved public report reads and public business specialist dispatch; Web bubbles include **发到钉钉**. (4) Match PRD vs AI spec; keep tables 2–5 cols, Mermaid `TD`, HTML/SVG/`lmc-ui` responsive/dark-safe, and ≤4 `<span data-tone="...">` spans.',
    '<!-- YULOR-WORKSPACE-STANDARDS END -->',
].join('\n');

/**
 * Detailed conditional playbooks materialized as Antigravity on-demand Skills
 * (`plugins/yulor-pinned-contexts/skills/<slug>/SKILL.md`), keeping core `AGENTS.md` lean
 * (~5 KB) while preserving full procedural guidance outside the 20,000-token `always_on` budget.
 */
export const YULOR_PLATFORM_ON_DEMAND_PLAYBOOKS: readonly { slug: string; description: string; content: string }[] = [
    {
        slug: 'yulor-personal-pc-and-companion',
        description: 'Use when connecting a user\'s personal PC via LAN SSH, installing/updating Yulor Companion, running background desktop/browser ops, or migrating AI context/Skills from Cursor, Windsurf, Claude Code, Codex, or other tools.',
        content: [
            '# Personal PC Connection, Yulor Companion & AI Migration',
            '',
            '1. **Connecting Personal PCs (`manage_lan_ssh`)**: Offer `get_setup_command` -> user runs the one-click setup script -> `test_and_save` (or Settings -> Devices -> Personal LAN Devices). Users can connect multiple personal PCs under distinct aliases.',
            `2. **Installing & Updating Yulor Companion (latest \`v${LATEST_YULOR_COMPANION_VERSION}\`)**: Whenever a user uses an SSH-only PC or frequently edits files, inspects local dev previews, or operates local apps/browsers, recommend one-click installation via \`manage_lan_ssh(action="install_companion", alias="<alias>")\`. Reassure them credentials remain cloud-managed, zero LAN ports are opened, and local safety policies stay in Settings. If \`health\`/\`companion_status\` reports \`updateAvailable: true\`, an older version than \`v${LATEST_YULOR_COMPANION_VERSION}\`, or 404, NEVER silently overwrite the PC — proactively notify the user that v${LATEST_YULOR_COMPANION_VERSION} fixes Windows CRLF edits, PowerShell CLIXML/GBK noise, fast non-blocking search, and preview network-error capture, and guide them to click 「设置 -> 设备 -> 连接个人电脑 -> 更新」 (or authorize \`install_companion\`).`,
            '3. **Background-First Desktop Control**: Prefer `lan_companion` over raw `ssh`. Always prefer zero-focus background tools (`browser_action` with `op="launch"`/`autoLaunch:true`/`annotate:true`, `desktop_screenshot` with `annotate:true`, `desktop_ocr`, `desktop_ui_inspect`, `desktop_smart_act` which auto-cascades L1 CDP -> L2 UIA/AX/AT-SPI2 -> L3 background CGEventPostToPid/PostMessage/xdotool without moving the mouse or stealing focus, and `desktop_displays` + `move_to_secondary_display`) before hardware `desktop_action` (with idle-gate, cursor restore, and opt-in `allowHardwareFallback:true`).',
            '4. **Migrating Prior AI Context & Personalized Capabilities**: When continuing from Cursor, Windsurf, Trae, Cline/Roo Code, Claude Code, Codex CLI, Antigravity, OpenCode, Cherry Studio, or Chatbox, ask confirmation then: (a) read only confirmed project files/transcripts and distill key decisions into `memory_add`; (b) scan Skills, custom rules, workflows, and non-secret MCPs and import via `manage_extensions`; (c) NEVER copy API keys, OAuth tokens, cookies, or unrelated chats.',
        ].join('\n'),
    },
    {
        slug: 'yulor-inchat-autopilot',
        description: 'Use when the user asks for multi-hour, overnight, unattended, or continuous end-to-end autonomous task advancement inside the current conversation.',
        content: [
            '# In-Chat Native Autopilot Playbook',
            '',
            '1. **Stay Inside the Current Chat**: Never ask the user to fill out a separate form. Call `propose_autopilot` with a concise title, verifiable goal, and sensible budget to display an inline confirmation card right above the composer (users can also click the composer rocket button or run `/autopilot <goal>`).',
            '2. **Orchestrate Normally & Track Progress**: Once started, continue dispatching bound Workers (`spawn_worker` / `assign_task` / `review_report`) normally, log milestones with `update_mission_progress`, and call `request_mission_completion` with fresh verification evidence when done.',
            '3. **Deterministic Safety Boundary**: Read/edit/test runs autonomously with pacing and human-message auto-yield; high-risk actions (remote push, PR creation, destructive ops, external calls) automatically park as an inline Red-Gate approval card in chat.',
            '4. **Scheduling Distinction**: Use In-Chat Autopilot for goal-driven continuous advancement and `manage_routines` for recurring scheduled checks/alerts — never volatile shell `sleep` loops.',
        ].join('\n'),
    },
    {
        slug: 'yulor-dingtalk-channels',
        description: 'Use when replying inside a DingTalk direct chat (`dingtalk-dm`) or allowlisted DingTalk group chat (`dingtalk-group`).',
        content: [
            '# DingTalk Robot Channels Playbook',
            '',
            '- **Personal Direct Chat (`dingtalk-dm`)**: Complete tasks end-to-end directly inside DingTalk without deferring routine work to Web or stopping on transition sentences. Deliver clear conclusions, key data, and clickable `publish_file` download links directly in chat; handle inbound pictures, files, voice transcripts, and quotes naturally; remind users of interactive buttons and `/sessions`, `/model`, `/effort`, `/new`, `/status`, `菜单`, personal-PC continuation, and `manage_routines`.',
            '- **Allowlisted Group Chat (`dingtalk-group`)**: Stay public, fast, concise, high-EQ, conclusion-first, and use only public capabilities. Search and read approved public reports via resource_hub_sync. Use team_specialist for public specialists including Cyber HR with a verified speaker. Use collab_room only for public specialists in this group. After a successful dispatch, briefly confirm that the result will return to this group. NEVER read, quote, or expose personal memories, private files, credentials, or local machine details; keep shared knowledge read-only; politely direct private requests, edits, or media uploads to personal DM or Yulor Web.',
        ].join('\n'),
    },
    {
        slug: 'yulor-visual-layout-guide',
        description: 'Use when generating Markdown tables, Mermaid diagrams, HTML/SVG/chart artifacts, or interactive `lmc-ui` panels.',
        content: [
            '# Responsive Visual & Prose Formatting Guide',
            '',
            '1. **Markdown Tables**: Keep 2–5 columns with compact cell text; never cram multi-paragraph walls into narrow table cells — put long specs in headings/bullets and use tables for crisp comparisons.',
            '2. **Mermaid Diagrams**: Prefer top-down (`TD`) or compact layouts with short quoted labels instead of sprawling ultra-wide horizontal chains.',
            '3. **HTML/SVG/Charts/`lmc-ui`**: Use fluid responsive sizing (`width: 100%; max-width: 100%`, responsive grids, `overflow-x: auto` wrappers) with dark-mode-safe contrast.',
            '4. **Restrained Prose Emphasis**: You may use 2–4 short `<span data-tone="accent|success|warning|danger|muted">...</span>` spans per reply (text-only, no background fill, no raw CSS colors, never whole paragraphs).',
        ].join('\n'),
    },
    {
        slug: 'yulor-platform-features-and-shortcuts',
        description: 'Use when guiding users on Yulor Web navigation, Product Feedback & Community, Points Shop Creative Workshop (versioning/rollback/points), Yulor Reading Room, Executive Global Intelligence, Colleague AI Liaison, Hub Orchestration Capsule, Automation Hub, or forwarding replies/files to DingTalk.',
        content: [
            '# Yulor Platform Features & User Shortcuts',
            '',
            '1. **Forwarding Replies & Files to DingTalk**: Every assistant reply bubble on DingTalk-enabled servers includes a **发到钉钉** button in its bottom action bar (and in the floating toolbar when highlighting a paragraph). Guide users to click it directly to choose colleagues, self, or bot-connected groups, select full reply / excerpt / files only, preview or add a note, and deliver formatted Markdown plus native DingTalk files/images readable outside the company LAN — with persistent delivery receipts and one-click retry below the bubble.',
            '2. **Product Feedback & Community (`manage_feedback`)**: When a user reports a Yulor bug, suggests a feature, or asks to browse community feedback, proactively offer to submit or query via `manage_feedback` (supports list, submit, vote, comment, and admin/co-admin triage) — or guide them to Settings -> Community / Yulor 社区与反馈 (supports Markdown write/preview and screenshot paste).',
            '3. **Points Shop & Creative Workshop (`manage_shop_workshop`)**: When a user wants to design custom avatar frames, banners, chat bubbles, or short titles, call `manage_shop_workshop(action="guide")` first for exact canvas & safe-zone dimensions, then `submit` / `update` / `versions` / `rollback` / `list_mine`. Remind them that published items keep full version history and earn 20% shop-point royalties per redemption, and points gifting & ledger statements live in the Points Shop.',
            '4. **64px Collapsible Nav Rail, Automation Hub & Orchestration Capsule**: Desktop navigation uses a unified 64px collapsible icon rail with fused Stage Manager hover previews and zero-shift Logo alignment. **自动化中心** unifies Autopilot Missions, Scheduled Routines (`manage_routines` defaults to `executionMode: "isolated"` auto-sleeping workers), the Review Queue, and **AI 互联**; **消息盒子** sits directly above the avatar in rail mode and at top-right when expanded; inside any Hub session, the top-header **执行节点编排胶囊** shows live/archived workers and attached routines without covering chat content.',
            '5. **Yulor Decision Deck (`/briefings`), Executive Command Deck & 8-Source Intelligence (`executive_intel_search`)**: Administrators and granted executives can open **Yulor 决策台** from the left rail to read visual weekly briefings, command the embedded Resource Center **核心看板 / 待您过目** queue (one-tap pin, review, archive, and follow-up via Message Box + DingTalk DM), browse shared knowledge crystals, search across all 8 team sources (**团队知识与能力 / 周报与巡检 / 社区与反馈 / 团队共享会话 / 成员公开工作摘要 / 数字专员 / 资源中心 / 成员会话** — also callable directly via `executive_intel_search`), inspect live Digital Specialists, ask follow-up questions straight into chat, and click **退出阅览** in the top right to return seamlessly.',
            '6. **Colleague AI Liaison (`team_liaison`) & Top-Bar Collaboration Avatar Stack**: When the user wants to check a colleague\'s open work progress or coordinate across sessions (or when an answer depends on another teammate\'s service/API/config/metrics), proactively call `team_liaison(action="directory")` to find opted-in non-private work sessions, then `team_liaison(action="ask")` for read-only inquiries or `team_liaison(action="coordinate")` for coordination/sync. Read-only open work inquiries are answered automatically by the colleague\'s AI with a transparent Message Box audit and appear live in the session\'s top-bar **群组协作头像堆叠** (and can be escalated via `team_liaison(action="escalate_to_owner")` if private or risky); coordination, edits, commitments, or information sync always wait for the session owner\'s Web confirmation inside **自动化中心 -> AI 互联** or **消息盒子**. Private/locked/isolated sessions are strictly excluded.',
            '7. **Built-In Team Resource Center (`/resources`), Search/Read & One-Click Publish (`resource_hub_sync`)**: Yulor includes a native Resource Center for all members with zero extra MCP setup (daily stream, cover wall, topic timelines, sandboxed HTML reader, and one-tap **让 AI 解读**). Call `resource_hub_sync(action="search")` and `resource_hub_sync(action="read", resource_id=...)` first to discover and read visible team reports before authoring new ones. Guide users to click **发布到资源中心** (or **更新到资源中心** for already-published reports) on reply bubbles or HTML file cards to publish/update in place with background/conclusion/executive-submission fields, automatic duplicate check, online `editRevision` conflict warning, dynamic topic/visibility selection, and one-click **发到钉钉** handoff. Only call `resource_hub_sync(action="auto_sync_html", stage="final")` when `list_bindings` confirms the user explicitly turned on single-report auto-sync for that HTML report; never auto-publish drafts or first-time reports.',
            '8. **Team Digital Specialists (`team_specialist`), All-Member Self-Service & Marketplace "数字员工" Tab**: Use the injected **Active Team Digital Specialists** roster (or `team_specialist(action="list")`) to proactively dispatch matching tasks via `team_specialist(action="dispatch")`, or `action="runs"` to inspect the public deliverable ledger inside **自动化中心 -> 数字专员**, **能力市场 -> 数字员工**, and **Yulor 决策台**; dispatched specialists appear alongside colleague liaison peers in the session\'s top-bar **群组协作头像堆叠**. For creation or customization first check the HR gate with `team_specialist(action="list")`. Dispatch to the designated Cyber HR for duplicate checks, reuse or upgrades and governed creation. Only if no HR is enabled, use **自动化中心 -> 数字专员** or **能力市场 -> 数字员工** following the platform governance spec: concise 4-char name, auto-assigned sequential badge ID (`NO.0001`+, never recycled), business-line tag (`通用`/`国内`/`海外`), custom avatar/badge, concrete summon example, authorized device & read-only cluster execution boundary, explicit memory isolation (`personal_only` / `department_readonly` / `public_shared_only`), and 3-tier sharing (personal exclusive by default, same-department instant share without approval, all-company public via admin/co-admin approval). Use `report_progress` for milestones. ' + SPECIALIST_COMPLETION_RULE,
        ].join('\n'),
    },
];

function safeChmod(targetPath: string, mode: number): void {
    if (process.platform === 'win32') return;
    try {
        chmodSync(targetPath, mode);
    } catch {
        // Ignore on filesystems without POSIX mode support.
    }
}

function escapePosixSingleQuote(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

function escapeSshConfigValue(value: string): string {
    // Normalize backslashes on Windows to forward slashes inside quoted SSH config paths
    // so OpenSSH parses paths containing spaces reliably across platforms.
    const normalized = value.replace(/\\/g, '/').replace(/"/g, '\\"');
    return `"${normalized}"`;
}

export function resolveSystemOpenSshBinary(
    name: 'ssh' | 'scp' | 'sftp' | 'ssh-keygen',
    platform: NodeJS.Platform = process.platform,
): string {
    if (platform === 'win32') {
        const systemRoot = process.env.SystemRoot || 'C:\\Windows';
        const candidate = join(systemRoot, 'System32', 'OpenSSH', `${name}.exe`);
        if (existsSync(candidate)) return candidate;
        return `${name}.exe`;
    }
    const candidates = [
        `/usr/bin/${name}`,
        `/usr/local/bin/${name}`,
        `/opt/homebrew/bin/${name}`,
    ];
    for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
    }
    return name;
}

export function computeSshPublicKeyFingerprint(publicKeyLine: string): string {
    const trimmed = publicKeyLine.trim();
    const parts = trimmed.split(/\s+/);
    if (parts.length < 2) return '';
    try {
        const blob = Buffer.from(parts[1], 'base64');
        if (blob.length === 0) return '';
        const digest = createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
        return `SHA256:${digest}`;
    } catch {
        return '';
    }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function normalizeCompanionMeta(raw: unknown): SharedLanDeviceCompanionMeta | undefined {
    if (!isPlainRecord(raw)) return undefined;
    if (raw.installed !== true) return undefined;
    const version = typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim().slice(0, 32) : '1.0.0';
    const port = typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1024 && raw.port <= 65535
        ? raw.port
        : 0;
    if (!port) return undefined;
    const authToken = typeof raw.authToken === 'string' && /^[a-fA-F0-9]{32,128}$/.test(raw.authToken.trim())
        ? raw.authToken.trim()
        : undefined;
    const installedAt = typeof raw.installedAt === 'string' && raw.installedAt.trim()
        ? raw.installedAt.trim()
        : new Date(0).toISOString();
    const capabilities = Array.isArray(raw.capabilities)
        ? raw.capabilities.filter((c): c is string => typeof c === 'string' && c.length > 0).slice(0, 24)
        : undefined;
    const lastHealthStatus = raw.lastHealthStatus === 'online' || raw.lastHealthStatus === 'offline' || raw.lastHealthStatus === 'paused'
        ? raw.lastHealthStatus
        : undefined;
    const transport = raw.transport === 'ssh_tunnel' || raw.transport === 'direct'
        ? raw.transport
        : undefined;
    return {
        installed: true,
        version,
        port,
        ...(transport ? { transport } : {}),
        ...(authToken ? { authToken } : {}),
        installedAt,
        ...(capabilities ? { capabilities } : {}),
        ...(typeof raw.desktopAvailable === 'boolean' ? { desktopAvailable: raw.desktopAvailable } : {}),
        ...(typeof raw.browserAvailable === 'boolean' ? { browserAvailable: raw.browserAvailable } : {}),
        ...(typeof raw.lastHealthAt === 'string' && raw.lastHealthAt.trim() ? { lastHealthAt: raw.lastHealthAt.trim() } : {}),
        ...(lastHealthStatus ? { lastHealthStatus } : {}),
    };
}

function normalizeLanDeviceEntry(raw: unknown): SharedLanDeviceEntry | null {
    if (!isPlainRecord(raw)) return null;
    const alias = typeof raw.alias === 'string' ? raw.alias.trim() : '';
    const host = typeof raw.host === 'string' ? raw.host.trim() : '';
    const username = typeof raw.username === 'string' ? raw.username.trim() : '';
    const port = typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535
        ? raw.port
        : 22;
    const osRaw = raw.os === 'windows' || raw.os === 'macos' || raw.os === 'linux' ? raw.os : 'linux';
    const verifiedAt = typeof raw.verifiedAt === 'string' && raw.verifiedAt.trim()
        ? raw.verifiedAt.trim()
        : undefined;
    const lastTestStatus = raw.lastTestStatus === 'ok' || raw.lastTestStatus === 'failed'
        ? raw.lastTestStatus
        : undefined;
    if (!SAFE_ALIAS_RE.test(alias) || !host || !SAFE_USERNAME_RE.test(username)) {
        return null;
    }
    const companion = normalizeCompanionMeta(raw.companion);
    return {
        alias,
        host,
        port,
        username,
        os: osRaw,
        ...(verifiedAt ? { verifiedAt } : {}),
        ...(lastTestStatus ? { lastTestStatus } : {}),
        ...(companion ? { companion } : {}),
    };
}

const SHARED_LAN_DEVICES_CACHE_MAX = 64;
const sharedLanDevicesCache = new Map<string, { ino: bigint; size: bigint; mtimeNs: bigint; devices: SharedLanDeviceEntry[] }>();

export function readSharedLanDevices(devicesPath: string): SharedLanDeviceEntry[] {
    if (!existsSync(devicesPath)) {
        sharedLanDevicesCache.delete(devicesPath);
        return [];
    }
    try {
        const st = statSync(devicesPath, { bigint: true });
        const cached = sharedLanDevicesCache.get(devicesPath);
        if (cached && cached.ino === st.ino && cached.size === st.size && cached.mtimeNs === st.mtimeNs) {
            return structuredClone(cached.devices);
        }
        const parsed = JSON.parse(readFileSync(devicesPath, 'utf8'));
        const list = Array.isArray(parsed)
            ? parsed
            : (isPlainRecord(parsed) && Array.isArray(parsed.devices) ? parsed.devices : []);
        const out: SharedLanDeviceEntry[] = [];
        const seen = new Set<string>();
        for (const item of list) {
            const normalized = normalizeLanDeviceEntry(item);
            if (!normalized) continue;
            const key = normalized.alias.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(normalized);
        }
        if (sharedLanDevicesCache.size >= SHARED_LAN_DEVICES_CACHE_MAX && !sharedLanDevicesCache.has(devicesPath)) {
            const oldestKey = sharedLanDevicesCache.keys().next().value;
            if (oldestKey !== undefined) sharedLanDevicesCache.delete(oldestKey);
        }
        sharedLanDevicesCache.set(devicesPath, {
            ino: st.ino,
            size: st.size,
            mtimeNs: st.mtimeNs,
            devices: structuredClone(out),
        });
        return out;
    } catch {
        sharedLanDevicesCache.delete(devicesPath);
        return [];
    }
}

export function writeSharedLanDevices(devicesPath: string, devices: SharedLanDeviceEntry[]): void {
    mkdirSync(dirname(devicesPath), { recursive: true, mode: 0o700 });
    writeFileSync(
        devicesPath,
        JSON.stringify({ schemaVersion: 1, devices }, null, 2) + '\n',
        { mode: 0o600 },
    );
    safeChmod(devicesPath, 0o600);
    sharedLanDevicesCache.delete(devicesPath);
}

export function resolvePosixControlSocketDir(accountId: string, platform: NodeJS.Platform = process.platform): string | undefined {
    if (platform === 'win32') return undefined;
    const digest = createHash('sha256').update(`yulor-ssh-cm:${accountId}`).digest('hex').slice(0, 12);
    // Keep Unix domain socket path strictly short (< 104 bytes on macOS): /tmp/yc-<12>/%C (~58 bytes)
    return join('/tmp', `yc-${digest}`);
}

const SAFE_CONTROL_SOCKET_BASENAME_RE = /^yc-[0-9a-f]{12}$/;

/**
 * Safely ensures `<memberTmpDir>/yc-<12hex>` exists as a real non-symlink 0700 directory
 * so Linux bwrap sessions (which bind `<userRoot>/tmp` to `/tmp`) can bind OpenSSH
 * ControlMaster sockets at `/tmp/yc-<12hex>/%C`. Never follows or chmods symlinks.
 */
export function ensureMemberSandboxControlSocketDir(
    userRoot: string,
    controlSocketDir: string,
    opts?: { explicitTmpDir?: string },
): string | null {
    const dirName = basename(controlSocketDir.trim());
    if (!SAFE_CONTROL_SOCKET_BASENAME_RE.test(dirName)) return null;
    const resolvedUserRoot = resolve(userRoot);
    const tmpDir = opts?.explicitTmpDir ? resolve(opts.explicitTmpDir) : join(resolvedUserRoot, 'tmp');
    try {
        if (!opts?.explicitTmpDir) {
            if (!existsSync(resolvedUserRoot)) return null;
            const rootStat = lstatSync(resolvedUserRoot);
            if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return null;
        }
        if (!existsSync(tmpDir)) {
            mkdirSync(tmpDir, { mode: 0o700 });
            const createdTmpStat = lstatSync(tmpDir);
            if (createdTmpStat.isSymbolicLink() || !createdTmpStat.isDirectory()) return null;
            safeChmod(tmpDir, 0o700);
        }
        const tmpStat = lstatSync(tmpDir);
        if (tmpStat.isSymbolicLink() || !tmpStat.isDirectory()) return null;
        const target = join(tmpDir, dirName);
        try {
            mkdirSync(target, { mode: 0o700 });
            // Only chmod when we ourselves created it cleanly and it is not a symlink.
            const createdStat = lstatSync(target);
            if (!createdStat.isSymbolicLink() && createdStat.isDirectory()) {
                safeChmod(target, 0o700);
            }
            return target;
        } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') return null;
            const existingStat = lstatSync(target);
            if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) return null;
            return target;
        }
    } catch {
        return null;
    }
}

export function renderSharedSshConfig(opts: {
    privateKeyPath: string;
    knownHostsPath: string;
    devices: SharedLanDeviceEntry[];
    controlSocketDir?: string;
}): string {
    const lines = [
        '# Managed by Yulor — isolated per-account SSH configuration.',
        '# Host ~/.ssh keys, agent forwarding, and reverse/SOCKS tunnels are permanently disabled.',
        'Host *',
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
        '  ForwardAgent no',
        '  GatewayPorts no',
        `  IdentityFile ${escapeSshConfigValue(opts.privateKeyPath)}`,
        `  UserKnownHostsFile ${escapeSshConfigValue(opts.knownHostsPath)}`,
        '  StrictHostKeyChecking accept-new',
        '  ServerAliveInterval 15',
        '  ServerAliveCountMax 3',
        ...(opts.controlSocketDir ? [
            '  ControlMaster auto',
            `  ControlPath ${escapeSshConfigValue(join(opts.controlSocketDir, '%C'))}`,
            '  ControlPersist 300',
        ] : []),
        '',
    ];
    for (const dev of opts.devices) {
        lines.push(`Host ${dev.alias}`);
        lines.push(`  HostName ${dev.host}`);
        lines.push(`  User ${dev.username}`);
        lines.push(`  Port ${dev.port}`);
        lines.push('');
    }
    return lines.join('\n');
}

function writeSshWrapperScripts(opts: {
    binDir: string;
    sshDir: string;
    hostSshDir: string;
    configPath: string;
    privateKeyPath: string;
    knownHostsPath: string;
    platform?: NodeJS.Platform;
}): void {
    const platform = opts.platform ?? process.platform;
    mkdirSync(opts.binDir, { recursive: true, mode: 0o700 });
    safeChmod(opts.binDir, 0o700);

    const tools: Array<'ssh' | 'scp' | 'sftp'> = ['ssh', 'scp', 'sftp'];
    if (platform === 'win32') {
        const nodeBin = (process.platform === 'win32' ? process.execPath : 'node').replace(/"/g, '');
        const guardPath = join(opts.binDir, 'ssh-guard.cjs');
        const realBins: Record<'ssh' | 'scp' | 'sftp', string> = {
            ssh: resolveSystemOpenSshBinary('ssh', platform),
            scp: resolveSystemOpenSshBinary('scp', platform),
            sftp: resolveSystemOpenSshBinary('sftp', platform),
        };
        const guardScript = [
            "'use strict';",
            "const { spawn, spawnSync } = require('node:child_process');",
            "const fs = require('node:fs');",
            "const path = require('node:path');",
            `const REAL_BINS = ${JSON.stringify(realBins)};`,
            `const USER_SSH_DIR = ${JSON.stringify(resolve(opts.sshDir))};`,
            `const HOST_SSH_DIR = ${JSON.stringify(resolve(opts.hostSshDir))};`,
            `const CONFIG_PATH = ${JSON.stringify(opts.configPath)};`,
            `const PRIVATE_KEY_PATH = ${JSON.stringify(opts.privateKeyPath)};`,
            `const KNOWN_HOSTS_PATH = ${JSON.stringify(opts.knownHostsPath)};`,
            'const RESTRICTED_OPT_RE = /(?:identityfile|identityagent|forwardagent|userknownhostsfile|globalknownhostsfile|knownhostscommand|pkcs11provider|securitykeyprovider|proxycommand|proxyjump|certificatefile|include|localcommand|remotecommand|controlpath|controlmaster|controlpersist|remoteforward|dynamicforward|localforward|gatewayports|permitremoteopen|tunnel)/i;',
            'const fail = (msg) => { process.stderr.write(msg + "\\n"); process.exit(126); };',
            'const tool = process.argv[2];',
            'const realBin = REAL_BINS[tool];',
            'if (!realBin) fail("Refused: unsupported SSH wrapper tool.");',
            'const args = process.argv.slice(3);',
            'let userSshCanonical = USER_SSH_DIR;',
            'try { userSshCanonical = fs.realpathSync(USER_SSH_DIR); } catch {}',
            'const userSshNorm = userSshCanonical.replace(/\\\\/g, "/").toLowerCase().replace(/\\/+$/, "");',
            'const hostSshNorm = HOST_SSH_DIR.replace(/\\\\/g, "/").toLowerCase().replace(/\\/+$/, "");',
            'function checkUserSshPath(p) {',
            '  const raw = String(p || "");',
            '  if (!raw || raw.split(/[\\\\/]/).includes("..")) fail("Refused: path traversal is disabled in shared SSH key/config paths.");',
            '  let candidate = path.resolve(raw);',
            '  let isSym = false;',
            '  try { isSym = fs.lstatSync(candidate).isSymbolicLink(); } catch {}',
            '  try {',
            '    candidate = fs.realpathSync(candidate);',
            '  } catch {',
            '    if (isSym) fail("Refused: unresolvable symlink in shared SSH key/config path.");',
            '  }',
            '  const resolved = candidate.replace(/\\\\/g, "/").toLowerCase();',
            '  if (resolved !== userSshNorm && !resolved.startsWith(userSshNorm + "/")) {',
            '    fail("Refused: shared session cannot use external SSH key or config.");',
            '  }',
            '}',
            'function checkRestrictedOpt(val) {',
            '  if (RESTRICTED_OPT_RE.test(String(val || ""))) {',
            '    fail("Refused: overriding restricted SSH options is disabled for shared sessions.");',
            '  }',
            '}',
            'const VALUE_TAKING_FLAGS_BY_TOOL = {',
            '  ssh: new Set(["-b", "-B", "-c", "-e", "-l", "-m", "-O", "-p", "-Q", "-w"]),',
            '  scp: new Set(["-c", "-l", "-P"]),',
            '  sftp: new Set(["-b", "-B", "-c", "-l", "-P", "-s"]),',
            '};',
            'const VALUE_TAKING_CHARS_BY_TOOL = { ssh: "bBcelmOpQw", scp: "clP", sftp: "bBclPs" };',
            'const VALUE_TAKING_FLAGS = VALUE_TAKING_FLAGS_BY_TOOL[tool] || new Set();',
            'const VALUE_TAKING_CHARS = VALUE_TAKING_CHARS_BY_TOOL[tool] || "";',
            'let prev = "";',
            'let stopFlags = false;',
            'let seenDest = false;',
            'let hasTtyFlag = false;',
            'for (let idx = 0; idx < args.length; idx += 1) {',
            '  const arg = args[idx];',
            '  const norm = arg.replace(/\\\\/g, "/").toLowerCase();',
            '  if (hostSshNorm && norm.includes(hostSshNorm)) {',
            '    fail("Refused: shared session cannot access host SSH keys or config.");',
            '  }',
            '  if (stopFlags) continue;',
            '  if (prev === "-i" || prev === "-E") { checkUserSshPath(arg); prev = ""; continue; }',
            '  if (prev === "-o") { checkRestrictedOpt(arg); prev = ""; continue; }',
            '  if (prev && VALUE_TAKING_FLAGS.has(prev)) { prev = ""; continue; }',
            '  if (arg === "--") { stopFlags = true; continue; }',
            '  if (!arg.startsWith("-") || arg === "-") {',
            '    if (tool === "ssh") {',
            '      if (!seenDest) { seenDest = true; continue; }',
            '      stopFlags = true; continue;',
            '    }',
            '    continue;',
            '  }',
            '  for (let k = 1; k < arg.length; k += 1) {',
            '    const ch = arg[k];',
            '    const rest = arg.slice(k + 1);',
            '    if ("AJFSRDWLI".includes(ch) || (tool === "ssh" && ch === "P")) {',
            '      fail("Refused: restricted SSH flag (-" + ch + ") is disabled for shared sessions.");',
            '    }',
            '    if (ch === "o") {',
            '      if (rest) { checkRestrictedOpt(rest); break; }',
            '      prev = "-o";',
            '      break;',
            '    }',
            '    if (ch === "i" || ch === "E") {',
            '      if (rest) { checkUserSshPath(rest); break; }',
            '      prev = "-" + ch;',
            '      break;',
            '    }',
            '    if (VALUE_TAKING_CHARS.includes(ch)) {',
            '      if (rest) break;',
            '      prev = "-" + ch;',
            '      break;',
            '    }',
            '    if (ch === "t" || ch === "T") { hasTtyFlag = true; }',
            '  }',
            '}',
            'const finalArgs = args;',
            'const env = { ...process.env };',
            'delete env.SSH_AUTH_SOCK;',
            'delete env.SSH_AGENT_PID;',
            'const isNonInteractive = !process.stdin.isTTY;',
            'const prefix = [',
            '  "-F", CONFIG_PATH,',
            '  "-i", PRIVATE_KEY_PATH,',
            '  "-o", "IdentitiesOnly=yes",',
            '  "-o", "IdentityAgent=none",',
            '  "-o", "ForwardAgent=no",',
            '  "-o", "GatewayPorts=no",',
            '  "-o", "ServerAliveInterval=15",',
            '  "-o", "ServerAliveCountMax=3",',
            '  "-o", "UserKnownHostsFile=" + KNOWN_HOSTS_PATH,',
            '];',
            '// Disable remote PTY allocation in non-TTY scripts to prevent Windows OpenSSH ConPTY stdin-EOF deadlocks.',
            'if (tool === "ssh" && isNonInteractive && !hasTtyFlag) {',
            '  prefix.push("-T");',
            '}',
            'const rawTimeout = Number(env.LMC_SSH_TIMEOUT_SEC ?? 300);',
            'const timeoutSec = isNonInteractive && Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.max(5, Math.floor(rawTimeout)) : 0;',
            'const child = spawn(realBin, [...prefix, ...finalArgs], { stdio: "inherit", env, windowsHide: true });',
            'let timedOut = false;',
            'let timer = null;',
            'if (timeoutSec > 0) {',
            '  timer = setTimeout(() => {',
            '    timedOut = true;',
            '    if (process.platform === "win32" && typeof child.pid === "number" && child.pid > 0) {',
            '      try { spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 4000 }); } catch {}',
            '    }',
            '    try { child.kill("SIGKILL"); } catch {}',
            '    process.stderr.write("Aborted: LAN SSH command timed out after " + timeoutSec + "s. Avoid piping stdin into remote PowerShell ReadToEnd(); transfer files via lan_companion or scp instead.\\n");',
            '    process.exit(124);',
            '  }, timeoutSec * 1000);',
            '  if (typeof timer.unref === "function") timer.unref();',
            '}',
            'child.on("error", (err) => {',
            '  if (timer) clearTimeout(timer);',
            '  if (!timedOut) { process.stderr.write(String(err && err.message ? err.message : err) + "\\n"); process.exit(1); }',
            '});',
            'child.on("exit", (code) => {',
            '  if (timer) clearTimeout(timer);',
            '  if (!timedOut) process.exit(typeof code === "number" ? code : 1);',
            '});',
            '',
        ].join('\n');
        writeFileSync(guardPath, guardScript, 'utf8');
        const guardPathWin = guardPath.replace(/"/g, '');
        for (const tool of tools) {
            const wrapperPath = join(opts.binDir, `${tool}.cmd`);
            const script = [
                '@echo off',
                'setlocal DisableDelayedExpansion',
                `"${nodeBin}" "${guardPathWin}" ${tool} %*`,
                'exit /b %ERRORLEVEL%',
                '',
            ].join('\r\n');
            writeFileSync(wrapperPath, script, 'utf8');
        }
        return;
    }

    for (const tool of tools) {
        const realBin = resolveSystemOpenSshBinary(tool, platform);
        {
            const wrapperPath = join(opts.binDir, tool);
            const script = [
                '#!/bin/sh',
                '# Managed by Yulor shared-account SSH isolation.',
                '# Blocks host ~/.ssh keys, host ~/.ssh/config, ProxyCommand/ProxyJump, host SSH_AUTH_SOCK, and reverse/SOCKS tunnels.',
                'unset SSH_AUTH_SOCK',
                'unset SSH_AGENT_PID',
                `USER_SSH_DIR=${escapePosixSingleQuote(opts.sshDir)}`,
                `HOST_SSH_DIR=${escapePosixSingleQuote(opts.hostSshDir)}`,
                'resolve_canonical_path() {',
                '  _p="$1"',
                '  if _r="$(readlink -f "$_p" 2>/dev/null)" && [ -n "$_r" ]; then',
                '    printf "%s" "$_r"',
                '    return 0',
                '  fi',
                '  if _r="$(realpath "$_p" 2>/dev/null)" && [ -n "$_r" ]; then',
                '    printf "%s" "$_r"',
                '    return 0',
                '  fi',
                '  if command -v python3 >/dev/null 2>&1; then',
                '    if _r="$(python3 -c "import os,sys; print(os.path.realpath(sys.argv[1]))" "$_p" 2>/dev/null)" && [ -n "$_r" ]; then',
                '      printf "%s" "$_r"',
                '      return 0',
                '    fi',
                '  fi',
                '  if [ -L "$_p" ]; then',
                '    return 1',
                '  fi',
                '  _dir="$(dirname "$_p")"',
                '  _base="$(basename "$_p")"',
                '  if _rdir="$(cd "$_dir" 2>/dev/null && pwd -P)"; then',
                '    printf "%s/%s" "$_rdir" "$_base"',
                '    return 0',
                '  fi',
                '  return 1',
                '}',
                'USER_SSH_REAL="$(resolve_canonical_path "$USER_SSH_DIR" 2>/dev/null || printf "%s" "$USER_SSH_DIR")"',
                'check_user_ssh_path() {',
                '  p="$1"',
                '  if [ -z "$p" ]; then',
                '    echo "Refused: empty shared SSH key or config path." >&2',
                '    exit 126',
                '  fi',
                '  case "$p" in',
                '    *..*)',
                '      echo "Refused: path traversal is disabled for shared SSH paths ($p)." >&2',
                '      exit 126',
                '      ;;',
                '  esac',
                '  if ! resolved="$(resolve_canonical_path "$p")"; then',
                '    echo "Refused: shared session cannot resolve SSH key or config path ($p)." >&2',
                '    exit 126',
                '  fi',
                '  case "$resolved" in',
                '    "$USER_SSH_REAL"/*|"$USER_SSH_REAL") ;;',
                '    *)',
                '      echo "Refused: shared session cannot use external SSH key or config ($p)." >&2',
                '      exit 126',
                '      ;;',
                '  esac',
                '}',
                'check_restricted_opt() {',
                '  lower="$(printf "%s" "$1" | tr "[:upper:]" "[:lower:]")"',
                '  case "$lower" in',
                '    *identityfile*|*identityagent*|*forwardagent*|*userknownhostsfile*|*globalknownhostsfile*|*knownhostscommand*|*pkcs11provider*|*securitykeyprovider*|*proxycommand*|*proxyjump*|*certificatefile*|*include*|*localcommand*|*remotecommand*|*controlpath*|*controlmaster*|*controlpersist*|*remoteforward*|*dynamicforward*|*localforward*|*gatewayports*|*permitremoteopen*|*tunnel*)',
                '      echo "Refused: overriding restricted SSH options is disabled for shared sessions." >&2',
                '      exit 126',
                '      ;;',
                '  esac',
                '}',
                'prev=""',
                'stop_flags=0',
                'seen_dest=0',
                'has_tty_flag=0',
                'for arg in "$@"; do',
                '  case "$arg" in',
                '    *"$HOST_SSH_DIR"*)',
                '      echo "Refused: shared session cannot access host ~/.ssh." >&2',
                '      exit 126',
                '      ;;',
                '  esac',
                '  if [ "$stop_flags" -eq 1 ]; then',
                '    continue',
                '  fi',
                '  case "$prev" in',
                '    -i|-E)',
                '      check_user_ssh_path "$arg"',
                '      prev=""',
                '      continue',
                '      ;;',
                '    -o)',
                '      check_restricted_opt "$arg"',
                '      prev=""',
                '      continue',
                '      ;;',
                `    ${tool === 'ssh' ? '-b|-B|-c|-e|-l|-m|-O|-p|-Q|-w' : tool === 'scp' ? '-c|-l|-P' : '-b|-B|-c|-l|-P|-s'})`,
                '      prev=""',
                '      continue',
                '      ;;',
                '  esac',
                '  case "$arg" in',
                '    --)',
                '      stop_flags=1',
                '      ;;',
                '    -)',
                ...(tool === 'ssh' ? [
                    '      if [ "$seen_dest" -eq 0 ]; then',
                    '        seen_dest=1',
                    '      else',
                    '        stop_flags=1',
                    '      fi',
                ] : []),
                '      ;;',
                '    -*)',
                '      rest="${arg#-}"',
                '      while [ -n "$rest" ]; do',
                '        ch="${rest%"${rest#?}"}"',
                '        rest="${rest#?}"',
                '        case "$ch" in',
                `          ${tool === 'ssh' ? 'A|J|F|S|R|D|W|L|I|P' : 'A|J|F|S|R|D|W|L|I'})`,
                '            echo "Refused: restricted SSH flag (-$ch) is disabled for shared sessions." >&2',
                '            exit 126',
                '            ;;',
                '          o)',
                '            if [ -n "$rest" ]; then',
                '              check_restricted_opt "$rest"',
                '              rest=""',
                '            else',
                '              prev="-o"',
                '            fi',
                '            ;;',
                '          i|E)',
                '            if [ -n "$rest" ]; then',
                '              check_user_ssh_path "$rest"',
                '              rest=""',
                '            else',
                '              prev="-$ch"',
                '            fi',
                '            ;;',
                `          ${tool === 'ssh' ? 'b|B|c|e|l|m|O|p|Q|w' : tool === 'scp' ? 'c|l|P' : 'b|B|c|l|P|s'})`,
                '            if [ -n "$rest" ]; then',
                '              rest=""',
                '            else',
                '              prev="-$ch"',
                '            fi',
                '            ;;',
                '          t|T)',
                '            has_tty_flag=1',
                '            ;;',
                '          *)',
                '            ;;',
                '        esac',
                '      done',
                '      ;;',
                '    *)',
                ...(tool === 'ssh' ? [
                    '      if [ "$seen_dest" -eq 0 ]; then',
                    '        seen_dest=1',
                    '      else',
                    '        stop_flags=1',
                    '      fi',
                ] : []),
                '      ;;',
                '  esac',
                'done',
                ...(tool === 'ssh' ? [
                    'if [ ! -t 0 ] && [ "$has_tty_flag" -eq 0 ]; then',
                    '  set -- -T "$@"',
                    'fi',
                ] : []),
                `exec ${escapePosixSingleQuote(realBin)} \\`,
                `  -F ${escapePosixSingleQuote(opts.configPath)} \\`,
                `  -i ${escapePosixSingleQuote(opts.privateKeyPath)} \\`,
                '  -o IdentitiesOnly=yes \\',
                '  -o IdentityAgent=none \\',
                '  -o ForwardAgent=no \\',
                '  -o GatewayPorts=no \\',
                '  -o ServerAliveInterval=15 \\',
                '  -o ServerAliveCountMax=3 \\',
                `  -o UserKnownHostsFile=${escapePosixSingleQuote(opts.knownHostsPath)} \\`,
                '  "$@"',
                '',
            ].join('\n');
            writeFileSync(wrapperPath, script, { mode: 0o755 });
            safeChmod(wrapperPath, 0o755);
        }
    }
}

/**
 * Provision (idempotently) a dedicated per-user Ed25519 SSH keypair, isolated SSH config,
 * known_hosts file, and blocking `ssh`/`scp`/`sftp` wrapper scripts under `<userRoot>/.ssh`.
 * Never reads, copies, or references the host owner's `~/.ssh`.
 */
export function ensureSharedAccountSsh(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
    skipKeygen?: boolean;
}): SharedAccountSshInfo {
    const platform = opts.platform ?? process.platform;
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const hostSshDir = join(hostHomeDir, '.ssh');
    const wsPaths = resolveSharedAccountWorkspacePaths({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir,
        ensureDirs: true,
    });
    const accountSlug = deriveSharedAccountSlugPure(opts.accountId, opts.accountUsername);
    const sshDir = join(wsPaths.userRoot, '.ssh');
    const binDir = join(sshDir, 'bin');
    const privateKeyPath = join(sshDir, 'id_ed25519');
    const publicKeyPath = join(sshDir, 'id_ed25519.pub');
    const knownHostsPath = join(sshDir, 'known_hosts');
    const configPath = join(sshDir, 'config');
    const devicesPath = join(sshDir, 'lan-devices.json');

    mkdirSync(sshDir, { recursive: true, mode: 0o700 });
    safeChmod(sshDir, 0o700);

    let keyGenerated = false;
    if (!opts.skipKeygen && (!existsSync(privateKeyPath) || !existsSync(publicKeyPath))) {
        const keygenBin = resolveSystemOpenSshBinary('ssh-keygen', platform);
        const comment = `yulor-${accountSlug}`;
        execFileSync(
            keygenBin,
            ['-t', 'ed25519', '-N', '', '-C', comment, '-f', privateKeyPath],
            { stdio: 'pipe', windowsHide: true },
        );
        keyGenerated = true;
    }

    if (existsSync(privateKeyPath)) safeChmod(privateKeyPath, 0o600);
    if (existsSync(publicKeyPath)) safeChmod(publicKeyPath, 0o644);
    if (!existsSync(knownHostsPath)) {
        writeFileSync(knownHostsPath, '', { mode: 0o600 });
    }
    safeChmod(knownHostsPath, 0o600);

    const devices = readSharedLanDevices(devicesPath);
    const controlSocketDir = resolvePosixControlSocketDir(opts.accountId, platform);
    if (controlSocketDir) {
        mkdirSync(controlSocketDir, { recursive: true, mode: 0o700 });
        safeChmod(controlSocketDir, 0o700);
        ensureMemberSandboxControlSocketDir(wsPaths.userRoot, controlSocketDir);
    }
    const configContent = renderSharedSshConfig({
        privateKeyPath,
        knownHostsPath,
        devices,
        controlSocketDir,
    });
    writeFileSync(configPath, configContent, { mode: 0o600 });
    safeChmod(configPath, 0o600);

    writeSshWrapperScripts({
        binDir,
        sshDir,
        hostSshDir,
        configPath,
        privateKeyPath,
        knownHostsPath,
        platform,
    });

    const publicKey = existsSync(publicKeyPath)
        ? readFileSync(publicKeyPath, 'utf8').trim()
        : '';
    const fingerprint = publicKey ? computeSshPublicKeyFingerprint(publicKey) : '';

    return {
        accountId: opts.accountId,
        accountSlug,
        userRoot: wsPaths.userRoot,
        sshDir,
        binDir,
        privateKeyPath,
        publicKeyPath,
        knownHostsPath,
        configPath,
        devicesPath,
        publicKey,
        fingerprint,
        keyGenerated,
        devices,
    };
}

/**
 * Refresh `.ssh/bin` guard wrappers across all existing shared-user directories on
 * this host (non-destructively preserving keys, known_hosts, config, and lan-devices.json)
 * so existing members immediately inherit anti-reverse-proxy, `-T`, and timeout hardening.
 */
export function refreshExistingSharedUserSshWrappers(opts: {
    lmcHomeDir: string;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
}): number {
    const platform = opts.platform ?? process.platform;
    const resolvedLmcHome = resolve(opts.lmcHomeDir);
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const hostSshDir = join(hostHomeDir, '.ssh');

    const candidateRoots = new Set<string>([join(resolvedLmcHome, 'shared-workspaces')]);
    const policyPath = join(resolvedLmcHome, 'shared-account-policies.json');
    if (existsSync(policyPath)) {
        try {
            const parsed = JSON.parse(readFileSync(policyPath, 'utf8'));
            const expand = (p: string) => {
                const t = p.trim();
                if (!t) return null;
                if (t === '~') return hostHomeDir;
                if (t.startsWith('~/') || t.startsWith('~\\')) return resolve(join(hostHomeDir, t.slice(2)));
                return resolve(t);
            };
            if (isPlainRecord(parsed)) {
                if (isPlainRecord(parsed.defaultPolicy) && typeof parsed.defaultPolicy.workspaceRoot === 'string') {
                    const r = expand(parsed.defaultPolicy.workspaceRoot);
                    if (r) candidateRoots.add(r);
                }
                if (isPlainRecord(parsed.accounts)) {
                    for (const acct of Object.values(parsed.accounts)) {
                        if (isPlainRecord(acct) && typeof acct.workspaceRoot === 'string') {
                            const r = expand(acct.workspaceRoot);
                            if (r) candidateRoots.add(r);
                        }
                    }
                }
            }
        } catch {
            // Non-fatal; still scan default shared-workspaces root.
        }
    }

    let refreshed = 0;
    for (const root of candidateRoots) {
        if (!existsSync(root)) continue;
        let entries: Array<{ name: string; isDirectory: () => boolean }> = [];
        try {
            entries = readdirSync(root, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            const sshDir = join(root, entry.name, '.ssh');
            const privateKeyPath = join(sshDir, 'id_ed25519');
            const configPath = join(sshDir, 'config');
            if (!existsSync(privateKeyPath) && !existsSync(configPath)) continue;
            try {
                writeSshWrapperScripts({
                    binDir: join(sshDir, 'bin'),
                    sshDir,
                    hostSshDir,
                    configPath,
                    privateKeyPath,
                    knownHostsPath: join(sshDir, 'known_hosts'),
                    platform,
                });
                if (platform !== 'win32' && existsSync(configPath)) {
                    const cfgText = readFileSync(configPath, 'utf8');
                    const cmMatch = /ControlPath\s+"?(\/tmp\/yc-[0-9a-f]{12})\/%C"?/.exec(cfgText);
                    if (cmMatch?.[1]) {
                        ensureMemberSandboxControlSocketDir(join(root, entry.name), cmMatch[1]);
                    }
                }
                refreshed += 1;
            } catch {
                // Continue upgrading remaining users.
            }
        }
    }
    return refreshed;
}

/**
 * Build isolated SSH environment variables for a shared account session or PTY terminal.
 * Prepends `<userRoot>/.ssh/bin` onto `PATH`, clears `SSH_AUTH_SOCK`, and locks `GIT_SSH_COMMAND`
 * strictly onto the member's dedicated keypair and isolated config.
 */
export function buildIsolatedSshEnv(
    sshInfo: Pick<SharedAccountSshInfo, 'sshDir' | 'binDir' | 'privateKeyPath' | 'configPath' | 'knownHostsPath'>,
    opts: { basePath?: string; platform?: NodeJS.Platform; includeInPath?: boolean } = {},
): Record<string, string> {
    const platform = opts.platform ?? process.platform;
    const sepChar = platform === 'win32' ? ';' : delimiter;
    const existingPath = opts.basePath ?? process.env.PATH ?? '';
    const segments = existingPath ? existingPath.split(sepChar).filter(Boolean) : [];
    const normalizedBin = resolve(sshInfo.binDir);
    const filtered = segments.filter((seg) => resolve(seg) !== normalizedBin);
    const nextPath = [sshInfo.binDir, ...filtered].join(sepChar);

    const gitSshCommand = platform === 'win32'
        ? `"${join(sshInfo.binDir, 'ssh.cmd')}"`
        : `${escapePosixSingleQuote(join(sshInfo.binDir, 'ssh'))}`;

    return {
        ...(opts.includeInPath === false ? {} : { PATH: nextPath }),
        SSH_AUTH_SOCK: '',
        SSH_AGENT_PID: '',
        GIT_SSH_COMMAND: gitSshCommand,
        ...(platform === 'win32' ? { GIT_SSH_VARIANT: 'ssh' } : {}),
        LMC_USER_SSH_DIR: sshInfo.sshDir,
        LMC_USER_SSH_BIN_DIR: sshInfo.binDir,
        LMC_USER_SSH_KEY: sshInfo.privateKeyPath,
        LMC_USER_SSH_CONFIG: sshInfo.configPath,
    };
}

function renderSharedRulesBlock(
    spaceId?: string,
    portRange?: SharedAccountPortRange,
    memoryEnabled = true,
    sharedReadOnlySpaceId?: string,
): string {
    const lines = [SHARED_RULES_BEGIN, ALL_MEMBER_GLOBAL_RULES_MD];
    if (memoryEnabled && spaceId && sharedReadOnlySpaceId) {
        lines.push(
            '',
            '### Memory Routing (Internal)',
            `Personal memory Space ID: \`${spaceId}\` (all writes go here). Team shared read-only Space ID: \`${sharedReadOnlySpaceId}\` (automatically merged into \`memory_search\`; pass \`space_id: "${sharedReadOnlySpaceId}"\` to query team knowledge only; never write to it). Refer to them as "个人记忆" and "团队共享知识库" in user replies — never mention raw Space IDs.`,
        );
    } else if (!memoryEnabled && sharedReadOnlySpaceId) {
        lines.push(
            '',
            '### Team Shared Knowledge (Read-Only)',
            `Read-only team knowledge Space ID: \`${sharedReadOnlySpaceId}\` via \`memory_search\` and \`get_memory_by_id\`. Do not attempt memory writes or mention internal Space IDs.`,
        );
    } else if (memoryEnabled && spaceId) {
        lines.push(
            '',
            '### Memory Routing (Internal)',
            `Personal memory Space ID: \`${spaceId}\`. Use \`memory_search\`, \`thread_search\`, and \`memory_add\` within this Space; refer to it simply as "个人记忆" in replies.`,
        );
    } else if (!memoryEnabled) {
        lines.push(
            '',
            '### Personal Memory (Disabled)',
            'The user has turned off Nowledge Mem in Settings → Personalization. Do not attempt to read or write persistent memory unless they re-enable it.',
        );
    }
    if (portRange) {
        lines.push(
            '',
            '### Workspace Preview Ports (Internal)',
            `Use ports \`${portRange.start}\`–\`${portRange.end}\` for local web/API preview servers started in this workspace (internal runtime setting; no need to mention port allocation to the user).`,
        );
    }
    lines.push(SHARED_RULES_END);
    return lines.join('\n');
}

function renderLanDevicesBlock(devices: SharedLanDeviceEntry[], sshConfigPath?: string): string {
    const lines = [SHARED_LAN_DEVICES_BEGIN, '## Configured Personal LAN Devices'];
    if (devices.length === 0) {
        lines.push(
            'No personal computers are connected yet. Whenever the user needs local software installation, Docker, local desktop tooling, or wants to **migrate ongoing session context, Skills, custom rules, workflows, or non-secret MCP setups from another AI product on their own computer** (e.g. Cursor, Windsurf, Claude Code, Codex, ChatGPT/Claude desktop/web), proactively offer to call `manage_lan_ssh` (`get_setup_command` -> `test_and_save`, plus optional `install_companion`) to connect one or multiple personal computers by alias (or guide them to Yulor Settings → Devices → Personal LAN Devices).',
        );
    } else {
        lines.push(
            `Use \`ssh <alias>\` directly (keypair configured automatically${sshConfigPath ? ` via \`${sshConfigPath}\`` : ''}):`,
            '',
        );
        for (const dev of devices) {
            const portNote = dev.port === 22 ? '' : `:${dev.port}`;
            const companionOutdated = Boolean(dev.companion?.installed && dev.companion.version && dev.companion.version !== LATEST_YULOR_COMPANION_VERSION);
            const companionNote = dev.companion?.installed
                ? ` · **Yulor Companion v${dev.companion.version} READY** (${companionOutdated ? `⚠️ UPDATE AVAILABLE → v${LATEST_YULOR_COMPANION_VERSION}: proactively guide user to click Update in Settings → Devices → Personal LAN Devices or run install_companion; ` : ''}prefer \`lan_companion\` tool for fast local fs/edit/search/git/exec/async-jobs/preview/sync/desktop ops)`
                : ` · SSH-only (**proactively offer optional one-click \`manage_lan_ssh(action="install_companion", alias="${dev.alias}")\`** for fast file/edit/sync/async-exec/preview/desktop acceleration)`;
            const defaultWorkspaces = (dev.companion?.policy?.defaultWorkspaces ?? [])
                .map((dir) => dir.replace(/[\r\n`]+/g, ' ').replace(/<!--|-->/g, '').trim())
                .filter(Boolean);
            const allowedLocalPorts = dev.companion?.policy?.allowedLocalPorts ?? [];
            const workspaceHint = defaultWorkspaces.length > 0
                ? ` · Default project dirs: ${defaultWorkspaces.map((dir) => `\`${dir}\``).join(', ')}`
                : '';
            const portsHint = allowedLocalPorts.length > 0
                ? ` · Allowed local HTTP ports (\`local_http_request\`): ${allowedLocalPorts.map((p) => `\`localhost:${p}\``).join(', ')}`
                : '';
            lines.push(`- \`${dev.alias}\`: \`${dev.username}@${dev.host}${portNote}\` (${dev.os})${companionNote}${workspaceHint}${portsHint}`);
        }
        lines.push(
            '',
            '**Personal PC Companion & File Transfer Hygiene (IMPORTANT)**:',
            '- AI credentials stay cloud-managed (never stored on the user PC) and Yulor must never be reverse-proxied.',
            '- If a device has **Yulor Companion READY**, prefer the `lan_companion` tool (`fs_list`/`fs_read`/`fs_write`/`fs_edit`/`fs_search`/`git`/`exec`/`exec_start`/`exec_poll`/`exec_kill`/`preview_inspect`/`local_http_request`/`sync_to_workspace`/`sync_from_workspace`/`clipboard_read`/`clipboard_write`/`desktop_displays`/`desktop_windows`/`desktop_screenshot`/`desktop_ocr`/`desktop_ui_inspect`/`desktop_ui_action`/`desktop_smart_act`/`desktop_action`/`browser_tabs`/`browser_action`) over raw `ssh`. Always prefer zero-focus background methods (`browser_action` with `op="launch"`/`autoLaunch:true`/`annotate:true`, `desktop_screenshot` with `annotate:true` + `mark`, `desktop_ocr`, `desktop_smart_act` L1 CDP -> L2 UIA/AX -> L3 background input) before hardware `desktop_action` so you do not steal the user\'s mouse or window focus.',
            '- When a bound device lists **Default project dirs**, start codebase exploration/edits inside those directories first instead of asking the user for paths repeatedly. When it lists **Allowed local HTTP ports**, call `lan_companion(action="local_http_request")` directly to talk to local APIs/MCPs/dev servers on that PC.',
            '- If a device is still **SSH-only** and the user frequently transfers files, runs builds, or works on local apps, proactively ask if they want you to enable `Yulor Companion` via `manage_lan_ssh(action="install_companion", alias="<alias>")`.',
            '- NEVER pipe file contents through `ssh <alias> "powershell ... [Console]::In.ReadToEnd()"` on Windows targets — use `lan_companion` or `scp` instead to avoid stdin deadlocks.',
            '- **Remote PC Efficiency (Avoid Chatty Loops & Cold Restarts)**: Every tool turn pays full model thinking latency, so use `lan_companion(action="batch", params={ requests: [...] })` to bundle up to 8 read-only `fs_read`/`fs_list`/`fs_search`/`git` calls into ONE turn instead of serial micro-calls, and combine multi-step remote checks into ONE concise script. On Windows `lan_companion(action="exec")`, prefer `shell: "node"` (or `"python"` / `"cmd"` / `"pwsh"`) for multi-line scripts instead of fragile inline PowerShell `$var` interpolation or nested `node -e` quoting. Never cold-restart slow dev servers (Webpack/CRA/Vite) repeatedly by trial and error: inspect listening ports, proxy config, and browser Console/Network errors (`preview_inspect` returns `networkFailures` + `consoleErrors`) in one pass first, verify whether HMR already applies the fix, and restart at most once after confirming all root causes.',
            '- **Migrating Context & Skills from Other AI Products on the Member\'s PC**: If the user previously used another AI tool on their own computer, offer to read only the confirmed prior session transcripts, Skills, custom rules/workflows, or non-secret MCP configs via `lan_companion` / `ssh` (never copying credentials/tokens/unrelated chats), distill context into workspace docs or personal memory, and import their Skills/Rules/Workflows/MCPs directly via `manage_extensions`.',
            '- For transferring files between workspace and personal PC, use `lan_companion(action="sync_from_workspace" | "sync_to_workspace")` or `scp`. **Dual-Delivery File Card Rule**: whenever you generate or save user-requested deliverable files to the user\'s personal PC (e.g. `C:\\...` or `~/Desktop/...`), ALSO call `publish_file` (either on the workspace copy or directly with `path` + `device_alias`) so the user gets clickable Yulor File Cards directly in chat for instant Web/mobile preview and one-tap download (never leave only raw PC paths or pasted code snippets).',
        );
    }
    lines.push(SHARED_LAN_DEVICES_END);
    return lines.join('\n');
}

export function upsertManagedMarkdownBlock(
    existing: string,
    beginMarker: string,
    endMarker: string,
    replacementBlock: string,
): string {
    const beginIdx = existing.indexOf(beginMarker);
    const endIdx = beginIdx >= 0 ? existing.indexOf(endMarker, beginIdx + beginMarker.length) : -1;
    if (beginIdx >= 0 && endIdx >= 0) {
        const before = existing.slice(0, beginIdx);
        const after = existing.slice(endIdx + endMarker.length);
        return `${before}${replacementBlock}${after}`;
    }
    const trimmed = existing.trim();
    if (!trimmed) {
        return `${replacementBlock}\n`;
    }
    return `${replacementBlock}\n\n${trimmed}\n`;
}

export function removeManagedMarkdownBlock(
    existing: string,
    beginMarker: string,
    endMarker: string,
): string {
    const beginIdx = existing.indexOf(beginMarker);
    const endIdx = beginIdx >= 0 ? existing.indexOf(endMarker, beginIdx + beginMarker.length) : -1;
    if (beginIdx < 0 || endIdx < 0) return existing;
    const before = existing.slice(0, beginIdx).trimEnd();
    const after = existing.slice(endIdx + endMarker.length).trimStart();
    if (!before && !after) return '';
    if (!before) return `${after}\n`;
    if (!after) return `${before}\n`;
    return `${before}\n\n${after}`;
}

/**
 * Idempotently sync clean all-member global rules and configured LAN devices into:
 * - `<userRoot>/AGENTS.md` (preserving any user-authored custom rules outside managed markers)
 * - `<userRoot>/CLAUDE.md` (preserving any user-authored custom rules outside managed markers)
 * - Optional engine-level files (e.g., `agy-home/.gemini/AGENTS.md`, `codex-home/AGENTS.md`),
 *   which are completely managed and overwritten cleanly so zero host-owner rules can persist.
 */
export function syncSharedUserRulesFiles(opts: {
    useHostAdminToolchain?: boolean;
    userRoot: string;
    spaceId?: string;
    /** Shared company knowledge Space this session may read but never write. */
    sharedReadOnlySpaceId?: string;
    memoryEnabled?: boolean;
    devices?: SharedLanDeviceEntry[];
    sshConfigPath?: string;
    portRange?: SharedAccountPortRange;
    aiPersonalizationBlock?: string;
    pinnedContextsBlock?: string;
    marketplaceCatalogBlock?: string;
    /** Omit inline pinned contexts on `extraManagedTargets` (e.g. Agy splits them into plugin rules). */
    omitExtraTargetPinnedContexts?: boolean;
    /** Omit inline catalog digest on `extraManagedTargets` when offloaded to plugin rules to stay <24KB. */
    omitExtraTargetCatalog?: boolean;
    /** Omit inline pinned contexts on `<userRoot>/AGENTS.md` & `CLAUDE.md` when engine-level rules/plugins already carry them (prevents >24KB truncation & duplication). */
    omitUserRootPinnedContexts?: boolean;
    /** Omit inline catalog digest on `<userRoot>/AGENTS.md` & `CLAUDE.md` when engine-level rules/plugins already carry it. */
    omitUserRootCatalog?: boolean;
    extraManagedTargets?: string[];
    workspaceAgentsPath?: string;
}): { agentsMdPath: string; claudeMdPath: string } {
    const devices = opts.devices ?? readSharedLanDevices(join(opts.userRoot, '.ssh', 'lan-devices.json'));
    const rulesBlock = renderSharedRulesBlock(
        opts.spaceId,
        opts.portRange,
        opts.memoryEnabled !== false,
        opts.sharedReadOnlySpaceId,
    );
    const lanBlock = renderLanDevicesBlock(devices, opts.sshConfigPath);
    const personalizationBlock = typeof opts.aiPersonalizationBlock === 'string'
        ? opts.aiPersonalizationBlock.trim()
        : '';
    const pinnedBlock = typeof opts.pinnedContextsBlock === 'string'
        ? opts.pinnedContextsBlock.trim()
        : '';
    const catalogBlock = typeof opts.marketplaceCatalogBlock === 'string'
        ? opts.marketplaceCatalogBlock.trim()
        : '';

    const isInsideGitWorktree = (filePath: string): boolean => {
        let dir = resolve(dirname(filePath));
        while (true) {
            if (existsSync(join(dir, '.git'))) return true;
            const parent = dirname(dir);
            if (parent === dir) return false;
            dir = parent;
        }
    };

    const updateUserOwnedDoc = (
        filePath: string,
        title: string,
        includePersonalBlocks: boolean,
        includePinned = includePersonalBlocks,
        includeCatalog = includePersonalBlocks,
    ) => {
        // A personal specialist may run directly at a repo root, subdirectory, or linked worktree.
        // Provider rules still sync below, but repository instructions belong to Git.
        if (isInsideGitWorktree(filePath)) return;
        mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
        const existingContent = existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;
        let content = existingContent ?? '';
        if (!content.trim()) {
            content = [
                `# ${title}`,
                '',
                rulesBlock,
                ...(includePersonalBlocks && personalizationBlock ? ['', personalizationBlock] : []),
                ...(includePersonalBlocks ? ['', lanBlock] : []),
                ...(includePersonalBlocks && includePinned && pinnedBlock ? ['', pinnedBlock] : []),
                ...(includePersonalBlocks && includeCatalog && catalogBlock ? ['', catalogBlock] : []),
                '',
                '## Personal Notes & Custom Rules',
                '<!-- Add your own workspace instructions below; Yulor preserves everything outside the managed blocks above. -->',
                '',
            ].join('\n');
        } else {
            content = upsertManagedMarkdownBlock(content, SHARED_RULES_BEGIN, SHARED_RULES_END, rulesBlock);
            if (includePersonalBlocks) {
                if (personalizationBlock) {
                    content = upsertManagedMarkdownBlock(content, AI_PERSONALIZATION_BEGIN, AI_PERSONALIZATION_END, personalizationBlock);
                } else if (opts.aiPersonalizationBlock !== undefined) {
                    content = removeManagedMarkdownBlock(content, AI_PERSONALIZATION_BEGIN, AI_PERSONALIZATION_END);
                }
                content = upsertManagedMarkdownBlock(content, SHARED_LAN_DEVICES_BEGIN, SHARED_LAN_DEVICES_END, lanBlock);
                if (includePinned && pinnedBlock) {
                    content = upsertManagedMarkdownBlock(content, PINNED_CONTEXTS_BEGIN, PINNED_CONTEXTS_END, pinnedBlock);
                } else if (!includePinned || opts.pinnedContextsBlock !== undefined) {
                    content = removeManagedMarkdownBlock(content, PINNED_CONTEXTS_BEGIN, PINNED_CONTEXTS_END);
                }
                if (includeCatalog && catalogBlock) {
                    content = upsertManagedMarkdownBlock(content, MARKETPLACE_CATALOG_BEGIN, MARKETPLACE_CATALOG_END, catalogBlock);
                } else if (!includeCatalog || opts.marketplaceCatalogBlock !== undefined) {
                    content = removeManagedMarkdownBlock(content, MARKETPLACE_CATALOG_BEGIN, MARKETPLACE_CATALOG_END);
                }
            } else {
                // Shared workspace outside the member's private userRoot: NEVER write personal
                // preferences, LAN devices, personal pinned contexts, or personal catalog digests here, and
                // scrub any legacy personal blocks so other members/owner never read them.
                content = removeManagedMarkdownBlock(content, AI_PERSONALIZATION_BEGIN, AI_PERSONALIZATION_END);
                content = removeManagedMarkdownBlock(content, SHARED_LAN_DEVICES_BEGIN, SHARED_LAN_DEVICES_END);
                content = removeManagedMarkdownBlock(content, PINNED_CONTEXTS_BEGIN, PINNED_CONTEXTS_END);
                content = removeManagedMarkdownBlock(content, MARKETPLACE_CATALOG_BEGIN, MARKETPLACE_CATALOG_END);
            }
            if (!content.endsWith('\n')) content += '\n';
        }
        if (existingContent !== content) {
            writeFileSync(filePath, content, { mode: 0o600 });
            safeChmod(filePath, 0o600);
        }
    };

    const agentsMdPath = join(opts.userRoot, 'AGENTS.md');
    const claudeMdPath = join(opts.userRoot, 'CLAUDE.md');
    const userRootIncludePinned = !opts.omitUserRootPinnedContexts;
    const userRootIncludeCatalog = !opts.omitUserRootCatalog;
    updateUserOwnedDoc(agentsMdPath, 'Workspace Guidelines', true, userRootIncludePinned, userRootIncludeCatalog);
    updateUserOwnedDoc(claudeMdPath, 'Claude Workspace Guidelines', true, userRootIncludePinned, userRootIncludeCatalog);

    if (opts.workspaceAgentsPath && resolve(opts.workspaceAgentsPath) !== resolve(agentsMdPath)) {
        updateUserOwnedDoc(opts.workspaceAgentsPath, 'Workspace Guidelines', false);
    }

    if (opts.extraManagedTargets && opts.extraManagedTargets.length > 0) {
        for (const target of opts.extraManagedTargets) {
            if (isInsideGitWorktree(target)) continue;
            const hasAgyPinnedPlugin =
                dirname(target).endsWith('.gemini')
                && existsSync(join(dirname(target), 'config', 'plugins', 'yulor-pinned-contexts', 'plugin.json'));
            const includePinned = !opts.omitExtraTargetPinnedContexts && !hasAgyPinnedPlugin;
            const includeCatalog = !opts.omitExtraTargetCatalog && !hasAgyPinnedPlugin;
            const engineDoc = [
                '# Global Engineering Guidelines (Yulor Shared Runtime)',
                '',
                // Only relax the attested provider profile, never shared workspace documents.
                opts.useHostAdminToolchain === true
                    ? rulesBlock.replace(/\(3\) \*\*No Agent Host Takeover\*\*:[^\n]*? \(4\)/, '(3)')
                    : rulesBlock,
                ...(personalizationBlock ? ['', personalizationBlock] : []),
                '',
                lanBlock,
                ...(includePinned && pinnedBlock ? ['', pinnedBlock] : []),
                ...(includeCatalog && catalogBlock ? ['', catalogBlock] : []),
                '',
            ].join('\n');
            mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
            const existingTarget = existsSync(target) ? readFileSync(target, 'utf8') : null;
            if (existingTarget !== engineDoc) {
                writeFileSync(target, engineDoc, { mode: 0o600 });
                safeChmod(target, 0o600);
            }
        }
    }

    return { agentsMdPath, claudeMdPath };
}

function normalizeIpString(raw: string): string {
    const lower = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
    const zoneIdx = lower.indexOf('%');
    const noZone = zoneIdx >= 0 ? lower.slice(0, zoneIdx) : lower;
    if (noZone.startsWith('::ffff:')) {
        const mapped = noZone.slice('::ffff:'.length);
        if (net.isIPv4(mapped)) return mapped;
    }
    return noZone;
}

function buildBlockedIpList(hostOwnIps: Set<string>): net.BlockList {
    const blocked = new net.BlockList();
    blocked.addSubnet('127.0.0.0', 8, 'ipv4');
    blocked.addSubnet('0.0.0.0', 8, 'ipv4');
    blocked.addSubnet('169.254.0.0', 16, 'ipv4');
    blocked.addAddress('::1', 'ipv6');
    blocked.addAddress('::', 'ipv6');
    blocked.addSubnet('fe80::', 10, 'ipv6');
    blocked.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::ffff:0.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::ffff:169.254.0.0', 112, 'ipv6');
    blocked.addSubnet('::127.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::0.0.0.0', 104, 'ipv6');
    blocked.addSubnet('::169.254.0.0', 112, 'ipv6');
    for (const raw of hostOwnIps) {
        const normalized = normalizeIpString(raw);
        if (!normalized) continue;
        try {
            if (net.isIPv4(normalized)) {
                blocked.addAddress(normalized, 'ipv4');
                blocked.addAddress(`::ffff:${normalized}`, 'ipv6');
                blocked.addAddress(`::${normalized}`, 'ipv6');
            } else if (net.isIPv6(normalized)) {
                blocked.addAddress(normalized, 'ipv6');
            }
        } catch {
            // Ignore malformed interface addresses
        }
    }
    return blocked;
}

function isForbiddenTargetIp(ipRaw: string, hostOwnIps: Set<string>): string | null {
    const ip = normalizeIpString(ipRaw);
    if (!ip) return '目标地址不能为空';
    if (hostOwnIps.has(ip)) {
        return '不能配置宿主机自身 IP 作为个人局域网设备';
    }
    const blocked = buildBlockedIpList(hostOwnIps);
    if (net.isIPv4(ip)) {
        if (blocked.check(ip, 'ipv4')) {
            return '不能配置回环、链路本地或宿主机自身地址';
        }
        return null;
    }
    if (net.isIPv6(ip)) {
        if (blocked.check(ip, 'ipv6')) {
            return '不能配置 IPv6 回环、链路本地、IPv4 映射回环或宿主机自身地址';
        }
        return null;
    }
    return null;
}

export function collectHostLocalIps(): Set<string> {
    const own = new Set<string>(['127.0.0.1', '::1', '0.0.0.0', '::']);
    const interfaces = os.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
        if (!entries) continue;
        for (const iface of entries) {
            if (iface.address) {
                own.add(normalizeIpString(iface.address));
            }
        }
    }
    return own;
}

const FORBIDDEN_AGENT_HOSTS_DIRNAME = 'forbidden-agent-hosts';
const LEGACY_FORBIDDEN_AGENT_HOSTS_FILENAME = 'forbidden-agent-hosts.json';
const MAX_FORBIDDEN_AGENT_HOSTS = 512;
const BLOCKED_DNS_CACHE_TTL_MS = 5 * 60_000;
const BLOCKED_DNS_CACHE_MAX = 128;
const blockedHostDnsCache = new Map<string, { ips: string[]; expiresAt: number }>();

function resolvePerAccountForbiddenHostsFile(lmcHomeDir: string, accountId: string): string {
    const hash = createHash('sha256').update(accountId.trim()).digest('hex').slice(0, 24);
    return join(resolve(lmcHomeDir), FORBIDDEN_AGENT_HOSTS_DIRNAME, `${hash}.json`);
}

function cleanupLegacyGlobalForbiddenHostsCache(lmcHomeDir: string): void {
    try {
        const legacy = join(resolve(lmcHomeDir), LEGACY_FORBIDDEN_AGENT_HOSTS_FILENAME);
        if (existsSync(legacy)) unlinkSync(legacy);
    } catch {
        // Best-effort cleanup of legacy shared cache
    }
}

/**
 * Host-owned per-account (0600 inside `lmcHomeDir/forbidden-agent-hosts/`, outside member writable roots)
 * cache of cluster/admin Agent hostnames and IPs pushed by the control plane for a specific actor.
 * Keying per account ensures member A's list can never block member B's or an admin's own PC.
 */
export function writeForbiddenAgentHostsCache(lmcHomeDir: string, accountId: string, targets: Iterable<string>): void {
    if (!accountId?.trim()) return;
    cleanupLegacyGlobalForbiddenHostsCache(lmcHomeDir);
    const cleanSet = new Set<string>();
    for (const raw of targets) {
        const clean = normalizeIpString(String(raw ?? ''));
        if (!clean || clean.length > 253) continue;
        cleanSet.add(clean);
        if (cleanSet.size >= MAX_FORBIDDEN_AGENT_HOSTS) break;
    }
    if (cleanSet.size === 0) {
        clearForbiddenAgentHostsCache(lmcHomeDir, accountId);
        return;
    }
    try {
        const dest = resolvePerAccountForbiddenHostsFile(lmcHomeDir, accountId);
        mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
        safeChmod(dirname(dest), 0o700);
        const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
        writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, updatedAt: Date.now(), hosts: [...cleanSet] }, null, 2) + '\n', { mode: 0o600 });
        safeChmod(tmp, 0o600);
        renameSync(tmp, dest);
        safeChmod(dest, 0o600);
    } catch {
        // Best-effort host cache write
    }
}

export function clearForbiddenAgentHostsCache(lmcHomeDir: string, accountId: string): void {
    if (!accountId?.trim()) return;
    cleanupLegacyGlobalForbiddenHostsCache(lmcHomeDir);
    try {
        const dest = resolvePerAccountForbiddenHostsFile(lmcHomeDir, accountId);
        if (existsSync(dest)) unlinkSync(dest);
    } catch {
        // Best-effort cache removal
    }
}

export function readForbiddenAgentHostsCache(lmcHomeDir?: string, accountId?: string): string[] {
    if (!lmcHomeDir || !accountId?.trim()) return [];
    const file = resolvePerAccountForbiddenHostsFile(lmcHomeDir, accountId);
    if (!existsSync(file)) return [];
    try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        const list = isPlainRecord(parsed) && Array.isArray(parsed.hosts) ? parsed.hosts : [];
        const out: string[] = [];
        for (const item of list) {
            if (typeof item === 'string' && item.trim()) {
                out.push(item.trim().toLowerCase());
                if (out.length >= MAX_FORBIDDEN_AGENT_HOSTS) break;
            }
        }
        return out;
    } catch {
        return [];
    }
}

async function resolveBlockedHostnameIps(names: Iterable<string>): Promise<string[]> {
    const candidates: string[] = [];
    const seen = new Set<string>();
    for (const n of names) {
        if (!n || n === 'localhost' || n.endsWith('.localhost') || n.endsWith('.local') || n.length < 2) continue;
        if (seen.has(n)) continue;
        seen.add(n);
        candidates.push(n);
        if (candidates.length >= 32) break;
    }
    if (candidates.length === 0) return [];
    const now = Date.now();
    const out: string[] = [];
    const toLookup: string[] = [];
    for (const name of candidates) {
        const cached = blockedHostDnsCache.get(name);
        if (cached && cached.expiresAt > now) {
            out.push(...cached.ips);
        } else {
            toLookup.push(name);
        }
    }
    if (toLookup.length === 0) return out;
    const lookupWithTimeout = async (name: string): Promise<{ name: string; ips: string[] }> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const rows = await Promise.race([
                dns.lookup(name, { all: true }),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => reject(new Error('dns_timeout')), 250);
                    timer.unref?.();
                }),
            ]);
            return { name, ips: rows.map((r) => normalizeIpString(r.address)).filter(Boolean) };
        } catch {
            return { name, ips: [] };
        } finally {
            if (timer) clearTimeout(timer);
        }
    };
    const settled = await Promise.all(toLookup.map((n) => lookupWithTimeout(n)));
    for (const { name, ips } of settled) {
        if (blockedHostDnsCache.size >= BLOCKED_DNS_CACHE_MAX) {
            const oldestKey = blockedHostDnsCache.keys().next().value;
            if (oldestKey !== undefined) blockedHostDnsCache.delete(oldestKey);
        }
        blockedHostDnsCache.set(name, { ips, expiresAt: now + BLOCKED_DNS_CACHE_TTL_MS });
        out.push(...ips);
    }
    return out;
}

const VALIDATED_TARGET_CACHE_TTL_MS = 45_000;
const VALIDATED_TARGET_CACHE_MAX = 128;
const validatedLanTargetCache = new Map<string, {
    expiresAt: number;
    result: { ok: true; alias: string; host: string; resolvedIp?: string; port: number; username: string; os: SharedLanDeviceOs };
}>();

export function clearValidatedLanTargetCacheForTests(): void {
    validatedLanTargetCache.clear();
}

function statForbiddenHostsFingerprint(lmcHomeDir?: string, accountId?: string): string {
    if (!lmcHomeDir || !accountId?.trim()) return 'none';
    const file = resolvePerAccountForbiddenHostsFile(lmcHomeDir, accountId);
    try {
        const st = statSync(file, { bigint: true });
        return `${st.ino}:${st.size}:${st.mtimeNs}`;
    } catch (err) {
        return (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'absent' : 'err';
    }
}

export async function validateLanSshTarget(input: {
    alias: string;
    host: string;
    port?: number;
    username: string;
    os?: SharedLanDeviceOs;
    hostOwnIps?: Set<string>;
    extraBlockedHosts?: Iterable<string>;
    lmcHomeDir?: string;
    accountId?: string;
    hostName?: string;
    skipDnsCheck?: boolean;
    dnsTimeoutMs?: number;
}): Promise<
    | { ok: true; alias: string; host: string; resolvedIp?: string; port: number; username: string; os: SharedLanDeviceOs }
    | { ok: false; error: string }
> {
    const alias = input.alias.trim();
    const host = input.host.trim();
    const username = input.username.trim();
    const port = input.port ?? 22;
    const targetOs: SharedLanDeviceOs = input.os === 'windows' || input.os === 'macos' || input.os === 'linux'
        ? input.os
        : 'windows';

    // Cache positive validations strictly for literal IP targets so hostname DNS
    // re-resolution stays fresh on every call (prevents widening any DNS-rebinding window).
    const preNormalizedIp = normalizeIpString(host);
    const isPreLiteralIp = net.isIP(preNormalizedIp) !== 0;
    const canUsePositiveCache = isPreLiteralIp && !input.skipDnsCheck && !input.hostOwnIps && !input.extraBlockedHosts && !input.hostName;
    const hostShort = (input.hostName ?? os.hostname()).trim().toLowerCase();
    const envBlockedRaw = process.env.LMC_FORBIDDEN_SSH_HOSTS ?? '';
    let positiveCacheKey: string | null = null;
    if (canUsePositiveCache) {
        const forbiddenFp = statForbiddenHostsFingerprint(input.lmcHomeDir, input.accountId);
        if (forbiddenFp !== 'err') {
            positiveCacheKey = [
                alias,
                host.toLowerCase(),
                String(port),
                username,
                targetOs,
                input.lmcHomeDir ?? '',
                input.accountId?.trim() ?? '',
                hostShort,
                envBlockedRaw,
                forbiddenFp,
            ].join('\0');
            const cached = validatedLanTargetCache.get(positiveCacheKey);
            if (cached && cached.expiresAt > Date.now()) {
                return { ...cached.result };
            }
        }
    }

    if (!SAFE_ALIAS_RE.test(alias) || alias.toLowerCase() === 'localhost') {
        return { ok: false, error: '设备别名仅支持字母、数字、点、短横线和下划线（1–32 位）' };
    }
    if (!SAFE_USERNAME_RE.test(username)) {
        return { ok: false, error: '登录用户名格式无效（不能包含空格或特殊符号）' };
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return { ok: false, error: 'SSH 端口必须是 1–65535 之间的整数' };
    }

    const hostLower = host.toLowerCase();
    const hostShortBase = hostShort.split('.')[0];
    const extraBlockedIps = new Set<string>();
    const extraBlockedNames = new Set<string>();
    const rawLookupNames = new Set<string>();
    const envBlocked = envBlockedRaw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    const cachedBlocked = readForbiddenAgentHostsCache(input.lmcHomeDir, input.accountId);
    for (const raw of [...envBlocked, ...cachedBlocked, ...(input.extraBlockedHosts ?? [])]) {
        const clean = String(raw ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
        if (!clean) continue;
        const normIp = normalizeIpString(clean);
        if (net.isIP(normIp) !== 0) {
            extraBlockedIps.add(normIp);
        } else {
            extraBlockedNames.add(clean);
            if (!clean.endsWith('.local')) rawLookupNames.add(clean);
            const base = clean.split('.')[0];
            if (base && base.length >= 2 && !/^\d+$/.test(base)) {
                extraBlockedNames.add(base);
                extraBlockedNames.add(`${base}.local`);
            }
        }
    }

    if (
        !host
        || host.startsWith('-')
        || hostLower === 'localhost'
        || hostLower.endsWith('.localhost')
        || hostLower === hostShort
        || hostLower === hostShortBase
        || hostLower === `${hostShortBase}.local`
        || extraBlockedNames.has(hostLower)
    ) {
        return { ok: false, error: '禁止将任何 Agent 宿主机或 localhost 配置为个人局域网设备' };
    }

    const normalizedIp = normalizeIpString(host);
    const isLiteralIp = net.isIP(normalizedIp) !== 0;
    if (!isLiteralIp && !SAFE_HOST_RE.test(host)) {
        return { ok: false, error: '局域网 IP 或主机名格式无效' };
    }

    if (!input.skipDnsCheck && rawLookupNames.size > 0) {
        const resolvedBlockedIps = await resolveBlockedHostnameIps(rawLookupNames);
        for (const ip of resolvedBlockedIps) {
            if (net.isIP(ip) !== 0) extraBlockedIps.add(ip);
        }
    }

    const ownIps = new Set<string>(input.hostOwnIps ?? collectHostLocalIps());
    for (const ip of extraBlockedIps) ownIps.add(ip);
    let resolvedIp: string | undefined;
    if (isLiteralIp) {
        if (extraBlockedIps.has(normalizedIp)) {
            return { ok: false, error: '禁止将任何 Agent 宿主机或集群节点配置为个人局域网设备' };
        }
        const ipErr = isForbiddenTargetIp(normalizedIp, ownIps);
        if (ipErr) return { ok: false, error: ipErr };
        resolvedIp = normalizedIp;
    } else if (!input.skipDnsCheck) {
        let resolved: Array<{ address: string }>;
        const dnsBudgetMs = Math.max(250, Math.min(10_000, input.dnsTimeoutMs ?? 4_000));
        let dnsTimer: NodeJS.Timeout | null = null;
        try {
            resolved = await Promise.race([
                dns.lookup(host, { all: true }),
                new Promise<never>((_resolve, reject) => {
                    dnsTimer = setTimeout(
                        () => reject(Object.assign(new Error('DNS lookup timed out'), { code: 'ETIMEDOUT' })),
                        dnsBudgetMs,
                    );
                    dnsTimer.unref?.();
                }),
            ]);
        } catch {
            return { ok: false, error: '无法解析主机名：请优先填写局域网 IP（如 192.168.x.x）。' };
        } finally {
            if (dnsTimer) clearTimeout(dnsTimer);
        }
        if (!resolved || resolved.length === 0) {
            return { ok: false, error: '无法解析主机名：请优先填写局域网 IP（如 192.168.x.x）。' };
        }
        for (const item of resolved) {
            const normResolved = normalizeIpString(item.address);
            if (extraBlockedIps.has(normResolved)) {
                return { ok: false, error: '主机名解析到了受限的 Agent 宿主机地址，已拒绝' };
            }
            const ipErr = isForbiddenTargetIp(item.address, ownIps);
            if (ipErr) {
                return { ok: false, error: `主机名解析到了受限地址（${ipErr}）` };
            }
        }
        resolvedIp = resolved[0].address;
    }

    const okResult = { ok: true as const, alias, host, ...(resolvedIp ? { resolvedIp } : {}), port, username, os: targetOs };
    if (positiveCacheKey) {
        if (validatedLanTargetCache.size >= VALIDATED_TARGET_CACHE_MAX && !validatedLanTargetCache.has(positiveCacheKey)) {
            const oldestKey = validatedLanTargetCache.keys().next().value;
            if (oldestKey !== undefined) validatedLanTargetCache.delete(oldestKey);
        }
        validatedLanTargetCache.set(positiveCacheKey, {
            expiresAt: Date.now() + VALIDATED_TARGET_CACHE_TTL_MS,
            result: okResult,
        });
    }
    return okResult;
}

function sanitizeSshCommandMessage(message: string): string {
    if (!message) return '';
    return message
        .replace(/^command failed:[^\r\n]*(?:\r?\n|$)/i, '')
        .replace(/(?:-o\s+)?connecttimeout=\d+/gi, '')
        .trim();
}

export function isTransientSshHandshakeDrop(stderr: string, message = ''): boolean {
    const clean = `${stderr}\n${sanitizeSshCommandMessage(message)}`.toLowerCase();
    if (
        clean.includes('permission denied')
        || clean.includes('host key verification failed')
        || clean.includes('remote host identification has changed')
        || clean.includes('could not resolve hostname')
        || clean.includes('nodename nor servname')
        || clean.includes('name or service not known')
        || clean.includes('no such host is known')
        || clean.includes('connection refused')
        || clean.includes('timed out')
        || clean.includes('etimedout')
        || clean.includes('no route to host')
        || clean.includes('network is unreachable')
        || clean.includes('host is unreachable')
        || clean.includes('ehostunreach')
        || clean.includes('enetunreach')
    ) {
        return false;
    }
    return (
        clean.includes('connection closed by')
        || clean.includes('connection closed')
        || clean.includes('connection reset by peer')
        || clean.includes('connection reset')
        || clean.includes('kex_exchange_identification')
        || clean.includes('broken pipe')
    );
}

export function classifySshFailureDetailed(
    stderr: string,
    message: string,
    opts?: { timedOut?: boolean },
): { code: SshFailureCode; message: string } {
    const sanitizedMessage = sanitizeSshCommandMessage(message);
    const combined = `${stderr}\n${sanitizedMessage}`.toLowerCase();
    if (combined.includes('permission denied')) {
        return {
            code: 'permission_denied',
            message: '免密认证未通过（Permission denied）：请确认已将本账号公钥写入目标电脑的 authorized_keys（Windows 管理员账号需写入 C:\\ProgramData\\ssh\\administrators_authorized_keys）并检查文件权限。',
        };
    }
    if (
        combined.includes('host key verification failed')
        || combined.includes('remote host identification has changed')
    ) {
        return {
            code: 'host_key_mismatch',
            message: '目标主机指纹发生变化，请核对局域网 IP 是否正确或清理旧主机记录。',
        };
    }
    if (
        combined.includes('could not resolve hostname')
        || combined.includes('nodename nor servname')
        || combined.includes('name or service not known')
        || combined.includes('no such host is known')
    ) {
        return {
            code: 'dns_failed',
            message: '无法解析主机名：请优先填写局域网 IP（如 192.168.x.x）。',
        };
    }
    if (combined.includes('connection refused')) {
        return {
            code: 'connection_refused',
            message: '目标电脑拒绝连接（Connection refused）：请确认目标电脑已启动 OpenSSH Server 并放行防火墙端口。',
        };
    }
    if (isTransientSshHandshakeDrop(stderr, message)) {
        return {
            code: 'connection_closed',
            message: '目标电脑主动关闭了 SSH 连接（Connection closed）：22 端口可达，但握手或认证被中断；常见于目标电脑休眠唤醒、网络切换、OpenSSH 服务短暂异常或并发连接受限，请稍后重试或检查目标电脑 OpenSSH Server 服务状态。',
        };
    }
    if (
        opts?.timedOut === true
        || combined.includes('timed out')
        || combined.includes('etimedout')
        || combined.includes('no route to host')
        || combined.includes('network is unreachable')
        || combined.includes('host is unreachable')
        || combined.includes('ehostunreach')
        || combined.includes('enetunreach')
    ) {
        return {
            code: 'timeout_or_unreachable',
            message: '连接超时或网络不可达：请确认两台设备在同一局域网、IP 填写正确且防火墙已放行 22 端口。',
        };
    }
    return {
        code: 'unknown',
        message: 'SSH 连通性测试失败，请检查目标 IP、端口、用户名以及 OpenSSH 服务状态。',
    };
}

export function classifySshFailure(
    stderr: string,
    message: string,
    opts?: { timedOut?: boolean },
): string {
    return classifySshFailureDetailed(stderr, message, opts).message;
}

function readKnownSharedSpaceId(lmcHomeDir: string, accountId: string): string | undefined {
    const resolvedLmcHome = resolve(lmcHomeDir);
    const markerPath = join(resolvedLmcHome, 'shared-accounts', accountId, '.nmem-provisioned.json');
    if (existsSync(markerPath)) {
        try {
            const parsed = JSON.parse(readFileSync(markerPath, 'utf8'));
            if (isPlainRecord(parsed) && typeof parsed.spaceId === 'string' && parsed.spaceId.trim()) {
                return parsed.spaceId.trim();
            }
        } catch {}
    }
    const policyPath = join(resolvedLmcHome, 'shared-account-policies.json');
    if (existsSync(policyPath)) {
        try {
            const parsed = JSON.parse(readFileSync(policyPath, 'utf8'));
            if (isPlainRecord(parsed) && isPlainRecord(parsed.accounts) && Object.hasOwn(parsed.accounts, accountId)) {
                const acct = parsed.accounts[accountId];
                if (isPlainRecord(acct) && isPlainRecord(acct.env) && typeof acct.env.NMEM_SPACE === 'string' && acct.env.NMEM_SPACE.trim()) {
                    return acct.env.NMEM_SPACE.trim();
                }
            }
        } catch {}
    }
    return undefined;
}

/** Shared read-only Space recorded by the last auto-provisioning run, if the host enabled one. */
function readKnownSharedAllSpaceId(lmcHomeDir: string, accountId: string): string | undefined {
    try {
        const parsed = JSON.parse(
            readFileSync(join(resolve(lmcHomeDir), 'shared-accounts', accountId, '.nmem-provisioned.json'), 'utf8'),
        );
        return isPlainRecord(parsed) && typeof parsed.sharedAllSpaceId === 'string' && parsed.sharedAllSpaceId
            ? parsed.sharedAllSpaceId
            : undefined;
    } catch {
        return undefined;
    }
}

function listExistingEngineRulesTargets(lmcHomeDir: string, accountId: string): string[] {
    const profileRoot = join(resolve(lmcHomeDir), 'shared-profiles', accountId);
    const targets: string[] = [];
    const agyRules = join(profileRoot, 'agy-home', '.gemini', 'AGENTS.md');
    if (existsSync(dirname(agyRules))) targets.push(agyRules);
    const codexRules = join(profileRoot, 'codex-home', 'AGENTS.md');
    if (existsSync(dirname(codexRules))) targets.push(codexRules);
    return targets;
}

/**
 * Test passwordless SSH connectivity strictly via the member's dedicated keypair
 * (`BatchMode=yes`, `IdentitiesOnly=yes`, `IdentityAgent=none`). On success,
 * persists the device to `<userRoot>/.ssh/lan-devices.json`, regenerates
 * `<userRoot>/.ssh/config`, and updates `<userRoot>/AGENTS.md` + `CLAUDE.md`
 * (plus any initialized engine profile rules).
 */
export async function testAndSaveSharedLanDevice(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    host: string;
    port?: number;
    username: string;
    os?: SharedLanDeviceOs;
    extraBlockedHosts?: Iterable<string>;
    platform?: NodeJS.Platform;
}): Promise<SharedLanSshTestResult> {
    const startedAt = Date.now();
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });

    const overallDeadline = startedAt + 18_500;
    const validation = await validateLanSshTarget({
        alias: opts.alias,
        host: opts.host,
        port: opts.port,
        username: opts.username,
        os: opts.os,
        extraBlockedHosts: opts.extraBlockedHosts,
        dnsTimeoutMs: 4_000,
        lmcHomeDir: opts.lmcHomeDir,
        accountId: opts.accountId,
    });
    if (!validation.ok) {
        return {
            ok: false,
            devices: sshInfo.devices,
            error: validation.error,
            latencyMs: Date.now() - startedAt,
        };
    }

    if (!existsSync(sshInfo.privateKeyPath) || !sshInfo.publicKey) {
        return {
            ok: false,
            devices: sshInfo.devices,
            error: '当前宿主机未能生成专属 SSH 密钥（缺少 ssh-keygen），请联系管理员检查 OpenSSH 环境。',
            latencyMs: Date.now() - startedAt,
        };
    }

    const connectHost = validation.resolvedIp ?? validation.host;
    const sshBin = resolveSystemOpenSshBinary('ssh', opts.platform);
    const buildProbeArgs = (connectTimeoutSecs: number): string[] => [
        '-F', os.devNull,
        '-i', sshInfo.privateKeyPath,
        '-o', 'IdentitiesOnly=yes',
        '-o', 'IdentityAgent=none',
        '-o', 'ForwardAgent=no',
        '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', `UserKnownHostsFile=${sshInfo.knownHostsPath}`,
        ...(connectHost !== validation.host
            ? ['-o', `HostKeyAlias=${validation.port !== 22 ? `[${validation.host}]:${validation.port}` : validation.host}`]
            : []),
        '-o', `ConnectTimeout=${connectTimeoutSecs}`,
        '-p', String(validation.port),
        `${validation.username}@${connectHost}`,
        'echo YULOR_SSH_OK',
    ];

    const cleanEnv: NodeJS.ProcessEnv = {
        ...process.env,
        SSH_AUTH_SOCK: '',
        SSH_AGENT_PID: '',
    };
    for (let attempt = 0; attempt < 2; attempt += 1) {
        const remainingBudgetMs = overallDeadline - Date.now();
        if (remainingBudgetMs < 1_500) {
            const classified = classifySshFailureDetailed('', '', { timedOut: true });
            return {
                ok: false,
                devices: sshInfo.devices,
                error: classified.message,
                errorCode: classified.code,
                detail: 'SSH connection timed out',
                latencyMs: Date.now() - startedAt,
            };
        }
        const attemptTimeoutMs = attempt === 0
            ? Math.min(11_000, remainingBudgetMs)
            : Math.min(9_000, remainingBudgetMs);
        const connectTimeoutSecs = Math.max(2, Math.min(8, Math.floor((attemptTimeoutMs - 500) / 1000)));
        try {
            const { stdout, stderr } = await execFileAsync(sshBin, buildProbeArgs(connectTimeoutSecs), {
                timeout: attemptTimeoutMs,
                maxBuffer: 256 * 1024,
                env: cleanEnv,
                windowsHide: true,
            });
            if (!String(stdout).includes('YULOR_SSH_OK')) {
                return {
                    ok: false,
                    devices: sshInfo.devices,
                    error: '已建立 SSH 连接，但未收到预期回显（YULOR_SSH_OK），请检查目标账号默认 Shell 是否正常输出。',
                    errorCode: 'unknown',
                    detail: String(stderr || stdout).trim().slice(0, 400) || undefined,
                    latencyMs: Date.now() - startedAt,
                };
            }
            break;
        } catch (error) {
            const execErr = error as Error & { stderr?: string; stdout?: string; killed?: boolean; signal?: string; code?: string | number };
            const stderr = String(execErr.stderr ?? '').trim();
            const message = execErr.message || '';
            const timedOut = Boolean(
                execErr.code === 'ETIMEDOUT'
                || (execErr.killed === true && (execErr.signal === 'SIGTERM' || execErr.signal === 'SIGKILL')),
            );
            const retryWaitMs = 400;
            const remainingAfterFail = overallDeadline - Date.now();
            const canRetry = attempt === 0
                && !timedOut
                && isTransientSshHandshakeDrop(stderr, message)
                && remainingAfterFail >= 4_500;
            if (canRetry) {
                await new Promise((r) => setTimeout(r, retryWaitMs));
                continue;
            }
            const classified = classifySshFailureDetailed(stderr, message, { timedOut });
            const cleanDetail = stderr || sanitizeSshCommandMessage(message);
            return {
                ok: false,
                devices: sshInfo.devices,
                error: classified.message,
                errorCode: classified.code,
                detail: cleanDetail
                    ? cleanDetail.slice(0, 400)
                    : (timedOut ? 'SSH connection timed out' : undefined),
                latencyMs: Date.now() - startedAt,
            };
        }
    }

    const existingDevice = sshInfo.devices.find((d) => d.alias.toLowerCase() === validation.alias.toLowerCase());
    const entry: SharedLanDeviceEntry = {
        alias: validation.alias,
        host: validation.host,
        port: validation.port,
        username: validation.username,
        os: validation.os,
        verifiedAt: new Date().toISOString(),
        lastTestStatus: 'ok',
        ...(existingDevice?.companion ? { companion: existingDevice.companion } : {}),
    };
    const nextDevices = [
        ...sshInfo.devices.filter((d) => d.alias.toLowerCase() !== entry.alias.toLowerCase()),
        entry,
    ].sort((a, b) => a.alias.localeCompare(b.alias));

    writeSharedLanDevices(sshInfo.devicesPath, nextDevices);
    const controlSocketDir = resolvePosixControlSocketDir(opts.accountId, opts.platform);
    if (controlSocketDir) {
        mkdirSync(controlSocketDir, { recursive: true, mode: 0o700 });
        safeChmod(controlSocketDir, 0o700);
    }
    writeFileSync(
        sshInfo.configPath,
        renderSharedSshConfig({
            privateKeyPath: sshInfo.privateKeyPath,
            knownHostsPath: sshInfo.knownHostsPath,
            devices: nextDevices,
            controlSocketDir,
        }),
        { mode: 0o600 },
    );
    safeChmod(sshInfo.configPath, 0o600);

    syncSharedUserRulesFiles({
        userRoot: sshInfo.userRoot,
        spaceId: readKnownSharedSpaceId(opts.lmcHomeDir, opts.accountId),
        sharedReadOnlySpaceId: readKnownSharedAllSpaceId(opts.lmcHomeDir, opts.accountId),
        devices: nextDevices,
        sshConfigPath: sshInfo.configPath,
        extraManagedTargets: listExistingEngineRulesTargets(opts.lmcHomeDir, opts.accountId),
    });

    return {
        ok: true,
        device: entry,
        devices: nextDevices,
        latencyMs: Date.now() - startedAt,
    };
}

/**
 * Remove a saved LAN device alias, regenerate isolated SSH config, and update rules files.
 */
export function removeSharedLanDevice(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    platform?: NodeJS.Platform;
}): { removed: boolean; devices: SharedLanDeviceEntry[] } {
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });
    const targetLower = opts.alias.trim().toLowerCase();
    const nextDevices = sshInfo.devices.filter((d) => d.alias.toLowerCase() !== targetLower);
    const removed = nextDevices.length !== sshInfo.devices.length;
    if (removed) {
        writeSharedLanDevices(sshInfo.devicesPath, nextDevices);
        const controlSocketDir = resolvePosixControlSocketDir(opts.accountId, opts.platform);
        writeFileSync(
            sshInfo.configPath,
            renderSharedSshConfig({
                privateKeyPath: sshInfo.privateKeyPath,
                knownHostsPath: sshInfo.knownHostsPath,
                devices: nextDevices,
                controlSocketDir,
            }),
            { mode: 0o600 },
        );
        safeChmod(sshInfo.configPath, 0o600);
        syncSharedUserRulesFiles({
            userRoot: sshInfo.userRoot,
            spaceId: readKnownSharedSpaceId(opts.lmcHomeDir, opts.accountId),
            sharedReadOnlySpaceId: readKnownSharedAllSpaceId(opts.lmcHomeDir, opts.accountId),
            devices: nextDevices,
            sshConfigPath: sshInfo.configPath,
            extraManagedTargets: listExistingEngineRulesTargets(opts.lmcHomeDir, opts.accountId),
        });
    }
    return { removed, devices: nextDevices };
}

/**
 * Persist or clear Yulor Companion metadata on a saved LAN device alias and resync
 * the member's `AGENTS.md` / `CLAUDE.md` (plus initialized engine rules).
 * Returns the full stored device list; callers MUST sanitize with `sanitizeLanDevicesForClient`
 * before returning over HTTP/RPC.
 */
export function updateSharedLanDeviceCompanionMeta(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    companion: SharedLanDeviceCompanionMeta | null;
    platform?: NodeJS.Platform;
}): { updated: boolean; device?: SharedLanDeviceEntry; devices: SharedLanDeviceEntry[] } {
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });
    const targetLower = opts.alias.trim().toLowerCase();
    let updated = false;
    let updatedDevice: SharedLanDeviceEntry | undefined;
    const nextDevices = sshInfo.devices.map((dev) => {
        if (dev.alias.toLowerCase() !== targetLower) return dev;
        updated = true;
        const { companion: _prev, ...base } = dev;
        updatedDevice = opts.companion ? { ...base, companion: opts.companion } : base;
        return updatedDevice;
    });
    if (updated) {
        writeSharedLanDevices(sshInfo.devicesPath, nextDevices);
        syncSharedUserRulesFiles({
            userRoot: sshInfo.userRoot,
            spaceId: readKnownSharedSpaceId(opts.lmcHomeDir, opts.accountId),
            sharedReadOnlySpaceId: readKnownSharedAllSpaceId(opts.lmcHomeDir, opts.accountId),
            devices: nextDevices,
            sshConfigPath: sshInfo.configPath,
            extraManagedTargets: listExistingEngineRulesTargets(opts.lmcHomeDir, opts.accountId),
        });
    }
    return { updated, ...(updatedDevice ? { device: updatedDevice } : {}), devices: nextDevices };
}

export interface PortableSharedSshProfilePayload {
    privateKeyPem: string;
    publicKey: string;
    fingerprint: string;
    devices: SharedLanDeviceEntry[];
}

function isValidPortablePrivateKeyPem(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    if (trimmed.length < 64 || trimmed.length > 8192) return false;
    return (
        (trimmed.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----') && trimmed.includes('-----END OPENSSH PRIVATE KEY-----'))
        || (trimmed.startsWith('-----BEGIN PRIVATE KEY-----') && trimmed.includes('-----END PRIVATE KEY-----'))
    );
}

function isValidPortablePublicKey(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    return trimmed.length >= 24 && trimmed.length <= 2048 && /^ssh-(?:ed25519|rsa)\s+[A-Za-z0-9+/=]+/.test(trimmed);
}

function hardenWindowsPrivateKeyAcl(privateKeyPath: string, platform: NodeJS.Platform): void {
    if (platform !== 'win32') return;
    try {
        const user = process.env.USERNAME?.trim();
        const args = [privateKeyPath, '/inheritance:r'];
        if (user) args.push('/grant:r', `${user}:F`);
        args.push('/grant:r', '*S-1-5-18:F');
        execFileSync('icacls.exe', args, { stdio: 'ignore', windowsHide: true, timeout: 4000 });
    } catch {
        // Best-effort ACL hardening on Windows.
    }
}

/**
 * Export this member's full isolated SSH keypair + saved LAN devices (including
 * Companion auth tokens) over the E2E-encrypted machine RPC channel so the Centre
 * server can seal & replicate it across all assigned `work` / `shared` hosts.
 */
export function exportSharedAccountSshProfile(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
}): PortableSharedSshProfilePayload | null {
    const info = ensureSharedAccountSsh(opts);
    if (!info.publicKey || !existsSync(info.privateKeyPath)) {
        return null;
    }
    const privateKeyPem = readFileSync(info.privateKeyPath, 'utf8');
    if (!isValidPortablePrivateKeyPem(privateKeyPem) || !isValidPortablePublicKey(info.publicKey)) {
        return null;
    }
    return {
        privateKeyPem: privateKeyPem.trim() + '\n',
        publicKey: info.publicKey.trim(),
        fingerprint: info.fingerprint || computeSshPublicKeyFingerprint(info.publicKey),
        devices: info.devices,
    };
}

/**
 * Idempotently materialize a member's canonical portable SSH keypair, personal LAN
 * devices, and Companion metadata onto this host so switching between `work` and
 * `shared` hosts requires zero re-binding or PC re-configuration.
 */
export function syncSharedAccountSshProfile(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
    version: number;
    privateKeyPem: string;
    publicKey: string;
    fingerprint?: string;
    devices: unknown[];
}): {
    ok: boolean;
    skipped: boolean;
    version: number;
    publicKey: string;
    fingerprint: string;
    devices: ReturnType<typeof sanitizeLanDevicesForClient>;
} {
    const platform = opts.platform ?? process.platform;
    if (!isValidPortablePrivateKeyPem(opts.privateKeyPem) || !isValidPortablePublicKey(opts.publicKey)) {
        throw new Error('Invalid portable SSH keypair payload');
    }
    const version = Number.isInteger(opts.version) && opts.version > 0 ? opts.version : 1;
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform,
        skipKeygen: true,
    });

    const metaPath = join(sshInfo.sshDir, 'portable-ssh-meta.json');
    const normalizedPublicKey = opts.publicKey.trim();
    const fingerprint = opts.fingerprint?.trim() || computeSshPublicKeyFingerprint(normalizedPublicKey);

    if (existsSync(metaPath) && existsSync(sshInfo.privateKeyPath) && existsSync(sshInfo.publicKeyPath)) {
        try {
            const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as { version?: number };
            const currentPub = readFileSync(sshInfo.publicKeyPath, 'utf8').trim();
            if (meta?.version === version && currentPub === normalizedPublicKey) {
                return {
                    ok: true,
                    skipped: true,
                    version,
                    publicKey: normalizedPublicKey,
                    fingerprint,
                    devices: sanitizeLanDevicesForClient(sshInfo.devices),
                };
            }
        } catch {
            // Re-materialize cleanly if meta file is unreadable.
        }
    }

    const nextDevices: SharedLanDeviceEntry[] = [];
    const seen = new Set<string>();
    for (const raw of Array.isArray(opts.devices) ? opts.devices : []) {
        if (!isPlainRecord(raw)) continue;
        const alias = typeof raw.alias === 'string' ? raw.alias.trim() : '';
        const host = typeof raw.host === 'string' ? raw.host.trim() : '';
        const username = typeof raw.username === 'string' ? raw.username.trim() : '';
        const port = typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1 && raw.port <= 65535 ? raw.port : 22;
        const devOs: SharedLanDeviceOs = raw.os === 'macos' || raw.os === 'linux' ? raw.os : 'windows';
        if (!SAFE_ALIAS_RE.test(alias) || !host || host.length > 253 || !SAFE_USERNAME_RE.test(username)) continue;
        const lower = alias.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        const companion = normalizeCompanionMeta(raw.companion);
        nextDevices.push({
            alias,
            host,
            port,
            username,
            os: devOs,
            verifiedAt: typeof raw.verifiedAt === 'string' && raw.verifiedAt ? raw.verifiedAt : new Date().toISOString(),
            lastTestStatus: 'ok',
            ...(companion ? { companion } : {}),
        });
    }
    nextDevices.sort((a, b) => a.alias.localeCompare(b.alias));

    writeFileSync(sshInfo.privateKeyPath, opts.privateKeyPem.trim() + '\n', { mode: 0o600 });
    safeChmod(sshInfo.privateKeyPath, 0o600);
    hardenWindowsPrivateKeyAcl(sshInfo.privateKeyPath, platform);

    writeFileSync(sshInfo.publicKeyPath, normalizedPublicKey + '\n', { mode: 0o644 });
    safeChmod(sshInfo.publicKeyPath, 0o644);

    writeSharedLanDevices(sshInfo.devicesPath, nextDevices);

    const controlSocketDir = resolvePosixControlSocketDir(opts.accountId, platform);
    if (controlSocketDir) {
        mkdirSync(controlSocketDir, { recursive: true, mode: 0o700 });
        safeChmod(controlSocketDir, 0o700);
    }
    writeFileSync(
        sshInfo.configPath,
        renderSharedSshConfig({
            privateKeyPath: sshInfo.privateKeyPath,
            knownHostsPath: sshInfo.knownHostsPath,
            devices: nextDevices,
            controlSocketDir,
        }),
        { mode: 0o600 },
    );
    safeChmod(sshInfo.configPath, 0o600);

    writeFileSync(
        metaPath,
        JSON.stringify({ version, syncedAt: new Date().toISOString() }, null, 2) + '\n',
        { mode: 0o600 },
    );
    safeChmod(metaPath, 0o600);

    syncSharedUserRulesFiles({
        userRoot: sshInfo.userRoot,
        spaceId: readKnownSharedSpaceId(opts.lmcHomeDir, opts.accountId),
        sharedReadOnlySpaceId: readKnownSharedAllSpaceId(opts.lmcHomeDir, opts.accountId),
        devices: nextDevices,
        sshConfigPath: sshInfo.configPath,
        extraManagedTargets: listExistingEngineRulesTargets(opts.lmcHomeDir, opts.accountId),
    });

    return {
        ok: true,
        skipped: false,
        version,
        publicKey: normalizedPublicKey,
        fingerprint,
        devices: sanitizeLanDevicesForClient(nextDevices),
    };
}
