import * as React from 'react';
import { ActivityIndicator, ScrollView, TextInput, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { Typography } from '@/constants/Typography';
import { usePaneMotion } from '@/hooks/usePaneMotion';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { loadHubLibrary, useNativeHubStore, type HubResource } from '@/sync/apiNativeHub';
import { getDateLocale, t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { LoungeButton } from '../../briefings/loungeControls';
import { installLoungeStyle } from '../../briefings/loungeMotion';
import { CardGlow } from '../../briefings/LoungeSections';
import { figures, isWeb, serif, useLoungePalette, useLoungeSerifFont, webData, webStyle } from '../../briefings/loungeTheme';
import { useExecutiveAsk } from '../../briefings/useExecutiveAsk';
import { useDesktopPane } from '../../desktopShell';
import { openSessionDrawer } from '../../sessionDrawerStore';
import { toggleFavorite, useHubAsk } from './hubActions';
import { openHubEditor, openHubSettings } from './hubDialogs';
import { HubDetailsSheet, HubInspector } from './HubInspector';
import { HubMenu } from './HubMenu';
import { HubMiniature } from './HubMiniature';
import { EVERYTHING, filterHubResources, hubDays, type HubDay, type HubFilter, type HubScope } from './hubModel';
import { installHubStyle, rectOf, type HubRect } from './hubMotion';
import { HubReader } from './HubReader';
import { HubTopics } from './HubTopics';

type HubView = 'list' | 'wall' | 'topics';
const VIEWS: readonly HubView[] = ['list', 'wall', 'topics'];
/** Kept while the app is open, so coming back finds the page as it was left. */
let lastView: HubView = 'list';
let lastStage = true;
const STAGE_WIDTH = 384;

export const HubLibraryPage = React.memo(function HubLibraryPage() {
    const c = useLoungePalette();
    useLoungeSerifFont();
    const insets = useSafeAreaInsets();
    const account = useCurrentLmcAccount();
    const focused = useIsFocused();
    const { width, desktop } = useDesktopPane();
    const { library, error } = useNativeHubStore();
    const [view, setViewNow] = React.useState<HubView>(lastView);
    const viewMotion = usePaneMotion(view, VIEWS);
    const [stageOpen, setStageNow] = React.useState(lastStage);
    const [filter, setFilter] = React.useState<HubFilter>(EVERYTHING);
    const [chosen, setChosen] = React.useState<string | null>(null);
    const [sheet, setSheet] = React.useState<string | null>(null);
    const [reading, setReading] = React.useState<{ id: string; from: HubRect | null; list: string[] } | null>(null);
    const { ask } = useExecutiveAsk({ mode: 'navigate' });
    const { busy: asking, askAbout } = useHubAsk(ask);
    React.useLayoutEffect(() => { installLoungeStyle(); installHubStyle(); }, []);
    React.useEffect(() => { void loadHubLibrary(); }, []);
    React.useEffect(() => {
        if (error !== 'network') return;
        const timer = setInterval(() => void loadHubLibrary(true), 10_000);
        return () => clearInterval(timer);
    }, [error]);
    const setView = (next: HubView) => { lastView = next; setViewNow(next); };
    const setStage = (open: boolean) => { lastStage = open; setStageNow(open); };

    const resources = library?.resources ?? [];
    const query = React.useDeferredValue(filter.query);
    const shown = React.useMemo(() => filterHubResources(resources, { ...filter, query }, account.accountId), [resources, filter, query, account.accountId]);
    const days = React.useMemo(() => hubDays(shown), [shown]);
    const ordered = React.useMemo(() => days.flatMap((day) => day.items), [days]);
    const byId = (id: string | null | undefined) => (id ? resources.find((item) => item.id === id) ?? null : null);

    // The case needs room beside a list that still reads well.
    const roomForStage = isWeb && desktop && width >= 1000;
    const stage = roomForStage && stageOpen && view !== 'topics' ? byId(chosen) ?? ordered[0] ?? null : null;
    const roomy = width >= 700;
    const gutter = roomy ? 40 : 18;
    const column = Math.min(1240, width - gutter * 2) - (stage ? STAGE_WIDTH + 32 : 0);
    const reader = byId(reading?.id);
    const details = byId(sheet);

    const read = (item: HubResource, from: HubRect | null = null, list: readonly HubResource[] = ordered) => setReading({ id: item.id, from, list: list.map((entry) => entry.id) });
    const press = (item: HubResource, node: unknown) => {
        if (stage && stage.id !== item.id) setChosen(item.id);
        else if (item.hosted || !roomForStage) read(item, rectOf(node));
        else setChosen(item.id);
    };
    const askFrom = (item: HubResource) => { void askAbout(item).then((started) => { if (started) { setReading(null); setSheet(null); } }); };
    const edit = (item: HubResource) => (isWeb && item.canEdit ? () => openHubEditor(item) : null);
    const set = (patch: Partial<HubFilter>) => setFilter((known) => ({ ...known, ...patch }));
    const narrowed = filter.query !== '' || filter.project !== '' || filter.type !== '' || filter.scope !== 'all';

    const title = (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            {desktop ? null : <Pressable testID="hub-history" accessibilityRole="button" accessibilityLabel={t('lmc.hub.menu')} onPress={openSessionDrawer} style={{ width: 40, height: 40, marginLeft: -8, borderRadius: 20, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="menu-outline" size={22} color={c.ink} /></Pressable>}
            <Text accessibilityRole="header" numberOfLines={1} style={{ flexShrink: 1, fontSize: roomy ? 30 : 24, lineHeight: roomy ? 42 : 34, color: c.ink, ...serif }}>{t('lmc.hub.title')}</Text>
            <View style={{ flex: 1 }} />
            {library?.canManage && isWeb ? <Quiet testID="hub-settings" icon="settings-outline" label={t('lmc.hub.settings')} onPress={openHubSettings} /> : null}
            {roomForStage && view !== 'topics' ? <Quiet testID="hub-stage-toggle" icon="albums-outline" label={stageOpen ? t('lmc.hub.hideDetails') : t('lmc.hub.showDetails')} pressed={stageOpen} onPress={() => setStage(!stageOpen)} /> : null}
            {isWeb && library ? <LoungeButton testID="hub-new" kind="primary" size={38} icon="add" label={roomy ? t('lmc.hub.publish') : t('lmc.hub.publishShort')} onPress={() => openHubEditor()} style={{ paddingHorizontal: 16 }} /> : null}
        </View>
    );

    if (!library) return (
        <View testID="hub-page" style={{ flex: 1, backgroundColor: c.canvas, paddingTop: insets.top + (roomy ? 34 : 14), paddingHorizontal: gutter }}>
            {title}
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14 }}>
                {error ? (
                    <>
                        <Text style={{ fontSize: 22, lineHeight: 32, color: c.ink, textAlign: 'center', ...serif }}>{error === 'off' ? t('lmc.hub.off') : t('lmc.hub.unreachable')}</Text>
                        <Text style={{ fontSize: 14, lineHeight: 23, color: c.sub, textAlign: 'center' }}>{error === 'off' ? t('lmc.hub.offBody') : t('lmc.hub.unreachableBody')}</Text>
                        <LoungeButton testID="hub-retry" kind="outline" label={t('common.retry')} onPress={() => void loadHubLibrary(true)} />
                    </>
                ) : <ActivityIndicator color={c.sub} />}
            </View>
        </View>
    );

    return (
        <View testID="hub-page" style={{ flex: 1, backgroundColor: c.canvas, paddingTop: insets.top }}>
            <ScrollView testID="hub-scroll" keyboardShouldPersistTaps="handled" style={{ flex: 1 }} contentContainerStyle={{ width: Math.min(1240, width - gutter * 2), alignSelf: 'center', paddingTop: roomy ? 34 : 14, paddingBottom: insets.bottom + 96 }}>
                {title}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: roomy ? 20 : 12, paddingBottom: 14, borderBottomWidth: 1, borderBottomColor: c.line }}>
                    <Segments value={view} onChange={setView} options={[['list', t('lmc.hub.viewList')], ['wall', t('lmc.hub.viewWall')], ['topics', t('lmc.hub.topics')]]} />
                    {view !== 'topics' ? (
                        <>
                            <SearchLine value={filter.query} onChange={(value) => set({ query: value })} grow={!roomy} />
                            {roomy ? <View style={{ flex: 1 }} /> : null}
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 2, marginHorizontal: roomy ? 0 : -8 }}>
                                <HubMenu testID="hub-scope" label={t(`lmc.hub.scope_${filter.scope}`)} active={filter.scope !== 'all'} value={filter.scope} options={(['all', 'favorites', 'mine', 'archived'] as HubScope[]).map((value) => ({ value, label: t(`lmc.hub.scope_${value}`) }))} onChange={(scope) => set({ scope: scope as HubScope })} />
                                <HubMenu testID="hub-project" label={filter.project || t('lmc.hub.project')} active={filter.project !== ''} value={filter.project} options={[{ value: '', label: t('lmc.hub.anyProject') }, ...library.projects.map((value) => ({ value, label: value }))]} onChange={(project) => set({ project })} />
                                <HubMenu testID="hub-type" label={filter.type || t('lmc.hub.type')} active={filter.type !== ''} value={filter.type} options={[{ value: '', label: t('lmc.hub.anyType') }, ...library.types.map((value) => ({ value, label: value }))]} onChange={(type) => set({ type })} align="right" />
                            </View>
                        </>
                    ) : null}
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 32 }}>
                    <View key={view} testID={`hub-pane-${view}`} {...viewMotion} style={{ width: column, minWidth: 0, paddingTop: view === 'topics' ? 24 : 4 }}>
                        {view === 'topics' ? <HubTopics topics={library.topics} resources={resources} roomy={roomy} onOpen={(item, list) => read(item, null, list)} />
                            : shown.length === 0 ? (
                                <View testID="hub-empty" style={{ alignItems: 'center', gap: 10, paddingVertical: 80 }}>
                                    <Text style={{ fontSize: 22, lineHeight: 32, color: c.ink, ...serif }}>{narrowed ? t('lmc.hub.noMatch') : t('lmc.hub.empty')}</Text>
                                    <Text style={{ maxWidth: 420, textAlign: 'center', fontSize: 14, lineHeight: 23, color: c.sub }}>{narrowed ? t('lmc.hub.noMatchBody') : t('lmc.hub.emptyBody')}</Text>
                                    {narrowed ? <LoungeButton testID="hub-clear" kind="outline" label={t('lmc.hub.showAll')} onPress={() => setFilter(EVERYTHING)} style={{ marginTop: 8 }} /> : null}
                                </View>
                            ) : days.map((day) => (
                                <Day key={day.key} day={day} side={view === 'list' && column >= 640} first={day === days[0]}>
                                    {view === 'list'
                                        ? day.items.map((item) => <Row key={item.id} item={item} roomy={column >= 640} current={stage?.id === item.id} onPress={press} onRead={read} />)
                                        : <Wall items={day.items} width={column} current={stage?.id ?? null} onPress={press} />}
                                </Day>
                            ))}
                    </View>
                    {stage ? (
                        <View style={[{ width: STAGE_WIDTH, paddingTop: 20 }, webStyle({ position: 'sticky', top: 0, height: 'min(780px, calc(100dvh - 24px))' })]}>
                            <HubInspector resource={stage} asking={asking === stage.id} onAsk={() => askFrom(stage)} onRead={(from) => read(stage, from)} onEdit={edit(stage)} onClose={() => setStage(false)} />
                        </View>
                    ) : null}
                </View>
            </ScrollView>
            {/* A chat opened from here must not find the reader still covering the window. */}
            {reader && reading && focused ? (
                <HubReader resource={reader} list={reading.list.map(byId).filter((item): item is HubResource => item !== null)} from={reading.from} asking={asking === reader.id} onAsk={() => askFrom(reader)}
                    onTurn={(next) => { setReading({ ...reading, id: next.id }); setChosen(next.id); }} onDetails={() => setSheet(reader.id)} onClose={() => setReading(null)} />
            ) : null}
            {details && focused ? <HubDetailsSheet resource={details} asking={asking === details.id} onAsk={() => askFrom(details)} onRead={() => { setSheet(null); read(details); }} onEdit={edit(details)} onClose={() => setSheet(null)} /> : null}
        </View>
    );
});

