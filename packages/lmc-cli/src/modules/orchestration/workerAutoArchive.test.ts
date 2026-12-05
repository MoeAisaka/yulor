import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Metadata } from '@/api/types';
import { createWorkerAutoArchive } from './workerAutoArchive';

function makeSession(meta: Partial<Metadata>) {
    let current = { path: '/repo', host: 'MacMini', homeDir: '/', happyHomeDir: '/', happyLibDir: '/', happyToolsDir: '/', ...meta } as Metadata;
    const listeners = new Map<string, Array<() => void>>();
    return {
        sessionId: 'worker-1',
        getMetadata: () => current,
        updateMetadata: vi.fn(async (fn: (m: Metadata) => Metadata) => {
            current = fn(current);
        }),
        emit: vi.fn((event: string) => {
            for (const fn of listeners.get(event) ?? []) fn();
            return true;
        }),
        on: (event: string, fn: () => void) => {
            listeners.set(event, [...(listeners.get(event) ?? []), fn]);
        },
    };
}

describe('workerAutoArchive', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('archives worker 45s after accepted review and invokes exit callback', async () => {
        const session = makeSession({
            orchestration: {
                role: 'worker',
                hub: { sessionId: 'hub-1', boundAt: 1, by: 'auto' },
                board: [{ id: 't1', title: 'task', state: 'accepted', attempt: 1, counterpart: 'hub-1', firstAt: 1, updatedAt: 2 }],
            },
        });
        const archiveRemote = vi.fn(async () => {});
        const onArchiveExit = vi.fn();
        const ctrl = createWorkerAutoArchive({
            session,
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            archiveRemote,
            onArchiveExit,
            acceptedGraceMs: 45_000,
            reportIdleMs: 180_000,
        });

        ctrl.scheduleAfterAccepted();
        expect(ctrl.pendingKind()).toBe('accepted');
        await vi.advanceTimersByTimeAsync(44_999);
        expect(onArchiveExit).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(session.getMetadata().lifecycleState).toBe('archived');
        expect(session.getMetadata().archivedBy).toBe('auto-worker');
        expect(archiveRemote).toHaveBeenCalledWith('worker-1');
        expect(onArchiveExit).toHaveBeenCalledTimes(1);
    });

    it('archives worker after 3m post-report idle fallback, and accepted review shortens the timer', async () => {
        const session = makeSession({
            orchestration: {
                role: 'worker',
                hub: { sessionId: 'hub-1', boundAt: 1, by: 'auto' },
                board: [{ id: 't1', title: 'task', state: 'done', attempt: 1, counterpart: 'hub-1', firstAt: 1, updatedAt: 2 }],
            },
        });
        const onArchiveExit = vi.fn();
        const ctrl = createWorkerAutoArchive({
            session,
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            archiveRemote: vi.fn(async () => {}),
            onArchiveExit,
            acceptedGraceMs: 45_000,
            reportIdleMs: 180_000,
        });

        ctrl.scheduleAfterReportDone();
        expect(ctrl.pendingKind()).toBe('report-idle');
        await vi.advanceTimersByTimeAsync(10_000);
        // Hub accepts -> shortens timer to 45s instead of waiting 170s more
        ctrl.scheduleAfterAccepted();
        expect(ctrl.pendingKind()).toBe('accepted');
        await vi.advanceTimersByTimeAsync(45_000);
        expect(onArchiveExit).toHaveBeenCalledTimes(1);
    });

    it('cancels pending archive when new work arrives or worker is busy', async () => {
        let busy = false;
        const session = makeSession({
            orchestration: {
                role: 'worker',
                hub: { sessionId: 'hub-1', boundAt: 1, by: 'auto' },
            },
        });
        const onArchiveExit = vi.fn();
        const ctrl = createWorkerAutoArchive({
            session,
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            isBusy: () => busy,
            archiveRemote: vi.fn(async () => {}),
            onArchiveExit,
            acceptedGraceMs: 45_000,
        });

        ctrl.scheduleAfterAccepted();
        ctrl.cancel('new-task');
        expect(ctrl.pendingKind()).toBeNull();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(onArchiveExit).not.toHaveBeenCalled();

        // If busy when timer fires, skip archiving
        busy = true;
        ctrl.scheduleAfterAccepted();
        await vi.advanceTimersByTimeAsync(45_000);
        expect(onArchiveExit).not.toHaveBeenCalled();
    });

    it('never archives a hub or ordinary non-worker session', async () => {
        const session = makeSession({
            orchestration: { role: 'hub', workers: [] },
        });
        const onArchiveExit = vi.fn();
        const ctrl = createWorkerAutoArchive({
            session,
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            archiveRemote: vi.fn(async () => {}),
            onArchiveExit,
            acceptedGraceMs: 1_000,
        });

        ctrl.scheduleAfterAccepted();
        ctrl.scheduleAfterReportDone();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(onArchiveExit).not.toHaveBeenCalled();
    });
});
