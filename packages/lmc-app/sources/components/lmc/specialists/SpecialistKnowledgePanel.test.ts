// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({ request: vi.fn(), toast: vi.fn(), offered: [] as string[], locked: ['locked'], named: [] as string[] }));
function dom(tag: string) {
    return ({ children, testID, onPress, disabled }: any) => React.createElement(tag, { 'data-testid': testID, onClick: onPress, disabled }, children);
}
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div'), ScrollView: dom('div'), ActivityIndicator: dom('i') }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: {} } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}), uiFont: {}, uiRadius: {}, uiStableGutter: {} }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('@/text', () => ({ t: (key: string, params?: object) => key.split('.').pop() + (params ? `:${Object.values(params).join()}` : '') }));
const sessions: any[] = vi.hoisted(() => [{ id: 'mine', metadata: {} }, { id: 'given', metadata: {} }, { id: 'locked', metadata: {} }, { id: 'shared', metadata: {}, shared: {} }]);
vi.mock('@/sync/storage', () => ({ useAllSessions: () => sessions, useSetting: () => state.locked }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: state.request }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '2m' }));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: (session: any) => { state.named.push(session.id); return `Chat ${session.id}`; } }));
vi.mock('../missionUi', () => ({
    MissionBadge: ({ label }: any) => React.createElement('em', {}, label),
    MissionNotice: dom('p'),
    MissionButton: ({ label, busy, disabled, ...rest }: any) => React.createElement(dom('button'), { ...rest, disabled: disabled || busy }, label),
}));
vi.mock('../Toast', () => ({ showToast: state.toast }));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: dom('div') }));
vi.mock('./SpecialistPicker', () => ({ SpecialistPicker: ({ testID, options, onChange }: any) => { state.offered = options.map((option: any) => option.id); return React.createElement('button', { 'data-testid': testID, onClick: () => onChange([state.offered[0]]) }); } }));
vi.mock('./specialistsModel', () => ({ specialistErrorText: (error: any) => `error:${error.code}` }));

import { SpecialistKnowledgePanel } from './SpecialistKnowledgePanel';

const PATH = '/v1/lmc/specialists/sp_1/knowledge';
const view = (over = {}) => ({ success: true, subscriptions: [{ id: 's1', specialistId: 'sp_1', ownerAccountId: 'me', sessionId: 'given', createdAt: 1, lastSeq: 2 }], entries: [{ id: 'e1', text: 'SAMPLE_POINT', createdAt: 1, mine: true, canDelete: true }, { id: 'e2', text: 'OTHER_POINT', createdAt: 1, mine: false, canDelete: false }], subscriptionCount: 2, entryCount: 2, canManage: false, ...over });
let host: HTMLElement;
let root: Root;
const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); });
const render = (enabled = true) => act(async () => { root.render(React.createElement(SpecialistKnowledgePanel, { specialistId: 'sp_1', enabled })); });
const last = () => { const [path, init] = state.request.mock.calls.at(-1)!; return [init?.method ?? 'GET', path, init?.body ? JSON.parse(init.body) : undefined]; };

beforeEach(() => {
    vi.clearAllMocks();
    state.locked = ['locked'];
    state.named = [];
    sessions[1].metadata = {};
    state.request.mockImplementation(async () => view());
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('offers only one’s own open chats that are not offered yet, and takes them back', async () => {
    await render();
    expect(last()).toEqual(['GET', PATH, undefined]);
    expect(state.offered).toEqual(['mine']);
    expect($('specialist-knowledge-source-given')!.textContent).toContain('Chat given');
    await press('specialist-knowledge-add');
    expect(last()).toEqual(['POST', `${PATH}/subscriptions`, { sessionId: 'mine' }]);
    state.request.mockResolvedValueOnce(view({ subscriptions: [], entries: [], subscriptionCount: 1, entryCount: 0 }));
    await press('specialist-knowledge-revoke-given');
    expect(last()).toEqual(['DELETE', `${PATH}/subscriptions`, { sessionId: 'given' }]);
    expect($('specialist-knowledge-none')).not.toBeNull();
    // Without a chat of one's own in it, only whoever runs the specialist may distil.
    expect($('specialist-knowledge-distill')!.disabled).toBe(true);
});

it('stops naming an offered chat once it is locked or made confidential, and still takes it back', async () => {
    await render();
    expect($('specialist-knowledge-source-given')!.textContent).toContain('Chat given');
    const close = { lock: () => { state.locked = ['locked', 'given']; }, confidential: () => { state.locked = ['locked']; sessions[1].metadata = { confidential: true }; } };
    for (const how of ['lock', 'confidential'] as const) {
        close[how]();
        state.named = [];
        await render(how === 'lock' ? false : true);
        expect($('specialist-knowledge-source-given')!.textContent).toContain('knowledgeLocked');
        expect(host.textContent).not.toContain('Chat given');
        // The name is not even asked for, so nothing else on the page can carry it.
        expect(state.named).not.toContain('given');
    }
    await press('specialist-knowledge-revoke-given');
    expect(last()).toEqual(['DELETE', `${PATH}/subscriptions`, { sessionId: 'given' }]);
});

it('distils on one tap and deletes a point only after asking, and only where allowed', async () => {
    await render();
    await press('specialist-knowledge-distill');
    expect(last()).toEqual(['POST', `${PATH}/distill`, {}]);
    expect($('specialist-knowledge-delete-e2')).toBeNull();
    const calls = state.request.mock.calls.length;
    await press('specialist-knowledge-delete-e1');
    expect(state.request.mock.calls.length).toBe(calls);
    await press('specialist-knowledge-delete-confirm-e1');
    expect(last()).toEqual(['DELETE', `${PATH}/entries/e1`, undefined]);
});

it('reads an incomplete answer, reports a refusal in place, and takes nothing new while the specialist is paused', async () => {
    state.request.mockResolvedValueOnce({});
    await render(false);
    expect($('specialist-knowledge-empty')).not.toBeNull();
    expect($('specialist-knowledge-add')).toBeNull();
    expect($('specialist-knowledge-distill')!.disabled).toBe(true);
    act(() => root.unmount());
    root = createRoot(host);
    await render();
    state.request.mockRejectedValueOnce(Object.assign(new Error(), { code: 'SAMPLE_CODE' }));
    await press('specialist-knowledge-distill');
    expect($('specialist-knowledge-error')!.textContent).toBe('error:SAMPLE_CODE');
    expect($('specialist-knowledge-entry-e1')).not.toBeNull();
});
