/** How long a scrollbar stays visible after the last scroll event. */
export const SCROLL_ACTIVITY_MS = 800;

/**
 * Marks whichever element is scrolling with `data-lmc-scrolling="true"` so
 * theme.css can reveal its scrollbar. One capturing passive listener serves the
 * whole page: scroll events do not bubble, but they can be captured.
 */
export function trackScrollActivity(target: Pick<Document, 'addEventListener' | 'removeEventListener'> = document): () => void {
    const timers = new Map<HTMLElement, ReturnType<typeof setTimeout>>();
    const onScroll = (event: Event) => {
        const element = event.target as HTMLElement | null;
        // The page itself reports the document, which has no attributes.
        if (!element || typeof element.setAttribute !== 'function') return;
        const pending = timers.get(element);
        if (pending === undefined) element.setAttribute('data-lmc-scrolling', 'true');
        else clearTimeout(pending);
        timers.set(element, setTimeout(() => {
            timers.delete(element);
            element.removeAttribute('data-lmc-scrolling');
        }, SCROLL_ACTIVITY_MS));
    };
    const options = { capture: true, passive: true } as const;
    target.addEventListener('scroll', onScroll, options);
    return () => {
        target.removeEventListener('scroll', onScroll, options);
        for (const [element, handle] of timers) {
            clearTimeout(handle);
            element.removeAttribute('data-lmc-scrolling');
        }
        timers.clear();
    };
}

/**
 * Width the engine actually reserves for a `scrollbar-gutter: stable` auto
 * scroller: 0 on overlay-scrollbar engines (iOS Safari, macOS overlay) and the
 * styled lane width (e.g. 6px) on classic/Chromium engines. Probing with
 * `overflow: scroll` would over-report on iOS WebKit even when `overflow-y: auto`
 * reserves no gutter.
 */
export function measureScrollbarLane(): number {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;top:-999px;width:60px;height:60px;overflow-y:auto;scrollbar-gutter:stable;visibility:hidden';
    document.body.appendChild(probe);
    const lane = probe.offsetWidth - probe.clientWidth;
    probe.remove();
    return lane;
}
