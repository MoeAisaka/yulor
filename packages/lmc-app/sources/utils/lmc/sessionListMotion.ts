/** Rows the reader can see move; everything further away just changes place. */
export const FLIP_MAX_ROWS = 40;
const FLIP_MS = 200;
const FLIP_EASING = 'cubic-bezier(.16, 1, .3, 1)';
const ROW = '[data-lmc-session-row]';

export type RowPositions = Map<string, number>;

export function motionIsOff(): boolean {
    return document.documentElement.dataset.lmcMotion === 'off'
        || Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

/** Calls `stop` as soon as motion is switched off, here or by the system. Returns how to stop watching. */
export function watchMotionOff(stop: () => void): () => void {
    const check = () => { if (motionIsOff()) stop(); };
    const system = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const setting = new MutationObserver(check);
    setting.observe(document.documentElement, { attributes: true, attributeFilter: ['data-lmc-motion'] });
    system?.addEventListener?.('change', check);
    return () => { setting.disconnect(); system?.removeEventListener?.('change', check); };
}

const rowsIn = (list: HTMLElement) => Array.from(list.querySelectorAll<HTMLElement>(ROW));

/** Where the rows are just before a new order is committed. */
export function captureRowPositions(list: HTMLElement | null, viewport: HTMLElement | null): RowPositions | null {
    if (!list || motionIsOff()) return null;
    const view = (viewport ?? list).getBoundingClientRect();
    const seen: RowPositions = new Map();
    for (const row of rowsIn(list)) {
        const { top, height } = row.getBoundingClientRect();
        if (height > 0 && top < view.bottom && top + height > view.top) seen.set(row.dataset.lmcSessionRow!, top);
        if (seen.size >= FLIP_MAX_ROWS) break;
    }
    return seen;
}

/** Slides each captured row from where it was to where it now is. Transform only, so nothing is laid out again. */
export function playRowMove(list: HTMLElement | null, before: RowPositions | null): number {
    if (!list || !before?.size || motionIsOff()) return 0;
    const moves: Array<[HTMLElement, number]> = [];
    for (const row of rowsIn(list)) {
        const from = before.get(row.dataset.lmcSessionRow!);
        if (from === undefined || typeof row.animate !== 'function') continue;
        const dy = from - row.getBoundingClientRect().top;
        if (Math.abs(dy) >= 1) moves.push([row, dy]);
    }
    // All reads are done before the first write.
    for (const [row, dy] of moves) {
        row.animate([{ transform: `translate3d(0, ${dy}px, 0)` }, { transform: 'translate3d(0, 0, 0)' }], { duration: FLIP_MS, easing: FLIP_EASING });
    }
    return moves.length;
}

/** Replays the swap animation in place; remounting the list would drop its folded sections. */
export function playListSwap(list: HTMLElement | null): void {
    if (!list || motionIsOff()) return;
    list.removeAttribute('data-yulor-list-swap');
    void list.offsetWidth;
    list.setAttribute('data-yulor-list-swap', 'true');
    list.addEventListener('animationend', (event) => { if (event.target === list) list.removeAttribute('data-yulor-list-swap'); }, { once: true });
}
