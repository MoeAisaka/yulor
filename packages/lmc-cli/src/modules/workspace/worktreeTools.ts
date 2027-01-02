import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
    scrubSharedSandboxEnv,
    wrapCommandForSharedLinuxSandbox,
    type SharedLinuxSandboxOptions,
} from '@/daemon/linuxSandbox';
import { isInsideRoot } from '@/daemon/sharedAccountWorkspace';
import { getDisabledSshCommand, getEmptyHooksDir } from './gitWorkflowHandlers';
import {
    runWorktreeSetup,
    runWorktreeTeardown,
    type WorktreeSetupResult,
    type WorktreeTeardownResult,
} from './worktreeSetup';

const execFileAsync = promisify(execFile);

export type WorktreeToolResponse = { text: string; isError: boolean };

export interface ManagedWorktreeInfo {
    path: string;
    branch: string;
    headSha: string;
    isBare: boolean;
    isMain: boolean;
    isManaged: boolean;
    dirtyCount?: number;
    ahead?: number;
    behind?: number;
}

export interface CreateWorktreeResult {
    ok: true;
    repoRoot: string;
    worktreePath: string;
    branch: string;
    branchCreated: boolean;
    baseRef: string;
    headSha: string;
    setup?: WorktreeSetupResult;
}

export type GitExecFn = (cwd: string, args: string[], timeoutMs?: number) => Promise<{ stdout: string; stderr: string }>;

