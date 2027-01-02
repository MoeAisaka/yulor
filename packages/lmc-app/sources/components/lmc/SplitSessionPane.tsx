import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { HorizontalScrollRail } from './HorizontalScrollRail';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, t } from '@/text';
import { useSession, useSessionGitStatusFiles } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { getSessionName } from '@/utils/sessionUtils';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { SessionStatusRing } from './SessionStatusRing';
import { describeLmcSessionStatus } from '@/utils/lmc/sessionStatusLine';
import { resolveSessionRowTone } from './sessionRowTone';
import { lmcColors } from './lmcColors';
import { showToast } from './Toast';
import { PlanReviewPane } from './PlanReviewPane';
import { LivePreviewPane } from './LivePreviewPane';
import { SharedTerminalPane } from './SharedTerminalPane';
import { RemoteBrowserPane } from './RemoteBrowserPane';
import { SANDBOX_FLAGS, parseSandboxEvent, wrapForSandbox } from '@/components/markdown/interactiveSandbox';
import { downloadStandaloneHtml } from '@/utils/lmc/artifactExport';
import { closeSplitView, openSessionInSplitView } from '@/utils/lmc/splitPane';
import { submitInteractiveAction } from '@/sync/workspaceFeatures';
import {
    resolveStageTab,
    STAGE_TAB_FALLBACK_ORDER,
    useWorkspaceBus,
    type PinnedArtifact,
    type StageTabKey,
} from './workspaceBusStore';
import { HubWorkersStageTab } from './HubWorkersStageTab';
import { FileViewPanel } from '@/components/FileViewPanel';
import { FileIcon } from '@/components/FileIcon';
import { FileBreadcrumbs } from '@/components/codeReader/FileReaderTabBar';
import { toSessionRelativePath } from '@/utils/lmc/sessionRelativePath';
import * as Clipboard from 'expo-clipboard';
import { AllFilesDiffView } from '@/components/AllFilesDiffView';
import { useSessionReaderState } from '@/components/codeReader/fileReaderStore';
import { openQuickOpenFileDialog } from '@/components/codeReader/QuickOpenFileDialog';
import { useGitStatusFiles } from '@/hooks/useGitStatusFiles';
import { fileName as nameFromPath } from '@/utils/lmc/fileKinds';
import { getV280CopyB } from '@/utils/lmc/v280CopyB';
import { SessionViewLoaded } from '@/-session/SessionView';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';

/** The buttons at the end of a header. They keep to the window's right edge while the panes glide with the sidebar (`sidebarMotion.web.ts`), and a long title passes under them. */
function PaneActions({ children }: { children: React.ReactNode }) {
    return <View {...(Platform.OS === 'web' ? { dataSet: { lmcPaneAnchor: 'end' } } as object : {})} testID="split-pane-actions" style={styles.actions}>{children}</View>;
}

