// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const motionState = vi.hoisted(() => ({ current: 'full' as 'full' | 'gentle' | 'off' }));
const resizeCallbacks = vi.hoisted(() => ({ list: [] as Array<() => void> }));

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (map: Record<string, any>) => map.web ?? map.default },
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { surface: '#fff', surfaceHigh: '#eee', text: '#111' } } }),
}));
vi.mock('react-native-reanimated', () => ({
    default: { View: 'div' },
    Easing: { out: (x: any) => x, cubic: (x: any) => x },
    ReduceMotion: { System: 'system' },
    useAnimatedStyle: (fn: () => any) => fn(),
    useDerivedValue: (fn: () => any) => ({ value: fn() }),
    withTiming: (v: any) => v,
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'button' }));
vi.mock('@/components/StyledText', () => ({ Text: 'span' }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({
    usePersonalizationMotion: () => motionState.current,
}));

import { StableTabPanels } from './SegmentedTabs';

function stubOffsetHeight(el: HTMLElement, value: number) {
    Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => value });
}

describe('StableTabPanels fitContent DOM height behavior', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        motionState.current = 'full';
        resizeCallbacks.list = [];
        vi.useFakeTimers();
        vi.stubGlobal('ResizeObserver', class {
            cb: () => void;
            constructor(cb: () => void) {
                this.cb = cb;
                resizeCallbacks.list.push(cb);
            }
            observe() {}
            disconnect() {}
        });
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    });

    afterEach(() => {
        act(() => { root.unmount(); });
        host.remove();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('never locks inline height or transition on same-tab inner ResizeObserver growth, while animating height on real tab switches and releasing on transitionend', () => {
        const onHeightCommit = vi.fn();
        const renderPanels = (selected: 'ai' | 'traffic') => React.createElement(StableTabPanels, {
            testID: 'quota-tab-panels',
            idPrefix: 'quota',
            selected,
            fitContent: true,
            onHeightCommit,
            items: [
                { value: 'ai', children: React.createElement('div', { 'data-testid': 'ai-body' }, 'AI') },
                { value: 'traffic', children: React.createElement('div', { 'data-testid': 'traffic-body' }, 'Traffic') },
            ],
        });

        act(() => { root.render(renderPanels('ai')); });
        // Arm transitionReady past initial mount
        act(() => { vi.advanceTimersByTime(60); });

        const container = host.querySelector('[data-testid="quota-tab-panels"]') as HTMLDivElement;
        const aiPanel = host.querySelector('#quota-panel-ai') as HTMLDivElement;
        const trafficPanel = host.querySelector('#quota-panel-traffic') as HTMLDivElement;
        stubOffsetHeight(aiPanel, 180);
        stubOffsetHeight(trafficPanel, 340);

        // Simulate inner SmoothCollapsible expanding inside the active AI tab (180 -> 300)
        act(() => {
            for (const cb of resizeCallbacks.list) cb();
        });
        expect(onHeightCommit).toHaveBeenLastCalledWith(180);
        stubOffsetHeight(aiPanel, 300);
        act(() => {
            for (const cb of resizeCallbacks.list) cb();
        });
        expect(onHeightCommit).toHaveBeenLastCalledWith(300);
        // Same-tab resize MUST NOT lock container.style.height or arm a height CSS transition
        expect(container.style.height).toBe('');
        expect(container.style.transition).toBe('');

        // Now switch from AI tab (300px) to Traffic tab (340px)
        act(() => { root.render(renderPanels('traffic')); });
        expect(container.style.transition).toContain('height 220ms');
        expect(container.style.height).toBe('340px');
        expect(onHeightCommit).toHaveBeenLastCalledWith(340);

        // Once height transition finishes, container releases back to native auto-height
        const ev = new Event('transitionend');
        Object.defineProperty(ev, 'propertyName', { value: 'height' });
        act(() => { container.dispatchEvent(ev); });
        expect(container.style.height).toBe('');
        expect(container.style.transition).toBe('');
    });

    it('never locks inline height when motion is off', () => {
        motionState.current = 'off';
        const renderPanels = (selected: 'ai' | 'traffic') => React.createElement(StableTabPanels, {
            testID: 'quota-tab-panels',
            idPrefix: 'quota',
            selected,
            fitContent: true,
            items: [
                { value: 'ai', children: React.createElement('div', {}, 'AI') },
                { value: 'traffic', children: React.createElement('div', {}, 'Traffic') },
            ],
        });
        act(() => { root.render(renderPanels('ai')); });
        act(() => { vi.advanceTimersByTime(60); });
        const container = host.querySelector('[data-testid="quota-tab-panels"]') as HTMLDivElement;
        stubOffsetHeight(host.querySelector('#quota-panel-ai') as HTMLDivElement, 180);
        stubOffsetHeight(host.querySelector('#quota-panel-traffic') as HTMLDivElement, 340);
        act(() => { for (const cb of resizeCallbacks.list) cb(); });
        act(() => { root.render(renderPanels('traffic')); });
        expect(container.style.height).toBe('');
        expect(container.style.transition).toBe('');
    });
});
