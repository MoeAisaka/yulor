import * as React from 'react';
import { MemberIdentityChip } from './honors/MemberIdentityChip';
import { CommunityAuthorHero, CommunityCommentThread } from './community/CommunityIdentity';
import { CommunityMarkdown } from './community/CommunityMarkdown';
import { stripMarkdownExcerpt } from './community/communityMarkdownExcerpt';
import { communityCopy } from './community/communityCopy';
import { COMMUNITY_LAYOUT, CommunityCard, CommunityHeader, CommunitySortControl, CommunityVotePill, useFeedbackAttachmentUrl } from './community/CommunityChrome';

export { useFeedbackAttachmentUrl };
import { useMemberHonor } from '@/sync/useMemberHonors';
import { ActivityIndicator, Image, Modal as RNModal, Platform, ScrollView, TextInput, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { openImagePreview } from '@/components/ImagePreviewModal';
import { Modal } from '@/modal';
import { getCurrentLanguage, t } from '@/text';
import { lmcElevation, uiTones } from '@/components/ui/tokens';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { useTactilePop } from '@/hooks/useTactilePop';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { getSessionListSortCopy } from '@/utils/lmc/sessionListSort';
import { lmcColors } from './lmcColors';
import { clearFeedbackDraft, hasFeedbackDraft, loadFeedbackDraft, saveFeedbackDraft, subscribeFeedbackDraft, type FeedbackDraftImage } from '@/utils/lmc/feedbackDraft';
import { lmcPopoverRowSelected, lmcPopoverSurface, lmcSurfaceBorder } from './elevation';
import { popoverMotionDataSet, usePopoverPresence } from './PopoverPresence';
import {
    FEEDBACK_CATEGORIES,
    FEEDBACK_IMAGE_TYPES,
    FEEDBACK_MAX_IMAGES,
    FEEDBACK_STATUSES,
    FEEDBACK_TITLE_MAX,
    FEEDBACK_DESCRIPTION_MAX,
    FEEDBACK_COMMENT_MAX,
    FEEDBACK_ADMIN_NOTE_MAX,
    FEEDBACK_VERSION_RE,
    addFeedbackComment,
    applyOptimisticVote,
    buildFeedbackEnvSnapshot,
    createFeedback,
    deleteFeedback,
    feedbackStatusTone,
    fetchFeedbackAttachmentBlobUrl,
    fetchFeedbackList,
    formatFeedbackEnv,
    refreshOpenFeedbackCount,
    refreshOpenFeedbackCountIfWatched,
    setOpenFeedbackCount,
    isFeedbackTitleValid,
    revokeFeedbackAttachmentBlobUrl,
    stripDataUrlPrefix,
    toggleFeedbackVote,
    triageFeedback,
    updateFeedback,
    validateFeedbackImage,
    type FeedbackAttachmentView,
    type FeedbackCategory,
    type FeedbackImageType,
    type FeedbackItemView,
    type FeedbackListResponse,
    type FeedbackStatus,
} from '@/sync/apiFeedback';
import { useImagePaste } from './useImagePaste';

/** Desktop dual pane from this width; below it list / detail / composer stack. */
export const FEEDBACK_WIDE_BREAKPOINT = 820;

export const FEEDBACK_FILTERS = ['all', 'open', 'confirmed', 'planned', 'resolved', 'mine'] as const;
export type FeedbackFilter = (typeof FEEDBACK_FILTERS)[number];

export const FEEDBACK_SORTS = ['newest', 'votes'] as const;
export type FeedbackSort = (typeof FEEDBACK_SORTS)[number];

const SORT_MENU_WIDTH = 196;
const SORT_MENU_EXIT_MS = 135;

export function feedbackFilterQuery(filter: FeedbackFilter): { status?: FeedbackStatus; mine?: boolean } {
    if (filter === 'mine') return { mine: true };
    if (filter === 'all') return {};
    return { status: filter };
}

const FILTER_LABEL: Record<FeedbackFilter, string> = {
    all: 'lmc.feedback.filterAll',
    open: 'lmc.feedback.filterOpen',
    confirmed: 'lmc.feedback.filterConfirmed',
    planned: 'lmc.feedback.filterPlanned',
    resolved: 'lmc.feedback.filterResolved',
    mine: 'lmc.feedback.filterMine',
};
/** Plaza topics never reach this board; one that does reads as "other". */
const feedbackCategoryOf = (category: string): FeedbackCategory =>
    ((FEEDBACK_CATEGORIES as readonly string[]).includes(category) ? (category as FeedbackCategory) : 'other');

const CATEGORY_LABEL: Record<FeedbackCategory, string> = {
    ux: 'lmc.feedback.categoryUx',
    bug: 'lmc.feedback.categoryBug',
    feature: 'lmc.feedback.categoryFeature',
    other: 'lmc.feedback.categoryOther',
};
const STATUS_LABEL: Record<FeedbackStatus, string> = {
    open: 'lmc.feedback.statusOpen',
    confirmed: 'lmc.feedback.statusConfirmed',
    planned: 'lmc.feedback.statusPlanned',
    resolved: 'lmc.feedback.statusResolved',
    wont_fix: 'lmc.feedback.statusWontFix',
};

const tk = (key: string): string => (t as unknown as (key: string) => string)(key);
/** Server timestamps are epoch milliseconds; tolerate ISO strings defensively. */
export const feedbackRelativeTime = (ts: number | string | null | undefined): string => {
    const at = typeof ts === 'number' ? ts : typeof ts === 'string' ? Date.parse(ts) : NaN;
    return Number.isFinite(at) ? formatRelativeShort(at, Date.now()) : '';
};

type PaneView = 'list' | 'detail' | 'compose' | 'edit';
type PaneDir = 'left' | 'right';

/** Web only: the pane slides in from `dir`, or settles upward without one. */
const panelMotion = (dir?: PaneDir | null) => (Platform.OS === 'web' ? { dataSet: { yulorTabPanel: 'true', ...(dir ? { dir } : {}) } } : {}) as object;
/** Web only: plays once, when an item that was not there before mounts. */
const ITEM_ENTER = (Platform.OS === 'web' ? { dataSet: { yulorItemEnter: 'true' } } : {}) as object;

export const FeedbackPanel = React.memo(function FeedbackPanel() {
    const { theme } = useUnistyles();
    const { width: windowWidth } = useWindowDimensions();
    const [measuredWidth, setMeasuredWidth] = React.useState<number | null>(null);
    const wide = (measuredWidth ?? windowWidth) >= FEEDBACK_WIDE_BREAKPOINT;
    const [filter, setFilter] = React.useState<FeedbackFilter>('all');
    const [category, setCategory] = React.useState<FeedbackCategory | null>(null);
    const [sort, setSort] = React.useState<'newest' | 'votes'>('newest');
    const [search, setSearch] = React.useState('');
    const [debouncedSearch, setDebouncedSearch] = React.useState('');
    const [data, setData] = React.useState<FeedbackListResponse | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [loadFailed, setLoadFailed] = React.useState(false);
    const [reloadNonce, setReloadNonce] = React.useState(0);
    const [selectedId, setSelectedId] = React.useState<string | null>(null);
    const [{ view, dir }, setPane] = React.useState<{ view: PaneView; dir: PaneDir | null }>({ view: 'list', dir: null });
    const setView = React.useCallback((next: PaneView, nextDir: PaneDir) => setPane({ view: next, dir: nextDir }), []);

    React.useEffect(() => {
        const timer = setTimeout(() => setDebouncedSearch(search), 250);
        return () => clearTimeout(timer);
    }, [search]);

    React.useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setLoadFailed(false);
        fetchFeedbackList({ ...feedbackFilterQuery(filter), category, sort, q: debouncedSearch })
            .then((result) => {
                if (cancelled) return;
                setData(result);
                // Keep the admin badge in step with what the board just showed.
                setOpenFeedbackCount(result.viewer.canManage ? result.counts.open : 0);
            })
            .catch(() => {
                if (!cancelled) setLoadFailed(true);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });
        return () => { cancelled = true; };
    }, [filter, category, sort, debouncedSearch, reloadNonce]);

    // A snapshot, so the form survives a list reload underneath it.
    const [editing, setEditing] = React.useState<FeedbackItemView | null>(null);

    const items = data?.items ?? [];
    const selected = React.useMemo(() => items.find((item) => item.id === selectedId) ?? null, [items, selectedId]);
    const canManage = data?.viewer.canManage === true;

    const replaceItem = React.useCallback((next: FeedbackItemView) => {
        setData((prev) => prev ? { ...prev, items: prev.items.map((item) => item.id === next.id ? next : item) } : prev);
    }, []);

    const vote = React.useCallback(async (item: FeedbackItemView) => {
        const optimistic = applyOptimisticVote(item);
        replaceItem(optimistic);
        try {
            const result = await toggleFeedbackVote(item.id);
            setData((prev) => prev ? { ...prev, items: prev.items.map((row) => row.id === result.id ? { ...row, votedByMe: result.votedByMe, voteCount: result.voteCount } : row) } : prev);
        } catch (error) {
            replaceItem(item);
            Modal.alert(t('common.error'), error instanceof Error ? error.message : t('lmc.feedback.actionFailed'));
        }
    }, [replaceItem]);

    const select = React.useCallback((id: string) => {
        setSelectedId(id);
        setView('detail', 'right');
    }, [setView]);

    const onCreated = React.useCallback((item: FeedbackItemView) => {
        setData((prev) => prev
            ? { ...prev, items: [item, ...prev.items.filter((row) => row.id !== item.id)], counts: { ...prev.counts, total: prev.counts.total + 1, mine: prev.counts.mine + 1, open: prev.counts.open + 1 } }
            : prev);
        setSelectedId(item.id);
        setView('detail', 'right');
    }, [setView]);

    const onDeleted = React.useCallback((id: string) => {
        setData((prev) => prev ? { ...prev, items: prev.items.filter((row) => row.id !== id) } : prev);
        setSelectedId(null);
        setView('list', 'left');
    }, [setView]);

    const startEdit = React.useCallback((item: FeedbackItemView) => {
        setEditing(item);
        setView('edit', 'right');
    }, [setView]);

    const onSaved = React.useCallback((item: FeedbackItemView) => {
        replaceItem(item);
        setSelectedId(item.id);
        setView('detail', 'left');
    }, [replaceItem, setView]);

    // The server refused a change: someone picked the item up meanwhile.
    const reload = React.useCallback(() => setReloadNonce((n) => n + 1), []);

    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = Math.round(event.nativeEvent.layout.width);
        if (next > 0) setMeasuredWidth(next);
    }, []);

    const header = (
        <FeedbackHeader
            filter={filter}
            onFilter={setFilter}
            category={category}
            onCategory={setCategory}
            sort={sort}
            onSort={setSort}
            search={search}
            onSearch={setSearch}
            onCompose={() => setView('compose', 'right')}
            counts={data?.counts}
        />
    );

    const list = (
        <FeedbackList
            items={items}
            loading={loading && !data}
            failed={loadFailed && !data}
            filtered={filter !== 'all' || category !== null || debouncedSearch.trim().length > 0}
            selectedId={wide ? selectedId : null}
            onSelect={select}
            onVote={vote}
            onRetry={() => setReloadNonce((n) => n + 1)}
        />
    );

    const editTarget = view === 'edit' ? editing : null;
    const composing = view === 'compose' || editTarget !== null;
    const composer = (
        <FeedbackComposer
            key={editTarget ? `edit:${editTarget.id}` : 'new'}
            editing={editTarget}
            onCreated={onCreated}
            onSaved={onSaved}
            onStale={reload}
            onCancel={() => setView(selected ? 'detail' : 'list', 'left')}
        />
    );
    const detail = selected
        ? <FeedbackDetail key={selected.id} item={selected} viewerAccountId={data?.viewer.accountId ?? null} canManage={canManage} onVote={vote} onEdit={startEdit} onUpdated={replaceItem} onDeleted={onDeleted} onStale={reload} />
        : null;

    if (wide) {
        return (
            <View testID="feedback-panel" style={styles.root} onLayout={onLayout}>
                {header}
                <View style={styles.split}>
                    <View style={[styles.listPane, { borderRightColor: theme.colors.divider }]}>{list}</View>
                    <View style={styles.detailPane}>
                        {/* Keyed by what it shows, so each newly picked item settles in; the first hint just appears. */}
                        <View
                            key={composing ? view : selected ? `item:${selected.id}` : 'empty'}
                            testID="feedback-split-panel"
                            style={styles.flex}
                            {...(dir ? panelMotion() : {})}
                        >
                            {composing ? composer : detail ?? (
                                <View style={styles.placeholder}>
                                    <Ionicons name="chatbox-ellipses-outline" size={28} color={theme.colors.textSecondary} />
                                    <Text style={styles.placeholderText}>{t('lmc.feedback.selectHint')}</Text>
                                </View>
                            )}
                        </View>
                    </View>
                </View>
            </View>
        );
    }

    const stacked = view === 'detail' && !detail ? 'list' : view;
    return (
        <View testID="feedback-panel" style={styles.root} onLayout={onLayout}>
            {stacked === 'list' ? (
                <View key="list" testID="feedback-stack-panel" style={styles.flex} {...(dir ? panelMotion(dir) : {})}>
                    {header}
                    {list}
                </View>
            ) : (
                <View key={stacked} testID="feedback-stack-panel" style={styles.flex} {...(dir ? panelMotion(dir) : {})}>
                    <View style={[styles.backBar, { borderBottomColor: theme.colors.divider }]}>
                        <Pressable testID="feedback-back" accessibilityRole="button" accessibilityLabel={t('lmc.feedback.back')} onPress={() => setView('list', 'left')} style={styles.backButton}>
                            <Ionicons name="chevron-back" size={18} color={theme.colors.text} />
                            <Text style={styles.backText}>{t('lmc.feedback.back')}</Text>
                        </Pressable>
                    </View>
                    {composing ? composer : detail}
                </View>
            )}
        </View>
    );
});

