import React from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Modal } from '@/modal';
import { t } from '@/text';
import { SANDBOX_FLAGS, parseSandboxEvent, wrapForSandbox } from '@/components/markdown/interactiveSandbox';
import { fetchInteractivePanelHtml, submitInteractiveAction } from '@/sync/workspaceFeatures';
import { downloadStandaloneHtml } from '@/utils/lmc/artifactExport';
import { lmcColors } from './lmcColors';
import { showToast } from './Toast';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog } from '@/components/ui/tokens';

export interface InteractivePanelDialogProps {
    sessionId: string;
    panelId: string;
    title: string;
    initialHtml?: string;
    actionsHint?: string;
    onDismissPanel?: () => void;
    onClose?: () => void;
}

const styles = StyleSheet.create((theme) => ({
    root: {
        flex: 1,
        minHeight: 0,
        backgroundColor: theme.colors.surface,
    },
    hintBar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
    },
    hintText: {
        flex: 1,
        fontSize: 12,
        color: theme.colors.textSecondary,
    },
    body: {
        flex: 1,
        minHeight: 0,
        width: '100%',
    },
    centered: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        gap: 12,
    },
    statusText: {
        fontSize: 13,
        color: theme.colors.textSecondary,
        textAlign: 'center',
    },
    actionBar: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderTopWidth: 1,
        borderTopColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
    },
    actionText: {
        flex: 1,
        minWidth: 120,
        fontSize: 12.5,
        color: theme.colors.text,
    },
    actionBtn: {
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
    },
    actionBtnText: {
        fontSize: 12.5,
        fontWeight: '600',
    },
    footerBar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.divider,
        backgroundColor: theme.colors.surface,
    },
    footerBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        minHeight: 38,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
    },
    footerBtnText: {
        fontSize: 12,
        fontWeight: '500',
        color: theme.colors.textSecondary,
    },
}));

