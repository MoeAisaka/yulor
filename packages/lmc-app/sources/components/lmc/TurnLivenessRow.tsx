import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useElapsedTime } from '@/hooks/useElapsedTime';
import { useTicker } from '@/hooks/useTicker';
import { useWorkingHubWorkers } from '@/hooks/useHubWorkerActivity';
import { sessionAbort } from '@/sync/ops';
import { RECONNECTING_AFTER_MS, usePlatformStatus } from '@/sync/platformNotice';
import { visibleTranscriptMessages } from '@/sync/queuedMessageVisibility';
import { rigCanAbort } from '@/sync/rig';
import { storage, useSession, useSessionMessages, useSessionPendingCommunications } from '@/sync/storage';
import { resolveTurnLiveness, type TurnLiveness } from '@/sync/turnLiveness';
import { getV21036Copy, type V21036Copy } from '@/utils/lmc/v21036Copy';
import { lmcColors } from './lmcColors';
import { formatPillClock } from './PlatformNoticePill';
import { SessionStatusRing } from './SessionStatusRing';

export const TURN_LIVENESS_HEIGHT = 28;
/** Reserved slot height above the composer so thinking/tool/idle transitions never bounce the transcript. */
export const TURN_STATUS_SLOT_HEIGHT = 34;
/** A timer on every two-second step is flicker, not information. */
const TIMER_AFTER_SECONDS = 8;
const CONFIRM_STOP_MS = 3_000;
/** Only for what time alone changes: a lost connection, a heartbeat gone quiet. */
const RECHECK_MS = 5_000;

export function turnLivenessText(liveness: TurnLiveness, copy: V21036Copy['liveness']): string {
    const detail = liveness.detail ?? '';
    switch (liveness.stage) {
        case 'tool': return copy.runningTool(detail);
        case 'tools': return copy.runningTools(liveness.count);
        case 'waiting-result': return copy.waitingResult(detail);
        case 'workers': return copy.waitingWorkers(liveness.count);
        case 'helpers': return copy.helpers(liveness.count);
        case 'retrying': return detail ? `${copy.retrying} · ${detail}` : copy.retrying;
        case 'quiet': return copy.quiet;
        case 'waiting-you': return copy.waitingYou;
        case 'disconnected': return copy.disconnected;
        default: return copy.thinking;
    }
}

/** Owns the one-second clock, so a tick repaints these few digits and nothing else. */
const Elapsed = React.memo(function Elapsed({ since, color }: { since: number; color: string }) {
    const seconds = useElapsedTime(since);
    if (seconds < TIMER_AFTER_SECONDS) return null;
    return (
        <Text testID="turn-liveness-elapsed" importantForAccessibility="no" aria-hidden
            style={{ flexShrink: 0, fontSize: 12, lineHeight: 18, fontVariant: ['tabular-nums'], color, ...Typography.default() }}>
            {formatPillClock(seconds * 1000)}
        </Text>
    );
});

function Pulse({ liveness }: { liveness: TurnLiveness }) {
    const { theme } = useUnistyles();
    if (!liveness.animate) return <SessionStatusRing tone={liveness.stage === 'disconnected' ? 'offline' : 'idle'} size={12} />;
    if (liveness.stage === 'waiting-you') return <SessionStatusRing tone="attention" size={12} />;
    // Native has no CSS wave; the ring is the mark that moves there.
    if (Platform.OS !== 'web' || (liveness.stage !== 'thinking' && liveness.stage !== 'quiet')) return <SessionStatusRing tone="working" size={12} />;
    return (
        <View testID="chat-thinking-wave" style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {(['1', '2', '3'] as const).map((slot) => (
                <View key={slot} {...({ dataSet: { lmcWaveDot: slot } } as object)}
                    style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: theme.colors.textSecondary }} />
            ))}
        </View>
    );
}

