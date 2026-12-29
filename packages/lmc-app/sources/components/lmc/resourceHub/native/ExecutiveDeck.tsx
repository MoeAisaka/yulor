import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useIsFocused } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { loadExecutiveDeck, orderExecutivePins, seedExecutiveDeck, useNativeHubStore, useWatchExecutiveDeck, type ExecutiveResourceDeck, type HubResource } from '@/sync/apiNativeHub';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { LoungeButton, SectionHeading } from '../../briefings/loungeControls';
import { CardGlow } from '../../briefings/LoungeSections';
import { isZh, serif, useLoungePalette, webData } from '../../briefings/loungeTheme';
import { selectExecutiveSpotlightResources } from '../../briefings/executiveHomePrompts';
import type { ExecutiveAsk } from '../../briefings/useExecutiveAsk';
import { showToast } from '../../Toast';
import { hubActionFailure, openHubEntryInNewTab, openHubPathInNewTab, toggleDeskPin, useHubAsk } from './hubActions';
import { HubMiniature } from './HubMiniature';
import { rectOf, type HubRect } from './hubMotion';
import { HubReader } from './HubReader';

const SHOWN = 4;
const SPOTLIGHT_ROWS = 3;
const OTHERS = 8;

/** One reader for whichever list an entry was opened from. */
function useDeck(given: ExecutiveResourceDeck, ask: ExecutiveAsk['ask']) {
    const deck = useNativeHubStore((state) => state.deck) ?? given;
    const focused = useIsFocused();
    const [reading, setReading] = React.useState<{ id: string; from: HubRect | null; list: string[]; follow?: boolean } | null>(null);
    const { busy: asking, askAbout } = useHubAsk(ask);
    const waiting = deck.pendingReview;
    const known = [...(deck.frequentResources ?? []), ...(deck.defaultCoreResources ?? []), ...waiting, ...deck.pinnedDashboards, ...deck.globalPinned, ...deck.recentHighlights];
    const find = (id: string) => known.find((item) => item.id === id) ?? null;
    // Archived from the reader, it leaves the lists at once; the reader closes with it.
    const open = reading ? find(reading.id) : null;
    const read = (item: HubResource, list: readonly HubResource[], from: HubRect | null = null) => {
        if (openHubEntryInNewTab(item)) return;
        setReading({ id: item.id, from, list: list.map((entry) => entry.id) });
    };
    const follow = (item: HubResource, list: readonly HubResource[]) => setReading({ id: item.id, from: null, list: list.map((entry) => entry.id), follow: true });
    const askFrom = (item: HubResource, revision?: string | null) => { void askAbout(item, revision).then((started) => { if (started) setReading(null); }); };
    const reader = open && reading && focused ? (
        <HubReader executive start={reading.follow ? 'follow' : null} resource={open} list={reading.list.map(find).filter((item): item is HubResource => item !== null)} from={reading.from} asking={asking === open.id} onAsk={(rev) => askFrom(open, rev)} onTurn={(next) => setReading({ ...reading, id: next.id })} onClose={() => setReading(null)} />
    ) : null;
    return { deck, waiting, others: otherReports(deck), asking, read, follow, askFrom, reader };
}

/** Worth a look, but not waiting for anyone: pinned for everyone first, then the latest. Each entry once. */
export function otherReports(deck: Pick<ExecutiveResourceDeck, 'pendingReview' | 'pinnedDashboards' | 'globalPinned' | 'recentHighlights'>): HubResource[] {
    const seen = new Set([...deck.pendingReview, ...deck.pinnedDashboards].map((item) => item.id));
    return [...deck.globalPinned, ...deck.recentHighlights].filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)));
}

/** Whether there is any report to show at all. */
export const deckHasReports = (deck: ExecutiveResourceDeck): boolean => (deck.frequentResources?.length ?? 0) + (deck.defaultCoreResources?.length ?? 0) + deck.pendingReview.length + deck.pinnedDashboards.length + deck.globalPinned.length + deck.recentHighlights.length > 0;

function UnreadAndLibrary({ unread, testID }: { unread: number; testID: string }) {
    const c = useLoungePalette();
    const router = useRouter();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {unread > 0 ? <Text testID={`${testID}-unread`} style={{ fontSize: 13, lineHeight: 20, color: c.mute, fontVariant: ['tabular-nums'] }}>{t('lmc.hub.unreadCount', { count: unread })}</Text> : null}
            <LoungeButton testID={`${testID}-library`} size={34} trail label={t('lmc.hub.allResources')} onPress={() => { if (!openHubPathInNewTab('/resources')) router.navigate('/resources'); }} style={{ marginRight: -12 }} />
        </View>
    );
}

