// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    width: 1280, height: 900, path: '/session/s2', split: null as string | null,
    sessions: [] as any[], locked: [] as string[], unread: new Set<string>(),
    navigate: vi.fn(), route: vi.fn(), newTab: vi.fn(), setZen: vi.fn(), transition: vi.fn((run: () => void) => run()),
}));

// A declaration, so the hoisted mock factories below can already call it.
function dom(tag: string) {
    return React.forwardRef(({ children, testID, onMouseEnter, onMouseLeave, onFocus, onBlur, onPress, dataSet, pointerEvents, accessibilityLabel, style }: any, ref: any) =>
        React.createElement(tag, {
            ref, 'data-testid': testID, onMouseEnter, onMouseLeave, onFocus, onBlur, onClick: onPress, 'data-events': pointerEvents, 'aria-label': accessibilityLabel,
            'data-style': JSON.stringify(typeof style === 'function' ? style({ pressed: false }) : style),
            ...Object.fromEntries(Object.entries(dataSet ?? {}).map(([k, v]) => [`data-${k.toLowerCase()}`, v])),
        }, children));
}

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div') }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { text: 'black', textSecondary: 'gray', surface: 'white', status: { connected: 'green' } } } }),
}));
vi.mock('expo-router', () => ({ usePathname: () => state.path, useRouter: () => ({ navigate: state.route }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', {}, children) }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: ({ kind }: any) => React.createElement('i', { 'data-engine': kind }) }));
vi.mock('./SessionStatusRing', () => ({ SessionStatusRing: ({ tone }: any) => React.createElement('i', { 'data-tone': tone }) }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('./elevation', () => ({ lmcPopoverSurface: () => ({ backgroundColor: 'white' }), lmcPopoverRowSelected: () => 'silver', lmcSurfaceBorder: () => ({}) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/hooks/useLayoutWindowDimensions', () => ({ useLayoutWindowDimensions: () => ({ width: state.width, height: state.height }) }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => state.navigate }));
vi.mock('@/sync/storage', () => ({
    useAllSessions: () => state.sessions,
    useAllMachines: () => [],
    useUnreadSessionIds: () => state.unread,
    useSetting: () => state.locked,
    useLocalSetting: () => state.split,
    useSettingMutable: () => [true, state.setZen],
}));
vi.mock('@/text', () => ({
    t: (key: string, args?: any) => (args ? `${key}:${args.elapsed ?? args.when ?? ''}` : key),
    getCurrentLanguage: () => 'en', isChineseLanguage: () => false,
}));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({ engineKeyForSession: (s: any) => s.metadata.flavor }));
vi.mock('@/utils/lmc/hubWorkerActivity', () => ({ collectWorkingHubIds: () => new Set() }));
vi.mock('@/utils/lmc/openInNewTab', () => ({
    isNewTabGesture: (event: any) => Boolean((event?.nativeEvent ?? event)?.metaKey), openInNewTab: state.newTab,
    NEW_SESSION_PATH: '/new', sessionTabPath: (id: string) => `/session/${id}`,
}));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: (s: any) => s.metadata.name }));
vi.mock('@/utils/sidebarMotion', () => ({ runSidebarTransition: state.transition }));

import { SidebarStageManager, stageSlots, stageStatusText, STAGE_LEAVE_MS } from './SidebarStageManager.web';
import { SidebarStageManager as NativeStage } from './SidebarStageManager';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const now = Date.now();
const make = (id: string, minutesAgo: number, over: any = {}, metadata: any = {}) => ({
    id, createdAt: now, active: true, activeAt: now, thinking: false, thinkingAt: 0, presence: 'online', agentState: null,
    metadata: { name: `Title ${id}`, flavor: 'claude', lastMeaningfulMessageAt: now - minutesAgo * 60_000, ...metadata }, ...over,
});

let root: Root;
let host: HTMLElement;
let composerLeft = 212;
let composer: HTMLElement | null = null;
const addComposer = () => {
    composer = document.createElement('textarea');
    composer.setAttribute('data-lmc-text-input', 'true');
    Object.defineProperty(composer, 'offsetWidth', { value: 600 });
    composer.getBoundingClientRect = () => ({ left: composerLeft }) as DOMRect;
    document.body.appendChild(composer);
};
const get = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
let inset = 48;
// The component is memoized; a new inset lets it read the changed store mocks.
const render = () => act(() => root.render(React.createElement(SidebarStageManager, { topInset: ++inset })));
const hover = (init: MouseEventInit = {}) => act(() => { get('stage-manager')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, ...init })); });
const leave = () => act(() => { get('stage-manager')!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
const click = (id: string, init: MouseEventInit = {}) => act(() => { get(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, ...init })); });
const deck = () => get('stage-manager-deck')?.getAttribute('data-lmcstagedeck');
const cards = () => [...host.querySelectorAll('[data-testid^="stage-card-s"]')].map((n) => (n as HTMLElement).dataset.testid!.slice(11));

beforeEach(() => {
    vi.useFakeTimers();
    inset = 48;
    vi.clearAllMocks();
    Object.assign(state, {
        width: 1280, height: 900, path: '/session/s2', locked: [], unread: new Set(['s4']),
        sessions: [
            make('s1', 9, { agentState: { requests: { r: { tool: 'Bash', arguments: {} } } } }),
            make('s2', 2, {}, { flavor: 'codex' }),
            make('s3', 5, { thinking: true, thinkingAt: now - 60_000 }),
            make('s4', 30),
        ],
    });
    state.split = null;
    composerLeft = 212;
    addComposer();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); composer?.remove(); vi.useRealTimers(); });

describe('SidebarStageManager', () => {
    it('shows one thumbnail per session at rest, with the deck closed and out of the way', () => {
        render();
        expect(host.querySelectorAll('[data-testid^="stage-thumb-s"]')).toHaveLength(4);
        expect(host.querySelectorAll('[data-testid="stage-thumb-active"]')).toHaveLength(1);
        expect(get('stage-thumb-s2')!.querySelector('[data-testid="stage-thumb-active"]')).toBeTruthy();
        expect([...get('stage-manager-rail')!.querySelectorAll('[data-engine]')].map((n) => n.getAttribute('data-engine'))).toEqual(['claude', 'claude', 'claude', 'codex']);
        expect(deck()).toBe('closed');
        expect(get('stage-manager-deck')!.dataset.events).toBe('none');
        expect(get('stage-manager')!.parentElement!.dataset.events).toBe('box-none');
    });

    it('stays away on a narrow window, with nothing to show, and off the web', () => {
        state.width = 959; render(); expect(host.innerHTML).toBe('');
        state.width = 960; render(); expect(get('stage-manager')).toBeTruthy();
        state.sessions = []; render(); expect(host.innerHTML).toBe('');
        expect(NativeStage({ topInset: 48 })).toBeNull();
    });

    it('tucks into thin ticks when the chat starts too close to the edge, and still opens the deck', () => {
        composerLeft = 30; render();
        expect(host.querySelectorAll('[data-testid^="stage-thumb-s"]')).toHaveLength(0);
        expect(host.querySelectorAll('[data-testid^="stage-tick-s"]')).toHaveLength(4);
        expect(get('stage-manager')!.parentElement!.dataset.style).toContain('"width":12');
        hover();
        expect(deck()).toBe('open');
        composerLeft = 212; state.split = 's3'; render();
        expect(host.querySelectorAll('[data-testid^="stage-thumb-s"]')).toHaveLength(4);
    });

    it('stays tucked in a chat without a message box, and waits for one that mounts late', () => {
        composer!.remove(); render();
        expect(host.querySelectorAll('[data-testid^="stage-tick-s"]')).toHaveLength(4);
        addComposer();
        act(() => { vi.advanceTimersByTime(250); });
        expect(host.querySelectorAll('[data-testid^="stage-thumb-s"]')).toHaveLength(4);
        composer!.remove(); state.path = '/settings'; render();
        expect(host.querySelectorAll('[data-testid^="stage-thumb-s"]')).toHaveLength(4);
    });

    it('opens on hover and lists title, state, time and marks', () => {
        render(); hover();
        expect(deck()).toBe('open');
        expect(get('stage-manager-deck')!.dataset.events).toBe('auto');
        expect(cards()).toEqual(['s1', 's3', 's4', 's2']);
        expect(get('stage-card-s1')!.textContent).toContain('Reply');
        expect(get('stage-card-s3')!.textContent).toBe('Title s3Lmc.ring.working1m');
        expect(get('stage-card-s4')!.querySelector('[data-testid="stage-card-unread"]')).toBeTruthy();
        expect(get('stage-card-s2')!.querySelector('[data-testid="stage-card-active"]')).toBeTruthy();
        expect(host.querySelectorAll('button button')).toHaveLength(0);
    });

    it('waits 180ms after the pointer leaves, and a return in time keeps it open', () => {
        render(); hover(); leave();
        act(() => { vi.advanceTimersByTime(STAGE_LEAVE_MS - 1); });
        expect(deck()).toBe('open');
        hover();
        act(() => { vi.advanceTimersByTime(1000); });
        expect(deck()).toBe('open');
        leave();
        act(() => { vi.advanceTimersByTime(STAGE_LEAVE_MS); });
        expect(deck()).toBe('closed');
        expect(STAGE_LEAVE_MS).toBe(180);
    });

    it('ignores a pointer that passes with a button held down', () => {
        render(); hover({ buttons: 1 });
        expect(deck()).toBe('closed');
    });

    it('switches session on click and closes without opening the sidebar', () => {
        render(); hover(); click('stage-card-s3');
        expect(state.navigate).toHaveBeenCalledExactlyOnceWith('s3');
        expect(state.setZen).not.toHaveBeenCalled();
        expect(deck()).toBe('closed');
        hover(); click('stage-card-s4', { metaKey: true });
        expect(state.newTab).toHaveBeenCalledExactlyOnceWith('/session/s4');
        expect(state.navigate).toHaveBeenCalledTimes(1);
    });

    it('starts a session, and only the footer opens the full sidebar', () => {
        render(); hover(); click('stage-manager-new');
        expect(state.route).toHaveBeenCalledExactlyOnceWith('/new');
        expect(state.setZen).not.toHaveBeenCalled();
        hover(); click('stage-manager-expand');
        expect(state.transition).toHaveBeenCalledTimes(1);
        expect(state.setZen).toHaveBeenCalledExactlyOnceWith(false);
    });

    it('opens on keyboard focus; Escape closes it, drops the focus and goes no further', () => {
        render();
        act(() => get('stage-card-s1')!.focus());
        expect(deck()).toBe('open');
        const outside = vi.fn();
        document.addEventListener('keydown', outside);
        const press = (init: KeyboardEventInit) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
        press({ key: 'Escape', isComposing: true });
        expect(deck()).toBe('open');
        outside.mockClear();
        press({ key: 'Escape' });
        expect(deck()).toBe('closed');
        expect(outside).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(document.body);
        press({ key: 'Escape' });
        expect(outside).toHaveBeenCalledTimes(1);
        document.removeEventListener('keydown', outside);
    });

    it('closes on a press outside', () => {
        render(); hover();
        act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
        expect(deck()).toBe('closed');
    });

    it('keeps cards in place while open and sorts again once closed', () => {
        render(); hover();
        state.sessions = state.sessions.map((s) => (s.id === 's2' ? { ...s, agentState: { requests: { r: { tool: 'Bash', arguments: {} } } } } : s));
        render();
        expect(cards()).toEqual(['s1', 's3', 's4', 's2']);
        expect(get('stage-card-s2')!.textContent).toContain('Reply');
        leave(); act(() => { vi.advanceTimersByTime(STAGE_LEAVE_MS); });
        expect(cards()).toEqual(['s2', 's1', 's3', 's4']);
    });

    it('says how many sessions did not fit, and fits a short window', () => {
        state.sessions = Array.from({ length: 9 }, (_, i) => make(`s${i}`, i));
        render(); hover();
        expect(cards()).toHaveLength(6);
        expect(get('stage-manager-expand')!.textContent).toBe('Show full list · 3 more');
        expect(stageSlots(852)).toBe(6);
        expect(stageSlots(300)).toBe(3);
        expect(stageSlots(120)).toBe(0);
    });

    it('does not repeat the time in the second line', () => {
        const line = { text: 'x · 5m ago', trailing: '5m ago', needsReply: false } as const;
        expect(stageStatusText({ ...line, tone: 'idle' }, 'idle')).toBe('Lmc.ring.idle');
        expect(stageStatusText({ ...line, tone: 'idle' }, 'working')).toBe('Lmc.ring.working');
        expect(stageStatusText({ ...line, tone: 'offline' }, 'offline')).toBe('Lmc.ring.disconnected');
        expect(stageStatusText({ ...line, tone: 'working', text: 'Goal' }, 'working')).toBe('Goal');
    });

    it('is mounted for the collapsed desktop sidebar only, and moves nothing but opacity and transform', () => {
        const navigator = readFileSync(resolve(__dirname, '../SidebarNavigator.tsx'), 'utf8');
        expect(navigator).toMatch(/\{isDesktopLayout && !showSidebar && <SidebarStageManager /);
        const source = readFileSync(resolve(__dirname, 'SidebarStageManager.web.tsx'), 'utf8');
        expect(source).toContain('prefers-reduced-motion:reduce');
        expect(source).not.toMatch(/transition:[^;}]*(width|left|margin|all)/);
        expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    });
});