/** `segment` joins the chip to a strip whose shared thumb paints the selection once it is measured. */
function Chip({ label, active, onPress, testID, segment, thumbed = false }: {
    label: string; active: boolean; onPress: () => void; testID?: string;
    segment?: ReturnType<ReturnType<typeof useSlidingThumb>['segmentProps']>;
    thumbed?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const painted = active && !thumbed;
    return (
        <Pressable
            {...segment}
            testID={testID}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={label}
            onPress={onPress}
            style={[styles.chip, { backgroundColor: painted ? colors.rowSelected : 'transparent', borderColor: painted ? colors.border : 'transparent' }]}
        >
            <Text numberOfLines={1} style={[styles.chipText, { color: active ? theme.colors.text : theme.colors.textSecondary }]}>{label}</Text>
        </Pressable>
    );
}

function StatusPill({ status }: { status: FeedbackStatus }) {
    const { theme } = useUnistyles();
    const tone = uiTones(theme)[feedbackStatusTone(status)];
    // Only a status that changes while on screen announces itself.
    const initial = React.useRef(status);
    const changed = React.useRef(false);
    if (status !== initial.current) changed.current = true;
    return (
        <View key={status} testID="feedback-status-pill" {...(changed.current ? ITEM_ENTER : {})} style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.border }]}>
            <Text numberOfLines={1} style={[styles.pillText, { color: tone.fg }]}>{tk(STATUS_LABEL[status])}</Text>
        </View>
    );
}

