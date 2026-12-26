import { conversationRowPadding } from '@/constants/PersonalizationStyles';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { motionDuration } from '@/sync/personalization';
import * as React from 'react';
import { View, ScrollView, TextInput, Platform } from 'react-native';
import { uiStableGutter, uiTones } from '@/components/ui/tokens';
import { captureRowPositions, playListSwap, playRowMove, type RowPositions } from '@/utils/lmc/sessionListMotion';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useAllMachines, useAllSessions, useIsDataReady, useLocalSetting, useProfile, useSessionUnread, useSetting, useSettingMutable, useUnreadSessionIds } from '@/sync/storage';
import { getAvatarUrl, getDisplayName } from '@/sync/profile';
import { useAdminSharingOverview } from '@/sync/adminSharingOverview';
import { partitionSessionsByAccount, shouldUseMemberSessionsFolder, summarizeAccountSessionGroups, type LmcAccountSessionGroup, type SessionShareLabel } from '@/utils/lmc/accountSessionGroups';
import { openSessionInSplitView } from '@/utils/lmc/splitPane';
import { useLockedChatsStore } from '@/utils/lmc/lockedChats';
import { getStarredSessionCopy, isSessionStarred } from '@/utils/lmc/starredSessions';
import { openLockedChatsPinModal } from './LockedChatsPinModal';
import type { Session } from '@/sync/storageTypes';
import { getSessionName } from '@/utils/sessionUtils';
import { Image } from 'expo-image';
import { SortableSessionRows } from '@/components/SortableSessionRows';
import { engineKeyForSession, groupSessionsByEngine, isHiddenWorkerSession, machineDisplayName, sessionNeedsReply, type LmcEngineGroup } from '@/utils/lmc/deviceEngineGroups';
import { isSessionArchived, listArchiveRule } from '@/sync/sessionArchive';
import type { Machine } from '@/sync/storageTypes';
import { resolveSessionRowTone } from './sessionRowTone';
import { ProviderIcon } from '@/components/ProviderIcon';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import { resolveSessionModelDisplay } from './sessionModelDisplay';
import { groupSessionsByPinnedProjects, resolveSessionListViewMode, type PinnedProjectGroup } from '@/sync/pinnedProjects';
import { getSessionActivityAt } from '@/utils/sessionActivity';
import { getSessionRecencyCopy, localDayNumber, resolveSessionRecency, type SessionRecency } from '@/utils/lmc/sessionRecency';
import { AddProjectIconButton, PinnedProjectGroups, PinnedProjectsEmptyGuide, SessionListViewTabs } from './PinnedProjectSection';
import { openPinnedProjectModal } from './PinnedProjectModal';

const accountCollapsedById = new Map<string, boolean>();
const MEMBER_SESSIONS_FOLDER_KEY = '__lmc_member_sessions_folder__';

const MEMBER_AVATAR_PALETTE = [
    { lightBg: 'rgba(0, 96, 240, 0.12)', lightFg: '#0050CC', darkBg: 'rgba(59, 130, 246, 0.24)', darkFg: '#93C5FD' },
    { lightBg: 'rgba(16, 185, 129, 0.13)', lightFg: '#047857', darkBg: 'rgba(16, 185, 129, 0.24)', darkFg: '#6EE7B7' },
    { lightBg: 'rgba(139, 92, 246, 0.13)', lightFg: '#6D28D9', darkBg: 'rgba(139, 92, 246, 0.24)', darkFg: '#C4B5FD' },
    { lightBg: 'rgba(245, 158, 11, 0.15)', lightFg: '#B45309', darkBg: 'rgba(245, 158, 11, 0.24)', darkFg: '#FCD34D' },
    { lightBg: 'rgba(236, 72, 153, 0.12)', lightFg: '#BE185D', darkBg: 'rgba(236, 72, 153, 0.24)', darkFg: '#F9A8D4' },
    { lightBg: 'rgba(14, 165, 233, 0.13)', lightFg: '#0369A1', darkBg: 'rgba(14, 165, 233, 0.24)', darkFg: '#7DD3FC' },
    { lightBg: 'rgba(249, 115, 22, 0.13)', lightFg: '#C2410C', darkBg: 'rgba(249, 115, 22, 0.24)', darkFg: '#FDBA74' },
    { lightBg: 'rgba(20, 184, 166, 0.13)', lightFg: '#0F766E', darkBg: 'rgba(20, 184, 166, 0.24)', darkFg: '#5EEAD4' },
] as const;

function resolveMemberAvatarPalette(seed: string) {
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
        hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
    }
    return MEMBER_AVATAR_PALETTE[Math.abs(hash) % MEMBER_AVATAR_PALETTE.length];
}

function formatSessionShareTag(label: SessionShareLabel | undefined): string | null {
    if (!label) return null;
    switch (label.kind) {
        case 'outbound-collab':
            return t('lmc.sharing.tagOutboundCollab');
        case 'outbound-readonly':
            return t('lmc.sharing.tagOutboundReadOnly');
        case 'outbound-flat':
            return t('lmc.sharing.tagOutboundFlat', { name: label.targetName });
        case 'outbound-multi':
            return label.grouped
                ? t('lmc.sharing.tagOutboundMulti', { count: label.count })
                : t('lmc.sharing.tagOutboundMultiFlat', { count: label.count });
        case 'member-device-readonly':
            return t('lmc.sharing.tagMemberDeviceReadOnly');
        case 'member-device-collab':
            return t('lmc.sharing.tagMemberDeviceCollab');
        case 'inbound-collab':
            return t('lmc.sharing.tagInboundCollab');
        case 'inbound-readonly':
            return t('lmc.sharing.tagInboundReadOnly');
        case 'inbound-from':
            return label.collaborative
                ? t('lmc.sharing.tagInboundFromCollab', { name: label.ownerName })
                : t('lmc.sharing.tagInboundFromReadOnly', { name: label.ownerName });
    }
}
import { describeLmcSessionStatus } from '@/utils/lmc/sessionStatusLine';
import { collectWorkingHubIds } from '@/utils/lmc/hubWorkerActivity';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { SESSION_ROW_MENU_STYLE, useSessionRowMenu } from '@/hooks/useSessionRowMenu';
import { SessionActionsPopover } from '@/components/SessionActionsPopover';
import { SessionStatusRing } from './SessionStatusRing';
import { AccountSettingsRow } from './AccountSettingsRow';
import { DingtalkLinkPrompt } from './dingtalk/DingtalkLinkPrompt';
import { lmcColors } from './lmcColors';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { NewSessionButton } from './NewSessionButton';
import { isNewTabGesture, openInNewTab, sessionTabPath } from '@/utils/lmc/openInNewTab';
import { t, getCurrentLanguage } from '@/text';
import { SessionStatusFilterBar } from './SessionStatusFilterBar';
import {
    countSessionsByStatusFilter,
    getSessionStatusFilterCopy,
    getSessionStatusFilterLabel,
    matchesSessionStatusFilter,
    type SessionStatusFilter,
} from '@/utils/lmc/sessionStatusFilter';
import {
    DEFAULT_SESSION_LIST_SORT_MODE,
    compareSessionsBySortMode,
    isSessionListSortMode,
    type SessionListSortMode,
} from '@/utils/lmc/sessionListSort';

let lastSessionStatusFilter: SessionStatusFilter = 'all';
const EMPTY_PINNED_PROJECTS: never[] = [];
const EMPTY_PROJECT_GROUPS: never[] = [];

const TOGGLE_SIZE = 44;

/**
 * A full-width opening bracket carries half a character of blank on its left,
 * so a 【 title starts visibly further right than a PR… or 新… one beside it.
 * `text-spacing-trim` fixes this where it exists — theme.css asks for it — but
 * older Chromium ignores the property, so the offset is applied by hand there.
 */
const CJK_OPENING_BRACKET = /^[【（「『《〈［｛〔〖〘〚〝]/;
const BROWSER_TRIMS_BRACKETS = Platform.OS === 'web'
    && typeof CSS !== 'undefined'
    && typeof CSS.supports === 'function'
    && CSS.supports('text-spacing-trim', 'trim-start');
function bracketTrim(title: string) {
    if (BROWSER_TRIMS_BRACKETS || !CJK_OPENING_BRACKET.test(title)) return null;
    // Half of the 14pt glyph, matching what the property would have removed.
    return { marginLeft: -7 } as const;
}

type SidebarScrollFadesHandle = { update: (scrolledFromTop: number, remainingBelow: number) => void };

/** Scroll distances over which each edge fade reaches full strength. */
const SIDEBAR_FADE_TOP_RAMP = 10;
const SIDEBAR_FADE_BOTTOM_RAMP = 16;
const SIDEBAR_FADE_HEIGHT = 36;
/** Eight stops of a C2-continuous smootherstep from 100% surface to transparent: dissolves clipped rows with zero hard seam. */
const SIDEBAR_FADE_STOPS = Array.from({ length: 8 }, (_, index) => {
    const x = index / 7;
    const eased = x * x * x * (x * (x * 6 - 15) + 10);
    return { alpha: Number((100 * (1 - eased)).toFixed(1)), at: Number((x * 100).toFixed(1)) };
});
export const sidebarFadeGradient = (direction: 'top' | 'bottom', color: string) =>
    `linear-gradient(to ${direction}, ${SIDEBAR_FADE_STOPS.map((stop, idx) => (
        idx === 0
            ? `${color} 0%`
            : idx === SIDEBAR_FADE_STOPS.length - 1
                ? 'transparent 100%'
                : `color-mix(in srgb, ${color} ${stop.alpha}%, transparent) ${stop.at}%`
    )).join(', ')})`;
