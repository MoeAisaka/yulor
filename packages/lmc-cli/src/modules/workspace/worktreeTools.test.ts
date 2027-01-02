import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
    createManagedWorktree,
    getSessionWorktreeStatus,
    rollbackManagedWorktree,
    runManageWorktree,
    sanitizeBranchName,
    sanitizeWorktreeSlug,
} from './worktreeTools';

function initTempGitRepo(): { root: string; repo: string } {
    const root = mkdtempSync(join(tmpdir(), 'lmc-wt-test-'));
    const repo = join(root, 'sample-repo');
    mkdirSync(repo, { recursive: true });
    const git = (args: string[], cwd = repo) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString('utf8');
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test User']);
    writeFileSync(join(repo, 'README.md'), '# hello\n');
    git(['add', 'README.md']);
    git(['commit', '-m', 'init']);
    return { root, repo };
}

describe('worktreeTools', () => {
    it('separates sibling launches and rolls back only the failed checkout', async () => {
        const { root, repo } = initTempGitRepo();
        try {
            const base = { repoDir: repo, name: 'same-name'.repeat(8) };
            const first = await createManagedWorktree({ ...base, launchId: 'run:one' });
            const next = await createManagedWorktree({ ...base, launchId: 'run:two' });
            expect(first.branch).not.toBe(next.branch);
            expect(first.worktreePath).not.toBe(next.worktreePath);
            await rollbackManagedWorktree(next);
            expect(existsSync(first.worktreePath)).toBe(true);
            expect(existsSync(next.worktreePath)).toBe(false);
            expect(execFileSync('git', ['branch', '--list', next.branch], { cwd: repo, encoding: 'utf8' }).trim()).toBe('');
            await expect(createManagedWorktree({ ...base, launchId: 'run:one' })).rejects.toThrow();
            expect(existsSync(first.worktreePath)).toBe(true);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it('cleans up after a post-add failure and preserves a pre-existing branch', async () => {
        const { root, repo } = initTempGitRepo();
        try {
            const git = (args: string[], cwd = repo) =>
                execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
            git(['branch', 'existing']);
            const gitExec = async (cwd: string, args: string[]) => {
                if (args.join(' ') === 'rev-parse --short HEAD') throw new Error('post-add');
                return { stdout: git(args, cwd), stderr: '' };
            };
            for (const branch of ['existing', 'fresh']) {
                await expect(createManagedWorktree({ repoDir: repo, branch, launchId: branch, gitExec })).rejects.toThrow('post-add');
                expect(git(['worktree', 'list', '--porcelain']).match(/^worktree /gm)).toHaveLength(1);
            }
            expect(git(['branch', '--list', 'existing', 'fresh'])).toBe('existing');
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it('sanitizes slugs and rejects malformed branch names', () => {
        expect(sanitizeWorktreeSlug('Feat / Auth 123')).toBe('feat-auth-123');
        expect(sanitizeBranchName(undefined, 'auth')).toBe('lmc/wt/auth');
        expect(() => sanitizeBranchName('--evil', 'x')).toThrow(/Invalid Git branch/);
        expect(() => sanitizeBranchName('a..b', 'x')).toThrow(/Invalid Git branch/);
    });

    it('creates, lists, diffs, merges, and cleans up an isolated Git worktree', async () => {
        const { root, repo } = initTempGitRepo();
        try {
            const created = await createManagedWorktree({ repoDir: repo, name: 'feature-x' });
            expect(created.ok).toBe(true);
            expect(created.branch).toBe('lmc/wt/feature-x');
            expect(existsSync(created.worktreePath)).toBe(true);

            // Commit a change inside the isolated worktree without touching main
            writeFileSync(join(created.worktreePath, 'feature.txt'), 'isolated change\n');
            execFileSync('git', ['add', 'feature.txt'], { cwd: created.worktreePath });
            execFileSync('git', ['commit', '-m', 'add feature'], { cwd: created.worktreePath });
            expect(existsSync(join(repo, 'feature.txt'))).toBe(false);

            // Status inside worktree detects linked worktree & +1 ahead commit
            const wtStatus = await getSessionWorktreeStatus(created.worktreePath);
            expect(wtStatus.isGitRepo).toBe(true);
            expect(wtStatus.isWorktree).toBe(true);
            expect(wtStatus.branch).toBe('lmc/wt/feature-x');
            expect(wtStatus.ahead).toBe(1);

            // List shows both main and managed worktree
            const listed = await runManageWorktree(repo, { action: 'list' });
            expect(listed.isError).toBe(false);
            const parsedList = JSON.parse(listed.text);
            expect(parsedList.worktrees.length).toBe(2);
            expect(parsedList.worktrees.some((w: any) => w.isManaged && w.branch === 'lmc/wt/feature-x')).toBe(true);

            // Diff shows feature.txt
            const diffed = await runManageWorktree(repo, { action: 'diff', branch: 'lmc/wt/feature-x' });
            expect(diffed.isError).toBe(false);
            expect(diffed.text).toContain('isolated change');

            // Refuses merge when main worktree has uncommitted changes
            writeFileSync(join(repo, 'README.md'), '# dirty main\n');
            const blockedMerge = await runManageWorktree(repo, { action: 'merge', branch: 'lmc/wt/feature-x' });
            expect(blockedMerge.isError).toBe(true);
            expect(blockedMerge.text).toContain('uncommitted changes');

            // Restore main & merge cleanly
            execFileSync('git', ['checkout', '--', 'README.md'], { cwd: repo });
            const merged = await runManageWorktree(repo, { action: 'merge', branch: 'lmc/wt/feature-x', strategy: 'ff-only' });
            expect(merged.isError).toBe(false);
            expect(readFileSync(join(repo, 'feature.txt'), 'utf8')).toContain('isolated change');

            // Cleanup removes worktree and deletes merged branch
            const cleaned = await runManageWorktree(repo, {
                action: 'cleanup',
                worktree_path: created.worktreePath,
                branch: 'lmc/wt/feature-x',
                delete_branch: true,
            });
            expect(cleaned.isError).toBe(false);
            expect(existsSync(created.worktreePath)).toBe(false);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('enforces confinedRoot before invoking git and keeps managed worktrees inside confinedRoot', async () => {
        const root = mkdtempSync(join(tmpdir(), 'lmc-wt-confined-'));
        const userRoot = join(root, 'member-root');
        const memberRepo = join(userRoot, 'projects', 'demo');
        const outsideRepo = join(root, 'host-owner-repo');
        mkdirSync(memberRepo, { recursive: true });
        mkdirSync(outsideRepo, { recursive: true });

        try {
            let gitCalled = false;
            await expect(
                createManagedWorktree({
                    repoDir: outsideRepo,
                    name: 'escape-attempt',
                    confinedRoot: userRoot,
                    gitExec: async () => {
                        gitCalled = true;
                        return { stdout: '', stderr: '' };
                    },
                }),
            ).rejects.toThrow(/outside the confined member workspace/i);
            expect(gitCalled).toBe(false);

            execFileSync('git', ['init', '-b', 'main'], { cwd: memberRepo });
            execFileSync('git', ['config', 'user.email', 'member@example.com'], { cwd: memberRepo });
            execFileSync('git', ['config', 'user.name', 'Member'], { cwd: memberRepo });
            writeFileSync(join(memberRepo, 'README.md'), '# member repo\n');
            execFileSync('git', ['add', 'README.md'], { cwd: memberRepo });
            execFileSync('git', ['commit', '-m', 'init'], { cwd: memberRepo });

            const created = await createManagedWorktree({
                repoDir: memberRepo,
                name: 'subtask',
                confinedRoot: userRoot,
            });
            expect(created.worktreePath.startsWith(join(realpathSync(userRoot), '.lmc-worktrees'))).toBe(true);
            expect(existsSync(created.worktreePath)).toBe(true);

            // An inside-root directory whose `.git` pointer resolves to an outside host repo must be rejected before worktree creation (P1-1)
            const pointerDir = join(userRoot, 'projects', 'git-pointer');
            mkdirSync(pointerDir, { recursive: true });
            execFileSync('git', ['init', '-b', 'main'], { cwd: outsideRepo });
            writeFileSync(join(pointerDir, '.git'), `gitdir: ${join(outsideRepo, '.git')}\n`);
            await expect(
                createManagedWorktree({
                    repoDir: pointerDir,
                    name: 'pointer-escape',
                    confinedRoot: userRoot,
                }),
            ).rejects.toThrow(/outside the confined member workspace/i);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('worktree ref validation', () => {
    it.each(['--output=out', '--orphan', '--force', '--strategy-option=ours', 'bad ref', 'a..b', 'a@{1}',
        'a\\b', '\nmain', 'main\x7f', 'a/.git', 'refs/heads/a.lock', 'a//b', '@', 'main.', 'main~1', 'a:b',
    ])('rejects invalid refs before invoking Git: %j', async ref => {
        const git = vi.fn();
        for (const action of ['create', 'diff', 'merge', 'cleanup'] as const) {
            for (const field of ['base_ref', 'branch']) {
                const result = await runManageWorktree('.', { action, [field]: ref }, git);
                expect(result.isError).toBe(true);
                expect(result.text).toContain('Invalid Git');
            }
        }
        await expect(createManagedWorktree({ repoDir: '.', branch: ref, gitExec: git })).rejects.toThrow('Invalid Git');
        await expect(createManagedWorktree({ repoDir: '.', baseRef: ref, gitExec: git })).rejects.toThrow('Invalid Git');
        expect(git).not.toHaveBeenCalled();
    });
    it.each(['main', 'feature/a-b', 'release/2.10.249', 'HEAD', '修复/测试'])('allows valid refs: %s', ref => {
        expect(sanitizeBranchName(ref, 'unused')).toBe(ref);
    });
});