export function InteractivePanelDialog(props: InteractivePanelDialogProps) {
    const { sessionId, panelId, title, initialHtml, actionsHint, onDismissPanel, onClose } = props;
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const frameRef = React.useRef<any>(null);
    const mountedRef = React.useRef(true);
    const [html, setHtml] = React.useState<string | null>(initialHtml?.trim() ? initialHtml : null);
    const [loading, setLoading] = React.useState<boolean>(!initialHtml?.trim());
    const [loadError, setLoadError] = React.useState<boolean>(false);
    const [reloadTick, setReloadTick] = React.useState(0);
    const [pendingAction, setPendingAction] = React.useState<{ action: string; label?: string; payload: unknown } | null>(null);
    const [sendingAction, setSendingAction] = React.useState(false);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    React.useEffect(() => {
        if (initialHtml?.trim()) {
            setHtml(initialHtml);
            setLoading(false);
            setLoadError(false);
            return;
        }
        let cancelled = false;
        setLoading(true);
        setLoadError(false);
        void (async () => {
            try {
                const fetched = await fetchInteractivePanelHtml(sessionId, panelId);
                if (cancelled || !mountedRef.current) return;
                if (fetched) {
                    setHtml(fetched);
                    setLoadError(false);
                } else {
                    setHtml(null);
                    setLoadError(true);
                }
            } catch {
                if (cancelled || !mountedRef.current) return;
                setHtml(null);
                setLoadError(true);
            } finally {
                if (!cancelled && mountedRef.current) {
                    setLoading(false);
                }
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [sessionId, panelId, initialHtml, reloadTick]);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        const listen = (message: MessageEvent) => {
            const frameWindow = frameRef.current?.contentWindow;
            if (!frameWindow || message.source !== frameWindow) return;
            const event = parseSandboxEvent(message.data);
            if (!event) return;
            if (event.type === 'notify') showToast(event.message, 'info');
            else if (event.type === 'action') {
                setPendingAction({ action: event.action, label: event.label, payload: event.payload });
            }
        };
        window.addEventListener('message', listen);
        return () => window.removeEventListener('message', listen);
    }, []);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof document === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onClose?.();
            }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
    }, [onClose]);

    const sandboxDoc = React.useMemo(
        () => (html ? wrapForSandbox(html, true) : ''),
        [html],
    );

    const handleConfirmAction = async () => {
        if (!pendingAction || sendingAction) return;
        setSendingAction(true);
        try {
            const result = await submitInteractiveAction(sessionId, {
                panelId,
                action: pendingAction.action,
                label: pendingAction.label,
                payload: pendingAction.payload,
            });
            showToast(t('lmc.workspace.interactiveActionSent'), 'info');
            if (mountedRef.current) {
                setPendingAction(null);
            }
            if (result.channel === 'message') {
                onDismissPanel?.();
            }
            onClose?.();
        } catch (err) {
            showToast(err instanceof Error ? err.message : t('common.error'), 'error');
        } finally {
            if (mountedRef.current) {
                setSendingAction(false);
            }
        }
    };

    const handleDismiss = () => {
        onDismissPanel?.();
        onClose?.();
    };

    return (
        <UtilityDialog
            title={title || t('lmc.workspace.artifactPinnedTitle')}
            onClose={onClose}
            maxWidth={uiDialog.compactWidth}
            testID="interactive-panel-dialog"
        >
            <View style={styles.root}>
                {actionsHint ? (
                    <View style={styles.hintBar}>
                        <Ionicons name="sparkles-outline" size={13} color={colors.brandInk} />
                        <Text numberOfLines={2} style={styles.hintText}>{actionsHint}</Text>
                    </View>
                ) : null}
                <View style={styles.body}>
                    {loading ? (
                        <View style={styles.centered} testID="interactive-panel-dialog-loading">
                            <ActivityIndicator size="small" color={colors.brandInk} />
                        </View>
                    ) : loadError || !html ? (
                        <View style={styles.centered} testID="interactive-panel-dialog-error">
                            <Text style={styles.statusText}>{t('common.error')}</Text>
                            <Pressable
                                accessibilityRole="button"
                                onPress={() => setReloadTick((n) => n + 1)}
                                style={[styles.actionBtn, { borderColor: colors.border, backgroundColor: theme.colors.surfaceHigh }]}
                                testID="interactive-panel-dialog-retry"
                            >
                                <Text style={[styles.actionBtnText, { color: theme.colors.text }]}>{t('common.retry')}</Text>
                            </Pressable>
                        </View>
                    ) : Platform.OS === 'web' ? (
                        React.createElement('iframe', {
                            ref: frameRef,
                            srcDoc: sandboxDoc,
                            sandbox: SANDBOX_FLAGS,
                            referrerPolicy: 'no-referrer',
                            title: title || 'Interactive panel',
                            'data-testid': 'interactive-panel-dialog-iframe',
                            style: { border: 'none', width: '100%', height: '100%', display: 'block', background: 'transparent' },
                        })
                    ) : null}
                </View>
                {pendingAction ? (
                    <View style={styles.actionBar} testID="interactive-panel-dialog-action-bar">
                        <Ionicons name="paper-plane-outline" size={14} color={colors.brandInk} />
                        <Text numberOfLines={2} style={styles.actionText}>
                            {t('lmc.workspace.interactiveActionPending', { label: pendingAction.label || pendingAction.action })}
                        </Text>
                        <Pressable
                            accessibilityRole="button"
                            onPress={() => setPendingAction(null)}
                            style={[styles.actionBtn, { borderColor: colors.border, backgroundColor: theme.colors.surface }]}
                            testID="interactive-panel-dialog-action-cancel"
                        >
                            <Text style={[styles.actionBtnText, { color: theme.colors.textSecondary }]}>{t('common.cancel')}</Text>
                        </Pressable>
                        <Pressable
                            accessibilityRole="button"
                            disabled={sendingAction}
                            onPress={() => { void handleConfirmAction(); }}
                            style={[styles.actionBtn, { borderColor: colors.brand, backgroundColor: colors.brand, opacity: sendingAction ? 0.6 : 1 }]}
                            testID="interactive-panel-dialog-action-send"
                        >
                            <Text style={[styles.actionBtnText, { color: colors.onBrand }]}>{t('lmc.workspace.interactiveActionSend')}</Text>
                        </Pressable>
                    </View>
                ) : (html || onDismissPanel) ? (
                    <View style={styles.footerBar}>
                        {html ? (
                            <Pressable
                                accessibilityRole="button"
                                hitSlop={4}
                                onPress={() => downloadStandaloneHtml(title, html)}
                                style={styles.footerBtn}
                                testID="interactive-panel-dialog-export"
                            >
                                <Ionicons name="download-outline" size={14} color={theme.colors.textSecondary} />
                                <Text style={styles.footerBtnText}>{t('lmc.workspace.artifactExportHtml')}</Text>
                            </Pressable>
                        ) : <View />}
                        {onDismissPanel ? (
                            <Pressable
                                accessibilityRole="button"
                                hitSlop={4}
                                onPress={handleDismiss}
                                style={styles.footerBtn}
                                testID="interactive-panel-dialog-dismiss"
                            >
                                <Ionicons name="close-circle-outline" size={14} color={theme.colors.textSecondary} />
                                <Text style={styles.footerBtnText}>{t('lmc.workspace.artifactUnpin')}</Text>
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}
            </View>
        </UtilityDialog>
    );
}

export function openInteractivePanelDialog(props: Omit<InteractivePanelDialogProps, 'onClose'>) {
    Modal.show({
        component: InteractivePanelDialog,
        props,
        blurBackdrop: true,
    });
}
