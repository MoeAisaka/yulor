// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    Pressable: React.forwardRef(function MockPressable(props: any, ref: any) {
        const {
            children,
            onPressIn,
            onPressOut,
            onPointerEnter,
            onPointerLeave,
            onFocus,
            onBlur,
            title,
            testID,
            accessibilityLabel,
            dataSet,
        } = props;
        const dataAttrs: Record<string, string> = {};
        if (dataSet) {
            for (const [k, v] of Object.entries(dataSet)) {
                if (v !== undefined) dataAttrs[`data-${k}`] = String(v);
            }
        }
        return React.createElement(
            'button',
            {
                ref,
                type: 'button',
                'data-testid': testID,
                'aria-label': accessibilityLabel,
                title,
                onMouseDown: onPressIn,
                onMouseUp: onPressOut,
                onPointerEnter,
                onPointerLeave,
                onFocus,
                onBlur,
                ...dataAttrs,
            },
            children,
        );
    }),
    TouchableOpacity: React.forwardRef(function MockTouchable(props: any, ref: any) {
        return React.createElement('button', { ref, type: 'button', 'data-testid': props.testID, title: props.title }, props.children);
    }),
}));

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: { dark: true, colors: {} },
    }),
}));

import {
    computeHoverTooltipPosition,
    HOVER_TOOLTIP_OPEN_DELAY_MS,
} from '@/utils/lmc/hoverTooltipLayout';
import {
    HoverTooltipLayer,
    resetHoverTooltipForTest,
} from './HoverTooltip';
import { InteractionPressable } from '@/components/InteractionPressable';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function mockRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
    Object.defineProperty(el, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
            ...rect,
            right: rect.left + rect.width,
            bottom: rect.top + rect.height,
            x: rect.left,
            y: rect.top,
            toJSON: () => ({}),
        }),
    });
}

describe('computeHoverTooltipPosition', () => {
    it('sits beside a rail icon, inside the window, and falls back below where there is no room', () => {
        const input = { tip: { width: 90, height: 28 }, viewport: { width: 1200, height: 800 }, preferredPlacement: 'right' as const };
        expect(computeHoverTooltipPosition({ ...input, anchor: { left: 10, top: 48, width: 36, height: 36 } })).toEqual({ left: 53, top: 52, placement: 'right' });
        expect(computeHoverTooltipPosition({ ...input, anchor: { left: 10, top: 780, width: 36, height: 36 } }).top).toBe(764);
        expect(computeHoverTooltipPosition({ ...input, anchor: { left: 1150, top: 48, width: 36, height: 36 } }).placement).toBe('bottom');
    });

    it('centers below the anchor when space permits', () => {
        const pos = computeHoverTooltipPosition({
            anchor: { left: 500, top: 10, width: 36, height: 36 },
            tip: { width: 80, height: 26 },
            viewport: { width: 1280, height: 800 },
            preferredPlacement: 'bottom',
        });
        expect(pos).toEqual({ left: 478, top: 53, placement: 'bottom' });
    });

    it('clamps right-edge toolbar icons cleanly inside the viewport', () => {
        const pos = computeHoverTooltipPosition({
            anchor: { left: 1236, top: 8, width: 36, height: 36 },
            tip: { width: 112, height: 26 },
            viewport: { width: 1280, height: 800 },
            preferredPlacement: 'bottom',
        });
        // 1280 - 112 - 8 = 1160
        expect(pos).toEqual({ left: 1160, top: 51, placement: 'bottom' });
    });

    it('clamps left-edge icons and flips vertically when near bottom edge', () => {
        const leftClamped = computeHoverTooltipPosition({
            anchor: { left: 4, top: 8, width: 28, height: 28 },
            tip: { width: 96, height: 26 },
            viewport: { width: 1280, height: 800 },
            preferredPlacement: 'bottom',
        });
        expect(leftClamped.left).toBe(8);

        const flippedTop = computeHoverTooltipPosition({
            anchor: { left: 400, top: 760, width: 36, height: 36 },
            tip: { width: 90, height: 26 },
            viewport: { width: 1280, height: 800 },
            preferredPlacement: 'bottom',
        });
        expect(flippedTop).toEqual({ left: 373, top: 727, placement: 'top' });
    });
});

