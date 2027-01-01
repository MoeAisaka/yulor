import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { sessionBashMock, applyGitStatusMock, mockSessions } = vi.hoisted(() => ({
    sessionBashMock: vi.fn(),
    applyGitStatusMock: vi.fn(),
    mockSessions: {} as Record<string, { metadata?: { machineId?: string; path?: string } }>,
}));

vi.mock('./ops', () => ({
    sessionBash: sessionBashMock,
}));

vi.mock('./storage', () => ({
    storage: {
        getState: () => ({
            sessions: mockSessions,
            applyGitStatus: applyGitStatusMock,
        }),
    },
}));

import { GitStatusSync } from './gitStatusSync';

describe('GitStatusSync runtime efficiency', () => {
    let syncer: GitStatusSync;

    beforeEach(() => {
        vi.useFakeTimers();
        sessionBashMock.mockReset();
        applyGitStatusMock.mockReset();
        for (const k of Object.keys(mockSessions)) delete mockSessions[k];
        syncer = new GitStatusSync();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('does not publish incomplete porcelain records or request stats on truncation', async () => {
        mockSessions.s1 = { metadata: { machineId: 'm1', path: '/workspace/repo' } };
        sessionBashMock.mockResolvedValueOnce({ success: true, exitCode: 0, stdout: 'true\n' })
            .mockResolvedValueOnce({ success: true, exitCode: 0, stdout: '? broken', truncated: true });
        await syncer.getSync('s1').invalidateAndAwait();
        expect(sessionBashMock).toHaveBeenCalledTimes(2);
        expect(applyGitStatusMock).not.toHaveBeenCalled();
        expect(syncer.isNonGitCached('s1')).toBe(false);
        syncer.stop('s1');
    });

    it('negative-caches non-git workspaces for 60s so message bursts do not storm remote shell/bwrap', async () => {
        mockSessions.s1 = { metadata: { machineId: 'm1', path: '/workspace/plain-dir' } };
        sessionBashMock.mockResolvedValue({ success: false, stdout: '', stderr: 'not a git repository', exitCode: 128 });

        await syncer.getSync('s1').invalidateAndAwait();
        expect(sessionBashMock).toHaveBeenCalledTimes(1);
        expect(applyGitStatusMock).toHaveBeenCalledWith('m1:/workspace/plain-dir', null);
        expect(syncer.isNonGitCached('s1')).toBe(true);

        // Rapid invalidations inside 60s TTL must skip scheduling and RPC completely
        syncer.invalidate('s1');
        syncer.invalidate('s1');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(sessionBashMock).toHaveBeenCalledTimes(1);

        // forceInvalidate clears negative cache immediately
        syncer.forceInvalidate('s1');
        expect(syncer.isNonGitCached('s1')).toBe(false);
        await vi.advanceTimersByTimeAsync(50);
        expect(sessionBashMock).toHaveBeenCalledTimes(2);

        // After 60s TTL expires, regular invalidation probes again
        await vi.advanceTimersByTimeAsync(61_000);
        syncer.invalidate('s1');
        await vi.advanceTimersByTimeAsync(1_500);
        expect(sessionBashMock).toHaveBeenCalledTimes(3);

        syncer.stop('s1');
    });

    it('does not poison negative cache on transient timeout or RPC failures (exitCode !== 128)', async () => {
        mockSessions.s3 = { metadata: { machineId: 'm1', path: '/workspace/flaky-repo' } };
        sessionBashMock.mockResolvedValueOnce({ success: false, stdout: '', stderr: 'timeout', exitCode: -1 });

        await syncer.getSync('s3').invalidateAndAwait();
        expect(sessionBashMock).toHaveBeenCalledTimes(1);
        expect(applyGitStatusMock).not.toHaveBeenCalled();

        // Subsequent invalidation within 60s must still run (not negative-cached)
        sessionBashMock.mockResolvedValueOnce({ success: true, stdout: 'true\n', stderr: '', exitCode: 0 });
        sessionBashMock.mockResolvedValueOnce({ success: true, stdout: '# branch.head main\n', stderr: '', exitCode: 0 });
        syncer.invalidate('s3');
        await vi.advanceTimersByTimeAsync(1_500);
        expect(sessionBashMock).toHaveBeenCalledTimes(3);
        syncer.stop('s3');
    });

    it('skips both git diff RPCs on a clean repository and runs only needed diffs when dirty', async () => {
        mockSessions.s2 = { metadata: { machineId: 'm1', path: '/workspace/clean-repo' } };
        sessionBashMock.mockImplementation(async (_sid: string, req: { command: string }) => {
            if (req.command.includes('rev-parse')) return { success: true, stdout: 'true\n', stderr: '', exitCode: 0 };
            if (req.command.includes('status --porcelain=v2')) {
                return {
                    success: true,
                    stdout: '# branch.oid abc123\n# branch.head main\n? untracked.txt\n',
                    stderr: '',
                    exitCode: 0,
                };
            }
            return { success: true, stdout: '', stderr: '', exitCode: 0 };
        });

        await syncer.getSync('s2').invalidateAndAwait();
        // Only rev-parse + status (2 calls total; ZERO diff --numstat / diff --cached --numstat!)
        expect(sessionBashMock.mock.calls.map((c) => c[1].command)).toEqual([
            'git rev-parse --is-inside-work-tree',
            'git -c core.quotepath=false status --porcelain=v2 --branch --show-stash --untracked-files=normal',
        ]);
        expect(applyGitStatusMock).toHaveBeenCalledWith('m1:/workspace/clean-repo', expect.objectContaining({
            branch: 'main',
            isDirty: true,
            untrackedCount: 1,
            linesAdded: 0,
            linesRemoved: 0,
        }));

        // Now simulate unstaged-only modification -> runs ONLY diff --numstat (not diff --cached)
        sessionBashMock.mockClear();
        sessionBashMock.mockImplementation(async (_sid: string, req: { command: string }) => {
            if (req.command.includes('rev-parse')) return { success: true, stdout: 'true\n', stderr: '', exitCode: 0 };
            if (req.command.includes('status --porcelain=v2')) {
                return {
                    success: true,
                    stdout: '# branch.head main\n1 .M N... 100644 100644 100644 aaaaaa bbbbbb src/app.ts\n',
                    stderr: '',
                    exitCode: 0,
                };
            }
            if (req.command === 'git -c core.quotepath=false diff --numstat') {
                return { success: true, stdout: '7\t2\tsrc/app.ts\n', stderr: '', exitCode: 0 };
            }
            return { success: true, stdout: '', stderr: '', exitCode: 0 };
        });

        await syncer.getSync('s2').invalidateAndAwait();
        expect(sessionBashMock.mock.calls.map((c) => c[1].command)).toEqual([
            'git rev-parse --is-inside-work-tree',
            'git -c core.quotepath=false status --porcelain=v2 --branch --show-stash --untracked-files=normal',
            'git -c core.quotepath=false diff --numstat',
        ]);
        expect(applyGitStatusMock).toHaveBeenLastCalledWith('m1:/workspace/clean-repo', expect.objectContaining({
            unstagedLinesAdded: 7,
            unstagedLinesRemoved: 2,
            stagedLinesAdded: 0,
            linesChanged: 9,
        }));

        syncer.stop('s2');
    });
});
