import { describe, expect, it, vi } from 'vitest';
import { runRoutineTick } from './routineRunner';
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
});
