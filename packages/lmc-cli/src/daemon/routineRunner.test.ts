import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { resolveIsolatedRoutineWorker, runRoutineTick, startSessionRoutineRunner, type IsolatedWorkerMetaLike } from './routineRunner';
import {
    buildIsolatedRoutineWorkerPrompt,
    createHttpKvClient,
    deriveRoutineCoalesceKey,
    formatRoutinePersonaLabel,
    formatRoutineWorkerTitle,
    hasPendingManualRoutineRun,
    isRoutinePendingInQueue,
    ROUTINES_KV_KEY,
    type KvClient,
    type ScheduledRoutine,
} from '@/modules/yulor/routines';

function createMemoryKv(): KvClient & { store: Map<string, { value: string; version: number }> } {
    const store = new Map<string, { value: string; version: number }>();
    return {
        store,
        async get(key) {
            return store.get(key) ?? null;
        },
        async set(key, value, expectedVersion) {
            const current = store.get(key);
            const curVer = current ? current.version : -1;
            if (curVer !== expectedVersion) {
                return {
                    ok: false,
                    conflict: true,
                    currentVersion: curVer,
                    currentValue: current?.value ?? null,
                };
            }
            const nextVer = curVer + 1;
            if (value === null) store.delete(key);
            else store.set(key, { value, version: nextVer });
            return { ok: true, version: nextVer };
        },
    };
}