/**
 * The resource center on the first screen, beside the latest issue: what waits for an executive, else
 * what is worth a look. The full desk is under its own tab further down.
 */
export const ExecutiveSpotlight = React.memo(function ExecutiveSpotlight({ deck: given, width, ask }: { deck: ExecutiveResourceDeck; width: number; ask: ExecutiveAsk['ask'] }) {
    const c = useLoungePalette();
    const focused = useIsFocused();
    const { deck, waiting, others, asking, read, follow, askFrom, reader } = useDeck(given, ask);
    // Keep the shared store seeded and subscribed to real-time Resource Hub changes while Reading Room is open.
    React.useEffect(() => { seedExecutiveDeck(given); }, [given]);
    useWatchExecutiveDeck(true);
    // Refresh immediately whenever the Reading Room screen regains focus or browser tab visibility.
    React.useEffect(() => {
        if (!focused) return;
        void loadExecutiveDeck().catch(() => {});
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
        const onVisible = () => {
            if (document.visibilityState === 'visible') void loadExecutiveDeck().catch(() => {});
        };
        document.addEventListener('visibilitychange', onVisible);
        return () => document.removeEventListener('visibilitychange', onVisible);
    }, [focused]);
    const { items: list, defaultCoreIds } = React.useMemo(() => selectExecutiveSpotlightResources(deck), [deck]);
    const [lead, ...rest] = list;
    const frame = React.useRef<View>(null);
    const roomy = width >= 460;
    const zh = isZh();
    const badgeLabel = (item: HubResource): string | null => {
        if ((item.myOpenCount ?? 0) > 0) return zh ? `常用 · ${item.myOpenCount} 次` : `Used · ${item.myOpenCount}x`;
        if (defaultCoreIds.has(item.id)) return zh ? '核心入口' : 'Core';
        return null;
    };
    return (
        <View testID="executive-spotlight" style={{ gap: 22 }}>
            <SectionHeading small title={t('lmc.hub.title')} aside={<UnreadAndLibrary unread={deck.unreadSubmittedCount} testID="spotlight" />} />
            {lead ? (
                <View>
                    <View testID={`spotlight-lead-${lead.id}`} {...webData({ lmcLoungeEnter: '5' })} style={{ flexDirection: 'row', gap: roomy ? 24 : 16, paddingBottom: 14 }}>
                        <Pressable interaction="none" testID="spotlight-lead-cover" accessibilityRole="button" accessibilityLabel={lead.name} onPress={() => read(lead, list, rectOf(frame.current))} style={{ borderRadius: 13 }}>
                            <View {...webData({ lmcLoungeCard: 'true' })} style={{ width: roomy ? 196 : 116, height: roomy ? 128 : 92 }}>
                                <CardGlow />
                                <View ref={frame} style={{ flex: 1, borderRadius: 13, overflow: 'hidden', borderWidth: 1, borderColor: c.line }}><HubMiniature resource={lead} rank={1} /></View>
                            </View>
                        </Pressable>
                        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                            <Kicker item={lead} tag={badgeLabel(lead)} />
                            <Pressable testID={`spotlight-read-${lead.id}`} accessibilityRole="button" onPress={() => read(lead, list, rectOf(frame.current))} style={{ borderRadius: 8 }}>
                                <Text accessibilityRole="header" numberOfLines={2} style={{ fontSize: roomy ? 21 : 18, lineHeight: roomy ? 31 : 27, color: c.ink, ...serif }}>{lead.name}</Text>
                            </Pressable>
                            {lead.conclusion || lead.description ? <Text numberOfLines={2} style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{lead.conclusion || lead.description}</Text> : null}
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                                <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, lineHeight: 18, color: c.mute, fontVariant: ['tabular-nums'] }}>{byline(lead)}</Text>
                                <Small testID="spotlight-lead-ask" icon="sparkles-outline" label={t('lmc.hub.ask')} busy={asking === lead.id} onPress={() => askFrom(lead)} />
                                <Small testID="spotlight-lead-follow" icon="paper-plane-outline" label={t('lmc.hub.followUp')} onPress={() => follow(lead, list)} />
                            </View>
                        </View>
                    </View>
                    {rest.slice(0, SPOTLIGHT_ROWS).map((item, index) => (
                        <View key={item.id} {...webData({ lmcLoungeEnter: String(6 + index) })} style={{ borderTopWidth: 1, borderTopColor: c.line, paddingVertical: 4 }}>
                            <Pressable testID={`spotlight-item-${item.id}`} accessibilityRole="button" accessibilityLabel={item.name} onPress={() => read(item, list)} style={{ borderRadius: 12, marginHorizontal: -10, paddingHorizontal: 10, paddingVertical: 9, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                    <Kicker item={item} tag={badgeLabel(item)} />
                                    <Text numberOfLines={1} style={{ fontSize: 16, lineHeight: 25, color: c.ink, ...serif }}>{item.name}</Text>
                                </View>
                                <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute, fontVariant: ['tabular-nums'] }}>{formatRelativeShort(item.submittedToExecutiveAt ?? item.updatedAt, Date.now())}</Text>
                                <Ionicons name="chevron-forward" size={14} color={c.mute} />
                            </Pressable>
                        </View>
                    ))}
                </View>
            ) : <Text testID="spotlight-nothing" style={{ fontSize: 15, lineHeight: 24, color: c.sub }}>{t('lmc.hub.nothingWaiting')}</Text>}
            {reader}
        </View>
    );
});

