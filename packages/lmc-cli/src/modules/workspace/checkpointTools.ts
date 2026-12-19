import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export interface WorkspaceCheckpointRecord {
    id: string;
    label: string;
    reason?: string;
    mode: 'git' | 'fs';
    createdAt: number;
    rootPath: string;
    headSha?: string;
    branch?: string;
    treeSha?: string;
    commitSha?: string;
    refName?: string;
    fileCount: number;
    changedSummary: string[];
    autoBackup?: boolean;
    /** Baselines are retained even when the rolling checkpoint cap is exceeded. */
    pinnedBaseline?: boolean;
}

export interface CheckpointLedger {
    version: 1;
    sessionId: string;
    checkpoints: WorkspaceCheckpointRecord[];
}

export interface CheckpointToolOutcome {
    text: string;
    isError: boolean;
}

const MAX_CHECKPOINTS_PER_SESSION = 30;
const FS_SKIP_DIRS = new Set([
    '.git',
    'node_modules',
    'dist',
    'build',
    '.next',
    '.nuxt',
    'target',
    '.venv',
    '__pycache__',
    '.cache',
    '.turbo',
]);
const FS_MAX_FILE_BYTES = 5 * 1024 * 1024;
const FS_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const FS_MAX_FILES = 1500;

function sanitizeSlug(raw: string): string {
    const clean = raw.trim().replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 64);
    return clean || 'default';
}

function canonicalPath(p: string): string {
    const abs = resolve(p);
    try {
        return realpathSync(abs);
    } catch {
        return abs;
    }
}

function runGit(
    args: string[],
    cwd: string,
    opts: { env?: NodeJS.ProcessEnv; input?: string; maxBuffer?: number } = {},
): { ok: true; stdout: string } | { ok: false; error: string } {
    try {
        const stdout = execFileSync('git', args, {
            cwd,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
            maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
            env: opts.env ?? process.env,
            input: opts.input,
            windowsHide: true,
        });
        return { ok: true, stdout };
    } catch (error: any) {
        const stderr = typeof error?.stderr === 'string' ? error.stderr.trim() : '';
        const stdout = typeof error?.stdout === 'string' ? error.stdout.trim() : '';
        const msg = stderr || stdout || (error instanceof Error ? error.message : String(error));
        return { ok: false, error: msg };
    }
}

function resolveGitRoot(cwd: string): string | null {
    const res = runGit(['rev-parse', '--show-toplevel'], cwd);
    if (!res.ok) return null;
    const root = res.stdout.trim();
    return root ? canonicalPath(root) : null;
}

function ledgerPath(storageRoot: string, sessionId: string, missionId?: string): string {
    if (missionId) return join(storageRoot, 'checkpoints', 'missions', sanitizeSlug(missionId), 'ledger.json');
    return join(storageRoot, 'checkpoints', sanitizeSlug(sessionId), 'ledger.json');
}

function fsSnapshotDir(storageRoot: string, sessionId: string, checkpointId: string, missionId?: string): string {
    if (missionId) return join(storageRoot, 'checkpoints', 'missions', sanitizeSlug(missionId), 'snapshots', checkpointId);
    return join(storageRoot, 'checkpoints', sanitizeSlug(sessionId), 'snapshots', checkpointId);
}

function readLedger(storageRoot: string, sessionId: string, missionId?: string): CheckpointLedger {
    const fp = ledgerPath(storageRoot, sessionId, missionId);
    if (!existsSync(fp)) {
        return { version: 1, sessionId, checkpoints: [] };
    }
    try {
        const parsed = JSON.parse(readFileSync(fp, 'utf8'));
        if (parsed && parsed.version === 1 && Array.isArray(parsed.checkpoints)) {
            return parsed as CheckpointLedger;
        }
    } catch {}
    return { version: 1, sessionId, checkpoints: [] };
}

function writeLedger(storageRoot: string, sessionId: string, ledger: CheckpointLedger, missionId?: string): void {
    const fp = ledgerPath(storageRoot, sessionId, missionId);
    mkdirSync(dirname(fp), { recursive: true });
    writeFileSync(fp, JSON.stringify(ledger, null, 2), { encoding: 'utf8', mode: 0o600 });
}

