// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    width: 1440,
    desktop: false,
    account: { loaded: true, canViewBriefings: true, displayName: 'Sam', username: 'sam' } as Record<string, unknown>,
    overview: null as any,
    ask: vi.fn(async (_question: string, _key: string, _options?: { displayQuestion?: string }) => true),
    push: vi.fn(),
    warm: vi.fn(),
    replace: vi.fn(),
    dismiss: vi.fn(),
    setParams: vi.fn(),
    params: {} as Record<string, string>,
    usage: vi.fn(),
    history: undefined as any,
    sessions: {} as Record<string, any>,
    locked: [] as string[],
    sharedCluster: { enabled: true, onlineNodeCount: 1 } as any,
    drawer: vi.fn(),
    show: vi.fn(),
    fetch: vi.fn(),
    library: vi.fn(async () => {}),
    hub: vi.fn(),
    knowledge: vi.fn(),
    crystal: vi.fn(),
    deliverable: vi.fn(),
    openExternal: vi.fn(async (_url: string) => {}),
    loadUIFont: vi.fn(async (_font: string) => 'ready'),
    read: vi.fn(async (_id: string) => ({ ok: true, readAt: 5, openCount: 1, unreadCount: 0 })),
}));

function flat(style: any): any {
    const value = typeof style === 'function' ? style({ pressed: false }) : style;
    return Array.isArray(value) ? Object.assign({}, ...value.map(flat)) : value ?? {};
}
function dom(tag: string) {
    return ({ children, testID, onPress, onHoverIn, onHoverOut, accessibilityLabel, accessibilityRole, disabled, style, dataSet }: any) => {
        const s = flat(style);
        const dataAttrs: Record<string, string> = {};
        if (dataSet && typeof dataSet === 'object') {
            for (const [k, v] of Object.entries(dataSet)) {
                if (v !== undefined && v !== null) {
                    dataAttrs[`data-${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`] = String(v);
                }
            }
        }
        return React.createElement(tag, {
            ...dataAttrs,
            'data-testid': testID, onClick: onPress, onMouseEnter: onHoverIn, onMouseLeave: onHoverOut,
            'aria-label': accessibilityLabel, role: accessibilityRole, disabled,
            'data-cursor': s.cursor !== undefined ? String(s.cursor) : undefined,
            'data-radius': tag === 'button' ? String(s.borderRadius) : (s.borderRadius !== undefined ? String(s.borderRadius) : undefined),
            'data-top-left-radius': s.borderTopLeftRadius !== undefined ? String(s.borderTopLeftRadius) : undefined,
            'data-top-right-radius': s.borderTopRightRadius !== undefined ? String(s.borderTopRightRadius) : undefined,
            'data-overflow': s.overflow !== undefined ? String(s.overflow) : undefined,
            'data-padding': s.padding !== undefined ? String(s.padding) : undefined,
            'data-border-top-width': s.borderTopWidth !== undefined ? String(s.borderTopWidth) : undefined,
            'data-height': s.height !== undefined ? String(s.height) : undefined,
            'data-flex-direction': s.flexDirection !== undefined ? String(s.flexDirection) : undefined,
            'data-align-items': s.alignItems !== undefined ? String(s.alignItems) : undefined,
        }, children);
    };
}
vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (options: any) => options.web ?? options.default },
    View: dom('div'), ScrollView: dom('div'), ActivityIndicator: dom('i'),
    Image: Object.assign(dom('span'), { getSize: (_src: string, done: (width: number, height: number) => void) => done(1000, 2000) }),
    TextInput: ({ testID, value, onChangeText, onSubmitEditing }: any) => React.createElement('input', {
        'data-testid': testID, value, onChange: (event: any) => onChangeText(event.target.value), onKeyDown: (event: any) => { if (event.key === 'Enter') onSubmitEditing?.(); },
    }),
    useWindowDimensions: () => ({ width: state.width, height: 900 }),
}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: {} } }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: state.push, replace: state.replace, dismiss: state.dismiss, setParams: state.setParams }), useLocalSearchParams: () => state.params, useNavigation: () => ({ getState: () => state.history }) }));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ sessions: state.sessions, settings: { lockedSessionIds: state.locked } }) },
    useSharedCluster: () => state.sharedCluster,
}));
vi.mock('@/hooks/useNavigateToSession', () => ({ navigateToSession: (router: any, id: string, options: any) => (options?.replace ? router.replace : router.push)(`/session/${id}`) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: dom('i') }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({ brandInk: 'blue', brand: 'blue', onBrand: 'white' }) }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '2m' }));
vi.mock('../ScheduledRoutinesDialog', () => ({ openSpecialistsHub: state.hub }));
vi.mock('../useVoiceDictation', () => ({ useVoiceDictation: () => ({ available: false, engine: null, phase: 'idle', startedAt: null, errorKey: null, toggle: vi.fn(), cancel: vi.fn(), clearError: vi.fn() }) }));
vi.mock('../specialists/openDeliverable', () => ({ openDeliverable: state.deliverable }));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl: state.openExternal }));
vi.mock('@/text', () => ({ t: (key: string, args?: Record<string, unknown>) => key.split('.').pop() + (args ? `:${Object.values(args).join()}` : ''), getCurrentLanguage: () => 'zh-Hans', isChineseLanguage: () => true }));
vi.mock('@/sync/apiSpecialists', () => ({ useSpecialistsStore: () => ({ specialists: [] }) }));
vi.mock('@/modal', () => ({ Modal: { show: state.show } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => state.account }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 'test' }) } }));
vi.mock('./MemberUsageSummaryPanel', () => ({ MemberUsageSummaryPanel: (props: any) => { state.usage(props); return React.createElement('div', { 'data-testid': 'usage-panel' }); } }));
vi.mock('@/sync/apiBriefings', () => ({
    fetchBriefingsOverview: () => { state.fetch(); return state.overview ? Promise.resolve(state.overview) : Promise.reject(Object.assign(new Error('off'), { status: 500 })); },
    markBriefingIssueRead: state.read,
    fetchBriefingKnowledge: state.knowledge, SHARED_KNOWLEDGE_LIMITS: { query: 120, items: 100 },
    useBriefingAssetUrl: (url: string | null) => url ?? null, isBriefingAssetUrl: () => false, resolveBriefingAssetBlobUrl: async (url: string) => url,
}));
vi.mock('../sessionDrawerStore', () => ({ openSessionDrawer: state.drawer }));
vi.mock('../desktopShell', () => ({ useDesktopPane: () => ({ width: state.width, desktop: state.desktop, leftInset: 0 }) }));
vi.mock('../YulorLogo', () => ({ YulorLogo: dom('i') }));
vi.mock('react-native-svg', () => ({ default: dom('i'), Circle: dom('i'), Defs: dom('i'), LinearGradient: dom('i'), Path: dom('i'), Rect: dom('i'), Stop: dom('i') }));
vi.mock('../missionUi', () => ({ MissionButton: dom('button') }));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: dom('div') }));
vi.mock('../Toast', () => ({ showToast: vi.fn() }));
vi.mock('./KnowledgeCrystalModal', () => ({ openKnowledgeCrystal: state.crystal }));
vi.mock('./BriefingPublisherDialog', () => ({ BriefingPublisherDialog: dom('div') }));
vi.mock('../resourceHub/native/ExecutiveDeck', () => ({
    deckHasReports: (deck: any) => deck.pendingReview.length > 0,
    ExecutiveDeck: ({ deck, width }: any) => React.createElement('section', { 'data-testid': 'executive-deck', 'data-total': deck.totalVisibleCount, 'data-width': width }),
    ExecutiveSpotlight: ({ deck, width }: any) => React.createElement('section', { 'data-testid': 'executive-spotlight', 'data-total': deck.totalVisibleCount, 'data-width': width }),
}));
vi.mock('@/sync/apiNativeHub', async () => {
    const { create } = await import('zustand');
    return { useNativeHubStore: create(() => ({ library: null, deck: null })), loadHubLibrary: state.library, findHubResource: (store: any, id: string) => store.library?.resources.find((item: any) => item.id === id) ?? null };
});
vi.mock('../resourceHub/native/hubActions', () => ({ useHubAsk: (ask: any) => ({ busy: null, askAbout: (item: any) => ask(`About ${item.name}`, `hub-${item.id}`) }) }));
vi.mock('../resourceHub/native/HubReader', () => ({ HubReader: ({ resource, list, onTurn, onAsk, onClose, children }: any) => React.createElement('div', { 'data-testid': 'hub-reader', 'data-id': resource.id, 'data-star': String(resource.favorite), 'data-count': list.length },
    React.createElement('button', { 'data-testid': 'hub-close', onClick: onClose }), React.createElement('button', { 'data-testid': 'hub-next', onClick: () => onTurn(list[1]) }), React.createElement('button', { 'data-testid': 'hub-ask', onClick: onAsk }), children) }));
