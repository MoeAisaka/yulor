import { describe, expect, it } from 'vitest';
import { resolveRemoteViewportPoint } from './remoteBrowserPoint';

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
