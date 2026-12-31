// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Host elements with real refs, attributes and transforms, so motion can be read from the DOM. */
function host(tag: string) {
    return ({ children, testID, onPress, accessibilityLabel, disabled, dataSet, style, ref, value, onChangeText }: any) => {
        const flat = (item: any): any => { const got = typeof item === 'function' ? item({ pressed: false }) : item; return Array.isArray(got) ? Object.assign({}, ...got.map(flat)) : got ?? {}; };
        const { transform, opacity, width } = flat(style);
        const data = Object.fromEntries(Object.entries(dataSet ?? {}).map(([key, entry]) => [`data-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`, entry]));
        return React.createElement(tag, {
            ref, 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, disabled: tag === 'button' ? disabled : undefined, ...data,
            'data-transform': transform ? JSON.stringify(transform) : undefined, 'data-opacity': opacity, 'data-width': width,
            ...(tag === 'input' ? { value, onChange: (event: any) => onChangeText(event.target.value) } : {}),
        }, tag === 'input' ? undefined : children);
    };
}
vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (options: any) => options.web ?? options.default },
    View: host('div'), ScrollView: host('div'), ActivityIndicator: host('i'), TextInput: host('input'),
    Image: Object.assign(host('span'), { getSize: (_src: string, done: (width: number, height: number) => void) => done(1000, 2000) }),
    useWindowDimensions: () => ({ width: 1440, height: 900 }),
}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: {} } }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
vi.mock('react-native-svg', () => ({ default: host('i'), Circle: host('i'), Defs: host('i'), LinearGradient: host('i'), Path: host('i'), Rect: host('i'), Stop: host('i') }));
vi.mock('../missionUi', () => ({ MissionButton: host('button') }));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: host('div') }));
vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({}), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('./ExecutiveLoungeExit', () => ({ useLoungeExit: () => vi.fn() }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: host('i') }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: host('button') }));
vi.mock('@/components/StyledText', () => ({ Text: host('span') }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({ brandInk: 'blue', brand: 'blue', onBrand: 'white' }) }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '2m' }));
vi.mock('@/text', () => ({ t: (key: string, args?: Record<string, unknown>) => key.split('.').pop() + (args ? `:${Object.values(args).join()}` : ''), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/sync/apiSpecialists', () => ({ useSpecialistsStore: () => ({ specialists: [] }) }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ loaded: true, canViewBriefings: true, displayName: 'Sam' }) }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 'test' }) } }));
vi.mock('@/sync/storage', () => ({ useSharedCluster: () => ({ enabled: true, onlineNodeCount: 1 }) }));
vi.mock('@/sync/apiBriefings', () => ({
    fetchBriefingsOverview: () => Promise.resolve(overview), markBriefingIssueRead: async () => ({ ok: true, readAt: 5, openCount: 1, unreadCount: 0 }),
    useBriefingAssetUrl: (url: string | null) => url ?? null, isBriefingAssetUrl: () => false, resolveBriefingAssetBlobUrl: async (url: string) => url,
}));
vi.mock('../sessionDrawerStore', () => ({ openSessionDrawer: vi.fn() }));
vi.mock('../desktopShell', () => ({ useDesktopPane: () => ({ width: 1440, desktop: true, leftInset: 56 }) }));
vi.mock('../YulorLogo', () => ({ YulorLogo: host('i') }));
vi.mock('../Toast', () => ({ showToast: vi.fn() }));
vi.mock('../useVoiceDictation', () => ({ useVoiceDictation: () => ({ available: false, engine: null, phase: 'idle', startedAt: null, errorKey: null, toggle: vi.fn(), cancel: vi.fn(), clearError: vi.fn() }) }));
vi.mock('./BriefingPublisherDialog', () => ({ BriefingPublisherDialog: host('div') }));
vi.mock('../resourceHub/native/ExecutiveDeck', () => ({
    deckHasReports: (deck: any) => deck.pendingReview.length > 0,
    ExecutiveDeck: ({ deck, width }: any) => React.createElement('section', { 'data-testid': 'executive-deck', 'data-total': deck.totalVisibleCount, 'data-width': width }),
    ExecutiveSpotlight: ({ deck, width }: any) => React.createElement('section', { 'data-testid': 'executive-spotlight', 'data-total': deck.totalVisibleCount, 'data-width': width }),
}));
vi.mock('@/sync/apiNativeHub', async () => {
    const { create } = await import('zustand');
    return { useNativeHubStore: create(() => ({ library: null, deck: null })) };
});
vi.mock('./BriefingEvidence', () => ({ useEvidence: (linked: any) => linked ?? [], EvidenceDrawer: () => null, EvidenceReader: () => null }));
vi.mock('./ExecutiveIntelPanel', () => ({ ExecutiveIntelPanel: host('section') }));
vi.mock('./LoungeQuickAskOverlay', () => ({ LoungeQuickAskOverlay: () => React.createElement('div', { 'data-testid': 'quick-ask-overlay' }) }));
vi.mock('./useExecutiveAsk', () => ({
    useBriefingQuickAskWarm: () => {},
    useExecutiveAsk: () => ({ ask: vi.fn(async () => true), pending: null }),
    resolveConfidentialClusterCandidate: () => ({ engine: 'agy', modelMode: 'gemini-4-hydrogen', effortLevel: 'low' }),
}));

import { BriefingReaderModal } from './BriefingReaderModal';
import { ExecutiveLounge } from './ExecutiveLounge';
import { useBriefingsStore } from './briefingsStore';
import { LOUNGE_CSS, Reveal, motionAllowed, play, revealOnScroll, trackScroll } from './loungeMotion';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const PLAY = 'data-lmc-lounge-play';
const WAIT = 'data-lmc-lounge-wait';
const issue = (id: string, publishedAt: number) => ({
    id, issueNumber: id, periodLabel: `Week ${id}`, title: `Issue ${id}`, status: 'published', kpis: [{ label: 'Runs', value: '12' }], digitalStaff: [], highlights: [], askPrompts: ['What changed?'],
    adoption: { totalUsers: 40, activeUsers: 30, departments: [{ name: 'Design', sharePercent: 50 }] }, productionLine: null,
    fullImageUrl: `data:image/png;base64,${id}`, publishedAt, createdAt: publishedAt, updatedAt: publishedAt, isRead: true, readAt: 1,
});
const [three, two, one] = [issue('3', 300), issue('2', 200), issue('1', 100)];
const overview = { canView: true, canManage: false, isExecutiveDefault: true, unreadCount: 0, latestIssue: three, issues: [three, two, one] };

class Observer {
    static all: Observer[] = [];
    targets = new Set<Element>();
    constructor(public notify: (entries: any[]) => void) { Observer.all.push(this); }
    observe(node: Element) { this.targets.add(node); }
    unobserve(node: Element) { this.targets.delete(node); }
    disconnect() { this.targets.clear(); }
    show(node: Element) { this.notify([{ target: node, isIntersecting: true }]); }
}
let container: HTMLElement;
let root: Root;
let reduced = false;
const $ = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const render = (node: React.ReactElement) => act(async () => { root.render(node); });

beforeEach(() => {
    reduced = false;
    vi.stubGlobal('IntersectionObserver', Observer);
    // jsdom lays nothing out and has no scrolling of its own.
    HTMLElement.prototype.scrollTo = vi.fn() as any;
    window.matchMedia = ((query: string) => ({ matches: query.includes('reduce') && reduced })) as any;
    document.documentElement.removeAttribute('data-lmc-motion');
    useBriefingsStore.setState({ token: null, overview: null, error: null } as any);
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
});
afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('lounge stylesheet', () => {
    const rest = LOUNGE_CSS.slice(0, LOUNGE_CSS.indexOf('html[data-lmc-motion="off"]'));
    const reducedCss = LOUNGE_CSS.slice(LOUNGE_CSS.indexOf('@media(prefers-reduced-motion:reduce)'));
    const offCss = LOUNGE_CSS.slice(LOUNGE_CSS.indexOf('html[data-lmc-motion="off"]'), LOUNGE_CSS.indexOf('@media(prefers-reduced-motion:reduce)'));

    it('moves nothing but transform and opacity', () => {
        const frames = [...LOUNGE_CSS.matchAll(/@keyframes [\w-]+\{((?:[^{}]*\{[^}]*\})+)\}/g)].map((match) => match[1]);
        expect(frames.length).toBeGreaterThan(9);
        const animated = frames.flatMap((body) => [...body.matchAll(/(?:\{|;)([\w-]+):/g)].map((match) => match[1]));
        expect([...new Set(animated)].sort()).toEqual(['opacity', 'transform']);
        const transitions = [...LOUNGE_CSS.matchAll(/transition:([^;}]+)/g)].flatMap((match) => match[1].replace(/\([^)]*\)/g, '').split(',').map((part) => part.trim().split(' ')[0]));
        expect([...new Set(transitions)].sort()).toEqual(['none!important', 'none', 'opacity', 'transform'].sort());
        expect(LOUNGE_CSS).not.toMatch(/backdrop-filter|box-shadow|transition:all/);
        const sources = readdirSync(__dirname).filter((file) => /\.tsx?$/.test(file) && !file.includes('.test.')).map((file) => readFileSync(join(__dirname, file), 'utf8')).join('\n');
        expect(sources).not.toMatch(/reanimated|backdropFilter|transition: '|useAnimatedStyle/);
    });
    it('stands still for everyone who asked for that', () => {
        const names = [...new Set([...rest.matchAll(/\[data-lmc-lounge-([a-z]+)/g)].map((match) => match[1]))]
            .filter((name) => !['stand', 'capsule', 'scrolled', 'progress'].includes(name));
        expect(names).toEqual(expect.arrayContaining(['enter', 'wait', 'play', 'lift', 'card', 'grow', 'slide', 'halo']));
        for (const name of names) {
            expect(offCss, name).toContain(`html[data-lmc-motion="off"] [data-lmc-lounge-${name}]`);
            expect(reducedCss, name).toContain(`[data-lmc-lounge-${name}]`);
        }
        for (const css of [offCss, reducedCss]) {
            expect(css).toMatch(/\{animation:none!important;transition:none!important;transform:none!important\}/);
            expect(css).toMatch(/\[data-lmc-lounge-wait\],[^{]*\[data-lmc-lounge-play\]\{opacity:1!important\}/);
        }
    });
});

describe('playing a motion', () => {
    it('leaves no trace once it has played, and starts again when asked twice', () => {
        vi.useFakeTimers();
        const node = container.appendChild(document.createElement('div'));
        play(node, 'next', { order: 2 });
        expect([node.getAttribute(PLAY), node.style.getPropertyValue('--lounge-delay')]).toEqual(['next', '120ms']);
        vi.advanceTimersByTime(300);
        play(node, 'zoom', { from: 0.94 });
        expect([node.getAttribute(PLAY), node.style.getPropertyValue('--lounge-delay'), node.style.getPropertyValue('--lounge-from')]).toEqual(['zoom', '', '0.94']);
        // The first motion's timer must not cut the second short.
        vi.advanceTimersByTime(300);
        expect(node.getAttribute(PLAY)).toBe('zoom');
        vi.advanceTimersByTime(300);
        expect([node.hasAttribute(PLAY), node.style.length]).toEqual([false, 0]);
    });
    it('plays nothing and hides nothing with motion off or reduced', () => {
        const node = container.appendChild(document.createElement('div'));
        const quiet = () => { play(node, 'open'); revealOnScroll(node); return node.attributes.length; };
        document.documentElement.setAttribute('data-lmc-motion', 'off');
        expect([motionAllowed(), quiet()]).toEqual([false, 0]);
        document.documentElement.removeAttribute('data-lmc-motion');
        reduced = true;
        expect([motionAllowed(), quiet()]).toEqual([false, 0]);
    });
});

describe('revealing on scroll', () => {
    const block = (label: string) => React.createElement(Reveal, { testID: 'block', children: label });

    it('waits for the scroll, rises once, and stays through later renders', async () => {
        await render(block('a'));
        const node = $('block')!;
        expect(node.hasAttribute(WAIT)).toBe(true);
        const observer = Observer.all.find((item) => item.targets.has(node))!;
        observer.show(node);
        expect([node.hasAttribute(WAIT), node.getAttribute(PLAY), observer.targets.has(node)]).toEqual([false, 'rise', false]);
        await render(block('b'));
        expect(node.hasAttribute(WAIT)).toBe(false);
    });
    it('is simply there without an observer', async () => {
        vi.stubGlobal('IntersectionObserver', undefined);
        await render(block('a'));
        expect($('block')!.hasAttribute(WAIT)).toBe(false);
    });
    it('shares one observer and lets go of what leaves the page', async () => {
        await render(React.createElement(ExecutiveLounge));
        const held = [...container.querySelectorAll(`[${WAIT}]`)];
        expect(held.length).toBeGreaterThan(5);
        const watching = Observer.all.filter((item) => held.some((node) => item.targets.has(node)));
        expect(watching).toHaveLength(1);
        expect(held.every((node) => watching[0].targets.has(node))).toBe(true);
        await render(React.createElement('div'));
        expect(watching[0].targets.size).toBe(0);
    });
});

describe('scroll progress', () => {
    it('is written once a frame straight to the bar, and stops with the scroller', () => {
        const frames: Array<() => void> = [];
        vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
        vi.stubGlobal('cancelAnimationFrame', vi.fn());
        const scroller = container.appendChild(document.createElement('div'));
        Object.defineProperties(scroller, { scrollHeight: { value: 1800 }, clientHeight: { value: 900 } });
        const masthead = container.appendChild(document.createElement('div'));
        const bar = masthead.appendChild(document.createElement('div'));
        const tracker = trackScroll({ getScrollableNode: () => scroller }, () => bar);
        frames.splice(0).forEach((run) => run());
        expect([bar.style.transform, masthead.hasAttribute('data-lmc-lounge-scrolled')]).toEqual(['scaleX(0.0000)', false]);
        scroller.scrollTop = 450;
        for (let i = 0; i < 5; i += 1) scroller.dispatchEvent(new Event('scroll'));
        expect(frames).toHaveLength(1);
        frames.splice(0).forEach((run) => run());
        expect([bar.style.transform, masthead.hasAttribute('data-lmc-lounge-scrolled')]).toEqual(['scaleX(0.5000)', true]);
        tracker.stop();
        scroller.dispatchEvent(new Event('scroll'));
        expect(frames).toHaveLength(0);
        // A native scroller, or a bar that is gone.
        expect(() => { trackScroll({}, () => null).refresh(); trackScroll(null, () => null).stop(); }).not.toThrow();
    });
});

describe('indicators and turning', () => {
    const reader = (current: unknown) => render(React.createElement(BriefingReaderModal, { issue: current as any, issues: overview.issues as any, active: true, onTurn: vi.fn(), onClose: vi.fn() }));

    it('slides one underline to the chosen tab', async () => {
        const left = vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) { return ({ 'lounge-tab-library': 190 } as Record<string, number>)[this.dataset.testid ?? ''] ?? 0; });
        const wide = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(84);
        await render(React.createElement(ExecutiveLounge));
        const ink = $('lounge-tab-ink')!;
        expect(JSON.parse(ink.dataset.transform!)).toEqual([{ translateX: 14 }, { scaleX: 56 }]);
        await act(async () => { $('lounge-tab-library')!.click(); });
        expect($('lounge-tab-ink')).toBe(ink);
        expect(JSON.parse(ink.dataset.transform!)).toEqual([{ translateX: 204 }, { scaleX: 56 }]);
        expect(HTMLElement.prototype.scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ animated: true }));
        left.mockRestore();
        wide.mockRestore();
    });
    it('changes panes from the side they stand on, without a second entrance for what is in them', async () => {
        await render(React.createElement(ExecutiveLounge));
        const pane = () => container.querySelector<HTMLElement>('[data-testid^="lounge-pane-"]')!;
        expect([pane().dataset.testid, pane().dataset.yulorTabPanel, pane().querySelectorAll(`[${WAIT}]`).length > 0]).toEqual(['lounge-pane-shelf', undefined, true]);
        await act(async () => { $('lounge-library-team')!.click(); });
        expect([pane().dataset.testid, pane().dataset.dir, pane().querySelectorAll(`[${WAIT}]`)]).toMatchObject(['lounge-pane-team', 'right', { length: 0 }]);
        await act(async () => { $('lounge-library-shelf')!.click(); });
        expect([pane().dataset.testid, pane().dataset.dir]).toEqual(['lounge-pane-shelf', 'left']);
    });
    it('rises when it opens, then brings each issue in from its own side', async () => {
        await reader(two);
        const page = $('reader-page')!;
        expect(page.getAttribute(PLAY)).toBe('open');
        await reader(one);
        expect(page.getAttribute(PLAY)).toBe('next');
        await reader(three);
        expect(page.getAttribute(PLAY)).toBe('prev');
    });
    it('slides the zoom thumb by whole segments and settles the page', async () => {
        await reader(two);
        const thumb = $('reader-zoom-thumb')!;
        const x = () => JSON.parse(thumb.dataset.transform!)[0].translateX;
        expect(x()).toBe(0);
        await act(async () => { $('reader-zoom-130')!.click(); });
        expect(x()).toBe(172);
        expect($('reader-page')!.getAttribute(PLAY)).toBe('zoom');
        await act(async () => { $('reader-zoom-100')!.click(); });
        expect(x()).toBe(86);
    });
    it('turns and zooms at once with motion off', async () => {
        document.documentElement.setAttribute('data-lmc-motion', 'off');
        await reader(two);
        await reader(one);
        await act(async () => { $('reader-zoom-130')!.click(); });
        expect(container.querySelectorAll(`[${PLAY}],[${WAIT}]`)).toHaveLength(0);
    });
});
