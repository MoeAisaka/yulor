// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    height: 900, path: '/session/s2',
    sessions: [] as any[], locked: [] as string[], unread: new Set<string>(),
    navigate: vi.fn(), newTab: vi.fn(), expand: vi.fn(),
}));

// A declaration, so the hoisted mock factories below can already call it.
function dom(tag: string) {
    return React.forwardRef(({ children, testID, onPress, onClick, dataSet, pointerEvents, accessibilityLabel, accessibilityRole, role, style, tabIndex, onMouseEnter, onMouseLeave, onFocus, onBlur, onKeyDown, 'aria-hidden': hidden, 'aria-expanded': expanded }: any, ref: any) =>
        React.createElement(tag, {
            ref, 'data-testid': testID, onMouseEnter, onMouseLeave, onFocus, onBlur, onKeyDown, tabIndex, role: role ?? (tag === 'button' ? undefined : accessibilityRole),
            onClick: onPress ?? onClick, 'data-events': pointerEvents, 'aria-label': accessibilityLabel, 'aria-hidden': hidden, 'aria-expanded': expanded,
            'data-style': JSON.stringify(typeof style === 'function' ? style({ pressed: false }) : style),
            ...Object.fromEntries(Object.entries(dataSet ?? {}).map(([k, v]) => [`data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, v])),
        }, children));
}

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div') }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { text: 'black', textSecondary: 'gray', surface: 'white', status: { connected: 'green' } } } }),
}));
vi.mock('expo-router', () => ({ usePathname: () => state.path }));
vi.mock('./desktopShell', () => ({ DESKTOP_NAV_RAIL_WIDTH: 64 }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', {}, children) }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: ({ kind }: any) => React.createElement('i', { 'data-engine': kind }) }));
vi.mock('./SessionStatusRing', () => ({ SessionStatusRing: ({ tone }: any) => React.createElement('i', { 'data-tone': tone }) }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('./elevation', () => ({ lmcPopoverSurface: () => ({ backgroundColor: 'white' }), lmcPopoverRowSelected: () => 'silver', lmcSurfaceBorder: () => ({}) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/hooks/useLayoutWindowDimensions', () => ({ useLayoutWindowDimensions: () => ({ width: 1280, height: state.height }) }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => state.navigate }));
vi.mock('@/sync/storage', () => ({
    useAllSessions: () => state.sessions,
    useAllMachines: () => [],
    useUnreadSessionIds: () => state.unread,
    useSetting: () => state.locked,
}));
vi.mock('@/text', () => ({
    t: (key: string, args?: any) => (args ? `${key}:${args.elapsed ?? args.when ?? ''}` : key),
    getCurrentLanguage: () => 'en', isChineseLanguage: () => false,
}));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({ engineKeyForSession: (s: any) => s.metadata.flavor }));
vi.mock('@/utils/lmc/hubWorkerActivity', () => ({ collectWorkingHubIds: () => new Set() }));
vi.mock('@/utils/lmc/openInNewTab', () => ({
    isNewTabGesture: (event: any) => Boolean((event?.nativeEvent ?? event)?.metaKey), openInNewTab: state.newTab,
    sessionTabPath: (id: string) => `/session/${id}`,
}));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: (s: any) => s.metadata.name }));

import { SidebarStageManager, stageDeckTop, stageSlots, stageStatusText, STAGE_LEAVE_MS } from './SidebarStageManager.web';
import { SidebarStageManager as NativeStage } from './SidebarStageManager';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const now = Date.now();
const make = (id: string, minutesAgo: number, over: any = {}, metadata: any = {}) => ({
    id, createdAt: now, active: true, activeAt: now, thinking: false, thinkingAt: 0, presence: 'online', agentState: null,
    metadata: { name: `Title ${id}`, flavor: 'claude', lastMeaningfulMessageAt: now - minutesAgo * 60_000, ...metadata }, ...over,
});

let root: Root;
let host: HTMLElement;
// The deck hangs on the page itself, so everything is looked up in the document.
const get = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
// The component is memoized; a new callback lets it read the changed store mocks.
const render = (props: { visible?: boolean; maxHeight?: number } = {}) => act(() => root.render(React.createElement('div', { 'data-lmc-nav-rail': 'open' },
    React.createElement('button', { 'data-testid': 'rail-above' }),
    React.createElement(SidebarStageManager, { visible: true, maxHeight: 400, onExpand: () => state.expand(), ...props }),
    React.createElement('button', { 'data-testid': 'rail-below' }),
)));
const over = (id: string, init: MouseEventInit = {}) => act(() => { get(id)!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, ...init })); });
const out = (id: string, to: Element = document.body) => act(() => { get(id)!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: to })); });
const hover = (init: MouseEventInit = {}) => over('stage-manager', init);
const leave = () => out('stage-manager');
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const click = (id: string, init: MouseEventInit = {}) => act(() => { get(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })); });
const press = (init: KeyboardEventInit) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
const deck = () => get('stage-manager-deck')?.dataset.lmcStageDeck;
const focused = () => (document.activeElement as HTMLElement).dataset.testid;
const thumbs = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="stage-thumb-s"]')].map((n) => n.dataset.testid!.slice(12));
const cards = () => [...document.querySelectorAll<HTMLElement>('[data-testid^="stage-card-s"]')].map((n) => n.dataset.testid!.slice(11));

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.assign(state, {
        height: 900, path: '/session/s2', locked: [], unread: new Set(['s4']),
        sessions: [
            make('s1', 9, { agentState: { requests: { r: { tool: 'Bash', arguments: {} } } } }),
            make('s2', 2, {}, { flavor: 'codex' }),
            make('s3', 5, { thinking: true, thinkingAt: now - 60_000 }),
            make('s4', 30),
        ],
    });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('SidebarStageManager', () => {
    it('shows one thumbnail per session at rest, with the deck closed and out of the way', () => {
        render();
        expect(thumbs()).toEqual(['s1', 's3', 's4', 's2']);
        expect(document.querySelectorAll('[data-testid="stage-thumb-active"]')).toHaveLength(1);
        expect(get('stage-thumb-s2')!.querySelector('[data-testid="stage-thumb-active"]')).toBeTruthy();
        expect([...get('stage-manager')!.querySelectorAll('[data-engine]')].map((n) => n.getAttribute('data-engine'))).toEqual(['claude', 'claude', 'claude', 'codex']);
        expect(deck()).toBe('closed');
        expect(get('stage-manager-bridge')!.dataset.events).toBe('none');
        expect(get('stage-manager-deck')!.getAttribute('aria-hidden')).toBe('true');
    });

    it('draws nothing at all, hairlines included, without sessions or room, and off the web', () => {
        const bare = '<div data-lmc-nav-rail="open"><button data-testid="rail-above"></button><button data-testid="rail-below"></button></div>';
        render({ maxHeight: 60 });
        expect(host.innerHTML).toBe(bare);
        expect(get('stage-manager-deck')).toBeNull();
        state.sessions = [];
        render();
        expect(host.innerHTML).toBe(bare);
        expect(NativeStage({ visible: true, maxHeight: 400, onExpand: () => {} })).toBeNull();
    });

    it('hangs the deck on the page beside the rail, level with the strip and always on screen', () => {
        render(); hover();
        const bridge = get('stage-manager-bridge')!;
        expect(bridge.parentElement).toBe(document.body);
        expect(JSON.parse(bridge.dataset.style!)).toMatchObject({ position: 'fixed', zIndex: 1050, left: 64, paddingLeft: 6 });
        expect(stageDeckTop(300, 4, 900)).toBe(266);
        expect(stageDeckTop(20, 4, 900)).toBe(12);
        const top = stageDeckTop(500, 6, 600);
        expect(top + 34 + 6 * 48 + 45).toBe(600 - 12);
    });

    it('opens on hover and lists title, state, time and marks', () => {
        render(); hover();
        expect(deck()).toBe('open');
        expect(get('stage-manager-bridge')!.dataset.events).toBe('auto');
        expect(cards()).toEqual(['s1', 's3', 's4', 's2']);
        expect(get('stage-card-s1')!.textContent).toContain('Reply');
        expect(get('stage-card-s3')!.textContent).toBe('Title s3Lmc.ring.working1m');
        expect(get('stage-card-s4')!.querySelector('[data-testid="stage-card-unread"]')).toBeTruthy();
        expect(get('stage-card-s2')!.querySelector('[data-testid="stage-card-active"]')).toBeTruthy();
        expect(document.querySelectorAll('button button, [role="button"] button, button [role="button"]')).toHaveLength(0);
    });

    it('stays shut while the pointer is on the rail\'s own buttons', () => {
        render();
        for (const id of ['rail-above', 'rail-below']) { over(id); wait(500); expect(deck()).toBe('closed'); }
    });

    it('stays open across the gap to the deck, and closes 180ms after the pointer leaves both', () => {
        render(); hover(); leave(); wait(STAGE_LEAVE_MS - 1);
        expect(deck()).toBe('open');
        over('stage-manager-bridge'); wait(1000);
        expect(deck()).toBe('open');
        out('stage-manager-bridge'); wait(STAGE_LEAVE_MS);
        expect(deck()).toBe('closed');
        expect(STAGE_LEAVE_MS).toBe(180);
    });

    it('closes at once when the open sidebar covers the rail, and does not come back by itself', () => {
        render(); hover();
        render({ visible: false });
        expect(get('stage-manager-deck')).toBeNull();
        expect(thumbs()).toHaveLength(4);
        render();
        expect(deck()).toBe('closed');
    });

    it('ignores a pointer that passes with a button held down', () => {
        render(); hover({ buttons: 1 });
        expect(deck()).toBe('closed');
    });

    it('switches session from a card or a thumbnail and closes without opening the sidebar', () => {
        render(); hover(); click('stage-card-s3');
        expect(state.navigate).toHaveBeenCalledExactlyOnceWith('s3');
        expect(deck()).toBe('closed');
        hover(); click('stage-card-s4', { metaKey: true });
        expect(state.newTab).toHaveBeenCalledExactlyOnceWith('/session/s4');
        hover(); click('stage-thumb-s1');
        expect(state.navigate.mock.calls).toEqual([['s3'], ['s1']]);
        expect(state.expand).not.toHaveBeenCalled();
    });

    it('opens the full sidebar from the footer only', () => {
        render(); hover(); click('stage-manager-expand');
        expect(state.expand).toHaveBeenCalledTimes(1);
        expect(deck()).toBe('closed');
    });

    it('walks into the deck and back out with the keyboard', () => {
        render();
        act(() => get('stage-manager')!.focus());
        expect(deck()).toBe('open');
        press({ key: 'Tab' });
        expect(focused()).toBe('stage-card-s1');
        press({ key: 'ArrowDown' });
        expect(focused()).toBe('stage-card-s3');
        press({ key: 'ArrowUp' }); press({ key: 'ArrowUp' });
        expect(focused()).toBe('stage-manager-expand');
        press({ key: 'Tab' });
        expect(focused()).toBe('rail-below');
        expect(deck()).toBe('closed');
        act(() => get('stage-manager')!.focus());
        press({ key: 'Tab' }); press({ key: 'Tab', shiftKey: true });
        expect([focused(), deck()]).toEqual(['stage-manager', 'open']);
    });

    it('Escape closes the deck, puts the focus back on the strip and goes no further', () => {
        render();
        act(() => get('stage-manager')!.focus());
        press({ key: 'Enter' });
        const outside = vi.fn();
        document.addEventListener('keydown', outside);
        press({ key: 'Escape', isComposing: true });
        expect(deck()).toBe('open');
        outside.mockClear();
        press({ key: 'Escape' });
        expect([deck(), focused()]).toEqual(['closed', 'stage-manager']);
        expect(outside).not.toHaveBeenCalled();
        press({ key: 'Escape' });
        expect(outside).toHaveBeenCalledTimes(1);
        document.removeEventListener('keydown', outside);
    });

    it('closes on a press outside, not on one inside', () => {
        render(); hover();
        act(() => { get('stage-card-s1')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        expect(deck()).toBe('open');
        act(() => { get('rail-below')!.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        expect(deck()).toBe('closed');
    });

    it('keeps cards in place while open and sorts again once closed', () => {
        render(); hover();
        state.sessions = state.sessions.map((s) => (s.id === 's2' ? { ...s, agentState: { requests: { r: { tool: 'Bash', arguments: {} } } } } : s));
        render();
        expect(cards()).toEqual(['s1', 's3', 's4', 's2']);
        expect(get('stage-card-s2')!.textContent).toContain('Reply');
        leave(); wait(STAGE_LEAVE_MS);
        expect(cards()).toEqual(['s2', 's1', 's3', 's4']);
    });

    it('shows as many thumbnails as fit, and says how many did not', () => {
        state.sessions = Array.from({ length: 9 }, (_, i) => make(`s${i}`, i));
        render(); hover();
        expect(cards()).toHaveLength(6);
        expect(get('stage-manager-expand')!.textContent).toBe('Show full list · 3 more');
        render({ maxHeight: 180 });
        expect(thumbs()).toHaveLength(3);
        expect([stageSlots(1000), stageSlots(72), stageSlots(71), stageSlots(0)]).toEqual([6, 1, 0, 0]);
    });

    it('does not repeat the time in the second line', () => {
        const line = { text: 'x · 5m ago', trailing: '5m ago', needsReply: false } as const;
        expect(stageStatusText({ ...line, tone: 'idle' }, 'idle')).toBe('Lmc.ring.idle');
        expect(stageStatusText({ ...line, tone: 'idle' }, 'working')).toBe('Lmc.ring.working');
        expect(stageStatusText({ ...line, tone: 'offline' }, 'offline')).toBe('Lmc.ring.disconnected');
        expect(stageStatusText({ ...line, tone: 'working', text: 'Goal' }, 'working')).toBe('Goal');
    });

    it('moves nothing but opacity and transform, and nothing at all when motion is off', () => {
        const source = readFileSync(resolve(__dirname, 'SidebarStageManager.web.tsx'), 'utf8');
        expect(source).toContain('prefers-reduced-motion:reduce');
        expect(source).toContain('html[data-lmc-motion="off"] [data-lmc-stage-deck]{transition:none');
        expect(source).not.toMatch(/transition:[^;}]*(width|left|margin|all)/);
        expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });
});
