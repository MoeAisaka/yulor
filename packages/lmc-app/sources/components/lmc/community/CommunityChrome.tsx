import * as React from 'react';
import { Image, Modal as RNModal, Platform, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcElevation } from '@/components/ui/tokens';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { useTactilePop } from '@/hooks/useTactilePop';
import { fetchFeedbackAttachmentBlobUrl, revokeFeedbackAttachmentBlobUrl, type FeedbackAttachmentView } from '@/sync/apiFeedback';
import { getCurrentLanguage } from '@/text';
import { getSessionListSortCopy } from '@/utils/lmc/sessionListSort';
import { lmcPopoverRowSelected, lmcPopoverSurface, lmcSurfaceBorder } from '../elevation';
import { HorizontalScrollRail } from '../HorizontalScrollRail';
import { lmcColors } from '../lmcColors';
import { popoverMotionDataSet, usePopoverPresence } from '../PopoverPresence';
import { CommunityAuthor } from './CommunityIdentity';

/**
 * Chrome shared by the Plaza and Product feedback boards: one header, one sort control, one card
 * and one set of list measurements, so switching boards moves nothing.
 */

/** List and split-pane measurements both boards use. */
export const COMMUNITY_LAYOUT = {
    listPane: { width: '42%', minWidth: 320, maxWidth: 460, borderRightWidth: 1, minHeight: 0 },
    listContent: { padding: 12, gap: 10 },
    detailContent: { padding: 20, gap: 12 },
    placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24 },
    backBar: { height: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, borderBottomWidth: 1 },
    backButton: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 44, paddingHorizontal: 6, borderRadius: 8 },
} as const;

const SORT_MENU_WIDTH = 196;
const SORT_MENU_EXIT_MS = 135;
const S = {
    flex: { flex: 1, minHeight: 0 },
    sortAnchor: { position: 'relative', zIndex: 30, flexShrink: 0 },
    sortBtn: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    sortMenuCard: { width: SORT_MENU_WIDTH, borderRadius: 18, padding: 6, gap: 2 },
    sortMenuWeb: { position: 'absolute', top: 34, right: 0, zIndex: 30 },
    sortMenuRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12 },
    sortMenuIconSlot: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    sortMenuLabel: { flex: 1, minWidth: 0, fontSize: 14, lineHeight: 19 },
    sortMenuLabelSelected: { fontWeight: '600' },
    sortMenuCheckSlot: { width: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    sortNativeBackdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
} as const;

export interface CommunitySortOption<T extends string> { key: T; label: string; icon: keyof typeof Ionicons.glyphMap }

/**
 * Fixed-size sort icon button with a popover menu, aligned 1:1 with `SessionStatusFilterBar`.
 * The first option is the default; any other tints the button.
 */
