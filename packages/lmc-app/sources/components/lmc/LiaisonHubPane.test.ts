// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    account: { accountId: 'me', canUseTeamLiaison: true },
    store: null as any,
    enabled: [] as boolean[],
    sessions: [] as any[],
    decide: vi.fn(async (..._args: any[]) => ({})),
    cancel: vi.fn(async (..._args: any[]) => ({})),
    send: vi.fn(async (..._args: any[]) => ({ routing: 'auto_readonly_dispatched' })),
    prefs: vi.fn(async (..._args: any[]) => {}),
    directory: vi.fn(async (..._args: any[]) => ({ available: true, colleagues: [] as any[] })),
    one: vi.fn(),
    toast: vi.fn(),
    steps: [] as string[],
}));
const el = vi.hoisted(() => (tag: string) => ({ children, testID, onPress, accessibilityLabel, accessibilityRole, disabled }: any) => {
    const R = require('react');
    return R.createElement(tag, { 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, role: accessibilityRole, disabled }, children);
});
vi.mock('react-native', () => ({
    Platform: { OS: 'web' }, View: el('div'), ScrollView: el('div'), Image: el('img'), ActivityIndicator: el('i'), useWindowDimensions: () => ({ width: 1200 }),
    TextInput: ({ testID, value, onChangeText }: any) => React.createElement('input', { 'data-testid': testID, value, onChange: (event: any) => onChangeText(event.target.value) }),
}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { status: {} } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: el('button') }));
vi.mock('@/components/StyledText', () => ({ Text: el('span') }));
vi.mock('@/components/Switch', () => ({ Switch: ({ testID, value, disabled, onValueChange }: any) => React.createElement('button', { 'data-testid': testID, 'data-on': String(value), disabled, onClick: () => onValueChange(!value) }) }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}), uiFont: {}, uiRadius: {}, uiStableGutter: {} }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => state.account }));
vi.mock('@/sync/apiLiaison', () => ({
    LIAISON_LIMITS: { subject: 120, question: 2000, message: 4000, search: 120 },
    useLiaisonStore: (enabled: boolean) => { state.enabled.push(enabled); return state.store; },
    decideLiaison: state.decide, cancelLiaison: state.cancel, sendLiaisonRequest: state.send, updateLiaisonPrefs: state.prefs, fetchLiaisonDirectory: state.directory, fetchLiaisonRequest: state.one, refreshLiaison: vi.fn(),
    isOutOfOfficeRequest: (request: any) => request.answerSource === 'ai_ooo_readonly' || request.outOfOfficeEscalated === true,
}));
vi.mock('@/sync/storage', () => ({ useAllSessions: () => state.sessions, useSetting: () => ['locked'] }));
vi.mock('@/sync/apiNativeHub', () => ({ useNativeHubStore: (sel: any) => sel({ library: { resources: [{ id: 'res_demo1234', name: 'Demo SEO Audit' }] } }) }));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl: vi.fn() }));
vi.mock('@/modal', () => ({ Modal: { hideAll: () => { state.steps.push('hide'); } } }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => (id: string) => { state.steps.push(`open ${id}`); } }));
vi.mock('@/text', () => ({ t: (key: string, args?: any) => key.split('.').pop() + (args ? `:${Object.values(args).join()}` : '') }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '2m' }));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: (session: any) => `Chat ${session.id}` }));
vi.mock('./LiaisonProxyCard', () => ({ LiaisonProxyCard: ({ summariesOn }: any) => React.createElement('div', { 'data-testid': 'liaison-proxy-card', 'data-summaries': String(summariesOn) }) }));
vi.mock('./Toast', () => ({ showToast: state.toast }));
vi.mock('./settings/settingsPrimitives', () => ({
    SettingsSegmentedControl: ({ testIDPrefix, options, value, onChange }: any) => React.createElement('div', {}, options.map((option: any) => React.createElement('button', { key: option.value, 'data-testid': `${testIDPrefix}-${option.value}`, 'aria-selected': option.value === value, onClick: () => onChange(option.value) }, option.label, option.count))),
}));
vi.mock('./missionUi', () => ({
    MissionBadge: ({ label }: any) => React.createElement('em', {}, label),
    MissionNotice: ({ children, testID }: any) => React.createElement('p', { 'data-testid': testID }, children),
    MissionButton: ({ label, onPress, testID, disabled, busy }: any) => React.createElement('button', { 'data-testid': testID, onClick: onPress, disabled: disabled || busy }, label),
    MissionField: ({ testID, value, onChangeText }: any) => React.createElement('input', { 'data-testid': testID, value, onChange: (event: any) => onChangeText(event.target.value) }),
}));

