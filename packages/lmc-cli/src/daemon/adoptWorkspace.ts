import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const GENERIC_DIR_NAMES = new Set([
    '', '.', '..', '~', '/', '\\', 'home', 'users', 'user', 'tmp', 'temp',
    'desktop', 'documents', 'downloads', 'work', 'projects', 'code', 'dev', 'src', 'volumes',
]);

const SENSITIVE_FILE_PATTERN = /(^|[\\/])(\.env($|\.)|.*\.(pem|key|p12|pfx|jks)|.*(secret|credential|password|token).*)$/i;

export interface MigrationSourceProbe {
    exists: boolean;
    isGitRepo: boolean;
    gitRemote?: string;
    gitRemoteNormalized?: string;
    gitBranch?: string;
    headSha?: string;
    dirtyCount?: number;
    dirtyFiles?: string[];
}

export type WorkspaceSyncStrategy =
    | 'origin'
    | 'exact'
    | 'git-remote'
    | 'basename'
    | 'git-clone'
    | 'managed-workspace';

export interface AdoptedWorkspaceResult {
    path: string;
    strategy: WorkspaceSyncStrategy;
    note: string;
    gitFetched?: boolean;
    targetBranch?: string;
    targetHeadSha?: string;
}

/** Strip embedded user:pass/token credentials from remote URLs before returning or storing. */
export function sanitizeGitRemoteUrl(raw: string | null | undefined): string | undefined {
    const trimmed = raw?.trim();
    if (!trimmed) return undefined;
    if (/^https?:\/\//i.test(trimmed) || /^ssh:\/\//i.test(trimmed)) {
        try {
            const parsed = new URL(trimmed);
            if (parsed.username || parsed.password) {
                parsed.username = '';
                parsed.password = '';
            }
            return parsed.toString().replace(/\/$/, '');
        } catch {
            return undefined;
        }
    }
    // Standard SCP-like SSH remote: git@github.com:Owner/Repo.git
    if (/^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+:[^\s]+$/.test(trimmed)) {
        return trimmed;
    }
    return undefined;
}

/** Normalize GitHub/GitLab/SSH/HTTPS remote URLs into a comparable canonical `host/owner/repo` key. */
export function normalizeGitRemote(raw: string | null | undefined): string | undefined {
    const clean = sanitizeGitRemoteUrl(raw);
    if (!clean) return undefined;
    let host = '';
    let repoPath = '';
    const scp = clean.match(/^(?:[a-zA-Z0-9._-]+@)?([a-zA-Z0-9.-]+):(.+)$/);
    if (scp && !/^https?:\/\//i.test(clean) && !/^ssh:\/\//i.test(clean)) {
        host = scp[1].toLowerCase();
        repoPath = scp[2];
    } else {
        try {
            const parsed = new URL(clean);
            host = parsed.hostname.toLowerCase();
            repoPath = parsed.pathname;
        } catch {
            return undefined;
        }
    }
    const normalizedPath = repoPath
        .replace(/^\/+/, '')
        .replace(/\/+$/, '')
        .replace(/\.git$/i, '')
        .toLowerCase();
    if (!host || !normalizedPath) return undefined;
    return `${host}/${normalizedPath}`;
}

export function extractRemoteRepoName(raw: string | null | undefined): string | undefined {
    const normalized = normalizeGitRemote(raw);
    if (!normalized) return undefined;
    const parts = normalized.split('/').filter(Boolean);
    const tail = parts[parts.length - 1];
    return tail && /^[a-zA-Z0-9._-]{1,80}$/.test(tail) ? tail : undefined;
}

