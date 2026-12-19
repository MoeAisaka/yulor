import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
    chmodSync,
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
    scrubSharedSandboxEnv,
    shouldEnableSharedLinuxSandbox,
    wrapCommandForSharedLinuxSandbox,
    type SharedLinuxSandboxOptions,
} from '@/daemon/linuxSandbox';
import { isInsideRoot } from '@/daemon/sharedAccountWorkspace';
import { stripSharedMemberPathsFromEnv } from '@/daemon/sharedUserEnv';
import { getDisabledSshCommand, getEmptyHooksDir } from './gitWorkflowHandlers';

export interface CheckpointSandboxOptions {
    confinedRoot?: string;
    sharedSandboxEnv?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    probeAvailable?: SharedLinuxSandboxOptions['probeAvailable'];
}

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

const SAFE_CHECKPOINT_ID_RE = /^cp-[a-z0-9]{1,24}-[a-f0-9]{6,16}$/;
const SAFE_GIT_SHA_RE = /^[a-f0-9]{40,64}$/;
const SAFE_CHECKPOINT_REF_RE = /^refs\/lmc-checkpoints\/[A-Za-z0-9._-]{1,80}\/cp-[a-z0-9]{1,24}-[a-f0-9]{6,16}$/;

function assertNoSymlinkSegments(baseRoot: string, targetPath: string): boolean {
    const absBase = resolve(baseRoot);
    const absTarget = resolve(targetPath);
    const rel = relative(absBase, absTarget);
    if (rel.startsWith('..') || isAbsolute(rel)) return false;
    // Allow `baseRoot` itself to be a symlink (e.g. owner's `~/.lmc` symlinked to another volume),
    // while strictly refusing any symlink segment below `baseRoot`.
    const resolvedBase = existsSync(absBase) ? canonicalPath(absBase) : absBase;
    const segments = rel ? rel.split(/[\\/]/).filter(Boolean) : [];
    let cursor = resolvedBase;
    for (const seg of segments) {
        cursor = join(cursor, seg);
        try {
            if (lstatSync(cursor).isSymbolicLink()) return false;
        } catch (err) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code === 'ENOENT') break;
            return false;
        }
    }
    return true;
}

function isValidCheckpointRecord(raw: unknown): raw is WorkspaceCheckpointRecord {
    if (!raw || typeof raw !== 'object') return false;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || !SAFE_CHECKPOINT_ID_RE.test(r.id)) return false;
    if (r.mode !== 'git' && r.mode !== 'fs') return false;
    if (typeof r.rootPath !== 'string' || !isAbsolute(r.rootPath) || r.rootPath.includes('\0')) return false;
    if (typeof r.label !== 'string' || typeof r.createdAt !== 'number') return false;
    if (r.refName !== undefined && (typeof r.refName !== 'string' || !SAFE_CHECKPOINT_REF_RE.test(r.refName))) return false;
    if (r.treeSha !== undefined && (typeof r.treeSha !== 'string' || !SAFE_GIT_SHA_RE.test(r.treeSha))) return false;
    if (r.commitSha !== undefined && (typeof r.commitSha !== 'string' || !SAFE_GIT_SHA_RE.test(r.commitSha))) return false;
    return true;
}