/** The date stays in sight while its entries pass. */
function Day({ day, side, first, children }: { day: HubDay; side: boolean; first: boolean; children: React.ReactNode }) {
    const c = useLoungePalette();
    const date = new Date(day.at);
    const locale = getDateLocale();
    const today = new Date().toDateString() === date.toDateString();
    const month = date.toLocaleDateString(locale, { month: 'short', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
    const weekday = today ? t('lmc.hub.today') : date.toLocaleDateString(locale, { weekday: 'short' });
    return (
        <View testID={`hub-day-${day.key}`} style={{ flexDirection: side ? 'row' : 'column', borderTopWidth: first ? 0 : 1, borderTopColor: c.line, paddingTop: side ? 12 : 0, paddingBottom: 14 }}>
            <View style={[side ? { width: 92, paddingTop: 12, alignSelf: 'flex-start' } : { flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingTop: 14, paddingBottom: 8, backgroundColor: c.canvas, zIndex: 2 }, webStyle({ position: 'sticky', top: side ? 8 : 0 })]}>
                {day.pinned ? <Text style={{ fontSize: side ? 15 : 17, lineHeight: 26, color: c.ink, ...serif }}>{t('lmc.hub.pinnedDay')}</Text> : (
                    <>
                        <Text style={{ fontSize: side ? 30 : 22, lineHeight: side ? 34 : 28, color: c.ink, ...figures }}>{date.getDate()}</Text>
                        <Text style={{ fontSize: 12, lineHeight: 18, color: today ? c.ink : c.mute }}>{month} · {weekday}</Text>
                    </>
                )}
            </View>
            <View style={{ flex: side ? 1 : undefined, minWidth: 0 }}>{children}</View>
        </View>
    );
}

const MEDIUM = { fontWeight: '500' as const };

const Row = React.memo(function Row({ item, roomy, current, onPress, onRead }: { item: HubResource; roomy: boolean; current: boolean; onPress: (item: HubResource, node: unknown) => void; onRead: (item: HubResource) => void }) {
    const c = useLoungePalette();
    const line = item.conclusion || item.description;
    return (
        <View {...webData({ yulorActionHost: 'true' })} style={{ marginHorizontal: roomy ? 0 : -10 }}>
            <Pressable testID={`hub-row-${item.id}`} accessibilityRole="button" accessibilityLabel={item.name} accessibilityState={{ selected: current }} onPress={() => onPress(item, null)}
                style={{ borderRadius: 14, paddingVertical: 12, paddingLeft: roomy ? 14 : 10, paddingRight: roomy ? 88 : 48, flexDirection: 'row', alignItems: 'center', gap: 18, backgroundColor: current ? c.soft : 'transparent' }}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        {item.readByMe ? null : <View testID={`hub-unread-${item.id}`} accessibilityLabel={t('lmc.hub.unread')} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.brand }} />}
                        <Text numberOfLines={roomy ? 1 : 2} style={{ flexShrink: 1, fontSize: 15, lineHeight: 23, color: c.ink, ...Typography.default(), ...MEDIUM }}>{item.name}</Text>
                        {item.hosted ? null : <Ionicons name="open-outline" size={13} color={c.mute} />}
                    </View>
                    {line ? <Text numberOfLines={roomy ? 1 : 2} style={{ fontSize: 13, lineHeight: 21, color: c.sub }}>{line}</Text> : null}
                    {roomy ? null : <Text numberOfLines={1} style={{ marginTop: 2, fontSize: 12, lineHeight: 18, color: c.mute }}>{item.project} · {item.type} · {item.ownerName}</Text>}
                </View>
                {roomy ? (
                    <View style={{ width: 128, alignItems: 'flex-end' }}>
                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 23, color: c.sub }}>{item.type}</Text>
                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 21, color: c.mute }}>{item.project} · {item.ownerName}</Text>
                    </View>
                ) : null}
            </Pressable>
            <View pointerEvents="box-none" style={{ position: 'absolute', right: 8, top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                <View {...webData(item.favorite || !roomy ? {} : { yulorActionReveal: 'true' })}><Quiet testID={`hub-row-favorite-${item.id}`} icon={item.favorite ? 'star' : 'star-outline'} label={item.favorite ? t('lmc.hub.unfavorite') : t('lmc.hub.favorite')} pressed={item.favorite} onPress={() => void toggleFavorite(item)} /></View>
                {roomy ? <View {...webData({ yulorActionReveal: 'true' })}><Quiet testID={`hub-row-read-${item.id}`} icon="expand-outline" label={t('lmc.hub.readFull')} onPress={() => onRead(item)} /></View> : null}
            </View>
        </View>
    );
});

