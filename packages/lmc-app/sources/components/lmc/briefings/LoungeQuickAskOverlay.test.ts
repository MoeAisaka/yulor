// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    width: 1200, focused: true, path: '/briefings',
    store: null as any,
    navigate: vi.fn(), send: vi.fn(async (_id: string, _text: string) => {}), visible: vi.fn(), abort: vi.fn(async (_id: string) => {}), toast: vi.fn(), scroll: vi.fn(),
}));

vi.mock('react-native', async () => {
    const R = await import('react');
    const el = (tag: string) => R.forwardRef(({ children, testID, onPress, accessibilityLabel, disabled, dataSet, style, pointerEvents }: any, ref: any) => {
        const flat = (value: any): any => (Array.isArray(value) ? Object.assign({}, ...value.map(flat)) : typeof value === 'function' ? value({ pressed: false }) : value ?? {});
        const { width, maxHeight, right, bottom, marginBottom } = flat(style);
        return R.createElement(tag, {
            ref, 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, disabled, 'data-quick': dataSet?.lmcLoungeQuick, 'data-breathe': dataSet?.lmcLoungeBreathe,
            'data-box': JSON.stringify({ width, maxHeight, right, bottom, marginBottom }), 'data-pointer': pointerEvents,
        }, children);
    });
    const ScrollView = R.forwardRef(({ children, testID, onScroll, onContentSizeChange }: any, ref: any) => {
        R.useImperativeHandle(ref, () => ({ scrollToEnd: state.scroll }));
        R.useEffect(() => { onContentSizeChange?.(); });
        return R.createElement('div', { 'data-testid': testID, onScroll: (event: any) => onScroll({ nativeEvent: event.nativeEvent.detail ?? {} }) }, children);
    });
    return { Platform: { OS: 'web', select: (map: any) => map.web ?? map.default }, View: el('div'), KeyboardAvoidingView: el('div'), ScrollView, useWindowDimensions: () => ({ width: state.width, height: 1000 }), ActivityIndicator: el('i'), Image: el('i'), TextInput: el('input') };
});
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: {} } }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => state.focused }));
vi.mock('expo-router', () => ({ usePathname: () => state.path, useRouter: () => ({}) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', async () => ({ InteractionPressable: ((await import('react-native')) as any).View }));
vi.mock('@/components/StyledText', async () => ({ Text: ((await import('react-native')) as any).View }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: ({ markdown, onOptionPress }: any) => React.createElement('p', { 'data-md': markdown, onClick: () => onOptionPress({ title: 'Short', prompt: 'The whole prompt' }) }, markdown) }));
vi.mock('@/components/MultiTextInput', async () => {
    const R = await import('react');
    return { MultiTextInput: R.forwardRef(({ value, onChangeText, onKeyPress }: any, ref: any) => {
        const node = R.useRef<HTMLTextAreaElement>(null);
        R.useImperativeHandle(ref, () => ({ focus: () => node.current?.focus() }));
        return R.createElement('textarea', { ref: node, value, onChange: (event: any) => onChangeText(event.target.value), onKeyDown: (event: any) => { if (onKeyPress({ key: event.key, shiftKey: event.shiftKey, repeat: event.repeat })) event.preventDefault(); } });
    }) };
});
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => state.navigate }));
vi.mock('@/sync/ops', () => ({ sessionAbort: state.abort }));
vi.mock('@/sync/rig', () => ({ rigCanAbort: () => true }));
vi.mock('@/sync/sync', () => ({ sync: { onSessionVisible: state.visible, sendMessage: state.send } }));
vi.mock('@/sync/storage', async () => {
    const { create } = await import('zustand');
    const storage = create<any>((set) => ({ sessions: {}, messages: {}, older: false, questions: [], socket: 'connected', currentViewingSessionId: null, setCurrentViewingSession: (id: string | null) => set({ currentViewingSessionId: id }) }));
    state.store = storage;
    return {
        storage,
        useSession: (id: string) => storage((s) => s.sessions[id] ?? null),
        useSessionMessages: (id: string) => ({ messages: storage((s) => s.messages[id]) ?? [], hasMoreOlder: storage((s) => s.older) }),
        useSessionPendingCommunications: () => storage((s) => s.questions),
        useSocketStatus: () => ({ status: storage((s) => s.socket) }),
    };
});
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop(), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/utils/personalizationFontAssets', () => ({ loadUIFont: async () => 'ready' }));
vi.mock('@/sync/apiBriefings', () => ({ useBriefingAssetUrl: () => null, isBriefingAssetUrl: () => false, resolveBriefingAssetBlobUrl: async () => null }));
vi.mock('../desktopShell', () => ({ useDesktopPane: () => ({ width: state.width }) }));
vi.mock('../Toast', () => ({ showToast: state.toast }));
vi.mock('../TurnErrorCallout', () => ({ TurnErrorCallout: () => React.createElement('div', { 'data-testid': 'failure' }) }));
vi.mock('./LoungeSections', () => ({ Dot: ({ breathing }: any) => React.createElement('i', { 'data-breathing': String(breathing) }) }));

