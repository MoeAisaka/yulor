import { execFileSync, type SpawnOptions as NodeSpawnOptions } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { MissionIsolationTier } from 'lmc-wire';
import { configuration } from '@/configuration';
import {
    buildSharedChildSshPathEnv,
    resolveExecutableFromCleanPath,
    resolvePosixControlSocketDir,
} from './sharedUserEnv';
import { projectPath } from '@/projectPath';
import { readRuntimeSelection } from '@/runtime/managedRuntime';
import { logger } from '@/ui/logger';

export type SharedLinuxSandboxMode = 'auto' | 'bwrap' | 'off';
export type SharedLinuxSandboxEngine = 'claude' | 'codex' | 'agy' | 'terminal' | 'preview' | 'mission';

export interface SharedLinuxSandboxOptions {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    /** Identifies the launching engine so engine-scoped exceptions (Codex auth.json, Agy D-Bus) stay narrow. */
    engine?: SharedLinuxSandboxEngine;
    /** When true, adds `--unshare-net` (used for mission hooks, acceptance tests, and unattended setup). */
    unshareNet?: boolean;
    /** When true, additionally strips host/control-plane credential env vars (`SSH_*`, `GH_TOKEN`, `LMC_*`, `NMEM_*`, etc.) and restricts RW mounts strictly to `confinedWorktreeRoot`. */
    scrubMissionCreds?: boolean;
    /** Optional worktree root strictly confined inside the member's provisioned workspace when `scrubMissionCreds` is true. */
    confinedWorktreeRoot?: string;
    /** When true (default in mission mode), keeps `.git` metadata strictly read-only. */
    protectDotGit?: boolean;
    hostHomeDir?: string;
    lmcHomeDir?: string;
    projectDir?: string;
    nodeExecPath?: string;
    /** Optional managed runtime release directories override for deterministic unit testing. */
    runtimeReleaseDirs?: string[];
    /** Optional extra allowed host read-only plugin roots (in addition to standard plugin directories). */
    allowedPluginRoots?: string[];
    /**
     * Optional narrow read-only plan/artifact subdirectories belonging strictly to this member's
     * isolated profile (e.g., `agy-home/.gemini/antigravity-cli/brain`, `claude-home/plans`).
     * Validated against a fixed allowlist of relative subpaths and mounted `--ro-bind` only.
     */
    extraReadOnlyMemberPlanRoots?: readonly string[];
    /** Set true for interactive PTY terminals so the child keeps the PTY controlling session. */
    attachTty?: boolean;
    /** Override bwrap binary path (defaults to `bwrap`). */
    bwrapBin?: string;
    /** Optional filesystem probes for deterministic unit testing. */
    fsProbe?: {
        existsSync?: (p: string) => boolean;
        lstatSync?: (p: string) => { isSymbolicLink: () => boolean; isDirectory: () => boolean; isFile?: () => boolean };
        readlinkSync?: (p: string) => string;
        realpathSync?: (p: string) => string;
        readdirSync?: (p: string) => string[];
        readFileSync?: (p: string, enc: BufferEncoding) => string;
    };
    /** Optional availability probe override for deterministic unit testing. */
    probeAvailable?: (bwrapBin: string) => boolean;
    /** Optional `--unshare-net` availability probe override for deterministic unit testing. */
    probeNetAvailable?: (bwrapBin: string) => boolean;
}

export interface WrappedSandboxCommand {
    command: string;
    args: string[];
    sandboxed: boolean;
    refused?: boolean;
    tier?: MissionIsolationTier;
    reason?: string;
}

/**
 * Top-level OS directories that must NEVER be replaced with an empty `--tmpfs`
 * even if a misconfigured workspace root sits directly beneath them.
 */
const PROTECTED_TOP_DIRS = new Set([
    '/',
    '/bin',
    '/boot',
    '/data',
    '/dev',
    '/etc',
    '/home',
    '/lib',
    '/lib64',
    '/media',
    '/mnt',
    '/opt',
    '/proc',
    '/root',
    '/run',
    '/sbin',
    '/srv',
    '/sys',
    '/tmp',
    '/usr',
    '/var',
]);

/**
 * Host user toolchain directories (relative to `hostHomeDir`) re-exposed read-only
 * when present so shared-member sessions keep access to installed CLIs (e.g., agy, uv,
 * pip/pipx, go, npm-global, nvm/fnm/volta, cargo/rustup, pyenv, bun, deno, sdkman)
 * without exposing host secrets.
 */
const HOST_TOOLCHAIN_RO_REL_PATHS = [
    '.local/bin',
    '.local/lib',
    '.local/pipx',
    '.local/share/claude',
    '.local/share/pipx',
    '.local/share/uv',
    '.local/share/mise',
    '.local/share/pnpm',
    '.npm-global',
    'go/bin',
    '.nvm',
    '.volta',
    '.fnm',
    '.cargo/bin',
    '.rustup',
    '.pyenv',
    '.rbenv',
    '.sdkman',
    '.conda',
    'miniconda3',
    'anaconda3',
    '.bun',
    '.deno',
    '.asdf',
    '.mise',
] as const;

/**
 * Shared host skill directories (relative to `hostHomeDir`) re-exposed read-only
 * because `sharedAccountIsolation.ts` links shared skills from these directories into
 * each member's isolated profile.
 */
const HOST_SHARED_SKILLS_RO_REL_PATHS = [
    '.agents/skills',
    '.claude/skills',
    '.codex/skills',
    '.gemini/antigravity-cli/skills',
] as const;

/**
 * Minimal host engine runtime metadata/binary paths (relative to `hostHomeDir`)
 * that isolated member profiles legitimately symlink to read-only. Strictly excludes
 * host settings, MCP configs, transcripts, `.ssh`, `.lmc/agent*`, and `.codex/auth.json`
 * (Codex `auth.json` is handled separately as a Codex-only RW single-file bind when symlinked
 * so single-use OAuth refresh tokens can persist safely).
 */
const HOST_ENGINE_METADATA_RO_REL_PATHS = [
    '.gemini/antigravity-cli/bin',
    '.gemini/antigravity-cli/builtin',
    '.gemini/antigravity-cli/installation_id',
    '.gemini/antigravity-cli/cache/onboarding.json',
    '.gemini/antigravity-cli/cache/default_project_id.txt',
] as const;

/**
 * Explicitly allowed host plugin/extension roots (relative to `hostHomeDir`) that
 * managed plugin symlinks inside a member's `$HOME/.gemini/config/plugins` may resolve into.
 */
const HOST_ALLOWED_PLUGIN_RO_REL_ROOTS = [
    '.gemini/config/plugins',
    '.gemini/antigravity-cli/plugins',
    '.gemini/antigravity-cli/extensions',
    '.claude/plugins',
    '.agents/plugins',
] as const;

/**
 * Dangerous host environment variables scrubbed whenever entering a shared Linux sandbox
 * (`--unsetenv` in bwrap and stripped in sandbox spawn wrappers).
 */
export const SANDBOX_SCRUBBED_ENV_VARS = [
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
    'NODE_OPTIONS',
    'PYTHONPATH',
    'PYTHONSTARTUP',
    'PERL5OPT',
    'RUBYOPT',
    'BASH_ENV',
    'ENV',
    'GIT_SSH_COMMAND',
    'GIT_CONFIG_PARAMETERS',
] as const;

/**
 * Explicit allowlist of safe, non-secret baseline environment variables permitted
 * inside unattended Mission hooks, acceptance checks, and setup scripts.
 * Using an allowlist prevents leakage of arbitrary credentials (`PGPASSWORD`,
 * `MYSQL_PWD`, `DATABASE_URL`, `GOOGLE_APPLICATION_CREDENTIALS`, `GITLAB_PAT`,
 * `npm_config__authToken`, `LMC_*`, `NMEM_*`, etc.).
 */
export const MISSION_ALLOWED_ENV_KEYS = new Set<string>([
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TZ',
    'TERM',
    'COLORTERM',
    'NO_COLOR',
    'FORCE_COLOR',
    'CI',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SYSTEMROOT',
    'WINDIR',
    'COMSPEC',
    'PATHEXT',
    'OS',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
    'NODE_ENV',
    'XDG_CONFIG_HOME',
    'XDG_CACHE_HOME',
    'XDG_DATA_HOME',
]);

const MISSION_ALLOWED_ENV_PREFIX_RE = /^(?:YULOR_HOOK_|YULOR_WORKTREE_|YULOR_REPO_ROOT$)/;

/** Kept exported for diagnostics & bwrap explicit `--unsetenv` fallback. */
export const MISSION_SCRUBBED_ENV_VARS = [
    ...SANDBOX_SCRUBBED_ENV_VARS,
    'SSH_AUTH_SOCK',
    'SSH_AGENT_PID',
    'SSH_ASKPASS',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GIT_ASKPASS',
    'GIT_TERMINAL_PROMPT',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_SYSTEM',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'AWS_SESSION_TOKEN',
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
    'GOOGLE_APPLICATION_CREDENTIALS',
    'NPM_TOKEN',
    'npm_config__authToken',
    'PYPI_TOKEN',
    'PGPASSWORD',
    'MYSQL_PWD',
    'DATABASE_URL',
    'GITLAB_PAT',
    'DOCKER_AUTH_CONFIG',
    'KUBECONFIG',
] as const;

export function isMissionAllowedEnvKey(key: string): boolean {
    if (MISSION_ALLOWED_ENV_KEYS.has(key) || MISSION_ALLOWED_ENV_KEYS.has(key.toUpperCase())) return true;
    if (MISSION_ALLOWED_ENV_PREFIX_RE.test(key)) return true;
    return false;
}

export function isMissionScrubbedEnvKey(key: string): boolean {
    return !isMissionAllowedEnvKey(key);
}

export function scrubMissionSandboxEnv(
    env: NodeJS.ProcessEnv,
    extraSafeEnv?: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
    const next: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(env)) {
        if (value === undefined) continue;
        if (!isMissionAllowedEnvKey(key)) continue;
        next[key] = value;
    }
    if (extraSafeEnv) {
        for (const [key, value] of Object.entries(extraSafeEnv)) {
            if (value === undefined) continue;
            if (!isMissionAllowedEnvKey(key)) continue;
            next[key] = value;
        }
    }
    return next;
}

/**
 * Sensitive subpaths under `hostHomeDir` that must NEVER be auto-rebound even if
 * referenced via a plugin symlink or misconfigured env var.
 */
const SENSITIVE_HOST_REL_PREFIXES = [
    '.ssh',
    '.aws',
    '.gnupg',
    '.kube',
    '.docker',
    '.netrc',
    '.npmrc',
    '.gitconfig',
    '.git-credentials',
    '.local/share/keyrings',
    '.local/bin',
    '.config/google-chrome',
    '.config/gh',
    '.config/gcloud',
    '.bashrc',
    '.zshrc',
    '.profile',
    '.bash_profile',
    '.zprofile',
    '.claude/settings.json',
    '.claude/settings.local.json',
    '.claude/projects',
    '.claude/.credentials.json',
    '.claude.json',
    '.codex/auth.json',
    '.codex/config.toml',
    '.codex/sessions',
    '.gemini/oauth_creds.json',
    '.gemini/google_accounts.json',
    '.gemini/antigravity-cli/conversations',
    '.gemini/antigravity-cli/mcp_config.json',
    '.gemini/antigravity-cli/brain',
] as const;

const ALLOWED_SHARED_MEMBER_PLAN_REL_PATHS = [
    'agy-home/.gemini/antigravity-cli/brain',
    'claude-home/plans',
    'codex-home/plans',
] as const;

const SAFE_ACCOUNT_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const AGY_DBUS_SOCKET_RE = /(?:^|;)unix:[^;]*\bpath=(\/run\/user\/\d+\/bus)(?:[,;]|$)/;

export function scrubSharedSandboxEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const next: NodeJS.ProcessEnv = { ...env };
    for (const key of SANDBOX_SCRUBBED_ENV_VARS) {
        delete next[key];
    }
    return next;
}

const bwrapAvailabilityCache = new Map<string, boolean>();
const bwrapNetAvailabilityCache = new Map<string, boolean>();
let cachedTrustedBwrapPath: string | null | undefined = undefined;
let loggedFallbackOnce = false;
let loggedCommandMaskedOnce = false;

let loggedNoTrustedBwrapOnce = false;