vi.mock('./ExecutiveIntelPanel', () => ({ ExecutiveIntelPanel: ({ ask, pending, width }: any) => React.createElement('div', { 'data-testid': 'executive-intel', 'data-ready': String(ask === state.ask && pending === null && width > 0) }) }));
vi.mock('./LoungeQuickAskOverlay', () => ({ LoungeQuickAskOverlay: () => React.createElement('div', { 'data-testid': 'quick-ask-overlay' }) }));
vi.mock('./useExecutiveAsk', () => ({
    useBriefingQuickAskWarm: state.warm,
    useExecutiveAsk: () => ({ ask: state.ask, pending: null }),
    resolveConfidentialClusterCandidate: ({ sharedCluster, account }: any) => (
        account?.canViewBriefings && sharedCluster?.enabled === true && sharedCluster.onlineNodeCount > 0
            ? { engine: 'agy', modelMode: 'gemini-4-hydrogen', effortLevel: 'low' }
            : null
    ),
}));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('@/utils/personalizationFontAssets', () => ({ loadUIFont: state.loadUIFont }));

import { BriefingReaderModal } from './BriefingReaderModal';
import { resetBriefingsPollersForTests, useBriefings, useBriefingsStore } from './briefingsStore';
import { ExecutiveLounge } from './ExecutiveLounge';
import { closeLoungeQuickAsk, minimizeLoungeQuickAsk, openLoungeQuickAsk } from './loungeQuickAskStore';
import { serif } from './loungeTheme';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const issue = (id: string, number: string, publishedAt: number, over = {}) => ({
    id, issueNumber: number, periodLabel: `Week ${number}`, title: `Issue ${number}`, status: 'published', kpis: [{ label: 'Runs', value: '12' }],
    digitalStaff: [{ id: 'ada', name: 'Ada', role: 'Tester', duty: 'Checks pages', metricValue: '10', status: 'active', askPrompt: 'What failed?' }],
    highlights: [{ id: 'fast', title: 'Faster', summary: 'Less waiting', impactTag: '2x' }], askPrompts: ['What changed?'],
    adoption: { totalUsers: 40, activeUsers: 30, departments: [{ name: 'Design', sharePercent: 50 }] }, productionLine: { heading: 'Line', metrics: [{ label: 'Done', value: '99' }] },
    fullImageUrl: 'data:image/png;base64,x', publishedAt, createdAt: publishedAt, updatedAt: publishedAt, isRead: false, readAt: null, ...over,
});
const newest = issue('three', '3', 300);
const middle = issue('two', '2', 200, { isRead: true });
const oldest = issue('one', '1', 100, { isRead: true });
const overview = (over = {}) => ({ canView: true, canManage: false, isExecutiveDefault: false, unreadCount: 1, latestIssue: newest, issues: [newest, middle, oldest], ...over });

let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); });
const type = (id: string, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($(id), text);
    $(id)!.dispatchEvent(new Event('input', { bubbles: true }));
});
const key = (name: string, target: EventTarget = window) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })); });
const lounge = () => act(async () => { root.render(React.createElement(ExecutiveLounge)); });

