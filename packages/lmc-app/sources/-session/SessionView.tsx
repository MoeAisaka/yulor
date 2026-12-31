import { expandWorkspaceSkillPrompt, getCachedWorkspaceSkills } from '@/sync/workspaceSkillsStore';
import {
    consumeSessionSelectedMentions,
    ensureCollaborationMentionsReady,
    expandCollaborationMentionsPrompt,
    prefetchCollaborationMentions,
    restoreSessionSelectedMentions,
    subscribeCollaborationMentions,
} from '@/sync/collaborationMentionStore';
import { isSessionTurnRunning, resolveSessionSendIntent } from '@/sync/sessionState';
import { iconActionFrame } from '@/components/interactionGeometry';
import { openSessionFiles } from '@/components/lmc/SessionFilesDialog';
import { openQuickOpenFileDialog } from '@/components/codeReader/QuickOpenFileDialog';
import { openSessionInfo } from '@/components/lmc/SessionInfoDialog';
import { useLayoutWindowDimensions } from '@/hooks/useLayoutWindowDimensions';
import { useQueueReceiptRecovery } from '@/hooks/useQueueReceiptRecovery';
import { Typography } from '@/constants/Typography';
import { Text } from '@/components/StyledText';
import { resolveTurnElapsed } from '@/utils/turnElapsed';
import { resolveHubTurnElapsed } from '@/utils/lmc/hubWorkerActivity';
import { pendingQueuePrompts, visibleTranscriptMessages } from '@/sync/queuedMessageVisibility';
import { useMachine, useSharedMachines } from '@/sync/storage';
import { useResumeConcurrency, useWorkingHubWorkers } from '@/hooks/useHubWorkerActivity';
import { openConcurrencyLimitDialog } from '@/components/lmc/ConcurrencyLimitDialog';
import { withModelCatalogs } from '@/sync/modelCatalogMetadata';
import { EngineAuthBanner } from '@/components/EngineAuthBanner';
import { SessionResourceWindow } from '@/components/SessionResourceWindow';
import { CHAT_WIDE_WIDTH, ChatWidthContext, useChatMaxWidth } from '@/components/ChatWidthContext';
import { Ionicons as SidebarIcon } from '@expo/vector-icons';
import { SessionHeaderActions } from '@/components/SessionHeaderActions';
import { SessionRefreshBanner } from '@/components/SessionRefreshBanner';
import { EngineDiagnosticBanner } from '@/components/EngineDiagnosticBanner';
import { usePlatformPillClearance } from '@/components/lmc/PlatformNoticePill';
import { lmcColors } from '@/components/lmc/lmcColors';
import { openPlanReviewDialog } from '@/components/lmc/PlanReviewPane';
import { openInteractivePanelDialog } from '@/components/lmc/InteractivePanelDialog';
import { WorktreeStatusBanner } from '@/components/lmc/WorktreeStatusBanner';
import { CliOutdatedNotice, SessionTopBannerSlot, SessionTopPill, useCliOutdated } from '@/components/lmc/SessionTopBannerSlot';
import { ClusterSessionPill } from '@/components/lmc/cluster/ClusterSessionPill';
import { fetchInteractivePanelHtml } from '@/sync/workspaceFeatures';
import { isRefreshPending } from '@/sync/sessionRefreshProgress';
import { resolveMessageModeMeta, UnsupportedPermissionModeError } from '@/sync/messageMeta';
import { AgentContentView } from '@/components/AgentContentView';
import { MobileGlassBackdrop } from '@/components/MobileGlass';
import { AgentGoalBar, type AgentGoalAction } from '@/components/AgentGoalBar';
import { openMissionsDashboard } from '@/components/lmc/ScheduledRoutinesDialog';
import { useRefreshMissionAfterTurn, useSessionMission } from '@/sync/missionsStore';
import { InChatAutopilotStrip, InChatMissionPrompts, MissionInlineControls, useInChatAutopilot } from '@/components/lmc/InChatAutopilotBar';
import { MissionNotice } from '@/components/lmc/missionUi';
import { parseAutopilotCommand, pendingRedGate, type InChatLaunch } from '@/components/lmc/missionsViewModel';
import { useVoiceDictation } from '@/components/lmc/useVoiceDictation';
import { VoiceDictationStatus } from '@/components/lmc/VoiceInputButton';
import { useVoiceCommanderBridge } from '@/components/lmc/voice/voiceCommanderBridge';
import { AgentQuestionBanner } from '@/components/AgentQuestionBanner';
import { AgentInput } from '@/components/AgentInput';
import { useSessionDrawer } from '@/components/lmc/sessionDrawerStore';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { resolveVisibleAgentGoalStatus } from '@/components/agentGoalStatus';
import type { MultiTextInputHandle } from '@/components/MultiTextInput';
import { layout } from '@/components/layout';
import {
    preserveCodexEffortSelection,
    UnsupportedCodexEffortError,
    getCatalogDefaultEffort,
    getAvailableModels,
    getAvailablePermissionModes,
    getEffortLevelsForModel,
    getRigCurrentModelOptionKey,
    resolveCurrentOption,
    supportsModelFastMode,
    EffortLevel,
} from '@/components/modelModeOptions';
import { getSuggestions } from '@/components/autocomplete/suggestions';
import { CHAT_HEADER_WEB_FEATHER_HEIGHT, ChatHeaderView } from '@/components/ChatHeaderView';
import { HubOrchestrationHeaderPill } from '@/components/lmc/HubOrchestrationPod';
import { SessionCollaborationPill } from '@/components/lmc/SessionCollaborationPill';
import { SessionBoundLanWorkspacePill } from '@/components/lmc/BoundLanWorkspacePicker';
import { buildMobileToolboxItems, resolveMobileToolboxDotTone, type MobileHeaderToolboxProps } from '@/components/lmc/MobileHeaderToolbox';
import { openLmcSettings } from '@/components/lmc/settings/LmcSettingsDialog';
import { ChatList } from '@/components/ChatList';
import { SessionContentEnter, SessionContentSkeleton } from '@/components/lmc/SessionContentEnter';
import { MainShellBackdrop } from '@/components/lmc/MainShellSkin';
import { useShellSkinVars } from '@/components/lmc/shellSkinContext';
import { SESSION_PANE_DATASET, useSessionReveal } from '@/components/lmc/useSessionReveal';
import { Deferred } from '@/components/Deferred';
import { EmptyMessages } from '@/components/EmptyMessages';
import { Avatar } from '@/components/Avatar';
import { VoiceAssistantStatusBar, VOICE_PILL_TOTAL_HEIGHT } from '@/components/VoiceAssistantStatusBar';
import { useDraft } from '@/hooks/useDraft';
import { useImagePicker } from '@/hooks/useImagePicker';
import { Modal } from '@/modal';
import { applyPendingEngineModel, switchSessionEngine } from '@/sync/sessionConfiguration';
import { sendAfterMcpSync } from '@/sync/autoMcpReload';
import { fetchMarketplaceRevisions, refreshMarketplaceStore } from '@/sync/apiMarketplace';
import { describeMcpSyncFailure } from '@/utils/lmc/mcpSyncNotice';
import { McpSyncStatusRow } from '@/components/lmc/McpSyncStatusRow';
import { isSwitchableEngine, type SwitchableEngine } from '@/sync/engineSwitch';
import { ENGINE_NAMES } from '@/sync/engineModelCatalog';
import { sessionCapabilities } from '@/sync/sessionCapabilities';
import { gitStatusSync } from '@/sync/gitStatusSync';
import { sessionAbort, sessionCancelCommunication, sessionGoalAction, sessionSetAgentModes, spawnSideChat, sessionKill, sessionArchive } from '@/sync/ops';
import { isQueueEditUnsupportedError, queueSteerState, sessionDequeue, sessionEditQueued, sessionSupportsOrphanWithdraw, sessionHoldQueued, sessionPromoteQueued, sessionReleaseQueued, sessionSetQueueMode, sessionSteerQueued, sessionSupportsQueueEdit, sessionSupportsTurnQueue, steerFailureKey, type MessageIntent, type QueueMode } from '@/sync/turnQueue';
import { storage, useIsDataReady, useLocalSetting, useRealtimeStatus, useSessionGitStatus, useSessionMessages, useSessionPendingCommunications, useSessionUsage, useSetting, useSettingMutable, useSideChatSessions } from '@/sync/storage';
import { useSession } from '@/sync/storage';
import { getSessionForkSource } from '@/utils/sessionFork';
import { useLmcAction } from '@/hooks/useLmcAction';
import { LmcError } from '@/utils/errors';
import { Session } from '@/sync/storageTypes';
import { sync } from '@/sync/sync';
import { supportsImageAttachmentsForFlavor } from '@/sync/attachmentSupport';
import { getCurrentLanguage, t } from '@/text';
import { tracking } from '@/track';
import { getVoiceMessageCount, getVoiceOnboardingPromptLoadCount } from '@/sync/persistence';
import { claimWebTabTitleOwner, releaseWebTabSessionTitle, setWebTabSessionTitle } from '@/sync/webTabTitle';
import { isRunningOnMac } from '@/utils/platform';
import { useDeviceType, useHeaderHeight, useIsLandscape, useIsTablet } from '@/utils/responsive';
import { resolveStatusBarGitBranch } from '@/utils/sessionStatusBar';
import { useComposerPrediction } from '@/hooks/useComposerPrediction';
import { visibleRigGitLineChanges } from '@/utils/rigGitLineChanges';
import { FilesSidebar, SidebarMode } from '@/components/FilesSidebar';
import { SessionPreviewDialog } from '@/components/lmc/SessionPreviewDialog';
import { GitFileStatus } from '@/sync/gitStatusFiles';
import { useOverlayNav } from '@/-session/sessionOverlayNav';
import { useDesktopPane } from '@/components/lmc/desktopShell';
import { useSidebarMetrics } from '@/components/lmc/sidebarMetrics';
import { openSessionDrawer } from '@/components/lmc/sessionDrawerStore';
import { useToolOverlay } from '@/components/lmc/toolOverlayStore';
import { SessionToolOverlay } from '@/components/lmc/SessionToolOverlay';
import { lmcElevation, lmcSurfaceBorder } from '@/components/lmc/elevation';
import { formatPathRelativeToHome, getResumeCommandBlock, getSessionAvatarId, getSessionName, useSessionStatus } from '@/utils/sessionUtils';
import { useSessionQuickActions } from '@/hooks/useSessionQuickActions';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { isWorkerSessionMetadata, resolvePolicySafeSessionSelection } from '@/utils/lmc/policySessionGuard';
import { continueSessionWhereAllowed } from '@/sync/sessionRelocation';
import { SessionAccessNotice } from '@/components/lmc/SessionAccessNotice';
import { getV21036Copy } from '@/utils/lmc/v21036Copy';
import { filterEffortsByPolicy, filterEnginesForInteractive, filterModelsForSessionView, isEffortAllowedByPolicy, isFastModeAllowedByPolicy, resolveAllowedEffortsForModel } from '@/utils/lmc/memberModelPolicy';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import * as React from 'react';
import { useMemo } from 'react';
import { ActivityIndicator, LayoutChangeEvent, Platform, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import Animated, { useSharedValue, useAnimatedStyle, withTiming, Easing } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { ModelMode, PermissionMode } from '@/components/PermissionModeSelector';
import { resolveAgentDefaultConfig } from '@/sync/agentDefaults';
import { performAgentGoalAction } from './agentGoalActionHandler';
import { DESKTOP_HEADER_HEIGHT, MOBILE_GLASS_HEADER_HEIGHT, resolveWebTopSafeAreaInset } from '@/components/navigation/headerMetrics';
import {
    getRigGitSummary,
    getRigReasoningSelection,
    isRigMetadata,
    isRigMetadataV1,
    isRigModelSelectionEnabled,
    isRigPermissionSelectionEnabled,
    isRigReasoningSelectionEnabled,
    rigCanAbort,
    rigCanBrowseFiles,
    rigCanReadFiles,
    rigCanUseAttachments,
    rigCanUseShell,
} from '@/sync/rig';
import { RigActivityBar } from '@/components/RigActivityBar';
import { AnimatedFade } from '@/components/AnimatedOverlay';
import { computeVisibleBottomDockHeight } from '@/utils/lmc/bottomDockMetrics';
import { QuoteReplyBar } from '@/components/lmc/QuoteReplyBar';
import { SplitSessionPane } from '@/components/lmc/SplitSessionPane';
import { openLivePreviewDialog } from '@/components/lmc/LivePreviewPane';
import { openSharedTerminalDialog } from '@/components/lmc/SharedTerminalPane';
import { openRemoteBrowserDialog } from '@/components/lmc/RemoteBrowserPane';
import { openLockedChatsPinModal } from '@/components/lmc/LockedChatsPinModal';
import { makeInteractivePanelKey, useWorkspaceBus } from '@/components/lmc/workspaceBusStore';
import {
    buildOptimisticQueuePreview,
    type ComposerSendFeedback,
    type OptimisticQueueEntry,
} from '@/components/lmc/queueActionState';
import { getQueueFeedbackCopy } from '@/utils/lmc/queueFeedbackCopy';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { getV280CopyB } from '@/utils/lmc/v280CopyB';
import { composeMessageWithQuotes, mergeInsertedComposerText } from '@/utils/lmc/quoteReply';
import { resolveVisibleSplitSessionId, SPLIT_PANE_MIN_WIDTH } from '@/utils/lmc/splitPane';
import {
    appendDismissedInteractivePanelKey,
    isInteractivePanelActive,
    isInteractivePanelDismissed,
    shouldAutoOpenInteractivePanel,
    shouldAutoUnpinInteractivePanel,
    shouldShowInteractivePanelPill,
} from '@/utils/lmc/interactivePanelVisibility';
import { isSessionLocked, useLockedChatsStore } from '@/utils/lmc/lockedChats';
import {
    closeLoungeQuickAsk,
    releaseQuickAskWarmSession,
    useLoungeQuickAskStore,
} from '@/components/lmc/briefings/loungeQuickAskStore';
import {
    isUnpromotedQuickAskGeminiSession,
    upgradeQuickAskSessionToDeep,
} from '@/components/lmc/briefings/quickAskModel';

const ALL_SWITCHABLE_ENGINES: readonly SwitchableEngine[] = ['claude', 'codex', 'agy'];

/** The inset SidebarView gives its cards, top and sides. */
const STATUS_CARD_INSET = 8;
/** Where a skin's bottom sticker ends: above the composer at its resting height. */
const SHELL_STICKER_BOTTOM = 132;
/** How much of the gutter a status card may take, and how little is worth it. */
const STATUS_CARD_MIN_WIDTH = 300;
const STATUS_CARD_MAX_WIDTH = 420;

export const SessionView = React.memo((props: { id: string }) => {
    const sessionId = props.id;
    const isFocused = useIsFocused();
    const router = useRouter();
    const session = useSession(sessionId);
    const isDataReady = useIsDataReady();
    const { theme } = useUnistyles();
    const safeArea = useSafeAreaInsets();
    const effectiveTopInset = Platform.OS === 'web' ? resolveWebTopSafeAreaInset(safeArea.top) : safeArea.top;
    const isLandscape = useIsLandscape();
    const deviceType = useDeviceType();
    const headerHeight = useHeaderHeight();
    const mobileHeaderHeight = deviceType === 'phone' && Platform.OS !== 'web'
        ? Math.max(headerHeight, MOBILE_GLASS_HEADER_HEIGHT)
        : headerHeight;
    // The header is an overlay of pills rather than a bar, so the transcript
    // occupies the whole pane and scrolls beneath it. Its list insets keep the
    // first and last messages clear of the pills and the composer.
    const contentRunsUnderHeader = Platform.OS === 'web'
        || (deviceType === 'phone' && !isLandscape);
    const realtimeStatus = useRealtimeStatus();
    const isTablet = useIsTablet();
    const { width: windowWidth, height: windowHeight } = useLayoutWindowDimensions();
    const fileDiffsSidebarEnabled = useSetting('fileDiffsSidebar');
    const zenMode = useSetting('zenMode');
    const [headerBackdropVisible, setHeaderBackdropVisible] = React.useState(false);
    // Measured by the sidebar itself, so the status card stands exactly as tall.
    const sidebarCardHeight = useSidebarMetrics((state) => state.headerCardHeight) || undefined;

    React.useEffect(() => {
        setHeaderBackdropVisible(false);
    }, [sessionId]);

    const { loaded: accountPolicyLoaded } = useCurrentLmcAccount();
    const quickAskTracked = useLoungeQuickAskStore((state) => (
        state.quickAskSessionIds[sessionId] === true
        || state.warmSessionId === sessionId
        || state.ownWarm?.sessionId === sessionId
    ));
    const quickAskPromoted = useLoungeQuickAskStore((state) => state.promotedSessionIds[sessionId] === true);
    React.useEffect(() => {
        if (!isFocused || !accountPolicyLoaded || !session?.metadata) return;
        if (!isUnpromotedQuickAskGeminiSession(session, quickAskTracked, quickAskPromoted)) return;
        const upgraded = upgradeQuickAskSessionToDeep(sessionId);
        if (upgraded) {
            releaseQuickAskWarmSession(sessionId);
            if (useLoungeQuickAskStore.getState().sessionId === sessionId) {
                closeLoungeQuickAsk();
            }
        }
    }, [isFocused, accountPolicyLoaded, sessionId, session, quickAskTracked, quickAskPromoted]);

    const isSharedRestricted = Boolean(session?.shared && !session.accessActions?.includes('send'));
    // Base condition: can we show the diff sidebar at all?
    const canShowSidebar = fileDiffsSidebarEnabled
        && !isSharedRestricted
        && (isRunningOnMac() || Platform.OS === 'web')
        && windowWidth >= SIDEBAR_MIN_WINDOW_WIDTH
        && (!session || (rigCanBrowseFiles(session.metadata) && rigCanUseShell(session.metadata)))
        && isDataReady && !!session;

    const chatWideMode = useSetting('chatWideMode');
    const lockedSessionIds = useSetting('lockedSessionIds');
    const lockedChatsPinHash = useSetting('lockedChatsPinHash');
    const lockedUnlocked = useLockedChatsStore((state) => state.unlocked);
    const isCurrentSessionLocked = Boolean(session && isSessionLocked(sessionId, lockedSessionIds) && !lockedUnlocked);
    const splitSessionIdRaw = useLocalSetting('splitSessionId');
    const splitSession = useSession(splitSessionIdRaw ?? '');
    const isSplitSessionLocked = Boolean(splitSessionIdRaw && isSessionLocked(splitSessionIdRaw, lockedSessionIds) && !lockedUnlocked);
    const pinnedArtifact = useWorkspaceBus((state) => state.pinnedArtifact);
    const pinArtifact = useWorkspaceBus((state) => state.pinArtifact);
    const unpinArtifact = useWorkspaceBus((state) => state.unpinArtifact);
    const seenInteractivePanelKeys = useWorkspaceBus((state) => state.seenInteractivePanelKeys);
    const dismissedInteractivePanelKeys = useWorkspaceBus((state) => state.dismissedInteractivePanelKeys);
    const syncedDismissedInteractivePanelKeys = useSetting('dismissedInteractivePanelKeys');
    const syncedDismissedInteractivePanelSet = React.useMemo(
        () => new Set(syncedDismissedInteractivePanelKeys),
        [syncedDismissedInteractivePanelKeys],
    );
    const markInteractivePanelSeen = useWorkspaceBus((state) => state.markInteractivePanelSeen);
    const dismissInteractivePanel = useWorkspaceBus((state) => state.dismissInteractivePanel);
    const openPlanSessionId = useWorkspaceBus((state) => state.openPlanSessionId);
    const openPlanPane = useWorkspaceBus((state) => state.openPlanPane);
    const closePlanPane = useWorkspaceBus((state) => state.closePlanPane);
    const openPreviewSessionId = useWorkspaceBus((state) => state.openPreviewSessionId);
    const openPreviewPane = useWorkspaceBus((state) => state.openPreviewPane);
    const closePreviewPane = useWorkspaceBus((state) => state.closePreviewPane);
    const openTerminalSessionId = useWorkspaceBus((state) => state.openTerminalSessionId);
    const openTerminalPane = useWorkspaceBus((state) => state.openTerminalPane);
    const closeTerminalPane = useWorkspaceBus((state) => state.closeTerminalPane);
    const openBrowserSessionId = useWorkspaceBus((state) => state.openBrowserSessionId);
    const openBrowserPane = useWorkspaceBus((state) => state.openBrowserPane);
    const closeBrowserPane = useWorkspaceBus((state) => state.closeBrowserPane);
    const pendingSideAsk = useWorkspaceBus((state) => state.pendingSideAsk);
    const openFilesSessionId = useWorkspaceBus((state) => state.openFilesSessionId);
    const openStageFilePath = useWorkspaceBus((state) => state.openStageFilePath);
    const closeFilesStage = useWorkspaceBus((state) => state.closeFilesStage);
    const openDiffSessionId = useWorkspaceBus((state) => state.openDiffSessionId);
    const closeDiffStage = useWorkspaceBus((state) => state.closeDiffStage);
    const openWorkersSessionId = useWorkspaceBus((state) => state.openWorkersSessionId);
    const closeWorkersStage = useWorkspaceBus((state) => state.closeWorkersStage);
    const visibleSplitSessionId = resolveVisibleSplitSessionId(
        sessionId,
        splitSessionIdRaw,
        new Set(splitSession ? [splitSession.id] : []),
        lockedUnlocked ? undefined : new Set(lockedSessionIds),
    );
    const liveInteractivePanel = session?.metadata?.interactivePanel;
    const liveInteractivePanelKey = liveInteractivePanel
        ? makeInteractivePanelKey(sessionId, liveInteractivePanel.id, liveInteractivePanel.revision)
        : null;
    const visiblePinnedArtifact = pinnedArtifact && (!pinnedArtifact.sessionId || pinnedArtifact.sessionId === sessionId)
        ? pinnedArtifact
        : null;
    const liveActivePlan = session?.metadata?.activePlan;
    const livePreview = session?.metadata?.livePreview;
    const liveTerminal = session?.metadata?.activeTerminal;
    const liveBrowserHandoff = session?.metadata?.activeBrowserHandoff;
    const showPlanInSplit = Boolean(openPlanSessionId === sessionId && liveActivePlan);
    const showPreviewInSplit = Boolean(!isSharedRestricted && openPreviewSessionId === sessionId);
    const showTerminalInSplit = Boolean(!isSharedRestricted && openTerminalSessionId === sessionId);
    const showBrowserInSplit = Boolean(!isSharedRestricted && openBrowserSessionId === sessionId);
    // The files / changes / workers stage tabs are desktop-only; files and changes need the same access as browsing the repo.
    const canUseStage = Platform.OS === 'web' && windowWidth >= STAGE_MIN_WINDOW_WIDTH && Boolean(session) && !isCurrentSessionLocked;
    const canStageRepo = canUseStage && !isSharedRestricted
        && rigCanBrowseFiles(session?.metadata) && rigCanUseShell(session?.metadata);
    const showFilesInSplit = canStageRepo && openFilesSessionId === sessionId;
    const showDiffInSplit = canStageRepo && openDiffSessionId === sessionId;
    const showWorkersInSplit = canUseStage && openWorkersSessionId === sessionId;
    const stageOpen = showFilesInSplit || showDiffInSplit || showWorkersInSplit;
    React.useEffect(() => {
        if (!canStageRepo) return;
        const openStage = (path: string) => useWorkspaceBus.getState().openFilesStage(sessionId, path, { preview: true });
        useToolOverlay.getState().setStageOpener(openStage, sessionId);
        return () => {
            if (useToolOverlay.getState().openStage === openStage) useToolOverlay.getState().setStageOpener(null);
        };
    }, [canStageRepo, sessionId]);
    const showRightSplitPane = Platform.OS === 'web'
        && windowWidth >= SPLIT_PANE_MIN_WIDTH
        && (Boolean(visibleSplitSessionId) || Boolean(visiblePinnedArtifact) || showPlanInSplit || showPreviewInSplit || showTerminalInSplit || showBrowserInSplit || stageOpen);

    // Auto-sync live interactive panels pushed via present_interactive_panel into the desktop split pane once per revision.
    // Persisted locally and synced across devices so closing or dismissing never re-pops a panel on another browser/device.
    const syncingPanelKeyRef = React.useRef<string>('');
    React.useEffect(() => {
        if (Platform.OS !== 'web' || !liveInteractivePanel) return;
        if (shouldAutoUnpinInteractivePanel({
            panel: liveInteractivePanel,
            panelKey: liveInteractivePanelKey,
            syncedDismissedKeys: syncedDismissedInteractivePanelSet,
            pinnedArtifact,
            sessionId,
        })) {
            unpinArtifact();
            return;
        }
        if (!shouldAutoOpenInteractivePanel({
            isWeb: Platform.OS === 'web',
            windowWidth,
            minSplitWidth: SPLIT_PANE_MIN_WIDTH,
            panel: liveInteractivePanel,
            panelKey: liveInteractivePanelKey,
            seenKeys: seenInteractivePanelKeys,
            localDismissedKeys: dismissedInteractivePanelKeys,
            syncedDismissedKeys: syncedDismissedInteractivePanelSet,
        })) {
            return;
        }
        if (!liveInteractivePanelKey) return;
        if (syncingPanelKeyRef.current === liveInteractivePanelKey) return;
        syncingPanelKeyRef.current = liveInteractivePanelKey;
        let cancelled = false;
        void (async () => {
            try {
                const html = liveInteractivePanel.inlineHtml ?? (await fetchInteractivePanelHtml(sessionId, liveInteractivePanel.id));
                if (!cancelled && html) {
                    markInteractivePanelSeen(liveInteractivePanelKey);
                    pinArtifact({
                        id: liveInteractivePanel.id,
                        title: liveInteractivePanel.title,
                        html,
                        sessionId,
                        actionsHint: liveInteractivePanel.actionsHint,
                        revision: liveInteractivePanel.revision,
                    });
                }
            } finally {
                if (syncingPanelKeyRef.current === liveInteractivePanelKey) {
                    syncingPanelKeyRef.current = '';
                }
            }
        })();
        return () => {
            cancelled = true;
            if (syncingPanelKeyRef.current === liveInteractivePanelKey) {
                syncingPanelKeyRef.current = '';
            }
        };
    }, [
        sessionId,
        windowWidth,
        liveInteractivePanel,
        liveInteractivePanel?.id,
        liveInteractivePanel?.revision,
        liveInteractivePanel?.status,
        liveInteractivePanel?.title,
        liveInteractivePanel?.actionsHint,
        liveInteractivePanel?.inlineHtml,
        liveInteractivePanelKey,
        seenInteractivePanelKeys,
        dismissedInteractivePanelKeys,
        syncedDismissedInteractivePanelSet,
        markInteractivePanelSeen,
        pinArtifact,
        unpinArtifact,
        pinnedArtifact,
    ]);

    const dismissLivePanelByKey = React.useCallback((panelKey: string | null) => {
        if (!panelKey) return;
        dismissInteractivePanel(panelKey);
        const current = storage.getState().settings.dismissedInteractivePanelKeys ?? [];
        const next = appendDismissedInteractivePanelKey(current, panelKey);
        if (next !== current) {
            sync.applySettings({ dismissedInteractivePanelKeys: next });
        }
    }, [dismissInteractivePanel]);

    const activeSessionIdRef = React.useRef(sessionId);
    activeSessionIdRef.current = sessionId;
    React.useEffect(() => {
        activeSessionIdRef.current = sessionId;
        return () => {
            if (activeSessionIdRef.current === sessionId) {
                activeSessionIdRef.current = '';
            }
        };
    }, [sessionId]);

    const handleOpenLivePanel = React.useCallback(() => {
        if (!isInteractivePanelActive(liveInteractivePanel) || !liveInteractivePanelKey) return;
        const targetKey = liveInteractivePanelKey;
        markInteractivePanelSeen(targetKey);
        if (Platform.OS === 'web' && windowWidth < SPLIT_PANE_MIN_WIDTH) {
            openInteractivePanelDialog({
                sessionId,
                panelId: liveInteractivePanel.id,
                title: liveInteractivePanel.title,
                initialHtml: liveInteractivePanel.inlineHtml,
                actionsHint: liveInteractivePanel.actionsHint,
                onDismissPanel: () => dismissLivePanelByKey(targetKey),
            });
            return;
        }
        if (Platform.OS !== 'web') return;
        const targetPanel = liveInteractivePanel;
        const targetSessionId = sessionId;
        void (async () => {
            const html = targetPanel.inlineHtml ?? (await fetchInteractivePanelHtml(targetSessionId, targetPanel.id));
            if (!html || activeSessionIdRef.current !== targetSessionId) return;
            const localDismissed = useWorkspaceBus.getState().dismissedInteractivePanelKeys;
            const syncedDismissed = storage.getState().settings.dismissedInteractivePanelKeys;
            if (isInteractivePanelDismissed(targetKey, localDismissed, syncedDismissed)) return;
            pinArtifact({
                id: targetPanel.id,
                title: targetPanel.title,
                html,
                sessionId: targetSessionId,
                actionsHint: targetPanel.actionsHint,
                revision: targetPanel.revision,
            });
        })();
    }, [liveInteractivePanel, liveInteractivePanelKey, markInteractivePanelSeen, windowWidth, sessionId, dismissLivePanelByKey, pinArtifact]);

    const handleDismissLivePanel = React.useCallback(() => {
        dismissLivePanelByKey(liveInteractivePanelKey);
    }, [dismissLivePanelByKey, liveInteractivePanelKey]);

    const showInteractivePanelPill = shouldShowInteractivePanelPill({
        isWeb: Platform.OS === 'web',
        panel: liveInteractivePanel,
        panelKey: liveInteractivePanelKey,
        localDismissedKeys: dismissedInteractivePanelKeys,
        syncedDismissedKeys: syncedDismissedInteractivePanelSet,
        pinnedArtifact: visiblePinnedArtifact,
        sessionId,
        showRightSplitPane,
    });

    const handleOpenPlanReview = React.useCallback(() => {
        if (!liveActivePlan) return;
        if (Platform.OS === 'web' && windowWidth >= 960) {
            openPlanPane(sessionId);
        } else {
            openPlanReviewDialog(sessionId);
        }
    }, [liveActivePlan, windowWidth, openPlanPane, sessionId]);

    const handleOpenPreview = React.useCallback(() => {
        if (isSharedRestricted) return;
        if (Platform.OS === 'web' && windowWidth >= 960) {
            if (openPreviewSessionId === sessionId) closePreviewPane();
            else openPreviewPane(sessionId);
        } else {
            openLivePreviewDialog(sessionId);
        }
    }, [isSharedRestricted, windowWidth, openPreviewSessionId, sessionId, closePreviewPane, openPreviewPane]);

    const handleOpenTerminal = React.useCallback(() => {
        if (isSharedRestricted) return;
        if (Platform.OS === 'web' && windowWidth >= 960) {
            if (openTerminalSessionId === sessionId) closeTerminalPane();
            else openTerminalPane(sessionId);
        } else {
            openSharedTerminalDialog(sessionId);
        }
    }, [isSharedRestricted, windowWidth, openTerminalSessionId, sessionId, closeTerminalPane, openTerminalPane]);

    const handleOpenBrowser = React.useCallback(() => {
        if (isSharedRestricted) return;
        if (Platform.OS === 'web' && windowWidth >= 960) {
            if (openBrowserSessionId === sessionId) closeBrowserPane();
            else openBrowserPane(sessionId);
        } else {
            openRemoteBrowserDialog(sessionId);
        }
    }, [isSharedRestricted, windowWidth, openBrowserSessionId, sessionId, closeBrowserPane, openBrowserPane]);

    // Auto-open terminal pane on desktop when agent explicitly requests human handoff
    const lastHandoffTerminalRef = React.useRef<string>('');
    React.useEffect(() => {
        if (Platform.OS !== 'web' || windowWidth < 960 || isSharedRestricted) return;
        if (liveTerminal?.status === 'awaiting_handoff') {
            const key = `${sessionId}:${liveTerminal.id}:${liveTerminal.updatedAt}`;
            if (lastHandoffTerminalRef.current !== key) {
                lastHandoffTerminalRef.current = key;
                openTerminalPane(sessionId);
            }
        }
    }, [sessionId, liveTerminal?.id, liveTerminal?.status, liveTerminal?.updatedAt, windowWidth, isSharedRestricted, openTerminalPane]);

    // Auto-open isolated remote browser pane when agent requests login/2FA handoff
    const lastHandoffBrowserRef = React.useRef<string>('');
    React.useEffect(() => {
        if (Platform.OS !== 'web' || windowWidth < 960 || isSharedRestricted) return;
        if (liveBrowserHandoff?.status === 'awaiting_handoff') {
            const key = `${sessionId}:${liveBrowserHandoff.id}:${liveBrowserHandoff.updatedAt}`;
            if (lastHandoffBrowserRef.current !== key) {
                lastHandoffBrowserRef.current = key;
                openBrowserPane(sessionId);
            }
        }
    }, [sessionId, liveBrowserHandoff?.id, liveBrowserHandoff?.status, liveBrowserHandoff?.updatedAt, windowWidth, isSharedRestricted, openBrowserPane]);
    const [resourceBrowser, setResourceBrowser] = React.useState(false);
    const [sidebarExpanded, setSidebarExpanded] = React.useState(false);
    const [searchFocusSeq, setSearchFocusSeq] = React.useState(0);
    React.useEffect(() => { setSidebarExpanded(false); setResourceBrowser(false); }, [sessionId]);
    const showSidebar = canShowSidebar && sidebarExpanded;

    // Match left sidebar width: 30% of window, clamped to 250–360px
    const sidebarWidth = Math.min(windowWidth - 32, 340);

    // Sidebar panels are user-managed and persisted in local settings so the
    // layout (which panels are open + which is active) survives reloads and
    // long absences. State is device-local, shared across sessions.
    const sidebarPanelsOpen = useLocalSetting('sidebarPanelsOpen') as SidebarMode[];
    const sidebarPanelActiveRaw = useLocalSetting('sidebarPanelActive') as SidebarMode | null;
    // Guard against an inconsistent persisted value: the active panel must be
    // one of the open panels, otherwise fall back to the last opened (or none).
    const sidebarPanelActive = React.useMemo<SidebarMode | null>(() => {
        if (sidebarPanelActiveRaw && sidebarPanelsOpen.includes(sidebarPanelActiveRaw)) {
            return sidebarPanelActiveRaw;
        }
        return sidebarPanelsOpen[sidebarPanelsOpen.length - 1] ?? null;
    }, [sidebarPanelActiveRaw, sidebarPanelsOpen]);

    const openSidebarPanel = React.useCallback((panel: SidebarMode) => {
        const cur = storage.getState().localSettings.sidebarPanelsOpen as SidebarMode[];
        const open = cur.includes(panel) ? cur : [...cur, panel];
        storage.getState().applyLocalSettings({ sidebarPanelsOpen: open, sidebarPanelActive: panel });
    }, []);
    const selectSidebarPanel = React.useCallback((panel: SidebarMode) => {
        const cur = storage.getState().localSettings.sidebarPanelsOpen as SidebarMode[];
        if (cur.includes(panel)) {
            storage.getState().applyLocalSettings({ sidebarPanelActive: panel });
        }
    }, []);
    // Raw panel removal (no side-chat teardown). Public closeSidebarPanel below
    // wraps this so closing the "Side chat" chip also tears down its children.
    const removeSidebarPanel = React.useCallback((panel: SidebarMode) => {
        const state = storage.getState().localSettings;
        const open = (state.sidebarPanelsOpen as SidebarMode[]).filter((p) => p !== panel);
        const active = state.sidebarPanelActive === panel
            ? (open[open.length - 1] ?? null)
            : (state.sidebarPanelActive as SidebarMode | null);
        storage.getState().applyLocalSettings({ sidebarPanelsOpen: open, sidebarPanelActive: active });
    }, []);

    // Side chats live inside the single "sideChat" panel as switchable tabs.
    // Creation is unified into the sidebar panel picker (the top "+") so there
    // is no separate per-tab add button. Which side chat is focused lives here
    // (not in the panel) so the picker can create-and-focus a new one in one go.
    const rawSideChats = useSideChatSessions(sessionId);
    const sideChatForkSource = session && !session.shared ? getSessionForkSource(session) : null;
    const [activeSideChatId, setActiveSideChatId] = React.useState<string | null>(null);
    // Optimistically hide a side chat the instant it's closed. The server's
    // /archive only flips active=false (not lifecycleState), so if the CLI is
    // already dead the fallback archive wouldn't drop the tab via
    // useSideChatSessions — this makes the tab disappear immediately regardless.
    const [closedSideChatIds, setClosedSideChatIds] = React.useState<Set<string>>(() => new Set());
    const sideChats = React.useMemo(
        () => rawSideChats.filter((s) => !closedSideChatIds.has(s.id)),
        [rawSideChats, closedSideChatIds],
    );
    // Prune closed ids once the underlying sessions actually leave the store, so
    // the set can't grow without bound.
    React.useEffect(() => {
        setClosedSideChatIds((prev) => {
            if (prev.size === 0) return prev;
            const live = new Set(rawSideChats.map((s) => s.id));
            const next = new Set<string>();
            let changed = false;
            prev.forEach((id) => { if (live.has(id)) next.add(id); else changed = true; });
            return changed ? next : prev;
        });
    }, [rawSideChats]);

    // Best-effort close: kill the agent, fall back to server-side archive.
    const archiveSideChatSession = React.useCallback((id: string) => {
        (async () => {
            const killed = await sessionKill(id);
            if (!killed.success) {
                await sessionArchive(id);
            }
            try {
                await sync.refreshSessions();
            } catch {
                // Broadcast sync reconciles shortly even if this flaked.
            }
        })();
    }, []);

    const [creatingSideChat, createSideChat] = useLmcAction(async () => {
        if (!sideChatForkSource) {
            throw new LmcError(t('sideChat.unavailable'), false);
        }
        const result = await spawnSideChat(sideChatForkSource);
        if (result.type === 'error') {
            throw new LmcError(result.errorMessage, true);
        }
        if (result.type === 'success') {
            setActiveSideChatId(result.sessionId);
            openSidebarPanel('sideChat');
        }
    });

    React.useEffect(() => {
        if (!pendingSideAsk || pendingSideAsk.sessionId !== sessionId) return;
        const { text, seq } = pendingSideAsk;
        useWorkspaceBus.getState().consumeSideAsk(sessionId, seq);
        const existingId = activeSideChatId ?? sideChats[0]?.id ?? null;
        if (existingId) {
            setSidebarExpanded(true);
            setResourceBrowser(true);
            openSidebarPanel('sideChat');
            setActiveSideChatId(existingId);
            useWorkspaceBus.getState().insertIntoComposer(existingId, text);
            return;
        }
        if (!sideChatForkSource) {
            useWorkspaceBus.getState().insertIntoComposer(sessionId, text);
            return;
        }
        void (async () => {
            const result = await spawnSideChat(sideChatForkSource);
            if (result.type === 'success') {
                setSidebarExpanded(true);
                setResourceBrowser(true);
                openSidebarPanel('sideChat');
                setActiveSideChatId(result.sessionId);
                useWorkspaceBus.getState().insertIntoComposer(result.sessionId, text);
            } else {
                useWorkspaceBus.getState().insertIntoComposer(sessionId, text);
            }
        })();
    }, [pendingSideAsk, sessionId, activeSideChatId, sideChats, sideChatForkSource, openSidebarPanel]);

    const closeSideChat = React.useCallback((id: string) => {
        const idx = sideChats.findIndex((s) => s.id === id);
        const neighbour = idx !== -1 ? (sideChats[idx - 1] ?? sideChats[idx + 1] ?? null) : null;
        setActiveSideChatId(neighbour?.id ?? null);
        setClosedSideChatIds((prev) => new Set(prev).add(id));
        if (!neighbour) {
            removeSidebarPanel('sideChat');
        }
        archiveSideChatSession(id);
    }, [sideChats, removeSidebarPanel, archiveSideChatSession]);

    // Closing the "Side chat" panel chip tears down every side chat at once.
    const closeAllSideChats = React.useCallback(() => {
        const ids = sideChats.map((s) => s.id);
        setActiveSideChatId(null);
        setClosedSideChatIds((prev) => {
            const next = new Set(prev);
            ids.forEach((id) => next.add(id));
            return next;
        });
        removeSidebarPanel('sideChat');
        ids.forEach(archiveSideChatSession);
    }, [sideChats, removeSidebarPanel, archiveSideChatSession]);

    const closeSidebarPanel = React.useCallback((panel: SidebarMode) => {
        if (panel === 'sideChat') {
            closeAllSideChats();
            return;
        }
        removeSidebarPanel(panel);
    }, [closeAllSideChats, removeSidebarPanel]);

    // Overlay state is managed as a browser-style history stack so the
    // sidebar's back / forward arrows can navigate between chat ↔ diff ↔ file
    // while keeping the chat mounted. Stack + cursor live in one piece
    // of state so functional updates stay coordinated.
    type OverlayEntry =
        | { kind: 'none' }
        | { kind: 'diff'; file: string | null }
        | { kind: 'file'; path: string; line?: number | null }
        | { kind: 'tool'; messageId: string };
    const [overlayHistory, setOverlayHistory] = React.useState<{ stack: OverlayEntry[]; cursor: number }>(
        { stack: [{ kind: 'none' }], cursor: 0 }
    );
    const overlayCurrent = overlayHistory.stack[overlayHistory.cursor] ?? { kind: 'none' };
    const diffViewOpen = overlayCurrent.kind === 'diff';
    const fileViewPath = overlayCurrent.kind === 'file' ? overlayCurrent.path : null;
    const fileViewLine = overlayCurrent.kind === 'file' ? (overlayCurrent.line ?? null) : null;
    const toolOverlayMessageId = overlayCurrent.kind === 'tool' ? overlayCurrent.messageId : null;
    const scrollToFile = overlayCurrent.kind === 'diff' ? overlayCurrent.file : null;

    const pushOverlay = React.useCallback((entry: OverlayEntry) => {
        setOverlayHistory((prev) => {
            const truncated = prev.stack.slice(0, prev.cursor + 1);
            truncated.push(entry);
            return { stack: truncated, cursor: truncated.length - 1 };
        });
    }, []);

    // Tool rows open their detail here rather than pushing a screen; the
    // transcript underneath keeps its scroll position and streaming state.
    React.useEffect(() => {
        useToolOverlay.getState().setOpener((messageId: string) => pushOverlay({ kind: 'tool', messageId }));
        const openFile = (path: string, line?: number | null) => pushOverlay({ kind: 'file', path, line: line ?? null });
        useToolOverlay.getState().setFileOpener(openFile, sessionId);
        return () => {
            useToolOverlay.getState().setOpener(null);
            if (useToolOverlay.getState().openFile === openFile) useToolOverlay.getState().setFileOpener(null);
        };
    }, [pushOverlay, sessionId]);

    const handleSidebarFilePress = React.useCallback((file: GitFileStatus) => {
        if (file.status === 'deleted') return;
        pushOverlay({ kind: 'diff', file: file.fullPath });
    }, [pushOverlay]);
    const handleAllFilesFilePress = React.useCallback((filePath: string, line?: number | null) => {
        pushOverlay({ kind: 'file', path: filePath, line: line ?? null });
    }, [pushOverlay]);

    const handleOpenQuickOpen = React.useCallback(() => {
        openQuickOpenFileDialog(sessionId, (path, line) => {
            setSidebarExpanded(false);
            handleAllFilesFilePress(path, line);
        });
    }, [sessionId, handleAllFilesFilePress]);

    const handleOpenRepoSearch = React.useCallback(() => {
        if (!canShowSidebar) return;
        openSidebarPanel('search');
        setResourceBrowser(true);
        setSidebarExpanded(true);
        setSearchFocusSeq((n) => n + 1);
    }, [canShowSidebar, openSidebarPanel]);

    const handleOpenProblems = React.useCallback(() => {
        if (!canShowSidebar) return;
        openSidebarPanel('problems');
        setResourceBrowser(true);
        setSidebarExpanded(true);
    }, [canShowSidebar, openSidebarPanel]);

    // Global session code-reading shortcuts: Cmd+P (Quick Open), Cmd+Shift+F (Repo Search), Cmd+Shift+E (Problems)
    React.useEffect(() => {
        if (Platform.OS !== 'web' || !session || typeof window === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing || event.altKey || (!event.metaKey && !event.ctrlKey)) return;
            const key = event.key.toLowerCase();
            if (!event.shiftKey && key === 'p') {
                event.preventDefault();
                handleOpenQuickOpen();
            } else if (event.shiftKey && key === 'f') {
                event.preventDefault();
                handleOpenRepoSearch();
            } else if (event.shiftKey && key === 'e') {
                event.preventDefault();
                handleOpenProblems();
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [session, handleOpenQuickOpen, handleOpenRepoSearch, handleOpenProblems]);

    // Leaving an overlay: step back through the stack, or drop straight to the
    // chat when this is the only entry. Floating previews and tool details
    // share it so every surface exits the same way.
    const closeOverlay = React.useCallback(() => {
        if (!useOverlayNav.getState().back()) {
            setOverlayHistory({ stack: [{ kind: 'none' }], cursor: 0 });
        }
    }, []);

    // Wire intra-session back / forward into the global SidebarNavigator arrows.
    const canOverlayBack = overlayHistory.cursor > 0;
    const canOverlayForward = overlayHistory.cursor < overlayHistory.stack.length - 1;
    React.useEffect(() => {
        useOverlayNav.getState().publish({
            canBack: canOverlayBack,
            canForward: canOverlayForward,
            back: () => {
                if (!canOverlayBack) return false;
                setOverlayHistory((prev) => (
                    prev.cursor <= 0 ? prev : { ...prev, cursor: prev.cursor - 1 }
                ));
                return true;
            },
            forward: () => {
                if (!canOverlayForward) return false;
                setOverlayHistory((prev) => (
                    prev.cursor >= prev.stack.length - 1 ? prev : { ...prev, cursor: prev.cursor + 1 }
                ));
                return true;
            },
        });
        return () => useOverlayNav.getState().reset();
    }, [canOverlayBack, canOverlayForward]);

    // Compute header props based on session state
    const headerProps = useMemo(() => {
        if (!isDataReady) {
            return { title: '', folderName: undefined, isConnected: false };
        }
        if (!session) {
            return { title: t('errors.sessionUnavailable'), folderName: undefined, isConnected: false };
        }
        const isConnected = session.presence === 'online';
        const pathSegments = session.metadata?.path?.split(/[/\\]/).filter(Boolean);
        const folderName = pathSegments?.[pathSegments.length - 1];
        const sessionName = getSessionName(session);
        return {
            title: sessionName,
            folderName,
            isConnected,
        };
    }, [session, isDataReady]);
    const headerReady = isDataReady && !!session;

    // Keep the browser tab title synced to the active focused primary session on Web.
    const webTabOwnerIdRef = React.useRef<number | null>(null);
    const activeWebTabTitle = headerReady ? headerProps.title : null;
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        if (!isFocused) {
            if (webTabOwnerIdRef.current !== null) {
                releaseWebTabSessionTitle(webTabOwnerIdRef.current);
                webTabOwnerIdRef.current = null;
            }
            return;
        }
        if (webTabOwnerIdRef.current === null) {
            webTabOwnerIdRef.current = claimWebTabTitleOwner();
        }
        setWebTabSessionTitle(webTabOwnerIdRef.current, activeWebTabTitle);
    }, [isFocused, activeWebTabTitle]);
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        return () => {
            if (webTabOwnerIdRef.current !== null) {
                releaseWebTabSessionTitle(webTabOwnerIdRef.current);
                webTabOwnerIdRef.current = null;
            }
        };
    }, []);
    const headerRight = session && deviceType === 'phone' && Platform.OS === 'web'
        ? <SessionHeaderActions key={sessionId} sessionId={sessionId} />
        : session && deviceType === 'phone' && Platform.OS !== 'web'
        ? (
            <Pressable
                onPress={() => openSessionInfo(sessionId)}
                hitSlop={10}
            >
                <Avatar
                    id={getSessionAvatarId(session)}
                    size={28}
                    monochrome={!headerProps.isConnected}
                    flavor={session.metadata?.flavor}
                    clientId={session.metadata?.client?.id}
                />
            </Pressable>
        )
        : null;

    // Desktop: the top bar spans both panes, so it draws the session header.
    // Desktop needs no session header: the sidebar names the session, and the
    // composer's animated rim says when the agent is working.
    const usesSharedTopBar = false;
    // The shared 800pt page width was tuned for settings lists, and reads
    // cramped for a conversation; 910 fills the gutters without losing the
    // centred column. Native phones keep their own screen-derived width.
    const sessionColumnWidth = Number.isFinite(layout.maxWidth) ? theme.personalization.contentWidth : layout.maxWidth;
    const showsSessionHeader = !(Platform.OS === 'web' && isTablet);
    // Keep the fixed header inside the chat pane, including personalized drawer
    // widths and the collapsed rail. Its actions share one row with file edit/close actions.
    const { leftInset } = useDesktopPane();
    const desktopSidebarWidth = Platform.OS === 'web' ? leftInset : 0;
    const platformPillClearance = usePlatformPillClearance();
    const cliOutdated = useCliOutdated(session?.metadata);
    const inChatSearchOpen = useWorkspaceBus((state) => state.inChatSearchSessionId === sessionId);
    const handleToggleInChatSearch = React.useCallback(() => {
        if (inChatSearchOpen) useWorkspaceBus.getState().closeInChatSearch();
        else useWorkspaceBus.getState().openInChatSearch(sessionId);
    }, [inChatSearchOpen, sessionId]);
    const handleToggleSidebar = React.useCallback(() => {
        setSidebarExpanded((value) => !value);
    }, []);
    const useMobileHeaderToolbox = Boolean(session && showsSessionHeader && (!isTablet || windowWidth < 680));
    const [workspaceViewMode, setWorkspaceViewMode] = useSettingMutable('workspaceViewMode');
    const viewModeCopy = getV280CopyA(getCurrentLanguage()).viewMode;
    const isConciseView = workspaceViewMode === 'concise';
    const viewModeToggleLabel = `${viewModeCopy.label}: ${isConciseView ? viewModeCopy.concise : viewModeCopy.engineering}`;
    const handleToggleViewMode = React.useCallback(() => {
        setWorkspaceViewMode(isConciseView ? 'engineering' : 'concise');
    }, [isConciseView, setWorkspaceViewMode]);
    // Phone header: workbench tools fold into the single session menu. Marketplace is
    // omitted on purpose — the composer already carries its own entry.
    const mobileToolboxProps: MobileHeaderToolboxProps = {
        inChatSearchOpen,
        onToggleInChatSearch: handleToggleInChatSearch,
        isSharedRestricted,
        previewActive: showPreviewInSplit || livePreview?.status === 'running',
        onOpenPreview: handleOpenPreview,
        terminalActive: showTerminalInSplit,
        terminalAwaitingHandoff: liveTerminal?.status === 'awaiting_handoff',
        onOpenTerminal: handleOpenTerminal,
        browserActive: showBrowserInSplit,
        browserAwaitingHandoff: liveBrowserHandoff?.status === 'awaiting_handoff',
        onOpenBrowser: handleOpenBrowser,
        canShowSidebar,
        filesActive: showSidebar,
        onToggleFiles: handleToggleSidebar,
        isConciseView,
        viewModeLabel: viewModeToggleLabel,
        onToggleViewMode: handleToggleViewMode,
    };
    const mobileToolboxItems = useMobileHeaderToolbox ? buildMobileToolboxItems(mobileToolboxProps) : undefined;
    const mobileToolboxDotTone = useMobileHeaderToolbox ? resolveMobileToolboxDotTone(mobileToolboxProps) : undefined;
    const stageToggleLabel = getV280CopyB(getCurrentLanguage()).stage.toggle;
    const handleToggleStage = React.useCallback(() => {
        const bus = useWorkspaceBus.getState();
        if (stageOpen) {
            bus.closeFilesStage();
            bus.closeDiffStage();
            bus.closeWorkersStage();
        } else if (canStageRepo && session?.metadata?.orchestration?.role !== 'hub') {
            bus.openFilesStage(sessionId);
        } else {
            bus.openWorkersStage(sessionId);
        }
    }, [stageOpen, canStageRepo, session?.metadata?.orchestration?.role, sessionId]);
    const paneActions = (
        <>
            {session && (
                <Pressable
                    testID="session-in-chat-search-button"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.workspace.searchInChat')}
                    accessibilityState={{ expanded: inChatSearchOpen }}
                    tooltip={t('lmc.workspace.searchInChat')}
                    onPress={handleToggleInChatSearch}
                    style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.55 : 1 })}
                >
                    <SidebarIcon name="search-outline" size={19} color={inChatSearchOpen ? theme.colors.radio.active : theme.colors.textSecondary} />
                </Pressable>
            )}
            {session && !isSharedRestricted && (
                <>
                    <Pressable
                        testID="session-live-preview-button"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.workspace.previewOpenButton')}
                        accessibilityState={{ expanded: showPreviewInSplit }}
                        tooltip={t('lmc.workspace.previewOpenButton')}
                        onPress={handleOpenPreview}
                        style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.55 : 1 })}
                    >
                        <SidebarIcon name="globe-outline" size={19} color={showPreviewInSplit || livePreview?.status === 'running' ? theme.colors.radio.active : theme.colors.textSecondary} />
                    </Pressable>
                    <Pressable
                        testID="session-shared-terminal-button"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.workspace.terminalOpenButton')}
                        accessibilityState={{ expanded: showTerminalInSplit }}
                        tooltip={t('lmc.workspace.terminalOpenButton')}
                        onPress={handleOpenTerminal}
                        style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.55 : 1 })}
                    >
                        <SidebarIcon
                            name="terminal-outline"
                            size={19}
                            color={liveTerminal?.status === 'awaiting_handoff' ? '#D97706' : (showTerminalInSplit ? theme.colors.radio.active : theme.colors.textSecondary)}
                        />
                    </Pressable>
                    <Pressable
                        testID="session-remote-browser-button"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.workspace.browserOpenButton')}
                        accessibilityState={{ expanded: showBrowserInSplit }}
                        tooltip={t('lmc.workspace.browserPaneTitle')}
                        onPress={handleOpenBrowser}
                        style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.55 : 1 })}
                    >
                        <SidebarIcon
                            name="browsers-outline"
                            size={19}
                            color={liveBrowserHandoff?.status === 'awaiting_handoff' ? '#D97706' : (showBrowserInSplit ? theme.colors.radio.active : theme.colors.textSecondary)}
                        />
                    </Pressable>
                </>
            )}
            {windowWidth >= 900 && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={chatWideMode ? t('lmc.common.standardWidth') : t('lmc.common.wideMode')}
                    accessibilityState={{ selected: chatWideMode }}
                    tooltip={chatWideMode ? t('lmc.common.standardWidth') : t('lmc.common.wideMode')}
                    onPress={() => sync.applySettings({ chatWideMode: !chatWideMode })}
                    style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.55 : 1 })}
                >
                    <SidebarIcon name={chatWideMode ? 'contract-outline' : 'expand-outline'} size={20} color={theme.colors.textSecondary} />
                </Pressable>
            )}
            {canUseStage && (
                <Pressable
                    testID="session-stage-button"
                    accessibilityRole="button"
                    accessibilityLabel={stageToggleLabel}
                    accessibilityState={{ expanded: stageOpen }}
                    tooltip={stageToggleLabel}
                    onPress={handleToggleStage}
                    style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.55 : 1 })}
                >
                    <SidebarIcon name="albums-outline" size={19} color={stageOpen ? theme.colors.radio.active : theme.colors.textSecondary} />
                </Pressable>
            )}
            {session && (
                <Pressable
                    testID="session-view-mode-button"
                    accessibilityRole="button"
                    accessibilityLabel={viewModeToggleLabel}
                    accessibilityState={{ selected: isConciseView }}
                    tooltip={viewModeToggleLabel}
                    onPress={handleToggleViewMode}
                    style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.55 : 1 })}
                >
                    <SidebarIcon name={isConciseView ? 'sparkles-outline' : 'eye-outline'} size={18} color={isConciseView ? theme.colors.radio.active : theme.colors.textSecondary} />
                </Pressable>
            )}
            {canShowSidebar && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={showSidebar ? t('lmc.common.closeResources') : t('lmc.common.openResources')}
                    accessibilityState={{ expanded: showSidebar }}
                    tooltip={showSidebar ? t('lmc.common.closeResources') : t('lmc.common.openResources')}
                    onPress={() => setSidebarExpanded(value => !value)}
                    style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 10, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.55 : 1 })}
                >
                    <SidebarIcon name="folder-outline" size={20} color={showSidebar ? theme.colors.radio.active : theme.colors.textSecondary} />
                </Pressable>
            )}
        </>
    );
    const rightSplitWidth = showRightSplitPane ? Math.floor((windowWidth - desktopSidebarWidth) / 2) : 0;
    const chatColumnWidth = chatWideMode && windowWidth >= 900 ? CHAT_WIDE_WIDTH : sessionColumnWidth;
    // Only worth putting a card beside the transcript when there is room beside
    // it: the card would otherwise sit on top of the text it reports about. The
    // pane is the window minus the desktop sidebar, which zen mode hides.
    const paneWidth = windowWidth - desktopSidebarWidth - rightSplitWidth;
    const gutter = (paneWidth - sessionColumnWidth) / 2;
    const paneHasGutter = isTablet && Platform.OS === 'web' && !chatWideMode
        && gutter >= STATUS_CARD_MIN_WIDTH + STATUS_CARD_INSET * 2;
    // As wide as the gutter allows, so the message wraps less and the card can
    // stand at the height of the sidebar card beside it.
    const statusCardWidth = Math.min(STATUS_CARD_MAX_WIDTH, gutter - STATUS_CARD_INSET * 2);
    const [mobileBannerHeight, setMobileBannerHeight] = React.useState(0);
    React.useEffect(() => {
        setMobileBannerHeight(0);
    }, [paneHasGutter, sessionId]);
    const handleStatusBannerLayout = React.useCallback((event: LayoutChangeEvent) => {
        if (paneHasGutter) return;
        const nextHeight = Math.ceil(event.nativeEvent.layout.height);
        setMobileBannerHeight((current) => (Math.abs(current - nextHeight) < 1 ? current : nextHeight));
    }, [paneHasGutter]);
    const mobileBannerTopInset = !paneHasGutter && mobileBannerHeight > 0
        ? mobileBannerHeight + 16 + (inChatSearchOpen ? 56 : 0)
        : 0;
    const headerShown = !(isLandscape && deviceType === 'phone' && Platform.OS !== 'web');
    const shellCanvasRef = React.useRef<View>(null);
    const shellHeaderRef = React.useRef<View>(null);
    useShellSkinVars(shellCanvasRef, 'canvas');
    useShellSkinVars(shellHeaderRef, 'header', headerShown);
    const mainContent = (
        <ChatWidthContext.Provider value={chatColumnWidth}>
            <MobileGlassBackdrop enabled={deviceType === 'phone' && Platform.OS !== 'web'} />
            {/* Status bar shadow for landscape mode */}
            {isLandscape && deviceType === 'phone' && (
                <View style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    height: safeArea.top,
                    backgroundColor: theme.colors.surface,
                    zIndex: 1000,
                    shadowColor: theme.colors.shadow.color,
                    shadowOffset: {
                        width: 0,
                        height: 2,
                    },
                    shadowOpacity: theme.colors.shadow.opacity,
                    shadowRadius: 3,
                    elevation: 5,
                }} />
            )}

            {/* Content based on state */}
            <View
                ref={shellCanvasRef}
                style={{
                    flex: 1,
                    paddingTop: !(isLandscape && deviceType === 'phone' && Platform.OS !== 'web')
                        ? contentRunsUnderHeader
                            ? 0
                            : effectiveTopInset + mobileHeaderHeight + (!isTablet && realtimeStatus !== 'disconnected' ? VOICE_PILL_TOTAL_HEIGHT : 0)
                        : 0,
                }}
            >
                <MainShellBackdrop contentWidth={chatColumnWidth} topInset={effectiveTopInset + mobileHeaderHeight} bottomInset={SHELL_STICKER_BOTTOM} />
                {!isDataReady ? (
                    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
                        <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                    </View>
                ) : !session ? (
                    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
                        <Ionicons name="lock-closed-outline" size={48} color={theme.colors.textSecondary} />
                        <Text style={{ color: theme.colors.text, fontSize: 20, marginTop: 16, fontWeight: '600' }}>{t('errors.sessionUnavailable')}</Text>
                        <Text style={{ color: theme.colors.textSecondary, fontSize: 15, marginTop: 8, textAlign: 'center', paddingHorizontal: 32 }}>{t('errors.sessionUnavailableDescription')}</Text>
                    </View>
                ) : isCurrentSessionLocked ? (
                    <View testID="locked-session-gate" style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 32, gap: 12 }}>
                        <Ionicons name="lock-closed-outline" size={46} color={theme.colors.textSecondary} />
                        <Text style={{ color: theme.colors.text, fontSize: 19, ...Typography.default('semiBold') }}>
                            {t('lmc.workspace.lockedGateTitle')}
                        </Text>
                        <Text style={{ color: theme.colors.textSecondary, fontSize: 14, textAlign: 'center', maxWidth: 360, ...Typography.default() }}>
                            {t('lmc.workspace.lockedGateBody')}
                        </Text>
                        <Pressable
                            testID="locked-session-gate-unlock"
                            onPress={() => openLockedChatsPinModal({ mode: lockedChatsPinHash ? 'verify' : 'setup' })}
                            style={({ pressed }) => ({
                                marginTop: 6,
                                paddingHorizontal: 18,
                                paddingVertical: 10,
                                borderRadius: 12,
                                backgroundColor: theme.colors.button.primary.background,
                                opacity: pressed ? 0.8 : 1,
                            })}
                        >
                            <Text style={{ color: theme.colors.button.primary.tint, fontSize: 14, ...Typography.default('semiBold') }}>
                                {t('lmc.workspace.lockedGateAction')}
                            </Text>
                        </Pressable>
                    </View>
                ) : (
                    <SessionViewLoaded
                        key={sessionId}
                        sessionId={sessionId}
                        session={session}
                        topBannerInset={mobileBannerTopInset}
                        onHeaderBackdropVisibilityChange={contentRunsUnderHeader
                            ? setHeaderBackdropVisible
                            : undefined}
                    />
                )}
            </View>

            {(fileViewPath || diffViewOpen) && <SessionPreviewDialog
                sessionId={sessionId}
                filePath={fileViewPath ?? undefined}
                targetLine={fileViewLine}
                diffFile={scrollToFile}
                onClose={closeOverlay}
            />}

            {/* Render the overlay header after the dynamic list so native blur samples its content.
                Floating banners, the new-version pill, and overlays render after and above it (zIndex > 1000)
                so the header's frosted webScrim never blurs them. */}
            {headerShown && (
                <View ref={shellHeaderRef} {...(Platform.OS === 'web' ? { dataSet: { lmcSessionHeader: 'true' } } : {})} style={{
                    // Browsers can pan a page while restoring focus. The
                    // navigation must stay at the viewport edge, independent of
                    // the transcript and the absolute status cards below it.
                    position: Platform.OS === 'web' ? 'fixed' as any : 'absolute',
                    top: Platform.OS === 'web' ? 'var(--lmc-session-header-offset, 0px)' as any : 0,
                    left: desktopSidebarWidth,
                    right: rightSplitWidth,
                    zIndex: 1000
                }}>
                    <ChatHeaderView
                        title={headerReady && showsSessionHeader ? headerProps.title : ''}
                        folderName={headerProps.folderName}
                        isConnected={headerProps.isConnected}
                        backdropVisible={headerBackdropVisible}
                        rightSlot={
                            useMobileHeaderToolbox ? (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                                    <HubOrchestrationHeaderPill sessionId={sessionId} paneWidth={paneWidth} />
                                    <SessionCollaborationPill sessionId={sessionId} paneWidth={paneWidth} />
                                    <SessionBoundLanWorkspacePill sessionId={sessionId} compact />
                                    <SessionHeaderActions
                                        key={sessionId}
                                        sessionId={sessionId}
                                        toolboxItems={mobileToolboxItems}
                                        toolboxDotTone={mobileToolboxDotTone}
                                        compact
                                    />
                                </View>
                            ) : !session && showsSessionHeader && (!isTablet || windowWidth < 680) ? (
                                <View
                                    pointerEvents="none"
                                    accessibilityElementsHidden
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 2, opacity: 0.34 }}
                                >
                                    <View style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
                                        <SidebarIcon name="ellipsis-horizontal" size={20} color={theme.colors.header.tint} />
                                    </View>
                                </View>
                            ) : session ? (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                                    <HubOrchestrationHeaderPill sessionId={sessionId} paneWidth={paneWidth} />
                                    <SessionCollaborationPill sessionId={sessionId} paneWidth={paneWidth} />
                                    <SessionBoundLanWorkspacePill sessionId={sessionId} />
                                    {headerRight}
                                    {(!isTablet || Platform.OS === 'web') && paneActions}
                                </View>
                            ) : null
                        }
                        onTitlePress={session ? () => openSessionInfo(sessionId) : undefined}
                        onBackPress={() => router.back()}
                        onMenuPress={Platform.OS === 'web' && !isTablet ? openSessionDrawer : undefined}
                    />
                    {/* Voice status bar below header - not on tablet (shown in sidebar) */}
                    {!isTablet && realtimeStatus !== 'disconnected' && (
                        <VoiceAssistantStatusBar variant="full" />
                    )}
                </View>
            )}

            {toolOverlayMessageId && (
                <SessionToolOverlay
                    sessionId={sessionId}
                    messageId={toolOverlayMessageId}
                    top={effectiveTopInset + mobileHeaderHeight + 8}
                    onClose={closeOverlay}
                />
            )}

            {/* Status cards sit in the pane's top-left corner on desktop, on the
                same top line and the same 8pt inset as the sidebar's own cards,
                and the same width — so the two sides read as one row rather than
                two floating boxes. A phone has no gutter, so they stay under the
                header and span the column there. Kept at zIndex 1050 (above the
                header's zIndex 1000 frosted scrim, below search/drawers/modals). */}
            {session && (
                <View
                    pointerEvents="box-none"
                    onLayout={paneHasGutter ? undefined : handleStatusBannerLayout}
                    style={{
                        position: 'absolute',
                        zIndex: 1050,
                        gap: 8,
                        ...(paneHasGutter
                            // Flush to the pane edge when the sidebar is expanded (its
                            // 8pt padding provides the gutter); when collapsed, clear
                            // the persistent top-left sidebar toggle header cleanly.
                            ? {
                                top: effectiveTopInset + (zenMode ? DESKTOP_HEADER_HEIGHT + 8 : STATUS_CARD_INSET),
                                left: zenMode ? 16 : 0,
                                width: statusCardWidth,
                            }
                            : {
                                // The app-wide status pill takes the first line under the header.
                                top: effectiveTopInset + mobileHeaderHeight + 8 + (inChatSearchOpen ? 56 : 0) + platformPillClearance,
                                left: 0,
                                right: 0,
                                alignItems: 'center',
                                paddingHorizontal: chatColumnWidth === CHAT_WIDE_WIDTH ? 0 : 12,
                            }),
                    }}
                >
                    <SessionTopBannerSlot key={sessionId} centered={!paneHasGutter} notices={[
                        {
                            key: 'diagnostic',
                            node: <EngineDiagnosticBanner sessionId={sessionId} visible={isFocused} maxWidth={paneHasGutter ? statusCardWidth : chatColumnWidth} />,
                        },
                        {
                            key: 'engine-auth',
                            node: !session.shared && !session.metadata?.sharedDevice ? (
                                <EngineAuthBanner
                                    sessionId={sessionId}
                                    maxWidth={paneHasGutter ? statusCardWidth : chatColumnWidth}
                                    minHeight={paneHasGutter ? sidebarCardHeight : undefined}
                                />
                            ) : null,
                        },
                        {
                            key: 'browser-handoff',
                            visible: !isSharedRestricted && liveBrowserHandoff?.status === 'awaiting_handoff' && !showBrowserInSplit,
                            node: (
                                <SessionTopPill
                                    testID="session-browser-handoff-pill"
                                    tone="warning"
                                    icon="browsers-outline"
                                    label={`${t('lmc.workspace.browserHandoffBanner')}${liveBrowserHandoff?.reason ? ` · ${liveBrowserHandoff.reason}` : ''}`}
                                    onPress={handleOpenBrowser}
                                />
                            ),
                        },
                        {
                            key: 'terminal-handoff',
                            visible: !isSharedRestricted && liveTerminal?.status === 'awaiting_handoff' && !showTerminalInSplit,
                            node: (
                                <SessionTopPill
                                    testID="session-terminal-handoff-pill"
                                    tone="warning"
                                    icon="terminal-outline"
                                    label={`${t('lmc.workspace.terminalHandoffBanner')}${liveTerminal?.reason ? ` · ${liveTerminal.reason}` : ''}`}
                                    onPress={handleOpenTerminal}
                                />
                            ),
                        },
                        {
                            // A plan waiting for a verdict outranks one that is merely on file.
                            key: liveActivePlan?.status === 'pending_review' ? 'plan-review' : 'plan',
                            visible: Boolean(liveActivePlan),
                            node: liveActivePlan ? (
                                <SessionTopPill
                                    testID="session-active-plan-pill"
                                    tone={liveActivePlan.status === 'pending_review' ? 'accent' : 'neutral'}
                                    icon="document-text-outline"
                                    label={t('lmc.workspace.planReviewPill', { version: liveActivePlan.version, title: liveActivePlan.title })}
                                    onPress={handleOpenPlanReview}
                                />
                            ) : null,
                        },
                        {
                            key: 'refresh',
                            node: (
                                <SessionRefreshBanner
                                    sessionId={sessionId}
                                    maxWidth={paneHasGutter ? statusCardWidth : chatColumnWidth}
                                    minHeight={paneHasGutter ? sidebarCardHeight : undefined}
                                />
                            ),
                        },
                        {
                            key: 'cli-outdated',
                            visible: cliOutdated.outdated && !(isLandscape && deviceType === 'phone'),
                            node: <CliOutdatedNotice onDismiss={cliOutdated.dismiss} />,
                        },
                        {
                            key: 'worktree',
                            node: (
                                <WorktreeStatusBanner
                                    sessionId={sessionId}
                                    active={Boolean(session.active)}
                                    path={session.metadata?.path}
                                    shared={Boolean(session.shared)}
                                />
                            ),
                        },
                        {
                            key: 'interactive-panel',
                            visible: Boolean(showInteractivePanelPill && liveInteractivePanel),
                            node: liveInteractivePanel ? (
                                <View
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        maxWidth: '100%',
                                        minWidth: 0,
                                        borderRadius: 12,
                                        backgroundColor: theme.colors.surface,
                                        ...lmcSurfaceBorder(theme),
                                        ...lmcElevation(theme, 1),
                                        overflow: 'hidden',
                                    }}
                                >
                                    <Pressable
                                        accessibilityRole="button"
                                        onPress={handleOpenLivePanel}
                                        style={{
                                            flex: 1,
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 8,
                                            minWidth: 0,
                                            paddingLeft: 10,
                                            paddingRight: 8,
                                            paddingVertical: 7,
                                        }}
                                        testID="session-interactive-panel-pill"
                                    >
                                        <SidebarIcon name="browsers-outline" size={14} color={lmcColors(theme).brandInk} />
                                        <Text numberOfLines={1} style={{ flex: 1, flexShrink: 1, minWidth: 0, fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                            {t('lmc.workspace.interactivePanelOpenPill', { title: liveInteractivePanel.title })}
                                        </Text>
                                        <SidebarIcon name="chevron-forward" size={14} color={theme.colors.textSecondary} />
                                    </Pressable>
                                    <View style={{ width: 1, alignSelf: 'stretch', backgroundColor: theme.colors.divider }} />
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel={t('lmc.workspace.artifactUnpin')}
                                        tooltip={t('lmc.workspace.artifactUnpin')}
                                        hitSlop={6}
                                        onPress={handleDismissLivePanel}
                                        style={({ pressed }) => ({
                                            minWidth: 36,
                                            minHeight: 34,
                                            paddingHorizontal: 9,
                                            paddingVertical: 7,
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            opacity: pressed ? 0.6 : 1,
                                        })}
                                        testID="session-interactive-panel-dismiss"
                                    >
                                        <SidebarIcon name="close" size={14} color={theme.colors.textSecondary} />
                                    </Pressable>
                                </View>
                            ) : null,
                        },
                        {
                            key: 'live-preview',
                            visible: !isSharedRestricted && livePreview?.status === 'running' && !showPreviewInSplit,
                            node: (
                                <SessionTopPill
                                    testID="session-live-preview-pill"
                                    icon="globe-outline"
                                    label={`${t('lmc.workspace.previewPaneTitle')}: ${livePreview?.url ?? ''}`}
                                    onPress={handleOpenPreview}
                                />
                            ),
                        },
                        { key: 'cluster', node: <ClusterSessionPill metadata={session.metadata} /> },
                    ]} />
                </View>
            )}

        </ChatWidthContext.Provider>
    );

    if (!canShowSidebar && !showRightSplitPane) {
        return mainContent;
    }

    // Desktop layout: chat + optional split pane + floating resource window.
    // File and change previews use a modal portal; the chat remains mounted.
    return (
        <View style={{ flex: 1, flexDirection: 'row' }}>
            {/* Layout/paint containment would capture the fixed header and let
                an ancestor scroll it offscreen, including on tablet browsers. */}
            <View style={{ flex: 1, minWidth: 0 }}>
                {mainContent}

            </View>
            {showRightSplitPane && (
                <SplitSessionPane
                    primarySessionId={sessionId}
                    splitSessionId={visibleSplitSessionId}
                    pinnedArtifact={visiblePinnedArtifact}
                    onUnpinArtifact={unpinArtifact}
                    showPlanPane={showPlanInSplit}
                    onClosePlanPane={closePlanPane}
                    showPreviewPane={showPreviewInSplit}
                    onClosePreviewPane={closePreviewPane}
                    showTerminalPane={showTerminalInSplit}
                    onCloseTerminalPane={closeTerminalPane}
                    showBrowserPane={showBrowserInSplit}
                    onCloseBrowserPane={closeBrowserPane}
                    showFilesPane={showFilesInSplit}
                    filesPath={openStageFilePath}
                    onCloseFilesPane={closeFilesStage}
                    showDiffPane={showDiffInSplit}
                    onCloseDiffPane={closeDiffStage}
                    showWorkersPane={showWorkersInSplit}
                    onCloseWorkersPane={closeWorkersStage}
                    canOpenRepoTabs={canStageRepo}
                    canOpenWorkersTab={canUseStage}
                />
            )}
            {canShowSidebar && (
            <Animated.View {...(Platform.OS === 'web' ? {dataSet:{lmcResourceWindow:showSidebar?'open':'closed'}} : {})} pointerEvents={showSidebar ? 'auto' : 'none'} accessibilityElementsHidden={!showSidebar} importantForAccessibility={showSidebar ? 'auto' : 'no-hide-descendants'} style={{ position: 'absolute', right: 16, top: effectiveTopInset + mobileHeaderHeight + 12, width: sidebarWidth, height: Math.min(760, Math.max(280, windowHeight - 150)), maxHeight: '86%', ...(Platform.OS === 'web' ? { opacity: showSidebar ? 1 : 0, visibility: showSidebar ? 'visible' : 'hidden', transform: [{translateY:showSidebar?0:-8},{scale:showSidebar?1:.98}], transformOrigin: 'top right' } as any : {display: showSidebar ? 'flex' : 'none'}), borderRadius: 16, backgroundColor: theme.colors.surface, ...lmcSurfaceBorder(theme), ...lmcElevation(theme, 3), overflow: 'hidden', zIndex: 1060 }}>
                <View style={{padding: 12, flexDirection: 'row', alignItems: 'center', gap: 6}}>
                    {resourceBrowser && <Pressable style={iconActionFrame} accessibilityLabel={t('lmc.common.backToResources')} onPress={() => setResourceBrowser(false)}><SidebarIcon name="chevron-back" size={20} color={theme.colors.text}/></Pressable>}
                    <Text style={{flex:1,fontSize:15,fontWeight:'600',color:theme.colors.text}}>{resourceBrowser ? t('lmc.common.projectFiles') : t('lmc.common.resources')}</Text>
                    <Pressable accessibilityRole="button" accessibilityLabel={t('codeReader.quickOpen')} onPress={handleOpenQuickOpen} style={{ borderRadius: 8, padding: 6 }}><SidebarIcon name="document-text-outline" size={17} color={theme.colors.textSecondary}/></Pressable>
                    <Pressable accessibilityRole="button" accessibilityLabel={t('codeReader.repoSearchTab')} onPress={handleOpenRepoSearch} style={{ borderRadius: 8, padding: 6 }}><SidebarIcon name="search-outline" size={17} color={resourceBrowser && sidebarPanelActive === 'search' ? theme.colors.radio.active : theme.colors.textSecondary}/></Pressable>
                    <Pressable accessibilityRole="button" accessibilityLabel={t('codeReader.problemsTab')} onPress={handleOpenProblems} style={{ borderRadius: 8, padding: 6 }}><SidebarIcon name="alert-circle-outline" size={17} color={resourceBrowser && sidebarPanelActive === 'problems' ? theme.colors.radio.active : theme.colors.textSecondary}/></Pressable>
                    <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.common.closeResources')} onPress={() => setSidebarExpanded(false)} style={{ borderRadius: 8, padding:6}}><SidebarIcon name="close" size={20} color={theme.colors.textSecondary}/></Pressable>
                </View>
                {!resourceBrowser ? <SessionResourceWindow key={sessionId} active={showSidebar} sessionId={sessionId} onOpen={(path) => { setSidebarExpanded(false); handleAllFilesFilePress(path); }} onBrowse={() => { openSidebarPanel('allFiles'); setResourceBrowser(true); }} /> : (
                <View style={{ width: sidebarWidth, flex: 1 }}>
                    <FilesSidebar
                        sessionId={sessionId}
                        selectedPath={sidebarPanelActive === 'changes' ? scrollToFile : sidebarPanelActive === 'allFiles' ? fileViewPath : null}
                        onFilePress={handleSidebarFilePress}
                        openPanels={sidebarPanelsOpen}
                        activePanel={sidebarPanelActive}
                        onOpenPanel={openSidebarPanel}
                        onSelectPanel={selectSidebarPanel}
                        onClosePanel={closeSidebarPanel}
                        onAllFilesFilePress={handleAllFilesFilePress}
                        onOpenDiffReview={() => pushOverlay({ kind: 'diff', file: null })}
                        onQuickOpen={handleOpenQuickOpen}
                        searchFocusSeq={searchFocusSeq}
                        sideChats={sideChats}
                        activeSideChatId={activeSideChatId}
                        onSelectSideChat={setActiveSideChatId}
                        onCloseSideChat={closeSideChat}
                        onCreateSideChat={createSideChat}
                        canCreateSideChat={!!sideChatForkSource}
                        creatingSideChat={creatingSideChat}
                    />
                </View>
                )}
            </Animated.View>
            )}
        </View>
    );
});