function pruneOldCheckpoints(storageRoot: string, sessionId: string, ledger: CheckpointLedger, missionId?: string): void {
    const pinned = ledger.checkpoints.filter((cp) => cp.pinnedBaseline);
    const normal = ledger.checkpoints.filter((cp) => !cp.pinnedBaseline);
    // Permanently preserve every pinned baseline (never drop the oldest mission baseline!).
    const normalAllowance = Math.max(0, MAX_CHECKPOINTS_PER_SESSION);
    if (normal.length <= normalAllowance) return;
    const overflow = normal.slice(normalAllowance);
    ledger.checkpoints = [...pinned, ...normal.slice(0, normalAllowance)].sort((a, b) => b.createdAt - a.createdAt);
    for (const cp of overflow) {
        if (cp.mode === 'git' && cp.refName && existsSync(cp.rootPath)) {
            runGit(['update-ref', '-d', cp.refName], cp.rootPath);
        } else if (cp.mode === 'fs') {
            try {
                rmSync(fsSnapshotDir(storageRoot, sessionId, cp.id, missionId), { recursive: true, force: true });
            } catch {}
        }
    }
}

function makeTempIndexPath(): string {
    return join(tmpdir(), `lmc-cp-idx-${process.pid}-${randomUUID().slice(0, 8)}`);
}

function cleanupTempFile(p: string): void {
    try {
        if (existsSync(p)) unlinkSync(p);
    } catch {}
}

function buildCurrentGitTree(repoRoot: string): { ok: true; treeSha: string; fileCount: number } | { ok: false; error: string } {
    const tmpIdx = makeTempIndexPath();
    const env = { ...process.env, GIT_INDEX_FILE: tmpIdx };
    try {
        const headCheck = runGit(['rev-parse', '--verify', 'HEAD'], repoRoot);
        if (headCheck.ok) {
            const rt = runGit(['read-tree', 'HEAD'], repoRoot, { env });
            if (!rt.ok) return { ok: false, error: rt.error };
        }
        const add = runGit(['add', '-A', '--', '.'], repoRoot, { env });
        if (!add.ok) return { ok: false, error: add.error };
        const wt = runGit(['write-tree'], repoRoot, { env });
        if (!wt.ok) return { ok: false, error: wt.error };
        const treeSha = wt.stdout.trim();
        const ls = runGit(['ls-tree', '-r', '--name-only', treeSha], repoRoot);
        const fileCount = ls.ok ? ls.stdout.split('\n').filter(Boolean).length : 0;
        return { ok: true, treeSha, fileCount };
    } finally {
        cleanupTempFile(tmpIdx);
    }
}

function collectFsFiles(rootDir: string): Array<{ rel: string; abs: string; size: number }> {
    const results: Array<{ rel: string; abs: string; size: number }> = [];
    let totalBytes = 0;

    function walk(currentDir: string): void {
        if (results.length >= FS_MAX_FILES || totalBytes >= FS_MAX_TOTAL_BYTES) return;
        let entries: string[];
        try {
            entries = readdirSync(currentDir).sort();
        } catch {
            return;
        }
        for (const name of entries) {
            if (results.length >= FS_MAX_FILES || totalBytes >= FS_MAX_TOTAL_BYTES) return;
            if (FS_SKIP_DIRS.has(name)) continue;
            const full = join(currentDir, name);
            let st;
            try {
                st = lstatSync(full);
            } catch {
                continue;
            }
            if (st.isSymbolicLink()) continue;
            if (st.isDirectory()) {
                walk(full);
            } else if (st.isFile()) {
                if (st.size > FS_MAX_FILE_BYTES) continue;
                if (totalBytes + st.size > FS_MAX_TOTAL_BYTES) continue;
                totalBytes += st.size;
                results.push({
                    rel: relative(rootDir, full).replace(/\\/g, '/'),
                    abs: full,
                    size: st.size,
                });
            }
        }
    }

    walk(rootDir);
    return results;
}