export function safeWorkspaceSlug(input: string): string {
    const cleaned = input
        .trim()
        .replace(/[^a-zA-Z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 64);
    return cleaned || 'session';
}

function isDirectory(target: string): boolean {
    try {
        return existsSync(target) && statSync(target).isDirectory();
    } catch {
        return false;
    }
}

async function runGit(cwd: string, args: string[], timeout = 4_000): Promise<string | null> {
    try {
        const { stdout } = await execFileAsync('git', args, {
            cwd,
            timeout,
            maxBuffer: 256 * 1024,
            windowsHide: true,
            encoding: 'utf8',
        });
        return stdout.trim();
    } catch {
        return null;
    }
}

/** Read-only probe of the source workspace on Machine A (strictly zero secrets). */
export async function probeSourceWorkspace(sourcePath: string): Promise<MigrationSourceProbe> {
    if (!sourcePath || !isDirectory(sourcePath)) {
        return { exists: false, isGitRepo: false };
    }
    const inside = await runGit(sourcePath, ['rev-parse', '--is-inside-work-tree']);
    if (inside !== 'true') {
        return { exists: true, isGitRepo: false };
    }
    const [remoteRaw, branchRaw, headRaw, statusRaw] = await Promise.all([
        runGit(sourcePath, ['remote', 'get-url', 'origin']),
        runGit(sourcePath, ['rev-parse', '--abbrev-ref', 'HEAD']),
        runGit(sourcePath, ['rev-parse', '--short', 'HEAD']),
        runGit(sourcePath, ['status', '--porcelain']),
    ]);
    const gitRemote = sanitizeGitRemoteUrl(remoteRaw);
    const gitRemoteNormalized = normalizeGitRemote(gitRemote);
    const gitBranch = branchRaw && branchRaw !== 'HEAD' ? branchRaw : undefined;
    const headSha = headRaw || undefined;
    const rawLines = statusRaw ? statusRaw.split(/\r?\n/).filter((l) => l.trim().length > 0) : [];
    const dirtyFiles = rawLines
        .map((line) => line.slice(3).trim())
        .filter((file) => file.length > 0 && !SENSITIVE_FILE_PATTERN.test(file))
        .slice(0, 12);

    return {
        exists: true,
        isGitRepo: true,
        ...(gitRemote ? { gitRemote } : {}),
        ...(gitRemoteNormalized ? { gitRemoteNormalized } : {}),
        ...(gitBranch ? { gitBranch } : {}),
        ...(headSha ? { headSha } : {}),
        dirtyCount: rawLines.length,
        ...(dirtyFiles.length > 0 ? { dirtyFiles } : {}),
    };
}

function collectCandidateDirectories(
    knownSessionPaths: readonly string[],
    homeDir: string,
    lmcHomeDir: string,
    maxCandidates = 80,
): string[] {
    const seen = new Set<string>();
    const results: string[] = [];
    const add = (dir: string) => {
        if (results.length >= maxCandidates) return;
        const resolved = resolve(dir);
        const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (seen.has(key)) return;
        if (!isDirectory(resolved)) return;
        seen.add(key);
        results.push(resolved);
    };

    // 1. Direct known session directories on target machine (highest signal).
    const parentRoots = new Set<string>();
    for (const p of knownSessionPaths) {
        if (!p) continue;
        add(p);
        const parent = dirname(p);
        if (parent && parent !== p && isDirectory(parent)) parentRoots.add(parent);
    }

    // 2. Managed migrated workspaces & common project roots.
    for (const root of [
        join(lmcHomeDir, 'migrated-workspaces'),
        join(homeDir, 'Work'),
        join(homeDir, 'Projects'),
        join(homeDir, 'Code'),
        join(homeDir, 'workspace'),
        ...parentRoots,
    ]) {
        if (!isDirectory(root)) continue;
        try {
            const entries = readdirSync(root, { withFileTypes: true });
            for (const entry of entries) {
                if (results.length >= maxCandidates) break;
                if (entry.name.startsWith('.') || !entry.isDirectory()) continue;
                add(join(root, entry.name));
            }
        } catch {
            // Skip unreadable directory.
        }
    }

    return results;
}

export interface ResolveAdoptedWorkspaceOptions {
    sessionId: string;
    sourcePath: string;
    /** Previously recorded real workspace path on this target machine (restored when migrating back). */
    preferredOriginPath?: string;
    sourceGitRemote?: string;
    sourceGitBranch?: string;
    knownSessionPaths?: readonly string[];
    homeDir?: string;
    lmcHomeDir: string;
    allowGitClone?: boolean;
    /** Injectable git runner for deterministic unit tests. */
    gitRunner?: (cwd: string, args: string[], timeout?: number) => Promise<string | null>;
}

/**
 * Automatically resolve & prepare the destination workspace on Machine B without
 * requiring a manual folder picker:
 * 1. Exact path exists locally.
 * 2. Matching Git remote across target machine's known workspaces (+ non-destructive git fetch if clean).
 * 3. Directory basename match across target machine's known workspaces.
 * 4. Automatic bounded Git clone into `<lmcHomeDir>/migrated-workspaces/<repo>` (when remote is valid).
 * 5. Guaranteed clean managed workspace folder `<lmcHomeDir>/migrated-workspaces/<slug>`.
 */
export async function resolveAdoptedWorkspace(
    opts: ResolveAdoptedWorkspaceOptions,
): Promise<AdoptedWorkspaceResult> {
    const homeDir = opts.homeDir ?? os.homedir();
    const git = opts.gitRunner ?? runGit;
    const sourcePath = opts.sourcePath?.trim() || '';
    const sourceBase = basename(sourcePath.replace(/[\\/]+$/, ''));
    const normalizedTargetRemote = normalizeGitRemote(opts.sourceGitRemote);
    const safeRemoteUrl = sanitizeGitRemoteUrl(opts.sourceGitRemote);

    const inspectAndFetch = async (dir: string, strategy: WorkspaceSyncStrategy, label: string): Promise<AdoptedWorkspaceResult> => {
        const isRepo = (await git(dir, ['rev-parse', '--is-inside-work-tree'], 3_000)) === 'true';
        if (!isRepo) {
            return { path: dir, strategy, note: label };
        }
        const status = await git(dir, ['status', '--porcelain'], 3_000);
        let gitFetched = false;
        if (status === '') {
            const fetched = await git(dir, ['fetch', '--quiet'], 10_000);
            gitFetched = fetched !== null;
        }
        const [targetBranch, targetHeadSha] = await Promise.all([
            git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], 3_000),
            git(dir, ['rev-parse', '--short', 'HEAD'], 3_000),
        ]);
        return {
            path: dir,
            strategy,
            note: gitFetched ? `${label}（已自动 git fetch 同步远端引用）` : label,
            gitFetched,
            ...(targetBranch && targetBranch !== 'HEAD' ? { targetBranch } : {}),
            ...(targetHeadSha ? { targetHeadSha } : {}),
        };
    };

    // Tier 0: Returning to a machine where this session previously had a real workspace directory.
    const preferredOriginPath = opts.preferredOriginPath?.trim() || '';
    if (preferredOriginPath && isDirectory(preferredOriginPath)) {
        return inspectAndFetch(resolve(preferredOriginPath), 'origin', '已自动恢复原机初始工作目录');
    }

    // Tier 1: Exact path exists on target machine.
    if (sourcePath && isDirectory(sourcePath)) {
        return inspectAndFetch(resolve(sourcePath), 'exact', '匹配到同路径目录');
    }

    const candidates = collectCandidateDirectories(opts.knownSessionPaths ?? [], homeDir, opts.lmcHomeDir);

    // Tier 2: Matching git remote across target machine's known workspaces.
    if (normalizedTargetRemote) {
        for (const dir of candidates) {
            const remote = await git(dir, ['remote', 'get-url', 'origin'], 2_500);
            if (remote && normalizeGitRemote(remote) === normalizedTargetRemote) {
                return inspectAndFetch(dir, 'git-remote', `按 Git 仓库自动匹配本地目录`);
            }
        }
    }

    // Tier 3: Non-generic basename match across target machine's known workspaces.
    const lowerBase = sourceBase.toLowerCase();
    if (lowerBase && !GENERIC_DIR_NAMES.has(lowerBase)) {
        const match = candidates.find((dir) => basename(dir).toLowerCase() === lowerBase);
        if (match) {
            return inspectAndFetch(match, 'basename', `按目录名自动匹配本地目录`);
        }
    }

    // Tier 4: Automatic bounded git clone into managed workspaces when remote is clean & accessible.
    const managedRoot = join(opts.lmcHomeDir, 'migrated-workspaces');
    if (opts.allowGitClone !== false && safeRemoteUrl && normalizedTargetRemote) {
        const repoName = extractRemoteRepoName(safeRemoteUrl) ?? safeWorkspaceSlug(sourceBase || opts.sessionId);
        const cloneDir = join(managedRoot, repoName);
        if (isDirectory(cloneDir)) {
            const existingRemote = await git(cloneDir, ['remote', 'get-url', 'origin'], 2_500);
            if (existingRemote && normalizeGitRemote(existingRemote) === normalizedTargetRemote) {
                return inspectAndFetch(cloneDir, 'git-remote', '复用目标机托管仓库镜像');
            }
        } else {
            mkdirSync(managedRoot, { recursive: true, mode: 0o700 });
            const cloneArgs = ['clone', '--depth', '1'];
            if (opts.sourceGitBranch && /^[a-zA-Z0-9._\/-]{1,120}$/.test(opts.sourceGitBranch)) {
                cloneArgs.push('--branch', opts.sourceGitBranch);
            }
            cloneArgs.push(safeRemoteUrl, cloneDir);
            const cloned = await git(managedRoot, cloneArgs, 25_000);
            if (cloned !== null && isDirectory(cloneDir)) {
                return inspectAndFetch(cloneDir, 'git-clone', '已自动克隆仓库至目标机托管目录');
            }
        }
    }

    // Tier 5: Guaranteed clean managed workspace directory (never double-append sessionId suffix on round-trip).
    const sidSuffix = opts.sessionId.slice(-6);
    const cleanedBase = sourceBase.endsWith(`-${sidSuffix}`) ? sourceBase.slice(0, -(sidSuffix.length + 1)) : sourceBase;
    const slug = safeWorkspaceSlug(
        !GENERIC_DIR_NAMES.has(cleanedBase.toLowerCase()) && cleanedBase ? `${cleanedBase}-${sidSuffix}` : opts.sessionId,
    );
    const fallbackDir = join(managedRoot, slug);
    mkdirSync(fallbackDir, { recursive: true, mode: 0o700 });
    return {
        path: fallbackDir,
        strategy: 'managed-workspace',
        note: '已在目标机自动创建托管工作目录',
    };
}

