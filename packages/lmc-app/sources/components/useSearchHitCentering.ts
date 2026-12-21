import * as React from 'react';
import { Platform } from 'react-native';

/** Far rows are not in the page yet: the list first has to scroll there and lay them out. */
const FIND_ROW_MS = 5000;
/** Once the row is there its marks are too, unless the match sits in a folded group or a tool name. */
const FIND_HIT_MS = 300;
const SETTLED_FRAMES = 3;
/** Frames without movement, about 100ms, before the list is asked again for a row it has not laid out. */
const STALLED_FRAMES = 6;
const MAX_CORRECTIONS = 2;

interface Insets { top: number; bottom: number }

/** How far the hit is from the middle of the visible area, in scroll pixels; 0 when it is comfortably in view. */
function distanceFromMiddle(list: HTMLElement, hit: HTMLElement, insets: Insets): number {
    const view = list.getBoundingClientRect();
    const rect = hit.getBoundingClientRect();
    // Rects include web zoom; scrollTop does not.
    const scale = view.height / list.clientHeight || 1;
    const visible = Math.max(1, list.clientHeight - insets.top - insets.bottom);
    const y = (rect.top + rect.height / 2 - view.top) / scale - insets.top;
    return y >= visible * 0.2 && y <= visible * 0.8 ? 0 : visible / 2 - y;
}

/** Long code lines and wide tables scroll sideways on their own. */
function revealSideways(list: HTMLElement, hit: HTMLElement): void {
    for (let el = hit.parentElement; el && el !== list; el = el.parentElement) {
        if (el.scrollWidth <= el.clientWidth || !/auto|scroll/.test(getComputedStyle(el).overflowX)) continue;
        const box = el.getBoundingClientRect();
        const rect = hit.getBoundingClientRect();
        if (rect.left < box.left || rect.right > box.right) {
            el.scrollLeft += rect.left + rect.width / 2 - (box.left + box.width / 2);
        }
        return;
    }
}

/**
 * Brings the first highlighted keyword of the active search row to the middle of the list. The
 * list itself can only centre a whole row, which for a message taller than the screen may leave the
 * keyword out of sight.
 *
 * `scrollIntoView` is not used: it also scrolls every clipped ancestor of the list. Nor is
 * `scrollTo`, which react-native-web replaces on this element with its own signature. The list is
 * inverted, so raising scrollTop moves content down.
 *
 * `scrollToRow` asks the list for the row again. One request only reaches as far as the rows laid
 * out so far, so a far match takes several.
 */
export function centerSearchHit(list: HTMLElement, insets: Insets, scrollToRow: () => void): () => void {
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const start = performance.now();
    let rowSeenAt: number | null = null;
    let corrections = 0;
    let settled = 0;
    let lastTop: number | null = null;
    let stalled = 0;
    let lastScroll = list.scrollTop;
    let frame = 0;

    const stop = () => {
        cancelAnimationFrame(frame);
        for (const type of ['wheel', 'touchstart', 'pointerdown'] as const) list.removeEventListener(type, stop);
    };
    const move = (hit: HTMLElement) => {
        const distance = distanceFromMiddle(list, hit, insets);
        // With distance 0 this still ends the row scroll in progress, which would carry the hit away.
        list.scroll({ top: list.scrollTop + distance, behavior: distance && smooth ? 'smooth' : 'auto' });
        revealSideways(list, hit);
    };
    const step = () => {
        const now = performance.now();
        const row = list.querySelector<HTMLElement>('[data-lmc-search-match="active"]');
        const hit = row?.querySelector<HTMLElement>('[data-lmc-search-hit="active"]');
        if (row) rowSeenAt ??= now;
        if (now - start > FIND_ROW_MS || (!hit && rowSeenAt !== null && now - rowSeenAt > FIND_HIT_MS)) return stop();
        if (!row) {
            stalled = list.scrollTop === lastScroll ? stalled + 1 : 0;
            lastScroll = list.scrollTop;
            if (stalled >= STALLED_FRAMES) {
                stalled = 0;
                scrollToRow();
            }
        }
        if (hit) {
            const top = hit.getBoundingClientRect().top;
            if (lastTop === null) {
                move(hit);
            } else if (Math.abs(top - lastTop) < 0.5) {
                settled++;
            } else {
                settled = 0;
            }
            lastTop = top;
            if (settled >= SETTLED_FRAMES) {
                // Rows laid out on the way have their real height now, which can shift the target.
                if (distanceFromMiddle(list, hit, insets) === 0 || corrections >= MAX_CORRECTIONS) return stop();
                corrections++;
                settled = 0;
                move(hit);
            }
        }
        frame = requestAnimationFrame(step);
    };
    // The reader takes over as soon as they scroll.
    for (const type of ['wheel', 'touchstart', 'pointerdown'] as const) list.addEventListener(type, stop, { passive: true });
    frame = requestAnimationFrame(step);
    return stop;
}

/** Runs after each change of the active match. `target` is null when there is none. */
export function useSearchHitCentering(
    getList: () => HTMLElement | null | undefined,
    target: { id: string; index: number; query: string } | null,
    insets: Insets,
    scrollToRow: (index: number) => void,
): void {
    const latest = React.useRef({ getList, insets, scrollToRow });
    latest.current = { getList, insets, scrollToRow };
    const id = target?.id;
    const index = target?.index;
    const query = target?.query;
    React.useEffect(() => {
        if (Platform.OS !== 'web' || !id || index === undefined || !query) return;
        const list = latest.current.getList();
        return list ? centerSearchHit(list, latest.current.insets, () => latest.current.scrollToRow(index)) : undefined;
    }, [id, index, query]);
}
