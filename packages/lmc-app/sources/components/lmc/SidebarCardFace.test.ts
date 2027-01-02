// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const platform = vi.hoisted(() => ({ OS: 'web' }));
vi.mock('react-native', () => ({
    Platform: platform,
    StyleSheet: { create: (styles: any) => styles },
    View: ({ style, testID, dataSet, pointerEvents, children }: any) => React.createElement('div', {
        'data-testid': testID, 'data-events': pointerEvents, 'data-style': JSON.stringify(Object.assign({}, ...[style].flat(9).filter(Boolean))), 'data-set': JSON.stringify(dataSet ?? {}),
    }, children),
}));
vi.mock('./desktopShell', () => ({ DESKTOP_SIDEBAR_RADIUS: 20 }));
vi.mock('./shellSkinContext', () => ({ useShellTheme: () => ({ dark: false, colors: { surface: '#fff' } }) }));
import { SidebarCardFace } from './SidebarCardFace';

let root: Root;
beforeEach(() => { platform.OS = 'web'; root = createRoot(document.body.appendChild(document.createElement('div'))); });
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });
const node = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const style = (element: HTMLElement) => JSON.parse(element.dataset.style!);

/** Where a part of the face is from the card's own left edge, for a card of this width. */
function spans(width: number) {
    const span = (own: any, [left, right]: [number, number]): [number, number] => {
        const from = own.left === undefined ? right - own.right - own.width : left + own.left;
        return [from, own.width === undefined ? right - own.right : from + own.width];
    };
    const of = (id: string) => { const view = span(style(node(id).parentElement!), [0, width]); return { view, card: span(style(node(id)), view) }; };
    return { edge: of('sidebar-surface-edge'), body: of('sidebar-surface-body') };
}

describe('the sidebar card face', () => {
    it('shows each part of one card exactly once, and keeps all four corners round wherever the body stands', () => {
        act(() => root.render(React.createElement(SidebarCardFace)));
        for (const width of [284, 344]) {
            const { edge, body } = spans(width);
            // The same card, seen through two windows that meet where the corners end.
            expect(edge.card[0]).toBe(0);
            expect(body.card).toEqual([0, width]);
            expect(edge.view[1]).toBe(20);
            expect(body.view[0]).toBe(20);
            // The edge's own right end, its shadow included, never shows.
            expect(edge.card[1] - edge.view[1]).toBeGreaterThanOrEqual(80);
            // Slid all the way it is 48px wide: the right corners are still clear of the edge.
            expect(body.card[1] - (width - 48) - 20).toBeGreaterThanOrEqual(edge.view[1]);
        }
        for (const id of ['sidebar-surface-edge', 'sidebar-surface-body']) {
            expect(style(node(id))).toMatchObject({ borderRadius: 20, borderWidth: 1, backgroundColor: '#fff' });
            expect(style(node(id)).boxShadow).toBeTruthy();
            expect(style(node(id)).transform).toBeUndefined();
            expect(style(node(id).parentElement!)).toMatchObject({ overflow: 'hidden', top: -80, bottom: -80 });
        }
        expect(JSON.parse(node('sidebar-surface-body').dataset.set!)).toHaveProperty('lmcSidebarSurface');
        expect(JSON.parse(node('sidebar-surface-edge').dataset.set!)).not.toHaveProperty('lmcSidebarSurface');
        expect(node('sidebar-surface').dataset.events).toBe('none');
    });

    it('is one plain card on native, where nothing slides', () => {
        platform.OS = 'ios';
        act(() => root.render(React.createElement(SidebarCardFace)));
        expect(node('sidebar-surface').children).toHaveLength(0);
        expect(style(node('sidebar-surface'))).toMatchObject({ left: 0, right: 0, borderRadius: 20 });
    });
});