export function CommunitySortControl<T extends string>({ testID, value: sort, options, onChange: onSort }: {
    testID: string;
    value: T;
    options: ReadonlyArray<CommunitySortOption<T>>;
    onChange: (next: T) => void;
}) {
    const keys = options.map((option) => option.key);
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
        if (open) setFocusedIdx(Math.max(0, keys.indexOf(sort)));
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

    const select = React.useCallback((next: T) => {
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
                setFocusedIdx((idx) => (idx + delta + keys.length) % keys.length);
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
                const picked = keys[focusedIdx];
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

    const isCustomSort = sort !== options[0]?.key;
    const currentLabel = options.find((option) => option.key === sort)?.label ?? '';
    const tooltipText = sortCopy.sortActiveTooltip(currentLabel);
    const menuMotion = popoverMotionDataSet(presence.phase, 'top-right', 'down');
    const rowHighlight = Platform.OS === 'web' ? lmcPopoverRowSelected(theme) : colors.subtle;

    const menuCard = (
        <View
            ref={menuRef}
            testID={`${testID}-menu`}
            {...menuMotion}
            accessibilityRole="menu"
            style={[
                S.sortMenuCard,
                Platform.OS === 'web'
                    ? lmcPopoverSurface(theme)
                    : [{ backgroundColor: theme.colors.surface }, lmcSurfaceBorder(theme), lmcElevation(theme, 3)],
                Platform.OS === 'web'
                    ? S.sortMenuWeb
                    : { position: 'absolute', left: nativePos.left, top: nativePos.top, zIndex: 12000 },
            ]}
        >
            {options.map(({ key: option, label, icon }, idx) => {
                const selected = option === sort;
                const focused = Platform.OS === 'web' && idx === focusedIdx;
                return (
                    <Pressable
                        key={option}
                        testID={`${testID}-option-${option}`}
                        accessibilityRole="menuitem"
                        accessibilityState={{ selected }}
                        accessibilityLabel={label}
                        onPress={() => select(option)}
                        onFocus={Platform.OS === 'web' ? () => setFocusedIdx(idx) : undefined}
                        style={({ pressed }) => [
                            S.sortMenuRow,
                            (selected || focused) && { backgroundColor: rowHighlight },
                            Platform.OS !== 'web' && pressed && { backgroundColor: theme.colors.surfacePressed },
                        ]}
                    >
                        <View style={S.sortMenuIconSlot}>
                            <Ionicons name={icon} size={15} color={theme.colors.text} />
                        </View>
                        <Text numberOfLines={1} style={[S.sortMenuLabel, { color: theme.colors.text }, selected && S.sortMenuLabelSelected]}>
                            {label}
                        </Text>
                        <View style={S.sortMenuCheckSlot}>
                            {selected ? <Ionicons name="checkmark" size={16} color={theme.colors.text} /> : null}
                        </View>
                    </Pressable>
                );
            })}
        </View>
    );

    return (
        <View ref={triggerRef} collapsable={false} style={S.sortAnchor}>
            <Pressable
                testID={testID}
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                accessibilityLabel={tooltipText}
                tooltip={tooltipText}
                onPress={toggle}
                style={({ pressed }) => [
                    S.sortBtn,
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
                    <View style={S.flex}>
                        <Pressable
                            interaction="none"
                            accessibilityRole="button"
                            accessibilityLabel={sortCopy.closeMenu}
                            onPress={close}
                            style={S.sortNativeBackdrop}
                        />
                        {menuCard}
                    </View>
                </RNModal>
            )}
        </View>
    );
}

export interface CommunityChoice<T extends string> { key: T; label: string; count?: number }

function StripChip({ testID, label, count, active, thumbed, segment, onPress }: {
    testID: string;
    label: string;
    count?: number;
    active: boolean;
    thumbed: boolean;
    segment: object;
    onPress: () => void;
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
            accessibilityLabel={count === undefined ? label : `${label} ${count}`}
            onPress={onPress}
            style={{ minWidth: 56, height: 30, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, backgroundColor: painted ? colors.rowSelected : 'transparent', borderColor: painted ? colors.border : 'transparent' }}
        >
            <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: active ? theme.colors.text : theme.colors.textSecondary, ...Typography.default(active ? 'semiBold' : undefined) }}>{label}</Text>
            {count !== undefined ? <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default() }}>{count}</Text> : null}
        </Pressable>
    );
}

/** A 28px topic or category chip; pressing the active one clears it. */
export function TopicChip({ testID, label, count, active, onPress }: { testID: string; label: string; count?: number; active: boolean; onPress: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={count === undefined ? label : `${label} ${count}`}
            onPress={onPress}
            style={{ height: 28, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0, borderColor: active ? colors.brand : colors.border, backgroundColor: active ? colors.rowSelected : 'transparent' }}
        >
            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: active ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
            {count !== undefined ? <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default() }}>{count}</Text> : null}
        </Pressable>
    );
}

interface SearchProps { testID: string; value: string; onChange: (value: string) => void; placeholder: string }
interface CtaProps { testID: string; label: string; icon: keyof typeof Ionicons.glyphMap; onPress: () => void }

/** Row 1 of every community header: search (36) and the brand pill action (36). */
export function CommunitySearchRow({ search, cta }: { search: SearchProps; cta: CtaProps }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const row = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8 };
    return (
            <View style={[row, { height: 36 }]}>
                <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
                    <Ionicons name="search" size={14} color={theme.colors.textSecondary} />
                    <TextInput
                        testID={search.testID}
                        value={search.value}
                        onChangeText={search.onChange}
                        placeholder={search.placeholder}
                        placeholderTextColor={theme.colors.textSecondary}
                        accessibilityLabel={search.placeholder}
                        style={[{ flex: 1, minWidth: 0, fontSize: 13, paddingVertical: 0, color: theme.colors.text }, Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null]}
                    />
                </View>
                <Pressable
                    testID={cta.testID}
                    accessibilityRole="button"
                    accessibilityLabel={cta.label}
                    accessibilityState={{ disabled: false }}
                    onPress={cta.onPress}
                    {...(Platform.OS === 'web' ? { dataSet: { lmcAccentAction: 'true' } } : {})}
                    style={({ pressed }) => [
                        { flexShrink: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 36, paddingHorizontal: 16, borderRadius: 18 },
                        lmcElevation(theme, 2),
                        { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                    ]}
                >
                    <Ionicons name={cta.icon} size={14} color={colors.onBrand} />
                    <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '600', color: colors.onBrand }}>{cta.label}</Text>
                </Pressable>
            </View>
    );
}

/**
 * Header of the single community feed: search and action, then the post-type segments beside the
 * sort control, then an optional strip that only product feedback shows.
 */