describe('HoverTooltipLayer & InteractionPressable integration', () => {
    let host: HTMLDivElement | null = null;
    let root: Root | null = null;

    beforeEach(() => {
        vi.useFakeTimers();
        resetHoverTooltipForTest();
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
        Object.defineProperty(window, 'matchMedia', {
            configurable: true,
            value: (query: string) => ({
                matches: query.includes('any-hover: hover'),
                media: query,
                addEventListener: () => {},
                removeEventListener: () => {},
            }),
        });
    });

    afterEach(async () => {
        if (root) {
            await act(async () => root!.unmount());
        }
        host?.remove();
        root = null;
        host = null;
        resetHoverTooltipForTest();
        vi.useRealTimers();
    });

    it('shows after open delay, glides immediately to adjacent buttons, strips native title, and ignores touch', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);

        await act(async () => {
            root!.render(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(InteractionPressable, {
                        testID: 'btn-search',
                        tooltip: '搜索消息',
                    }),
                    React.createElement(InteractionPressable, {
                        testID: 'btn-files',
                        ...({ title: '展开会话资源' } as any),
                    }),
                    React.createElement(HoverTooltipLayer),
                ),
            );
        });

        const searchBtn = host.querySelector('[data-testid="btn-search"]') as HTMLButtonElement;
        const filesBtn = host.querySelector('[data-testid="btn-files"]') as HTMLButtonElement;
        expect(searchBtn.getAttribute('title')).toBeNull();
        expect(filesBtn.getAttribute('title')).toBeNull();
        mockRect(searchBtn, { left: 900, top: 8, width: 36, height: 36 });
        mockRect(filesBtn, { left: 1236, top: 8, width: 36, height: 36 });

        // Touch pointer must not trigger hover tooltip.
        await act(async () => {
            const touchEvent = new Event('pointerover', { bubbles: true });
            Object.defineProperty(touchEvent, 'pointerType', { value: 'touch' });
            searchBtn.dispatchEvent(touchEvent);
            vi.advanceTimersByTime(HOVER_TOOLTIP_OPEN_DELAY_MS + 50);
        });
        expect(document.body.querySelector('[data-testid="yulor-hover-tooltip"]')).toBeNull();

        // Mouse pointer enter shows after open delay.
        await act(async () => {
            const enter = new Event('pointerover', { bubbles: true });
            Object.defineProperty(enter, 'pointerType', { value: 'mouse' });
            searchBtn.dispatchEvent(enter);
        });
        expect(document.body.querySelector('[data-testid="yulor-hover-tooltip"]')).toBeNull();

        await act(async () => {
            vi.advanceTimersByTime(HOVER_TOOLTIP_OPEN_DELAY_MS);
        });
        const tip1 = document.body.querySelector('[data-testid="yulor-hover-tooltip"]') as HTMLElement;
        // It hangs on the body, which has no font of its own.
        expect(tip1.style.fontFamily).toMatch(/, sans-serif$/);
        expect(tip1).toBeTruthy();
        expect(tip1.textContent).toBe('搜索消息');

        // Moving to adjacent icon within warm window shows instantaneously (0ms).
        await act(async () => {
            searchBtn.dispatchEvent(new Event('pointerout', { bubbles: true }));
            const enter2 = new Event('pointerover', { bubbles: true });
            Object.defineProperty(enter2, 'pointerType', { value: 'mouse' });
            filesBtn.dispatchEvent(enter2);
        });
        const tip2 = document.body.querySelector('[data-testid="yulor-hover-tooltip"]') as HTMLElement;
        expect(tip2).toBeTruthy();
        expect(tip2.textContent).toBe('展开会话资源');

        // Scrolling an unrelated container (like streaming chat list) does not dismiss header tooltip.
        const unrelatedScroller = document.createElement('div');
        document.body.appendChild(unrelatedScroller);
        await act(async () => {
            unrelatedScroller.dispatchEvent(new Event('scroll', { bubbles: false }));
        });
        expect(document.body.querySelector('[data-testid="yulor-hover-tooltip"]')?.textContent).toBe('展开会话资源');
        unrelatedScroller.remove();

        // Scrolling the container that owns the button dismisses immediately.
        await act(async () => {
            host!.dispatchEvent(new Event('scroll', { bubbles: false }));
        });
        expect(document.body.querySelector('[data-testid="yulor-hover-tooltip"]')).toBeNull();

        // Re-open on warm window and verify Escape dismisses immediately.
        await act(async () => {
            const enter3 = new Event('pointerover', { bubbles: true });
            Object.defineProperty(enter3, 'pointerType', { value: 'mouse' });
            searchBtn.dispatchEvent(enter3);
        });
        expect(document.body.querySelector('[data-testid="yulor-hover-tooltip"]')?.textContent).toBe('搜索消息');

        // Escape dismisses immediately.
        await act(async () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        });
        expect(document.body.querySelector('[data-testid="yulor-hover-tooltip"]')).toBeNull();
    });

    it('wraps multi-clause tooltip text cleanly across lines without ellipsis truncation', async () => {
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root!.render(
                React.createElement(
                    React.Fragment,
                    null,
                    React.createElement(InteractionPressable, {
                        testID: 'btn-long',
                        tooltip: '综合「使用深度 + 知识沉淀 + 共享贡献」总分，决定段位与团队总排名。保持日常协同即可稳步升段。',
                    }),
                    React.createElement(HoverTooltipLayer),
                ),
            );
        });
        const btn = host!.querySelector('[data-testid="btn-long"]') as HTMLButtonElement;
        mockRect(btn, { left: 200, top: 60, width: 120, height: 36 });
        await act(async () => {
            const enter = new Event('pointerover', { bubbles: true });
            Object.defineProperty(enter, 'pointerType', { value: 'mouse' });
            btn.dispatchEvent(enter);
            vi.advanceTimersByTime(HOVER_TOOLTIP_OPEN_DELAY_MS + 10);
        });
        const tip = document.body.querySelector('[data-testid="yulor-hover-tooltip"]') as HTMLElement;
        expect(tip).toBeTruthy();
        expect(tip.style.whiteSpace).toBe('normal');
        expect(tip.style.maxWidth).toBe('320px');
        expect(tip.style.textOverflow).not.toBe('ellipsis');
    });
});