import { LiaisonHubPane, liaisonErrorText, liaisonSessionChoices, liaisonSessionId, liaisonViewFor, splitLiaisonRequests } from './LiaisonHubPane';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const request = (id: string, patch = {}) => ({
    id, kind: 'coordinate', status: 'awaiting_owner_approval', fromAccountId: 'ada', fromDisplayName: 'Ada', fromDepartment: 'Design', toAccountId: 'me', toDisplayName: 'Me', toDepartment: null,
    targetSessionId: 'b', subject: `Subject ${id}`, question: `Question ${id}`, contextSnippet: null, fallbackDigest: null, escalatedReason: null, answer: null, answerSource: null, createdAt: 1, ...patch,
}) as any;
const own = { enabled: true, autoReadOnlyReply: true, shareWorkDigest: false };
const colleague = { accountId: 'ada', displayName: 'Ada', department: 'Design', avatarUrl: null, hasActiveSession: true, autoReadOnlyReply: true, openWork: [{ sessionId: 's9', title: 'New cover', project: 'site', engine: 'claude', status: 'working', summary: 'Half way', tags: [], updatedAt: 1 }] };

let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); });
const type = (id: string, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($(id), text);
    $(id)!.dispatchEvent(new Event('input', { bubbles: true }));
});
const render = (focusRequestId?: string) => act(async () => { root.render(React.createElement(LiaisonHubPane, { focusRequestId })); await Promise.resolve(); });
const selected = () => host.querySelector('[data-testid^="liaison-tab-"][aria-selected="true"]')!.getAttribute('data-testid');

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    state.enabled = [];
    state.steps = [];
    state.account = { accountId: 'me', canUseTeamLiaison: true };
    state.sessions = [{ id: 'a', active: true, updatedAt: 9 }, { id: 'b', active: true, updatedAt: 1 }, { id: 'locked', active: true }, { id: 'off', active: false }, { id: 'theirs', active: true, shared: {} }];
    state.store = { prefs: { adminAllowed: true, prefs: own, effective: own }, incoming: [request('r1'), request('r2', { status: 'answered', answer: 'All fine', answerSource: 'ai_auto_readonly' })], outgoing: [request('o1', { fromAccountId: 'me', toAccountId: 'ada', toDisplayName: 'Ada', status: 'pending_auto' })], pendingApprovalCount: 1, loaded: true, loading: false, error: null, revision: 0 };
    state.directory.mockResolvedValue({ available: true, colleagues: [colleague] });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('liaison rules', () => {
    it('sorts requests into their lists', () => {
        const { pending, received } = splitLiaisonRequests(state.store.incoming);
        expect([pending.map((item) => item.id), received.map((item) => item.id)]).toEqual([['r1'], ['r2']]);
        expect(liaisonViewFor(request('x'), 'me')).toBe('pending');
        expect(liaisonViewFor(request('x', { status: 'declined' }), 'me')).toBe('received');
        expect(liaisonViewFor(request('x', { fromAccountId: 'me' }), 'me')).toBe('sent');
    });
    it('offers only running, unlocked, non-isolated non-worker chats of one’s own, the one asked about first', () => {
        const extra = [
            ...state.sessions,
            { id: 'priv', active: true, metadata: { peerCollaborationIsolated: true } },
            { id: 'worker1', active: true, metadata: { orchestration: { role: 'worker' } } },
            { id: 'side1', active: true, metadata: { isSideChat: true } },
        ];
        expect(liaisonSessionChoices(extra, ['locked'], 'b').map((item: any) => item.id)).toEqual(['b', 'a']);
        expect(liaisonSessionChoices(extra, ['locked'], 'locked').map((item: any) => item.id)).toEqual(['a', 'b']);
    });
    it('explains known refusals', () => {
        expect(liaisonErrorText({ code: 'already_resolved' })).toBe('errResolved');
        expect(liaisonErrorText(new Error('Other'))).toBe('Other');
    });
});