function sha256File(filePath: string): string {
    return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function createWorkspaceCheckpoint(
    storageRoot: string,
    sessionId: string,
    cwd: string,
    args: { label?: string; reason?: string; autoBackup?: boolean; pinnedBaseline?: boolean; missionId?: string } = {},
): { ok: true; checkpoint: WorkspaceCheckpointRecord } | { ok: false; error: string } {
    const absCwd = canonicalPath(cwd);
    if (!existsSync(absCwd)) {
        return { ok: false, error: `Workspace directory does not exist: ${cwd}` };
    }
    const now = Date.now();
    const id = `cp-${now.toString(36)}-${randomUUID().slice(0, 6)}`;
    const label = (args.label?.trim() || `Checkpoint ${new Date(now).toISOString().slice(11, 19)}`).slice(0, 120);
    const reason = args.reason?.trim() ? args.reason.trim().slice(0, 240) : undefined;

    const gitRoot = resolveGitRoot(absCwd);
    if (gitRoot) {
        const treeRes = buildCurrentGitTree(gitRoot);
        if (!treeRes.ok) return { ok: false, error: `Failed to snapshot git workspace: ${treeRes.error}` };

        const headRes = runGit(['rev-parse', '--verify', 'HEAD'], gitRoot);
        const headSha = headRes.ok ? headRes.stdout.trim() : undefined;
        const branchRes = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], gitRoot);
        const branch = branchRes.ok ? branchRes.stdout.trim() : undefined;

        const commitArgs = ['commit-tree', treeRes.treeSha];
        if (headSha) commitArgs.push('-p', headSha);
        commitArgs.push('-m', `lmc-checkpoint: ${label}`);
        const commitEnv = {
            ...process.env,
            GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || 'Yulor Checkpoint',
            GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || 'checkpoint@yulor.local',
            GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || 'Yulor Checkpoint',
            GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || 'checkpoint@yulor.local',
        };
        const commitRes = runGit(commitArgs, gitRoot, { env: commitEnv });
        if (!commitRes.ok) return { ok: false, error: `Failed to record checkpoint commit: ${commitRes.error}` };
        const commitSha = commitRes.stdout.trim();

        const refName = `refs/lmc-checkpoints/${sanitizeSlug(sessionId)}/${id}`;
        const refRes = runGit(['update-ref', refName, commitSha], gitRoot);
        if (!refRes.ok) return { ok: false, error: `Failed to pin checkpoint ref: ${refRes.error}` };

        const statusRes = runGit(['status', '--porcelain'], gitRoot);
        const changedSummary = statusRes.ok
            ? statusRes.stdout.split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(0, 25)
            : [];

        const record: WorkspaceCheckpointRecord = {
            id,
            label,
            ...(reason ? { reason } : {}),
            mode: 'git',
            createdAt: now,
            rootPath: gitRoot,
            ...(headSha ? { headSha } : {}),
            ...(branch ? { branch } : {}),
            treeSha: treeRes.treeSha,
            commitSha,
            refName,
            fileCount: treeRes.fileCount,
            changedSummary,
            ...(args.autoBackup ? { autoBackup: true } : {}), ...(args.pinnedBaseline ? { pinnedBaseline: true } : {}),
        };

        const ledger = readLedger(storageRoot, sessionId, args.missionId);
        ledger.checkpoints.unshift(record);
        pruneOldCheckpoints(storageRoot, sessionId, ledger, args.missionId);
        writeLedger(storageRoot, sessionId, ledger, args.missionId);
        return { ok: true, checkpoint: record };
    }

    // Non-Git directory fallback
    const files = collectFsFiles(absCwd);
    const snapDir = fsSnapshotDir(storageRoot, sessionId, id, args.missionId);
    const filesRoot = join(snapDir, 'files');
    mkdirSync(filesRoot, { recursive: true });
    const manifest: Record<string, { sha256: string; size: number }> = {};

    for (const f of files) {
        const dest = join(filesRoot, f.rel);
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(f.abs, dest);
        manifest[f.rel] = { sha256: sha256File(f.abs), size: f.size };
    }
    writeFileSync(join(snapDir, 'manifest.json'), JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });

    const record: WorkspaceCheckpointRecord = {
        id,
        label,
        ...(reason ? { reason } : {}),
        mode: 'fs',
        createdAt: now,
        rootPath: absCwd,
        fileCount: files.length,
        changedSummary: files.slice(0, 15).map((f) => f.rel),
        ...(args.autoBackup ? { autoBackup: true } : {}), ...(args.pinnedBaseline ? { pinnedBaseline: true } : {}),
    };
    const ledger = readLedger(storageRoot, sessionId, args.missionId);
    ledger.checkpoints.unshift(record);
    pruneOldCheckpoints(storageRoot, sessionId, ledger, args.missionId);
    writeLedger(storageRoot, sessionId, ledger, args.missionId);
    return { ok: true, checkpoint: record };
}

