import { isTimelineExpanded } from '@/utils/turnTimeline';
import * as React from 'react';
import { storage, useSession, useSessionMessages, useSetting } from "@/sync/storage";
import { isSessionTurnRunning } from '@/sync/sessionState';
import { useHasWorkingHubWorkers } from '@/hooks/useHubWorkerActivity';
import { TURN_STATUS_SLOT_HEIGHT, TurnLivenessRow } from './lmc/TurnLivenessRow';
import { SessionSleepPill } from './lmc/SessionSleepPill';
import { SessionLiaisonApprovalBar } from './lmc/InChatLiaisonCards';
import { sync } from '@/sync/sync';
import { ActivityIndicator, AppState, FlatList, NativeScrollEvent, NativeSyntheticEvent, Platform, View } from 'react-native';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { motionDuration } from '@/sync/personalization';
import { useCallback } from 'react';
import { useHeaderHeight } from '@/utils/responsive';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MessageView } from './MessageView';
import { AgentWorkGroupView, type ToolGroupLayoutAnchor, ToolGroupView } from './ToolGroupView';
import { Metadata, Session } from '@/sync/storageTypes';
import { ChatFooter } from './ChatFooter';
import { Message } from '@/sync/typesMessage';
import { DisplayItem, ToolGroupItem, isInvisibleMessage, latestTurnThinkingId, useGroupedMessages } from '@/hooks/useGroupedMessages';
import { buildTurnSavedFilesIndex } from '@/utils/lmc/turnSavedFiles';
import { attachInvertedMiddleClickAutoscroll } from '@/utils/lmc/invertedMiddleClickAutoscroll';
import { TurnSavedFilesIndexContext } from '@/components/markdown/TurnSavedFilesContext';
import { Octicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { lmcElevation, lmcSurfaceBorder } from './lmc/elevation';
import { lmcColors } from './lmc/lmcColors';
import { resolveControlMode } from '@/sync/controlHandoff';
import { usesControlledSessionUi } from '@/sync/rig';
import { buildAgentTurnCopyTextByMessageId } from '@/utils/agentTurnCopy';
import { buildMessageEngineMap } from '@/sync/messageEngine';
import { MessageEngineProvider } from './MessageEngineContext';
import { visibleTranscriptMessages } from '@/sync/queuedMessageVisibility';
import { CHAT_WIDE_WIDTH, ChatOuterGutterContext, computeChatOuterRightGutter, useChatMaxWidth } from './ChatWidthContext';
import { CHAT_PROMPT_NAVIGATION_GUTTER, ChatPromptNavigation, collectChatPrompts, isNavigableChatPromptMessage } from './ChatPromptNavigation';
import { useChatPromptJump } from './useChatPromptJump';
import { ChatSearchBar } from './lmc/ChatSearchBar';
import { touchTarget, uiStableGutter } from './ui/tokens';
import { t } from '@/text';
import { buildHubWorkerCardIndex, HubWorkerCardIndexProvider } from './lmc/hubWorkerCardIndex';
import { BrowserRunIndexProvider } from './lmc/InlineBrowserPreviewCard';
import { buildBrowserRunIndex } from '@/utils/lmc/browserToolRuns';
import { useWorkspaceBus } from './lmc/workspaceBusStore';
import { findMatchingDisplayItemIndices } from '@/utils/lmc/chatSearch';
import { ChatSearchActiveRowContext, ChatSearchQueryContext } from './ChatSearchHighlightContext';
import { useSearchHitCentering } from './useSearchHitCentering';
import { shouldShowStoppedByUserFooter } from '@/utils/stoppedByUserNotice';

const SCROLL_THRESHOLD = 300;
const DOCK_DETAILS_SHOW_OFFSET = 16;
const DOCK_DETAILS_HIDE_OFFSET = 48;
// Visual gap between the button's bottom edge and the composer card's top
// edge. scrollButtonInset is measured to the card itself, so this is exact.
const SCROLL_BUTTON_COMPOSER_GAP = 16;
// Fallback for non-floating layouts (tablet/web/landscape), where the list
// already ends at the input's top edge.
const SCROLL_BUTTON_DOCK_GAP = 4;
const SCROLL_BUTTON_MOVE_DURATION_MS = 220;
const SCROLL_BUTTON_MOVE_EASING = 'cubic-bezier(0.16, 1, 0.3, 1)';

const ChatScrollToBottomButton = React.memo(function ChatScrollToBottomButton(props: {
    bottomOffset: number;
    /** Web only: the pill fades in and out while mounted. */
    visible: boolean;
    onPress: () => void;
}) {
    const { theme } = useUnistyles();
    const motion = usePersonalizationMotion();
    const duration = motionDuration(motion, SCROLL_BUTTON_MOVE_DURATION_MS);
    const [armed, setArmed] = React.useState(false);

    // Arm the glide transition only after initial paint commits so first mount
    // lands directly above the dock instead of flying up from the bottom edge.
    React.useEffect(() => {
        if (typeof requestAnimationFrame !== 'function') {
            setArmed(true);
            return;
        }
        let raf2: number | null = null;
        const raf1 = requestAnimationFrame(() => {
            raf2 = requestAnimationFrame(() => setArmed(true));
        });
        return () => {
            cancelAnimationFrame(raf1);
            if (raf2 !== null) cancelAnimationFrame(raf2);
        };
    }, []);

    const animatedOffset = useSharedValue(props.bottomOffset);
    React.useEffect(() => {
        if (Platform.OS === 'web') return;
        if (!armed || duration <= 0) {
            animatedOffset.value = props.bottomOffset;
            return;
        }
        animatedOffset.value = withTiming(props.bottomOffset, {
            duration,
            easing: Easing.bezier(0.16, 1, 0.3, 1),
            reduceMotion: ReduceMotion.System,
        });
    }, [animatedOffset, armed, duration, props.bottomOffset]);

    const nativePositionStyle = useAnimatedStyle(() => ({
        transform: [{ translateY: -animatedOffset.value }],
    }));

    const webPositionStyle = Platform.OS === 'web'
        ? ({
            transform: [{ translateY: -props.bottomOffset }],
            transitionProperty: armed && duration > 0 ? 'transform' : 'none',
            transitionDuration: armed && duration > 0 ? `${duration}ms` : '0ms',
            transitionTimingFunction: SCROLL_BUTTON_MOVE_EASING,
            willChange: armed && duration > 0 ? 'transform' : 'auto',
        } as object)
        : null;

    const Container = Platform.OS === 'web' ? View : Animated.View;

    return (
        <Container
            pointerEvents="box-none"
            testID="chat-scroll-to-bottom-container"
            style={[
                styles.scrollButtonContainer,
                Platform.OS === 'web' ? webPositionStyle : nativePositionStyle,
            ]}
        >
            <View {...(Platform.OS === 'web' ? { dataSet: { yulorScrollPill: props.visible ? 'shown' : 'hidden' } } : {})}>
            <Pressable
                testID="chat-scroll-to-bottom-button"
                accessibilityRole="button"
                accessibilityLabel={t('lmc.workspace.scrollToLatest')}
                {...touchTarget(32)}
                style={({ pressed }) => [
                    styles.scrollButton,
                    pressed ? styles.scrollButtonPressed : styles.scrollButtonDefault,
                ]}
                onPress={props.onPress}
            >
                <Octicons name="arrow-down" size={14} color={theme.colors.textSecondary} />
            </Pressable>
            </View>
        </Container>
    );
});

export const ChatList = React.memo((props: {
    session: Session;
    promptNavigation?: boolean;
    topContentInset?: number;
    bottomContentInset?: number;
    /** Distance from the screen bottom to the composer. Independent of status-chrome fade. */
    scrollButtonInset?: number;
    headerOverlayHeight?: number;
    onHeaderBackdropVisibilityChange?: (visible: boolean) => void;
    onBottomDockVisibilityChange?: (visible: boolean) => void;
}) => {
    const { messages, hasMoreOlder, isLoadingOlder } = useSessionMessages(props.session.id);
    const transcriptMessages = React.useMemo(
        () => visibleTranscriptMessages(messages, props.session.agentState?.queue),
        [messages, props.session.agentState?.queue],
    );
    return (
        <ChatListInternal
            metadata={props.session.metadata}
            sessionId={props.session.id}
            sessionShared={Boolean(props.session.shared)}
            sessionOwnerAccountId={props.session.ownerAccountId ?? null}
            messages={transcriptMessages}
            hasMoreOlder={hasMoreOlder}
            isLoadingOlder={isLoadingOlder}
            promptNavigation={props.promptNavigation}
            topContentInset={props.topContentInset}
            bottomContentInset={props.bottomContentInset}
            scrollButtonInset={props.scrollButtonInset}
            headerOverlayHeight={props.headerOverlayHeight}
            onHeaderBackdropVisibilityChange={props.onHeaderBackdropVisibilityChange}
            onBottomDockVisibilityChange={props.onBottomDockVisibilityChange}
        />
    )
});

const ListHeader = React.memo((props: { isLoadingOlder: boolean; topContentInset?: number }) => {
    const headerHeight = useHeaderHeight();
    const safeArea = useSafeAreaInsets();
    // ListFooterComponent on an inverted FlatList renders at the visual top
    // — that is exactly where the spinner for "loading older messages"
    // belongs. The spacer below keeps the header bar from clipping the
    // oldest message.
    return (
        <View>
            {props.isLoadingOlder && (
                <View style={{ paddingVertical: 12, alignItems: 'center', justifyContent: 'center' }}>
                    <ActivityIndicator size="small" />
                </View>
            )}
            <View
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    height: props.topContentInset ?? headerHeight + safeArea.top + 32,
                }}
            />
        </View>
    );
});

