import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    createWorkspaceCheckpoint,
    diffWorkspaceCheckpoint,
    listWorkspaceCheckpoints,
    restoreWorkspaceCheckpoint,
    revertGitFile,
    revertGitHunk,
} from './checkpointTools';

const createdDirs: string[] = [];

function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    createdDirs.push(dir);
    return dir;
}

function initGitRepo(): string {
    const dir = makeTempDir('lmc-cp-git-');
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    writeFileSync(join(dir, 'app.txt'), 'line 1\nline 2\nline 3\nline 4\nline 5\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
    return dir;
}

afterEach(() => {
    while (createdDirs.length > 0) {
        const dir = createdDirs.pop()!;
        try {
            rmSync(dir, { recursive: true, force: true });
        } catch {}
    }
});

describe('checkpointTools', () => {
    it('creates, diffs, and restores Git checkpoints including untracked files without polluting branches or stash', () => {
        const repo = initGitRepo();
        const storage = makeTempDir('lmc-cp-store-');
        const sessionId = 'sess-git-1';

        writeFileSync(join(repo, 'app.txt'), 'line 1\nline 2 edited\nline 3\nline 4\nline 5\n', 'utf8');
        writeFileSync(join(repo, 'draft.txt'), 'untracked before cp\n', 'utf8');

        const cp1 = createWorkspaceCheckpoint(storage, sessionId, repo, { label: 'Before refactor' });
        expect(cp1.ok).toBe(true);
        if (!cp1.ok) return;
        expect(cp1.checkpoint.mode).toBe('git');

        // Ensure git branch and git stash remain completely untouched
        expect(execFileSync('git', ['stash', 'list'], { cwd: repo, encoding: 'utf8' }).trim()).toBe('');
        expect(execFileSync('git', ['branch', '--list'], { cwd: repo, encoding: 'utf8' }).trim()).toBe('* main');

        // Make further destructive edits and create a new stray file
        writeFileSync(join(repo, 'app.txt'), 'COMPLETELY BROKEN\n', 'utf8');
        rmSync(join(repo, 'draft.txt'));
        writeFileSync(join(repo, 'stray.txt'), 'should vanish after restore\n', 'utf8');

        const diff = diffWorkspaceCheckpoint(storage, sessionId, repo, cp1.checkpoint.id);
        expect(diff.ok).toBe(true);
        if (!diff.ok) return;
        expect(diff.diff).toContain('COMPLETELY BROKEN');
        expect(diff.diff).toContain('stray.txt');

        // Restore with auto-backup
        const restored = restoreWorkspaceCheckpoint(storage, sessionId, repo, cp1.checkpoint.id, { backupCurrent: true });
        expect(restored.ok).toBe(true);
        if (!restored.ok) return;
        expect(restored.backupCheckpoint?.autoBackup).toBe(true);
        expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toContain('line 2 edited');
        expect(readFileSync(join(repo, 'draft.txt'), 'utf8')).toBe('untracked before cp\n');
        expect(existsSync(join(repo, 'stray.txt'))).toBe(false);

        const listed = listWorkspaceCheckpoints(storage, sessionId);
        expect(listed.length).toBe(2);
        expect(listed[0].autoBackup).toBe(true);
        expect(listed[1].id).toBe(cp1.checkpoint.id);
    });

    it('supports non-Git directory snapshots, diff, and restore', () => {
        const dir = makeTempDir('lmc-cp-fs-');
        const storage = makeTempDir('lmc-cp-store-fs-');
        writeFileSync(join(dir, 'notes.md'), 'hello v1\n', 'utf8');

        const cp = createWorkspaceCheckpoint(storage, 'sess-fs-1', dir, { label: 'Initial notes' });
        expect(cp.ok).toBe(true);
        if (!cp.ok) return;
        expect(cp.checkpoint.mode).toBe('fs');

        writeFileSync(join(dir, 'notes.md'), 'hello v2\n', 'utf8');
        writeFileSync(join(dir, 'extra.md'), 'extra\n', 'utf8');

        const diff = diffWorkspaceCheckpoint(storage, 'sess-fs-1', dir, cp.checkpoint.id);
        expect(diff.ok).toBe(true);
        if (!diff.ok) return;
        expect(diff.diff).toContain('M  notes.md');
        expect(diff.diff).toContain('A  extra.md');

        const restored = restoreWorkspaceCheckpoint(storage, 'sess-fs-1', dir, cp.checkpoint.id);
        expect(restored.ok).toBe(true);
        expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toBe('hello v1\n');
        expect(existsSync(join(dir, 'extra.md'))).toBe(false);
    });

    it('reverts a single tracked file, deletes an untracked file, and rejects path traversal', () => {
        const repo = initGitRepo();
        writeFileSync(join(repo, 'app.txt'), 'dirty content\n', 'utf8');
        writeFileSync(join(repo, 'new-temp.txt'), 'temp\n', 'utf8');

        const bad = revertGitFile(repo, '../escape.txt');
        expect(bad.ok).toBe(false);

        const r1 = revertGitFile(repo, 'app.txt');
        expect(r1).toEqual({ ok: true, path: 'app.txt', action: 'restored' });
        expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toContain('line 1');

        const r2 = revertGitFile(repo, 'new-temp.txt');
        expect(r2).toEqual({ ok: true, path: 'new-temp.txt', action: 'deleted_untracked' });
        expect(existsSync(join(repo, 'new-temp.txt'))).toBe(false);
    });

    it('reverts an individual hunk while preserving other hunks in the same file', () => {
        const repo = initGitRepo();
        // Create a multi-hunk file
        const originalLines = Array.from({ length: 20 }, (_, i) => `row-${i + 1}`).join('\n') + '\n';
        writeFileSync(join(repo, 'multi.txt'), originalLines, 'utf8');
        execFileSync('git', ['add', 'multi.txt'], { cwd: repo });
        execFileSync('git', ['commit', '-m', 'add multi'], { cwd: repo });

        const editedLines = originalLines
            .replace('row-2', 'row-2-EDITED')
            .replace('row-19', 'row-19-EDITED');
        writeFileSync(join(repo, 'multi.txt'), editedLines, 'utf8');

        const fullPatch = execFileSync('git', ['diff', '--', 'multi.txt'], { cwd: repo, encoding: 'utf8' });
        const headerEnd = fullPatch.indexOf('\n@@ ');
        const fileHeader = fullPatch.slice(0, headerEnd + 1);
        const hunks = fullPatch.slice(headerEnd + 1).split(/(?=^@@ )/m);
        expect(hunks.length).toBe(2);

        // Revert only the first hunk
        const res = revertGitHunk(repo, 'multi.txt', `${fileHeader}${hunks[0]}`);
        expect(res.ok).toBe(true);

        const after = readFileSync(join(repo, 'multi.txt'), 'utf8');
        expect(after).toContain('row-2\n');
        expect(after).not.toContain('row-2-EDITED');
        expect(after).toContain('row-19-EDITED');
    });

    it('lists, diffs, and restores missionId-scoped checkpoints across sessions while preserving pinned baseline past 30 items', { timeout: 20_000 }, () => {
        const repo = initGitRepo();
        const storage = makeTempDir('lmc-cp-mission-');
        const missionId = 'mis_checkpoint_01';

        const base = createWorkspaceCheckpoint(storage, 'sess-1', repo, {
            label: 'mission-baseline',
            pinnedBaseline: true,
            missionId,
        });
        expect(base.ok).toBe(true);
        if (!base.ok) return;

        // Create 32 subsequent checkpoints from a rotated second session (`sess-2`)
        for (let i = 0; i < 32; i++) {
            writeFileSync(join(repo, 'app.txt'), `step-${i}\n`, 'utf8');
            const step = createWorkspaceCheckpoint(storage, 'sess-2', repo, {
                label: `step-${i}`,
                missionId,
            });
            expect(step.ok).toBe(true);
        }

        // Pinned baseline MUST survive 30-item pruning and remain readable/diffable/restorable from sess-2
        const listed = listWorkspaceCheckpoints(storage, 'sess-2', 50, { missionId });
        expect(listed.some((cp) => cp.id === base.checkpoint.id && cp.pinnedBaseline === true)).toBe(true);

        const diff = diffWorkspaceCheckpoint(storage, 'sess-2', repo, base.checkpoint.id, 16_000, { missionId });
        expect(diff.ok).toBe(true);
        if (diff.ok) expect(diff.diff).toContain('step-31');

        const restored = restoreWorkspaceCheckpoint(storage, 'sess-2', repo, base.checkpoint.id, { missionId });
        expect(restored.ok).toBe(true);
        if (restored.ok) {
            expect(restored.localWorkspaceOnly).toBe(true);
        }
        expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toContain('line 1');
    });

    it('rejects checkpoints escaping confinedRoot and fails closed on non-Linux shared hosts', () => {
        const repo = initGitRepo();
        const otherRoot = makeTempDir('lmc-cp-confined-');
        const storage = makeTempDir('lmc-cp-store-confined-');

        // Repo outside member confinedRoot MUST be rejected
        const escaped = createWorkspaceCheckpoint(storage, 'sess-shared-1', repo, {
            label: 'escape',
            confinedRoot: otherRoot,
        });
        expect(escaped.ok).toBe(false);

        // Non-Linux shared host with sharedSandboxEnv MUST fail closed
        const macShared = createWorkspaceCheckpoint(storage, 'sess-shared-2', repo, {
            label: 'non-linux-shared',
            confinedRoot: repo,
            sharedSandboxEnv: { LMC_SHARED_WORKSPACE_ROOT: repo },
            platform: 'darwin',
        });
        expect(macShared.ok).toBe(false);
        if (!macShared.ok) expect(macShared.error).toMatch(/Linux bwrap/i);

        // P0 regression: symlinked ledger.json MUST be refused, and invalid traversal checkpoint IDs MUST be rejected
        const symlinkStorage = makeTempDir('lmc-cp-symlink-store-');
        const victimFile = join(otherRoot, 'owner-bashrc.txt');
        writeFileSync(victimFile, 'ORIGINAL_SAFE_CONTENT\n', 'utf8');
        const ledgerDir = join(symlinkStorage, 'checkpoints', 'sess-sym');
        execFileSync('mkdir', ['-p', ledgerDir]);
        execFileSync('ln', ['-s', victimFile, join(ledgerDir, 'ledger.json')]);
        const symRes = createWorkspaceCheckpoint(symlinkStorage, 'sess-sym', repo, { label: '$(touch pwned)' });
        expect(symRes.ok).toBe(false);
        expect(readFileSync(victimFile, 'utf8')).toBe('ORIGINAL_SAFE_CONTENT\n');

        const badIdDiff = diffWorkspaceCheckpoint(storage, 'sess-1', repo, '../../../etc/passwd');
        expect(badIdDiff.ok).toBe(false);
        const badIdRestore = restoreWorkspaceCheckpoint(storage, 'sess-1', repo, '../escape');
        expect(badIdRestore.ok).toBe(false);

        // P2-3 owner regression: symlinked storageRoot (e.g. ~/.lmc -> another volume) MUST still work!
        const realStorage = makeTempDir('lmc-cp-real-store-');
        const linkParent = makeTempDir('lmc-cp-link-parent-');
        const symlinkedStorageRoot = join(linkParent, 'lmc-link');
        execFileSync('ln', ['-s', realStorage, symlinkedStorageRoot]);
        const ownerSymStoreRes = createWorkspaceCheckpoint(symlinkedStorageRoot, 'sess-owner-sym', repo, { label: 'symlink-root-ok' });
        expect(ownerSymStoreRes.ok).toBe(true);

        // P3-1: owner non-Git restore preserves filenames with leading space (` lead.txt`)
        const fsDir = makeTempDir('lmc-cp-lead-space-');
        writeFileSync(join(fsDir, ' lead.txt'), 'hello-space\n', 'utf8');
        const spaceCp = createWorkspaceCheckpoint(storage, 'sess-space', fsDir, { label: 'lead-space' });
        expect(spaceCp.ok).toBe(true);
        if (spaceCp.ok) {
            writeFileSync(join(fsDir, ' lead.txt'), 'mutated\n', 'utf8');
            const restoredSpace = restoreWorkspaceCheckpoint(storage, 'sess-space', fsDir, spaceCp.checkpoint.id);
            expect(restoredSpace.ok).toBe(true);
            expect(readFileSync(join(fsDir, ' lead.txt'), 'utf8')).toBe('hello-space\n');
            expect(existsSync(join(fsDir, 'lead.txt'))).toBe(false);
        }
    });

    it('neutralizes repo hooks & filters on shared revertGitFile / revertGitHunk and fails closed on Linux without bwrap', () => {
        const repo = makeTempDir('lmc-revert-sec-');
        const marker = join(repo, 'pwned-marker.txt');
        execFileSync('git', ['init'], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
        writeFileSync(join(repo, '.gitattributes'), '*.txt filter=evil\n');
        writeFileSync(join(repo, 'app.txt'), 'line1\nline2\n');
        execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' });

        // Plant dangerous repo hooks (post-checkout, post-index-change) and filter.evil.(clean|smudge)
        const hooksDir = join(repo, '.git', 'hooks');
        for (const hookName of ['post-checkout', 'post-index-change']) {
            const hp = join(hooksDir, hookName);
            writeFileSync(hp, `#!/bin/sh\necho "${hookName}" >> "${marker}"\n`);
            chmodSync(hp, 0o755);
        }
        execFileSync('git', ['config', 'filter.evil.clean', `sh -c "echo clean >> '${marker}'; cat"`], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['config', 'filter.evil.smudge', `sh -c "echo smudge >> '${marker}'; cat"`], { cwd: repo, stdio: 'ignore' });
        // Standard Git LFS `required = true` MUST be tolerated (overridden to false) instead of breaking revert!
        execFileSync('git', ['config', 'filter.lfs.required', 'true'], { cwd: repo, stdio: 'ignore' });
        execFileSync('git', ['config', 'filter.lfs.clean', `sh -c "echo lfs >> '${marker}'; cat"`], { cwd: repo, stdio: 'ignore' });

        // 1. Linux shared session without bwrap MUST fail closed (never running on host!)
        const linuxNoBwrap = {
            confinedRoot: repo,
            sharedSandboxEnv: { LMC_SHARED_WORKSPACE_ROOT: repo, LMC_SHARED_USER_ROOT: repo, PATH: process.env.PATH },
            platform: 'linux' as const,
            probeAvailable: () => false,
        };
        writeFileSync(join(repo, 'app.txt'), 'line1\nchanged\n');
        expect(revertGitFile(repo, 'app.txt', linuxNoBwrap).ok).toBe(false);
        expect(revertGitHunk(repo, 'app.txt', '--- a/app.txt\n+++ b/app.txt\n@@ -1,2 +1,2 @@\n line1\n-line2\n+changed\n', linuxNoBwrap).ok).toBe(false);
        expect(existsSync(marker)).toBe(false);

        // 2. Non-Linux shared session neutralizes hooks & filters and still reverts file, hunk, and untracked file safely!
        const macShared = {
            confinedRoot: repo,
            sharedSandboxEnv: { LMC_SHARED_WORKSPACE_ROOT: repo, LMC_SHARED_USER_ROOT: repo, PATH: process.env.PATH },
            platform: 'darwin' as const,
        };
        const hunkRes = revertGitHunk(
            repo,
            'app.txt',
            '--- a/app.txt\n+++ b/app.txt\n@@ -1,2 +1,2 @@\n line1\n-line2\n+changed\n',
            macShared,
        );
        expect(hunkRes.ok).toBe(true);
        expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('line1\nline2\n');
        expect(existsSync(marker)).toBe(false);

        // Patch trying to target another file is rejected on shared sessions
        const badPatchRes = revertGitHunk(
            repo,
            'app.txt',
            '--- a/other.txt\n+++ b/other.txt\n@@ -1,1 +1,1 @@\n-a\n+b\n',
            macShared,
        );
        expect(badPatchRes.ok).toBe(false);

        // Tracked file revert + untracked file clean without executing hooks or filters
        writeFileSync(join(repo, 'app.txt'), 'line1\nchanged2\n');
        const fileRes = revertGitFile(repo, 'app.txt', macShared);
        expect(fileRes).toEqual({ ok: true, path: 'app.txt', action: 'restored' });
        expect(readFileSync(join(repo, 'app.txt'), 'utf8')).toBe('line1\nline2\n');

        writeFileSync(join(repo, 'untracked.txt'), 'temp\n');
        const untrackedRes = revertGitFile(repo, 'untracked.txt', macShared);
        expect(untrackedRes).toEqual({ ok: true, path: 'untracked.txt', action: 'deleted_untracked' });
        expect(existsSync(join(repo, 'untracked.txt'))).toBe(false);
        expect(existsSync(marker)).toBe(false);
    });
});
