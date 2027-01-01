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
    it('retries failed archive requests and keeps the runner alive on new activity during retry', async () => {
        const session = makeSession({ orchestration: { role: 'worker', hub: { sessionId: 'hub', by: 'auto', boundAt: 1 } } });
        const onArchiveExit = vi.fn();
        const archiveRemote = vi.fn().mockRejectedValueOnce(new Error('offline'));
        const ctrl = createWorkerAutoArchive({ session, token: '', serverUrl: '', archiveRemote, onArchiveExit,
            idlePollMs: 1000, acceptedGraceMs: 5 });
        archiveRemote.mockImplementationOnce(async () => ctrl.cancel('new task'));
        ctrl.scheduleAfterAccepted();
        await vi.advanceTimersByTimeAsync(5);
        expect(onArchiveExit).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1000);
        expect(archiveRemote).toHaveBeenCalledTimes(2);
        expect(onArchiveExit).not.toHaveBeenCalled();
        ctrl.stop();
    });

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

    it('publishes structured sleepState for timers, wakeups, and crons, handles error rollback, task-id cancel, autonomous wakeup, and expiry', async () => {
        let nowMs = Date.UTC(2026, 11, 27, 13, 0, 0);
        const emitted: Array<unknown> = [];
        const tracker = createNativeScheduleTracker({
            now: () => nowMs,
            onChange: (state) => emitted.push(state),
        });

        // 1. One-shot timer emits structured sleepState with sanitized label and earliest wakeAt
        tracker.observeToolCall('schedule', {
            DurationSeconds: 180,
            Prompt: '检查 CI 构建状态 https://example.com/run?token=secret123456\n第二行明细',
            TimerCondition: 'any',
        }, 'call-timer-1');
        expect(tracker.getSleepState()).toEqual({
            kind: 'timer',
            startedAt: nowMs,
            wakeAt: nowMs + 180_000,
            label: '检查 CI 构建状态',
            count: 1,
        });
        expect(emitted).toHaveLength(1);

        // 2. Failed tool-result rolls back phantom schedule immediately
        tracker.observeToolCall('ScheduleWakeup', { delaySeconds: 60, reason: '等待测试结束' }, 'call-fail');
        expect(tracker.getSleepState()?.kind).toBe('wakeup');
        expect(tracker.getSleepState()?.count).toBe(2);
        tracker.observeToolResult('call-fail', { error: 'invalid delay' }, true);
        expect(tracker.getSleepState()).toMatchObject({ kind: 'timer', count: 1 });

        // 3. Returned taskId enables targeted cancel via manage_task(kill)
        tracker.observeToolCall('schedule', { CronExpression: '*/10 * * * *', Prompt: '定时巡检节点' }, 'call-cron-1');
        tracker.observeToolResult('call-cron-1', 'Scheduled task_id=sched-cron-42');
        expect(tracker.getSleepState()?.count).toBe(2);
        // Earliest wakeAt is still the 3m timer (13:03) over the 10m cron (13:10)
        expect(tracker.getSleepState()?.kind).toBe('timer');

        // 4. Autonomous wakeup consumes the conditional one-shot timer, leaving the cron active
        nowMs += 30_000;
        tracker.onAutonomousWakeup();
        expect(tracker.getSleepState()).toMatchObject({
            kind: 'cron',
            cronExpression: '*/10 * * * *',
            label: '定时巡检节点',
            count: 1,
        });
        expect(tracker.getSleepState()?.wakeAt).toBe(Date.UTC(2026, 11, 27, 13, 10, 0));

        // 5. Targeted kill removes the matching cron and emits null
        tracker.observeToolCall('manage_task', { Action: 'kill', TaskId: 'sched-cron-42' });
        expect(tracker.getSleepState()).toBeNull();
        expect(emitted[emitted.length - 1]).toBeNull();

        // 6. Auto-expiry timer clears sleepState right after wakeAt without polling
        tracker.observeToolCall('schedule', { DurationSeconds: 10, Prompt: '短等待' }, 'call-short');
        expect(tracker.getSleepState()?.wakeAt).toBe(nowMs + 10_000);
        nowMs += 10_200;
        await vi.advanceTimersByTimeAsync(10_200);
        expect(tracker.getSleepState()).toBeNull();
        // Worker keep-alive grace (+10s) still holds briefly while wakeup turn begins, then drops cleanly
        expect(tracker.hasActiveSchedules()).toBe(true);
        nowMs += 10_000;
        expect(tracker.hasActiveSchedules()).toBe(false);

        // 7. clear() clears without disposing; dispose() emits null and ignores future calls
        tracker.observeToolCall('CronCreate', { cron: '*/5 * * * *', prompt: 'patrol' }, 'call-c2');
        expect(tracker.getSleepState()?.kind).toBe('cron');
        tracker.clear();
        expect(tracker.getSleepState()).toBeNull();
        tracker.observeToolCall('ScheduleWakeup', { delaySeconds: 60 }, 'call-w2');
        expect(tracker.getSleepState()?.kind).toBe('wakeup');
        tracker.dispose();
        expect(tracker.getSleepState()).toBeNull();
        tracker.observeToolCall('ScheduleWakeup', { delaySeconds: 60 }, 'call-w3');
        expect(tracker.getSleepState()).toBeNull();
    });

    it('handles Antigravity stringified/quoted args, ScheduleWakeup stop/re-arm, one-shot CronCreate, Claude CronDelete targeting, and impossible crons', () => {
        let nowMs = Date.UTC(2026, 11, 27, 13, 0, 0);
        const tracker = createNativeScheduleTracker({ now: () => nowMs });

        // P1-1: Antigravity autonomous transcript stringified/JSON-quoted args
        tracker.observeToolCall('schedule', {
            DurationSeconds: '90',
            Prompt: '"检查构建\\n第二行"',
        }, 'agy-str-1');
        expect(tracker.getSleepState()).toEqual({
            kind: 'timer',
            startedAt: nowMs,
            wakeAt: nowMs + 90_000,
            label: '检查构建',
            count: 1,
        });

        // Quoted CronExpression + quoted Action '"kill"'
        tracker.observeToolCall('schedule', {
            CronExpression: '"*/5 * * * *"',
            Prompt: '"每5分钟巡检"',
        }, 'agy-str-cron');
        tracker.observeToolResult('agy-str-cron', 'task_id=agy-cron-1');
        expect(tracker.getSleepState()?.count).toBe(2);
        // Unrelated shell kill must NOT remove known-id cron or one-shot timer
        tracker.observeToolCall('manage_task', { Action: '"kill"', TaskId: '"bg-shell-99"' });
        expect(tracker.getSleepState()?.count).toBe(2);
        // Matching quoted kill removes the cron cleanly
        tracker.observeToolCall('manage_task', { Action: '"kill"', TaskId: '"agy-cron-1"' });
        expect(tracker.getSleepState()).toMatchObject({ kind: 'timer', count: 1 });
        tracker.clear();

        // P1-2: Claude ScheduleWakeup re-arms (replaces prior wakeup) and stop:true clears it
        tracker.observeToolCall('ScheduleWakeup', { delaySeconds: 120, reason: '第一次等待' }, 'w-1');
        expect(tracker.getSleepState()).toMatchObject({ kind: 'wakeup', wakeAt: nowMs + 120_000, count: 1 });
        tracker.observeToolCall('ScheduleWakeup', { delaySeconds: 300, reason: '重新等待' }, 'w-2');
        expect(tracker.getSleepState()).toMatchObject({ kind: 'wakeup', wakeAt: nowMs + 300_000, label: '重新等待', count: 1 });
        tracker.observeToolCall('ScheduleWakeup', { stop: true }, 'w-stop');
        expect(tracker.getSleepState()).toBeNull();
        expect(tracker.hasActiveSchedules()).toBe(false);

        // P2-1: CronCreate recurring:false is one-shot and expires after firing
        tracker.observeToolCall('CronCreate', { cron: '10 13 * * *', recurring: false, prompt: '一次性触发' }, 'c-once');
        expect(tracker.getSleepState()).toMatchObject({
            kind: 'timer',
            wakeAt: Date.UTC(2026, 11, 27, 13, 10, 0),
            cronExpression: '10 13 * * *',
            count: 1,
        });
        nowMs = Date.UTC(2026, 11, 27, 13, 10, 15);
        expect(tracker.getSleepState()).toBeNull();
        expect(tracker.hasActiveSchedules()).toBe(false);

        // P2-2: Claude CronCreate array content task ID extraction & targeted CronDelete
        nowMs = Date.UTC(2026, 11, 27, 13, 0, 0);
        tracker.observeToolCall('CronCreate', { cron: '*/5 * * * *', prompt: 'Job A' }, 'c-a');
        tracker.observeToolResult('c-a', [{ type: 'text', text: 'Scheduled recurring job job_alpha (every 5m)' }]);
        tracker.observeToolCall('CronCreate', { cron: '*/10 * * * *', prompt: 'Job B' }, 'c-b');
        tracker.observeToolResult('c-b', [{ type: 'text', text: 'Scheduled recurring job job_beta (every 10m)' }]);
        expect(tracker.getSleepState()?.count).toBe(2);
        tracker.observeToolCall('CronDelete', { id: 'job_alpha' });
        expect(tracker.getSleepState()).toMatchObject({ kind: 'cron', label: 'Job B', count: 1 });
        tracker.observeToolCall('CronDelete', { id: 'job_beta' });
        expect(tracker.getSleepState()).toBeNull();

        // P3-2 & P3-3: Impossible cron (Feb 30) does not pin empty sleep; >64-char valid cron computes wakeAt before truncating
        tracker.observeToolCall('CronCreate', { cron: '0 0 30 2 *', prompt: 'impossible' }, 'c-imp');
        expect(tracker.getSleepState()).toBeNull();
        const longValidCron = '0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25 * * * *';
        expect(longValidCron.length).toBeGreaterThan(64);
        tracker.observeToolCall('CronCreate', { cron: longValidCron, prompt: 'long cron' }, 'c-long');
        expect(tracker.getSleepState()?.wakeAt).toBe(Date.UTC(2026, 11, 27, 13, 1, 0));
        expect(tracker.getSleepState()?.cronExpression?.length).toBe(64);
        tracker.dispose();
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

    it.each(['cancel', 'busy', 'dispatch', 'rebind'] as const)('rechecks after a schedule lookup or CAS replay (%s)', async change => {
        const session = makeSession({ orchestration: { role: 'worker', hub: { sessionId: 'h', by: 'auto', boundAt: 1 } } });
        const archiveRemote = vi.fn();
        let busy = false;
        const ctrl = createWorkerAutoArchive({ session, token: '', serverUrl: '', acceptedGraceMs: 1, archiveRemote,
            isBusy: () => busy, hasEnabledRoutine: () => {
                if (change === 'cancel') ctrl.cancel();
                if (change === 'busy') busy = true;
                return false;
            } });
        const write = session.updateMetadata.getMockImplementation()!;
        session.updateMetadata.mockImplementationOnce(handler => write(m => handler({ ...m,
            orchestration: { role: 'worker', hub: { sessionId: 'h', by: 'auto', boundAt: change === 'rebind' ? 2 : 1 },
                board: change === 'dispatch' ? [{ id: 't', title: 'work', counterpart: 'h', firstAt: 1, updatedAt: 1, attempt: 1, state: 'dispatched' }] : [] },
        })));
        ctrl.scheduleAfterAccepted();
        await vi.advanceTimersByTimeAsync(5);
        expect(archiveRemote).not.toHaveBeenCalled();
        expect(session.getMetadata().lifecycleState).not.toBe('archived');
        ctrl.stop();
    });

    it('keeps direct children for review and rework and retries failed archive writes after acceptance', async () => {
        const session = makeSession({ orchestration: { role: 'worker', hub: { sessionId: 'h', by: 'auto', boundAt: 1 },
            board: [{ id: 't', title: 'work', counterpart: 'h', firstAt: 1, updatedAt: 1, attempt: 1, state: 'done' }] } });
        const archiveRemote = vi.fn();
        const ctrl = createWorkerAutoArchive({ session, token: '', serverUrl: '', specialistChild: true, archiveRemote,
            reportIdleMs: 10, acceptedGraceMs: 10, idlePollMs: 1000, idleSweepMs: 1000 });
        ctrl.scheduleAfterReportDone('t');
        await vi.advanceTimersByTimeAsync(2000);
        session.getMetadata().orchestration!.board![0].state = 'rejected';
        await vi.advanceTimersByTimeAsync(2000);
        expect(archiveRemote).not.toHaveBeenCalled();
        session.getMetadata().orchestration!.board![0].state = 'accepted';
        session.updateMetadata.mockRejectedValueOnce(new Error('transient'));
        ctrl.scheduleAfterAccepted();
        await vi.advanceTimersByTimeAsync(10);
        expect(archiveRemote).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1100);
        expect(archiveRemote).toHaveBeenCalledTimes(1);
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
