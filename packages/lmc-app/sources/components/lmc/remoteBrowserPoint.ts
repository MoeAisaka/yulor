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

export interface RemotePointerPoint {
    x: number;
    y: number;
}

export type RemoteMouseButton = 'left' | 'right' | 'middle';

export interface RemotePointerAction {
    type: 'mousedown' | 'mousemove' | 'mouseup';
    x: number;
    y: number;
    button: RemoteMouseButton;
    buttons: number;
    clickCount?: number;
}

export function normalizeRemoteWheelDelta(input: {
    deltaX: number;
    deltaY: number;
    shiftKey?: boolean;
}): { deltaX: number; deltaY: number } {
    if (input.shiftKey && input.deltaX === 0 && input.deltaY !== 0) {
        return { deltaX: input.deltaY, deltaY: 0 };
    }
    return { deltaX: input.deltaX, deltaY: input.deltaY };
}

function remoteButtonMask(button: RemoteMouseButton): number {
    if (button === 'right') return 2;
    if (button === 'middle') return 4;
    return 1;
}

/**
 * Serializes pointer drag gestures (`mousedown` -> coalesced `mousemove` ->
 * `mouseup`) strictly FIFO with single-flight move throttling so dragging
 * scrollbars, sliders, or text selections tracks smoothly without out-of-order
 * RPCs or rubber-band lag.
 */
export function createRemoteBrowserPointerController(opts: {
    send: (action: RemotePointerAction) => Promise<unknown>;
    moveThrottleMs?: number;
}) {
    const moveThrottleMs = opts.moveThrottleMs ?? 45;
    let activePointerId: number | null = null;
    let activeButton: RemoteMouseButton = 'left';
    let activeButtonsMask = 1;
    let activeClickCount = 1;
    let lastSentPt: RemotePointerPoint | null = null;
    let pendingMovePt: RemotePointerPoint | null = null;
    let moveTimer: ReturnType<typeof setTimeout> | null = null;
    let moveInFlight = false;
    let chain: Promise<void> = Promise.resolve();

    const enqueue = (action: RemotePointerAction, isMove = false) => {
        if (isMove) moveInFlight = true;
        chain = chain
            .then(async () => {
                await opts.send(action);
            })
            .catch(() => {})
            .finally(() => {
                if (isMove) {
                    moveInFlight = false;
                    if (activePointerId !== null && pendingMovePt && !moveTimer) {
                        scheduleFlushMove();
                    }
                }
            });
    };

    const flushMove = () => {
        moveTimer = null;
        if (activePointerId === null || moveInFlight) return;
        const next = pendingMovePt;
        pendingMovePt = null;
        if (!next) return;
        if (lastSentPt && next.x === lastSentPt.x && next.y === lastSentPt.y) return;
        lastSentPt = next;
        enqueue({
            type: 'mousemove',
            x: next.x,
            y: next.y,
            button: activeButton,
            buttons: activeButtonsMask,
        }, true);
    };

    const scheduleFlushMove = () => {
        if (moveTimer) return;
        moveTimer = setTimeout(flushMove, moveThrottleMs);
    };

    const releaseActive = (pt?: RemotePointerPoint | null) => {
        if (activePointerId === null) return;
        if (moveTimer) {
            clearTimeout(moveTimer);
            moveTimer = null;
        }
        const finalPt = pt ?? pendingMovePt ?? lastSentPt;
        const btn = activeButton;
        const mask = activeButtonsMask;
        const cc = activeClickCount;
        const prevSent = lastSentPt;
        activePointerId = null;
        pendingMovePt = null;
        lastSentPt = null;

        if (finalPt && prevSent && (finalPt.x !== prevSent.x || finalPt.y !== prevSent.y)) {
            enqueue({
                type: 'mousemove',
                x: finalPt.x,
                y: finalPt.y,
                button: btn,
                buttons: mask,
            });
        }
        if (finalPt) {
            enqueue({
                type: 'mouseup',
                x: finalPt.x,
                y: finalPt.y,
                button: btn,
                buttons: 0,
                clickCount: cc,
            });
        }
    };

    return {
        isActive(pointerId?: number): boolean {
            if (activePointerId === null) return false;
            return pointerId === undefined ? true : activePointerId === pointerId;
        },
        onPointerDown(
            pointerId: number,
            pt: RemotePointerPoint,
            downOpts?: { button?: RemoteMouseButton; clickCount?: number },
        ) {
            if (activePointerId !== null) {
                releaseActive();
            }
            activePointerId = pointerId;
            activeButton = downOpts?.button ?? 'left';
            activeButtonsMask = remoteButtonMask(activeButton);
            activeClickCount = Math.max(1, Math.min(3, Math.round(downOpts?.clickCount ?? 1)));
            lastSentPt = pt;
            pendingMovePt = null;
            enqueue({
                type: 'mousedown',
                x: pt.x,
                y: pt.y,
                button: activeButton,
                buttons: activeButtonsMask,
                clickCount: activeClickCount,
            });
        },
        onPointerMove(pointerId: number, pt: RemotePointerPoint) {
            if (activePointerId !== pointerId) return;
            if (lastSentPt && pt.x === lastSentPt.x && pt.y === lastSentPt.y && !pendingMovePt) return;
            pendingMovePt = pt;
            if (!moveInFlight) {
                scheduleFlushMove();
            }
        },
        onPointerUp(pointerId: number, pt?: RemotePointerPoint | null) {
            if (activePointerId !== pointerId) return;
            releaseActive(pt);
        },
        cancel() {
            releaseActive();
        },
        flushForTest(): Promise<void> {
            return chain;
        },
    };
}
