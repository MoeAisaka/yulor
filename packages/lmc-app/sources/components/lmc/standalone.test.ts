// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    viewing: null as string | null, focused: true, canGoBack: true, desktop: true, collapsed: true, order: [] as string[],
    history: { index: 1, routes: [{ name: 'index' }, { name: 'usage' }] },
    navigate: vi.fn(), back: vi.fn(), drawer: vi.fn(),
}));
vi.mock('expo-router', () => {
    const router = { navigate: (to: unknown) => { state.order.push('navigate'); state.navigate(to); }, back: state.back, canGoBack: () => state.canGoBack };
    return { router, useRouter: () => router, Redirect: 'i', useNavigation: () => ({ isFocused: () => state.focused, getState: () => state.history }) };
});
vi.mock('@/modal', () => ({ Modal: { hideAll: () => state.order.push('hideAll') } }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ currentViewingSessionId: state.viewing }) } }));
const dom = vi.hoisted(() => (tag: string) => ({ children, testID, onPress, accessibilityLabel, style }: any) => {
    const flat = Object.assign({}, ...[typeof style === 'function' ? style({ pressed: false }) : style].flat(9).filter(Boolean));
    return React.createElement(tag, { 'data-testid': testID, 'aria-label': accessibilityLabel, onClick: onPress, 'data-style': JSON.stringify(flat) }, children);
});
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div') }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { text: 'black' } } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/navigation/headerMetrics', () => ({ DESKTOP_HEADER_HEIGHT: 48, resolveWebTopSafeAreaInset: (top: number) => top }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('./desktopShell', () => ({
    useDesktopPane: () => ({ desktop: state.desktop, width: state.desktop ? 1216 : 390 }),
    useDesktopShellCanvas: () => 'canvas', useSidebarCollapse: () => ({ collapsed: state.collapsed }),
}));
vi.mock('./sessionDrawerStore', () => ({ openSessionDrawer: state.drawer }));

import { idParam, isStandalonePath, knownParam, resolveStandaloneExit, STANDALONE_PAGES, standalonePageOf } from '@/utils/lmc/standalonePages';
import { StandalonePage, useLeaveStandalone, useStandaloneRequest } from './StandalonePage';
import { contextSessionId, openStandalonePage, useStandaloneStore } from './standaloneNavigation';

let host: HTMLElement;
let root: Root;
const style = (el: Element) => JSON.parse(el.getAttribute('data-style')!);

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    Object.assign(state, { viewing: null, focused: true, canGoBack: true, desktop: true, collapsed: true, order: [], history: { index: 1, routes: [{ name: 'index' }, { name: 'usage' }] } });
    useStandaloneStore.setState({ request: null, originSessionId: null });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('standalone paths', () => {
    it('are the five modules, the reading room and the resource center', () => {
        for (const path of [...STANDALONE_PAGES, '/settings/', '/briefings', '/briefings/a', '/resources', '/resources/a']) expect(isStandalonePath(path), path).toBe(true);
        for (const path of ['/', '/new', '/session/a', '/settings/agents', '/usagex', '/community/a', null, undefined]) expect(isStandalonePath(path), String(path)).toBe(false);
        expect(standalonePageOf('/briefings')).toBeNull();
    });
    it('take only known values from an address', () => {
        expect(knownParam(['b', 'a'], ['a', 'b'])).toBe('b');
        expect(knownParam('c', ['a', 'b'])).toBeUndefined();
        expect([idParam(' x '), idParam(''), idParam('x'.repeat(201)), idParam(undefined)]).toEqual(['x', undefined, undefined, undefined]);
    });
    it('lead back to the work, never to the landing page or another module', () => {
        const exit = (beneath: string | null, originSessionId: string | null) => resolveStandaloneExit({ history: { routes: [...(beneath ? [{ name: beneath }] : []), { name: 'usage' }] }, originSessionId });
        expect(exit('session/[id]', 's1')).toEqual({ kind: 'back' });
        for (const beneath of ['index', 'marketplace', null]) {
            expect(exit(beneath, 's1')).toEqual({ kind: 'session', sessionId: 's1' });
            expect(exit(beneath, null)).toEqual({ kind: 'new' });
        }
    });
});

describe('opening a page', () => {
    it('puts dialogs away first, keeps only given parameters, and remembers the chat across pages', () => {
        state.viewing = 's1';
        openStandalonePage('/marketplace', { tab: 'skill', item: undefined });
        expect(state.order).toEqual(['hideAll', 'navigate']);
        expect(state.navigate).toHaveBeenCalledWith({ pathname: '/marketplace', params: { tab: 'skill' } });
        // The chat lost the focus; a module still acts on it.
        state.viewing = null;
        openStandalonePage('/usage');
        expect(contextSessionId()).toBe('s1');
        state.viewing = 's2';
        expect(contextSessionId()).toBe('s2');
    });
    it('starts a page over when it is asked for while it is open, and no other page', () => {
        let count = -1;
        const Probe = () => { count = useStandaloneRequest('/community'); return null; };
        act(() => root.render(React.createElement(Probe)));
        expect(count).toBe(0);
        act(() => openStandalonePage('/usage'));
        expect(count).toBe(0);
        act(() => openStandalonePage('/community'));
        expect(count).toBe(2);
        state.focused = false;
        act(() => openStandalonePage('/community'));
        expect(count).toBe(2);
    });
});

describe('leaving a page', () => {
    const leave = () => {
        vi.useFakeTimers();
        let go!: () => void;
        const Probe = () => { go = useLeaveStandalone(); return null; };
        act(() => root.render(React.createElement(Probe)));
        go();
    };
    it('goes back to the chat it was opened from', () => {
        useStandaloneStore.setState({ originSessionId: 's/1' });
        leave();
        expect(state.navigate).not.toHaveBeenCalled();
        vi.runAllTimers();
        expect(state.navigate).toHaveBeenCalledWith('/session/s%2F1');
    });
    it('does not undo a navigation that was asked for along with it', () => {
        leave();
        state.focused = false;
        vi.runAllTimers();
        expect([state.navigate.mock.calls.length, state.back.mock.calls.length]).toEqual([0, 0]);
    });
});

describe('the page itself', () => {
    const draw = () => { act(() => root.render(React.createElement(StandalonePage, { key: String(Math.random()), title: 'Name', testID: 'page' } as any, 'body'))); return host.querySelector('[data-testid="page"]')!; };
    it('stands on the ground of the sidebar without a line, clear of Back and Forward', () => {
        const page = draw();
        expect(style(page).backgroundColor).toBe('canvas');
        expect(host.innerHTML).not.toMatch(/border(?:Left|Right|Top|Bottom)?Width/);
        expect(host.querySelector('[data-testid="standalone-menu"]')).toBeNull();
        expect(style(page.firstElementChild!.firstElementChild!)).toMatchObject({ minHeight: 48, paddingLeft: 84 });
        state.collapsed = false;
        expect(style(draw().firstElementChild!.firstElementChild!).paddingLeft).toBe(24);
    });
    it('opens the session drawer from a 40 by 40 button on a phone', () => {
        state.desktop = false;
        draw();
        const button = host.querySelector<HTMLElement>('[data-testid="standalone-menu"]')!;
        expect(style(button)).toMatchObject({ width: 40, height: 40 });
        act(() => button.click());
        expect(state.drawer).toHaveBeenCalledOnce();
    });
});
