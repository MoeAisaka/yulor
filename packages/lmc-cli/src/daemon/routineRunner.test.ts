import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { runRoutineTick, startSessionRoutineRunner } from './routineRunner';
import { ROUTINES_KV_KEY, type KvClient, type ScheduledRoutine } from '@/modules/yulor/routines';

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
});
