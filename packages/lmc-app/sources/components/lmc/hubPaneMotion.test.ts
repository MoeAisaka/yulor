// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ width: 390 }));
const el = vi.hoisted(() => (tag: string) => {
    const R = require('react');
    return R.forwardRef(({ children, testID, onPress, dataSet, style, accessibilityRole, ...props }: any, ref: any) => {
        const data = Object.fromEntries(Object.entries(dataSet ?? {}).map(([key, value]) => [`data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`, value]));
        const drawn = Object.assign({}, ...[typeof style === 'function' ? style({ pressed: false }) : style].flat(Infinity).filter(Boolean));
        return R.createElement(tag, { ref, 'data-testid': testID, onClick: onPress, role: accessibilityRole, 'aria-selected': props['aria-selected'], 'data-fill': drawn.backgroundColor, 'data-transform': JSON.stringify(drawn.transform), ...data }, children);
    });
});
vi.mock('react-native', () => {
    const R = require('react');
    const Box = el('div');
    return {
        Platform: { OS: 'web', select: (map: any) => map.web ?? map.default }, View: Box, Text: el('span'), TextInput: el('input'),
        ScrollView: R.forwardRef(({ children, ...props }: any, ref: any) => {
            const node = R.useRef(null);
            R.useImperativeHandle(ref, () => ({ getScrollableNode: () => node.current, scrollTo: () => {} }));
            return R.createElement(Box, { ...props, ref: node }, children);
        }),
        StyleSheet: { hairlineWidth: 1, absoluteFill: {}, create: (styles: any) => styles },
    };
});
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: 'ink', textSecondary: 'sub', surface: 'paper', surfaceHigh: 'high', divider: 'line', button: { secondary: {} } } } }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: el('button') }));
vi.mock('@/components/StyledText', () => ({ Text: el('span') }));
vi.mock('@/components/ui/BusySlot', () => ({ BusySlot: ({ children }: any) => children }));
vi.mock('@/components/ui/tokens', () => ({
    lmcColors: () => ({ rowSelected: 'selected', brand: 'brand', onBrand: 'onBrand', border: 'line' }), lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}), touchTarget: () => ({}),
    uiFont: {}, uiRadius: {}, uiTones: () => new Proxy({}, { get: () => ({}) }),
}));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/hooks/useLayoutWindowDimensions', () => ({ useLayoutWindowDimensions: () => ({ width: state.width, height: 800 }) }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('./automationHub', () => ({
    AUTOMATION_HUB_SECTIONS: Object.fromEntries(['crew', 'reviews', 'mine', 'missions'].map((key) => [key, { label: key, hint: `${key}-hint`, icon: 'x' }])),
    automationHubGroupLabel: (key: string) => key, automationHubTitle: () => 'Automation', formatNavCount: String,
}));
vi.mock('./elevation', () => ({ lmcPopoverSurface: () => ({}) }));

import { AutomationHubShell } from './AutomationHubShell';
import { MissionSegmented } from './missionUi';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const groups = [{ key: 'overview', tabs: ['crew', 'reviews'] }, { key: 'automations', tabs: ['mine', 'missions'] }] as any;
const order = ['crew', 'reviews', 'mine', 'missions', 'day', 'week'];
/** jsdom lays nothing out: each tab is 60 wide and 36 high, one after another. */
const place = (node: Element) => order.findIndex((key) => node.getAttribute('data-testid')?.endsWith(`-${key}`));
const scrolled = vi.fn();

let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const hub = (value: string) => act(async () => { root.render(React.createElement(AutomationHubShell, { groups, value, counts: {}, onChange: () => {}, maxWidth: 900, maxHeight: 700, children: value } as any)); });
const segments = (value: string) => act(async () => { root.render(React.createElement(MissionSegmented, { testID: 'span', value, onChange: () => {}, options: [{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }] } as any)); });
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 40)); });

beforeEach(() => {
    state.width = 390;
    scrolled.mockClear();
    delete document.documentElement.dataset.lmcMotion;
    const box = { offsetLeft: (at: number) => at * 60, offsetTop: (at: number) => at * 36, offsetWidth: () => 60, offsetHeight: () => 36 };
    for (const [name, read] of Object.entries(box)) vi.spyOn(HTMLElement.prototype, name as 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) { const at = place(this); return at < 0 ? 0 : read(at); });
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, options: any) { scrolled(this.dataset.testid, options); } as any;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

