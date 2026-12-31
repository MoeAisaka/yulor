import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-native', () => ({}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { surfacePressed: 'pressed' } } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));

import { EdgePressable } from './EdgePressable';

const render = (props: Record<string, unknown> = {}) => {
    let tree: any;
    act(() => { tree = create(React.createElement(EdgePressable, { style: { padding: 4 }, ...props })); });
    const node = () => tree.root.findByType('Pressable');
    const style = (state: object = {}) => Object.assign({}, ...[node().props.style({ pressed: false, ...state })].flat(9).filter(Boolean));
    return { node, style };
};

describe('EdgePressable', () => {
    it('answers hover and press with a background and nothing else', () => {
        const { node, style } = render();
        expect(node().props.interaction).toBe('none');
        expect(style()).toEqual({ padding: 4 });
        expect(style({ hovered: true })).toEqual({ padding: 4, backgroundColor: 'pressed' });
        expect(style({ pressed: true })).toEqual({ padding: 4, backgroundColor: 'pressed' });
        expect(render({ tint: 'tint' }).style({ hovered: true }).backgroundColor).toBe('tint');
        expect(render({ disabled: true }).style({ hovered: true })).toEqual({ padding: 4 });
    });

    it('lights up for the keyboard but not for a click', () => {
        const onFocus = vi.fn();
        const { node, style } = render({ onFocus });
        const focus = (visible: boolean) => act(() => node().props.onFocus({ target: { matches: () => visible } }));
        focus(false);
        expect(style()).toEqual({ padding: 4 });
        focus(true);
        expect(style().backgroundColor).toBe('pressed');
        act(() => node().props.onBlur());
        expect(style()).toEqual({ padding: 4 });
        expect(onFocus).toHaveBeenCalledTimes(2);
    });

    it('carries every row that opens or fills a process card', () => {
        const source = (file: string) => readFileSync(resolve(__dirname, file), 'utf8');
        const tags = (file: string, name: string) => source(file).split(`<${name}`).length - 1;
        expect(tags('ToolGroupView.tsx', 'Pressable')).toBe(0);
        expect(tags('ToolGroupView.tsx', 'EdgePressable')).toBe(2);
        // The one left is the text button under a long timeline, outside any card.
        expect(tags('TurnTimeline.tsx', 'Pressable')).toBe(1);
        expect(source('lmc/InChatLiaisonCards.tsx')).toMatch(/<EdgePressable\s+testID="liaison-call-toggle"/);
        expect(source('lmc/OrchestrationCards.tsx')).not.toMatch(/style=\{styles\.(subToggle|evidenceToggle)\}/);
        expect(tags('lmc/OrchestrationCards.tsx', 'EdgePressable')).toBe(8);
    });
});
