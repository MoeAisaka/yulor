// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLIP_MAX_ROWS, captureRowPositions, playListSwap, playRowMove } from './sessionListMotion';

describe('session list motion', () => {
    let list: HTMLElement;
    const animate = vi.fn();
    const ROW = 40;
    const viewport = () => ({ getBoundingClientRect: () => ({ top: 0, bottom: 2400 }) }) as unknown as HTMLElement;
    const order = (ids: string[]) => {
        for (const id of ids) {
            const row = list.querySelector<HTMLElement>(`[data-lmc-session-row="${id}"]`) ?? Object.assign(document.createElement('div'));
            row.dataset.lmcSessionRow = id;
            row.animate = (...args: unknown[]) => animate(id, ...args);
            row.getBoundingClientRect = () => ({ top: Array.from(list.children).indexOf(row) * ROW, height: ROW }) as DOMRect;
            list.appendChild(row);
        }
    };

    beforeEach(() => { animate.mockReset(); list = document.createElement('div'); document.body.appendChild(list); });
    afterEach(() => { list.remove(); document.documentElement.removeAttribute('data-lmc-motion'); vi.unstubAllGlobals(); });

    it('slides only the rows that changed place, by exactly how far they moved', () => {
        order(['a', 'b', 'c']);
        const before = captureRowPositions(list, viewport());
        list.prepend(list.querySelector('[data-lmc-session-row="c"]')!);
        expect(playRowMove(list, before)).toBe(3);
        const moved = Object.fromEntries(animate.mock.calls.map(([id, frames]) => [id, frames[0].transform]));
        expect(moved).toEqual({ c: 'translate3d(0, 80px, 0)', a: 'translate3d(0, -40px, 0)', b: 'translate3d(0, -40px, 0)' });
        expect(animate.mock.calls[0][2]).toEqual({ duration: 200, easing: 'cubic-bezier(.16, 1, .3, 1)' });

        animate.mockReset();
        expect(playRowMove(list, captureRowPositions(list, viewport()))).toBe(0);
        expect(playRowMove(list, null)).toBe(0);
        expect(animate).not.toHaveBeenCalled();
    });

    it('looks at no more than forty visible rows', () => {
        order(Array.from({ length: 100 }, (_, i) => `s${i}`));
        expect(captureRowPositions(list, viewport())!.size).toBe(FLIP_MAX_ROWS);
        const small = { getBoundingClientRect: () => ({ top: 200, bottom: 400 }) } as unknown as HTMLElement;
        expect([...captureRowPositions(list, small)!.keys()]).toEqual(['s5', 's6', 's7', 's8', 's9']);
    });

    it('replays the swap on every filter change and cleans up after itself', () => {
        playListSwap(list);
        expect(list.getAttribute('data-yulor-list-swap')).toBe('true');
        list.dispatchEvent(new Event('animationend'));
        expect(list.hasAttribute('data-yulor-list-swap')).toBe(false);
    });

    it.each(['setting', 'system'])('does nothing when motion is off (%s)', (source) => {
        if (source === 'setting') document.documentElement.setAttribute('data-lmc-motion', 'off');
        else vi.stubGlobal('matchMedia', () => ({ matches: true }));
        order(['a', 'b']);
        expect(captureRowPositions(list, viewport())).toBeNull();
        expect(playRowMove(list, new Map([['a', 500]]))).toBe(0);
        playListSwap(list);
        expect(list.hasAttribute('data-yulor-list-swap')).toBe(false);
    });
});
