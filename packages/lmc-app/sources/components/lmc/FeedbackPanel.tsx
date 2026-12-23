import * as React from 'react';
import { MemberIdentityChip } from './honors/MemberIdentityChip';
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

/** Desktop dual pane from this width; below it list / detail / composer stack. */
export const FEEDBACK_WIDE_BREAKPOINT = 820;

export const FEEDBACK_FILTERS = ['all', 'open', 'planned', 'resolved', 'mine'] as const;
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
    planned: 'lmc.feedback.filterPlanned',
    resolved: 'lmc.feedback.filterResolved',
    mine: 'lmc.feedback.filterMine',
};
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
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const active = item.votedByMe;
    const [beat, pop] = useTactilePop();
    return (
        <Pressable
            testID={`feedback-vote-${item.id}`}
            {...(Platform.OS === 'web' && active && beat ? { dataSet: { yulorTactilePop: beat } } : {})}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={t('lmc.feedback.upvoteLabel', { count: item.voteCount })}
            onPress={() => {
                // Taking a vote back stays quiet; only giving one is celebrated.
                if (!active) pop();
                onVote(item);
            }}
            style={[styles.voteButton, { backgroundColor: active ? colors.rowSelected : 'transparent', borderColor: active ? theme.colors.textSecondary : colors.border }]}
        >
            <Ionicons name={active ? 'caret-up' : 'caret-up-outline'} size={14} color={active ? theme.colors.text : theme.colors.textSecondary} />
            <Text style={[styles.voteText, { color: active ? theme.colors.text : theme.colors.textSecondary }]}>
                {large ? `${t('lmc.feedback.upvote')} · ${item.voteCount}` : String(item.voteCount)}
            </Text>
        </Pressable>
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
function FeedbackSortControl({ sort, onSort }: {
    sort: FeedbackSort;
    onSort: (sort: FeedbackSort) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const windowSize = useWindowDimensions();
    const sortCopy = getSessionListSortCopy(getCurrentLanguage());
    const [open, setOpen] = React.useState(false);
    const [focusedIdx, setFocusedIdx] = React.useState(0);
    const [nativePos, setNativePos] = React.useState({ left: 16, top: 120 });
    const triggerRef = React.useRef<View>(null);
    const menuRef = React.useRef<View>(null);
    const mountedRef = React.useRef(true);
    const presence = usePopoverPresence(open, SORT_MENU_EXIT_MS);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    React.useEffect(() => {
        if (open) setFocusedIdx(Math.max(0, FEEDBACK_SORTS.indexOf(sort)));
    }, [open, sort]);

    const close = React.useCallback(() => setOpen(false), []);

    const toggle = React.useCallback(() => {
        if (open) {
            setOpen(false);
            return;
        }
        if (Platform.OS !== 'web') {
            const node = triggerRef.current as any;
            if (node && typeof node.measureInWindow === 'function') {
                node.measureInWindow((x: number, y: number, width: number, height: number) => {
                    if (!mountedRef.current) return;
                    const maxLeft = Math.max(10, windowSize.width - SORT_MENU_WIDTH - 10);
                    const left = Math.round(Math.min(Math.max(x + width - SORT_MENU_WIDTH, 10), maxLeft));
                    const top = Math.round(Math.min(Math.max(y + height + 6, 10), Math.max(10, windowSize.height - 110)));
                    setNativePos({ left, top });
                    setOpen(true);
                });
                return;
            }
        }
        setOpen(true);
    }, [open, windowSize.height, windowSize.width]);

    const select = React.useCallback((next: FeedbackSort) => {
        onSort(next);
        setOpen(false);
    }, [onSort]);

    React.useEffect(() => {
        if (!open || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation?.();
                setOpen(false);
                return;
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const delta = e.key === 'ArrowDown' ? 1 : -1;
                setFocusedIdx((idx) => (idx + delta + FEEDBACK_SORTS.length) % FEEDBACK_SORTS.length);
                return;
            }
            if (e.key === 'Enter' || e.key === ' ') {
                const activeEl = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
                const menuEl = menuRef.current as unknown as HTMLElement | null;
                if (activeEl && menuEl && menuEl.contains(activeEl) && activeEl.getAttribute('role') === 'menuitem') {
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                const picked = FEEDBACK_SORTS[focusedIdx];
                if (picked) select(picked);
            }
        };
        const onPointerDown = (e: PointerEvent) => {
            const target = e.target as Node | null;
            const menuEl = menuRef.current as unknown as HTMLElement | null;
            const triggerEl = triggerRef.current as unknown as HTMLElement | null;
            if (menuEl && target && menuEl.contains(target)) return;
            if (triggerEl && target && triggerEl.contains(target)) return;
            setOpen(false);
        };
        const onResize = () => setOpen(false);
        window.addEventListener('keydown', onKeyDown, true);
        window.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('resize', onResize);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('resize', onResize);
        };
    }, [open, focusedIdx, select]);

    const isCustomSort = sort !== 'newest';
    const currentLabel = tk(SORT_OPTION_LABEL[sort]);
    const tooltipText = sortCopy.sortActiveTooltip(currentLabel);
    const menuMotion = popoverMotionDataSet(presence.phase, 'top-right', 'down');
    const rowHighlight = Platform.OS === 'web' ? lmcPopoverRowSelected(theme) : colors.subtle;

    const menuCard = (
        <View
            ref={menuRef}
            testID="feedback-sort-menu"
            {...menuMotion}
            accessibilityRole="menu"
            style={[
                styles.sortMenuCard,
                Platform.OS === 'web'
                    ? lmcPopoverSurface(theme)
                    : [{ backgroundColor: theme.colors.surface }, lmcSurfaceBorder(theme), lmcElevation(theme, 3)],
                Platform.OS === 'web'
                    ? styles.sortMenuWeb
                    : { position: 'absolute', left: nativePos.left, top: nativePos.top, zIndex: 12000 },
            ]}
        >
            {FEEDBACK_SORTS.map((option, idx) => {
                const selected = option === sort;
                const focused = Platform.OS === 'web' && idx === focusedIdx;
                const label = tk(SORT_OPTION_LABEL[option]);
                return (
                    <Pressable
                        key={option}
                        testID={`feedback-sort-option-${option}`}
                        accessibilityRole="menuitem"
                        accessibilityState={{ selected }}
                        accessibilityLabel={label}
                        onPress={() => select(option)}
                        onFocus={Platform.OS === 'web' ? () => setFocusedIdx(idx) : undefined}
                        style={({ pressed }) => [
                            styles.sortMenuRow,
                            (selected || focused) && { backgroundColor: rowHighlight },
                            Platform.OS !== 'web' && pressed && { backgroundColor: theme.colors.surfacePressed },
                        ]}
                    >
                        <View style={styles.sortMenuIconSlot}>
                            <Ionicons name={SORT_OPTION_ICON[option]} size={15} color={theme.colors.text} />
                        </View>
                        <Text numberOfLines={1} style={[styles.sortMenuLabel, selected && styles.sortMenuLabelSelected]}>
                            {label}
                        </Text>
                        <View style={styles.sortMenuCheckSlot}>
                            {selected ? <Ionicons name="checkmark" size={16} color={theme.colors.text} /> : null}
                        </View>
                    </Pressable>
                );
            })}
        </View>
    );

    return (
        <View ref={triggerRef} collapsable={false} style={styles.sortAnchor}>
            <Pressable
                testID="feedback-sort"
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                accessibilityLabel={tooltipText}
                tooltip={tooltipText}
                onPress={toggle}
                style={({ pressed }) => [
                    styles.sortBtn,
                    (open || isCustomSort) && { backgroundColor: colors.brandSoft },
                    pressed && { opacity: 0.7 },
                ]}
            >
                <Ionicons
                    name={isCustomSort ? 'swap-vertical' : 'swap-vertical-outline'}
                    size={15}
                    color={isCustomSort || open ? colors.brandInk : theme.colors.textSecondary}
                />
            </Pressable>
            {Platform.OS === 'web' ? (presence.mounted ? menuCard : null) : (
                <RNModal visible={open} transparent animationType="fade" onRequestClose={close}>
                    <View style={styles.flex}>
                        <Pressable
                            interaction="none"
                            accessibilityRole="button"
                            accessibilityLabel={sortCopy.closeMenu}
                            onPress={close}
                            style={styles.sortNativeBackdrop}
                        />
                        {menuCard}
                    </View>
                </RNModal>
            )}
        </View>
    );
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
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const filterLabels = FEEDBACK_FILTERS.map((key) => tk(FILTER_LABEL[key]));
    const filterThumb = useSlidingThumb(props.filter, filterLabels.join('|'));
    const hasDraft = React.useSyncExternalStore(subscribeFeedbackDraft, hasFeedbackDraft, hasFeedbackDraft);
    return (
        <View style={[styles.header, { borderBottomColor: theme.colors.divider }]}>
            <View style={styles.headerRow}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabsScroll} contentContainerStyle={styles.tabs}>
                    <SlidingThumb testID="feedback-filter-thumb" state={filterThumb} style={[styles.chipThumb, { backgroundColor: colors.rowSelected, borderColor: colors.border }]} />
                    {FEEDBACK_FILTERS.map((key, index) => (
                        <Chip key={key} testID={`feedback-filter-${key}`} label={filterLabels[index]} active={props.filter === key} onPress={() => props.onFilter(key)} segment={filterThumb.segmentProps(key)} thumbed={filterThumb.box !== null} />
                    ))}
                </ScrollView>
                <FeedbackCta testID="feedback-compose" icon={hasDraft ? 'create' : 'sparkles'} label={hasDraft ? t('lmc.feedback.continueDraft') : t('lmc.feedback.newFeedback')} onPress={props.onCompose} />
            </View>
            <View style={styles.headerRow}>
                <View style={[styles.searchBox, { borderColor: colors.border, backgroundColor: colors.subtle }]}>
                    <Ionicons name="search" size={14} color={theme.colors.textSecondary} />
                    <TextInput
                        testID="feedback-search"
                        value={props.search}
                        onChangeText={props.onSearch}
                        placeholder={t('lmc.feedback.searchPlaceholder')}
                        placeholderTextColor={theme.colors.textSecondary}
                        accessibilityLabel={t('lmc.feedback.searchPlaceholder')}
                        style={[styles.searchInput, { color: theme.colors.text }, Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : null]}
                    />
                </View>
            </View>
            <View style={styles.headerRow}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabsScroll} contentContainerStyle={styles.tabs}>
                    {FEEDBACK_CATEGORIES.map((key) => (
                        <Chip key={key} testID={`feedback-category-${key}`} label={tk(CATEGORY_LABEL[key])} active={props.category === key} onPress={() => props.onCategory(props.category === key ? null : key)} />
                    ))}
                </ScrollView>
                <FeedbackSortControl sort={props.sort} onSort={props.onSort} />
            </View>
        </View>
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

const FeedbackCard = React.memo(function FeedbackCard({ item, selected, onSelect, onVote }: { item: FeedbackItemView; selected: boolean; onSelect: (id: string) => void; onVote: (item: FeedbackItemView) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const meta = [item.authorName, item.authorDepartment, feedbackRelativeTime(item.createdAt)].filter(Boolean).join(' · ');
    return (
        <Pressable
            testID={`feedback-card-${item.id}`}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            onPress={() => onSelect(item.id)}
            style={[styles.card, { backgroundColor: selected ? colors.rowSelected : 'transparent', borderColor: selected ? colors.border : 'transparent' }]}
        >
            <View style={styles.cardMain}>
                <View style={styles.cardTags}>
                    <CategoryTag category={item.category} />
                    <StatusPill status={item.status} />
                    {item.fixedInVersion ? <Text style={styles.metaText}>{t('lmc.feedback.fixedIn', { version: item.fixedInVersion })}</Text> : null}
                </View>
                <Text numberOfLines={2} style={styles.cardTitle}>{item.title}</Text>
                {item.description ? <Text numberOfLines={2} style={styles.cardDescription}>{item.description}</Text> : null}
                <View style={styles.cardMeta}>
                    <FeedbackAuthorLine accountId={item.authorAccountId} name={item.authorName} department={item.authorDepartment} createdAt={item.createdAt} meta={meta} nested />
                    {item.attachments.length > 0 ? (
                        <View style={styles.metaBadge}>
                            <Ionicons name="image-outline" size={12} color={theme.colors.textSecondary} />
                            <Text style={styles.metaText}>{item.attachments.length}</Text>
                        </View>
                    ) : null}
                    <View style={styles.metaBadge}>
                        <Ionicons name="chatbubble-outline" size={12} color={theme.colors.textSecondary} />
                        <Text style={styles.metaText}>{item.commentCount}</Text>
                    </View>
                </View>
            </View>
            <VoteButton item={item} onVote={onVote} />
        </Pressable>
    );
});

/** Load an authenticated screenshot into an object URL; released on unmount. */
function useFeedbackAttachmentUrl(url: string) {
    const [blobUrl, setBlobUrl] = React.useState<string | null>(null);
    const [failed, setFailed] = React.useState(false);
    React.useEffect(() => {
        let cancelled = false;
        let created: string | null = null;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
        setBlobUrl(null);
        setFailed(false);
        fetchFeedbackAttachmentBlobUrl(url, controller?.signal)
            .then((next) => {
                if (cancelled) {
                    revokeFeedbackAttachmentBlobUrl(next);
                    return;
                }
                created = next;
                setBlobUrl(next);
            })
            .catch(() => {
                if (!cancelled) setFailed(true);
            });
        return () => {
            cancelled = true;
            controller?.abort();
            revokeFeedbackAttachmentBlobUrl(created);
        };
    }, [url]);
    return { blobUrl, failed };
}

function AttachmentThumb({ attachment }: { attachment: FeedbackAttachmentView }) {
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

function FeedbackDetail({ item, viewerAccountId, canManage, onVote, onEdit, onUpdated, onDeleted, onStale }: {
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
    const [comment, setComment] = React.useState('');
    const [sending, setSending] = React.useState(false);
    const envText = formatFeedbackEnv(item.env);
    const hasOfficialReply = Boolean(item.fixedInVersion || item.adminNote);
    // What was already here when the item opened; anything later arrives with an entrance.
    const opened = React.useRef<{ comments: ReadonlySet<string>; officialReply: boolean } | null>(null);
    if (!opened.current) opened.current = { comments: new Set(item.comments.map((entry) => entry.id)), officialReply: hasOfficialReply };
    const openedWith = opened.current;
    const meta = [item.authorName, item.authorDepartment, feedbackRelativeTime(item.createdAt)].filter(Boolean).join(' · ');

    const sendComment = async () => {
        const body = comment.trim();
        if (!body || sending) return;
        setSending(true);
        try {
            const result = await addFeedbackComment(item.id, body);
            onUpdated(result.item);
            setComment('');
        } catch (error) {
            Modal.alert(t('common.error'), error instanceof Error ? error.message : t('lmc.feedback.actionFailed'));
        } finally {
            setSending(false);
        }
    };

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
            <View style={styles.cardTags}>
                <CategoryTag category={item.category} />
                <StatusPill status={item.status} />
            </View>
            <Text selectable style={styles.detailTitle}>{item.title}</Text>
            <View style={styles.detailMetaRow}>
                <FeedbackAuthorLine accountId={item.authorAccountId} name={item.authorName} department={item.authorDepartment} createdAt={item.createdAt} meta={meta} />
                <VoteButton item={item} onVote={onVote} large />
            </View>
            {item.description ? <Text selectable style={styles.detailBody}>{item.description}</Text> : null}
            {item.attachments.length > 0 ? (
                <View style={styles.thumbRow}>
                    {item.attachments.map((attachment) => <AttachmentThumb key={attachment.id} attachment={attachment} />)}
                </View>
            ) : null}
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
            {item.comments.length === 0 ? <Text style={styles.metaText}>{t('lmc.feedback.noComments')}</Text> : null}
            {item.comments.map((entry) => (
                <View key={entry.id} testID={`feedback-comment-${entry.id}`} {...(openedWith.comments.has(entry.id) ? {} : ITEM_ENTER)} style={[styles.comment, { borderColor: colors.border }]}>
                    <View style={styles.commentHead}>
                        <MemberIdentityChip accountId={entry.authorAccountId} name={entry.authorName} nameSize={13} testID={`feedback-comment-author-${entry.id}`} />
                        {entry.isOfficial ? (
                            <View testID="feedback-official-badge" style={[styles.pill, { backgroundColor: tones.accent.bg, borderColor: tones.accent.border }]}>
                                <Text style={[styles.pillText, { color: tones.accent.fg }]}>{t('lmc.feedback.officialReply')}</Text>
                            </View>
                        ) : null}
                        <Text style={styles.metaText}>{feedbackRelativeTime(entry.createdAt)}</Text>
                    </View>
                    <Text selectable style={styles.detailBody}>{entry.body}</Text>
                </View>
            ))}
            <View style={styles.commentComposer}>
                <TextInput
                    testID="feedback-comment-input"
                    value={comment}
                    onChangeText={(value) => setComment(value.slice(0, FEEDBACK_COMMENT_MAX))}
                    placeholder={t('lmc.feedback.commentPlaceholder')}
                    placeholderTextColor={theme.colors.textSecondary}
                    accessibilityLabel={t('lmc.feedback.commentPlaceholder')}
                    multiline
                    style={[styles.input, styles.commentInput, { color: theme.colors.text, borderColor: colors.border }]}
                />
                <Pressable
                    testID="feedback-comment-send"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.feedback.sendComment')}
                    disabled={!comment.trim() || sending}
                    onPress={sendComment}
                    style={[styles.secondaryButton, { borderColor: colors.border, opacity: !comment.trim() || sending ? 0.5 : 1 }]}
                >
                    <Text style={styles.secondaryButtonText}>{t('lmc.feedback.sendComment')}</Text>
                </Pressable>
            </View>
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
    const [category, setCategory] = React.useState<FeedbackCategory>(editing?.category ?? draft?.category ?? 'ux');
    const [title, setTitle] = React.useState(editing?.title ?? draft?.title ?? '');
    const [description, setDescription] = React.useState(editing?.description ?? draft?.description ?? '');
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

    // Web: screenshots pasted anywhere inside the composer become attachments.
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const node = rootRef.current as HTMLElement | null;
        if (!node || typeof node.addEventListener !== 'function') return;
        const onPaste = (event: ClipboardEvent) => {
            const files = Array.from(event.clipboardData?.items ?? [])
                .filter((entry) => entry.kind === 'file' && entry.type.startsWith('image/'))
                .map((entry) => entry.getAsFile())
                .filter((file): file is File => Boolean(file));
            if (files.length === 0) return;
            event.preventDefault();
            void addFiles(files);
        };
        node.addEventListener('paste', onPaste as EventListener);
        return () => node.removeEventListener('paste', onPaste as EventListener);
    }, [addFiles]);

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
    listContent: { padding: 8, gap: 4 },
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
    detailContent: { padding: 20, gap: 12 },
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
