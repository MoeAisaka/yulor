import React from 'react';
import { View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Modal } from '@/modal';
import FilesScreen from '@/app/(app)/session/[id]/files';
import { FileViewPanel } from '@/components/FileViewPanel';
import {
    useFileReaderStore,
    useSessionReaderState,
} from '@/components/codeReader/fileReaderStore';
import { FileBreadcrumbs, FileReaderTabBar } from '@/components/codeReader/FileReaderTabBar';
import { openQuickOpenFileDialog } from '@/components/codeReader/QuickOpenFileDialog';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog } from '@/components/ui/tokens';
import { t } from '@/text';

export function SessionFilesDialog({ sessionId, onClose }: { sessionId: string; onClose?: () => void }) {
    const [viewingFile, setViewingFile] = React.useState(false);
    const [controls, setControls] = React.useState<React.ReactNode>(null);
    const { theme } = useUnistyles();
    const { width: windowWidth } = useWindowDimensions();
    const reader = useSessionReaderState(sessionId);
    const canSplitLayout = windowWidth >= 900;

    const openInTab = React.useCallback((nextPath: string, nextLine?: number | null) => {
        useFileReaderStore.getState().openTab(sessionId, nextPath, { line: nextLine ?? null });
        setViewingFile(true);
    }, [sessionId]);

    const openInSplit = React.useCallback((nextPath: string, nextLine?: number | null) => {
        useFileReaderStore.getState().openSplit(sessionId, nextPath, { line: nextLine ?? null });
        setViewingFile(true);
    }, [sessionId]);

    const handleCloseTab = React.useCallback((tabPath: string) => {
        const nextActive = useFileReaderStore.getState().closeTab(sessionId, tabPath);
        if (!nextActive) {
            setViewingFile(false);
        }
    }, [sessionId]);

    const activePath = viewingFile ? reader.activePath : null;
    const splitPath = canSplitLayout && activePath ? reader.splitPath : null;
    const jumpForActive = activePath && reader.jumpTarget?.path === activePath ? reader.jumpTarget : null;
    const jumpForSplit = splitPath && reader.splitJumpTarget?.path === splitPath ? reader.splitJumpTarget : null;
    const canBack = reader.historyIndex > 0;
    const canForward = reader.historyIndex >= 0 && reader.historyIndex < reader.history.length - 1;

    const handleToggleSplit = React.useCallback(() => {
        const store = useFileReaderStore.getState();
        if (reader.splitPath) {
            store.closeSplit(sessionId);
            return;
        }
        const other = reader.tabs.find((p) => p !== activePath) ?? activePath;
        if (other) {
            store.openSplit(sessionId, other);
        }
    }, [activePath, reader.splitPath, reader.tabs, sessionId]);

    return (
        <UtilityDialog title={t('lmc.dialogs.projectFiles')} onClose={onClose} maxWidth={splitPath ? uiDialog.splitWidth : uiDialog.workspaceWidth} testID="session-files-dialog">
            <View style={{ flex: 1, minHeight: 0, display: activePath ? 'none' : 'flex' }}>
                <FilesScreen sessionId={sessionId} onOpen={(p) => openInTab(p)} />
            </View>
            {activePath && (
                <View style={{ flex: 1, minHeight: 0 }}>
                    <FileReaderTabBar
                        tabs={reader.tabs}
                        activePath={activePath}
                        dirtyPaths={reader.dirtyPaths}
                        canBack={canBack}
                        canForward={canForward}
                        onBack={() => { useFileReaderStore.getState().goBack(sessionId); }}
                        onForward={() => { useFileReaderStore.getState().goForward(sessionId); }}
                        onSelectTab={(p) => openInTab(p)}
                        onCloseTab={handleCloseTab}
                        onQuickOpen={() => openQuickOpenFileDialog(sessionId, openInTab)}
                        splitActive={Boolean(splitPath)}
                        onToggleSplit={canSplitLayout ? handleToggleSplit : undefined}
                    />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, gap: 6, borderBottomWidth: 1, borderBottomColor: theme.colors.divider }}>
                        <Pressable
                            accessibilityRole="button"
                            style={{ borderRadius: 8, minHeight: 38, paddingHorizontal: 10, marginLeft: -10, justifyContent: 'center' }}
                            onPress={() => setViewingFile(false)}
                        >
                            <Text style={{ color: theme.colors.textLink }}>{t('lmc.dialogs.backToFiles')}</Text>
                        </Pressable>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>{controls}</View>
                    </View>
                    <View style={{ flex: 1, flexDirection: splitPath ? 'row' : 'column', minWidth: 0, minHeight: 0 }}>
                        <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
                            <FileViewPanel
                                key={activePath}
                                sessionId={sessionId}
                                filePath={activePath}
                                targetLine={jumpForActive?.line ?? null}
                                targetLineSeq={jumpForActive?.seq}
                                onHeaderRightSlotChange={setControls}
                                onOpenFile={openInTab}
                                onOpenSplit={canSplitLayout ? openInSplit : undefined}
                                onAfterAskAgent={onClose}
                                onDirtyChange={(dirty) => useFileReaderStore.getState().setDirty(sessionId, activePath, dirty)}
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
                                    onOpenFile={openInSplit}
                                    onOpenSplit={openInSplit}
                                    onAfterAskAgent={onClose}
                                />
                            </View>
                        )}
                    </View>
                </View>
            )}
        </UtilityDialog>
    );
}

export function openSessionFiles(sessionId: string) {
    Modal.show({ component: SessionFilesDialog, props: { sessionId }, blurBackdrop: true });
}
