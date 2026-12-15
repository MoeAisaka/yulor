export interface ViewportSize {
    width: number;
    height: number;
}

interface CanvasRectLike {
    left: number;
    top: number;
    width: number;
    height: number;
}

interface ResolveViewportPointInput {
    nativeEvent: any;
    canvasSize: ViewportSize;
    viewport: ViewportSize;
    /** Web only: the canvas element's bounding rect getter. */
    getBoundingClientRect?: (() => CanvasRectLike) | null;
}

function clampRound(ratio: number, max: number): number {
    return Math.max(0, Math.min(max, Math.round(ratio * max)));
}

function pickClientPoint(nativeEvent: any): { clientX: number; clientY: number } | null {
    const candidates = [nativeEvent, nativeEvent?.changedTouches?.[0], nativeEvent?.touches?.[0]];
    for (const c of candidates) {
        if (c && typeof c.clientX === 'number' && typeof c.clientY === 'number') {
            return { clientX: c.clientX, clientY: c.clientY };
        }
    }
    return null;
}

/**
 * Map a pointer/touch event on the remote-browser canvas to remote viewport
 * coordinates. On web, touch-synthesised responder events report a
 * `locationX` that is unreliable inside scrolled/transformed containers, so the
 * canvas bounding rect and the client coordinates win when available.
 */
export function resolveRemoteViewportPoint(input: ResolveViewportPointInput): { x: number; y: number } | null {
    const { nativeEvent, canvasSize, viewport, getBoundingClientRect } = input;
    if (typeof getBoundingClientRect === 'function') {
        const client = pickClientPoint(nativeEvent);
        if (client) {
            const rect = getBoundingClientRect();
            if (rect && rect.width > 0 && rect.height > 0) {
                return {
                    x: clampRound((client.clientX - rect.left) / rect.width, viewport.width),
                    y: clampRound((client.clientY - rect.top) / rect.height, viewport.height),
                };
            }
        }
    }
    if (canvasSize.width <= 0 || canvasSize.height <= 0) return null;
    const locX = nativeEvent?.locationX ?? nativeEvent?.offsetX;
    const locY = nativeEvent?.locationY ?? nativeEvent?.offsetY;
    if (typeof locX !== 'number' || typeof locY !== 'number') return null;
    return {
        x: clampRound(locX / canvasSize.width, viewport.width),
        y: clampRound(locY / canvasSize.height, viewport.height),
    };
}
