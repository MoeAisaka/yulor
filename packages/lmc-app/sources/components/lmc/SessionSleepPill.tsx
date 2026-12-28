import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useTicker } from '@/hooks/useTicker';
import { useKnownSessionMission } from '@/sync/missionsStore';
import { useSession, useSetting } from '@/sync/storage';
import { getDateLocale, t } from '@/text';
import { formatSleepDuration, formatWakeClock, resolveSessionSleep, sleepSeconds, type SessionSleep } from '@/utils/lmc/sessionSleep';
import { quietPillTones } from './quietPill';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';

/** Only for what time alone changes: a routine coming near, a wakeup that never came. */
const RECHECK_MS = 5_000;

const REASON_KEYS = {
    timer: 'lmc.sleep.reasonTimer',
    wakeup: 'lmc.sleep.reasonWakeup',
    cron: 'lmc.sleep.reasonCron',
    schedule: 'lmc.sleep.reasonSchedule',
    quota: 'lmc.sleep.reasonQuota',
    routine: 'lmc.sleep.reasonRoutine',
} as const satisfies Record<SessionSleep['reason'], string>;

/** Owns the one-second clock, so a tick repaints these few digits and nothing else. It rests while the page is hidden. */
const SleepClock = React.memo(function SleepClock({ startedAt, wakeAt, color }: { startedAt: number | null; wakeAt: number | null; color: string }) {
    const now = useTicker(1000);
    const seconds = sleepSeconds({ startedAt, wakeAt }, now);
    if (seconds === null) return null;
    const units = { day: t('lmc.sleep.unitDay'), hour: t('lmc.sleep.unitHour'), minute: t('lmc.sleep.unitMinute'), second: t('lmc.sleep.unitSecond') };
    return (
        <Text testID="session-sleep-clock" numberOfLines={1} importantForAccessibility="no" aria-hidden
            style={{ flexShrink: 0, fontSize: 13, lineHeight: 20, fontVariant: ['tabular-nums'], color, ...Typography.default() }}>
            {formatSleepDuration(seconds, units)}
        </Text>
    );
});

/**
 * The last line of a chat that is quiet on purpose: what it waits for and how long. It steps aside
 * the moment a turn runs, whose own line stands in the same place.
 */
export const SessionSleepPill = React.memo(function SessionSleepPill({ sessionId, maxWidth }: { sessionId: string; maxWidth?: number | string }) {
    const running = useSession(sessionId)?.thinking === true;
    return running ? null : <QuietSessionPill key={sessionId} sessionId={sessionId} maxWidth={maxWidth} />;
});

function QuietSessionPill({ sessionId, maxWidth }: { sessionId: string; maxWidth?: number | string }) {
    const session = useSession(sessionId);
    const mission = useKnownSessionMission(sessionId);
    const allRoutines = useSetting('scheduledRoutines');
    const routines = React.useMemo(() => (allRoutines ?? []).filter((routine) => routine.enabled && routine.sessionId === sessionId), [allRoutines, sessionId]);
    const sleepState = session?.agentState?.sleepState;
    // An ordinary chat has nothing that time could change, and so no timer.
    const now = useTicker(sleepState || mission || routines.length > 0 ? RECHECK_MS : null);
    if (!session) return null;
    // `now` stands still between ticks; a state that arrived in the meantime is judged by the real time.
    const sleep = resolveSessionSleep({ sessionId, thinking: false, active: session.active, sleepState, mission, routines, now: Math.max(now, Date.now()) });
    return sleep ? <SleepCapsule sleep={sleep} linked={!session.shared} maxWidth={maxWidth} /> : null;
}

function SleepCapsule({ sleep, linked, maxWidth }: { sleep: SessionSleep; linked: boolean; maxWidth?: number | string }) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const tones = quietPillTones(theme);
    const when = sleep.wakeAt !== null
        ? t('lmc.sleep.wakesAt', { time: formatWakeClock(sleep.wakeAt, Date.now(), getDateLocale()) })
        : sleep.startedAt !== null ? t('lmc.sleep.since', { time: formatWakeClock(sleep.startedAt, Date.now(), getDateLocale()) }) : null;
    const reason = t(REASON_KEYS[sleep.reason]);
    const small = { fontSize: 12, lineHeight: 19, color: tones.mute, ...Typography.default() } as const;
    const follow = () => {
        // Loaded on demand: the hub is a large dialog that a chat rarely opens from here.
        void import('./ScheduledRoutinesDialog').then((hub) => (sleep.missionId ? hub.openMissionsDashboard(sleep.missionId) : hub.openScheduledRoutines()));
    };
    return (
        <View testID="session-sleep" style={{ alignSelf: 'center', width: '100%', maxWidth: maxWidth as number | undefined, paddingHorizontal: 16, paddingVertical: 1, alignItems: 'flex-start' }}>
            <Pressable
                testID="session-sleep-pill"
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                aria-expanded={open}
                accessibilityLabel={[t('lmc.sleep.label'), when ?? reason].join(', ')}
                hitSlop={{ top: 6, bottom: 6 }}
                onPress={() => setOpen((current) => !current)}
                style={({ pressed }) => ({ maxWidth: '100%', height: 32, borderRadius: 16, borderWidth: 1, borderColor: tones.line, backgroundColor: tones.fill, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 7, opacity: pressed ? 0.75 : 1 })}
            >
                <Ionicons name="infinite-outline" size={17} color={tones.mute} />
                <Text testID="session-sleep-label" numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 20, color: tones.ink, ...Typography.default() }}>{t('lmc.sleep.label')}</Text>
                <SleepClock startedAt={sleep.startedAt} wakeAt={sleep.wakeAt} color={tones.mute} />
            </Pressable>
            <SmoothCollapsible expanded={open} unmountWhenCollapsed style={{ maxWidth: '100%' }}>
                <View testID="session-sleep-details" style={{ paddingTop: 8, paddingHorizontal: 12, paddingBottom: 2, gap: 2 }}>
                    {sleep.label ? <Text selectable numberOfLines={3} style={{ ...small, fontSize: 13, lineHeight: 20, color: tones.ink }}>{sleep.label}</Text> : null}
                    <Text testID="session-sleep-when" style={small}>{[when, reason, sleep.count > 1 ? t('lmc.sleep.more', { count: sleep.count - 1 }) : null].filter(Boolean).join(' · ')}</Text>
                    {linked ? (
                        <Pressable testID="session-sleep-link" accessibilityRole="link" onPress={follow} hitSlop={{ top: 4, bottom: 6 }}
                            style={({ pressed }) => ({ alignSelf: 'flex-start', marginLeft: -6, paddingHorizontal: 6, minHeight: 28, borderRadius: 8, flexDirection: 'row', alignItems: 'center', gap: 3, opacity: pressed ? 0.7 : 1 })}>
                            <Text style={{ ...small, color: tones.ink, ...Typography.default('semiBold') }}>{t(sleep.missionId ? 'lmc.sleep.openMission' : 'lmc.sleep.openRoutines')}</Text>
                            <SmoothChevron expanded={false} size={12} color={tones.mute} />
                        </Pressable>
                    ) : null}
                </View>
            </SmoothCollapsible>
        </View>
    );
}
