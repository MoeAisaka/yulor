import * as React from 'react';
import { Platform, ActivityIndicator, ScrollView, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { dialogButtonTokens } from '@/modal/components/dialogAppearance';
import { t } from '@/text';
import {
    createSessionCheckpoint,
    diffSessionCheckpoint,
    listSessionCheckpoints,
    restoreSessionCheckpoint,
    type WorkspaceCheckpointSummary,
} from '@/sync/workspaceFeatures';
import { storage } from '@/sync/storage';
import { getGitStatusFiles } from '@/sync/gitStatusFiles';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog, uiStableGutter } from '@/components/ui/tokens';
import { lmcColors } from './lmcColors';

function formatStamp(ms: number): string {
    try {
        return new Date(ms).toLocaleString(undefined, {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
        });
    } catch {
        return String(ms);
    }
}

export const CheckpointsDialog = React.memo(function CheckpointsDialog({
    sessionId,
    onRestored,
    onClose,
}: {
    sessionId: string;
    onRestored?: () => void;
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const btnTokens = dialogButtonTokens(theme);
    const [checkpoints, setCheckpoints] = React.useState<WorkspaceCheckpointSummary[]>([]);
    const [loading, setLoading] = React.useState(true);
    const [busyId, setBusyId] = React.useState<string | null>(null);
    const [creating, setCreating] = React.useState(false);
    const [label, setLabel] = React.useState('');
    const [notice, setNotice] = React.useState<{ text: string; isError?: boolean } | null>(null);
    const [expandedDiffId, setExpandedDiffId] = React.useState<string | null>(null);
    const [diffCache, setDiffCache] = React.useState<Record<string, { loading: boolean; stat?: string; diff?: string; error?: string }>>({});

    const refresh = React.useCallback(async () => {
        setLoading(true);
        const res = await listSessionCheckpoints(sessionId, 30);
        if (res.ok) {
            setCheckpoints(res.checkpoints);
        } else if (res.error) {
            setNotice({ text: res.error, isError: true });
        }
        setLoading(false);
    }, [sessionId]);

    React.useEffect(() => {
        void refresh();
    }, [refresh]);

    const handleCreate = React.useCallback(async () => {
        if (creating) return;
        setCreating(true);
        setNotice(null);
        const res = await createSessionCheckpoint(sessionId, label.trim() || undefined);
        setCreating(false);
        if (!res.ok) {
            setNotice({ text: res.error || 'Failed to create checkpoint', isError: true });
            return;
        }
        setLabel('');
        await refresh();
    }, [creating, label, refresh, sessionId]);

    const handleToggleDiff = React.useCallback(async (id: string) => {
        if (expandedDiffId === id) {
            setExpandedDiffId(null);
            return;
        }
        setExpandedDiffId(id);
        setDiffCache((prev) => ({ ...prev, [id]: { loading: true } }));
        const res = await diffSessionCheckpoint(sessionId, id, 16_000);
        setDiffCache((prev) => ({
            ...prev,
            [id]: {
                loading: false,
                stat: res.stat,
                diff: res.diff,
                error: res.ok ? undefined : (res.error || 'Failed to load diff'),
            },
        }));
    }, [expandedDiffId, sessionId]);

    const handleRestore = React.useCallback(async (cp: WorkspaceCheckpointSummary) => {
        const confirmed = await Modal.confirm(
            t('lmc.workspace.checkpointsRestoreTitle'),
            t('lmc.workspace.checkpointsRestoreBody', { label: cp.label }),
            {
                confirmText: t('lmc.workspace.checkpointsRestore'),
                cancelText: t('common.cancel'),
                destructive: true,
            },
        );
        if (!confirmed) return;
        setBusyId(cp.id);
        setNotice(null);
        const res = await restoreSessionCheckpoint(sessionId, cp.id, true);
        setBusyId(null);
        if (!res.ok) {
            setNotice({ text: res.error || 'Restore failed', isError: true });
            return;
        }
        setNotice({
            text: t('lmc.workspace.checkpointsRestoredNotice', { count: res.restoredFiles ?? 0 }),
        });
        setExpandedDiffId(null);
        // Refresh git status cache so Diff view immediately reflects rewound files
        const pathKey = storage.getState().getSessionPathKey(sessionId);
        if (pathKey) {
            getGitStatusFiles(sessionId)
                .then((files) => storage.getState().applyGitStatusFiles(pathKey, files))
                .catch(() => {});
        }
        onRestored?.();
        await refresh();
    }, [onRestored, refresh, sessionId]);

    return (
        <UtilityDialog
            title={t('lmc.workspace.checkpointsTitle')}
            onClose={onClose}
            maxWidth={uiDialog.compactWidth}
            testID="checkpoints-dialog"
        >
            <View style={{ flex: 1, minHeight: 0, padding: 14, gap: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <TextInput
                        value={label}
                        onChangeText={setLabel}
                        placeholder={t('lmc.workspace.checkpointsLabelPlaceholder')}
                        placeholderTextColor={theme.colors.textSecondary}
                        onSubmitEditing={handleCreate}
                        style={{
                            flex: 1,
                            minWidth: 0,
                            height: 36,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: theme.colors.divider,
                            backgroundColor: theme.colors.surfaceHigh,
                            color: theme.colors.text,
                            paddingHorizontal: 11,
                            fontSize: 13,
                            ...Typography.default(),
                        }}
                    />
                    <Pressable
                        testID="checkpoint-create-button"
                        onPress={handleCreate}
                        disabled={creating}
                        style={({ pressed }) => [
                            btnTokens.baseButton,
                            btnTokens.primaryButton,
                            {
                                height: 36,
                                paddingHorizontal: 14,
                                borderRadius: 10,
                                opacity: creating ? 0.6 : pressed ? 0.8 : 1,
                            },
                        ]}
                    >
                        <Text numberOfLines={1} style={[btnTokens.text, { fontSize: 13 }]}>
                            {t('lmc.workspace.checkpointsCreate')}
                        </Text>
                    </Pressable>
                </View>

                {notice && (
                    <View
                        style={{
                            paddingHorizontal: 11,
                            paddingVertical: 8,
                            borderRadius: 9,
                            backgroundColor: notice.isError ? 'rgba(220, 38, 38, 0.12)' : 'rgba(22, 163, 74, 0.12)',
                            borderWidth: 1,
                            borderColor: notice.isError ? 'rgba(220, 38, 38, 0.35)' : 'rgba(22, 163, 74, 0.35)',
                        }}
                    >
                        <Text style={{ ...Typography.default(), fontSize: 12.5, color: notice.isError ? '#DC2626' : '#16A34A' }}>
                            {notice.text}
                        </Text>
                    </View>
                )}

                {loading ? (
                    <View style={{ paddingVertical: 28, alignItems: 'center' }}>
                        <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                    </View>
                ) : checkpoints.length === 0 ? (
                    <View style={{ paddingVertical: 28, alignItems: 'center', gap: 6 }}>
                        <Ionicons name="git-commit-outline" size={26} color={theme.colors.textSecondary} />
                        <Text style={{ ...Typography.default(), fontSize: 13, color: theme.colors.textSecondary }}>
                            {t('lmc.workspace.checkpointsEmpty')}
                        </Text>
                    </View>
                ) : (
                    <ScrollView style={[{ flex: 1, minHeight: 0 }, Platform.OS === 'web' && uiStableGutter]} contentContainerStyle={{ gap: 8, paddingBottom: 6 }}>
                        {checkpoints.map((cp) => {
                            const isExpanded = expandedDiffId === cp.id;
                            const diffEntry = diffCache[cp.id];
                            const isBusy = busyId === cp.id;
                            return (
                                <View
                                    key={cp.id}
                                    testID={`checkpoint-row-${cp.id}`}
                                    style={{
                                        borderRadius: 11,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                        backgroundColor: theme.colors.surfaceHigh,
                                        padding: 11,
                                        gap: 8,
                                    }}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                <Text style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: theme.colors.text }}>
                                                    {cp.label}
                                                </Text>
                                                {cp.autoBackup && (
                                                    <View style={{ paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 999, backgroundColor: `${colors.brand}1C` }}>
                                                        <Text style={{ ...Typography.default('semiBold'), fontSize: 10.5, color: colors.brand }}>
                                                            {t('lmc.workspace.checkpointsAutoBackupTag')}
                                                        </Text>
                                                    </View>
                                                )}
                                                <Text style={{ ...Typography.mono(), fontSize: 11, color: theme.colors.textSecondary }}>
                                                    {cp.mode.toUpperCase()} · {cp.fileCount} files
                                                </Text>
                                            </View>
                                            <Text style={{ ...Typography.mono(), fontSize: 11, color: theme.colors.textSecondary }}>
                                                {formatStamp(cp.createdAt)}{cp.branch ? ` · ${cp.branch}` : ''}{cp.headSha ? ` @ ${cp.headSha.slice(0, 7)}` : ''}
                                            </Text>
                                            {cp.reason ? (
                                                <Text style={{ ...Typography.default(), fontSize: 12, color: theme.colors.textSecondary }}>
                                                    {cp.reason}
                                                </Text>
                                            ) : null}
                                        </View>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                            <Pressable
                                                onPress={() => handleToggleDiff(cp.id)}
                                                style={({ pressed }) => ({
                                                    paddingHorizontal: 10,
                                                    paddingVertical: 6,
                                                    borderRadius: 8,
                                                    borderWidth: 1,
                                                    borderColor: theme.colors.divider,
                                                    backgroundColor: theme.colors.surface,
                                                    opacity: pressed ? 0.7 : 1,
                                                })}
                                            >
                                                <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 12, color: theme.colors.text }}>
                                                    {isExpanded ? t('lmc.workspace.checkpointsDiffHide') : t('lmc.workspace.checkpointsDiffShow')}
                                                </Text>
                                            </Pressable>
                                            <Pressable
                                                onPress={() => handleRestore(cp)}
                                                disabled={isBusy}
                                                style={({ pressed }) => [
                                                    btnTokens.baseButton,
                                                    btnTokens.cancelButton,
                                                    {
                                                        paddingHorizontal: 11,
                                                        paddingVertical: 6,
                                                        borderRadius: 8,
                                                        opacity: isBusy ? 0.6 : pressed ? 0.8 : 1,
                                                    },
                                                ]}
                                            >
                                                <Text numberOfLines={1} style={[btnTokens.text, { fontSize: 12 }]}>
                                                    {t('lmc.workspace.checkpointsRestore')}
                                                </Text>
                                            </Pressable>
                                        </View>
                                    </View>

                                    {isExpanded && (
                                        <View
                                            style={{
                                                borderRadius: 8,
                                                borderWidth: 1,
                                                borderColor: theme.colors.divider,
                                                backgroundColor: theme.colors.surface,
                                                padding: 10,
                                                gap: 6,
                                            }}
                                        >
                                            {diffEntry?.loading ? (
                                                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                                            ) : diffEntry?.error ? (
                                                <Text style={{ ...Typography.default(), fontSize: 12, color: '#DC2626' }}>
                                                    {diffEntry.error}
                                                </Text>
                                            ) : (
                                                <>
                                                    {diffEntry?.stat ? (
                                                        <Text style={{ ...Typography.mono('semiBold'), fontSize: 11.5, color: theme.colors.text }}>
                                                            {diffEntry.stat}
                                                        </Text>
                                                    ) : null}
                                                    <ScrollView style={{ maxHeight: 200 }} horizontal>
                                                        <Text style={{ ...Typography.mono(), fontSize: 11.5, color: theme.colors.textSecondary }}>
                                                            {diffEntry?.diff?.trim() || t('files.noChanges')}
                                                        </Text>
                                                    </ScrollView>
                                                </>
                                            )}
                                        </View>
                                    )}
                                </View>
                            );
                        })}
                    </ScrollView>
                )}
            </View>
        </UtilityDialog>
    );
});

export function openCheckpointsDialog(sessionId: string, onRestored?: () => void) {
    Modal.show({
        component: CheckpointsDialog,
        props: { sessionId, onRestored },
        blurBackdrop: true,
    });
}
