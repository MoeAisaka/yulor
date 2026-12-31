// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({ path: '/', config: null as any, dark: false, width: 1400, content: 800 as number | `${number}%` }));
vi.mock('react-native', async () => {
    const React = await import('react');
    const dom = (tag: string) => ({ children, testID, pointerEvents, style, source, onLayout }: any) => {
        React.useEffect(() => { onLayout?.({ nativeEvent: { layout: { width: state.width, height: 700 } } }); }, [onLayout, state.width]);
        return React.createElement(tag, { 'data-testid': testID, 'data-pointer': pointerEvents, 'data-style': JSON.stringify(style ?? {}), ...(source ? { 'data-src': source.uri } : {}) }, children);
    };
    return { Platform: { OS: 'web' }, View: dom('div'), Image: dom('i') };
});
vi.mock('expo-router', () => ({ usePathname: () => state.path }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: state.dark, colors: { surface: '#STOCK', text: '#STOCK' } } }) }));
vi.mock('@/sync/useMemberHonors', () => ({ useEquippedShellSkin: () => state.config, useHonorAssetUrl: (url: string | null | undefined) => url ?? null }));

import { DEFAULT_SHELL_SKIN_TOKENS } from '@/utils/lmc/shellSkin';
import { MainShellBackdrop, MainShellSkinProvider, stickerFitsGutter } from './MainShellSkin';
import { useShellSkinVars, useShellTheme } from './shellSkinContext';

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
function Chat() {
    const theme = useShellTheme('canvas');
    const ref = React.useRef<HTMLDivElement>(null);
    useShellSkinVars(ref, 'canvas');
    return React.createElement('div', { ref, id: 'chat', 'data-surface': theme.colors.surface }, React.createElement(MainShellBackdrop, { key: state.width, contentWidth: state.content }), createPortal(React.createElement('div', { id: 'dialog' }), document.body));
}
/** A dialog's own place in the tree: beside the provider, as the app's modals are. */
function Outside() {
    return React.createElement('div', { id: 'outside', 'data-surface': useShellTheme('canvas').colors.surface });
}
const render = () => act(() => root.render(React.createElement(React.Fragment, null, React.createElement(MainShellSkinProvider, null, React.createElement(Chat)), React.createElement(Outside))));
const at = (id: string) => document.getElementById(id)!;
const byTest = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeEach(() => {
    state.path = '/session/abc';
    state.dark = false;
    state.width = 1400;
    state.content = 800;
    state.config = { light: DEFAULT_SHELL_SKIN_TOKENS.light, dark: DEFAULT_SHELL_SKIN_TOKENS.dark, backgroundImageFile: `${'a'.repeat(32)}.png`, cornerStickerFile: `${'b'.repeat(32)}.png`, cornerStickerSize: 64, cornerStickerPosition: 'top-right' };
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('dresses the chat in the colours of the current mode and draws picture, veil and sticker out of the pointer’s way', () => {
    render();
    expect(at('chat').dataset.surface).toBe(DEFAULT_SHELL_SKIN_TOKENS.light.canvasBg);
    expect(at('chat').style.getPropertyValue('--colors-surface')).toBe(DEFAULT_SHELL_SKIN_TOKENS.light.canvasBg);
    expect(byTest('main-shell-backdrop')!.dataset.pointer).toBe('none');
    expect(JSON.parse(byTest('main-shell-picture')!.dataset.style!).opacity).toBeLessThanOrEqual(0.18);
    expect(byTest('main-shell-scrim')).not.toBeNull();
    expect(byTest('main-shell-sticker')!.parentElement!.dataset.pointer).toBe('none');
    state.dark = true;
    render();
    expect(at('chat').dataset.surface).toBe(DEFAULT_SHELL_SKIN_TOKENS.dark.canvasBg);
});

it('draws the sticker only in a margin that is wide enough beside the words', () => {
    for (const [width, content, drawn] of [[1400, 800, true], [900, 800, false], [390, 800, false], [390, Number.POSITIVE_INFINITY, false], [1400, '90%', false], [3200, '90%', true]] as const) {
        state.width = width;
        state.content = content;
        render();
        expect(byTest('main-shell-sticker') !== null, `${width} / ${content}`).toBe(drawn);
        // The colour and the faint picture stay either way.
        expect(byTest('main-shell-picture')).not.toBeNull();
    }
    // At the narrowest pane that has one, its inner edge is still outside the column.
    let pane = 800;
    while (!stickerFitsGutter(pane, 800, 72)) pane += 1;
    expect(pane - 16 - 72).toBeGreaterThan((pane + 800) / 2);
});

it('sets nothing on the page root, on a dialog or beside the shell', () => {
    render();
    expect(at('outside').dataset.surface).toBe('#STOCK');
    expect(at('chat').contains(at('dialog'))).toBe(false);
    for (const node of [document.documentElement, document.body, at('dialog')]) expect(node.style.getPropertyValue('--colors-surface')).toBe('');
});

it('takes itself off on every other page and puts itself back on return', () => {
    render();
    for (const path of ['/settings/appearance', '/resources', '/briefings', '/session/abc/files']) {
        state.path = path;
        render();
        expect(at('chat').dataset.surface).toBe('#STOCK');
        expect(at('chat').style.getPropertyValue('--colors-surface')).toBe('');
        expect(byTest('main-shell-backdrop')).toBeNull();
    }
    state.path = '/new';
    render();
    expect(byTest('main-shell-backdrop')).not.toBeNull();
});

it('shows the stock look for an unreadable palette', () => {
    state.config = { ...state.config, dark: { ...state.config.dark, canvasText: state.config.dark.canvasBg } };
    render();
    expect(at('chat').dataset.surface).toBe('#STOCK');
    expect(byTest('main-shell-backdrop')).toBeNull();
});