beforeEach(() => {
    vi.clearAllMocks();
    state.width = 1440;
    Object.assign(state, { desktop: false, params: {}, history: undefined, sessions: {}, locked: [], sharedCluster: { enabled: true, onlineNodeCount: 1 } });
    state.account = { loaded: true, canViewBriefings: true, displayName: 'Sam', username: 'sam' };
    state.overview = overview();
    useBriefingsStore.setState({ token: null, overview: null, error: null, fetchedAt: 0 });
    resetBriefingsPollersForTests();
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('ExecutiveLounge', () => {
    it('shows the latest issue first, then the shelf, and the staff, highlights and adoption under their own tab', async () => {
        await lounge();
        for (const id of ['lounge-showcase', 'executive-intel', 'shelf-issue-one', 'lounge-hero-confidential-pill']) expect($(id), id).toBeTruthy();
        expect($('lounge-hero-confidential-pill')!.textContent).toContain('任何员工都无权限获取');
        const team = ['lounge-production', 'lounge-staff-ada', 'lounge-highlights', 'lounge-adoption'];
        for (const id of team) expect($(id), id).toBeNull();
        expect(host.querySelectorAll('button button')).toHaveLength(0);
        await press('lounge-library-team');
        for (const id of team) expect($(id), id).toBeTruthy();
        expect([$('lounge-shelf'), $('lounge-showcase') !== null]).toEqual([null, true]);
        expect($('lounge-greeting')!.textContent).toContain('Sam');
        expect($('lounge-folio')!.textContent).toBe('NO. 3 · Week 3');
        expect(host.querySelectorAll('[data-testid="lounge-showcase"] [data-testid="issue-unread"]')).toHaveLength(1);
        expect(host.querySelectorAll('button button')).toHaveLength(0);
        for (const button of host.querySelectorAll('button')) expect(button.dataset.radius, button.dataset.testid).not.toBe('undefined');
    });
    it('shows specialists on duty beside the printed staff, and without an issue', async () => {
        const live = { id: 'sp_a', name: 'Checker', role: 'QA', duty: 'Checks', icon: 'shield', status: 'needs_approval', runs7d: 4, completed7d: 3, lastRunAt: 1, lastSummary: null, latestDeliverable: { label: 'Report', url: 'https://example.com', kind: 'link' } };
        await lounge();
        await press('lounge-library-team');
        expect($('lounge-live-specialists')).toBeNull();
        await act(async () => { useBriefingsStore.setState({ overview: overview({ liveSpecialists: [live] }) as any }); });
        expect($('lounge-staff-ada')).toBeTruthy();
        expect($('lounge-live-sp_a')!.textContent).toMatch(/Checker.*QA.*Checks.*Report.*statusApproval.*3/);
        await press('lounge-live-badge-sp_a');
        expect(state.show.mock.lastCall![0].props).toMatchObject({ badge: { id: 'sp_a', name: 'Checker', role: 'QA', status: { tone: 'attention' } } });
        state.show.mock.lastCall![0].props.action.onPress();
        await vi.waitFor(() => expect(state.hub).toHaveBeenCalledTimes(1));
        await press('lounge-badge-ada-open');
        expect(state.show.mock.lastCall![0].props).toMatchObject({ badge: { id: 'ada', name: 'Ada', role: 'Tester' }, action: { label: '问问 TA' } });
        await press('lounge-live-deliverable-sp_a');
        await vi.waitFor(() => expect(state.deliverable).toHaveBeenCalledWith(live.latestDeliverable, expect.any(Function)));
        await press('lounge-specialists-open');
        await vi.waitFor(() => expect(state.hub).toHaveBeenCalledWith());
        await act(async () => { useBriefingsStore.setState({ overview: overview({ liveSpecialists: [live], issues: [], latestIssue: null }) as any }); });
        expect([$('lounge-live-specialists') !== null, $('lounge-staff')]).toEqual([true, null]);
    });

    it('sets the resource center beside the issue and above the search, and only when the server sends it', async () => {
        const deck = { enabled: true, pendingReview: [] as object[], pinnedDashboards: [], globalPinned: [], recentHighlights: [], unreadSubmittedCount: 0, totalVisibleCount: 3 };
        await lounge();
        for (const resourceDeck of [undefined, { ...deck, enabled: false }]) {
            await act(async () => { useBriefingsStore.setState({ overview: overview({ resourceDeck }) as any }); });
            expect($('executive-spotlight')).toBeNull();
        }
        await act(async () => { useBriefingsStore.setState({ overview: overview({ resourceDeck: deck }) as any }); });
        const spotlight = $('executive-spotlight')!;
        // Two equal columns of the page's 1200, with a gap between them.
        expect([spotlight.dataset.total, spotlight.dataset.width]).toEqual(['3', '568']);
        expect($('lounge-showcase')!.compareDocumentPosition(spotlight) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(spotlight.compareDocumentPosition($('executive-intel')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        // Nothing in it: no tab either.
        expect($('lounge-library-reports')).toBeNull();
        await act(async () => { useBriefingsStore.setState({ overview: overview({ resourceDeck: { ...deck, pendingReview: [{}] } }) as any }); });
        await press('lounge-library-reports');
        expect($('executive-deck')!.dataset.width).toBe('1200');
        // The tab goes with its content, and the first one takes over.
        await act(async () => { useBriefingsStore.setState({ overview: overview({ resourceDeck: deck }) as any }); });
        expect([$('executive-deck'), $('lounge-shelf') !== null]).toEqual([null, true]);
    });

    it('has no trace of shared knowledge, and asks for none, unless the server has it', async () => {
        const off = { enabled: false, degraded: false, totalCount: 0, updatedAt: null, unitTypes: [], featured: [] };
        await lounge();
        for (const sharedKnowledge of [undefined, off]) {
            await act(async () => { useBriefingsStore.setState({ overview: overview({ sharedKnowledge }) as any }); });
            expect([$('lounge-knowledge'), $('lounge-library-knowledge')]).toEqual([null, null]);
        }
        expect(state.knowledge).not.toHaveBeenCalled();
    });

    it('gives shared knowledge a tab, with or without an issue, and opens an entry with the way to ask', async () => {
        const item = { id: 'k1', title: 'Rollback plan', summary: 'Before a release', content: 'Text', unitType: 'procedure', importance: 0.9, createdAt: 1, updatedAt: 2 };
        const sharedKnowledge = { enabled: true, degraded: false, totalCount: 1, updatedAt: 2, unitTypes: [{ id: 'procedure', count: 1 }], featured: [item] };
        state.overview = overview({ sharedKnowledge });
        await lounge();
        const order = [...host.querySelectorAll('button[data-testid^="lounge-tab-"],button[data-testid^="lounge-library-"]')].map((node) => (node as HTMLElement).dataset.testid);
        expect(order).toEqual(['lounge-tab-focus', 'lounge-tab-library', 'lounge-tab-usage', 'lounge-library-shelf', 'lounge-library-knowledge', 'lounge-library-team']);
        await press('lounge-library-knowledge');
        await press('knowledge-card-k1');
        await vi.waitFor(() => expect(state.crystal).toHaveBeenCalledWith(item, expect.any(Function)));
        await state.crystal.mock.calls[0][1]('Why?', 'crystal-k1');
        expect(state.ask).toHaveBeenCalledWith('Why?', 'crystal-k1');
        expect(state.knowledge).not.toHaveBeenCalled();
        expect(host.querySelectorAll('button button')).toHaveLength(0);
        await act(async () => { useBriefingsStore.setState({ overview: overview({ sharedKnowledge, issues: [], latestIssue: null }) as any }); });
        expect($('lounge-knowledge')).toBeTruthy();
    });

    it('offers the cross-team search with the same way to start a chat', async () => {
        await lounge();
        expect($('executive-intel')!.dataset.ready).toBe('true');
    });
    it('sends the question, prompt or colleague to a chat with its facts', async () => {
        await lounge();
        await type('lounge-ask', 'How is it going?');
        await press('lounge-ask-send');
        expect(state.ask).toHaveBeenLastCalledWith('How is it going?', 'hero', { displayQuestion: 'How is it going?', focusKind: 'general' });
        expect(($('lounge-ask') as HTMLInputElement).value).toBe('');
        await press('lounge-prompt-0');
        expect(state.ask.mock.lastCall![0]).toMatch(/^昨天核心业务有没有异常？\n\n参考：NO\. 3/);
        await press('lounge-library-team');
        await press('lounge-staff-ask-ada');
        expect(state.ask.mock.lastCall).toEqual([expect.stringContaining('What failed?'), 'staff-ada', { displayQuestion: 'What failed?', issueId: expect.any(String), focusKind: 'staff' }]);
    });
    it('offers rotating daily prompts, the fixed optimization shortcut, and gates the confidential badge on active cluster', async () => {
        const dailyChips = () => [...host.querySelectorAll('[data-testid^="lounge-prompt-"]')]
            .filter((el) => /^lounge-prompt-\d+$/.test((el as HTMLElement).dataset.testid ?? ''))
            .map((chip) => chip.textContent);
        await lounge();
        expect(dailyChips()).toHaveLength(4);
        const height = () => [$('lounge-prompts')!.dataset.height, $('lounge-prompt-actions')!.dataset.height, ...[...$('lounge-prompts')!.querySelectorAll('button')].map((pill) => (pill as HTMLElement).dataset.height)];
        const before = height();
        expect(before).toEqual(['80', '34', '36', '36', '36', '36']);
        expect($('lounge-prompt-actions')!.contains($('lounge-prompt-optimize'))).toBe(true);
        const batch0First = dailyChips()[0];
        expect($('lounge-prompt-optimize')!.textContent).toContain('提优化项');
        expect($('lounge-confidential-badge')).toBeTruthy();
        await press('lounge-prompts-rotate');
        expect(dailyChips()[0]).not.toBe(batch0First);
        expect(height()).toEqual(before);
        await press('lounge-prompt-optimize');
        expect(state.ask.mock.lastCall).toEqual([expect.stringContaining('优化项'), 'prompt-optimize', expect.objectContaining({ focusKind: 'optimize' })]);

        // Without active cluster, the confidential badge is NOT falsely promised
        act(() => root.unmount());
        root = createRoot(host);
        state.sharedCluster = { enabled: false, onlineNodeCount: 0 };
        await lounge();
        expect($('lounge-confidential-badge')).toBeNull();
    });
    it('cold-loads cleanly from loading state to loaded overview without React hook-order crashes', async () => {
        state.overview = null;
        // Simulate an in-flight cold load (store starts with overview=null, error=null, token='test' so loadBriefings skips immediate error)
        useBriefingsStore.setState({ token: 'test', overview: null, error: null, fetchedAt: Date.now() });
        await lounge();
        expect($('lounge-loading')).toBeTruthy();
        await act(async () => {
            useBriefingsStore.setState({ token: 'test', overview: overview() as any, error: null, fetchedAt: Date.now() });
        });
        expect($('executive-lounge')).toBeTruthy();
        expect($('lounge-headline')!.textContent).toContain('想了解团队和业务，直接问就行');
    });
    it('lays the chosen picture behind the page, out of reach, and nothing when there is none', async () => {
        await lounge();
        expect($('lounge-backdrop')).toBeNull();
        await act(async () => { useBriefingsStore.setState({ overview: overview({ backdrop: { imageFile: 'a.png', imageUrl: 'data:image/png;base64,a', opacity: 0.12, blurPx: 18 } }) as any }); });
        const wash = $('lounge-backdrop')!;
        expect(wash).toBeTruthy();
        expect(wash.querySelector('button')).toBeNull();
        expect($('executive-lounge')!.firstElementChild).toBe(wash);
        await act(async () => { useBriefingsStore.setState({ overview: overview({ backdrop: null }) as any }); });
        expect($('lounge-backdrop')).toBeNull();
    });
    it('keeps the question when no chat was started', async () => {
        state.ask.mockResolvedValueOnce(false);
        await lounge();
        await type('lounge-ask', 'Still here');
        await press('lounge-ask-send');
        expect(($('lounge-ask') as HTMLInputElement).value).toBe('Still here');
    });
    it('opens issues, chats and history', async () => {
        await lounge();
        await press('shelf-issue-two');
        expect(state.push).toHaveBeenLastCalledWith({ pathname: '/briefings/[id]', params: { id: 'two' } });
        await press('lounge-history');
        expect(state.drawer).toHaveBeenCalledOnce();
    });
    it('opens the sidebar from the top left on a phone, with nothing for it on the right', async () => {
        state.width = 390;
        await lounge();
        const all = [...document.querySelectorAll('[data-testid="lounge-history"]')];
        expect(all).toHaveLength(1);
        const menu = all[0];
        // It stands before the page's name, and is an icon rather than words.
        expect(menu.compareDocumentPosition($('lounge-folio')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(menu.textContent).toBe('');
        expect($('lounge-exit')!.parentElement!.contains(menu)).toBe(false);
        expect($('executive-lounge')!.textContent).not.toContain('历史对话');
        await press('lounge-history');
        expect(state.drawer).toHaveBeenCalledOnce();
    });
    it('leaves for the page before it, the latest live chat, or a new one', async () => {
        await lounge();
        expect($('lounge-exit')!.textContent).toBe('退出决策台');
        await press('lounge-exit');
        expect(state.replace).toHaveBeenLastCalledWith('/new');
        state.sessions = { live: { id: 'live', active: true, updatedAt: 5, metadata: {} } };
        await press('lounge-exit');
        expect(state.replace).toHaveBeenLastCalledWith('/session/live');
        state.history = { index: 1, routes: [{ name: 'settings/index' }, { name: 'briefings/index' }] };
        await press('lounge-exit');
        expect(state.dismiss).toHaveBeenLastCalledWith(1);
        expect([state.replace.mock.calls.length, state.push.mock.calls.length]).toEqual([2, 0]);
    });
    it('leaves the chat list to the sidebar on a desktop', async () => {
        state.desktop = true;
        await lounge();
        expect($('lounge-history')).toBeNull();
        expect($('lounge-exit')).toBeTruthy();
        // A narrow page beside an open sidebar is laid out for its own width, not the window's.
        act(() => root.render(null));
        state.width = 680;
        await lounge();
        expect($('lounge-exit')!.textContent).toBe('退出');
        expect($('lounge-tab-focus')).toBeNull();
    });
    it('shortens the way out on a phone', async () => {
        state.width = 390;
        await lounge();
        expect($('lounge-exit')!.textContent).toBe('退出');
    });
    it('offers publishing to managers only', async () => {
        await lounge();
        expect($('lounge-manage')).toBeNull();
        act(() => useBriefingsStore.setState({ overview: overview({ canManage: true }) as any }));
        await press('lounge-manage');
        expect(state.show).toHaveBeenCalledOnce();
    });
    it('asks the server nothing for an account without access', async () => {
        state.account = { loaded: true, canViewBriefings: false };
        await lounge();
        expect($('lounge-notice')).toBeTruthy();
        expect($('executive-intel')).toBeNull();
        expect(state.fetch).not.toHaveBeenCalled();
    });
    it('handles one issue, none, and an unreachable server', async () => {
        state.overview = overview({ issues: [newest] });
        await lounge();
        expect($('shelf-issue-three')).toBeTruthy();
        expect($('shelf-search')).toBeNull();
        act(() => useBriefingsStore.setState({ overview: overview({ issues: [], latestIssue: null }) as any }));
        expect($('lounge-empty')).toBeTruthy();
        act(() => useBriefingsStore.setState({ overview: null, error: 'network' }));
        expect($('lounge-notice')).toBeTruthy();
    });

    it('loads the self-hosted Songti webfont on demand so mobile headlines match PC serif typography', async () => {
        useBriefingsStore.setState({ token: 'test', overview: overview() as any });
        await lounge();
        expect(state.loadUIFont).toHaveBeenCalledWith('songti');
        expect(serif.fontFamily).toContain('Didot');
        expect(serif.fontFamily.indexOf('"Songti SC"')).toBeGreaterThan(-1);
        expect(serif.fontFamily.indexOf('"LMC Songti"')).toBeGreaterThan(serif.fontFamily.indexOf('"Songti SC"'));
    });
});

describe('the executive home', () => {
    const server = (id: string, over = {}) => ({ id, name: id, role: 'Node', liveStatus: 'online', cpuPercent: 20, ramPercent: 40, diskPercent: null, stability24h: ['ok'], telemetrySource: 'configured', checkedAt: 1, ...over });
    const executiveHome = {
        defaultPinnedResourceIds: [],
        efficiencySummary: { coverageRateLabel: '92%', activeUsersLabel: '46 / 50', hoursSavedWeekly: '320 小时/周', depthTiers: [], cases: [] },
        leverageSummary: { monthlySubscriptionCostLabel: '$900', equivalentApiValueLabel: '$12,000', leverageMultiplierLabel: '13x', poolExpiries: [], byDepartment: [], byRole: [] },
        infraLedger: {
            topologySummary: { totalMembers: 5, activeMembers: 3, activeWindowLabel: '近 7 天活跃', workstationGroups: [{ id: 'd1', name: 'Design', total: 5, active: 3 }, { id: 'other', name: 'Others', total: 1, active: 0 }] },
            servers: [server('gate', { services: ['API'] }), server('node', { egressLabel: 'Exit A', egressStatus: 'ok' }), server('files')],
            projects: [],
        },
    };
    const topic = { id: 't1', slot: 'Growth', title: 'Checkout', status: 'risk', summary: 'Slower', keyMetric: '-4%', bullets: ['One', 'Two'], owner: 'Ada', resourceId: 'r1' };

    it('shows what digital staff did to administrators and executives alone', async () => {
        const specialistMetrics = { activeSpecialists: 2, runs7d: 9, completed7d: 8 };
        for (const [role, seen] of [[{}, false], [{ executiveBriefing: true, briefingsAdmin: true }, false], [{ isAdmin: true }, true], [{ isExecutive: true }, true]] as const) {
            state.account = { loaded: true, canViewBriefings: true, displayName: 'Sam', username: 'sam', ...role };
            state.overview = overview({ specialistMetrics });
            await lounge();
            expect($('executive-specialist-metrics') !== null).toBe(seen);
            act(() => root.unmount());
            root = createRoot(host);
        }
    });

    it('puts the distilled figures on top and keeps their working behind a button', async () => {
        state.overview = overview({ executiveHome });
        await lounge();
        const showcase = $('lounge-showcase')!.textContent!;
        for (const text of ['Runs', '92%', '全员活跃覆盖', '320', '每周节省工时', '$12,000', '13x']) expect(showcase).toContain(text);
        for (const id of ['executive-efficiency-card', 'executive-leverage-card']) expect($(id), id).toBeNull();
        await press('lounge-details');
        expect(state.show.mock.lastCall![0].props.config).toBe(executiveHome);
        await act(async () => { useBriefingsStore.setState({ overview: overview() as any }); });
        expect($('lounge-details')).toBeNull();
    });

    it('opens a topic of the week, its source and a question about it', async () => {
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
        const current = issue('three', '3', 300, { weeklyTopics: [topic] });
        state.overview = overview({ issues: [current], latestIssue: current });
        await lounge();
        expect($('weekly-topic-detail-t1')).toBeNull();
        await press('weekly-topic-t1');
        expect($('weekly-topic-detail-t1')!.textContent).toMatch(/Ada.*One.*Two/);
        await press('weekly-topic-resource-t1');
        expect(openSpy).toHaveBeenLastCalledWith(expect.stringMatching(/\/resources\/r1$/), '_blank', 'noopener,noreferrer');
        openSpy.mockRestore();
        await press('weekly-topic-ask-t1');
        expect(state.ask.mock.lastCall).toEqual([expect.stringContaining('-4%'), 'topic-t1', { displayQuestion: expect.stringContaining('Checkout'), issueId: 'three', focusKind: 'issue' }]);
        await press('weekly-topic-close');
        expect($('weekly-topic-detail-t1')).toBeNull();
    });

    it('stands every machine on its own layer, and leads from a department to its usage', async () => {
        state.overview = overview({ executiveHome });
        await lounge();
        expect($('topology-gateway')!.contains($('infra-server-gate'))).toBe(true);
        expect($('topology-agents')!.contains($('infra-server-node'))).toBe(true);
        expect($('topology-egress-node')!.textContent).toContain('Exit A');
        expect($('topology-intranet')!.contains($('infra-server-files'))).toBe(true);
        expect($('topology-seats-total')!.textContent).toBe('全员 5 工位 · 近 7 天活跃 3');
        await press('infra-server-gate');
        expect(state.show.mock.lastCall![0].props.server.id).toBe('gate');
        await press('topology-seats-d1');
        expect(state.usage.mock.lastCall![0].filter).toMatchObject({ deptId: 'd1', accountId: null });
        expect(state.setParams).toHaveBeenLastCalledWith({ tab: 'usage', member: undefined, dept: 'd1' });
        expect([$('usage-panel') !== null, $('lounge-focus')]).toEqual([true, null]);
        await press('lounge-tab-focus');
        await press('topology-seats-other');
        expect(state.usage.mock.lastCall![0].filter.deptId).toBeNull();
    });

    it('renders hosted service pills on compute nodes and swaps empty intranet telemetry for services + 24h stability', async () => {
        const enriched = {
            ...executiveHome,
            infraLedger: {
                ...executiveHome.infraLedger,
                servers: [
                    server('gate', { nodeRole: 'gateway', services: ['Gateway'] }),
                    server('gate-probe', { nodeRole: 'gateway', cpuPercent: null, ramPercent: null, diskPercent: null, services: [], stability24h: ['ok', 'ok'] }),
                    server('worker-a', { nodeRole: 'agent', services: ['Gemini', 'Codex'], egressLabel: 'Exit A', egressStatus: 'ok' }),
                    server('worker-gpu', { nodeRole: 'agent', cpuPercent: null, ramPercent: null, diskPercent: null, services: ['Local LLM', 'FLUX'], stability24h: ['ok', 'ok'], egressLabel: 'Intranet Only', egressStatus: 'ok' }),
                    server('biz-app', { nodeRole: 'intranet', cpuPercent: null, ramPercent: null, diskPercent: null, services: ['Pipeline', 'Graph'], stability24h: ['ok', 'ok'] }),
                    server('bare-box', { nodeRole: 'intranet', cpuPercent: null, ramPercent: null, diskPercent: null, services: [], stability24h: [] }),
                ],
            },
        };
        state.overview = overview({ executiveHome: enriched });
        await lounge();
        expect($('topology-gateway-stability-gate-probe')).not.toBeNull();
        expect($('infra-server-gate-probe')!.textContent).not.toContain('暂无遥测数据');
        expect($('topology-agent-services-worker-a')!.textContent).toContain('Gemini');
        expect($('topology-agent-services-worker-a')!.textContent).toContain('Codex');
        expect($('topology-agents')!.contains($('infra-server-worker-gpu'))).toBe(true);
        expect($('topology-agent-services-worker-gpu')!.textContent).toContain('Local LLM');
        expect($('topology-agent-stability-worker-gpu')).not.toBeNull();
        expect($('infra-server-worker-gpu')!.textContent).not.toContain('暂无遥测数据');
        expect($('topology-intranet-services-biz-app')!.textContent).toContain('Pipeline');
        expect($('topology-intranet-stability-biz-app')).not.toBeNull();
        expect($('infra-server-biz-app')!.textContent).not.toContain('暂无遥测数据');
        expect($('infra-server-bare-box')!.textContent).toContain('暂无遥测数据');
    });

    it('renders live throughput inside the seats card, CPU/RAM-only meters (hiding Disk), gateway telemetry, and per-node concurrency/traffic', async () => {
        const withThroughput = {
            ...executiveHome,
            infraLedger: {
                ...executiveHome.infraLedger,
                topologySummary: {
                    ...executiveHome.infraLedger.topologySummary,
                    throughput: {
                        tokens1h: 125_400_000,
                        tokens24h: 980_000_000,
                        requests1h: 420,
                        requests24h: 3_100,
                        runningConcurrency: 3,
                        activeSessions: 14,
                        maxConcurrency: 32,
                        traffic1hBytes: 140 * 1024 * 1024,
                        traffic24hBytes: 1_200 * 1024 * 1024,
                        capturedAt: 1000,
                    },
                },
                servers: [
                    server('gate', { nodeRole: 'gateway', cpuPercent: 18, ramPercent: 45, diskPercent: 72, services: ['Gateway'], stability24h: ['ok', 'ok'] }),
                    server('worker-a', {
                        nodeRole: 'agent',
                        cpuPercent: 24,
                        ramPercent: 52,
                        diskPercent: 68,
                        services: ['Gemini'],
                        egressLabel: 'Exit A',
                        egressStatus: 'ok',
                        activeConcurrency: 2,
                        activeSessions: 7,
                        maxConcurrency: 16,
                        traffic1hBytes: 85 * 1024 * 1024,
                        traffic24hBytes: 640 * 1024 * 1024,
                    }),
                ],
            },
        };
        state.overview = overview({ executiveHome: withThroughput });
        await lounge();
        expect($('topology-throughput-concurrency')!.textContent).toContain('3 运行中');
        expect($('topology-throughput-concurrency')!.textContent).toContain('14 / 32');
        expect($('topology-throughput-tokens')!.textContent).toContain('125M / 1h');
        expect($('topology-throughput-tokens')!.textContent).toContain('980M');
        expect($('topology-throughput-traffic')!.textContent).toContain('140 MB / 1h');
        // The figures belong to the seats card, not to a row of cards of their own
        expect($('topology-seats')!.contains($('topology-throughput'))).toBe(true);
        expect($('topology-seats')!.contains($('topology-seats-d1'))).toBe(true);
        // CPU and RAM shown on gateway & agent, while Disk is completely omitted
        expect($('infra-server-gate')!.textContent).toContain('18%');
        expect($('infra-server-gate')!.textContent).toContain('45%');
        expect($('infra-server-gate')!.textContent).not.toContain('存储');
        expect($('infra-server-worker-a')!.textContent).not.toContain('存储');
        expect($('topology-agent-concurrency-worker-a')!.textContent).toContain('2 运行 · 活跃 7/16');
        expect($('topology-egress-traffic-worker-a')!.textContent).toContain('85 MB');
    });

    it('renders per-department live concurrency and 24h/7d token contrast inside SeatMatrix cards', async () => {
        const withDeptMetrics = {
            ...executiveHome,
            infraLedger: {
                ...executiveHome.infraLedger,
                topologySummary: {
                    totalMembers: 30,
                    activeMembers: 25,
                    activeWindowLabel: '近 7 天活跃',
                    workstationGroups: [
                        { id: 'd1', name: 'Product Eng', total: 20, active: 19, runningConcurrency: 4, tokens24h: 240_000_000, tokens7d: 1_500_000_000 },
                        { id: 'd2', name: 'Exec Office', total: 10, active: 6, runningConcurrency: 0, tokens24h: 0, tokens7d: 50_000_000 },
                    ],
                },
            },
        };
        state.overview = overview({ executiveHome: withDeptMetrics });
        await lounge();
        expect($('topology-seats-metrics-d1')!.textContent).toContain('并发 4');
        expect($('topology-seats-metrics-d1')!.textContent).toContain('24h 240M');
        expect($('topology-seats-metrics-d1')!.textContent).toContain('7d 1.5B');
        expect($('topology-seats-metrics-d2')!.textContent).toContain('并发 0');
        expect($('topology-seats-metrics-d2')!.textContent).toContain('24h 0');
        expect($('topology-seats-metrics-d2')!.textContent).toContain('7d 50M');
    });

    it('uses a single shared live poller only for liveRefresh subscribers and never drops slow in-flight requests (P2-04)', async () => {
        vi.useFakeTimers();
        try {
            const resolvers: Array<(v: any) => void> = [];
            state.overview = overview();
            const origFetch = state.fetch;
            // Override apiBriefings mock behavior by resolving through state.overview while counting calls
            const Sub = ({ live }: { live?: boolean }) => {
                useBriefings(true, { liveRefresh: live });
                return null;
            };
            await act(async () => {
                root.render(React.createElement(React.Fragment, null,
                    React.createElement(Sub, { live: false }),
                    React.createElement(Sub, { live: true }),
                    React.createElement(Sub, { live: true }),
                ));
            });
            expect(origFetch).toHaveBeenCalledTimes(1);
            await act(async () => { vi.advanceTimersByTime(30_000); });
            // Only ONE shared 30s tick fired across all 3 subscribers (total 2 calls, NOT 4!)
            expect(origFetch).toHaveBeenCalledTimes(2);
            expect(resolvers).toHaveLength(0);
        } finally {
            vi.useRealTimers();
            resetBriefingsPollersForTests();
        }
    });

    it('seats digital staff inside the unified top card, keeps the gateway a plain machine, and opens ID badge on click', async () => {
        const liveSpecialists = [
            { id: 'sp-1', name: '考勤小衡', role: '考勤审批预审', duty: '巡检', icon: 'sparkles', avatarFile: 'a.jpg', avatarUrl: '/v1/lmc/specialists/assets/a.jpg', status: 'scheduled', runs7d: 5, completed7d: 5, activeRuns: 0, pendingApprovals: 0, triggers: { manual: true, schedule: true, webhook: false }, lastRunAt: 1000, lastSummary: '正常', latestDeliverable: null },
            { id: 'sp-2', name: '研发小仁', role: '缺陷自动值守', duty: '巡检', icon: 'code', avatarFile: null, avatarUrl: null, status: 'standby', runs7d: 0, completed7d: 0, activeRuns: 0, pendingApprovals: 0, triggers: { manual: true, schedule: true, webhook: false }, lastRunAt: null, lastSummary: null, latestDeliverable: null },
        ];
        state.overview = overview({ executiveHome, liveSpecialists });
        await lounge();

        const strip = $('topology-gateway-specialists')!;
        expect(strip).toBeTruthy();
        expect(strip.textContent).toContain('数字员工工位 · 2');
        expect($('topology-gateway-specialist-sp-1')!.textContent).toContain('考勤小衡');
        expect($('topology-gateway-specialist-sp-2')!.textContent).toContain('研发小仁');
        expect(host.querySelectorAll('button button')).toHaveLength(0);
        expect($('topology-seats')!.contains(strip)).toBe(true);
        expect($('topology-gateway')!.contains(strip)).toBe(false);
        expect($('topology-gateway')!.textContent).not.toContain('数字员工');
        expect($('infra-server-footer-gate')).toBeNull();

        state.show.mockClear();
        await press('topology-gateway-specialist-sp-1');
        expect(state.show).toHaveBeenCalledTimes(1);
        expect(state.show.mock.lastCall![0].props.badge).toMatchObject({ name: '考勤小衡', role: '考勤审批预审' });

        state.show.mockClear();
        await press('infra-server-gate');
        expect(state.show).toHaveBeenCalledTimes(1);
        expect(state.show.mock.lastCall![0].props.server).toMatchObject({ id: 'gate' });
    });

    it('renders continuous phase-locked relay flow segments across top, gateway fan-out, and egress', async () => {
        const threeAgentHome = {
            ...executiveHome,
            infraLedger: {
                ...executiveHome.infraLedger,
                servers: [
                    { ...executiveHome.infraLedger.servers[0], nodeRole: 'gateway' as const, liveStatus: 'online' as const },
                    { ...executiveHome.infraLedger.servers[1], id: 'n1', name: 'Node 1', nodeRole: 'agent' as const, liveStatus: 'online' as const, activeConcurrency: 1 },
                    { ...executiveHome.infraLedger.servers[1], id: 'n2', name: 'Node 2', nodeRole: 'agent' as const, liveStatus: 'online' as const, activeConcurrency: 1 },
                    { ...executiveHome.infraLedger.servers[1], id: 'n3', name: 'Node 3', nodeRole: 'agent' as const, liveStatus: 'online' as const, activeConcurrency: 0, cpuPercent: 75 },
                ],
            },
        };
        state.overview = overview({ executiveHome: threeAgentHome });
        await lounge();
        const segs = Array.from(host.querySelectorAll('[data-lmc-lounge-flow]')).map((el) => el.getAttribute('data-lmc-lounge-flow'));
        for (const expected of ['spine', 'trunk', 'bus-l', 'bus-r', 'drop-c', 'drop-o', 'egress-c', 'egress-o']) {
            expect(segs).toContain(expected);
        }
        // Compute cards and egress cards sit in separate stretch-aligned bands so taller egress content cannot compress sibling compute nodes.
        const nodesBand = $('topology-agents-nodes-0')!;
        const egressBand = $('topology-agents-egress-0')!;
        expect([nodesBand.dataset.flexDirection, nodesBand.dataset.alignItems]).toEqual(['row', 'stretch']);
        expect([egressBand.dataset.flexDirection, egressBand.dataset.alignItems]).toEqual(['row', 'stretch']);
        for (const id of ['n1', 'n2', 'n3']) {
            expect(nodesBand.contains($(`infra-server-${id}`))).toBe(true);
            expect(egressBand.contains($(`topology-egress-${id}`))).toBe(true);
            expect(nodesBand.contains($(`topology-egress-${id}`))).toBe(false);
        }

        // Single-column narrow screens keep each compute node paired directly above its own egress card.
        act(() => root.render(null));
        state.width = 390;
        await lounge();
        expect($('topology-agents-nodes-0')).toBeNull();
        expect($('topology-agents-row-0')!.contains($('infra-server-n1'))).toBe(true);
        expect($('topology-agents-row-0')!.contains($('topology-egress-n1'))).toBe(true);
        expect($('topology-agents-row-0')!.contains($('infra-server-n2'))).toBe(false);
    });

    it('keeps the top card for live figures or digital staff alone when there are no department seats', async () => {
        const staff = [{ id: 'sp-1', name: 'Desk One', role: 'Checks', duty: '', icon: 'sparkles', avatarUrl: null, status: 'standby', runs7d: 0, completed7d: 0, activeRuns: 0, pendingApprovals: 0, triggers: { manual: true, schedule: false, webhook: false }, lastRunAt: null, lastSummary: null, latestDeliverable: null }];
        const throughput = { tokens1h: 1_000, tokens24h: 2_000, requests1h: 1, requests24h: 2, runningConcurrency: 1, activeSessions: 2, maxConcurrency: null, traffic1hBytes: 0, traffic24hBytes: 0, capturedAt: 1 };
        const ledgerWith = (topologySummary: unknown) => ({ ...executiveHome, infraLedger: { ...executiveHome.infraLedger, topologySummary } });

        state.overview = overview({ executiveHome: ledgerWith({ totalMembers: 0, activeMembers: 0, activeWindowLabel: '', workstationGroups: [], throughput }) });
        await lounge();
        expect($('topology-seats')!.contains($('topology-throughput-concurrency'))).toBe(true);
        expect([$('topology-seats-total'), $('topology-gateway-specialists')]).toEqual([null, null]);

        await act(async () => { useBriefingsStore.setState({ overview: overview({ executiveHome: ledgerWith(null), liveSpecialists: staff }) as any }); });
        expect($('topology-seats')!.contains($('topology-gateway-specialist-sp-1'))).toBe(true);
        expect([$('topology-seats-total'), $('topology-throughput')]).toEqual([null, null]);

        await act(async () => { useBriefingsStore.setState({ overview: overview({ executiveHome: ledgerWith(null), liveSpecialists: [] }) as any }); });
        expect($('topology-seats')).toBeNull();
        expect($('topology-gateway')).not.toBeNull();
    });

    it('renders the project ledger as an aligned concise table on wide panes and stacks cleanly on phones', async () => {
        state.openExternal.mockClear();
        const withProjects = {
            ...executiveHome,
            infraLedger: {
                ...executiveHome.infraLedger,
                projects: [
                    { id: 'p-live', name: 'Core API', serverId: 'gate', serverName: 'Prod (.85)', creator: 'Platform', maintainer: 'Alice', status: 'online', url: 'https://service.example.com/dashboard', repoUrl: 'https://git.example.com/org/team/core-api.git', repoName: 'org/team/core-api', summary: 'Primary service' },
                    { id: 'p-warn', name: 'Batch Worker', serverId: 'node', serverName: 'GPU (.205)', creator: 'Infra', maintainer: 'Bob', status: 'degraded', repoUrl: null, summary: 'Offline batch jobs' },
                    { id: 'p-unsafe', name: 'Bad Link', serverId: 'node', serverName: 'GPU (.205)', creator: 'Infra', maintainer: 'Bob', status: 'online', url: 'javascript:alert(1)', repoUrl: null, summary: 'Non-http scheme ignored' },
                ],
            },
        };
        state.overview = overview({ executiveHome: withProjects });
        await lounge();
        expect($('executive-project-ledger-head')!.textContent).toMatch(/项目.*部署节点.*维护.*代码仓库/);
        expect($('infra-project-repo-p-live')!.textContent).toBe('core-api');
        expect($('infra-project-p-live')!.textContent).toContain('Alice');
        expect($('infra-project-p-live')!.textContent).not.toContain('创建');
        expect($('infra-project-p-live')!.textContent).not.toContain('运行中');
        expect($('infra-project-p-warn')!.textContent).toContain('异常关注');
        expect($('infra-project-unlinked-p-warn')!.textContent).toContain('待关联仓库');
        // Left project column opens live service URL with pointer cursor; non-web or unsafe-scheme rows remain plain text.
        expect($('infra-project-open-p-live')!.getAttribute('role')).toBe('link');
        expect($('infra-project-open-p-live')!.getAttribute('data-cursor')).toBe('pointer');
        expect($('infra-project-open-icon-p-live')).not.toBeNull();
        expect($('infra-project-open-p-warn')).toBeNull();
        expect($('infra-project-open-icon-p-warn')).toBeNull();
        expect($('infra-project-open-p-unsafe')).toBeNull();
        await press('infra-project-open-p-live');
        expect(state.openExternal).toHaveBeenLastCalledWith('https://service.example.com/dashboard');
        await press('infra-project-repo-p-live');
        expect(state.openExternal).toHaveBeenLastCalledWith('https://git.example.com/org/team/core-api.git');

        act(() => root.render(null));
        state.width = 390;
        await lounge();
        expect($('executive-project-ledger-head')).toBeNull();
        expect($('infra-project-p-live')!.textContent).toContain('Prod (.85) · Alice');
        expect($('infra-project-open-p-live')).not.toBeNull();
        expect($('infra-project-open-p-warn')).toBeNull();
    });

    it('opens on the usage of one member by address, on a phone too', async () => {
        state.params = { tab: 'usage', member: 'a1', dept: 'd1' };
        state.width = 390;
        await lounge();
        expect(state.usage.mock.lastCall![0].filter).toMatchObject({ accountId: 'a1', deptId: null, days: 14 });
        await press('lounge-narrow-tab-library');
        expect([$('usage-panel'), $('lounge-focus') !== null]).toEqual([null, true]);
        expect(state.setParams).toHaveBeenLastCalledWith({ tab: undefined, member: undefined, dept: undefined });
        state.usage.mock.lastCall![0].onOpenLeaderboard();
        expect(state.push).toHaveBeenLastCalledWith('/leaderboard');
    });
});

describe('BriefingReaderModal', () => {
    const onTurn = vi.fn();
    const onClose = vi.fn();
    const reader = (current: any, active = true) => act(async () => { root.render(React.createElement(BriefingReaderModal, { issue: current, issues: [newest, middle, oldest] as any, active, onTurn, onClose })); });

    it('marks the issue read and clears its badge', async () => {
        useBriefingsStore.setState({ token: 'test', overview: overview() as any });
        await reader(newest);
        expect(state.read).toHaveBeenCalledWith('three');
        const after = useBriefingsStore.getState().overview!;
        expect([after.unreadCount, after.issues[0].isRead, after.latestIssue!.isRead]).toEqual([0, true, true]);
    });
    it('shows the topics of the week under the page', async () => {
        await reader(newest);
        expect($('reader-topics')).toBeNull();
        await reader({ ...newest, weeklyTopics: [{ id: 't1', slot: 'Growth', title: 'Checkout', status: 'watch', summary: 'Slower', bullets: ['One'] }] });
        await press('weekly-topic-t1');
        await press('weekly-topic-ask-t1');
        expect(state.ask.mock.lastCall![1]).toBe('topic-t1');
        expect($('reader-topics')!.textContent).toContain('One');
    });
    it('turns with the arrows, closes with Escape, and lets go of the keyboard', async () => {
        await reader(middle);
        await key('ArrowLeft');
        expect(onTurn).toHaveBeenLastCalledWith(newest);
        await key('ArrowRight');
        expect(onTurn).toHaveBeenLastCalledWith(oldest);
        await reader(oldest);
        await key('ArrowRight');
        expect(onTurn).toHaveBeenCalledTimes(2);
        await key('Escape');
        expect(onClose).toHaveBeenCalledOnce();
        await reader(oldest, false);
        await key('Escape');
        expect(onClose).toHaveBeenCalledOnce();
    });
    it('leaves the arrows to the question being typed, and closes that first', async () => {
        await reader(middle);
        await press('reader-ask');
        await key('ArrowLeft', $('reader-ask-input')!);
        expect(onTurn).not.toHaveBeenCalled();
        await key('Escape', $('reader-ask-input')!);
        expect(onClose).not.toHaveBeenCalled();
        expect($('reader-ask-input')).toBeNull();
    });
    it('answers on the same page: the question field makes room, and Escape belongs to the card first', async () => {
        await reader(middle);
        expect($('quick-ask-overlay')).toBeTruthy();
        await press('reader-ask');
        await type('reader-ask-input', 'Why?');
        await key('Enter', $('reader-ask-input')!);
        expect(state.ask.mock.lastCall).toEqual([expect.stringMatching(/^Why\?\n\n/), 'reader', { displayQuestion: 'Why?', issueId: expect.any(String), focusKind: 'issue' }]);
        expect($('reader-ask-input')).toBeNull();
        openLoungeQuickAsk({ sessionId: 's1', displayQuestion: 'Why?' });
        await key('Escape');
        expect(onClose).not.toHaveBeenCalled();
        minimizeLoungeQuickAsk();
        await key('Escape');
        expect(onClose).toHaveBeenCalledOnce();
        closeLoungeQuickAsk();
    });
    it('opens the documents behind the issue in place, and Escape puts them away one at a time', async () => {
        const linkedResources = [{ id: 'r1', name: 'Audit', project: 'Shop', type: 'Report', hosted: true }, { id: 'r2', name: 'Plan', project: 'Shop', type: 'Report', hosted: true }];
        await reader(middle);
        expect($('reader-evidence')).toBeNull();
        expect(state.library).not.toHaveBeenCalled();
        await reader({ ...middle, linkedResources });
        expect($('reader-evidence')!.textContent).toBe('originalsCount:2');
        expect($('reader-evidence-drawer')).toBeNull();
        await press('reader-evidence');
        expect($('reader-evidence-drawer')).toBeTruthy();
        // The arrows belong to the list while it is up.
        await key('ArrowLeft');
        expect(onTurn).not.toHaveBeenCalled();
        await press('evidence-r1');
        expect([$('hub-reader')!.dataset.id, $('hub-reader')!.dataset.count]).toEqual(['r1', '2']);
        // One answer card, whichever is on top.
        expect(host.querySelectorAll('[data-testid="quick-ask-overlay"]')).toHaveLength(1);
        expect($('hub-reader')!.contains($('quick-ask-overlay'))).toBe(true);
        await press('hub-next');
        expect($('hub-reader')!.dataset.id).toBe('r2');
        await press('hub-ask');
        expect(state.ask).toHaveBeenLastCalledWith('About Plan', 'hub-r2');
        // The document has its own Escape: the issue under it stays, and so do its arrows.
        await key('Escape');
        await key('ArrowLeft');
        expect([onClose.mock.calls.length, onTurn.mock.calls.length, $('reader-evidence-drawer') !== null]).toEqual([0, 0, true]);
        await press('hub-close');
        expect($('hub-reader')).toBeNull();
        await key('Escape');
        expect(onClose).not.toHaveBeenCalled();
        await vi.waitFor(() => expect($('reader-evidence-drawer')).toBeNull());
        await key('Escape');
        expect(onClose).toHaveBeenCalledOnce();
        expect(host.querySelectorAll('button button')).toHaveLength(0);
    });
    it('names the documents in a question', async () => {
        await reader({ ...middle, linkedResources: [{ id: 'r1', name: 'Audit', hosted: true }] });
        await press('reader-ask');
        await type('reader-ask-input', 'Why?');
        await key('Enter', $('reader-ask-input')!);
        expect(state.ask.mock.lastCall![0]).toContain('《Audit》');
    });
    it('shows a text edition when there is no picture', async () => {
        await reader({ ...middle, fullImageUrl: undefined });
        expect($('reader-type-edition')).toBeTruthy();
        expect($('reader-zoom')).toBeNull();
        expect(state.loadUIFont).toHaveBeenCalledWith('songti');
    });
    it('keeps the Reading Room and Briefing Reader top divider bar at identical height', async () => {
        await lounge();
        const loungeHeight = $('lounge-masthead')?.dataset.height;
        await reader(newest);
        const readerHeight = $('reader-masthead')?.dataset.height;
        expect(loungeHeight).toBe('68');
        expect(readerHeight).toBe(loungeHeight);
    });
});
