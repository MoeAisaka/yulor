// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HubPage, READER_SANDBOX, STILL_SANDBOX } from './HubPage.web';

let host: HTMLDivElement;
let root: Root;
const frame = () => host.querySelector('iframe')!;
const say = (data: unknown, source: unknown) => act(() => { window.dispatchEvent(new MessageEvent('message', { data, source: source as Window })); });

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('HubPage', () => {
    it('never shares this app’s origin with a page, and gives previews less still', () => {
        expect(READER_SANDBOX.split(' ')).toEqual(['allow-scripts', 'allow-popups', 'allow-popups-to-escape-sandbox']);
        expect(STILL_SANDBOX).toBe('allow-scripts');
        act(() => root.render(React.createElement(HubPage, { html: '<p>Hi</p>', title: 'Report' })));
        expect([frame().getAttribute('sandbox'), frame().getAttribute('src'), frame().getAttribute('srcdoc')]).toEqual([READER_SANDBOX, null, '<p>Hi</p>']);
        act(() => root.render(React.createElement(HubPage, { html: '<p>Hi</p>', title: 'Report', still: true })));
        expect([frame().getAttribute('sandbox'), frame().getAttribute('tabindex'), frame().style.pointerEvents]).toEqual([STILL_SANDBOX, '-1', 'none']);
    });

    it('hears scrolling and Escape from its own page only', () => {
        const [onScroll, onEscape] = [vi.fn(), vi.fn()];
        act(() => root.render(React.createElement(HubPage, { html: '', title: 'Report', onScroll, onEscape })));
        say({ yulorPreview: 'escape' }, window);
        say({ yulorPreview: 'other' }, frame().contentWindow);
        say(null, frame().contentWindow);
        expect([onScroll, onEscape].map((fn) => fn.mock.calls.length)).toEqual([0, 0]);
        say({ yulorPreview: 'scroll' }, frame().contentWindow);
        say({ yulorPreview: 'escape' }, frame().contentWindow);
        expect([onScroll, onEscape].map((fn) => fn.mock.calls.length)).toEqual([1, 1]);
    });
});
