// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installSidebarMotion, playSidebarShift, runSidebarTransition } from './sidebarMotion.web';

/** Where each marked element stands; `collapse` moves them the way a 300px sidebar giving back 236px does. */
let at: Record<string, [number, number]>;
const animations: { id: string; frames: any; options: any; cancel: ReturnType<typeof vi.fn> }[] = [];

const full = (left: number, right: number) => Object.fromEntries(['pane', 'chat', 'transcript', 'dock', 'wrap', 'gutter'].map((id) => [id, [left, right] as [number, number]]));
/** A 720px composer in the middle of the pane, beside a 300px sidebar and then beside the rail. */
const OPEN: typeof at = { ...full(300, 1440), composer: [510, 1230], title: [316, 500], hidden: [0, 0] };
const COLLAPSED: typeof at = { ...full(64, 1440), composer: [392, 1112], title: [80, 264], hidden: [0, 0] };

beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    window.matchMedia = (() => ({ matches: false })) as any;
    document.body.innerHTML = `
        <div data-lmc-sidebar-shell="true"><div><div><div data-lmc-sidebar-panel="open"></div></div><div id="pane">
            <div id="title" data-lmc-pane-anchor="start"></div>
            <div id="chat"><div id="transcript" data-lmc-pane-anchor="dock"></div><div id="dock" data-lmc-pane-anchor="center"><div id="wrap"><div id="gutter"><div id="composer"></div></div></div></div></div>
            <div id="hidden" data-lmc-pane-anchor="center"></div>
        </div></div></div>`;
    at = OPEN;
    HTMLElement.prototype.getBoundingClientRect = function () {
        const [left, right] = at[this.id] ?? [0, 0];
        return { left, right, width: right - left, height: 40 } as DOMRect;
    };
    HTMLElement.prototype.animate = function (frames: any, options: any) {
        const animation = { id: this.id, frames, options, cancel: vi.fn() };
        animations.push(animation);
        return animation as any;
    };
});
afterEach(() => { animations.length = 0; delete document.documentElement.dataset.lmcMotion; vi.unstubAllGlobals(); });

const collapse = () => { at = COLLAPSED; };
const starts = () => Object.fromEntries(animations.map(({ id, frames }) => [id, parseFloat(frames[0].transform.slice('translate3d('.length))]));