function Wall({ items, width, current, onPress }: { items: readonly HubResource[]; width: number; current: string | null; onPress: (item: HubResource, node: unknown) => void }) {
    const gap = width >= 640 ? 28 : 20;
    const columns = width >= 1080 ? 4 : width >= 760 ? 3 : width >= 480 ? 2 : 1;
    const card = Math.floor((width - gap * (columns - 1)) / columns);
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: gap, rowGap: 30, paddingTop: 4, paddingBottom: 14 }}>
            {items.map((item) => <Cover key={item.id} item={item} width={card} current={current === item.id} onPress={onPress} />)}
        </View>
    );
}

const Cover = React.memo(function Cover({ item, width, current, onPress }: { item: HubResource; width: number; current: boolean; onPress: (item: HubResource, node: unknown) => void }) {
    const c = useLoungePalette();
    const frame = React.useRef<View>(null);
    const [pointed, setPointed] = React.useState(false);
    const line = item.conclusion || item.description;
    return (
        <View style={{ width }}>
            <Pressable interaction="none" testID={`hub-cover-${item.id}`} accessibilityRole="button" accessibilityLabel={item.name} accessibilityState={{ selected: current }} onPress={() => onPress(item, frame.current)} onHoverIn={() => setPointed(true)} onHoverOut={() => setPointed(false)} style={{ gap: 12 }}>
                <View {...webData({ lmcLoungeCard: 'true' })} style={{ width, height: Math.round((width * 11) / 16) }}>
                    <CardGlow />
                    <View ref={frame} style={{ flex: 1, borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: current ? c.ink : c.line }}>
                        <HubMiniature resource={item} rank={pointed ? 1 : 0} delay={pointed ? 120 : 0} />
                    </View>
                </View>
                <View style={{ paddingRight: 34, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        {item.readByMe ? null : <View accessibilityLabel={t('lmc.hub.unread')} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.brand }} />}
                        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 15, lineHeight: 23, color: c.ink, ...Typography.default(), ...MEDIUM }}>{item.name}</Text>
                    </View>
                    {line ? <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 21, color: c.sub }}>{line}</Text> : null}
                    <Text numberOfLines={1} style={{ marginTop: 2, fontSize: 12, lineHeight: 18, color: c.mute, fontVariant: ['tabular-nums'] }}>{item.type} · {item.ownerName} · {formatRelativeShort(item.updatedAt, Date.now())}</Text>
                </View>
            </Pressable>
            <View style={{ position: 'absolute', right: -8, top: Math.round((width * 11) / 16) + 6 }}><Quiet testID={`hub-cover-favorite-${item.id}`} icon={item.favorite ? 'star' : 'star-outline'} label={item.favorite ? t('lmc.hub.unfavorite') : t('lmc.hub.favorite')} pressed={item.favorite} onPress={() => void toggleFavorite(item)} /></View>
        </View>
    );
});

