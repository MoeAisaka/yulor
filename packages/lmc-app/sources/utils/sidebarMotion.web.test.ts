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
afterEach(() => { window.dispatchEvent(new Event('resize')); animations.length = 0; delete document.documentElement.dataset.lmcMotion; vi.unstubAllGlobals(); });

const collapse = () => { at = COLLAPSED; };
const starts = () => Object.fromEntries(animations.map(({ id, frames }) => [id, parseFloat(frames[0].transform.slice('translate3d('.length))]));

describe('the page beside the sidebar', () => {
    it('glides from exactly where it stood with translate3d alone: a title by its start, the chat as one by its middle', () => {
        runSidebarTransition(collapse);
        expect(animations).toEqual([]);
        playSidebarShift();
        expect(starts()).toEqual({ title: 236, dock: 118, transcript: 118 });
        for (const { frames } of animations) expect(frames.flatMap(Object.keys)).toEqual(['transform', 'transform']);
    });

    it('starts where it was on the way back as well, though that is where the open sidebar will be', () => {
        at = COLLAPSED;
        runSidebarTransition(() => { at = OPEN; });
        playSidebarShift();
        expect(starts()).toEqual({ title: -236, dock: -118, transcript: -118 });
        // A column as wide as its pane, too: what reaches past the pane goes behind the sidebar or past the window's edge.
        animations.length = 0;
        at = { ...full(64, 1100), composer: [80, 1084] };
        runSidebarTransition(() => { at = { ...full(300, 1100), composer: [316, 1084] }; });
        playSidebarShift();
        expect(starts()).toEqual({ dock: -118, transcript: -118 });
    });

    it('brings an empty chat along with its composer', () => {
        document.getElementById('transcript')!.insertAdjacentHTML('afterend', '<div id="placeholder" data-lmc-pane-anchor="dock"></div>');
        at = { ...OPEN, placeholder: [300, 1440] };
        runSidebarTransition(() => { at = { ...COLLAPSED, placeholder: [64, 1440] }; });
        playSidebarShift();
        expect(starts()).toMatchObject({ dock: 118, placeholder: 118 });
    });

    it('sets off and lands together with the card: held first on a collapse, at once on the way back', () => {
        const panel = document.querySelector('[data-lmc-sidebar-panel]')!;
        runSidebarTransition(() => { collapse(); panel.setAttribute('data-lmc-sidebar-panel', 'collapsed'); });
        playSidebarShift();
        // The same numbers the style sheet gives the card: 15% and 85% of 220ms * 1.25.
        for (const { options } of animations) expect(options).toEqual({ delay: 275 * .15, duration: 275 * .85, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
        expect(document.getElementById('lmc-sidebar-motion')!.textContent).toMatch(/="collapsed"\] \[data-lmc-sidebar-surface\]\{[^}]*transition-duration:calc\(var\(--lmc-sidebar-duration,275ms\) \* 0\.85\);transition-delay:calc\(var\(--lmc-sidebar-duration,275ms\) \* 0\.15\)\}/);
        animations.length = 0;
        runSidebarTransition(() => { at = OPEN; panel.setAttribute('data-lmc-sidebar-panel', 'open'); });
        playSidebarShift();
        for (const { options } of animations) expect(options).toEqual({ delay: 0, duration: 275, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'none' });
        // Turned round half-way the browser shortens the card's slide, and the page takes just as long.
        const card = document.createElement('div');
        card.setAttribute('data-lmc-sidebar-surface', 'true');
        card.getAnimations = () => [{ transitionProperty: 'transform', effect: { getTiming: () => ({ delay: 40, duration: 120 }) } }] as any;
        panel.append(card);
        animations.length = 0;
        runSidebarTransition(collapse);
        playSidebarShift();
        for (const { options } of animations) expect(options).toMatchObject({ delay: 40, duration: 120, fill: 'backwards' });
    });

    it('shows what comes from the left past the boxes that end where the open sidebar will, and only on the way', () => {
        const pane = document.getElementById('pane')!;
        pane.style.overflowX = 'hidden';
        const shell = document.querySelector<HTMLElement>('[data-lmc-sidebar-shell]')!;
        shell.style.overflowX = 'hidden';
        pane.insertAdjacentHTML('beforeend', '<div data-lmc-chat-header-plate="true" style="background-color:rgb(255,255,255)"></div>');
        const plate = pane.lastElementChild as HTMLElement;
        plate.getBoundingClientRect = () => ({ left: 300, right: 1440, width: 1140, height: 40 }) as DOMRect;
        runSidebarTransition(collapse);
        playSidebarShift();
        expect(pane.hasAttribute('data-lmc-pane-unclipped')).toBe(false);
        expect(plate.style.left).toBe('');
        runSidebarTransition(() => { at = OPEN; });
        playSidebarShift();
        expect(pane.hasAttribute('data-lmc-pane-unclipped')).toBe(true);
        expect(shell.hasAttribute('data-lmc-pane-unclipped')).toBe(false);
        expect(plate.style.left).toBe('-236px');
        window.dispatchEvent(new Event('resize'));
        expect(pane.hasAttribute('data-lmc-pane-unclipped')).toBe(false);
        expect(plate.style.left).toBe('');
    });

    describe('split in two', () => {
        // 1920px: the line between the panes goes from 1140 to 992.
        const split = (left: number, divider: number, right = 1920): typeof at => ({
            pane: [left, right], row: [left, right], header: [left, divider], title: [left + 16, left + 200], tools: [divider - 200, divider - 10],
            ...Object.fromEntries(['first', 'chat', 'transcript', 'dock', 'wrap', 'gutter'].map((id) => [id, [left, divider]])), composer: [left + 90, divider - 90], navigation: [divider - 40, divider - 8],
            ...Object.fromEntries(['second', 'ground2', 'header2', 'transcript2', 'dock2'].map((id) => [id, [divider, right]])), composer2: [divider + 90, right - 90], navigation2: [right - 40, right - 8], close: [right - 42, right - 12], title2: [divider + 30, right - 50], plate: [left, divider], scrim: [left, divider],
        });
        beforeEach(() => {
            document.getElementById('pane')!.innerHTML = `<div id="row">
                <div id="first"><div id="chat"><div id="transcript" data-lmc-pane-anchor="dock"><div id="navigation" data-lmc-pane-pinned="true"></div></div><div id="dock" data-lmc-pane-anchor="center"><div id="composer"></div></div></div>
                    <div id="header" style="position:fixed"><div id="plate" data-lmc-chat-header-plate="true"></div><div id="scrim" data-lmc-chat-backdrop="true" style="left:0px"></div><div id="title" data-lmc-pane-anchor="start"></div><div id="tools" data-lmc-pane-anchor="end"></div></div></div>
                <div id="second"><div id="ground2" style="position:absolute"></div><div id="header2"><div id="title2"></div><div id="close" data-lmc-pane-anchor="end"></div></div><div id="transcript2"><div id="navigation2" data-lmc-pane-pinned="true"></div></div><div id="dock2" data-lmc-pane-anchor="center"><div id="composer2"></div></div></div></div>`;
            at = split(360, 1140);
        });

        it('glides as one piece that keeps to the line between the panes, both ways', () => {
            runSidebarTransition(() => { at = split(64, 992); });
            playSidebarShift();
            // Nothing that holds the fixed header moves; what is pinned to the window's edge stays there.
            expect(starts()).toEqual({ chat: 148, second: 148, title: 296, tools: 148, navigation2: -148, close: -148, plate: 148, scrim: 148 });
            // The plate under the header goes with the line between the panes and still covers what it leaves on its left.
            const plates = ['plate', 'scrim'].map((id) => document.getElementById(id)!.style);
            expect(plates.map((style) => style.left)).toEqual(['-148px', '-148px']);
            window.dispatchEvent(new Event('resize'));
            expect(plates.map((style) => style.left)).toEqual(['', '0px']);
            animations.length = 0;
            at = split(64, 992);
            runSidebarTransition(() => { at = split(360, 1140); });
            playSidebarShift();
            // The pane at the window's edge stays there, for the pointer as well: only what is in it glides.
            expect(starts()).toEqual({ chat: -148, ground2: -148, header2: -148, transcript2: -148, dock2: -148, title: -296, tools: -148, navigation2: 148, close: 148 });
        });

        it('knows where the line between the panes is when it is turned round while only the contents glide', () => {
            vi.stubGlobal('DOMMatrixReadOnly', class { m41 = -60; });
            at = split(64, 992);
            runSidebarTransition(() => { at = split(360, 1140); });
            playSidebarShift();
            animations.length = 0;
            // The line stands at 1080 now, and the pane's own box says 1140.
            runSidebarTransition(() => { at = split(64, 992); });
            playSidebarShift();
            expect(starts()).toMatchObject({ chat: 88, second: 88, plate: 88 });
        });

        it('starts each column with the edge beside the other pane where it was, however much room its own pane gained', () => {
            const wide = (left: number, divider: number, room: number) => ({ ...split(left, divider), composer: [left + 90, divider - room], composer2: [divider + room, 1830] }) as typeof at;
            at = wide(360, 1140, 20);
            runSidebarTransition(() => { at = wide(64, 992, 60); });
            playSidebarShift();
            // Left: 1120, then 932 + 148 + 40. Right: 1160, then 1052 + 148 - 40.
            expect(starts()).toMatchObject({ chat: 148, second: 148, dock: 40, transcript: 40, navigation: -40, dock2: -40, navigation2: -148, close: -148 });
            animations.length = 0;
            runSidebarTransition(() => { at = wide(360, 1140, 20); });
            playSidebarShift();
            expect(starts()).toMatchObject({ chat: -148, dock: -40, transcript2: -148, dock2: -108 });
        });

        it('is no split when a window only floats over the page', () => {
            document.getElementById('second')!.style.position = 'absolute';
            runSidebarTransition(() => { at = { ...split(64, 992), composer: [392, 1112] }; });
            playSidebarShift();
            expect(starts()).toHaveProperty('dock');
            expect(starts()).not.toHaveProperty('second');
        });
    });

    describe('with nothing marked in it', () => {
        const page = (left: number): typeof at => ({ pane: [left, 1440], ground: [left, 1440], body: [left, 1440], voice: [1380, 1424], heading: [left + 12, left + 100], text: [left + 12, left + 300], field: [left + 12, 1400], add: [1360, 1420] });
        beforeEach(() => {
            document.getElementById('pane')!.innerHTML = '<div id="ground" style="background-color:rgb(255,255,255)"><div id="voice" style="position:fixed"></div><div id="body"><h1 id="heading">Settings</h1><p id="text">Words</p><div id="field"></div><button id="add">Add</button></div></div>';
            at = page(360);
        });

        it('glides as a whole by as much as most of it moved, and leaves its ground and what is fixed alone', () => {
            runSidebarTransition(() => { at = page(64); });
            playSidebarShift();
            expect(starts()).toEqual({ body: 296 });
            animations.length = 0;
            at = page(64);
            runSidebarTransition(() => { at = page(360); });
            playSidebarShift();
            expect(starts()).toEqual({ body: -296 });
        });

        it('carries its own colour on past its sides for as long as it is on its way', () => {
            const body = document.getElementById('body')!;
            body.innerHTML = `<div id="tall" style="background-color:rgb(246,246,247);overflow-x:auto">${body.innerHTML}</div>`;
            at = { ...page(64), tall: [64, 1440] };
            runSidebarTransition(() => { at = { ...page(360), tall: [360, 1440] }; });
            playSidebarShift();
            expect(document.getElementById('tall')!.style.boxShadow).toBe('-296px 0 0 0 rgb(246, 246, 247), 296px 0 0 0 rgb(246, 246, 247)');
            window.dispatchEvent(new Event('resize'));
            expect(document.getElementById('tall')!.style.boxShadow).toBe('');
        });

        it('goes one level down where a layer inside is fixed to the window', () => {
            document.getElementById('body')!.append(document.getElementById('voice')!);
            runSidebarTransition(() => { at = page(64); });
            playSidebarShift();
            expect(starts()).toEqual({ heading: 296, text: 296, field: 296, add: 296 });
        });

        it('stays when nothing in it moved', () => {
            runSidebarTransition(() => {});
            playSidebarShift();
            expect(animations).toEqual([]);
        });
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

        // A wider pane gets its prompt navigation a moment later, when the layer under it is already on its way: it joins in.
        played = go();
        (played[played.length - 1] as any).currentTime = 90;
        document.getElementById('transcript')!.append(document.createElement('p'));
        await Promise.resolve();
        expect(animations).toHaveLength(3);
        document.getElementById('transcript')!.insertAdjacentHTML('beforeend', '<div id="late" data-lmc-pane-pinned="true"></div>');
        await Promise.resolve();
        expect(calls(played)).toEqual([0, 0, 0]);
        expect(animations).toHaveLength(4);
        expect(animations[3]).toMatchObject({ id: 'late', currentTime: 90, options: played[0].options });
        expect(starts().late).toBe(-118);
        document.querySelector('[data-lmc-pane-pinned]')!.remove();
        await Promise.resolve();
        expect(calls(played)).toEqual([0, 0, 0]);

        played = go();
        document.documentElement.dataset.lmcMotion = 'off';
        await Promise.resolve();
        expect(calls(played)).toEqual([1, 1, 1]);
        window.dispatchEvent(new Event('resize'));
        expect(calls(played)).toEqual([1, 1, 1]);
    });

    it('leaves a column where it is that carries a layer fixed to the window', () => {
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

    it('leaves nothing behind when someone else cancels it, and a cancelled glide does not touch the next one', () => {
        const pane = document.getElementById('pane')!;
        pane.style.overflowX = 'hidden';
        pane.insertAdjacentHTML('beforeend', '<div id="plate" data-lmc-chat-header-plate="true"></div>');
        const lent = () => [pane.hasAttribute('data-lmc-pane-unclipped'), document.getElementById('plate')!.style.left];
        const back = () => {
            at = { ...COLLAPSED, plate: [64, 1440] };
            runSidebarTransition(() => { at = { ...OPEN, plate: [300, 1440] }; });
            playSidebarShift();
        };
        back();
        const first = [...animations] as any[];
        expect(lent()).toEqual([true, '-236px']);
        back();
        // The browser tells of the cancelling only now, when the next glide is under way.
        first.forEach((animation) => animation.oncancel());
        expect(lent()).toEqual([true, '-236px']);
        const second = (animations as any[]).slice(first.length);
        second[0].oncancel();
        expect(lent()).toEqual([false, '']);
        expect(second.map(({ cancel }) => cancel.mock.calls.length)).toEqual(second.map(() => 1));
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
