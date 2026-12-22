import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Metadata } from '@/api/types';
import {
    createIdleSessionDetacher,
    createNativeScheduleTracker,
    createWorkerAutoArchive,
    DEFAULT_SESSION_IDLE_DETACH_MS,
    DEFAULT_WORKER_ACCEPTED_ARCHIVE_GRACE_MS,
    DEFAULT_WORKER_IDLE_SWEEP_MS,
    DEFAULT_WORKER_REPORT_IDLE_ARCHIVE_MS,
} from './workerAutoArchive';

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

    it('archives worker promptly (15s default) after accepted review and invokes exit callback', async () => {
        expect(DEFAULT_WORKER_ACCEPTED_ARCHIVE_GRACE_MS).toBe(15_000);
        expect(DEFAULT_WORKER_REPORT_IDLE_ARCHIVE_MS).toBe(60_000);
        expect(DEFAULT_WORKER_IDLE_SWEEP_MS).toBe(300_000);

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
            hasEnabledRoutine: async () => false,
            archiveRemote,
            onArchiveExit,
        });

        ctrl.scheduleAfterAccepted();
        expect(ctrl.pendingKind()).toBe('accepted');
        await vi.advanceTimersByTimeAsync(14_999);
        expect(onArchiveExit).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(session.getMetadata().lifecycleState).toBe('archived');
        expect(session.getMetadata().archivedBy).toBe('auto-worker');
        expect(archiveRemote).toHaveBeenCalledWith('worker-1');
        expect(onArchiveExit).toHaveBeenCalledTimes(1);
        ctrl.stop();
    });

    it('archives worker after 60s post-report idle fallback, and accepted review shortens the timer', async () => {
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
            hasEnabledRoutine: async () => false,
            archiveRemote: vi.fn(async () => {}),
            onArchiveExit,
        });

        ctrl.scheduleAfterReportDone();
        expect(ctrl.pendingKind()).toBe('report-idle');
        await vi.advanceTimersByTimeAsync(10_000);
        // Hub accepts -> shortens timer to 15s instead of waiting 50s more
        ctrl.scheduleAfterAccepted();
        expect(ctrl.pendingKind()).toBe('accepted');
        await vi.advanceTimersByTimeAsync(15_000);
        expect(onArchiveExit).toHaveBeenCalledTimes(1);
        ctrl.stop();
    });

    it('reclaims unused idle workers (e.g. spawned without task or abandoned) via general idle sweep', async () => {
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
            hasEnabledRoutine: async () => false,
            archiveRemote: vi.fn(async () => {}),
            onArchiveExit,
            idleSweepMs: 90_000,
            idlePollMs: 30_000,
        });

        await vi.advanceTimersByTimeAsync(60_000);
        expect(onArchiveExit).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(30_000);
        expect(onArchiveExit).toHaveBeenCalledTimes(1);
        expect(session.getMetadata().archiveReason).toBe('Auto-archived after worker idle timeout');
        ctrl.stop();
    });

    it('keeps worker online when an enabled Yulor routine targets it, and archives once disabled', async () => {
        let routineEnabled = true;
        const session = makeSession({
            orchestration: {
                role: 'worker',
                hub: { sessionId: 'hub-1', boundAt: 1, by: 'auto' },
                board: [{ id: 't1', title: 'task', state: 'accepted', attempt: 1, counterpart: 'hub-1', firstAt: 1, updatedAt: 2 }],
            },
        });
        const onArchiveExit = vi.fn();
        const ctrl = createWorkerAutoArchive({
            session,
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            hasEnabledRoutine: async () => routineEnabled,
            archiveRemote: vi.fn(async () => {}),
            onArchiveExit,
            acceptedGraceMs: 15_000,
            idleSweepMs: 60_000,
            idlePollMs: 15_000,
        });

        // Accepted review fires, but active routine keeps the worker online
        ctrl.scheduleAfterAccepted();
        await vi.advanceTimersByTimeAsync(120_000);
        expect(onArchiveExit).not.toHaveBeenCalled();
        expect(session.getMetadata().lifecycleState).not.toBe('archived');

        // Once the routine is disabled, the periodic idle sweep reclaims the worker
        routineEnabled = false;
        await vi.advanceTimersByTimeAsync(75_000);
        expect(onArchiveExit).toHaveBeenCalledTimes(1);
        expect(session.getMetadata().lifecycleState).toBe('archived');
        ctrl.stop();
    });

    it('keeps worker online while native in-session cron/timer schedules are active', async () => {
        const tracker = createNativeScheduleTracker();
        tracker.observeToolCall('schedule', { CronExpression: '*/5 * * * *', Prompt: 'check status' });
        expect(tracker.hasActiveSchedules()).toBe(true);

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
            hasEnabledRoutine: async () => false,
            hasActiveScheduledTask: () => tracker.hasActiveSchedules(),
            archiveRemote: vi.fn(async () => {}),
            onArchiveExit,
            acceptedGraceMs: 15_000,
            idleSweepMs: 60_000,
            idlePollMs: 15_000,
        });

        ctrl.scheduleAfterAccepted();
        await vi.advanceTimersByTimeAsync(90_000);
        expect(onArchiveExit).not.toHaveBeenCalled();

        // Cancel native cron -> next idle window reclaims the worker
        tracker.observeToolCall('manage_task', { Action: 'kill', TaskId: 'cron-1' });
        expect(tracker.hasActiveSchedules()).toBe(false);
        await vi.advanceTimersByTimeAsync(75_000);
        expect(onArchiveExit).toHaveBeenCalledTimes(1);
        ctrl.stop();
    });

    it('fails safe when routine KV lookup throws transiently', async () => {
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
            hasEnabledRoutine: async () => {
                throw new Error('network hiccup');
            },
            archiveRemote: vi.fn(async () => {}),
            onArchiveExit,
            acceptedGraceMs: 10_000,
            idleSweepMs: 0,
        });

        ctrl.scheduleAfterAccepted();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(onArchiveExit).not.toHaveBeenCalled();
        ctrl.stop();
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
            hasEnabledRoutine: async () => false,
            isBusy: () => busy,
            archiveRemote: vi.fn(async () => {}),
            onArchiveExit,
            acceptedGraceMs: 15_000,
            idleSweepMs: 0,
        });

        ctrl.scheduleAfterAccepted();
        ctrl.cancel('new-task');
        expect(ctrl.pendingKind()).toBeNull();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(onArchiveExit).not.toHaveBeenCalled();

        // If busy when timer fires, skip archiving
        busy = true;
        ctrl.scheduleAfterAccepted();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(onArchiveExit).not.toHaveBeenCalled();
        ctrl.stop();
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
            hasEnabledRoutine: async () => false,
            archiveRemote: vi.fn(async () => {}),
            onArchiveExit,
            acceptedGraceMs: 1_000,
            idleSweepMs: 5_000,
            idlePollMs: 1_000,
        });

        ctrl.scheduleAfterAccepted();
        ctrl.scheduleAfterReportDone();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(onArchiveExit).not.toHaveBeenCalled();
        ctrl.stop();
    });
});

