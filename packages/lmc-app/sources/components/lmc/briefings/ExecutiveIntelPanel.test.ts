// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    can: true, isAdmin: false, isExecutive: false, fetch: vi.fn(), push: vi.fn(), feedback: vi.fn(), crystal: vi.fn(), ask: vi.fn(async (_question: string, _key: string, _options?: { displayQuestion?: string }) => true),
    sessions: { s1: { name: 'Shared plan' }, s2: { name: 'Private title' } } as Record<string, any>,
}));
const el = vi.hoisted(() => (tag: string) => ({ children, testID, onPress, accessibilityLabel, accessibilityState, disabled }: any) => {
    const R = require('react');
    return R.createElement(tag, { 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, 'data-checked': accessibilityState?.checked, disabled }, children);
});
vi.mock('react-native', () => ({
    View: el('div'), ActivityIndicator: el('i'),
    TextInput: ({ testID, value, onChangeText, onSubmitEditing }: any) => React.createElement('input', { 'data-testid': testID, value, onChange: (event: any) => onChangeText(event.target.value), onKeyDown: (event: any) => { if (event.key === 'Enter') onSubmitEditing(); } }),
}));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: el('button') }));
vi.mock('@/components/StyledText', () => ({ Text: el('span') }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ canViewBriefings: state.can, isAdmin: state.isAdmin, isExecutive: state.isExecutive }) }));
vi.mock('@/sync/apiLiaison', () => ({ INTEL_SOURCES: ['knowledge', 'briefingsRoutines', 'communityFeedback', 'sharedSessions', 'openWorkDigests', 'specialists', 'resources', 'memberSessions'], LIAISON_LIMITS: { intelQuery: 160 }, fetchExecutiveIntelligence: state.fetch }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ sessions: state.sessions, settings: { lockedSessionIds: ['s2'] } }) } }));
vi.mock('@/text', () => ({ t: (key: string, args?: any) => key.split('.').pop() + (args ? `:${Object.values(args).join()}` : '') }));
vi.mock('@/utils/lmc/briefingsViewModel', () => ({ formatIssueNumber: (number: string) => `No.${number}` }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '2m' }));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: (session: any) => session.name }));
vi.mock('../FeedbackDialog', () => ({ openFeedback: state.feedback }));
vi.mock('./KnowledgeCrystalModal', () => ({ openKnowledgeCrystalHit: state.crystal }));
vi.mock('./loungeControls', () => ({ LoungeButton: ({ label, onPress, testID, disabled }: any) => React.createElement('button', { 'data-testid': testID, onClick: onPress, disabled }, label), SectionHeading: ({ title }: any) => React.createElement('h2', {}, title) }));
vi.mock('./loungeTheme', () => ({ isWeb: true, serif: {}, useLoungePalette: () => ({}), webData: () => ({}), webStyle: () => ({}) }));

import { ExecutiveIntelPanel, composeIntelAsk, intelGroups } from './ExecutiveIntelPanel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const response = {
    generatedAt: 1, query: 'plan', department: null,
    sources: {
        knowledge: { label: '', sharedAllHint: '', items: [{ id: 'k1', kind: 'skill', name: 'Checklist', description: 'Before a release', authorName: 'Ada', usageCount: 3, scope: 'team' }] },
        briefingsRoutines: {
            label: '',
            briefings: [{ id: 'b1', issueNumber: '7', periodLabel: 'May', title: 'Issue seven', subtitle: null, publishedAt: 1, kpis: [{ label: 'Runs', value: '12' }], highlightTitles: [] }],
            routines: [{ id: 'q1', title: 'Night check', ownerAccountId: 'a', ownerName: 'Bo', department: 'Ops', scheduleKind: 'daily', enabled: true, lastStatus: 'error', lastSummary: 'Disk full', lastRunAt: 1 }],
        },
        communityFeedback: { label: '', items: [{ id: 'f1', board: 'plaza', category: 'chat', status: 'open', fixedInVersion: null, featured: false, title: 'A post', excerpt: 'Hello', authorName: 'Cy', department: null, upvotes: 1, commentCount: 2, updatedAt: 1 }] },
        sharedSessions: { label: '', items: [{ sessionId: 's1', ownerAccountId: 'a', ownerName: 'Bo', department: null, active: true, updatedAt: 1 }, { sessionId: 's2', ownerAccountId: 'a', ownerName: 'Bo', department: null, active: false, updatedAt: 1 }] },
        openWorkDigests: { label: '', items: [] },
        specialists: { label: '', items: [{ id: 'sp_a', name: 'Checker', role: 'QA', duty: 'Checks', status: 'active', runs7d: 4, completed7d: 3, pendingApprovals: 0, lastRunAt: 1, lastSummary: null, latestDeliverable: null }] },
        resources: { label: '', items: [{ id: 'r1', name: 'Checkout review', project: 'Shop', type: 'Report', description: '', conclusion: 'Three steps are enough', ownerName: 'Di', hosted: true, url: '/resources/r1', submittedToExecutive: true, pinnedGlobally: false, updatedAt: 1 }] },
    },
} as any;

