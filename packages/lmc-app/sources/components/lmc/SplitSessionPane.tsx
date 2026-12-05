import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useSession } from '@/sync/storage';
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
import type { PinnedArtifact } from './workspaceBusStore';
import { SessionViewLoaded } from '@/-session/SessionView';

const styles = StyleSheet.create((theme) => ({
    pane: {
        flex: 1,
        minWidth: 360,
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
    },
    tab: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1,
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
    const [activeMode, setActiveMode] = React.useState<'session' | 'artifact' | 'plan' | 'preview' | 'terminal' | 'browser'>(
        hasBrowser ? 'browser'
            : hasTerminal ? 'terminal'
                : hasPreview ? 'preview'
                    : hasPlan ? 'plan'
                        : hasArtifact && !hasSplitSession ? 'artifact' : 'session',
    );
    const frameRef = React.useRef<any>(null);
    const [pendingAction, setPendingAction] = React.useState<{ action: string; label?: string; payload: unknown } | null>(null);
    const [sendingAction, setSendingAction] = React.useState(false);

    React.useEffect(() => {
        const pickFallback = (): 'session' | 'artifact' | 'plan' | 'preview' | 'terminal' | 'browser' => {
            if (hasBrowser) return 'browser';
            if (hasTerminal) return 'terminal';
            if (hasPreview) return 'preview';
            if (hasPlan) return 'plan';
            if (hasArtifact) return 'artifact';
            return 'session';
        };
        if (activeMode === 'browser' && !hasBrowser) setActiveMode(pickFallback());
        else if (activeMode === 'terminal' && !hasTerminal) setActiveMode(pickFallback());
        else if (activeMode === 'preview' && !hasPreview) setActiveMode(pickFallback());
        else if (activeMode === 'plan' && !hasPlan) setActiveMode(pickFallback());
        else if (activeMode === 'artifact' && !hasArtifact) setActiveMode(pickFallback());
        else if (activeMode === 'session' && !hasSplitSession) setActiveMode(pickFallback());
    }, [activeMode, hasArtifact, hasBrowser, hasPlan, hasPreview, hasSplitSession, hasTerminal]);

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

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const listen = (message: MessageEvent) => {
            if (!frameRef.current || message.source !== frameRef.current.contentWindow) return;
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

    if (!hasSplitSession && !hasArtifact && !hasPlan && !hasPreview && !hasTerminal && !hasBrowser) return null;

    const showingBrowser = hasBrowser && (activeMode === 'browser' || (!hasTerminal && !hasPreview && !hasPlan && !hasArtifact && !hasSplitSession));
    const showingTerminal = !showingBrowser && hasTerminal && (activeMode === 'terminal' || (!hasPreview && !hasPlan && !hasArtifact && !hasSplitSession));
    const showingPreview = !showingBrowser && !showingTerminal && hasPreview && (activeMode === 'preview' || (!hasPlan && !hasArtifact && !hasSplitSession));
    const showingPlan = !showingBrowser && !showingTerminal && !showingPreview && hasPlan && (activeMode === 'plan' || (!hasArtifact && !hasSplitSession));
    const showingArtifact = !showingBrowser && !showingTerminal && !showingPreview && !showingPlan && hasArtifact && (activeMode === 'artifact' || !hasSplitSession);
    const tabCount = [hasSplitSession, hasArtifact, hasPlan, hasPreview, hasTerminal, hasBrowser].filter(Boolean).length;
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

    return (
        <View style={styles.pane} testID="desktop-split-pane">
            {tabCount > 1 && (
                <View style={styles.tabsRow}>
                    <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        style={{ flex: 1, minWidth: 0 }}
                        contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
                    >
                    {hasSplitSession && (
                        <Pressable
                            accessibilityRole="tab"
                            accessibilityState={{ selected: !showingArtifact && !showingPlan && !showingPreview && !showingTerminal && !showingBrowser }}
                            onPress={() => setActiveMode('session')}
                            style={[styles.tab, {
                                borderColor: !showingArtifact && !showingPlan && !showingPreview && !showingTerminal && !showingBrowser ? colors.brandInk : colors.border,
                                backgroundColor: !showingArtifact && !showingPlan && !showingPreview && !showingTerminal && !showingBrowser ? theme.colors.surfaceHigh : 'transparent',
                            }]}
                        >
                            <Ionicons name="chatbubbles-outline" size={13} color={!showingArtifact && !showingPlan && !showingPreview && !showingTerminal && !showingBrowser ? colors.brandInk : theme.colors.textSecondary} />
                            <Text numberOfLines={1} style={[styles.tabText, { color: !showingArtifact && !showingPlan && !showingPreview && !showingTerminal && !showingBrowser ? colors.brandInk : theme.colors.textSecondary, maxWidth: 130 }]}>
                                {splitSession ? getSessionName(splitSession) : ''}
                            </Text>
                        </Pressable>
                    )}
                    {hasArtifact && (
                        <Pressable
                            accessibilityRole="tab"
                            accessibilityState={{ selected: showingArtifact }}
                            onPress={() => setActiveMode('artifact')}
                            style={[styles.tab, {
                                borderColor: showingArtifact ? colors.brandInk : colors.border,
                                backgroundColor: showingArtifact ? theme.colors.surfaceHigh : 'transparent',
                            }]}
                        >
                            <Ionicons name="browsers-outline" size={13} color={showingArtifact ? colors.brandInk : theme.colors.textSecondary} />
                            <Text numberOfLines={1} style={[styles.tabText, { color: showingArtifact ? colors.brandInk : theme.colors.textSecondary, maxWidth: 130 }]}>
                                {props.pinnedArtifact?.title || t('lmc.workspace.artifactPinnedTitle')}
                            </Text>
                        </Pressable>
                    )}
                    {hasPlan && (
                        <Pressable
                            accessibilityRole="tab"
                            accessibilityState={{ selected: showingPlan }}
                            onPress={() => setActiveMode('plan')}
                            style={[styles.tab, {
                                borderColor: showingPlan ? colors.brandInk : colors.border,
                                backgroundColor: showingPlan ? theme.colors.surfaceHigh : 'transparent',
                            }]}
                        >
                            <Ionicons name="document-text-outline" size={13} color={showingPlan ? colors.brandInk : theme.colors.textSecondary} />
                            <Text numberOfLines={1} style={[styles.tabText, { color: showingPlan ? colors.brandInk : theme.colors.textSecondary, maxWidth: 130 }]}>
                                {t('lmc.workspace.planPaneTitle')}
                            </Text>
                        </Pressable>
                    )}
                    {hasPreview && (
                        <Pressable
                            accessibilityRole="tab"
                            accessibilityState={{ selected: showingPreview }}
                            onPress={() => setActiveMode('preview')}
                            style={[styles.tab, {
                                borderColor: showingPreview ? colors.brandInk : colors.border,
                                backgroundColor: showingPreview ? theme.colors.surfaceHigh : 'transparent',
                            }]}
                        >
                            <Ionicons name="globe-outline" size={13} color={showingPreview ? colors.brandInk : theme.colors.textSecondary} />
                            <Text numberOfLines={1} style={[styles.tabText, { color: showingPreview ? colors.brandInk : theme.colors.textSecondary, maxWidth: 120 }]}>
                                {t('lmc.workspace.previewPaneTitle')}
                            </Text>
                        </Pressable>
                    )}
                    {hasTerminal && (
                        <Pressable
                            accessibilityRole="tab"
                            accessibilityState={{ selected: showingTerminal }}
                            onPress={() => setActiveMode('terminal')}
                            style={[styles.tab, {
                                borderColor: showingTerminal ? colors.brandInk : colors.border,
                                backgroundColor: showingTerminal ? theme.colors.surfaceHigh : 'transparent',
                            }]}
                        >
                            <Ionicons name="terminal-outline" size={13} color={showingTerminal ? colors.brandInk : theme.colors.textSecondary} />
                            <Text numberOfLines={1} style={[styles.tabText, { color: showingTerminal ? colors.brandInk : theme.colors.textSecondary, maxWidth: 120 }]}>
                                {t('lmc.workspace.terminalPaneTitle')}
                            </Text>
                        </Pressable>
                    )}
                    {hasBrowser && (
                        <Pressable
                            accessibilityRole="tab"
                            accessibilityState={{ selected: showingBrowser }}
                            onPress={() => setActiveMode('browser')}
                            style={[styles.tab, {
                                borderColor: showingBrowser ? colors.brandInk : colors.border,
                                backgroundColor: showingBrowser ? theme.colors.surfaceHigh : 'transparent',
                            }]}
                        >
                            <Ionicons name="browsers-outline" size={13} color={showingBrowser ? colors.brandInk : theme.colors.textSecondary} />
                            <Text numberOfLines={1} style={[styles.tabText, { color: showingBrowser ? colors.brandInk : theme.colors.textSecondary, maxWidth: 120 }]}>
                                {t('lmc.workspace.browserPaneTitle')}
                            </Text>
                        </Pressable>
                    )}
                    </ScrollView>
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
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.workspace.planClose')}
                            onPress={props.onClosePlanPane}
                            style={styles.iconBtn}
                            testID="plan-pane-close"
                        >
                            <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
                        </Pressable>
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
                                <Text style={[styles.actionBtnText, { color: '#FFFFFF' }]}>{t('lmc.workspace.interactiveActionSend')}</Text>
                            </Pressable>
                        </View>
                    )}
                </>
            ) : splitSession ? (
                <>
                    <View style={styles.header}>
                        {showSplitRing
                            ? <SessionStatusRing tone={splitTone} size={14} />
                            : <Ionicons name="chatbubbles-outline" size={16} color={colors.brand} />}
                        <Text numberOfLines={1} style={styles.title} testID="split-pane-title">{getSessionName(splitSession)}</Text>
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
                    </View>
                    <View style={styles.body}>
                        <SessionViewLoaded key={splitSession.id} sessionId={splitSession.id} session={splitSession} embedded />
                    </View>
                </>
            ) : null}
        </View>
    );
});
