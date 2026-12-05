import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useAllSessions, useSession } from '@/sync/storage';
import type { Session } from '@/sync/storageTypes';
import { isSessionArchived } from '@/sync/sessionArchive';
import { sessionAbort } from '@/sync/ops';
import { getSessionName } from '@/utils/sessionUtils';
import { engineKeyForSession } from '@/utils/lmc/deviceEngineGroups';
import { isChineseLanguage } from '@/text';
import { UtilityDialog } from './UtilityDialog';
import { showToast } from './Toast';
import { lmcColors } from './lmcColors';

interface WorkerRowModel {
    sessionId: string;
    label: string;
    engine: 'claude' | 'codex' | 'agy' | null;
    modelLabel: string;
    state: 'working' | 'idle' | 'archived';
    lastTaskTitle?: string;
    lastTaskState?: string;
}

export function isHubWorkerWorking(
    session: Pick<Session, 'thinking' | 'presence'> | undefined,
    latestTask: { state?: string; updatedAt: number } | undefined,
    archived: boolean,
    now: number = Date.now(),
): boolean {
    return !archived && (
        Boolean(session?.thinking)
        || (latestTask?.state === 'dispatched' && now - latestTask.updatedAt < 10 * 60_000 && Boolean(session?.presence === 'online'))
    );
}

function useHubWorkersSummary(hubSessionId: string): { workers: WorkerRowModel[]; workingCount: number } {
    const hub = useSession(hubSessionId);
    const allSessions = useAllSessions();

    return React.useMemo(() => {
        const orchestration = hub?.metadata?.orchestration;
        if (orchestration?.role !== 'hub' || !orchestration.workers.length) {
            return { workers: [], workingCount: 0 };
        }
        const byId = new Map(allSessions.map((s) => [s.id, s]));
        const board = orchestration.board ?? [];
        const now = Date.now();
        const rows: WorkerRowModel[] = orchestration.workers.map((binding) => {
            const session = byId.get(binding.sessionId);
            const workerTasks = board
                .filter((entry) => entry.counterpart === binding.sessionId)
                .sort((a, b) => b.updatedAt - a.updatedAt);
            const latestTask = workerTasks[0];
            const archived = !session || isSessionArchived(session) || !session.active;
            const working = isHubWorkerWorking(session, latestTask, archived, now);
            const state: WorkerRowModel['state'] = working ? 'working' : archived ? 'archived' : 'idle';
            const rawEngine = session ? engineKeyForSession(session) : (binding.agent ?? 'other');
            const engine = rawEngine === 'claude' || rawEngine === 'codex' || rawEngine === 'agy' ? rawEngine : null;
            const label = session ? getSessionName(session) : (binding.title || (binding.duty ? `【${binding.duty}】` : binding.sessionId.slice(0, 8)));
            const modelParts = [
                session?.metadata?.modelMode || binding.model,
                session?.metadata?.effortLevel || binding.effort,
            ].filter((v): v is string => Boolean(v && v !== 'default'));
            return {
                sessionId: binding.sessionId,
                label,
                engine,
                modelLabel: modelParts.join(' · '),
                state,
                lastTaskTitle: latestTask?.title,
                lastTaskState: latestTask?.state,
            };
        });
        // Working first, then idle online, then archived reusable (newest first).
        const rank = (s: WorkerRowModel['state']) => (s === 'working' ? 0 : s === 'idle' ? 1 : 2);
        rows.sort((a, b) => rank(a.state) - rank(b.state));
        return {
            workers: rows,
            workingCount: rows.filter((r) => r.state === 'working').length,
        };
    }, [allSessions, hub]);
}

