// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubLibrary, HubResource, HubTopic } from '@/sync/apiNativeHub';

const mocks = vi.hoisted(() => ({
    reorderHubTopics: vi.fn(async (ids: string[]) => ids),
    loadHubLibrary: vi.fn(async () => {}),
    setHubTopicSubscription: vi.fn(async () => []),
    deleteHubTopic: vi.fn(async () => {}),
    removeHubTopicItem: vi.fn(async () => ({})),
    updateHubTopic: vi.fn(async () => ({})),
    useNativeHubStore: null as any,
    accountId: 'u1',
}));

function dom(tag: string) {
    return ({ children, testID, onPress, accessibilityLabel, disabled }: any) => React.createElement(
        tag,
        { 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, disabled },
        children,
    );
}

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (o: any) => o.web ?? o.default },
    View: dom('div'),
    ScrollView: dom('div'),
    ActivityIndicator: dom('i'),
    Image: dom('img'),
    TextInput: ({ testID, value, onChangeText }: any) => React.createElement('input', {
        'data-testid': testID,
        value,
        onChange: (e: any) => onChangeText(e.target.value),
    }),
}));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: dom('i') }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/hooks/usePaneMotion', () => ({ usePaneMotion: () => ({}) }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ accountId: mocks.accountId, role: 'member' }) }));
vi.mock('@/modal', () => ({ Modal: { confirm: vi.fn(async () => false) } }));
vi.mock('@/text', () => ({ t: (k: string) => k, getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('../../Toast', () => ({ showToast: vi.fn() }));
vi.mock('../../briefings/loungeTheme', () => ({ isWeb: true, webData: () => ({}), webStyle: () => ({}) }));
vi.mock('../../briefings/loungeMotion', () => ({ installLoungeStyle: vi.fn() }));
vi.mock('../../briefings/LoungeQuickAskOverlay', () => ({ LoungeQuickAskOverlay: () => null }));
vi.mock('../../briefings/loungeQuickAskStore', () => ({ quickAskExpanded: () => false }));
vi.mock('../../briefings/useExecutiveAsk', () => ({ useExecutiveAsk: () => ({ ask: vi.fn(async () => true) }) }));
vi.mock('../../desktopShell', () => ({ useDesktopPane: () => ({ width: 1280, desktop: true }) }));
vi.mock('../../sessionDrawerStore', () => ({ openSessionDrawer: vi.fn() }));
vi.mock('./hubMotion', () => ({ installHubStyle: vi.fn(), rectOf: () => null }));
vi.mock('./hubTheme', () => ({
    digits: {},
    medium: {},
    plain: {},
    useHubPalette: () => ({
        canvas: '#fff',
        paper: '#fff',
        fill: '#eee',
        fill2: '#ddd',
        line: '#ccc',
        ink: '#111',
        onInk: '#fff',
        sub: '#555',
        mute: '#888',
        modelImageStyle: {},
    }),
}));
vi.mock('./hubWhiteModels', () => ({ HUB_PLINTH: { shelf: 1 }, modelArt: () => ({ thumb: 1, tile: 1 }) }));
vi.mock('./hubDialogs', () => ({ openHubEditor: vi.fn(), openHubSettings: vi.fn(), openHubTopicDialog: vi.fn(), openHubTopicItemDialog: vi.fn() }));
vi.mock('./hubActions', () => ({ hubActionFailure: (e: any) => String(e), openHubLink: vi.fn(), openHubEntryInNewTab: vi.fn(() => true), openHubPathInNewTab: vi.fn(() => true), hubEntryUrl: (id: string) => `/resources/${id}`, toggleFavorite: vi.fn(), useHubAsk: () => ({ busy: null, askAbout: vi.fn(async () => false) }) }));
vi.mock('./HubBriefings', () => ({ HubBriefings: () => null }));
vi.mock('./HubBatchBar', () => ({ HubBatchBar: () => null, HubUndoBanner: () => null }));
vi.mock('./HubInspector', () => ({ HubDetailsSheet: () => null, HubInspector: () => null }));
vi.mock('./HubMenu', () => ({ HubMenu: ({ testID }: any) => React.createElement('div', { 'data-testid': testID }) }));
vi.mock('./HubMiniature', () => ({ HubMiniature: () => null }));
vi.mock('./HubOverviewView', () => ({ HubOverviewView: () => React.createElement('div', { 'data-testid': 'hub-overview-mock' }) }));
vi.mock('./HubReader', () => ({ HubReader: () => null }));
vi.mock('./HubReview', () => ({ HubPendingStrip: () => null, HubReviewBar: () => null, useReviewCopy: () => ({ filter: () => '' }) }));
vi.mock('./HubTypeShelf', () => ({ HubTypeShelf: () => null }));
vi.mock('./HubWeeklyDigestModal', () => ({ HubWeeklyDigestModal: () => null }));
vi.mock('./HubWhen', () => ({ HubWhen: () => null }));
vi.mock('./HubOpening', () => ({
    HubButton: ({ testID, label, onPress }: any) => React.createElement('button', { 'data-testid': testID, onClick: onPress }, label),
    HubChip: ({ testID, label, onPress, on }: any) => React.createElement('button', { 'data-testid': testID, 'data-on': String(Boolean(on)), onClick: onPress }, label),
    HubOpening: () => null,
    HubTool: ({ testID, onPress }: any) => React.createElement('button', { 'data-testid': testID, onClick: onPress }),
    Marked: ({ text }: any) => React.createElement('span', null, text),
    Tick: () => null,
}));
vi.mock('./HubSegments', () => ({
    Segments: ({ name, value, options, onChange }: any) => React.createElement(
        'div',
        { 'data-testid': `hub-segments-${name}`, 'data-value': value },
        options.map(([key, label]: [string, string]) => React.createElement(
            'button',
            { key, 'data-testid': `hub-${name}-${key}`, 'aria-selected': String(key === value), onClick: () => onChange(key) },
            label,
        )),
    ),
}));
vi.mock('@/sync/apiNativeHub', async () => {
    const { create } = await import('zustand');
    const store = create(() => ({ library: null as HubLibrary | null, error: null as any }));
    mocks.useNativeHubStore = store;
    return {
        useNativeHubStore: store,
        useWatchHubLibrary: () => {},
        loadHubLibrary: mocks.loadHubLibrary,
        createHubTopic: vi.fn(async (input: any) => ({ id: 't_created', ...input, items: [], createdBy: 'u1', createdByName: 'U1', createdAt: 1, updatedAt: 1, canManage: true })),
        reorderHubTopics: mocks.reorderHubTopics,
        setHubTopicSubscription: mocks.setHubTopicSubscription,
        deleteHubTopic: mocks.deleteHubTopic,
        removeHubTopicItem: mocks.removeHubTopicItem,
        updateHubTopic: mocks.updateHubTopic,
    };
});

import { HubTopics, reorderTopicIds } from './HubTopics';
import { HubLibraryPage, resetHubLibraryViewMemoryForTests } from './HubLibraryPage';

function makeResource(id: string, over: Partial<HubResource> = {}): HubResource {
    return {
        id,
        kind: 'link',
        name: `Res ${id}`,
        project: 'General',
        type: 'Report',
        description: 'Desc',
        ownerName: 'Alice',
        audiences: [],
        url: `https://example.com/${id}`,
        hosted: false,
        source: 'native',
        createdBy: 'u1',
        createdByName: 'Alice',
        createdAt: 1000,
        updatedAt: 2000,
        editRevision: 'rev-1',
        archived: false,
        submittedToExecutive: false,
        pinnedGlobally: false,
        restricted: false,
        canDownload: true,
        canEdit: true,
        canDelete: true,
        canExecutiveControl: false,
        favorite: false,
        executivePinned: false,
        likedByMe: false,
        likeCount: 0,
        readByMe: true,
        lastReadAt: 1000,
        viewCount: 1,
        topicIds: [],
        ...over,
    };
}

function makeTopic(id: string, name: string, resourceIds: string[], subscribed = false): HubTopic {
    return {
        id,
        name,
        note: '',
        items: resourceIds.map((resourceId) => ({ resourceId, day: '2026-12-28', addedBy: 'u1', addedAt: 1000, canRemove: true })),
        createdBy: 'u1',
        createdByName: 'Alice',
        createdAt: 1000,
        updatedAt: 2000,
        canManage: true,
        subscribed,
    };
}

function makeLibrary(resources: HubResource[], topics: HubTopic[] = []): HubLibrary {
    return {
        canManage: false,
        isExecutive: false,
        projects: ['General'],
        types: ['Report'],
        resources,
        topics,
        favorites: resources.filter((r) => r.favorite).map((r) => r.id),
        executivePins: [],
        accessGroups: [],
        members: [],
    };
}

let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    mocks.accountId = 'u1';
    resetHubLibraryViewMemoryForTests();
    mocks.useNativeHubStore.setState({ library: null, error: null });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('HubTopics toolbar pills & drag-and-drop reorder', () => {
    it('reorders topic ids cleanly', () => {
        expect(reorderTopicIds(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
        expect(reorderTopicIds(['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a']);
        expect(reorderTopicIds(['a', 'b'], 'x', 'a')).toEqual(['a', 'b']);
    });

    it('renders all topic pills with resource counts, filters on click, and persists drag-and-drop order', async () => {
        const resources = [makeResource('r1'), makeResource('r2'), makeResource('r3')];
        const topics = [
            makeTopic('t1', 'Growth', ['r1', 'r2']),
            makeTopic('t2', 'Platform', ['r3'], true),
        ];

        await act(async () => {
            root.render(React.createElement(HubTopics, {
                topics,
                resources,
                roomy: true,
                asking: null,
                onAsk: vi.fn(),
                onOpen: vi.fn(),
                onShow: vi.fn(),
            }));
        });

        expect($('hub-topic-pill-t1')?.textContent).toContain('Growth');
        expect($('hub-topic-pill-t1')?.textContent).toContain('2');
        expect($('hub-topic-pill-t2')?.textContent).toContain('Platform');
        expect($('hub-topic-pill-t2')?.textContent).toContain('1');

        // Clicking topic pill focuses only that topic; clicking All restores both
        await act(async () => { $('hub-topic-pill-t2')!.click(); });
        expect($('hub-topic-t1')).toBeNull();
        expect($('hub-topic-t2')).not.toBeNull();
        await act(async () => { $('hub-topics-filter-all')!.click(); });
        expect($('hub-topic-t1')).not.toBeNull();
        expect($('hub-topic-t2')).not.toBeNull();

        // Drag t2 onto t1 -> calls reorderHubTopics(['t2', 't1'])
        const dragT2 = $('hub-topic-drag-t2')!;
        const dragT1 = $('hub-topic-drag-t1')!;
        const dataTransfer = {
            data: {} as Record<string, string>,
            effectAllowed: 'move',
            dropEffect: 'move',
            setData(k: string, v: string) { this.data[k] = v; },
            getData(k: string) { return this.data[k] ?? ''; },
        };
        await act(async () => {
            dragT2.dispatchEvent(Object.assign(new Event('dragstart', { bubbles: true }), { dataTransfer }));
            dragT1.dispatchEvent(Object.assign(new Event('dragover', { bubbles: true, cancelable: true }), { dataTransfer }));
            dragT1.dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer }));
        });
        expect(mocks.reorderHubTopics).toHaveBeenCalledWith(['t2', 't1']);
    });
});

describe('HubLibraryPage conditional Favorites first & default tab', () => {
    it('places Favorites first and selects it by default when favorites >= 1, and falls back to Overview when cleared', async () => {
        const fav = makeResource('r-fav', { favorite: true });
        const normal = makeResource('r-norm', { favorite: false });
        mocks.useNativeHubStore.setState({ library: makeLibrary([fav, normal]), error: null });

        await act(async () => {
            root.render(React.createElement(HubLibraryPage));
        });

        const segs = $('hub-segments-view')!;
        expect(segs.getAttribute('data-value')).toBe('favorites');
        const buttons = [...segs.querySelectorAll('button')].map((b) => b.getAttribute('data-testid'));
        expect(buttons).toEqual(['hub-view-favorites', 'hub-view-overview', 'hub-view-list', 'hub-view-wall', 'hub-view-topics']);
        expect($('hub-row-r-fav')).not.toBeNull();
        expect($('hub-row-r-norm')).toBeNull();

        // Unfavorite the last item -> Favorites tab disappears and falls back cleanly to Overview
        await act(async () => {
            mocks.useNativeHubStore.setState({ library: makeLibrary([{ ...fav, favorite: false }, normal]), error: null });
        });

        expect($('hub-segments-view')!.getAttribute('data-value')).toBe('overview');
        expect($('hub-view-favorites')).toBeNull();
        expect($('hub-overview-mock')).not.toBeNull();
    });

    it('hides Favorites tab completely when the member has zero favorites', async () => {
        mocks.useNativeHubStore.setState({ library: makeLibrary([makeResource('r1', { favorite: false })]), error: null });
        await act(async () => {
            root.render(React.createElement(HubLibraryPage));
        });
        expect($('hub-view-favorites')).toBeNull();
        expect($('hub-segments-view')!.getAttribute('data-value')).toBe('list');
    });

    it('isolates remembered view state per account so switching accounts still defaults to Favorites (P2-3)', async () => {
        // Account u1 has NO favorites and picks 'topics'
        mocks.accountId = 'u1';
        mocks.useNativeHubStore.setState({ library: makeLibrary([makeResource('r1', { favorite: false })]), error: null });
        await act(async () => {
            root.render(React.createElement(HubLibraryPage));
        });
        await act(async () => { $('hub-view-topics')!.click(); });
        expect($('hub-segments-view')!.getAttribute('data-value')).toBe('topics');

        // Unmount & sign in as u2 who HAS favorites -> must default to 'favorites', NOT u1's 'topics'
        act(() => root.unmount());
        root = createRoot(host);
        mocks.accountId = 'u2';
        mocks.useNativeHubStore.setState({ library: makeLibrary([makeResource('r2', { favorite: true })]), error: null });
        await act(async () => {
            root.render(React.createElement(HubLibraryPage));
        });
        expect($('hub-segments-view')!.getAttribute('data-value')).toBe('favorites');
    });

    it('groups topics by project without equals-like drag icons and suggests same-project unassigned topic clusters', async () => {
        const { cleanHubLabel, suggestTopicClusters } = await import('./hubModel');
        expect(cleanHubLabel('team=growth')).toBe('team · growth');
        expect(cleanHubLabel('=SEO=')).toBe('SEO');

        const rA = makeResource('r_a', { name: 'Alpha v2 SEO Audit', project: 'Overseas', topicIds: [] });
        const rB = makeResource('r_b', { name: 'Alpha v2 Crawl Health', project: 'Overseas', topicIds: [] });
        const rC = makeResource('r_c', { name: 'Alpha v2 Domestic Report', project: 'Domestic', topicIds: [] });
        const clusters = suggestTopicClusters([rA, rB, rC], []);
        expect(clusters).toHaveLength(1);
        expect(clusters[0].project).toBe('Overseas');
        expect(clusters[0].resources.map((r) => r.id).sort()).toEqual(['r_a', 'r_b']);

        const tOverseas = makeTopic('t_ov', 'Overseas Growth', [rA.id]);
        tOverseas.project = 'Overseas';
        const tDomestic = makeTopic('t_dom', 'Domestic Search', [rC.id]);
        tDomestic.project = 'Domestic';

        mocks.useNativeHubStore.setState({
            library: makeLibrary([rA, rB, rC], [tOverseas, tDomestic]),
            error: null,
        });
        await act(async () => {
            root.render(React.createElement(HubLibraryPage));
        });
        await act(async () => { $('hub-view-topics')!.click(); });

        expect($('hub-topics-project-bar')).not.toBeNull();
        expect($('hub-topic-project-badge-t_ov')?.textContent).toBe('Overseas');
        // Filter strictly by Overseas -> Domestic topic is hidden
        await act(async () => { $('hub-topics-project-Overseas')!.click(); });
        expect($('hub-topic-t_ov')).not.toBeNull();
        expect($('hub-topic-t_dom')).toBeNull();
    });
});
