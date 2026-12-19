import { execFileSync, type SpawnOptions as NodeSpawnOptions } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { configuration } from '@/configuration';
import { projectPath } from '@/projectPath';
import { readRuntimeSelection } from '@/runtime/managedRuntime';
import { logger } from '@/ui/logger';

export type SharedLinuxSandboxMode = 'auto' | 'bwrap' | 'off';
export type SharedLinuxSandboxEngine = 'claude' | 'codex' | 'agy' | 'terminal' | 'preview';

export interface SharedLinuxSandboxOptions {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    /** Identifies the launching engine so engine-scoped exceptions (Codex auth.json, Agy D-Bus) stay narrow. */
    engine?: SharedLinuxSandboxEngine;
    hostHomeDir?: string;
    lmcHomeDir?: string;
    projectDir?: string;
    nodeExecPath?: string;
    /** Optional managed runtime release directories override for deterministic unit testing. */
    runtimeReleaseDirs?: string[];
    /** Optional extra allowed host read-only plugin roots (in addition to standard plugin directories). */
    allowedPluginRoots?: string[];
    /** Set true for interactive PTY terminals so the child keeps the PTY controlling session. */
    attachTty?: boolean;
    /** Override bwrap binary path (defaults to `bwrap`). */
    bwrapBin?: string;
    /** Optional filesystem probes for deterministic unit testing. */
    fsProbe?: {
        existsSync?: (p: string) => boolean;
        lstatSync?: (p: string) => { isSymbolicLink: () => boolean; isDirectory: () => boolean };
        realpathSync?: (p: string) => string;
        readdirSync?: (p: string) => string[];
    };
    /** Optional availability probe override for deterministic unit testing. */
    probeAvailable?: (bwrapBin: string) => boolean;
}

export interface WrappedSandboxCommand {
    command: string;
    args: string[];
    sandboxed: boolean;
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
    '.codex/installation_id',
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
let loggedFallbackOnce = false;
let loggedCommandMaskedOnce = false;

export function resetLinuxSandboxProbeCacheForTest(): void {
    bwrapAvailabilityCache.clear();
    loggedFallbackOnce = false;
    loggedCommandMaskedOnce = false;
}

export function resolveSharedLinuxSandboxMode(
    env: NodeJS.ProcessEnv = process.env,
): SharedLinuxSandboxMode {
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

export function probeBwrapAvailable(bwrapBin = 'bwrap'): boolean {
    const cached = bwrapAvailabilityCache.get(bwrapBin);
    if (cached !== undefined) return cached;
    let available = false;
    try {
        execFileSync(
            bwrapBin,
            ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--unshare-pid', '--', 'true'],
            { timeout: 3_000, stdio: 'ignore' },
        );
        available = true;
    } catch {
        available = false;
    }
    bwrapAvailabilityCache.set(bwrapBin, available);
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
        if (firstSeg.startsWith('.lmc-')) {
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

    // Mask `/run/user` so sibling sockets (ssh-agent, gnupg, etc.) stay hidden inside the sandbox.
    addTmpfsMask('/run/user');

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

    const verifiedUserRoot = addVerifiedMemberRoot(userRoot);
    const verifiedWorkspaceRoot = addVerifiedMemberRoot(workspaceRoot);
    if (!verifiedUserRoot && !verifiedWorkspaceRoot) return null;

    const explicitAccountId = env.LMC_ISOLATED_BROWSER_ACCOUNT_ID?.trim();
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

    const rwCandidates: Array<string | undefined> = [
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
        env.LMC_USER_SSH_BIN_DIR,
    ];
    for (const candidate of rwCandidates) {
        addIfExists(rwMounts, candidate, existsFn, realFn, { alsoBindRealpath: false, guard: rwGuard });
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
    if (memberHome && isAbsolute(memberHome)) {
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
    let memberTmpBindDir: string | null = null;
    const rawTmpDir = env.TMPDIR?.trim();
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

    // 4. Assemble final bwrap invocation.
    const bwrapArgs: string[] = [
        '--ro-bind', '/', '/',
        '--dev', '/dev',
        '--tmpfs', '/dev/shm',
        '--proc', '/proc',
        ...(memberTmpBindDir ? ['--bind', memberTmpBindDir, '/tmp'] : ['--tmpfs', '/tmp']),
        '--die-with-parent',
        // Always isolate PID namespace (hides host/sibling `/proc/<pid>` and atomically reaps
        // child trees on exit), including for interactive PTY terminals.
        '--unshare-pid',
    ];
    if (!opts.attachTty) {
        // Detach controlling session for non-PTY processes.
        bwrapArgs.push('--new-session');
    }
    for (const varName of SANDBOX_SCRUBBED_ENV_VARS) {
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
    if (cwdExists && cwd && isInsideMemberAllowedRwRoots(safeRealpath(cwd, realFn))) {
        bwrapArgs.push('--chdir', cwd);
    }

    bwrapArgs.push('--', command, ...args);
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

    const bwrapBin = opts.bwrapBin ?? 'bwrap';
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

    const probe = opts.probeAvailable ?? probeBwrapAvailable;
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
    if (platform !== 'linux') return false;
    const mode = resolveSharedLinuxSandboxMode(env);
    if (mode === 'off') return false;
    if (!isSharedSessionEnv(env)) return false;
    const existsFn = opts.fsProbe?.existsSync ?? existsSync;
    const primaryRoot = env.LMC_SHARED_WORKSPACE_ROOT?.trim() || env.LMC_SHARED_USER_ROOT?.trim();
    if (!primaryRoot || !existsFn(resolve(primaryRoot))) return false;
    const probe = opts.probeAvailable ?? probeBwrapAvailable;
    const ok = probe(opts.bwrapBin ?? 'bwrap');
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
            const finalOpts = wrapped.sandboxed
                ? { ...options, env: scrubSharedSandboxEnv(rawEnv) }
                : options;
            return baseSpawn(wrapped.command, wrapped.args, finalOpts);
        }
        const options = (argsOrOpts && typeof argsOrOpts === 'object' ? argsOrOpts : {}) as NodeSpawnOptions;
        const cwd = typeof options.cwd === 'string' ? options.cwd : undefined;
        const rawEnv = options.env ?? process.env;
        const wrapped = wrapCommandForSharedLinuxSandbox(command, [], {
            ...defaultOpts,
            cwd,
            env: rawEnv,
        });
        return wrapped.sandboxed
            ? baseSpawn(wrapped.command, wrapped.args, { ...options, env: scrubSharedSandboxEnv(rawEnv) })
            : baseSpawn(command, options);
    }) as typeof import('node:child_process').spawn;
}
