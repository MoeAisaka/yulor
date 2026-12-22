/** Direct preview and download for something viewable that one tool step wrote. */
import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { FileIcon } from '@/components/FileIcon';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useSession } from '@/sync/storage';
import { sessionReadFile } from '@/sync/ops';
import { toSessionRelativePath } from '@/utils/lmc/sessionRelativePath';
import { deliverResourceFile } from '@/utils/deliverResourceFile';
import { getCurrentLanguage, t } from '@/text';
import type { ToolCall } from '@/sync/typesMessage';
import { lmcColors } from './lmcColors';
import { showToast } from './Toast';
import { summarizeTurnDelivery } from './TurnDeliveryCard';
import { openSessionArtifact } from './toolOverlayStore';

const PREVIEWABLE = /\.(svg|html?|md|markdown|png|jpe?g|gif|webp|avif|pdf|csv|tsv|xlsx|docx|pptx)$/i;
const MAX_SHORTCUTS = 4;

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export const isPreviewArtifact = (path: string) => PREVIEWABLE.test(path);

/** Paths of the viewable files a successful tool call wrote. Source code is left to the step itself. */
export function findPreviewArtifacts(tool: Pick<ToolCall, 'name' | 'input' | 'state'>): string[] {
    if (tool.state !== 'completed') return [];
    return summarizeTurnDelivery([tool]).files.map((file) => file.path).filter(isPreviewArtifact).slice(0, MAX_SHORTCUTS);
}

async function download(sessionId: string, path: string) {
    const name = baseName(path);
    try {
        const res = await sessionReadFile(sessionId, path);
        if (res.success && res.content !== undefined) {
            await deliverResourceFile({ name, content: res.content }, 'download');
        } else {
            // Too big for one reply.
            const { readSessionFileChunks } = await import('@/utils/lmc/readSessionFileChunks');
            const chunks = await readSessionFileChunks(sessionId, path, 128 * 1024 * 1024);
            await deliverResourceFile({ name, content: chunks.join('') }, 'download');
        }
        showToast(t('lmc.files.downloaded', { name }));
    } catch {
        showToast(t('lmc.files.downloadFailed', { name }), 'error');
    }
}

export const ArtifactShortcuts = React.memo(function ArtifactShortcuts({ sessionId, paths, inset }: {
    sessionId: string;
    paths: string[];
    /** Lines the chips up with a step line that sits inside a turn timeline. */
    inset?: boolean;
}) {
    // The reader shows the path it is given; a workspace-relative one keeps the file name in view.
    const sessionRoot = useSession(sessionId)?.metadata?.path;
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const previewLabel = getCurrentLanguage().startsWith('zh') ? '预览' : 'Preview';
    return (
        <View style={[styles.row, inset && styles.rowInset]} testID="artifact-shortcuts">
            {paths.map((path) => {
                const name = baseName(path);
                return (
                    <View key={path} style={styles.chip}>
                        <Pressable
                            testID="artifact-preview"
                            accessibilityRole="button"
                            accessibilityLabel={`${previewLabel}: ${path}`}
                            onPress={() => { openSessionArtifact(toSessionRelativePath(path, sessionRoot), sessionId); }}
                            style={styles.open}
                        >
                            <FileIcon fileName={name} size={14} />
                            <Text numberOfLines={1} style={styles.name}>{name}</Text>
                            <Text style={[styles.action, { color: colors.brandInk }]}>{previewLabel}</Text>
                        </Pressable>
                        <Pressable
                            testID="artifact-download"
                            accessibilityRole="button"
                            accessibilityLabel={`${t('lmc.files.download')}: ${path}`}
                            onPress={() => { void download(sessionId, path); }}
                            style={styles.download}
                        >
                            <Ionicons name="download-outline" size={14} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>
                );
            })}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4, marginHorizontal: 8 },
    rowInset: { marginHorizontal: 30 },
    chip: {
        flexDirection: 'row', alignItems: 'center', maxWidth: '100%', minWidth: 0, borderRadius: 8,
        borderWidth: 1, borderColor: lmcColors(theme).border, backgroundColor: theme.colors.surface,
    },
    open: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minWidth: 0, minHeight: 30, paddingLeft: 9, paddingRight: 6, borderRadius: 8 },
    name: { flexShrink: 1, minWidth: 0, fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.mono() },
    action: { fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    download: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
}));