const styles = StyleSheet.create((theme) => ({
    pane: {
        flex: 1,
        minWidth: 360,
        paddingLeft: 1,
        backgroundColor: theme.colors.surface,
        overflow: 'hidden',
    },
    // The line on the left and the ground behind the contents, as a layer of its own: it glides with them while the pane stays.
    ground: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        borderLeftWidth: 1,
        borderLeftColor: theme.colors.divider,
        backgroundColor: theme.colors.surface,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
        // Out of sight past the window's edge, but for the moment its contents come in from the left.
        ...(Platform.OS === 'web' ? { boxShadow: `300px -1px 0 0 ${theme.colors.surfaceHigh}, 300px 0 0 0 ${theme.colors.divider}` } : {}),
    },
    actions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        flexShrink: 0,
        backgroundColor: theme.colors.surfaceHigh,
        // Up to the edge of the header, over its padding.
        ...(Platform.OS === 'web' ? { boxShadow: `12px 0 0 0 ${theme.colors.surfaceHigh}` } : {}),
    },
    tabsRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
        backgroundColor: theme.colors.surface,
        // As the header below, and over the edge of what that paints.
        ...(Platform.OS === 'web' ? { zIndex: 1, boxShadow: `300px -1px 0 0 ${theme.colors.surface}, 300px 0 0 0 ${theme.colors.divider}` } : {}),
    },
    tab: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
        borderRadius: 999,
        borderWidth: 1,
    },
    tabPress: { borderRadius: 6,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: 10,
        paddingRight: 4,
        paddingVertical: 4,
    },
    tabClose: {
        width: 22,
        height: 22,
        marginRight: 2,
        borderRadius: 11,
        alignItems: 'center',
        justifyContent: 'center',
    },
    launcher: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 999,
    },
    toolRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
    },
    fileSwitcher: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
    },
    fileChip: {
        flexDirection: 'row',
        alignItems: 'center',
        flexShrink: 0,
        borderRadius: 8,
    },
    fileChipThumb: { top: 0, bottom: 0, borderRadius: 8 },
    fileChipPress: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        maxWidth: 180,
        paddingLeft: 8,
        paddingRight: 2,
        paddingVertical: 4,
        borderRadius: 8,
    },
    fileChipText: {
        flexShrink: 1,
        fontSize: 12,
        ...Typography.mono(),
    },
    fileChipClose: {
        width: 20,
        height: 20,
        marginRight: 2,
        borderRadius: 6,
        alignItems: 'center',
        justifyContent: 'center',
    },
    fileToolRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'flex-end',
        columnGap: 4,
        rowGap: 4,
        paddingLeft: 12,
        paddingRight: 8,
        paddingVertical: 4,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
    },
    emptyBody: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        gap: 8,
    },
    emptyTitle: {
        fontSize: 14,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    emptyText: {
        fontSize: 12.5,
        lineHeight: 18,
        textAlign: 'center',
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    tabText: {
        fontSize: 12,
        ...Typography.default('semiBold'),
    },
    title: {
        flex: 1,
        minWidth: 0,
        fontSize: 14,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    iconBtn: {
        width: 30,
        height: 30,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
    body: {
        flex: 1,
        minHeight: 0,
    },
    hintBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
    },
    hintText: {
        flex: 1,
        flexShrink: 1,
        minWidth: 0,
        fontSize: 12,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    actionBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
    },
    actionText: {
        flex: 1,
        flexShrink: 1,
        minWidth: 0,
        fontSize: 12.5,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    actionBtn: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 8,
        borderWidth: 1,
    },
    actionBtnText: {
        fontSize: 12,
        ...Typography.default('semiBold'),
    },
}));

const MAX_SWITCHER_FILES = 24;

