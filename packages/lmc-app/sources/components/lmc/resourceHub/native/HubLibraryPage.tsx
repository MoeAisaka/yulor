import * as React from 'react';
import { ActivityIndicator, Image, ScrollView, TextInput, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { usePaneMotion } from '@/hooks/usePaneMotion';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { loadHubLibrary, useNativeHubStore, useWatchHubLibrary, type HubResource, type HubTopic } from '@/sync/apiNativeHub';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { LoungeQuickAskOverlay } from '../../briefings/LoungeQuickAskOverlay';
import { quickAskExpanded } from '../../briefings/loungeQuickAskStore';
import { installLoungeStyle } from '../../briefings/loungeMotion';
import { isWeb, webData, webStyle } from '../../briefings/loungeTheme';
import { useExecutiveAsk } from '../../briefings/useExecutiveAsk';
import { useDesktopPane } from '../../desktopShell';
import { openSessionDrawer } from '../../sessionDrawerStore';
import { openHubEntryInNewTab, toggleFavorite, useHubAsk } from './hubActions';
import { HubBatchBar, HubUndoBanner } from './HubBatchBar';
import { openHubEditor, openHubSettings } from './hubDialogs';
import { HubDetailsSheet, HubInspector } from './HubInspector';
import { HubMenu } from './HubMenu';
import { HubMiniature } from './HubMiniature';
import { EVERYTHING, filterHubResources, hubDays, isHubApp, lineOf, searchWords, tick, typeShelf, type HubFilter, type HubScope } from './hubModel';
import { installHubStyle, rectOf, type HubRect } from './hubMotion';
import { HubButton, HubChip, HubOpening, HubTool, Marked, Tick } from './HubOpening';
import { HubOverviewView } from './HubOverviewView';
import { HubReader } from './HubReader';
import { HubPendingStrip, HubReviewBar, useReviewCopy } from './HubReview';
import { pendingHubCount } from './hubReviewModel';
import { Segments } from './HubSegments';
import { medium, plain, useHubPalette } from './hubTheme';
import { HubTopics } from './HubTopics';
import { HubTypeShelf } from './HubTypeShelf';
import { HubWeeklyDigestModal } from './HubWeeklyDigestModal';
import { HubWhen } from './HubWhen';
import { HUB_PLINTH, modelArt } from './hubWhiteModels';

type HubView = 'favorites' | 'overview' | 'list' | 'wall' | 'topics';
const VIEWS: readonly HubView[] = ['favorites', 'overview', 'list', 'wall', 'topics'];
/** Kept per account while the app is open, so coming back finds the page as it was left without bleeding across sign-ins. */
let lastViewState: { accountId: string | null; view: HubView } | null = null;
let lastStage = true;
const PAGE_WIDTH = 1440;
const STAGE_WIDTH = 416;
/** Entries drawn at first; the rest come with a press or with the arrows. */
const FIRST = 120;

const scopeLabel = (scope: HubScope): string => (scope === 'shared' ? (isChineseLanguage(getCurrentLanguage()) ? '协作共享' : 'Shared with some') : t(`lmc.hub.scope_${scope}`));

function readSavedView(accountId: string | null): HubView | null {
    return lastViewState && lastViewState.accountId === accountId ? lastViewState.view : null;
}

export function resetHubLibraryViewMemoryForTests(): void {
    lastViewState = null;
    lastStage = true;
}

export const HubLibraryPage = React.memo(function HubLibraryPage() {
    const c = useHubPalette();
    const insets = useSafeAreaInsets();
    const account = useCurrentLmcAccount();
    const focused = useIsFocused();
    const { width, desktop } = useDesktopPane();
    const { library, error } = useNativeHubStore();
    const initialHasFavorites = Boolean(library?.resources.some((item) => !item.archived && item.favorite));
    const [view, setViewNow] = React.useState<HubView>(() => readSavedView(account.accountId) ?? (initialHasFavorites ? 'favorites' : 'list'));
    const viewMotion = usePaneMotion(view, VIEWS);
    const [stageOpen, setStageNow] = React.useState(lastStage);
    const [wanted, setFilter] = React.useState<HubFilter>(EVERYTHING);
    const reviewCopy = useReviewCopy();
    const [chosen, setChosen] = React.useState<string | null>(null);
    const [sheet, setSheet] = React.useState<{ id: string; list: string[] } | null>(null);
    const [reading, setReading] = React.useState<{ id: string; from: HubRect | null; list: string[]; revision?: import('@/sync/apiNativeHub').HubResourceRevision | null } | null>(null);
    const [digestOpen, setDigestOpen] = React.useState(false);
    const [ticked, setTicked] = React.useState<ReadonlySet<string>>(() => new Set());
    const lastTick = React.useRef<string | null>(null);
    const [more, setMore] = React.useState(FIRST);
    const { ask } = useExecutiveAsk({ mode: 'floating' });
    const { busy: asking, askAbout } = useHubAsk(ask);
    const handledDeepLinkRef = React.useRef<string | null>(null);
    React.useLayoutEffect(() => { installLoungeStyle(); installHubStyle(); }, []);
    useWatchHubLibrary(focused);
    React.useEffect(() => {
        if (!focused) return;
        void loadHubLibrary(true);
    }, [focused]);
    // Honor /resources?review=pending&id=<resourceId> deep links from DingTalk cards & Message Box.
    React.useEffect(() => {
        if (!focused || !isWeb || typeof window === 'undefined' || !library) return;
        const search = window.location?.search ?? '';
        if (!search) return;
        const params = new URLSearchParams(search);
        const wantPending = params.get('review') === 'pending';
        const wantId = params.get('id')?.trim() || '';
        if (!wantPending && !wantId) return;
        const key = `${wantPending ? '1' : '0'}:${wantId}`;
        if (handledDeepLinkRef.current === key) return;
        const found = wantId ? library.resources.find((r) => r.id === wantId) : null;
        if (wantId && !found) return;
        handledDeepLinkRef.current = key;
        if (wantPending && pendingHubCount(library, account.accountId) > 0) {
            lastViewState = { accountId: account.accountId, view: 'list' };
            setViewNow('list');
            setFilter({ ...EVERYTHING, pending: true });
        }
        if (found) {
            lastViewState = { accountId: account.accountId, view: 'list' };
            setViewNow('list');
            setChosen(found.id);
            if (isWeb && desktop && width >= 1000) {
                lastStage = true;
                setStageNow(true);
            } else {
                setSheet({ id: found.id, list: [found.id] });
            }
        }
    }, [focused, library, desktop, width]);
    React.useEffect(() => {
        if (!focused || !isWeb || typeof document === 'undefined') return;
        const onVisibilityChange = () => {
            if (document.visibilityState === 'visible') void loadHubLibrary(true);
        };
        document.addEventListener('visibilitychange', onVisibilityChange);
        return () => document.removeEventListener('visibilitychange', onVisibilityChange);
    }, [focused]);
    React.useEffect(() => {
        if (error !== 'network') return;
        const timer = setInterval(() => void loadHubLibrary(true), 10_000);
        return () => clearInterval(timer);
    }, [error]);
    const setView = (next: HubView) => { lastViewState = { accountId: account.accountId, view: next }; setViewNow(next); };
    const setStage = (open: boolean) => { lastStage = open; setStageNow(open); };

    const resources = library?.resources ?? [];
    const favoriteCount = React.useMemo(
        () => resources.filter((item) => !item.archived && item.favorite).length,
        [resources],
    );
    const hasFavorites = favoriteCount > 0;
    const defaultAppliedAccountRef = React.useRef<string | null | undefined>(
        readSavedView(account.accountId) !== null ? account.accountId : undefined,
    );
    React.useEffect(() => {
        if (!library) return;
        const saved = readSavedView(account.accountId);
        if (saved !== null) {
            defaultAppliedAccountRef.current = account.accountId;
            return;
        }
        if (defaultAppliedAccountRef.current !== account.accountId && handledDeepLinkRef.current === null) {
            defaultAppliedAccountRef.current = account.accountId;
            setViewNow(hasFavorites ? 'favorites' : 'list');
        }
    }, [library, hasFavorites, account.accountId]);
    React.useEffect(() => {
        if (!library || view !== 'favorites' || hasFavorites) return;
        if (lastViewState && lastViewState.accountId === account.accountId && lastViewState.view === 'favorites') {
            lastViewState = { accountId: account.accountId, view: 'overview' };
        }
        setViewNow('overview');
    }, [library, view, hasFavorites, account.accountId]);

    const waiting = library ? pendingHubCount(library, account.accountId) : 0;
    // Once the last one is decided there is nothing left to narrow to, so the whole list is back.
    const filter = React.useMemo<HubFilter>(() => {
        const base = wanted.pending && waiting === 0 ? { ...wanted, pending: false } : wanted;
        if (view === 'favorites') {
            return { ...base, scope: 'favorites', pending: false, only: null };
        }
        return base;
    }, [wanted, waiting, view]);
    const query = React.useDeferredValue(filter.query);
    const words = React.useMemo(() => searchWords(query), [query]);
    // The shelf counts what the other filters leave, so choosing a type never empties the rest of it.
    const reach = React.useMemo(() => filterHubResources(resources, { ...filter, query, type: '' }, account.accountId), [resources, filter, query, account.accountId]);
    const shelf = React.useMemo(() => typeShelf(library?.types ?? [], reach), [library?.types, reach]);
    const ordered = React.useMemo(() => {
        const shown = filter.type ? reach.filter((item) => item.type === filter.type) : reach;
        // A list from the overview keeps its own order: most read first, for example.
        if (filter.only) { const place = new Map(filter.only.ids.map((id, index) => [id, index])); return [...shown].sort((a, b) => place.get(a.id)! - place.get(b.id)!); }
        return hubDays(shown).flatMap((day) => day.items);
    }, [reach, filter.type, filter.only]);
    const byId = (id: string | null | undefined) => (id ? resources.find((item) => item.id === id) ?? null : null);
    const all = (ids: readonly string[]) => ids.map(byId).filter((item): item is HubResource => item !== null);

    const browsing = view === 'favorites' || view === 'list' || view === 'wall';
    // The stage needs room beside a list that still reads well.
    const roomForStage = isWeb && desktop && width >= 1000;
    const stage = roomForStage && stageOpen && browsing ? ordered.find((item) => item.id === chosen) ?? ordered[0] ?? null : null;
    const roomy = width >= 700;
    const gutter = roomy ? 32 : 16;
    const page = Math.min(PAGE_WIDTH, width - gutter * 2);
    const column = page - (stage ? STAGE_WIDTH + 20 : 0);
    const reader = byId(reading?.id);
    const details = byId(sheet?.id);
    const picked = React.useMemo(() => resources.filter((item) => ticked.has(item.id)), [resources, ticked]);
    const limit = Math.max(more, ordered.findIndex((item) => item.id === chosen) + 1);
    const visible = ordered.slice(0, limit);

    const read = (item: HubResource, from: HubRect | null = null, list: readonly HubResource[] = ordered, revision: import('@/sync/apiNativeHub').HubResourceRevision | null = null) => {
        if (openHubEntryInNewTab(item, { revision: revision?.revision })) return;
        if (item.hosted) setReading({ id: item.id, from, list: list.map((entry) => entry.id), revision });
    };
    const show = (item: HubResource, list: readonly HubResource[] = ordered) => {
        if (roomForStage && browsing && stageOpen) {
            setChosen(item.id);
            return;
        }
        // On Web when no side Inspector stage is open (Overview, Topics, or stage hidden),
        // clicking a card opens the entry directly in a new browser tab instead of a narrow modal.
        if (openHubEntryInNewTab(item)) return;
        setSheet({ id: item.id, list: list.map((entry) => entry.id) });
    };
    const askFrom = (item: HubResource, revision?: string | null) => { void askAbout(item, revision).then((started) => { if (started) setSheet(null); }); };
    const edit = (item: HubResource) => (isWeb && item.canEdit ? () => openHubEditor(item) : null);
    const set = (patch: Partial<HubFilter>) => { setMore(FIRST); setFilter((known) => ({ ...known, ...patch })); };
    const narrowed = filter.query !== '' || filter.project !== '' || filter.type !== '' || (view !== 'favorites' && filter.scope !== 'all') || Boolean(filter.only) || Boolean(filter.pending);
    const togglePending = () => { const pending = !filter.pending; setMore(FIRST); setFilter(pending ? { ...EVERYTHING, pending } : { ...filter, pending }); if (view !== 'list' && view !== 'wall') setView('list'); };
    const clearTicks = React.useCallback(() => { setTicked(new Set()); lastTick.current = null; }, []);
    const toggle = (id: string, range: boolean) => { const from = lastTick.current; lastTick.current = id; setTicked((known) => tick(known, ordered.map((item) => item.id), id, from, range)); };
    const everyTicked = ordered.length > 0 && ordered.every((item) => ticked.has(item.id));
    const tickAll = () => setTicked(everyTicked ? new Set() : new Set([...ticked, ...ordered.map((item) => item.id)]));
    const turn = (next: HubResource) => {
        setChosen(next.id);
        if (isWeb) requestAnimationFrame(() => document.querySelector(`[data-lmc-hub-row="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' }));
    };
    const ticking = picked.length > 0;
    React.useEffect(() => {
        if (!isWeb || !ticking || !focused) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.isComposing || quickAskExpanded() || document.getElementById('root')?.hasAttribute('inert') || document.querySelector('[data-lmc-dialog],[aria-modal="true"],[data-lmc-hub-menu],[data-lmc-hub-editing]')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            clearTicks();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [ticking, focused, clearTicks]);
    const actions = { asking, onAsk: askFrom, onOpen: read, onShow: show, onTick: toggle };

    const title = (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {desktop ? null : <Pressable testID="hub-history" accessibilityRole="button" accessibilityLabel={t('lmc.hub.menu')} onPress={openSessionDrawer} style={{ width: 40, height: 40, marginLeft: -8, borderRadius: 20, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="menu-outline" size={22} color={c.ink} /></Pressable>}
            <Text accessibilityRole="header" numberOfLines={1} style={{ flexShrink: 1, fontSize: roomy ? 26 : 21, lineHeight: roomy ? 38 : 32, color: c.ink, ...medium }}>{t('lmc.hub.title')}</Text>
            <View style={{ flex: 1 }} />
            {library ? (
                <HubTool
                    testID="hub-weekly-digest"
                    icon="calendar-outline"
                    label={t('lmc.hub.digestButton')}
                    pressed={digestOpen}
                    onPress={() => setDigestOpen(true)}
                />
            ) : null}
            {library?.canManage && isWeb ? <HubTool testID="hub-settings" icon="settings-outline" label={t('lmc.hub.settings')} onPress={openHubSettings} /> : null}
            {roomForStage && browsing ? <HubTool testID="hub-stage-toggle" icon="albums-outline" label={stageOpen ? t('lmc.hub.hideDetails') : t('lmc.hub.showDetails')} pressed={stageOpen} onPress={() => setStage(!stageOpen)} /> : null}
            {isWeb && library ? <HubButton testID="hub-new" kind="ink" size={38} icon="add" label={roomy ? t('lmc.hub.publish') : t('lmc.hub.publishShort')} onPress={() => openHubEditor()} /> : null}
        </View>
    );

    if (!library) return (
        <View testID="hub-page" style={{ flex: 1, backgroundColor: c.canvas, paddingTop: insets.top + (roomy ? 26 : 12), paddingHorizontal: gutter }}>
            {title}
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
                {error ? (
                    <>
                        <Image source={HUB_PLINTH.shelf} resizeMode="contain" accessibilityIgnoresInvertColors style={{ width: 150, height: 120 }} />
                        <Text style={{ fontSize: 19, lineHeight: 29, color: c.ink, textAlign: 'center', ...medium }}>{error === 'off' ? t('lmc.hub.off') : t('lmc.hub.unreachable')}</Text>
                        <Text style={{ fontSize: 14, lineHeight: 23, color: c.sub, textAlign: 'center', ...plain }}>{error === 'off' ? t('lmc.hub.offBody') : t('lmc.hub.unreachableBody')}</Text>
                        <HubButton onCanvas testID="hub-retry" label={t('common.retry')} onPress={() => void loadHubLibrary(true)} />
                    </>
                ) : <ActivityIndicator color={c.sub} />}
            </View>
        </View>
    );

    // One question floats over the page, or over the reader when that is on top.
    const answer = <LoungeQuickAskOverlay lift={reader ? 60 : ticking ? 66 : 0} />;
    return (
        <View testID="hub-page" style={{ flex: 1, backgroundColor: c.canvas, paddingTop: insets.top }}>
            <ScrollView testID="hub-scroll" keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ width: page, alignSelf: 'center', paddingTop: roomy ? 26 : 12, paddingBottom: insets.bottom + 110 }}>
                {title}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: roomy ? 16 : 12 }}>
                    <Segments
                        onCanvas
                        name="view"
                        value={view}
                        onChange={setView}
                        options={[
                            ...(hasFavorites ? [['favorites', t('lmc.hub.viewFavorites')] as [HubView, string]] : []),
                            ['overview', t('lmc.hub.viewOverview')],
                            ['list', t('lmc.hub.viewList')],
                            ['wall', t('lmc.hub.viewWall')],
                            ['topics', t('lmc.hub.topics')],
                        ]}
                    />
                    {browsing ? (
                        <>
                            <SearchLine value={filter.query} onChange={(value) => set({ query: value })} grow={!roomy} />
                            {roomy ? <View style={{ flex: 1 }} /> : null}
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 2, marginHorizontal: roomy ? 0 : -8 }}>
                                {waiting > 0 && view !== 'favorites' ? <HubChip testID="hub-pending-filter" label={reviewCopy.filter(waiting)} on={Boolean(filter.pending)} onPress={togglePending} /> : null}
                                {view !== 'favorites' ? <HubMenu testID="hub-scope" label={scopeLabel(filter.scope)} active={filter.scope !== 'all'} value={filter.scope} options={(['all', 'favorites', 'mine', 'shared', 'archived'] as HubScope[]).map((value) => ({ value, label: scopeLabel(value) }))} onChange={(scope) => set({ scope: scope as HubScope })} /> : null}
                                <HubMenu testID="hub-project" label={filter.project || t('lmc.hub.project')} active={filter.project !== ''} value={filter.project} options={[{ value: '', label: t('lmc.hub.anyProject') }, ...library.projects.map((value) => ({ value, label: value }))]} onChange={(project) => set({ project })} align="right" />
                            </View>
                        </>
                    ) : null}
                </View>
                {waiting > 0 ? <HubPendingStrip count={waiting} only={Boolean(filter.pending)} onToggle={togglePending} /> : null}
                {browsing ? <View style={{ marginTop: 14 }}><HubTypeShelf types={shelf} value={filter.type} onChange={(type) => set({ type })} /></View> : null}
                {browsing && filter.only ? (
                    <Pressable testID="hub-only-clear" accessibilityRole="button" accessibilityLabel={`${filter.only.title} · ${t('lmc.hub.showAll')}`} onPress={() => set({ only: null })} style={{ alignSelf: 'flex-start', marginTop: 12, height: 32, borderRadius: 16, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: c.ink }}>
                        <Text style={{ fontSize: 13, lineHeight: 18, color: c.onInk, ...plain }}>{filter.only.title}</Text>
                        <Ionicons name="close" size={14} color={c.onInk} />
                    </Pressable>
                ) : null}
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 20, marginTop: 14 }}>
                    <View key={view} testID={`hub-pane-${view}`} {...viewMotion} style={{ width: column, minWidth: 0 }}>
                        {view === 'overview' ? <HubOverviewView library={library} width={column} asking={asking} onAsk={askFrom} onOpen={(item, list) => read(item, null, list)} onShow={show} onList={(name, items) => { setFilter({ ...EVERYTHING, only: { title: name, ids: items.map((item) => item.id) } }); setMore(FIRST); setView('list'); }} />
                            : view === 'topics' ? <HubTopics topics={library.topics} resources={resources} roomy={roomy} asking={asking} onAsk={askFrom} onOpen={(item, list) => read(item, null, list)} onShow={show} />
                                : ordered.length === 0 ? (
                                    <View testID="hub-empty" style={{ alignItems: 'center', gap: 8, paddingVertical: 60 }}>
                                        <Image source={HUB_PLINTH.shelf} resizeMode="contain" accessibilityIgnoresInvertColors style={{ width: 150, height: 120 }} />
                                        <Text style={{ fontSize: 19, lineHeight: 29, color: c.ink, ...medium }}>{narrowed ? t('lmc.hub.noMatch') : t('lmc.hub.empty')}</Text>
                                        <Text style={{ maxWidth: 420, textAlign: 'center', fontSize: 14, lineHeight: 23, color: c.sub, ...plain }}>{narrowed ? t('lmc.hub.noMatchBody') : t('lmc.hub.emptyBody')}</Text>
                                        {narrowed ? <HubButton onCanvas testID="hub-clear" label={t('lmc.hub.showAll')} onPress={() => setFilter(EVERYTHING)} /> : null}
                                    </View>
                                ) : view === 'list' || view === 'favorites' ? <List items={visible} topics={library.topics} width={column} words={words} current={stage?.id ?? null} ticked={ticked} everyTicked={everyTicked} onTickAll={tickAll} total={ordered.length} {...actions} />
                                    : <Wall items={visible} width={column} words={words} current={stage?.id ?? null} ticked={ticked} {...actions} />}
                        {browsing && ordered.length > visible.length ? <View style={{ alignItems: 'center', paddingTop: 16 }}><HubButton onCanvas testID="hub-more" label={t('lmc.hub.showRest', { count: ordered.length - visible.length })} onPress={() => setMore(Infinity)} /></View> : null}
                    </View>
                    {stage ? (
                        <View style={[{ width: STAGE_WIDTH }, webStyle({ position: 'sticky', top: 12, height: 'min(900px, calc(100dvh - 24px))' })]}>
                            <HubInspector active={focused} resource={stage} list={ordered} asking={asking === stage.id} onAsk={() => askFrom(stage)} onRead={(from, rev) => read(stage, from, ordered, rev ?? null)} onTurn={turn} onEdit={edit(stage)} onClose={() => setStage(false)} />
                        </View>
                    ) : null}
                </View>
            </ScrollView>
            <HubUndoBanner bottom={Math.max(20, insets.bottom + 8) + (ticking ? 62 : 0)} />
            {ticking ? <HubBatchBar chosen={picked} total={ordered.length} library={library} bottom={Math.max(20, insets.bottom + 8)} onAll={tickAll} onClear={clearTicks} /> : null}
            {/* A chat opened from here must not find the reader still covering the window. */}
            {reader && reading && focused ? (
                <HubReader resource={reader} list={all(reading.list)} from={reading.from} initialRevision={reading.revision ?? null} asking={asking === reader.id} onAsk={(rev) => askFrom(reader, rev)}
                    onTurn={(next) => { setReading({ ...reading, id: next.id, revision: null }); setChosen(next.id); }} onDetails={() => setSheet({ id: reader.id, list: reading.list })} onClose={() => setReading(null)}>{answer}</HubReader>
            ) : answer}
            {details && sheet && focused ? <HubDetailsSheet resource={details} list={all(sheet.list)} asking={asking === details.id} onAsk={() => askFrom(details)} onRead={(_from, rev) => { setSheet(null); read(details, null, all(sheet.list), rev ?? null); }} onTurn={(next) => setSheet({ ...sheet, id: next.id })} onEdit={edit(details)} onClose={() => setSheet(null)} /> : null}
            {digestOpen && library && focused ? (
                <HubWeeklyDigestModal
                    library={library}
                    asking={asking}
                    onAsk={askFrom}
                    onOpen={(item, list) => read(item, null, list)}
                    onClose={() => setDigestOpen(false)}
                />
            ) : null}
        </View>
    );
});

interface Actions {
    asking: string | null;
    words: readonly string[];
    ticked: ReadonlySet<string>;
    onAsk: (item: HubResource) => void;
    onOpen: (item: HubResource, from?: HubRect | null) => void;
    onShow: (item: HubResource) => void;
    onTick: (id: string, range: boolean) => void;
}
type EntryProps = Omit<Actions, 'asking' | 'ticked'> & { item: HubResource; current: boolean; asking: boolean; ticked: boolean };
/** The handlers are new on every draw but do the same, so an entry only draws again when what it shows has changed. */
const sameEntry = (a: EntryProps & object, b: EntryProps & object) => (Object.keys(a) as (keyof EntryProps)[]).every((key) => key.startsWith('on') || a[key] === b[key]);
/** For the newest handlers behind an entry that did not draw again. */
function useLatestActions({ onAsk, onOpen, onShow, onTick }: Actions) {
    const latest = React.useRef({ onAsk, onOpen, onShow, onTick });
    latest.current = { onAsk, onOpen, onShow, onTick };
    return React.useMemo(() => ({
        onAsk: (item: HubResource) => latest.current.onAsk(item), onOpen: (item: HubResource, from?: HubRect | null) => latest.current.onOpen(item, from),
        onShow: (item: HubResource) => latest.current.onShow(item), onTick: (id: string, range: boolean) => latest.current.onTick(id, range),
    }), []);
}

const COLUMNS = { project: 92, audiences: 132, owner: 84, when: 70 };

function List({ items, topics, width, current, everyTicked, onTickAll, total, ...actions }: Actions & { items: readonly HubResource[]; topics: readonly HubTopic[]; width: number; current: string | null; everyTicked: boolean; onTickAll: () => void; total: number }) {
    const c = useHubPalette();
    const latest = useLatestActions(actions);
    const names = React.useMemo(() => new Map(topics.map((topic) => [topic.id, topic.name])), [topics]);
    const shape = width >= 1040 ? 'table' : width >= 760 ? 'full' : width >= 560 ? 'short' : 'card';
    const label = (text: string, size?: number) => <Text numberOfLines={1} style={{ ...(size ? { width: size } : { flex: 1 }), fontSize: 12, lineHeight: 18, color: c.mute, ...plain }}>{text}</Text>;
    const card = shape === 'card';
    return (
        <View testID="hub-list" style={card ? { gap: 10 } : { borderRadius: 20, backgroundColor: c.paper, overflow: 'hidden' }}>
            <View style={{ minHeight: 40, paddingLeft: card ? 0 : 10, paddingRight: 14, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: card ? 0 : 1, borderBottomColor: c.line }}>
                <Tick testID="hub-tick-all" checked={everyTicked} label={t('lmc.hub.selectAll', { count: total })} onToggle={onTickAll} />
                {shape === 'table' ? (
                    <>
                        <View style={{ width: 60 }} />{label(t('lmc.hub.project'), COLUMNS.project)}{label(`${t('lmc.hub.entry')} · ${total}`)}{label(t('lmc.hub.audiences'), COLUMNS.audiences)}{label(t('lmc.hub.owner'), COLUMNS.owner)}{label(t('lmc.hub.updated'), COLUMNS.when)}<View style={{ width: 256 }} />
                    </>
                ) : label(`${t('lmc.hub.entry')} · ${total}`)}
            </View>
            {items.map((item, index) => <Row key={item.id} item={item} shape={shape} first={index === 0} topic={item.topicIds.map((id) => names.get(id)).filter(Boolean).slice(0, 2).join(' · ')} words={actions.words} current={current === item.id} asking={actions.asking === item.id} ticked={actions.ticked.has(item.id)} {...latest} />)}
        </View>
    );
}

const Row = React.memo(function Row({ item, shape, first, topic, words, current, asking, ticked, onAsk, onOpen, onShow, onTick }: EntryProps & { shape: 'table' | 'full' | 'short' | 'card'; first: boolean; topic: string }) {
    const c = useHubPalette();
    const { field, text } = lineOf(item, words);
    const card = shape === 'card';
    const table = shape === 'table';
    const cell = (value: string, width: number, ink = c.sub) => <Text numberOfLines={2} style={{ width, fontSize: 13, lineHeight: 20, color: ink, ...plain }}><Marked text={value} words={words} /></Text>;
    const quiet = [table ? null : item.project, card ? item.type : null, topic || null, table ? null : item.ownerName].filter(Boolean).join(' · ');
    const star = <HubTool testID={`hub-row-favorite-${item.id}`} icon={item.favorite ? 'star' : 'star-outline'} label={item.favorite ? t('lmc.hub.unfavorite') : t('lmc.hub.favorite')} pressed={item.favorite} onPress={() => void toggleFavorite(item)} />;
    const openLabel = isHubApp(item) ? (isChineseLanguage(getCurrentLanguage()) ? '打开应用' : 'Open app') : undefined;
    const opening = <HubOpening id={item.id} name={item.name} openLabel={openLabel} short={shape === 'short'} fill={card} asking={asking} onAsk={() => onAsk(item)} onOpen={() => onOpen(item)} />;
    const review = item.reviewStatus === 'pending' || item.reviewStatus === 'rejected' ? <HubReviewBar resource={item} where="list" /> : null;
    const row = (
        <View {...webData({ yulorActionHost: 'true' })} style={[card ? { borderRadius: 18, padding: 12, gap: 10, backgroundColor: current || ticked ? c.fill : c.paper } : { paddingLeft: 10, paddingRight: 14, flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: first ? 0 : 1, borderTopColor: c.line, backgroundColor: current || ticked ? c.fill : 'transparent' }, webStyle({ contentVisibility: 'auto', containIntrinsicSize: `auto ${card ? 130 : 76}px` })]}>
            <View style={card ? { flexDirection: 'row', alignItems: 'center', gap: 6 } : { display: 'contents' as 'flex' }}>
                <Tick testID={`hub-tick-${item.id}`} checked={ticked} label={t('lmc.hub.selectItem', { name: item.name })} onToggle={(range) => onTick(item.id, range)} />
                <Pressable testID={`hub-row-${item.id}`} accessibilityRole="button" accessibilityLabel={item.name} accessibilityState={{ selected: current }} onPress={() => onShow(item)} {...webData({ lmcHubRow: item.id, lmcHubLifts: 'true' })}
                    style={{ flex: 1, minWidth: 0, minHeight: card ? 56 : 74, borderRadius: 12, paddingVertical: card ? 0 : 9, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View {...webData({ lmcHubLift: 'true' })}><Image source={modelArt(item.type).thumb} resizeMode="contain" accessibilityLabel={item.type} accessibilityIgnoresInvertColors style={[{ width: 60, height: 50 }, c.modelImageStyle]} /></View>
                    {table ? cell(item.project, COLUMNS.project) : null}
                    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                            {item.pinnedGlobally ? <Ionicons name="pin" size={12} color={c.sub} accessibilityLabel={t('lmc.hub.pinnedDay')} /> : null}
                            {item.restricted ? <Ionicons name="lock-closed-outline" size={12} color={c.mute} accessibilityLabel={t('lmc.hub.readSelected')} /> : null}
                            {item.readByMe ? null : <View testID={`hub-unread-${item.id}`} accessibilityLabel={t('lmc.hub.unread')} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.ink }} />}
                            <Text numberOfLines={card ? 2 : 1} style={{ flexShrink: 1, fontSize: 15, lineHeight: 23, color: c.ink, ...medium }}><Marked text={item.name} words={words} /></Text>
                        </View>
                        {text && !card ? <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 20, color: c.sub, ...plain }}>{field ? `${t(`lmc.hub.${field}`)}: ` : ''}<Marked text={text} words={words} /></Text> : null}
                        {quiet ? <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute, ...plain }}><Marked text={quiet} words={words} /></Text> : null}
                    </View>
                    {table ? cell(item.audiences.join(', ') || '—', COLUMNS.audiences) : null}
                    {table ? cell(item.ownerName, COLUMNS.owner) : null}
                    <View style={{ width: card ? undefined : COLUMNS.when, alignItems: card ? 'flex-end' : 'flex-start' }}><HubWhen at={item.updatedAt} /></View>
                </Pressable>
                {card ? star : <View {...webData(item.favorite ? {} : { yulorActionReveal: 'true' })}>{star}</View>}
            </View>
            {card && text ? <Text numberOfLines={2} style={{ paddingHorizontal: 4, fontSize: 13, lineHeight: 21, color: c.sub, ...plain }}>{field ? `${t(`lmc.hub.${field}`)}: ` : ''}<Marked text={text} words={words} /></Text> : null}
            {table ? <View style={{ width: 212, alignItems: 'flex-end' }}>{opening}</View> : opening}
            {card && review ? <View style={{ paddingHorizontal: 4 }}>{review}</View> : null}
        </View>
    );
    // Beside the picture's edge, in the same ground as the row it belongs to.
    return card || !review ? row : <>{row}<View style={{ paddingLeft: 118, paddingRight: 14, paddingBottom: 12, backgroundColor: current || ticked ? c.fill : 'transparent' }}>{review}</View></>;
}, sameEntry as never);

function Wall({ items, width, current, ...actions }: Actions & { items: readonly HubResource[]; width: number; current: string | null }) {
    const latest = useLatestActions(actions);
    const gap = 16;
    const columns = width >= 1200 ? 4 : width >= 840 ? 3 : width >= 540 ? 2 : 1;
    const card = Math.floor((width - gap * (columns - 1)) / columns);
    return (
        <View testID="hub-wall" style={{ flexDirection: 'row', flexWrap: 'wrap', gap }}>
            {items.map((item) => <Cover key={item.id} item={item} width={card} words={actions.words} current={current === item.id} asking={actions.asking === item.id} ticked={actions.ticked.has(item.id)} {...latest} />)}
        </View>
    );
}

const Cover = React.memo(function Cover({ item, width, words, current, asking, ticked, onAsk, onOpen, onShow, onTick }: EntryProps & { width: number }) {
    const c = useHubPalette();
    const frame = React.useRef<View>(null);
    const [pointed, setPointed] = React.useState(false);
    const { text } = lineOf(item, words);
    const art = width - 20;
    return (
        <View {...webData({ yulorActionHost: 'true' })} style={{ width, borderRadius: 20, padding: 10, gap: 10, backgroundColor: c.paper, borderWidth: 1.5, borderColor: current ? c.ink : 'transparent' }}>
            <Pressable interaction="none" testID={`hub-cover-${item.id}`} accessibilityRole="button" accessibilityLabel={item.name} accessibilityState={{ selected: current }} onPress={() => onShow(item)} onHoverIn={() => setPointed(true)} onHoverOut={() => setPointed(false)} {...webData({ lmcHubRow: item.id, lmcHubLifts: 'true' })} style={{ gap: 10 }}>
                <View ref={frame} style={{ width: '100%', height: Math.round((art * 11) / 16), borderRadius: 14, overflow: 'hidden', backgroundColor: c.fill }}>
                    <HubMiniature resource={item} rank={pointed ? 1 : 0} delay={pointed ? 120 : 0} cover={(
                        <View {...webData({ lmcHubLift: 'true' })} style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><Image source={modelArt(item.type).tile} resizeMode="contain" accessibilityIgnoresInvertColors style={[{ width: '92%', height: '100%' }, c.modelImageStyle]} /></View>
                    )} />
                </View>
                <View style={{ paddingHorizontal: 4, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                        {item.readByMe ? null : <View accessibilityLabel={t('lmc.hub.unread')} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.ink }} />}
                        <Text numberOfLines={1} style={{ flex: 1, fontSize: 15, lineHeight: 23, color: c.ink, ...medium }}><Marked text={item.name} words={words} /></Text>
                        <HubWhen at={item.updatedAt} />
                    </View>
                    <Text numberOfLines={2} style={{ minHeight: 42, fontSize: 13, lineHeight: 21, color: c.sub, ...plain }}><Marked text={text} words={words} /></Text>
                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute, ...plain }}><Marked text={`${item.project} · ${item.type} · ${item.ownerName}`} words={words} /></Text>
                </View>
            </Pressable>
            <HubOpening id={item.id} name={item.name} openLabel={isHubApp(item) ? (isChineseLanguage(getCurrentLanguage()) ? '打开应用' : 'Open app') : undefined} fill asking={asking} onAsk={() => onAsk(item)} onOpen={() => onOpen(item, rectOf(frame.current))} />
            <HubReviewBar resource={item} where="wall" />
            <View {...webData(ticked ? {} : { yulorActionReveal: 'true' })} style={{ position: 'absolute', top: 14, left: 14 }}><Tick testID={`hub-tick-${item.id}`} size={20} resting={c.paper} checked={ticked} label={t('lmc.hub.selectItem', { name: item.name })} onToggle={(range) => onTick(item.id, range)} /></View>
            <View {...webData(item.favorite ? {} : { yulorActionReveal: 'true' })} style={{ position: 'absolute', top: 16, right: 16, borderRadius: 17, backgroundColor: c.paper }}><HubTool testID={`hub-cover-favorite-${item.id}`} size={32} icon={item.favorite ? 'star' : 'star-outline'} label={item.favorite ? t('lmc.hub.unfavorite') : t('lmc.hub.favorite')} pressed={item.favorite} onPress={() => void toggleFavorite(item)} /></View>
        </View>
    );
}, sameEntry as never);

function SearchLine({ value, onChange, grow }: { value: string; onChange: (value: string) => void; grow: boolean }) {
    const c = useHubPalette();
    const [focused, setFocused] = React.useState(false);
    return (
        <View style={{ flexGrow: grow ? 1 : 0, flexShrink: 1, flexBasis: grow ? 120 : 260, minWidth: 0, height: 38, borderRadius: 19, borderWidth: 1, borderColor: focused ? c.sub : 'transparent', backgroundColor: c.paper, paddingLeft: 13, paddingRight: 4, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Ionicons name="search-outline" size={15} color={c.sub} />
            <TextInput testID="hub-search" value={value} onChangeText={onChange} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} maxLength={120} accessibilityLabel={t('lmc.hub.search')} placeholder={grow ? t('lmc.hub.searchShort') : t('lmc.hub.search')} placeholderTextColor={c.mute}
                style={[{ flex: 1, minWidth: 0, height: 34, fontSize: 14, color: c.ink, ...plain }, webStyle({ outlineStyle: 'none' })]} />
            {value ? <Pressable testID="hub-search-clear" accessibilityRole="button" accessibilityLabel={t('lmc.intel.clear')} onPress={() => onChange('')} style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="close" size={14} color={c.sub} /></Pressable> : null}
        </View>
    );
}
