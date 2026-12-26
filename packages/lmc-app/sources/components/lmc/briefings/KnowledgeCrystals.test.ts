// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ request: vi.fn(), copy: vi.fn(async (_text: string) => true), toast: vi.fn(), show: vi.fn(), open: vi.fn(), gone: vi.fn() }));
const el = vi.hoisted(() => (tag: string) => ({ children, testID, onPress, accessibilityLabel, accessibilityState, disabled }: any) => {
    const R = require('react');
    return R.createElement(tag, { 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, 'data-checked': accessibilityState?.checked, disabled }, children);
});
vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (options: any) => options.web ?? options.default }, Image: el('img'),
    View: el('div'), ScrollView: el('div'), ActivityIndicator: el('i'),
    TextInput: ({ testID, value, onChangeText }: any) => React.createElement('input', { 'data-testid': testID, value, onChange: (event: any) => onChangeText(event.target.value) }),
}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: {} } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('expo-clipboard', () => ({ setStringAsync: state.copy }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: el('button') }));
vi.mock('@/components/StyledText', () => ({ Text: el('span') }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: ({ markdown, ...props }: any) => React.createElement('article', { 'data-props': JSON.stringify(props) }, markdown) }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: state.show } }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: state.request }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => '' }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 'test' }) } }));
vi.mock('@/text', () => ({ t: (key: string, args?: any) => key.split('.').pop() + (args ? `:${Object.values(args).join()}` : ''), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '2m' }));
vi.mock('../Toast', () => ({ showToast: state.toast }));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: el('section') }));
vi.mock('./LoungeSections', () => ({ CardGlow: () => null }));
vi.mock('./loungeControls', () => ({
    LoungeButton: ({ label, onPress, testID, disabled, busy }: any) => React.createElement('button', { 'data-testid': testID, onClick: onPress, disabled: disabled || busy }, label),
    SectionHeading: ({ title, aside }: any) => React.createElement('h2', {}, title, aside),
}));

import { fetchBriefingKnowledge, type SharedKnowledgeItem, type SharedKnowledgeOverview, type SharedKnowledgeQueryResult } from '@/sync/apiBriefings';
import { KnowledgeCrystalModal, openKnowledgeCrystalHit } from './KnowledgeCrystalModal';
import { KnowledgeCrystalsSection } from './KnowledgeCrystalsSection';
import { composeCrystalAsk, crystalText, importancePercent, typeChoices, unitTypeLabel, withAnswer } from './sharedKnowledge';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const item = (id: string, over: Partial<SharedKnowledgeItem> = {}): SharedKnowledgeItem => ({ id, title: `Title ${id}`, summary: `Summary ${id}`, content: `Content ${id}`, unitType: 'fact', importance: 0.8, createdAt: 1, updatedAt: 2, ...over });
const overview = (over: Partial<SharedKnowledgeOverview> = {}): SharedKnowledgeOverview => ({ enabled: true, degraded: false, totalCount: 12, updatedAt: 5, unitTypes: [{ id: 'procedure', count: 4 }, { id: 'fact', count: 8 }], featured: [item('a'), item('b')], ...over });
const answer = (items: SharedKnowledgeItem[], over: Partial<SharedKnowledgeQueryResult> = {}): SharedKnowledgeQueryResult => ({ enabled: true, degraded: false, totalCount: 12, matchedCount: items.length, updatedAt: 5, unitTypes: overview().unitTypes, items, ...over });
const down = { degraded: true, totalCount: 0, matchedCount: 0, updatedAt: null, unitTypes: [] };