const rampStrength = (distance: number, ramp: number) => Math.round(Math.max(0, Math.min(1, distance / ramp)) * 100) / 100;

/** Web-only scroll edge fades. They own their strength so scrolling never re-renders the list. */
const SidebarScrollFades = React.memo(React.forwardRef<SidebarScrollFadesHandle, { color: string }>(({ color }, ref) => {
    const motion = usePersonalizationMotion();
    const [strength, setStrength] = React.useState({ top: 0, bottom: 0 });
    React.useImperativeHandle(ref, () => ({
        update: (scrolledFromTop, remainingBelow) => {
            const top = rampStrength(scrolledFromTop, SIDEBAR_FADE_TOP_RAMP);
            const bottom = rampStrength(remainingBelow, SIDEBAR_FADE_BOTTOM_RAMP);
            setStrength(previous => previous.top === top && previous.bottom === bottom ? previous : { top, bottom });
        },
    }), []);
    const duration = motionDuration(motion, 120);
    const fade = {
        position: 'absolute', left: 4, right: 0, height: SIDEBAR_FADE_HEIGHT, zIndex: 4,
        transition: duration > 0 ? `opacity ${duration}ms linear` : 'none',
    } as const;
    return (
        <>
            <View
                testID="sidebar-scroll-fade-top"
                pointerEvents="none"
                style={{ ...fade, top: 0, opacity: strength.top, backgroundImage: sidebarFadeGradient('bottom', color) } as any}
            />
            <View
                testID="sidebar-scroll-fade-bottom"
                pointerEvents="none"
                style={{ ...fade, bottom: 6, opacity: strength.bottom, backgroundImage: sidebarFadeGradient('top', color) } as any}
            />
        </>
    );
}));

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0 },
    scroll: { flex: 1 },
    searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4, position: 'relative', zIndex: 5 },
    // A 40pt bar of flat ink read as a divider rather than the day's main
    // action: taller, fully rounded and in the brand blue it reads as a button.
    // `flex: 1` here dated from when this sat directly in the row. Wrapped in
    // the fade layer it became a column child, so flex-basis:0 fought `height`
    // and the button rendered at half the search toggle's size.
    composePrimary: { alignSelf: 'stretch', minWidth: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: TOGGLE_SIZE, borderRadius: TOGGLE_SIZE / 2 },
    composeLabel: { fontSize: 15, ...Typography.default('semiBold') },
    searchToggle: { width: TOGGLE_SIZE, height: TOGGLE_SIZE, borderRadius: TOGGLE_SIZE / 2, alignItems: 'center', justifyContent: 'center' },
    searchPanel: { position: 'absolute', right: 0, top: 0, height: TOGGLE_SIZE, borderRadius: TOGGLE_SIZE / 2, overflow: 'hidden' },
    searchPanelInner: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 14, paddingRight: 6 },
    searchInput: { flex: 1, minWidth: 0, height: 32, fontSize: 15, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}) },
    newButton: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    deviceHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 10 },
    memberAvatar: { width: 22, height: 22, borderRadius: 11, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    memberAvatarText: { fontSize: 11, lineHeight: 14, ...Typography.default('semiBold') },
    memberAvatarIcon: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    groupChevron: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
    hubChevron: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
    deviceName: { fontSize: 15, color: theme.colors.text, ...Typography.default('semiBold') },
    deviceMeta: { flex: 1, minWidth: 0, fontSize: 12, color: theme.colors.textSecondary, ...Typography.default() },
    badge: { paddingHorizontal: 6, borderRadius: 999, minWidth: 18, alignItems: 'center' },
    badgeText: { fontSize: 11, lineHeight: 16, color: '#fff', ...Typography.default('semiBold') },
    engineHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 8, paddingTop: 8, paddingBottom: 2 },
    engineGroup: { position: 'relative' },
    engineGuide: { position: 'absolute', left: 19, top: 2, bottom: 6, width: StyleSheet.hairlineWidth, zIndex: 2 },
    memberFolderBody: { position: 'relative', paddingLeft: 20 },
    memberFolderGuide: { position: 'absolute', left: 19, top: 2, bottom: 6, width: StyleSheet.hairlineWidth, zIndex: 2 },
    engineAvatar: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    engineName: { fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 24, paddingHorizontal: 10, paddingVertical: conversationRowPadding(), borderRadius: 12, alignSelf: 'stretch', minHeight: 40 },
    activeBar: { position: 'absolute', left: 2, top: 11, bottom: 11, width: 3, borderRadius: 2 },
    // The list's type scale: titles 14, meta 11, pills 10.5. Three steps and no others.
    rowLine: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
    metaText: { fontSize: 11, lineHeight: 15, ...Typography.default() },
    recencyTodayText: { fontSize: 11, lineHeight: 15, flexShrink: 0, ...Typography.default('semiBold') },
    recencyText: { fontSize: 11, lineHeight: 15, flexShrink: 0, ...Typography.default() },
    suffix: { fontSize: 11, maxWidth: 120, ...Typography.default() },
    toggle: { flexDirection: 'row', alignItems: 'center', gap: 2, minWidth: 20, minHeight: 20, paddingHorizontal: 3, borderRadius: 6 },
    hubGroup: { marginTop: 8, marginHorizontal: 2, borderRadius: 12, borderWidth: 1, borderColor: 'transparent' },
    hubHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 10 },
    hubIcon: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    hubHeaderBody: { flex: 1, minWidth: 0, gap: 3 },
    hubName: { fontSize: 15, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') },
    rolePill: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999 },
    rolePillText: { fontSize: 10.5, lineHeight: 15, ...Typography.default('semiBold') },
    dropHint: { fontSize: 11, paddingLeft: 34, paddingBottom: 6, ...Typography.default('semiBold') },
    taskRow: { marginRight: 4, paddingLeft: 6, paddingRight: 10, paddingVertical: 4, minHeight: 34, borderRadius: 8, flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
    taskScroll: { flex: 1, minWidth: 0 },
    taskTitle: { flexShrink: 0, fontSize: 13, lineHeight: 19, color: theme.colors.text, ...Typography.default() },
    dots: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
    rowPressed: { backgroundColor: theme.colors.surfacePressed },
    title: { fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default() },
    titleStrong: { ...Typography.default('semiBold') },
    status: { fontSize: 11, lineHeight: 14, ...Typography.default() },
    trailing: { fontSize: 11, lineHeight: 16, ...Typography.default() },
    empty: { padding: 24, fontSize: 13, textAlign: 'center', color: theme.colors.textSecondary, ...Typography.default() },
    footer: { paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.divider, overflow: 'visible', zIndex: 4 },
}));

export interface SessionSearchRowProps {
    query: string;
    onQueryChange: (value: string) => void;
    onNavigate?: () => void;
    /** Each new value opens the field and puts the cursor in it. */
    focusRequest?: number;
}