const TRUSTED_SYSTEM_BWRAP_PATHS = [
    '/usr/bin/bwrap',
    '/bin/bwrap',
    '/usr/local/bin/bwrap',
    '/run/current-system/sw/bin/bwrap',
] as const;

export function resetLinuxSandboxProbeCacheForTest(): void {
    bwrapAvailabilityCache.clear();
    bwrapNetAvailabilityCache.clear();
    cachedTrustedBwrapPath = undefined;
    loggedFallbackOnce = false;
    loggedCommandMaskedOnce = false;
    loggedNoTrustedBwrapOnce = false;
}

/**
 * Resolves `bwrap` strictly to an absolute path — NEVER returning bare `'bwrap'` so a
 * shared member with `<userRoot>/.ssh/bin` first in `PATH` can never hijack sandbox launch.
 * When `explicitOverride` is omitted (or bare `'bwrap'`), inspects fixed system locations
 * and verifies root ownership (`uid === 0`), non-group/world-writable mode (`(mode & 0o022) === 0`),
 * and safe root-owned parent directories all the way up to `/`.
 */
export function resolveTrustedBwrapBinary(explicitOverride?: string): string | null {
    if (explicitOverride !== undefined) {
        const trimmed = explicitOverride.trim();
        if (trimmed && trimmed !== 'bwrap') {
            return isAbsolute(trimmed) ? resolve(trimmed) : null;
        }
    }
    if (cachedTrustedBwrapPath !== undefined) return cachedTrustedBwrapPath;

    for (const candidate of TRUSTED_SYSTEM_BWRAP_PATHS) {
        try {
            const realBin = realpathSync(candidate);
            const st = statSync(realBin);
            if (!st.isFile() || (st.mode & 0o111) === 0) continue;
            if (typeof st.uid === 'number' && st.uid !== 0) continue;
            if ((st.mode & 0o022) !== 0) continue;

            let safeParents = true;
            for (const startPath of [candidate, realBin]) {
                let cur = dirname(startPath);
                while (cur && cur !== dirname(cur)) {
                    const pst = statSync(cur);
                    const isStickyNixStore = cur === '/nix/store'
                        && pst.uid === 0
                        && (pst.mode & 0o002) === 0
                        && (pst.mode & 0o1000) !== 0;
                    if (!isStickyNixStore && ((typeof pst.uid === 'number' && pst.uid !== 0) || (pst.mode & 0o022) !== 0)) {
                        safeParents = false;
                        break;
                    }
                    cur = dirname(cur);
                }
                if (!safeParents) break;
            }
            if (!safeParents) continue;
            cachedTrustedBwrapPath = realBin;
            return realBin;
        } catch {
            continue;
        }
    }
    cachedTrustedBwrapPath = null;
    return null;
}

export function resolveSharedLinuxSandboxMode(
    env: NodeJS.ProcessEnv = process.env,
): SharedLinuxSandboxMode {
    if (process.env.LMC_SPECIALIST_ISOLATED === '1') return 'bwrap';
    const raw = (env.LMC_SHARED_LINUX_SANDBOX ?? process.env.LMC_SHARED_LINUX_SANDBOX ?? 'auto')
        .trim()
        .toLowerCase();
    if (raw === 'off' || raw === '0' || raw === 'false' || raw === 'disabled' || raw === 'none') {
        return 'off';
    }
    if (raw === 'bwrap' || raw === 'strict' || raw === 'required' || raw === '1' || raw === 'true') {
        return 'bwrap';
    }
    return 'auto';
}

export function isSharedSessionEnv(env: NodeJS.ProcessEnv = process.env): boolean {
    const ws = env.LMC_SHARED_WORKSPACE_ROOT?.trim();
    const user = env.LMC_SHARED_USER_ROOT?.trim();
    return Boolean(ws || user);
}

export function probeBwrapAvailable(bwrapBin?: string): boolean {
    const resolvedBin = resolveTrustedBwrapBinary(bwrapBin);
    if (!resolvedBin) return false;
    const cached = bwrapAvailabilityCache.get(resolvedBin);
    if (cached !== undefined) return cached;
    let available = false;
    try {
        execFileSync(
            resolvedBin,
            ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid', '--', 'true'],
            { timeout: 3_000, stdio: 'ignore' },
        );
        available = true;
    } catch {
        available = false;
    }
    bwrapAvailabilityCache.set(resolvedBin, available);
    return available;
}

export function probeBwrapNetAvailable(bwrapBin?: string): boolean {
    const resolvedBin = resolveTrustedBwrapBinary(bwrapBin);
    if (!resolvedBin) return false;
    const cached = bwrapNetAvailabilityCache.get(resolvedBin);
    if (cached !== undefined) return cached;
    let available = false;
    try {
        execFileSync(
            resolvedBin,
            ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid', '--unshare-net', '--', 'true'],
            { timeout: 3_000, stdio: 'ignore' },
        );
        available = true;
    } catch {
        available = false;
    }
    bwrapNetAvailabilityCache.set(resolvedBin, available);
    return available;
}