let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($('intel-search'), text);
    $('intel-search')!.dispatchEvent(new Event('input', { bubbles: true }));
});
const render = (pending: string | null = null) => act(async () => { root.render(React.createElement(ExecutiveIntelPanel, { width: 1200, ask: state.ask, pending })); });

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    state.can = true;
    state.isAdmin = false;
    state.isExecutive = false;
    state.fetch.mockReset().mockResolvedValue(response);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('ExecutiveIntelPanel', () => {
    it('is absent, and silent, for an account without access', async () => {
        state.can = false;
        await render();
        await wait(1000);
        expect(host.innerHTML).toBe('');
        expect(state.fetch).not.toHaveBeenCalled();
    });

    it('waits for a question, then sends one search for a burst of typing', async () => {
        await render();
        await wait(1000);
        expect(state.fetch).not.toHaveBeenCalled();
        await type('pl');
        await wait(100);
        await type('plan');
        await wait(500);
        expect(state.fetch).toHaveBeenCalledOnce();
        expect(state.fetch.mock.calls[0][0]).toEqual({ q: 'plan', limit: 6 });
        expect($('intel-group-briefingsRoutines')!.textContent).toContain('Disk full');
        expect($('intel-group-openWorkDigests')).toBeNull();
        expect($('intel-results')!.textContent).toContain('results:8');
        expect($('intel-group-specialists')!.textContent).toContain('Checker · QAChecksstatusRunning · weekStats:4,3 · 2m');
    });

    it('tells a knowledge crystal from a shared skill, shows its importance, and opens it whole', async () => {
        const crystal = { id: 'nmem:c1', kind: 'crystal', name: 'Rollback plan', description: 'Before a release', authorName: null, usageCount: 90, scope: 'shared_knowledge' };
        const mixed = { ...response, sources: { knowledge: { ...response.sources.knowledge, items: [crystal, ...response.sources.knowledge.items] } } };
        const [group] = intelGroups(mixed, () => null, 0);
        expect(group.rows.map(({ tag, meta, open }) => [tag, meta, open])).toEqual([['crystal', 'importance:90', { kind: 'crystal', id: 'c1' }], [undefined, 'Ada · uses:3', null]]);
        expect(composeIntelAsk('', [group])).toContain('- [crystal] Rollback plan — Before a release');
        state.fetch.mockResolvedValue(mixed);
        await render();
        await press('intel-source-knowledge');
        await vi.waitFor(() => expect($('intel-row-nmem:c1')).toBeTruthy());
        await press('intel-row-nmem:c1');
        await vi.waitFor(() => expect(state.crystal).toHaveBeenCalledWith({ id: 'c1', title: 'Rollback plan' }, state.ask));
    });

    it('narrows to one source at once, shows its latest without words, and remembers answers', async () => {
        await render();
        await press('intel-source-communityFeedback');
        expect(state.fetch.mock.calls[0][0]).toEqual({ q: '', sources: ['communityFeedback'], limit: 20 });
        expect($('intel-source-communityFeedback')!.dataset.checked).toBe('true');
        await press('intel-source-all');
        expect($('intel-results')).toBeNull();
        await press('intel-source-communityFeedback');
        expect($('intel-results')).toBeTruthy();
        expect(state.fetch).toHaveBeenCalledOnce();
    });

    it('opens the original where there is one, and keeps a locked chat’s title to itself', async () => {
        await render();
        await type('plan');
        await wait(500);
        await press('intel-row-briefing-b1');
        await press('intel-row-s1');
        expect(state.push.mock.calls.map(([to]) => to)).toEqual([{ pathname: '/briefings/[id]', params: { id: 'b1' } }, { pathname: '/session/[id]', params: { id: 's1' } }]);
        await press('intel-row-f1');
        await vi.waitFor(() => expect(state.feedback).toHaveBeenCalledWith({ initialSegment: 'plaza', initialItemId: 'f1' }));
        expect($('intel-row-r1')!.textContent).toContain('Three steps are enough');
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
        await press('intel-row-r1');
        expect(openSpy).toHaveBeenLastCalledWith(expect.stringMatching(/\/resources\/r1$/), '_blank', 'noopener,noreferrer');
        openSpy.mockRestore();
        expect($('intel-row-k1')!.tagName).toBe('DIV');
        expect($('intel-row-s1')!.textContent).toContain('Shared plan');
        expect(host.textContent).not.toContain('Private title');
        expect(host.querySelector('button button')).toBeNull();
    });

    it('hands the results to a chat in one press', async () => {
        await render();
        await type('plan');
        await wait(500);
        await press('intel-ask');
        const [question, key, options] = state.ask.mock.calls[0];
        expect([key, options]).toEqual(['intel', { displayQuestion: 'askAboutQuery:plan', complete: true }]);
        expect(question).toMatch(/^askAboutQuery:plan\naskNote\n/);
        expect(question).toContain('- Night check — Disk full — Bo · Ops · routineFailed · 2m');
    });

    it('tells too many searches from a failure, and tries again on request', async () => {
        state.fetch.mockRejectedValueOnce({ status: 429 }).mockRejectedValueOnce({ status: 500 });
        await render();
        await type('plan');
        await wait(500);
        expect($('intel-failed')!.textContent).toContain('errRate');
        await press('intel-retry');
        expect($('intel-failed')!.textContent).toContain('failed');
        await press('intel-retry');
        expect($('intel-results')).toBeTruthy();
    });

    it('says when nothing was found', async () => {
        state.fetch.mockResolvedValue({ ...response, sources: {} });
        await render();
        await type('zzz');
        await wait(500);
        expect($('intel-empty')).toBeTruthy();
    });

    it('cuts the hand-over to a sensible length', () => {
        const groups = intelGroups({ ...response, sources: { knowledge: { items: Array.from({ length: 200 }, (_, index) => ({ ...response.sources.knowledge.items[0], id: String(index), description: 'x'.repeat(200) })) } } }, () => null, 0);
        const text = composeIntelAsk('', groups);
        expect(text.startsWith('askLatest\n')).toBe(true);
        expect(text.length).toBeLessThan(6_200);
    });
});