describe('automation hub movement', () => {
    it('slides one thumb along the phone strip instead of repainting each tab', async () => {
        await hub('crew');
        expect($('routines-scope-thumb')!.dataset.transform).toContain('translate3d(0px');
        // Placed without a flight from the corner, then free to move.
        await settle();
        expect($('routines-scope-thumb')!.dataset.armed).toBe('true');
        await hub('mine');
        expect($('routines-scope-thumb')!.dataset.transform).toContain('translate3d(120px');
        expect(order.slice(0, 4).map((key) => $(`routines-scope-${key}`)!.dataset.fill)).toEqual(Array(4).fill('transparent'));
    });

    it('holds each phone tab at the width of its heavier label', async () => {
        await hub('crew');
        for (const key of ['crew', 'mine']) expect($(`routines-scope-${key}`)!.textContent).toBe(key.repeat(3));
    });

    it('brings the chosen tab to the middle: at once on opening, smoothly later, and never smoothly with motion off', async () => {
        await hub('crew');
        await hub('missions');
        document.documentElement.dataset.lmcMotion = 'off';
        await hub('reviews');
        expect(scrolled.mock.calls.map(([id, options]) => [id, options.inline, options.behavior])).toEqual([
            ['routines-scope-crew', 'center', 'auto'], ['routines-scope-missions', 'center', 'smooth'], ['routines-scope-reviews', 'center', 'auto'],
        ]);
    });

    it('enters a section from the side it sits on in the phone strip, and settles it upward beside the desktop rail', async () => {
        const motion = (key: string) => { const { yulorTabPanel, dir } = $(`hub-section-${key}`)!.dataset; return [yulorTabPanel, dir]; };
        for (const [width, right, left] of [[390, 'right', 'left'], [1200, undefined, undefined]] as const) {
            state.width = width;
            await hub('reviews');
            if (width === 390) expect(motion('reviews')).toEqual([undefined, undefined]);
            await hub('missions');
            expect(motion('missions')).toEqual(['true', right]);
            await hub('crew');
            expect(motion('crew')).toEqual(['true', left]);
        }
    });

    it('moves the desktop rail thumb down the column', async () => {
        state.width = 1200;
        await hub('mine');
        expect($('routines-scope-thumb')!.dataset.transform).toBe('[{"translateY":72}]');
    });
});

describe('mission segments', () => {
    it('share one brand thumb that follows the choice', async () => {
        await segments('day');
        expect($('span-thumb')!.dataset).toMatchObject({ fill: 'brand', yulorSegmentThumb: 'true' });
        await settle();
        await segments('week');
        expect($('span-thumb')!.dataset.transform).toContain(`translate3d(${order.indexOf('week') * 60}px`);
        expect($('span-thumb')!.dataset.armed).toBe('true');
        expect([$('span-day')!.dataset.fill, $('span-week')!.dataset.fill]).toEqual(['transparent', 'transparent']);
    });

    it('paint the choice themselves while nothing is measured', async () => {
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(0);
        await segments('week');
        expect($('span-thumb')).toBeNull();
        expect([$('span-day')!.dataset.fill, $('span-week')!.dataset.fill]).toEqual(['transparent', 'brand']);
    });

    it('answer to the motion setting through the shared thumb rule', async () => {
        const { readFileSync } = await import('node:fs');
        const css = readFileSync('sources/interaction.css', 'utf8');
        expect(css).toMatch(/html\[data-lmc-motion="gentle"\] \[data-yulor-segment-thumb="true"\] \{ transition-duration: 140ms; \}/);
        expect(css).toMatch(/html\[data-lmc-motion="off"\] \[data-yulor-segment-thumb="true"\] \{ transition: none; \}/);
        // The label's ink has no rule of its own: its duration is the setting's variable, 0ms when off.
        expect(readFileSync('sources/components/lmc/missionUi.tsx', 'utf8')).toContain("transitionDuration: 'var(--lmc-motion-duration, 0ms)'");
    });
});
