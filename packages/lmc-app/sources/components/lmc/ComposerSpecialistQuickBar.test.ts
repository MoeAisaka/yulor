// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ roster: [] as any[], sessions: [] as { name: string }[], dark: false, show: vi.fn(), badge: vi.fn(), toast: vi.fn(), select: vi.fn() }));
function dom(tag: string) {
    return ({ children, testID, onPress, onHoverIn, onHoverOut, accessibilityLabel, disabled, pointerEvents, ref }: any) => React.createElement(tag, {
        ref, disabled, 'data-testid': testID, 'data-pointer': pointerEvents, 'aria-label': accessibilityLabel, onClick: onPress, onMouseEnter: onHoverIn, onMouseLeave: onHoverOut,
    }, children);
}
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (options: any) => options.web }, Image: 'img', ScrollView: dom('div'), View: dom('div') }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: state.dark, colors: { text: '#111', textSecondary: '#666', surface: '#fff', status: {} } } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/Switch', () => ({ Switch: ({ testID, value, onValueChange }: any) => React.createElement('button', { 'data-testid': testID, 'aria-checked': value, role: 'switch', onClick: () => onValueChange(!value) }) }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}), uiFont: {}, uiRadius: {}, uiTones: () => ({}) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: state.show } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ accountId: 'u1' }) }));
vi.mock('@/sync/apiBriefings', () => ({ useBriefingAssetUrl: (url?: string | null) => url ?? null }));
vi.mock('@/sync/storage', () => ({ useAllSessions: () => state.sessions }));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: (session: { name: string }) => session.name }));
vi.mock('@/sync/collaborationMentionStore', () => ({
    buildMentionTokenMaps: (specs: any[]) => ({
        specialistTokenById: new Map(specs.map((s) => [s.id, `@${s.name}`])),
        colleagueTokenByAccountId: new Map(),
    }),
    getCachedMentionColleagues: () => [],
    getCachedMentionSpecialists: () => state.roster,
    prefetchCollaborationMentions: vi.fn(),
    recordCollaborationMentionSelection: state.select,
    subscribeCollaborationMentions: () => () => {},
}));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', isChineseLanguage: () => false, t: (k: string, args?: any) => k.split('.').pop() + (args ? `:${Object.values(args).join()}` : '') }));
vi.mock('./elevation', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ border: '#ddd', subtle: '#f5f5f5', brandSoft: '#eef', brandInk: '#2563eb' }) }));
vi.mock('./missionUi', () => ({ MissionBadge: ({ label }: any) => React.createElement('em', null, label), MissionButton: ({ label, ...rest }: any) => React.createElement(dom('button'), rest, label) }));
vi.mock('./Toast', () => ({ showToast: state.toast }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: ({ testID, children }: any) => React.createElement('div', { 'data-testid': testID }, children) }));
vi.mock('./specialists/CyberEmployeeBadgeCard', () => ({ CyberEmployeeAvatarWithBadge: ({ testID, onOpen }: any) => React.createElement('button', { 'data-testid': testID, onClick: onOpen }), openCyberEmployeeBadge: state.badge }));

import type { MentionableSpecialist } from '@/sync/collaborationMentionStore';
import { ComposerSpecialistQuickBar, appendComposerMentionToken, hasComposerMentionToken } from './ComposerSpecialistQuickBar';
import { QuickSpecialistManagerDialog } from './QuickSpecialistManagerDialog';
import {
    DEFAULT_QUICK_SPECIALIST_PREFS, arrangeQuickSpecialists, inferMemberBusinessLine, moveQuickSpecialist, rankQuickSummonSpecialists, readQuickSpecialistBarHidden, readQuickSpecialistPrefs,
    readQuickSpecialistUsage, recordQuickSpecialistUsage, setQuickSpecialistVisible, shouldShowQuickSpecialistBar, specialistSummonExample, writeQuickSpecialistBarHidden, writeQuickSpecialistPrefs,
} from './quickSpecialists';

const mk = (id: string, name: string, role: string, duty: string, activeRuns = 0): MentionableSpecialist => ({
    id,
    name,
    slug: id,
    role,
    duty,
    icon: 'sparkles',
    avatarUrl: null,
    activeRuns,
    accessScope: 'public',
});

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
        clear: () => { store.clear(); },
    });
});