function Quiet({ icon, label, onPress, pressed, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; pressed?: boolean; testID: string }) {
    const c = useLoungePalette();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} tooltip={label} {...(pressed === undefined ? {} : { 'aria-pressed': pressed })} onPress={onPress} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name={icon} size={17} color={pressed ? c.ink : c.sub} />
        </Pressable>
    );
}

function Segments<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (value: T) => void }) {
    const c = useLoungePalette();
    const thumb = useSlidingThumb(value, options.map(([, label]) => label).join('|'));
    const surface = [{ borderRadius: 16, backgroundColor: c.dark ? 'rgba(255,255,255,0.16)' : c.paper }, c.dark ? null : webStyle({ boxShadow: '0 1px 3px rgba(24,24,27,.12)' })];
    return (
        <View accessibilityRole="tablist" style={{ position: 'relative', flexDirection: 'row', gap: 2, padding: 3, borderRadius: 19, backgroundColor: c.soft }}>
            <SlidingThumb testID="hub-view-thumb" state={thumb} style={[{ top: 3, height: 32 }, surface]} />
            {options.map(([key, label]) => {
                const active = key === value;
                return (
                    <Pressable key={key} {...thumb.segmentProps(key)} testID={`hub-view-${key}`} accessibilityRole="tab" accessibilityState={{ selected: active }} onPress={() => onChange(key)}
                        style={[{ minWidth: 68, height: 32, borderRadius: 16, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center' }, active && !thumb.box ? surface : null]}>
                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: active ? c.ink : c.sub }}>{label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}

function SearchLine({ value, onChange, grow }: { value: string; onChange: (value: string) => void; grow: boolean }) {
    const c = useLoungePalette();
    const [focused, setFocused] = React.useState(false);
    return (
        <View style={{ flexGrow: grow ? 1 : 0, flexShrink: 1, flexBasis: grow ? 120 : 260, minWidth: 0, height: 38, borderRadius: 19, borderWidth: 1, borderColor: focused ? c.sub : c.line, paddingLeft: 13, paddingRight: 4, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Ionicons name="search-outline" size={15} color={c.sub} />
            <TextInput testID="hub-search" value={value} onChangeText={onChange} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} maxLength={120} accessibilityLabel={t('lmc.hub.search')} placeholder={grow ? t('lmc.hub.searchShort') : t('lmc.hub.search')} placeholderTextColor={c.mute}
                style={[{ flex: 1, minWidth: 0, height: 34, fontSize: 14, color: c.ink, ...Typography.default() }, webStyle({ outlineStyle: 'none' })]} />
            {value ? <Pressable testID="hub-search-clear" accessibilityRole="button" accessibilityLabel={t('lmc.intel.clear')} onPress={() => onChange('')} style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="close" size={14} color={c.sub} /></Pressable> : null}
        </View>
    );
}
