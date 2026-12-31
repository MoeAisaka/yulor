/** What there is to know at a glance. Every number opens the entries behind it. */
import * as React from 'react';
import { Image, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { setHubFollowing, type HubLibrary, type HubResource } from '@/sync/apiNativeHub';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { webData } from '../../briefings/loungeTheme';
import { showToast } from '../../Toast';
import { hubActionFailure } from './hubActions';
import { HubLabelPicker } from './HubLabels';
import { audienceLabels, hubOverview, isHubApp, type HubPeriod } from './hubModel';
import { HubButton, HubOpening } from './HubOpening';
import { HubWhen } from './HubWhen';
import { digits, medium, plain, useHubPalette } from './hubTheme';
import { Segments } from './HubSegments';
import { modelArt } from './hubWhiteModels';

/** The server keeps this many. */
const MAX_FOLLOWED = 32;
let lastPeriod: HubPeriod = '30';

export const HubOverviewView = React.memo(function HubOverviewView({ library, width, asking, onAsk, onOpen, onShow, onList }: {
    library: HubLibrary; width: number; asking: string | null;
    onAsk: (item: HubResource) => void; onOpen: (item: HubResource, list: readonly HubResource[]) => void; /** On the stage. */ onShow: (item: HubResource, list: readonly HubResource[]) => void;
    onList: (title: string, items: readonly HubResource[]) => void;
}) {
    const c = useHubPalette();
    const [period, setPeriodNow] = React.useState<HubPeriod>(lastPeriod);
    const [metric, setMetric] = React.useState<'read' | 'liked'>('read');
    const [picking, setPicking] = React.useState(false);
    const following = library.following ?? [];
    const view = React.useMemo(() => hubOverview(library.resources, following, period, Date.now()), [library.resources, library.following, period]);
    const labels = React.useMemo(() => audienceLabels(library.resources, following), [library.resources, library.following]);
    const setPeriod = (next: HubPeriod) => { lastPeriod = next; setPeriodNow(next); };
    const wide = width >= 860;
    const half = wide ? (width - 16) / 2 : width;
    const card = width >= 700 ? (width - 36) / 4 : (width - 12) / 2;
    const top = view[metric];
    const follow = (next: string[]) => { setHubFollowing(next).catch((error) => showToast(hubActionFailure(error), 'error')); };

    const row = (item: HubResource, list: readonly HubResource[], place: string, rank?: number) => (
        <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderTopWidth: list[0] === item ? 0 : 1, borderTopColor: c.line }}>
            <Pressable testID={`hub-${place}-${item.id}`} accessibilityRole="button" accessibilityLabel={item.name} onPress={() => onShow(item, list)} style={{ flex: 1, minWidth: 0, borderRadius: 12, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                {rank ? <Text style={{ width: 16, fontSize: 13, lineHeight: 20, color: c.mute, ...plain, ...digits }}>{rank}</Text> : null}
                {/* On a phone a ranked name needs the room more. */}
                {rank && half < 420 ? null : <Image source={modelArt(item.type).thumb} resizeMode="contain" accessibilityIgnoresInvertColors style={[{ width: 42, height: 35 }, c.modelImageStyle]} />}
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 21, color: c.ink, ...medium }}>{item.name}</Text>
                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute, ...plain }}>{item.project} · {item.ownerName}</Text>
                </View>
                {rank ? <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub, ...plain, ...digits }}>{metric === 'read' ? item.viewCount : item.likeCount}</Text> : half >= 460 ? <HubWhen at={item.updatedAt} /> : null}
            </Pressable>
            <HubOpening id={`${place}-${item.id}`} name={item.name} openLabel={isHubApp(item) ? (isChineseLanguage(getCurrentLanguage()) ? '打开应用' : 'Open app') : undefined} short asking={asking === item.id} onAsk={() => onAsk(item)} onOpen={() => onOpen(item, list)} />
        </View>
    );
    const more = (key: string, title: string, list: readonly HubResource[], shown: number) => (list.length > shown ? <HubButton testID={`hub-all-${key}`} size={30} label={t('lmc.hub.allOf', { count: list.length })} onPress={() => onList(title, list)} /> : null);
    const quiet = (text: string) => <Text style={{ paddingVertical: 14, fontSize: 13, lineHeight: 21, color: c.mute, ...plain }}>{text}</Text>;

    const kpis = [
        ['all', 'layers-outline', t('lmc.hub.kpiAll'), view.all], ['updated', 'time-outline', t('lmc.hub.kpiUpdated'), view.updated],
        ['read', 'eye-outline', t('lmc.hub.kpiRead'), view.read], ['liked', 'heart-outline', t('lmc.hub.kpiLiked'), view.liked],
    ] as const;
    return (
        <View testID="hub-overview" style={{ gap: 16 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <Text style={{ flexShrink: 1, fontSize: 13, lineHeight: 20, color: c.sub, ...plain }}>{t('lmc.hub.overviewNote')}</Text>
                <Segments onCanvas name="period" value={period} onChange={setPeriod} options={[['7', t('lmc.hub.period7')], ['30', t('lmc.hub.period30')], ['all', t('lmc.hub.periodAll')]]} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                {kpis.map(([key, icon, label, list], index) => (
                    <View key={key} {...webData({ lmcHubPlace: 'true' })} style={[{ width: card }, { animationDelay: `${index * 45}ms` } as object]}>
                        <Pressable testID={`hub-kpi-${key}`} accessibilityRole="button" accessibilityLabel={`${label} ${list.length}`} disabled={list.length === 0} onPress={() => onList(label, list)} {...webData({ lmcHubGo: 'true' })} style={{ borderRadius: 18, padding: 16, gap: 8, backgroundColor: c.paper }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                                <Ionicons name={icon} size={15} color={c.sub} />
                                <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, lineHeight: 19, color: c.sub, ...plain }}>{label}</Text>
                                <Ionicons name="chevron-forward" size={13} color={c.mute} />
                            </View>
                            <Text style={{ fontSize: 32, lineHeight: 40, color: c.ink, ...medium, ...digits }}>{list.length}</Text>
                        </Pressable>
                    </View>
                ))}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 16 }}>
                <View style={{ width: half, gap: 16 }}>
                    <Tile title={t('lmc.hub.highlights')} aside={more('highlights', t('lmc.hub.highlights'), view.highlights, 3)}>
                        {view.highlights.length === 0 ? quiet(t('lmc.hub.highlightsEmpty')) : view.highlights.slice(0, 3).map((item, index) => (
                            <View key={item.id} style={{ borderTopWidth: index ? 1 : 0, borderTopColor: c.line, paddingVertical: 12, gap: 10 }}>
                                <Pressable testID={`hub-highlight-${item.id}`} accessibilityRole="button" accessibilityLabel={item.name} onPress={() => onShow(item, view.highlights)} style={{ borderRadius: 10, gap: 4 }}>
                                    <Text numberOfLines={3} style={{ fontSize: 16, lineHeight: 25, color: c.ink, ...medium }}>{item.conclusion}</Text>
                                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 20, color: c.sub, ...plain }}>{item.name}</Text>
                                </Pressable>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, minWidth: 0 }}>
                                        {[item.project, item.ownerName].filter(Boolean).length > 0 ? (
                                            <Text testID={`hub-highlight-meta-${item.id}`} numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.mute, ...plain }}>
                                                {[item.project, item.ownerName].filter(Boolean).join(' · ')}
                                            </Text>
                                        ) : null}
                                        <HubWhen at={item.updatedAt} />
                                    </View>
                                    <HubOpening id={`highlight-${item.id}`} name={item.name} openLabel={isHubApp(item) ? (isChineseLanguage(getCurrentLanguage()) ? '打开应用' : 'Open app') : undefined} asking={asking === item.id} onAsk={() => onAsk(item)} onOpen={() => onOpen(item, view.highlights)} />
                                </View>
                            </View>
                        ))}
                    </Tile>
                    <Tile title={t('lmc.hub.recent')} aside={more('recent', t('lmc.hub.recent'), view.updated, 5)}>
                        {view.updated.length === 0 ? quiet(t('lmc.hub.recentEmpty')) : view.updated.slice(0, 5).map((item) => row(item, view.updated, 'recent'))}
                    </Tile>
                </View>
                <View style={{ width: half, gap: 16 }}>
                    <Tile title={t('lmc.hub.followed')} aside={<HubButton testID="hub-follow-pick" size={30} icon={picking ? 'checkmark' : 'add'} label={picking ? t('lmc.hub.done') : t('lmc.hub.followPickLabels')} onPress={() => setPicking(!picking)} />}>
                        {picking ? <View style={{ paddingVertical: 10 }}><HubLabelPicker testID="hub-follow" known={labels} value={following} max={MAX_FOLLOWED} onChange={follow} /></View>
                            : following.length ? <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 19, color: c.mute, ...plain }}>{following.join(' · ')}</Text> : null}
                        {view.followed.length ? view.followed.slice(0, 5).map((item) => row(item, view.followed, 'followed')) : picking ? null : quiet(following.length ? t('lmc.hub.followQuiet') : t('lmc.hub.followNone'))}
                        {view.followed.length > 5 ? <View style={{ alignItems: 'flex-start', paddingTop: 8 }}>{more('followed', t('lmc.hub.followed'), view.followed, 5)}</View> : null}
                    </Tile>
                    <Tile title={t('lmc.hub.popular')} aside={<Segments name="metric" value={metric} onChange={setMetric} options={[['read', t('lmc.hub.byReads')], ['liked', t('lmc.hub.byLikes')]]} />}>
                        {top.length === 0 ? quiet(t('lmc.hub.popularEmpty')) : top.slice(0, 5).map((item, index) => row(item, top, 'popular', index + 1))}
                    </Tile>
                    <Tile title={t('lmc.hub.needs')}>
                        {view.needs.map(({ key, items }, index) => (
                            <View key={key} style={{ borderTopWidth: index ? 1 : 0, borderTopColor: c.line, paddingVertical: 2 }}><Pressable testID={`hub-need-${key}`} accessibilityRole="button" accessibilityLabel={`${t(`lmc.hub.${key}`)} ${items.length}`} disabled={items.length === 0} onPress={() => onList(t(`lmc.hub.${key}`), items)}
                                style={{ minHeight: 42, borderRadius: 10, marginHorizontal: -8, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                                <Text style={{ flex: 1, fontSize: 14, lineHeight: 21, color: items.length ? c.ink : c.mute, ...plain }}>{t(`lmc.hub.${key}`)}</Text>
                                <Text style={{ fontSize: 14, lineHeight: 21, color: items.length ? c.ink : c.mute, ...medium, ...digits }}>{items.length}</Text>
                                <Ionicons name={items.length ? 'chevron-forward' : 'checkmark'} size={14} color={c.mute} />
                            </Pressable></View>
                        ))}
                    </Tile>
                </View>
            </View>
        </View>
    );
});

function Tile({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
    const c = useHubPalette();
    return (
        <View style={{ borderRadius: 20, paddingHorizontal: 20, paddingVertical: 16, backgroundColor: c.paper }}>
            <View style={{ minHeight: 34, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingBottom: 6 }}>
                <Text accessibilityRole="header" style={{ fontSize: 16, lineHeight: 24, color: c.ink, ...medium }}>{title}</Text>
                {aside}
            </View>
            {children}
        </View>
    );
}