const SIDEBAR_MIN_WINDOW_WIDTH = 320;
/** Narrower windows keep files and changes in their dialogs instead of the stage. */
const STAGE_MIN_WINDOW_WIDTH = 1024;

// Hoisted so AgentInput's React.memo doesn't see a new array ref on every keystroke
const AGENT_INPUT_AUTOCOMPLETE_PREFIXES = ['@', '/'];

// Imperative handle exposed by ChatComposer so SessionViewLoaded can read /
// clear the message text without subscribing to it (which would re-render
// the whole loaded screen on every keystroke).
type ChatComposerHandle = {
    getMessage: () => string;
    clearMessage: () => void;
    /** Puts a whole message back, as it was typed. Does not steal focus. */
    restoreMessage: (text: string) => void;
    insertText: (text: string) => void;
    focus: () => void;
};

type ChatComposerProps = Omit<
    React.ComponentProps<typeof AgentInput>,
    'initialValue' | 'onChangeText'
> & {
    sessionId: string;
    composerHandleRef: React.RefObject<ChatComposerHandle | null>;
};

// Owns the chat-message draft autosave. The textarea itself is uncontrolled:
// keystrokes never round-trip through React state, so the parent can stay
// stable on every keystroke and deletion doesn't batch on a busy main thread.
// `message` here is a low-priority mirror updated via startTransition; it's
// only used to feed useDraft's debounced autosave. Reads/clears on send go
// through the MultiTextInput handle imperatively.
const ChatComposer = React.memo(function ChatComposer(props: ChatComposerProps) {
    const { sessionId, composerHandleRef, ...rest } = props;
    // Synchronously hydrate the textarea with any saved draft so the user sees
    // their work-in-progress on session open without an extra round-trip.
    const initialDraft = React.useMemo(() => {
        return storage.getState().sessions[sessionId]?.draft ?? '';
    }, [sessionId]);
    const inputHandleRef = React.useRef<MultiTextInputHandle>(null);
    const [message, setMessage] = React.useState(initialDraft);

    const applyDraft = React.useCallback((text: string) => {
        inputHandleRef.current?.setTextAndSelection(text, { start: text.length, end: text.length });
        setMessage(text);
    }, []);

    const { clearDraft } = useDraft(sessionId, message, applyDraft);

    const handleChangeText = React.useCallback((text: string) => {
        // Transition keeps the textarea responsive even when the draft
        // autosave / re-render takes longer than a frame.
        React.startTransition(() => setMessage(text));
    }, []);

    React.useImperativeHandle(composerHandleRef, () => ({
        getMessage: () => inputHandleRef.current?.getText() ?? '',
        clearMessage: () => {
            inputHandleRef.current?.setTextAndSelection('', { start: 0, end: 0 });
            setMessage('');
            clearDraft();
        },
        restoreMessage: applyDraft,
        insertText: (text: string) => {
            const current = inputHandleRef.current?.getText() ?? '';
            const next = mergeInsertedComposerText(current, text);
            inputHandleRef.current?.setTextAndSelection(next, { start: next.length, end: next.length });
            setMessage(next);
            inputHandleRef.current?.focus();
        },
        focus: () => {
            inputHandleRef.current?.focus();
        },
    }), [clearDraft, applyDraft]);

    return (
        <AgentInput
            {...rest}
            ref={inputHandleRef}
            sessionId={sessionId}
            initialValue={initialDraft}
            onChangeText={handleChangeText}
        />
    );
});

