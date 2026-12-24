/**
 * Restores natural Windows/Linux middle-button autoscroll direction on inverted
 * React Native Web FlatLists (`transform: scaleY(-1)`).
 *
 * React Native Web flips mouse-wheel `deltaY` inside its JS `wheel` listener,
 * but Chromium/Edge native middle-click autoscroll mutates `scrollTop` directly
 * inside the compositor without firing `wheel` events, causing moving the mouse
 * downward to scroll visually upward (opposite of Windows system behavior).
 *
 * This module intercepts middle-button presses on the inverted transcript container
 * (skipping links, interactive controls, and non-inverted nested scrollers) and runs
 * a lightweight rAF autoscroll loop supporting both Windows gestures:
 *   1. Hold-and-drag: hold middle button, move mouse up/down, release to stop.
 *   2. Click-toggle: quick middle-click to enter, click/wheel/Escape to exit.
 */

export const AUTOSCROLL_DEADZONE_PX = 12;
export const AUTOSCROLL_DRAG_HOLD_MS = 280;
const AUTOSCROLL_MAX_STEP_PER_FRAME = 48;
const AUTOSCROLL_MAX_DT_MS = 64;

/**
 * Computes the signed `scrollTop` change for an inverted FlatList (`scrollTop = 0` at visual
 * bottom; larger `scrollTop` moves visually upward toward older messages).
 *
 * - Cursor ABOVE anchor (`dy < 0`, wants older messages higher up) -> positive `scrollTop` delta.
 * - Cursor BELOW anchor (`dy > 0`, wants newer messages lower down) -> negative `scrollTop` delta.
 */
export function computeInvertedAutoscrollDelta(dy: number, dtMs: number): number {
    if (!Number.isFinite(dy) || !Number.isFinite(dtMs) || dtMs <= 0) return 0;
    const absDy = Math.abs(dy);
    if (absDy <= AUTOSCROLL_DEADZONE_PX) return 0;
    const excess = absDy - AUTOSCROLL_DEADZONE_PX;
    const stepPerFrame = Math.min(
        AUTOSCROLL_MAX_STEP_PER_FRAME,
        Math.pow(excess / 16, 1.45) * 5.2 + 0.8,
    );
    const frameScale = Math.min(dtMs, AUTOSCROLL_MAX_DT_MS) / 16.667;
    const magnitude = stepPerFrame * frameScale;
    // dy > 0 (cursor below anchor -> scroll visually down) decreases scrollTop on inverted FlatList.
    return dy > 0 ? -magnitude : magnitude;
}

const INTERACTIVE_SELECTOR = [
    'a[href]',
    '[data-lmc-link="true"]',
    '[data-lmc-href]',
    '[role="link"]',
    'button',
    'input',
    'textarea',
    'select',
    'option',
    'label',
    '[contenteditable="true"]',
    '[data-lmc-autoscroll-ignore="true"]',
].join(',');

/**
 * Returns true when middle-clicking `target` should be left alone for native browser
 * behavior (middle-click open link in new tab, interactive widgets, or nested non-inverted scrollers).
 */
export function shouldIgnoreMiddleClickTarget(target: EventTarget | null, scrollNode: HTMLElement): boolean {
    if (!target || typeof (target as Node).nodeType !== 'number') return false;
    const el: HTMLElement | null = (target as Node).nodeType === 1
        ? (target as HTMLElement)
        : (target as Node).parentElement;
    if (!el) return false;
    if (typeof el.closest === 'function' && el.closest(INTERACTIVE_SELECTOR)) {
        return true;
    }
    // Preserve native autoscroll for non-inverted nested vertical scroll boxes (e.g. tall code blocks).
    let cursor: HTMLElement | null = el;
    while (cursor && cursor !== scrollNode) {
        if (cursor.scrollHeight > cursor.clientHeight + 2 && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            const oy = window.getComputedStyle(cursor).overflowY;
            if (oy === 'auto' || oy === 'scroll') return true;
        }
        cursor = cursor.parentElement;
    }
    return false;
}

function createAutoscrollIndicator(x: number, y: number): HTMLDivElement | null {
    if (typeof document === 'undefined' || !document.body) return null;
    const el = document.createElement('div');
    el.setAttribute('data-lmc-autoscroll-indicator', 'true');
    el.setAttribute('data-image-export-ignore', 'true');
    el.setAttribute('aria-hidden', 'true');
    Object.assign(el.style, {
        position: 'fixed',
        left: `${Math.round(x - 13)}px`,
        top: `${Math.round(y - 13)}px`,
        width: '26px',
        height: '26px',
        borderRadius: '13px',
        background: 'rgba(24, 24, 27, 0.78)',
        border: '1px solid rgba(255, 255, 255, 0.35)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        pointerEvents: 'none',
        zIndex: '2147483647',
        color: 'rgba(255, 255, 255, 0.92)',
    });
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('fill', 'none');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M8 2.2L5.2 5.3h5.6L8 2.2zm0 11.6l2.8-3.1H5.2L8 13.8z');
    path.setAttribute('fill', 'currentColor');
    const dot = document.createElementNS(svgNS, 'circle');
    dot.setAttribute('cx', '8');
    dot.setAttribute('cy', '8');
    dot.setAttribute('r', '1.4');
    dot.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    svg.appendChild(dot);
    el.appendChild(svg);
    document.body.appendChild(el);
    return el;
}