/** File reader with a compact switcher over the files this session has in play. */
function StageFilesTab({ sessionId, filePath }: { sessionId: string; filePath: string | null }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getV280CopyB(getCurrentLanguage()).stage;
    useGitStatusFiles(sessionId);
    const gitStatus = useSessionGitStatusFiles(sessionId);
    const reader = useSessionReaderState(sessionId);
    const [controls, setControls] = React.useState<React.ReactNode>(null);
    const [jump, setJump] = React.useState<{ path: string; line: number; seq: number } | null>(null);
    const [opened, setOpened] = React.useState<string[]>([]);
    const sessionRoot = useSession(sessionId)?.metadata?.path;
    const closed = useWorkspaceBus((state) => state.closedStageFiles[sessionId]);
    const previewRequest = useWorkspaceBus((state) => state.stagePreviewRequest);
    // Tools report absolute paths and git relative ones; one file must not get two tabs.
    const keyOf = React.useCallback((path: string) => toSessionRelativePath(path, sessionRoot), [sessionRoot]);
    const current = filePath ? keyOf(filePath) : null;

    const paths = React.useMemo(() => {
        const changed = [...(gitStatus?.unstagedFiles ?? []), ...(gitStatus?.stagedFiles ?? [])]
            .filter((file) => file.status !== 'deleted')
            .map((file) => file.fullPath);
        // Selecting a tab must not reorder the row, so the current file is only added when it is new.
        const all = [...new Set([...reader.tabs, ...changed, ...opened, ...(current ? [current] : [])].map(keyOf))]
            .filter((path) => path === current || !closed?.includes(path));
        const shown = all.slice(0, MAX_SWITCHER_FILES);
        if (current && !shown.includes(current)) shown[shown.length - 1] = current;
        return shown;
    }, [current, gitStatus, reader.tabs, opened, closed, keyOf]);

    // A file opened again from outside the row (chat, search) is no longer closed.
    React.useEffect(() => {
        if (current && closed?.includes(current)) useWorkspaceBus.getState().reopenStageFile(sessionId, current);
    }, [current, closed, sessionId]);

    const open = React.useCallback((path: string, line?: number | null) => {
        const key = keyOf(path);
        setJump((previous) => (line ? { path: key, line, seq: (previous?.seq ?? 0) + 1 } : null));
        setOpened((previous) => (previous.includes(key) ? previous : [...previous, key]));
        useWorkspaceBus.getState().reopenStageFile(sessionId, key);
        useWorkspaceBus.getState().openFilesStage(sessionId, key);
    }, [sessionId, keyOf]);

    const close = React.useCallback((path: string) => {
        const index = paths.indexOf(path);
        const next = path === current ? (paths[index + 1] ?? paths[index - 1] ?? null) : filePath;
        useWorkspaceBus.getState().closeStageFile(sessionId, path, next);
    }, [paths, current, filePath, sessionId]);

    const copyPath = React.useCallback(() => {
        if (!current) return;
        void Clipboard.setStringAsync(current);
        showToast(t('codeReader.copiedPath'));
    }, [current]);

    const chipThumb = useSlidingThumb(current, paths.join('|'));
    const target = jump && jump.path === current ? jump : null;
    const previewSeq = previewRequest && keyOf(previewRequest.path) === current ? previewRequest.seq : undefined;

    return (
        <View style={styles.body}>
            <View style={styles.fileSwitcher}>
                <HorizontalScrollRail
                    accessibilityLabel={copy.sessionFiles}
                    containerStyle={{ flex: 1, minWidth: 0 }}
                    activeTestID={current ? `stage-file-${current}` : undefined}
                    style={{ flex: 1, minWidth: 0 }}
                    contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
                >
                    <SlidingThumb testID="stage-file-thumb" state={chipThumb} style={[styles.fileChipThumb, { backgroundColor: theme.colors.surfaceHigh }]} />
                    {paths.map((path) => {
                        const active = path === current;
                        const name = nameFromPath(path.replace(/\\/g, '/'));
                        return (
                            <View key={path} {...chipThumb.segmentProps(path)} style={[styles.fileChip, active && !chipThumb.box && { backgroundColor: theme.colors.surfaceHigh }]}>
                                <Pressable
                                    testID={`stage-file-${path}`}
                                    accessibilityRole="tab"
                                    accessibilityLabel={path}
                                    accessibilityState={{ selected: active }}
                                    onPress={() => open(path)}
                                    style={styles.fileChipPress}
                                >
                                    <FileIcon fileName={name} size={14} />
                                    <Text numberOfLines={1} style={[styles.fileChipText, { color: active ? colors.brandInk : theme.colors.textSecondary }]}>
                                        {name}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID={`stage-file-close-${path}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={copy.closeTab(name)}
                                    onPress={() => close(path)}
                                    style={styles.fileChipClose}
                                >
                                    <Ionicons name="close" size={12} color={theme.colors.textSecondary} />
                                </Pressable>
                            </View>
                        );
                    })}
                </HorizontalScrollRail>
                <Pressable
                    testID="stage-files-quick-open"
                    accessibilityRole="button"
                    accessibilityLabel={copy.quickOpen}
                    onPress={() => openQuickOpenFileDialog(sessionId, open)}
                    style={styles.iconBtn}
                >
                    <Ionicons name="search-outline" size={16} color={theme.colors.textSecondary} />
                </Pressable>
            </View>
            {current ? (
                <>
                    <View style={styles.fileToolRow} testID="stage-file-toolbar">
                        <FileBreadcrumbs filePath={current} maxParents={2} onCopyPath={copyPath} />
                        {controls}
                    </View>
                    <FileViewPanel
                        key={`${sessionId}:${current}`}
                        draftKey={`${sessionId}:${current}`}
                        sessionId={sessionId}
                        filePath={current}
                        previewRequestSeq={previewSeq}
                        targetLine={target?.line ?? null}
                        targetLineSeq={target?.seq}
                        onHeaderRightSlotChange={setControls}
                        onOpenFile={open}
                    />
                </>
            ) : (
                <View style={styles.emptyBody} testID="stage-files-empty">
                    <Ionicons name="document-outline" size={28} color={colors.tertiary} />
                    <Text style={styles.emptyTitle}>{copy.noFileTitle}</Text>
                    <Text style={styles.emptyText}>{copy.noFileBody}</Text>
                </View>
            )}
        </View>
    );
}

function StageDiffTab({ sessionId }: { sessionId: string }) {
    useGitStatusFiles(sessionId);
    const [controls, setControls] = React.useState<React.ReactNode>(null);
    return (
        <View style={styles.body}>
            {controls ? <View style={styles.toolRow}>{controls}</View> : null}
            <AllFilesDiffView sessionId={sessionId} onHeaderRightSlotChange={setControls} />
        </View>
    );
}

export const SplitSessionPane = React.memo(function SplitSessionPane(props: {
    primarySessionId: string;
    splitSessionId: string | null;
    pinnedArtifact: PinnedArtifact | null;
    onUnpinArtifact: () => void;
    showPlanPane?: boolean;
    onClosePlanPane?: () => void;
    showPreviewPane?: boolean;
    onClosePreviewPane?: () => void;
    showTerminalPane?: boolean;
    onCloseTerminalPane?: () => void;
    showBrowserPane?: boolean;
    onCloseBrowserPane?: () => void;
    showFilesPane?: boolean;
    filesPath?: string | null;
    onCloseFilesPane?: () => void;
    showDiffPane?: boolean;
    onCloseDiffPane?: () => void;
    showWorkersPane?: boolean;
    onCloseWorkersPane?: () => void;
    /** Offers launchers for tabs that are not open yet. */
    canOpenRepoTabs?: boolean;
    canOpenWorkersTab?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const navigateToSession = useNavigateToSession();
    const primarySession = useSession(props.primarySessionId);
    const splitSession = useSession(props.splitSessionId ?? '');
    const hasSplitSession = Boolean(props.splitSessionId && splitSession && props.splitSessionId !== props.primarySessionId);
    const hasArtifact = Boolean(props.pinnedArtifact);
    const hasPlan = Boolean(props.showPlanPane && primarySession?.metadata?.activePlan);
    const hasPreview = Boolean(props.showPreviewPane);
    const hasTerminal = Boolean(props.showTerminalPane);
    const hasBrowser = Boolean(props.showBrowserPane);
    const hasFiles = Boolean(props.showFilesPane);
    const hasDiff = Boolean(props.showDiffPane);
    const hasWorkers = Boolean(props.showWorkersPane);
    const available: Record<StageTabKey, boolean> = {
        session: hasSplitSession,
        artifact: hasArtifact,
        plan: hasPlan,
        preview: hasPreview,
        terminal: hasTerminal,
        browser: hasBrowser,
        files: hasFiles,
        diff: hasDiff,
        workers: hasWorkers,
    };
    const [activeMode, setActiveMode] = React.useState<StageTabKey>(() => (
        // A side session outranks a pinned artifact when the pane first opens.
        STAGE_TAB_FALLBACK_ORDER.find((tab) => available[tab] && !(tab === 'artifact' && hasSplitSession)) ?? 'session'
    ));
    const showing = resolveStageTab(activeMode, available);
    const frameRef = React.useRef<any>(null);
    const [pendingAction, setPendingAction] = React.useState<{ action: string; label?: string; payload: unknown } | null>(null);
    const [sendingAction, setSendingAction] = React.useState(false);

    React.useEffect(() => {
        if (showing && showing !== activeMode) setActiveMode(showing);
    }, [activeMode, showing]);

    React.useEffect(() => {
        if (props.pinnedArtifact) setActiveMode('artifact');
        setPendingAction(null);
    }, [props.pinnedArtifact]);

    React.useEffect(() => {
        if (hasPlan) setActiveMode('plan');
    }, [hasPlan, primarySession?.metadata?.activePlan?.version]);

    React.useEffect(() => {
        if (hasPreview) setActiveMode('preview');
    }, [hasPreview, primarySession?.metadata?.livePreview?.revision]);

    React.useEffect(() => {
        if (hasTerminal) setActiveMode('terminal');
    }, [hasTerminal, primarySession?.metadata?.activeTerminal?.id]);

    React.useEffect(() => {
        if (hasBrowser) setActiveMode('browser');
    }, [hasBrowser, primarySession?.metadata?.activeBrowserHandoff?.id, primarySession?.metadata?.activeBrowserHandoff?.status]);

    // Declared after the auto-activation effects so an explicit request wins on mount.
    const pendingFocus = useWorkspaceBus((state) => state.pendingStageFocus);
    const focusAvailable = pendingFocus ? available[pendingFocus.tab] : false;
    React.useEffect(() => {
        if (!pendingFocus || !focusAvailable) return;
        setActiveMode(pendingFocus.tab);
        useWorkspaceBus.getState().consumeStageFocus(pendingFocus.seq);
    }, [pendingFocus, focusAvailable]);

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const listen = (message: MessageEvent) => {
            const frameWindow = frameRef.current?.contentWindow;
            if (!frameWindow || message.source !== frameWindow) return;
            const event = parseSandboxEvent(message.data);
            if (!event) return;
            if (event.type === 'notify') showToast(event.message, 'info');
            else if (event.type === 'action') setPendingAction({ action: event.action, label: event.label, payload: event.payload });
        };
        window.addEventListener('message', listen);
        return () => window.removeEventListener('message', listen);
    }, []);

    React.useEffect(() => {
        if (hasSplitSession && props.splitSessionId) {
            sync.onSessionVisible(props.splitSessionId);
        }
    }, [hasSplitSession, props.splitSessionId]);

    const artifactDoc = React.useMemo(
        () => (props.pinnedArtifact ? wrapForSandbox(props.pinnedArtifact.html, true) : ''),
        [props.pinnedArtifact],
    );

    if (!showing) return null;

    const showingBrowser = showing === 'browser';
    const showingTerminal = showing === 'terminal';
    const showingPreview = showing === 'preview';
    const showingPlan = showing === 'plan';
    const showingArtifact = showing === 'artifact';
    const artifactSessionId = props.pinnedArtifact?.sessionId || props.primarySessionId;

    const handleConfirmAction = async () => {
        if (!pendingAction || sendingAction) return;
        setSendingAction(true);
        try {
            await submitInteractiveAction(artifactSessionId, {
                panelId: props.pinnedArtifact?.id || 'panel-main',
                action: pendingAction.action,
                label: pendingAction.label,
                payload: pendingAction.payload,
            });
            showToast(t('lmc.workspace.interactiveActionSent'), 'info');
            setPendingAction(null);
        } catch (err) {
            showToast(err instanceof Error ? err.message : t('common.error'), 'error');
        } finally {
            setSendingAction(false);
        }
    };
    const splitLine = splitSession ? describeLmcSessionStatus(splitSession, Date.now()) : null;
    const splitTone = splitLine ? resolveSessionRowTone({ lineTone: splitLine.tone, unread: false, taskAttention: false }) : 'idle';
    const showSplitRing = splitTone === 'working' || splitTone === 'attention' || splitTone === 'done';

    const handleSwap = () => {
        if (!props.splitSessionId) return;
        const target = props.splitSessionId;
        openSessionInSplitView(props.primarySessionId);
        navigateToSession(target);
    };

    const handlePromote = () => {
        if (!props.splitSessionId) return;
        const target = props.splitSessionId;
        closeSplitView();
        navigateToSession(target);
    };

    const copy = getV280CopyB(getCurrentLanguage()).stage;
    const tabs: Array<{
        key: StageTabKey;
        icon: React.ComponentProps<typeof Ionicons>['name'];
        label: string;
        onClose?: () => void;
    }> = [
        { key: 'session', icon: 'chatbubbles-outline', label: splitSession ? getSessionName(splitSession) : '', onClose: closeSplitView },
        { key: 'artifact', icon: 'browsers-outline', label: props.pinnedArtifact?.title || t('lmc.workspace.artifactPinnedTitle'), onClose: props.onUnpinArtifact },
        { key: 'plan', icon: 'document-text-outline', label: t('lmc.workspace.planPaneTitle'), onClose: props.onClosePlanPane },
        { key: 'preview', icon: 'globe-outline', label: t('lmc.workspace.previewPaneTitle'), onClose: props.onClosePreviewPane },
        { key: 'terminal', icon: 'terminal-outline', label: t('lmc.workspace.terminalPaneTitle'), onClose: props.onCloseTerminalPane },
        { key: 'browser', icon: 'browsers-outline', label: t('lmc.workspace.browserPaneTitle'), onClose: props.onCloseBrowserPane },
        { key: 'files', icon: 'folder-outline', label: copy.tabFiles, onClose: props.onCloseFilesPane },
        { key: 'diff', icon: 'git-compare-outline', label: copy.tabDiff, onClose: props.onCloseDiffPane },
        { key: 'workers', icon: 'git-network-outline', label: copy.tabWorkers, onClose: props.onCloseWorkersPane },
    ];
    const openTabs = tabs.filter((tab) => available[tab.key]);
    const bus = useWorkspaceBus.getState();
    const launchers = [
        { key: 'files' as const, label: copy.tabFiles, offered: props.canOpenRepoTabs && !hasFiles, open: bus.openFilesStage },
        { key: 'diff' as const, label: copy.tabDiff, offered: props.canOpenRepoTabs && !hasDiff, open: bus.openDiffStage },
        { key: 'workers' as const, label: copy.tabWorkers, offered: props.canOpenWorkersTab && !hasWorkers, open: bus.openWorkersStage },
    ].filter((launcher) => launcher.offered);
    // The stage tabs have no header of their own, so the row also shows when one stands alone.
    const showTabRow = openTabs.length > 1 || hasFiles || hasDiff || hasWorkers;

    return (
        <View style={styles.pane} testID="desktop-split-pane">
            <View pointerEvents="none" style={styles.ground} testID="split-pane-ground" />
            {showTabRow && (
                <View style={styles.tabsRow}>
                    <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        style={{ flex: 1, minWidth: 0 }}
                        contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
                    >
                        {openTabs.map((tab) => {
                            const active = showing === tab.key;
                            const tint = active ? colors.brandInk : theme.colors.textSecondary;
                            return (
                                <View
                                    key={tab.key}
                                    style={[styles.tab, {
                                        borderColor: active ? colors.brandInk : colors.border,
                                        backgroundColor: active ? theme.colors.surfaceHigh : 'transparent',
                                    }]}
                                >
                                    <Pressable
                                        testID={`stage-tab-${tab.key}`}
                                        accessibilityRole="tab"
                                        accessibilityState={{ selected: active }}
                                        onPress={() => setActiveMode(tab.key)}
                                        style={styles.tabPress}
                                    >
                                        <Ionicons name={tab.icon} size={13} color={tint} />
                                        <Text numberOfLines={1} style={[styles.tabText, { color: tint, maxWidth: 130 }]}>{tab.label}</Text>
                                    </Pressable>
                                    <Pressable
                                        testID={`stage-tab-close-${tab.key}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={copy.closeTab(tab.label)}
                                        onPress={tab.onClose}
                                        hitSlop={4}
                                        style={styles.tabClose}
                                    >
                                        <Ionicons name="close" size={12} color={theme.colors.textSecondary} />
                                    </Pressable>
                                </View>
                            );
                        })}
                        {launchers.map((launcher) => (
                            <Pressable
                                key={launcher.key}
                                testID={`stage-open-${launcher.key}`}
                                accessibilityRole="button"
                                accessibilityLabel={copy.openTab(launcher.label)}
                                onPress={() => launcher.open(props.primarySessionId)}
                                style={styles.launcher}
                            >
                                <Ionicons name="add" size={13} color={colors.tertiary} />
                                <Text numberOfLines={1} style={[styles.tabText, { color: colors.tertiary }]}>{launcher.label}</Text>
                            </Pressable>
                        ))}
                    </ScrollView>
                </View>
            )}

            {/* Files and diff stay mounted while their tab is open, so edits, scroll and comments survive switching. */}
            {hasFiles && (
                <View style={[styles.body, showing !== 'files' && { display: 'none' }]}>
                    <StageFilesTab key={props.primarySessionId} sessionId={props.primarySessionId} filePath={props.filesPath ?? null} />
                </View>
            )}
            {hasDiff && (
                <View style={[styles.body, showing !== 'diff' && { display: 'none' }]}>
                    <StageDiffTab key={props.primarySessionId} sessionId={props.primarySessionId} />
                </View>
            )}
            {showing === 'workers' && (
                <View style={styles.body}>
                    <HubWorkersStageTab primarySessionId={props.primarySessionId} />
                </View>
            )}

            {showingBrowser ? (
                <View style={styles.body}>
                    <RemoteBrowserPane sessionId={props.primarySessionId} onClose={props.onCloseBrowserPane} />
                </View>
            ) : showingTerminal ? (
                <View style={styles.body}>
                    <SharedTerminalPane sessionId={props.primarySessionId} onClose={props.onCloseTerminalPane} />
                </View>
            ) : showingPreview ? (
                <View style={styles.body}>
                    <LivePreviewPane sessionId={props.primarySessionId} onClose={props.onClosePreviewPane} />
                </View>
            ) : showingPlan ? (
                <>
                    <View style={styles.header}>
                        <Ionicons name="document-text-outline" size={16} color={colors.brandInk} />
                        <Text numberOfLines={1} style={styles.title}>{t('lmc.workspace.planPaneTitle')}</Text>
                        <PaneActions>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.workspace.planClose')}
                                onPress={props.onClosePlanPane}
                                style={styles.iconBtn}
                                testID="plan-pane-close"
                            >
                                <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
                            </Pressable>
                        </PaneActions>
                    </View>
                    <View style={styles.body}>
                        <PlanReviewPane sessionId={props.primarySessionId} />
                    </View>
                </>
            ) : showingArtifact && props.pinnedArtifact ? (
                <>
                    <View style={styles.header}>
                        <Ionicons name="browsers-outline" size={16} color={colors.brandInk} />
                        <Text numberOfLines={1} style={styles.title}>{props.pinnedArtifact.title || t('lmc.workspace.artifactPinnedTitle')}</Text>
                        <PaneActions>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.workspace.artifactExportHtml')}
                                onPress={() => downloadStandaloneHtml(props.pinnedArtifact!.title, props.pinnedArtifact!.html)}
                                style={styles.iconBtn}
                                testID="pinned-artifact-export"
                            >
                                <Ionicons name="download-outline" size={17} color={theme.colors.textSecondary} />
                            </Pressable>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.workspace.artifactUnpin')}
                                onPress={props.onUnpinArtifact}
                                style={styles.iconBtn}
                                testID="pinned-artifact-close"
                            >
                                <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
                            </Pressable>
                        </PaneActions>
                    </View>
                    {props.pinnedArtifact.actionsHint ? (
                        <View style={styles.hintBar}>
                            <Ionicons name="sparkles-outline" size={13} color={colors.brandInk} />
                            <Text numberOfLines={2} style={styles.hintText}>{props.pinnedArtifact.actionsHint}</Text>
                        </View>
                    ) : null}
                    <View style={styles.body}>
                        {Platform.OS === 'web'
                            ? React.createElement('iframe', {
                                ref: frameRef,
                                srcDoc: artifactDoc,
                                sandbox: SANDBOX_FLAGS,
                                referrerPolicy: 'no-referrer',
                                title: props.pinnedArtifact.title || 'Pinned artifact',
                                'data-testid': 'pinned-artifact-iframe',
                                style: { border: 'none', width: '100%', height: '100%', display: 'block', background: 'transparent' },
                            })
                            : null}
                    </View>
                    {pendingAction && (
                        <View style={styles.actionBar} testID="pinned-artifact-action-bar">
                            <Ionicons name="paper-plane-outline" size={14} color={colors.brandInk} />
                            <Text numberOfLines={1} style={styles.actionText}>
                                {t('lmc.workspace.interactiveActionPending', { label: pendingAction.label || pendingAction.action })}
                            </Text>
                            <Pressable
                                accessibilityRole="button"
                                onPress={() => setPendingAction(null)}
                                style={[styles.actionBtn, { borderColor: colors.border, backgroundColor: theme.colors.surface }]}
                            >
                                <Text style={[styles.actionBtnText, { color: theme.colors.textSecondary }]}>{t('common.cancel')}</Text>
                            </Pressable>
                            <Pressable
                                accessibilityRole="button"
                                disabled={sendingAction}
                                onPress={() => { void handleConfirmAction(); }}
                                style={[styles.actionBtn, { borderColor: colors.brand, backgroundColor: colors.brand }]}
                                testID="pinned-artifact-action-send"
                            >
                                <Text style={[styles.actionBtnText, { color: colors.onBrand }]}>{t('lmc.workspace.interactiveActionSend')}</Text>
                            </Pressable>
                        </View>
                    )}
                </>
            ) : showing === 'session' && splitSession ? (
                <>
                    <View style={styles.header}>
                        {showSplitRing
                            ? <SessionStatusRing tone={splitTone} size={14} />
                            : <Ionicons name="chatbubbles-outline" size={16} color={colors.brand} />}
                        <Text numberOfLines={1} style={styles.title} testID="split-pane-title">{getSessionName(splitSession)}</Text>
                        <PaneActions>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.workspace.swapSplit')}
                                onPress={handleSwap}
                                style={styles.iconBtn}
                                testID="split-pane-swap"
                            >
                                <Ionicons name="swap-horizontal-outline" size={17} color={theme.colors.textSecondary} />
                            </Pressable>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.workspace.focusSplitAsMain')}
                                onPress={handlePromote}
                                style={styles.iconBtn}
                                testID="split-pane-promote"
                            >
                                <Ionicons name="open-outline" size={16} color={theme.colors.textSecondary} />
                            </Pressable>
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.workspace.closeSplit')}
                                onPress={closeSplitView}
                                style={styles.iconBtn}
                                testID="split-pane-close"
                            >
                                <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
                            </Pressable>
                        </PaneActions>
                    </View>
                    <View style={styles.body}>
                        <SessionViewLoaded key={splitSession.id} sessionId={splitSession.id} session={splitSession} embedded />
                    </View>
                </>
            ) : null}
        </View>
    );
});