export function SessionViewLoaded({
    sessionId,
    session,
    embedded = false,
    topBannerInset = 0,
    onHeaderBackdropVisibilityChange,
}: {
    sessionId: string;
    session: Session;
    embedded?: boolean;
    topBannerInset?: number;
    onHeaderBackdropVisibilityChange?: (visible: boolean) => void;
}) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const safeArea = useSafeAreaInsets();
    const effectiveTopInset = Platform.OS === 'web' ? resolveWebTopSafeAreaInset(safeArea.top) : safeArea.top;
    const headerHeight = useHeaderHeight();
    const isLandscape = useIsLandscape();
    const deviceType = useDeviceType();
    const isTablet = useIsTablet();
    const { width: inputWindowWidth } = useLayoutWindowDimensions();
    // Only the portrait phone chat uses an overlay dock. Tablet, desktop,
    // landscape, and embedded views retain their existing split layout.
    // The composer floats over the transcript, which scrolls beneath it and
    // fades out under the dock. Web gets it at every width; native keeps it to
    // the portrait phone, where the split layout fought the keyboard.
    const usesFloatingMobileDock = !embedded
        && (Platform.OS === 'web'
            || (deviceType === 'phone' && !isRunningOnMac() && !isLandscape));
    const [bottomDockInset, setBottomDockInset] = React.useState(() => (usesFloatingMobileDock ? 116 : 0));
    const [dockBaseInset, setDockBaseInset] = React.useState(0);
    const [composerHeight, setComposerHeight] = React.useState(0);
    const [composerTopStatusHeight, setComposerTopStatusHeight] = React.useState(0);
    const [pinnedOverlaysHeight, setPinnedOverlaysHeight] = React.useState(0);
    const [fadedOverlaysHeight, setFadedOverlaysHeight] = React.useState(0);
    // Offset of the composer card inside AgentInput (CONTAINER_TOP_PADDING + context chips height).
    const COMPOSER_TOP_PADDING = 8;
    const [composerCardOffset, setComposerCardOffset] = React.useState(COMPOSER_TOP_PADDING);
    const [composerBottomSpacing, setComposerBottomSpacing] = React.useState<number | null>(null);
    useFocusEffect(React.useCallback(() => {
        if (embedded || !usesFloatingMobileDock || composerBottomSpacing === null) return;
        const composer = { sessionId, bottomSpacing: composerBottomSpacing };
        useSessionDrawer.setState({ composer });
        return () => {
            // A previously focused screen must not clear a newer chat's anchor.
            if (useSessionDrawer.getState().composer === composer) {
                useSessionDrawer.setState({ composer: null });
            }
        };
    }, [embedded, usesFloatingMobileDock, sessionId, composerBottomSpacing]));
    const [isChatAtBottom, setIsChatAtBottom] = React.useState(true);
    const showBottomDockDetails = !usesFloatingMobileDock || isChatAtBottom || isTablet;
    const visibleDockHeight = React.useMemo(() => computeVisibleBottomDockHeight({
        composerHeight,
        composerTopStatusHeight,
        composerTopPadding: COMPOSER_TOP_PADDING,
        composerContextChipsHeight: Math.max(0, composerCardOffset - COMPOSER_TOP_PADDING),
        pinnedOverlaysHeight,
        fadedOverlaysHeight,
        showBottomDockDetails,
    }), [
        composerHeight,
        composerTopStatusHeight,
        composerCardOffset,
        pinnedOverlaysHeight,
        fadedOverlaysHeight,
        showBottomDockDetails,
    ]);
    const scrollButtonInset = composerHeight > 0
        ? Math.max(0, dockBaseInset + visibleDockHeight)
        : Math.max(0, bottomDockInset - COMPOSER_TOP_PADDING);

    const handleBottomDockInsetChange = React.useCallback((nextInset: number) => {
        setBottomDockInset((currentInset) => (
            Math.abs(currentInset - nextInset) < 1 ? currentInset : nextInset
        ));
    }, []);
    const handleDockBaseInsetChange = React.useCallback((nextBaseInset: number) => {
        setDockBaseInset((currentBase) => (
            Math.abs(currentBase - nextBaseInset) < 1 ? currentBase : nextBaseInset
        ));
    }, []);
    const handleComposerLayout = React.useCallback((event: LayoutChangeEvent) => {
        const nextHeight = Math.ceil(event.nativeEvent.layout.height);
        setComposerHeight((currentHeight) => (
            Math.abs(currentHeight - nextHeight) < 1 ? currentHeight : nextHeight
        ));
    }, []);
    const handleComposerTopStatusLayout = React.useCallback((event: LayoutChangeEvent) => {
        const nextHeight = Math.ceil(event.nativeEvent.layout.height);
        setComposerTopStatusHeight((currentHeight) => (
            Math.abs(currentHeight - nextHeight) < 1 ? currentHeight : nextHeight
        ));
    }, []);
    const handlePinnedOverlaysLayout = React.useCallback((event: LayoutChangeEvent) => {
        const nextHeight = Math.ceil(event.nativeEvent.layout.height);
        setPinnedOverlaysHeight((currentHeight) => (
            Math.abs(currentHeight - nextHeight) < 1 ? currentHeight : nextHeight
        ));
    }, []);
    const handleFadedOverlaysLayout = React.useCallback((event: LayoutChangeEvent) => {
        const nextHeight = Math.ceil(event.nativeEvent.layout.height);
        setFadedOverlaysHeight((currentHeight) => (
            Math.abs(currentHeight - nextHeight) < 1 ? currentHeight : nextHeight
        ));
    }, []);
    const handleComposerCardOffsetChange = React.useCallback((offset: number) => {
        const nextOffset = Math.ceil(offset);
        setComposerCardOffset((currentOffset) => (
            Math.abs(currentOffset - nextOffset) < 1 ? currentOffset : nextOffset
        ));
    }, []);
    const handleChatBottomVisibilityChange = React.useCallback((visible: boolean) => {
        setIsChatAtBottom(visible);
    }, []);

    React.useEffect(() => {
        if (!usesFloatingMobileDock) {
            setBottomDockInset(0);
            setDockBaseInset(0);
            setComposerHeight(0);
            setComposerTopStatusHeight(0);
            setPinnedOverlaysHeight(0);
            setFadedOverlaysHeight(0);
            setComposerCardOffset(COMPOSER_TOP_PADDING);
        }
    }, [usesFloatingMobileDock]);

    React.useEffect(() => {
        setIsChatAtBottom(true);
    }, [sessionId, usesFloatingMobileDock]);

    const realtimeStatus = useRealtimeStatus();
    const { messages, isLoaded } = useSessionMessages(sessionId);
    const pendingCommunications = useSessionPendingCommunications(sessionId);
    // Match AgentInput's viewport breakpoint, including a narrow web browser.
    const sessionInputHorizontalPadding = inputWindowWidth > 700 ? 12 : 8;
    const chatListTopContentInset = embedded || (isLandscape && deviceType === 'phone' && Platform.OS !== 'web')
        ? 12
        // Web: clear the top bar (or the floating pills on a phone), plus enough
        // air that the first message rests clear of the header's feather veil.
        : Platform.OS === 'web'
        ? effectiveTopInset + (isTablet ? DESKTOP_HEADER_HEIGHT + 28 : headerHeight + 24)
        : deviceType === 'phone'
            ? safeArea.top
                + MOBILE_GLASS_HEADER_HEIGHT
                + (realtimeStatus !== 'disconnected' ? VOICE_PILL_TOTAL_HEIGHT : 0)
                + 12
            : undefined;

    // Check if CLI version is outdated and not already acknowledged
    const cliVersion = session.metadata?.version;
    const machineId = session.metadata?.machineId;
    const catalogMachine = useMachine(machineId ?? '');
    const sharedMachines = useSharedMachines({ includeOffline: true });
    const sharedMachineRecord = React.useMemo(() => {
        if (catalogMachine || !machineId) return null;
        return sharedMachines.find((m) => m.id === machineId) ?? null;
    }, [catalogMachine, machineId, sharedMachines]);
    const sharedAllowedEngines = sharedMachineRecord?.allowedEngines ?? null;
    const sharedMachineFallbackMeta = React.useMemo(() => {
        if (catalogMachine?.metadata || !machineId) return undefined;
        const sm = sharedMachineRecord;
        if (!sm?.modelCatalogs) return undefined;
        return {
            host: sm.host ?? sm.name,
            platform: sm.platform,
            happyCliVersion: sm.agentVersion ?? '',
            homeDir: '',
            happyHomeDir: '',
            ...(sm.cliAvailability ? {
                cliAvailability: {
                    agy: sm.cliAvailability.agy === true,
                    codex: sm.cliAvailability.codex === true,
                    claude: sm.cliAvailability.claude === true,
                    gemini: false,
                    openclaw: false,
                    detectedAt: typeof sm.cliAvailability.detectedAt === 'number' ? sm.cliAvailability.detectedAt : (sm.lastActiveAt ?? 0),
                },
            } : {}),
            modelDiscovery: true,
            modelCatalogs: sm.modelCatalogs as any,
        };
    }, [catalogMachine?.metadata, machineId, sharedMachineRecord]);
    const catalogMetadata = React.useMemo(
        () => withModelCatalogs(session.metadata, catalogMachine?.metadata ?? sharedMachineFallbackMeta),
        [session.metadata, catalogMachine?.metadata, sharedMachineFallbackMeta],
    );
    const platformPillClearance = usePlatformPillClearance();
    const cliOutdated = useCliOutdated(session.metadata);
    const flavor = session.metadata?.flavor;
    const isRig = isRigMetadata(session.metadata);
    const sharedCanSend = !session.shared || Boolean(session.accessActions?.includes('send'));
    const sharedCanStop = !session.shared || Boolean(session.accessActions?.includes('stop'));
    const sharedCanConfigure = !session.shared || Boolean(session.accessActions?.includes('configure'));
    const isFlavorAuthorizedOnSharedMachine = !sharedAllowedEngines
        || !isSwitchableEngine(flavor)
        || sharedAllowedEngines.includes(flavor);
    // Direct sessions use runner-mediated `configure-session`; shared-device member sessions
    // use server-mediated `POST /v1/lmc/runtime/:id/switch-engine` once the host's authorized
    // engine list confirms at least two switchable engines (fail-closed while loading).
    const isSharedDeviceSession = Boolean(session.metadata?.sharedDevice);
    const currentAccount = useCurrentLmcAccount();
    const memberPolicy = currentAccount.effectivePolicy;
    const accountRole = currentAccount.role;
    // Engines an interactive session may switch between: what the device grants,
    // minus the ones this member's policy reserves for Workers (never for admins).
    const isWorkerSession = isWorkerSessionMetadata(session.metadata);
    const sharedMachinesLoaded = storage((state) => state.sharedMachinesLoaded);
    // This device left the member's authorized list. Never concluded before the list has loaded.
    const isCurrentDeviceRevoked = isSharedDeviceSession && !catalogMachine && sharedMachinesLoaded
        && (!sharedMachineRecord || !sharedMachineRecord.canExecute);
    const interactiveEngines = React.useMemo<SwitchableEngine[]>(() => {
        // A shared-device session waits for the device's own list before offering anything.
        const grantedHere = sharedAllowedEngines ?? (isSharedDeviceSession ? [] : ALL_SWITCHABLE_ENGINES);
        const here = filterEnginesForInteractive<SwitchableEngine>(grantedHere, memberPolicy, accountRole);
        if (!isSharedDeviceSession || catalogMachine) return here;
        const staysHere = sharedMachineRecord?.canExecute && sharedMachineRecord.active
            && isSwitchableEngine(flavor) && here.includes(flavor);
        if (staysHere) return here;
        // Off a revoked or offline device, or a withdrawn engine, the server moves
        // the session to whichever authorized device runs the engine picked here.
        return filterEnginesForInteractive<SwitchableEngine>(
            ALL_SWITCHABLE_ENGINES.filter((engine) => sharedMachines.some((machine) => machine.canExecute && machine.allowedEngines?.includes(engine))),
            memberPolicy,
            accountRole,
        );
    }, [isSharedDeviceSession, catalogMachine, sharedMachineRecord, flavor, sharedMachines, sharedAllowedEngines, memberPolicy, accountRole]);
    const policyNarrowsEngines = interactiveEngines.length < (sharedAllowedEngines ?? ALL_SWITCHABLE_ENGINES).length;
    const composerAllowedEngines = policyNarrowsEngines || isSharedDeviceSession ? interactiveEngines : sharedAllowedEngines;
    // A revoked engine or device is exactly when leaving it must stay possible.
    const canSwitchEngine = !isRig
        && !session.shared
        && isSwitchableEngine(flavor)
        // A hub decides where its Workers run.
        && !(isWorkerSession && !interactiveEngines.includes(flavor))
        && interactiveEngines.length >= 1
        && (interactiveEngines.length > 1
            || !isFlavorAuthorizedOnSharedMachine
            || !interactiveEngines.includes(flavor)
            || isCurrentDeviceRevoked)
        && (isSharedDeviceSession || sessionCapabilities(session.metadata).refresh);
    const agentDefaultOverrides = useSetting('agentDefaultOverrides');
    const effectiveAgentDefaults = React.useMemo(() => (
        resolveAgentDefaultConfig(agentDefaultOverrides, flavor, cliVersion, catalogMetadata?.modelCatalogs)
    ), [agentDefaultOverrides, cliVersion, flavor, catalogMetadata]);
    const availableModels = React.useMemo(() => (
        filterModelsForSessionView(
            flavor,
            getAvailableModels(
                flavor,
                catalogMetadata,
                t,
                session.modelMode ?? (isRig ? null : effectiveAgentDefaults.modelMode),
            ),
            memberPolicy,
            { accountRole, currentModelKey: session.modelMode, isWorkerSession },
        )
    ), [flavor, catalogMetadata, session.modelMode, effectiveAgentDefaults.modelMode, isRig, memberPolicy, accountRole, isWorkerSession]);
    const policySelection = React.useMemo(() => resolvePolicySafeSessionSelection({
        flavor: isRig ? null : flavor,
        metadata: catalogMetadata,
        selection: { modelKey: session.modelMode, effort: session.effortLevel, fastMode: session.fastMode },
        defaultModelKey: effectiveAgentDefaults.modelMode,
        preferredEffort: effectiveAgentDefaults.effortLevel,
        context: { memberPolicy, accountRole, isWorkerSession },
        machineId,
        isSharedDeviceSession: isSharedDeviceSession && !session.shared && !catalogMachine,
        sharedMachines,
        sharedMachinesLoaded,
    }), [
        isRig, flavor, catalogMetadata, session.modelMode, session.effortLevel, session.fastMode, session.shared,
        effectiveAgentDefaults, memberPolicy, accountRole, isWorkerSession, machineId,
        isSharedDeviceSession, catalogMachine, sharedMachines, sharedMachinesLoaded,
    ]);
    const availableModes = React.useMemo(() => (
        getAvailablePermissionModes(flavor, session.metadata, t, session.permissionMode)
    ), [flavor, session.metadata, session.permissionMode]);

    const permissionMode = React.useMemo<PermissionMode | null>(() => (
        resolveCurrentOption(availableModes, [
            session.permissionMode,
            ...(isRig ? [
                session.metadata?.currentOperatingModeCode,
                session.metadata?.permissionMode,
                session.metadata?.session?.permissionMode,
            ] : [
                effectiveAgentDefaults.permissionMode,
                session.metadata?.currentOperatingModeCode,
            ]),
        ])
    ), [availableModes, session.permissionMode, effectiveAgentDefaults.permissionMode, session.metadata?.currentOperatingModeCode, session.metadata?.permissionMode, session.metadata?.session?.permissionMode, isRig]);

    const modelMode = React.useMemo<ModelMode | null>(() => (
        resolveCurrentOption(availableModels, [
            policySelection.mode.modelKey,
            isRig ? getRigCurrentModelOptionKey(session.metadata) : effectiveAgentDefaults.modelMode,
            isRig ? undefined : session.metadata?.currentModelCode,
        ])
    ), [availableModels, policySelection.mode.modelKey, effectiveAgentDefaults.modelMode, session.metadata, isRig]);

    // Effort level state
    const modelKey = modelMode?.key ?? 'default';
    const availableEffortLevels = React.useMemo<EffortLevel[]>(() => (
        filterEffortsByPolicy(
            getEffortLevelsForModel(flavor, modelKey, catalogMetadata, t),
            memberPolicy,
            flavor,
            modelMode ?? modelKey,
        )
    ), [flavor, modelMode, modelKey, catalogMetadata, memberPolicy]);
    const catalogEffortDefault = getCatalogDefaultEffort(
        flavor,
        flavor === 'agy' && session.modelMode && session.modelMode !== 'default' ? session.modelMode : modelKey,
        catalogMetadata,
        effectiveAgentDefaults.effortLevel,
    );
    const effortLevel = React.useMemo<EffortLevel | null>(() => {
        const desired = policySelection.mode.effort ?? (isRig ? null : catalogEffortDefault);
        const policySafeDesired = isEffortAllowedByPolicy(desired, memberPolicy, flavor, modelMode ?? modelKey)
            ? desired
            : null;
        const resolved = resolveCurrentOption(availableEffortLevels, [
            policySafeDesired,
            isRig ? getRigReasoningSelection(session.metadata, modelKey) : catalogEffortDefault,
        ]) ?? availableEffortLevels[availableEffortLevels.length - 1] ?? null;
        return preserveCodexEffortSelection(
            isRig ? 'rig' : flavor,
            policySafeDesired,
            resolved,
        );
    }, [flavor, availableEffortLevels, policySelection.mode.effort, catalogEffortDefault, session.metadata, modelMode, modelKey, isRig, memberPolicy]);

    const sessionStatus = useSessionStatus(session);
    const sessionUsage = useSessionUsage(sessionId);
    const gitStatus = useSessionGitStatus(sessionId);
    const alwaysShowContextSize = useSetting('alwaysShowContextSize');
    const composerInputPrediction = useSetting('composerInputPrediction');
    const experiments = useSetting('experiments');
    const { canResume, resumeSession, resumingSession } = useSessionQuickActions(session);
    const isDisconnected = !sessionStatus.isConnected;
    const resumeConcurrency = useResumeConcurrency(sessionId, isDisconnected && canResume && !session.shared && !isRig);
    const resumeCommandBlock = (session.shared || session.metadata?.sharedDevice)
        ? null
        : getResumeCommandBlock(session);

    // Attachment availability is capability-driven by the active session.
    const { selectedImages, pickImages, pickFiles, removeImage, clearImages, addImages } = useImagePicker(sessionId);

    const resolvedCaps = sessionCapabilities(session.metadata);
    const canUseAttachments = isRigMetadataV1(session.metadata)
        ? rigCanUseAttachments(session.metadata)
        : supportsImageAttachmentsForFlavor(session.metadata?.flavor, resolvedCaps.fileInbox === true);
    const canSendFilesResolved = canUseAttachments && resolvedCaps.fileInbox === true;
    React.useEffect(() => {
        if (!canUseAttachments && selectedImages.length > 0) {
            clearImages();
        }
    }, [canUseAttachments, selectedImages.length, clearImages]);

    // ChatComposer owns the message state + useDraft subscription. We only
    // hold an imperative handle so handleSend can read the live text and
    // clear it without subscribing to it (which would re-render the whole
    // SessionViewLoaded tree on every keystroke).
    const composerHandleRef = React.useRef<ChatComposerHandle | null>(null);
    const pendingInsert = useWorkspaceBus((state) => state.pendingInsert);
    const pendingComposerFocus = useWorkspaceBus((state) => state.pendingComposerFocus);
    const composerQuotes = useWorkspaceBus((state) => state.quotesBySessionId[sessionId]);
    const handleUpdateQuoteComment = React.useCallback((quoteId: string, comment: string) => {
        useWorkspaceBus.getState().updateComposerQuoteComment(sessionId, quoteId, comment);
    }, [sessionId]);
    const handleRemoveQuote = React.useCallback((quoteId: string) => {
        useWorkspaceBus.getState().removeComposerQuote(sessionId, quoteId);
    }, [sessionId]);
    const handleClearQuotes = React.useCallback(() => {
        useWorkspaceBus.getState().clearComposerQuotes(sessionId);
    }, [sessionId]);
    React.useEffect(() => {
        if (!pendingInsert || pendingInsert.sessionId !== sessionId) return;
        const { text, seq } = pendingInsert;
        useWorkspaceBus.getState().consumeInsert(sessionId, seq);
        composerHandleRef.current?.insertText(text);
    }, [pendingInsert, sessionId]);
    React.useEffect(() => {
        if (!pendingComposerFocus || pendingComposerFocus.sessionId !== sessionId) return;
        const { seq } = pendingComposerFocus;
        useWorkspaceBus.getState().consumeFocusComposer(sessionId, seq);
        composerHandleRef.current?.focus();
    }, [pendingComposerFocus, sessionId]);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || embedded || typeof window === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
                const target = event.target instanceof HTMLElement ? event.target : null;
                if (target?.closest('.cm-editor, [data-testid="session-preview-dialog"], [data-testid="session-files-dialog"]')) {
                    return;
                }
                event.preventDefault();
                useWorkspaceBus.getState().openInChatSearch(sessionId);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [embedded, sessionId]);

    const fastModeSupported = React.useMemo(
        () => !isRig && isFastModeAllowedByPolicy(memberPolicy) && supportsModelFastMode(flavor, modelKey, catalogMetadata),
        [isRig, flavor, modelKey, catalogMetadata, memberPolicy],
    );
    const fastMode = Boolean(session.fastMode) && fastModeSupported;

    // Function to update permission mode
    const updatePermissionMode = React.useCallback((mode: PermissionMode) => {
        sessionSetAgentModes(sessionId, { permissionMode: mode.key });
    }, [sessionId]);

    const updateModelMode = React.useCallback((mode: ModelMode) => {
        const nextRawEfforts = getEffortLevelsForModel(flavor, mode.key, catalogMetadata, t);
        const nextEffortLevels = filterEffortsByPolicy(nextRawEfforts, memberPolicy, flavor, mode);
        const nextCatalogDefault = getCatalogDefaultEffort(flavor, mode.key, catalogMetadata, effectiveAgentDefaults.effortLevel);
        const policyEffortRule = resolveAllowedEffortsForModel(memberPolicy, flavor, mode);
        const fallbackAllowedEffort =
            (nextCatalogDefault && nextEffortLevels.some((level) => level.key === nextCatalogDefault)
                ? nextCatalogDefault
                : nextEffortLevels[nextEffortLevels.length - 1]?.key)
            ?? null;
        const currentEffortSupportedByModel = session.effortLevel
            ? nextRawEfforts.some((level) => level.key === session.effortLevel)
            : true;
        const currentEffortAllowedByPolicy = isEffortAllowedByPolicy(session.effortLevel, memberPolicy, flavor, mode);
        const nextSupportsFast = supportsModelFastMode(flavor, mode.key, catalogMetadata);

        let effortPatch: { effortLevel?: string | null } = {};
        if (flavor === 'agy') {
            if (policyEffortRule) {
                effortPatch = { effortLevel: fallbackAllowedEffort };
            } else {
                effortPatch = { effortLevel: null };
            }
        } else if (!currentEffortAllowedByPolicy) {
            effortPatch = { effortLevel: fallbackAllowedEffort };
        } else if ((isRig || flavor !== 'codex' || nextRawEfforts.length === 0) && !currentEffortSupportedByModel) {
            effortPatch = {
                effortLevel: mode.defaultThinkingLevel && isEffortAllowedByPolicy(mode.defaultThinkingLevel, memberPolicy, flavor, mode)
                    ? mode.defaultThinkingLevel
                    : (policyEffortRule ? fallbackAllowedEffort : null),
            };
        }

        sessionSetAgentModes(sessionId, {
            modelMode: mode.key,
            ...(session.fastMode && !nextSupportsFast ? { fastMode: false } : {}),
            ...effortPatch,
        });
    }, [sessionId, flavor, isRig, catalogMetadata, session.effortLevel, session.fastMode, memberPolicy, effectiveAgentDefaults.effortLevel]);

    const updateFastMode = React.useCallback((enabled: boolean) => {
        sessionSetAgentModes(sessionId, { fastMode: enabled });
    }, [sessionId]);

    const updateEffortLevel = React.useCallback((level: EffortLevel) => {
        sessionSetAgentModes(sessionId, { effortLevel: level.key });
    }, [sessionId]);

    /**
     * Picking a model that belongs to the other engine.
     *
     * Confirmed before anything is sent, because a row in a model list looks
     * like a setting and this one restarts the session on a different engine
     * with none of the current one's memory. The body says all three things it
     * costs; the title says only which engine, so it stays readable.
     */
    // A model picked together with an engine lands when that engine does, not
    // when it was asked for — the session runs on the old one until the relaunch.
    React.useEffect(() => {
        applyPendingEngineModel(sessionId, session.metadata?.flavor);
    }, [sessionId, session.metadata?.flavor]);

    const switchEngine = React.useCallback((engine: SwitchableEngine, model: ModelMode) => {
        void (async () => {
            const name = ENGINE_NAMES[engine];
            const confirmed = await Modal.confirm(
                t('lmc.engineSwitch.confirmTitle', { engine: name }),
                t('lmc.engineSwitch.confirmBodyWithModel', { engine: name, model: model.name }),
                { cancelText: t('common.cancel'), confirmText: t('lmc.engineSwitch.confirmAction') },
            );
            if (!confirmed) return;
            try {
                await switchSessionEngine(sessionId, engine, model.key, permissionMode?.key ?? null);
            } catch (error) {
                Modal.alert(t('lmc.engineSwitch.failed'), error instanceof Error ? error.message : String(error));
            }
        })();
    }, [sessionId, permissionMode?.key]);

    // Memoize header-dependent styles to prevent re-renders
    const headerDependentStyles = React.useMemo(() => ({
        contentContainer: {
            flex: 1
        },
        flatListStyle: {
            marginTop: 0 // No marginTop needed since header is handled by parent
        },
    }), []);

    const queueSupported = sessionSupportsTurnQueue(session.metadata);
    const [inFlightSendCount, setInFlightSendCount] = React.useState(0);
    const [sendLaunchSeq, setSendLaunchSeq] = React.useState(0);
    const [sendFeedback, setSendFeedback] = React.useState<ComposerSendFeedback | null>(null);
    const [optimisticQueueEntries, setOptimisticQueueEntries] = React.useState<OptimisticQueueEntry[]>([]);
    const sendSeqRef = React.useRef(0);
    const sendEpochRef = React.useRef(0);
    const activeSessionIdRef = React.useRef(sessionId);
    const sendTimersRef = React.useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
    activeSessionIdRef.current = sessionId;
    const composerMountedRef = React.useRef(true);
    React.useEffect(() => {
        composerMountedRef.current = true;
        return () => { composerMountedRef.current = false; };
    }, []);

    const scheduleSendTimer = React.useCallback((fn: () => void, ms: number) => {
        const timer = setTimeout(() => {
            sendTimersRef.current.delete(timer);
            fn();
        }, ms);
        sendTimersRef.current.add(timer);
        return timer;
    }, []);

    const clearAllSendTimers = React.useCallback(() => {
        for (const timer of sendTimersRef.current) {
            clearTimeout(timer);
        }
        sendTimersRef.current.clear();
    }, []);

    React.useEffect(() => {
        sendEpochRef.current += 1;
        clearAllSendTimers();
        setInFlightSendCount(0);
        setSendLaunchSeq(0);
        setSendFeedback(null);
        setOptimisticQueueEntries([]);
        return clearAllSendTimers;
    }, [sessionId, clearAllSendTimers]);

    const chatColumnWidth = useChatMaxWidth();
    // The composer suggests Skills from the first keystroke, so the store loads with the session.
    React.useEffect(() => { void refreshMarketplaceStore(false); }, [sessionId]);
    // Tools may have been changed on another device. Asked in the background,
    // when the session opens or comes back into view and after each turn, so a
    // send never waits for the answer.
    const followsMcpRevision = !embedded && !session.shared && Boolean(session.metadata?.appliedMcpRevision);
    React.useEffect(() => {
        if (followsMcpRevision && !session.thinking) void fetchMarketplaceRevisions(20_000);
    }, [followsMcpRevision, sessionId, session.thinking]);
    React.useEffect(() => {
        if (!followsMcpRevision || Platform.OS !== 'web' || typeof document === 'undefined') return;
        const onVisible = () => { if (!document.hidden) void fetchMarketplaceRevisions(20_000); };
        document.addEventListener('visibilitychange', onVisible);
        return () => document.removeEventListener('visibilitychange', onVisible);
    }, [followsMcpRevision]);
    // Messages this composer is holding back while their tools reload.
    const mcpSyncAbortsRef = React.useRef(new Map<string, Set<AbortController>>());
    const cancelMcpSync = React.useCallback(() => {
        mcpSyncAbortsRef.current.get(sessionId)?.forEach((controller) => controller.abort());
    }, [sessionId]);

    const [movingSession, setMovingSession] = React.useState(false);
    const movingSessionRef = React.useRef(false);
    const continueWhereAllowed = React.useCallback(async () => {
        if (movingSessionRef.current) throw new Error(getV21036Copy().access.moving);
        movingSessionRef.current = true;
        setMovingSession(true);
        try {
            await continueSessionWhereAllowed(sessionId, policySelection.access);
        } finally {
            movingSessionRef.current = false;
            setMovingSession(false);
        }
    }, [sessionId, policySelection.access]);
    const handleContinueWhereAllowed = React.useCallback(() => {
        void continueWhereAllowed().catch((error) => {
            void import('@/components/lmc/Toast').then((m) => m.showToast(error instanceof Error ? error.message : String(error), 'error')).catch(() => {});
        });
    }, [continueWhereAllowed]);

    // Every session, including a member's on a shared or cluster host: the server only ever
    // answers with the signed-in account's own missions.
    const sessionMission = useSessionMission(sessionId, true);
    useRefreshMissionAfterTurn(sessionId, isSessionTurnRunning(session));
    const autopilot = useInChatAutopilot({
        sessionId,
        flavor,
        machineId,
        path: session.metadata?.path,
        model: modelMode?.key,
    });
    const canUseAutopilot = Platform.OS === 'web' && sharedCanSend && sharedCanConfigure;
    const toggleAutopilot = React.useCallback(() => {
        if (sessionMission) openMissionsDashboard(sessionMission.id);
        else if (autopilot.draft) autopilot.close();
        else autopilot.open((composerHandleRef.current?.getMessage() ?? '').trim());
    }, [sessionMission, autopilot.draft, autopilot.open, autopilot.close]);
    const startFromStrip = React.useCallback(async (launch: InChatLaunch) => {
        const typed = composerHandleRef.current?.getMessage() ?? '';
        const started = await autopilot.launch(launch);
        // The goal came from the message box; leaving it there would invite sending it twice.
        if (started && typed.trim() && typed.trim() === autopilot.draft?.goal
            && composerHandleRef.current?.getMessage() === typed) composerHandleRef.current.clearMessage();
    }, [autopilot.launch, autopilot.draft]);
    /** True when the message was the `/autopilot` command and must not reach the agent. */
    const runAutopilotCommand = React.useCallback((text: string): boolean => {
        const command = canUseAutopilot ? parseAutopilotCommand(text) : null;
        if (!command) return false;
        if (sessionMission) {
            // The words stay in the message box; the chat already shows the mission in the way.
            if (command.goal) autopilot.setErrorKey('lmc.missions.errorSessionBusy');
            else openMissionsDashboard(sessionMission.id);
            return true;
        }
        if (autopilot.busy) return true;
        composerHandleRef.current?.clearMessage();
        if (command.goal) void autopilot.launch({ goal: command.goal });
        else autopilot.open();
        return true;
    }, [canUseAutopilot, sessionMission, autopilot.busy, autopilot.launch, autopilot.open, autopilot.setErrorKey]);

    // sendComposer reads the live message via the composer ref, so it doesn't
    // need to re-create on every keystroke. `intent` says what a busy engine
    // should do with the message; see sync/turnQueue.ts.
    const sendComposer = React.useCallback((intent?: MessageIntent) => {
        if (!sharedCanSend) return;
        const access = policySelection.access;
        // Nowhere to run it: the notice above the composer says so and the draft stays put.
        if (access.kind === 'blocked_no_device' || access.kind === 'blocked_no_engine' || movingSessionRef.current) return;
        const liveMessage = composerHandleRef.current?.getMessage() ?? '';
        if (runAutopilotCommand(liveMessage)) return;
        const pendingQuotes = useWorkspaceBus.getState().quotesBySessionId[sessionId] ?? [];
        const finalMessage = composeMessageWithQuotes(liveMessage, pendingQuotes);
        if (finalMessage.trim() || selectedImages.length > 0) {
            try {
                resolveMessageModeMeta(session, storage.getState().settings, catalogMachine?.metadata ?? sharedMachineFallbackMeta, { memberPolicy, accountRole, isWorkerSession });
            } catch (error) {
                if (error instanceof UnsupportedCodexEffortError || error instanceof UnsupportedPermissionModeError) {
                    Modal.alert(t('common.error'), error instanceof UnsupportedCodexEffortError ? error.localizedMessage(t) : getV21036Copy().errors.permissionModeUnsupported(error.mode));
                    return; // Keep draft, attachments and unanswered forms intact.
                }
                throw error;
            }
            const attachments = selectedImages.length > 0 ? selectedImages : undefined;
            const hasAttachments = Boolean(attachments && attachments.length > 0);
            const communicationsToDismiss = [...pendingCommunications];
            const sendSessionId = sessionId;
            const sendEpoch = sendEpochRef.current;
            const sendId = `send-${++sendSeqRef.current}`;
            const startedAt = Date.now();
            // Fixed here, before any wait, so whatever happens there is one copy of this message.
            const clientMessageId = randomUUID();
            const willQueue = intent === 'queue' && queueSupported;
            const isQuickAskTarget = ((session.metadata as Record<string, unknown> | null | undefined)?.loungeQuickAsk as { mode?: unknown } | null | undefined)?.mode === 'quick_ask';
            const allowCollabMentions = !session.shared
                && !isQuickAskTarget
                && session.metadata?.orchestration?.role !== 'worker';
            // Snapshot and clear this draft's selected mentions synchronously before clearing the composer
            // so concurrent later drafts stay independent and failures/cancellations restore cleanly.
            const sendSelectedMentions = allowCollabMentions ? consumeSessionSelectedMentions(sendSessionId) : [];

            composerHandleRef.current?.clearMessage();
            clearImages();
            // Gives the whole message back if it never reached the server. Skipped
            // once the reader has moved on or typed something new.
            const restoreDraft = (): boolean => {
                if (!composerMountedRef.current || activeSessionIdRef.current !== sendSessionId) return false;
                const composerHandle = composerHandleRef.current;
                const bus = useWorkspaceBus.getState();
                if (!composerHandle || composerHandle.getMessage().trim() || bus.quotesBySessionId[sendSessionId]?.length) return false;
                if (liveMessage) composerHandle.restoreMessage(liveMessage);
                if (attachments) addImages(attachments);
                if (pendingQuotes.length > 0) bus.restoreComposerQuotes(sendSessionId, pendingQuotes);
                if (sendSelectedMentions.length > 0) restoreSessionSelectedMentions(sendSessionId, sendSelectedMentions);
                return true;
            };
            // A cancelled message always comes back, ahead of anything typed since.
            const takeBack = () => {
                const here = composerMountedRef.current && activeSessionIdRef.current === sendSessionId ? composerHandleRef.current : null;
                const since = here ? here.getMessage() : storage.getState().sessions[sendSessionId]?.draft ?? '';
                const text = [liveMessage, since].filter((part) => part.trim()).join('\n\n');
                if (here) {
                    if (text) here.restoreMessage(text);
                    if (attachments) addImages(attachments);
                } else if (text) {
                    storage.getState().updateSessionDraft(sendSessionId, text);
                }
                if (pendingQuotes.length > 0) {
                    const bus = useWorkspaceBus.getState();
                    bus.restoreComposerQuotes(sendSessionId, [...pendingQuotes, ...(bus.quotesBySessionId[sendSessionId] ?? [])]);
                }
                if (sendSelectedMentions.length > 0) {
                    restoreSessionSelectedMentions(sendSessionId, sendSelectedMentions);
                }
            };
            if (pendingQuotes.length > 0) {
                useWorkspaceBus.getState().clearComposerQuotes(sessionId);
            }

            setSendLaunchSeq((n) => n + 1);
            setInFlightSendCount((n) => n + 1);
            let sendLockReleased = false;
            const releaseSendLock = () => {
                if (sendLockReleased) return;
                sendLockReleased = true;
                if (activeSessionIdRef.current === sendSessionId && sendEpochRef.current === sendEpoch) {
                    setInFlightSendCount((n) => Math.max(0, n - 1));
                }
            };
            // Safety valve: never leave the composer send button locked indefinitely if an upload or RPC stalls.
            const sendLockValveMs = access.kind !== 'ok' ? 90_000 : hasAttachments ? 20_000 : 12_000;
            let sendLockValveTimer = scheduleSendTimer(releaseSendLock, sendLockValveMs);

            if (willQueue) {
                const feedbackCopy = getQueueFeedbackCopy(getCurrentLanguage());
                const preview = buildOptimisticQueuePreview(
                    finalMessage,
                    attachments?.length ?? 0,
                    feedbackCopy.attachmentOnlyPreview,
                );
                if (preview) {
                    setOptimisticQueueEntries((prev) => [...prev, { id: sendId, preview, startedAt }]);
                }
            }

            void (async () => {
                let succeeded = false;
                try {
                    if (access.kind !== 'ok') await continueWhereAllowed();
                    // The composer already shows the allowed pick; save it so every
                    // device agrees, and say once why it changed.
                    if (access.kind !== 'switch_engine' && policySelection.modeAdjusted) {
                        const adjusted = policySelection.mode;
                        sessionSetAgentModes(sendSessionId, {
                            ...(adjusted.modelChanged ? { modelMode: adjusted.modelKey ?? null } : {}),
                            ...(adjusted.effortChanged ? { effortLevel: adjusted.effort ?? null } : {}),
                            ...(adjusted.fastModeChanged ? { fastMode: false } : {}),
                        });
                        const copy = getV21036Copy().access;
                        const name = [
                            adjusted.modelChanged ? modelMode?.name ?? adjusted.modelKey : null,
                            adjusted.effortChanged ? effortLevel?.name ?? adjusted.effort : null,
                            adjusted.fastModeChanged && !adjusted.modelChanged && !adjusted.effortChanged ? copy.standardSpeed : null,
                        ].filter(Boolean).join(' · ');
                        if (name) void import('@/components/lmc/Toast').then((m) => m.showToast(copy.adjusted(name), 'info')).catch(() => {});
                    }
                    // Deliver the user's message while the question tool is still
                    // blocked, then dismiss the forms. This keeps the regular text
                    // available as the user's custom response before the agent is
                    // allowed to continue its turn.
                    const withSkills = expandWorkspaceSkillPrompt(finalMessage, getCachedWorkspaceSkills());
                    if (allowCollabMentions && liveMessage.includes('@')) {
                        await ensureCollaborationMentionsReady().catch(() => undefined);
                    }
                    // Parse mentions strictly from the user's own typed message (never from quoted blocks
                    // or auto-appended skill directives), verifying every candidate against the live roster.
                    const expandedMentions = allowCollabMentions
                        ? expandCollaborationMentionsPrompt(liveMessage, { selectedMentions: sendSelectedMentions })
                        : { wireText: liveMessage, directiveBlock: null, hasMentions: false, specialists: [], colleagues: [] };
                    const wireMessage = expandedMentions.directiveBlock
                        ? `${withSkills}\n\n${expandedMentions.directiveBlock}`
                        : withSkills;
                    const cleanDisplayText = wireMessage !== finalMessage ? finalMessage : undefined;
                    const send = () => sync.sendMessage(sendSessionId, wireMessage, {
                        ...(cleanDisplayText ? { displayText: cleanDisplayText } : {}),
                        source: 'chat',
                        attachments,
                        awaitDelivery: communicationsToDismiss.length > 0,
                        intent,
                        clientMessageId,
                        onRejected: restoreDraft,
                    });
                    if (access.kind !== 'ok') {
                        // Moving the session relaunched it on the current configuration.
                        await send();
                    } else {
                        const controller = new AbortController();
                        const holds = mcpSyncAbortsRef.current.get(sendSessionId) ?? new Set<AbortController>();
                        mcpSyncAbortsRef.current.set(sendSessionId, holds.add(controller));
                        // Closing the page during the wait must not lose the words.
                        let kept = false;
                        const keepDraft = () => {
                            if (!liveMessage.trim()) return;
                            kept = true;
                            storage.getState().updateSessionDraft(sendSessionId, liveMessage);
                        };
                        const onWeb = Platform.OS === 'web' && typeof window !== 'undefined';
                        if (onWeb) window.addEventListener('pagehide', keepDraft);
                        const stopHolding = () => {
                            holds.delete(controller);
                            if (onWeb) window.removeEventListener('pagehide', keepDraft);
                        };
                        try {
                            const delivered = await sendAfterMcpSync(sendSessionId, {
                                waitingForUser: communicationsToDismiss.length > 0,
                                signal: controller.signal,
                                restore: takeBack,
                                notify: (outcome) => {
                                    const text = describeMcpSyncFailure(outcome);
                                    void import('@/components/lmc/Toast').then((m) => m.showToast(text, 'info')).catch(() => {});
                                },
                                send: () => {
                                    stopHolding();
                                    // The page came back from the browser's cache: what was kept is being sent after all.
                                    if (kept && storage.getState().sessions[sendSessionId]?.draft === liveMessage) storage.getState().updateSessionDraft(sendSessionId, null);
                                    // The wait had its own limit; the send gets its full allowance.
                                    clearTimeout(sendLockValveTimer);
                                    sendTimersRef.current.delete(sendLockValveTimer);
                                    if (!sendLockReleased) sendLockValveTimer = scheduleSendTimer(releaseSendLock, sendLockValveMs);
                                    return send();
                                },
                            });
                            if (delivered === 'cancelled') return;
                        } finally {
                            stopHolding();
                        }
                    }
                    succeeded = true;
                    const dismissals = await Promise.allSettled(communicationsToDismiss.map(communication => (
                        sessionCancelCommunication(sendSessionId, communication.id, communication.kind)
                    )));
                    for (const dismissal of dismissals) {
                        if (dismissal.status === 'rejected') {
                            console.error('Failed to dismiss an agent question:', dismissal.reason);
                        }
                    }
                } catch (error) {
                    console.error('Failed to send message while dismissing agent questions:', error);
                    if (!restoreDraft() && liveMessage.trim() && !storage.getState().sessions[sendSessionId]?.draft?.trim()
                        && activeSessionIdRef.current !== sendSessionId) {
                        storage.getState().updateSessionDraft(sendSessionId, liveMessage);
                    }
                    if (activeSessionIdRef.current === sendSessionId) {
                        const message = error instanceof Error && error.message.trim()
                            ? error.message.trim()
                            : null;
                        if (message) {
                            void import('@/components/lmc/Toast').then((m) => m.showToast(message, 'error')).catch(() => {});
                        }
                    }
                } finally {
                    clearTimeout(sendLockValveTimer);
                    sendTimersRef.current.delete(sendLockValveTimer);
                    releaseSendLock();
                    if (activeSessionIdRef.current === sendSessionId && sendEpochRef.current === sendEpoch) {
                        if (willQueue) {
                            if (succeeded) {
                                // Brief grace lets messagesSync/enqueueMessages paint the real row so there is no blink.
                                scheduleSendTimer(() => {
                                    if (activeSessionIdRef.current !== sendSessionId || sendEpochRef.current !== sendEpoch) return;
                                    setOptimisticQueueEntries((prev) => prev.filter((entry) => entry.id !== sendId));
                                }, 450);
                            } else {
                                setOptimisticQueueEntries((prev) => prev.filter((entry) => entry.id !== sendId));
                            }
                        }
                        if (succeeded && !willQueue) {
                            // The send circle shows a brief quiet check; it yields as soon as Stop appears or the user types.
                            setSendFeedback({ id: sendId, phase: 'sent', hasAttachments, startedAt });
                            scheduleSendTimer(() => {
                                if (activeSessionIdRef.current !== sendSessionId || sendEpochRef.current !== sendEpoch) return;
                                setSendFeedback((cur) => (cur?.id === sendId ? null : cur));
                            }, 650);
                        } else {
                            setSendFeedback((cur) => (cur?.id === sendId ? null : cur));
                        }
                    }
                }
            })();
        }
    }, [runAutopilotCommand, session, sessionId, queueSupported, selectedImages, clearImages, pendingCommunications, sharedCanSend, catalogMachine?.metadata, sharedMachineFallbackMeta, scheduleSendTimer, addImages, policySelection, continueWhereAllowed, memberPolicy, accountRole, isWorkerSession, modelMode?.name, effortLevel?.name]);

    // Plain Send while the engine works is an explicit 'queue' so a CLI that
    // knows intents never steers it on its own; idle sends carry none.
    const handleSend = React.useCallback(() => {
        sendComposer(resolveSessionSendIntent(session, 'chat'));
    }, [sendComposer, session]);
    // A refusal is information about a prompt that is still safe, so it is said
    // in place, next to that prompt, and goes away by itself.
    const [queueNotice, setQueueNotice] = React.useState<{ text: string; at: number } | null>(null);
    const showQueueNotice = React.useCallback((text: string) => setQueueNotice({ text, at: Date.now() }), []);
    const dismissQueueNotice = React.useCallback(() => setQueueNotice(null), []);
    React.useEffect(() => {
        if (!queueNotice) return;
        const timer = setTimeout(() => setQueueNotice(null), 9000);
        return () => clearTimeout(timer);
    }, [queueNotice]);
    React.useEffect(() => { setQueueNotice(null); }, [sessionId]);
    const handleQueueWithdraw = React.useCallback(async (key: string, orphan?: boolean): Promise<boolean> => {
        try {
            const removed = await sessionDequeue(sessionId, key, orphan ? { orphan: true } : undefined);
            if (!removed) showQueueNotice(t('lmc.queue.withdrawTooLate'));
            return removed;
        } catch (error) {
            console.error('dequeue failed:', error);
            // Nothing is running to answer. The next runner settles the prompt itself.
            if (orphan) showQueueNotice(t('lmc.queue.withdrawNeedsRunner'));
            return false;
        }
    }, [sessionId, showQueueNotice]);
    const handleQueuePromote = React.useCallback(async (key: string): Promise<boolean> => {
        try {
            const result = await sessionPromoteQueued(sessionId, key);
            if (!result.promoted) showQueueNotice(t('lmc.queue.promoteTooLate'));
            return Boolean(result.promoted);
        } catch (error) {
            console.error('promote failed:', error);
            return false;
        }
    }, [sessionId, showQueueNotice]);
    const handleQueueSteer = React.useCallback(async (key: string): Promise<boolean> => {
        try {
            const result = await sessionSteerQueued(sessionId, key);
            // A refusal is not a failure: the prompt is still queued, and the
            // runner said which condition stopped it.
            if (!result.steered) showQueueNotice(t(steerFailureKey(result.reason)));
            return Boolean(result.steered);
        } catch (error) {
            console.error('steer failed:', error);
            return false;
        }
    }, [sessionId, showQueueNotice]);
    const handleQueueHoldEdit = React.useCallback(async (key: string): Promise<boolean> => {
        if (!sessionSupportsQueueEdit(session.metadata)) {
            Modal.alert(t('lmc.queue.editUnsupported'));
            return false;
        }
        try {
            const held = await sessionHoldQueued(sessionId, key);
            if (!held) Modal.alert(t('lmc.queue.editTooLate'));
            return held;
        } catch (error) {
            if (isQueueEditUnsupportedError(error)) {
                Modal.alert(t('lmc.queue.editUnsupported'));
            } else {
                const msg = error instanceof Error && error.message ? error.message : t('lmc.queue.editTooLate');
                console.error('queue-hold failed:', error);
                Modal.alert(t('common.error'), msg);
            }
            return false;
        }
    }, [sessionId, session.metadata]);
    const handleQueueSaveEdit = React.useCallback(async (key: string, text: string): Promise<boolean> => {
        try {
            const updated = await sessionEditQueued(sessionId, key, text);
            if (!updated) Modal.alert(t('lmc.queue.editTooLate'));
            return updated;
        } catch (error) {
            const msg = error instanceof Error && error.message ? error.message : t('lmc.queue.editTooLate');
            console.error('queue-edit failed:', error);
            Modal.alert(t('common.error'), msg);
            return false;
        }
    }, [sessionId]);
    const handleQueueCancelEdit = React.useCallback(async (key: string): Promise<void> => {
        try {
            await sessionReleaseQueued(sessionId, key);
        } catch (error) {
            console.error('queue-release failed:', error);
        }
    }, [sessionId]);
    const handleQueueModeChange = React.useCallback(async (mode: QueueMode): Promise<void> => {
        try {
            await sessionSetQueueMode(sessionId, mode);
        } catch (error) {
            console.error('queue mode change failed:', error);
            throw error;
        }
    }, [sessionId]);
    useQueueReceiptRecovery(sessionId, messages, session.agentState?.queue);
    const queuedPrompts = React.useMemo(() => pendingQueuePrompts(messages, session.agentState?.queue), [messages, session.agentState?.queue]);
    const queueMode: QueueMode = session.metadata?.queueMode ?? 'batch';
    // Handed over whenever the session can queue at all; the strip shows
    // nothing until something is actually waiting.
    const queueProps = React.useMemo(() => (
        queueSupported
            ? {
                sessionId,
                items: queuedPrompts ?? [],
                optimisticItems: optimisticQueueEntries,
                mode: queueMode,
                steerState: queueSteerState(session.metadata),
                onSteer: handleQueueSteer,
                onPromote: handleQueuePromote,
                onWithdraw: handleQueueWithdraw,
                orphanWithdraw: sessionSupportsOrphanWithdraw(session.metadata),
                onHoldEdit: handleQueueHoldEdit,
                onSaveEdit: handleQueueSaveEdit,
                onCancelEdit: handleQueueCancelEdit,
                onModeChange: handleQueueModeChange,
                notice: queueNotice?.text ?? null,
                onDismissNotice: dismissQueueNotice,
            }
            : undefined
    ), [sessionId, queueNotice, dismissQueueNotice, queueSupported, queuedPrompts, optimisticQueueEntries, queueMode, session.metadata, handleQueueSteer, handleQueueWithdraw, handleQueuePromote, handleQueueHoldEdit, handleQueueSaveEdit, handleQueueCancelEdit, handleQueueModeChange]);

    const workingHubWorkers = useWorkingHubWorkers(sessionId);
    const hasWorkingHubWorkers = workingHubWorkers.length > 0;

    const handleAbort = React.useCallback(() => {
        // Stop cancels only the active turn. Permission, model, and effort are
        // session choices and must remain sticky for the next message.
        const hubBusy = sessionStatus.state === 'thinking'
            || sessionStatus.state === 'permission_required'
            || sessionStatus.state === 'input_required';
        const stateSessions = storage.getState().sessions;
        const workerIds = new Set<string>(workingHubWorkers.map((w) => w.sessionId));
        // Also catch any bound worker currently marked thinking even if the board lagged.
        const boundWorkers = session.metadata?.orchestration?.role === 'hub'
            ? session.metadata.orchestration.workers
            : [];
        for (const binding of boundWorkers) {
            const ws = stateSessions[binding.sessionId];
            if (ws && ws.active && ws.thinking) {
                workerIds.add(binding.sessionId);
            }
        }
        if (hubBusy || workerIds.size === 0) {
            void sessionAbort(sessionId);
        }
        for (const workerId of workerIds) {
            // A shared hub can show workers this viewer has no session for.
            if (stateSessions[workerId]) {
                void sessionAbort(workerId);
            }
        }
    }, [session.metadata?.orchestration, sessionId, sessionStatus.state, workingHubWorkers]);

    const handleFileViewerPress = React.useCallback(() => {
        openSessionFiles(sessionId);
    }, [router, sessionId]);

    const canMentionCollaborators = React.useMemo(() => {
        const metaObj = session.metadata as Record<string, unknown> | null | undefined;
        const isQuickAsk = (metaObj?.loungeQuickAsk as { mode?: unknown } | null | undefined)?.mode === 'quick_ask';
        return !session.shared && !isQuickAsk && session.metadata?.orchestration?.role !== 'worker';
    }, [session.shared, session.metadata]);

    const [collabMentionRev, setCollabMentionRev] = React.useState(0);

    React.useEffect(() => {
        if (!canMentionCollaborators) return;
        prefetchCollaborationMentions();
        return subscribeCollaborationMentions(() => {
            setCollabMentionRev((n) => n + 1);
        });
    }, [canMentionCollaborators, sessionId]);

    const handleAutocompleteSuggestions = React.useCallback((query: string) => (
        getSuggestions(sessionId, query, { enableCollaborators: canMentionCollaborators })
    ), [sessionId, canMentionCollaborators, collabMentionRev]);

    const connectionStatus = React.useMemo(() => ({
        text: sessionStatus.statusText,
        color: sessionStatus.statusColor,
        dotColor: sessionStatus.statusDotColor,
        isPulsing: sessionStatus.isPulsing || (hasWorkingHubWorkers && sessionStatus.isConnected),
    }), [sessionStatus.statusText, sessionStatus.statusColor, sessionStatus.statusDotColor, sessionStatus.isPulsing, sessionStatus.isConnected, hasWorkingHubWorkers]);

    const transcriptMessages = React.useMemo(
        () => visibleTranscriptMessages(messages, session.agentState?.queue),
        [messages, session.agentState?.queue],
    );
    const turnElapsed = React.useMemo(() => {
        const base = resolveTurnElapsed(
            transcriptMessages,
            session.turnLifecycle,
            session.active && (isSessionTurnRunning(session) || Object.keys(session.agentState?.requests ?? {}).length > 0),
        );
        return resolveHubTurnElapsed(base, session.turnLifecycle, workingHubWorkers);
    }, [transcriptMessages, session.turnLifecycle, session.active, session.thinking, session.agentState, workingHubWorkers]);

    const usageData = React.useMemo(() => {
        const source = sessionUsage ?? session.latestUsage;
        if (!source) return undefined;
        return {
            inputTokens: source.inputTokens,
            outputTokens: source.outputTokens,
            cacheCreation: source.cacheCreation,
            cacheRead: source.cacheRead,
            contextSize: source.contextSize,
            contextWindow: source.contextWindow,
        };
    }, [sessionUsage, session.latestUsage]);
    const metadataGitBranch = React.useMemo(() => {
        const gitBranch = (session.metadata as { gitBranch?: unknown } | null)?.gitBranch;
        return typeof gitBranch === 'string' && gitBranch.trim() ? gitBranch.trim() : null;
    }, [session.metadata]);
    const statusBarGitBranch = resolveStatusBarGitBranch(gitStatus?.branch, metadataGitBranch);
    // Same source and fallback chain as the session list rows.
    const statusBarGitChanges = React.useMemo(() => {
        const liveInsertions = gitStatus?.unstagedLinesAdded ?? 0;
        const liveDeletions = gitStatus?.unstagedLinesRemoved ?? 0;
        if (liveInsertions > 0 || liveDeletions > 0) {
            return { approximate: false, insertions: liveInsertions, deletions: liveDeletions };
        }
        const rigGit = getRigGitSummary(session.metadata);
        if (rigGit && rigGit.changedFiles !== null) {
            return visibleRigGitLineChanges({
                changedFiles: rigGit.changedFiles,
                countsExact: rigGit.countsExact ?? true,
                deletions: rigGit.deletions ?? 0,
                insertions: rigGit.insertions ?? 0,
            });
        }
        return null;
    }, [gitStatus?.unstagedLinesAdded, gitStatus?.unstagedLinesRemoved, session.metadata]);

    const visibleAgentGoal = React.useMemo(() => (
        resolveVisibleAgentGoalStatus(session)
    ), [
        session.agentState?.agentGoalStatus,
        session.presence,
        session.metadata?.claudeSessionId,
        session.metadata?.codexThreadId,
    ]);
    const [goalActionInFlight, setGoalActionInFlight] = React.useState<AgentGoalAction | null>(null);
    const handleGoalAction = React.useCallback(async (action: AgentGoalAction) => {
        if (!sharedCanConfigure) return;
        await performAgentGoalAction({
            action,
            currentGoalText: visibleAgentGoal?.text ?? '',
            promptEditGoal: (currentGoalText) => Modal.prompt(t('components.agentGoalBar.editGoal'), undefined, {
                placeholder: t('components.agentGoalBar.currentGoal'),
                defaultValue: currentGoalText,
                cancelText: t('common.cancel'),
                confirmText: t('common.save'),
            }),
            dispatchGoalAction: (nextAction, objective) => sessionGoalAction(sessionId, nextAction, objective),
            setInFlight: setGoalActionInFlight,
            onError: (error) => console.error('Failed to perform goal action', error),
        });
    }, [sessionId, sharedCanConfigure, visibleAgentGoal?.text]);

    // Recognized speech is appended to the composer for review; it is never sent on its own.
    const voiceDictation = useVoiceDictation({
        scopeKey: sessionId,
        enabled: sharedCanSend,
        onText: (text) => composerHandleRef.current?.insertText(text),
    });
    const commanderBridgeAvailable = useVoiceCommanderBridge((s) => s.available);
    const commanderBridgePhase = useVoiceCommanderBridge((s) => s.phase);
    const commanderBridgeToggle = useVoiceCommanderBridge((s) => s.toggle);
    React.useEffect(() => {
        if (Platform.OS !== 'web' || embedded || !sharedCanSend) return;
        const filler = (text: string): boolean => {
            if (!composerHandleRef.current) return false;
            composerHandleRef.current.insertText(text);
            return true;
        };
        useVoiceCommanderBridge.getState().registerComposerFiller(sessionId, filler);
        return () => {
            if (useVoiceCommanderBridge.getState().fillComposer?.fill === filler) {
                useVoiceCommanderBridge.getState().registerComposerFiller(null, null);
            }
        };
    }, [embedded, sessionId, sharedCanSend]);
    const useUnifiedCommanderMic = Platform.OS === 'web' && !embedded && sharedCanSend && commanderBridgeAvailable && Boolean(commanderBridgeToggle);
    const onComposerMicPress = useUnifiedCommanderMic
        ? commanderBridgeToggle!
        : (voiceDictation.available ? voiceDictation.toggle : undefined);
    const isComposerMicActive = useUnifiedCommanderMic
        ? commanderBridgePhase !== 'idle'
        : voiceDictation.phase !== 'idle';

    // Trigger session visibility and initialize git status sync
    React.useLayoutEffect(() => {

        // Trigger session sync
        sync.onSessionVisible(sessionId);

        // Mark session as currently being viewed (clears unread). Skipped when
        // embedded (e.g. the side-chat panel) so a second mounted chat body
        // doesn't steal "currently viewing" from the primary session.
        if (!embedded) {
            storage.getState().setCurrentViewingSession(sessionId);
        }

        // Initialize git status sync for this session
        gitStatusSync.getSync(sessionId).invalidate();

        return () => {
            if (embedded) {
                return;
            }
            // Clear viewing session on unmount
            const current = storage.getState().currentViewingSessionId;
            if (current === sessionId) {
                storage.getState().setCurrentViewingSession(null);
            }
        };
    }, [sessionId, realtimeStatus, embedded]);

    // Opening from the list grows this pane out of the pressed row (web).
    const revealRef = React.useRef<View>(null);
    useSessionReveal(revealRef, sessionId);
    useShellSkinVars(revealRef, 'canvas');

    let content = (
        <>
            <Deferred>
                {messages.length > 0 && (
                    <SessionContentEnter key={sessionId}>
                    <ChatList
                        session={session}
                        promptNavigation={!embedded && isTablet}
                        topContentInset={chatListTopContentInset}
                        bottomContentInset={usesFloatingMobileDock ? bottomDockInset : undefined}
                        scrollButtonInset={usesFloatingMobileDock ? scrollButtonInset : undefined}
                        headerOverlayHeight={Platform.OS === 'web'
                            ? effectiveTopInset + (isTablet ? DESKTOP_HEADER_HEIGHT : headerHeight) + CHAT_HEADER_WEB_FEATHER_HEIGHT
                            : effectiveTopInset + MOBILE_GLASS_HEADER_HEIGHT}
                        onHeaderBackdropVisibilityChange={onHeaderBackdropVisibilityChange}
                        onBottomDockVisibilityChange={usesFloatingMobileDock
                            ? handleChatBottomVisibilityChange
                            : undefined}
                    />
                    </SessionContentEnter>
                )}
            </Deferred>
        </>
    );
    const placeholder = messages.length === 0 ? (
        <>
            {isLoaded ? (
                <EmptyMessages session={session} />
            ) : (
                <SessionContentSkeleton />
            )}
        </>
    ) : null;

    const prediction = useComposerPrediction({
        enabled: composerInputPrediction,
        state: sessionStatus.state,
        canSend: sharedCanSend,
        busy: inFlightSendCount > 0 || hasWorkingHubWorkers,
        sessionId,
        messages,
        llmEnabled: currentAccount.composerPredictionLlm,
    });

    const composer = (
        <View
            onLayout={usesFloatingMobileDock ? handleComposerLayout : undefined}
            pointerEvents="box-none"
            {...({ dataSet: { lmcComposer: 'true' } } as object)}
        >
            <View
                onLayout={usesFloatingMobileDock ? handleComposerTopStatusLayout : undefined}
                pointerEvents="box-none"
            >
                <McpSyncStatusRow sessionId={sessionId} maxWidth={chatColumnWidth} onCancel={cancelMcpSync} />
                <VoiceDictationStatus dictation={voiceDictation} maxWidth={chatColumnWidth} />
            </View>
            <ChatComposer
                composerHandleRef={composerHandleRef}
                prediction={prediction}
                placeholder={!sharedCanSend ? t('lmc.sharing.sharedComposerReadOnlyHint') : t('session.inputPlaceholder')}
                sessionId={sessionId}
                marketplaceSummary={session.metadata?.marketplaceSummary ?? null}
                permissionMode={permissionMode}
                onPermissionModeChange={sharedCanConfigure && isRigPermissionSelectionEnabled(session.metadata) ? updatePermissionMode : undefined}
                availableModes={availableModes}
                modelMode={modelMode}
                availableModels={availableModels}
                onModelModeChange={sharedCanConfigure && isFlavorAuthorizedOnSharedMachine && isRigModelSelectionEnabled(session.metadata) ? updateModelMode : undefined}
                fastMode={fastMode}
                fastModeSupported={fastModeSupported}
                onFastModeChange={sharedCanConfigure && isFlavorAuthorizedOnSharedMachine && !isRig && isFastModeAllowedByPolicy(memberPolicy) ? updateFastMode : undefined}
                effortLevel={effortLevel}
                availableEffortLevels={availableEffortLevels}
                onEffortLevelChange={sharedCanConfigure && isFlavorAuthorizedOnSharedMachine && isRigReasoningSelectionEnabled(session.metadata) ? updateEffortLevel : undefined}
                onEngineSwitch={canSwitchEngine ? switchEngine : undefined}
                allowedEngines={composerAllowedEngines}
                metadata={catalogMetadata}
                connectionStatus={connectionStatus}
                isSendDisabled={!sharedCanSend}
                isSending={inFlightSendCount > 0}
                sendLaunchSeq={sendLaunchSeq}
                sendFeedback={sendFeedback}
                blockSend={isRig && session.thinking && session.metadata?.capabilities?.steering !== true}
                onSend={handleSend}
                onMicPress={onComposerMicPress}
                isMicActive={isComposerMicActive}
                queue={sharedCanSend ? queueProps : undefined}
                onToggleAutopilot={canUseAutopilot ? toggleAutopilot : undefined}
                autopilotActive={sessionMission !== null && sessionMission.status !== 'draft'}
                autopilotPendingApproval={pendingRedGate(sessionMission) !== null}
                onAbort={isDisconnected || !sharedCanStop || !rigCanAbort(session.metadata) ? undefined : handleAbort}
                showAbortButton={sharedCanStop && rigCanAbort(session.metadata) && (
                    sessionStatus.state === 'thinking'
                    || hasWorkingHubWorkers
                    // A pending selection or permission request parks the agent inside
                    // a tool call. Keep Stop reachable on every platform while either
                    // kind of user action is outstanding.
                    || sessionStatus.state === 'permission_required'
                    || sessionStatus.state === 'input_required'
                )}
                onFileViewerPress={experiments && !isTablet && rigCanBrowseFiles(session.metadata) && rigCanReadFiles(session.metadata) ? handleFileViewerPress : undefined}
                selectedImages={sharedCanSend && canUseAttachments ? selectedImages : undefined}
                quotes={sharedCanSend ? composerQuotes : undefined}
                onUpdateQuoteComment={sharedCanSend ? handleUpdateQuoteComment : undefined}
                onRemoveQuote={sharedCanSend ? handleRemoveQuote : undefined}
                onClearQuotes={sharedCanSend ? handleClearQuotes : undefined}
                onPickImages={sharedCanSend && canUseAttachments ? pickImages : undefined}
                onPickFiles={sharedCanSend && canSendFilesResolved ? pickFiles : undefined}
                onRemoveImage={sharedCanSend && canUseAttachments ? removeImage : undefined}
                onAddImages={sharedCanSend && canUseAttachments ? addImages : undefined}
                autocompletePrefixes={AGENT_INPUT_AUTOCOMPLETE_PREFIXES}
                autocompleteSuggestions={handleAutocompleteSuggestions}
                usageData={usageData}
                turnElapsed={turnElapsed}
                reserveUsageRow
                alwaysShowContextSize={alwaysShowContextSize}
                showStatusDetails={showBottomDockDetails}
                sessionStatusGitBranch={statusBarGitBranch ?? 'main'}
                sessionStatusGitChanges={statusBarGitChanges}
                agentWorking={sessionStatus.state === 'thinking' || hasWorkingHubWorkers}
                onActionAreaOffsetChange={usesFloatingMobileDock ? handleComposerCardOffsetChange : undefined}
                onBottomSpacingChange={!embedded && usesFloatingMobileDock ? setComposerBottomSpacing : undefined}
            />
        </View>
    );

    // Disconnected sessions get the full Resume affordance regardless of
    // whether they were explicitly archived or just lost their CLI (e.g.
    // Ctrl-C in terminal — lifecycleState stays 'running', server flips
    // active=false). InactiveArchivedHint handles both cases: shows the
    // Resume button when canResume is true, falls back to the
    // copy-this-command hint when the daemon is incompatible or the machine
    // isn't reachable.
    // Between the old process leaving and the new one registering, the
    // session is disconnected — but it is being restarted, not dead, and a
    // Resume button there would start a second relaunch on top of the first.
    const relaunching = isRefreshPending(session.metadata?.sessionConfigState);
    const showAccessNotice = policySelection.access.kind !== 'ok' && sharedCanSend && !relaunching;
    const inactiveHint = isDisconnected && !isRig && !relaunching && !showAccessNotice ? (
        <CenteredInputWidth horizontalPadding={sessionInputHorizontalPadding}>
            <InactiveArchivedHint
                resumeCommandBlock={resumeCommandBlock}
                canResume={canResume}
                resuming={resumingSession}
                onResume={resumeSession}
                concurrencyWarning={resumeConcurrency?.atLimit ? {
                    current: resumeConcurrency.activeCount,
                    limit: resumeConcurrency.limit,
                    onOpenGuide: () => openConcurrencyLimitDialog({
                        machineId,
                        machineName: catalogMachine?.metadata?.displayName
                            || catalogMachine?.metadata?.host
                            || sharedMachineRecord?.name
                            || undefined,
                        isSharedMachine: Boolean(session.metadata?.sharedDevice),
                        actionKind: 'resume',
                        onContinue: resumeSession,
                    }),
                } : null}
            />
        </CenteredInputWidth>
    ) : null;

    // A draft is only a proposal: it gets its own card, not the live bar.
    const liveMission = sessionMission?.status === 'draft' ? null : sessionMission;
    const input = (
        <>
            {/* Scroll-faded overlays stay stacked above pinned overlays so that
                when mobile scrolling fades them out, visible pinned strips still
                rest directly against the composer with no invisible gap. */}
            <View
                onLayout={usesFloatingMobileDock ? handleFadedOverlaysLayout : undefined}
                pointerEvents="box-none"
            >
                <AnimatedFade visible={showBottomDockDetails}>
                    {inactiveHint}
                    {((visibleAgentGoal && sharedCanConfigure) || liveMission) && (
                        <CenteredInputWidth horizontalPadding={sessionInputHorizontalPadding}>
                            <AgentGoalBar
                                goal={sharedCanConfigure ? visibleAgentGoal ?? undefined : undefined}
                                onAction={handleGoalAction}
                                inFlightAction={goalActionInFlight}
                                mission={liveMission}
                                onOpenMission={openMissionsDashboard}
                                approvalInline
                                missionControls={liveMission && <MissionInlineControls key={liveMission.id} mission={liveMission} onOpenDetails={() => openMissionsDashboard(liveMission.id)} />}
                            />
                        </CenteredInputWidth>
                    )}
                    {sessionMission && (
                        <CenteredInputWidth horizontalPadding={sessionInputHorizontalPadding}>
                            <InChatMissionPrompts mission={sessionMission} />
                        </CenteredInputWidth>
                    )}
                    <CenteredInputWidth horizontalPadding={sessionInputHorizontalPadding}>
                        <AgentQuestionBanner sessionId={sessionId} />
                    </CenteredInputWidth>
                    <RigActivityBar metadata={session.metadata} />
                </AnimatedFade>
            </View>
            <View
                onLayout={usesFloatingMobileDock ? handlePinnedOverlaysLayout : undefined}
                pointerEvents="box-none"
            >
                {showAccessNotice && (
                    <CenteredInputWidth horizontalPadding={sessionInputHorizontalPadding}>
                        <SessionAccessNotice access={policySelection.access} moving={movingSession} onContinue={handleContinueWhereAllowed} />
                    </CenteredInputWidth>
                )}
                {!sessionMission && autopilot.draft ? (
                    <CenteredInputWidth horizontalPadding={sessionInputHorizontalPadding}>
                        <InChatAutopilotStrip
                            key={autopilot.draft.key}
                            initialGoal={autopilot.draft.goal}
                            busy={autopilot.busy}
                            errorKey={autopilot.errorKey}
                            onStart={startFromStrip}
                            onClose={autopilot.close}
                        />
                    </CenteredInputWidth>
                ) : autopilot.errorKey && (!liveMission || autopilot.errorKey === 'lmc.missions.errorSessionBusy') ? (
                    <CenteredInputWidth horizontalPadding={sessionInputHorizontalPadding}>
                        <View style={{ marginBottom: 8 }}>
                            <MissionNotice testID="inchat-autopilot-error" tone="danger" icon="alert-circle-outline">{t(autopilot.errorKey)}</MissionNotice>
                        </View>
                    </CenteredInputWidth>
                ) : null}
            </View>
            {composer}
        </>
    );


    return (
        <>
            <QuoteReplyBar sessionId={sessionId} allowSideAsk={!embedded && Boolean(getSessionForkSource(session))} />
            {/* The primary pane reports this in SessionTopBannerSlot; a split pane has no slot of its own. */}
            {embedded && cliOutdated.outdated && !(isLandscape && deviceType === 'phone') && (
                <View pointerEvents="box-none" style={{ position: 'absolute', top: (chatListTopContentInset ?? 12) + 8 + platformPillClearance, left: 12, right: 12, alignItems: 'center', zIndex: 1055 }}>
                    <CliOutdatedNotice onDismiss={cliOutdated.dismiss} />
                </View>
            )}

            {/* Main content area - no padding since header is overlay */}
            <View ref={revealRef} {...({ dataSet: SESSION_PANE_DATASET } as object)} style={{
                flexBasis: 0,
                flexGrow: 1,
                // The floating chat content reaches the physical bottom of
                // the screen. AgentContentView keeps the dock itself above
                // the home indicator / navigation area.
                paddingBottom: usesFloatingMobileDock
                    ? 0
                    : safeArea.bottom + ((isRunningOnMac() || Platform.OS === 'web') ? 8 : 0),
            }}>
                {embedded ? <MainShellBackdrop contentWidth={chatColumnWidth} topInset={effectiveTopInset} bottomInset={SHELL_STICKER_BOTTOM} /> : null}
                <AgentContentView
                    content={content}
                    input={input}
                    placeholder={placeholder}
                    floatingDock={usesFloatingMobileDock}
                    onDockInsetChange={handleBottomDockInsetChange}
                    onDockBaseInsetChange={handleDockBaseInsetChange}
                    visibleDockHeight={usesFloatingMobileDock && visibleDockHeight > 0 ? visibleDockHeight : undefined}
                    placeholderTopInset={topBannerInset}
                />
            </View >

            {/* Back button for landscape phone mode when header is hidden */}
            {
                isLandscape && deviceType === 'phone' && (
                    <Pressable
                        onPress={() => router.back()}
                        style={{
                            position: 'absolute',
                            top: safeArea.top + 8,
                            left: 16,
                            width: 44,
                            height: 44,
                            borderRadius: 22,
                            backgroundColor: `rgba(${theme.dark ? '28, 23, 28' : '255, 255, 255'}, 0.9)`,
                            alignItems: 'center',
                            justifyContent: 'center',
                            ...Platform.select({
                                ios: {
                                    shadowColor: '#000',
                                    shadowOffset: { width: 0, height: 2 },
                                    shadowOpacity: 0.1,
                                    shadowRadius: 4,
                                },
                                android: {
                                    elevation: 2,
                                }
                            }),
                        }}
                        hitSlop={15}
                    >
                        <Ionicons
                            name={Platform.OS === 'ios' ? 'chevron-back' : 'arrow-back'}
                            size={Platform.select({ ios: 28, default: 24 })}
                            color={theme.colors.header.tint}
                        />
                    </Pressable>
                )
            }
        </>
    )
}