describe('ComposerSpecialistQuickBar helpers', () => {
    it('ranks authorized specialists by context relevance first, then usage frequency and active runs', () => {
        const list = [
            mk('sp_a', 'AuditBot', 'Compliance', 'Attendance and policy checks', 0),
            mk('sp_b', 'DocsBot', 'Librarian', 'Knowledge search and documentation', 0),
            mk('sp_c', 'SeoBot', 'SEO Analyst', 'Global storefront SEO crawl diagnostics', 1),
        ];

        // Context mentions SEO -> sp_c jumps first even with 0 prior usage
        const byContext = rankQuickSummonSpecialists(list, {
            usageCounts: { sp_a: 5 },
            contextText: 'Investigate storefront SEO crawl anomaly',
            maxItems: 5,
        });
        expect(byContext.map((s) => s.id)).toEqual(['sp_c', 'sp_a', 'sp_b']);

        // Without context match -> usage frequency leads, then activeRuns
        const byUsage = rankQuickSummonSpecialists(list, {
            usageCounts: { sp_b: 3 },
            contextText: 'General discussion',
            maxItems: 5,
        });
        expect(byUsage.map((s) => s.id)).toEqual(['sp_b', 'sp_c', 'sp_a']);
    });

    it('persists per-account usage frequency and the hidden bar cleanly', () => {
        expect(readQuickSpecialistUsage('acct_1')).toEqual({});
        recordQuickSpecialistUsage('acct_1', 'sp_x');
        recordQuickSpecialistUsage('acct_1', 'sp_x');
        expect(readQuickSpecialistUsage('acct_1')).toEqual({ sp_x: 2 });
        expect(readQuickSpecialistUsage('acct_2')).toEqual({});

        expect(readQuickSpecialistBarHidden('acct_1')).toBe(false);
        writeQuickSpecialistBarHidden('acct_1', true);
        expect(readQuickSpecialistBarHidden('acct_1')).toBe(true);
        expect(readQuickSpecialistBarHidden('acct_2')).toBe(false);
    });

    it('yields automatically when queue, attachments, quotes, or autocomplete menus are visible', () => {
        const base = { enabled: true, specialistCount: 3, hasQueue: false, hasAttachments: false, hasQuotes: false, autocompleteOpen: false };
        expect(shouldShowQuickSpecialistBar(base)).toBe(true);
        expect(shouldShowQuickSpecialistBar({ ...base, barHidden: true })).toBe(false);
        expect(shouldShowQuickSpecialistBar({ ...base, hasQueue: true })).toBe(false);
        expect(shouldShowQuickSpecialistBar({ ...base, hasAttachments: true })).toBe(false);
        expect(shouldShowQuickSpecialistBar({ ...base, hasQuotes: true })).toBe(false);
        expect(shouldShowQuickSpecialistBar({ ...base, autocompleteOpen: true })).toBe(false);
        expect(shouldShowQuickSpecialistBar({ ...base, specialistCount: 0 })).toBe(false);
    });

    it('appends disambiguated mention tokens with strict boundary matching so prefix names never collide', () => {
        expect(hasComposerMentionToken('@AlphaBot check this', '@Alpha')).toBe(false);
        expect(hasComposerMentionToken('@Alpha check this', '@Alpha')).toBe(true);
        expect(appendComposerMentionToken('@AlphaBot please check', '@Alpha')).toBe('@AlphaBot please check @Alpha ');
        expect(appendComposerMentionToken('@Alpha please check', '@Alpha')).toBe('@Alpha please check');
        expect(appendComposerMentionToken('', '@Alpha(SEO)')).toBe('@Alpha(SEO) ');
    });
});

const staff = (id: string, patch: Partial<MentionableSpecialist> = {}): MentionableSpecialist => ({ ...mk(id, id.toUpperCase(), 'Analyst', 'Checks the figures.'), businessLine: 'general', shareTier: 'public', ...patch });
const shownIds = (list: MentionableSpecialist[], options: Partial<Parameters<typeof arrangeQuickSpecialists>[1]> = {}) =>
    arrangeQuickSpecialists(list, { prefs: DEFAULT_QUICK_SPECIALIST_PREFS, line: null, ...options }).filter((row) => row.visible).map((row) => row.specialist.id);

