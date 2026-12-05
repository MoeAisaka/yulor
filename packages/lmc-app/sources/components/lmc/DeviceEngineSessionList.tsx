import { openMachineDetails } from '@/components/lmc/MachineDialog';
import { conversationRowPadding } from '@/constants/PersonalizationStyles';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { motionDuration } from '@/sync/personalization';
import * as React from 'react';
import { View, ScrollView, TextInput, Platform } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { usePathname, useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { Text } from '@/components/StyledText';
import { HorizontalScrollView } from '@/components/HorizontalScrollView';
import { Typography } from '@/constants/Typography';
import { storage, useAllMachines, useAllSessions, useIsDataReady, useLocalSetting, useSessionUnread, useSetting } from '@/sync/storage';
import { useAdminSharingOverview } from '@/sync/adminSharingOverview';
import { partitionSessionsByAccount, type LmcAccountSessionGroup, type LmcMultiSharedGroup, type SessionShareLabel } from '@/utils/lmc/accountSessionGroups';
import { openSessionInSplitView } from '@/utils/lmc/splitPane';
import { useLockedChatsStore } from '@/utils/lmc/lockedChats';
import { openLockedChatsPinModal } from './LockedChatsPinModal';
import type { Session } from '@/sync/storageTypes';
import { getSessionName } from '@/utils/sessionUtils';
import { Image } from 'expo-image';
import { ProjectAvatarButton } from '@/components/ProjectAvatarButton';
import { SortableSessionRows } from '@/components/SortableSessionRows';
import { buildDeviceEngineGroups, engineKeyForSession, flattenDeviceSessions, isHiddenWorkerSession, machineDisplayName, type LmcDeviceGroup, type LmcEngineGroup } from '@/utils/lmc/deviceEngineGroups';
import { listArchiveRule } from '@/sync/sessionArchive';
import type { Machine } from '@/sync/storageTypes';
import { resolveSessionRowTone } from './sessionRowTone';
import { ProviderIcon } from '@/components/ProviderIcon';
import { useMachine } from '@/sync/storage';
import { resolveSessionModelDisplay } from './sessionModelDisplay';

const deviceCollapsedById = new Map<string, boolean>();
const accountCollapsedById = new Map<string, boolean>();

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
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { SESSION_ROW_MENU_STYLE, useSessionRowMenu } from '@/hooks/useSessionRowMenu';
import { SessionActionsPopover } from '@/components/SessionActionsPopover';
import { SessionStatusRing } from './SessionStatusRing';
import { AccountSettingsRow } from './AccountSettingsRow';
import { lmcColors } from './lmcColors';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { t } from '@/text';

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
    deviceHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 8, paddingRight: 8, paddingTop: 14, paddingBottom: 6, borderRadius: 10 },
    groupChevron: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
    hubChevron: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
    deviceName: { fontSize: 15, color: theme.colors.text, ...Typography.default('semiBold') },
    deviceMeta: { flex: 1, minWidth: 0, fontSize: 12, color: theme.colors.textSecondary, ...Typography.default() },
    badge: { paddingHorizontal: 6, borderRadius: 999, minWidth: 18, alignItems: 'center' },
    badgeText: { fontSize: 11, lineHeight: 16, color: '#fff', ...Typography.default('semiBold') },
    engineHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 8, paddingTop: 8, paddingBottom: 2 },
    engineGroup: { position: 'relative' },
    engineGuide: { position: 'absolute', left: 19, top: 2, bottom: 6, width: StyleSheet.hairlineWidth, zIndex: 2 },
    engineAvatar: { width: 22, height: 22, borderRadius: 7, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
    engineName: { fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold') },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 24, paddingHorizontal: 10, paddingVertical: conversationRowPadding(), borderRadius: 12, alignSelf: 'stretch', minHeight: 40 },
    // The list's type scale: titles 14, meta 11, pills 10.5. Three steps and no others.
    rowLine: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
    metaText: { fontSize: 11, lineHeight: 15, ...Typography.default() },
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
    taskRow: { marginRight: 4, paddingLeft: 6, paddingRight: 10, paddingVertical: 4, minHeight: 34, flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
    taskScroll: { flex: 1, minWidth: 0 },
    taskTitle: { flexShrink: 0, fontSize: 13, lineHeight: 19, color: theme.colors.text, ...Typography.default() },
    dots: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
    rowPressed: { backgroundColor: theme.colors.surfacePressed },
    title: { fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default() },
    titleStrong: { ...Typography.default('semiBold') },
    status: { fontSize: 11, lineHeight: 14, ...Typography.default() },
    trailing: { fontSize: 11, lineHeight: 16, ...Typography.default() },
    empty: { padding: 24, fontSize: 13, textAlign: 'center', color: theme.colors.textSecondary, ...Typography.default() },
    footer: { paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.divider },
}));