function InactiveArchivedHint(props: {
    resumeCommandBlock: NonNullable<ReturnType<typeof getResumeCommandBlock>> | null;
    canResume: boolean;
    resuming: boolean;
    onResume: () => void;
    concurrencyWarning?: {
        current: number;
        limit: number;
        onOpenGuide: () => void;
    } | null;
}) {
    const { theme } = useUnistyles();
    const hintTextStyle = {
        color: theme.colors.agentEventText,
        fontSize: 13,
        lineHeight: 18,
        textAlign: 'left' as const,
    };

    return (
        <View style={{
            paddingTop: 12,
            paddingBottom: 10,
            gap: 10,
            alignItems: 'stretch',
        }}>
            <View style={{ paddingHorizontal: 8, gap: 4 }}>
                <Text style={hintTextStyle}>
                    {t('session.inactiveArchived')}
                </Text>
                {props.canResume ? null : props.resumeCommandBlock && (
                    <Text style={hintTextStyle}>
                        {t('session.resumeFromTerminal')}
                    </Text>
                )}
            </View>
            {props.canResume && props.concurrencyWarning && (
                <View style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    marginHorizontal: 8,
                    paddingHorizontal: 12,
                    paddingVertical: 9,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: theme.dark ? 'rgba(251, 191, 36, 0.36)' : 'rgba(217, 119, 6, 0.28)',
                    backgroundColor: theme.dark ? 'rgba(245, 158, 11, 0.14)' : 'rgba(217, 119, 6, 0.08)',
                }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1, minWidth: 0 }}>
                        <Ionicons name="alert-circle-outline" size={16} color={theme.dark ? '#FBBF24' : '#D97706'} />
                        <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 17, color: theme.colors.text }}>
                            {t('lmc.concurrency.bannerAtLimit', {
                                current: props.concurrencyWarning.current,
                                limit: props.concurrencyWarning.limit,
                            })}
                        </Text>
                    </View>
                    <Pressable
                        accessibilityRole="button"
                        onPress={props.concurrencyWarning.onOpenGuide}
                        style={({ pressed }) => ({
                            paddingHorizontal: 10,
                            paddingVertical: 5,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: theme.dark ? 'rgba(251, 191, 36, 0.45)' : 'rgba(217, 119, 6, 0.38)',
                            backgroundColor: theme.dark ? 'rgba(251, 191, 36, 0.16)' : 'rgba(217, 119, 6, 0.12)',
                            opacity: pressed ? 0.72 : 1,
                        })}
                    >
                        <Text style={{ fontSize: 12, color: theme.dark ? '#FDE68A' : '#B45309', fontWeight: '600' }}>
                            {t('lmc.concurrency.openArchiveGuide')}
                        </Text>
                    </Pressable>
                </View>
            )}
            {props.canResume ? (
                <Pressable
                    onPress={props.onResume}
                    disabled={props.resuming}
                    style={({ pressed }) => ({
                        height: Platform.select({ web: 40, default: 44 }),
                        borderRadius: Platform.select({ web: 10, default: 18 }),
                        backgroundColor: Platform.select({
                            web: theme.colors.button.primary.background,
                            default: pressed ? theme.colors.surfacePressed : theme.colors.surfaceHigh,
                        }),
                        borderWidth: Platform.select({ web: 0, default: StyleSheet.hairlineWidth }),
                        borderColor: theme.colors.divider,
                        alignItems: 'center',
                        justifyContent: 'center',
                        opacity: props.resuming ? 0.6 : Platform.OS === 'web' && pressed ? 0.8 : 1,
                        marginHorizontal: 8,
                    })}
                >
                    {props.resuming ? (
                        <ActivityIndicator size="small" color={Platform.select({ web: theme.colors.button.primary.tint, default: theme.colors.text })} />
                    ) : (
                        <Text style={{ color: Platform.select({ web: theme.colors.button.primary.tint, default: theme.colors.text }), fontSize: 15, fontWeight: '600' }}>
                            {t('sessionInfo.resumeSession')}
                        </Text>
                    )}
                </Pressable>
            ) : props.resumeCommandBlock && (
                <ResumeCommandCopyBlock resumeCommandBlock={props.resumeCommandBlock} />
            )}
        </View>
    );
}