describe('LiaisonHubPane', () => {
    it('shows and asks for nothing without the capability', async () => {
        state.account = { accountId: 'me', canUseTeamLiaison: false };
        await render();
        expect(host.innerHTML).toBe('');
        expect(state.enabled.every((enabled) => !enabled)).toBe(true);
        expect(state.directory).not.toHaveBeenCalled();
    });

    it('hands a request to the chosen running chat', async () => {
        await render();
        expect(selected()).toBe('liaison-tab-pending');
        await press('liaison-approve-r1');
        expect($('liaison-session-locked')).toBeNull();
        await press('liaison-session-a');
        await press('liaison-confirm-r1');
        expect(state.decide).toHaveBeenCalledWith('r1', { decision: 'approve_ai', targetSessionId: 'a' });
        expect(state.toast).toHaveBeenCalledWith('doneApproved', 'success');
    });

    it('marks what the out-of-office proxy answered or passed on, and shows only those on request', async () => {
        state.store.incoming = [request('r1', { outOfOfficeEscalated: true }), request('r2', { status: 'answered', answer: 'Fine', answerSource: 'ai_auto_readonly' }), request('r3', { status: 'answered', answer: 'Done', answerSource: 'ai_ooo_readonly' })];
        await render();
        expect($('liaison-proxy-card')!.dataset.summaries).toBe(String(own.autoReadOnlyReply && own.shareWorkDigest));
        expect($('liaison-request-r1')!.textContent).toContain('oooEscalated');
        await press('liaison-tab-received');
        expect($('liaison-request-r3')!.textContent).toContain('oooBadge');
        expect($('liaison-request-r2')!.textContent).not.toContain('oooBadge');
        await press('liaison-ooo-filter');
        expect($('liaison-request-r3')).not.toBeNull();
        expect($('liaison-request-r2')).toBeNull();
        await press('liaison-ooo-filter');
        expect($('liaison-request-r2')).not.toBeNull();
    });
    it('will not hand over without a running chat', async () => {
        state.sessions = [];
        await render();
        await press('liaison-approve-r1');
        expect($('liaison-no-session')).toBeTruthy();
        expect(($('liaison-confirm-r1') as HTMLButtonElement).disabled).toBe(true);
    });

    it('replies in person only with words, declines with or without a reason, and keeps the words on failure', async () => {
        await render();
        await press('liaison-reply-r1');
        await type('liaison-message-r1', '   ');
        expect(($('liaison-confirm-r1') as HTMLButtonElement).disabled).toBe(true);
        await type('liaison-message-r1', ' Tomorrow ');
        state.decide.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'already_resolved' }));
        await press('liaison-confirm-r1');
        expect($('liaison-decision-error')!.textContent).toBe('errResolved');
        expect(($('liaison-message-r1') as HTMLInputElement).value).toBe(' Tomorrow ');
        await press('liaison-confirm-r1');
        expect(state.decide).toHaveBeenLastCalledWith('r1', { decision: 'manual_reply', message: 'Tomorrow' });
        await press('liaison-cancel-r1');
        await press('liaison-decline-r1');
        await press('liaison-confirm-r1');
        expect(state.decide).toHaveBeenLastCalledWith('r1', { decision: 'decline' });
    });

    it('keeps a record of automatic answers and of what was sent, with no way to decide them', async () => {
        await render();
        await press('liaison-tab-received');
        expect($('liaison-answer-r2')!.textContent).toBe('sourceAutoAll fine');
        expect($('liaison-approve-r2')).toBeNull();
        await press('liaison-tab-sent');
        expect($('liaison-request-o1')!.textContent).toContain('to:Ada');
    });

    it('opens on the linked request, also when it is older than the lists', async () => {
        await render('r2');
        expect(selected()).toBe('liaison-tab-received');
        act(() => root.unmount());
        root = createRoot(host);
        state.one.mockResolvedValue({ request: request('old', { fromAccountId: 'me', status: 'answered', answer: 'Yes' }) });
        await render('old');
        expect(selected()).toBe('liaison-tab-sent');
        expect(host.querySelector('[data-testid^="liaison-request-"]')!.getAttribute('data-testid')).toBe('liaison-request-old');
    });

    it('asks a colleague about one piece of open work, and does not send twice after a timeout', async () => {
        state.store = { ...state.store, pendingApprovalCount: 0 };
        await render();
        expect(selected()).toBe('liaison-tab-received');
        expect($('liaison-hub-note')).toBeTruthy();
        await press('liaison-tab-directory');
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        await press('liaison-ask-work-s9');
        expect(($('liaison-compose-subject') as HTMLInputElement).value).toBe('New cover');
        await type('liaison-compose-question', 'When is it ready?');
        state.send.mockRejectedValueOnce(new Error('timeout'));
        await press('liaison-compose-send');
        expect($('liaison-compose-error')!.textContent).toBe('timeout');
        await press('liaison-compose-send');
        const [first, second] = state.send.mock.calls.map(([body]) => body);
        expect(first).toMatchObject({ toAccountId: 'ada', targetSessionId: 's9', kind: 'readonly_query', subject: 'New cover', question: 'When is it ready?' });
        expect(second.clientRequestId).toBe(first.clientRequestId);
        expect(selected()).toBe('liaison-tab-sent');
    });

    it('opens the chat a request belongs to, once the dialog is out of the way, and only when it is still there', async () => {
        expect(liaisonSessionId(request('x', { fromSessionId: 'mine' }), true)).toBe('mine');
        expect(liaisonSessionId(request('x', { approvedTargetSessionId: 'a' }), false)).toBe('a');
        state.store.incoming.push(request('r3', { status: 'answered', answeredBySessionId: 'gone' }));
        // The chat a sent request asked about is the colleague's, whatever its id.
        state.store.outgoing.push(request('o2', { fromAccountId: 'me', fromSessionId: 'a', status: 'answered' }));
        await render();
        await press('liaison-tab-received');
        expect($('liaison-open-session-r3')).toBeNull();
        await press('liaison-open-session-r2');
        expect(state.steps).toEqual(['hide', 'open b']);
        await press('liaison-tab-sent');
        expect($('liaison-open-session-o1')).toBeNull();
        await press('liaison-open-session-o2');
        expect(state.steps.at(-1)).toBe('open a');
    });

    it('searches the directory after a pause', async () => {
        await render();
        await press('liaison-tab-directory');
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        await type('liaison-directory-search', 'cov');
        await type('liaison-directory-search', 'cover');
        await act(async () => { await vi.advanceTimersByTimeAsync(300); });
        expect(state.directory.mock.calls.map(([options]) => options.q)).toEqual(['', 'cover']);
    });

    it('changes one switch at a time, and offers the way back when liaison is off', async () => {
        await render();
        expect([$('liaison-pref-auto')!.dataset.on, $('liaison-pref-share')!.dataset.on]).toEqual(['true', 'false']);
        await press('liaison-pref-share');
        expect(state.prefs).toHaveBeenCalledWith({ shareWorkDigest: true });
        const off = { enabled: false, autoReadOnlyReply: false, shareWorkDigest: false };
        state.store = { ...state.store, prefs: { adminAllowed: true, prefs: { ...own, enabled: false }, effective: off } };
        await act(async () => { root.render(React.createElement(LiaisonHubPane, { focusRequestId: undefined, key: 'off' })); });
        expect($('liaison-pref-auto')).toBeNull();
        await press('liaison-enable');
        expect(state.prefs).toHaveBeenLastCalledWith({ enabled: true });
        state.store = { ...state.store, prefs: { adminAllowed: false, prefs: own, effective: off } };
        await act(async () => { root.render(React.createElement(LiaisonHubPane, { key: 'admin' })); });
        expect($('liaison-admin-off')).toBeTruthy();
        expect($('liaison-enable')).toBeNull();
    });

    it('never puts a button inside a button', async () => {
        await render();
        await press('liaison-approve-r1');
        expect(host.querySelector('button button')).toBeNull();
        await press('liaison-tab-directory');
        await act(async () => { await vi.advanceTimersByTimeAsync(10); });
        expect(host.querySelector('button button')).toBeNull();
    });
});