function isPathInsideOrEqual(candidate: string, root: string): boolean {
    const rel = relative(resolve(root), resolve(candidate));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function isSensitiveHostPath(
    targetPath: string,
    hostHomeDir: string,
    lmcHomeDir: string,
    opts?: {
        allowedMemberDirs?: readonly string[];
        allowExplicitToolchainRel?: string;
    },
): boolean {
    const resolvedTarget = resolve(targetPath);
    const resolvedHost = resolve(hostHomeDir);
    const resolvedLmc = resolve(lmcHomeDir);
    if (resolvedTarget === resolvedHost) return true;
    // Reject any ancestor directory that contains hostHomeDir or lmcHomeDir (e.g., `/home`).
    if (isPathInsideOrEqual(resolvedHost, resolvedTarget) || isPathInsideOrEqual(resolvedLmc, resolvedTarget)) {
        return true;
    }

    const runtimeReleasesDir = join(resolvedLmc, 'runtime-releases');
    const isNarrowAllowedLmcPath =
        isPathInsideOrEqual(resolvedTarget, runtimeReleasesDir)
        || Boolean(opts?.allowedMemberDirs?.some((dir) => isPathInsideOrEqual(resolvedTarget, resolve(dir))));

    // Reject `lmcHomeDir` itself AND any descendant except `runtime-releases/*` and this member's own profile dir.
    if (isPathInsideOrEqual(resolvedTarget, resolvedLmc)) {
        return !isNarrowAllowedLmcPath;
    }

    // Also reject sibling `~/.lmc` and `~/.lmc-*` state dirs (e.g. `.lmc/daemon.state.json`, `.lmc-company/access.key`).
    const hostDotLmc = join(resolvedHost, '.lmc');
    if (isPathInsideOrEqual(resolvedTarget, hostDotLmc)) {
        return !isNarrowAllowedLmcPath;
    }
    if (isPathInsideOrEqual(resolvedTarget, resolvedHost)) {
        const rel = relative(resolvedHost, resolvedTarget).split(sep).join('/');
        const firstSeg = rel.split('/')[0] ?? '';
        // Exclude `.lmc-worktrees` (Git worktree checkout directory, never agent state/credentials)
        // while continuing to block `.lmc`, `.lmc-company`, `.lmc-dev`, etc.
        if (firstSeg.startsWith('.lmc-') && firstSeg !== '.lmc-worktrees') {
            return !isNarrowAllowedLmcPath;
        }
        for (const prefix of SENSITIVE_HOST_REL_PREFIXES) {
            if (rel === prefix || rel.startsWith(`${prefix}/`)) {
                if (opts?.allowExplicitToolchainRel && prefix === opts.allowExplicitToolchainRel && rel === prefix) {
                    continue;
                }
                return true;
            }
        }
    }
    return false;
}

function safeRealpath(
    targetPath: string,
    realFn: (p: string) => string,
): string {
    try {
        return realFn(targetPath);
    } catch {
        return resolve(targetPath);
    }
}

function strictRealpath(
    targetPath: string,
    realFn: (p: string) => string,
): string | null {
    try {
        return resolve(realFn(targetPath));
    } catch {
        return null;
    }
}

function extractMemberAccountIdFromProfilePath(
    rawPath: string | undefined,
    lmcHomeDir: string,
): string | null {
    const trimmed = rawPath?.trim();
    if (!trimmed || !isAbsolute(trimmed)) return null;
    const profilesRoot = resolve(join(lmcHomeDir, 'shared-profiles'));
    const candidate = resolve(trimmed);
    if (!isPathInsideOrEqual(candidate, profilesRoot) || candidate === profilesRoot) return null;
    const rel = relative(profilesRoot, candidate).split(sep).join('/');
    const seg = rel.split('/')[0];
    if (!seg || seg === '.' || seg === '..' || !SAFE_ACCOUNT_SEGMENT_RE.test(seg)) return null;
    return seg;
}

function resolveAgyDbusSocketPath(env: NodeJS.ProcessEnv): string | null {
    const raw = env.DBUS_SESSION_BUS_ADDRESS?.trim();
    if (!raw) return null;
    const match = AGY_DBUS_SOCKET_RE.exec(raw);
    return match?.[1] ?? null;
}

function addIfExists(
    targetSet: Set<string>,
    rawPath: string | undefined | null,
    existsFn: (p: string) => boolean,
    realFn: (p: string) => string,
    opts: { alsoBindRealpath?: boolean; guard?: (p: string) => boolean } = {},
): void {
    const trimmed = rawPath?.trim();
    if (!trimmed || !isAbsolute(trimmed)) return;
    const normalized = resolve(trimmed);
    if (!existsFn(normalized)) return;
    if (opts.guard && !opts.guard(normalized)) return;
    targetSet.add(normalized);
    if (opts.alsoBindRealpath !== false) {
        const real = safeRealpath(normalized, realFn);
        if (real !== normalized && existsFn(real) && (!opts.guard || opts.guard(real))) {
            targetSet.add(real);
        }
    }
}

function sortPathsByDepth(paths: Iterable<string>): string[] {
    return Array.from(paths).sort((a, b) => {
        const depthA = a.split('/').filter(Boolean).length;
        const depthB = b.split('/').filter(Boolean).length;
        if (depthA !== depthB) return depthA - depthB;
        return a.localeCompare(b);
    });
}

function isDedicatedMaskDir(
    dirPath: string,
    cwd?: string,
): boolean {
    const normalized = resolve(dirPath);
    if (PROTECTED_TOP_DIRS.has(normalized)) return false;
    if (cwd && resolve(cwd) === normalized) return false;
    // Require at least 2 path segments (e.g., `/data/shared-users`) so a top-level
    // mount point like `/workspace` is not accidentally wiped.
    const segments = normalized.split('/').filter(Boolean);
    return segments.length >= 2;
}

function resolveCommandOnPath(
    command: string,
    env: NodeJS.ProcessEnv,
    existsFn: (p: string) => boolean,
): string | null {
    const trimmed = command.trim();
    if (!trimmed) return null;
    if (isAbsolute(trimmed)) {
        return existsFn(trimmed) ? resolve(trimmed) : null;
    }
    if (trimmed.includes('/') || trimmed.includes('\\')) {
        return null;
    }
    const pathValue = env.PATH ?? process.env.PATH ?? '';
    for (const dir of pathValue.split(delimiter)) {
        const cleanDir = dir.trim();
        if (!cleanDir || !isAbsolute(cleanDir)) continue;
        const candidate = join(cleanDir, trimmed);
        if (existsFn(candidate)) return resolve(candidate);
    }
    return null;
}

/**
 * If an executable lives inside a `node_modules` tree (e.g. managed release
 * `<dir>/node_modules/.bin/codex` or global `~/.local/lib/node_modules/@openai/codex/...`),
 * returns the enclosing `node_modules` directory so both `.bin` shims and sibling
 * platform-native binary packages remain visible inside the mount namespace.
 */
function findEnclosingNodeModulesDir(targetPath: string): string | null {
    const parts = resolve(targetPath).split('/');
    const idx = parts.lastIndexOf('node_modules');
    if (idx <= 1) return null;
    return parts.slice(0, idx + 1).join('/');
}

/**
 * Checks whether `targetPath` remains visible in the final bwrap mount table:
 * if a `--tmpfs` masks any ancestor of `targetPath`, there must exist an `--ro-bind`
 * or `--bind` covering `targetPath` at depth >= that deepest mask.
 */
function isPathVisibleUnderMounts(
    targetPath: string,
    tmpfsMasks: ReadonlySet<string>,
    roMounts: ReadonlySet<string>,
    rwMounts: readonly string[],
): boolean {
    const resolved = resolve(targetPath);
    let deepestMaskDepth = -1;
    for (const mask of tmpfsMasks) {
        if (isPathInsideOrEqual(resolved, mask)) {
            const depth = mask.split('/').filter(Boolean).length;
            if (depth > deepestMaskDepth) deepestMaskDepth = depth;
        }
    }
    if (deepestMaskDepth < 0) return true;

    for (const mount of [...roMounts, ...rwMounts]) {
        if (isPathInsideOrEqual(resolved, mount)) {
            const depth = mount.split('/').filter(Boolean).length;
            if (depth > deepestMaskDepth) return true;
        }
    }
    return false;
}

function collectSelectedRuntimeReleaseDirs(opts: SharedLinuxSandboxOptions): string[] {
    if (opts.runtimeReleaseDirs) return opts.runtimeReleaseDirs;
    try {
        const sel = readRuntimeSelection();
        return Object.values(sel)
            .map((entry) => entry?.directory)
            .filter((dir): dir is string => typeof dir === 'string' && isAbsolute(dir));
    } catch {
        return [];
    }
}

interface BuiltSandboxLayout {
    bwrapArgs: string[];
    commandMaskedPath?: string;
}

function buildSharedLinuxSandboxLayout(
    command: string,
    args: readonly string[],
    opts: SharedLinuxSandboxOptions = {},
): BuiltSandboxLayout | null {
    const platform = opts.platform ?? process.platform;
    if (platform !== 'linux') return null;

    const env = opts.env ?? process.env;
    const mode = resolveSharedLinuxSandboxMode(env);
    if (mode === 'off') return null;
    if (!isSharedSessionEnv(env)) return null;

    const existsFn = opts.fsProbe?.existsSync ?? existsSync;
    const lstatFn = opts.fsProbe?.lstatSync ?? lstatSync;
    const realFn = opts.fsProbe?.realpathSync ?? realpathSync;
    const readdirFn = opts.fsProbe?.readdirSync ?? ((p: string) => readdirSync(p));

    const hostHomeRaw = resolve(opts.hostHomeDir ?? os.homedir());
    const hostHome = safeRealpath(hostHomeRaw, realFn);
    if (!hostHome || hostHome === '/' || PROTECTED_TOP_DIRS.has(hostHome)) return null;

    const lmcHomeRaw = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const lmcHomeDir = safeRealpath(lmcHomeRaw, realFn);
    const workspaceRootRaw = env.LMC_SHARED_WORKSPACE_ROOT?.trim();
    const userRootRaw = env.LMC_SHARED_USER_ROOT?.trim();
    const workspaceRoot = workspaceRootRaw ? resolve(workspaceRootRaw) : undefined;
    const userRoot = userRootRaw ? resolve(userRootRaw) : undefined;

    // Require at least one provisioned shared root to exist on disk so unit tests
    // with synthetic placeholder roots (e.g., `/member/ws`) never break.
    const primaryRoot = workspaceRoot ?? userRoot;
    if (!primaryRoot || !existsFn(primaryRoot)) return null;

    const primaryReal = safeRealpath(primaryRoot, realFn);
    // Safety guard: never mask hostHome if the member workspace IS hostHome.
    if (primaryReal === hostHome || (userRoot && safeRealpath(userRoot, realFn) === hostHome)) {
        return null;
    }

    const cwd = opts.cwd ? resolve(opts.cwd) : undefined;
    const cwdExists = Boolean(cwd && existsFn(cwd));

    // 1. Determine parent directories to mask with empty tmpfs.
    const tmpfsMasks = new Set<string>();
    const addTmpfsMask = (dirPath: string) => {
        try {
            if (!existsFn(dirPath)) return;
            const st = lstatFn(dirPath);
            if (st.isSymbolicLink() || !st.isDirectory()) return;
            tmpfsMasks.add(dirPath);
        } catch {
            // Skip unreadable path
        }
    };
    addTmpfsMask(hostHome);
    if (hostHomeRaw !== hostHome) {
        addTmpfsMask(hostHomeRaw);
    }

    // Mask lmcHomeDir if it lives outside hostHome (e.g. `/var/lib/yulor`) so agent
    // access.key and sibling profiles stay hidden even on custom LMC_HOME_DIR layouts.
    if (!isPathInsideOrEqual(lmcHomeDir, hostHome) && isDedicatedMaskDir(lmcHomeDir, cwd)) {
        addTmpfsMask(lmcHomeDir);
    }

    // Mask sibling shared-member workspaces directory (e.g. `/data/shared-users`)
    // when dedicated outside hostHome.
    const sharedRootForParent = userRoot ?? workspaceRoot;
    if (sharedRootForParent && existsFn(sharedRootForParent)) {
        const sharedRootReal = safeRealpath(sharedRootForParent, realFn);
        const parentDir = dirname(sharedRootReal);
        if (!isPathInsideOrEqual(parentDir, hostHome) && isDedicatedMaskDir(parentDir, cwd)) {
            addTmpfsMask(parentDir);
        }
    }

    // Mask `/run` (and `/var/run` if non-symlink dir) so host sockets (`/run/docker.sock`,
    // `/run/containerd/*`, `/run/podman/*`, `/run/dbus/*`, `/run/user/*`) stay unreachable.
    // `--unshare-net` does NOT isolate Unix domain sockets in the mount namespace.
    addTmpfsMask('/run');
    addTmpfsMask('/var/run');
    if (!tmpfsMasks.has('/run')) {
        addTmpfsMask('/run/user');
    }

    // Derive THIS member's provisioned RW roots before building RO/RW mounts.
    const memberAllowedRwRoots: string[] = [];
    const allowedMemberLmcDirs: string[] = [];
    const addVerifiedMemberRoot = (rawDir: string | undefined, recordAsLmcDir = false): string | null => {
        if (!rawDir) return null;
        const normalized = resolve(rawDir);
        if (!existsFn(normalized)) return null;
        try {
            if (lstatFn(normalized).isSymbolicLink()) return null;
        } catch {
            return null;
        }
        const real = strictRealpath(normalized, realFn);
        if (!real || real === '/' || real === hostHome || real === lmcHomeDir) return null;
        if (tmpfsMasks.has(real)) return null;
        for (const mask of tmpfsMasks) {
            if (isPathInsideOrEqual(mask, real)) return null;
        }
        if (recordAsLmcDir) {
            allowedMemberLmcDirs.push(real);
        } else if (isSensitiveHostPath(real, hostHome, lmcHomeDir)) {
            return null;
        }
        if (!memberAllowedRwRoots.includes(real)) {
            memberAllowedRwRoots.push(real);
        }
        return real;
    };

    const isolatedSpecialist = process.env.LMC_SPECIALIST_ISOLATED === '1';
    if (isolatedSpecialist && workspaceRoot && userRoot && workspaceRoot !== userRoot) {
        // Dedicated admin-managed directories share a parent. Hide all of their siblings.
        const parent = dirname(workspaceRoot);
        if (!parent.endsWith('/specialists')) return null;
        addTmpfsMask(parent);
        if (!tmpfsMasks.has(parent)) return null;
    }
    const verifiedUserRoot = addVerifiedMemberRoot(userRoot);
    const verifiedWorkspaceRoot = addVerifiedMemberRoot(workspaceRoot);
    if (isolatedSpecialist && (!verifiedUserRoot || !verifiedWorkspaceRoot || !tmpfsMasks.has(hostHome))) return null;
    if (!verifiedUserRoot && !verifiedWorkspaceRoot) return null;

    const explicitAccountId = env.LMC_ISOLATED_BROWSER_ACCOUNT_ID?.trim() || env.LMC_SHARED_ACCOUNT_ID?.trim();
    const memberAccountId =
        (explicitAccountId && explicitAccountId !== '.' && explicitAccountId !== '..' && SAFE_ACCOUNT_SEGMENT_RE.test(explicitAccountId))
            ? explicitAccountId
            : (
                extractMemberAccountIdFromProfilePath(env.CLAUDE_CONFIG_DIR, lmcHomeDir)
                ?? extractMemberAccountIdFromProfilePath(env.CODEX_HOME, lmcHomeDir)
                ?? extractMemberAccountIdFromProfilePath(env.HOME, lmcHomeDir)
            );
    if (memberAccountId) {
        addVerifiedMemberRoot(join(lmcHomeDir, 'shared-profiles', memberAccountId), true);
        addVerifiedMemberRoot(join(lmcHomeDir, 'shared-accounts', memberAccountId), true);
        // Also allow profile subdirs when the parent `<accountId>` dir is not explicitly in virtual fsProbe.
        for (const subCandidate of [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME, env.HOME]) {
            if (!subCandidate?.trim() || !isAbsolute(subCandidate.trim())) continue;
            const normSub = resolve(subCandidate.trim());
            const expectedProfilePrefix = resolve(join(lmcHomeDir, 'shared-profiles', memberAccountId));
            const expectedAccountPrefix = resolve(join(lmcHomeDir, 'shared-accounts', memberAccountId));
            if (isPathInsideOrEqual(normSub, expectedProfilePrefix) || isPathInsideOrEqual(normSub, expectedAccountPrefix)) {
                addVerifiedMemberRoot(normSub, true);
            }
        }
    }

    const isInsideMemberAllowedRwRoots = (p: string): boolean =>
        memberAllowedRwRoots.some((root) => isPathInsideOrEqual(p, root));

    // 2. Collect read-only host runtime, toolchain, skill, and engine metadata mounts.
    const roMounts = new Set<string>();
    const isSafeRoPath = (p: string) => {
        const rp = strictRealpath(p, realFn);
        if (!rp) return false;
        if (isSensitiveHostPath(rp, hostHome, lmcHomeDir)) return false;
        if (isPathInsideOrEqual(rp, join(lmcHomeDir, 'shared-profiles'))) return false;
        if (isPathInsideOrEqual(rp, join(lmcHomeDir, 'shared-accounts'))) return false;
        return true;
    };

    // Preserve DNS resolution on systemd-resolved Linux hosts where `/etc/resolv.conf`
    // symlinks into `/run/systemd/resolve/(stub-)resolv.conf`, ONLY when network is enabled.
    if (opts.unshareNet !== true && existsFn('/etc/resolv.conf')) {
        try {
            if (lstatFn('/etc/resolv.conf').isSymbolicLink()) {
                const realResolv = strictRealpath('/etc/resolv.conf', realFn);
                if (
                    realResolv
                    && (realResolv.startsWith('/run/systemd/resolve/') || realResolv.startsWith('/run/NetworkManager/'))
                    && (basename(realResolv) === 'resolv.conf' || basename(realResolv) === 'stub-resolv.conf')
                    && existsFn(realResolv)
                ) {
                    roMounts.add(realResolv);
                }
            }
        } catch {
            // Ignore unreadable resolv.conf
        }
    }

    // Preserve NixOS `/run/current-system` read-only if present so system binaries stay reachable
    // while `/run/docker.sock` and `/run/user` remain masked.
    if (existsFn('/run/current-system')) {
        roMounts.add('/run/current-system');
    }

    for (const rel of HOST_TOOLCHAIN_RO_REL_PATHS) {
        const toolchainPath = join(hostHome, rel);
        const toolchainGuard = rel === '.local/bin'
            ? (p: string) => {
                const rp = strictRealpath(p, realFn);
                if (!rp) return false;
                if (isSensitiveHostPath(rp, hostHome, lmcHomeDir, { allowExplicitToolchainRel: '.local/bin' })) return false;
                if (isPathInsideOrEqual(rp, join(lmcHomeDir, 'shared-profiles'))) return false;
                if (isPathInsideOrEqual(rp, join(lmcHomeDir, 'shared-accounts'))) return false;
                return true;
            }
            : isSafeRoPath;
        addIfExists(roMounts, toolchainPath, existsFn, realFn, { guard: toolchainGuard });
    }
    for (const rel of HOST_SHARED_SKILLS_RO_REL_PATHS) {
        addIfExists(roMounts, join(hostHome, rel), existsFn, realFn, { guard: isSafeRoPath });
    }
    for (const rel of HOST_ENGINE_METADATA_RO_REL_PATHS) {
        addIfExists(roMounts, join(hostHome, rel), existsFn, realFn);
    }

    // Re-bind the running Yulor Agent package dir (for stdio MCP bridges & node_modules),
    // managed engine runtime-releases (Codex/Claude/Agent managed installs), and optional
    // standalone antigravity-mcp.cjs bridge — NEVER the entire `lmcHomeDir`.
    const readlinkFn = opts.fsProbe?.readlinkSync ?? ((p: string) => readlinkSync(p));
    const agentProjectDir = resolve(opts.projectDir ?? projectPath());
    if (
        (isPathInsideOrEqual(agentProjectDir, hostHome) || isPathInsideOrEqual(agentProjectDir, lmcHomeDir))
        && agentProjectDir !== lmcHomeDir
    ) {
        addIfExists(roMounts, agentProjectDir, existsFn, realFn);
        // When a local Agent deploy reuses `node_modules` or `tools` via chained symlinks
        // to an earlier sibling release (e.g. `releases/deploy-v311/node_modules ->
        // releases/deploy-v292/node_modules -> releases/deploy-v235/node_modules`),
        // mount every sibling hop and the final target read-only strictly inside that
        // `releases` root so `happyMcpStdioBridge.mjs` can always resolve `@modelcontextprotocol/sdk`
        // without exposing any sibling credentials or `lmcHomeDir` state.
        const resolvedAgentProjectDir = strictRealpath(agentProjectDir, realFn) ?? agentProjectDir;
        const agentReleasesRoot = dirname(resolvedAgentProjectDir);
        const releasesBase = basename(agentReleasesRoot);
        const validReleasesRoot =
            !isInsideMemberAllowedRwRoots(resolvedAgentProjectDir)
            && (releasesBase === 'releases' || releasesBase === 'runtime-releases' || releasesBase === 'agent-releases')
            && agentReleasesRoot !== '/'
            && agentReleasesRoot !== hostHome
            && agentReleasesRoot !== lmcHomeDir;
        if (validReleasesRoot) {
            const isStrictSiblingAsset = (candidate: string, assetName: string): boolean => {
                const norm = resolve(candidate);
                return (
                    basename(norm) === assetName
                    && dirname(dirname(norm)) === agentReleasesRoot
                    && isPathInsideOrEqual(norm, agentReleasesRoot)
                );
            };
            const isVerifiedSiblingDir = (candidate: string, assetName: string): boolean => {
                if (!isStrictSiblingAsset(candidate, assetName) || !existsFn(candidate)) return false;
                try {
                    const st = lstatFn(candidate);
                    return !st.isSymbolicLink() && st.isDirectory();
                } catch {
                    return false;
                }
            };
            for (const assetName of ['node_modules', 'tools'] as const) {
                let current = join(resolvedAgentProjectDir, assetName);
                const visited = new Set<string>([current]);
                for (let hop = 0; hop < 8; hop += 1) {
                    if (!existsFn(current)) break;
                    let isLink = false;
                    try {
                        isLink = lstatFn(current).isSymbolicLink();
                    } catch {
                        break;
                    }
                    if (!isLink) break;
                    let rawTarget: string;
                    try {
                        rawTarget = readlinkFn(current);
                    } catch {
                        break;
                    }
                    const nextTarget = resolve(dirname(current), rawTarget);
                    if (!isStrictSiblingAsset(nextTarget, assetName)) break;
                    const siblingReleaseDir = dirname(nextTarget);
                    try {
                        if (lstatFn(siblingReleaseDir).isSymbolicLink()) break;
                    } catch {
                        break;
                    }
                    if (strictRealpath(siblingReleaseDir, realFn) !== siblingReleaseDir) break;
                    const hopReal = strictRealpath(nextTarget, realFn);
                    if (!hopReal || !isVerifiedSiblingDir(hopReal, assetName)) break;
                    if (existsFn(nextTarget)) {
                        roMounts.add(nextTarget);
                    }
                    if (visited.has(nextTarget)) break;
                    visited.add(nextTarget);
                    current = nextTarget;
                }
                const finalReal = strictRealpath(join(resolvedAgentProjectDir, assetName), realFn);
                if (finalReal && finalReal !== join(resolvedAgentProjectDir, assetName) && isVerifiedSiblingDir(finalReal, assetName)) {
                    roMounts.add(finalReal);
                }
            }
        }
    }
    const runtimeReleasesDir = join(lmcHomeDir, 'runtime-releases');
    if (isPathInsideOrEqual(runtimeReleasesDir, hostHome) || tmpfsMasks.has(lmcHomeDir)) {
        addIfExists(roMounts, runtimeReleasesDir, existsFn, realFn);
    }
    for (const releaseDir of collectSelectedRuntimeReleaseDirs(opts)) {
        if (isPathInsideOrEqual(releaseDir, hostHome) || isPathInsideOrEqual(releaseDir, lmcHomeDir)) {
            addIfExists(roMounts, releaseDir, existsFn, realFn, { guard: isSafeRoPath });
        }
    }
    const agyBridge = join(lmcHomeDir, 'antigravity-mcp.cjs');
    if (isPathInsideOrEqual(agyBridge, hostHome) || tmpfsMasks.has(lmcHomeDir)) {
        addIfExists(roMounts, agyBridge, existsFn, realFn);
    }

    // If Node itself lives inside hostHome (e.g. custom nvm/fnm/local prefix), bind its prefix RO.
    const nodeExec = opts.nodeExecPath ?? process.execPath;
    if (nodeExec && isAbsolute(nodeExec) && isPathInsideOrEqual(safeRealpath(nodeExec, realFn), hostHome)) {
        const nodePrefixDir = dirname(dirname(safeRealpath(nodeExec, realFn)));
        if (nodePrefixDir !== hostHome && isSafeRoPath(nodePrefixDir)) {
            addIfExists(roMounts, nodePrefixDir, existsFn, realFn, { guard: isSafeRoPath });
        }
    }

    // Resolve the launched executable (absolute or via PATH) and bind its package/bin tree RO
    // when it sits inside a masked host directory (e.g., managed Codex or `~/.local/lib/node_modules`).
    const cmdLogical = resolveCommandOnPath(command, env, existsFn);
    const cmdReal = cmdLogical ? safeRealpath(cmdLogical, realFn) : null;
    for (const cmdPath of [cmdLogical, cmdReal]) {
        if (!cmdPath) continue;
        const underMasked = [...tmpfsMasks].some((m) => isPathInsideOrEqual(cmdPath, m));
        if (!underMasked) continue;
        const nmDir = findEnclosingNodeModulesDir(cmdPath);
        if (nmDir && isSafeRoPath(nmDir)) {
            addIfExists(roMounts, nmDir, existsFn, realFn, { guard: isSafeRoPath });
        }
        const cmdDir = dirname(cmdPath);
        if (cmdDir !== hostHome && cmdDir !== lmcHomeDir && isSafeRoPath(cmdDir)) {
            addIfExists(roMounts, cmdDir, existsFn, realFn, { guard: isSafeRoPath });
        } else if (isSafeRoPath(cmdPath)) {
            addIfExists(roMounts, cmdPath, existsFn, realFn, { guard: isSafeRoPath });
        }
    }

    // 3. Collect read-write mounts strictly for THIS member's provisioned workspace, profile, and isolated tool dirs.
    const rwMounts = new Set<string>();
    const rwGuard = (p: string) => {
        const normalized = resolve(p);
        try {
            if (lstatFn(normalized).isSymbolicLink()) return false;
        } catch {
            return false;
        }
        const rp = strictRealpath(normalized, realFn);
        if (!rp || rp === '/' || rp === hostHome || rp === lmcHomeDir) return false;
        if (tmpfsMasks.has(rp)) return false;
        if (isSensitiveHostPath(rp, hostHome, lmcHomeDir, { allowedMemberDirs: allowedMemberLmcDirs })) return false;
        // Never allow binding an ancestor of hostHome, lmcHomeDir, or any tmpfs mask.
        for (const mask of tmpfsMasks) {
            if (isPathInsideOrEqual(mask, rp)) return false;
        }
        // Never allow binding the shared-profiles/shared-accounts parent directories themselves.
        if (rp === resolve(join(lmcHomeDir, 'shared-profiles'))) return false;
        if (rp === resolve(join(lmcHomeDir, 'shared-accounts'))) return false;
        // Every RW realpath MUST remain strictly inside THIS member's provisioned roots.
        if (!isInsideMemberAllowedRwRoots(rp)) return false;
        return true;
    };

    const rwCandidates: Array<string | undefined> = opts.scrubMissionCreds === true
        ? [opts.confinedWorktreeRoot]
        : [
            workspaceRoot,
            userRoot,
            cwdExists ? cwd : undefined,
            env.CLAUDE_CONFIG_DIR,
            env.CODEX_HOME,
            env.HOME && safeRealpath(resolve(env.HOME), realFn) !== hostHome ? env.HOME : undefined,
            env.TMPDIR,
            env.XDG_CONFIG_HOME,
            env.XDG_CACHE_HOME,
            env.XDG_DATA_HOME,
            env.LMC_USER_SSH_DIR,
        ];
    // Overlay member's daemon-generated `.ssh/bin` wrapper directory READ-ONLY after RW mounts so
    // sandboxed member code can execute `ssh`/`scp`/`sftp` wrappers but can NEVER plant binaries there.
    let sharedReadOnlySshBinDir: string | null = null;
    if (opts.scrubMissionCreds !== true && env.LMC_USER_SSH_BIN_DIR?.trim() && isAbsolute(env.LMC_USER_SSH_BIN_DIR.trim())) {
        const rawSshBin = resolve(env.LMC_USER_SSH_BIN_DIR.trim());
        if (existsFn(rawSshBin)) {
            try {
                const st = lstatFn(rawSshBin);
                if (!st.isSymbolicLink() && st.isDirectory()) {
                    const realSshBin = strictRealpath(rawSshBin, realFn);
                    if (realSshBin && isInsideMemberAllowedRwRoots(realSshBin)) {
                        sharedReadOnlySshBinDir = realSshBin;
                    }
                }
            } catch {}
        }
    }
    let sharedStandaloneProtectedDotGit: string | null = null;
    if (opts.scrubMissionCreds === true) {
        const wtRaw = opts.confinedWorktreeRoot?.trim();
        if (!wtRaw || !isAbsolute(wtRaw) || !existsFn(wtRaw) || !rwGuard(wtRaw)) {
            return null;
        }
        const wtReal = strictRealpath(wtRaw, realFn);
        if (!wtReal) return null;
        if (cwd && (!cwdExists || !isPathInsideOrEqual(safeRealpath(cwd, realFn), wtReal))) {
            return null;
        }
        // Mask the member's parent userRoot/workspaceRoot so sibling repos and personal SSH keys stay hidden.
        if (verifiedUserRoot && verifiedUserRoot !== wtReal && !isPathInsideOrEqual(verifiedUserRoot, wtReal)) {
            addTmpfsMask(verifiedUserRoot);
        }
        if (verifiedWorkspaceRoot && verifiedWorkspaceRoot !== wtReal && !isPathInsideOrEqual(verifiedWorkspaceRoot, wtReal)) {
            addTmpfsMask(verifiedWorkspaceRoot);
        }
        rwMounts.add(wtReal);

        // Protect `.git` strictly read-only:
        // - Standalone repo: overlay `.git` directory RO after binding `wtReal` RW.
        // - Linked worktree: ALWAYS overlay the `.git` pointer file RO after binding `wtReal` RW so
        //   sandboxed code cannot rewrite `gitdir:` to an attacker-controlled directory, AND verify
        //   bidirectional `<commonDir>/worktrees/<name>/gitdir -> <wtReal>/.git` before binding `commonDir` RO.
        const dotGitPath = join(wtReal, '.git');
        const readFileFn = opts.fsProbe?.readFileSync ?? ((p: string, enc: BufferEncoding) => readFileSync(p, enc));
        if (existsFn(dotGitPath)) {
            try {
                const st = lstatFn(dotGitPath);
                if (!st.isSymbolicLink() && st.isDirectory()) {
                    if (opts.protectDotGit !== false) {
                        const realDotGit = strictRealpath(dotGitPath, realFn);
                        if (realDotGit && isPathInsideOrEqual(realDotGit, wtReal)) {
                            sharedStandaloneProtectedDotGit = realDotGit;
                        }
                    }
                } else if (!st.isSymbolicLink()) {
                    const realDotGitFile = strictRealpath(dotGitPath, realFn);
                    if (opts.protectDotGit !== false && realDotGitFile && isPathInsideOrEqual(realDotGitFile, wtReal)) {
                        sharedStandaloneProtectedDotGit = realDotGitFile;
                    }
                    const rawPtr = readFileFn(dotGitPath, 'utf8');
                    const m = /^gitdir:\s*(.+)$/m.exec(rawPtr);
                    if (m?.[1]?.trim() && realDotGitFile) {
                        const gitDirCandidate = resolve(wtReal, m[1].trim());
                        if (existsFn(gitDirCandidate) && !lstatFn(gitDirCandidate).isSymbolicLink()) {
                            const realGitDir = strictRealpath(gitDirCandidate, realFn);
                            if (realGitDir && basename(dirname(realGitDir)) === 'worktrees') {
                                const backPtrPath = join(realGitDir, 'gitdir');
                                let backLinkValid = false;
                                if (existsFn(backPtrPath) && !lstatFn(backPtrPath).isSymbolicLink()) {
                                    const backRaw = readFileFn(backPtrPath, 'utf8').trim();
                                    const backTarget = backRaw ? strictRealpath(resolve(realGitDir, backRaw), realFn) : null;
                                    backLinkValid = backTarget === realDotGitFile;
                                }
                                const commonDir = dirname(dirname(realGitDir));
                                if (
                                    backLinkValid
                                    && basename(commonDir) === '.git'
                                    && existsFn(commonDir)
                                    && !lstatFn(commonDir).isSymbolicLink()
                                    && isInsideMemberAllowedRwRoots(commonDir)
                                ) {
                                    roMounts.add(commonDir);
                                }
                            }
                        }
                    }
                }
            } catch {
                // Ignore unreadable .git pointer
            }
        }
    } else {
        for (const candidate of rwCandidates) {
            addIfExists(rwMounts, candidate, existsFn, realFn, { alsoBindRealpath: false, guard: rwGuard });
        }
    }

    // Codex-only: when `<CODEX_HOME>/auth.json` is a symlink to the host's `auth.json`
    // (cross-filesystem fallback when hardlink wasn't possible), bind ONLY that single
    // `auth.json` file read-write so single-use OAuth refresh tokens can be persisted
    // back cleanly without leaving the host holding a spent token. Non-Codex sessions
    // never receive access to host `.codex/auth.json`.
    const allowCodexAuthBind = opts.engine === 'codex' || opts.engine === undefined;
    const codexHome = env.CODEX_HOME?.trim();
    if (allowCodexAuthBind && codexHome && isAbsolute(codexHome)) {
        const resolvedCodexHome = resolve(codexHome);
        const codexHomeReal = strictRealpath(resolvedCodexHome, realFn);
        let codexHomeIsSymlink = true;
        try {
            codexHomeIsSymlink = lstatFn(resolvedCodexHome).isSymbolicLink();
        } catch {
            codexHomeIsSymlink = true;
        }
        if (!codexHomeIsSymlink && codexHomeReal && isInsideMemberAllowedRwRoots(codexHomeReal)) {
            const authLink = join(resolvedCodexHome, 'auth.json');
            const expectedHostAuth = safeRealpath(join(hostHome, '.codex', 'auth.json'), realFn);
            try {
                if (existsFn(authLink) && lstatFn(authLink).isSymbolicLink()) {
                    const authTarget = strictRealpath(authLink, realFn);
                    if (authTarget && basename(authTarget) === 'auth.json' && authTarget === expectedHostAuth && existsFn(authTarget)) {
                        rwMounts.add(authTarget);
                    }
                }
            } catch {
                // Ignore unreadable link
            }
        }
    }

    // Antigravity-only: when `/run/user` is masked and `DBUS_SESSION_BUS_ADDRESS` points to
    // `/run/user/<uid>/bus`, re-bind ONLY that single D-Bus socket file so GNOME Keyring works on Linux.
    if (opts.engine === 'agy') {
        const dbusSocketPath = resolveAgyDbusSocketPath(env);
        if (dbusSocketPath && existsFn(dbusSocketPath)) {
            try {
                if (!lstatFn(dbusSocketPath).isSymbolicLink() && strictRealpath(dbusSocketPath, realFn) === dbusSocketPath) {
                    rwMounts.add(dbusSocketPath);
                }
            } catch {
                // Ignore unreadable socket
            }
        }
    }

    // Inspect managed plugin symlinks inside this member's agy-home (if present) and
    // ONLY expose targets strictly inside explicitly allowed host read-only plugin/extension roots.
    const allowedPluginRoots: string[] = [];
    for (const rel of HOST_ALLOWED_PLUGIN_RO_REL_ROOTS) {
        const rootPath = resolve(join(hostHome, rel));
        if (!existsFn(rootPath)) continue;
        try {
            if (lstatFn(rootPath).isSymbolicLink()) continue;
        } catch {
            continue;
        }
        const realPluginRoot = strictRealpath(rootPath, realFn);
        if (realPluginRoot && isPathInsideOrEqual(realPluginRoot, hostHome) && isSafeRoPath(realPluginRoot)) {
            allowedPluginRoots.push(realPluginRoot);
        }
    }
    for (const extraRoot of opts.allowedPluginRoots ?? []) {
        if (!extraRoot || !isAbsolute(extraRoot)) continue;
        const realExtra = strictRealpath(extraRoot, realFn);
        if (realExtra && existsFn(realExtra) && isSafeRoPath(realExtra)) {
            allowedPluginRoots.push(realExtra);
        }
    }

    const memberHome = env.HOME?.trim();
    if (opts.scrubMissionCreds !== true && memberHome && isAbsolute(memberHome)) {
        const resolvedMemberHome = resolve(memberHome);
        const memberHomeReal = strictRealpath(resolvedMemberHome, realFn);
        let memberHomeIsSymlink = true;
        try {
            memberHomeIsSymlink = lstatFn(resolvedMemberHome).isSymbolicLink();
        } catch {
            memberHomeIsSymlink = true;
        }
        if (!memberHomeIsSymlink && memberHomeReal && memberHomeReal !== hostHome && isInsideMemberAllowedRwRoots(memberHomeReal)) {
            const pluginsDir = join(resolvedMemberHome, '.gemini', 'config', 'plugins');
            if (existsFn(pluginsDir)) {
                try {
                    if (!lstatFn(pluginsDir).isSymbolicLink()) {
                        for (const name of readdirFn(pluginsDir)) {
                            const entryPath = join(pluginsDir, name);
                            try {
                                if (lstatFn(entryPath).isSymbolicLink()) {
                                    const target = strictRealpath(entryPath, realFn);
                                    if (
                                        target
                                        && existsFn(target)
                                        && isSafeRoPath(target)
                                        && allowedPluginRoots.some((root) => isPathInsideOrEqual(target, root) && target !== root)
                                    ) {
                                        roMounts.add(target);
                                    }
                                }
                            } catch {
                                // Ignore broken link
                            }
                        }
                    }
                } catch {
                    // Ignore unreadable dir
                }
            }
        }
    }

    // Remove any RO entry that is identical to an RW entry (RW takes precedence).
    for (const rw of rwMounts) {
        roMounts.delete(rw);
    }

    // Validate optional narrow read-only plan/artifact subdirectories belonging strictly to this
    // member's isolated profile. Overlaid `--ro-bind` AFTER `prunedRw` so read helpers never gain
    // access to sibling credentials (`oauth_creds.json`, `mcp_config.json`, `.credentials.json`).
    const verifiedMemberPlanRoMounts: string[] = [];
    if (
        opts.scrubMissionCreds !== true
        && memberAccountId
        && opts.extraReadOnlyMemberPlanRoots
        && opts.extraReadOnlyMemberPlanRoots.length > 0
    ) {
        const profilesRootRaw = join(lmcHomeDir, 'shared-profiles');
        const profileDirRaw = join(profilesRootRaw, memberAccountId);
        let profileDirSafe = false;
        let canonicalProfileDir: string | null = null;
        try {
            const canonicalProfilesRoot = existsFn(profilesRootRaw) ? strictRealpath(profilesRootRaw, realFn) : null;
            if (canonicalProfilesRoot && existsFn(profileDirRaw) && !lstatFn(profileDirRaw).isSymbolicLink()) {
                canonicalProfileDir = strictRealpath(profileDirRaw, realFn);
                profileDirSafe = Boolean(
                    canonicalProfileDir
                    && canonicalProfileDir !== canonicalProfilesRoot
                    && isPathInsideOrEqual(canonicalProfileDir, canonicalProfilesRoot),
                );
            }
        } catch {
            profileDirSafe = false;
        }
        if (profileDirSafe && canonicalProfileDir) {
            for (const rawCandidate of opts.extraReadOnlyMemberPlanRoots) {
                const trimmed = rawCandidate?.trim();
                if (!trimmed || !isAbsolute(trimmed)) continue;
                const normCandidate = resolve(trimmed);
                if (!existsFn(normCandidate)) continue;
                let matchedRel: string | null = null;
                for (const relSub of ALLOWED_SHARED_MEMBER_PLAN_REL_PATHS) {
                    const expectedPath = resolve(join(canonicalProfileDir, relSub));
                    if (normCandidate === expectedPath) {
                        matchedRel = relSub;
                        break;
                    }
                }
                if (!matchedRel) continue;
                // Verify every intermediate segment from profile root down to the plan subdir is a non-symlink directory.
                let cur = canonicalProfileDir;
                let segmentsSafe = true;
                for (const seg of matchedRel.split('/')) {
                    cur = join(cur, seg);
                    try {
                        const st = lstatFn(cur);
                        if (st.isSymbolicLink() || !st.isDirectory()) {
                            segmentsSafe = false;
                            break;
                        }
                    } catch {
                        segmentsSafe = false;
                        break;
                    }
                }
                if (!segmentsSafe) continue;
                const realPlanDir = strictRealpath(normCandidate, realFn);
                if (
                    realPlanDir
                    && realPlanDir === normCandidate
                    && isPathInsideOrEqual(realPlanDir, canonicalProfileDir)
                    && !verifiedMemberPlanRoMounts.includes(realPlanDir)
                ) {
                    verifiedMemberPlanRoMounts.push(realPlanDir);
                }
            }
        }
    }

    // Prune redundant child RW mounts already covered by an existing RW ancestor
    // (unless a deeper tmpfs mask sits strictly between ancestor and child).
    const sortedRw = sortPathsByDepth(rwMounts);
    const prunedRw: string[] = [];
    for (const candidate of sortedRw) {
        const coveredByAncestor = prunedRw.some((ancestor) => {
            if (!isPathInsideOrEqual(candidate, ancestor)) return false;
            for (const mask of tmpfsMasks) {
                if (mask !== ancestor && isPathInsideOrEqual(mask, ancestor) && isPathInsideOrEqual(candidate, mask)) {
                    return false;
                }
            }
            return true;
        });
        if (!coveredByAncestor) {
            prunedRw.push(candidate);
        }
    }

    // Verify resolved command paths are not masked behind a tmpfs without a covering bind.
    let commandMaskedPath: string | undefined;
    for (const checkPath of [cmdLogical, cmdReal]) {
        if (checkPath && !isPathVisibleUnderMounts(checkPath, tmpfsMasks, roMounts, prunedRw)) {
            commandMaskedPath = checkPath;
            break;
        }
    }

    // Resolve isolated per-member `/tmp` bind target: strictly a non-symlink directory inside `userRoot`
    // (falling back to an ephemeral `--tmpfs /tmp`, NEVER binding host `/tmp`).
    // In `scrubMissionCreds` mode, always use ephemeral `--tmpfs /tmp`.
    let memberTmpBindDir: string | null = null;
    const rawTmpDir = opts.scrubMissionCreds === true ? undefined : env.TMPDIR?.trim();
    const tmpOwnerRoot = verifiedUserRoot ?? verifiedWorkspaceRoot;
    if (rawTmpDir && isAbsolute(rawTmpDir) && tmpOwnerRoot) {
        const normalizedTmp = resolve(rawTmpDir);
        if (existsFn(normalizedTmp)) {
            try {
                const st = lstatFn(normalizedTmp);
                if (!st.isSymbolicLink() && st.isDirectory()) {
                    const realTmp = strictRealpath(normalizedTmp, realFn);
                    if (realTmp && isPathInsideOrEqual(realTmp, tmpOwnerRoot)) {
                        memberTmpBindDir = realTmp;
                    }
                }
            } catch {
                // Fall back to --tmpfs /tmp
            }
        }
    }

    // Create the member's SSH ControlPath directory (`/tmp/yc-<12hex>`) strictly inside the
    // bwrap mount namespace (no host-side mkdir/symlink race) so `ssh` inside bwrap never fails
    // with `unix_listener: cannot bind to path /tmp/yc-...: ENOENT`, even with ephemeral `/tmp`.
    const sandboxControlSocketDir =
        opts.scrubMissionCreds !== true && memberAccountId
            ? resolvePosixControlSocketDir(memberAccountId, 'linux')
            : null;

    // 4. Assemble final bwrap invocation.
    const bwrapArgs: string[] = [
        '--ro-bind', '/', '/',
        '--dev', '/dev',
        '--tmpfs', '/dev/shm',
        '--proc', '/proc',
        ...(memberTmpBindDir ? ['--bind', memberTmpBindDir, '/tmp'] : ['--tmpfs', '/tmp']),
        ...(sandboxControlSocketDir ? ['--dir', sandboxControlSocketDir] : []),
        '--die-with-parent',
        // Always isolate PID namespace (hides host/sibling `/proc/<pid>` and atomically reaps
        // child trees on exit), including for interactive PTY terminals.
        '--unshare-pid',
    ];
    if (!opts.attachTty) {
        // Detach controlling session for non-PTY processes.
        bwrapArgs.push('--new-session');
    }
    if (opts.unshareNet === true) {
        bwrapArgs.push('--unshare-net');
    }
    const unsetVars = new Set<string>(SANDBOX_SCRUBBED_ENV_VARS);
    if (opts.scrubMissionCreds === true) {
        for (const v of MISSION_SCRUBBED_ENV_VARS) unsetVars.add(v);
        for (const key of Object.keys(env)) {
            if (isMissionScrubbedEnvKey(key)) unsetVars.add(key);
        }
    }
    for (const varName of unsetVars) {
        bwrapArgs.push('--unsetenv', varName);
    }

    for (const maskDir of sortPathsByDepth(tmpfsMasks)) {
        bwrapArgs.push('--tmpfs', maskDir);
    }
    for (const roPath of sortPathsByDepth(roMounts)) {
        bwrapArgs.push('--ro-bind', roPath, roPath);
    }
    for (const rwPath of prunedRw) {
        bwrapArgs.push('--bind', rwPath, rwPath);
    }
    for (const planRoPath of sortPathsByDepth(verifiedMemberPlanRoMounts)) {
        bwrapArgs.push('--ro-bind', planRoPath, planRoPath);
    }
    if (sharedReadOnlySshBinDir) {
        bwrapArgs.push('--ro-bind', sharedReadOnlySshBinDir, sharedReadOnlySshBinDir);
        // Inject member's `.ssh/bin` wrapper directory ONLY inside the bwrap child's PATH
        // (never in the unsandboxed host session process's PATH).
        const basePath = (env.PATH ?? process.env.PATH ?? '/usr/bin:/bin')
            .split(':')
            .filter((seg) => seg && resolve(seg) !== sharedReadOnlySshBinDir);
        bwrapArgs.push('--setenv', 'PATH', [sharedReadOnlySshBinDir, ...basePath].join(':'));
    }
    if (sharedStandaloneProtectedDotGit) {
        bwrapArgs.push('--ro-bind', sharedStandaloneProtectedDotGit, sharedStandaloneProtectedDotGit);
    }
    if (cwdExists && cwd && isInsideMemberAllowedRwRoots(safeRealpath(cwd, realFn))) {
        bwrapArgs.push('--chdir', cwd);
    }

    // Rewrite only generated Claude settings when the member /tmp bind was
    // actually accepted. Fallback launches and user-supplied paths stay intact.
    const childArgs = [...args];
    if (opts.engine === 'claude' && memberTmpBindDir && rawTmpDir) {
        const hooksDir = resolve(rawTmpDir, 'lmc-hooks');
        for (let i = 0; i < childArgs.length; i++) {
            const arg = childArgs[i];
            if (arg === '--') break;
            const prefix = arg.startsWith('--settings=') ? '--settings=' : '';
            if (!prefix && childArgs[i - 1] !== '--settings') continue;
            const path = arg.slice(prefix.length);
            if (dirname(path) === hooksDir && /^session-hook-[a-f0-9-]+\.json$/i.test(basename(path))) {
                childArgs[i] = `${prefix}/tmp/lmc-hooks/${basename(path)}`;
            }
        }
    }
    bwrapArgs.push('--', command, ...childArgs);
    return { bwrapArgs, commandMaskedPath };
}

/**
 * Pure builder for `bwrap` CLI arguments isolating a Linux shared-member session.
 * Returns `null` when the session is not a shared session, platform is not Linux,
 * sandbox mode is `off`, or workspace paths fail safety invariants.
 */
export function buildSharedLinuxSandboxArgs(
    command: string,
    args: readonly string[],
    opts: SharedLinuxSandboxOptions = {},
): string[] | null {
    return buildSharedLinuxSandboxLayout(command, args, opts)?.bwrapArgs ?? null;
}

/**
 * Wraps a child command in `bwrap` when running a shared-member session on Linux.
 * - Owner sessions, macOS, and Windows always pass through unchanged.
 * - Default mode (`auto`) probes `bwrap` once and transparently falls back if unavailable
 *   or if the launched executable would be hidden by a tmpfs mask.
 * - Strict mode (`bwrap`) throws if `bwrap` is unavailable or the executable is masked.
 */
export function wrapCommandForSharedLinuxSandbox(
    command: string,
    args: readonly string[],
    opts: SharedLinuxSandboxOptions = {},
): WrappedSandboxCommand {
    const platform = opts.platform ?? process.platform;
    if (process.env.LMC_SPECIALIST_ISOLATED === '1' && (platform !== 'linux' || !isSharedSessionEnv(opts.env ?? process.env))) {
        throw new Error('Missing specialist sandbox context');
    }
    if (platform !== 'linux') {
        return { command, args: [...args], sandboxed: false, reason: 'non_linux' };
    }
    const env = opts.env ?? process.env;
    const mode = resolveSharedLinuxSandboxMode(env);
    if (mode === 'off') {
        return { command, args: [...args], sandboxed: false, reason: 'disabled' };
    }
    if (!isSharedSessionEnv(env)) {
        return { command, args: [...args], sandboxed: false, reason: 'not_shared_session' };
    }

    const bwrapBin = resolveTrustedBwrapBinary(opts.bwrapBin);
    if (!bwrapBin) {
        if (mode === 'bwrap') {
            throw new Error(
                'Shared Linux sandbox required (LMC_SHARED_LINUX_SANDBOX=bwrap) but no trusted root-owned system bubblewrap (bwrap) binary was found.',
            );
        }
        if (!loggedNoTrustedBwrapOnce) {
            loggedNoTrustedBwrapOnce = true;
            logger.warn('[linuxSandbox] No trusted root-owned system bubblewrap (bwrap) binary found in fixed system paths; falling back to env-level shared isolation');
        }
        return { command, args: [...args], sandboxed: false, reason: 'bwrap_unavailable' };
    }
    const layout = buildSharedLinuxSandboxLayout(command, args, opts);
    if (!layout) {
        if (mode === 'bwrap') {
            throw new Error(
                'Shared Linux sandbox required (LMC_SHARED_LINUX_SANDBOX=bwrap) but host home or shared workspace layout is not eligible for bwrap isolation.',
            );
        }
        return { command, args: [...args], sandboxed: false, reason: 'not_applicable' };
    }

    if (layout.commandMaskedPath) {
        if (mode === 'bwrap') {
            throw new Error(
                `Shared Linux sandbox required (LMC_SHARED_LINUX_SANDBOX=bwrap) but executable path is masked inside sandbox: ${layout.commandMaskedPath}`,
            );
        }
        if (!loggedCommandMaskedOnce) {
            loggedCommandMaskedOnce = true;
            logger.warn(`[linuxSandbox] Executable ${layout.commandMaskedPath} would be masked inside bwrap; falling back to env-level isolation`);
        }
        return { command, args: [...args], sandboxed: false, reason: 'command_masked' };
    }

    const probe = opts.unshareNet === true
        ? (opts.probeNetAvailable ?? probeBwrapNetAvailable)
        : (opts.probeAvailable ?? probeBwrapAvailable);
    if (!probe(bwrapBin)) {
        if (mode === 'bwrap') {
            throw new Error(
                'Shared Linux sandbox required (LMC_SHARED_LINUX_SANDBOX=bwrap) but bubblewrap (bwrap) self-test failed on this host.',
            );
        }
        if (!loggedFallbackOnce) {
            loggedFallbackOnce = true;
            logger.info('[linuxSandbox] bwrap unavailable on this host; falling back to env-level shared isolation');
        }
        return { command, args: [...args], sandboxed: false, reason: 'bwrap_unavailable' };
    }

    return {
        command: bwrapBin,
        args: layout.bwrapArgs,
        sandboxed: true,
    };
}

/**
 * Convenience predicate used before registering custom spawn wrappers (e.g. Claude SDK
 * `spawnClaudeCodeProcess`) so non-Linux and owner sessions keep the untouched built-in transport.
 */
export function shouldEnableSharedLinuxSandbox(
    env: NodeJS.ProcessEnv = process.env,
    opts: Pick<SharedLinuxSandboxOptions, 'platform' | 'bwrapBin' | 'probeAvailable' | 'fsProbe'> = {},
): boolean {
    const platform = opts.platform ?? process.platform;
    if (process.env.LMC_SPECIALIST_ISOLATED === '1' && (platform !== 'linux' || !isSharedSessionEnv(env))) {
        throw new Error('Missing specialist sandbox context');
    }
    if (platform !== 'linux') return false;
    const mode = resolveSharedLinuxSandboxMode(env);
    if (mode === 'off') return false;
    if (!isSharedSessionEnv(env)) return false;
    const existsFn = opts.fsProbe?.existsSync ?? existsSync;
    const primaryRoot = env.LMC_SHARED_WORKSPACE_ROOT?.trim() || env.LMC_SHARED_USER_ROOT?.trim();
    if (!primaryRoot || !existsFn(resolve(primaryRoot))) {
        if (process.env.LMC_SPECIALIST_ISOLATED === '1') throw new Error('Missing specialist workspace');
        return false;
    }
    const bwrapBin = resolveTrustedBwrapBinary(opts.bwrapBin);
    if (!bwrapBin) {
        if (mode === 'bwrap') {
            throw new Error(
                'Shared Linux sandbox required (LMC_SHARED_LINUX_SANDBOX=bwrap) but no trusted root-owned system bubblewrap (bwrap) binary was found.',
            );
        }
        return false;
    }
    const probe = opts.probeAvailable ?? probeBwrapAvailable;
    const ok = probe(bwrapBin);
    if (!ok && mode === 'bwrap') {
        throw new Error(
            'Shared Linux sandbox required (LMC_SHARED_LINUX_SANDBOX=bwrap) but bubblewrap (bwrap) self-test failed on this host.',
        );
    }
    return ok;
}

/**
 * Wraps a Node `spawn` function so Linux shared-member child processes automatically
 * run inside `bwrap`, while non-Linux and owner calls pass through untouched.
 */
export function createSharedLinuxSandboxSpawn(
    baseSpawn: (...args: any[]) => any,
    defaultOpts?: Pick<SharedLinuxSandboxOptions, 'engine'>,
): typeof import('node:child_process').spawn {
    return ((command: string, argsOrOpts?: unknown, maybeOpts?: unknown) => {
        if (Array.isArray(argsOrOpts)) {
            const options = (maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {}) as NodeSpawnOptions;
            const cwd = typeof options.cwd === 'string' ? options.cwd : undefined;
            const rawEnv = options.env ?? process.env;
            const wrapped = wrapCommandForSharedLinuxSandbox(command, argsOrOpts as string[], {
                ...defaultOpts,
                cwd,
                env: rawEnv,
            });
            const spawnCmd = !wrapped.sandboxed && isSharedSessionEnv(rawEnv) && rawEnv.LMC_USER_SSH_BIN_DIR
                ? resolveExecutableFromCleanPath(wrapped.command, rawEnv)
                : wrapped.command;
            const finalOpts = wrapped.sandboxed
                ? { ...options, env: scrubSharedSandboxEnv(rawEnv) }
                : (isSharedSessionEnv(rawEnv) && rawEnv.LMC_USER_SSH_BIN_DIR
                    ? { ...options, env: buildSharedChildSshPathEnv(rawEnv) }
                    : options);
            return baseSpawn(spawnCmd, wrapped.args, finalOpts);
        }
        const options = (argsOrOpts && typeof argsOrOpts === 'object' ? argsOrOpts : {}) as NodeSpawnOptions;
        const cwd = typeof options.cwd === 'string' ? options.cwd : undefined;
        const rawEnv = options.env ?? process.env;
        const wrapped = wrapCommandForSharedLinuxSandbox(command, [], {
            ...defaultOpts,
            cwd,
            env: rawEnv,
        });
        const spawnCmd = !wrapped.sandboxed && isSharedSessionEnv(rawEnv) && rawEnv.LMC_USER_SSH_BIN_DIR
            ? resolveExecutableFromCleanPath(wrapped.command, rawEnv)
            : wrapped.command;
        return wrapped.sandboxed
            ? baseSpawn(wrapped.command, wrapped.args, { ...options, env: scrubSharedSandboxEnv(rawEnv) })
            : (isSharedSessionEnv(rawEnv) && rawEnv.LMC_USER_SSH_BIN_DIR
                ? baseSpawn(spawnCmd, [], { ...options, env: buildSharedChildSshPathEnv(rawEnv) })
                : baseSpawn(command, options));
    }) as typeof import('node:child_process').spawn;
}

// ============================================================================
// Phase B0-2: Linux Owner-Host Tier-A bwrap Sandbox & Mission Isolation Probe
// ============================================================================

export interface MissionLinuxSandboxOptions extends Omit<SharedLinuxSandboxOptions, 'engine' | 'scrubMissionCreds'> {
    /** Canonical confined repository or worktree root exposed RW inside the sandbox. */
    worktreeRoot: string;
    /** Default `true`: enables `--unshare-net` for hooks, acceptance commands, and unattended setup. */
    unshareNet?: boolean;
    /** Default `true`: keeps standalone `.git` or linked `gitCommonDir` strictly read-only so hooks cannot tamper with `.git/hooks` or `.git/config`. */
    protectDotGit?: boolean;
    /** Optional dedicated non-symlink temp directory to bind at `/tmp`; defaults to ephemeral `--tmpfs /tmp`. */
    isolatedTmpDir?: string;
    /** When `true`, refuses execution instead of falling back to Tier-B process/env isolation when bwrap is unavailable. */
    requireSandbox?: boolean;
}

/**
 * Probes the live host's genuine Mission isolation tier for server attestation
 * (`hostAttestedIsolationTier`). Verifies not only `bwrap` execution but also that a real
 * sandbox layout can actually be constructed for the current host home / worktree
 * (e.g., never attests Tier A when running as root `/root` or with an invalid layout).
 */
export function probeMissionLinuxSandboxTier(
    opts: Pick<
        SharedLinuxSandboxOptions,
        'env' | 'platform' | 'bwrapBin' | 'hostHomeDir' | 'lmcHomeDir' | 'fsProbe' | 'probeAvailable' | 'probeNetAvailable'
    > & {
        worktreeRoot?: string;
        requireNetIsolation?: boolean;
    } = {},
): MissionIsolationTier {
    const platform = opts.platform ?? process.platform;
    if (platform !== 'linux') return 'tier_b_process_env';
    const env = opts.env ?? process.env;
    const bwrapBin = resolveTrustedBwrapBinary(opts.bwrapBin);
    if (!bwrapBin) return 'tier_b_process_env';
    const probeBase = opts.probeAvailable ?? probeBwrapAvailable;
    const probeNet = opts.probeNetAvailable ?? probeBwrapNetAvailable;
    const ok = probeBase(bwrapBin) && (opts.requireNetIsolation === false || probeNet(bwrapBin));
    if (!ok) return 'tier_b_process_env';

    const realFn = opts.fsProbe?.realpathSync ?? realpathSync;
    const hostHome = safeRealpath(resolve(opts.hostHomeDir ?? os.homedir()), realFn);
    if (!hostHome || hostHome === '/' || PROTECTED_TOP_DIRS.has(hostHome)) {
        return 'tier_b_process_env';
    }

    if (isSharedSessionEnv(env)) {
        if (resolveSharedLinuxSandboxMode(env) === 'off') return 'tier_b_process_env';
        if (opts.worktreeRoot) {
            const layout = buildSharedLinuxSandboxLayout('true', [], {
                ...opts,
                cwd: opts.worktreeRoot,
                confinedWorktreeRoot: opts.worktreeRoot,
                engine: 'mission',
                unshareNet: opts.requireNetIsolation !== false,
                scrubMissionCreds: true,
            });
            if (!layout || layout.commandMaskedPath) return 'tier_b_process_env';
        }
        return 'shared_linux_bwrap';
    }

    if (opts.worktreeRoot) {
        const layout = buildMissionOwnerLinuxSandboxLayout('true', [], {
            ...opts,
            worktreeRoot: opts.worktreeRoot,
            unshareNet: opts.requireNetIsolation !== false,
        });
        if (!layout || layout.commandMaskedPath) return 'tier_b_process_env';
    }
    return 'tier_a_linux_bwrap';
}

function buildMissionOwnerLinuxSandboxLayout(
    command: string,
    args: readonly string[],
    opts: MissionLinuxSandboxOptions,
): BuiltSandboxLayout | null {
    const platform = opts.platform ?? process.platform;
    if (platform !== 'linux') return null;

    const env = opts.env ?? process.env;
    const existsFn = opts.fsProbe?.existsSync ?? existsSync;
    const lstatFn = opts.fsProbe?.lstatSync ?? lstatSync;
    const realFn = opts.fsProbe?.realpathSync ?? realpathSync;
    const readFileFn = opts.fsProbe?.readFileSync ?? ((p: string, enc: BufferEncoding) => readFileSync(p, enc));

    const hostHomeRaw = resolve(opts.hostHomeDir ?? os.homedir());
    const hostHome = safeRealpath(hostHomeRaw, realFn);
    if (!hostHome || hostHome === '/' || PROTECTED_TOP_DIRS.has(hostHome)) return null;

    const lmcHomeRaw = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const lmcHomeDir = safeRealpath(lmcHomeRaw, realFn);

    const worktreeRaw = opts.worktreeRoot?.trim();
    if (!worktreeRaw || !isAbsolute(worktreeRaw) || !existsFn(worktreeRaw)) return null;
    try {
        const wtSt = lstatFn(resolve(worktreeRaw));
        if (wtSt.isSymbolicLink() || !wtSt.isDirectory()) return null;
    } catch {
        return null;
    }
    const realWorktree = strictRealpath(worktreeRaw, realFn);
    if (!realWorktree || realWorktree === '/' || PROTECTED_TOP_DIRS.has(realWorktree)) return null;
    if (realWorktree === hostHome || realWorktree === lmcHomeDir) return null;
    if (isPathInsideOrEqual(hostHome, realWorktree) || isPathInsideOrEqual(lmcHomeDir, realWorktree)) return null;
    if (isSensitiveHostPath(realWorktree, hostHome, lmcHomeDir)) return null;

    const cwd = opts.cwd ? resolve(opts.cwd) : realWorktree;
    if (!existsFn(cwd)) return null;
    const realCwd = strictRealpath(cwd, realFn);
    if (!realCwd || !isPathInsideOrEqual(realCwd, realWorktree)) return null;

    // 1. Mask host $HOME, external lmcHomeDir, and `/run` (`/var/run`) so host credentials and
    // Unix sockets (`/run/docker.sock`, `/run/containerd/*`, `/run/user/*`) are completely invisible.
    const tmpfsMasks = new Set<string>();
    const addTmpfsMask = (dirPath: string) => {
        try {
            if (!existsFn(dirPath)) return;
            const st = lstatFn(dirPath);
            if (st.isSymbolicLink() || !st.isDirectory()) return;
            tmpfsMasks.add(dirPath);
        } catch {
            // Skip unreadable path
        }
    };
    addTmpfsMask(hostHome);
    if (hostHomeRaw !== hostHome) addTmpfsMask(hostHomeRaw);
    if (!isPathInsideOrEqual(lmcHomeDir, hostHome) && isDedicatedMaskDir(lmcHomeDir, realWorktree)) {
        addTmpfsMask(lmcHomeDir);
    }
    addTmpfsMask('/run');
    addTmpfsMask('/var/run');
    if (!tmpfsMasks.has('/run')) {
        addTmpfsMask('/run/user');
    }

    // 2. Collect strictly safe read-only host toolchains, runtime releases, and command paths.
    const roMounts = new Set<string>();
    const isSafeRoPath = (p: string) => {
        const rp = strictRealpath(p, realFn);
        if (!rp) return false;
        if (isSensitiveHostPath(rp, hostHome, lmcHomeDir)) return false;
        if (isPathInsideOrEqual(rp, join(lmcHomeDir, 'shared-profiles'))) return false;
        if (isPathInsideOrEqual(rp, join(lmcHomeDir, 'shared-accounts'))) return false;
        return true;
    };

    // Preserve DNS resolution on systemd-resolved Linux hosts where `/etc/resolv.conf`
    // symlinks into `/run/systemd/resolve/(stub-)resolv.conf`, ONLY when network is enabled.
    if (opts.unshareNet !== true && existsFn('/etc/resolv.conf')) {
        try {
            if (lstatFn('/etc/resolv.conf').isSymbolicLink()) {
                const realResolv = strictRealpath('/etc/resolv.conf', realFn);
                if (
                    realResolv
                    && (realResolv.startsWith('/run/systemd/resolve/') || realResolv.startsWith('/run/NetworkManager/'))
                    && (basename(realResolv) === 'resolv.conf' || basename(realResolv) === 'stub-resolv.conf')
                    && existsFn(realResolv)
                ) {
                    roMounts.add(realResolv);
                }
            }
        } catch {
            // Ignore unreadable resolv.conf
        }
    }

    // Preserve NixOS `/run/current-system` read-only if present so system binaries stay reachable
    // while `/run/docker.sock` and `/run/user` remain masked.
    if (existsFn('/run/current-system')) {
        roMounts.add('/run/current-system');
    }

    for (const rel of HOST_TOOLCHAIN_RO_REL_PATHS) {
        const toolchainPath = join(hostHome, rel);
        const toolchainGuard = rel === '.local/bin'
            ? (p: string) => {
                const rp = strictRealpath(p, realFn);
                if (!rp) return false;
                if (isSensitiveHostPath(rp, hostHome, lmcHomeDir, { allowExplicitToolchainRel: '.local/bin' })) return false;
                return true;
            }
            : isSafeRoPath;
        addIfExists(roMounts, toolchainPath, existsFn, realFn, { guard: toolchainGuard });
    }

    const agentProjectDir = resolve(opts.projectDir ?? projectPath());
    if (
        (isPathInsideOrEqual(agentProjectDir, hostHome) || isPathInsideOrEqual(agentProjectDir, lmcHomeDir))
        && agentProjectDir !== lmcHomeDir
    ) {
        addIfExists(roMounts, agentProjectDir, existsFn, realFn);
    }
    const runtimeReleasesDir = join(lmcHomeDir, 'runtime-releases');
    if (isPathInsideOrEqual(runtimeReleasesDir, hostHome) || tmpfsMasks.has(lmcHomeDir)) {
        addIfExists(roMounts, runtimeReleasesDir, existsFn, realFn);
    }
    for (const releaseDir of collectSelectedRuntimeReleaseDirs(opts)) {
        if (isPathInsideOrEqual(releaseDir, hostHome) || isPathInsideOrEqual(releaseDir, lmcHomeDir)) {
            addIfExists(roMounts, releaseDir, existsFn, realFn, { guard: isSafeRoPath });
        }
    }

    const nodeExec = opts.nodeExecPath ?? process.execPath;
    if (nodeExec && isAbsolute(nodeExec) && isPathInsideOrEqual(safeRealpath(nodeExec, realFn), hostHome)) {
        const nodePrefixDir = dirname(dirname(safeRealpath(nodeExec, realFn)));
        if (nodePrefixDir !== hostHome && isSafeRoPath(nodePrefixDir)) {
            addIfExists(roMounts, nodePrefixDir, existsFn, realFn, { guard: isSafeRoPath });
        }
    }

    const cmdLogical = resolveCommandOnPath(command, env, existsFn);
    const cmdReal = cmdLogical ? safeRealpath(cmdLogical, realFn) : null;
    for (const cmdPath of [cmdLogical, cmdReal]) {
        if (!cmdPath) continue;
        const underMasked = [...tmpfsMasks].some((m) => isPathInsideOrEqual(cmdPath, m));
        if (!underMasked) continue;
        const nmDir = findEnclosingNodeModulesDir(cmdPath);
        if (nmDir && isSafeRoPath(nmDir)) {
            addIfExists(roMounts, nmDir, existsFn, realFn, { guard: isSafeRoPath });
        }
        const cmdDir = dirname(cmdPath);
        if (cmdDir !== hostHome && cmdDir !== lmcHomeDir && isSafeRoPath(cmdDir)) {
            addIfExists(roMounts, cmdDir, existsFn, realFn, { guard: isSafeRoPath });
        } else if (isSafeRoPath(cmdPath)) {
            addIfExists(roMounts, cmdPath, existsFn, realFn, { guard: isSafeRoPath });
        }
    }

    // Protect `.git` strictly read-only:
    // - Standalone repo: overlay `.git` directory RO after binding `realWorktree` RW.
    // - Linked worktree: ALWAYS overlay the `.git` pointer file RO after binding `realWorktree` RW so
    //   hooks cannot rewrite `gitdir:` to an attacker-controlled directory, AND verify the reverse
    //   `<commonDir>/worktrees/<name>/gitdir -> <realWorktree>/.git` link before binding `commonDir` RO.
    let standaloneProtectedDotGit: string | null = null;
    const dotGitPath = join(realWorktree, '.git');
    if (existsFn(dotGitPath)) {
        try {
            const st = lstatFn(dotGitPath);
            if (!st.isSymbolicLink() && st.isDirectory()) {
                if (opts.protectDotGit !== false) {
                    const realDotGit = strictRealpath(dotGitPath, realFn);
                    if (realDotGit && isPathInsideOrEqual(realDotGit, realWorktree)) {
                        standaloneProtectedDotGit = realDotGit;
                    }
                }
            } else if (!st.isSymbolicLink()) {
                const realDotGitFile = strictRealpath(dotGitPath, realFn);
                if (opts.protectDotGit !== false && realDotGitFile && isPathInsideOrEqual(realDotGitFile, realWorktree)) {
                    standaloneProtectedDotGit = realDotGitFile;
                }
                const rawPtr = readFileFn(dotGitPath, 'utf8');
                const m = /^gitdir:\s*(.+)$/m.exec(rawPtr);
                if (m?.[1]?.trim() && realDotGitFile) {
                    const gitDirCandidate = resolve(realWorktree, m[1].trim());
                    if (existsFn(gitDirCandidate) && !lstatFn(gitDirCandidate).isSymbolicLink()) {
                        const realGitDir = strictRealpath(gitDirCandidate, realFn);
                        if (realGitDir && basename(dirname(realGitDir)) === 'worktrees') {
                            const backPtrPath = join(realGitDir, 'gitdir');
                            let backLinkValid = false;
                            if (existsFn(backPtrPath) && !lstatFn(backPtrPath).isSymbolicLink()) {
                                const backRaw = readFileFn(backPtrPath, 'utf8').trim();
                                const backTarget = backRaw ? strictRealpath(resolve(realGitDir, backRaw), realFn) : null;
                                backLinkValid = backTarget === realDotGitFile;
                            }
                            const commonDir = dirname(dirname(realGitDir));
                            if (
                                backLinkValid
                                && basename(commonDir) === '.git'
                                && existsFn(commonDir)
                                && !lstatFn(commonDir).isSymbolicLink()
                                && !isSensitiveHostPath(commonDir, hostHome, lmcHomeDir)
                                && commonDir !== hostHome
                                && commonDir !== lmcHomeDir
                            ) {
                                roMounts.add(commonDir);
                            }
                        }
                    }
                }
            }
        } catch {
            // Ignore unreadable .git pointer
        }
    }

    // 3. Strictly confine RW access to the canonical worktreeRoot (and optional isolatedTmpDir).
    const rwMounts = [realWorktree];
    roMounts.delete(realWorktree);

    let tmpBindDir: string | null = null;
    if (opts.isolatedTmpDir?.trim() && isAbsolute(opts.isolatedTmpDir.trim()) && existsFn(opts.isolatedTmpDir.trim())) {
        const normTmp = resolve(opts.isolatedTmpDir.trim());
        try {
            const st = lstatFn(normTmp);
            if (!st.isSymbolicLink() && st.isDirectory()) {
                const realTmp = strictRealpath(normTmp, realFn);
                if (
                    realTmp
                    && realTmp !== '/tmp'
                    && realTmp !== hostHome
                    && realTmp !== lmcHomeDir
                    && !isSensitiveHostPath(realTmp, hostHome, lmcHomeDir)
                ) {
                    tmpBindDir = realTmp;
                }
            }
        } catch {
            // Fall back to ephemeral --tmpfs /tmp
        }
    }

    let commandMaskedPath: string | undefined;
    for (const checkPath of [cmdLogical, cmdReal]) {
        if (checkPath && !isPathVisibleUnderMounts(checkPath, tmpfsMasks, roMounts, rwMounts)) {
            commandMaskedPath = checkPath;
            break;
        }
    }

    const unshareNet = opts.unshareNet !== false;
    const bwrapArgs: string[] = [
        '--ro-bind', '/', '/',
        '--dev', '/dev',
        '--tmpfs', '/dev/shm',
        '--proc', '/proc',
        ...(tmpBindDir ? ['--bind', tmpBindDir, '/tmp'] : ['--tmpfs', '/tmp']),
        '--die-with-parent',
        '--unshare-pid',
    ];
    if (!opts.attachTty) {
        bwrapArgs.push('--new-session');
    }
    if (unshareNet) {
        bwrapArgs.push('--unshare-net');
    }

    const unsetVars = new Set<string>(MISSION_SCRUBBED_ENV_VARS);
    for (const key of Object.keys(env)) {
        if (isMissionScrubbedEnvKey(key)) unsetVars.add(key);
    }
    for (const varName of unsetVars) {
        bwrapArgs.push('--unsetenv', varName);
    }

    for (const maskDir of sortPathsByDepth(tmpfsMasks)) {
        bwrapArgs.push('--tmpfs', maskDir);
    }
    for (const roPath of sortPathsByDepth(roMounts)) {
        bwrapArgs.push('--ro-bind', roPath, roPath);
    }
    bwrapArgs.push('--bind', realWorktree, realWorktree);
    if (standaloneProtectedDotGit) {
        // Overlay standalone `.git` read-only AFTER binding the worktree RW so hooks/tests
        // cannot overwrite `.git/hooks` or `.git/config`.
        bwrapArgs.push('--ro-bind', standaloneProtectedDotGit, standaloneProtectedDotGit);
    }
    bwrapArgs.push('--chdir', realCwd);
    bwrapArgs.push('--', command, ...args);
    return { bwrapArgs, commandMaskedPath };
}

export function buildMissionOwnerLinuxSandboxArgs(
    command: string,
    args: readonly string[],
    opts: MissionLinuxSandboxOptions,
): string[] | null {
    return buildMissionOwnerLinuxSandboxLayout(command, args, opts)?.bwrapArgs ?? null;
}

/**
 * Wraps Mission hooks, acceptance checks, unattended `scripts.setup`, or Linux Tier-A commands:
 * - On shared-member hosts: **fail-closed on non-Linux or unavailable `bwrap`**; on Linux runs inside
 *   member `bwrap` with `--unshare-net` (default) and full credential scrubbing.
 * - On Linux owner hosts: runs inside Tier-A owner `bwrap` (stripping `$HOME`/`.lmc`/`.ssh`/`.config/gh`
 *   and defaulting to `--unshare-net`), exposing RW strictly to `worktreeRoot`.
 * - On macOS/Windows owner hosts: returns Tier-B (`sandboxed: false`, `tier: 'tier_b_process_env'`)
 *   unless `requireSandbox: true` (callers MUST still pass `scrubMissionSandboxEnv`).
 */
export function wrapCommandForMissionLinuxSandbox(
    command: string,
    args: readonly string[],
    opts: MissionLinuxSandboxOptions,
): WrappedSandboxCommand {
    const platform = opts.platform ?? process.platform;
    const env = opts.env ?? process.env;
    const unshareNet = opts.unshareNet !== false;
    const bwrapBin = resolveTrustedBwrapBinary(opts.bwrapBin);

    // Shared-member hosts ALWAYS fail closed without Linux bwrap isolation.
    if (isSharedSessionEnv(env)) {
        if (platform !== 'linux') {
            return {
                command,
                args: [...args],
                sandboxed: false,
                refused: true,
                tier: 'tier_b_process_env',
                reason: 'shared_host_requires_linux_bwrap',
            };
        }
        if (resolveSharedLinuxSandboxMode(env) === 'off') {
            return {
                command,
                args: [...args],
                sandboxed: false,
                refused: true,
                tier: 'tier_b_process_env',
                reason: 'shared_linux_sandbox_disabled',
            };
        }
        if (!bwrapBin) {
            return {
                command,
                args: [...args],
                sandboxed: false,
                refused: true,
                tier: 'tier_b_process_env',
                reason: 'bwrap_unavailable',
            };
        }
        const sharedLayout = buildSharedLinuxSandboxLayout(command, args, {
            ...opts,
            cwd: opts.cwd ?? opts.worktreeRoot,
            confinedWorktreeRoot: opts.worktreeRoot,
            protectDotGit: opts.protectDotGit,
            engine: 'mission',
            unshareNet,
            scrubMissionCreds: true,
        });
        if (!sharedLayout || sharedLayout.commandMaskedPath) {
            return {
                command,
                args: [...args],
                sandboxed: false,
                refused: true,
                tier: 'tier_b_process_env',
                reason: sharedLayout?.commandMaskedPath ? 'command_masked' : 'shared_layout_invalid',
            };
        }
        const probe = unshareNet
            ? (opts.probeNetAvailable ?? probeBwrapNetAvailable)
            : (opts.probeAvailable ?? probeBwrapAvailable);
        if (!probe(bwrapBin)) {
            return {
                command,
                args: [...args],
                sandboxed: false,
                refused: true,
                tier: 'tier_b_process_env',
                reason: unshareNet ? 'bwrap_unshare_net_unavailable' : 'bwrap_unavailable',
            };
        }
        return {
            command: bwrapBin,
            args: sharedLayout.bwrapArgs,
            sandboxed: true,
            tier: 'shared_linux_bwrap',
        };
    }

    // Non-Linux owner hosts -> honest Tier-B (process/env scrubbing) unless sandbox strictly required.
    if (platform !== 'linux') {
        if (opts.requireSandbox === true) {
            return {
                command,
                args: [...args],
                sandboxed: false,
                refused: true,
                tier: 'tier_b_process_env',
                reason: 'non_linux_host_lacks_tier_a_bwrap',
            };
        }
        return {
            command,
            args: [...args],
            sandboxed: false,
            tier: 'tier_b_process_env',
            reason: 'non_linux_tier_b',
        };
    }

    // Linux owner host -> Tier-A bwrap sandbox. Fail closed on Linux whenever a valid
    // sandbox cannot be constructed unless caller explicitly opted into Tier-B fallback.
    const failClosedOnLinux = opts.requireSandbox !== false;
    if (!bwrapBin) {
        return {
            command,
            args: [...args],
            sandboxed: false,
            ...(failClosedOnLinux ? { refused: true } : {}),
            tier: 'tier_b_process_env',
            reason: 'bwrap_unavailable',
        };
    }
    const ownerLayout = buildMissionOwnerLinuxSandboxLayout(command, args, opts);
    if (!ownerLayout || ownerLayout.commandMaskedPath) {
        return {
            command,
            args: [...args],
            sandboxed: false,
            ...(failClosedOnLinux ? { refused: true } : {}),
            tier: 'tier_b_process_env',
            reason: ownerLayout?.commandMaskedPath ? 'command_masked' : 'owner_layout_invalid',
        };
    }

    const probe = unshareNet
        ? (opts.probeNetAvailable ?? probeBwrapNetAvailable)
        : (opts.probeAvailable ?? probeBwrapAvailable);
    if (!probe(bwrapBin)) {
        return {
            command,
            args: [...args],
            sandboxed: false,
            ...(failClosedOnLinux ? { refused: true } : {}),
            tier: 'tier_b_process_env',
            reason: unshareNet ? 'bwrap_unshare_net_unavailable' : 'bwrap_unavailable',
        };
    }

    return {
        command: bwrapBin,
        args: ownerLayout.bwrapArgs,
        sandboxed: true,
        tier: 'tier_a_linux_bwrap',
    };
}