export function CommunityFeedHeader({ testID, search, cta, segments, sort, strip }: {
    testID?: string;
    search: SearchProps;
    cta: CtaProps;
    segments: React.ReactNode;
    sort: React.ReactNode;
    strip?: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const row = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8 };
    const rail = { flex: 1, minWidth: 0 };
    return (
        <View testID={testID} style={{ position: 'relative', zIndex: 20, paddingHorizontal: 16, paddingVertical: 10, gap: 8, borderBottomWidth: 1, borderBottomColor: theme.colors.divider }}>
            <CommunitySearchRow search={search} cta={cta} />
            <View style={row}>
                <View style={rail}>
                    <HorizontalScrollRail showsHorizontalScrollIndicator={false} style={rail} contentContainerStyle={{ flexDirection: 'row', alignItems: 'center' }}>{segments}</HorizontalScrollRail>
                </View>
                {sort}
            </View>
            {strip ? (
                <View testID="community-feedback-strip" style={[row, { height: 28 }]}>
                    <View style={rail}>
                        <HorizontalScrollRail showsHorizontalScrollIndicator={false} style={rail} contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>{strip}</HorizontalScrollRail>
                    </View>
                </View>
            ) : null}
        </View>
    );
}

/**
 * The board header, three fixed rows: search with the primary action (36), the sliding filter
 * strip with the sort control (30), and the topic chips (28). Every board gets the same heights.
 */
export function CommunityHeader<F extends string, C extends string>({ testID, search, cta, filters, sort, chips }: {
    testID?: string;
    search: SearchProps;
    cta: CtaProps;
    filters: { prefix: string; thumbTestID: string; items: ReadonlyArray<CommunityChoice<F>>; active: F; onPick: (key: F) => void };
    sort: React.ReactNode;
    chips: { prefix: string; items: ReadonlyArray<CommunityChoice<C>>; active: C | null; onPick: (key: C | null) => void };
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const thumb = useSlidingThumb(filters.active, filters.items.map((item) => `${item.label}${item.count ?? ''}`).join('|'));
    const row = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 8 };
    const rail = { flex: 1, minWidth: 0 };
    return (
        <View testID={testID} style={{ position: 'relative', zIndex: 20, paddingHorizontal: 16, paddingVertical: 10, gap: 8, borderBottomWidth: 1, borderBottomColor: theme.colors.divider }}>
            <CommunitySearchRow search={search} cta={cta} />
            <View style={[row, { height: 30 }]}>
                <View style={rail}>
                <HorizontalScrollRail showsHorizontalScrollIndicator={false} style={rail} contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    {/* Pinned to the strip's full height: a thumb without top and bottom collapses to a hairline. */}
                    <SlidingThumb testID={filters.thumbTestID} state={thumb} style={{ top: 0, bottom: 0, height: 30, borderRadius: 8, borderWidth: 1, backgroundColor: colors.rowSelected, borderColor: colors.border }} />
                    {filters.items.map((item) => (
                        <StripChip key={item.key} testID={`${filters.prefix}-${item.key}`} label={item.label} count={item.count} active={filters.active === item.key} thumbed={thumb.box !== null} segment={thumb.segmentProps(item.key)} onPress={() => filters.onPick(item.key)} />
                    ))}
                </HorizontalScrollRail>
                </View>
                {sort}
            </View>
            <View style={[row, { height: 28 }]}>
                <View style={rail}>
                <HorizontalScrollRail showsHorizontalScrollIndicator={false} style={rail} contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {chips.items.map((item) => (
                        <TopicChip key={item.key} testID={`${chips.prefix}-${item.key}`} label={item.label} count={item.count} active={chips.active === item.key} onPress={() => chips.onPick(chips.active === item.key ? null : item.key)} />
                    ))}
                </HorizontalScrollRail>
                </View>
            </View>
        </View>
    );
}