describe('who stands on the bar', () => {
    const list = [staff('gen'), staff('dom', { businessLine: 'domestic' }), staff('sea', { businessLine: 'overseas' })];

    it('infers the business line from this chat first, then recent titles, and says nothing when unsure', () => {
        expect(inferMemberBusinessLine(['Overseas storefront audit'])).toBe('overseas');
        expect(inferMemberBusinessLine(['国内会员活动'])).toBe('domestic');
        expect(inferMemberBusinessLine([null, 'domestic report', '国内周报', 'Chat'])).toBe('domestic');
        expect(inferMemberBusinessLine(['海外站', '国内周报', '国内月报'])).toBe('overseas');
        expect(inferMemberBusinessLine(['Fix the build', 'one overseas note'])).toBeNull();
        expect(inferMemberBusinessLine(['国内与海外对比'])).toBeNull();
        expect(inferMemberBusinessLine([])).toBeNull();
    });

    it('leaves out only the other business line, and brings it back on request', () => {
        expect(shownIds(list)).toEqual(['gen', 'dom', 'sea']);
        expect(shownIds(list, { line: 'domestic' })).toEqual(['gen', 'dom']);
        expect(shownIds(list, { line: 'overseas' })).toEqual(['gen', 'sea']);
        expect(shownIds(list, { line: 'domestic', prefs: { ...DEFAULT_QUICK_SPECIALIST_PREFS, showCrossLine: true } })).toEqual(['gen', 'dom', 'sea']);
        expect(shownIds(list, { line: 'domestic', prefs: setQuickSpecialistVisible(DEFAULT_QUICK_SPECIALIST_PREFS, 'sea', true) })).toEqual(['gen', 'dom', 'sea']);
    });

    it('keeps a chosen order over the ranking, and newcomers after it', () => {
        const prefs = moveQuickSpecialist(DEFAULT_QUICK_SPECIALIST_PREFS, ['gen', 'dom', 'sea'], 'sea', -1);
        expect(prefs.order).toEqual(['gen', 'sea', 'dom']);
        // Moving one by hand keeps that one, not everybody, in spite of the business line.
        expect(shownIds(list, { prefs, line: 'domestic' })).toEqual(['gen', 'sea', 'dom']);
        expect(shownIds([staff('new'), ...list], { prefs, usageCounts: { new: 9 } })).toEqual(['gen', 'sea', 'dom', 'new']);
        expect(moveQuickSpecialist(prefs, prefs.order, 'gen', -1)).toBe(prefs);
    });

    it('stores order and visibility per account and survives broken storage', () => {
        writeQuickSpecialistPrefs('p1', setQuickSpecialistVisible(moveQuickSpecialist(DEFAULT_QUICK_SPECIALIST_PREFS, ['a', 'b'], 'b', -1), 'a', false));
        expect(readQuickSpecialistPrefs('p1')).toMatchObject({ order: ['b', 'a'], hidden: ['a'] });
        expect(readQuickSpecialistPrefs('p2')).toEqual(DEFAULT_QUICK_SPECIALIST_PREFS);
        localStorage.setItem('yulor:quick-specialist-prefs:v1:p3', '{broken');
        expect(readQuickSpecialistPrefs('p3')).toEqual(DEFAULT_QUICK_SPECIALIST_PREFS);
    });

    it('offers its own example, or one made from its duty', () => {
        const fromDuty = (duty: string) => `help with: ${duty}`;
        expect(specialistSummonExample(staff('a', { samplePrompt: 'Compare two weeks' }), fromDuty)).toBe('@A Compare two weeks');
        expect(specialistSummonExample(staff('a', { samplePrompt: '@A go' }), fromDuty)).toBe('@A go');
        expect(specialistSummonExample(staff('a'), fromDuty)).toBe('@A help with: Checks the figures');
    });
});