function ResumeCommandCopyBlock({ resumeCommandBlock }: {
    resumeCommandBlock: NonNullable<ReturnType<typeof getResumeCommandBlock>>;
}) {
    const { theme } = useUnistyles();
    const [copied, setCopied] = React.useState(false);

    return (
        <Pressable
            onPress={async () => {
                await Clipboard.setStringAsync(resumeCommandBlock.copyText);
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
            }}
            style={({ pressed }) => ({
                minHeight: 48,
                borderRadius: Platform.select({ web: 14, default: 18 }),
                backgroundColor: Platform.select({
                    web: theme.colors.surfaceHigh,
                    default: pressed ? theme.colors.surfacePressed : theme.colors.surface,
                }),
                borderWidth: Platform.select({ web: 0, default: StyleSheet.hairlineWidth }),
                borderColor: theme.colors.divider,
                flexDirection: 'row',
                gap: 8,
                paddingHorizontal: 16,
                paddingVertical: 12,
                alignItems: 'flex-start',
            })}
        >
            <View style={{ flex: 1 }}>
                {resumeCommandBlock.lines.map((line, index) => (
                    <Text
                        key={`${line}-${index}`}
                        style={{
                            color: theme.colors.text,
                            fontSize: 13,
                            lineHeight: 18,
                            ...Typography.mono(),
                        }}
                    >
                        {line}
                    </Text>
                ))}
            </View>
            <Ionicons
                name={copied ? 'checkmark' : 'copy-outline'}
                size={16}
                color={copied ? '#30D158' : theme.colors.textSecondary}
                style={{ marginTop: 1 }}
            />
        </Pressable>
    );
}

function CenteredInputWidth(props: {
    children: React.ReactNode;
    horizontalPadding: number;
}) {
    const chatMaxWidth = useChatMaxWidth();
    // In wide mode there is no centring left to absorb this gutter, so it
    // would push the bars 12pt inside the transcript's own 16pt inset.
    const gutter = chatMaxWidth === CHAT_WIDE_WIDTH ? 0 : props.horizontalPadding;
    return (
        <View style={{
            width: '100%',
            paddingHorizontal: gutter,
            alignItems: 'center',
        }}>
            <View style={{
                width: '100%',
                maxWidth: chatMaxWidth,
                // Messages, the composer card and these bars all sit 16pt inside
                // the chat column, so their edges line up down the page.
                paddingHorizontal: Platform.OS === 'web' ? 16 : 0,
            }}>
                {props.children}
            </View>
        </View>
    );
}
