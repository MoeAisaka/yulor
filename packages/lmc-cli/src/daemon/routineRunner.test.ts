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
});
