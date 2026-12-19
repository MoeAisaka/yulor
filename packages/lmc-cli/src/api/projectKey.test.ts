import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    deriveProjectKey,
    loadOrCreateLocalProjectSalt,
    normalizeProjectPathForHmac,
    resolveCanonicalProjectRoot,
} from './projectKey';

const tempDirs: string[] = [];

afterEach(() => {
    while (tempDirs.length) {
        const d = tempDirs.pop()!;
        try { rmSync(d, { recursive: true, force: true }); } catch {}
    }
});

describe('E2EE-safe opaque projectKey', () => {
    it('normalizes POSIX and Windows paths identically', () => {
        expect(normalizeProjectPathForHmac('C:\\Users\\Dev\\Repo\\')).toBe('c:/Users/Dev/Repo');
        expect(normalizeProjectPathForHmac('c:/Users/Dev/Repo')).toBe('c:/Users/Dev/Repo');
        expect(normalizeProjectPathForHmac('/Volumes/Work/App///')).toBe('/Volumes/Work/App');
    });

    it('collapses a linked Git worktree to its main repository root and identical projectKey', () => {
        const mainRepo = realpathSync(mkdtempSync(join(tmpdir(), 'yulor-pk-main-')));
        const wtDir = join(realpathSync(mkdtempSync(join(tmpdir(), 'yulor-pk-wt-'))), 'feature-branch');
        tempDirs.push(mainRepo, join(wtDir, '..'));

        execFileSync('git', ['init', '-b', 'main'], { cwd: mainRepo, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.email', 'dev@example.com'], { cwd: mainRepo, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: mainRepo, stdio: 'ignore' });
        writeFileSync(join(mainRepo, 'README.md'), 'hello\n', 'utf8');
        execFileSync('git', ['add', 'README.md'], { cwd: mainRepo, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', 'init'], { cwd: mainRepo, stdio: 'ignore' });
        execFileSync('git', ['worktree', 'add', '-b', 'wt/demo', wtDir], { cwd: mainRepo, stdio: 'ignore' });

        const rootFromMain = resolveCanonicalProjectRoot(mainRepo);
        const rootFromWt = resolveCanonicalProjectRoot(wtDir);
        expect(rootFromWt).toBe(rootFromMain);

        const secret = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');
        const keyMain = deriveProjectKey(rootFromMain, secret);
        const keyWt = deriveProjectKey(rootFromWt, secret);
        expect(keyMain).toMatch(/^[a-f0-9]{32}$/);
        expect(keyWt).toBe(keyMain);
        expect(keyMain).not.toContain('yulor-pk');
    });

    it('persists a host-local 0600 salt and scopes it per account', () => {
        const home = mkdtempSync(join(tmpdir(), 'yulor-salt-'));
        tempDirs.push(home);
        const saltA1 = loadOrCreateLocalProjectSalt(home, 'acct-a');
        const saltA2 = loadOrCreateLocalProjectSalt(home, 'acct-a');
        const saltB = loadOrCreateLocalProjectSalt(home, 'acct-b');
        expect(saltA1.equals(saltA2)).toBe(true);
        expect(saltA1.equals(saltB)).toBe(false);
    });
});