describe('the page beside the sidebar', () => {
    it('glides from where it stood with translate3d alone: a title by its start, the chat as one by its middle', () => {
        runSidebarTransition(collapse);
        expect(animations).toEqual([]);
        playSidebarShift();
        expect(starts()).toEqual({ title: 236, dock: 118, transcript: 118 });
        for (const { frames } of animations) expect(frames.flatMap(Object.keys)).toEqual(['transform', 'transform']);
    });

    it('takes its place at once on either side of a split page, prompt navigation and all', () => {
        document.getElementById('pane')!.insertAdjacentHTML('beforeend', '<div id="split"><div id="second"><div data-lmc-pane-anchor="dock" id="transcript2"></div><div data-lmc-pane-anchor="center" id="dock2"><div id="composer2"></div></div></div></div>');
        // 1920px: the divider goes from 1140 to 992, and both composers have plenty of room beside them.
        const split = (left: number, divider: number, right = 1920): typeof at => ({
            pane: [left, right], ...Object.fromEntries(['chat', 'transcript', 'dock', 'wrap', 'gutter'].map((id) => [id, [left, divider]])), composer: [left + 90, divider - 90],
            ...Object.fromEntries(['split', 'second', 'transcript2', 'dock2'].map((id) => [id, [divider, right]])), composer2: [divider + 90, right - 90],
        });
        at = split(360, 1140);
        runSidebarTransition(() => { at = split(64, 992); });
        playSidebarShift();
        runSidebarTransition(() => { at = split(360, 1140); });
        playSidebarShift();
        expect(animations).toEqual([]);
        // A window floating over the page is not a split.
        document.getElementById('split')!.style.position = 'absolute';
        at = { ...OPEN, split: [1440, 1900] };
        runSidebarTransition(() => { at = { ...COLLAPSED, split: [1440, 1900] }; });
        playSidebarShift();
        expect(starts().dock).toBe(118);
    });

    it('never starts a composer outside its own pane', () => {
        // The composer fills its pane but for 16px.
        at = { ...full(360, 900), composer: [376, 884] };
        runSidebarTransition(() => { at = { ...full(64, 752), composer: [80, 736] }; });
        playSidebarShift();
        expect(starts()).toEqual({ dock: 16, transcript: 16 });
    });

    it('holds what is pinned to the edge of the pane still, by moving it exactly the other way', () => {
        document.getElementById('transcript')!.innerHTML = '<div id="navigation" data-lmc-pane-pinned="true"></div>';
        for (const [change, distance] of [[collapse, 118], [() => { at = OPEN; }, -118]] as const) {
            animations.length = 0;
            runSidebarTransition(change);
            playSidebarShift();
            expect(starts()).toMatchObject({ transcript: distance, navigation: -distance });
            const [layer, pinned] = ['transcript', 'navigation'].map((id) => animations.find((animation) => animation.id === id)!);
            expect(pinned.options).toEqual(layer.options);
        }
    });

    it('ends at once when the window or the pane changes width on the way, or motion is switched off', async () => {
        const observed: { callback: () => void; disconnect: ReturnType<typeof vi.fn> }[] = [];
        vi.stubGlobal('ResizeObserver', class {
            disconnect = vi.fn();
            constructor(public callback: () => void) { observed.push(this); }
            observe() {}
        });
        const go = () => {
            animations.length = 0; observed.length = 0;
            at = OPEN;
            runSidebarTransition(collapse);
            playSidebarShift();
            return [...animations];
        };
        const calls = (played: typeof animations) => played.map(({ cancel }) => cancel.mock.calls.length);

        let played = go();
        window.dispatchEvent(new Event('resize'));
        expect(calls(played)).toEqual([1, 1, 1]);
        expect(observed[0].disconnect).toHaveBeenCalledTimes(1);

        played = go();
        // The observer always reports once to begin with, and a growing composer changes no width.
        observed[0].callback();
        expect(calls(played)).toEqual([0, 0, 0]);
        at = { ...COLLAPSED, chat: [64, 960] };
        observed[0].callback();
        expect(calls(played)).toEqual([1, 1, 1]);

        // A wider pane gets its prompt navigation a moment later, when the layer under it is already on its way.
        played = go();
        document.getElementById('transcript')!.append(document.createElement('p'));
        await Promise.resolve();
        expect(calls(played)).toEqual([0, 0, 0]);
        document.getElementById('transcript')!.insertAdjacentHTML('beforeend', '<div data-lmc-pane-pinned="true"></div>');
        await Promise.resolve();
        expect(calls(played)).toEqual([1, 1, 1]);
        document.querySelector('[data-lmc-pane-pinned]')!.remove();

        played = go();
        document.documentElement.dataset.lmcMotion = 'off';
        await Promise.resolve();
        expect(calls(played)).toEqual([1, 1, 1]);
        window.dispatchEvent(new Event('resize'));
        expect(calls(played)).toEqual([1, 1, 1]);
    });

    it('measures what is seen of the column, not the clear boxes that hold it', () => {
        // The chat keeps 6px for its scrollbar, which says nothing about how much room the composer has.
        runSidebarTransition(() => { at = { ...COLLAPSED, gutter: [64, 1434] }; });
        playSidebarShift();
        expect(starts().dock).toBe(118);
        animations.length = 0;
        at = OPEN;
        document.getElementById('gutter')!.style.backgroundColor = 'rgb(255, 0, 0)';
        runSidebarTransition(() => { at = { ...COLLAPSED, gutter: [64, 1434] }; });
        playSidebarShift();
        expect(starts().dock).toBe(6);
    });

    it('stays put when it fills its pane, or carries a layer that is fixed to the window', () => {
        runSidebarTransition(() => { at = { ...COLLAPSED, composer: [64, 1440] }; });
        playSidebarShift();
        expect(starts()).toEqual({ title: 236 });
        animations.length = 0;
        at = OPEN;
        document.getElementById('composer')!.insertAdjacentHTML('beforebegin', '<div style="position:fixed"></div>');
        runSidebarTransition(collapse);
        playSidebarShift();
        expect(starts()).toEqual({ title: 236 });
    });

    it('stops a title short of the actions on its right', () => {
        document.getElementById('title')!.insertAdjacentHTML('afterend', '<div id="spacer"></div><div id="actions"><i></i></div>');
        runSidebarTransition(() => { at = { ...COLLAPSED, spacer: [264, 300], actions: [300, 700] }; });
        playSidebarShift();
        expect(starts().title).toBe(36);
    });

    it('leaves a page that marks nothing where its layout puts it', () => {
        document.querySelectorAll('[data-lmc-pane-anchor]').forEach((element) => element.removeAttribute('data-lmc-pane-anchor'));
        runSidebarTransition(collapse);
        playSidebarShift();
        expect(animations).toEqual([]);
    });

    it('takes over from a glide that is still under way', () => {
        runSidebarTransition(collapse);
        playSidebarShift();
        const first = [...animations];
        runSidebarTransition(() => { at = OPEN; });
        playSidebarShift();
        for (const { cancel } of first) expect(cancel).toHaveBeenCalledTimes(1);
        expect(animations.length).toBeGreaterThan(first.length);
    });

    it('stays put when the sidebar changes for another reason, or motion is gentle or off', () => {
        collapse();
        playSidebarShift();
        for (const motion of ['gentle', 'off']) {
            document.documentElement.dataset.lmcMotion = motion;
            at = OPEN;
            runSidebarTransition(collapse);
            playSidebarShift();
        }
        expect(animations).toEqual([]);
    });
});

describe('the focus of whoever pressed the button', () => {
    const [RAIL, PANEL] = ['rail-toggle', 'panel-toggle'];
    const press = (type: 'keydown' | 'pointerdown') => document.activeElement!.dispatchEvent(new Event(type, { bubbles: true }));
    beforeEach(() => {
        installSidebarMotion();
        document.body.insertAdjacentHTML('beforeend', `<input id="search"><div id="rail" inert><button id="${RAIL}" data-testid="sidebar-toggle-button"></button></div><div id="open"><button id="${PANEL}" data-testid="sidebar-toggle-button"></button></div>`);
    });
    const swap = (collapsed: boolean) => {
        runSidebarTransition(() => {
            document.getElementById('open')!.toggleAttribute('inert', collapsed);
            document.getElementById('rail')!.toggleAttribute('inert', !collapsed);
        });
        playSidebarShift();
        return document.activeElement?.id;
    };

    it('goes to the button that took its place, and back, with motion off as well', () => {
        document.documentElement.dataset.lmcMotion = 'off';
        document.getElementById(PANEL)!.focus();
        press('keydown');
        expect(swap(true)).toBe(RAIL);
        expect(swap(false)).toBe(PANEL);
    });

    it('is left alone after a click, and in the search field', () => {
        document.getElementById('search')!.focus();
        press('keydown');
        expect(swap(true)).toBe('search');
        document.getElementById(RAIL)!.focus();
        press('pointerdown');
        expect(swap(false)).toBe(RAIL);
    });
});
