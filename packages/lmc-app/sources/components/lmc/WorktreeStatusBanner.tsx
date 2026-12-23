import * as React from 'react';
import { View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
    cleanupSessionWorktree,
    fetchWorktreeStatus,
    mergeSessionWorktree,
    type WorktreeStatusSnapshot,
} from '@/sync/workspaceFeatures';
import { t } from '@/text';
import { lmcColors } from './lmcColors';
import { useReportTopNotice } from './topNoticeReport';
import { showToast } from './Toast';

const styles = StyleSheet.create((theme) => ({
    bar: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
        maxWidth: '100%',
        minWidth: 0,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
    },
    text: { flex: 1, flexShrink: 1, minWidth: 0, fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.default('semiBold') },
    sub: { fontSize: 12, color: theme.colors.textSecondary, ...Typography.mono() },
    btn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 7,
        borderWidth: 1,
    },
    btnText: { fontSize: 12, ...Typography.default('semiBold') },
}));

export const WorktreeStatusBanner = React.memo(function WorktreeStatusBanner(props: {
    sessionId: string;
    active: boolean;
    path?: string;
    shared?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [status, setStatus] = React.useState<WorktreeStatusSnapshot | null>(null);
    const [busy, setBusy] = React.useState<'merge' | 'cleanup' | null>(null);

    const refresh = React.useCallback(async (force = false) => {
        if (!props.active || props.shared || !props.path) {
            setStatus(null);
            return;
        }
        const snap = await fetchWorktreeStatus(props.sessionId, force ? { force: true } : undefined);
        setStatus(snap?.isWorktree ? snap : null);
    }, [props.active, props.shared, props.path, props.sessionId]);

    React.useEffect(() => {
        void refresh();
    }, [refresh]);

    useReportTopNotice(Boolean(status?.isWorktree));
    if (!status?.isWorktree) return null;

    const handleMerge = () => {
        Modal.alert(
            t('lmc.workspace.worktreeMergeTitle'),
            t('lmc.workspace.worktreeMergeConfirm', {
                branch: status.branch || 'HEAD',
                target: status.mainBranch || 'main',
            }),
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: t('lmc.workspace.worktreeMergeAction'),
                    onPress: () => {
                        void (async () => {
                            setBusy('merge');
                            try {
                                const res = await mergeSessionWorktree(props.sessionId, 'merge');
                                if (!res.ok) {
                                    showToast(res.error || t('common.error'), 'error');
                                } else {
                                    showToast(t('lmc.workspace.worktreeMergedToast', { branch: status.branch || '' }), 'info');
                                    await refresh(true);
                                }
                            } finally {
                                setBusy(null);
                            }
                        })();
                    },
                },
            ],
        );
    };

    const handleCleanup = () => {
        Modal.alert(
            t('lmc.workspace.worktreeCleanupTitle'),
            t('lmc.workspace.worktreeCleanupConfirm', { branch: status.branch || '' }),
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: t('lmc.workspace.worktreeCleanupAction'),
                    style: 'destructive',
                    onPress: () => {
                        void (async () => {
                            setBusy('cleanup');
                            try {
                                const res = await cleanupSessionWorktree(props.sessionId, { delete_branch: true });
                                if (!res.ok) {
                                    showToast(res.error || t('common.error'), 'error');
                                } else {
                                    showToast(t('lmc.workspace.worktreeCleanedToast'), 'info');
                                    setStatus(null);
                                }
                            } finally {
                                setBusy(null);
                            }
                        })();
                    },
                },
            ],
        );
    };

    const details = [
        status.ahead ? `+${status.ahead}` : null,
        status.dirtyCount ? `${status.dirtyCount} dirty` : null,
    ].filter(Boolean).join(' · ');

    return (
        <View style={styles.bar} testID="worktree-status-banner">
            <Ionicons name="git-branch-outline" size={14} color={colors.brandInk} />
            <Text numberOfLines={1} style={styles.text}>
                {status.branch}
                {details ? <Text style={styles.sub}>{`  ${details}`}</Text> : null}
            </Text>
            <Pressable
                accessibilityRole="button"
                disabled={Boolean(busy)}
                onPress={handleMerge}
                style={[styles.btn, { borderColor: colors.brandInk, backgroundColor: theme.colors.surface }]}
                testID="worktree-merge-button"
            >
                <BusySlot busy={busy === 'merge'} color={colors.brandInk}><Text style={[styles.btnText, { color: colors.brandInk }]}>{t('lmc.workspace.worktreeMergeAction')}</Text></BusySlot>
            </Pressable>
            <Pressable
                accessibilityRole="button"
                disabled={Boolean(busy)}
                onPress={handleCleanup}
                style={[styles.btn, { borderColor: colors.border, backgroundColor: theme.colors.surface }]}
                testID="worktree-cleanup-button"
            >
                <BusySlot busy={busy === 'cleanup'} color={theme.colors.textSecondary}><Text style={[styles.btnText, { color: theme.colors.textSecondary }]}>{t('lmc.workspace.worktreeCleanupAction')}</Text></BusySlot>
            </Pressable>
        </View>
    );
});
