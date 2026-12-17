import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createRemoteBrowserPointerController,
    normalizeRemoteWheelDelta,
    resolveRemoteViewportPoint,
    type RemotePointerAction,
} from './remoteBrowserPoint';

const viewport = { width: 1280, height: 720 };
const canvasSize = { width: 320, height: 180 };
const rect = () => ({ left: 10, top: 100, width: 320, height: 180 });

describe('resolveRemoteViewportPoint', () => {
    it('prefers the canvas bounding rect and clientX/clientY on web', () => {
        // Center of the canvas on screen; a bogus locationX must be ignored.
        expect(resolveRemoteViewportPoint({
            nativeEvent: { clientX: 170, clientY: 190, locationX: 1, locationY: 1 },
            canvasSize,
            viewport,
            getBoundingClientRect: rect,
        })).toEqual({ x: 640, y: 360 });
    });

    it('reads changedTouches then touches when the event has no client coordinates', () => {
        expect(resolveRemoteViewportPoint({
            nativeEvent: { changedTouches: [{ clientX: 330, clientY: 280 }] },
            canvasSize,
            viewport,
            getBoundingClientRect: rect,
        })).toEqual({ x: 1280, y: 720 });
        expect(resolveRemoteViewportPoint({
            nativeEvent: { touches: [{ clientX: 10, clientY: 100 }] },
            canvasSize,
            viewport,
            getBoundingClientRect: rect,
        })).toEqual({ x: 0, y: 0 });
    });

    it('clamps points outside the canvas into the remote viewport', () => {
        expect(resolveRemoteViewportPoint({
            nativeEvent: { clientX: -500, clientY: 9999 },
            canvasSize,
            viewport,
            getBoundingClientRect: rect,
        })).toEqual({ x: 0, y: 720 });
    });

    it('falls back to locationX/offsetX when no rect is available or the rect is empty', () => {
        const evt = { locationX: 160, locationY: 90 };
        expect(resolveRemoteViewportPoint({ nativeEvent: evt, canvasSize, viewport })).toEqual({ x: 640, y: 360 });
        expect(resolveRemoteViewportPoint({
            nativeEvent: { clientX: 5, clientY: 5, offsetX: 80, offsetY: 45 },
            canvasSize,
            viewport,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
        })).toEqual({ x: 320, y: 180 });
    });

    it('returns null when nothing can be resolved', () => {
        expect(resolveRemoteViewportPoint({ nativeEvent: {}, canvasSize, viewport })).toBeNull();
        expect(resolveRemoteViewportPoint({ nativeEvent: { locationX: 1, locationY: 1 }, canvasSize: { width: 0, height: 0 }, viewport })).toBeNull();
    });
});

describe('createRemoteBrowserPointerController', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('serializes mousedown -> coalesced mousemove(buttons=1) -> final mousemove -> mouseup(buttons=0) for scrollbar drag', async () => {
        const sent: RemotePointerAction[] = [];
        const resolvers: Array<() => void> = [];
        const ctrl = createRemoteBrowserPointerController({
            moveThrottleMs: 40,
            send: (action) => {
                sent.push(action);
                return new Promise<void>((resolve) => { resolvers.push(resolve); });
            },
        });

        ctrl.onPointerDown(1, { x: 100, y: 880 }, { button: 'left', clickCount: 1 });
        await Promise.resolve();
        expect(sent).toEqual([{ type: 'mousedown', x: 100, y: 880, button: 'left', buttons: 1, clickCount: 1 }]);

        // Rapid drag events coalesce to the freshest point while previous RPC is still in flight
        ctrl.onPointerMove(1, { x: 160, y: 880 });
        ctrl.onPointerMove(1, { x: 240, y: 880 });
        vi.advanceTimersByTime(40);
        // Move waits behind in-flight mousedown in strict FIFO order
        expect(sent).toHaveLength(1);

        // Complete mousedown -> triggers queued coalesced mousemove(240)
        resolvers.shift()!();
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toEqual([
            { type: 'mousedown', x: 100, y: 880, button: 'left', buttons: 1, clickCount: 1 },
            { type: 'mousemove', x: 240, y: 880, button: 'left', buttons: 1 },
        ]);

        // Pointer moves again and releases at 420 before the move RPC finishes
        ctrl.onPointerMove(1, { x: 350, y: 880 });
        ctrl.onPointerUp(1, { x: 420, y: 880 });
        expect(ctrl.isActive(1)).toBe(false);

        // Drain FIFO queue: final mousemove(420) must run before mouseup(420)
        while (resolvers.length > 0) {
            resolvers.shift()!();
            await vi.advanceTimersByTimeAsync(0);
        }
        await ctrl.flushForTest();

        expect(sent).toEqual([
            { type: 'mousedown', x: 100, y: 880, button: 'left', buttons: 1, clickCount: 1 },
            { type: 'mousemove', x: 240, y: 880, button: 'left', buttons: 1 },
            { type: 'mousemove', x: 420, y: 880, button: 'left', buttons: 1 },
            { type: 'mouseup', x: 420, y: 880, button: 'left', buttons: 0, clickCount: 1 },
        ]);
    });

    it('emits clean mousedown + mouseup with clickCount=2 on double-click without spurious mousemove', async () => {
        const sent: RemotePointerAction[] = [];
        const ctrl = createRemoteBrowserPointerController({
            send: async (action) => { sent.push(action); },
        });
        ctrl.onPointerDown(2, { x: 300, y: 200 }, { button: 'left', clickCount: 2 });
        ctrl.onPointerUp(2, { x: 300, y: 200 });
        await ctrl.flushForTest();
        expect(sent).toEqual([
            { type: 'mousedown', x: 300, y: 200, button: 'left', buttons: 1, clickCount: 2 },
            { type: 'mouseup', x: 300, y: 200, button: 'left', buttons: 0, clickCount: 2 },
        ]);
    });

    it('releases an active held button on cancel() so remote Chrome never gets stuck', async () => {
        const sent: RemotePointerAction[] = [];
        const ctrl = createRemoteBrowserPointerController({
            send: async (action) => { sent.push(action); },
        });
        ctrl.onPointerDown(7, { x: 50, y: 50 });
        ctrl.cancel();
        await ctrl.flushForTest();
        expect(sent).toEqual([
            { type: 'mousedown', x: 50, y: 50, button: 'left', buttons: 1, clickCount: 1 },
            { type: 'mouseup', x: 50, y: 50, button: 'left', buttons: 0, clickCount: 1 },
        ]);
    });
});

describe('normalizeRemoteWheelDelta', () => {
    it('maps Shift + vertical wheel to horizontal scrolling when deltaX is zero', () => {
        expect(normalizeRemoteWheelDelta({ deltaX: 0, deltaY: 120, shiftKey: true })).toEqual({ deltaX: 120, deltaY: 0 });
        expect(normalizeRemoteWheelDelta({ deltaX: 40, deltaY: 120, shiftKey: true })).toEqual({ deltaX: 40, deltaY: 120 });
        expect(normalizeRemoteWheelDelta({ deltaX: 0, deltaY: 120, shiftKey: false })).toEqual({ deltaX: 0, deltaY: 120 });
    });
});
