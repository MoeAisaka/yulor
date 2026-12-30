import { describe, expect, it, vi } from 'vitest';
import { createOptionPressLock } from './optionPressGuard';

describe('createOptionPressLock', () => {
    it('blocks rapid double/triple clicks synchronously while a send is in flight and after it succeeds', async () => {
        let resolveSend!: (ok: boolean) => void;
        const sendSpy = vi.fn(() => new Promise<boolean>((resolve) => {
            resolveSend = resolve;
        }));
        const states: Array<{ selectedIndex: number | null; inFlight: boolean }> = [];
        const lock = createOptionPressLock((s) => states.push(s));

        const p1 = lock.tryTrigger(0, sendSpy);
        const p2 = lock.tryTrigger(0, sendSpy);
        const p3 = lock.tryTrigger(1, sendSpy);

        expect(sendSpy).toHaveBeenCalledTimes(1);
        expect(lock.getState()).toEqual({ selectedIndex: 0, inFlight: true });
        expect(await p2).toBe(false);
        expect(await p3).toBe(false);

        resolveSend(true);
        expect(await p1).toBe(true);
        expect(lock.getState()).toEqual({ selectedIndex: 0, inFlight: false });

        // Once settled as sent, further clicks on the same block stay ignored.
        expect(await lock.tryTrigger(0, sendSpy)).toBe(false);
        expect(await lock.tryTrigger(2, sendSpy)).toBe(false);
        expect(sendSpy).toHaveBeenCalledTimes(1);
        expect(states).toEqual([
            { selectedIndex: 0, inFlight: true },
            { selectedIndex: 0, inFlight: false },
        ]);
    });

    it('unlocks cleanly for retry when the send rejects or returns false', async () => {
        const lock = createOptionPressLock();
        const rejected = await lock.tryTrigger(1, async () => false);
        expect(rejected).toBe(false);
        expect(lock.getState()).toEqual({ selectedIndex: null, inFlight: false });

        const threw = await lock.tryTrigger(1, async () => {
            throw new Error('network down');
        });
        expect(threw).toBe(false);
        expect(lock.getState()).toEqual({ selectedIndex: null, inFlight: false });

        const retried = await lock.tryTrigger(1, async () => true);
        expect(retried).toBe(true);
        expect(lock.getState()).toEqual({ selectedIndex: 1, inFlight: false });
    });

    it('unlocks for retry when an async delivery callback rejects after enqueueing resolved, while ignoring stale unlocks', async () => {
        const lock = createOptionPressLock();
        let asyncRejectFirst!: () => void;

        const first = await lock.tryTrigger(0, async ({ unlock }) => {
            asyncRejectFirst = unlock;
            return true;
        });
        expect(first).toBe(true);
        expect(lock.getState()).toEqual({ selectedIndex: 0, inFlight: false });

        // Server rejects asynchronously after enqueue: unlock restores pressability.
        asyncRejectFirst();
        expect(lock.getState()).toEqual({ selectedIndex: null, inFlight: false });

        // Retry succeeds on a different option; a duplicate stale unlock from attempt 1 must not clear it.
        const second = await lock.tryTrigger(2, async () => true);
        expect(second).toBe(true);
        expect(lock.getState()).toEqual({ selectedIndex: 2, inFlight: false });
        asyncRejectFirst();
        expect(lock.getState()).toEqual({ selectedIndex: 2, inFlight: false });

        // After a failed or thrown attempt, a stale unlock captured from that attempt must never unlock a later selection.
        lock.reset();
        let staleRejectAfterFalse!: () => void;
        expect(await lock.tryTrigger(0, async ({ unlock }) => {
            staleRejectAfterFalse = unlock;
            return false;
        })).toBe(false);
        let staleRejectAfterThrow!: () => void;
        expect(await lock.tryTrigger(1, async ({ unlock }) => {
            staleRejectAfterThrow = unlock;
            throw new Error('boom');
        })).toBe(false);
        expect(await lock.tryTrigger(2, async () => true)).toBe(true);
        staleRejectAfterFalse();
        staleRejectAfterThrow();
        expect(lock.getState()).toEqual({ selectedIndex: 2, inFlight: false });
    });
});