/** Search field plus the new-session button; the sidebar renders it in its own capsule. */
export const SessionSearchRow = React.memo(({ query, onQueryChange, onNavigate, focusRequest = 0 }: SessionSearchRowProps) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const router = useRouter();
    // Search is an occasional act; starting a session is the daily one. So the
    // field collapses to its glyph and hands the row over to the new-session
    // button, growing back out of that glyph when actually needed.
    const [searching, setSearching] = React.useState(false);
    const [rowWidth, setRowWidth] = React.useState(0);
    const inputRef = React.useRef<TextInput>(null);
    const open = searching || !!query;
    const motion = usePersonalizationMotion();
    const progress = useSharedValue(0);
    const [mounted, setMounted] = React.useState(false);

    React.useEffect(() => {
        if (open) {
            setMounted(true);
            progress.value = withTiming(1, { duration: motionDuration(motion, 260), easing: Easing.out(Easing.cubic) });
        } else {
            progress.value = withTiming(0, { duration: motionDuration(motion, 190), easing: Easing.in(Easing.cubic) }, (done) => {
                if (done) runOnJS(setMounted)(false);
            });
        }
    }, [open, progress, motion]);

    // The panel grows leftward out of the toggle, so the glyph reads as the
    // seed of the field rather than a button that swaps a panel in.
    const panelStyle = useAnimatedStyle(() => ({
        width: TOGGLE_SIZE + progress.value * Math.max(0, rowWidth - TOGGLE_SIZE),
        opacity: 0.35 + progress.value * 0.65,
    }));
    const contentStyle = useAnimatedStyle(() => ({ opacity: Math.max(0, (progress.value - 0.45) / 0.55) }));
    const composeStyle = useAnimatedStyle(() => ({ opacity: 1 - progress.value }));

    const close = React.useCallback(() => { setSearching(false); onQueryChange(''); }, [onQueryChange]);
    // The field mounts closed, so the cursor goes in once it is there.
    const openSearch = React.useCallback(() => { setSearching(true); setTimeout(() => inputRef.current?.focus(), 120); }, []);
    const answered = React.useRef(focusRequest);
    React.useEffect(() => {
        if (answered.current === focusRequest) return;
        answered.current = focusRequest;
        openSearch();
    }, [focusRequest, openSearch]);

    return (
        <View style={styles.searchRow} onLayout={(event) => setRowWidth(event.nativeEvent.layout.width)}>
            <Animated.View style={[{ flex: 1, minWidth: 0 }, composeStyle]} pointerEvents={open ? 'none' : 'auto'}>
                <NewSessionButton
                    onPress={() => { onNavigate?.(); router.navigate('/new'); }}
                    style={({ pressed }) => [
                        styles.composePrimary,
                        lmcElevation(theme, 1),
                        { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                    ]}
                >
                    <Ionicons name="create-outline" size={18} color={colors.onBrand} />
                    <Text style={[styles.composeLabel, { color: colors.onBrand }]}>{t('lmc.list.newSession')}</Text>
                </NewSessionButton>
            </Animated.View>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={open ? t('lmc.list.closeSearch') : t('lmc.list.search')}
                accessibilityState={{ expanded: open }}
                tooltip={open ? t('lmc.list.closeSearch') : t('lmc.list.search')}
                onPress={() => { if (open) close(); else openSearch(); }}
                style={({ pressed }) => [styles.searchToggle, { backgroundColor: open ? 'transparent' : colors.subtle, opacity: pressed ? 0.75 : 1 }]}
            >
                <Ionicons name={open ? 'close' : 'search-outline'} size={18} color={theme.colors.textSecondary} />
            </Pressable>

            {mounted && (
                <Animated.View
                    pointerEvents={open ? 'auto' : 'none'}
                    style={[styles.searchPanel, { backgroundColor: theme.colors.surface }, lmcSurfaceBorder(theme), lmcElevation(theme, 3), panelStyle]}
                >
                    <Animated.View style={[styles.searchPanelInner, contentStyle]}>
                        <Ionicons name="search-outline" size={18} color={colors.tertiary} />
                        <TextInput
                            ref={inputRef}
                            accessibilityLabel={t('lmc.list.search')}
                            placeholder={t('lmc.list.searchPlaceholder')}
                            placeholderTextColor={colors.tertiary}
                            value={query}
                            onChangeText={onQueryChange}
                            style={styles.searchInput}
                        />
                        <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.list.closeSearch')} onPress={close} hitSlop={8} style={styles.newButton}>
                            <Ionicons name="close" size={18} color={colors.tertiary} />
                        </Pressable>
                    </Animated.View>
                </Animated.View>
            )}
        </View>
    );
});

interface DeviceEngineSessionListProps {
    /** Called after any navigation so a drawer can close itself. */
    onNavigate?: () => void;
    /** Match the account bubble to the containing phone drawer's outer edges. */
    accountMenuPanelRef?: React.RefObject<View | null>;
    /** Hide the search + new-session row (the desktop sidebar has its own). */
    hideSearch?: boolean;
    /** Hide the bottom account/settings row. */
    hideAccount?: boolean;
    /** Search text owned by the caller; without it the list keeps its own field. */
    query?: string;
    contentPaddingBottom?: number;
    /** Place search/new-session bar at bottom above keyboard for one-handed mobile ergonomics. */
    searchPlacement?: 'top' | 'bottom';
}

function useSelectedSessionId(): string | undefined {
    const pathname = usePathname();
    return React.useMemo(() => {
        const match = pathname.match(/^\/session\/([^/]+)/);
        return match ? decodeURIComponent(match[1]) : undefined;
    }, [pathname]);
}

/**
 * Re-renders every 15s while something runs, so the "12s" elapsed counters stay honest. An idle
 * list only looks once a minute, and when the window comes back, and re-renders on a new day.
 */
function useTicker(active: boolean): number {
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
        const checkDay = () => setNow((prev) => (localDayNumber(prev) === localDayNumber(Date.now()) ? prev : Date.now()));
        const timer = active ? setInterval(() => setNow(Date.now()), 15_000) : setInterval(checkDay, 60_000);
        if (Platform.OS !== 'web' || typeof document === 'undefined' || typeof window === 'undefined') return () => clearInterval(timer);
        document.addEventListener('visibilitychange', checkDay);
        window.addEventListener('focus', checkDay);
        return () => {
            clearInterval(timer);
            document.removeEventListener('visibilitychange', checkDay);
            window.removeEventListener('focus', checkDay);
        };
    }, [active]);
    return now;
}

/**
 * Quiet inline recency word ("Today", "Yesterday", "2d ago") without a pill box or row wash,
 * so recent sessions stay easy to scan without competing with the selected row.
 */
function SessionRecencyLabel({ bucket, trailingDot = false }: { bucket: SessionRecency; trailingDot?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const today = bucket === 'today';
    const color = today ? colors.brandInk : bucket === 'yesterday' ? theme.colors.textSecondary : colors.tertiary;
    return (
        <View
            testID="session-row-recency-badge"
            {...(Platform.OS === 'web' ? { dataSet: { recency: bucket } } : {})}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 }}
        >
            <Text numberOfLines={1} style={[today ? styles.recencyTodayText : styles.recencyText, { color }]}>
                {getSessionRecencyCopy(getCurrentLanguage())[bucket]}
            </Text>
            {trailingDot ? <Text style={[styles.metaText, { color: colors.tertiary }]}>·</Text> : null}
        </View>
    );
}

type RowMeta = {
    /** Device name, drawn with a laptop mark; omitted when the row sits under its device already. */
    device?: string | null;
    /** The engine mark, from ProviderIcon. */
    engine?: 'claude' | 'codex' | 'agy' | null;
    /** Anything else worth a word on the second line: a model name, a task count. */
    extras?: string[];
    fastMode?: boolean;
    /** A collapsible list under the row, with its open state; a chevron alone when there is no label. */
    toggle?: { open: boolean; onToggle: () => void; label?: string } | null;
};

/**
 * One session, on two lines. The first is the title and nothing else but the
 * state pill — at 300px a title shared its line with a device, an engine and
 * a status and was the first thing to be cut. The second carries what the
 * grouping above it does not already say: device, engine, model, and for a
 * worker how many tasks it has.
 */