/** The whole desk: dashboards kept at hand, what waits for an executive's eyes, and what else is worth a look. */
export const ExecutiveDeck = React.memo(function ExecutiveDeck({ deck: given, width, ask }: { deck: ExecutiveResourceDeck; width: number; ask: ExecutiveAsk['ask'] }) {
    const c = useLoungePalette();
    const { deck, waiting, others, asking, read, follow, askFrom, reader } = useDeck(given, ask);
    const [arranging, setArranging] = React.useState(false);
    const [all, setAll] = React.useState(false);
    const pins = deck.pinnedDashboards;
    const move = (index: number, by: -1 | 1) => {
        const ids = pins.map((item) => item.id);
        [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
        void orderExecutivePins(ids).catch((error) => showToast(hubActionFailure(error), 'error'));
    };
    const wide = width >= 860;
    const rest = waiting.slice(1, all ? undefined : SHOWN);

    return (
        <View testID="executive-deck" style={{ gap: 44 }}>
            {pins.length > 0 ? (
                <View testID="deck-pins" style={{ gap: 14 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text accessibilityRole="header" style={{ flex: 1, fontSize: 18, lineHeight: 26, color: c.ink, ...serif }}>{t('lmc.hub.dashboards')}</Text>
                        <LoungeButton testID="deck-arrange" size={34} label={arranging ? t('lmc.hub.done') : t('lmc.hub.arrange')} onPress={() => setArranging((value) => !value)} style={{ marginRight: -12 }} />
                    </View>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -6, marginVertical: -8 }} contentContainerStyle={{ gap: 12, paddingHorizontal: 6, paddingVertical: 8 }}>
                        {pins.map((item, index) => (
                            <View key={item.id} style={{ width: 216 }}>
                                <Pressable testID={`deck-pin-${item.id}`} {...webData({ lmcLoungeCard: 'true' })} accessibilityRole="button" accessibilityLabel={item.name} disabled={arranging} onPress={() => read(item, pins)}
                                    style={{ height: 92, borderRadius: 14, borderWidth: 1, borderColor: c.line, backgroundColor: c.paper, padding: 14, justifyContent: 'space-between' }}>
                                    <CardGlow />
                                    <Text numberOfLines={2} style={{ fontSize: 14, lineHeight: 21, color: c.ink, fontWeight: '500' }}>{item.name}</Text>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, opacity: arranging ? 0 : 1 }}>
                                        {item.readByMe ? null : <View accessibilityLabel={t('lmc.hub.unread')} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.brand }} />}
                                        <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, lineHeight: 18, color: c.mute, fontVariant: ['tabular-nums'] }}>{item.project} · {formatRelativeShort(item.updatedAt, Date.now())}</Text>
                                        <Ionicons name={item.hosted ? 'arrow-forward' : 'open-outline'} size={13} color={c.mute} />
                                    </View>
                                </Pressable>
                                {arranging ? (
                                    <View style={{ position: 'absolute', left: 8, right: 8, bottom: 6, flexDirection: 'row', alignItems: 'center' }}>
                                        <Small testID={`deck-pin-left-${item.id}`} icon="chevron-back" label={t('lmc.hub.moveEarlier')} disabled={index === 0} onPress={() => move(index, -1)} />
                                        <Small testID={`deck-pin-right-${item.id}`} icon="chevron-forward" label={t('lmc.hub.moveLater')} disabled={index === pins.length - 1} onPress={() => move(index, 1)} />
                                        <View style={{ flex: 1 }} />
                                        <Small testID={`deck-unpin-${item.id}`} icon="close" label={t('lmc.hub.unpinDesk')} onPress={() => void toggleDeskPin(item)} />
                                    </View>
                                ) : null}
                            </View>
                        ))}
                    </ScrollView>
                </View>
            ) : null}
            <View testID="deck-review" style={{ gap: 20 }}>
                <SectionHeading title={t('lmc.hub.forYou')} aside={<UnreadAndLibrary unread={deck.unreadSubmittedCount} testID="deck" />} />
                {waiting.length === 0 ? <Text testID="deck-nothing" style={{ fontSize: 15, lineHeight: 24, color: c.sub }}>{t('lmc.hub.nothingWaiting')}</Text> : (
                    <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 48 : 28 }}>
                        <Lead item={waiting[0]} width={wide && waiting.length > 1 ? Math.round((width - 48) * 0.54) : width} side={waiting.length === 1 && wide} asking={asking === waiting[0].id} onRead={(from) => read(waiting[0], waiting, from)} onAsk={() => askFrom(waiting[0])} onFollow={() => follow(waiting[0], waiting)} />
                        {waiting.length > 1 ? (
                            <View style={{ flex: wide ? 1 : undefined, minWidth: 0, marginTop: wide ? -14 : 0 }}>
                                {rest.map((item, index) => <Brief key={item.id} item={item} first={index === 0} asking={asking === item.id} onRead={() => read(item, waiting)} onAsk={() => askFrom(item)} onFollow={() => follow(item, waiting)} />)}
                                {waiting.length > SHOWN ? <View style={{ alignSelf: 'flex-start', marginTop: 8, marginLeft: -12 }}><LoungeButton testID="deck-more" size={34} label={all ? t('lmc.hub.showFewer') : t('lmc.hub.showRest', { count: waiting.length - SHOWN })} onPress={() => setAll((value) => !value)} /></View> : null}
                            </View>
                        ) : null}
                    </View>
                )}
            </View>
            {others.length > 0 ? (
                <View testID="deck-others" style={{ gap: 10 }}>
                    <SectionHeading small title={t('lmc.lounge.worthALook')} />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 48 }}>
                        {others.slice(0, OTHERS).map((item, index) => (
                            <View key={item.id} style={{ width: wide ? Math.floor((width - 48) / 2) : width }}>
                                <Brief item={item} first={index < (wide ? 2 : 1)} asking={asking === item.id} onRead={() => read(item, others)} onAsk={() => askFrom(item)} onFollow={() => follow(item, others)} />
                            </View>
                        ))}
                    </View>
                </View>
            ) : null}
            {reader}
        </View>
    );
});