const ListFooter = React.memo((props: { sessionId: string; stoppedByUser?: boolean }) => {
    const session = useSession(props.sessionId)!;
    const chatWidth = useChatMaxWidth();
    return (
        <View>
            <View testID="chat-turn-status-slot" style={{ minHeight: TURN_STATUS_SLOT_HEIGHT, justifyContent: 'center' }}>
                <TurnLivenessRow sessionId={props.sessionId} maxWidth={chatWidth} />
                <SessionSleepPill sessionId={props.sessionId} maxWidth={chatWidth} />
            </View>
            <SessionLiaisonApprovalBar key={props.sessionId} sessionId={props.sessionId} maxWidth={chatWidth} />
            <ChatFooter
                controlledByUser={usesControlledSessionUi(session.metadata) && (session.agentState?.controlledByUser || false)}
                stoppedByUser={props.stoppedByUser}
            />
        </View>
    )
});

const ChatListInternal = React.memo((props: {
    metadata: Metadata | null,
    sessionId: string,
    sessionShared: boolean,
    sessionOwnerAccountId: string | null,
    messages: Message[],
    hasMoreOlder: boolean,
    isLoadingOlder: boolean,
    promptNavigation?: boolean,
    topContentInset?: number,
    bottomContentInset?: number,
    scrollButtonInset?: number,
    headerOverlayHeight?: number,
    onHeaderBackdropVisibilityChange?: (visible: boolean) => void,
    onBottomDockVisibilityChange?: (visible: boolean) => void,
}) => {
    const { theme } = useUnistyles();
    const flatListRef = React.useRef<FlatList<DisplayItem>>(null);
    const chatWidth = useChatMaxWidth();
    const [viewport, setViewport] = React.useState({ width: 0, height: 0 });
    const gutter = chatWidth === CHAT_WIDE_WIDTH ? viewport.width * 0.05 : (viewport.width - chatWidth) / 2;
    const allowPromptNavigation = Platform.OS === 'web' && !!props.promptNavigation;
    const showPromptNavigation = allowPromptNavigation && viewport.width >= 680 && viewport.height >= 280;
    const [showScrollButton, setShowScrollButton] = React.useState(false);
    const [handoffListRevision, setHandoffListRevision] = React.useState(0);
    // Tracks whether the scroll-button is currently shown, so we only call
    // setShowScrollButton when the threshold is actually crossed instead of
    // on every scroll frame (60Hz). Without this guard, the entire list
    // parent re-renders on every wheel tick.
    const showScrollButtonRef = React.useRef(false);
    const headerBackdropVisibleRef = React.useRef(false);
    const bottomDockVisibleRef = React.useRef(true);
    const scrollMetricsRef = React.useRef({
        offsetY: 0,
        contentHeight: 0,
        viewportHeight: 0,
    });
    const preserveToolGroupAnchor = React.useCallback((anchor: ToolGroupLayoutAnchor) => {
        // Inverted FlatList rows keep their visual bottom edge fixed when their
        // height changes. Measure the pressed header after layout and offset the
        // list by the movement so details grow below it instead.
        requestAnimationFrame(() => {
            anchor.node.measureInWindow((_x, nextY, _width, height) => {
                if (!Number.isFinite(nextY) || height <= 0) {
                    return;
                }
                const adjustment = anchor.y - nextY;
                if (Math.abs(adjustment) < 0.5) {
                    return;
                }
                const nextOffset = Math.max(0, scrollMetricsRef.current.offsetY + adjustment);
                scrollMetricsRef.current.offsetY = nextOffset;
                flatListRef.current?.scrollToOffset({ offset: nextOffset, animated: false });
            });
        });
    }, []);
    // Subscribe only to narrow runtime fields so activeAt/thinkingAt heartbeats on live
    // sessions never re-render the transcript list while scrolling.
    const controlledByUser = storage((state) => {
        const s = state.sessions[props.sessionId];
        return Boolean(usesControlledSessionUi(s?.metadata) && s?.agentState?.controlledByUser);
    });
    const controlMode = resolveControlMode(controlledByUser);
    const previousControlModeRef = React.useRef(controlMode);

    React.useEffect(() => {
        if (previousControlModeRef.current === controlMode) {
            return;
        }
        previousControlModeRef.current = controlMode;
        if (Platform.OS !== 'web') {
            return;
        }
        if (showScrollButtonRef.current) {
            showScrollButtonRef.current = false;
            setShowScrollButton(false);
        }
        setHandoffListRevision((revision) => revision + 1);
    }, [controlMode]);

    // Collapse agent work between a user prompt and the final answer.
    // The same timeline stays mounted while a turn runs and after it ends.
    const groupToolCalls = useSetting('groupToolCalls');
    const hasPendingPermission = storage((state) => {
        const reqs = state.sessions[props.sessionId]?.agentState?.requests;
        return Boolean(reqs && Object.keys(reqs).length > 0);
    });
    const turnRunning = storage((state) => {
        const s = state.sessions[props.sessionId];
        return Boolean(s && isSessionTurnRunning(s));
    });
    const turnLifecycle = storage((state) => state.sessions[props.sessionId]?.turnLifecycle);
    const hasWorkingHubWorkers = useHasWorkingHubWorkers(props.sessionId);
    const isCurrentTurnRunning = turnRunning || hasPendingPermission || hasWorkingHubWorkers;
    const collapseCurrentTurn = !isCurrentTurnRunning;
    const workerCardIndex = React.useMemo(
        () => buildHubWorkerCardIndex(props.messages),
        [props.messages],
    );
    const browserRunIndex = React.useMemo(
        () => buildBrowserRunIndex(props.messages, { isInvisible: isInvisibleMessage, ignoredIds: workerCardIndex.absorbedMessageIds }),
        [props.messages, workerCardIndex.absorbedMessageIds],
    );
    const browserRuns = React.useMemo(() => ({ index: browserRunIndex, turnRunning }), [browserRunIndex, turnRunning]);
    // A published file the reply links to is drawn inside that reply, so its separate card steps aside.
    const turnSavedFiles = React.useMemo(
        () => buildTurnSavedFilesIndex(props.messages, { ignoredIds: workerCardIndex.absorbedMessageIds }),
        [props.messages, workerCardIndex.absorbedMessageIds],
    );
    const absorbedMessageIds = React.useMemo(
        () => (browserRunIndex.absorbedMessageIds.size > 0 || turnSavedFiles.absorbedMessageIds.size > 0
            ? new Set([...workerCardIndex.absorbedMessageIds, ...browserRunIndex.absorbedMessageIds, ...turnSavedFiles.absorbedMessageIds])
            : workerCardIndex.absorbedMessageIds),
        [browserRunIndex.absorbedMessageIds, turnSavedFiles.absorbedMessageIds, workerCardIndex.absorbedMessageIds],
    );
    const groupingOptions = React.useMemo(
        () => ({
            collapseCurrentTurn,
            timelineCurrentTurn: true,
            absorbedMessageIds,
        }),
        [collapseCurrentTurn, absorbedMessageIds],
    );
    const displayItems = useGroupedMessages(props.messages, groupToolCalls, groupingOptions);
    // An id rather than a flag on every row: only the live row's props change when a turn starts or ends.
    const activeThinkingId = React.useMemo(
        () => (turnRunning && !hasPendingPermission ? latestTurnThinkingId(displayItems) : null),
        [displayItems, turnRunning, hasPendingPermission],
    );
    const agentCopyTextByMessageId = React.useMemo(
        () => buildAgentTurnCopyTextByMessageId(props.messages, {
            currentTurnComplete: collapseCurrentTurn,
            ignoredTurnBoundaryIds: workerCardIndex.absorbedMessageIds,
        }),
        [collapseCurrentTurn, props.messages, workerCardIndex.absorbedMessageIds],
    );
    // Null unless this session has actually changed engines, which keeps the
    // cost of the mixed-transcript case off every other session.
    const messageEngines = React.useMemo(
        () => buildMessageEngineMap(props.messages, props.metadata?.flavor),
        [props.messages, props.metadata?.flavor],
    );
    const prompts = React.useMemo(
        () => showPromptNavigation ? collectChatPrompts(displayItems, messageEngines, props.metadata?.flavor) : [],
        [displayItems, messageEngines, props.metadata?.flavor, showPromptNavigation],
    );
    const promptJump = useChatPromptJump(flatListRef, prompts, props.topContentInset ?? 0);
    // In-chat full-text search state
    const searchOpen = useWorkspaceBus((state) => state.inChatSearchSessionId === props.sessionId);
    const [searchQuery, setSearchQuery] = React.useState('');
    const [searchCursor, setSearchCursor] = React.useState(0);
    React.useEffect(() => {
        if (!searchOpen) {
            setSearchQuery('');
            setSearchCursor(0);
        }
    }, [searchOpen]);
    const searchMatchIndices = React.useMemo(
        () => (searchOpen ? findMatchingDisplayItemIndices(displayItems, searchQuery) : []),
        [searchOpen, displayItems, searchQuery],
    );
    const clampedSearchCursor = searchMatchIndices.length === 0 ? 0 : searchCursor % searchMatchIndices.length;
    const activeSearchItemIndex = searchMatchIndices.length > 0 ? searchMatchIndices[clampedSearchCursor] : -1;
    const activeSearchItemId = activeSearchItemIndex >= 0 ? (displayItems[activeSearchItemIndex]?.id ?? null) : null;
    React.useEffect(() => {
        setSearchCursor(0);
    }, [searchQuery]);
    React.useEffect(() => {
        if (!searchOpen || activeSearchItemIndex < 0) return;
        try {
            flatListRef.current?.scrollToIndex({ index: activeSearchItemIndex, animated: true, viewPosition: 0.5 });
        } catch {
            // Handled by onScrollToIndexFailed.
        }
    }, [searchOpen, activeSearchItemIndex]);
    const highlightQuery = searchOpen ? searchQuery.trim() : '';
    // Declared after the row scroll above, so it takes over from it.
    useSearchHitCentering(
        () => (flatListRef.current as any)?.getScrollableNode?.(),
        activeSearchItemId === null ? null : { id: activeSearchItemId, index: activeSearchItemIndex, query: highlightQuery },
        { top: props.topContentInset ?? 0, bottom: props.bottomContentInset ?? 0 },
        (index) => {
            try {
                flatListRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0.5 });
            } catch {
                // Handled by onScrollToIndexFailed or skipped if displayItems shrank mid-retry.
            }
        },
    );
    const handleSearchNext = React.useCallback(() => {
        if (searchMatchIndices.length === 0) return;
        setSearchCursor((prev) => (prev + 1) % searchMatchIndices.length);
    }, [searchMatchIndices.length]);
    const handleSearchPrev = React.useCallback(() => {
        if (searchMatchIndices.length === 0) return;
        setSearchCursor((prev) => (prev - 1 + searchMatchIndices.length) % searchMatchIndices.length);
    }, [searchMatchIndices.length]);
    const handleSearchClose = React.useCallback(() => {
        useWorkspaceBus.getState().closeInChatSearch();
    }, []);
    // Reserve room symmetrically when the configured chat column has little
    // natural gutter, so the transcript stays centred under the composer.
    const listMargin = prompts.length > 0 && gutter < CHAT_PROMPT_NAVIGATION_GUTTER ? CHAT_PROMPT_NAVIGATION_GUTTER : 0;
    const outerRightGutter = React.useMemo(
        () => computeChatOuterRightGutter({
            paneWidth: viewport.width,
            chatWidth,
            listMargin,
            promptNavVisible: showPromptNavigation && prompts.length > 0,
            promptNavGutter: CHAT_PROMPT_NAVIGATION_GUTTER,
            scrollbarAllowance: Platform.OS === 'web' ? 12 : 0,
        }),
        [viewport.width, chatWidth, listMargin, showPromptNavigation, prompts.length],
    );

    // Historical groups start collapsed; live work and pending approvals start
    // expanded. Finishing a live turn never overrides the user's fold state.
    const [collapsedGroups, setCollapsedGroups] = React.useState<Set<string>>(() => {
        const initial = new Set<string>();
        for (const item of displayItems) {
            if (isCollapsibleDisplayItem(item) && !item.hasPendingPermission && !item.hasRunning) {
                initial.add(item.id);
            }
        }
        return initial;
    });

    // Auto-expand groups that need user approval — but only if the user
    // hasn't manually collapsed them.
    // We track manually-collapsed IDs so we never force-reopen them.
    const manuallyCollapsedRef = React.useRef<Set<string>>(new Set());
    const initialSeenCollapsibleGroups = React.useMemo(() => {
        const initial = new Set<string>();
        for (const item of displayItems) {
            if (isCollapsibleDisplayItem(item)) {
                initial.add(item.id);
            }
        }
        return initial;
    }, []);
    const seenCollapsibleGroupsRef = React.useRef<Set<string>>(initialSeenCollapsibleGroups);

    React.useEffect(() => {
        setCollapsedGroups((prev) => {
            let changed = false;
            const next = new Set(prev);
            const seen = seenCollapsibleGroupsRef.current;
            for (const item of displayItems) {
                if (!isCollapsibleDisplayItem(item)) {
                    continue;
                }
                const isNewGroup = !seen.has(item.id);
                if (isNewGroup) {
                    seen.add(item.id);
                }
                if (item.hasPendingPermission && prev.has(item.id) && !manuallyCollapsedRef.current.has(item.id)) {
                    next.delete(item.id);
                    changed = true;
                    continue;
                }
                if (isNewGroup && !item.hasPendingPermission && !item.hasRunning) {
                    next.add(item.id);
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, [displayItems]);

    // Ref so AppState handler reads fresh items without re-subscribing
    const displayItemsRef = React.useRef(displayItems);
    displayItemsRef.current = displayItems;

    // Preserve timeline expansion across tab switches. Legacy tool-only groups
    // can still collapse in the background as before.
    React.useEffect(() => {
        const sub = AppState.addEventListener('change', (state) => {
            if (state !== 'active') {
                setCollapsedGroups((prev) => {
                    const next = new Set(prev);
                    for (const item of displayItemsRef.current) {
                        if (item.type === 'tool-group' && !item.hasRunning) {
                            next.add(item.id);
                        }
                    }
                    return next;
                });
            }
        });
        return () => sub.remove();
    }, []);

    // Auto-collapse all previous groups when user sends a new message
    const latestUserMsgId = React.useMemo(() => {
        for (const msg of props.messages) {
            if (msg.kind === 'user-text' && !workerCardIndex.absorbedMessageIds.has(msg.id)) return msg.id;
        }
        return null;
    }, [props.messages, workerCardIndex.absorbedMessageIds]);

    const prevUserMsgIdRef = React.useRef(latestUserMsgId);
    React.useEffect(() => {
        if (latestUserMsgId && latestUserMsgId !== prevUserMsgIdRef.current) {
            prevUserMsgIdRef.current = latestUserMsgId;
            manuallyCollapsedRef.current.clear();
            setCollapsedGroups((prev) => {
                const next = new Set(prev);
                for (const item of displayItemsRef.current) {
                    if (isCollapsibleDisplayItem(item) && !item.hasRunning && !item.hasPendingPermission) {
                        next.add(item.id);
                    }
                }
                return next;
            });
        }
    }, [latestUserMsgId]);

    const handleToggleGroup = useCallback((groupId: string) => {
        setCollapsedGroups((prev) => {
            const next = new Set(prev);
            if (next.has(groupId)) {
                next.delete(groupId);
                manuallyCollapsedRef.current.delete(groupId);
            } else {
                next.add(groupId);
                manuallyCollapsedRef.current.add(groupId);
            }
            return next;
        });
    }, []);

    const keyExtractor = useCallback((item: DisplayItem) => item.id, []);

    const updateHeaderBackdropVisibility = useCallback(() => {
        if (!props.onHeaderBackdropVisibilityChange || !props.headerOverlayHeight) {
            return;
        }
        const { offsetY, contentHeight, viewportHeight } = scrollMetricsRef.current;
        const topSpacerHeight = props.topContentInset ?? 0;
        const nonSpacerContentHeight = Math.max(
            0,
            contentHeight - topSpacerHeight - (props.bottomContentInset ?? 0),
        );
        // Web: the header veil appears only once transcript has actually moved up
        // under it. The distance still left to scroll to the top is measured
        // directly, so the floating composer's inset cannot skew the answer and
        // a chat at its top (or too short to scroll) shows no veil at all.
        const nextVisible = viewportHeight > 0 && (Platform.OS === 'web'
            ? contentHeight - offsetY - viewportHeight > Math.max(0, topSpacerHeight - props.headerOverlayHeight) + 1
            : nonSpacerContentHeight > offsetY + viewportHeight - props.headerOverlayHeight);
        if (nextVisible === headerBackdropVisibleRef.current) {
            return;
        }
        headerBackdropVisibleRef.current = nextVisible;
        props.onHeaderBackdropVisibilityChange(nextVisible);
    }, [props.bottomContentInset, props.headerOverlayHeight, props.onHeaderBackdropVisibilityChange, props.topContentInset]);

    const setBottomDockVisibility = useCallback((visible: boolean) => {
        if (!props.onBottomDockVisibilityChange) {
            return;
        }
        if (visible === bottomDockVisibleRef.current) {
            return;
        }
        bottomDockVisibleRef.current = visible;
        props.onBottomDockVisibilityChange(visible);
    }, [props.onBottomDockVisibilityChange]);

    const updateBottomDockVisibility = useCallback((offsetY: number) => {
        // Hysteresis avoids toggling while the list is resting or bouncing
        // very near the newest message.
        const nextVisible = bottomDockVisibleRef.current
            ? offsetY <= DOCK_DETAILS_HIDE_OFFSET
            : offsetY <= DOCK_DETAILS_SHOW_OFFSET;
        setBottomDockVisibility(nextVisible);
    }, [setBottomDockVisibility]);

    React.useEffect(() => {
        setBottomDockVisibility(true);
    }, [props.sessionId, setBottomDockVisibility]);

    React.useEffect(() => () => {
        if (headerBackdropVisibleRef.current) {
            props.onHeaderBackdropVisibilityChange?.(false);
        }
        setBottomDockVisibility(true);
    }, [props.onHeaderBackdropVisibilityChange, setBottomDockVisibility]);

    // Separate explicit timeline choices from legacy auto-collapse behavior.
    const [timelineChoices, setTimelineChoices] = React.useState<Record<string, boolean>>({});

    const renderRow = useCallback((item: DisplayItem) => {
        if (item.type === 'tool-group') {
            return (
                <ToolGroupView
                    group={item}
                    metadata={props.metadata}
                    sessionId={props.sessionId}
                    expanded={!collapsedGroups.has(item.id)}
                    onToggle={() => handleToggleGroup(item.id)}
                    onAnchorLayoutChange={preserveToolGroupAnchor}
                />
            );
        }
        if (item.type === 'agent-work-group') {
            const isCompleted = item.completedAt !== null;
            return (
                <AgentWorkGroupView
                    group={item}
                    metadata={props.metadata}
                    sessionId={props.sessionId}
                    expanded={isTimelineExpanded(timelineChoices[`${props.sessionId}:${item.id}`], isCompleted)}
                    onToggle={() => setTimelineChoices(prev => {
                        const key = `${props.sessionId}:${item.id}`;
                        return { ...prev, [key]: !isTimelineExpanded(prev[key], isCompleted) };
                    })}
                    onAnchorLayoutChange={preserveToolGroupAnchor}
                />
            );
        }
        return (
            <MessageView
                message={item.message}
                metadata={props.metadata}
                sessionId={props.sessionId}
                sessionShared={props.sessionShared}
                sessionOwnerAccountId={props.sessionOwnerAccountId}
                copyText={agentCopyTextByMessageId.get(item.message.id)}
                attachedFiles={item.attachedFiles}
                thinking={item.thinking}
                thinkingActive={item.thinking !== undefined && item.id === activeThinkingId}
                savedFiles={turnSavedFiles.byMessageId.get(item.message.id)}
            />
        );
    }, [activeThinkingId, agentCopyTextByMessageId, turnSavedFiles, props.metadata, props.sessionId, props.sessionShared, props.sessionOwnerAccountId, collapsedGroups, timelineChoices, handleToggleGroup, preserveToolGroupAnchor]);

    // Each row carries a marker so the session reveal can bring rows in one
    // by one on its copy of the list (useSessionReveal). No style, no layout.
    const renderItem = useCallback(({ item }: { item: DisplayItem }) => {
        const isActiveMatch = activeSearchItemId !== null && item.id === activeSearchItemId;
        return (
            <View
                {...({ dataSet: {
                    lmcChatRow: 'true',
                    lmcSearchMatch: isActiveMatch ? 'active' : undefined,
                    lmcPromptId: showPromptNavigation && item.type === 'message' && item.message.kind === 'user-text'
                        ? item.message.id : undefined,
                } } as object)}
                style={isActiveMatch ? {
                    backgroundColor: lmcColors(theme).brandSoft,
                    borderRadius: 12,
                } : undefined}
            >
                {/* Always present, so becoming the active match never remounts a row. */}
                <ChatSearchActiveRowContext.Provider value={isActiveMatch}>
                    {renderRow(item)}
                </ChatSearchActiveRowContext.Provider>
            </View>
        );
    }, [renderRow, showPromptNavigation, activeSearchItemId, theme.dark]);

    // In inverted FlatList, offset 0 = latest messages (visual bottom).
    // Offset increases as user scrolls up to see older messages.
    // Auto-stick-to-bottom on new messages is handled natively by FlatList's
    // maintainVisibleContentPosition.autoscrollToBottomThreshold — no JS-side
    // scrollToOffset is needed (and running both produces a fight that drags
    // the user's viewport when reading older messages mid-stream).
    const handleScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
        const offsetY = e.nativeEvent.contentOffset.y;
        scrollMetricsRef.current.offsetY = offsetY;
        updateHeaderBackdropVisibility();
        updateBottomDockVisibility(offsetY);
        const next = offsetY > SCROLL_THRESHOLD;
        if (next !== showScrollButtonRef.current) {
            showScrollButtonRef.current = next;
            setShowScrollButton(next);
        }
    }, [updateBottomDockVisibility, updateHeaderBackdropVisibility]);

    const cancelPromptJump = promptJump.cancelJump;
    const scrollToBottom = useCallback(() => {
        cancelPromptJump();
        flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
    }, [cancelPromptJump]);

    // In an inverted FlatList, `onEndReached` fires when the user scrolls
    // past the visual top — i.e. when they want to see older history.
    // Initial fetch only loads the latest 100 messages (see
    // sync.fetchInitialLatestPage), so we lazy-load earlier pages here.
    const sessionId = props.sessionId;
    const hasMoreOlder = props.hasMoreOlder;
    const isLoadingOlder = props.isLoadingOlder;
    const sessionFlavor = props.metadata?.flavor;
    const loadOlder = useCallback(async () => {
        if (hasMoreOlder && !isLoadingOlder) await sync.loadOlderMessages(sessionId);
    }, [sessionId, hasMoreOlder, isLoadingOlder]);
    const loadOlderPrompts = useCallback(async () => {
        const readVisiblePromptIds = () => {
            const state = storage.getState();
            const sm = state.sessionMessages[sessionId];
            if (!sm) return new Set<string>();
            const currentSession = state.sessions[sessionId];
            const flavor = currentSession?.metadata?.flavor ?? sessionFlavor;
            const visible = visibleTranscriptMessages(sm.messages, currentSession?.agentState?.queue);
            const absorbed = buildHubWorkerCardIndex(visible).absorbedMessageIds;
            const engines = buildMessageEngineMap(visible, flavor);
            const ids = new Set<string>();
            for (const msg of visible) {
                if (!absorbed.has(msg.id) && isNavigableChatPromptMessage(msg, engines, flavor)) {
                    ids.add(msg.id);
                }
            }
            return ids;
        };
        const baselineIds = readVisiblePromptIds();
        await sync.loadOlderMessagesUntil(
            sessionId,
            () => {
                for (const id of readVisiblePromptIds()) {
                    if (!baselineIds.has(id)) return true;
                }
                return false;
            },
            { maxPages: 15, pageLimit: 200 },
        );
    }, [sessionId, sessionFlavor]);
    const pendingPrompt = promptJump.pendingId;
    const handleLoadOlder = useCallback(() => {
        if (!pendingPrompt.current) void loadOlder();
    }, [loadOlder, pendingPrompt]);

    // 1. Capture-phase zoom passthrough: react-native-web's inverted FlatList wheel
    //    handler (react-native-web#995) unconditionally calls preventDefault() in the
    //    bubble phase, swallowing browser Ctrl+wheel and trackpad pinch-zoom. Stopping
    //    propagation in capture (without calling preventDefault) lets native browser
    //    per-tab zoom work anywhere over the transcript.
    // 2. Keep our own wheel listener passive so it never blocks compositor scrolling.
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const node = (flatListRef.current as any)?.getScrollableNode?.() as HTMLElement | undefined;
        if (!node) return;
        const passZoomWheel = (e: WheelEvent) => {
            if (e.ctrlKey) {
                e.stopImmediatePropagation();
            }
        };
        const handler = (e: WheelEvent) => {
            if (e.ctrlKey) return;
            cancelPromptJump();
        };
        node.addEventListener('wheel', passZoomWheel, { capture: true, passive: true });
        node.addEventListener('wheel', handler, { passive: true });
        // 3. On Windows/Linux, Chromium native middle-button autoscroll mutates scrollTop
        //    directly without wheel events, so it runs backwards on a scaleY(-1) inverted list.
        const detachAutoscroll = attachInvertedMiddleClickAutoscroll(node, { onScrollActivity: cancelPromptJump });
        return () => {
            node.removeEventListener('wheel', passZoomWheel, true);
            node.removeEventListener('wheel', handler);
            detachAutoscroll();
        };
    }, [cancelPromptJump, handoffListRevision]);

    const listStyle = React.useMemo(
        () => [listMargin ? { marginHorizontal: listMargin } : null, Platform.OS === 'web' && uiStableGutter],
        [listMargin],
    );
    const listContentContainerStyle = React.useMemo(
        () => ({ paddingTop: 8 + (props.bottomContentInset ?? 0) }),
        [props.bottomContentInset],
    );
    const handleListLayout = React.useCallback((event: { nativeEvent: { layout: { height: number } } }) => {
        scrollMetricsRef.current.viewportHeight = event.nativeEvent.layout.height;
        updateHeaderBackdropVisibility();
    }, [updateHeaderBackdropVisibility]);
    const handleListContentSizeChange = React.useCallback((_width: number, height: number) => {
        scrollMetricsRef.current.contentHeight = height;
        updateHeaderBackdropVisibility();
    }, [updateHeaderBackdropVisibility]);
    const handleScrollToIndexFailed = React.useCallback((info: { index: number; averageItemLength: number; highestMeasuredFrameIndex: number }) => {
        promptJump.onScrollToIndexFailed(info);
        if (searchOpen && info.averageItemLength > 0) {
            flatListRef.current?.scrollToOffset({
                offset: Math.max(0, info.averageItemLength * info.index),
                // On web useSearchHitCentering repeats this until the row is there.
                animated: Platform.OS !== 'web',
            });
        }
    }, [promptJump, searchOpen]);
    const stoppedByUser = shouldShowStoppedByUserFooter({
        isCurrentTurnRunning,
        turnLifecycle,
        latestItem: displayItems[0],
    });
    const listHeaderElement = React.useMemo(
        () => <ListFooter sessionId={props.sessionId} stoppedByUser={stoppedByUser} />,
        [props.sessionId, stoppedByUser],
    );
    const listFooterElement = React.useMemo(
        () => <ListHeader isLoadingOlder={props.isLoadingOlder} topContentInset={props.topContentInset} />,
        [props.isLoadingOlder, props.topContentInset],
    );

    return (
        <TurnSavedFilesIndexContext.Provider value={turnSavedFiles.byMessageId}>
        <HubWorkerCardIndexProvider value={workerCardIndex}>
        <BrowserRunIndexProvider value={browserRuns}>
        <MessageEngineProvider value={messageEngines}>
        <View
            style={{ flex: 1 }}
            onLayout={(event) => {
                const { width, height } = event.nativeEvent.layout;
                setViewport((previous) => previous.width === width && previous.height === height
                    ? previous : { width, height });
            }}
        >
            <ChatOuterGutterContext.Provider value={outerRightGutter}>
            <ChatSearchQueryContext.Provider value={highlightQuery}>
            <FlatList
                style={listStyle}
                key={`${props.sessionId}:${handoffListRevision}`}
                ref={flatListRef}
                data={displayItems}
                inverted={true}
                keyExtractor={keyExtractor}
                initialNumToRender={Platform.OS === 'web' ? 12 : 10}
                maxToRenderPerBatch={Platform.OS === 'web' ? 8 : 10}
                updateCellsBatchingPeriod={50}
                windowSize={Platform.OS === 'web' ? 7 : 21}
                maintainVisibleContentPosition={{
                    // Anchor on the second-newest message (index 1), not the
                    // newest. The newest slot (index 0) gets a brand-new item
                    // each agent token, which would otherwise destabilise the
                    // anchor and drag the viewport up.
                    //
                    // autoscrollToTopThreshold: for INVERTED lists this is
                    // actually the auto-stick-to-visual-bottom threshold —
                    // contentOffset 0 is at the visual bottom in an inverted
                    // list, and this prop sticks the viewport to offset 0
                    // when the user is within N units of it.
                    minIndexForVisible: 1,
                    autoscrollToTopThreshold: 50,
                }}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'none'}
                // Inverted list: paddingTop renders at the visual bottom.
                // The measured dock inset lets the newest message scroll above
                // the floating composer instead of stopping underneath it.
                contentContainerStyle={listContentContainerStyle}
                renderItem={renderItem}
                onScroll={handleScroll}
                scrollEventThrottle={16}
                onLayout={handleListLayout}
                onScrollToIndexFailed={handleScrollToIndexFailed}
                onContentSizeChange={handleListContentSizeChange}
                ListHeaderComponent={listHeaderElement}
                ListFooterComponent={listFooterElement}
                onEndReached={handleLoadOlder}
                onEndReachedThreshold={0.5}
            />
            </ChatSearchQueryContext.Provider>
            </ChatOuterGutterContext.Provider>
            <ChatSearchBar
                open={searchOpen}
                query={searchQuery}
                onQueryChange={setSearchQuery}
                matchCount={searchMatchIndices.length}
                activeIndex={clampedSearchCursor}
                onPrev={handleSearchPrev}
                onNext={handleSearchNext}
                onClose={handleSearchClose}
                topOffset={Math.max(12, (props.topContentInset ?? 12) + 4)}
                bottomOffset={Math.max(16, (props.scrollButtonInset ?? props.bottomContentInset ?? 16) + 12)}
            />
            {prompts.length > 0 && (
                <ChatPromptNavigation
                    entries={prompts}
                    viewportHeight={viewport.height}
                    selectedId={promptJump.selectedId}
                    hasMoreOlder={hasMoreOlder}
                    isLoadingOlder={isLoadingOlder}
                    jumpFailed={promptJump.jumpFailed}
                    onJump={promptJump.jumpToPrompt}
                    onLoadOlder={loadOlderPrompts}
                />
            )}
            {/* The web keeps it mounted so it can also fade away; hidden means out of reach too. */}
            {(showScrollButton || Platform.OS === 'web') && (
                <ChatScrollToBottomButton
                    bottomOffset={
                        props.scrollButtonInset != null
                            ? SCROLL_BUTTON_COMPOSER_GAP + props.scrollButtonInset
                            : SCROLL_BUTTON_DOCK_GAP + (props.bottomContentInset ?? 0)
                    }
                    visible={showScrollButton}
                    onPress={scrollToBottom}
                />
            )}
        </View>
        </MessageEngineProvider>
        </BrowserRunIndexProvider>
        </HubWorkerCardIndexProvider>
        </TurnSavedFilesIndexContext.Provider>
    )
});

function isCollapsibleDisplayItem(item: DisplayItem): item is ToolGroupItem | Extract<DisplayItem, { type: 'agent-work-group' }> {
    return item.type === 'tool-group' || item.type === 'agent-work-group';
}

const styles = StyleSheet.create((theme) => ({
    scrollButtonContainer: {
        position: 'absolute',
        left: '50%',
        marginLeft: -16,
        bottom: 0,
        width: 32,
        height: 32,
        alignItems: 'center',
        justifyContent: 'center',
    },
    scrollButton: {
        borderRadius: 16,
        width: 32,
        height: 32,
        alignItems: 'center',
        justifyContent: 'center',
        ...lmcSurfaceBorder(theme),
        ...lmcElevation(theme, 2),
    },
    scrollButtonDefault: {
        backgroundColor: theme.dark ? theme.colors.surfaceHighest : theme.colors.surface,
    },
    scrollButtonPressed: {
        backgroundColor: theme.dark ? theme.colors.surfaceHighest : theme.colors.surface,
        opacity: 0.7,
    },
}));
