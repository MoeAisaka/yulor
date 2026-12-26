/** The team's shared knowledge as a band of the Reading Room: the leading entries first, the rest on request. */
import * as React from 'react';
import { ActivityIndicator, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { SHARED_KNOWLEDGE_LIMITS, fetchBriefingKnowledge, type SharedKnowledgeItem, type SharedKnowledgeOverview, type SharedKnowledgeQueryResult, type SharedKnowledgeUnitType } from '@/sync/apiBriefings';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { CardGlow } from './LoungeSections';
import { LoungeButton, SectionHeading } from './loungeControls';
import { Reveal, play } from './loungeMotion';
import { serif, useLoungePalette, webData, webStyle } from './loungeTheme';
import { importancePercent, isUnreachable, typeChoices, unitTypeLabel, withAnswer } from './sharedKnowledge';

/** Typing pauses this long before a search goes out; the server allows sixty in a quarter of an hour. */
const SEARCH_DELAY_MS = 400;
/** What the overview brings along, asked for again on a refresh. */
const FEATURED = 8;

export const KnowledgeCrystalsSection = React.memo(function KnowledgeCrystalsSection({ knowledge, width, canManage, onOpen, onGone }: {
    knowledge: SharedKnowledgeOverview;
    width: number;
    canManage: boolean;
    onOpen: (item: SharedKnowledgeItem) => void;
    /** The server no longer has a knowledge space. */
    onGone: () => void;
}) {
    const c = useLoungePalette();
    const [query, setQuery] = React.useState('');
    const [type, setType] = React.useState<SharedKnowledgeUnitType | null>(null);
    const [expanded, setExpanded] = React.useState(false);
    /** What answers have added to the overview, for as long as that overview is the current one. */
    const [newer, setNewer] = React.useState<{ over: SharedKnowledgeOverview; base: SharedKnowledgeOverview } | null>(null);
    const [result, setResult] = React.useState<{ key: string; answer: SharedKnowledgeQueryResult } | null>(null);
    const [failure, setFailure] = React.useState<{ key: string; limited: boolean } | null>(null);
    const [loading, setLoading] = React.useState<'search' | 'refresh' | null>(null);
    const answers = React.useRef(new Map<string, SharedKnowledgeQueryResult>());
    const request = React.useRef<AbortController | null>(null);
    /** Set by a choice rather than typing: that search does not wait for the pause. */
    const hurry = React.useRef(false);
    // Once the band is sifted its cards have been seen: they move together instead of rising again.
    const sifted = React.useRef(false);
    const gridRef = React.useRef<View>(null);

    const base = newer?.over === knowledge ? newer.base : knowledge;
    const topic = query.trim();
    const idle = topic === '' && type === null && !expanded;
    const key = idle ? '' : `${type ?? 'all'}\n${topic}`;

    const cancel = () => { request.current?.abort(); request.current = null; setLoading(null); };
    const load = (refresh: boolean) => {
        request.current?.abort();
        const mine = new AbortController();
        request.current = mine;
        setLoading(refresh ? 'refresh' : 'search');
        setFailure(null);
        fetchBriefingKnowledge({ q: topic, ...(type ? { unitType: type } : {}), limit: idle ? FEATURED : SHARED_KNOWLEDGE_LIMITS.items, refresh: refresh && canManage }, mine.signal).then(
            (answer) => {
                // A later question has taken over, whatever order the answers come back in.
                if (request.current !== mine) return;
                request.current = null;
                setLoading(null);
                if (!answer.enabled) { onGone(); return; }
                if (refresh) answers.current.clear();
                if (answers.current.size > 30) answers.current.clear();
                if (!idle && !answer.degraded) answers.current.set(key, answer);
                setNewer({ over: knowledge, base: withAnswer(base, answer, topic === '' && type === null ? answer.items.slice(0, FEATURED) : null) });
                if (!idle) setResult({ key, answer });
            },
            (error: { status?: number }) => {
                if (request.current !== mine) return;
                request.current = null;
                setLoading(null);
                setFailure({ key, limited: error?.status === 429 });
            },
        );
    };
    React.useEffect(() => {
        const delay = hurry.current ? 0 : SEARCH_DELAY_MS;
        hurry.current = false;
        cancel();
        setFailure(null);
        if (idle) return;
        const known = answers.current.get(key);
        if (known) { setResult({ key, answer: known }); return; }
        setLoading('search');
        const timer = setTimeout(() => load(false), delay);
        return () => clearTimeout(timer);
    }, [key, idle]);
    // A newer overview makes the answers kept so far suspect.
    React.useEffect(() => { answers.current.clear(); }, [knowledge]);
    React.useEffect(() => () => { request.current?.abort(); request.current = null; }, []);

    const current = !idle && result?.key === key ? result.answer : null;
    const failed = failure?.key === key ? failure : null;
    // Until an answer is in, what was there stays and is only dimmed.
    const items = idle ? base.featured : (current ?? result?.answer)?.items ?? base.featured;
    const waiting = !idle && !current && !failed;
    const unreachable = !failed && (idle ? isUnreachable(base) || (base.degraded && base.featured.length === 0) : current !== null && isUnreachable(current));
    const shown = unreachable || (failed && !idle) ? [] : items;
    const order = shown.map((item) => item.id).join(' ');
    const seen = React.useRef(order);
    React.useLayoutEffect(() => {
        if (seen.current !== order) play(gridRef.current, 'sift');
        seen.current = order;
    }, [order]);

    const change = (apply: () => void) => { hurry.current = true; sifted.current = true; apply(); };
    const columns = width >= 700 ? 2 : 1;
    const gap = 20;
    const now = Date.now();
    const narrow = width < 620;
    const none = idle && base.totalCount === 0;
    const busy = loading === 'refresh';

    return (
        <View testID="lounge-knowledge" style={{ gap: 24 }}>
            <Reveal><SectionHeading title={t('lmc.crystals.title')} aside={(
                <View style={{ maxWidth: '100%', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 6 }}>
                    {base.degraded && base.totalCount > 0 ? (
                        <View testID="knowledge-stale" accessible accessibilityLabel={t('lmc.crystals.staleHint')} {...webData({ title: t('lmc.crystals.staleHint') })} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 12, borderWidth: 1, borderColor: c.line, paddingHorizontal: 10, paddingVertical: 2 }}>
                            <Ionicons name="cloud-offline-outline" size={12} color={c.sub} />
                            <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{t('lmc.crystals.stale')}</Text>
                        </View>
                    ) : null}
                    {base.totalCount > 0 ? <Text testID="knowledge-meta" style={{ flexShrink: 1, fontSize: 13, lineHeight: 20, color: c.mute }}>{[t('lmc.crystals.total', { count: base.totalCount }), base.updatedAt ? t('lmc.crystals.updated', { when: formatRelativeShort(base.updatedAt, now) }) : null].filter(Boolean).join(' · ')}</Text> : null}
                    {canManage ? <LoungeButton testID="knowledge-refresh" kind="outline" size={34} icon="refresh-outline" label={t('lmc.crystals.refresh')} busy={busy} disabled={loading === 'search'} onPress={() => { sifted.current = true; load(true); }} style={{ paddingHorizontal: 14 }} /> : null}
                </View>
            )} /></Reveal>
            {none ? null : (
                <View style={{ flexDirection: narrow ? 'column' : 'row', alignItems: narrow ? 'stretch' : 'flex-start', gap: narrow ? 14 : 24 }}>
                    <View accessibilityRole="radiogroup" accessibilityLabel={t('lmc.crystals.title')} style={{ flex: narrow ? undefined : 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <TypePill id="all" label={t('lmc.crystals.all')} count={null} active={type === null} onPress={() => change(() => setType(null))} />
                        {typeChoices(base.unitTypes, type).map((entry) => <TypePill key={entry.id} id={entry.id} label={unitTypeLabel(entry.id)} count={entry.count} active={type === entry.id} onPress={() => change(() => setType(entry.id))} />)}
                    </View>
                    <View style={{ height: 40, width: narrow ? undefined : 260, flexShrink: 0, borderRadius: 20, paddingLeft: 15, paddingRight: 4, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderColor: c.line, backgroundColor: c.paper }}>
                        <Ionicons name="search-outline" size={15} color={c.mute} />
                        <TextInput testID="knowledge-search" value={query} onChangeText={(value) => { sifted.current = true; setQuery(value); }} maxLength={SHARED_KNOWLEDGE_LIMITS.query} returnKeyType="search"
                            placeholder={t('lmc.crystals.search')} accessibilityLabel={t('lmc.crystals.search')} placeholderTextColor={c.mute}
                            style={[{ flex: 1, minWidth: 0, height: 36, fontSize: 14, color: c.ink, ...Typography.default() }, webStyle({ outlineStyle: 'none' })]} />
                        <View style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
                            {waiting ? <ActivityIndicator testID="knowledge-searching" size="small" color={c.sub} /> : query ? (
                                <Pressable testID="knowledge-clear" accessibilityRole="button" accessibilityLabel={t('lmc.crystals.clear')} onPress={() => change(() => setQuery(''))} hitSlop={6} style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }}>
                                    <Ionicons name="close" size={15} color={c.sub} />
                                </Pressable>
                            ) : null}
                        </View>
                    </View>
                </View>
            )}
            {failed ? (
                <View testID="knowledge-failed" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                    <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{failed.limited ? t('lmc.liaison.errRate') : t('lmc.crystals.failed')}</Text>
                    <LoungeButton testID="knowledge-retry" kind="outline" size={34} label={t('common.retry')} onPress={() => load(false)} />
                </View>
            ) : null}
            {unreachable ? (
                <View testID="knowledge-unreachable" style={{ alignItems: 'center', gap: 8, paddingVertical: 44, paddingHorizontal: 20 }}>
                    <Text style={{ fontSize: 20, lineHeight: 28, color: c.ink, textAlign: 'center', ...serif }}>{t('lmc.crystals.unreachable')}</Text>
                    <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub, textAlign: 'center' }}>{t('lmc.crystals.unreachableHint')}</Text>
                    <LoungeButton testID="knowledge-retry" kind="outline" size={36} label={t('common.retry')} busy={loading !== null} onPress={() => load(true)} style={{ marginTop: 8 }} />
                </View>
            ) : null}
            {none && !unreachable && !failed ? <Text testID="knowledge-empty" style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{t('lmc.crystals.empty')}</Text> : null}
            {current && !unreachable && current.matchedCount === 0 ? <Text testID="knowledge-no-match" accessibilityLiveRegion="polite" style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{t('lmc.crystals.noMatch')}</Text> : null}
            {current && current.matchedCount > 0 && (topic || type) ? <Text testID="knowledge-matched" accessibilityLiveRegion="polite" style={{ fontSize: 13, lineHeight: 20, color: c.mute, marginBottom: -8 }}>{t('lmc.crystals.matched', { count: current.matchedCount })}</Text> : null}
            {shown.length > 0 ? (
                <View ref={gridRef} testID="knowledge-grid" style={{ flexDirection: 'row', flexWrap: 'wrap', gap, opacity: waiting || busy ? 0.55 : 1 }}>
                    {shown.map((item, index) => (
                        <Reveal key={item.id} order={index % columns} still={sifted.current} style={{ width: Math.floor((width - gap * (columns - 1)) / columns) }}>
                            <CrystalCard item={item} now={now} onPress={() => onOpen(item)} />
                        </Reveal>
                    ))}
                </View>
            ) : null}
            {current && current.matchedCount > current.items.length ? <Text testID="knowledge-first-only" style={{ fontSize: 13, lineHeight: 20, color: c.mute, textAlign: 'center' }}>{t('lmc.crystals.firstOnly', { shown: current.items.length, total: current.matchedCount })}</Text> : null}
            {topic === '' && type === null && !unreachable && (expanded || base.totalCount > base.featured.length) ? (
                <LoungeButton testID="knowledge-view-all" kind="outline" label={expanded ? t('lmc.crystals.collapse') : t('lmc.crystals.viewAll', { count: base.totalCount })} onPress={() => change(() => setExpanded(!expanded))} style={{ alignSelf: 'center' }} />
            ) : null}
        </View>
    );
});