function CategoryTag({ category }: { category: FeedbackCategory }) {
    const { theme } = useUnistyles();
    const tone = uiTones(theme).neutral;
    return (
        <View style={[styles.pill, { backgroundColor: tone.bg, borderColor: tone.border }]}>
            <Text numberOfLines={1} style={[styles.pillText, { color: tone.fg }]}>{tk(CATEGORY_LABEL[category])}</Text>
        </View>
    );
}

function VoteButton({ item, onVote, large }: { item: FeedbackItemView; onVote: (item: FeedbackItemView) => void; large?: boolean }) {
    return (
        <CommunityVotePill
            testID={`feedback-vote-${item.id}`}
            active={item.votedByMe}
            icon="caret-up-outline"
            activeIcon="caret-up"
            label={large ? `${t('lmc.feedback.upvote')} · ${item.voteCount}` : String(item.voteCount)}
            accessibilityLabel={t('lmc.feedback.upvoteLabel', { count: item.voteCount })}
            onPress={() => onVote(item)}
        />
    );
}

/**
 * The panel's primary CTA, aligned 1:1 with the sidebar New Session pill:
 * borderless full-pill brand fill + level-2 elevation + `lmcAccentAction` terminal fallback.
 */
function FeedbackCta({ testID, label, accessibilityLabel = label, icon, disabled, dimmed, onPress }: {
    testID: string;
    label: string;
    accessibilityLabel?: string;
    icon?: keyof typeof Ionicons.glyphMap;
    disabled?: boolean;
    /** Looks unavailable; a dimmed button may still accept a press and explain what is missing. */
    dimmed?: boolean;
    onPress: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            accessibilityState={{ disabled: Boolean(disabled) }}
            disabled={disabled}
            onPress={onPress}
            {...(Platform.OS === 'web' ? { dataSet: { lmcAccentAction: 'true' } } : {})}
            style={({ pressed }) => [
                styles.cta,
                lmcElevation(theme, 2),
                { backgroundColor: colors.brand, opacity: dimmed ? 0.5 : pressed ? 0.85 : 1 },
            ]}
        >
            {icon ? <Ionicons name={icon} size={14} color={colors.onBrand} /> : null}
            <Text numberOfLines={1} style={[styles.ctaText, { color: colors.onBrand }]}>{label}</Text>
        </Pressable>
    );
}

const SORT_OPTION_LABEL: Record<FeedbackSort, string> = {
    newest: 'lmc.feedback.sortNewest',
    votes: 'lmc.feedback.sortVotes',
};
const SORT_OPTION_ICON: Record<FeedbackSort, keyof typeof Ionicons.glyphMap> = {
    newest: 'time-outline',
    votes: 'caret-up-outline',
};

/**
 * Fixed-size sort icon button + popover menu aligned 1:1 with `SessionStatusFilterBar`:
 * prevents button width jumps between short/long sort labels while revealing all choices cleanly.
 */
function FeedbackSortControl({ sort, onSort }: { sort: FeedbackSort; onSort: (sort: FeedbackSort) => void }) {
    return <CommunitySortControl testID="feedback-sort" value={sort} onChange={onSort} options={FEEDBACK_SORTS.map((key) => ({ key, label: tk(SORT_OPTION_LABEL[key]), icon: SORT_OPTION_ICON[key] }))} />;
}

function FeedbackHeader(props: {
    filter: FeedbackFilter;
    onFilter: (filter: FeedbackFilter) => void;
    category: FeedbackCategory | null;
    onCategory: (category: FeedbackCategory | null) => void;
    sort: FeedbackSort;
    onSort: (sort: FeedbackSort) => void;
    search: string;
    onSearch: (value: string) => void;
    onCompose: () => void;
    counts?: FeedbackListResponse['counts'];
}) {
    const hasDraft = React.useSyncExternalStore(subscribeFeedbackDraft, hasFeedbackDraft, hasFeedbackDraft);
    return (
        <CommunityHeader
            search={{ testID: 'feedback-search', value: props.search, onChange: props.onSearch, placeholder: t('lmc.feedback.searchPlaceholder') }}
            cta={{ testID: 'feedback-compose', icon: hasDraft ? 'create' : 'sparkles', label: hasDraft ? t('lmc.feedback.continueDraft') : t('lmc.feedback.newFeedback'), onPress: props.onCompose }}
            filters={{ prefix: 'feedback-filter', thumbTestID: 'feedback-filter-thumb', items: FEEDBACK_FILTERS.map((key) => ({ key, label: tk(FILTER_LABEL[key]) })), active: props.filter, onPick: props.onFilter }}
            sort={<FeedbackSortControl sort={props.sort} onSort={props.onSort} />}
            chips={{ prefix: 'feedback-category', items: FEEDBACK_CATEGORIES.map((key) => ({ key, label: tk(CATEGORY_LABEL[key]) })), active: props.category, onPick: props.onCategory }}
        />
    );
}