export function buildMigrationHandoffBriefing(params: {
    baseBriefing: string;
    sourceHost: string;
    sourcePath: string;
    targetHost: string;
    resolved: AdoptedWorkspaceResult;
    sourceGitBranch?: string;
    sourceHeadSha?: string;
    sourceDirtyFiles?: readonly string[];
}): string {
    const lines: string[] = [
        '## Machine migration',
        `- Migrated from: ${params.sourceHost} (${params.sourcePath || 'unknown path'})`,
        `- Now running on: ${params.targetHost} (${params.resolved.path})`,
        `- Workspace sync: ${params.resolved.strategy} — ${params.resolved.note}`,
    ];
    if (params.sourceGitBranch || params.sourceHeadSha) {
        lines.push(`- Source Git state: branch ${params.sourceGitBranch ?? 'detached'} @ ${params.sourceHeadSha ?? 'unknown'}`);
    }
    if (params.resolved.targetBranch || params.resolved.targetHeadSha) {
        lines.push(`- Target Git state: branch ${params.resolved.targetBranch ?? 'detached'} @ ${params.resolved.targetHeadSha ?? 'unknown'}`);
    }
    if (params.sourceDirtyFiles && params.sourceDirtyFiles.length > 0) {
        lines.push(`- Uncommitted files on source machine (not auto-copied): ${params.sourceDirtyFiles.join(', ')}`);
    }
    lines.push('- Use read_session_transcript if you need earlier verbatim turns from before the migration.');

    return [params.baseBriefing.trim(), lines.join('\n')].filter(Boolean).join('\n\n');
}