const SessionRow = React.memo(({ session, selected, now, onNavigate, engineBadge = false, suffix, alert = false, hasWorkingWorker = false, meta, indent = 24, isArchived = false }: { session: Session; selected: boolean; now: number; onNavigate?: () => void; engineBadge?: boolean; suffix?: string | null; /** One of this worker's tasks is waiting on a person. Shown by the task rows, never by the session's own mark. */ alert?: boolean; /** True when this Hub session currently has at least one bound worker running. */ hasWorkingWorker?: boolean; meta?: RowMeta | null; indent?: number; /** Archived rows never count as recent. */ isArchived?: boolean }) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const navigate = useNavigateToSession();
    const splitSessionId = useLocalSetting('splitSessionId');
    const isSplitTarget = Platform.OS === 'web' && splitSessionId === session.id;
    const { anchor, closeMenu, contextHitOverlay, menuProps, outerMenuProps } = useSessionRowMenu(session.id);
    const line = describeLmcSessionStatus(session, now);
    const unread = useSessionUnread(session.id);
    // The one status mark the whole list uses: working / done-unread / attention.
    // It speaks for the session alone. A task the hub rejected, blocked or
    // failed keeps its own mark on its task row — it is not the session asking
    // for a person, and painting the row orange for it made an idle node look
    // like it was sitting on an approval it had never requested.
    // For a Hub with active bound workers running, keep the blue running ring live
    // unless the Hub itself requires immediate user attention.
    const effectiveLineTone = line.tone === 'attention' ? 'attention' : hasWorkingWorker ? 'working' : line.tone;
    const tone = resolveSessionRowTone({ lineTone: effectiveLineTone, unread, taskAttention: alert });
    // `now` only moves while something runs, so an idle list would see a fresh message as future; a
    // row that re-renders for that message asks the clock itself. Dormant (offline) sessions stay
    // in active lists and pinned projects until archived, so only archived rows are excluded.
    const recency = isArchived || isSessionArchived(session) ? null : resolveSessionRecency(getSessionActivityAt(session), Math.max(now, Date.now()));
    const background = tone === 'attention' ? colors.attentionSoft : selected ? colors.rowSelected : undefined;
    // The status mark is the row's only trailing element now, so it stays put
    // instead of stepping aside for a hover button.
    const showRing = tone === 'working' || tone === 'attention' || tone === 'done';
    const outerProps = Platform.OS === 'web' ? (outerMenuProps as any) : {};
    const title = getSessionName(session);
    const isPeerIsolated = session.metadata?.peerCollaborationIsolated === true;
    const starredSessionIds = useSetting('starredSessionIds');
    const isStarred = isSessionStarred(session.id, starredSessionIds);
    const starredBadgeLabel = isStarred ? getStarredSessionCopy(getCurrentLanguage()).starredBadge : '';
    const tones = uiTones(theme);
    const secondLine = meta && (meta.device || meta.engine || (meta.extras && meta.extras.length) || meta.toggle);
    const hasNestedToggle = Platform.OS === 'web' && !!meta?.toggle;
    const tabProps = Platform.OS === 'web' ? {
        // A middle press would otherwise start the browser's autoscroll.
        onMouseDown: (e: any) => { if (e.button === 1) e.preventDefault?.(); outerProps.onMouseDown?.(e); },
        onAuxClick: (e: any) => {
            outerProps.onAuxClick?.(e);
            if (e.button !== 1 || !isNewTabGesture(e)) return;
            e.preventDefault?.();
            openInNewTab(sessionTabPath(session.id));
        },
    } : {};
    return (
        <View {...outerProps} {...(tabProps as object)} {...(Platform.OS === 'web' ? { dataSet: { ...outerProps.dataSet, lmcSessionRow: session.id } } : {})} style={{ width: '100%', minWidth: 0, paddingVertical: 2 }}>
            <Pressable
                {...(Platform.OS === 'web' && selected ? { dataSet: { lmcTourAnchor: 'active-session-row' } } : {})}
                accessibilityRole="button"
                accessibilityLabel={`${title}，${line.text}${isStarred ? `，${starredBadgeLabel}` : ''}${isPeerIsolated ? `，${t('lmc.workspace.peerIsolatedBadge')}` : ''}`}
                onPress={(e: any) => {
                    if (Platform.OS === 'web' && e?.nativeEvent?.altKey) {
                        e.preventDefault?.();
                        openSessionInSplitView(session.id);
                        return;
                    }
                    if (isNewTabGesture(e)) {
                        e.preventDefault?.();
                        openInNewTab(sessionTabPath(session.id));
                        return;
                    }
                    onNavigate?.();
                    navigate(session.id);
                }}
                style={({ pressed }) => [styles.row, { marginLeft: indent }, background ? { backgroundColor: background } : null, Platform.OS !== 'web' && pressed && !background && styles.rowPressed, SESSION_ROW_MENU_STYLE]}
                {...menuProps}
            >
                {contextHitOverlay}
                {selected && (
                    <View
                        pointerEvents="none"
                        testID="session-row-active-bar"
                        {...(Platform.OS === 'web' ? { dataSet: { yulorActiveBar: 'true' } } : {})}
                        style={[styles.activeBar, { backgroundColor: colors.brandInk }]}
                    />
                )}
                <View pointerEvents={hasNestedToggle ? 'box-none' : undefined} style={[{ flex: 1, minWidth: 0, gap: 3 }, hasNestedToggle ? ({ zIndex: 2 } as any) : null]}>
                    <View pointerEvents={hasNestedToggle ? 'none' : undefined} style={styles.rowLine}>
                        {engineBadge && !meta && <EngineBadge session={session} />}
                        <Text numberOfLines={1} style={[styles.title, { flexShrink: 1 }, bracketTrim(title), (selected || tone === 'attention') && styles.titleStrong, tone === 'offline' && { color: colors.placeholder }]}>{title}</Text>
                        {isStarred && (
                            <View ref={(node: any) => { if (Platform.OS === 'web' && node) node.title = starredBadgeLabel; }} accessibilityLabel={starredBadgeLabel} testID="session-row-starred">
                                <Ionicons name="star" size={12} color={tones.warning.fg} />
                            </View>
                        )}
                        {isSplitTarget && (
                            <Ionicons name="browsers-outline" size={13} color={colors.brandInk} testID="session-row-split-badge" />
                        )}
                        {isPeerIsolated && (
                            // react-native-web drops `title`, so the hover text is set on the node.
                            <View ref={(node: any) => { if (Platform.OS === 'web' && node) node.title = t('lmc.workspace.peerIsolatedBadge'); }} accessibilityLabel={t('lmc.workspace.peerIsolatedBadge')} testID="session-row-peer-isolated">
                                <Ionicons name="eye-off-outline" size={12} color={colors.tertiary} />
                            </View>
                        )}
                        <View style={{ flex: 1 }} />
                        {recency && !secondLine ? <SessionRecencyLabel bucket={recency} /> : null}
                        {!!suffix && !meta && <Text numberOfLines={1} style={[styles.suffix, { color: colors.tertiary }]}>{suffix}</Text>}
                    </View>
                    {secondLine && (
                        <View pointerEvents={hasNestedToggle ? 'box-none' : undefined} style={styles.rowLine}>
                            <View pointerEvents={hasNestedToggle ? 'none' : undefined} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minWidth: 0 }}>
                                {recency ? <SessionRecencyLabel bucket={recency} trailingDot={Boolean(meta!.device || meta!.engine || (meta!.extras && meta!.extras.length) || meta!.fastMode)} /> : null}
                                {!!meta!.device && <><Ionicons name="laptop-outline" size={12} color={colors.tertiary} /><Text numberOfLines={1} style={[styles.metaText, { color: colors.tertiary, maxWidth: 96 }]}>{meta!.device}</Text></>}
                                {!!meta!.engine && <ProviderIcon kind={meta!.engine} size={12} />}
                                {(meta!.extras ?? []).map((extra, index) => <Text key={index} numberOfLines={1} style={[styles.metaText, { color: colors.tertiary, flexShrink: 1 }]}>{extra}</Text>)}
                                {meta!.fastMode && <SessionFastModeIcon />}
                            </View>
                            {meta!.toggle && (
                                <Pressable accessibilityRole="button" accessibilityState={{ expanded: meta!.toggle.open }} onPress={(e) => { e.stopPropagation?.(); meta!.toggle!.onToggle(); }} hitSlop={6} style={({ pressed }) => [{ borderRadius: 6 }, styles.toggle, pressed && { opacity: 0.6 }]}>
                                    {!!meta!.toggle.label && <Text style={[styles.metaText, { color: colors.tertiary }]}>{meta!.toggle.label}</Text>}
                                    <SmoothChevron expanded={meta!.toggle.open} mode="forward-down" size={12} color={colors.tertiary} />
                                </Pressable>
                            )}
                        </View>
                    )}
                </View>
                <View style={styles.dots}>
                    {showRing && <SessionStatusRing tone={tone} size={14} />}
                </View>
            </Pressable>
            {Platform.OS === 'web' && (
                <SessionActionsPopover anchor={anchor} onClose={closeMenu} sessionId={session.id} visible={anchor !== null} />
            )}
        </View>
    );
});

/** The second line of a row: device, engine, share tag and model. Shared by every section. */
function buildSessionRowMeta(
    session: Session,
    includeEngine: boolean,
    machineById: ReadonlyMap<string, Machine>,
    agentDefaultOverrides: Parameters<typeof resolveSessionModelDisplay>[1],
    shareLabelBySessionId: Record<string, SessionShareLabel>,
): RowMeta {
    const machine = session.metadata?.machineId ? machineById.get(session.metadata.machineId) : undefined;
    const device = machine ? machineDisplayName(machine, session.metadata?.host ?? '') : (session.metadata?.host?.trim() || null);
    const rawEngine = engineKeyForSession(session);
    const engine = includeEngine ? (rawEngine === 'other' ? null : rawEngine) : undefined;
    const { modelName, effortName, fastMode } = resolveSessionModelDisplay(session, agentDefaultOverrides, t as any, machine?.metadata);
    const modelSummary = [modelName, effortName].filter(Boolean).join(' · ');
    const shareTag = formatSessionShareTag(shareLabelBySessionId[session.id]);
    return {
        device,
        ...(includeEngine ? { engine } : {}),
        extras: [shareTag ?? '', modelSummary].filter(Boolean),
        fastMode,
    };
}

const SessionFastModeIcon = () => {
    const { theme } = useUnistyles();
    return (
        <Ionicons
            name="flash"
            size={12}
            color={theme.dark ? '#FBBF24' : '#D97706'}
            accessibilityLabel={t('localFeatures.fastModeActive')}
            style={{ flexShrink: 0 }}
        />
    );
};

const ENGINE_ICONS: Record<string, number> = {
    claude: require('@/assets/images/icon-claude.png'),
    codex: require('@/assets/images/icon-gpt.png'),
    agy: require('@/assets/images/icon-agy.png'),
};

/** The engine, when there is no engine header above the row to say it. */
const EngineBadge = React.memo(({ session }: { session: Session }) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const source = ENGINE_ICONS[engineKeyForSession(session)];
    return source
        ? <Image source={source} style={{ width: 14, height: 14, borderRadius: 4 }} contentFit="cover" />
        : <Ionicons name="hardware-chip-outline" size={13} color={colors.tertiary} />;
});

/**
 * Static non-interactive engine subheader under a member group when
 * `sessionListGroupByEngine` is enabled. Renders the bare engine icon
 * directly without click/hover states or a grey backdrop box.
 */
const MemberEngineHeader = React.memo(({ engine }: { engine: LmcEngineGroup }) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View style={styles.engineHeader} testID={`member-engine-header-${engine.key}`}>
            <View style={styles.engineAvatar}>
                {engine.key === 'other'
                    ? <Ionicons name="hardware-chip-outline" size={14} color={colors.tertiary} />
                    : <ProviderIcon kind={engine.key} size={18} />}
            </View>
            <Text style={styles.engineName}>{engine.label}</Text>
            <Text style={[styles.engineName, { color: colors.placeholder, ...Typography.default() }]}>{engine.sessions.length}</Text>
        </View>
    );
});