export interface SessionSearchRowProps {
    query: string;
    onQueryChange: (value: string) => void;
    onNavigate?: () => void;
}

/** Search field plus the new-session button; the sidebar renders it in its own capsule. */
export const SessionSearchRow = React.memo(({ query, onQueryChange, onNavigate }: SessionSearchRowProps) => {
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

    return (
        <View style={styles.searchRow} onLayout={(event) => setRowWidth(event.nativeEvent.layout.width)}>
            <Animated.View style={[{ flex: 1, minWidth: 0 }, composeStyle]} pointerEvents={open ? 'none' : 'auto'}>
                <Pressable
                    accessibilityRole="button"
                    {...(Platform.OS === 'web' ? {dataSet: {lmcAccentAction: 'true'}} : {})}
                    accessibilityLabel={t('lmc.list.newSession')}
                    onPress={() => { onNavigate?.(); router.navigate('/new'); }}
                    style={({ pressed }) => [
                        styles.composePrimary,
                        lmcElevation(theme, 2),
                        { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                    ]}
                >
                    <Ionicons name="create-outline" size={18} color="#FFFFFF" />
                    <Text style={[styles.composeLabel, { color: '#FFFFFF' }]}>{t('lmc.list.newSession')}</Text>
                </Pressable>
            </Animated.View>
            <Pressable
                accessibilityRole="button"
                accessibilityLabel={open ? t('lmc.list.closeSearch') : t('lmc.list.search')}
                accessibilityState={{ expanded: open }}
                onPress={() => { if (open) close(); else { setSearching(true); setTimeout(() => inputRef.current?.focus(), 120); } }}
                style={({ pressed }) => [styles.searchToggle, { backgroundColor: open ? 'transparent' : colors.subtle, opacity: pressed ? 0.75 : 1 }]}
            >
                <Ionicons name={open ? 'close' : 'search-outline'} size={18} color={theme.colors.text} />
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
}

function useSelectedSessionId(): string | undefined {
    const pathname = usePathname();
    return React.useMemo(() => {
        const match = pathname.match(/^\/session\/([^/]+)/);
        return match ? decodeURIComponent(match[1]) : undefined;
    }, [pathname]);
}

/** Re-renders every 15s so the "12s" elapsed counters stay honest. */
function useTicker(active: boolean): number {
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
        if (!active) return;
        const timer = setInterval(() => setNow(Date.now()), 15_000);
        return () => clearInterval(timer);
    }, [active]);
    return now;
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
const SessionRow = React.memo(({ session, selected, now, onNavigate, engineBadge = false, suffix, alert = false, meta, indent = 24 }: { session: Session; selected: boolean; now: number; onNavigate?: () => void; engineBadge?: boolean; suffix?: string | null; /** One of this worker's tasks is waiting on a person. Shown by the task rows, never by the session's own mark. */ alert?: boolean; meta?: RowMeta | null; indent?: number }) => {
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
    const tone = resolveSessionRowTone({ lineTone: line.tone, unread, taskAttention: alert });
    const background = tone === 'attention' ? colors.attentionSoft : selected ? colors.rowSelected : undefined;
    // The status mark is the row's only trailing element now, so it stays put
    // instead of stepping aside for a hover button.
    const showRing = tone === 'working' || tone === 'attention' || tone === 'done';
    const outerProps = Platform.OS === 'web' ? (outerMenuProps as any) : {};
    const title = getSessionName(session);
    const secondLine = meta && (meta.device || meta.engine || (meta.extras && meta.extras.length) || meta.toggle);
    const hasNestedToggle = Platform.OS === 'web' && !!meta?.toggle;
    return (
        <View {...outerProps} style={{ width: '100%', minWidth: 0 }}>
            <Pressable
                {...(Platform.OS === 'web' && selected ? { dataSet: { lmcTourAnchor: 'active-session-row' } } : {})}
                accessibilityRole="button"
                accessibilityLabel={`${title}，${line.text}`}
                onPress={(e: any) => {
                    if (Platform.OS === 'web' && e?.nativeEvent?.altKey) {
                        e.preventDefault?.();
                        openSessionInSplitView(session.id);
                        return;
                    }
                    onNavigate?.();
                    navigate(session.id);
                }}
                style={({ pressed }) => [styles.row, { marginLeft: indent }, background ? { backgroundColor: background } : null, Platform.OS !== 'web' && pressed && !background && styles.rowPressed, SESSION_ROW_MENU_STYLE]}
                {...menuProps}
            >
                {contextHitOverlay}
                <View pointerEvents={hasNestedToggle ? 'box-none' : undefined} style={[{ flex: 1, minWidth: 0, gap: 3 }, hasNestedToggle ? ({ zIndex: 2 } as any) : null]}>
                    <View pointerEvents={hasNestedToggle ? 'none' : undefined} style={styles.rowLine}>
                        {engineBadge && !meta && <EngineBadge session={session} />}
                        <Text numberOfLines={1} style={[styles.title, { flexShrink: 1 }, bracketTrim(title), tone === 'attention' && styles.titleStrong, tone === 'offline' && { color: colors.placeholder }]}>{title}</Text>
                        {isSplitTarget && (
                            <Ionicons name="browsers-outline" size={13} color={colors.brandInk} testID="session-row-split-badge" />
                        )}
                        <View style={{ flex: 1 }} />
                        {!!suffix && !meta && <Text numberOfLines={1} style={[styles.suffix, { color: colors.tertiary }]}>{suffix}</Text>}
                    </View>
                    {secondLine && (
                        <View pointerEvents={hasNestedToggle ? 'box-none' : undefined} style={styles.rowLine}>
                            <View pointerEvents={hasNestedToggle ? 'none' : undefined} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minWidth: 0 }}>
                                {!!meta!.device && <><Ionicons name="laptop-outline" size={12} color={colors.tertiary} /><Text numberOfLines={1} style={[styles.metaText, { color: colors.tertiary, maxWidth: 96 }]}>{meta!.device}</Text></>}
                                {!!meta!.engine && <ProviderIcon kind={meta!.engine} size={12} />}
                                {(meta!.extras ?? []).map((extra, index) => <Text key={index} numberOfLines={1} style={[styles.metaText, { color: colors.tertiary, flexShrink: 1 }]}>{extra}</Text>)}
                                {meta!.fastMode && <SessionFastModeIcon />}
                            </View>
                            {meta!.toggle && (
                                <Pressable accessibilityRole="button" accessibilityState={{ expanded: meta!.toggle.open }} onPress={(e) => { e.stopPropagation?.(); meta!.toggle!.onToggle(); }} hitSlop={6} style={({ pressed }) => [{ borderRadius: 6 }, styles.toggle, pressed && { opacity: 0.6 }]}>
                                    {!!meta!.toggle.label && <Text style={[styles.metaText, { color: colors.tertiary }]}>{meta!.toggle.label}</Text>}
                                    <Ionicons name={meta!.toggle.open ? 'chevron-down' : 'chevron-forward'} size={12} color={colors.tertiary} />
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
 * The "MacMini → Claude" level carries the project avatar: the engine icon by
 * default, or whatever the user picked through the same customize menu the
 * old project cards had. Stored under `projectAvatarOverrides` keyed by
 * device + engine.
 */
const EngineHeader = React.memo(({ group, engine }: { group: LmcDeviceGroup; engine: LmcEngineGroup }) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const avatarKey = `lmc:${group.machineId ?? 'unknown'}:${engine.key}`;
    const override = useSetting('projectAvatarOverrides')[avatarKey];
    const source = override?.uri ? { uri: override.uri } : ENGINE_ICONS[engine.key] ?? null;
    return (
        <View style={styles.engineHeader}>
            <ProjectAvatarButton projectId={avatarKey} ordinary projectName={`${group.name} · ${engine.label}`} hasCustomAvatar={!!override}>
                <View style={[styles.engineAvatar, { backgroundColor: colors.subtle }]}>
                    {source
                        ? <Image source={source} placeholder={override?.thumbhash ? { thumbhash: override.thumbhash } : undefined} style={{ width: 22, height: 22 }} contentFit="cover" />
                        : <Ionicons name="hardware-chip-outline" size={14} color={colors.tertiary} />}
                </View>
                <Text style={styles.engineName}>{engine.label}</Text>
                <Text style={[styles.engineName, { color: colors.placeholder, ...Typography.default() }]}>{engine.sessions.length}</Text>
            </ProjectAvatarButton>
        </View>
    );
});

const DeviceSection = React.memo(({ group, selectedSessionId, now, onNavigate, onDropOn, shareLabelBySessionId, forceExpanded = false }: { group: LmcDeviceGroup; selectedSessionId?: string; now: number; onNavigate?: () => void; onDropOn?: (sessionId: string, target: string) => void; shareLabelBySessionId?: Record<string, SessionShareLabel>; forceExpanded?: boolean }) => {
    const { theme } = useUnistyles();
    const agentDefaultOverrides = useSetting('agentDefaultOverrides');
    const catalogMachine = useMachine(group.machineId ?? '');
    const modelDisplayOf = (session: Session) => resolveSessionModelDisplay(session, agentDefaultOverrides, t as any, catalogMachine?.metadata);
    const groupByEngine = useSetting('sessionListGroupByEngine');
    const colors = lmcColors(theme);
    const router = useRouter();
    const deviceKey = group.machineId ?? group.name;
    const [collapsedState, setCollapsedState] = React.useState(() => deviceCollapsedById.get(deviceKey) ?? true);
    const collapsed = forceExpanded ? false : collapsedState;
    // Collapse animates rather than cutting: the device's rows slide up behind
    // its header, and the chevron turns with them.
    const [bodyHeight, setBodyHeight] = React.useState(0);
    const [expandedSettled, setExpandedSettled] = React.useState(!collapsed);
    const motion = usePersonalizationMotion();
    const progress = useSharedValue(collapsed ? 0 : 1);
    React.useEffect(() => {
        if (collapsed) setExpandedSettled(false);
        progress.value = withTiming(
            collapsed ? 0 : 1,
            { duration: motionDuration(motion, collapsed ? 200 : 260), easing: Easing.out(Easing.cubic) },
            (done) => { if (done && !collapsed) runOnJS(setExpandedSettled)(true); },
        );
    }, [collapsed, progress, motion]);
    // Once open, the wrapper hands height back to the content so a dragged row
    // can lift out of it without being clipped.
    const bodyStyle = useAnimatedStyle(() => (expandedSettled
        // 'auto', not an omitted key: Reanimated keeps the last height it
        // wrote, so a group whose rows were archived kept its old height as
        // a blank gap until reload.
        ? { height: 'auto' as const, opacity: 1 }
        : { height: bodyHeight ? progress.value * bodyHeight : collapsed ? 0 : undefined, opacity: progress.value }));
    const chevronStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${-90 + progress.value * 90}deg` }] }));
    const toggleCollapsed = React.useCallback(() => {
        if (forceExpanded) return;
        setCollapsedState((prev) => {
            const next = !prev;
            deviceCollapsedById.set(deviceKey, next);
            return next;
        });
    }, [deviceKey, forceExpanded]);

    const buildRowMeta = (session: Session, includeEngine: boolean): RowMeta => {
        const { modelName: model, fastMode } = modelDisplayOf(session);
        const rawEngine = engineKeyForSession(session);
        const engine = includeEngine ? (rawEngine === 'other' ? null : rawEngine) : undefined;
        const shareTag = formatSessionShareTag(shareLabelBySessionId?.[session.id]);
        if (!group.shared) {
            return {
                ...(includeEngine ? { engine } : {}),
                extras: [shareTag ?? '', model ?? ''].filter(Boolean),
                fastMode,
            };
        }
        const accessBadge = shareTag ?? (session.accessActions?.includes('send')
            ? t('lmc.sharing.badgeCollaborative')
            : t('lmc.sharing.badgeReadOnly'));
        const rawPath = session.metadata?.path?.trim() ?? '';
        const folderSegment = rawPath
            ? rawPath.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean).pop() ?? ''
            : '';
        const sessionTitle = getSessionName(session);
        const showFolder = Boolean(folderSegment && !sessionTitle.includes(folderSegment));
        return {
            device: session.metadata?.host?.trim() || null,
            ...(includeEngine ? { engine } : {}),
            extras: [accessBadge, model ?? '', showFolder ? folderSegment : ''].filter(Boolean),
            fastMode,
        };
    };

    const meta = group.shared ? t('lmc.sharing.perSessionGrant') : [group.sharedDevice ? t('lmc.sharing.sharedDevice') : null, group.agentVersion ? `Agent ${group.agentVersion}` : null, group.online ? null : t('lmc.list.offline')].filter(Boolean).join(' · ');
    return (
        <View>
            <View style={styles.deviceHeader}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={group.shared ? t('lmc.sharing.sharedSessionsA11y') : group.sharedDevice ? t('lmc.sharing.sharedDeviceA11y', { name: group.name }) : t('lmc.list.deviceDetail', { name: group.name })}
                    disabled={!group.machineId || group.shared || group.sharedDevice}
                    onPress={() => { onNavigate?.(); group.machineId && openMachineDetails(group.machineId); }}
                    style={({ pressed }) => ({ borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, marginLeft: -8, flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8, opacity: Platform.OS !== 'web' && pressed ? 0.6 : 1 })}
                >
                    <Ionicons name={group.shared ? "people-outline" : "laptop-outline"} size={18} color={group.online ? theme.colors.text : colors.placeholder} />
                    <Text style={[styles.deviceName, !group.online && { color: colors.placeholder }]}>{group.name}</Text>
                    <Text numberOfLines={1} style={styles.deviceMeta}>{meta}</Text>
                </Pressable>
                {group.attentionCount > 0 && (
                    <View style={[styles.badge, { backgroundColor: colors.attention }]}><Text style={styles.badgeText}>{group.attentionCount}</Text></View>
                )}
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={collapsed ? t('lmc.list.expand') : t('lmc.list.collapse')}
                    accessibilityState={{ expanded: !collapsed }}
                    onPress={toggleCollapsed}
                    hitSlop={8}
                    style={({ pressed }) => [styles.groupChevron, { borderRadius: 8, opacity: pressed ? 0.6 : 1 }]}
                >
                    <Animated.View style={chevronStyle}>
                        <Ionicons name="chevron-down" size={16} color={theme.colors.textSecondary} />
                    </Animated.View>
                </Pressable>
            </View>
            <Animated.View pointerEvents={collapsed ? 'none' : 'auto'} aria-hidden={collapsed} importantForAccessibility={collapsed ? 'no-hide-descendants' : 'auto'} style={[{ overflow: expandedSettled ? 'visible' : 'hidden' }, bodyStyle]}>
            <View onLayout={(event) => {
                const next = Math.round(event.nativeEvent.layout.height);
                setBodyHeight((current) => (Math.abs(current - next) < 1 ? current : next));
            }}>
            {groupByEngine ? group.engines.map((engine) => (
                <View key={engine.key}>
                    <EngineHeader group={group} engine={engine} />
                    <View style={styles.engineGroup}>
                        <SortableSessionRows
                            groupId={`lmc:${group.machineId ?? 'unknown'}:${engine.key}`}
                            sessions={engine.sessions}
                            highlightInset={24}
                            ownDropTarget="ungroup"
                            onDropOn={onDropOn}
                            renderRow={(session) => (
                                <SessionRow key={session.id} session={session} selected={session.id === selectedSessionId} now={now} onNavigate={onNavigate} meta={buildRowMeta(session, false)} />
                            )}
                        />
                        {/* Drawn after the rows so a selected or hovered row never
                            paints over the line that shows what it belongs to. */}
                        <View pointerEvents="none" style={[styles.engineGuide, { backgroundColor: theme.colors.divider }]} />
                    </View>
                </View>
            )) : group.engines.length > 0 && (
                // One list per device, engines interleaved by when work started
                // and named by a badge on the row. Its drag order is kept under
                // the device alone, separate from the per-engine orders above,
                // so switching layouts never reshuffles either.
                <View style={styles.engineGroup}>
                    <SortableSessionRows
                        groupId={`lmc:${group.machineId ?? 'unknown'}`}
                        sessions={flattenDeviceSessions(group)}
                        highlightInset={24}
                        ownDropTarget="ungroup"
                        onDropOn={onDropOn}
                        renderRow={(session) => (
                            <SessionRow key={session.id} session={session} selected={session.id === selectedSessionId} now={now} onNavigate={onNavigate} meta={buildRowMeta(session, true)} />
                        )}
                    />
                    <View pointerEvents="none" style={[styles.engineGuide, { backgroundColor: theme.colors.divider }]} />
                </View>
            )}
            {group.engines.length === 0 && (
                <Text style={[styles.status, { color: colors.placeholder, paddingLeft: 14, paddingBottom: 6 }]}>{t('lmc.list.noSessionsOnDevice')}</Text>
            )}
            </View>
            </Animated.View>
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
    sessions,
    archived,
    totalCount,
    attentionCount,
    machines,
    selectedSessionId,
    now,
    onNavigate,
    shareLabelBySessionId,
    forceExpanded = false,
}: {
    sectionId: string;
    title: string;
    icon: 'person-outline' | 'people-outline';
    sessions: Session[];
    archived: Session[];
    totalCount: number;
    attentionCount: number;
    machines: Machine[];
    selectedSessionId?: string;
    now: number;
    onNavigate?: () => void;
    shareLabelBySessionId: Record<string, SessionShareLabel>;
    forceExpanded?: boolean;
}) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const agentDefaultOverrides = useSetting('agentDefaultOverrides');
    const [collapsedState, setCollapsedState] = React.useState(() => accountCollapsedById.get(sectionId) ?? true);
    const collapsed = forceExpanded ? false : collapsedState;
    const [archivedOpen, setArchivedOpen] = React.useState(false);
    const [bodyHeight, setBodyHeight] = React.useState(0);
    const [expandedSettled, setExpandedSettled] = React.useState(!collapsed);
    const motion = usePersonalizationMotion();
    const progress = useSharedValue(collapsed ? 0 : 1);

    React.useEffect(() => {
        if (collapsed) setExpandedSettled(false);
        progress.value = withTiming(
            collapsed ? 0 : 1,
            { duration: motionDuration(motion, collapsed ? 200 : 260), easing: Easing.out(Easing.cubic) },
            (done) => { if (done && !collapsed) runOnJS(setExpandedSettled)(true); },
        );
    }, [collapsed, progress, motion]);

    const toggle = React.useCallback(() => {
        if (forceExpanded) return;
        setCollapsedState((prev) => {
            const next = !prev;
            accountCollapsedById.set(sectionId, next);
            return next;
        });
    }, [sectionId, forceExpanded]);

    const bodyStyle = useAnimatedStyle(() => (expandedSettled
        ? { height: 'auto' as const, opacity: 1 }
        : { height: bodyHeight ? progress.value * bodyHeight : collapsed ? 0 : undefined, opacity: progress.value }));
    const chevronStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${-90 + progress.value * 90}deg` }] }));

    const machineById = React.useMemo(() => new Map(machines.map((m) => [m.id, m])), [machines]);

    const buildRowMeta = (session: Session): RowMeta => {
        const machine = session.metadata?.machineId ? machineById.get(session.metadata.machineId) : undefined;
        const device = machine ? machineDisplayName(machine, session.metadata?.host ?? '') : (session.metadata?.host?.trim() || null);
        const rawEngine = engineKeyForSession(session);
        const engine = rawEngine === 'other' ? null : rawEngine;
        const { modelName, effortName, fastMode } = resolveSessionModelDisplay(session, agentDefaultOverrides, t as any, machine?.metadata);
        const modelSummary = [modelName, effortName].filter(Boolean).join(' · ');
        const shareTag = formatSessionShareTag(shareLabelBySessionId[session.id]);
        return {
            device,
            engine,
            extras: [shareTag ?? '', modelSummary].filter(Boolean),
            fastMode,
        };
    };

    return (
        <View style={{ marginTop: 4 }} testID={`account-group-${sectionId}`}>
            <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: !collapsed }}
                onPress={toggle}
                style={({ pressed }) => [styles.deviceHeader, Platform.OS !== 'web' && pressed && styles.rowPressed]}
            >
                <Ionicons name={icon} size={17} color={colors.brandInk} />
                <Text numberOfLines={1} style={[styles.deviceName, { flexShrink: 1 }]}>{title}</Text>
                <Text numberOfLines={1} style={styles.deviceMeta}>{totalCount}</Text>
                {attentionCount > 0 && (
                    <View style={[styles.badge, { backgroundColor: colors.attention }]}><Text style={styles.badgeText}>{attentionCount}</Text></View>
                )}
                <Animated.View style={[styles.groupChevron, chevronStyle]}>
                    <Ionicons name="chevron-down" size={16} color={theme.colors.textSecondary} />
                </Animated.View>
            </Pressable>
            <Animated.View pointerEvents={collapsed ? 'none' : 'auto'} aria-hidden={collapsed} importantForAccessibility={collapsed ? 'no-hide-descendants' : 'auto'} style={[{ overflow: expandedSettled ? 'visible' : 'hidden' }, bodyStyle]}>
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
                            indent={16}
                            meta={buildRowMeta(session)}
                        />
                    ))}
                    {archived.length > 0 && (
                        <ArchivedSection
                            sessions={archived}
                            open={archivedOpen}
                            onToggle={() => setArchivedOpen((v) => !v)}
                            selectedSessionId={selectedSessionId}
                            now={now}
                            onNavigate={onNavigate}
                            nested
                            buildRowMeta={buildRowMeta}
                        />
                    )}
                </View>
            </Animated.View>
        </View>
    );
});