function StopButton({ sessionId, workerIds }: { sessionId: string; workerIds: readonly string[] }) {
    const { theme } = useUnistyles();
    const [confirming, setConfirming] = React.useState(false);
    React.useEffect(() => {
        if (!confirming) return;
        const timer = setTimeout(() => setConfirming(false), CONFIRM_STOP_MS);
        return () => clearTimeout(timer);
    }, [confirming]);
    const copy = getV21036Copy().liveness;
    const label = confirming ? copy.confirmStop : copy.stop;
    return (
        <Pressable
            testID="turn-liveness-stop"
            accessibilityRole="button"
            accessibilityLabel={label}
            hitSlop={10}
            onPress={() => {
                // The one action here that can lose work, so it asks once.
                if (!confirming) { setConfirming(true); return; }
                setConfirming(false);
                const sessions = storage.getState().sessions ?? {};
                const reportErr = (error: unknown) => {
                    void import('./Toast').then((m) => m.showToast(error instanceof Error ? error.message : String(error), 'error')).catch(() => {});
                };
                void sessionAbort(sessionId).catch(reportErr);
                // Also cascade abort to active child workers bound to this Hub so stopping
                // from the inline status strip never leaves child agents running behind.
                const seen = new Set<string>([sessionId]);
                for (const workerId of workerIds) {
                    if (!workerId || seen.has(workerId)) continue;
                    seen.add(workerId);
                    if (sessions[workerId]) {
                        void sessionAbort(workerId).catch(() => {});
                    }
                }
            }}
            style={({ pressed }) => ({ height: 24, justifyContent: 'center', paddingHorizontal: 8, borderRadius: 8, backgroundColor: lmcColors(theme).subtle, opacity: pressed ? 0.7 : 1 })}
        >
            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: confirming ? theme.colors.textDestructive : theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

/** The timeline's own row already names a running tool, spins and counts; saying it twice is noise. */
const SHOWN_BY_TIMELINE: ReadonlySet<TurnLiveness['stage']> = new Set(['tool', 'tools', 'waiting-result']);

/**
 * The last line of a running turn while no tool row speaks for it: thinking,
 * waiting, retrying, quiet or cut off. It goes with the turn and leaves nothing
 * in the history.
 */
export const TurnLivenessRow = React.memo(function TurnLivenessRow({ sessionId, maxWidth }: { sessionId: string; maxWidth?: number | string }) {
    const thinking = useSession(sessionId)?.thinking === true;
    return thinking ? <RunningTurnRow sessionId={sessionId} maxWidth={maxWidth} /> : null;
});

function RunningTurnRow({ sessionId, maxWidth }: { sessionId: string; maxWidth?: number | string }) {
    const { theme } = useUnistyles();
    const session = useSession(sessionId);
    const { messages } = useSessionMessages(sessionId);
    const communications = useSessionPendingCommunications(sessionId);
    const workers = useWorkingHubWorkers(sessionId);
    const outageSince = usePlatformStatus((state) => state.outageSince);
    const now = useTicker(RECHECK_MS);
    const transcript = React.useMemo(() => visibleTranscriptMessages(messages, session?.agentState?.queue), [messages, session?.agentState?.queue]);
    if (!session) return null;
    const requests = session.agentState?.requests;
    const liveness = resolveTurnLiveness({
        session,
        messages: transcript,
        noProgress: session.agentState?.engineDiagnostics?.noProgress,
        workers,
        waitingForUser: communications.length > 0 || Boolean(requests && Object.keys(requests).length > 0),
        connected: outageSince === null || now - outageSince < RECONNECTING_AFTER_MS,
        // Read, not subscribed: a heartbeat is no reason to render.
        lastHeartbeatAt: storage.getState().sessionPresence[sessionId]?.receivedAt,
        now,
    });
    if (!liveness || SHOWN_BY_TIMELINE.has(liveness.stage)) return null;
    const text = turnLivenessText(liveness, getV21036Copy().liveness);
    const canStop = liveness.canStop && rigCanAbort(session.metadata) && (!session.shared || Boolean(session.accessActions?.includes('stop')));
    return (
        <View testID="turn-liveness-row" style={{ alignSelf: 'center', width: '100%', maxWidth: maxWidth as number | undefined, minHeight: TURN_LIVENESS_HEIGHT, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Pulse liveness={liveness} />
            {/* The timer sits outside, so a change of stage is announced and a tick is not. */}
            <View accessibilityLiveRegion="polite" style={{ flexShrink: 1, minWidth: 0 }}>
                <Text testID="turn-liveness-text" numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>{text}</Text>
            </View>
            {liveness.since !== null && <Elapsed since={liveness.since} color={theme.colors.textSecondary} />}
            {canStop && (
                <StopButton
                    sessionId={sessionId}
                    workerIds={[
                        ...workers.map((w) => w.sessionId),
                        ...(session.metadata?.orchestration?.role === 'hub'
                            ? session.metadata.orchestration.workers
                                .filter((b) => {
                                    const ws = storage.getState().sessions?.[b.sessionId];
                                    return Boolean(ws?.active && ws?.thinking);
                                })
                                .map((b) => b.sessionId)
                            : []),
                    ]}
                />
            )}
        </View>
    );
}
