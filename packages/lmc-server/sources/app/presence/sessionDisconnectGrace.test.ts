import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionDisconnectGraceTracker } from './sessionDisconnectGrace';

describe('createSessionDisconnectGraceTracker', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('marks session inactive after grace window when no live runner socket remains', async () => {
        const hasLiveRunnerSocket = vi.fn(async () => false);
        const markSessionInactive = vi.fn(async () => {});
        const tracker = createSessionDisconnectGraceTracker({
            graceMs: 15_000,
            hasLiveRunnerSocket,
            markSessionInactive,
        });

        tracker.schedule('user-1', 'sess-1');
        expect(tracker.pendingCount()).toBe(1);

        await vi.advanceTimersByTimeAsync(14_999);
        expect(hasLiveRunnerSocket).not.toHaveBeenCalled();
        expect(markSessionInactive).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);
        expect(hasLiveRunnerSocket).toHaveBeenCalledWith('user-1', 'sess-1');
        expect(markSessionInactive).toHaveBeenCalledWith('user-1', 'sess-1');
        expect(tracker.pendingCount()).toBe(0);
    });

    it('cancels deactivation when runner reconnects before grace expires', async () => {
        const hasLiveRunnerSocket = vi.fn(async () => false);
        const markSessionInactive = vi.fn(async () => {});
        const tracker = createSessionDisconnectGraceTracker({
            graceMs: 15_000,
            hasLiveRunnerSocket,
            markSessionInactive,
        });

        tracker.schedule('user-1', 'sess-1');
        await vi.advanceTimersByTimeAsync(5_000);
        tracker.cancel('sess-1');
        await vi.advanceTimersByTimeAsync(20_000);

        expect(hasLiveRunnerSocket).not.toHaveBeenCalled();
        expect(markSessionInactive).not.toHaveBeenCalled();
    });

    it('skips deactivation when another live runner socket is still connected', async () => {
        const hasLiveRunnerSocket = vi.fn(async () => true);
        const markSessionInactive = vi.fn(async () => {});
        const tracker = createSessionDisconnectGraceTracker({
            graceMs: 15_000,
            hasLiveRunnerSocket,
            markSessionInactive,
        });

        tracker.schedule('user-1', 'sess-1');
        await vi.advanceTimersByTimeAsync(15_000);

        expect(hasLiveRunnerSocket).toHaveBeenCalledTimes(1);
        expect(markSessionInactive).not.toHaveBeenCalled();
    });

    it('skips stale deactivation if runner reconnects while socket check is in flight', async () => {
        let resolveCheck!: (alive: boolean) => void;
        const hasLiveRunnerSocket = vi.fn(() => new Promise<boolean>((resolve) => { resolveCheck = resolve; }));
        const markSessionInactive = vi.fn(async () => {});
        const tracker = createSessionDisconnectGraceTracker({
            graceMs: 15_000,
            hasLiveRunnerSocket,
            markSessionInactive,
        });

        tracker.schedule('user-1', 'sess-1');
        await vi.advanceTimersByTimeAsync(15_000);
        expect(hasLiveRunnerSocket).toHaveBeenCalledTimes(1);

        // Runner reconnects while fetchSockets is still awaiting
        tracker.cancel('sess-1');
        resolveCheck(false);
        await Promise.resolve();
        await Promise.resolve();

        expect(markSessionInactive).not.toHaveBeenCalled();
    });

    it('fails safe without marking inactive when socket lookup errors', async () => {
        const onError = vi.fn();
        const hasLiveRunnerSocket = vi.fn(async () => { throw new Error('redis timeout'); });
        const markSessionInactive = vi.fn(async () => {});
        const tracker = createSessionDisconnectGraceTracker({
            graceMs: 15_000,
            hasLiveRunnerSocket,
            markSessionInactive,
            onError,
        });

        tracker.schedule('user-1', 'sess-1');
        await vi.advanceTimersByTimeAsync(15_000);

        expect(markSessionInactive).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledTimes(1);
        expect(tracker.pendingCount()).toBe(1);
        tracker.cancel('sess-1');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(hasLiveRunnerSocket).toHaveBeenCalledTimes(1);
    });

    it('re-probes after transient failure and retries only unfinished cleanup', async () => {
        const probe = vi.fn(async () => false).mockRejectedValueOnce(new Error('transient'));
        const mark = vi.fn(async () => {});
        const retire = vi.fn(async () => {}).mockRejectedValueOnce(new Error('retry'));
        const tracker = createSessionDisconnectGraceTracker({ graceMs: 100, hasLiveRunnerSocket: probe, markSessionInactive: mark });
        tracker.schedule('u', 's', retire);
        await vi.advanceTimersByTimeAsync(100);
        expect(retire).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(15_000);
        expect(probe).toHaveBeenCalledTimes(3);
        expect(mark).toHaveBeenCalledTimes(1);
        expect(retire).toHaveBeenCalledTimes(2);
        expect(tracker.pendingCount()).toBe(0);
    });

    it('never retires the child when a runner reconnects during deactivation', async () => {
        const retire = vi.fn();
        const tracker = createSessionDisconnectGraceTracker({ graceMs: 100, hasLiveRunnerSocket: async () => false,
            markSessionInactive: async () => { tracker.cancel('s'); } });
        tracker.schedule('u', 's', retire);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(retire).not.toHaveBeenCalled();
    });

    it('clears all timers on shutdown', async () => {
        const hasLiveRunnerSocket = vi.fn(async () => false);
        const markSessionInactive = vi.fn(async () => {});
        const tracker = createSessionDisconnectGraceTracker({
            graceMs: 15_000,
            hasLiveRunnerSocket,
            markSessionInactive,
        });

        tracker.schedule('user-1', 'sess-1');
        tracker.schedule('user-2', 'sess-2');
        tracker.clearAll();
        await vi.advanceTimersByTimeAsync(30_000);

        expect(hasLiveRunnerSocket).not.toHaveBeenCalled();
        expect(markSessionInactive).not.toHaveBeenCalled();
    });
});
