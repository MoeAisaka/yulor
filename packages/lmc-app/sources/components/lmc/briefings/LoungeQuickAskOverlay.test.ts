// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    width: 1200, focused: true, path: '/briefings',
    store: null as any,
    navigate: vi.fn(), send: vi.fn(async (_id: string, _text: string) => {}), visible: vi.fn(), abort: vi.fn(async (_id: string) => {}), setModes: vi.fn(), toast: vi.fn(), scroll: vi.fn(),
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
vi.mock('@/sync/ops', () => ({ sessionAbort: state.abort, sessionSetAgentModes: state.setModes, sessionUpdateMetadata: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/sync/adminSharingOverview', () => ({
    getAdminSharingOverviewSnapshot: () => ({ loaded: true, isAdmin: false, accountRole: 'member', effectivePolicy: null }),
}));
vi.mock('@/sync/rig', () => ({ rigCanAbort: () => true }));
vi.mock('@/sync/sync', () => ({ sync: { onSessionVisible: state.visible, sendMessage: state.send, getCredentials: () => null } }));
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
vi.mock('@/text', () => ({ t: (key: string, values?: object) => key.split('.').pop() + (values ? `:${Object.values(values).join()}` : ''), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/utils/personalizationFontAssets', () => ({ loadUIFont: async () => 'ready' }));
vi.mock('@/sync/apiBriefings', () => ({ useBriefingAssetUrl: () => null, isBriefingAssetUrl: () => false, resolveBriefingAssetBlobUrl: async () => null }));
vi.mock('../desktopShell', () => ({ useDesktopPane: () => ({ width: state.width }) }));
vi.mock('../Toast', () => ({ showToast: state.toast }));
vi.mock('../TurnErrorCallout', () => ({ TurnErrorCallout: () => React.createElement('div', { 'data-testid': 'failure' }) }));
vi.mock('../useVoiceDictation', () => ({ useVoiceDictation: () => ({ available: false, engine: null, phase: 'idle', startedAt: null, errorKey: null, toggle: vi.fn(), cancel: vi.fn(), clearError: vi.fn() }) }));
vi.mock('./LoungeSections', () => ({ Dot: ({ breathing }: any) => React.createElement('i', { 'data-breathing': String(breathing) }) }));

import { useBriefingsStore } from './briefingsStore';
import { LoungeQuickAskOverlay } from './LoungeQuickAskOverlay';
import { closeLoungeQuickAsk, noteLoungeQuickAskSent, resetLoungeQuickAsk, markLoungeQuickAskUnsent, minimizeLoungeQuickAsk, openLoungeQuickAsk, useLoungeQuickAskStore } from './loungeQuickAskStore';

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
    resetLoungeQuickAsk();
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
        await put({ sessions: { s1: { thinking: false, metadata: {} } }, messages: { s1: [tool('t2', false), answer('a1', 'Three **things**.'), tool('t1', false), user('u1', 'What changed?\n\nContext: NO. 3\n- Runs: 12')] } });
        expect([all('activity'), $('-status')!.textContent]).toEqual([[], 'answered']);
        // Only the very first message is the composed one.
        await put({ older: true });
        expect(all('question')[0]).toContain('Context: NO. 3');
    });

    it('shows only the new question in a chat that holds older ones, whenever their history arrives', async () => {
        const ready = (id: string, createdAt: number) => ({ kind: 'agent-event', id, createdAt, event: { type: 'ready' } });
        const old = [ready('r0', START - 50), answer('a0', 'Old answer', START - 60), user('u0', 'Old question', START - 70)];
        const again = (loaded: any[]) => act(async () => { openLoungeQuickAsk({ sessionId: 's1', displayQuestion: 'What changed?', turn: { anchorId: 'mine', ignoredMessageIds: loaded.map((item) => item.id), floorCreatedAt: loaded[0]?.createdAt ?? START - 30_000 } }); });
        const idle = { s1: { thinking: false, metadata: {} } };
        await put({ messages: { s1: old }, sessions: idle, older: true });
        await again(old);
        // The end of the old answer is not the end of this one.
        expect([all('question'), all('answer'), $('-status')!.textContent]).toEqual([['What changed?'], [], 'thinking']);
        // A page of history from before comes in late.
        await put({ messages: { s1: [...old, answer('a-1', 'Older still', START - 90_000)] } });
        expect(all('answer')).toEqual([]);
        await put({ messages: { s1: [user('mine', 'EVIDENCE What changed?', START + 5), ...old] } });
        expect([all('question'), $('-status')!.textContent]).toEqual([['What changed?'], 'thinking']);
        await put({ messages: { s1: [ready('r1', START + 9), answer('a1', 'New answer', START + 8), user('mine', 'EVIDENCE What changed?', START + 5), ...old] } });
        expect([all('question'), all('answer'), $('-status')!.textContent]).toEqual([['What changed?'], ['New answer'], 'answered']);
        expect(host.textContent).not.toMatch(/Old|EVIDENCE/);
        // A follow-up stays with it.
        await put({ messages: { s1: [answer('a2', 'More', START + 20), user('u2', 'And then?', START + 15), answer('a1', 'New answer', START + 8), user('mine', 'EVIDENCE What changed?', START + 5), ...old] } });
        expect([all('question'), all('answer')]).toEqual([['What changed?', 'And then?'], ['New answer', 'More']]);
    });

    it('knows the question by its words where the server gives it another id, and sends it again under its own', async () => {
        const old = [answer('a0', 'Old answer', START - 60), user('u0', 'EVIDENCE', START - 70)];
        await put({ messages: { s1: old } });
        await act(async () => { openLoungeQuickAsk({ sessionId: 's1', displayQuestion: 'What changed?', turn: { anchorId: 'mine', ignoredMessageIds: ['a0', 'u0'], floorCreatedAt: START - 60 } }); noteLoungeQuickAskSent('mine', 'EVIDENCE'); });
        await put({ messages: { s1: [answer('a1', 'New answer', START + 8), { ...user('srv', 'EVIDENCE', START + 5), localId: 'cmd:1' }, ...old] } });
        expect([all('question'), all('answer')]).toEqual([['What changed?'], ['New answer']]);
        await put({ messages: { s1: old } });
        await act(async () => { markLoungeQuickAskUnsent('s1', 'EVIDENCE'); });
        await press('-resend');
        expect(state.send).toHaveBeenLastCalledWith('s1', 'EVIDENCE', { clientMessageId: 'mine', displayText: 'What changed?' });
    });

    describe('while a call is running', () => {
        const query = (over = {}) => ({ kind: 'tool-call', id: 'q', localId: null, createdAt: START, tool: { name: 'call_mcp_tool', state: 'running', createdAt: START, startedAt: START, input: { ServerName: 'bi_engine', ToolName: 'run' }, ...over }, children: [] });
        const running = (item: object, thinking = true) => put({ sessions: { s1: { active: true, thinking, metadata: {} } }, messages: { s1: [item, user('u1', 'What changed?')] } });
        beforeEach(() => { useBriefingsStore.setState({ overview: { quickAskMcpHints: [{ serverName: 'bi-engine', name: 'BI', waitLabel: 'BI Engine' }] } as any }); });
        afterEach(() => { useBriefingsStore.setState({ overview: null }); });

        it('names the outside service, counts from five seconds and explains from ten', async () => {
            await ask();
            await running(query());
            expect([all('activity'), $('-status')!.textContent, $('-slow')]).toEqual([['waitingFor:BI Engine'], 'waitingFor:BI Engine', null]);
            await wait(4_000);
            expect(all('activity')).toEqual(['waitingFor:BI Engine']);
            await wait(1_000);
            expect([all('activity'), $('-slow')]).toEqual([['waitingForSeconds:BI Engine,5'], null]);
            await wait(5_000);
            expect([all('activity'), all('slow')]).toEqual([['waitingForSeconds:BI Engine,10'], ['waitingLong']]);
            // Put aside it still says what it waits for, without a number that is read out every second.
            expect($('-status')!.textContent).toBe('waitingFor:BI Engine');
            await press('-minimize');
            expect($('-pill')!.textContent).toBe('title · waitingFor:BI Engine');
            await press('-pill');
            await running(query({ state: 'completed' }));
            expect([all('activity'), $('-slow'), $('-status')!.textContent]).toEqual([['thinking'], null, 'thinking']);
        });

        it('counts its own work from eight seconds and says no more about it', async () => {
            await ask();
            await running(query({ name: 'Bash', input: {} }));
            await wait(7_000);
            expect(all('activity')).toEqual(['working']);
            await wait(4_000);
            expect([all('activity'), $('-slow'), $('-status')!.textContent]).toEqual([['workingSeconds:11'], null, 'thinking']);
        });

        it('does not give up on a slow query, but does on a chat that is gone', async () => {
            await ask();
            await running(query(), false);
            await wait(180_000);
            expect([all('activity'), $('-stuck')]).toEqual([['waitingForSeconds:BI Engine,180'], null]);
            await put({ sessions: { s1: { active: false, thinking: false, metadata: {} } } });
            expect([all('activity'), $('-stuck') !== null]).toEqual([[], true]);
        });

        it('keeps no clock running when nothing is', async () => {
            await ask();
            await running(query({ state: 'completed' }));
            const idle = vi.getTimerCount();
            await running(query());
            expect(vi.getTimerCount()).toBe(idle + 1);
            await running(query({ state: 'completed' }));
            expect(vi.getTimerCount()).toBe(idle);
        });

        it('never counts from before the question, whatever the other clock says', async () => {
            await ask();
            await running(query({ startedAt: START - 60_000 }));
            expect(all('activity')).toEqual(['waitingFor:BI Engine']);
        });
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

    it('upgrades Gemini Quick Ask session to Gemini Neon high and detaches warm cache on Deep Chat', async () => {
        await put({
            sessions: {
                s1: { id: 's1', metadata: { flavor: 'agy' } },
            },
        });
        useLoungeQuickAskStore.setState({ warmSessionId: 's1', ownWarm: { sessionId: 's1', key: 'm1:agy' } });
        await ask();
        state.setModes.mockClear();
        state.navigate.mockClear();

        await press('-deep');
        expect(state.setModes).toHaveBeenCalledWith('s1', { modelMode: 'gemini-4-neon', effortLevel: 'high' });
        expect(useLoungeQuickAskStore.getState().warmSessionId).toBeNull();
        expect(useLoungeQuickAskStore.getState().ownWarm).toBeNull();
        expect(state.navigate).toHaveBeenCalledWith('s1');
    });
});