const HubWorkersDialog = React.memo(function HubWorkersDialog({
    hubSessionId,
    onClose,
}: {
    hubSessionId: string;
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const isZh = isChineseLanguage();
    const { workers, workingCount } = useHubWorkersSummary(hubSessionId);
    const [stoppingIds, setStoppingIds] = React.useState<Record<string, boolean>>({});

    const handleStop = async (workerId: string) => {
        if (stoppingIds[workerId]) return;
        setStoppingIds((prev) => ({ ...prev, [workerId]: true }));
        try {
            await sessionAbort(workerId);
            showToast(isZh ? '已向执行节点发送停止指令' : 'Stop signal sent to worker', 'info');
        } catch {
            showToast(isZh ? '发送停止指令失败' : 'Failed to stop worker', 'error');
        } finally {
            setStoppingIds((prev) => ({ ...prev, [workerId]: false }));
        }
    };

    return (
        <UtilityDialog
            title={isZh ? `本会话执行节点 (${workers.length})` : `Session Workers (${workers.length})`}
            onClose={onClose}
            maxWidth={500}
            fitContent
        >
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={styles.dialogBody}>
                <Text style={[styles.dialogHint, { color: theme.colors.textSecondary }]}>
                    {isZh
                        ? (workingCount > 0
                            ? `当前有 ${workingCount} 个执行节点正在工作；完成后将自动归档释放内存，下次同职责任务自动唤醒复用。`
                            : '执行节点在任务完成后会自动归档释放内存，下次同职责任务将优先唤醒复用并保留上下文。')
                        : (workingCount > 0
                            ? `${workingCount} worker${workingCount === 1 ? '' : 's'} active now. Completed workers auto-archive to free RAM and wake on reuse.`
                            : 'Workers auto-archive after completion to free host RAM and wake automatically when reused.')}
                </Text>
                <View style={[styles.workerList, { borderColor: theme.colors.divider }]}>
                    {workers.map((worker, idx) => {
                        const pillBg = worker.state === 'working'
                            ? (theme.dark ? 'rgba(0,96,240,0.22)' : 'rgba(0,96,240,0.10)')
                            : worker.state === 'idle'
                                ? (theme.dark ? 'rgba(34,197,94,0.16)' : 'rgba(22,163,74,0.09)')
                                : (theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)');
                        const pillFg = worker.state === 'working'
                            ? colors.brandInk
                            : worker.state === 'idle'
                                ? (theme.dark ? '#4ADE80' : '#15803D')
                                : theme.colors.textSecondary;
                        const statusText = worker.state === 'working'
                            ? (isZh ? '工作中' : 'Working')
                            : worker.state === 'idle'
                                ? (isZh ? '在线空闲' : 'Idle')
                                : (isZh ? '已归档 · 可唤醒' : 'Archived · Reusable');
                        return (
                            <View
                                key={worker.sessionId}
                                style={[styles.workerRow, idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.divider }]}
                            >
                                <View style={styles.workerIcon}>
                                    {worker.engine
                                        ? <ProviderIcon kind={worker.engine} size={16} />
                                        : <Ionicons name="hardware-chip-outline" size={16} color={theme.colors.textSecondary} />}
                                </View>
                                <View style={styles.workerInfo}>
                                    <Text numberOfLines={1} style={[styles.workerName, { color: theme.colors.text }]}>
                                        {worker.label}
                                    </Text>
                                    {!!worker.modelLabel && (
                                        <Text numberOfLines={1} style={[styles.workerSub, { color: theme.colors.textSecondary }]}>
                                            {worker.modelLabel}
                                        </Text>
                                    )}
                                    {!!worker.lastTaskTitle && (
                                        <Text numberOfLines={1} style={[styles.workerSub, { color: colors.tertiary }]}>
                                            {worker.lastTaskTitle}
                                        </Text>
                                    )}
                                </View>
                                <View style={styles.workerRight}>
                                    <View style={[styles.statusBadge, { backgroundColor: pillBg }]}>
                                        <Text style={[styles.statusBadgeText, { color: pillFg }]}>{statusText}</Text>
                                    </View>
                                    {worker.state === 'working' && (
                                        <Pressable
                                            accessibilityRole="button"
                                            disabled={Boolean(stoppingIds[worker.sessionId])}
                                            onPress={() => { void handleStop(worker.sessionId); }}
                                            style={({ pressed }) => [
                                                styles.stopBtn,
                                                {
                                                    borderColor: theme.dark ? 'rgba(248,113,113,0.4)' : 'rgba(220,38,38,0.28)',
                                                    backgroundColor: theme.dark ? 'rgba(239,68,68,0.14)' : 'rgba(239,68,68,0.06)',
                                                    opacity: stoppingIds[worker.sessionId] ? 0.45 : pressed ? 0.72 : 1,
                                                },
                                            ]}
                                        >
                                            <Ionicons name="stop-circle-outline" size={13} color={theme.colors.textDestructive} />
                                            <Text style={[styles.stopBtnText, { color: theme.colors.textDestructive }]}>
                                                {isZh ? '停止' : 'Stop'}
                                            </Text>
                                        </Pressable>
                                    )}
                                </View>
                            </View>
                        );
                    })}
                </View>
            </ScrollView>
        </UtilityDialog>
    );
});

