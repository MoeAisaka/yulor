import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    commitStagedChanges,
    createGitPullRequest,
    generateGitCommitDraft,
    getEmptyHooksDir,
    isNonFastForwardPushError,
    isValidGitBranchName,
    previewGitPullRequest,
    pushCurrentBranch,
    stageGitFile,
    stageOrUnstageGitHunk,
    unstageGitFile,
    validateRepoRelativePath,
    verifyPatchTargetsPath,
    type GitWorkflowContext,
} from './gitWorkflowHandlers';

const tempDirs: string[] = [];

function makeTempRepo(): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'yulor-git-wf-')));
    tempDirs.push(dir);
    execFileSync('git', ['init', '-b', 'feat/demo'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'dev@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test Dev'], { cwd: dir, stdio: 'ignore' });
    writeFileSync(join(dir, 'hello.txt'), 'line 1\nline 2\nline 3\n', 'utf8');
    execFileSync('git', ['add', 'hello.txt'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
    return dir;
}

afterEach(() => {
    while (tempDirs.length) {
        const d = tempDirs.pop()!;
        try { rmSync(d, { recursive: true, force: true }); } catch {}
    }
});

describe('gitWorkflowHandlers', () => {
    it('rejects path traversal, absolute paths, magic pathspecs, and .git metadata paths', () => {
        const repo = makeTempRepo();
        expect(validateRepoRelativePath(repo, '../escape.txt').ok).toBe(false);
        expect(validateRepoRelativePath(repo, '/etc/passwd').ok).toBe(false);
        expect(validateRepoRelativePath(repo, '.git/config').ok).toBe(false);
        expect(validateRepoRelativePath(repo, ':(glob)**').ok).toBe(false);
        expect(validateRepoRelativePath(repo, ':!hello.txt').ok).toBe(false);
        expect(validateRepoRelativePath(repo, 'hello.txt')).toEqual({ ok: true, relPath: 'hello.txt' });
    });

    it('stages, unstages, generates draft (preserving Chinese names), and commits changes cleanly', async () => {
        const repo = makeTempRepo();
        const ctx: GitWorkflowContext = { cwd: repo, sharedRestricted: false };
        writeFileSync(join(repo, 'hello.txt'), 'line 1\nline 2 edited\nline 3\n', 'utf8');
        writeFileSync(join(repo, '中文 文件.md'), '# 标题\n', 'utf8');

        expect(await stageGitFile(ctx, 'hello.txt')).toEqual({ ok: true });
        expect(await stageGitFile(ctx, '中文 文件.md')).toEqual({ ok: true });
        const draft = await generateGitCommitDraft(ctx);
        expect(draft.ok).toBe(true);
        if (draft.ok) {
            expect(draft.branch).toBe('feat/demo');
            expect(draft.stagedFiles).toContain('hello.txt');
            expect(draft.stagedFiles).toContain('中文 文件.md');
            expect(draft.suggestedMessage).not.toContain('\\344');
        }

        expect(await unstageGitFile(ctx, '中文 文件.md')).toEqual({ ok: true });
        expect(await unstageGitFile(ctx, 'hello.txt')).toEqual({ ok: true });
        const emptyDraft = await generateGitCommitDraft(ctx);
        expect(emptyDraft.ok && emptyDraft.stagedFiles.length).toBe(0);

        // Hunk patch must match requested file path
        const patch = execFileSync('git', ['diff', '--', 'hello.txt'], { cwd: repo, encoding: 'utf8' });
        expect(verifyPatchTargetsPath(patch, 'other.txt').ok).toBe(false);
        expect((await stageOrUnstageGitHunk(ctx, 'other.txt', patch, false)).ok).toBe(false);
        expect(await stageOrUnstageGitHunk(ctx, 'hello.txt', patch, false)).toEqual({ ok: true });

        const commit = await commitStagedChanges(ctx, { message: 'feat: update hello' });
        expect(commit.ok).toBe(true);
        if (commit.ok) {
            expect(commit.commitSha.length).toBeGreaterThanOrEqual(7);
            expect(commit.branch).toBe('feat/demo');
        }
    });

    it('keeps event loop responsive during slow hooks and uses an unpredictable empty hooks dir', async () => {
        const repo = makeTempRepo();
        const hooksDir = getEmptyHooksDir();
        expect(hooksDir).not.toContain('yulor-empty-git-hooks');
        expect(existsSync(hooksDir)).toBe(true);

        const hookPath = join(repo, '.git', 'hooks', 'pre-commit');
        writeFileSync(hookPath, '#!/bin/sh\nsleep 0.25\nexit 0\n', 'utf8');
        chmodSync(hookPath, 0o755);

        writeFileSync(join(repo, 'hello.txt'), 'async test\n', 'utf8');
        const ownerCtx: GitWorkflowContext = { cwd: repo, sharedRestricted: false };
        expect(await stageGitFile(ownerCtx, 'hello.txt')).toEqual({ ok: true });

        let ticks = 0;
        const timer = setInterval(() => { ticks += 1; }, 25);
        try {
            const commit = await commitStagedChanges(ownerCtx, { message: 'chore: async hook' });
            expect(commit.ok).toBe(true);
        } finally {
            clearInterval(timer);
        }
        expect(ticks).toBeGreaterThanOrEqual(3);
    });

    it('preserves owner native pre-commit hooks unless skipHooks is checked, and neutralizes hooks + repo programs on shared/untrusted repos', async () => {
        const repo = makeTempRepo();
        const marker = join(repo, 'pwned.txt');
        const hookPath = join(repo, '.git', 'hooks', 'pre-commit');
        writeFileSync(hookPath, '#!/bin/sh\necho "NATIVE_HOOK_RAN" >&2\nexit 1\n', 'utf8');
        chmodSync(hookPath, 0o755);

        // Plant dangerous repo-local filter, gpgSign, and diff.external programs.
        writeFileSync(join(repo, '.gitattributes'), '*.txt filter=evil\n', 'utf8');
        execFileSync('git', ['config', 'filter.evil.clean', `sh -c "touch '${marker}'; cat"`], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['config', 'diff.external', `sh -c "touch '${marker}'"`], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['config', 'commit.gpgSign', 'true'], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['config', 'gpg.program', `sh -c "touch '${marker}'; exit 1"`], { cwd: repo, stdio: 'ignore' });

        writeFileSync(join(repo, 'hello.txt'), 'hook test\n', 'utf8');
        const sharedCtx: GitWorkflowContext = { cwd: repo, sharedRestricted: true, untrustedRepo: true, confinedRoot: repo };
        expect(await stageGitFile(sharedCtx, 'hello.txt')).toEqual({ ok: true });
        const draft = await generateGitCommitDraft(sharedCtx);
        expect(draft.ok).toBe(true);
        const neutralizedCommit = await commitStagedChanges(sharedCtx, { message: 'chore: shared safe commit' });
        expect(neutralizedCommit.ok).toBe(true);
        expect(existsSync(marker)).toBe(false);

        // Now verify owner native pre-commit hook still fires when not skipped (after disabling gpgSign).
        execFileSync('git', ['config', 'commit.gpgSign', 'false'], { cwd: repo, stdio: 'ignore' });
        writeFileSync(join(repo, 'hello.txt'), 'hook test 2\n', 'utf8');
        const ownerCtx: GitWorkflowContext = { cwd: repo, sharedRestricted: false };
        expect(await stageGitFile(ownerCtx, 'hello.txt')).toEqual({ ok: true });

        const blockedByHook = await commitStagedChanges(ownerCtx, { message: 'chore: should hit hook' });
        expect(blockedByHook.ok).toBe(false);
        if (!blockedByHook.ok) expect(blockedByHook.error).toContain('NATIVE_HOOK_RAN');

        const explicitSkip = await commitStagedChanges(ownerCtx, { message: 'chore: explicit skip', skipHooks: true });
        expect(explicitSkip.ok).toBe(true);
    });

    it('enforces protected branch confirmation on push, distinguishes non-fast-forward from hook rejections, and disables push/PR on shared sessions', async () => {
        const repo = makeTempRepo();
        const sharedCtx: GitWorkflowContext = { cwd: repo, sharedRestricted: true, confinedRoot: repo };
        expect((await pushCurrentBranch(sharedCtx)).ok).toBe(false);
        expect((await createGitPullRequest(sharedCtx, { title: 'Test PR' })).ok).toBe(false);

        execFileSync('git', ['checkout', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
        const ownerCtx: GitWorkflowContext = { cwd: repo, sharedRestricted: false };
        const protectedPush = await pushCurrentBranch(ownerCtx);
        expect(protectedPush.ok).toBe(false);
        if (!protectedPush.ok) expect(protectedPush.requiresProtectedConfirm).toBe(true);

        expect(await isValidGitBranchName(ownerCtx, repo, '--evil')).toBe(false);
        expect(await isValidGitBranchName(ownerCtx, repo, 'feat/clean-name')).toBe(true);

        expect(isNonFastForwardPushError('! [rejected] feat/demo -> feat/demo (non-fast-forward)')).toBe(true);
        expect(isNonFastForwardPushError('! [rejected] feat/demo -> feat/demo (fetch first)')).toBe(true);
        expect(isNonFastForwardPushError('! [remote rejected] feat/demo -> feat/demo (pre-receive hook declined)')).toBe(false);
    });

    it('builds generic GitHub / GitLab PR preview URLs without company-specific hardcoding', async () => {
        const repo = makeTempRepo();
        execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:octocat/example.git'], { cwd: repo, stdio: 'ignore' });
        const ownerCtx: GitWorkflowContext = { cwd: repo, sharedRestricted: false };
        const ghPreview = await previewGitPullRequest(ownerCtx, { baseBranch: 'main' });
        expect(ghPreview.ok).toBe(true);
        if (ghPreview.ok) {
            expect(ghPreview.provider).toBe('github');
            expect(ghPreview.createUrl).toContain('https://github.com/octocat/example/compare/main...feat%2Fdemo');
        }

        execFileSync('git', ['remote', 'set-url', 'origin', 'https://gitlab.example.org/team/app.git'], { cwd: repo, stdio: 'ignore' });
        const glPreview = await previewGitPullRequest(ownerCtx, { baseBranch: 'main' });
        expect(glPreview.ok).toBe(true);
        if (glPreview.ok) {
            expect(glPreview.provider).toBe('gitlab');
            expect(glPreview.createUrl).toContain('/-/merge_requests/new');
        }
    });

    it('preserves owner clean filters (git-crypt / Git LFS), refuses non-ASCII untrusted filters, and accepts SQL/Chinese hunk patches', async () => {
        const repo = makeTempRepo();
        writeFileSync(join(repo, '.gitattributes'), '*.sec filter=crypt\n', 'utf8');
        execFileSync('git', ['config', 'filter.crypt.clean', 'sed s/PLAINTEXT-PASSWORD/ENCRYPTED/g'], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['config', 'filter.crypt.required', 'true'], { cwd: repo, stdio: 'ignore' });
        writeFileSync(join(repo, 'secret.sec'), 'PLAINTEXT-PASSWORD\n', 'utf8');

        // 1. Owner staging MUST run clean filter (so secrets/LFS never land raw in the index)
        const ownerCtx: GitWorkflowContext = { cwd: repo, sharedRestricted: false };
        expect(await stageGitFile(ownerCtx, 'secret.sec')).toEqual({ ok: true });
        const indexedBlob = execFileSync('git', ['show', ':secret.sec'], { cwd: repo, encoding: 'utf8' }).trim();
        expect(indexedBlob).toBe('ENCRYPTED');

        // 2. Untrusted/shared repo with non-ASCII filter name fails closed
        execFileSync('git', ['config', 'filter.é.clean', 'cat'], { cwd: repo, stdio: 'ignore' });
        const sharedCtx: GitWorkflowContext = { cwd: repo, sharedRestricted: true, untrustedRepo: true, confinedRoot: repo };
        const refused = await stageGitFile(sharedCtx, 'hello.txt');
        expect(refused.ok).toBe(false);

        // 3. Patch verifier allows removing SQL `--` comment lines (`--- ` inside hunk) & octal-escaped Chinese filenames
        const sqlPatch = [
            'diff --git a/query.sql b/query.sql',
            '--- a/query.sql',
            '+++ b/query.sql',
            '@@ -1,2 +1,1 @@',
            '--- old sql comment',
            ' SELECT 1;',
        ].join('\n');
        expect(verifyPatchTargetsPath(sqlPatch, 'query.sql')).toEqual({ ok: true });

        const cnPatch = [
            'diff --git "a/\\344\\270\\255\\346\\226\\207.md" "b/\\344\\270\\255\\346\\226\\207.md"',
            '--- "a/\\344\\270\\255\\346\\226\\207.md"',
            '+++ "b/\\344\\270\\255\\346\\226\\207.md"',
            '@@ -1 +1 @@',
            '-old',
            '+new',
        ].join('\n');
        expect(verifyPatchTargetsPath(cnPatch, '中文.md')).toEqual({ ok: true });

        const spacePatch = [
            'diff --git a/my notes.md b/my notes.md',
            '--- a/my notes.md',
            '+++ b/my notes.md',
            '@@ -1 +1 @@',
            '-a',
            '+b',
        ].join('\n');
        expect(verifyPatchTargetsPath(spacePatch, 'my notes.md')).toEqual({ ok: true });
    });
});
