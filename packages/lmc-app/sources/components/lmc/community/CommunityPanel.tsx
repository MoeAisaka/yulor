import * as React from 'react';
import { ActivityIndicator, ScrollView, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { usePaneMotion } from '@/hooks/usePaneMotion';
import { Modal } from '@/modal';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { showToast } from '../Toast';
import {
    FEEDBACK_CATEGORIES,
    applyOptimisticVote,
    fetchFeedbackList,
    refreshOpenFeedbackCountIfWatched,
    setOpenFeedbackCount,
    toggleFeedbackVote,
    type CommunityBoard,
    type FeedbackCategory,
    type FeedbackItemView,
    type FeedbackListQuery,
    type FeedbackListResponse,
    type FeedbackSort,
    type FeedbackStatus,
} from '@/sync/apiFeedback';
import { useCommunityFeatures } from '@/sync/useMemberHonors';
import { FEEDBACK_WIDE_BREAKPOINT, FeedbackCard, FeedbackComposer, FeedbackDetail } from '../FeedbackPanel';
import { SettingsSegmentedControl } from '../settings/settingsPrimitives';
import { COMMUNITY_LAYOUT, CommunityFeedHeader, CommunitySortControl, TopicChip, type CommunitySortOption } from './CommunityChrome';
import { communityCopy, type CommunityCopy } from './communityCopy';
import { PlazaCard, PlazaComposer, PlazaDetail, pinnedFirst } from './PlazaBoard';

/** Post types an admin has left on, chat first. A server that predates the plaza flag has no chat posts. */
export function enabledCommunityBoards(config: { communityPlazaEnabled?: boolean; feedbackBoardEnabled?: boolean }): CommunityBoard[] {
    return [...(config.communityPlazaEnabled === true ? ['plaza' as const] : []), ...(config.feedbackBoardEnabled !== false ? ['feedback' as const] : [])];
}

export type CommunitySegment = 'all' | 'plaza' | 'feedback' | 'featured' | 'mine';

/** The feed's segments for the enabled post types, in display order. */
export function communitySegments(boards: readonly CommunityBoard[]): CommunitySegment[] {
    const plaza = boards.includes('plaza');
    const feedback = boards.includes('feedback');
    return [...(plaza && feedback ? ['all' as const] : []), ...(plaza ? ['plaza' as const] : []), ...(feedback ? ['feedback' as const] : []), ...(plaza ? ['featured' as const] : []), 'mine'];
}

/** What a segment asks the server for. Status and category only narrow product feedback. */
export function communityFeedQuery(segment: CommunitySegment, boards: readonly CommunityBoard[], extra: { status: FeedbackStatus | null; category: FeedbackCategory | null; sort: FeedbackSort; q: string }): FeedbackListQuery {
    const base = { sort: extra.sort, q: extra.q };
    const every = boards.length > 1 ? ('all' as const) : boards[0] ?? 'feedback';
    if (segment === 'plaza') return { ...base, board: 'plaza' };
    if (segment === 'featured') return { ...base, board: 'plaza', featured: true };
    if (segment === 'feedback') return { ...base, board: 'feedback', status: extra.status, category: extra.category };
    if (segment === 'mine') return { ...base, board: every, mine: true };
    return { ...base, board: every };
}

/** How deep each view lies on a narrow screen: opening goes right, going back comes from the left. */
const STACK = ['list', 'detail', 'compose', 'edit'] as const;

const boardOf = (item: FeedbackItemView): CommunityBoard => (item.board === 'plaza' ? 'plaza' : 'feedback');
const STATUS_CHIPS: ReadonlyArray<FeedbackStatus | null> = [null, 'open', 'confirmed', 'planned', 'resolved'];

type Pane = { view: 'list' } | { view: 'detail' } | { view: 'compose'; type: CommunityBoard } | { view: 'edit'; item: FeedbackItemView };

/** The post form: one type switch over the chat form and the feedback form. Editing keeps the post's type. */
function CommunityComposer({ boards, type, onType, editing, copy, onCreated, onSaved, onStale, onCancel }: {
    boards: readonly CommunityBoard[];
    type: CommunityBoard;
    onType: (type: CommunityBoard) => void;
    editing: FeedbackItemView | null;
    copy: CommunityCopy;
    onCreated: (item: FeedbackItemView) => void;
    onSaved: (item: FeedbackItemView) => void;
    onStale: () => void;
    onCancel: () => void;
}) {
    const label: Record<CommunityBoard, string> = { plaza: copy.typePlaza, feedback: copy.typeFeedback };
    return (
        <View testID="community-composer" style={{ flex: 1, minHeight: 0 }}>
            {!editing && boards.length > 1 ? (
                <View accessibilityLabel={copy.postType} style={{ flexDirection: 'row', paddingHorizontal: 16, paddingTop: 12 }}>
                    <SettingsSegmentedControl
                        testID="community-compose-type"
                        testIDPrefix="community-compose-type"
                        value={type}
                        onChange={onType}
                        options={boards.map((value) => ({ value, label: label[value], icon: value === 'plaza' ? ('chatbubbles-outline' as const) : ('chatbox-ellipses-outline' as const) }))}
                    />
                </View>
            ) : null}
            {type === 'plaza' ? (
                <PlazaComposer key={editing ? `edit:${editing.id}` : 'new'} editing={editing} onDone={(item, created) => (created ? onCreated(item) : onSaved(item))} onCancel={onCancel} copy={copy} />
            ) : (
                <FeedbackComposer key={editing ? `edit:${editing.id}` : 'new'} editing={editing} onCreated={onCreated} onSaved={onSaved} onStale={onStale} onCancel={onCancel} />
            )}
        </View>
    );
}

/**
 * Yulor Community: one feed holding two kinds of post, everyday chat and product feedback.
 * Segments narrow the feed; a post opens beside it (or over it on a narrow screen).
 */
export function CommunityPanel({
    initialSegment,
    initialItemId,
}: {
    initialSegment?: CommunitySegment;
    initialItemId?: string;
}) {
    const { theme } = useUnistyles();
    const copy = communityCopy();
    const flags = useCommunityFeatures();
    const boards = React.useMemo(() => enabledCommunityBoards(flags), [flags]);
    const segments = communitySegments(boards);
    const { width: windowWidth } = useWindowDimensions();
    const [measured, setMeasured] = React.useState<number | null>(null);
    const wide = (measured ?? windowWidth) >= FEEDBACK_WIDE_BREAKPOINT;
    const [picked, setPicked] = React.useState<CommunitySegment | null>(initialSegment ?? null);
    const segment = picked && segments.includes(picked) ? picked : segments[0];
    const [status, setStatus] = React.useState<FeedbackStatus | null>(null);
    const [category, setCategory] = React.useState<FeedbackCategory | null>(null);
    const [sort, setSort] = React.useState<FeedbackSort>('newest');
    const [search, setSearch] = React.useState('');
    const [query, setQuery] = React.useState('');
    const [data, setData] = React.useState<FeedbackListResponse | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [failed, setFailed] = React.useState(false);
    const [nonce, setNonce] = React.useState(0);
    const [selectedId, setSelectedId] = React.useState<string | null>(null);
    const [pane, setPane] = React.useState<Pane>({ view: 'list' });
    const pendingInitialItemIdRef = React.useRef<string | null>(initialItemId ?? null);
    const boardKey = boards.join('|');

    React.useEffect(() => {
        const timer = setTimeout(() => setQuery(search), 250);
        return () => clearTimeout(timer);
    }, [search]);

    React.useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setFailed(false);
        fetchFeedbackList(communityFeedQuery(segment, boardKey.split('|') as CommunityBoard[], { status, category, sort, q: query }))
            .then(async (result) => {
                if (cancelled) return;
                setData(result);
                // Keep the manager badge in step with what the feed just showed.
                setOpenFeedbackCount(result.viewer.canManage ? result.counts.open : 0);
                const targetId = pendingInitialItemIdRef.current;
                if (!targetId) return;
                if (result.items.some((row) => row.id === targetId)) {
                    pendingInitialItemIdRef.current = null;
                    setSelectedId(targetId);
                    setPane({ view: 'detail' });
                    return;
                }
                // Older posts outside the first page can still be found directly by id via server search.
                try {
                    const lookup = await fetchFeedbackList({ board: 'all', q: targetId, sort: 'newest' });
                    if (cancelled || pendingInitialItemIdRef.current !== targetId) return;
                    pendingInitialItemIdRef.current = null;
                    const found = lookup.items.find((row) => row.id === targetId);
                    if (found) {
                        setData((prev) => (prev
                            ? { ...prev, items: [found, ...prev.items.filter((row) => row.id !== found.id)] }
                            : prev));
                        setSelectedId(found.id);
                        setPane({ view: 'detail' });
                    } else {
                        const zh = isChineseLanguage(getCurrentLanguage());
                        showToast(zh ? '该内容已删除或暂不可见' : 'This post is no longer available', 'info');
                    }
                } catch {
                    if (cancelled || pendingInitialItemIdRef.current !== targetId) return;
                    pendingInitialItemIdRef.current = null;
                    const zh = isChineseLanguage(getCurrentLanguage());
                    showToast(zh ? '内容加载失败，请稍后重试' : 'Could not load this post. Please try again.', 'error');
                }
            })
            .catch(() => { if (!cancelled) setFailed(true); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [segment, boardKey, status, category, sort, query, nonce]);

    const items = React.useMemo(() => pinnedFirst(data?.items ?? []), [data]);
    const selected = items.find((item) => item.id === selectedId) ?? null;
    const canManage = data?.viewer.canManage === true;
    const reload = React.useCallback(() => setNonce((n) => n + 1), []);
    const replace = React.useCallback((next: FeedbackItemView) => {
        setData((prev) => (prev ? { ...prev, items: prev.items.map((item) => (item.id === next.id ? next : item)) } : prev));
    }, []);
    const vote = React.useCallback(async (item: FeedbackItemView) => {
        replace(applyOptimisticVote(item));
        try {
            const result = await toggleFeedbackVote(item.id);
            setData((prev) => (prev ? { ...prev, items: prev.items.map((row) => (row.id === result.id ? { ...row, votedByMe: result.votedByMe, voteCount: result.voteCount } : row)) } : prev));
        } catch (error) {
            replace(item);
            Modal.alert(communityCopy().actionFailed, error instanceof Error && error.message ? error.message : undefined);
        }
    }, [replace]);
    const clearPendingDeepLink = React.useCallback(() => {
        pendingInitialItemIdRef.current = null;
    }, []);
    const select = React.useCallback((id: string) => {
        clearPendingDeepLink();
        setSelectedId(id);
        setPane({ view: 'detail' });
    }, [clearPendingDeepLink]);
    const handleSegmentChange = React.useCallback((next: CommunitySegment) => {
        clearPendingDeepLink();
        setPicked(next);
    }, [clearPendingDeepLink]);
    const handleStatusChange = React.useCallback((next: FeedbackStatus | null) => {
        clearPendingDeepLink();
        setStatus(next);
    }, [clearPendingDeepLink]);
    const handleCategoryChange = React.useCallback((next: FeedbackCategory | null) => {
        clearPendingDeepLink();
        setCategory(next);
    }, [clearPendingDeepLink]);
    const handleSortChange = React.useCallback((next: FeedbackSort) => {
        clearPendingDeepLink();
        setSort(next);
    }, [clearPendingDeepLink]);
    const handleSearchChange = React.useCallback((next: string) => {
        clearPendingDeepLink();
        setSearch(next);
    }, [clearPendingDeepLink]);
    const onCreated = (item: FeedbackItemView) => {
        clearPendingDeepLink();
        setData((prev) => (prev ? { ...prev, items: [item, ...prev.items.filter((row) => row.id !== item.id)] } : prev));
        setSelectedId(item.id);
        setPane({ view: 'detail' });
        refreshOpenFeedbackCountIfWatched();
    };
    const onSaved = (item: FeedbackItemView) => {
        replace(item);
        setSelectedId(item.id);
        setPane({ view: 'detail' });
    };
    const onDeleted = (id: string) => {
        setData((prev) => (prev ? { ...prev, items: prev.items.filter((row) => row.id !== id) } : prev));
        setSelectedId(null);
        setPane({ view: 'list' });
        reload();
    };
    const startEdit = (item: FeedbackItemView) => {
        clearPendingDeepLink();
        setPane({ view: 'edit', item });
    };
    const compose = () => {
        clearPendingDeepLink();
        setPane({ view: 'compose', type: segment === 'feedback' || !boards.includes('plaza') ? 'feedback' : 'plaza' });
    };
    const onLayout = (event: LayoutChangeEvent) => {
        const next = Math.round(event.nativeEvent.layout.width);
        if (next > 0) setMeasured(next);
    };

    const segmentLabel: Record<CommunitySegment, string> = { all: copy.segAll, plaza: copy.typePlaza, feedback: copy.typeFeedback, featured: copy.filterFeatured, mine: copy.filterMine };
    const statusLabel = (value: FeedbackStatus | null) => (
        value === null
            ? copy.statusAll
            : value === 'open'
                ? copy.statusOpen
                : value === 'confirmed'
                    ? copy.statusConfirmed
                    : value === 'planned'
                        ? copy.statusPlanned
                        : copy.statusResolved
    );
    const sorts: Array<CommunitySortOption<FeedbackSort>> = [
        { key: 'newest', label: copy.sortNewest, icon: 'time-outline' },
        { key: 'votes', label: copy.sortVotes, icon: 'flame-outline' },
        { key: 'updated', label: copy.sortUpdated, icon: 'pulse-outline' },
    ];
    const filtered = segment !== segments[0] || status !== null || category !== null || query.trim().length > 0;

    const header = (
        <CommunityFeedHeader
            testID="community-header"
            search={{ testID: 'community-search', value: search, onChange: handleSearchChange, placeholder: copy.search }}
            cta={{ testID: 'community-compose', icon: 'create-outline', label: copy.newPost, onPress: compose }}
            segments={(
                <SettingsSegmentedControl
                    testID="community-segments"
                    testIDPrefix="community-segment"
                    role="tab"
                    value={segment}
                    onChange={handleSegmentChange}
                    options={segments.map((value) => ({ value, label: segmentLabel[value] }))}
                />
            )}
            sort={<CommunitySortControl testID="community-sort" value={sort} options={sorts} onChange={handleSortChange} />}
            strip={segment === 'feedback' ? (
                <>
                    {STATUS_CHIPS.map((value) => (
                        <TopicChip key={value ?? 'any'} testID={`community-status-${value ?? 'any'}`} label={statusLabel(value)} active={status === value} onPress={() => handleStatusChange(value)} />
                    ))}
                    <View style={{ width: 1, height: 16, backgroundColor: theme.colors.divider, marginHorizontal: 2 }} />
                    {FEEDBACK_CATEGORIES.map((value) => (
                        <TopicChip key={value} testID={`community-category-${value}`} label={copy.categories[value]} active={category === value} onPress={() => handleCategoryChange(category === value ? null : value)} />
                    ))}
                </>
            ) : undefined}
        />
    );

    const note = { fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, textAlign: 'center' as const, ...Typography.default() };
    const list = loading && !data ? (
        <View style={COMMUNITY_LAYOUT.placeholder}><ActivityIndicator color={theme.colors.textSecondary} /></View>
    ) : failed && !data ? (
        <View style={COMMUNITY_LAYOUT.placeholder}>
            <Text style={note}>{copy.loadFailed}</Text>
            <Pressable testID="community-retry" accessibilityRole="button" accessibilityLabel={copy.retry} onPress={reload} style={{ minHeight: 30, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.divider, justifyContent: 'center' }}>
                <Text style={{ ...note, color: theme.colors.text }}>{copy.retry}</Text>
            </Pressable>
        </View>
    ) : items.length === 0 ? (
        <View style={COMMUNITY_LAYOUT.placeholder}><Text testID="community-empty" style={note}>{filtered ? copy.emptyFiltered : copy.feedEmpty}</Text></View>
    ) : (
        <ScrollView testID="community-list" style={{ flex: 1, minHeight: 0 }} contentContainerStyle={COMMUNITY_LAYOUT.listContent}>
            {items.map((item) => (boardOf(item) === 'plaza'
                ? <PlazaCard key={item.id} item={item} selected={wide && item.id === selectedId} onSelect={select} onVote={vote} copy={copy} />
                : <FeedbackCard key={item.id} item={item} selected={wide && item.id === selectedId} onSelect={select} onVote={vote} boardLabel={copy.typeFeedback} />))}
        </ScrollView>
    );

    const back = () => setPane(selected ? { view: 'detail' } : { view: 'list' });
    const side = pane.view === 'compose' || pane.view === 'edit' ? (
        <CommunityComposer
            boards={boards}
            type={pane.view === 'edit' ? boardOf(pane.item) : pane.type}
            onType={(type) => setPane({ view: 'compose', type })}
            editing={pane.view === 'edit' ? pane.item : null}
            copy={copy}
            onCreated={onCreated}
            onSaved={onSaved}
            onStale={reload}
            onCancel={back}
        />
    ) : selected ? (boardOf(selected) === 'plaza'
        ? <PlazaDetail key={selected.id} item={selected} canManage={canManage} onVote={vote} onEdit={startEdit} onUpdated={replace} onDeleted={onDeleted} copy={copy} />
        : <FeedbackDetail key={selected.id} item={selected} viewerAccountId={data?.viewer.accountId ?? null} canManage={canManage} onVote={vote} onEdit={startEdit} onUpdated={replace} onDeleted={onDeleted} onStale={reload} />
    ) : null;

    const stacked = side ? pane.view : 'list';
    const stackMotion = usePaneMotion(stacked, STACK);
    const splitKey = pane.view === 'compose' || pane.view === 'edit' ? pane.view : selected ? `item:${selected.id}` : 'empty';
    const splitMotion = usePaneMotion(splitKey);

    if (wide) {
        return (
            <View testID="community-panel" style={{ flex: 1, minHeight: 0 }} onLayout={onLayout}>
                {header}
                <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
                    <View style={[COMMUNITY_LAYOUT.listPane, { borderRightColor: theme.colors.divider }]}>{list}</View>
                    <View key={splitKey} testID="community-split-panel" {...splitMotion} style={{ flex: 1, minWidth: 0 }}>
                        {side ?? (
                            <View style={COMMUNITY_LAYOUT.placeholder}>
                                <Ionicons name="chatbubbles-outline" size={28} color={theme.colors.textSecondary} />
                                <Text style={note}>{copy.selectHint}</Text>
                            </View>
                        )}
                    </View>
                </View>
            </View>
        );
    }
    return (
        <View testID="community-panel" style={{ flex: 1, minHeight: 0 }} onLayout={onLayout}>
            {stacked !== 'list' ? (
                <View key={stacked} testID="community-stack-panel" {...stackMotion} style={{ flex: 1, minHeight: 0 }}>
                    <View style={[COMMUNITY_LAYOUT.backBar, { borderBottomColor: theme.colors.divider }]}>
                        <Pressable testID="community-back" accessibilityRole="button" accessibilityLabel={copy.back} onPress={() => setPane({ view: 'list' })} style={[COMMUNITY_LAYOUT.backButton, { borderRadius: 8 }]}>
                            <Ionicons name="chevron-back" size={18} color={theme.colors.text} />
                            <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default() }}>{copy.back}</Text>
                        </Pressable>
                    </View>
                    {side}
                </View>
            ) : (
                <View key="list" testID="community-stack-panel" {...stackMotion} style={{ flex: 1, minHeight: 0 }}>
                    {header}
                    {list}
                </View>
            )}
        </View>
    );
}