const defaultGitExec: GitExecFn = async (cwd, args, timeoutMs = 30_000) => {
    const res = await execFileAsync('git', ['-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', ...args], {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
    });
    return { stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
};

/**
 * Creates a fail-closed Git executor for Linux shared-member sessions:
 * neutralizes repo hooks, SSH, GPG, and external diff helpers and wraps `git` inside
 * `wrapCommandForSharedLinuxSandbox` (`bwrap`). Refuses execution if `bwrap` is unavailable.
 */
export function createSandboxedSharedGitExec(
    sharedEnv: NodeJS.ProcessEnv,
    opts?: Pick<SharedLinuxSandboxOptions, 'platform' | 'bwrapBin' | 'probeAvailable' | 'fsProbe' | 'hostHomeDir' | 'lmcHomeDir'>,
): GitExecFn {
    return async (cwd, args, timeoutMs = 30_000) => {
        const effectivePlatform = opts?.platform ?? process.platform;
        // Inside Linux bwrap (`--dev /dev`), `/dev/null` is a non-writable character device
        // so Git never executes repo hooks and an attacker cannot plant files under `/tmp`.
        const safeHooksPath = effectivePlatform === 'linux' ? '/dev/null' : getEmptyHooksDir();
        const neutralizedArgs = [
            '-c', 'core.fsmonitor=false',
            '-c', 'protocol.ext.allow=never',
            '-c', 'core.quotePath=false',
            '-c', `core.hooksPath=${safeHooksPath}`,
            '-c', `core.sshCommand=${getDisabledSshCommand()}`,
            '-c', 'commit.gpgsign=false',
            ...args,
        ];
        const wrapped = wrapCommandForSharedLinuxSandbox('git', neutralizedArgs, {
            ...opts,
            cwd,
            env: sharedEnv,
            engine: 'terminal',
        });
        if (!wrapped.sandboxed) {
            throw new Error(`Shared-host Git worktree requires Linux bwrap sandbox (${wrapped.reason ?? 'unavailable'}).`);
        }
        const res = await execFileAsync(wrapped.command, wrapped.args, {
            cwd,
            env: scrubSharedSandboxEnv(sharedEnv),
            timeout: timeoutMs,
            maxBuffer: 8 * 1024 * 1024,
            windowsHide: true,
        });
        return { stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
    };
}

export function sanitizeWorktreeSlug(input: string | undefined, fallbackPrefix = 'wt'): string {
    const cleaned = (input ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
    if (cleaned) return cleaned;
    return `${fallbackPrefix}-${Date.now().toString(36).slice(-5)}`;
}

// Restrict inputs to ref names (including one-level names) or object IDs.
// Check the original value before trimming, invoking Git or running hooks.
export function assertSafeGitRef(ref: string, label: string): void {
    if (typeof ref !== 'string' || !ref || ref === '@' || ref.startsWith('-') || ref.endsWith('.')
        || ref.includes('..') || ref.includes('@{') || /[\x00-\x20\x7f\s~^:?*[\]\\]/.test(ref)
        || ref.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'))) {
        throw new Error('Invalid Git ' + label);
    }
}

export function sanitizeBranchName(input: string | undefined, slug: string): string {
    const branch = input ?? 'lmc/wt/' + slug;
    assertSafeGitRef(branch, 'branch name');
    return branch;
}

export function managedWorktreesRootFor(repoRoot: string, confinedRoot?: string): string {
    const resolvedRepo = canonicalPath(repoRoot);
    const repoName = basename(resolvedRepo).replace(/[^A-Za-z0-9._-]+/g, '_') || 'repo';
    if (confinedRoot) {
        return join(canonicalPath(confinedRoot), '.lmc-worktrees', repoName);
    }
    const parent = dirname(resolvedRepo);
    return join(parent, '.lmc-worktrees', repoName);
}

function canonicalPath(p: string): string {
    const abs = resolve(p);
    try { return realpathSync(abs); } catch {
        // Walk up until an existing ancestor can be canonicalized (handles macOS /var -> /private/var
        // for not-yet-created subdirectories like .lmc-worktrees/<repo>).
        const suffix: string[] = [];
        let cursor = abs;
        while (true) {
            const parent = dirname(cursor);
            if (parent === cursor) return abs;
            suffix.unshift(basename(cursor));
            cursor = parent;
            try {
                return join(realpathSync(cursor), ...suffix);
            } catch {
                // keep climbing
            }
        }
    }
}

export function parsePorcelainWorktrees(output: string, mainRoot: string): ManagedWorktreeInfo[] {
    const blocks = output.trim().split(/\r?\n\r?\n/).filter((b) => b.trim().length > 0);
    const managedRoot = canonicalPath(managedWorktreesRootFor(mainRoot)).toLowerCase();
    const normMain = canonicalPath(mainRoot).toLowerCase();
    const list: ManagedWorktreeInfo[] = [];
    for (const block of blocks) {
        let wtPath = '';
        let headSha = '';
        let branch = '(detached)';
        let isBare = false;
        for (const rawLine of block.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length).trim();
            else if (line.startsWith('HEAD ')) headSha = line.slice('HEAD '.length).trim().slice(0, 12);
            else if (line.startsWith('branch ')) branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '');
            else if (line === 'bare') isBare = true;
        }
        if (!wtPath) continue;
        const normPath = canonicalPath(wtPath).toLowerCase();
        list.push({
            path: wtPath,
            branch,
            headSha,
            isBare,
            isMain: normPath === normMain,
            isManaged: normPath.startsWith(managedRoot),
        });
    }
    return list;
}

async function resolveMainRepoRoot(cwd: string, gitExec: GitExecFn): Promise<{ topLevel: string; mainRoot: string; isLinkedWorktree: boolean }> {
    const { stdout: topRaw } = await gitExec(cwd, ['rev-parse', '--show-toplevel']);
    const topLevel = canonicalPath(topRaw.trim());
    const { stdout: commonRaw } = await gitExec(cwd, ['rev-parse', '--git-common-dir']);
    const commonDir = canonicalPath(resolve(cwd, commonRaw.trim()));
    const { stdout: gitDirRaw } = await gitExec(cwd, ['rev-parse', '--git-dir']);
    const gitDir = canonicalPath(resolve(cwd, gitDirRaw.trim()));
    const isLinkedWorktree = gitDir.toLowerCase() !== commonDir.toLowerCase();
    const mainRoot = basename(commonDir) === '.git' ? dirname(commonDir) : topLevel;
    return { topLevel, mainRoot, isLinkedWorktree };
}

/** Roll back only resources from this launch. Never delete a pre-existing
 * branch or remove a branch if the worktree is still in use. */
export async function rollbackManagedWorktree(
    wt: Pick<CreateWorktreeResult, 'repoRoot' | 'worktreePath' | 'branch' | 'branchCreated'>,
    gitExec: GitExecFn = defaultGitExec,
): Promise<void> {
    if (wt.branchCreated) assertSafeGitRef(wt.branch, 'branch name');
    await gitExec(wt.repoRoot, ['worktree', 'remove', '--force', '--', wt.worktreePath], 30_000);
    if (wt.branchCreated) await gitExec(wt.repoRoot, ['branch', '-d', '--end-of-options', wt.branch], 15_000);
}

export async function createManagedWorktree(opts: {
    /** Separate launches with the same display name, even after slug truncation. */
    launchId?: string;
    repoDir: string;
    name?: string;
    branch?: string;
    baseRef?: string;
    confinedRoot?: string;
    skipSetup?: boolean;
    gitExec?: GitExecFn;
}): Promise<CreateWorktreeResult> {
    if (opts.confinedRoot && !isInsideRoot(opts.repoDir, opts.confinedRoot)) {
        throw new Error('Requested repository directory is outside the confined member workspace.');
    }
    const name = sanitizeWorktreeSlug(opts.name, 'task');
    const slug = opts.launchId
        ? name + '-' + createHash('sha256').update(opts.launchId).digest('hex').slice(0, 16)
        : name;
    const branch = sanitizeBranchName(opts.branch, slug);
    const baseRef = opts.baseRef ?? 'HEAD';
    assertSafeGitRef(baseRef, 'base_ref');
    const gitExec = opts.gitExec ?? defaultGitExec;
    const { mainRoot } = await resolveMainRepoRoot(opts.repoDir, gitExec);
    if (opts.confinedRoot && !isInsideRoot(mainRoot, opts.confinedRoot)) {
        throw new Error('Resolved Git repository root is outside the confined member workspace.');
    }
    const rootDir = managedWorktreesRootFor(mainRoot, opts.confinedRoot);
    if (opts.confinedRoot && !isInsideRoot(rootDir, opts.confinedRoot)) {
        throw new Error('Resolved worktree root is outside the confined member workspace.');
    }
    await mkdir(rootDir, { recursive: true });

    let candidate = join(rootDir, slug);
    if (existsSync(candidate)) {
        candidate = join(rootDir, `${slug}-${randomUUID().slice(0, 12)}`);
    }

    // Check if branch already exists; if so attach it, otherwise create -b from baseRef.
    let branchExists = false;
    try {
        await gitExec(mainRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
        branchExists = true;
    } catch {
        branchExists = false;
    }

    if (branchExists && opts.launchId && !opts.branch?.trim()) throw new Error('This launch already owns a branch.');
    if (branchExists) {
        await gitExec(mainRoot, ['worktree', 'add', candidate, branch]);
    } else {
        await gitExec(mainRoot, ['worktree', 'add', '-b', branch, candidate, baseRef]);
    }

    try {
        const { stdout: headRaw } = await gitExec(candidate, ['rev-parse', '--short', 'HEAD']);
        const setup = opts.skipSetup
            ? undefined
            : (await runWorktreeSetup({
                mainRoot,
                worktreePath: candidate,
                branch,
                name: slug,
                confinedRoot: opts.confinedRoot,
            })) ?? undefined;
        if (opts.launchId && setup?.ok === false) throw new Error('Worker worktree setup failed.');

        return {
            ok: true,
            repoRoot: mainRoot,
            worktreePath: candidate,
            branch,
            branchCreated: !branchExists,
            baseRef,
            headSha: headRaw.trim(),
            ...(setup ? { setup } : {}),
        };
    } catch (error) {
        await rollbackManagedWorktree({ repoRoot: mainRoot, worktreePath: candidate, branch, branchCreated: !branchExists }, gitExec)
            .catch(() => { throw new Error('Worktree setup and rollback failed. Inspect the launch branch before retrying.'); });
        throw error;
    }
}

export async function getSessionWorktreeStatus(cwd: string, gitExec: GitExecFn = defaultGitExec): Promise<{
    isGitRepo: boolean;
    isWorktree: boolean;
    repoRoot?: string;
    worktreePath?: string;
    branch?: string;
    mainBranch?: string;
    headSha?: string;
    dirtyCount?: number;
    ahead?: number;
    behind?: number;
}> {
    try {
        const { topLevel, mainRoot, isLinkedWorktree } = await resolveMainRepoRoot(cwd, gitExec);
        const { stdout: branchRaw } = await gitExec(topLevel, ['rev-parse', '--abbrev-ref', 'HEAD']);
        const { stdout: headRaw } = await gitExec(topLevel, ['rev-parse', '--short', 'HEAD']);
        const { stdout: statusRaw } = await gitExec(topLevel, ['status', '--porcelain']);
        const dirtyCount = statusRaw.trim() ? statusRaw.trim().split(/\r?\n/).length : 0;

        let mainBranch = 'main';
        try {
            const { stdout: mainB } = await gitExec(mainRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
            if (mainB.trim() && mainB.trim() !== 'HEAD') mainBranch = mainB.trim();
        } catch {}

        let ahead = 0;
        let behind = 0;
        if (isLinkedWorktree) {
            try {
                const { stdout: counts } = await gitExec(topLevel, ['rev-list', '--left-right', '--count', `${mainBranch}...HEAD`]);
                const parts = counts.trim().split(/\s+/).map(Number);
                if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
                    behind = parts[0];
                    ahead = parts[1];
                }
            } catch {}
        }

        return {
            isGitRepo: true,
            isWorktree: isLinkedWorktree,
            repoRoot: mainRoot,
            worktreePath: topLevel,
            branch: branchRaw.trim(),
            mainBranch,
            headSha: headRaw.trim(),
            dirtyCount,
            ahead,
            behind,
        };
    } catch {
        return { isGitRepo: false, isWorktree: false };
    }
}

export interface ManageWorktreeArgs {
    action: 'create' | 'list' | 'diff' | 'merge' | 'cleanup';
    repo?: string;
    name?: string;
    branch?: string;
    base_ref?: string;
    worktree_path?: string;
    strategy?: 'merge' | 'ff-only' | 'squash';
    delete_branch?: boolean;
    force?: boolean;
    skip_setup?: boolean;
    skip_teardown?: boolean;
    max_chars?: number;
}

export async function runManageWorktree(
    defaultCwd: string,
    args: ManageWorktreeArgs,
    gitExec: GitExecFn = defaultGitExec,
    opts?: { confinedRoot?: string },
): Promise<WorktreeToolResponse> {
    const repoDir = args.repo?.trim() || defaultCwd;
    const confinedRoot = opts?.confinedRoot;
    try {
        if (args.branch !== undefined) assertSafeGitRef(args.branch, 'branch name');
        if (args.base_ref !== undefined) assertSafeGitRef(args.base_ref, 'base_ref');
        if (confinedRoot && !isInsideRoot(repoDir, confinedRoot)) {
            return { text: 'Worktree operation failed: requested repository directory is outside the confined member workspace.', isError: true };
        }
        if (args.action === 'create') {
            const created = await createManagedWorktree({
                repoDir,
                name: args.name,
                branch: args.branch,
                baseRef: args.base_ref,
                confinedRoot,
                skipSetup: args.skip_setup,
                gitExec,
            });
            return { text: JSON.stringify(created, null, 2), isError: false };
        }

        const { mainRoot } = await resolveMainRepoRoot(repoDir, gitExec);
        if (confinedRoot && !isInsideRoot(mainRoot, confinedRoot)) {
            return { text: 'Worktree operation failed: resolved Git repository root is outside the confined member workspace.', isError: true };
        }
        const { stdout: listRaw } = await gitExec(mainRoot, ['worktree', 'list', '--porcelain']);
        const worktrees = parsePorcelainWorktrees(listRaw, mainRoot);

        if (args.action === 'list') {
            let mainBranch = 'HEAD';
            try {
                const { stdout } = await gitExec(mainRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
                if (stdout.trim()) mainBranch = stdout.trim();
            } catch {}
            for (const wt of worktrees) {
                if (wt.isBare || !existsSync(wt.path)) continue;
                try {
                    const { stdout: st } = await gitExec(wt.path, ['status', '--porcelain']);
                    wt.dirtyCount = st.trim() ? st.trim().split(/\r?\n/).length : 0;
                    if (!wt.isMain && mainBranch !== 'HEAD') {
                        const { stdout: cnt } = await gitExec(wt.path, ['rev-list', '--left-right', '--count', `${mainBranch}...HEAD`]);
                        const [behind, ahead] = cnt.trim().split(/\s+/).map(Number);
                        if (Number.isFinite(ahead)) wt.ahead = ahead;
                        if (Number.isFinite(behind)) wt.behind = behind;
                    }
                } catch {}
            }
            return { text: JSON.stringify({ repoRoot: mainRoot, mainBranch, worktrees }, null, 2), isError: false };
        }

        const findTarget = (): ManagedWorktreeInfo | undefined => {
            if (args.worktree_path?.trim()) {
                const needle = resolve(args.worktree_path.trim()).toLowerCase();
                return worktrees.find((w) => resolve(w.path).toLowerCase() === needle);
            }
            if (args.branch?.trim()) {
                return worktrees.find((w) => w.branch === args.branch!.trim());
            }
            const cur = resolve(repoDir).toLowerCase();
            return worktrees.find((w) => !w.isMain && resolve(w.path).toLowerCase() === cur);
        };

        if (args.action === 'diff') {
            const target = findTarget();
            const inspectDir = target?.path || (args.worktree_path?.trim() ? resolve(args.worktree_path.trim()) : repoDir);
            if (confinedRoot && !isInsideRoot(inspectDir, confinedRoot)) {
                return { text: 'Worktree operation failed: requested worktree path is outside the confined member workspace.', isError: true };
            }
            const branchRef = args.branch?.trim() || target?.branch;
            let baseRef = args.base_ref?.trim();
            if (!baseRef) {
                try {
                    const { stdout } = await gitExec(mainRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
                    baseRef = stdout.trim() && stdout.trim() !== 'HEAD' ? stdout.trim() : 'HEAD';
                } catch {
                    baseRef = 'HEAD';
                }
            }
            assertSafeGitRef(baseRef, 'base_ref');
            const maxChars = Math.min(64_000, Math.max(1000, args.max_chars ?? 24_000));
            const { stdout: status } = await gitExec(inspectDir, ['status', '--short']);
            const { stdout: statOut } = await gitExec(inspectDir, ['diff', '--no-ext-diff', '--no-textconv', '--stat', '--end-of-options', `${baseRef}...HEAD`, '--']).catch(() => ({ stdout: '' }));
            const { stdout: committedDiff } = await gitExec(inspectDir, ['diff', '--no-ext-diff', '--no-textconv', '--end-of-options', `${baseRef}...HEAD`, '--']).catch(() => ({ stdout: '' }));
            const { stdout: workingDiff } = await gitExec(inspectDir, ['diff', '--no-ext-diff', '--no-textconv']).catch(() => ({ stdout: '' }));
            const combined = [
                `# Worktree Diff (${branchRef || inspectDir} vs ${baseRef})`,
                '',
                '## Working Tree Status',
                status.trim() || '(clean)',
                '',
                '## Committed Stat',
                statOut.trim() || '(no ahead commits)',
                '',
                '## Diff',
                (committedDiff.trim() || workingDiff.trim() || '(no diff)'),
            ].join('\n');
            const out = combined.length > maxChars
                ? `${combined.slice(0, maxChars)}\n... (truncated ${combined.length - maxChars} chars)`
                : combined;
            return { text: out, isError: false };
        }

        if (args.action === 'merge') {
            const target = findTarget();
            const branchToMerge = args.branch?.trim() || target?.branch;
            if (!branchToMerge || branchToMerge === '(detached)') {
                return { text: 'Cannot merge: specify a branch or worktree with an active branch.', isError: true };
            }
            assertSafeGitRef(branchToMerge, 'branch name');
            if (target?.isMain) {
                return { text: 'Cannot merge the main worktree into itself.', isError: true };
            }
            // Guard: ensure main worktree is clean before merging
            const { stdout: mainStatus } = await gitExec(mainRoot, ['status', '--porcelain']);
            if (mainStatus.trim().length > 0) {
                return {
                    text: `Refused to merge into ${mainRoot}: main working tree has uncommitted changes.\n${mainStatus.trim()}`,
                    isError: true,
                };
            }
            if (args.base_ref?.trim()) {
                await gitExec(mainRoot, ['checkout', args.base_ref.trim()]);
            }
            const strategy = args.strategy ?? 'merge';
            const mergeArgs = strategy === 'ff-only'
                ? ['merge', '--ff-only', '--end-of-options', branchToMerge]
                : strategy === 'squash'
                    ? ['merge', '--squash', '--end-of-options', branchToMerge]
                    : ['merge', '--no-edit', '--end-of-options', branchToMerge];
            try {
                const { stdout } = await gitExec(mainRoot, mergeArgs);
                if (strategy === 'squash') {
                    await gitExec(mainRoot, ['commit', '-m', `chore(worktree): squash merge ${branchToMerge}`]);
                }
                const { stdout: newHead } = await gitExec(mainRoot, ['rev-parse', '--short', 'HEAD']);
                return {
                    text: JSON.stringify({
                        ok: true,
                        mergedBranch: branchToMerge,
                        strategy,
                        repoRoot: mainRoot,
                        headSha: newHead.trim(),
                        summary: stdout.trim(),
                    }, null, 2),
                    isError: false,
                };
            } catch (mergeError) {
                // Abort failed merge cleanly so main repo is never left half-merged
                await gitExec(mainRoot, ['merge', '--abort']).catch(() => {});
                const msg = mergeError instanceof Error ? mergeError.message : String(mergeError);
                return { text: `Merge failed and was cleanly aborted: ${msg}`, isError: true };
            }
        }

        if (args.action === 'cleanup') {
            const target = findTarget();
            const removePath = target?.path || args.worktree_path?.trim();
            if (!removePath) {
                return { text: 'Cannot cleanup: specify worktree_path or branch of the linked worktree.', isError: true };
            }
            if (confinedRoot && !isInsideRoot(removePath, confinedRoot)) {
                return { text: 'Worktree operation failed: requested cleanup path is outside the confined member workspace.', isError: true };
            }
            if (target?.isMain || resolve(removePath).toLowerCase() === resolve(mainRoot).toLowerCase()) {
                return { text: 'Refused to remove the main repository working tree.', isError: true };
            }
            const branchName = args.branch?.trim() || target?.branch;
            if (branchName && branchName !== '(detached)') assertSafeGitRef(branchName, 'branch name');
            let teardown: WorktreeTeardownResult | undefined;
            if (!args.skip_teardown) {
                teardown = (await runWorktreeTeardown({
                    mainRoot,
                    worktreePath: removePath,
                    branch: branchName && branchName !== '(detached)' ? branchName : undefined,
                    confinedRoot,
                })) ?? undefined;
            }
            const removeArgs = args.force ? ['worktree', 'remove', '--force', '--', removePath] : ['worktree', 'remove', '--', removePath];
            await gitExec(mainRoot, removeArgs);
            let deletedBranch: string | null = null;
            if (args.delete_branch && branchName && branchName !== '(detached)') {
                const delFlag = args.force ? '-D' : '-d';
                await gitExec(mainRoot, ['branch', delFlag, '--end-of-options', branchName]);
                deletedBranch = branchName;
            }
            return {
                text: JSON.stringify({
                    ok: true,
                    removedPath: removePath,
                    deletedBranch,
                    ...(teardown ? { teardown } : {}),
                }, null, 2),
                isError: false,
            };
        }

        return { text: `Unsupported worktree action: ${String(args.action)}`, isError: true };
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        return { text: `Worktree operation failed: ${msg}`, isError: true };
    }
}
