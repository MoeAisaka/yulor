import { describe, expect, it, vi } from 'vitest';
import { attachOverlayTouchLock, overlayPanShouldBlock } from './webOverlayTouchLock';

describe('overlayPanShouldBlock', () => {
    it('cancels every drag on something that does not scroll', () => {
        expect(overlayPanShouldBlock(12, null)).toBe(true);
        expect(overlayPanShouldBlock(-12, null)).toBe(true);
        // A scroll container whose content fits has nowhere to go either.
        expect(overlayPanShouldBlock(-12, { scrollTop: 0, scrollHeight: 300, clientHeight: 300 })).toBe(true);
    });

    it('lets a list scroll while it has room, and cancels at the end it has reached', () => {
        const middle = { scrollTop: 120, scrollHeight: 900, clientHeight: 400 };
        expect(overlayPanShouldBlock(20, middle)).toBe(false);
        expect(overlayPanShouldBlock(-20, middle)).toBe(false);
        const top = { ...middle, scrollTop: 0 };
        expect(overlayPanShouldBlock(20, top)).toBe(true);     // pulling down at the top would drag the page
        expect(overlayPanShouldBlock(-20, top)).toBe(false);
        const bottom = { ...middle, scrollTop: 500 };
        expect(overlayPanShouldBlock(-20, bottom)).toBe(true); // pushing up at the bottom would drag the page
        expect(overlayPanShouldBlock(20, bottom)).toBe(false);
    });
});

describe('attachOverlayTouchLock', () => {
    function setup() {
        const listeners = new Map<string, { listener: (event: any) => void; options: any }>();
        const root: any = {
            addEventListener: (type: string, listener: (event: any) => void, options: any) => listeners.set(type, { listener, options }),
            removeEventListener: (type: string) => listeners.delete(type),
        };
        const list: any = { scrollTop: 0, scrollHeight: 900, clientHeight: 400, parentElement: root, overflow: 'auto' };
        const row: any = { scrollTop: 0, scrollHeight: 40, clientHeight: 40, parentElement: list, overflow: 'visible' };
        const backdrop: any = { scrollTop: 0, scrollHeight: 800, clientHeight: 800, parentElement: root, overflow: 'visible' };
        const detach = attachOverlayTouchLock(root, (element: any) => element.overflow);
        const drag = (target: any, fromY: number, toY: number, extra: Record<string, unknown> = {}) => {
            const preventDefault = vi.fn();
            listeners.get('touchstart')!.listener({ target, touches: [{ clientY: fromY }], preventDefault: vi.fn() });
            listeners.get('touchmove')!.listener({ target, touches: [{ clientY: toY }], cancelable: true, preventDefault, ...extra });
            return preventDefault.mock.calls.length > 0;
        };
        return { listeners, list, row, backdrop, detach, drag };
    }

    it('listens for moves in a way the browser lets it cancel', () => {
        const f = setup();
        expect(f.listeners.get('touchmove')!.options).toEqual({ passive: false });
        expect(f.listeners.get('touchstart')!.options).toEqual({ passive: true });
        f.detach();
        expect(f.listeners.size).toBe(0);
    });

    it('cancels a drag on the backdrop and leaves a list with room alone', () => {
        const f = setup();
        expect(f.drag(f.backdrop, 300, 340)).toBe(true);
        expect(f.drag(f.backdrop, 300, 260)).toBe(true);
        // Inside the list: pushing up scrolls it; pulling down at its top would move the page.
        expect(f.drag(f.row, 300, 260)).toBe(false);
        expect(f.drag(f.row, 300, 340)).toBe(true);
        f.list.scrollTop = 200;
        expect(f.drag(f.row, 300, 340)).toBe(false);
        f.list.scrollTop = 500;
        expect(f.drag(f.row, 300, 260)).toBe(true);
    });

    it('stays out of pinches, moves the browser already owns, and text fields', () => {
        const f = setup();
        const preventDefault = vi.fn();
        f.listeners.get('touchstart')!.listener({ target: f.backdrop, touches: [{ clientY: 300 }] });
        f.listeners.get('touchmove')!.listener({ target: f.backdrop, touches: [{ clientY: 320 }, { clientY: 500 }], cancelable: true, preventDefault });
        expect(preventDefault).not.toHaveBeenCalled();
        expect(f.drag(f.backdrop, 300, 340, { cancelable: false })).toBe(false);
        const field: any = { tagName: 'INPUT', scrollTop: 0, scrollHeight: 20, clientHeight: 20, parentElement: f.backdrop, overflow: 'visible' };
        expect(f.drag(field, 300, 340)).toBe(false);
    });
});
