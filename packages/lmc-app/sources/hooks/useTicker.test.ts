import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useElapsedTime } from './useElapsedTime';
import { subscribeTicker, usePageVisible, useTicker } from './useTicker';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const START = 1_790_000_000_000;

describe('useTicker', () => {
    const page = { hidden: false, listeners: new Set<() => void>() };
    const setHidden = (hidden: boolean) => {
        page.hidden = hidden;
        for (const listener of [...page.listeners]) listener();
    };

    beforeEach(() => {
        page.hidden = false;
        page.listeners.clear();
        vi.useFakeTimers();
        vi.setSystemTime(START);
        vi.stubGlobal('document', {
            get hidden() { return page.hidden; },
            addEventListener: (_: string, fn: () => void) => page.listeners.add(fn),
            removeEventListener: (_: string, fn: () => void) => page.listeners.delete(fn),
        });
    });
    afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

    it('shares one timer between subscribers of the same cadence and cleans up after the last', () => {
        const a = vi.fn(), b = vi.fn(), slow = vi.fn();
        const stops = [subscribeTicker(1000, a), subscribeTicker(1000, b), subscribeTicker(5000, slow)];
        expect(vi.getTimerCount()).toBe(2);
        expect(page.listeners.size).toBe(1);
        vi.advanceTimersByTime(5000);
        expect([a, b, slow].map((fn) => fn.mock.calls.length)).toEqual([5, 5, 1]);

        stops[0]();
        expect(vi.getTimerCount()).toBe(2);
        stops[1](); stops[2]();
        expect(vi.getTimerCount()).toBe(0);
        expect(page.listeners.size).toBe(0);
    });

    it('holds no timer while hidden, then snaps to the right time the moment the page returns', async () => {
        const renders = vi.fn();
        const Clock = () => { renders(); return React.createElement('span', {}, useElapsedTime(START)); };
        const read = (tree: any) => tree.root.findByType('span').props.children;
        let tree: any;
        await act(async () => { tree = create(React.createElement(Clock)); });
        await act(async () => { vi.advanceTimersByTime(2000); });
        expect(read(tree)).toBe(2);

        await act(async () => setHidden(true));
        expect(vi.getTimerCount()).toBe(0);
        const before = renders.mock.calls.length;
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(renders.mock.calls.length).toBe(before);

        await act(async () => setHidden(false));
        expect(read(tree)).toBe(62);
        expect(vi.getTimerCount()).toBe(1);
        await act(async () => { vi.advanceTimersByTime(1000); });
        expect(read(tree)).toBe(63);
        await act(async () => tree.unmount());
        expect(vi.getTimerCount()).toBe(0);
    });

    it('does not start a timer for something mounted in a hidden tab until it is shown', () => {
        page.hidden = true;
        const tick = vi.fn();
        const stop = subscribeTicker(1000, tick);
        expect(vi.getTimerCount()).toBe(0);
        setHidden(false);
        expect(tick).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1000);
        expect(tick).toHaveBeenCalledTimes(2);
        stop();
    });

    it('stands still for null and reports page visibility', async () => {
        let seen: any;
        const Probe = ({ every }: { every: number | null }) => { seen = { now: useTicker(every), visible: usePageVisible() }; return null; };
        let tree: any;
        await act(async () => { tree = create(React.createElement(Probe, { every: null })); });
        expect(vi.getTimerCount()).toBe(0);
        await act(async () => setHidden(true));
        expect(seen.visible).toBe(false);
        await act(async () => { setHidden(false); vi.advanceTimersByTime(3000); });
        expect(seen).toEqual({ now: START, visible: true });
        await act(async () => { tree.update(React.createElement(Probe, { every: 1000 })); });
        expect(seen.now).toBe(START + 3000);
        await act(async () => tree.unmount());
        expect(page.listeners.size).toBe(0);
    });
});