import { LoungeQuickAskOverlay } from './LoungeQuickAskOverlay';
import { closeLoungeQuickAsk, markLoungeQuickAskUnsent, minimizeLoungeQuickAsk, openLoungeQuickAsk, useLoungeQuickAskStore } from './loungeQuickAskStore';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const START = 1_000_000;
let root: Root;
let host: HTMLElement;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="lounge-quick-ask${id}"]`);
const all = (id: string) => [...host.querySelectorAll(`[data-testid="lounge-quick-ask-${id}"]`)].map((node) => node.textContent);
const press = (id: string) => act(async () => { $(id)!.click(); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
let drawn = 0;
// A changed prop, because the overlay is memoized and the mocked hooks cannot wake it.
const draw = (count = 1) => act(async () => { drawn += 1; root.render(React.createElement(React.Fragment, null, ...Array.from({ length: count }, (_, key) => React.createElement(LoungeQuickAskOverlay, { key, lift: drawn % 2 })))); });
const put = (next: object) => act(async () => { state.store.setState(next); });
const field = () => host.querySelector('textarea')!;
const type = (text: string) => act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), text); field().dispatchEvent(new Event('input', { bubbles: true })); });
const key = (name: string, target: EventTarget = window, init: object = {}) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })); });
const user = (id: string, text: string, createdAt = START) => ({ kind: 'user-text', id, localId: id, createdAt, text });
const answer = (id: string, text: string, createdAt = START) => ({ kind: 'agent-text', id, localId: null, createdAt, text });
const tool = (id: string, running: boolean) => ({ kind: 'tool-call', id, localId: null, createdAt: START, tool: { name: 'Bash', state: running ? 'running' : 'completed', input: { command: 'ls secret' } }, children: [] });
const ask = (sessionId = 's1') => act(async () => { openLoungeQuickAsk({ sessionId, displayQuestion: 'What changed?' }); });

beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    vi.clearAllMocks();
    Object.assign(state, { width: 1200, focused: true, path: '/briefings' });
    delete document.documentElement.dataset.lmcMotion;
    closeLoungeQuickAsk();
    state.store.setState({ sessions: { s1: { thinking: true, metadata: {} } }, messages: {}, older: false, questions: [], socket: 'connected', currentViewingSessionId: null });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await draw();
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('LoungeQuickAskOverlay', () => {
    it('shows the question as it was asked, the answers and one line of activity, and nothing of the tools', async () => {
        expect($('')).toBeNull();
        await ask();
        expect(all('question')).toEqual(['What changed?']);
        expect(all('activity')).toEqual(['thinking']);
        await put({ messages: { s1: [tool('t2', true), answer('a1', 'Three **things**.'), tool('t1', false), user('u1', 'What changed?\n\nContext: NO. 3\n- Runs: 12')] } });
        expect([all('question'), all('answer'), all('activity')]).toEqual([['What changed?'], ['Three **things**.'], ['working']]);
        expect(host.textContent).not.toMatch(/Context|secret|Bash/);
        await put({ sessions: { s1: { thinking: false, metadata: {} } } });
        expect([all('activity'), $('-status')!.textContent]).toEqual([[], 'answered']);
        // Only the very first message is the composed one.
        await put({ older: true });
        expect(all('question')[0]).toContain('Context: NO. 3');
    });

    it('goes to the full chat and leaves nothing behind', async () => {
        await ask();
        await press('-deep');
        expect(state.navigate.mock.calls).toEqual([['s1']]);
        expect(useLoungeQuickAskStore.getState()).toMatchObject({ open: false, sessionId: null });
        await wait(250);
        expect([$(''), $('-pill')]).toEqual([null, null]);
    });

    it('steps aside into a pill that follows the answer, and comes back in one tap', async () => {
        await ask();
        await put({ messages: { s1: [user('u1', 'What changed?')] } });
        await type('and then');
        await press('-minimize');
        expect($('')!.dataset.quick).toBe('card-leaving');
        expect($('-pill')!.textContent).toBe('title · thinking');
        expect($('-pill')!.querySelector('[data-breathing="true"]')).not.toBeNull();
        await wait(250);
        expect($('')).toBeNull();
        await put({ sessions: { s1: { thinking: false } }, messages: { s1: [answer('a1', 'Done'), user('u1', 'What changed?')] } });
        expect($('-pill')!.textContent).toBe('title · viewAnswer');
        await press('-pill');
        await wait(250);
        expect([$('-pill'), $('')!.dataset.quick, field().value]).toEqual([null, 'card', 'and then']);
        expect(document.activeElement).toBe(field());
        await press('-close');
        await wait(250);
        expect([$(''), $('-pill'), state.navigate.mock.calls.length]).toEqual([null, null, 0]);
    });

    it('sends a follow-up with Enter, keeps Shift+Enter for a new line, and gives the text back when it fails', async () => {
        await ask();
        await type('  And next week? ');
        await key('Enter', field(), { shiftKey: true });
        expect(state.send).not.toHaveBeenCalled();
        await key('Enter', field());
        expect([state.send.mock.calls, field().value]).toEqual([[['s1', 'And next week?']], '']);
        state.send.mockRejectedValueOnce(new Error('off'));
        await type('Once more');
        await press('-send');
        expect([field().value, state.toast.mock.calls]).toEqual(['Once more', [['sendFailed', 'error']]]);
        await put({ messages: { s1: [answer('a1', 'Pick one'), user('u1', 'x')] } });
        await act(async () => { host.querySelector<HTMLElement>('[data-md]')!.click(); });
        expect(state.send.mock.lastCall).toEqual(['s1', 'The whole prompt']);
    });

    it('stops a running turn, and only a running one', async () => {
        await ask();
        await press('-stop');
        expect(state.abort).toHaveBeenCalledWith('s1');
        await put({ sessions: { s1: { thinking: false } } });
        expect($('-stop')).toBeNull();
    });

    it('hands over when the chat waits for an approval or an answer', async () => {
        await ask();
        await put({ sessions: { s1: { thinking: true, agentState: { requests: { r1: { tool: 'Bash', arguments: {} } } } } } });
        expect([$('-status')!.textContent, all('activity')]).toEqual(['needsYou', []]);
        expect($('-handoff')!.textContent).toContain('handoff');
        await put({ sessions: { s1: { thinking: true } }, questions: [{ id: 'q1' }] });
        await press('-handoff-deep');
        expect(state.navigate).toHaveBeenCalledWith('s1');
    });

    it('says so when no answer comes, and sends a question again that never left', async () => {
        await ask();
        await put({ sessions: { s1: { thinking: false } }, messages: { s1: [user('u1', 'x')] } });
        expect($('-status')!.textContent).toBe('thinking');
        await wait(61_000);
        expect([$('-status')!.textContent, all('stuck')]).toEqual(['noReply', ['noReplyHint']]);
        await act(async () => { markLoungeQuickAskUnsent('s1', 'What changed?\n\nContext'); });
        expect(all('stuck')[0]).toContain('unsent');
        await press('-resend');
        expect([state.send.mock.lastCall, $('-stuck')]).toEqual([['s1', 'What changed?\n\nContext'], null]);
    });

    it('puts the card away with Escape unless a dialog is above it', async () => {
        await ask();
        const dialog = document.body.appendChild(document.createElement('div'));
        dialog.setAttribute('aria-modal', 'true');
        await key('Escape');
        expect(useLoungeQuickAskStore.getState().minimized).toBe(false);
        dialog.remove();
        const behind = vi.fn();
        window.addEventListener('keydown', behind, true);
        await key('Escape');
        expect([useLoungeQuickAskStore.getState().minimized, behind.mock.calls.length]).toEqual([true, 0]);
        await key('Escape');
        expect(behind).toHaveBeenCalledOnce();
        window.removeEventListener('keydown', behind, true);
    });

    it('is a corner card without a backdrop on a desktop and a sheet over a dimmed page on a phone', async () => {
        await ask();
        expect(JSON.parse($('')!.dataset.box!)).toEqual({ width: 460, maxHeight: 640, right: 24, bottom: 24 });
        expect($('-backdrop')).toBeNull();
        state.width = 390;
        await draw();
        expect([$('')!.dataset.quick, JSON.parse($('')!.dataset.box!).maxHeight]).toEqual(['sheet', 820]);
        await press('-backdrop');
        expect(useLoungeQuickAskStore.getState()).toMatchObject({ open: true, minimized: true });
    });

    it('stands on the keyboard of a phone', async () => {
        const viewport = Object.assign(new EventTarget(), { width: 390, height: window.innerHeight, offsetTop: 0, offsetLeft: 0 });
        vi.stubGlobal('visualViewport', viewport);
        state.width = 390;
        await ask();
        const box = () => { const { maxHeight, marginBottom } = JSON.parse($('')!.dataset.box!); return [maxHeight, marginBottom]; };
        expect(box()).toEqual([820, 0]);
        viewport.height = window.innerHeight - 330;
        await act(async () => { viewport.dispatchEvent(new Event('resize')); });
        expect(box()).toEqual([window.innerHeight - 342, 330]);
        viewport.height = window.innerHeight - 40;
        await act(async () => { viewport.dispatchEvent(new Event('resize')); });
        expect(box()).toEqual([820, 0]);
        vi.unstubAllGlobals();
    });

    it('leaves at once with motion off', async () => {
        document.documentElement.dataset.lmcMotion = 'off';
        await ask();
        await act(async () => { minimizeLoungeQuickAsk(); });
        expect([$(''), $('-pill') !== null]).toEqual([null, true]);
    });

    it('follows new text to the end until somebody scrolls up', async () => {
        await ask();
        const scrollTo = (y: number) => act(async () => { $('-stream')!.dispatchEvent(new CustomEvent('scroll', { detail: { contentOffset: { y }, contentSize: { height: 1000 }, layoutMeasurement: { height: 400 } } })); });
        const grow = async (text: string) => { state.scroll.mockClear(); await put({ messages: { s1: [answer('a1', text), user('u1', 'x')] } }); return state.scroll.mock.calls; };
        expect(await grow('One')).toEqual([[{ animated: true }]]);
        await scrollTo(600);
        await scrollTo(200);
        expect(await grow('One two')).toEqual([]);
        await scrollTo(580);
        document.documentElement.dataset.lmcMotion = 'off';
        expect(await grow('One two three')).toEqual([[{ animated: false }]]);
    });

    it('counts as the chat on screen while it is open, on both stacked pages, and hands that over', async () => {
        const viewing = () => state.store.getState().currentViewingSessionId;
        await draw(2);
        await ask();
        expect(viewing()).toBe('s1');
        await draw(1);
        expect(viewing()).toBe('s1');
        await act(async () => { minimizeLoungeQuickAsk(); });
        expect(viewing()).toBeNull();
        await press('-pill');
        // The same chat opened from the sidebar takes over.
        state.path = '/session/s1';
        await draw(1);
        expect(viewing()).toBe('s1');
        state.focused = false;
        await draw(1);
        expect([$(''), $('-pill')]).toEqual([null, null]);
    });

    it('catches up when a turn ends and when the connection returns', async () => {
        await ask();
        const calls = state.visible.mock.calls.length;
        await put({ sessions: { s1: { thinking: false } } });
        await put({ socket: 'disconnected' });
        await put({ socket: 'connected' });
        expect(state.visible.mock.calls.length).toBe(calls + 3);
    });
});
