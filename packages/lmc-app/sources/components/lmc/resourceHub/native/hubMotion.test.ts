// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'div' }));
vi.mock('../../briefings/loungeMotion', () => ({ motionAllowed: () => document.documentElement.dataset.lmcMotion !== 'off' }));

import { HUB_CSS, HUB_EXIT_MS, useHubExit } from './hubMotion';

let exit: ReturnType<typeof useHubExit>;
const open = (onClose: () => void) => {
    const root = createRoot(document.createElement('div'));
    const Layer = () => { exit = useHubExit(onClose); return null; };
    act(() => root.render(React.createElement(Layer)));
    return root;
};

beforeEach(() => { (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); delete document.documentElement.dataset.lmcMotion; });

it('plays the way out before the layer goes, once, however often it is asked', () => {
    const close = vi.fn();
    open(close);
    act(() => { exit.leave(); exit.leave(); });
    expect([exit.leaving, close.mock.calls.length]).toEqual([true, 0]);
    act(() => { vi.advanceTimersByTime(HUB_EXIT_MS * 2); });
    expect(close).toHaveBeenCalledOnce();
});

it('closes at once with motion off, and never after the layer is already gone', () => {
    const close = vi.fn();
    const root = open(close);
    act(() => exit.leave());
    act(() => root.unmount());
    act(() => { vi.advanceTimersByTime(HUB_EXIT_MS * 2); });
    expect(close).not.toHaveBeenCalled();
    document.documentElement.dataset.lmcMotion = 'off';
    open(close);
    act(() => exit.leave());
    expect([exit.leaving, close.mock.calls.length]).toEqual([false, 1]);
});

it('moves only transforms and opacity on the way out, and only fades when motion is gentle', () => {
    const frames = [...HUB_CSS.matchAll(/@keyframes lmc-hub-[\w-]+-out\{to\{([^}]*)\}\}/g)].map((match) => match[1]);
    expect(frames).toHaveLength(4);
    for (const frame of frames) expect(frame.split(';').every((rule) => /^(opacity|transform):/.test(rule)), frame).toBe(true);
    // The board leans only when everything may move.
    expect(HUB_CSS).toMatch(/html:is\(\[data-lmc-motion="gentle"\],\[data-lmc-motion="off"\]\) :is\(\[data-lmc-hub-board\][^}]*\{transform:none\}/);
    expect(HUB_CSS).toMatch(/prefers-reduced-motion:reduce\)[^\n]*data-lmc-hub-board\][^\n]*transform:none!important/);
    expect(HUB_CSS).toMatch(/data-lmc-motion="gentle"\] \[data-lmc-hub-leaving\][^\n]*animation-name:lmc-hub-fade-out/);
});