/**
 * The approved LMC session list: device → Claude / Codex → session, with the
 * status ring and one line of "what the agent is doing" per row. Shared by
 * the desktop sidebar and the phone floating drawer.
 */
export const DeviceEngineSessionList = React.memo(({ onNavigate, accountMenuPanelRef, hideSearch, hideAccount, query: controlledQuery, contentPaddingBottom = 8 }: DeviceEngineSessionListProps) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const router = useRouter();
    const sessions = useAllSessions();
    const machines = useAllMachines({ includeOffline: true });
    const isDataReady = useIsDataReady();
    const selectedSessionId = useSelectedSessionId();
    const [ownQuery, setQuery] = React.useState('');
    const query = controlledQuery ?? ownQuery;
    const sharingOverview = useAdminSharingOverview(sessions.length);

    const lockedSessionIds = useSetting('lockedSessionIds');
    const lockedChatsPinHash = useSetting('lockedChatsPinHash');
    const lockedUnlocked = useLockedChatsStore((state) => state.unlocked);
    const [archivedOpen, setArchivedOpen] = React.useState(false);
    const { groups, multiShared, accountGroups, shareLabelBySessionId, archived, lockedSessions } = React.useMemo(() => {
        const isArchived = listArchiveRule(machines);
        const lockedSet = new Set(lockedSessionIds);
        const visibleSessions = sessions.filter((s) => !isHiddenWorkerSession(s));
        const lockedList = visibleSessions.filter((s) => lockedSet.has(s.id));
        const unlockedList = visibleSessions.filter((s) => !lockedSet.has(s.id));
        const q = query.trim().toLowerCase();
        const visible = q ? unlockedList.filter((s) => getSessionName(s).toLowerCase().includes(q) || (s.metadata?.path ?? '').toLowerCase().includes(q)) : unlockedList;
        const partitioned = partitionSessionsByAccount({
            sessions: visible,
            isAdmin: sharingOverview.isAdmin,
            groupByAccount: true,
            currentAccountId: sharingOverview.accountId,
            outboundGrantsBySessionId: sharingOverview.outboundGrantsBySessionId,
            memberNameById: sharingOverview.memberNameById,
            unknownAccountLabel: t('lmc.sharing.unknownAccountLabel'),
            isArchived,
            splitHubs: false,
        });
        const built = buildDeviceEngineGroups(partitioned.ownRest, machines, { includeArchived: false, isArchived });
        return {
            groups: q ? built.filter((g) => g.engines.length > 0) : built,
            multiShared: partitioned.multiShared,
            accountGroups: partitioned.accountGroups,
            shareLabelBySessionId: partitioned.shareLabelBySessionId,
            archived: partitioned.ownArchived,
            lockedSessions: lockedList,
        };
    }, [sessions, machines, query, lockedSessionIds, sharingOverview]);

    const anyWorking = React.useMemo(() => sessions.some((s) => s.thinking && s.presence === 'online'), [sessions]);
    const now = useTicker(anyWorking);

    return (
        <View style={styles.root}>
            {!hideSearch && (
                <SessionSearchRow query={query} onQueryChange={setQuery} onNavigate={onNavigate} />
            )}
            {/* The bar moves to the left edge, clear of the row's ⋮ button:
                the scroller runs RTL and the content is flipped back. */}
            <ScrollView
                style={[
                    styles.scroll,
                    // The scroller reaches past its card's padding so the bar
                    // rides the card's inner edge instead of grazing the device
                    // icons; the content is padded back to where it was.
                    // Centred in the card's gutter — flush left it grazed the
                    // border, flush right it grazed the device icons — and held
                    // clear of the top and bottom so it follows the card's radius.
                    Platform.OS === 'web' && ({ direction: 'rtl', marginLeft: -4, marginVertical: 6 } as any),
                ]}
                contentContainerStyle={[
                    { paddingBottom: contentPaddingBottom },
                    Platform.OS === 'web' && ({ direction: 'ltr', paddingLeft: 4 } as any),
                ]}
                keyboardShouldPersistTaps="handled"
            >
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
                {isDataReady && groups.length === 0 && !multiShared && accountGroups.length === 0 && (
                    <Text style={styles.empty}>{query ? t('lmc.list.noMatches') : t('lmc.list.noDevices')}</Text>
                )}
                <View>
                {isDataReady && groups.map((group) => (
                    <DeviceSection key={group.machineId ?? 'unknown'} group={group} selectedSessionId={selectedSessionId} now={now} onNavigate={onNavigate} shareLabelBySessionId={shareLabelBySessionId} forceExpanded={Boolean(query.trim())} />
                ))}
                </View>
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
                        forceExpanded={Boolean(query.trim())}
                    />
                )}
                {isDataReady && accountGroups.map((acctGroup) => (
                    <AccountSessionsSection
                        key={`acct:${acctGroup.accountId}`}
                        sectionId={acctGroup.accountId}
                        title={acctGroup.accountName}
                        icon="person-outline"
                        sessions={acctGroup.sessions}
                        archived={acctGroup.archived}
                        totalCount={acctGroup.totalCount}
                        attentionCount={acctGroup.attentionCount}
                        machines={machines}
                        selectedSessionId={selectedSessionId}
                        now={now}
                        onNavigate={onNavigate}
                        shareLabelBySessionId={shareLabelBySessionId}
                        forceExpanded={Boolean(query.trim())}
                    />
                ))}
                {archived.length > 0 && (
                    <ArchivedSection
                        sessions={archived}
                        open={archivedOpen}
                        onToggle={() => setArchivedOpen((v) => !v)}
                        selectedSessionId={selectedSessionId}
                        now={now}
                        onNavigate={onNavigate}
                    />
                )}
                {lockedSessions.length > 0 && !query.trim() && (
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
                        {lockedUnlocked && lockedSessions.map((session) => (
                            <SessionRow
                                key={session.id}
                                session={session}
                                selected={session.id === selectedSessionId}
                                now={now}
                                onNavigate={onNavigate}
                                engineBadge
                            />
                        ))}
                    </View>
                )}
            </ScrollView>
            {!hideAccount && (
                <View {...(Platform.OS === 'web' ? { dataSet: { lmcTourAnchor: 'drawer-account-settings' } } : {})} style={styles.footer}>
                    <AccountSettingsRow onNavigate={onNavigate} menuPanelRef={accountMenuPanelRef} />
                </View>
            )}
        </View>
    );
});