const byline = (item: HubResource) => `${item.submittedToExecutiveByName ?? item.createdByName} · ${formatRelativeShort(item.submittedToExecutiveAt ?? item.updatedAt, Date.now())}`;

function Kicker({ item, tag }: { item: HubResource; tag?: string | null }) {
    const c = useLoungePalette();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {item.readByMe ? null : <View testID={`deck-new-${item.id}`} accessibilityLabel={t('lmc.hub.unread')} style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.brand }} />}
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, lineHeight: 18, color: c.mute }}>{item.project} · {item.type}</Text>
            {tag ? (
                <View style={{ paddingHorizontal: 7, paddingVertical: 1, borderRadius: 9, backgroundColor: c.soft }}>
                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: c.sub, fontVariant: ['tabular-nums'] }}>{tag}</Text>
                </View>
            ) : null}
        </View>
    );
}

/** The lead story: its page on show, its conclusion in a size that reads at a glance. */
function Lead({ item, width, side, asking, onRead, onAsk, onFollow }: { item: HubResource; width: number; side: boolean; asking: boolean; onRead: (from: HubRect | null) => void; onAsk: () => void; onFollow: () => void }) {
    const c = useLoungePalette();
    const frame = React.useRef<View>(null);
    const picture = side ? Math.round(width * 0.5) : width;
    const read = () => onRead(rectOf(frame.current));
    return (
        <View testID={`deck-lead-${item.id}`} style={{ width, flexDirection: side ? 'row' : 'column', gap: side ? 40 : 18 }}>
            <Pressable interaction="none" testID="deck-lead-cover" accessibilityRole="button" accessibilityLabel={item.name} onPress={read}>
                <View {...webData({ lmcLoungeCard: 'true' })} style={{ width: picture, height: Math.round(picture * (width < 500 ? 0.56 : 0.5)) }}>
                    <CardGlow />
                    <View ref={frame} style={{ flex: 1, borderRadius: 13, overflow: 'hidden', borderWidth: 1, borderColor: c.line }}><HubMiniature resource={item} rank={1} large /></View>
                </View>
            </Pressable>
            <View style={{ flex: side ? 1 : undefined, minWidth: 0, gap: 8 }}>
                <Kicker item={item} />
                <Text accessibilityRole="header" style={{ fontSize: 24, lineHeight: 35, color: c.ink, ...serif }}>{item.name}</Text>
                {item.conclusion || item.description ? <Text style={{ fontSize: 16, lineHeight: 27, color: c.sub }}>{item.conclusion || item.description}</Text> : null}
                <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute, fontVariant: ['tabular-nums'] }}>{byline(item)}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 8 }}>
                    <LoungeButton testID="deck-lead-read" kind="primary" size={40} label={item.hosted ? t('lmc.hub.readFull') : t('lmc.hub.openEntry')} onPress={read} />
                    <LoungeButton testID="deck-lead-ask" kind="outline" size={40} icon="sparkles-outline" label={t('lmc.hub.ask')} busy={asking} onPress={onAsk} />
                    <Small testID="deck-lead-follow" icon="paper-plane-outline" label={t('lmc.hub.followUp')} onPress={onFollow} />
                    <Small testID="deck-lead-pin" icon={item.executivePinned ? 'bookmark' : 'bookmark-outline'} label={item.executivePinned ? t('lmc.hub.unpinDesk') : t('lmc.hub.pinDesk')} onPress={() => void toggleDeskPin(item)} />
                </View>
            </View>
        </View>
    );
}