function TypePill({ id, label, count, active, onPress }: { id: string; label: string; count: number | null; active: boolean; onPress: () => void }) {
    const c = useLoungePalette();
    return (
        <Pressable testID={`knowledge-type-${id}`} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: active }} aria-checked={active} onPress={onPress} {...webData({ lmcLoungePress: 'true' })}
            style={({ pressed }) => ({ minHeight: 34, borderRadius: 17, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: active ? c.ink : c.line, backgroundColor: active ? c.ink : 'transparent', opacity: pressed ? 0.75 : 1 })}>
            <Text style={{ fontSize: 13, lineHeight: 18, color: active ? c.canvas : c.sub }}>{label}</Text>
            {count === null ? null : <Text style={{ fontSize: 12, lineHeight: 18, color: active ? c.canvas : c.mute, fontVariant: ['tabular-nums'] }}>{count}</Text>}
        </Pressable>
    );
}

export function UnitTypeTag({ label }: { label: string }) {
    const c = useLoungePalette();
    return (
        <View style={{ flexShrink: 0, borderRadius: 11, paddingHorizontal: 10, paddingVertical: 2, backgroundColor: c.soft }}>
            <Text style={{ fontSize: 12, lineHeight: 18, color: c.ink, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
}

function CrystalCard({ item, now, onPress }: { item: SharedKnowledgeItem; now: number; onPress: () => void }) {
    const c = useLoungePalette();
    const at = item.updatedAt ?? item.createdAt;
    return (
        <Pressable interaction="none" testID={`knowledge-card-${item.id}`} accessibilityRole="button" accessibilityLabel={item.title} onPress={onPress} {...webData({ lmcLoungePress: 'true', lmcLoungeCard: 'true' })}
            style={{ flexGrow: 1, borderRadius: 14, padding: 22, gap: 12, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line }}>
            <CardGlow />
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <UnitTypeTag label={unitTypeLabel(item.unitType)} />
                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.mute, fontVariant: ['tabular-nums'] }}>{t('lmc.crystals.importance', { percent: importancePercent(item.importance) })}</Text>
            </View>
            <View style={{ gap: 6, flexGrow: 1 }}>
                <Text numberOfLines={2} style={{ fontSize: 19, lineHeight: 28, color: c.ink, ...serif }}>{item.title}</Text>
                {item.summary && item.summary !== item.title ? <Text numberOfLines={3} style={{ fontSize: 14, lineHeight: 23, color: c.sub }}>{item.summary}</Text> : null}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: c.line }}>
                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.mute }}>{at ? formatRelativeShort(at, now) : ''}</Text>
                <View style={{ flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 13, lineHeight: 20, color: c.ink }}>{t('lmc.crystals.readMore')}</Text>
                    <View {...webData({ lmcLoungeNudge: 'right' })}><Ionicons name="arrow-forward" size={13} color={c.ink} /></View>
                </View>
            </View>
        </Pressable>
    );
}
