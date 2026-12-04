import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    buildMigrationHandoffBriefing,
    normalizeGitRemote,
    resolveAdoptedWorkspace,
    sanitizeGitRemoteUrl,
} from './adoptWorkspace';

describe('adoptWorkspace', () => {
    it('sanitizes credentials from git URLs and normalizes ssh/https remotes to one key', () => {
        expect(sanitizeGitRemoteUrl('https://user:ghp_secret@github.com/example-org/sample-app.git'))
            .toBe('https://github.com/example-org/sample-app.git');
        expect(normalizeGitRemote('git@github.com:example-org/Sample-App.git')).toBe('github.com/example-org/sample-app');
        expect(normalizeGitRemote('https://github.com/example-org/sample-app')).toBe('github.com/example-org/sample-app');
        expect(normalizeGitRemote('ssh://git@github.com/example-org/sample-app.git')).toBe('github.com/example-org/sample-app');
    });

    it('matches exact path first, then git remote across target known sessions, then basename, then clean managed workspace', async () => {
        const root = mkdtempSync(join(os.tmpdir(), 'lmc-adopt-ws-'));
        try {
            const lmcHomeDir = join(root, 'lmc-home');
            const repoOnTarget = join(root, 'Work', 'Yulor-Win');
            const namedOnTarget = join(root, 'Projects', 'DesignNotes');
            mkdirSync(lmcHomeDir, { recursive: true });
            mkdirSync(repoOnTarget, { recursive: true });
            mkdirSync(namedOnTarget, { recursive: true });

            const fakeGit = async (cwd: string, args: string[]) => {
                if (args[0] === 'remote' && cwd === repoOnTarget) return 'https://github.com/example-org/sample-app.git';
                if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree' && cwd === repoOnTarget) return 'true';
                if (args[0] === 'status' && cwd === repoOnTarget) return '';
                if (args[0] === 'fetch' && cwd === repoOnTarget) return '';
                if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref' && cwd === repoOnTarget) return 'main';
                if (args[0] === 'rev-parse' && args[1] === '--short' && cwd === repoOnTarget) return 'abc1234';
                return null;
            };

            // 1. Exact path match
            const exact = await resolveAdoptedWorkspace({
                sessionId: 'sess-1',
                sourcePath: namedOnTarget,
                homeDir: root,
                lmcHomeDir,
                allowGitClone: false,
                gitRunner: fakeGit,
            });
            expect(exact.strategy).toBe('exact');
            expect(exact.path).toBe(namedOnTarget);

            // 2. Git remote match even when folder names differ across OSes
            const byRemote = await resolveAdoptedWorkspace({
                sessionId: 'sess-2',
                sourcePath: '/Volumes/NonExistent/SampleApp',
                sourceGitRemote: 'git@github.com:example-org/sample-app.git',
                knownSessionPaths: [repoOnTarget],
                homeDir: root,
                lmcHomeDir,
                allowGitClone: false,
                gitRunner: fakeGit,
            });
            expect(byRemote.strategy).toBe('git-remote');
            expect(byRemote.path).toBe(repoOnTarget);
            expect(byRemote.gitFetched).toBe(true);
            expect(byRemote.targetBranch).toBe('main');

            // 3. Basename match when not a git repo
            const byBase = await resolveAdoptedWorkspace({
                sessionId: 'sess-3',
                sourcePath: '/Volumes/NonExistent/DesignNotes',
                knownSessionPaths: [namedOnTarget],
                homeDir: root,
                lmcHomeDir,
                allowGitClone: false,
                gitRunner: fakeGit,
            });
            expect(byBase.strategy).toBe('basename');
            expect(byBase.path).toBe(namedOnTarget);

            // 4. Managed workspace fallback when nothing matches
            const fallback = await resolveAdoptedWorkspace({
                sessionId: 'sess-999999',
                sourcePath: '/Volumes/NonExistent/BrandNewFolder',
                knownSessionPaths: [],
                homeDir: root,
                lmcHomeDir,
                allowGitClone: false,
                gitRunner: fakeGit,
            });
            expect(fallback.strategy).toBe('managed-workspace');
            expect(existsSync(fallback.path)).toBe(true);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('appends structured machine migration details onto the handoff briefing', () => {
        const text = buildMigrationHandoffBriefing({
            baseBriefing: '[handoff from MacMini]\n\n## Goal\nShip migration',
            sourceHost: 'MacMini',
            sourcePath: '/Volumes/Work/App',
            targetHost: 'Workstation',
            resolved: { path: 'D:\\Work\\App', strategy: 'git-remote', note: 'matched', targetBranch: 'main', targetHeadSha: 'deadbee' },
            sourceGitBranch: 'main',
            sourceHeadSha: 'cafe001',
            sourceDirtyFiles: ['src/index.ts'],
        });
        expect(text).toContain('Migrated from: MacMini (/Volumes/Work/App)');
        expect(text).toContain('Now running on: Workstation (D:\\Work\\App)');
        expect(text).toContain('Uncommitted files on source machine (not auto-copied): src/index.ts');
    });
});