const MemberHeaderAvatar = React.memo(({ sectionId, title, icon, avatarUrl, isSelf }: {
    sectionId: string;
    title: string;
    icon: 'person-outline' | 'people-outline';
    avatarUrl?: string | null;
    isSelf?: boolean;
}) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [imageError, setImageError] = React.useState(false);

    React.useEffect(() => {
        setImageError(false);
    }, [avatarUrl]);

    if (icon === 'people-outline') {
        return (
            <View style={styles.memberAvatarIcon}>
                <Ionicons name="people-outline" size={17} color={colors.brandInk} />
            </View>
        );
    }

    if (avatarUrl && !imageError) {
        return (
            <View style={[styles.memberAvatar, { backgroundColor: colors.subtle }]}>
                <Image
                    source={{ uri: avatarUrl }}
                    style={{ width: 22, height: 22 }}
                    contentFit="cover"
                    onError={() => setImageError(true)}
                />
            </View>
        );
    }

    const initial = title.trim().charAt(0).toUpperCase() || '?';
    if (isSelf) {
        return (
            <View style={[styles.memberAvatar, { backgroundColor: colors.brandSoft }]}>
                <Text style={[styles.memberAvatarText, { color: colors.brandInk }]}>
                    {initial}
                </Text>
            </View>
        );
    }

    const palette = resolveMemberAvatarPalette(sectionId);
    return (
        <View style={[styles.memberAvatar, { backgroundColor: theme.dark ? palette.darkBg : palette.lightBg }]}>
            <Text style={[styles.memberAvatarText, { color: theme.dark ? palette.darkFg : palette.lightFg }]}>
                {initial}
            </Text>
        </View>
    );
});

/**
 * Archived sessions, collapsed by default and animating like a device group.
 * Its rows mount when it opens and unmount once the collapse finishes, so a
 * long archive costs nothing while it is closed.
 */
const ArchivedSection = React.memo(({ sessions, open, onToggle, selectedSessionId, now, onNavigate, nested = false, buildRowMeta }: {
    sessions: Session[];
    open: boolean;
    onToggle: () => void;
    selectedSessionId?: string;
    now: number;
    onNavigate?: () => void;
    nested?: boolean;
    buildRowMeta?: (session: Session) => RowMeta;
}) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [mounted, setMounted] = React.useState(open);
    const [bodyHeight, setBodyHeight] = React.useState(0);
    const [openSettled, setOpenSettled] = React.useState(open);
    const motion = usePersonalizationMotion();
    const progress = useSharedValue(open ? 1 : 0);

    React.useEffect(() => {
        if (open) setMounted(true);
        else setOpenSettled(false);
        progress.value = withTiming(
            open ? 1 : 0,
            { duration: motionDuration(motion, open ? 260 : 200), easing: Easing.out(Easing.cubic) },
            (done) => { if (done) runOnJS(open ? setOpenSettled : setMounted)(open); },
        );
    }, [open, progress, motion]);

    const bodyStyle = useAnimatedStyle(() => (openSettled
        // 'auto', not an omitted key: Reanimated keeps the last height it
        // wrote, so a group whose rows were archived kept its old height as
        // a blank gap until reload.
        ? { height: 'auto' as const, opacity: 1 }
        : { height: bodyHeight ? progress.value * bodyHeight : undefined, opacity: progress.value }));
    const chevronStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${-90 + progress.value * 90}deg` }] }));

    return (
        <View>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('lmc.list.archivedToggle', { count: sessions.length, open })}
                accessibilityState={{ expanded: open }}
                onPress={onToggle}
                style={({ pressed }) => [
                    styles.deviceHeader,
                    nested && { paddingLeft: 20, paddingVertical: 6 },
                    Platform.OS !== 'web' && pressed && styles.rowPressed,
                ]}
            >
                <Ionicons name="archive-outline" size={nested ? 15 : 18} color={colors.placeholder} />
                <Text style={[styles.deviceName, nested && { fontSize: 12.5 }, { color: colors.tertiary }]}>{t('lmc.list.archived')}</Text>
                <Text numberOfLines={1} style={styles.deviceMeta}>{sessions.length}</Text>
                {/* Same 28pt box the device rows give their chevron, so the two
                    land on one column. */}
                <Animated.View style={[styles.groupChevron, chevronStyle]}>
                    <Ionicons name="chevron-down" size={nested ? 14 : 16} color={theme.colors.textSecondary} />
                </Animated.View>
            </Pressable>
            {mounted && (
                <Animated.View style={[{ overflow: openSettled ? 'visible' : 'hidden' }, bodyStyle]}>
                    <View onLayout={(event) => {
                        const next = Math.round(event.nativeEvent.layout.height);
                        setBodyHeight((current) => (Math.abs(current - next) < 1 ? current : next));
                    }}>
                        {sessions.map((session) => (
                            <SessionRow
                                key={session.id}
                                session={session}
                                selected={session.id === selectedSessionId}
                                now={now}
                                onNavigate={onNavigate}
                                indent={nested ? 24 : 0}
                                isArchived
                                meta={buildRowMeta ? buildRowMeta(session) : undefined}
                            />
                        ))}
                    </View>
                </Animated.View>
            )}
        </View>
    );
});

const AccountSessionsSection = React.memo(({
    sectionId,
    title,
    icon,
    avatarUrl,
    isSelf = false,
    sessions,
    archived,
    totalCount,
    attentionCount,
    machines,
    selectedSessionId,
    now,
    onNavigate,
    shareLabelBySessionId,
    workingHubIds,
    sortMode = DEFAULT_SESSION_LIST_SORT_MODE,
    forceExpanded = false,
    nested = false,
}: {
    sectionId: string;
    title: string;
    icon: 'person-outline' | 'people-outline';
    avatarUrl?: string | null;
    isSelf?: boolean;
    sessions: Session[];
    archived: Session[];
    totalCount: number;
    attentionCount: number;
    machines: Machine[];
    selectedSessionId?: string;
    now: number;
    onNavigate?: () => void;
    shareLabelBySessionId: Record<string, SessionShareLabel>;
    workingHubIds: ReadonlySet<string>;
    sortMode?: SessionListSortMode;
    forceExpanded?: boolean;
    nested?: boolean;
}) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const agentDefaultOverrides = useSetting('agentDefaultOverrides');
    const groupByEngine = useSetting('sessionListGroupByEngine');
    const collapseStorageKey = isSelf ? 'self' : sectionId;
    const [collapsedState, setCollapsedState] = React.useState(() => accountCollapsedById.get(collapseStorageKey) ?? !isSelf);
    const collapsed = forceExpanded ? false : collapsedState;
    const [archivedOpen, setArchivedOpen] = React.useState(false);
    const [mounted, setMounted] = React.useState(!collapsed);
    const [bodyHeight, setBodyHeight] = React.useState(0);
    const [expandedSettled, setExpandedSettled] = React.useState(!collapsed);
    const motion = usePersonalizationMotion();
    const progress = useSharedValue(collapsed ? 0 : 1);

    React.useEffect(() => {
        if (!collapsed) setMounted(true);
        else setExpandedSettled(false);
        progress.value = withTiming(
            collapsed ? 0 : 1,
            { duration: motionDuration(motion, collapsed ? 200 : 260), easing: Easing.out(Easing.cubic) },
            (done) => { if (done) runOnJS(collapsed ? setMounted : setExpandedSettled)(!collapsed); },
        );
    }, [collapsed, progress, motion]);

    const toggle = React.useCallback(() => {
        if (forceExpanded) return;
        setCollapsedState((prev) => {
            const next = !prev;
            accountCollapsedById.set(collapseStorageKey, next);
            return next;
        });
    }, [collapseStorageKey, forceExpanded]);

    const bodyStyle = useAnimatedStyle(() => (expandedSettled
        ? { height: 'auto' as const, opacity: 1 }
        : { height: bodyHeight ? progress.value * bodyHeight : collapsed ? 0 : undefined, opacity: progress.value }));
    const chevronStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${-90 + progress.value * 90}deg` }] }));

    const machineById = React.useMemo(() => new Map(machines.map((m) => [m.id, m])), [machines]);
    const manualSortEnabled = sortMode === 'manual';
    const engineGroups = React.useMemo(
        () => (groupByEngine
            ? groupSessionsByEngine(sessions, (a, b) => compareSessionsBySortMode(a, b, sortMode))
            : []),
        [groupByEngine, sessions, sortMode],
    );

    const buildRowMeta = (session: Session, includeEngine: boolean): RowMeta => (
        buildSessionRowMeta(session, includeEngine, machineById, agentDefaultOverrides, shareLabelBySessionId)
    );

    const effectiveArchivedOpen = archivedOpen || (forceExpanded && sessions.length === 0);

    return (
        <View style={{ marginTop: nested ? 0 : 4 }} testID={`account-group-${sectionId}`}>
            <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: !collapsed }}
                onPress={toggle}
                style={({ pressed }) => [styles.deviceHeader, nested && { marginTop: 2 }, Platform.OS !== 'web' && pressed && styles.rowPressed]}
            >
                <MemberHeaderAvatar sectionId={sectionId} title={title} icon={icon} avatarUrl={avatarUrl} isSelf={isSelf} />
                <Text numberOfLines={1} style={[styles.deviceName, { flexShrink: 1 }]}>{title}</Text>
                <Text numberOfLines={1} style={styles.deviceMeta}>{totalCount}</Text>
                {attentionCount > 0 && (
                    <View style={[styles.badge, { backgroundColor: colors.attention }]}><Text style={styles.badgeText}>{attentionCount}</Text></View>
                )}
                <Animated.View style={[styles.groupChevron, chevronStyle]}>
                    <Ionicons name="chevron-down" size={16} color={theme.colors.textSecondary} />
                </Animated.View>
            </Pressable>
            {(mounted || !collapsed) && (
                <Animated.View pointerEvents={collapsed ? 'none' : 'auto'} aria-hidden={collapsed} importantForAccessibility={collapsed ? 'no-hide-descendants' : 'auto'} style={[{ overflow: expandedSettled ? 'visible' : 'hidden' }, bodyStyle]}>
                    <View onLayout={(event) => {
                        const next = Math.round(event.nativeEvent.layout.height);
                        setBodyHeight((current) => (Math.abs(current - next) < 1 ? current : next));
                    }}>
                    {groupByEngine ? engineGroups.map((engine) => (
                        <View key={engine.key}>
                            <MemberEngineHeader engine={engine} />
                            <View style={styles.engineGroup}>
                                {isSelf ? (
                                    <SortableSessionRows
                                        groupId={`lmc:member:${sectionId}:${engine.key}`}
                                        sessions={engine.sessions}
                                        disabled={!manualSortEnabled}
                                        applySavedOrder={manualSortEnabled}
                                        highlightInset={24}
                                        ownDropTarget="ungroup"
                                        renderRow={(session) => (
                                            <SessionRow
                                                key={session.id}
                                                session={session}
                                                selected={session.id === selectedSessionId}
                                                now={now}
                                                onNavigate={onNavigate}
                                                hasWorkingWorker={workingHubIds.has(session.id)}
                                                indent={24}
                                                meta={buildRowMeta(session, false)}
                                            />
                                        )}
                                    />
                                ) : (
                                    engine.sessions.map((session) => (
                                        <SessionRow
                                            key={session.id}
                                            session={session}
                                            selected={session.id === selectedSessionId}
                                            now={now}
                                            onNavigate={onNavigate}
                                            hasWorkingWorker={workingHubIds.has(session.id)}
                                            indent={24}
                                            meta={buildRowMeta(session, false)}
                                        />
                                    ))
                                )}
                                <View pointerEvents="none" style={[styles.engineGuide, { backgroundColor: theme.colors.divider }]} />
                            </View>
                        </View>
                    )) : sessions.length > 0 && (
                        <View style={styles.engineGroup}>
                            {isSelf ? (
                                <SortableSessionRows
                                    groupId={`lmc:member:${sectionId}`}
                                    sessions={sessions}
                                    disabled={!manualSortEnabled}
                                    applySavedOrder={manualSortEnabled}
                                    highlightInset={24}
                                    ownDropTarget="ungroup"
                                    renderRow={(session) => (
                                        <SessionRow
                                            key={session.id}
                                            session={session}
                                            selected={session.id === selectedSessionId}
                                            now={now}
                                            onNavigate={onNavigate}
                                            hasWorkingWorker={workingHubIds.has(session.id)}
                                            indent={24}
                                            meta={buildRowMeta(session, true)}
                                        />
                                    )}
                                />
                            ) : (
                                sessions.map((session) => (
                                    <SessionRow
                                        key={session.id}
                                        session={session}
                                        selected={session.id === selectedSessionId}
                                        now={now}
                                        onNavigate={onNavigate}
                                        hasWorkingWorker={workingHubIds.has(session.id)}
                                        indent={24}
                                        meta={buildRowMeta(session, true)}
                                    />
                                ))
                            )}
                            <View pointerEvents="none" style={[styles.engineGuide, { backgroundColor: theme.colors.divider }]} />
                        </View>
                    )}
                    {archived.length > 0 && (
                        <ArchivedSection
                            sessions={archived}
                            open={effectiveArchivedOpen}
                            onToggle={() => setArchivedOpen((v) => !v)}
                            selectedSessionId={selectedSessionId}
                            now={now}
                            onNavigate={onNavigate}
                            nested
                            buildRowMeta={(session) => buildRowMeta(session, true)}
                        />
                    )}
                    </View>
                </Animated.View>
            )}
        </View>
    );
});