function Brief({ item, first, asking, onRead, onAsk, onFollow }: { item: HubResource; first: boolean; asking: boolean; onRead: () => void; onAsk: () => void; onFollow: () => void }) {
    const c = useLoungePalette();
    const line = item.conclusion || item.description;
    return (
        <View testID={`deck-item-${item.id}`} style={{ borderTopWidth: first ? 0 : 1, borderTopColor: c.line, paddingVertical: 4 }}>
            <Pressable testID={`deck-read-${item.id}`} accessibilityRole="button" accessibilityLabel={item.name} onPress={onRead} style={{ borderRadius: 12, marginHorizontal: -10, paddingHorizontal: 10, paddingTop: 10, paddingBottom: 6, gap: 3 }}>
                <Kicker item={item} />
                <Text numberOfLines={2} style={{ fontSize: 17, lineHeight: 26, color: c.ink, ...serif }}>{item.name}</Text>
                {line ? <Text numberOfLines={2} style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{line}</Text> : null}
            </Pressable>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, lineHeight: 18, color: c.mute, fontVariant: ['tabular-nums'] }}>{byline(item)}</Text>
                <Small testID={`deck-ask-${item.id}`} icon="sparkles-outline" label={t('lmc.hub.ask')} busy={asking} onPress={onAsk} />
                <Small testID={`deck-follow-${item.id}`} icon="paper-plane-outline" label={t('lmc.hub.followUp')} onPress={onFollow} />
                <Small testID={`deck-pin-toggle-${item.id}`} icon={item.executivePinned ? 'bookmark' : 'bookmark-outline'} label={item.executivePinned ? t('lmc.hub.unpinDesk') : t('lmc.hub.pinDesk')} onPress={() => void toggleDeskPin(item)} />
            </View>
        </View>
    );
}

function Small({ icon, label, onPress, disabled = false, busy = false, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; disabled?: boolean; busy?: boolean; testID: string }) {
    const c = useLoungePalette();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} tooltip={label} accessibilityState={{ disabled: disabled || busy, busy }} disabled={disabled || busy} onPress={onPress} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.3 : busy ? 0.5 : 1 }}>
            <Ionicons name={icon} size={16} color={c.sub} />
        </Pressable>
    );
}