export const HubWorkersHeaderPill = React.memo(function HubWorkersHeaderPill({ sessionId }: { sessionId: string }) {
    const { theme } = useUnistyles();
    const isZh = isChineseLanguage();
    const { workers, workingCount } = useHubWorkersSummary(sessionId);

    if (workers.length === 0) return null;

    const tooltip = isZh
        ? `${workingCount} 个执行节点工作中 · 共 ${workers.length} 个`
        : `${workingCount} worker${workingCount === 1 ? '' : 's'} working · ${workers.length} total`;

    return (
        <Pressable
            testID="hub-workers-header-pill"
            accessibilityRole="button"
            accessibilityLabel={tooltip}
            {...(Platform.OS === 'web' ? ({ title: tooltip } as any) : {})}
            onPress={() => {
                Modal.show({
                    component: HubWorkersDialog,
                    props: { hubSessionId: sessionId },
                    blurBackdrop: true,
                    animateExit: true,
                });
            }}
            style={({ pressed }) => [
                styles.headerButton,
                { opacity: pressed ? 0.55 : 1 },
            ]}
        >
            <Ionicons
                name="layers-outline"
                size={19}
                color={workingCount > 0 ? theme.colors.radio.active : theme.colors.header.tint}
            />
            {workingCount > 0 && (
                <View
                    testID="hub-workers-active-dot"
                    pointerEvents="none"
                    style={[
                        styles.cornerDot,
                        {
                            backgroundColor: theme.colors.radio.active,
                            borderColor: theme.colors.surface,
                        },
                    ]}
                />
            )}
        </Pressable>
    );
});

const styles = StyleSheet.create(() => ({
    headerButton: {
        width: 36,
        height: 36,
        borderRadius: 10,
        backgroundColor: 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
    },
    cornerDot: {
        position: 'absolute',
        top: 6,
        right: 6,
        width: 7,
        height: 7,
        borderRadius: 3.5,
        borderWidth: 1.5,
    },
    dialogBody: {
        padding: 16,
        gap: 12,
    },
    dialogHint: {
        fontSize: 12.5,
        lineHeight: 18,
        ...Typography.default(),
    },
    workerList: {
        borderRadius: 12,
        borderWidth: StyleSheet.hairlineWidth,
        overflow: 'hidden',
    },
    workerRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 11,
    },
    workerIcon: {
        width: 28,
        height: 28,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
    workerInfo: {
        flex: 1,
        minWidth: 0,
        gap: 2,
    },
    workerName: {
        fontSize: 13.5,
        lineHeight: 18,
        ...Typography.default('semiBold'),
    },
    workerSub: {
        fontSize: 11.5,
        lineHeight: 16,
        ...Typography.default(),
    },
    workerRight: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        flexShrink: 0,
    },
    statusBadge: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
    },
    statusBadgeText: {
        fontSize: 11,
        lineHeight: 15,
        ...Typography.default('semiBold'),
    },
    stopBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 8,
        borderWidth: 1,
    },
    stopBtnText: {
        fontSize: 11.5,
        lineHeight: 15,
        ...Typography.default('semiBold'),
    },
}));
