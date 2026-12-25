/**
 * "Workers" tab of the desktop workspace stage: the sessions this one started,
 * read entirely from the local session store.
 */
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage } from '@/text';
import { useAllSessions, useSession, useSetting } from '@/sync/storage';
import type { Session } from '@/sync/storageTypes';
import { isSessionArchived } from '@/sync/sessionArchive';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { isSessionLocked, useLockedChatsStore } from '@/utils/lmc/lockedChats';
import { getSessionName } from '@/utils/sessionUtils';
import { engineKeyForSession } from '@/utils/lmc/deviceEngineGroups';
import { compareStageWorkers } from '@/utils/lmc/hubOrchestrationNodes';
import { isHubWorkerWorking } from '@/utils/lmc/hubWorkerActivity';
import { describeLmcSessionStatus, formatElapsed, type LmcSessionTone } from '@/utils/lmc/sessionStatusLine';
import { openSessionInSplitView } from '@/utils/lmc/splitPane';
import { getV280CopyB } from '@/utils/lmc/v280CopyB';
import { parseDutyPrefix, stripDutyPrefix } from './collaborationDuty';
import { SessionStatusRing } from './SessionStatusRing';
import { useWorkspaceBus } from './workspaceBusStore';
import { lmcColors } from './lmcColors';

export type StageWorkerState = 'working' | 'attention' | 'idle' | 'offline' | 'archived';

export interface StageWorker {
    sessionId: string;
    title: string;
    duty: string | null;
    engine: 'claude' | 'codex' | 'agy' | null;
    modelLabel: string;
    state: StageWorkerState;
    tone: LmcSessionTone;
    /** Running time while working, otherwise the last completed turn; null when not measured. */
    durationMs: number | null;
    /** When the session last changed; workers in the same state are listed latest first. */
    updatedAt: number;
}

/**
 * A session belongs to this hub when either side of the orchestration binding
 * says so, or when it was spawned from it (`parentSessionId`).
 */
export function collectStageWorkers(
    primary: Session | null | undefined,
    primarySessionId: string,
    sessions: readonly Session[],
    now: number = Date.now(),
): StageWorker[] {
    const orchestration = primary?.metadata?.orchestration;
    const bindings = new Map(
        orchestration?.role === 'hub' ? orchestration.workers.map((w) => [w.sessionId, w] as const) : [],
    );
    const board = orchestration?.role === 'hub' ? orchestration.board ?? [] : [];

    const workers = sessions.filter((session) => {
        if (session.id === primarySessionId || session.metadata?.isSideChat) return false;
        const own = session.metadata?.orchestration;
        return bindings.has(session.id)
            || (own?.role === 'worker' && own.hub.sessionId === primarySessionId)
            || session.metadata?.parentSessionId === primarySessionId;
    });

    return workers.map((session) => {
        const binding = bindings.get(session.id);
        const latestTask = board
            .filter((entry) => entry.counterpart === session.id)
            .sort((a, b) => b.updatedAt - a.updatedAt)[0];
        const archived = isSessionArchived(session) || !session.active;
        const lineTone = describeLmcSessionStatus(session, now).tone;
        const working = isHubWorkerWorking(session, latestTask, archived, now);
        const state: StageWorkerState = archived ? 'archived'
            : lineTone === 'attention' ? 'attention'
                : working ? 'working'
                    : session.presence === 'online' ? 'idle' : 'offline';
        const tone: LmcSessionTone = state === 'archived' ? 'offline'
            : state === 'working' ? 'working'
                : state === 'attention' ? 'attention'
                    : state === 'idle' ? 'idle' : 'offline';

        const timing = session.turnLifecycle?.timing;
        const startedAt = timing?.startedAt || (working ? session.thinkingAt || latestTask?.updatedAt : null) || null;
        const durationMs = state === 'working' || state === 'attention'
            ? (startedAt ? Math.max(0, now - startedAt) : null)
            : (timing?.startedAt && timing.endedAt && timing.endedAt >= timing.startedAt
                ? timing.endedAt - timing.startedAt
                : null);

        const name = getSessionName(session);
        const rawEngine = engineKeyForSession(session);
        const engine = rawEngine === 'claude' || rawEngine === 'codex' || rawEngine === 'agy'
            ? rawEngine
            : binding?.agent ?? null;
        const modelLabel = [
            session.modelMode || session.metadata?.modelMode || binding?.model,
            session.effortLevel || session.metadata?.effortLevel || binding?.effort,
        ].filter((value): value is string => Boolean(value && value !== 'default')).join(' · ');

        return {
            sessionId: session.id,
            title: stripDutyPrefix(name) || name,
            duty: binding?.duty?.trim() || parseDutyPrefix(name),
            engine,
            modelLabel,
            state,
            tone,
            durationMs,
            updatedAt: session.updatedAt ?? 0,
        };
    }).sort(compareStageWorkers);
}

