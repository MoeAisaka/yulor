import { chmodSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureClaudeOwnerWorkspaceTrusted, normalizeClaudeTrustPath, resolveClaudeTrustPaths } from './claudeTrust';

const tempDirs: string[] = [];

function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'lmc-claude-trust-'));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    while (tempDirs.length > 0) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
});

describe('resolveClaudeTrustPaths', () => {
    it('returns only resolved cwd outside git repositories', () => {
        const cwd = '/tmp/non-git-workspace';
        expect(resolveClaudeTrustPaths(cwd, () => null)).toEqual([resolve(cwd)]);
    });

    it('returns a single entry when cwd is already the repository root', () => {
        const repoRoot = '/tmp/my-repo';
        expect(resolveClaudeTrustPaths(repoRoot, () => join(repoRoot, '.git'))).toEqual([resolve(repoRoot)]);
    });

    it('returns both main repository root and cwd for git worktrees and subdirectories', () => {
        const repoRoot = '/tmp/main-repo';
        const worktree = '/tmp/.lmc-worktrees/main-repo/feat-a';
        expect(resolveClaudeTrustPaths(worktree, () => join(repoRoot, '.git'))).toEqual([
            resolve(repoRoot),
            resolve(worktree),
        ]);
    });

    it('ignores bare or non-.git common directories', () => {
        const cwd = '/tmp/bare-worktree';
        expect(resolveClaudeTrustPaths(cwd, () => '/tmp/repo.git')).toEqual([resolve(cwd)]);
    });
});

describe('ensureClaudeOwnerWorkspaceTrusted', () => {
    it('does nothing and never creates a missing ~/.claude.json', () => {
        const dir = makeTempDir();
        const configPath = join(dir, '.claude.json');
        const result = ensureClaudeOwnerWorkspaceTrusted(join(dir, 'workspace'), {
            claudeConfigPath: configPath,
            resolveGitCommonDir: () => null,
        });
        expect(result).toEqual({ updated: false, trustedPaths: [] });
        expect(existsSync(configPath)).toBe(false);
    });

    it('fails safely without overwriting invalid or non-object JSON', () => {
        const dir = makeTempDir();
        const corruptPath = join(dir, 'corrupt.json');
        writeFileSync(corruptPath, '{not-json', 'utf8');
        expect(
            ensureClaudeOwnerWorkspaceTrusted(join(dir, 'ws'), {
                claudeConfigPath: corruptPath,
                resolveGitCommonDir: () => null,
            }),
        ).toEqual({ updated: false, trustedPaths: [] });
        expect(readFileSync(corruptPath, 'utf8')).toBe('{not-json');

        const arrayPath = join(dir, 'array.json');
        writeFileSync(arrayPath, '[]', 'utf8');
        expect(
            ensureClaudeOwnerWorkspaceTrusted(join(dir, 'ws'), {
                claudeConfigPath: arrayPath,
                resolveGitCommonDir: () => null,
            }),
        ).toEqual({ updated: false, trustedPaths: [] });
        expect(readFileSync(arrayPath, 'utf8')).toBe('[]');
    });

    it('pre-trusts both main repo root and worktree cwd, preserves unrelated fields, and leaves no temp files', () => {
        const dir = makeTempDir();
        const configPath = join(dir, '.claude.json');
        const repoRoot = resolve(dir, 'main-repo');
        const worktree = resolve(dir, 'worktrees', 'task-1');

        writeFileSync(
            configPath,
            JSON.stringify(
                {
                    numStartups: 42,
                    oauthAccount: { accountUuid: 'acct-1' },
                    projects: {
                        '/existing/other': { hasTrustDialogAccepted: true, allowedTools: ['Read'] },
                        [repoRoot]: { hasTrustDialogAccepted: false, mcpServers: { demo: { command: 'node' } } },
                    },
                },
                null,
                2,
            ),
            'utf8',
        );
        if (process.platform !== 'win32') {
            chmodSync(configPath, 0o600);
        }

        const result = ensureClaudeOwnerWorkspaceTrusted(worktree, {
            claudeConfigPath: configPath,
            resolveGitCommonDir: () => join(repoRoot, '.git'),
        });

        expect(result).toEqual({ updated: true, trustedPaths: [repoRoot, worktree] });
        const saved = JSON.parse(readFileSync(configPath, 'utf8'));
        expect(saved.numStartups).toBe(42);
        expect(saved.oauthAccount).toEqual({ accountUuid: 'acct-1' });
        expect(saved.projects['/existing/other']).toEqual({ hasTrustDialogAccepted: true, allowedTools: ['Read'] });
        expect(saved.projects[repoRoot]).toEqual({
            hasTrustDialogAccepted: true,
            mcpServers: { demo: { command: 'node' } },
        });
        expect(saved.projects[worktree]).toEqual({ hasTrustDialogAccepted: true });
        expect(readdirSync(dir)).toEqual(['.claude.json']);
        if (process.platform !== 'win32') {
            expect(statSync(configPath).mode & 0o777).toBe(0o600);
        }

        // Running again is a pure no-op.
        const second = ensureClaudeOwnerWorkspaceTrusted(worktree, {
            claudeConfigPath: configPath,
            resolveGitCommonDir: () => join(repoRoot, '.git'),
        });
        expect(second).toEqual({ updated: false, trustedPaths: [] });
    });

    it('preserves a symlinked ~/.claude.json by updating its target in place', () => {
        const dir = makeTempDir();
        const targetPath = join(dir, 'real-claude.json');
        const linkPath = join(dir, '.claude.json');
        const ws = resolve(dir, 'ws');
        writeFileSync(targetPath, JSON.stringify({ projects: {} }), 'utf8');
        symlinkSync(targetPath, linkPath);

        const result = ensureClaudeOwnerWorkspaceTrusted(ws, {
            claudeConfigPath: linkPath,
            resolveGitCommonDir: () => null,
        });
        expect(result).toEqual({ updated: true, trustedPaths: [ws] });
        expect(lstatSync(linkPath).isSymbolicLink()).toBe(true);
        const saved = JSON.parse(readFileSync(targetPath, 'utf8'));
        expect(saved.projects[ws]).toEqual({ hasTrustDialogAccepted: true });
    });

    it('normalizes Windows backslash trust keys to forward slashes on win32', () => {
        expect(normalizeClaudeTrustPath('C:\\Users\\dev\\repo', 'win32')).toBe('C:/Users/dev/repo');
        expect(normalizeClaudeTrustPath('/home/dev/a\\b', 'linux')).toBe('/home/dev/a\\b');
        const paths = resolveClaudeTrustPaths(
            'C:\\Users\\dev\\repo\\wt',
            () => 'C:\\Users\\dev\\repo\\.git',
            'win32',
        );
        expect(paths).toEqual(['C:/Users/dev/repo', 'C:/Users/dev/repo/wt']);
    });

    it('writes forward-slash project keys into ~/.claude.json on win32', () => {
        const dir = makeTempDir();
        const configPath = join(dir, '.claude.json');
        writeFileSync(configPath, JSON.stringify({ projects: {} }), 'utf8');
        const result = ensureClaudeOwnerWorkspaceTrusted('D:\\work\\proj', {
            claudeConfigPath: configPath,
            resolveGitCommonDir: () => null,
            platform: 'win32',
        });
        expect(result).toEqual({ updated: true, trustedPaths: ['D:/work/proj'] });
        const saved = JSON.parse(readFileSync(configPath, 'utf8'));
        expect(Object.keys(saved.projects)).toEqual(['D:/work/proj']);
    });
});