function FeedbackList(props: {
    items: FeedbackItemView[];
    loading: boolean;
    failed: boolean;
    filtered: boolean;
    selectedId: string | null;
    onSelect: (id: string) => void;
    onVote: (item: FeedbackItemView) => void;
    onRetry: () => void;
}) {
    const { theme } = useUnistyles();
    if (props.loading) {
        return <View style={styles.placeholder}><ActivityIndicator color={theme.colors.textSecondary} /></View>;
    }
    if (props.failed) {
        return (
            <View style={styles.placeholder}>
                <Text style={styles.placeholderText}>{t('lmc.feedback.loadFailed')}</Text>
                <Chip testID="feedback-retry" label={t('lmc.feedback.retry')} active={false} onPress={props.onRetry} />
            </View>
        );
    }
    if (props.items.length === 0) {
        return (
            <View style={styles.placeholder}>
                <Text style={styles.placeholderText}>{props.filtered ? t('lmc.feedback.emptyFiltered') : t('lmc.feedback.empty')}</Text>
            </View>
        );
    }
    return (
        <ScrollView style={styles.flex} contentContainerStyle={styles.listContent}>
            {props.items.map((item) => (
                <FeedbackCard key={item.id} item={item} selected={props.selectedId === item.id} onSelect={props.onSelect} onVote={props.onVote} />
            ))}
        </ScrollView>
    );
}

/** Who reported it: an identity chip once the honor directory knows them, else the plain meta line. */
function FeedbackAuthorLine({ accountId, name, department, createdAt, meta, nested }: {
    accountId: string;
    name: string;
    department?: string | null;
    createdAt: number;
    meta: string;
    nested?: boolean;
}) {
    const { member } = useMemberHonor(accountId);
    if (!member) return <Text numberOfLines={1} style={[styles.metaText, styles.flexShrink]}>{meta}</Text>;
    return (
        <View style={styles.authorLine}>
            <MemberIdentityChip accountId={accountId} name={name} department={department} nested={nested} />
            <Text numberOfLines={1} style={styles.metaText}>{feedbackRelativeTime(createdAt)}</Text>
        </View>
    );
}

export const FeedbackCard = React.memo(function FeedbackCard({ item, selected, onSelect, onVote, boardLabel }: { item: FeedbackItemView; selected: boolean; onSelect: (id: string) => void; onVote: (item: FeedbackItemView) => void; /** Names the post type where the feed mixes types. */ boardLabel?: string }) {
    const categoryLabel = tk(CATEGORY_LABEL[feedbackCategoryOf(item.category)]);
    return (
        <CommunityCard
            pressTestID={`feedback-card-${item.id}`}
            selected={selected}
            onPress={() => onSelect(item.id)}
            title={item.title}
            excerpt={stripMarkdownExcerpt(item.description)}
            author={{ testID: `feedback-author-${item.id}`, accountId: item.authorAccountId, name: item.authorName, department: item.authorDepartment, time: feedbackRelativeTime(item.createdAt) }}
            tags={(
                <>
                    <StatusPill status={item.status} />
                    {boardLabel ? (
                        <Text testID={`feedback-board-tag-${item.id}`} style={styles.metaText}>{`${boardLabel} · ${categoryLabel}`}</Text>
                    ) : (
                        <Text style={styles.metaText}>{categoryLabel}</Text>
                    )}
                    {item.fixedInVersion ? <Text style={styles.metaText}>{t('lmc.feedback.fixedIn', { version: item.fixedInVersion })}</Text> : null}
                </>
            )}
            attachments={item.attachments}
            vote={<VoteButton item={item} onVote={onVote} />}
            commentCount={item.commentCount}
        />
    );
});

export function AttachmentThumb({ attachment }: { attachment: FeedbackAttachmentView }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { blobUrl, failed } = useFeedbackAttachmentUrl(attachment.url);
    return (
        <Pressable
            testID={`feedback-attachment-${attachment.id}`}
            accessibilityRole="imagebutton"
            accessibilityLabel={t('lmc.feedback.openScreenshot')}
            disabled={!blobUrl}
            onPress={() => { if (blobUrl) openImagePreview(blobUrl, attachment.fileName); }}
            style={[styles.thumb, { borderColor: colors.border, backgroundColor: colors.subtle }]}
        >
            {blobUrl ? (
                <View {...ITEM_ENTER} style={styles.thumbImage}>
                    <Image source={{ uri: blobUrl }} style={styles.thumbImage} resizeMode="cover" accessibilityLabel={attachment.fileName} />
                </View>
            ) : failed ? (
                <Ionicons name="alert-circle-outline" size={18} color={theme.colors.textSecondary} />
            ) : (
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
            )}
        </Pressable>
    );
}

