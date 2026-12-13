import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { logger } from '@/ui/logger';

export interface EnsureClaudeTrustOptions {
    claudeConfigPath?: string;
    resolveGitCommonDir?: (cwd: string) => string | null;
    /** Injectable for tests; defaults to `process.platform`. */
    platform?: NodeJS.Platform;
}

/**
 * Claude Code 2.1.346+ on Windows stores `~/.claude.json` `projects` keys with
 * forward slashes (`C:/Users/...`). Normalize backslashes so trust keys match.
 */
export function normalizeClaudeTrustPath(path: string, platform: NodeJS.Platform = process.platform): string {
    return platform === 'win32' ? path.replace(/\\/g, '/') : path;
}

export interface EnsureClaudeTrustResult {
    updated: boolean;
    trustedPaths: string[];
}

function defaultResolveGitCommonDir(cwd: string): string | null {
    try {
        const raw = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 3_000,
            windowsHide: true,
        }).trim();
        return raw || null;
    } catch {
        return null;
    }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/**
 * Resolve the target project paths Claude Code checks in `~/.claude.json` for
 * folder trust: for Git worktrees or subdirectories, Claude 2.1.346+ stores trust
 * under the main repository root (parent of `.git` common dir) as well as cwd.
 */
export function resolveClaudeTrustPaths(
    cwd: string,
    resolveGitCommonDir: (cwd: string) => string | null = defaultResolveGitCommonDir,
    platform: NodeJS.Platform = process.platform,
): string[] {
    const pathApi = platform === 'win32' ? win32 : posix;
    const { basename, dirname, resolve } = pathApi;
    const normalizedCwd = resolve(cwd);
    const out: string[] = [];
    const commonDir = resolveGitCommonDir(normalizedCwd);
    if (commonDir) {
        const absCommon = resolve(normalizedCwd, commonDir);
        if (basename(absCommon) === '.git') {
            const repoRoot = dirname(absCommon);
            if (repoRoot && repoRoot !== normalizedCwd) {
                out.push(repoRoot);
            }
        }
    }
    out.push(normalizedCwd);
    return Array.from(new Set(out.map((p) => normalizeClaudeTrustPath(p, platform))));
}

/**
 * Atomically ensure `projects[path].hasTrustDialogAccepted = true` in the host
 * owner's `~/.claude.json` for explicit `bypassPermissions` / `yolo` owner runs,
 * preventing headless worktrees and new workspaces from stalling on Claude's
 * interactive `Enter y/n:` workspace trust prompt.
 *
 * Strictly fail-safe: never creates a missing config file, never overwrites
 * unparseable JSON, preserves every existing field, and writes atomically with 0600.
 */
export function ensureClaudeOwnerWorkspaceTrusted(
    cwd: string,
    opts: EnsureClaudeTrustOptions = {},
): EnsureClaudeTrustResult {
    const defaultConfigPath = process.env.CLAUDE_CONFIG_DIR
        ? join(process.env.CLAUDE_CONFIG_DIR, '.claude.json')
        : join(homedir(), '.claude.json');
    const requestedPath = opts.claudeConfigPath ?? defaultConfigPath;
    if (!cwd || !existsSync(requestedPath)) {
        return { updated: false, trustedPaths: [] };
    }
    let configPath = requestedPath;
    try {
        if (lstatSync(requestedPath).isSymbolicLink()) {
            configPath = realpathSync(requestedPath);
        }
    } catch {
        return { updated: false, trustedPaths: [] };
    }

    try {
        const rawText = readFileSync(configPath, 'utf8');
        const parsed: unknown = JSON.parse(rawText);
        if (!isPlainObject(parsed)) {
            return { updated: false, trustedPaths: [] };
        }

        const targetPaths = resolveClaudeTrustPaths(cwd, opts.resolveGitCommonDir ?? defaultResolveGitCommonDir, opts.platform);
        const existingProjects = isPlainObject(parsed.projects) ? parsed.projects : {};
        const pathsToTrust = targetPaths.filter((p) => {
            const entry = existingProjects[p];
            return !(isPlainObject(entry) && entry.hasTrustDialogAccepted === true);
        });

        if (pathsToTrust.length === 0) {
            return { updated: false, trustedPaths: [] };
        }

        const nextProjects: Record<string, unknown> = { ...existingProjects };
        for (const p of pathsToTrust) {
            const prev = isPlainObject(nextProjects[p]) ? (nextProjects[p] as Record<string, unknown>) : {};
            nextProjects[p] = {
                ...prev,
                hasTrustDialogAccepted: true,
            };
        }

        const nextConfig: Record<string, unknown> = {
            ...parsed,
            projects: nextProjects,
        };

        const tmpPath = `${configPath}.${randomUUID()}.tmp`;
        try {
            writeFileSync(tmpPath, JSON.stringify(nextConfig, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
            renameSync(tmpPath, configPath);
        } finally {
            if (existsSync(tmpPath)) {
                try {
                    unlinkSync(tmpPath);
                } catch {
                    // Best-effort temp cleanup.
                }
            }
        }

        logger.debug(`[claudeTrust] Pre-trusted owner workspace paths: ${pathsToTrust.join(', ')}`);
        return { updated: true, trustedPaths: pathsToTrust };
    } catch (error) {
        logger.debug(`[claudeTrust] Skipped pre-trust update: ${error instanceof Error ? error.message : String(error)}`);
        return { updated: false, trustedPaths: [] };
    }
}
