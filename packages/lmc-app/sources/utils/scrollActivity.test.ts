import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCROLL_ACTIVITY_MS, trackScrollActivity } from './scrollActivity';

function element() {
    const attributes = new Map<string, string>();
    return {
        attributes,
        setAttribute: vi.fn((name: string, value: string) => { attributes.set(name, value); }),
        removeAttribute: vi.fn((name: string) => { attributes.delete(name); }),
    };
}

describe('trackScrollActivity', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('marks only the element that scrolls, until shortly after its last scroll event', () => {
        const target = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
        const stop = trackScrollActivity(target);
        const [type, listener, options] = target.addEventListener.mock.calls[0];
        expect([type, options]).toEqual(['scroll', { capture: true, passive: true }]);
        const list = element(), pane = element();
        const scrolling = (el: ReturnType<typeof element>) => el.attributes.get('data-lmc-scrolling') === 'true';

        listener({ target: list });
        vi.advanceTimersByTime(SCROLL_ACTIVITY_MS - 100);
        listener({ target: list });
        listener({ target: pane });
        vi.advanceTimersByTime(SCROLL_ACTIVITY_MS - 1);
        expect([scrolling(list), scrolling(pane)]).toEqual([true, true]);
        // One write per burst, not one per frame.
        expect(list.setAttribute).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1);
        expect([scrolling(list), scrolling(pane)]).toEqual([false, false]);

        listener({ target: list });
        expect(scrolling(list)).toBe(true);
        // The page itself scrolls as `document`, which takes no attributes.
        expect(() => listener({ target: {} })).not.toThrow();
        stop();
        expect(target.removeEventListener).toHaveBeenCalledWith('scroll', listener, options);
        expect(scrolling(list)).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });
});