export function listWorkspaceCheckpoints(
    storageRoot: string,
    sessionId: string,
    limit = 20,
    options: { missionId?: string } = {},
): WorkspaceCheckpointRecord[] {
    const ledger = readLedger(storageRoot, sessionId, options.missionId);
    const cap = Math.max(1, Math.min(100, limit));
    return ledger.checkpoints.slice(0, cap);
}

export function diffWorkspaceCheckpoint(
    storageRoot: string,
    sessionId: string,
    cwd: string,
    checkpointId: string,
    maxChars = 24_000,
    options: { missionId?: string } = {},
): { ok: true; checkpoint: WorkspaceCheckpointRecord; stat: string; diff: string; truncated: boolean } | { ok: false; error: string } {
    const ledger = readLedger(storageRoot, sessionId, options.missionId);
    const cp = ledger.checkpoints.find((c) => c.id === checkpointId);
    if (!cp) return { ok: false, error: `Checkpoint "${checkpointId}" not found for this ${options.missionId ? 'mission' : 'session'}.` };
    const cap = Math.max(1000, Math.min(64_000, maxChars));

    if (cp.mode === 'git') {
        if (!cp.treeSha) return { ok: false, error: `Checkpoint "${checkpointId}" is missing tree metadata.` };
        const repoRoot = existsSync(cp.rootPath) ? cp.rootPath : resolveGitRoot(cwd);
        if (!repoRoot) return { ok: false, error: 'Git repository is no longer available.' };
        const currentTree = buildCurrentGitTree(repoRoot);
        if (!currentTree.ok) return { ok: false, error: currentTree.error };
        const statRes = runGit(['diff', '--stat', cp.treeSha, currentTree.treeSha], repoRoot);
        const diffRes = runGit(['diff', '--no-color', cp.treeSha, currentTree.treeSha], repoRoot);
        if (!diffRes.ok) return { ok: false, error: diffRes.error };
        const rawDiff = diffRes.stdout;
        const truncated = rawDiff.length > cap;
        return {
            ok: true,
            checkpoint: cp,
            stat: statRes.ok ? statRes.stdout.trim() : '',
            diff: truncated ? `${rawDiff.slice(0, cap)}\n... (truncated ${rawDiff.length - cap} chars)` : rawDiff,
            truncated,
        };
    }

    // Non-Git diff summary
    const snapDir = fsSnapshotDir(storageRoot, sessionId, cp.id, options.missionId);
    const manifestPath = join(snapDir, 'manifest.json');
    if (!existsSync(manifestPath)) return { ok: false, error: `Snapshot files for "${checkpointId}" are missing.` };
    const snapManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, { sha256: string; size: number }>;
    const currentFiles = collectFsFiles(cp.rootPath);
    const currentMap = new Map<string, string>();
    for (const f of currentFiles) currentMap.set(f.rel, sha256File(f.abs));

    const added: string[] = [];
    const removed: string[] = [];
    const modified: string[] = [];

    for (const [rel, curHash] of currentMap) {
        if (!snapManifest[rel]) added.push(rel);
        else if (snapManifest[rel].sha256 !== curHash) modified.push(rel);
    }
    for (const rel of Object.keys(snapManifest)) {
        if (!currentMap.has(rel)) removed.push(rel);
    }

    const lines = [
        ...added.map((f) => `A  ${f}`),
        ...modified.map((f) => `M  ${f}`),
        ...removed.map((f) => `D  ${f}`),
    ];
    const stat = lines.length
        ? `${modified.length} modified, ${added.length} added, ${removed.length} removed since checkpoint`
        : 'Working directory matches checkpoint.';
    const rawDiff = lines.join('\n');
    const truncated = rawDiff.length > cap;
    return {
        ok: true,
        checkpoint: cp,
        stat,
        diff: truncated ? `${rawDiff.slice(0, cap)}\n... (truncated)` : rawDiff,
        truncated,
    };
}

