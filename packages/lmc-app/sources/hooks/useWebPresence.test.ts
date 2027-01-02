// @vitest-environment jsdom
import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let motion = 'full';
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('@/hooks/usePaneMotion', () => ({ currentMotion: () => motion }));
vi.mock('@/sync/personalization', () => ({ motionDuration: (m: string, ms: number) => (m === 'off' ? 0 : ms) }));

let seen: { mounted: boolean; shown: boolean }[] = [];
let useWebPresence: typeof import('./useWebPresence').useWebPresence;
const node = { current: { getBoundingClientRect: vi.fn() } };
const Probe = ({ open }: { open: boolean }) => { const { mounted, shown } = useWebPresence(open, node, 260, 220); seen.push({ mounted, shown }); return null; };
beforeEach(async () => { vi.useFakeTimers(); seen = []; motion = 'full'; ({ useWebPresence } = await import('./useWebPresence')); });
afterEach(() => vi.useRealTimers());

it('lays the closed panel out before it opens, and keeps it until it has left', () => {
    let tree: any;
    act(() => { tree = create(React.createElement(Probe, { open: false })); });
    expect(seen.at(-1)).toEqual({ mounted: false, shown: false });
    act(() => tree.update(React.createElement(Probe, { open: true })));
    expect(seen).toContainEqual({ mounted: true, shown: false });
    expect(node.current.getBoundingClientRect).toHaveBeenCalled();
    expect(seen.at(-1)).toEqual({ mounted: true, shown: true });
    act(() => tree.update(React.createElement(Probe, { open: false })));
    expect(seen.at(-1)).toEqual({ mounted: true, shown: false });
    act(() => { vi.advanceTimersByTime(219); });
    expect(seen.at(-1)!.mounted).toBe(true);
    act(() => { vi.advanceTimersByTime(1); });
    expect(seen.at(-1)!.mounted).toBe(false);
});

it('stays when it is opened again on its way out', () => {
    let tree: any;
    act(() => { tree = create(React.createElement(Probe, { open: true })); });
    act(() => tree.update(React.createElement(Probe, { open: false })));
    act(() => { vi.advanceTimersByTime(100); });
    act(() => tree.update(React.createElement(Probe, { open: true })));
    act(() => { vi.advanceTimersByTime(500); });
    expect(seen.at(-1)).toEqual({ mounted: true, shown: true });
});
