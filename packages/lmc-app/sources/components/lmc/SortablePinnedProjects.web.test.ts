// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { surface: 'white' } } }) }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brandInk: 'blue', brandBorder: 'lightblue' }) }));

import { SortablePinnedProjects, projectSlotAt } from './SortablePinnedProjects.web';

describe('SortablePinnedProjects.web', () => {
    let host: HTMLDivElement;
    let root: Root;
    const onReorder = vi.fn();
    const onToggle = vi.fn();
    const onNew = vi.fn();
    const HEIGHT = 40;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('matchMedia', () => ({ matches: true }));
        vi.clearAllMocks();
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
    });
    afterEach(() => {
        act(() => root.unmount());
        host.remove();
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    const render = (ids = ['a', 'b', 'c'], disabled = false) => {
        act(() => root.render(React.createElement(SortablePinnedProjects, {
            ids, disabled, onReorder,
            renderItem: (id: string) => React.createElement('div', null,
                React.createElement('button', { id: `name-${id}`, onClick: () => onToggle(id) }, id),
                React.createElement('button', { id: `new-${id}`, 'data-project-sort-ignore': 'true', onClick: () => onNew(id) }, '+'),
                React.createElement('div', { 'data-project-sort-ignore': 'true' }, React.createElement('span', { id: `row-${id}` }, 'session'))),
        })));
        const at = (top: number, height: number) => () => ({ top, height, bottom: top + height, left: 0, right: 200, width: 200, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
        const sort = host.querySelector('[data-testid="pinned-project-sort"]') as HTMLElement;
        sort.getBoundingClientRect = at(0, HEIGHT * ids.length);
        [...sort.children].filter((node) => node.tagName === 'DIV').forEach((node, index) => { (node as HTMLElement).getBoundingClientRect = at(index * HEIGHT, HEIGHT); });
    };
    const el = (id: string) => document.getElementById(id)!;
    const pointer = (target: EventTarget, type: string, y: number, pointerType = 'mouse', x = 10) => {
        // jsdom has no PointerEvent.
        const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
        Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: pointerType }, isPrimary: { value: true } });
        act(() => { target.dispatchEvent(event); });
    };
    const settle = () => act(() => { vi.advanceTimersByTime(300); });
    const line = () => host.querySelector('[data-testid="pinned-project-drop-line"]');

    it('picks the slot by the pointer, however tall an open folder is', () => {
        const boxes = [{ id: 'a', top: 0, height: 40 }, { id: 'b', top: 40, height: 400 }, { id: 'c', top: 440, height: 40 }];
        expect(projectSlotAt(boxes, 0, 100)).toBe(0);
        expect(projectSlotAt(boxes, 0, 241)).toBe(1);
        expect(projectSlotAt(boxes, 0, 900)).toBe(2);
        expect(projectSlotAt(boxes, 2, 10)).toBe(0);
        expect(projectSlotAt(boxes, 2, 100)).toBe(1);
        expect(projectSlotAt(boxes, 1, 240)).toBe(1);
    });

    it('drags a folder down past two others, with a line at the landing spot, and does not toggle it', () => {
        render();
        pointer(el('name-a'), 'pointerdown', 20);
        pointer(window, 'pointermove', 24);
        expect(line()).toBeNull();
        pointer(window, 'pointermove', 110);
        // The top of the third slot, where the folder will land.
        expect((line() as HTMLElement).style.top).toBe('80px');
        expect(host.querySelector('[data-project-sort-id="a"]')!.getAttribute('data-sort-active')).toBe('true');
        pointer(window, 'pointerup', 110);
        act(() => el('name-a').click());
        expect(onToggle).not.toHaveBeenCalled();
        settle();
        expect(onReorder.mock.calls).toEqual([['a', 'c', true]]);
        expect(line()).toBeNull();
        // The next real click works again.
        act(() => { vi.advanceTimersByTime(1000); });
        act(() => el('name-a').click());
        expect(onToggle).toHaveBeenCalledWith('a');
    });

    it('drags up, and changes nothing when dropped where it was', () => {
        render();
        pointer(el('name-c'), 'pointerdown', 100);
        pointer(window, 'pointermove', 10);
        pointer(window, 'pointerup', 10);
        settle();
        expect(onReorder.mock.calls).toEqual([['c', 'a', false]]);
        pointer(el('name-b'), 'pointerdown', 60);
        pointer(window, 'pointermove', 75);
        pointer(window, 'pointerup', 75);
        settle();
        expect(onReorder).toHaveBeenCalledTimes(1);
    });

    it('cancels on Escape', () => {
        render();
        pointer(el('name-a'), 'pointerdown', 20);
        pointer(window, 'pointermove', 110);
        act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })); });
        pointer(window, 'pointerup', 110);
        settle();
        expect(onReorder).not.toHaveBeenCalled();
        expect(host.querySelector('[data-sort-active="true"]')).toBeNull();
    });

    it('leaves plain clicks, the header buttons and the sessions inside alone', () => {
        render();
        pointer(el('name-b'), 'pointerdown', 60);
        pointer(window, 'pointerup', 60);
        act(() => el('name-b').click());
        expect(onToggle).toHaveBeenCalledWith('b');
        for (const id of ['new-a', 'row-a']) {
            pointer(el(id), 'pointerdown', 20);
            pointer(window, 'pointermove', 110);
            expect(line()).toBeNull();
            pointer(window, 'pointerup', 110);
        }
        act(() => el('new-a').click());
        expect(onNew).toHaveBeenCalledWith('a');
        settle();
        expect(onReorder).not.toHaveBeenCalled();
    });

    it('lets a finger scroll, and drags only after a hold', () => {
        render();
        pointer(el('name-a'), 'pointerdown', 20, 'touch');
        pointer(window, 'pointermove', 110, 'touch');
        expect(line()).toBeNull();
        pointer(window, 'pointerup', 110, 'touch');
        pointer(el('name-a'), 'pointerdown', 20, 'touch');
        act(() => { vi.advanceTimersByTime(400); });
        pointer(window, 'pointermove', 110, 'touch');
        expect(line()).not.toBeNull();
        pointer(window, 'pointerup', 110, 'touch');
        settle();
        expect(onReorder.mock.calls).toEqual([['a', 'c', true]]);
    });

    it('does nothing when disabled, and drops the drag when the list changes under it', () => {
        render(['a', 'b', 'c'], true);
        pointer(el('name-a'), 'pointerdown', 20);
        pointer(window, 'pointermove', 110);
        expect(line()).toBeNull();
        pointer(window, 'pointerup', 110);
        render();
        pointer(el('name-a'), 'pointerdown', 20);
        pointer(window, 'pointermove', 110);
        expect(line()).not.toBeNull();
        render(['b', 'a']);
        pointer(window, 'pointerup', 110);
        settle();
        expect(line()).toBeNull();
        expect(onReorder).not.toHaveBeenCalled();
    });
});