let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); });
const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($('knowledge-search'), text);
    $('knowledge-search')!.dispatchEvent(new Event('input', { bubbles: true }));
});
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const cards = () => [...host.querySelectorAll<HTMLElement>('[data-testid^="knowledge-card-"]')].map((node) => node.dataset.testid!.slice(15));
const paths = () => state.request.mock.calls.map(([path]) => String(path).replace('/v1/lmc/briefings/knowledge', ''));
const section = (knowledge = overview(), canManage = false) => act(async () => { root.render(React.createElement(KnowledgeCrystalsSection, { knowledge, width: 1000, canManage, onOpen: state.open, onGone: state.gone })); });

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    state.request.mockReset().mockResolvedValue(answer([item('x')]));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('shared knowledge band', () => {
    it('shows what the overview brought without asking for more', async () => {
        await section();
        await wait(5000);
        expect(cards()).toEqual(['a', 'b']);
        expect($('knowledge-meta')!.textContent).toBe('total:12 · updated:2m');
        expect($('knowledge-card-a')!.textContent).toMatch(/typeFact.*importance:80.*Title a.*Summary a.*2m.*readMore/);
        expect([$('knowledge-type-procedure')!.textContent, $('knowledge-type-plan'), $('knowledge-refresh'), $('knowledge-stale')]).toEqual(['typeProcedure4', null, null, null]);
        await press('knowledge-card-b');
        expect(state.open).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
        expect(state.request).not.toHaveBeenCalled();
    });

    it('searches after a pause, filters at once, and remembers answers', async () => {
        await section();
        await type('ro');
        await type('roll back');
        await wait(399);
        expect(paths()).toEqual([]);
        await wait(1);
        expect([paths(), cards(), $('knowledge-matched')!.textContent]).toEqual([['?q=roll+back&limit=100'], ['x'], 'matched:1']);
        await press('knowledge-type-procedure');
        await wait(0);
        expect(paths()[1]).toBe('?q=roll+back&unitType=procedure&limit=100');
        await press('knowledge-type-all');
        await wait(1000);
        expect(paths()).toHaveLength(2);
        await press('knowledge-clear');
        expect([cards(), $('knowledge-matched')]).toEqual([['a', 'b'], null]);
    });

    it('keeps only the answer to the last question', async () => {
        const settle: Array<(value: unknown) => void> = [];
        state.request.mockImplementation(() => new Promise((resolve) => { settle.push(resolve); }));
        await section();
        await press('knowledge-type-procedure'); await wait(0);
        await press('knowledge-type-fact'); await wait(0);
        expect(state.request.mock.calls[0][1].signal.aborted).toBe(true);
        await act(async () => { settle[1](answer([item('new')])); });
        await act(async () => { settle[0](answer([item('old')])); });
        expect(cards()).toEqual(['new']);
        // Back to the start while a search is out: its answer is not shown either.
        await type('later'); await wait(400);
        await press('knowledge-type-all'); await type('');
        await act(async () => { settle.slice(2).forEach((done) => done(answer([item('late')]))); });
        expect(cards()).toEqual(['a', 'b']);
    });

    it('opens the whole list and says when even that is cut', async () => {
        await section();
        expect($('knowledge-view-all')!.textContent).toBe('viewAll:12');
        state.request.mockResolvedValue(answer([item('a'), item('b'), item('c')], { matchedCount: 140 }));
        await press('knowledge-view-all'); await wait(0);
        expect([paths(), cards(), $('knowledge-first-only')!.textContent, $('knowledge-view-all')!.textContent]).toEqual([['?limit=100'], ['a', 'b', 'c'], 'firstOnly:3,140', 'collapse']);
        await press('knowledge-view-all'); await wait(0);
        await section(overview({ totalCount: 2 }));
        expect($('knowledge-view-all')).toBeNull();
    });

    it('lets a manager refresh past the cache', async () => {
        await section(overview(), true);
        state.request.mockResolvedValue(answer([item('n')], { totalCount: 13 }));
        await press('knowledge-refresh'); await wait(0);
        expect([paths(), cards(), $('knowledge-meta')!.textContent]).toEqual([['?limit=8&refresh=1'], ['n'], 'total:13 · updated:2m']);
        // An outage marks the page as old and leaves it standing.
        state.request.mockResolvedValue(answer([], down));
        await press('knowledge-refresh'); await wait(0);
        expect([cards(), $('knowledge-stale')!.textContent, $('knowledge-unreachable')]).toEqual([['n'], 'stale', null]);
        state.request.mockRejectedValue(Object.assign(new Error('slow down'), { status: 429 }));
        await press('knowledge-refresh'); await wait(0);
        expect([cards(), $('knowledge-failed')!.textContent]).toEqual([['n'], 'errRateretry']);
    });

    it('says so when nothing can be reached, and comes back on retry', async () => {
        await section(overview({ ...down, featured: [] }));
        expect([$('knowledge-unreachable')!.textContent, $('knowledge-search'), $('knowledge-empty'), $('knowledge-stale')]).toEqual(['unreachableunreachableHintretry', null, null, null]);
        state.request.mockResolvedValue(answer([item('back')]));
        await press('knowledge-retry'); await wait(0);
        // Only a manager's retry skips the cache.
        expect([paths(), cards(), $('knowledge-unreachable')]).toEqual([['?limit=8'], ['back'], null]);
    });

    it('tells no match from a failed search and from an empty space, and leaves when the space is gone', async () => {
        await section();
        state.request.mockResolvedValue(answer([]));
        await type('zzz'); await wait(400);
        expect([$('knowledge-no-match') !== null, cards()]).toEqual([true, []]);
        state.request.mockRejectedValueOnce(new Error('off'));
        await type('yyy'); await wait(400);
        expect([$('knowledge-failed')!.textContent, cards(), $('knowledge-no-match')]).toEqual(['failedretry', [], null]);
        state.request.mockResolvedValue(answer([item('ok')]));
        await press('knowledge-retry'); await wait(0);
        expect([$('knowledge-failed'), cards()]).toEqual([null, ['ok']]);
        state.request.mockResolvedValue(answer([], { enabled: false }));
        await type('gone'); await wait(400);
        expect(state.gone).toHaveBeenCalledTimes(1);
        await type('');
        await section(overview({ totalCount: 0, unitTypes: [], featured: [] }));
        expect([$('knowledge-empty') !== null, $('knowledge-unreachable'), $('knowledge-search')]).toEqual([true, null, null]);
    });
});

