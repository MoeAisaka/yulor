// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
import { centerSearchHit } from './useSearchHitCentering';

const INSETS = { top: 100, bottom: 100 };
let frames: FrameRequestCallback[] = [];
let now = 0;
let list: HTMLElement;
let scroll: ReturnType<typeof vi.fn>;
let scrollToRow: ReturnType<typeof vi.fn<() => void>>;
let reduced = false;
/** Where the hit is on screen at scrollTop 0; the list is inverted, so scrolling up in value moves it down. */
let hitTop = 0;

const tick = (count = 1) => { for (let i = 0; i < count; i++) { now += 16; const due = frames; frames = []; due.forEach((run) => run(now)); } };
const rect = (top: number, height: number) => ({ top, height, bottom: top + height, left: 0, right: 100, width: 100 }) as DOMRect;
const addHit = () => {
    list.innerHTML = '<div data-lmc-search-match="active"><span data-lmc-search-hit="active">key</span><span data-lmc-search-hit="active">key</span></div>';
    list.querySelector<HTMLElement>('[data-lmc-search-hit]')!.getBoundingClientRect = () => rect(hitTop + list.scrollTop, 20);
};

beforeEach(() => {
    frames = []; now = 0; reduced = false; hitTop = 0;
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
    vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
    vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    list = document.createElement('div');
    Object.defineProperty(list, 'clientHeight', { value: 800 });
    list.getBoundingClientRect = () => rect(0, 800);
    scroll = vi.fn(({ top }: ScrollToOptions) => { list.scrollTop = top!; });
    list.scroll = scroll as any;
    // react-native-web puts its own scrollTo here, which ignores `top`.
    list.scrollTo = () => { throw new Error('not the DOM method'); };
    scrollToRow = vi.fn();
    document.body.appendChild(list);
});
afterEach(() => { list.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('centerSearchHit', () => {
    it('brings an off-screen keyword to the middle of the uncovered area, once', () => {
        hitTop = -1510;
        addHit();
        centerSearchHit(list, INSETS, scrollToRow);
        tick(20);
        expect(scroll.mock.calls).toEqual([[{ top: 1900, behavior: 'smooth' }]]);
        expect(list.querySelector('[data-lmc-search-hit]')!.getBoundingClientRect().top + 10).toBe(400);
        expect(frames).toHaveLength(0);
    });

    it('stays put when the keyword is already comfortably in view', () => {
        hitTop = 350;
        addHit();
        centerSearchHit(list, INSETS, scrollToRow);
        tick(20);
        // The one call ends the row scroll in progress; it goes nowhere.
        expect(scroll.mock.calls).toEqual([[{ top: 0, behavior: 'auto' }]]);
    });

    it('does not animate for readers who asked for less motion', () => {
        reduced = true;
        hitTop = -500;
        addHit();
        centerSearchHit(list, INSETS, scrollToRow);
        tick();
        expect(scroll.mock.calls[0][0].behavior).toBe('auto');
    });

    it('waits for a far row, and corrects once more if the layout shifts under it', () => {
        centerSearchHit(list, INSETS, scrollToRow);
        tick(60);
        expect(scroll).not.toHaveBeenCalled();
        // The list stands still without the row, so it is asked again, but not on every frame.
        expect(scrollToRow).toHaveBeenCalledTimes(10);
        hitTop = -500;
        addHit();
        tick(2);
        hitTop -= 700;
        tick(20);
        expect(scroll).toHaveBeenCalledTimes(2);
        expect(scrollToRow).toHaveBeenCalledTimes(10);
        expect(frames).toHaveLength(0);
    });

    it('gives up when the row has no mark, or never appears', () => {
        list.innerHTML = '<div data-lmc-search-match="active">folded</div>';
        centerSearchHit(list, INSETS, scrollToRow);
        tick(25);
        expect(frames).toHaveLength(0);
        list.innerHTML = '';
        centerSearchHit(list, INSETS, scrollToRow);
        tick(320);
        expect(frames).toHaveLength(0);
        expect(scroll).not.toHaveBeenCalled();
    });

    it('stops when cancelled or when the reader scrolls', () => {
        centerSearchHit(list, INSETS, scrollToRow)();
        expect(frames).toHaveLength(0);
        centerSearchHit(list, INSETS, scrollToRow);
        list.dispatchEvent(new Event('wheel'));
        addHit();
        tick(5);
        expect(scroll).not.toHaveBeenCalled();
    });
});
