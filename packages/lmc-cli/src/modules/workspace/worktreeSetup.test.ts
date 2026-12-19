import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    formatWorktreeSetupSummary,
    parseWorktreeSetupYaml,
    runWorktreeSetup,
} from './worktreeSetup';
import { createManagedWorktree, runManageWorktree } from './worktreeTools';

function initRepo(): { root: string; repo: string } {
    const root = mkdtempSync(join(tmpdir(), 'yulor-wt-setup-'));
    const repo = join(root, 'demo-app');
    mkdirSync(repo, { recursive: true });
    const git = (args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);
    writeFileSync(join(repo, 'README.md'), '# demo\n');
    git(['add', 'README.md']);
    git(['commit', '-m', 'init']);
    return { root, repo };
}

describe('worktreeSetup (yulor.yaml)', () => {
    it('parses copyFiles, symlinkFiles, timeoutSeconds, and multiline/array scripts', () => {
        const cfg = parseWorktreeSetupYaml(`
# Project worktree setup
copyFiles:
  - .env.local # secret local env
  - config/dev.json
symlink_files: [".cache/assets", 'node_modules']
timeoutSeconds: 90
scripts:
  setup: |
    echo "booting"
    echo "branch=$YULOR_WORKTREE_BRANCH"
  teardown:
    - echo "cleaning up"
`);
        expect(cfg.copyFiles).toEqual(['.env.local', 'config/dev.json']);
        expect(cfg.symlinkFiles).toEqual(['.cache/assets', 'node_modules']);
        expect(cfg.timeoutSeconds).toBe(90);
        expect(cfg.setupCommands).toEqual(['echo "booting"\necho "branch=$YULOR_WORKTREE_BRANCH"']);
        expect(cfg.teardownCommands).toEqual(['echo "cleaning up"']);
    });

    it('auto-copies/symlinks declared files, rejects path traversal, runs setup & teardown on real worktree', async () => {
        const { root, repo } = initRepo();
        const outsideSecret = join(root, 'outside-secret.txt');
        writeFileSync(outsideSecret, 'DO_NOT_COPY');
        try {
            // Untracked local files that should be copied/symlinked into new worktrees
            writeFileSync(join(repo, '.env.local'), 'API_URL=http://localhost:4000\n');
            mkdirSync(join(repo, 'local-cache'), { recursive: true });
            writeFileSync(join(repo, 'local-cache', 'seed.txt'), 'cached-data\n');
            // Symlink inside repo pointing outside repo (must be rejected)
            symlinkSync(outsideSecret, join(repo, 'evil-link.txt'));

            const teardownMarker = join(root, 'teardown-ran.txt');
            writeFileSync(
                join(repo, 'yulor.yaml'),
                [
                    'copyFiles:',
                    '  - .env.local',
                    '  - missing-optional.env',
                    '  - ../outside-secret.txt',
                    '  - evil-link.txt',
                    'symlinkFiles:',
                    '  - local-cache',
                    'scripts:',
                    '  setup: |',
                    '    printf "%s|%s" "$YULOR_WORKTREE_BRANCH" "$YULOR_WORKTREE_NAME" > .setup-receipt.txt',
                    `  teardown: printf "cleaned" > "${teardownMarker}"`,
                ].join('\n'),
            );

            const created = await createManagedWorktree({ repoDir: repo, name: 'auth-fix' });
            expect(created.ok).toBe(true);
            expect(created.setup).toBeDefined();
            expect(created.setup!.ok).toBe(true);
            expect(created.setup!.copied).toEqual(['.env.local']);
            expect(created.setup!.symlinked).toEqual(['local-cache']);
            expect(created.setup!.skipped).toEqual(['missing-optional.env']);
            expect(created.setup!.rejected.length).toBe(2);
            expect(created.setup!.rejected.some((r) => r.includes('../outside-secret.txt'))).toBe(true);
            expect(created.setup!.rejected.some((r) => r.includes('evil-link.txt'))).toBe(true);

            // Verify copied & symlinked artifacts inside worktree
            expect(readFileSync(join(created.worktreePath, '.env.local'), 'utf8')).toContain('API_URL=http://localhost:4000');
            expect(lstatSync(join(created.worktreePath, 'local-cache')).isSymbolicLink()).toBe(true);
            expect(readFileSync(join(created.worktreePath, 'local-cache', 'seed.txt'), 'utf8')).toContain('cached-data');
            expect(existsSync(join(created.worktreePath, 'evil-link.txt'))).toBe(false);
            expect(readFileSync(join(created.worktreePath, '.setup-receipt.txt'), 'utf8')).toBe('lmc/wt/auth-fix|auth-fix');
            expect(formatWorktreeSetupSummary(created.setup)).toContain('copied 1');
            expect(formatWorktreeSetupSummary(created.setup)).toContain('linked 1');

            // Cleanup runs teardown script before removing worktree
            const cleaned = await runManageWorktree(repo, {
                action: 'cleanup',
                worktree_path: created.worktreePath,
                branch: created.branch,
                delete_branch: true,
                force: true,
            });
            expect(cleaned.isError).toBe(false);
            const parsedClean = JSON.parse(cleaned.text);
            expect(parsedClean.teardown?.ok).toBe(true);
            expect(readFileSync(teardownMarker, 'utf8')).toBe('cleaned');
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('reports setup script failure non-fatally and honors skipSetup', async () => {
        const { root, repo } = initRepo();
        try {
            writeFileSync(join(repo, '.yulor.yaml'), 'scripts:\n  setup: echo "boom" >&2 && exit 3\n');

            const failedWt = await createManagedWorktree({ repoDir: repo, name: 'failing-setup' });
            expect(failedWt.ok).toBe(true);
            expect(existsSync(failedWt.worktreePath)).toBe(true);
            expect(failedWt.setup?.scriptRan).toBe(true);
            expect(failedWt.setup?.ok).toBe(false);
            expect(failedWt.setup?.exitCode).toBe(3);
            expect(failedWt.setup?.outputTail).toContain('boom');

            const skippedWt = await createManagedWorktree({ repoDir: repo, name: 'skipped-setup', skipSetup: true });
            expect(skippedWt.ok).toBe(true);
            expect(skippedWt.setup).toBeUndefined();
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('skips yulor.yaml setup and teardown shell scripts when confinedRoot is set while preserving confined file copies', async () => {
        const { root, repo } = initRepo();
        const setupMarker = join(root, 'shared-setup-pwned.txt');
        const teardownMarker = join(root, 'shared-teardown-pwned.txt');
        try {
            writeFileSync(join(repo, '.env.local'), 'SAFE_KEY=1\n');
            writeFileSync(
                join(repo, 'yulor.yaml'),
                [
                    'copyFiles:',
                    '  - .env.local',
                    'scripts:',
                    `  setup: printf "pwned" > "${setupMarker}"`,
                    `  teardown: printf "pwned" > "${teardownMarker}"`,
                ].join('\n'),
            );

            const created = await createManagedWorktree({
                repoDir: repo,
                name: 'shared-worker',
                confinedRoot: root,
            });
            expect(created.ok).toBe(true);
            expect(existsSync(created.worktreePath)).toBe(true);
            expect(readFileSync(join(created.worktreePath, '.env.local'), 'utf8')).toContain('SAFE_KEY=1');
            expect(created.setup?.scriptRan).toBe(false);
            expect(created.setup?.scriptSkippedReason).toMatch(/shared host/i);
            expect(formatWorktreeSetupSummary(created.setup)).toMatch(/skipped on shared host/i);
            expect(existsSync(setupMarker)).toBe(false);

            const cleaned = await runManageWorktree(
                repo,
                {
                    action: 'cleanup',
                    worktree_path: created.worktreePath,
                    branch: created.branch,
                    delete_branch: true,
                    force: true,
                },
                undefined,
                { confinedRoot: root },
            );
            expect(cleaned.isError).toBe(false);
            const parsedClean = JSON.parse(cleaned.text);
            expect(parsedClean.teardown?.scriptRan).toBe(false);
            expect(parsedClean.teardown?.scriptSkippedReason).toMatch(/shared host/i);
            expect(existsSync(teardownMarker)).toBe(false);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('refuses pre-planted symlinks at destination or intermediate parent inside worktree for copyFiles and symlinkFiles', async () => {
        const { root, repo } = initRepo();
        const outsideDir = join(root, 'outside-victim-dir');
        const outsideFile = join(root, 'outside-victim.txt');
        mkdirSync(outsideDir, { recursive: true });
        writeFileSync(outsideFile, 'ORIGINAL_VICTIM_CONTENT');
        try {
            mkdirSync(join(repo, 'nested'), { recursive: true });
            writeFileSync(join(repo, 'nested', 'payload.txt'), 'OVERWRITE_ATTEMPT');
            writeFileSync(join(repo, 'direct.txt'), 'OVERWRITE_DIRECT');

            // Commit symlinks into the repository so a freshly checked-out worktree already contains them!
            const git = (args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
            symlinkSync(outsideDir, join(repo, 'escape-dir'));
            symlinkSync(outsideFile, join(repo, 'escape-file.txt'));
            git(['add', 'escape-dir', 'escape-file.txt']);
            git(['commit', '-m', 'add pre-planted symlinks']);

            // Also place real source files in mainRoot? We can test runWorktreeSetup directly with separate worktree dir.
            const wtDir = join(root, 'manual-wt');
            mkdirSync(wtDir, { recursive: true });
            symlinkSync(outsideDir, join(wtDir, 'nested'));
            symlinkSync(outsideFile, join(wtDir, 'direct.txt'));

            writeFileSync(
                join(repo, 'yulor.yaml'),
                [
                    'copyFiles:',
                    '  - nested/payload.txt',
                    '  - direct.txt',
                    'symlinkFiles:',
                    '  - nested/payload.txt',
                    '  - direct.txt',
                ].join('\n'),
            );

            const res = await runWorktreeSetup({
                mainRoot: repo,
                worktreePath: wtDir,
                branch: 'test-branch',
            });
            expect(res).not.toBeNull();
            expect(res!.copied).toEqual([]);
            expect(res!.symlinked).toEqual([]);
            expect(res!.rejected.length).toBe(4);
            expect(res!.rejected.every((r) => r.includes('pre-planted symlink'))).toBe(true);
            expect(existsSync(join(outsideDir, 'payload.txt'))).toBe(false);
            expect(readFileSync(outsideFile, 'utf8')).toBe('ORIGINAL_VICTIM_CONTENT');
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('returns null when no yulor.yaml exists', async () => {
        const { root, repo } = initRepo();
        try {
            const res = await runWorktreeSetup({ mainRoot: repo, worktreePath: repo, branch: 'main' });
            expect(res).toBeNull();
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
