// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let motion = 'full';
vi.mock('@/hooks/usePaneMotion', () => ({ currentMotion: () => motion }));
vi.mock('@/sync/personalization', () => ({ motionDuration: (m: string, ms: number) => (m === 'off' ? 0 : ms) }));
vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    View: React.forwardRef(({ style, testID, dataSet: _data, pointerEvents: _events, ...props }: any, ref: any) =>
        React.createElement('div', { ...props, ref, 'data-testid': testID, style: Object.assign({}, ...[style].flat(9).filter(Boolean)) })),
}));
import { SlidingThumb } from './SlidingThumb';

type Fake = { from: number; to: number; duration: number; frames: any[]; playState: string; cancel: () => void };
let played: Fake[] = [];
/** Where the running animation has taken the thumb. */
let reached = 0;
const running = () => played.filter((animation) => animation.playState === 'running');
let root: Root;
const show = (box: { x: number; width: number } | null, armed = true) => act(() => root.render(React.createElement(SlidingThumb, { testID: 'thumb', style: null, state: { box, armed, segmentProps: () => ({}) as any } })));
const A = { x: 4, width: 80 }, B = { x: 88, width: 248 }, C = { x: 340, width: 248 };

beforeEach(() => {
    motion = 'full'; played = [];
    root = createRoot(document.body.appendChild(document.createElement('div')));
    const px = (frame: any) => parseFloat(frame.transform.slice('translate3d('.length));
    HTMLElement.prototype.animate = function (frames: any, options: any) {
        const animation: Fake = { from: px(frames[0]), to: px(frames[1]), duration: options.duration, frames, playState: 'running', cancel() { this.playState = 'idle'; } };
        played.push(animation);
        return animation as any;
    };
    const computed = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((node) => (running().length > 0 ? { transform: `matrix(1, 0, 0, 1, ${reached}, 0)` } as CSSStyleDeclaration : computed(node)));
});
afterEach(() => { act(() => root.unmount()); vi.restoreAllMocks(); document.body.innerHTML = ''; });

it('goes on from where it is when a third choice comes while it is under way', () => {
    show(A); show(B);
    expect(running()).toMatchObject([{ from: 4, to: 88 }]);
    reached = 71.5;
    show(C);
    // The same width as B, which used to leave the first animation in charge until it ran out.
    expect(running()).toMatchObject([{ from: 71.5, to: 340, duration: 200 }]);
    expect(played[0].playState).toBe('idle');
});

it('moves by translation alone and has no stylesheet transition under it', () => {
    show(A); show(B);
    for (const frame of played[0].frames) { expect(Object.keys(frame)).toEqual(['transform']); expect(frame.transform).not.toContain('scale'); }
    const thumb = document.querySelector<HTMLElement>('[data-testid="thumb"]')!;
    expect(thumb.style.transition).toMatch(/^none/);
    expect(thumb.style.width).toBe('248px');
});

it('keeps its right end when it grows towards the left, so it stays inside the strip', () => {
    show({ x: 340, width: 80 }); show({ x: 4, width: 332 });
    expect(running()).toMatchObject([{ from: 88, to: 4 }]);
});

it('leaves no animation behind: same place, a resize, motion off, nothing chosen, unmounted', () => {
    show(A); show(B);
    reached = 88; show({ x: 88, width: 300 });
    expect(running()).toEqual([]);
    show(C); motion = 'off'; show(A);
    expect(running()).toEqual([]);
    motion = 'full'; show(B); show(null);
    expect(running()).toEqual([]);
    show(A); show(B); expect(running()).toHaveLength(1);
    act(() => root.unmount());
    expect(running()).toEqual([]);
    root = createRoot(document.body);
});

it('stops at once when motion is switched off on the way, by the setting or by the system', async () => {
    const listeners = new Set<() => void>();
    let reduced = false;
    window.matchMedia = (() => ({ get matches() { return reduced; }, addEventListener: (_: string, listen: () => void) => listeners.add(listen), removeEventListener: (_: string, listen: () => void) => listeners.delete(listen) })) as any;
    show(A); show(B);
    expect(running()).toHaveLength(1);
    document.documentElement.dataset.lmcMotion = 'off';
    await Promise.resolve();
    expect(running()).toEqual([]);
    delete document.documentElement.dataset.lmcMotion;
    show(C);
    expect(running()).toHaveLength(1);
    reduced = true;
    listeners.forEach((listen) => listen());
    expect(running()).toEqual([]);
    expect(listeners.size).toBe(0);
    delete (window as any).matchMedia;
});
