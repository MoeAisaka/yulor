import { describe, expect, it, vi } from 'vitest';
import {
    createEngineConcurrencyTracker,
    createSessionActivityReporter,
    engineFromFlavor,
    SESSION_ACTIVITY_REPEAT_MS,
    SESSION_BUSY_TTL_MS,
} from './engineConcurrency';

describe('per-engine session accounting', () => {
    it('counts live runners per engine and busy ones only while reported busy', () => {
        let t = 1_000;
        const tracker = createEngineConcurrencyTracker(() => t);
        const live = [
            { pid: 1, engine: 'claude' as const },
            { pid: 2, engine: 'claude' as const },
            { pid: 3, engine: 'codex' as const },
            { pid: 4, engine: 'agy' as const },
            { pid: 5, engine: null },
        ];
        tracker.report(1, true);
        tracker.report(3, true);
        tracker.report(5, true);
        expect(tracker.count(live)).toEqual({
            claude: { busy: 1, live: 2 },
            codex: { busy: 1, live: 1 },
            agy: { busy: 0, live: 1 },
        });
        tracker.report(1, false);
        t += 1;
        expect(tracker.count(live).claude).toEqual({ busy: 0, live: 2 });
    });

    it('lets a busy report expire after 90 s unless it is repeated', () => {
        let t = 0;
        const tracker = createEngineConcurrencyTracker(() => t);
        const live = [{ pid: 7, engine: 'codex' as const }];
        tracker.report(7, true);
        t = SESSION_BUSY_TTL_MS;
        expect(tracker.count(live).codex.busy).toBe(1);
        t = SESSION_BUSY_TTL_MS + 1;
        expect(tracker.count(live).codex.busy).toBe(0);
        tracker.report(7, true);
        t += SESSION_BUSY_TTL_MS - 1;
        expect(tracker.count(live).codex.busy).toBe(1);
    });

    it('stops counting a runner once it has exited or is no longer live', () => {
        const tracker = createEngineConcurrencyTracker(() => 0);
        tracker.report(9, true);
        tracker.forget(9);
        expect(tracker.count([{ pid: 9, engine: 'claude' }]).claude).toEqual({ busy: 0, live: 1 });
        tracker.report(10, true);
        // Pruned because the pid is not live; a later runner reusing the pid starts idle.
        expect(tracker.count([]).claude).toEqual({ busy: 0, live: 0 });
        expect(tracker.count([{ pid: 10, engine: 'claude' }]).claude).toEqual({ busy: 0, live: 1 });
    });

    it('maps only subscription engines from the recorded flavor', () => {
        expect(engineFromFlavor('claude')).toBe('claude');
        expect(engineFromFlavor('codex')).toBe('codex');
        expect(engineFromFlavor('agy')).toBe('agy');
        expect(engineFromFlavor('gemini')).toBeNull();
        expect(engineFromFlavor(undefined)).toBeNull();
    });
});

describe('runner activity reporter', () => {
    it('sends on change, repeats at most every 30 s while busy and not while idle', async () => {
        let t = 0;
        const send = vi.fn(async () => ({}));
        const report = createSessionActivityReporter(send, () => t);
        report(false);
        await Promise.resolve();
        report(false);
        expect(send.mock.calls).toEqual([[false]]);
        t = 1_000; await new Promise(r => setTimeout(r, 0));
        report(true);
        await new Promise(r => setTimeout(r, 0));
        t = 2_000 + SESSION_ACTIVITY_REPEAT_MS - 1_001;
        report(true);
        expect(send).toHaveBeenCalledTimes(2);
        t = 1_000 + SESSION_ACTIVITY_REPEAT_MS;
        report(true);
        expect(send).toHaveBeenCalledTimes(3);
        await new Promise(r => setTimeout(r, 0));
        t += 10 * SESSION_ACTIVITY_REPEAT_MS;
        report(false);
        await new Promise(r => setTimeout(r, 0));
        report(false);
        expect(send.mock.calls.map(c => (c as unknown[])[0])).toEqual([false, true, true, false]);
    });

    it('never throws, never blocks, and keeps at most one request in flight', async () => {
        let release!: () => void;
        const send = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
        const report = createSessionActivityReporter(send, () => 0);
        report(true);
        report(false); // in flight: skipped, retried on the next keep-alive
        expect(send).toHaveBeenCalledTimes(1);
        release();
        await new Promise(r => setTimeout(r, 0));
        report(false);
        expect(send).toHaveBeenCalledTimes(2);

        const throwing = createSessionActivityReporter(() => { throw new Error('boom'); }, () => 0);
        expect(() => throwing(true)).not.toThrow();
        const rejecting = createSessionActivityReporter(async () => { throw new Error('down'); }, () => 0);
        expect(() => rejecting(true)).not.toThrow();
        await new Promise(r => setTimeout(r, 0));
    });
});