const MemberSessionsFolderSection = React.memo(({
    accountGroups,
    memberAvatarById,
    machines,
    selectedSessionId,
    now,
    onNavigate,
    shareLabelBySessionId,
    workingHubIds,
    sortMode = DEFAULT_SESSION_LIST_SORT_MODE,
    forceExpanded = false,
}: {
    accountGroups: LmcAccountSessionGroup[];
    memberAvatarById: Record<string, string | null | undefined>;
    machines: Machine[];
    selectedSessionId?: string;
    now: number;
    onNavigate?: () => void;
    shareLabelBySessionId: Record<string, SessionShareLabel>;
    workingHubIds: ReadonlySet<string>;
    sortMode?: SessionListSortMode;
    forceExpanded?: boolean;
}) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [collapsedState, setCollapsedState] = React.useState(() => accountCollapsedById.get(MEMBER_SESSIONS_FOLDER_KEY) ?? true);
    const collapsed = forceExpanded ? false : collapsedState;
    const summary = React.useMemo(() => summarizeAccountSessionGroups(accountGroups), [accountGroups]);

    const toggle = React.useCallback(() => {
        if (forceExpanded) return;
        setCollapsedState((prev) => {
            const next = !prev;
            accountCollapsedById.set(MEMBER_SESSIONS_FOLDER_KEY, next);
            return next;
        });
    }, [forceExpanded]);

    return (
        <View style={{ marginTop: 4 }} testID="member-sessions-folder">
            <Pressable
                testID="member-sessions-folder-toggle"
                accessibilityRole="button"
                accessibilityState={{ expanded: !collapsed }}
                onPress={toggle}
                style={({ pressed }) => [styles.deviceHeader, Platform.OS !== 'web' && pressed && styles.rowPressed]}
            >
                <View style={[styles.memberAvatar, { backgroundColor: colors.subtle }]}>
                    <Ionicons name="people-outline" size={14} color={colors.brandInk} />
                </View>
                <Text numberOfLines={1} style={[styles.deviceName, { flexShrink: 1 }]}>
                    {t('lmc.sharing.memberSessionsGroupTitle')}
                </Text>
                <Text numberOfLines={1} style={styles.deviceMeta}>
                    {t('lmc.sharing.memberSessionsGroupMeta', { members: summary.memberCount, sessions: summary.activeCount })}
                </Text>
                {summary.attentionCount > 0 && (
                    <View style={[styles.badge, { backgroundColor: colors.attention }]}>
                        <Text style={styles.badgeText}>{summary.attentionCount}</Text>
                    </View>
                )}
                <View style={styles.groupChevron}>
                    <SmoothChevron expanded={!collapsed} mode="forward-down" size={16} color={theme.colors.textSecondary} />
                </View>
            </Pressable>
            <SmoothCollapsible expanded={!collapsed} unmountWhenCollapsed>
                <View style={styles.memberFolderBody}>
                    {accountGroups.map((acctGroup) => (
                        <AccountSessionsSection
                            key={`acct:${acctGroup.accountId}`}
                            sectionId={acctGroup.accountId}
                            title={acctGroup.accountName}
                            icon="person-outline"
                            avatarUrl={memberAvatarById[acctGroup.accountId] || null}
                            sessions={acctGroup.sessions}
                            archived={acctGroup.archived}
                            totalCount={acctGroup.totalCount}
                            attentionCount={acctGroup.attentionCount}
                            machines={machines}
                            selectedSessionId={selectedSessionId}
                            now={now}
                            onNavigate={onNavigate}
                            shareLabelBySessionId={shareLabelBySessionId}
                            workingHubIds={workingHubIds}
                            sortMode={sortMode}
                            forceExpanded={forceExpanded}
                            nested
                        />
                    ))}
                    <View pointerEvents="none" style={[styles.memberFolderGuide, { backgroundColor: theme.colors.divider }]} />
                </View>
            </SmoothCollapsible>
        </View>
    );
});

/**
 * Unified member-grouped LMC session list: member → (optional engine) → session,
 * with per-session device badges, status ring, and nested archived sections.
 * Shared by the desktop sidebar and the phone floating drawer.
 */