/** Loads an authenticated attachment as a blob URL and releases it when done. */
export function useFeedbackAttachmentUrl(url: string) {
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

export function CommunityPreviewImage({ attachment }: { attachment: FeedbackAttachmentView }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { blobUrl } = useFeedbackAttachmentUrl(attachment.url);
    return (
        <View style={{ width: 72, height: 54, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
            {blobUrl ? <Image source={{ uri: blobUrl }} style={{ width: 72, height: 54 }} resizeMode="cover" accessibilityLabel={attachment.fileName} /> : <Ionicons name="image-outline" size={16} color={theme.colors.textSecondary} />}
        </View>
    );
}

/** The 28px vote or like pill. Giving a vote pops; taking one back stays quiet. */
export function CommunityVotePill({ testID, active, label, accessibilityLabel, icon, activeIcon, onPress }: {
    testID: string;
    active: boolean;
    label: string;
    accessibilityLabel: string;
    icon: keyof typeof Ionicons.glyphMap;
    activeIcon: keyof typeof Ionicons.glyphMap;
    onPress: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [beat, pop] = useTactilePop();
    return (
        <Pressable
            testID={testID}
            {...(Platform.OS === 'web' && active && beat ? { dataSet: { yulorTactilePop: beat } } : {})}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={accessibilityLabel}
            onPress={(event) => {
                event?.stopPropagation?.();
                if (!active) pop();
                onPress();
            }}
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, height: 28, minWidth: 44, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1, borderColor: active ? colors.brand : colors.border, backgroundColor: active ? colors.rowSelected : 'transparent' }}
        >
            <Ionicons name={active ? activeIcon : icon} size={14} color={active ? colors.brandInk : theme.colors.textSecondary} />
            <Text style={{ fontSize: 12, lineHeight: 16, color: active ? colors.brandInk : theme.colors.text, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

/**
 * The feed card of both boards. Its press target is a layer under the content, so the author
 * button and the vote pill are its siblings and never buttons inside a button.
 */
export function CommunityCard({ testID, pressTestID, selected, onPress, title, excerpt, author, tags, attachments, moreImagesTestID, moreImagesLabel, vote, commentCount, commentsLabel }: {
    testID?: string;
    pressTestID: string;
    selected: boolean;
    onPress: () => void;
    title: string;
    excerpt?: string | null;
    author: { testID: string; accountId: string; name: string; department?: string | null; time: string };
    tags: React.ReactNode;
    attachments: ReadonlyArray<FeedbackAttachmentView>;
    moreImagesTestID?: string;
    moreImagesLabel?: (count: number) => string;
    vote: React.ReactNode;
    commentCount: number;
    commentsLabel?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const extra = attachments.length - 3;
    return (
        <View testID={testID} style={{ borderRadius: 14, borderWidth: 1, borderColor: selected ? colors.brand : colors.border, backgroundColor: selected ? colors.rowSelected : theme.colors.surface }}>
            <Pressable testID={pressTestID} accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 14 }} />
            <View pointerEvents="box-none" style={{ gap: 8, padding: 12 }}>
                <View pointerEvents="box-none" style={{ flexDirection: 'row' }}>
                    <CommunityAuthor accountId={author.accountId} name={author.name} department={author.department} avatar={32} meta={author.time} compact testID={author.testID} />
                </View>
                <View pointerEvents="none" style={{ gap: 6 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>{tags}</View>
                    <Text numberOfLines={2} style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                    {excerpt ? <Text numberOfLines={3} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>{excerpt}</Text> : null}
                    {attachments.length > 0 ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            {attachments.slice(0, 3).map((attachment) => <CommunityPreviewImage key={attachment.id} attachment={attachment} />)}
                            {extra > 0 ? <Text testID={moreImagesTestID} accessibilityLabel={moreImagesLabel?.(extra)} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{`+${extra}`}</Text> : null}
                        </View>
                    ) : null}
                </View>
                <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    {vote}
                    <View pointerEvents="none" accessibilityLabel={commentsLabel} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <Ionicons name="chatbubble-outline" size={13} color={theme.colors.textSecondary} />
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'], ...Typography.default() }}>{commentCount}</Text>
                    </View>
                </View>
            </View>
        </View>
    );
}

/** Writing or preview, above a Markdown field: two tabs on one shared thumb. */
export function MarkdownModeTabs({ testID, previewing, onChange, editLabel, previewLabel }: {
    testID: string;
    previewing: boolean;
    onChange: (previewing: boolean) => void;
    editLabel: string;
    previewLabel: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const value = previewing ? 'preview' : 'edit';
    const thumb = useSlidingThumb(value, `${editLabel}|${previewLabel}`);
    const surface = { backgroundColor: colors.rowSelected, borderColor: colors.border };
    return (
        <View accessibilityRole="tablist" style={{ position: 'relative', flexDirection: 'row', gap: 4 }}>
            <SlidingThumb testID={`${testID}-thumb`} state={thumb} style={[{ top: 0, bottom: 0, borderRadius: 8, borderWidth: 1 }, surface]} />
            {([['edit', editLabel], ['preview', previewLabel]] as const).map(([key, label]) => {
                const active = key === value;
                return (
                    <Pressable
                        key={key}
                        {...thumb.segmentProps(key)}
                        testID={`${testID}-${key}`}
                        accessibilityRole="tab"
                        accessibilityState={{ selected: active }}
                        onPress={() => onChange(key === 'preview')}
                        style={[{ paddingHorizontal: 10, minHeight: 26, borderRadius: 8, borderWidth: 1, borderColor: 'transparent', justifyContent: 'center' }, active && !thumb.box ? surface : null]}
                    >
                        <Text style={{ fontSize: 12, lineHeight: 16, color: active ? theme.colors.text : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}