describe('crystal reader', () => {
    const entry = item('r', { title: 'Rollback', content: '## Steps\n1. Stop\n<img src=x>', unitType: 'procedure', updatedAt: Date.UTC(2026, 11, 3, 12) });
    it('shows the entry as plain Markdown, copies it, and asks about it', async () => {
        const ask = vi.fn(async (_question: string, _key: string) => true);
        const close = vi.fn();
        await act(async () => { root.render(React.createElement(KnowledgeCrystalModal, { item: entry, ask, onClose: close })); });
        expect($('crystal-meta')!.textContent).toBe('importance:80 · updated:December 3, 2026');
        expect(JSON.parse(host.querySelector('article')!.dataset.props!)).toEqual({ allowRecommendations: false, allowInteractive: false, allowHtmlImg: false, allowTones: false });
        await press('crystal-copy');
        expect([state.copy.mock.calls, state.toast.mock.calls]).toEqual([[[`Rollback\n\n${entry.content}`]], [['copied', 'success']]]);
        await press('crystal-ask');
        expect(ask).toHaveBeenCalledWith(composeCrystalAsk(entry), 'crystal-r', { displayQuestion: `askQuestion:${entry.title}`, complete: true });
        expect(close).toHaveBeenCalledTimes(1);
    });

    it('finds the whole entry behind a search result', async () => {
        const ask = vi.fn();
        state.request.mockResolvedValue(answer([item('other'), entry]));
        await openKnowledgeCrystalHit({ id: 'r', title: 'Rollback' }, ask);
        expect([paths(), state.show.mock.calls[0][0].props]).toEqual([['?q=Rollback&limit=100'], { item: entry, ask }]);
        await openKnowledgeCrystalHit({ id: 'missing', title: 'Rollback' }, ask);
        state.request.mockRejectedValue(new Error('off'));
        await openKnowledgeCrystalHit({ id: 'r', title: 'Rollback' }, ask);
        expect([state.toast.mock.calls, state.show.mock.calls.length]).toEqual([[['gone', 'info'], ['failed', 'error']], 1]);
    });
});

describe('wording and requests', () => {
    it('keeps to what the server takes', async () => {
        await fetchBriefingKnowledge();
        await fetchBriefingKnowledge({ q: ` ${'a'.repeat(130)} `, limit: 999, unitType: 'plan' });
        expect(paths()).toEqual(['', `?q=${'a'.repeat(120)}&unitType=plan&limit=100`]);
    });

    it('names every type and survives one it does not know', () => {
        expect(['procedure', 'fact', 'decision', 'insight', 'plan', 'learning', 'event', 'context', 'novel'].map((id) => unitTypeLabel(id as any))).toEqual(['typeProcedure', 'typeFact', 'typeDecision', 'typeInsight', 'typePlan', 'typeLearning', 'typeEvent', 'typeContext', 'typeFact']);
        expect([importancePercent(0.876), importancePercent(3), importancePercent(NaN)]).toEqual([88, 100, 0]);
        expect(typeChoices([{ id: 'fact', count: 2 }, { id: 'plan', count: 0 }], 'event')).toEqual([{ id: 'fact', count: 2 }, { id: 'event', count: 0 }]);
        expect(withAnswer(overview(), answer([], down), []).featured).toHaveLength(2);
        expect(crystalText(item('q', { title: 'Same', content: 'Same words' }))).toBe('Same words');
        expect(composeCrystalAsk(item('q'))).toBe('askQuestion:Title q\n\naskNote\n\n### Title q\nContent q');
    });
});