describe('createIdleSessionDetacher', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('detaches idle daemon-managed regular sessions after timeout while protecting workers, queued prompts, busy turns, and scheduled routines', async () => {
        expect(DEFAULT_SESSION_IDLE_DETACH_MS).toBe(4 * 60 * 60 * 1000);
        const session = makeSession({});
        let busy = false;
        let queued = false;
        let hasRoutine = true;
        const onIdleDetachExit = vi.fn();

        const detacher = createIdleSessionDetacher({
            session,
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            enabled: true,
            isBusy: () => busy,
            hasQueuedMessages: () => queued,
            hasEnabledRoutine: async () => hasRoutine,
            onIdleDetachExit,
            idleDetachMs: 10_000,
            pollMs: 2_000,
        });

        // Routine enabled -> stays online past idle threshold
        await vi.advanceTimersByTimeAsync(14_000);
        expect(onIdleDetachExit).not.toHaveBeenCalled();

        // Queued message -> stays online even after routine disabled
        hasRoutine = false;
        queued = true;
        await vi.advanceTimersByTimeAsync(14_000);
        expect(onIdleDetachExit).not.toHaveBeenCalled();

        // Busy turn -> stays online
        queued = false;
        busy = true;
        await vi.advanceTimersByTimeAsync(14_000);
        expect(onIdleDetachExit).not.toHaveBeenCalled();

        // Idle with no routine/queue/turn -> detaches cleanly after idleDetachMs
        busy = false;
        await vi.advanceTimersByTimeAsync(12_000);
        expect(onIdleDetachExit).toHaveBeenCalledTimes(1);
        detacher.stop();
    });

    it('never detaches terminal-started sessions or worker sessions', async () => {
        const terminalExit = vi.fn();
        const d1 = createIdleSessionDetacher({
            session: makeSession({}),
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            enabled: false,
            hasEnabledRoutine: async () => false,
            onIdleDetachExit: terminalExit,
            idleDetachMs: 5_000,
            pollMs: 1_000,
        });
        const workerExit = vi.fn();
        const d2 = createIdleSessionDetacher({
            session: makeSession({ orchestration: { role: 'worker', duty: 'd', hub: { sessionId: 'h', boundAt: 1 }, createdAt: 1 } } as any),
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            enabled: true,
            hasEnabledRoutine: async () => false,
            onIdleDetachExit: workerExit,
            idleDetachMs: 5_000,
            pollMs: 1_000,
        });

        await vi.advanceTimersByTimeAsync(15_000);
        expect(terminalExit).not.toHaveBeenCalled();
        expect(workerExit).not.toHaveBeenCalled();
        d1.stop();
        d2.stop();
    });

    it('skips routine KV check for group-bot sessions and treats HTTP 403 as non-blocking for idle detach', async () => {
        const groupRoutineCheck = vi.fn(async () => true);
        const groupExit = vi.fn();
        const dGroup = createIdleSessionDetacher({
            session: makeSession({ dingtalkBot: { mode: 'group', conversationId: 'cid-1' } } as any),
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            enabled: true,
            hasEnabledRoutine: groupRoutineCheck,
            onIdleDetachExit: groupExit,
            idleDetachMs: 5_000,
            pollMs: 1_000,
        });

        const forbiddenRoutineCheck = vi.fn(async () => {
            const err = Object.assign(new Error('Forbidden'), { isAxiosError: true, response: { status: 403 } });
            throw err;
        });
        const forbiddenExit = vi.fn();
        const dForbidden = createIdleSessionDetacher({
            session: makeSession({}),
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            enabled: true,
            hasEnabledRoutine: forbiddenRoutineCheck,
            onIdleDetachExit: forbiddenExit,
            idleDetachMs: 5_000,
            pollMs: 1_000,
        });

        const unauthorizedRoutineCheck = vi.fn(async () => {
            const err = Object.assign(new Error('Auth failed'), { isAxiosError: true, response: { status: 401, data: { error: 'Authentication failed' } } });
            throw err;
        });
        const unauthorizedExit = vi.fn();
        const dUnauthorized = createIdleSessionDetacher({
            session: makeSession({}),
            token: 'tok',
            serverUrl: 'http://127.0.0.1:3005',
            enabled: true,
            hasEnabledRoutine: unauthorizedRoutineCheck,
            onIdleDetachExit: unauthorizedExit,
            idleDetachMs: 5_000,
            pollMs: 1_000,
        });

        await vi.advanceTimersByTimeAsync(7_000);
        expect(groupRoutineCheck).not.toHaveBeenCalled();
        expect(groupExit).toHaveBeenCalledTimes(1);
        expect(forbiddenRoutineCheck).toHaveBeenCalledTimes(1);
        expect(forbiddenExit).toHaveBeenCalledTimes(1);
        // Transient 401 stays fail-safe online and does NOT detach
        expect(unauthorizedRoutineCheck).toHaveBeenCalled();
        expect(unauthorizedExit).not.toHaveBeenCalled();
        dGroup.stop();
        dForbidden.stop();
        dUnauthorized.stop();
    });
});