export function restoreWorkspaceCheckpoint(
    storageRoot: string,
    sessionId: string,
    cwd: string,
    checkpointId: string,
    options: { backupCurrent?: boolean; missionId?: string } = {},
): {
    ok: true;
    restoredCheckpoint: WorkspaceCheckpointRecord;
    backupCheckpoint?: WorkspaceCheckpointRecord;
    restoredFiles: number;
    removedFiles: number;
    localWorkspaceOnly: true;
} | { ok: false; error: string } {
    const ledger = readLedger(storageRoot, sessionId, options.missionId);
    const cp = ledger.checkpoints.find((c) => c.id === checkpointId);
    if (!cp) return { ok: false, error: `Checkpoint "${checkpointId}" not found for this ${options.missionId ? 'mission' : 'session'}.` };

    let backupCheckpoint: WorkspaceCheckpointRecord | undefined;
    if (options.backupCurrent !== false) {
        const backup = createWorkspaceCheckpoint(storageRoot, sessionId, cwd, {
            label: `Auto-backup before restore (${cp.id})`,
            reason: `Automatic safety snapshot created before restoring checkpoint "${cp.label}"`,
            autoBackup: true,
            ...(options.missionId ? { missionId: options.missionId } : {}),
        });
        if (!backup.ok) {
            return { ok: false, error: `Aborted restore because safety backup failed: ${backup.error}` };
        }
        backupCheckpoint = backup.checkpoint;
    }

    if (cp.mode === 'git') {
        if (!cp.treeSha) return { ok: false, error: `Checkpoint "${checkpointId}" has no git tree.` };
        const repoRoot = existsSync(cp.rootPath) ? cp.rootPath : resolveGitRoot(cwd);
        if (!repoRoot) return { ok: false, error: 'Git repository is no longer available.' };

        const lsCurrent = runGit(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], repoRoot);
        if (!lsCurrent.ok) return { ok: false, error: lsCurrent.error };
        const currentFiles = lsCurrent.stdout.split('\0').filter(Boolean);

        const lsSnap = runGit(['ls-tree', '-r', '--name-only', '-z', cp.treeSha], repoRoot);
        if (!lsSnap.ok) return { ok: false, error: lsSnap.error };
        const snapFiles = lsSnap.stdout.split('\0').filter(Boolean);
        const snapSet = new Set(snapFiles);

        // Remove files added since checkpoint (never touch .git)
        let removedFiles = 0;
        for (const rel of currentFiles) {
            if (snapSet.has(rel)) continue;
            if (rel === '.git' || rel.startsWith('.git/')) continue;
            const full = resolve(repoRoot, rel);
            if (!full.startsWith(repoRoot)) continue;
            try {
                if (existsSync(full)) {
                    rmSync(full, { recursive: true, force: true });
                    removedFiles++;
                }
            } catch {}
        }

        // Materialize exact tree contents into working directory via temp index
        const tmpIdx = makeTempIndexPath();
        const env = { ...process.env, GIT_INDEX_FILE: tmpIdx };
        try {
            const rt = runGit(['read-tree', cp.treeSha], repoRoot, { env });
            if (!rt.ok) return { ok: false, error: `Failed to read checkpoint tree: ${rt.error}` };
            if (snapFiles.length > 0) {
                const co = runGit(['checkout-index', '-a', '-f'], repoRoot, { env });
                if (!co.ok) return { ok: false, error: `Failed to materialize checkpoint files: ${co.error}` };
            }
        } finally {
            cleanupTempFile(tmpIdx);
        }

        // Keep real index aligned with HEAD (never move HEAD/branch)
        const headCheck = runGit(['rev-parse', '--verify', 'HEAD'], repoRoot);
        if (headCheck.ok) {
            runGit(['reset', '--mixed', 'HEAD'], repoRoot);
        }

        return {
            ok: true,
            restoredCheckpoint: cp,
            ...(backupCheckpoint ? { backupCheckpoint } : {}),
            restoredFiles: snapFiles.length,
            removedFiles,
            localWorkspaceOnly: true,
        };
    }

    // Non-Git restore
    const snapDir = fsSnapshotDir(storageRoot, sessionId, cp.id, options.missionId);
    const filesRoot = join(snapDir, 'files');
    const manifestPath = join(snapDir, 'manifest.json');
    if (!existsSync(manifestPath)) return { ok: false, error: `Snapshot files for "${checkpointId}" are missing.` };
    const snapManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, { sha256: string; size: number }>;
    const snapKeys = new Set(Object.keys(snapManifest));

    const currentFiles = collectFsFiles(cp.rootPath);
    let removedFiles = 0;
    for (const f of currentFiles) {
        if (!snapKeys.has(f.rel)) {
            try {
                unlinkSync(f.abs);
                removedFiles++;
            } catch {}
        }
    }

    let restoredFiles = 0;
    for (const rel of snapKeys) {
        const src = join(filesRoot, rel);
        const dest = resolve(cp.rootPath, rel);
        if (!dest.startsWith(cp.rootPath) || !existsSync(src)) continue;
        mkdirSync(dirname(dest), { recursive: true });
        copyFileSync(src, dest);
        restoredFiles++;
    }

    return {
        ok: true,
        restoredCheckpoint: cp,
        ...(backupCheckpoint ? { backupCheckpoint } : {}),
        restoredFiles,
        removedFiles,
        localWorkspaceOnly: true,
    };
}