export function FeedbackDetail({ item, viewerAccountId, canManage, onVote, onEdit, onUpdated, onDeleted, onStale }: {
    item: FeedbackItemView;
    viewerAccountId: string | null;
    canManage: boolean;
    onVote: (item: FeedbackItemView) => void;
    onEdit: (item: FeedbackItemView) => void;
    onUpdated: (item: FeedbackItemView) => void;
    onDeleted: (id: string) => void;
    onStale: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const envText = formatFeedbackEnv(item.env);
    const hasOfficialReply = Boolean(item.fixedInVersion || item.adminNote);
    // What was already here when the item opened; anything later arrives with an entrance.
    const opened = React.useRef<{ comments: ReadonlySet<string>; officialReply: boolean } | null>(null);
    if (!opened.current) opened.current = { comments: new Set(item.comments.map((entry) => entry.id)), officialReply: hasOfficialReply };
    const openedWith = opened.current;
    const meta = [item.authorName, item.authorDepartment, feedbackRelativeTime(item.createdAt)].filter(Boolean).join(' · ');

    // Taking back your own untouched report reads differently from removing one.
    const withdrawing = item.canDelete && item.status === 'open' && item.authorAccountId === viewerAccountId;
    const deleteLabel = withdrawing ? t('lmc.feedback.withdrawItem') : t('lmc.feedback.deleteItem');
    // Confirmed in place: on Web a confirm modal would unmount the dialog holding this view.
    const [removal, setRemoval] = React.useState<'idle' | 'confirming' | 'removing'>('idle');
    const [removalError, setRemovalError] = React.useState<string | null>(null);
    const scrollRef = React.useRef<ScrollView>(null);
    const remove = async () => {
        setRemoval('removing');
        setRemovalError(null);
        try {
            await deleteFeedback(item.id);
            onDeleted(item.id);
            refreshOpenFeedbackCountIfWatched();
        } catch (error) {
            if ((error as { status?: number })?.status === 403) onStale();
            setRemoval('idle');
            setRemovalError(error instanceof Error ? error.message : t('lmc.feedback.actionFailed'));
        }
    };

    return (
        <ScrollView
            ref={scrollRef}
            testID="feedback-detail"
            style={styles.flex}
            contentContainerStyle={styles.detailContent}
            // The confirmation opens at the very bottom; bring it into view.
            onContentSizeChange={removal === 'confirming' ? () => scrollRef.current?.scrollToEnd({ animated: true }) : undefined}
        >
            <CommunityAuthorHero accountId={item.authorAccountId} name={item.authorName} department={item.authorDepartment} meta={feedbackRelativeTime(item.createdAt)} />
            <View style={styles.cardTags}>
                <CategoryTag category={feedbackCategoryOf(item.category)} />
                <StatusPill status={item.status} />
            </View>
            <Text selectable style={styles.detailTitle}>{item.title}</Text>
            {item.description ? <CommunityMarkdown markdown={item.description} testID="feedback-detail-body" /> : null}
            {item.attachments.length > 0 ? (
                <View style={styles.thumbRow}>
                    {item.attachments.map((attachment) => <AttachmentThumb key={attachment.id} attachment={attachment} />)}
                </View>
            ) : null}
            <View style={styles.detailMetaRow}>
                <VoteButton item={item} onVote={onVote} large />
            </View>
            {envText ? (
                <View style={styles.envRow}>
                    <Ionicons name="hardware-chip-outline" size={12} color={theme.colors.textSecondary} />
                    <Text numberOfLines={2} style={styles.metaText}>{envText}</Text>
                </View>
            ) : null}
            {hasOfficialReply ? (
                <View testID="feedback-official-callout" {...(openedWith.officialReply ? {} : ITEM_ENTER)} style={[styles.callout, { backgroundColor: tones.neutral.bg, borderColor: tones.neutral.border }]}>
                    {item.fixedInVersion ? <Text style={[styles.calloutTitle, { color: tones.success.fg }]}>{t('lmc.feedback.fixedIn', { version: item.fixedInVersion })}</Text> : null}
                    {item.adminNote ? <Text selectable style={styles.detailBody}>{item.adminNote}</Text> : null}
                    {item.statusUpdatedByName ? <Text style={styles.metaText}>{t('lmc.feedback.statusUpdatedBy', { name: item.statusUpdatedByName })}</Text> : null}
                </View>
            ) : null}
            {canManage ? <TriageBar key={`${item.id}:${item.updatedAt}`} item={item} onUpdated={onUpdated} /> : null}
            <Text style={styles.sectionTitle}>{t('lmc.feedback.comments', { count: item.commentCount })}</Text>
            <CommunityCommentThread item={item} board="feedback" onUpdated={onUpdated} timeOf={feedbackRelativeTime} opened={openedWith.comments} />
            {removalError ? <Text testID="feedback-delete-error" style={[styles.metaText, { color: theme.colors.textDestructive }]}>{removalError}</Text> : null}
            {removal !== 'idle' && item.canDelete ? (
                <View testID="feedback-delete-confirm" style={[styles.callout, { borderColor: colors.border, backgroundColor: colors.subtle }]}>
                    <Text style={styles.sectionTitle}>{withdrawing ? t('lmc.feedback.withdrawConfirmTitle') : t('lmc.feedback.deleteConfirmTitle')}</Text>
                    <Text style={styles.metaText}>{withdrawing ? t('lmc.feedback.withdrawConfirmBody') : t('lmc.feedback.deleteConfirmBody')}</Text>
                    <View style={styles.composerActions}>
                        <Pressable testID="feedback-delete-cancel" accessibilityRole="button" accessibilityLabel={t('common.cancel')} disabled={removal === 'removing'} onPress={() => setRemoval('idle')} style={[styles.secondaryButton, { borderColor: colors.border }]}>
                            <Text style={styles.secondaryButtonText}>{t('common.cancel')}</Text>
                        </Pressable>
                        <Pressable testID="feedback-delete-submit" accessibilityRole="button" accessibilityLabel={deleteLabel} accessibilityState={{ busy: removal === 'removing' }} disabled={removal === 'removing'} onPress={remove} style={[styles.secondaryButton, { borderColor: theme.colors.textDestructive, opacity: removal === 'removing' ? 0.5 : 1 }]}>
                            <Text style={[styles.secondaryButtonText, { color: theme.colors.textDestructive }]}>{deleteLabel}</Text>
                        </Pressable>
                    </View>
                </View>
            ) : item.canEdit === true || item.canDelete ? (
                <View style={styles.itemActions}>
                    {item.canEdit === true ? (
                        <Pressable testID="feedback-edit" accessibilityRole="button" accessibilityLabel={t('lmc.feedback.editItem')} onPress={() => onEdit(item)} style={[styles.secondaryButton, styles.editButton, { borderColor: colors.border }]}>
                            <Ionicons name="create-outline" size={14} color={theme.colors.text} />
                            <Text style={styles.secondaryButtonText}>{t('lmc.feedback.editItem')}</Text>
                        </Pressable>
                    ) : null}
                    {item.canDelete ? (
                        <Pressable testID="feedback-delete" accessibilityRole="button" accessibilityLabel={deleteLabel} onPress={() => { setRemovalError(null); setRemoval('confirming'); }} style={styles.deleteButton}>
                            <Ionicons name="trash-outline" size={14} color={theme.colors.textDestructive} />
                            <Text style={[styles.secondaryButtonText, { color: theme.colors.textDestructive }]}>{deleteLabel}</Text>
                        </Pressable>
                    ) : null}
                </View>
            ) : null}
        </ScrollView>
    );
}

function TriageBar({ item, onUpdated }: { item: FeedbackItemView; onUpdated: (item: FeedbackItemView) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [status, setStatus] = React.useState<FeedbackStatus>(item.status);
    const [version, setVersion] = React.useState(item.fixedInVersion ?? '');
    const [note, setNote] = React.useState(item.adminNote ?? '');
    const [saving, setSaving] = React.useState(false);
    const versionValue = version.trim();
    const versionInvalid = versionValue.length > 0 && !FEEDBACK_VERSION_RE.test(versionValue.replace(/^v/i, ''));

    const save = async () => {
        if (saving || versionInvalid) return;
        setSaving(true);
        try {
            const result = await triageFeedback(item.id, {
                status,
                fixedInVersion: versionValue ? versionValue.replace(/^v/i, '') : null,
                adminNote: note.trim() ? note.trim() : null,
            });
            onUpdated(result.item);
            void refreshOpenFeedbackCount();
        } catch (error) {
            Modal.alert(t('common.error'), error instanceof Error ? error.message : t('lmc.feedback.actionFailed'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <View testID="feedback-triage" style={[styles.triage, { borderColor: colors.border, backgroundColor: colors.subtle }]}>
            <Text style={styles.sectionTitle}>{t('lmc.feedback.triageTitle')}</Text>
            <View style={styles.tabsWrap}>
                {FEEDBACK_STATUSES.map((key) => (
                    <Chip key={key} testID={`feedback-triage-${key}`} label={tk(STATUS_LABEL[key])} active={status === key} onPress={() => setStatus(key)} />
                ))}
            </View>
            <TextInput
                testID="feedback-triage-version"
                value={version}
                onChangeText={(value) => setVersion(value.slice(0, 33))}
                placeholder={t('lmc.feedback.triageVersionPlaceholder')}
                placeholderTextColor={theme.colors.textSecondary}
                accessibilityLabel={t('lmc.feedback.triageVersionPlaceholder')}
                autoCapitalize="none"
                style={[styles.input, { color: theme.colors.text, borderColor: colors.border }]}
            />
            {versionInvalid ? <Text style={[styles.metaText, { color: theme.colors.textDestructive }]}>{t('lmc.feedback.versionInvalid')}</Text> : null}
            <TextInput
                testID="feedback-triage-note"
                value={note}
                onChangeText={(value) => setNote(value.slice(0, FEEDBACK_ADMIN_NOTE_MAX))}
                placeholder={t('lmc.feedback.triageNotePlaceholder')}
                placeholderTextColor={theme.colors.textSecondary}
                accessibilityLabel={t('lmc.feedback.triageNotePlaceholder')}
                multiline
                style={[styles.input, styles.commentInput, { color: theme.colors.text, borderColor: colors.border }]}
            />
            <View style={styles.alignEnd}>
                <FeedbackCta testID="feedback-triage-save" label={t('lmc.feedback.triageSave')} disabled={saving || versionInvalid} dimmed={saving || versionInvalid} onPress={save} />
            </View>
        </View>
    );
}

type DraftImage = FeedbackDraftImage;

function readFileAsDataUrl(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error ?? new Error('read failed'));
        reader.readAsDataURL(file);
    });
}

let draftImageSeq = 0;

/** A screenshot already on the server, shown while editing until removed. */
function KeptAttachment({ attachment, onRemove }: { attachment: FeedbackAttachmentView; onRemove: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View style={styles.keptThumb}>
            <AttachmentThumb attachment={attachment} />
            <Pressable
                testID={`feedback-remove-attachment-${attachment.id}`}
                accessibilityRole="button"
                accessibilityLabel={t('lmc.feedback.removeImage')}
                onPress={onRemove}
                style={[styles.thumbRemove, { backgroundColor: theme.colors.surface, borderColor: colors.border }]}
            >
                <Ionicons name="close" size={12} color={theme.colors.text} />
            </Pressable>
        </View>
    );
}

export function FeedbackComposer({ editing = null, onCreated, onSaved, onStale, onCancel }: {
    /** When set, the form changes this item instead of filing a new one. */
    editing?: FeedbackItemView | null;
    onCreated: (item: FeedbackItemView) => void;
    onSaved?: (item: FeedbackItemView) => void;
    onStale?: () => void;
    onCancel: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width, height } = useWindowDimensions();
    // Only a new report is drafted; editing starts from what the server holds.
    const [draft] = React.useState(() => (editing ? null : loadFeedbackDraft()));
    const [restored, setRestored] = React.useState(draft !== null);
    const [category, setCategory] = React.useState<FeedbackCategory>(editing ? feedbackCategoryOf(editing.category) : draft?.category ?? 'ux');
    const [title, setTitle] = React.useState(editing?.title ?? draft?.title ?? '');
    const [description, setDescription] = React.useState(editing?.description ?? draft?.description ?? '');
    const [previewing, setPreviewing] = React.useState(false);
    const copy = communityCopy();
    const [kept, setKept] = React.useState<FeedbackAttachmentView[]>(editing?.attachments ?? []);
    const keptRef = React.useRef(kept);
    keptRef.current = kept;
    const [images, setImages] = React.useState<DraftImage[]>(draft?.images ?? []);
    const [includeEnv, setIncludeEnv] = React.useState(draft?.includeEnv ?? true);
    const [submitting, setSubmitting] = React.useState(false);
    const [notice, setNotice] = React.useState<string | null>(null);
    const imagesRef = React.useRef<DraftImage[]>([]);
    imagesRef.current = images;
    const rootRef = React.useRef<any>(null);
    const isNew = !editing;

    React.useEffect(() => {
        if (isNew) saveFeedbackDraft({ category, title, description, includeEnv, images });
    }, [isNew, category, title, description, includeEnv, images]);

    const discardDraft = () => {
        clearFeedbackDraft();
        setRestored(false);
        setCategory('ux');
        setTitle('');
        setDescription('');
        setPreviewing(false);
        setIncludeEnv(true);
        setImages([]);
        setNotice(null);
    };

    const env = React.useMemo(() => buildFeedbackEnvSnapshot({
        appVersion: Constants.expoConfig?.version ?? null,
        platform: Platform.OS,
        dark: Boolean(theme.dark),
        width,
        height,
        language: getCurrentLanguage(),
    }), [theme.dark, width, height]);

    const addFiles = React.useCallback(async (files: Array<Blob & { type: string; size: number }>) => {
        let count = keptRef.current.length + imagesRef.current.length;
        for (const file of files) {
            const rejection = validateFeedbackImage(file, count);
            if (rejection) {
                setNotice(rejection === 'count'
                    ? t('lmc.feedback.imageTooMany', { max: FEEDBACK_MAX_IMAGES })
                    : rejection === 'size' ? t('lmc.feedback.imageTooLarge') : t('lmc.feedback.imageWrongType'));
                if (rejection === 'count') break;
                continue;
            }
            count += 1;
            try {
                const dataUrl = await readFileAsDataUrl(file);
                draftImageSeq += 1;
                const next: DraftImage = { id: `draft-${draftImageSeq}`, mimeType: file.type as FeedbackImageType, base64: stripDataUrlPrefix(dataUrl), dataUrl, size: file.size };
                setImages((prev) => keptRef.current.length + prev.length >= FEEDBACK_MAX_IMAGES ? prev : [...prev, next]);
            } catch {
                count -= 1;
                setNotice(t('lmc.feedback.imageWrongType'));
            }
        }
    }, []);

    useImagePaste(rootRef, addFiles);

    const pickFiles = () => {
        if (Platform.OS !== 'web' || typeof document === 'undefined') return;
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = FEEDBACK_IMAGE_TYPES.join(',');
        input.multiple = true;
        input.onchange = () => { void addFiles(Array.from(input.files ?? [])); };
        input.click();
    };

    const titleValid = isFeedbackTitleValid(title);
    const submit = async () => {
        if (submitting) return;
        if (!titleValid) {
            setNotice(t('lmc.feedback.titleTooShort'));
            return;
        }
        setSubmitting(true);
        setNotice(null);
        const attachments = images.map((image) => ({ mimeType: image.mimeType, base64: image.base64 }));
        try {
            if (editing) {
                const result = await updateFeedback(editing.id, {
                    category,
                    title,
                    description,
                    keepAttachmentIds: kept.map((attachment) => attachment.id),
                    attachments,
                });
                onSaved?.(result.item);
            } else {
                const result = await createFeedback({
                    category,
                    title,
                    description,
                    env: includeEnv ? env : null,
                    attachments,
                });
                clearFeedbackDraft();
                onCreated(result.item);
                refreshOpenFeedbackCountIfWatched();
            }
        } catch (error) {
            // The draft stays put either way; only the explanation differs.
            if (editing && (error as { status?: number })?.status === 403) {
                setNotice(t('lmc.feedback.editLocked'));
                onStale?.();
            } else {
                setNotice(error instanceof Error && error.message ? error.message : t('lmc.feedback.submitFailed'));
            }
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <ScrollView testID="feedback-composer" style={styles.flex} contentContainerStyle={styles.detailContent} keyboardShouldPersistTaps="handled">
            <View ref={rootRef} style={styles.composerBody}>
                <Text style={styles.detailTitle}>{editing ? t('lmc.feedback.editTitle') : t('lmc.feedback.composerTitle')}</Text>
                {restored ? (
                    <View testID="feedback-draft-notice" style={styles.draftNotice}>
                        <Text style={[styles.metaText, styles.flexShrink]}>{t('lmc.feedback.draftRestored')}</Text>
                        <Pressable testID="feedback-draft-clear" accessibilityRole="button" accessibilityLabel={t('lmc.feedback.clearDraft')} onPress={discardDraft} hitSlop={8} style={styles.draftClear}>
                            <Text style={[styles.metaText, { color: theme.colors.text }]}>{t('lmc.feedback.clearDraft')}</Text>
                        </Pressable>
                    </View>
                ) : null}
                <View style={styles.tabsWrap}>
                    {FEEDBACK_CATEGORIES.map((key) => (
                        <Chip key={key} testID={`feedback-composer-category-${key}`} label={tk(CATEGORY_LABEL[key])} active={category === key} onPress={() => setCategory(key)} />
                    ))}
                </View>
                <TextInput
                    testID="feedback-title-input"
                    value={title}
                    onChangeText={(value) => setTitle(value.slice(0, FEEDBACK_TITLE_MAX))}
                    placeholder={t('lmc.feedback.titlePlaceholder')}
                    placeholderTextColor={theme.colors.textSecondary}
                    accessibilityLabel={t('lmc.feedback.titlePlaceholder')}
                    style={[styles.input, { color: theme.colors.text, borderColor: colors.border }]}
                />
                <View style={styles.markdownToolbar}>
                    <Text style={styles.metaText}>{copy.markdownHint}</Text>
                    <View style={styles.markdownTabs}>
                        <Pressable
                            testID="feedback-composer-tab-edit"
                            accessibilityRole="tab"
                            accessibilityState={{ selected: !previewing }}
                            onPress={() => setPreviewing(false)}
                            style={[styles.markdownTab, { backgroundColor: !previewing ? colors.rowSelected : 'transparent', borderColor: !previewing ? colors.border : 'transparent' }]}
                        >
                            <Text style={[styles.markdownTabText, { color: !previewing ? theme.colors.text : theme.colors.textSecondary }]}>{copy.editTab}</Text>
                        </Pressable>
                        <Pressable
                            testID="feedback-composer-tab-preview"
                            accessibilityRole="tab"
                            accessibilityState={{ selected: previewing }}
                            onPress={() => setPreviewing(true)}
                            style={[styles.markdownTab, { backgroundColor: previewing ? colors.rowSelected : 'transparent', borderColor: previewing ? colors.border : 'transparent' }]}
                        >
                            <Text style={[styles.markdownTabText, { color: previewing ? theme.colors.text : theme.colors.textSecondary }]}>{copy.previewTab}</Text>
                        </Pressable>
                    </View>
                </View>
                {previewing ? (
                    <View testID="feedback-composer-preview" style={[styles.markdownPreview, { borderColor: colors.border, backgroundColor: colors.subtle }]}>
                        {description.trim() ? <CommunityMarkdown markdown={description} /> : <Text style={styles.metaText}>{copy.previewEmpty}</Text>}
                    </View>
                ) : (
                    <TextInput
                        testID="feedback-description-input"
                        value={description}
                        onChangeText={(value) => setDescription(value.slice(0, FEEDBACK_DESCRIPTION_MAX))}
                        placeholder={Platform.OS === 'web' ? t('lmc.feedback.descriptionPlaceholderWeb') : t('lmc.feedback.descriptionPlaceholder')}
                        placeholderTextColor={theme.colors.textSecondary}
                        accessibilityLabel={t('lmc.feedback.descriptionPlaceholder')}
                        multiline
                        style={[styles.input, styles.descriptionInput, { color: theme.colors.text, borderColor: colors.border }]}
                    />
                )}
                <View style={styles.thumbRow}>
                    {kept.map((attachment) => (
                        <KeptAttachment key={attachment.id} attachment={attachment} onRemove={() => setKept((prev) => prev.filter((row) => row.id !== attachment.id))} />
                    ))}
                    {images.map((image) => (
                        <View key={image.id} {...ITEM_ENTER} style={[styles.thumb, { borderColor: colors.border, backgroundColor: colors.subtle }]}>
                            <Pressable accessibilityRole="imagebutton" accessibilityLabel={t('lmc.feedback.openScreenshot')} onPress={() => openImagePreview(image.dataUrl, t('lmc.feedback.openScreenshot'))} style={styles.thumbPress}>
                                <Image source={{ uri: image.dataUrl }} style={styles.thumbImage} resizeMode="cover" />
                            </Pressable>
                            <Pressable
                                testID={`feedback-remove-image-${image.id}`}
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.feedback.removeImage')}
                                onPress={() => setImages((prev) => prev.filter((row) => row.id !== image.id))}
                                style={[styles.thumbRemove, { backgroundColor: theme.colors.surface, borderColor: colors.border }]}
                            >
                                <Ionicons name="close" size={12} color={theme.colors.text} />
                            </Pressable>
                        </View>
                    ))}
                    {Platform.OS === 'web' && kept.length + images.length < FEEDBACK_MAX_IMAGES ? (
                        <Pressable testID="feedback-add-image" accessibilityRole="button" accessibilityLabel={t('lmc.feedback.addImage')} onPress={pickFiles} style={[styles.thumb, styles.thumbAdd, { borderColor: colors.border }]}>
                            <Ionicons name="image-outline" size={18} color={theme.colors.textSecondary} />
                            <Text style={styles.metaText}>{t('lmc.feedback.addImage')}</Text>
                        </Pressable>
                    ) : null}
                </View>
                <Text style={styles.metaText}>{t('lmc.feedback.imageHint', { max: FEEDBACK_MAX_IMAGES })}</Text>
                {editing ? null : (
                    <>
                    <Pressable
                        testID="feedback-include-env"
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: includeEnv }}
                        accessibilityLabel={t('lmc.feedback.includeEnv')}
                        onPress={() => setIncludeEnv((v) => !v)}
                        style={styles.envToggle}
                    >
                        <Ionicons name={includeEnv ? 'checkbox' : 'square-outline'} size={16} color={theme.colors.textSecondary} />
                        <Text numberOfLines={2} style={[styles.metaText, styles.flexShrink]}>
                            {includeEnv ? `${t('lmc.feedback.includeEnv')} · ${formatFeedbackEnv(env)}` : t('lmc.feedback.includeEnv')}
                        </Text>
                    </Pressable>
                    <Text style={styles.metaText}>{t('lmc.feedback.envPrivacy')}</Text>
                    </>
                )}
                {notice ? <Text testID="feedback-composer-notice" style={[styles.metaText, { color: theme.colors.textDestructive }]}>{notice}</Text> : null}
                <View style={styles.composerActions}>
                    <Pressable testID="feedback-cancel" accessibilityRole="button" accessibilityLabel={t('common.cancel')} onPress={onCancel} style={[styles.secondaryButton, { borderColor: colors.border }]}>
                        <Text style={styles.secondaryButtonText}>{t('common.cancel')}</Text>
                    </Pressable>
                    <FeedbackCta
                        testID="feedback-submit"
                        icon="paper-plane"
                        label={submitting ? t('lmc.feedback.submitting') : editing ? t('lmc.feedback.saveChanges') : t('lmc.feedback.submit')}
                        accessibilityLabel={editing ? t('lmc.feedback.saveChanges') : t('lmc.feedback.submit')}
                        disabled={submitting}
                        dimmed={submitting || !titleValid}
                        onPress={submit}
                    />
                </View>
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0 },
    flex: { flex: 1, minHeight: 0 },
    flexShrink: { flexShrink: 1, minWidth: 0 },
    authorLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 4, rowGap: 2, flexShrink: 1, minWidth: 0 },
    alignEnd: { alignSelf: 'flex-end' },
    split: { flex: 1, minHeight: 0, flexDirection: 'row' },
    listPane: { width: '42%', minWidth: 320, maxWidth: 460, borderRightWidth: 1, minHeight: 0 },
    detailPane: { flex: 1, minWidth: 0, minHeight: 0 },
    header: { position: 'relative', zIndex: 20, paddingHorizontal: 16, paddingVertical: 10, gap: 8, borderBottomWidth: 1 },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    tabsScroll: { flex: 1, minWidth: 0 },
    tabs: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    tabsWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    sortAnchor: { position: 'relative', zIndex: 30, flexShrink: 0 },
    sortBtn: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    sortMenuCard: { width: SORT_MENU_WIDTH, borderRadius: 18, padding: 6, gap: 2 },
    sortMenuWeb: { position: 'absolute', top: 34, right: 0, zIndex: 30 },
    sortMenuRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12 },
    sortMenuIconSlot: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    sortMenuLabel: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 19, color: theme.colors.text },
    sortMenuLabelSelected: { fontWeight: '600' },
    sortMenuCheckSlot: { width: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    sortNativeBackdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
    chipThumb: { top: 0, height: 30, borderRadius: 8, borderWidth: 1 },
    chip: { minWidth: 56, height: 30, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    chipText: { fontSize: 13 },
    cta: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 34, paddingHorizontal: 16, borderRadius: 17 },
    ctaText: { fontSize: 13, fontWeight: '600' },
    secondaryButton: { height: 32, paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    secondaryButtonText: { fontSize: 13, color: theme.colors.text },
    searchBox: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1 },
    searchInput: { flex: 1, minWidth: 0, fontSize: 13, paddingVertical: 0 },
    listContent: COMMUNITY_LAYOUT.listContent,
    placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 },
    placeholderText: { fontSize: 13, color: theme.colors.textSecondary, textAlign: 'center' },
    card: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: 10, borderWidth: 1 },
    cardMain: { flex: 1, minWidth: 0, gap: 6 },
    cardTags: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
    cardTitle: { fontSize: 14, fontWeight: '600', color: theme.colors.text, lineHeight: 20 },
    cardDescription: { fontSize: 13, color: theme.colors.textSecondary, lineHeight: 18 },
    cardMeta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 10, rowGap: 4 },
    metaBadge: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    metaText: { fontSize: 12, color: theme.colors.textSecondary, lineHeight: 16 },
    pill: { height: 22, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    pillText: { fontSize: 11, fontWeight: '600' },
    voteButton: { minWidth: 44, minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, paddingHorizontal: 8, borderRadius: 8, borderWidth: 1 },
    voteText: { fontSize: 12, fontWeight: '600' },
    detailContent: COMMUNITY_LAYOUT.detailContent,
    detailTitle: { fontSize: 18, fontWeight: '600', color: theme.colors.text, lineHeight: 26 },
    detailMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap' },
    detailBody: { fontSize: 14, color: theme.colors.text, lineHeight: 21 },
    thumbRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    thumb: { width: 96, height: 72, borderRadius: 8, borderWidth: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
    thumbImage: { width: '100%', height: '100%' },
    thumbPress: { width: '100%', height: '100%', borderRadius: 8 },
    thumbAdd: { borderStyle: 'dashed', gap: 2 },
    thumbRemove: { position: 'absolute', top: 4, right: 4, width: 20, height: 20, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    envRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    callout: { padding: 12, borderRadius: 10, borderWidth: 1, gap: 6 },
    calloutTitle: { fontSize: 13, fontWeight: '600' },
    sectionTitle: { fontSize: 13, fontWeight: '600', color: theme.colors.text },
    comment: { paddingVertical: 10, borderTopWidth: 1, gap: 4 },
    commentHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    commentComposer: { gap: 8 },
    input: { minHeight: 36, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14 },
    commentInput: { minHeight: 64, textAlignVertical: 'top' },
    descriptionInput: { minHeight: 120, textAlignVertical: 'top' },
    markdownToolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    markdownTabs: { flexDirection: 'row', gap: 4 },
    markdownTab: { paddingHorizontal: 10, minHeight: 26, borderRadius: 8, borderWidth: 1, justifyContent: 'center' },
    markdownTabText: { fontSize: 12, fontWeight: '600' },
    markdownPreview: { minHeight: 120, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 8, borderWidth: 1 },
    deleteButton: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 32, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8 },
    itemActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16 },
    editButton: { flexDirection: 'row', gap: 6 },
    keptThumb: { position: 'relative' },
    triage: { padding: 12, borderRadius: 10, borderWidth: 1, gap: 8 },
    composerBody: { gap: 12 },
    draftNotice: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    draftClear: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
    envToggle: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 28, borderRadius: 6 },
    composerActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
    backBar: { height: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, borderBottomWidth: 1 },
    backButton: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 44, paddingHorizontal: 6, borderRadius: 8 },
    backText: { fontSize: 14, color: theme.colors.text },
}));
