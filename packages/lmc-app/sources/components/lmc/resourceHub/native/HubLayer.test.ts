// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
    const R = await import('react');
    return { View: R.forwardRef(({ children, tabIndex }: any, ref: any) => R.createElement('div', { ref, tabIndex }, children)) };
});

import { HubLayer } from './HubLayer.web';

let app: HTMLDivElement;
let root: Root;
const escape = () => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })); });

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    app = document.body.appendChild(document.createElement('div'));
    app.id = 'root';
    root = createRoot(app.appendChild(document.createElement('div')));
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

it('closes only the topmost layer, waits for an open dialog, and keeps the app out of reach until all are gone', () => {
    const [reader, sheet] = [vi.fn(), vi.fn()];
    const layer = (key: string, onClose: () => void) => React.createElement(HubLayer, { key, onClose, children: null });
    const show = (...layers: React.ReactNode[]) => act(() => root.render(React.createElement(React.Fragment, null, layers)));
    show(layer('a', reader), layer('b', sheet));
    escape();
    expect([reader.mock.calls.length, sheet.mock.calls.length]).toEqual([0, 1]);
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.setAttribute('aria-modal', 'true');
    escape();
    expect(sheet).toHaveBeenCalledTimes(1);
    dialog.remove();
    show(layer('a', reader));
    expect(app.hasAttribute('inert')).toBe(true);
    escape();
    expect(reader).toHaveBeenCalledTimes(1);
    show();
    expect(app.hasAttribute('inert')).toBe(false);
});