function validateSafeRelativeGitPath(repoRoot: string, rawPath: string): { ok: true; relPath: string; absPath: string } | { ok: false; error: string } {
    const trimmed = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!trimmed || isAbsolute(trimmed) || trimmed.includes('\0')) {
        return { ok: false, error: 'Invalid relative file path.' };
    }
    const segments = trimmed.split('/');
    if (segments.some((s) => s === '..' || s === '.git')) {
        return { ok: false, error: 'Path traversal or .git modification is not allowed.' };
    }
    const absPath = resolve(repoRoot, trimmed);
    const rootWithSep = repoRoot.endsWith('/') || repoRoot.endsWith('\\') ? repoRoot : `${repoRoot}${process.platform === 'win32' ? '\\' : '/'}`;
    if (!absPath.startsWith(rootWithSep)) {
        return { ok: false, error: 'Path escapes repository root.' };
    }
    return { ok: true, relPath: trimmed, absPath };
}

export function revertGitFile(
    cwd: string,
    rawPath: string,
): { ok: true; path: string; action: 'restored' | 'deleted_untracked' } | { ok: false; error: string } {
    const repoRoot = resolveGitRoot(cwd);
    if (!repoRoot) return { ok: false, error: 'Current workspace is not a Git repository.' };

    const check = validateSafeRelativeGitPath(repoRoot, rawPath);
    if (!check.ok) return check;

    // Check if file exists in HEAD
    const inHead = runGit(['cat-file', '-e', `HEAD:${check.relPath}`], repoRoot);
    if (inHead.ok) {
        // Unstage if staged, then restore from HEAD
        runGit(['reset', 'HEAD', '--', check.relPath], repoRoot);
        const co = runGit(['checkout', 'HEAD', '--', check.relPath], repoRoot);
        if (!co.ok) return { ok: false, error: `Failed to revert "${check.relPath}": ${co.error}` };
        return { ok: true, path: check.relPath, action: 'restored' };
    }

    // Not in HEAD: unstage if newly added to index, then remove untracked working copy
    runGit(['rm', '--cached', '-f', '--', check.relPath], repoRoot);
    if (existsSync(check.absPath)) {
        const st = statSync(check.absPath);
        if (st.isDirectory()) {
            return { ok: false, error: 'Refusing to recursively delete a directory.' };
        }
        unlinkSync(check.absPath);
    }
    return { ok: true, path: check.relPath, action: 'deleted_untracked' };
}

export function revertGitHunk(
    cwd: string,
    rawPath: string,
    patch: string,
): { ok: true; path: string } | { ok: false; error: string } {
    const repoRoot = resolveGitRoot(cwd);
    if (!repoRoot) return { ok: false, error: 'Current workspace is not a Git repository.' };

    const check = validateSafeRelativeGitPath(repoRoot, rawPath);
    if (!check.ok) return check;

    const normalizedPatch = patch.endsWith('\n') ? patch : `${patch}\n`;
    if (!normalizedPatch.includes('@@ ')) {
        return { ok: false, error: 'Invalid hunk patch: missing @@ header.' };
    }

    // Try reversing against working tree first
    const res = runGit(['apply', '-R', '--unidiff-zero', '--whitespace=nowarn', '-'], repoRoot, {
        input: normalizedPatch,
    });
    if (res.ok) {
        return { ok: true, path: check.relPath };
    }

    // Fallback: if the hunk was staged, try reversing from index + working tree
    const resIndex = runGit(['apply', '-R', '--index', '--unidiff-zero', '--whitespace=nowarn', '-'], repoRoot, {
        input: normalizedPatch,
    });
    if (resIndex.ok) {
        return { ok: true, path: check.relPath };
    }

    return { ok: false, error: `Failed to revert hunk in "${check.relPath}": ${res.error}` };
}