describe('member sessions of people and digital staff', () => {
    const base = { ownerName: 'Bo', department: 'Ops', project: null, summary: '', active: true, updatedAt: 1 };
    const members = { ...response, sources: { ...response.sources, memberSessions: { label: '', items: [
        { ...base, sessionId: 's1', accountId: 'a', title: 'Plan the week', identityKind: 'human' },
        { ...base, sessionId: 'far', accountId: 'b', title: 'Nightly checks', identityKind: 'specialist', specialistId: 'sp_1', badgeNumber: 7, ownerDisplayName: 'Ada' },
    ] } } };

    it('is offered only to those the server answers', async () => {
        await render();
        expect($('intel-source-memberSessions')).toBeNull();
        state.isExecutive = true;
        await act(async () => root.unmount());
        root = createRoot(host);
        await render();
        expect($('intel-source-memberSessions')).toBeTruthy();
    });

    it('asks again for people or staff alone, and tags the staff with who answers for them', async () => {
        state.isAdmin = true;
        state.fetch.mockResolvedValue(members);
        await render();
        expect($('intel-identity')).toBeNull();
        await press('intel-source-memberSessions');
        await vi.waitFor(() => expect($('intel-row-far')).toBeTruthy());
        expect($('intel-row-far')!.textContent).toContain('AI · NO.0007');
        expect($('intel-row-far')!.textContent).toContain('owner:Ada');
        expect($('intel-row-s1')!.textContent).not.toContain('AI ·');
        await press('intel-identity-specialist');
        expect(state.fetch.mock.lastCall![0]).toEqual({ q: '', sources: ['memberSessions'], limit: 20, identityFilter: 'specialist' });
        await press('intel-identity-human');
        expect(state.fetch.mock.lastCall![0].identityFilter).toBe('human');
    });

    it('takes an answer without that source as it is', () => {
        expect(intelGroups(response, () => null, 1).some((group) => group.source === 'memberSessions')).toBe(false);
    });

    it('forgets the choice and every answer the moment the role is lost', async () => {
        state.isExecutive = true;
        state.fetch.mockResolvedValue(members);
        await render();
        await press('intel-source-memberSessions');
        await vi.waitFor(() => expect($('intel-row-far')).toBeTruthy());
        await press('intel-identity-specialist');
        state.isExecutive = false;
        state.fetch.mockClear();
        await act(async () => { root.render(React.createElement(ExecutiveIntelPanel, { width: 1201, ask: state.ask, pending: null })); });
        for (const id of ['intel-source-memberSessions', 'intel-identity', 'intel-row-far', 'intel-results']) expect($(id)).toBeNull();
        expect($('intel-source-all')!.dataset.checked).toBe('true');
        // Should a server still send them with everything else, they are not shown either.
        await type('plan');
        await wait(1000);
        expect(state.fetch.mock.calls.every(([options]) => !options.sources && !options.identityFilter)).toBe(true);
        expect([$('intel-group-knowledge') !== null, $('intel-group-memberSessions')]).toEqual([true, null]);
        // Given the role again, it is asked afresh rather than taken from memory.
        state.isExecutive = true;
        await act(async () => { root.render(React.createElement(ExecutiveIntelPanel, { width: 1200, ask: state.ask, pending: null })); });
        expect($('intel-source-all')!.dataset.checked).toBe('true');
        state.fetch.mockClear();
        await press('intel-source-memberSessions');
        expect(state.fetch).toHaveBeenCalledTimes(1);
        expect($('intel-identity-all')!.dataset.checked).toBe('true');
    });
});