describe('the bar and its manager', () => {
    let host: HTMLDivElement;
    let root: Root;
    const $ = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const press = (id: string) => act(async () => { $(id)!.click(); });
    const pills = () => [...document.querySelectorAll('[data-testid^="composer-specialist-pill-"]')].map((node) => node.getAttribute('data-testid')!.slice(25));
    const summon = vi.fn();
    const bar = (patch = {}) => React.createElement(ComposerSpecialistQuickBar, { sessionId: 's1', contextText: 'Plan', hasQueue: false, hasAttachments: false, hasQuotes: false, autocompleteOpen: false, onSummon: summon, ...patch });
    const show = (element: React.ReactElement) => act(async () => { root.render(element); });

    beforeEach(() => {
        vi.clearAllMocks();
        Object.assign(state, { dark: false, sessions: [], roster: [staff('gen'), staff('dom', { businessLine: 'domestic', samplePrompt: 'Sum up the week', shareTier: 'department' }), staff('sea', { businessLine: 'overseas' })] });
        host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    });
    afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

    it('is only pills and one quiet button, and a pill summons', async () => {
        await show(bar());
        expect(pills()).toEqual(['gen', 'dom', 'sea']);
        expect($('composer-specialist-bar')!.querySelectorAll('button')).toHaveLength(4);
        expect($('composer-specialist-bar')!.textContent).not.toMatch(/[×✨]/);
        await press('composer-specialist-pill-dom');
        expect(summon).toHaveBeenCalledWith(state.roster[1], '@DOM');
        expect(readQuickSpecialistUsage('u1')).toEqual({ dom: 1 });
    });

    it('leaves out the other business line when recent chats point to one', async () => {
        state.sessions = [{ name: '国内活动' }, { name: '国内周报' }];
        await show(bar());
        expect(pills()).toEqual(['gen', 'dom']);
    });

    it('shows who someone is above the pill, out of the way of the pointer, in both colour modes', async () => {
        for (state.dark of [false, true]) {
            vi.useFakeTimers();
            await show(bar());
            const over = (type: string) => act(async () => { $('composer-specialist-pill-dom')!.dispatchEvent(new MouseEvent(type, { bubbles: true })); });
            await over('mouseover');
            expect($('composer-specialist-hover-card')).toBeNull();
            await act(async () => { vi.advanceTimersByTime(400); });
            const card = $('composer-specialist-hover-card')!;
            expect(card.dataset.pointer).toBe('none');
            for (const part of ['DOM', 'Analyst', 'lineDomestic', 'tierDepartment', 'standby', 'Checks the figures.']) expect(card.textContent).toContain(part);
            expect($('composer-specialist-hover-example')!.textContent).toBe('@DOM Sum up the week');
            await over('mouseout');
            expect($('composer-specialist-hover-card')).toBeNull();
            await act(async () => { root.render(null); });
        }
    });

    it('opens the manager from the trailing button', async () => {
        await show(bar());
        await press('composer-specialist-bar-manage');
        await vi.waitFor(() => expect(state.show).toHaveBeenCalled());
        expect(state.show.mock.lastCall![0].component).toBe(QuickSpecialistManagerDialog);
    });

    it('reorders, hides, shows the other line, opens a badge, hides the whole bar and restores it all', async () => {
        await show(React.createElement(React.Fragment, null, bar({ contextText: '国内' }), React.createElement(QuickSpecialistManagerDialog, { contextText: '国内', line: 'domestic' })));
        expect(pills()).toEqual(['gen', 'dom']);
        await press('quick-specialist-cross-line');
        expect(pills()).toEqual(['gen', 'dom', 'sea']);
        await press('quick-specialist-down-gen');
        expect(pills()).toEqual(['dom', 'gen', 'sea']);
        await press('quick-specialist-visible-gen');
        expect(pills()).toEqual(['dom', 'sea']);
        expect(readQuickSpecialistPrefs('u1')).toMatchObject({ order: ['dom', 'gen', 'sea'], hidden: ['gen'], showCrossLine: true });
        await press('quick-specialist-badge-dom');
        expect(state.badge.mock.lastCall![0]).toMatchObject({ id: 'dom', name: 'DOM', status: { label: 'standby' } });
        await press('quick-specialist-bar-toggle');
        expect([$('composer-specialist-bar'), readQuickSpecialistBarHidden('u1'), state.toast.mock.calls]).toEqual([null, true, [['quickSummonHiddenToast', 'info']]]);
        await press('quick-specialist-restore');
        expect(readQuickSpecialistBarHidden('u1')).toBe(false);
        expect(pills()).toEqual(['gen', 'dom']);
    });
});