export function attachInvertedMiddleClickAutoscroll(
    scrollNode: HTMLElement,
    options?: { onScrollActivity?: () => void },
): () => void {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
        return () => {};
    }

    let active = false;
    let anchorY = 0;
    let pointerY = 0;
    let startedAt = 0;
    let draggedBeyondDeadzone = false;
    let rafId: number | null = null;
    let lastFrameAt = 0;
    let indicator: HTMLDivElement | null = null;
    let prevCursor = '';
    let suppressNextAuxClickUntil = 0;

    const setCursor = (dy: number) => {
        if (!document.documentElement) return;
        const next = Math.abs(dy) <= AUTOSCROLL_DEADZONE_PX
            ? 'ns-resize'
            : (dy < 0 ? 'n-resize' : 's-resize');
        if (document.documentElement.style.cursor !== next) {
            document.documentElement.style.cursor = next;
        }
    };

    const stop = () => {
        if (!active) return;
        active = false;
        if (rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
        if (indicator) {
            indicator.remove();
            indicator = null;
        }
        if (document.documentElement) {
            document.documentElement.style.cursor = prevCursor;
        }
        window.removeEventListener('mousemove', onMouseMove, true);
        window.removeEventListener('mouseup', onMouseUp, true);
        window.removeEventListener('mousedown', onWindowMouseDown, true);
        window.removeEventListener('wheel', onCancelEvent, true);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('blur', stop);
        document.removeEventListener('visibilitychange', onVisibilityChange);
    };

    const tick = (now: number) => {
        if (!active) return;
        const dt = lastFrameAt > 0 ? now - lastFrameAt : 16.667;
        lastFrameAt = now;
        const dy = pointerY - anchorY;
        const delta = computeInvertedAutoscrollDelta(dy, dt);
        if (delta !== 0) {
            const maxScroll = Math.max(0, scrollNode.scrollHeight - scrollNode.clientHeight);
            const next = Math.max(0, Math.min(maxScroll, scrollNode.scrollTop + delta));
            if (next !== scrollNode.scrollTop) {
                scrollNode.scrollTop = next;
                options?.onScrollActivity?.();
            }
        }
        rafId = requestAnimationFrame(tick);
    };

    const onMouseMove = (event: MouseEvent) => {
        pointerY = event.clientY;
        const dy = pointerY - anchorY;
        if (Math.abs(dy) > AUTOSCROLL_DEADZONE_PX) {
            draggedBeyondDeadzone = true;
        }
        setCursor(dy);
    };

    const onMouseUp = (event: MouseEvent) => {
        if (!active || event.button !== 1) return;
        const heldMs = Date.now() - startedAt;
        if (draggedBeyondDeadzone || heldMs >= AUTOSCROLL_DRAG_HOLD_MS) {
            suppressNextAuxClickUntil = Date.now() + 250;
            stop();
        }
    };

    const onWindowMouseDown = (event: MouseEvent) => {
        if (!active) return;
        event.preventDefault();
        if (event.button === 1) {
            suppressNextAuxClickUntil = Date.now() + 250;
        }
        stop();
    };

    const onCancelEvent = () => {
        stop();
    };

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            stop();
        }
    };

    const onVisibilityChange = () => {
        if (document.hidden) stop();
    };

    const onNodeMouseDown = (event: MouseEvent) => {
        if (event.button !== 1) return;
        if (active) {
            event.preventDefault();
            suppressNextAuxClickUntil = Date.now() + 250;
            stop();
            return;
        }
        if (scrollNode.scrollHeight <= scrollNode.clientHeight + 2) return;
        if (shouldIgnoreMiddleClickTarget(event.target, scrollNode)) return;

        event.preventDefault();
        active = true;
        anchorY = event.clientY;
        pointerY = event.clientY;
        startedAt = Date.now();
        draggedBeyondDeadzone = false;
        lastFrameAt = 0;
        prevCursor = document.documentElement?.style.cursor ?? '';
        setCursor(0);
        indicator = createAutoscrollIndicator(event.clientX, event.clientY);
        options?.onScrollActivity?.();

        window.addEventListener('mousemove', onMouseMove, true);
        window.addEventListener('mouseup', onMouseUp, true);
        window.addEventListener('mousedown', onWindowMouseDown, true);
        window.addEventListener('wheel', onCancelEvent, true);
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('blur', stop);
        document.addEventListener('visibilitychange', onVisibilityChange);
        rafId = requestAnimationFrame(tick);
    };

    const onAuxClick = (event: MouseEvent) => {
        if (event.button === 1 && Date.now() <= suppressNextAuxClickUntil) {
            event.preventDefault();
        }
    };

    scrollNode.addEventListener('mousedown', onNodeMouseDown);
    scrollNode.addEventListener('auxclick', onAuxClick);

    return () => {
        stop();
        scrollNode.removeEventListener('mousedown', onNodeMouseDown);
        scrollNode.removeEventListener('auxclick', onAuxClick);
    };
}