export const HubWorkersStageTab = React.memo(function HubWorkersStageTab({ primarySessionId }: { primarySessionId: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getV280CopyB(getCurrentLanguage()).workers;
    const navigateToSession = useNavigateToSession();
    const primary = useSession(primarySessionId);
    const sessions = useAllSessions();
    const lockedSessionIds = useSetting('lockedSessionIds');
    const lockedUnlocked = useLockedChatsStore((state) => state.unlocked);
    const [tick, setTick] = React.useState(0);

    const workers = React.useMemo(
        () => collectStageWorkers(primary, primarySessionId, sessions, Date.now())
            // Locked chats stay hidden here too, so their titles do not leak.
            .filter((worker) => lockedUnlocked || !isSessionLocked(worker.sessionId, lockedSessionIds)),
        [primary, primarySessionId, sessions, tick, lockedSessionIds, lockedUnlocked],
    );

    const ticking = workers.some((worker) => worker.state === 'working' || worker.state === 'attention');
    React.useEffect(() => {
        if (!ticking) return;
        const interval = setInterval(() => setTick((value) => value + 1), 5000);
        return () => clearInterval(interval);
    }, [ticking]);

    const split = (sessionId: string) => {
        openSessionInSplitView(sessionId);
        useWorkspaceBus.getState().focusStageTab('session');
    };

    if (workers.length === 0) {
        return (
            <View style={styles.empty} testID="stage-workers-empty">
                <Ionicons name="git-network-outline" size={28} color={colors.tertiary} />
                <Text style={[styles.emptyTitle, { color: theme.colors.text }]}>{copy.emptyTitle}</Text>
                <Text style={[styles.emptyBody, { color: theme.colors.textSecondary }]}>{copy.emptyBody}</Text>
            </View>
        );
    }

    return (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.list}>
            {workers.map((worker) => {
                const duration = worker.durationMs === null ? null : formatElapsed(worker.durationMs);
                const running = worker.state === 'working' || worker.state === 'attention';
                return (
                    <View
                        key={worker.sessionId}
                        testID={`stage-worker-${worker.sessionId}`}
                        style={[styles.card, { borderColor: colors.border, backgroundColor: theme.colors.surface }]}
                    >
                        <View style={styles.titleRow}>
                            <SessionStatusRing tone={worker.tone} size={13} />
                            {worker.duty ? (
                                <View style={[styles.duty, { backgroundColor: colors.brandSoft }]}>
                                    <Text numberOfLines={1} style={[styles.dutyText, { color: colors.brandInk }]}>{worker.duty}</Text>
                                </View>
                            ) : null}
                            <Text numberOfLines={2} style={[styles.title, { color: theme.colors.text }]}>{worker.title}</Text>
                        </View>
                        <View style={styles.metaRow}>
                            {worker.engine
                                ? <ProviderIcon kind={worker.engine} size={13} />
                                : <Ionicons name="hardware-chip-outline" size={13} color={theme.colors.textSecondary} />}
                            <Text numberOfLines={1} style={[styles.meta, { color: theme.colors.textSecondary }]}>
                                {[
                                    worker.modelLabel || worker.engine,
                                    copy[worker.state],
                                    duration ? (running ? copy.running(duration) : copy.lastRun(duration)) : null,
                                ].filter(Boolean).join(' · ')}
                            </Text>
                        </View>
                        <View style={styles.actions}>
                            <Pressable
                                testID={`stage-worker-split-${worker.sessionId}`}
                                accessibilityRole="button"
                                accessibilityLabel={`${copy.split} ${worker.title}`}
                                onPress={() => split(worker.sessionId)}
                                style={({ pressed }) => [styles.action, { borderColor: colors.border, opacity: pressed ? 0.7 : 1 }]}
                            >
                                <Ionicons name="albums-outline" size={13} color={theme.colors.text} />
                                <Text style={[styles.actionText, { color: theme.colors.text }]}>{copy.split}</Text>
                            </Pressable>
                            <Pressable
                                testID={`stage-worker-open-${worker.sessionId}`}
                                accessibilityRole="button"
                                accessibilityLabel={`${copy.open} ${worker.title}`}
                                onPress={() => navigateToSession(worker.sessionId)}
                                style={({ pressed }) => [styles.action, { borderColor: colors.border, opacity: pressed ? 0.7 : 1 }]}
                            >
                                <Ionicons name="open-outline" size={13} color={theme.colors.text} />
                                <Text style={[styles.actionText, { color: theme.colors.text }]}>{copy.open}</Text>
                            </Pressable>
                        </View>
                    </View>
                );
            })}
        </ScrollView>
    );
});

const styles = StyleSheet.create(() => ({
    list: {
        padding: 12,
        gap: 8,
    },
    card: {
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
        gap: 8,
    },
    titleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    duty: {
        maxWidth: 120,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
    },
    dutyText: {
        fontSize: 11,
        ...Typography.default('semiBold'),
    },
    title: {
        flex: 1,
        minWidth: 0,
        fontSize: 13.5,
        lineHeight: 18,
        ...Typography.default('semiBold'),
    },
    metaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    meta: {
        flex: 1,
        minWidth: 0,
        fontSize: 11.5,
        lineHeight: 16,
        ...Typography.default(),
    },
    actions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        gap: 8,
    },
    action: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        minHeight: 30,
        paddingHorizontal: 10,
        borderRadius: 8,
        borderWidth: 1,
    },
    actionText: {
        fontSize: 12,
        ...Typography.default('semiBold'),
    },
    empty: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        gap: 8,
    },
    emptyTitle: {
        fontSize: 14,
        ...Typography.default('semiBold'),
    },
    emptyBody: {
        fontSize: 12.5,
        lineHeight: 18,
        textAlign: 'center',
        maxWidth: 300,
        ...Typography.default(),
    },
}));
