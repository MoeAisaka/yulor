import * as React from 'react';
import { Platform, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import * as Clipboard from 'expo-clipboard';
import { Text } from '@/components/StyledText';
import { FileViewPanel } from '@/components/FileViewPanel';
import { AllFilesDiffView } from '@/components/AllFilesDiffView';
import { BaseModal } from '@/modal/components/BaseModal';
import { Modal } from '@/modal';
import { showToast } from '@/components/lmc/Toast';
import {
    fileBaseName,
    useFileReaderStore,
    useSessionReaderState,
} from '@/components/codeReader/fileReaderStore';
import { FileBreadcrumbs, FileReaderTabBar } from '@/components/codeReader/FileReaderTabBar';
import { openQuickOpenFileDialog } from '@/components/codeReader/QuickOpenFileDialog';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog } from '@/components/ui/tokens';
import { t } from '@/text';

type PreviewProps = {
    sessionId: string;
    filePath?: string;
    targetLine?: number | null;
    diffFile?: string | null;
    onClose?: () => void;
};

/** Both entry points own their controls; the chat header stays untouched. */
export function SessionPreviewContent({ sessionId, filePath, targetLine, diffFile, onClose }: PreviewProps) {
    const { theme } = useUnistyles();
    const { width: windowWidth } = useWindowDimensions();
    const [controls, setControls] = React.useState<React.ReactNode>(null);
    const reader = useSessionReaderState(sessionId);
    const canSplitLayout = windowWidth >= 900;

    // Sync external filePath/targetLine prop into the per-session multi-tab reader store.
    React.useEffect(() => {
        if (!filePath) return;
        useFileReaderStore.getState().openTab(sessionId, filePath, { line: targetLine ?? null });
    }, [sessionId, filePath, targetLine]);

    const activePath = filePath
        ? (reader.activePath && reader.tabs.includes(reader.activePath) ? reader.activePath : filePath)
        : undefined;
    const effectiveTabs = React.useMemo(() => {
        if (!activePath) return [];
        return reader.tabs.includes(activePath) ? reader.tabs : [activePath, ...reader.tabs];
    }, [activePath, reader.tabs]);

    const canBack = reader.historyIndex > 0;
    const canForward = reader.historyIndex >= 0 && reader.historyIndex < reader.history.length - 1;

    const handleBack = React.useCallback(() => {
        useFileReaderStore.getState().goBack(sessionId);
    }, [sessionId]);

    const handleForward = React.useCallback(() => {
        useFileReaderStore.getState().goForward(sessionId);
    }, [sessionId]);

    const handleOpenFile = React.useCallback((nextPath: string, nextLine?: number | null) => {
        useFileReaderStore.getState().openTab(sessionId, nextPath, { line: nextLine ?? null });
    }, [sessionId]);

    const handleOpenSplit = React.useCallback((nextPath: string, nextLine?: number | null) => {
        useFileReaderStore.getState().openSplit(sessionId, nextPath, { line: nextLine ?? null });
    }, [sessionId]);

    const handleToggleSplit = React.useCallback(() => {
        const store = useFileReaderStore.getState();
        if (reader.splitPath) {
            store.closeSplit(sessionId);
            return;
        }
        const other = effectiveTabs.find((p) => p !== activePath) ?? activePath;
        if (other) {
            store.openSplit(sessionId, other);
        }
    }, [activePath, effectiveTabs, reader.splitPath, sessionId]);

    const handleCloseTab = React.useCallback((tabPath: string) => {
        const nextActive = useFileReaderStore.getState().closeTab(sessionId, tabPath);
        if (!nextActive) {
            onClose?.();
        }
    }, [sessionId, onClose]);

    const handleQuickOpen = React.useCallback(() => {
        openQuickOpenFileDialog(sessionId, handleOpenFile);
    }, [sessionId, handleOpenFile]);

    const handleDirtyChange = React.useCallback((dirty: boolean) => {
        if (!activePath) return;
        useFileReaderStore.getState().setDirty(sessionId, activePath, dirty);
    }, [sessionId, activePath]);

    const handleCopyPath = React.useCallback(() => {
        if (!activePath) return;
        void Clipboard.setStringAsync(activePath);
        showToast(t('codeReader.copiedPath'));
    }, [activePath]);

    // Alt+Left / Alt+Right navigation history inside the file reader (web)
    React.useEffect(() => {
        if (!activePath || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
                if (event.key === 'ArrowLeft') {
                    if (useFileReaderStore.getState().goBack(sessionId)) {
                        event.preventDefault();
                    }
                } else if (event.key === 'ArrowRight') {
                    if (useFileReaderStore.getState().goForward(sessionId)) {
                        event.preventDefault();
                    }
                }
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [activePath, sessionId]);

    const jumpForActive = activePath && reader.jumpTarget?.path === activePath ? reader.jumpTarget : null;
    const splitPath = canSplitLayout && activePath ? reader.splitPath : null;
    const jumpForSplit = splitPath && reader.splitJumpTarget?.path === splitPath ? reader.splitJumpTarget : null;
    const title = activePath ? fileBaseName(activePath) : t('files.changes');

    return (
        <UtilityDialog title={title} onClose={onClose} maxWidth={splitPath ? uiDialog.splitWidth : uiDialog.workspaceWidth} testID="session-preview-dialog">
            {activePath && (
                <FileReaderTabBar
                    tabs={effectiveTabs}
                    activePath={activePath}
                    dirtyPaths={reader.dirtyPaths}
                    canBack={canBack}
                    canForward={canForward}
                    onBack={handleBack}
                    onForward={handleForward}
                    onSelectTab={(tabPath) => handleOpenFile(tabPath)}
                    onCloseTab={handleCloseTab}
                    onQuickOpen={handleQuickOpen}
                    splitActive={Boolean(splitPath)}
                    onToggleSplit={canSplitLayout ? handleToggleSplit : undefined}
                />
            )}
            <View style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 8,
                paddingHorizontal: 14,
                paddingVertical: 6,
                minHeight: 40,
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.divider,
                backgroundColor: theme.colors.surface,
            }}>
                {activePath ? (
                    <FileBreadcrumbs filePath={activePath} onCopyPath={handleCopyPath} />
                ) : (
                    <Text selectable numberOfLines={1} style={{
                        flexGrow: 1,
                        flexShrink: 1,
                        minWidth: 100,
                        fontSize: 12,
                        color: theme.colors.textSecondary,
                    }}>
                        {diffFile || title}
                    </Text>
                )}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 6, flexShrink: 1, minWidth: 0, maxWidth: '100%' }}>
                    {controls}
                </View>
            </View>
            <View style={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', backgroundColor: theme.colors.surface }}>
                {activePath ? (
                    <View style={{ flex: 1, flexDirection: splitPath ? 'row' : 'column', minWidth: 0, minHeight: 0 }}>
                        <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
                            <FileViewPanel
                                key={activePath}
                                sessionId={sessionId}
                                filePath={activePath}
                                targetLine={jumpForActive?.line ?? targetLine ?? null}
                                targetLineSeq={jumpForActive?.seq}
                                onHeaderRightSlotChange={setControls}
                                onOpenFile={handleOpenFile}
                                onOpenSplit={canSplitLayout ? handleOpenSplit : undefined}
                                onAfterAskAgent={onClose}
                                onDirtyChange={handleDirtyChange}
                            />
                        </View>
                        {splitPath && (
                            <View style={{ flex: 1, minWidth: 0, minHeight: 0, borderLeftWidth: 1, borderLeftColor: theme.colors.divider }}>
                                <View style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 8,
                                    paddingHorizontal: 10,
                                    height: 34,
                                    borderBottomWidth: 1,
                                    borderBottomColor: theme.colors.divider,
                                    backgroundColor: theme.colors.groupped.background,
                                }}>
                                    <FileBreadcrumbs filePath={splitPath} />
                                    <Pressable
                                        accessibilityRole="button"
                                        accessibilityLabel={t('codeReader.closeSplit')}
                                        onPress={() => useFileReaderStore.getState().closeSplit(sessionId)}
                                        style={{ padding: 4, borderRadius: 6 }}
                                    >
                                        <Ionicons name="close" size={14} color={theme.colors.textSecondary} />
                                    </Pressable>
                                </View>
                                <FileViewPanel
                                    key={`split:${splitPath}`}
                                    sessionId={sessionId}
                                    filePath={splitPath}
                                    targetLine={jumpForSplit?.line ?? null}
                                    targetLineSeq={jumpForSplit?.seq}
                                    onOpenFile={handleOpenSplit}
                                    onOpenSplit={handleOpenSplit}
                                    onAfterAskAgent={onClose}
                                />
                            </View>
                        )}
                    </View>
                ) : (
                    <AllFilesDiffView
                        sessionId={sessionId}
                        scrollToFile={diffFile}
                        onHeaderRightSlotChange={setControls}
                        onAfterSendComments={onClose}
                    />
                )}
            </View>
        </UtilityDialog>
    );
}

/** A native modal portal keeps even fixed chat chrome below the preview. */
export function SessionPreviewDialog(props: PreviewProps) {
    return (
        <BaseModal visible onClose={props.onClose} blurBackdrop>
            <SessionPreviewContent {...props} />
        </BaseModal>
    );
}

/** Embedded transcripts can preview files without pushing a full-page route. */
export function openSessionFileDialog(sessionId: string, filePath: string, targetLine?: number | null): boolean {
    const props = targetLine ? { sessionId, filePath, targetLine } : { sessionId, filePath };
    return !!Modal.show({ component: SessionPreviewContent, props, blurBackdrop: true });
}
