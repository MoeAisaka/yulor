/**
 * Keeps a drag that starts on a fixed overlay from moving the page behind it.
 *
 * iOS Safari pans and rubber-bands the whole document when a touch drag is not
 * consumed by a scroller: the page cannot scroll, `overscroll-behavior: none`
 * is set on it, and it still follows the finger for a few points. The only
 * thing the browser honours is a cancelled touchmove, so a drag inside the
 * overlay is cancelled unless it is scrolling something in the overlay that
 * still has room to scroll in that direction.
 *
 * Scoped to the overlay it is attached to; the page and its own scrollers are
 * left exactly as they were.
 */

export type OverlayScrollState = { scrollTop: number; scrollHeight: number; clientHeight: number };

/**
 * Whether a move of `dy` points (positive: finger moving down) must be
 * cancelled. `scroller` is the nearest scrollable ancestor of the touch inside
 * the overlay, or null when the touch is on something that does not scroll.
 */
export function overlayPanShouldBlock(dy: number, scroller: OverlayScrollState | null): boolean {
    if (!scroller) return true;
    const room = scroller.scrollHeight - scroller.clientHeight;
    if (room <= 1) return true;
    // Finger down reveals what is above; finger up reveals what is below.
    if (dy > 0) return scroller.scrollTop <= 0;
    if (dy < 0) return scroller.scrollTop >= room - 1;
    return false;
}

type TouchLike = { clientY: number };
type TouchEventLike = { target: unknown; touches: ArrayLike<TouchLike>; cancelable?: boolean; preventDefault: () => void };
type ElementLike = OverlayScrollState & { parentElement: ElementLike | null; tagName?: string; isContentEditable?: boolean };
/** An element, as far as this module needs one: loose enough for a DOM node and for a test double. */
type ListenerTarget = {
    addEventListener: (type: any, listener: any, options?: any) => void;
    removeEventListener: (type: any, listener: any, options?: any) => void;
};

function scrollsVertically(element: ElementLike, overflowY: (element: ElementLike) => string): boolean {
    const overflow = overflowY(element);
    return (overflow === 'auto' || overflow === 'scroll') && element.scrollHeight - element.clientHeight > 1;
}

/** Selecting or moving the caret in a field is the field's business, not a page pan. */
function isEditable(element: ElementLike | null): boolean {
    return !!element && (element.isContentEditable === true || element.tagName === 'TEXTAREA' || element.tagName === 'INPUT');
}

export function attachOverlayTouchLock(
    root: ListenerTarget,
    overflowY: (element: ElementLike) => string = (element) => getComputedStyle(element as unknown as Element).overflowY,
): () => void {
    let startY = 0;
    let scroller: ElementLike | null = null;
    let editable = false;
    const onStart = (event: TouchEventLike) => {
        if (event.touches.length !== 1) return;
        startY = event.touches[0].clientY;
        scroller = null;
        editable = isEditable(event.target as ElementLike | null);
        for (let node = event.target as ElementLike | null; node && node !== (root as unknown); node = node.parentElement) {
            if (scrollsVertically(node, overflowY)) { scroller = node; break; }
        }
    };
    const onMove = (event: TouchEventLike) => {
        // Two fingers are a pinch, and a move the browser already owns cannot be cancelled.
        if (event.touches.length !== 1 || event.cancelable === false || editable) return;
        if (overlayPanShouldBlock(event.touches[0].clientY - startY, scroller)) event.preventDefault();
    };
    root.addEventListener('touchstart', onStart, { passive: true });
    // Cancelling needs a listener the browser may not treat as passive.
    root.addEventListener('touchmove', onMove, { passive: false });
    return () => {
        root.removeEventListener('touchstart', onStart);
        root.removeEventListener('touchmove', onMove);
    };
}