export const DeviceEngineSessionList = React.memo(({ onNavigate, accountMenuPanelRef, hideSearch, hideAccount, query: controlledQuery, contentPaddingBottom = 8, searchPlacement = 'top' }: DeviceEngineSessionListProps) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const sessions = useAllSessions();
    const machines = useAllMachines({ includeOffline: true });
    const profile = useProfile();
    const isDataReady = useIsDataReady();
    const selectedSessionId = useSelectedSessionId();
    const [ownQuery, setQuery] = React.useState('');
    const query = controlledQuery ?? ownQuery;
    const [statusFilter, setStatusFilterState] = React.useState<SessionStatusFilter>(() => lastSessionStatusFilter);
    const listRef = React.useRef<View>(null);
    const viewportRef = React.useRef<View>(null);
    const rowsBeforeSortRef = React.useRef<RowPositions | null>(null);
    const setStatusFilter = React.useCallback((next: SessionStatusFilter) => {
        lastSessionStatusFilter = next;
        setStatusFilterState(next);
    }, []);
    const unreadSessionIds = useUnreadSessionIds();
    const sharingOverview = useAdminSharingOverview(sessions.length);

    const anyWorking = React.useMemo(
        () => sessions.some((s) => (
            (s.thinking && s.presence === 'online')
            || (s.active && s.metadata?.orchestration?.role === 'hub' && (s.metadata.orchestration.board?.some((entry) => entry.state === 'dispatched') ?? false))
        )),
        [sessions],
    );
    const now = useTicker(anyWorking);
    const workingNowBucket = Math.floor(now / 15_000) * 15_000;
    const workingHubIds = React.useMemo(
        () => collectWorkingHubIds(sessions, workingNowBucket),
        [sessions, workingNowBucket],
    );

    const lockedSessionIds = useSetting('lockedSessionIds');
    const starredSessionIds = useSetting('starredSessionIds');
    const lockedChatsPinHash = useSetting('lockedChatsPinHash');
    const lockedUnlocked = useLockedChatsStore((state) => state.unlocked);
    const pinnedProjects = useSetting('pinnedProjects') ?? EMPTY_PINNED_PROJECTS;
    const sessionProjectOverrides = useSetting('sessionProjectOverrides');
    const [rawViewMode, saveViewMode] = useSettingMutable('sessionListViewMode');
    const viewMode = resolveSessionListViewMode(rawViewMode, pinnedProjects);
    const agentDefaultOverrides = useSetting('agentDefaultOverrides');
    const [rawSortMode, saveSortMode] = useSettingMutable('sessionListSortMode');
    const setSortMode = React.useCallback((next: SessionListSortMode) => {
        if (Platform.OS === 'web') rowsBeforeSortRef.current = captureRowPositions(listRef.current as unknown as HTMLElement | null, viewportRef.current as unknown as HTMLElement | null);
        saveSortMode(next);
    }, [saveSortMode]);
    const sortMode: SessionListSortMode = isSessionListSortMode(rawSortMode)
        ? rawSortMode
        : DEFAULT_SESSION_LIST_SORT_MODE;
    const { ownSessions, ownArchived, ownAttentionCount, multiShared, accountGroups, shareLabelBySessionId, lockedSessions, statusCounts, projectGroups } = React.useMemo(() => {
        const isArchived = listArchiveRule(machines);
        const compareSessions = (a: Session, b: Session) => compareSessionsBySortMode(a, b, sortMode);
        const lockedSet = new Set(lockedSessionIds);
        const starredSet = new Set(Array.isArray(starredSessionIds) ? starredSessionIds : []);
        const visibleSessions = sessions.filter((s) => !isHiddenWorkerSession(s) && !(s.metadata?.isSideChat && !s.shared));
        const lockedList = visibleSessions.filter((s) => lockedSet.has(s.id)).sort(compareSessions);
        const unlockedList = visibleSessions.filter((s) => !lockedSet.has(s.id));
        const q = query.trim().toLowerCase();
        const searchMatched = q ? unlockedList.filter((s) => getSessionName(s).toLowerCase().includes(q) || (s.metadata?.path ?? '').toLowerCase().includes(q)) : unlockedList;
        const filterCtx = { unreadIds: unreadSessionIds, workingHubIds, starredIds: starredSet };
        const counts = countSessionsByStatusFilter(searchMatched, { ...filterCtx, isArchived });
        const visible = statusFilter === 'all'
            ? searchMatched
            : statusFilter === 'starred'
                ? searchMatched.filter((s) => matchesSessionStatusFilter(s, 'starred', filterCtx))
                : searchMatched.filter((s) => !isArchived(s) && matchesSessionStatusFilter(s, statusFilter, filterCtx));
        const partitioned = partitionSessionsByAccount({
            sessions: visible,
            isAdmin: sharingOverview.isAdmin,
            groupByAccount: true,
            currentAccountId: sharingOverview.accountId,
            outboundGrantsBySessionId: sharingOverview.outboundGrantsBySessionId,
            memberNameById: sharingOverview.memberNameById,
            unknownAccountLabel: t('lmc.sharing.unknownAccountLabel'),
            isArchived: statusFilter === 'starred' ? () => false : isArchived,
            splitHubs: false,
            compareSessions,
        });
        // In the project view the person's own live sessions are split into
        // their pinned folders first; what is left stays in the regular list.
        const grouping = viewMode === 'projects' && pinnedProjects.length > 0
            ? groupSessionsByPinnedProjects(partitioned.ownRest, pinnedProjects, { overrides: sessionProjectOverrides, unreadIds: unreadSessionIds })
            : null;
        const ownRest = grouping ? grouping.ungroupedSessions : partitioned.ownRest;
        return {
            ownSessions: ownRest,
            projectGroups: grouping?.groups ?? (EMPTY_PROJECT_GROUPS as Array<PinnedProjectGroup<Session>>),
            ownArchived: partitioned.ownArchived,
            ownAttentionCount: ownRest.filter(sessionNeedsReply).length,
            multiShared: partitioned.multiShared,
            accountGroups: partitioned.accountGroups,
            shareLabelBySessionId: partitioned.shareLabelBySessionId,
            lockedSessions: lockedList,
            statusCounts: counts,
        };
    }, [sessions, machines, query, statusFilter, sortMode, unreadSessionIds, workingHubIds, lockedSessionIds, starredSessionIds, sharingOverview, viewMode, pinnedProjects, sessionProjectOverrides]);

    const shownRef = React.useRef({ statusFilter, sortMode, viewMode, isDataReady });
    React.useLayoutEffect(() => {
        const previous = shownRef.current;
        shownRef.current = { statusFilter, sortMode, viewMode, isDataReady };
        if (Platform.OS !== 'web') return;
        const list = listRef.current as unknown as HTMLElement | null;
        // Settings that arrive with the first data only fill the list in; they are not a switch.
        const viewSwitched = previous.viewMode !== viewMode && previous.isDataReady;
        if (previous.statusFilter !== statusFilter || viewSwitched) playListSwap(list);
        else if (previous.sortMode !== sortMode) playRowMove(list, rowsBeforeSortRef.current);
        rowsBeforeSortRef.current = null;
    }, [statusFilter, sortMode, viewMode, isDataReady]);

    const selfSectionId = sharingOverview.accountId || 'self';
    const selfTitle = getDisplayName(profile) || sharingOverview.accountUsername || 'Yulor';
    const selfAvatarUrl = getAvatarUrl(profile)
        || (sharingOverview.accountId ? sharingOverview.memberAvatarById[sharingOverview.accountId] : null)
        || null;
    const showSelfSection = ownSessions.length > 0 || ownArchived.length > 0;
    const forceExpanded = Boolean(query.trim()) || statusFilter !== 'all';
    const showProjectGroups = viewMode === 'projects' && projectGroups.length > 0
        && (!forceExpanded || projectGroups.some((group) => group.sessions.length > 0));
    const machineById = React.useMemo(() => new Map(machines.map((m) => [m.id, m])), [machines]);
    const renderProjectRow = React.useCallback((session: Session) => (
        <SessionRow
            key={session.id}
            session={session}
            selected={session.id === selectedSessionId}
            now={now}
            onNavigate={onNavigate}
            hasWorkingWorker={workingHubIds.has(session.id)}
            indent={24}
            meta={buildSessionRowMeta(session, true, machineById, agentDefaultOverrides, shareLabelBySessionId)}
        />
    ), [selectedSessionId, now, onNavigate, workingHubIds, machineById, agentDefaultOverrides, shareLabelBySessionId]);
    const filterCopy = getSessionStatusFilterCopy(getCurrentLanguage());
    const scrollMetricsRef = React.useRef({ scrollTop: 0, clientHeight: 0, scrollHeight: 0 });
    const scrollFadesRef = React.useRef<SidebarScrollFadesHandle>(null);
    const syncScrollEdgeFade = React.useCallback(() => {
        const { scrollTop, clientHeight, scrollHeight } = scrollMetricsRef.current;
        if (clientHeight <= 0 || scrollHeight <= 0) return;
        scrollFadesRef.current?.update(scrollTop, scrollHeight - clientHeight - scrollTop);
    }, []);

    const surfaceBg = theme.colors.surface;
    return (
        <View style={styles.root}>
            {!hideSearch && searchPlacement === 'top' && (
                <SessionSearchRow query={query} onQueryChange={setQuery} onNavigate={onNavigate} />
            )}
            {/* One toolbar row: Chats | Projects on the left; new project, filter and sort on the right.
                An active status filter adds a removable pill underneath. */}
            <SessionStatusFilterBar
                value={statusFilter}
                counts={statusCounts}
                onChange={setStatusFilter}
                sortMode={sortMode}
                onSortChange={setSortMode}
                leading={isDataReady ? <SessionListViewTabs mode={viewMode} onChange={saveViewMode} /> : null}
                extraActions={isDataReady ? <AddProjectIconButton onPress={() => openPinnedProjectModal()} /> : null}
            />
            {/* The bar moves to the left edge, clear of the row's ⋮ button:
                the scroller runs RTL and the content is flipped back. */}
            <View ref={viewportRef} style={{ flex: 1, minHeight: 0, position: 'relative' }}>
            <ScrollView
                style={[
                    styles.scroll,
                    // The scroller reaches past its card's padding so the bar
                    // rides the card's inner edge instead of grazing the member
                    // avatars; the content is padded back to where it was.
                    // Centred in the card's gutter — flush left it grazed the
                    // border, flush right it grazed the member avatars — and held
                    // clear of the top and bottom so it follows the card's radius.
                    Platform.OS === 'web' && ({ direction: 'rtl', marginLeft: -4, marginTop: 0, marginBottom: 6, ...uiStableGutter } as any),
                ]}
                contentContainerStyle={[
                    { paddingBottom: contentPaddingBottom },
                    Platform.OS === 'web' && ({ direction: 'ltr', paddingLeft: 4 } as any),
                ]}
                scrollEventThrottle={32}
                onLayout={Platform.OS === 'web' ? (e) => {
                    scrollMetricsRef.current.clientHeight = e.nativeEvent.layout.height;
                    syncScrollEdgeFade();
                } : undefined}
                onContentSizeChange={Platform.OS === 'web' ? (_w, h) => {
                    scrollMetricsRef.current.scrollHeight = h;
                    syncScrollEdgeFade();
                } : undefined}
                onScroll={Platform.OS === 'web' ? (e) => {
                    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
                    scrollMetricsRef.current = {
                        scrollTop: contentOffset.y,
                        clientHeight: layoutMeasurement.height,
                        scrollHeight: contentSize.height,
                    };
                    syncScrollEdgeFade();
                } : undefined}
                keyboardShouldPersistTaps="handled"
            >
                <View ref={listRef} testID="session-list-content">
                {!isDataReady && (
                    // Placeholder rows while the store hydrates: an empty-state
                    // sentence here would claim there are no devices when we
                    // simply have not read them yet.
                    <View style={{ paddingTop: 8 }}>
                        {[0, 1, 2, 3, 4, 5].map((index) => (
                            <View key={index} style={{ height: index % 3 === 0 ? 26 : 36, marginBottom: 6, marginHorizontal: index % 3 === 0 ? 8 : 20, borderRadius: 8, opacity: 0.5 - index * 0.05, backgroundColor: colors.subtle }} />
                        ))}
                    </View>
                )}
                {isDataReady && viewMode === 'projects' && pinnedProjects.length === 0 && !forceExpanded && (
                    <PinnedProjectsEmptyGuide onAdd={() => openPinnedProjectModal()} />
                )}
                {isDataReady && showProjectGroups && (
                    <PinnedProjectGroups
                        groups={projectGroups}
                        renderRow={renderProjectRow}
                        forceExpanded={forceExpanded}
                        manualSortEnabled={sortMode === 'manual'}
                        onNavigate={onNavigate}
                    />
                )}
                {isDataReady && !showSelfSection && !showProjectGroups && !multiShared && accountGroups.length === 0 && (
                    <View style={{ alignItems: 'center', paddingVertical: 20, paddingHorizontal: 16, gap: 10 }}>
                        <Text style={[styles.empty, { padding: 0 }]}>
                            {statusFilter !== 'all'
                                ? filterCopy.emptyForFilter(getSessionStatusFilterLabel(statusFilter, filterCopy))
                                : (query ? t('lmc.list.noMatches') : t('lmc.list.noDevices'))}
                        </Text>
                        {statusFilter !== 'all' && (
                            <Pressable
                                testID="session-status-filter-empty-reset"
                                accessibilityRole="button"
                                onPress={() => setStatusFilter('all')}
                                style={({ pressed }) => ({
                                    paddingHorizontal: 12,
                                    paddingVertical: 5,
                                    borderRadius: 999,
                                    backgroundColor: colors.subtle,
                                    opacity: pressed ? 0.7 : 1,
                                })}
                            >
                                <Text style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {filterCopy.showAll}
                                </Text>
                            </Pressable>
                        )}
                    </View>
                )}
                {isDataReady && showSelfSection && (
                    <AccountSessionsSection
                        key="self"
                        sectionId={selfSectionId}
                        title={showProjectGroups ? t('lmc.pinnedProjects.otherSessions') : selfTitle}
                        icon="person-outline"
                        avatarUrl={selfAvatarUrl}
                        isSelf
                        sessions={ownSessions}
                        archived={ownArchived}
                        totalCount={ownSessions.length}
                        attentionCount={ownAttentionCount}
                        machines={machines}
                        selectedSessionId={selectedSessionId}
                        now={now}
                        onNavigate={onNavigate}
                        shareLabelBySessionId={shareLabelBySessionId}
                        workingHubIds={workingHubIds}
                        sortMode={sortMode}
                        forceExpanded={forceExpanded}
                    />
                )}
                {isDataReady && multiShared && (
                    <AccountSessionsSection
                        sectionId="multi-shared"
                        title={t('lmc.sharing.multiSharedGroupTitle')}
                        icon="people-outline"
                        sessions={multiShared.sessions}
                        archived={multiShared.archived}
                        totalCount={multiShared.totalCount}
                        attentionCount={multiShared.attentionCount}
                        machines={machines}
                        selectedSessionId={selectedSessionId}
                        now={now}
                        onNavigate={onNavigate}
                        shareLabelBySessionId={shareLabelBySessionId}
                        workingHubIds={workingHubIds}
                        sortMode={sortMode}
                        forceExpanded={forceExpanded}
                    />
                )}
                {isDataReady && (
                    shouldUseMemberSessionsFolder(sharingOverview.isAdmin, accountGroups) ? (
                        <MemberSessionsFolderSection
                            accountGroups={accountGroups}
                            memberAvatarById={sharingOverview.memberAvatarById}
                            machines={machines}
                            selectedSessionId={selectedSessionId}
                            now={now}
                            onNavigate={onNavigate}
                            shareLabelBySessionId={shareLabelBySessionId}
                            workingHubIds={workingHubIds}
                            sortMode={sortMode}
                            forceExpanded={forceExpanded}
                        />
                    ) : (
                        accountGroups.map((acctGroup) => (
                            <AccountSessionsSection
                                key={`acct:${acctGroup.accountId}`}
                                sectionId={acctGroup.accountId}
                                title={acctGroup.accountName}
                                icon="person-outline"
                                avatarUrl={sharingOverview.memberAvatarById[acctGroup.accountId] || null}
                                sessions={acctGroup.sessions}
                                archived={acctGroup.archived}
                                totalCount={acctGroup.totalCount}
                                attentionCount={acctGroup.attentionCount}
                                machines={machines}
                                selectedSessionId={selectedSessionId}
                                now={now}
                                onNavigate={onNavigate}
                                shareLabelBySessionId={shareLabelBySessionId}
                                workingHubIds={workingHubIds}
                                sortMode={sortMode}
                                forceExpanded={forceExpanded}
                            />
                        ))
                    )
                )}
                {lockedSessions.length > 0 && !query.trim() && statusFilter === 'all' && (
                    <View style={{ marginTop: 4 }} testID="locked-chats-section">
                        <View style={styles.deviceHeader}>
                            <Pressable
                                testID="locked-chats-toggle"
                                accessibilityRole="button"
                                onPress={() => {
                                    if (lockedUnlocked) {
                                        useLockedChatsStore.getState().lock();
                                    } else {
                                        openLockedChatsPinModal({ mode: lockedChatsPinHash ? 'verify' : 'setup' });
                                    }
                                }}
                                style={({ pressed }) => ({
                                    flex: 1,
                                    minWidth: 0,
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 8,
                                    paddingHorizontal: 8,
                                    paddingVertical: 4,
                                    marginLeft: -8,
                                    borderRadius: 8,
                                    opacity: Platform.OS !== 'web' && pressed ? 0.65 : 1,
                                })}
                            >
                                <Ionicons
                                    name={lockedUnlocked ? 'lock-open-outline' : 'lock-closed-outline'}
                                    size={17}
                                    color={lockedUnlocked ? colors.brandInk : colors.placeholder}
                                />
                                <Text style={[styles.deviceName, { color: lockedUnlocked ? theme.colors.text : colors.tertiary }]}>
                                    {t('lmc.workspace.lockedChatsTitle', { count: lockedSessions.length })}
                                </Text>
                            </Pressable>
                            {lockedUnlocked && (
                                <Pressable
                                    testID="locked-chats-relock"
                                    accessibilityRole="button"
                                    onPress={() => useLockedChatsStore.getState().lock()}
                                    style={({ pressed }) => ({
                                        paddingHorizontal: 8,
                                        paddingVertical: 3,
                                        borderRadius: 999,
                                        backgroundColor: colors.subtle,
                                        opacity: pressed ? 0.65 : 1,
                                    })}
                                >
                                    <Text style={{ fontSize: 11, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {t('lmc.workspace.lockedChatsRelock')}
                                    </Text>
                                </Pressable>
                            )}
                        </View>
                        <SmoothCollapsible expanded={lockedUnlocked} unmountWhenCollapsed>
                            {lockedSessions.map((session) => (
                                <SessionRow
                                    key={session.id}
                                    session={session}
                                    selected={session.id === selectedSessionId}
                                    now={now}
                                    onNavigate={onNavigate}
                                    hasWorkingWorker={workingHubIds.has(session.id)}
                                    engineBadge
                                />
                            ))}
                        </SmoothCollapsible>
                    </View>
                )}
                </View>
            </ScrollView>
            {Platform.OS === 'web' && <SidebarScrollFades ref={scrollFadesRef} color={surfaceBg} />}
            </View>
            {!hideSearch && searchPlacement === 'bottom' && (
                <View style={{ paddingTop: 6, paddingBottom: 7 }}>
                    <SessionSearchRow query={query} onQueryChange={setQuery} onNavigate={onNavigate} />
                </View>
            )}
            {!hideAccount && (
                <View
                    {...(Platform.OS === 'web' ? { dataSet: { lmcTourAnchor: 'drawer-account-settings' } } : {})}
                    style={[styles.footer, searchPlacement === 'bottom' && { paddingTop: 3 }]}
                >
                    <DingtalkLinkPrompt inset={4} />
                    <AccountSettingsRow onNavigate={onNavigate} menuPanelRef={accountMenuPanelRef} />
                </View>
            )}
        </View>
    );
});