function validateSafeSnapshotRelPath(rootDir: string, rel: string): string | null {
    // Do NOT trim leading/trailing spaces so filenames like ` lead.txt` round-trip accurately!
    const norm = rel.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!norm || isAbsolute(norm) || norm.includes('\0') || /[\r\n]/.test(norm)) return null;
    const segs = norm.split('/');
    if (segs.some((s) => !s || s === '.' || s === '..' || s === '.git')) return null;
    const abs = resolve(rootDir, norm);
    if (!isInsideRoot(abs, rootDir)) return null;
    if (!assertNoSymlinkSegments(rootDir, abs)) return null;
    return abs;
}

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
    opts: {
        env?: NodeJS.ProcessEnv;
        input?: string;
        maxBuffer?: number;
        sandbox?: CheckpointSandboxOptions;
        extraPrefixFlags?: string[];
        allowNonLinuxNeutralized?: boolean;
    } = {},
): { ok: true; stdout: string } | { ok: false; error: string } {
    try {
        const sandbox = opts.sandbox;
        const effectivePlatform = sandbox?.platform ?? process.platform;
        const safeHooksPath = (sandbox?.sharedSandboxEnv && effectivePlatform === 'linux')
            ? '/dev/null'
            : getEmptyHooksDir();
        const baseFlags = ['--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never'];
        const untrustedFlags = (sandbox?.confinedRoot || sandbox?.sharedSandboxEnv)
            ? [
                '-c', 'core.quotePath=false',
                '-c', `core.hooksPath=${safeHooksPath}`,
                '-c', `core.sshCommand=${getDisabledSshCommand()}`,
                '-c', 'commit.gpgsign=false',
            ]
            : [];
        const fullArgs = [...baseFlags, ...untrustedFlags, ...(opts.extraPrefixFlags ?? []), ...args];
        const rawEnv = stripSharedMemberPathsFromEnv(opts.env ?? sandbox?.sharedSandboxEnv ?? process.env);

        let execCmd = 'git';
        let execArgs = fullArgs;
        let execEnv = rawEnv;

        if (sandbox?.sharedSandboxEnv) {
            if (effectivePlatform === 'linux' || !opts.allowNonLinuxNeutralized) {
                const wrapped = wrapCommandForSharedLinuxSandbox('git', fullArgs, {
                    cwd,
                    env: rawEnv,
                    platform: sandbox.platform,
                    probeAvailable: sandbox.probeAvailable,
                    engine: 'terminal',
                });
                if (!wrapped.sandboxed) {
                    return { ok: false, error: `Shared-host Git operation requires Linux bwrap sandbox (${wrapped.reason ?? 'unavailable'}).` };
                }
                execCmd = wrapped.command;
                execArgs = wrapped.args;
                execEnv = scrubSharedSandboxEnv(rawEnv);
            } else {
                execEnv = { ...scrubSharedSandboxEnv(rawEnv), GIT_TERMINAL_PROMPT: '0' };
            }
        }

        const stdout = execFileSync(execCmd, execArgs, {
            cwd,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
            maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
            env: execEnv,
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

function resolveGitRoot(cwd: string, sandbox?: CheckpointSandboxOptions): string | null {
    const res = runGit(['rev-parse', '--show-toplevel'], cwd, { sandbox });
    if (!res.ok) return null;
    const root = res.stdout.trim();
    if (!root) return null;
    const canonical = canonicalPath(root);
    if (sandbox?.confinedRoot && !isInsideRoot(canonical, sandbox.confinedRoot)) {
        return null;
    }
    return canonical;
}

function ledgerPath(storageRoot: string, sessionId: string, missionId?: string): string {
    if (missionId) return join(storageRoot, 'checkpoints', 'missions', sanitizeSlug(missionId), 'ledger.json');
    return join(storageRoot, 'checkpoints', sanitizeSlug(sessionId), 'ledger.json');
}

function fsSnapshotDir(storageRoot: string, sessionId: string, checkpointId: string, missionId?: string): string {
    if (!SAFE_CHECKPOINT_ID_RE.test(checkpointId)) {
        throw new Error(`Invalid checkpoint id: ${checkpointId}`);
    }
    if (missionId) return join(storageRoot, 'checkpoints', 'missions', sanitizeSlug(missionId), 'snapshots', checkpointId);
    return join(storageRoot, 'checkpoints', sanitizeSlug(sessionId), 'snapshots', checkpointId);
}

function readLedger(storageRoot: string, sessionId: string, missionId?: string): CheckpointLedger {
    const fp = ledgerPath(storageRoot, sessionId, missionId);
    if (!existsSync(fp)) {
        return { version: 1, sessionId, checkpoints: [] };
    }
    if (!assertNoSymlinkSegments(storageRoot, fp)) {
        throw new Error('Refusing to read checkpoint ledger through a symlink.');
    }
    try {
        const parsed = JSON.parse(readFileSync(fp, 'utf8'));
        if (parsed && parsed.version === 1 && Array.isArray(parsed.checkpoints)) {
            const validCheckpoints = parsed.checkpoints.filter(isValidCheckpointRecord);
            return { version: 1, sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : sessionId, checkpoints: validCheckpoints };
        }
    } catch {}
    return { version: 1, sessionId, checkpoints: [] };
}

function writeLedger(storageRoot: string, sessionId: string, ledger: CheckpointLedger, missionId?: string): void {
    const fp = ledgerPath(storageRoot, sessionId, missionId);
    if (!assertNoSymlinkSegments(storageRoot, fp)) {
        throw new Error('Refusing to write checkpoint ledger through a symlink.');
    }
    const dir = dirname(fp);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!assertNoSymlinkSegments(storageRoot, fp)) {
        throw new Error('Refusing to write checkpoint ledger through a symlink.');
    }
    const tmp = `${fp}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(ledger, null, 2), { encoding: 'utf8', mode: 0o600 });
    try {
        renameSync(tmp, fp);
        if (process.platform !== 'win32') {
            try { chmodSync(fp, 0o600); } catch {}
        }
    } catch (err) {
        try { unlinkSync(tmp); } catch {}
        throw err;
    }
}

function pruneOldCheckpoints(
    storageRoot: string,
    sessionId: string,
    ledger: CheckpointLedger,
    missionId?: string,
    sandbox?: CheckpointSandboxOptions,
): void {
    const pinned = ledger.checkpoints.filter((cp) => cp.pinnedBaseline);
    const normal = ledger.checkpoints.filter((cp) => !cp.pinnedBaseline);
    // Permanently preserve every pinned baseline (never drop the oldest mission baseline!).
    const normalAllowance = Math.max(0, MAX_CHECKPOINTS_PER_SESSION);
    if (normal.length <= normalAllowance) return;
    const overflow = normal.slice(normalAllowance);
    ledger.checkpoints = [...pinned, ...normal.slice(0, normalAllowance)].sort((a, b) => b.createdAt - a.createdAt);
    for (const cp of overflow) {
        if (!isValidCheckpointRecord(cp)) continue;
        if (cp.mode === 'git' && cp.refName && SAFE_CHECKPOINT_REF_RE.test(cp.refName) && existsSync(cp.rootPath)) {
            if (!sandbox?.confinedRoot || isInsideRoot(cp.rootPath, sandbox.confinedRoot)) {
                runGit(['update-ref', '-d', cp.refName], cp.rootPath, { sandbox });
            }
        } else if (cp.mode === 'fs' && !sandbox?.sharedSandboxEnv) {
            try {
                const snapDir = fsSnapshotDir(storageRoot, sessionId, cp.id, missionId);
                if (isInsideRoot(snapDir, storageRoot) && assertNoSymlinkSegments(storageRoot, snapDir)) {
                    rmSync(snapDir, { recursive: true, force: true });
                }
            } catch {}
        }
    }
}

function makeTempIndexPath(storageRoot?: string, sandbox?: CheckpointSandboxOptions): string {
    if (sandbox?.sharedSandboxEnv) {
        // Inside Linux bwrap, `<lmcHomeDir>/shared-checkpoints/<acct>` is masked, so place the
        // ephemeral GIT_INDEX_FILE inside the member's own writable TMPDIR / user root.
        const candidateDir = sandbox.sharedSandboxEnv.TMPDIR?.trim()
            || (sandbox.sharedSandboxEnv.LMC_SHARED_USER_ROOT?.trim() ? join(sandbox.sharedSandboxEnv.LMC_SHARED_USER_ROOT.trim(), '.tmp') : undefined);
        if (candidateDir && isAbsolute(candidateDir)) {
            const ownerRoot = sandbox.sharedSandboxEnv.LMC_SHARED_USER_ROOT?.trim() || sandbox.confinedRoot;
            if (!ownerRoot || assertNoSymlinkSegments(ownerRoot, candidateDir)) {
                mkdirSync(candidateDir, { recursive: true, mode: 0o700 });
                return join(candidateDir, `lmc-cp-idx-${process.pid}-${randomUUID().slice(0, 8)}`);
            }
        }
        throw new Error('Refused: shared-host temporary Git index path is missing or symlinked.');
    }
    return join(tmpdir(), `lmc-cp-idx-${process.pid}-${randomUUID().slice(0, 8)}`);
}

function cleanupTempFile(p: string, sandbox?: CheckpointSandboxOptions): void {
    try {
        if (sandbox?.sharedSandboxEnv) {
            const ownerRoot = sandbox.sharedSandboxEnv.LMC_SHARED_USER_ROOT?.trim() || sandbox.confinedRoot;
            if (ownerRoot && !assertNoSymlinkSegments(ownerRoot, dirname(p))) return;
        }
        if (existsSync(p)) unlinkSync(p);
    } catch {}
}

function buildCurrentGitTree(
    repoRoot: string,
    storageRoot?: string,
    sandbox?: CheckpointSandboxOptions,
): { ok: true; treeSha: string; fileCount: number } | { ok: false; error: string } {
    let tmpIdx: string;
    try {
        tmpIdx = makeTempIndexPath(storageRoot, sandbox);
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    const baseEnv = sandbox?.sharedSandboxEnv ?? process.env;
    const env = { ...baseEnv, GIT_INDEX_FILE: tmpIdx };
    try {
        const headCheck = runGit(['rev-parse', '--verify', 'HEAD'], repoRoot, { sandbox });
        if (headCheck.ok) {
            const rt = runGit(['read-tree', 'HEAD'], repoRoot, { env, sandbox });
            if (!rt.ok) return { ok: false, error: rt.error };
        }
        const add = runGit(['add', '-A', '--', '.'], repoRoot, { env, sandbox });
        if (!add.ok) return { ok: false, error: add.error };
        const wt = runGit(['write-tree'], repoRoot, { env, sandbox });
        if (!wt.ok) return { ok: false, error: wt.error };
        const treeSha = wt.stdout.trim();
        const ls = runGit(['ls-tree', '-r', '--name-only', treeSha], repoRoot, { sandbox });
        const fileCount = ls.ok ? ls.stdout.split('\n').filter(Boolean).length : 0;
        return { ok: true, treeSha, fileCount };
    } finally {
        cleanupTempFile(tmpIdx, sandbox);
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
    args: {
        label?: string;
        reason?: string;
        autoBackup?: boolean;
        pinnedBaseline?: boolean;
        missionId?: string;
        confinedRoot?: string;
        sharedSandboxEnv?: NodeJS.ProcessEnv;
        platform?: NodeJS.Platform;
        probeAvailable?: SharedLinuxSandboxOptions['probeAvailable'];
    } = {},
): { ok: true; checkpoint: WorkspaceCheckpointRecord } | { ok: false; error: string } {
    const absCwd = canonicalPath(cwd);
    if (!existsSync(absCwd)) {
        return { ok: false, error: `Workspace directory does not exist: ${cwd}` };
    }
    if (args.confinedRoot && !isInsideRoot(absCwd, args.confinedRoot)) {
        return { ok: false, error: 'Refused: checkpoint directory is outside the confined member workspace.' };
    }
    if (args.sharedSandboxEnv && !shouldEnableSharedLinuxSandbox(args.sharedSandboxEnv, {
        platform: args.platform,
        probeAvailable: args.probeAvailable,
    })) {
        return { ok: false, error: 'Refused: shared-host checkpoints require Linux bwrap sandbox.' };
    }
    const sandbox: CheckpointSandboxOptions | undefined = (args.confinedRoot || args.sharedSandboxEnv)
        ? {
            confinedRoot: args.confinedRoot,
            sharedSandboxEnv: args.sharedSandboxEnv,
            platform: args.platform,
            probeAvailable: args.probeAvailable,
        }
        : undefined;
    const now = Date.now();
    const id = `cp-${now.toString(36)}-${randomUUID().slice(0, 6)}`;
    const label = (args.label?.trim() || `Checkpoint ${new Date(now).toISOString().slice(11, 19)}`).slice(0, 120);
    const reason = args.reason?.trim() ? args.reason.trim().slice(0, 240) : undefined;

    const gitRoot = resolveGitRoot(absCwd, sandbox);
    if (gitRoot) {
        const treeRes = buildCurrentGitTree(gitRoot, storageRoot, sandbox);
        if (!treeRes.ok) return { ok: false, error: `Failed to snapshot git workspace: ${treeRes.error}` };

        const headRes = runGit(['rev-parse', '--verify', 'HEAD'], gitRoot, { sandbox });
        const headSha = headRes.ok ? headRes.stdout.trim() : undefined;
        const branchRes = runGit(['rev-parse', '--abbrev-ref', 'HEAD'], gitRoot, { sandbox });
        const branch = branchRes.ok ? branchRes.stdout.trim() : undefined;

        const commitArgs = ['commit-tree', treeRes.treeSha];
        if (headSha) commitArgs.push('-p', headSha);
        commitArgs.push('-m', `lmc-checkpoint: ${label}`);
        const baseEnv = sandbox?.sharedSandboxEnv ?? process.env;
        const commitEnv = {
            ...baseEnv,
            GIT_AUTHOR_NAME: baseEnv.GIT_AUTHOR_NAME || 'Yulor Checkpoint',
            GIT_AUTHOR_EMAIL: baseEnv.GIT_AUTHOR_EMAIL || 'checkpoint@yulor.local',
            GIT_COMMITTER_NAME: baseEnv.GIT_COMMITTER_NAME || 'Yulor Checkpoint',
            GIT_COMMITTER_EMAIL: baseEnv.GIT_COMMITTER_EMAIL || 'checkpoint@yulor.local',
        };
        const commitRes = runGit(commitArgs, gitRoot, { env: commitEnv, sandbox });
        if (!commitRes.ok) return { ok: false, error: `Failed to record checkpoint commit: ${commitRes.error}` };
        const commitSha = commitRes.stdout.trim();

        const refScope = args.missionId ? `mission-${sanitizeSlug(args.missionId)}` : sanitizeSlug(sessionId);
        const refName = `refs/lmc-checkpoints/${refScope}/${id}`;
        const refRes = runGit(['update-ref', refName, commitSha], gitRoot, { sandbox });
        if (!refRes.ok) return { ok: false, error: `Failed to pin checkpoint ref: ${refRes.error}` };

        const statusRes = runGit(['status', '--porcelain'], gitRoot, { sandbox });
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
            ...(args.autoBackup ? { autoBackup: true } : {}),
            ...(args.pinnedBaseline ? { pinnedBaseline: true } : {}),
        };

        try {
            const ledger = readLedger(storageRoot, sessionId, args.missionId);
            ledger.checkpoints.unshift(record);
            pruneOldCheckpoints(storageRoot, sessionId, ledger, args.missionId, sandbox);
            writeLedger(storageRoot, sessionId, ledger, args.missionId);
            return { ok: true, checkpoint: record };
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    }

    // Shared hosts MUST use Git checkpoints so all workspace reads/writes execute strictly inside Linux bwrap.
    if (sandbox?.sharedSandboxEnv) {
        return { ok: false, error: 'Refused: shared-host checkpoints require a Git repository so all file operations execute inside Linux bwrap.' };
    }

    // Non-Git directory fallback (owner sessions only)
    const files = collectFsFiles(absCwd);
    const snapDir = fsSnapshotDir(storageRoot, sessionId, id, args.missionId);
    if (!assertNoSymlinkSegments(storageRoot, snapDir)) {
        return { ok: false, error: 'Refused: checkpoint snapshot storage path contains a symlink.' };
    }
    const filesRoot = join(snapDir, 'files');
    mkdirSync(filesRoot, { recursive: true });
    const manifest: Record<string, { sha256: string; size: number }> = {};

    for (const f of files) {
        const dest = validateSafeSnapshotRelPath(filesRoot, f.rel);
        if (!dest) continue;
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
        ...(args.autoBackup ? { autoBackup: true } : {}),
        ...(args.pinnedBaseline ? { pinnedBaseline: true } : {}),
    };
    try {
        const ledger = readLedger(storageRoot, sessionId, args.missionId);
        ledger.checkpoints.unshift(record);
        pruneOldCheckpoints(storageRoot, sessionId, ledger, args.missionId, sandbox);
        writeLedger(storageRoot, sessionId, ledger, args.missionId);
        return { ok: true, checkpoint: record };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export function listWorkspaceCheckpoints(
    storageRoot: string,
    sessionId: string,
    limit = 20,
    options: { missionId?: string } = {},
): WorkspaceCheckpointRecord[] {
    try {
        const ledger = readLedger(storageRoot, sessionId, options.missionId);
        const cap = Math.max(1, Math.min(100, limit));
        return ledger.checkpoints.slice(0, cap);
    } catch {
        return [];
    }
}

export function diffWorkspaceCheckpoint(
    storageRoot: string,
    sessionId: string,
    cwd: string,
    checkpointId: string,
    maxChars = 24_000,
    options: {
        missionId?: string;
        confinedRoot?: string;
        sharedSandboxEnv?: NodeJS.ProcessEnv;
        platform?: NodeJS.Platform;
        probeAvailable?: SharedLinuxSandboxOptions['probeAvailable'];
    } = {},
): { ok: true; checkpoint: WorkspaceCheckpointRecord; stat: string; diff: string; truncated: boolean } | { ok: false; error: string } {
    if (!SAFE_CHECKPOINT_ID_RE.test(checkpointId)) {
        return { ok: false, error: `Invalid checkpoint id "${checkpointId}".` };
    }
    let ledger: CheckpointLedger;
    try {
        ledger = readLedger(storageRoot, sessionId, options.missionId);
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    const cp = ledger.checkpoints.find((c) => c.id === checkpointId);
    if (!cp) return { ok: false, error: `Checkpoint "${checkpointId}" not found for this ${options.missionId ? 'mission' : 'session'}.` };
    if (options.confinedRoot && !isInsideRoot(cp.rootPath, options.confinedRoot)) {
        return { ok: false, error: 'Refused: checkpoint root is outside the confined member workspace.' };
    }
    if (options.sharedSandboxEnv && !shouldEnableSharedLinuxSandbox(options.sharedSandboxEnv, {
        platform: options.platform,
        probeAvailable: options.probeAvailable,
    })) {
        return { ok: false, error: 'Refused: shared-host checkpoints require Linux bwrap sandbox.' };
    }
    const sandbox: CheckpointSandboxOptions | undefined = (options.confinedRoot || options.sharedSandboxEnv)
        ? {
            confinedRoot: options.confinedRoot,
            sharedSandboxEnv: options.sharedSandboxEnv,
            platform: options.platform,
            probeAvailable: options.probeAvailable,
        }
        : undefined;
    const cap = Math.max(1000, Math.min(64_000, maxChars));

    if (cp.mode === 'git') {
        if (!cp.treeSha) return { ok: false, error: `Checkpoint "${checkpointId}" is missing tree metadata.` };
        const repoRoot = existsSync(cp.rootPath) ? cp.rootPath : resolveGitRoot(cwd, sandbox);
        if (!repoRoot) return { ok: false, error: 'Git repository is no longer available.' };
        if (options.confinedRoot && !isInsideRoot(repoRoot, options.confinedRoot)) {
            return { ok: false, error: 'Refused: Git repository is outside the confined member workspace.' };
        }
        const currentTree = buildCurrentGitTree(repoRoot, storageRoot, sandbox);
        if (!currentTree.ok) return { ok: false, error: currentTree.error };
        const statRes = runGit(['diff', '--no-ext-diff', '--no-textconv', '--stat', cp.treeSha, currentTree.treeSha], repoRoot, { sandbox });
        const diffRes = runGit(['diff', '--no-ext-diff', '--no-textconv', '--no-color', cp.treeSha, currentTree.treeSha], repoRoot, { sandbox });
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

    // Non-Git diff summary (owner sessions only; shared hosts forbid unsandboxed host FS operations)
    if (sandbox?.sharedSandboxEnv) {
        return { ok: false, error: 'Refused: non-Git filesystem checkpoints are disabled on shared hosts.' };
    }
    const snapDir = fsSnapshotDir(storageRoot, sessionId, cp.id, options.missionId);
    if (!assertNoSymlinkSegments(storageRoot, snapDir)) {
        return { ok: false, error: 'Refused: checkpoint snapshot storage path contains a symlink.' };
    }
    const manifestPath = join(snapDir, 'manifest.json');
    if (!existsSync(manifestPath) || lstatSync(manifestPath).isSymbolicLink()) {
        return { ok: false, error: `Snapshot files for "${checkpointId}" are missing.` };
    }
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
    options: {
        backupCurrent?: boolean;
        missionId?: string;
        confinedRoot?: string;
        sharedSandboxEnv?: NodeJS.ProcessEnv;
        platform?: NodeJS.Platform;
        probeAvailable?: SharedLinuxSandboxOptions['probeAvailable'];
    } = {},
): {
    ok: true;
    restoredCheckpoint: WorkspaceCheckpointRecord;
    backupCheckpoint?: WorkspaceCheckpointRecord;
    restoredFiles: number;
    removedFiles: number;
    localWorkspaceOnly: true;
} | { ok: false; error: string } {
    if (!SAFE_CHECKPOINT_ID_RE.test(checkpointId)) {
        return { ok: false, error: `Invalid checkpoint id "${checkpointId}".` };
    }
    let ledger: CheckpointLedger;
    try {
        ledger = readLedger(storageRoot, sessionId, options.missionId);
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    const cp = ledger.checkpoints.find((c) => c.id === checkpointId);
    if (!cp) return { ok: false, error: `Checkpoint "${checkpointId}" not found for this ${options.missionId ? 'mission' : 'session'}.` };
    if (options.confinedRoot && !isInsideRoot(cp.rootPath, options.confinedRoot)) {
        return { ok: false, error: 'Refused: checkpoint root is outside the confined member workspace.' };
    }
    if (options.sharedSandboxEnv && !shouldEnableSharedLinuxSandbox(options.sharedSandboxEnv, {
        platform: options.platform,
        probeAvailable: options.probeAvailable,
    })) {
        return { ok: false, error: 'Refused: shared-host checkpoints require Linux bwrap sandbox.' };
    }
    const sandbox: CheckpointSandboxOptions | undefined = (options.confinedRoot || options.sharedSandboxEnv)
        ? {
            confinedRoot: options.confinedRoot,
            sharedSandboxEnv: options.sharedSandboxEnv,
            platform: options.platform,
            probeAvailable: options.probeAvailable,
        }
        : undefined;

    let backupCheckpoint: WorkspaceCheckpointRecord | undefined;
    if (options.backupCurrent !== false) {
        const backup = createWorkspaceCheckpoint(storageRoot, sessionId, cwd, {
            label: `Auto-backup before restore (${cp.id})`,
            reason: `Automatic safety snapshot created before restoring checkpoint "${cp.label}"`,
            autoBackup: true,
            ...(options.missionId ? { missionId: options.missionId } : {}),
            ...(options.confinedRoot ? { confinedRoot: options.confinedRoot } : {}),
            ...(options.sharedSandboxEnv ? { sharedSandboxEnv: options.sharedSandboxEnv } : {}),
            ...(options.platform ? { platform: options.platform } : {}),
            ...(options.probeAvailable ? { probeAvailable: options.probeAvailable } : {}),
        });
        if (!backup.ok) {
            return { ok: false, error: `Aborted restore because safety backup failed: ${backup.error}` };
        }
        backupCheckpoint = backup.checkpoint;
    }

    if (cp.mode === 'git') {
        if (!cp.treeSha) return { ok: false, error: `Checkpoint "${checkpointId}" has no git tree.` };
        const repoRoot = existsSync(cp.rootPath) ? cp.rootPath : resolveGitRoot(cwd, sandbox);
        if (!repoRoot) return { ok: false, error: 'Git repository is no longer available.' };
        if (options.confinedRoot && !isInsideRoot(repoRoot, options.confinedRoot)) {
            return { ok: false, error: 'Refused: Git repository is outside the confined member workspace.' };
        }

        const lsCurrent = runGit(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], repoRoot, { sandbox });
        if (!lsCurrent.ok) return { ok: false, error: lsCurrent.error };
        const currentFiles = lsCurrent.stdout.split('\0').filter(Boolean);

        const lsSnap = runGit(['ls-tree', '-r', '--name-only', '-z', cp.treeSha], repoRoot, { sandbox });
        if (!lsSnap.ok) return { ok: false, error: lsSnap.error };
        const snapFiles = lsSnap.stdout.split('\0').filter(Boolean);
        const snapSet = new Set(snapFiles);

        // Remove files added since checkpoint AND materialize exact tree contents:
        // - When `sandbox?.sharedSandboxEnv` is active, perform 100% of file deletions and materialization
        //   INSIDE Linux `bwrap` via Git (`git add -A`, `git rm -rf`, `git read-tree`, `git checkout-index`,
        //   `git reset`) so zero unsandboxed host FS operations ever touch member directories.
        const toRemove = currentFiles.filter((rel) => !snapSet.has(rel) && rel !== '.git' && !rel.startsWith('.git/'));
        let removedFiles = 0;

        let tmpIdx: string;
        try {
            tmpIdx = makeTempIndexPath(storageRoot, sandbox);
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        const baseEnv = sandbox?.sharedSandboxEnv ?? process.env;
        const env = { ...baseEnv, GIT_INDEX_FILE: tmpIdx };
        try {
            if (sandbox?.sharedSandboxEnv) {
                if (toRemove.length > 0) {
                    const stageAll = runGit(['add', '-A', '--', '.'], repoRoot, { env, sandbox });
                    if (!stageAll.ok) return { ok: false, error: `Failed to stage working tree for cleanup: ${stageAll.error}` };
                    const BATCH = 80;
                    for (let i = 0; i < toRemove.length; i += BATCH) {
                        const batch = toRemove.slice(i, i + BATCH);
                        const rmRes = runGit(['rm', '-rf', '-f', '-q', '--ignore-unmatch', '--', ...batch], repoRoot, { env, sandbox });
                        if (!rmRes.ok) return { ok: false, error: `Failed to remove added files inside sandbox: ${rmRes.error}` };
                        removedFiles += batch.length;
                    }
                    // Clean any empty directories or newly ignored leftovers inside sandbox
                    runGit(['clean', '-fd', '--', ...toRemove.slice(0, BATCH)], repoRoot, { env, sandbox });
                }
            } else {
                for (const rel of toRemove) {
                    const full = resolve(repoRoot, rel);
                    if (!isInsideRoot(full, repoRoot)) continue;
                    try {
                        const st = lstatSync(full);
                        if (st.isSymbolicLink()) {
                            unlinkSync(full);
                            removedFiles++;
                        } else if (existsSync(full)) {
                            rmSync(full, { recursive: true, force: true });
                            removedFiles++;
                        }
                    } catch {}
                }
            }

            const rt = runGit(['read-tree', cp.treeSha], repoRoot, { env, sandbox });
            if (!rt.ok) return { ok: false, error: `Failed to read checkpoint tree: ${rt.error}` };
            if (snapFiles.length > 0) {
                const co = runGit(['checkout-index', '-a', '-f'], repoRoot, { env, sandbox });
                if (!co.ok) return { ok: false, error: `Failed to materialize checkpoint files: ${co.error}` };
            }
        } finally {
            cleanupTempFile(tmpIdx);
        }

        // Keep real index aligned with HEAD (never move HEAD/branch), ALWAYS passing `{ sandbox }`!
        const headCheck = runGit(['rev-parse', '--verify', 'HEAD'], repoRoot, { sandbox });
        if (headCheck.ok) {
            runGit(['reset', '--mixed', 'HEAD'], repoRoot, { sandbox });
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

    // Non-Git restore (owner sessions only; shared hosts forbid unsandboxed host FS operations)
    if (sandbox?.sharedSandboxEnv) {
        return { ok: false, error: 'Refused: non-Git filesystem checkpoints are disabled on shared hosts.' };
    }
    const snapDir = fsSnapshotDir(storageRoot, sessionId, cp.id, options.missionId);
    if (!assertNoSymlinkSegments(storageRoot, snapDir)) {
        return { ok: false, error: 'Refused: checkpoint snapshot storage path contains a symlink.' };
    }
    const filesRoot = join(snapDir, 'files');
    const manifestPath = join(snapDir, 'manifest.json');
    if (!existsSync(manifestPath) || lstatSync(manifestPath).isSymbolicLink()) {
        return { ok: false, error: `Snapshot files for "${checkpointId}" are missing.` };
    }
    const snapManifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, { sha256: string; size: number }>;
    const snapKeys = new Set(Object.keys(snapManifest));

    const currentFiles = collectFsFiles(cp.rootPath);
    let removedFiles = 0;
    for (const f of currentFiles) {
        if (!snapKeys.has(f.rel)) {
            try {
                if (assertNoSymlinkSegments(cp.rootPath, f.abs)) {
                    unlinkSync(f.abs);
                    removedFiles++;
                }
            } catch {}
        }
    }

    let restoredFiles = 0;
    for (const rel of snapKeys) {
        const src = validateSafeSnapshotRelPath(filesRoot, rel);
        const dest = validateSafeSnapshotRelPath(cp.rootPath, rel);
        if (!src || !dest || !existsSync(src)) continue;
        try {
            if (lstatSync(src).isSymbolicLink()) continue;
        } catch {
            continue;
        }
        mkdirSync(dirname(dest), { recursive: true });
        if (!assertNoSymlinkSegments(cp.rootPath, dest)) continue;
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

function collectFilterDisableFlagsSync(
    repoRoot: string,
    sandbox?: CheckpointSandboxOptions,
    allowNonLinuxNeutralized = false,
): { ok: true; flags: string[] } | { ok: false; error: string } {
    if (!sandbox?.confinedRoot && !sandbox?.sharedSandboxEnv) {
        return { ok: true, flags: [] };
    }
    const cfg = runGit(['config', '--list', '--null'], repoRoot, { sandbox, allowNonLinuxNeutralized });
    if (!cfg.ok) return { ok: false, error: cfg.error };
    const flags: string[] = [];
    const seen = new Set<string>();
    for (const entry of cfg.stdout.split('\0')) {
        const nl = entry.indexOf('\n');
        const key = (nl >= 0 ? entry.slice(0, nl) : entry).trim();
        if (!key.startsWith('filter.')) continue;
        const m = /^filter\.([^.]+)\.(clean|smudge|process|required)$/i.exec(key);
        if (!m) {
            return { ok: false, error: `Refused: unsupported Git filter configuration (${key}).` };
        }
        const kind = m[2].toLowerCase();
        const normKey = `filter.${m[1]}.${kind}`;
        if (!seen.has(normKey)) {
            seen.add(normKey);
            flags.push('-c', kind === 'required' ? `${normKey}=false` : `${normKey}=`);
        }
    }
    return { ok: true, flags };
}

function validateRevertPatchTarget(patch: string, expectedRelPath: string): { ok: true } | { ok: false; error: string } {
    let sawHeader = false;
    let inHunk = false;
    for (const line of patch.split('\n')) {
        if (line.startsWith('@@ ')) {
            inHunk = true;
            continue;
        }
        if (inHunk && (line.startsWith(' ') || line.startsWith('+') || line.startsWith('-') || line === '' || line.startsWith('\\'))) {
            if (!line.startsWith('diff --git ')) continue;
            inHunk = false;
        }
        if (line.startsWith('--- ') || line.startsWith('+++ ')) {
            const rawTarget = line.slice(4).split('\t')[0].trim();
            if (rawTarget === '/dev/null') continue;
            sawHeader = true;
            const unquoted = rawTarget.startsWith('"') && rawTarget.endsWith('"')
                ? rawTarget.slice(1, -1)
                : rawTarget;
            const stripped = unquoted.replace(/^[ab]\//, '');
            if (stripped !== expectedRelPath) {
                return { ok: false, error: `Patch header target "${stripped}" does not match "${expectedRelPath}".` };
            }
        }
    }
    if (!sawHeader) return { ok: false, error: 'Invalid hunk patch: missing file headers.' };
    return { ok: true };
}

export function revertGitFile(
    cwd: string,
    rawPath: string,
    sandbox?: CheckpointSandboxOptions,
): { ok: true; path: string; action: 'restored' | 'deleted_untracked' } | { ok: false; error: string } {
    const isUntrusted = Boolean(sandbox?.confinedRoot || sandbox?.sharedSandboxEnv);
    const gitOpts = isUntrusted ? { sandbox, allowNonLinuxNeutralized: true } : {};
    const topRes = runGit(['rev-parse', '--show-toplevel'], cwd, gitOpts);
    if (!topRes.ok || !topRes.stdout.trim()) {
        return {
            ok: false,
            error: isUntrusted && !topRes.ok && /bwrap|sandbox/i.test(topRes.error)
                ? topRes.error
                : 'Current workspace is not a Git repository.',
        };
    }
    const repoRoot = topRes.stdout.trim();
    if (sandbox?.confinedRoot && !isInsideRoot(repoRoot, sandbox.confinedRoot)) {
        return { ok: false, error: 'Refused: Git repository escapes confined workspace root.' };
    }

    const check = validateSafeRelativeGitPath(repoRoot, rawPath);
    if (!check.ok) return check;

    const filterCheck = collectFilterDisableFlagsSync(repoRoot, sandbox, true);
    if (!filterCheck.ok) return filterCheck;
    const execOpts = { ...gitOpts, extraPrefixFlags: filterCheck.flags };

    // Check if file exists in HEAD
    const inHead = runGit(['cat-file', '-e', `HEAD:${check.relPath}`], repoRoot, execOpts);
    if (inHead.ok) {
        // Unstage if staged, then restore from HEAD
        runGit(['reset', 'HEAD', '--', check.relPath], repoRoot, execOpts);
        const co = runGit(['checkout', 'HEAD', '--', check.relPath], repoRoot, execOpts);
        if (!co.ok) return { ok: false, error: `Failed to revert "${check.relPath}": ${co.error}` };
        return { ok: true, path: check.relPath, action: 'restored' };
    }

    // Not in HEAD: unstage if newly added to index, then remove untracked working copy.
    // On shared/untrusted repos, delete strictly via `git clean -f -- <path>` inside the sandbox
    // (never host `unlinkSync`, and without `-d` Git refuses directory deletion natively).
    runGit(['rm', '--cached', '-f', '--', check.relPath], repoRoot, execOpts);
    if (isUntrusted) {
        const clean = runGit(['clean', '-f', '--', check.relPath], repoRoot, execOpts);
        if (!clean.ok) return { ok: false, error: `Failed to remove untracked "${check.relPath}": ${clean.error}` };
        return { ok: true, path: check.relPath, action: 'deleted_untracked' };
    }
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
    sandbox?: CheckpointSandboxOptions,
): { ok: true; path: string } | { ok: false; error: string } {
    const isUntrusted = Boolean(sandbox?.confinedRoot || sandbox?.sharedSandboxEnv);
    const gitOpts = isUntrusted ? { sandbox, allowNonLinuxNeutralized: true } : {};
    const topRes = runGit(['rev-parse', '--show-toplevel'], cwd, gitOpts);
    if (!topRes.ok || !topRes.stdout.trim()) {
        return {
            ok: false,
            error: isUntrusted && !topRes.ok && /bwrap|sandbox/i.test(topRes.error)
                ? topRes.error
                : 'Current workspace is not a Git repository.',
        };
    }
    const repoRoot = topRes.stdout.trim();
    if (sandbox?.confinedRoot && !isInsideRoot(repoRoot, sandbox.confinedRoot)) {
        return { ok: false, error: 'Refused: Git repository escapes confined workspace root.' };
    }

    const check = validateSafeRelativeGitPath(repoRoot, rawPath);
    if (!check.ok) return check;

    const normalizedPatch = patch.endsWith('\n') ? patch : `${patch}\n`;
    if (!normalizedPatch.includes('@@ ')) {
        return { ok: false, error: 'Invalid hunk patch: missing @@ header.' };
    }
    if (isUntrusted) {
        const patchCheck = validateRevertPatchTarget(normalizedPatch, check.relPath);
        if (!patchCheck.ok) return patchCheck;
    }

    const filterCheck = collectFilterDisableFlagsSync(repoRoot, sandbox, true);
    if (!filterCheck.ok) return filterCheck;
    const execOpts = { ...gitOpts, extraPrefixFlags: filterCheck.flags, input: normalizedPatch };

    // Try reversing against working tree first
    const res = runGit(['apply', '-R', '--unidiff-zero', '--whitespace=nowarn', '-'], repoRoot, execOpts);
    if (res.ok) {
        return { ok: true, path: check.relPath };
    }

    // Fallback: if the hunk was staged, try reversing from index + working tree
    const resIndex = runGit(['apply', '-R', '--index', '--unidiff-zero', '--whitespace=nowarn', '-'], repoRoot, execOpts);
    if (resIndex.ok) {
        return { ok: true, path: check.relPath };
    }

    return { ok: false, error: `Failed to revert hunk in "${check.relPath}": ${res.error}` };
}