describe('daemon routineRunner', () => {
    it('claims due routines once via CAS and records dispatch errors without crashing', async () => {
        const kv = createMemoryKv();
        const routine: ScheduledRoutine = {
            id: 'rt-1',
            title: 'Hourly check',
            sessionId: 'sess-1',
            prompt: 'check status',
            scheduleKind: 'interval',
            intervalMinutes: 60,
            enabled: true,
            lastRunAt: null,
            lastBucket: null,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);
        const nowMs = new Date('2026-12-05T10:15:00Z').getTime();

        const notifyError = vi.fn(async () => {});
        const result = await runRoutineTick({
            kv,
            now: () => nowMs,
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: false, error: 'session busy' }),
            notifyError,
        });
        expect(result).toEqual({ claimed: 1, dispatched: 0, errors: 1 });
        expect(notifyError).toHaveBeenCalledTimes(1);

        // Same bucket is not re-claimed on subsequent tick
        const second = await runRoutineTick({
            kv,
            now: () => nowMs + 60_000,
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
        });
        expect(second).toEqual({ claimed: 0, dispatched: 0, errors: 0 });
    });

    it('supports 5-field cron with timezone, 5-minute restart catchup, and maxRuns auto-disable', async () => {
        const kv = createMemoryKv();
        // 2026-12-09 18:00 UTC (Wednesday)
        const createdAt = Date.UTC(2026, 11, 9, 17, 50, 0);
        const routine: ScheduledRoutine = {
            id: 'rt-cron-fomc',
            title: 'FOMC Alert',
            sessionId: 'sess-quant',
            prompt: 'Run pre-FOMC check',
            scheduleKind: 'cron',
            cronExpression: '0 18 9 12 *',
            timezone: 'UTC',
            maxRuns: 1,
            runCount: 0,
            createdAt,
            enabled: true,
            lastRunAt: null,
            lastBucket: null,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);

        // Before trigger: should not fire
        const before = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 9, 17, 59, 0),
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
        });
        expect(before).toEqual({ claimed: 0, dispatched: 0, errors: 0 });

        // Daemon restarts and comes back 2 minutes late (18:02 UTC): catchup fires once and auto-disables
        const fired = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 9, 18, 2, 15),
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
        });
        expect(fired).toEqual({ claimed: 1, dispatched: 1, errors: 0 });

        const saved = JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value);
        expect(saved.routines[0].runCount).toBe(1);
        expect(saved.routines[0].enabled).toBe(false);
        expect(saved.routines[0].lastBucket).toBe('cron:2026-12-09T18:00@UTC');

        // Subsequent tick never re-fires
        const after = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 9, 18, 3, 0),
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
        });
        expect(after).toEqual({ claimed: 0, dispatched: 0, errors: 0 });
    });

    it('does not retroactively fire a cron minute from before routine creation', async () => {
        const kv = createMemoryKv();
        // Created at 18:02 UTC for 18:00 UTC daily cron -> should wait for next day, not fire retroactively
        const routine: ScheduledRoutine = {
            id: 'rt-no-retro',
            title: 'Evening check',
            sessionId: 'sess-1',
            prompt: 'Check evening state',
            scheduleKind: 'cron',
            cronExpression: '0 18 * * *',
            timezone: 'UTC',
            createdAt: Date.UTC(2026, 11, 9, 18, 2, 10),
            enabled: true,
            lastRunAt: null,
            lastBucket: null,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);

        const tick = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 9, 18, 2, 30),
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
        });
        expect(tick).toEqual({ claimed: 0, dispatched: 0, errors: 0 });
    });

    it('defers remote fallback during the local-owner grace window and takes over once elapsed', async () => {
        const kv = createMemoryKv();
        const createdAt = Date.UTC(2026, 11, 16, 9, 0, 0);
        const routine: ScheduledRoutine = {
            id: 'rt-owner-priority',
            title: '15m regression patrol',
            sessionId: 'sess-owner-host',
            prompt: 'check nightly queue',
            scheduleKind: 'cron',
            cronExpression: '10 9 * * *',
            timezone: 'UTC',
            createdAt,
            enabled: true,
            lastRunAt: null,
            lastBucket: null,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);

        const dispatchLocal = vi.fn(async () => ({ delivered: true }));
        const dispatchRemote = vi.fn(async () => ({ delivered: true }));

        // At 09:10:15 (15s after dueAt), a non-owning remote host defers to the owning host.
        const remoteEarly = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 16, 9, 10, 15),
            hasLocalSession: () => false,
            dispatchLocal,
            dispatchRemote,
        });
        expect(remoteEarly).toEqual({ claimed: 0, dispatched: 0, errors: 0 });
        expect(dispatchRemote).not.toHaveBeenCalled();

        // At 09:10:29 (still < 30s), remote host still defers; owning host at 09:10:20 would claim immediately.
        const remoteStillEarly = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 16, 9, 10, 29),
            hasLocalSession: () => false,
            dispatchLocal,
            dispatchRemote,
        });
        expect(remoteStillEarly).toEqual({ claimed: 0, dispatched: 0, errors: 0 });

        // Once >= 30s past dueAt with owning host still absent, remote host steps in as failover.
        const remoteFallback = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 16, 9, 10, 30),
            hasLocalSession: () => false,
            dispatchLocal,
            dispatchRemote,
        });
        expect(remoteFallback).toEqual({ claimed: 1, dispatched: 1, errors: 0 });
        expect(dispatchRemote).toHaveBeenCalledTimes(1);
        expect(dispatchLocal).not.toHaveBeenCalled();
    });

    it('lets the owning local host claim immediately without waiting for the remote grace window', async () => {
        const kv = createMemoryKv();
        const routine: ScheduledRoutine = {
            id: 'rt-local-immediate',
            title: 'Immediate local check',
            sessionId: 'sess-local',
            prompt: 'run local check',
            scheduleKind: 'cron',
            cronExpression: '15 9 * * *',
            timezone: 'UTC',
            createdAt: Date.UTC(2026, 11, 16, 9, 0, 0),
            enabled: true,
            lastRunAt: null,
            lastBucket: null,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);

        const dispatchLocal = vi.fn(async () => ({ delivered: true }));
        const dispatchRemote = vi.fn(async () => ({ delivered: true }));
        const localHit = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 16, 9, 15, 2),
            hasLocalSession: (sid) => sid === 'sess-local',
            dispatchLocal,
            dispatchRemote,
        });
        expect(localHit).toEqual({ claimed: 1, dispatched: 1, errors: 0 });
        expect(dispatchLocal).toHaveBeenCalledTimes(1);
        expect(dispatchRemote).not.toHaveBeenCalled();
    });

    it('honors routine.timezone for daily and weekdays routines regardless of host timezone', async () => {
        const kv = createMemoryKv();
        // 03:30 Asia/Shanghai == 19:30 UTC of the previous calendar day.
        const dailyRoutine: ScheduledRoutine = {
            id: 'rt-daily-bjt',
            title: 'BJT 03:30 Distillation',
            sessionId: 'sess-ops',
            prompt: 'Run distillation',
            scheduleKind: 'daily',
            timeOfDay: '03:30',
            timezone: 'Asia/Shanghai',
            createdAt: Date.UTC(2026, 11, 18, 18, 0, 0),
            enabled: true,
            lastRunAt: null,
            lastBucket: null,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [dailyRoutine] }), -1);

        // At 03:30 UTC (= 11:30 Asia/Shanghai), MUST NOT fire (this was the UTC-host drift bug).
        const wrongUtcTime = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 19, 3, 30, 0),
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
        });
        expect(wrongUtcTime).toEqual({ claimed: 0, dispatched: 0, errors: 0 });

        // At 19:32 UTC on 2026-12-18 (= 2026-12-19 03:32 Asia/Shanghai), fires once on the Shanghai bucket.
        const exactBjtTime = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 18, 19, 32, 0),
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
        });
        expect(exactBjtTime).toEqual({ claimed: 1, dispatched: 1, errors: 0 });
        const saved = JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value);
        expect(saved.routines[0].lastBucket).toBe('daily:2026-12-19@03:30@Asia/Shanghai');

        // Weekdays check across UTC/Shanghai weekend boundary:
        // 2026-12-18 19:35 UTC is Saturday 03:35 in Asia/Shanghai -> MUST NOT fire even though UTC is Friday!
        const weekdayRoutine: ScheduledRoutine = {
            id: 'rt-wk-bjt',
            title: 'BJT Weekday Check',
            sessionId: 'sess-ops',
            prompt: 'Weekday check',
            scheduleKind: 'weekdays',
            timeOfDay: '03:30',
            timezone: 'Asia/Shanghai',
            enabled: true,
            lastRunAt: null,
            lastBucket: null,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [weekdayRoutine] }), saved.version ?? 1);
        const kvReload = await kv.get(ROUTINES_KV_KEY);
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [weekdayRoutine] }), kvReload!.version);

        const satBjtFriUtc = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 18, 19, 35, 0),
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
        });
        expect(satBjtFriUtc).toEqual({ claimed: 0, dispatched: 0, errors: 0 });

        // 2026-12-20 19:35 UTC is Monday 03:35 in Asia/Shanghai -> MUST fire even though UTC is Sunday!
        const monBjtSunUtc = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 20, 19, 35, 0),
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
        });
        expect(monBjtSunUtc).toEqual({ claimed: 1, dispatched: 1, errors: 0 });
        const savedWk = JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value);
        expect(savedWk.routines[0].lastBucket).toBe('weekdays:2026-12-21@03:30@Asia/Shanghai');
    });

    it('supports across-midnight catch-up for late-night daily/weekdays routines in target timezone', async () => {
        const kv = createMemoryKv();
        // Friday 23:30 Asia/Shanghai (2026-12-18 15:30 UTC), checked at Saturday 00:15 Asia/Shanghai (2026-12-18 16:15 UTC).
        const routine: ScheduledRoutine = {
            id: 'rt-midnight-catchup',
            title: 'Late Friday Check',
            sessionId: 'sess-ops',
            prompt: 'Nightly summary',
            scheduleKind: 'weekdays',
            timeOfDay: '23:30',
            timezone: 'Asia/Shanghai',
            createdAt: Date.UTC(2026, 11, 18, 12, 0, 0),
            enabled: true,
            lastRunAt: null,
            lastBucket: null,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);

        const caughtUp = await runRoutineTick({
            kv,
            now: () => Date.UTC(2026, 11, 18, 16, 15, 0),
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
        });
        expect(caughtUp).toEqual({ claimed: 1, dispatched: 1, errors: 0 });
        const saved = JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value);
        expect(saved.routines[0].lastBucket).toBe('weekdays:2026-12-18@23:30@Asia/Shanghai');
    });

    it('disables session routine polling immediately after HTTP 403 on routines KV (e.g. group-bot session)', async () => {
        vi.useFakeTimers();
        const getSpy = vi.spyOn(axios, 'get').mockRejectedValue(
            Object.assign(new Error('Forbidden'), { isAxiosError: true, response: { status: 403 } }),
        );
        try {
            const stop = startSessionRoutineRunner({
                token: 'group-bot-session-token',
                sessionId: 'sess-group-bot',
                serverUrl: 'http://127.0.0.1:4193',
                deliverSelf: async () => true,
            });
            await vi.advanceTimersByTimeAsync(12_500);
            expect(getSpy).toHaveBeenCalledTimes(1);

            // Subsequent 30s intervals must NOT poll again once disabled by 403
            await vi.advanceTimersByTimeAsync(120_000);
            expect(getSpy).toHaveBeenCalledTimes(1);
            stop();
        } finally {
            getSpy.mockRestore();
            vi.useRealTimers();
        }
    });

    it('keeps polling after transient HTTP 401 Authentication failed, but stops on 401 Invalid token', async () => {
        vi.useFakeTimers();
        const getSpy = vi.spyOn(axios, 'get')
            .mockRejectedValueOnce(Object.assign(new Error('Auth failed'), { isAxiosError: true, response: { status: 401, data: { error: 'Authentication failed' } } }))
            .mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { isAxiosError: true, response: { status: 401, data: { error: 'Invalid token' } } }));
        try {
            const stop = startSessionRoutineRunner({
                token: 'member-session-token',
                sessionId: 'sess-member',
                serverUrl: 'http://127.0.0.1:4193',
                deliverSelf: async () => true,
            });
            // First tick at 12s gets transient 401 Authentication failed -> keeps polling
            await vi.advanceTimersByTimeAsync(12_500);
            expect(getSpy).toHaveBeenCalledTimes(1);

            // Second tick at +30s gets 401 Invalid token -> permanently disables polling
            await vi.advanceTimersByTimeAsync(30_000);
            expect(getSpy).toHaveBeenCalledTimes(2);

            await vi.advanceTimersByTimeAsync(90_000);
            expect(getSpy).toHaveBeenCalledTimes(2);
            stop();
        } finally {
            getSpy.mockRestore();
            vi.useRealTimers();
        }
    });

    it('skips duplicate dispatch and preserves maxRuns when the same routine is already waiting in the session queue', async () => {
        const kv = createMemoryKv();
        const t0 = Date.UTC(2026, 11, 22, 13, 0, 0);
        const routine: ScheduledRoutine = {
            id: 'rt-patrol-001',
            title: 'Patrol Mirror Sync',
            sessionId: 'sess-patrol',
            prompt: 'Check encrypted mirror sync progress and verify checksum state.',
            scheduleKind: 'interval',
            intervalMinutes: 30,
            maxRuns: 2,
            runCount: 1,
            createdAt: t0 - 60 * 60_000,
            enabled: true,
            lastRunAt: t0 - 31 * 60_000,
            lastBucket: `interval:${Math.floor((t0 - 31 * 60_000) / (30 * 60_000))}`,
            lastStatus: 'error',
            lastError: 'previous transient error',
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);

        const dispatchLocal = vi.fn(async () => ({ delivered: true }));
        const skipped = await runRoutineTick({
            kv,
            now: () => t0,
            hasLocalSession: () => true,
            isAlreadyQueued: async () => true,
            dispatchLocal,
        });
        expect(skipped).toEqual({ claimed: 0, dispatched: 0, errors: 0 });
        expect(dispatchLocal).not.toHaveBeenCalled();

        const afterSkip = JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value).routines[0];
        expect(afterSkip.runCount).toBe(1);
        expect(afterSkip.enabled).toBe(true);
        expect(afterSkip.lastRunAt).toBe(t0);
        expect(afterSkip.lastBucket).toBe(`interval:${Math.floor(t0 / (30 * 60_000))}`);
        expect(afterSkip.lastStatus).toBe('error');
        expect(afterSkip.lastError).toBe('previous transient error');

        // Immediate retry in the same bucket stays skipped without re-dispatching
        const sameBucket = await runRoutineTick({
            kv,
            now: () => t0 + 15_000,
            hasLocalSession: () => true,
            isAlreadyQueued: async () => false,
            dispatchLocal,
        });
        expect(sameBucket).toEqual({ claimed: 0, dispatched: 0, errors: 0 });

        // Once the queue drains and the next 30m bucket arrives, it dispatches normally and consumes run #2
        const nextBucket = await runRoutineTick({
            kv,
            now: () => t0 + 31 * 60_000,
            hasLocalSession: () => true,
            isAlreadyQueued: async () => false,
            dispatchLocal,
        });
        expect(nextBucket).toEqual({ claimed: 1, dispatched: 1, errors: 0 });
        expect(dispatchLocal).toHaveBeenCalledTimes(1);
        const afterNext = JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value).routines[0];
        expect(afterNext.runCount).toBe(2);
        expect(afterNext.enabled).toBe(false);
        expect(afterNext.lastStatus).toBe('ok');
        expect(afterNext.lastError).toBeNull();
    });

    it('derives routine coalesce keys strictly for routines and detects pending queue copies across new and legacy formats', () => {
        expect(deriveRoutineCoalesceKey({ routineId: 'rt-1' }, 'any text')).toBe('routine:rt-1');
        expect(deriveRoutineCoalesceKey({ displayText: '[定时巡检 · 同步巡检] body' }, 'body')).toBe('routine-title:同步巡检');
        expect(deriveRoutineCoalesceKey(undefined, '[scheduled routine · Nightly Patrol]\nCheck')).toBe('routine-title:Nightly Patrol');
        // Ordinary human messages pasting a routine prefix in plain text must NOT coalesce
        expect(deriveRoutineCoalesceKey(undefined, '[定时巡检 · 同步巡检] 人工提问')).toBeUndefined();
        expect(deriveRoutineCoalesceKey({ displayText: '继续执行' }, '继续执行')).toBeUndefined();

        const routine = {
            id: 'rt-001',
            title: 'Mirror Check',
            prompt: 'Inspect the encrypted payloads mirror state and verify checksums.',
        };
        expect(isRoutinePendingInQueue([{ key: 'k1', preview: 'unrelated', coalesceKey: 'routine:rt-001' }], routine)).toBe(true);
        expect(isRoutinePendingInQueue([{ key: 'k2', preview: 'unrelated', coalesceKey: 'routine-title:Mirror Check' }], routine)).toBe(true);
        expect(isRoutinePendingInQueue([{ key: 'k3', preview: 'Inspect the encrypted payloads mirror state and verify checksums.' }], routine)).toBe(true);
        expect(isRoutinePendingInQueue([{ key: 'k4', preview: 'normal user prompt' }], routine)).toBe(false);
    });

    it('dispatches isolated_worker routines to a Hub-bound child worker, persists workerSessionId, and refuses remote hijack', async () => {
        const kv = createMemoryKv();
        const t0 = Date.UTC(2026, 11, 25, 10, 0, 0);
        const routine: ScheduledRoutine = {
            id: 'rt-iso-1',
            title: '夜间蒸馏',
            sessionId: 'hub-1',
            prompt: '执行夜间脱敏蒸馏并校验结果',
            scheduleKind: 'daily',
            timeOfDay: '10:00',
            timezone: 'UTC',
            enabled: true,
            executionMode: 'isolated_worker',
            reportToHub: 'always',
            lastRunAt: null,
            lastBucket: null,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);

        // Non-owning host must never remotely steal an isolated_worker routine even past remoteFallbackDelayMs.
        const dispatchRemote = vi.fn(async () => ({ delivered: true }));
        const nonOwner = await runRoutineTick({
            kv,
            now: () => t0 + 60_000,
            hasLocalSession: () => false,
            dispatchLocal: async () => ({ delivered: true }),
            dispatchRemote,
        });
        expect(nonOwner).toEqual({ claimed: 0, dispatched: 0, errors: 0 });
        expect(dispatchRemote).not.toHaveBeenCalled();

        // Owning host dispatches via dispatchIsolatedWorker and persists returned workerSessionId.
        const dispatchLocal = vi.fn(async () => ({ delivered: true }));
        const dispatchIsolatedWorker = vi.fn(async () => ({ delivered: true, workerSessionId: 'worker-iso-1' }));
        const ownerRun = await runRoutineTick({
            kv,
            now: () => t0 + 65_000,
            hasLocalSession: (sid) => sid === 'hub-1',
            dispatchLocal,
            dispatchIsolatedWorker,
        });
        expect(ownerRun).toEqual({ claimed: 1, dispatched: 1, errors: 0 });
        expect(dispatchLocal).not.toHaveBeenCalled();
        expect(dispatchIsolatedWorker).toHaveBeenCalledTimes(1);

        const saved = JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value).routines[0];
        expect(saved.workerSessionId).toBe('worker-iso-1');
        expect(saved.lastStatus).toBe('ok');
        expect(saved.runCount).toBe(1);
    });

    it('claims manual pendingRunAt once via CAS without burning scheduled runCount or lastBucket, even when disabled', async () => {
        const kv = createMemoryKv();
        const t0 = Date.UTC(2026, 11, 25, 11, 0, 0);
        const routine: ScheduledRoutine = {
            id: 'rt-manual-1',
            title: '手动测试巡检',
            sessionId: 'hub-1',
            prompt: '检查集群状态',
            scheduleKind: 'daily',
            timeOfDay: '03:00',
            timezone: 'UTC',
            maxRuns: 3,
            runCount: 1,
            enabled: false,
            executionMode: 'isolated_worker',
            reportToHub: 'always',
            lastBucket: 'daily:2026-12-25@03:00@UTC',
            pendingRunAt: t0 - 2_000,
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);

        expect(hasPendingManualRoutineRun(routine, t0)).toBe(true);
        expect(hasPendingManualRoutineRun(routine, t0 + 11 * 60_000)).toBe(false);

        const dispatchIsolatedWorker = vi.fn(async () => ({ delivered: true, workerSessionId: 'worker-manual-1' }));
        const first = await runRoutineTick({
            kv,
            now: () => t0,
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
            dispatchIsolatedWorker,
        });
        expect(first).toEqual({ claimed: 1, dispatched: 1, errors: 0 });
        expect(dispatchIsolatedWorker).toHaveBeenCalledTimes(1);

        const saved = JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value).routines[0];
        expect(saved.pendingRunAt).toBeNull();
        expect(saved.runCount).toBe(1);
        expect(saved.lastBucket).toBe('daily:2026-12-25@03:00@UTC');
        expect(saved.workerSessionId).toBe('worker-manual-1');

        // Second tick must not re-fire
        const second = await runRoutineTick({
            kv,
            now: () => t0 + 15_000,
            hasLocalSession: () => true,
            dispatchLocal: async () => ({ delivered: true }),
            dispatchIsolatedWorker,
        });
        expect(second).toEqual({ claimed: 0, dispatched: 0, errors: 0 });
    });

    it('builds isolated routine worker prompts reflecting always, on_change_or_error, and never Hub callback policies', () => {
        const base = { id: 'rt-p1', title: '巡检A', sessionId: 'hub-99', prompt: '检查日志' };
        const alwaysPrompt = buildIsolatedRoutineWorkerPrompt(base);
        expect(alwaysPrompt).toContain('hub-99');
        expect(alwaysPrompt).toContain('每次必报');
        expect(alwaysPrompt).toContain('send_to_session');
        expect(alwaysPrompt).toContain('last_summary');
        expect(alwaysPrompt).toContain('检查日志');

        const anomalyPrompt = buildIsolatedRoutineWorkerPrompt({ ...base, reportToHub: 'on_change_or_error' });
        expect(anomalyPrompt).toContain('仅当发现异常');
        expect(anomalyPrompt).toContain('send_to_session');

        const silentPrompt = buildIsolatedRoutineWorkerPrompt({ ...base, reportToHub: 'never' });
        expect(silentPrompt).toContain('静默模式');
        expect(silentPrompt).not.toContain('send_to_session');
    });

    it('records an explicit error instead of falling through to direct chat when dispatchIsolatedWorker is absent, and saves workerSessionId even on failed delivery', async () => {
        const kv = createMemoryKv();
        const t0 = Date.UTC(2026, 11, 25, 12, 0, 0);
        const routine: ScheduledRoutine = {
            id: 'rt-shared-iso',
            title: '共享态隔离巡检',
            sessionId: 'sess-shared-1',
            prompt: '检查任务',
            scheduleKind: 'daily',
            timeOfDay: '12:00',
            timezone: 'UTC',
            enabled: true,
            executionMode: 'isolated_worker',
        };
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({ version: 1, routines: [routine] }), -1);

        const dispatchLocal = vi.fn(async () => ({ delivered: true }));
        const noIsoRunner = await runRoutineTick({
            kv,
            now: () => t0,
            hasLocalSession: () => true,
            dispatchLocal,
        });
        expect(noIsoRunner).toEqual({ claimed: 1, dispatched: 0, errors: 1 });
        expect(dispatchLocal).not.toHaveBeenCalled();
        const afterErr = JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value).routines[0];
        expect(afterErr.lastStatus).toBe('error');
        expect(afterErr.lastError).toContain('Isolated child-worker execution is unavailable');

        // Delivery fails after spawn -> returned workerSessionId is still persisted so next tick reuses it.
        await kv.set(ROUTINES_KV_KEY, JSON.stringify({
            version: 1,
            routines: [{ ...routine, id: 'rt-save-worker', pendingRunAt: t0, lastBucket: 'daily:2026-12-25@12:00@UTC' }],
        }), JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value) ? 2 : -1);
        const failAfterSpawn = await runRoutineTick({
            kv,
            now: () => t0 + 1_000,
            hasLocalSession: () => true,
            dispatchLocal,
            dispatchIsolatedWorker: async () => ({ delivered: false, workerSessionId: 'w-spawned-99', error: 'mail failed' }),
        });
        expect(failAfterSpawn).toEqual({ claimed: 1, dispatched: 0, errors: 1 });
        const savedWorker = JSON.parse((await kv.get(ROUTINES_KV_KEY))!.value).routines[0];
        expect(savedWorker.workerSessionId).toBe('w-spawned-99');
        expect(savedWorker.lastStatus).toBe('error');
    });

    it('resolveIsolatedRoutineWorker reuses the same worker across spawn -> archive -> wake (missing local orchestration) -> third run via server metadata fallback', async () => {
        const localMeta = new Map<string, IsolatedWorkerMetaLike>();
        const serverMeta = new Map<string, IsolatedWorkerMetaLike>();
        const live = new Set<string>(['hub-1']);
        localMeta.set('hub-1', { path: '/repo/app', flavor: 'claude', modelMode: 'claude-opus-5-6', effortLevel: 'high', permissionMode: 'bypassPermissions' });
        serverMeta.set('hub-1', { path: '/repo/app', flavor: 'claude', modelMode: 'claude-opus-5-6' });

        let spawnCount = 0;
        const spawnWorker = vi.fn(async (req: any) => {
            spawnCount += 1;
            const id = `w-${spawnCount}`;
            live.add(id);
            const born: IsolatedWorkerMetaLike = {
                path: req.directory,
                flavor: req.agent,
                orchestration: { role: 'worker', hub: { sessionId: req.hubSessionId } },
            };
            localMeta.set(id, born);
            serverMeta.set(id, born);
            return { ok: true as const, sessionId: id };
        });
        const resumeWorker = vi.fn(async (sid: string) => {
            live.add(sid);
            // Simulate runner webhook overwriting local metadata without orchestration while server keeps it.
            localMeta.set(sid, { path: '/repo/app', flavor: 'claude' });
            return { ok: true as const, sessionId: sid };
        });

        const baseRoutine: ScheduledRoutine = {
            id: 'rt-lifecycle',
            title: '每日巡检',
            sessionId: 'hub-1',
            prompt: 'check',
            scheduleKind: 'daily',
            timeOfDay: '09:00',
            enabled: true,
            executionMode: 'isolated_worker',
        };
        const makeDeps = () => ({
            isLive: (sid: string) => live.has(sid),
            isSharedTracked: () => false,
            getLocalMetadata: (sid: string) => localMeta.get(sid),
            fetchServerMetadata: async (sid: string) => serverMeta.get(sid) ?? null,
            defaultDirectory: '/fallback',
            cliAvailability: { claude: true, agy: true, codex: true },
            resumeWorker,
            spawnWorker,
        });

        // Run 1: spawns w-1 bound to hub-1
        const r1 = await resolveIsolatedRoutineWorker(baseRoutine, makeDeps());
        expect(r1).toEqual({ ok: true, sessionId: 'w-1' });
        expect(spawnWorker).toHaveBeenCalledTimes(1);

        // Worker auto-archives (no longer live)
        live.delete('w-1');
        const routineWithWorker = { ...baseRoutine, workerSessionId: 'w-1' };

        // Run 2: wakes w-1 (and webhook strips local orchestration)
        const r2 = await resolveIsolatedRoutineWorker(routineWithWorker, makeDeps());
        expect(r2).toEqual({ ok: true, sessionId: 'w-1' });
        expect(resumeWorker).toHaveBeenCalledWith('w-1');
        expect(spawnWorker).toHaveBeenCalledTimes(1);
        expect(localMeta.get('w-1')?.orchestration).toBeUndefined();

        // Run 3: w-1 still live (or archived again), local orchestration missing -> server metadata confirms hub-1 -> reuses w-1!
        const r3 = await resolveIsolatedRoutineWorker(routineWithWorker, makeDeps());
        expect(r3).toEqual({ ok: true, sessionId: 'w-1' });
        expect(spawnWorker).toHaveBeenCalledTimes(1);

        // Moving routine to a different Hub spawns a fresh w-2 bound to hub-2 (never reuses hub-1's w-1).
        localMeta.set('hub-2', { path: '/repo/other', flavor: 'claude', modelMode: 'claude-opus-5-6', effortLevel: 'high', permissionMode: 'bypassPermissions' });
        const r4 = await resolveIsolatedRoutineWorker({ ...routineWithWorker, sessionId: 'hub-2' }, {
            ...makeDeps(),
            // Claude unavailable -> fallback to agy must drop Claude model/effort/permissionMode.
            cliAvailability: { claude: false, agy: true, codex: false },
        });
        expect(r4).toEqual({ ok: true, sessionId: 'w-2' });
        expect(spawnWorker).toHaveBeenLastCalledWith({
            directory: '/repo/other',
            agent: 'agy',
            permissionMode: 'yolo',
            hubSessionId: 'hub-2',
            title: '【巡检】每日巡检',
        });

        // DingTalk group Hub detected from server metadata is rejected BEFORE reusing any worker.
        serverMeta.set('hub-group', { dingtalkBot: { mode: 'group' } });
        const rGroup = await resolveIsolatedRoutineWorker({ ...routineWithWorker, sessionId: 'hub-group' }, makeDeps());
        expect(rGroup.ok).toBe(false);

        // Routine with cyber-employee persona uses 【agentRole】agentName for spawned isolated worker title.
        localMeta.set('hub-3', { path: '/repo/ops', flavor: 'agy' });
        const rPersona = await resolveIsolatedRoutineWorker({
            ...baseRoutine,
            id: 'rt-persona-1',
            sessionId: 'hub-3',
            agentName: '值班巡检官',
            agentRole: '数据哨兵',
            agentIcon: 'analytics',
        }, makeDeps());
        expect(rPersona.ok).toBe(true);
        expect(spawnWorker).toHaveBeenLastCalledWith({
            directory: '/repo/ops',
            agent: 'agy',
            permissionMode: 'yolo',
            hubSessionId: 'hub-3',
            title: '【数据哨兵】值班巡检官',
        });

        // Persona labels strip newlines, bidi overrides, quotes, and nested brackets before building title or prompt.
        const dirtyRoutine: ScheduledRoutine = {
            ...baseRoutine,
            title: 'Safe Title',
            agentRole: '数据\n哨兵"【x】',
            agentName: '\u202e值班\r\n"官`',
        };
        expect(formatRoutineWorkerTitle(dirtyRoutine)).toBe('【数据 哨兵x】值班 官');
        expect(formatRoutinePersonaLabel(dirtyRoutine)).toBe('【数据 哨兵x】值班 官');
        const wrapped = buildIsolatedRoutineWorkerPrompt(dirtyRoutine);
        expect(wrapped).toContain('[中枢定时巡检独立执行节点 · 【数据 哨兵x】值班 官]');
        expect(wrapped).not.toContain('\u202e');
    });
});

it('opts into empty polls and reads newly created routines on the very next tick', async () => {
    const get = vi.spyOn(axios, 'get').mockResolvedValueOnce({ data: null }).mockResolvedValueOnce({
        data: { version: 1, value: Buffer.from('schedule').toString('base64') },
    });
    try {
        const kv = createHttpKvClient('token', 'https://server.test');
        expect(await kv.get(ROUTINES_KV_KEY)).toBeNull();
        expect(get.mock.calls.at(-1)?.[1]?.params).toEqual({ missing: 'empty' });
        expect(await kv.get(ROUTINES_KV_KEY)).toEqual({ version: 1, value: 'schedule' });
    } finally { get.mockRestore(); }
});
