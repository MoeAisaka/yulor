/**
 * Whether a quiet chat is asleep rather than finished: something is already set to wake it.
 * Three things can, asked in this order: a timer the engine set itself, a mission that is waiting,
 * and a routine that fires soon. Pure, so the pill and its tests agree on every edge.
 */
import type { AgentSleepState, AutopilotMission } from 'lmc-wire';
import type { ScheduledRoutine } from '@/sync/settings';
import { computeRoutineBucket, cronMatchesParts, getZonedDateParts, isValidTimeZone, parseCronExpression, parseTimeOfDay } from './scheduledRoutines';

const MINUTE = 60_000;
/** A wakeup takes a moment to reach the chat; after this it is not coming. */
export const SLEEP_WAKE_GRACE_MS = 10_000;
/** A one-off is worth a countdown this far ahead. */
const ONE_SHOT_WITHIN_MS = 60 * MINUTE;
/** A chat on a cycle this short is asleep between any two runs. */
const SHORT_CYCLE_MINUTES = 30;
/** Everything else, a daily report for one, shows only right before it runs. */
const IMMINENT_WITHIN_MS = 15 * MINUTE;

export type SessionSleepReason = 'timer' | 'wakeup' | 'cron' | 'schedule' | 'quota' | 'routine';

export interface SessionSleep {
    source: 'native' | 'mission' | 'routine';
    reason: SessionSleepReason;
    /** When the wait began, if known. The pill counts up from here when there is no `wakeAt`. */
    startedAt: number | null;
    wakeAt: number | null;
    label: string | null;
    /** How many timers of this kind are waiting; the pill counts down to the first. */
    count: number;
    missionId: string | null;
}

export interface SessionSleepInput {
    sessionId: string;
    thinking: boolean;
    /** False once the engine is gone, and its own timers with it. */
    active: boolean;
    sleepState: AgentSleepState | null | undefined;
    mission: Pick<AutopilotMission, 'id' | 'title' | 'status' | 'schedule' | 'updatedAt'> | null | undefined;
    routines: readonly ScheduledRoutine[] | null | undefined;
    now: number;
}

const expired = (wakeAt: number, now: number) => now - wakeAt > SLEEP_WAKE_GRACE_MS;

function nativeSleep({ active, sleepState, now }: SessionSleepInput): SessionSleep | null {
    if (!active || !sleepState) return null;
    const wakeAt = sleepState.wakeAt ?? null;
    if (wakeAt !== null && expired(wakeAt, now)) return null;
    return {
        source: 'native', reason: sleepState.kind, startedAt: sleepState.startedAt, wakeAt,
        label: sleepState.label?.trim() || null, count: sleepState.count ?? 1, missionId: null,
    };
}

function missionSleep({ mission, now }: SessionSleepInput): SessionSleep | null {
    if (!mission || (mission.status !== 'waiting_schedule' && mission.status !== 'waiting_quota')) return null;
    const next = mission.schedule?.nextRunAt ?? 0;
    return {
        source: 'mission', reason: mission.status === 'waiting_quota' ? 'quota' : 'schedule', startedAt: mission.updatedAt,
        // Past its time it still waits, for the quota or for its device, but no longer for a moment one can name.
        wakeAt: next > 0 && !expired(next, now) ? next : null,
        label: mission.title.trim() || null, count: 1, missionId: mission.id,
    };
}

/**
 * When the routine fires next, looking no further than an hour. A fixed horizon keeps a yearly cron
 * as cheap as a minutely one. Null when that is later, or not known.
 */
export function nextRoutineRunWithinHour(routine: ScheduledRoutine, now: number): number | null {
    if (routine.scheduleKind === 'interval') {
        // One that never ran goes out at once, so there is nothing to wait for.
        if (!routine.lastRunAt) return null;
        const next = routine.lastRunAt + Math.max(5, routine.intervalMinutes ?? 60) * MINUTE;
        return !expired(next, now) && next - now <= ONE_SHOT_WITHIN_MS ? next : null;
    }
    const timezone = routine.timezone?.trim() || undefined;
    if (timezone && !isValidTimeZone(timezone)) return null;
    const { hour, minute } = parseTimeOfDay(routine.timeOfDay);
    const cron = parseCronExpression(routine.scheduleKind === 'cron'
        ? routine.cronExpression
        : `${minute} ${hour} * * ${routine.scheduleKind === 'weekdays' ? '1-5' : '*'}`);
    if (!cron) return null;
    for (let at = Math.ceil((now - SLEEP_WAKE_GRACE_MS) / MINUTE) * MINUTE; at - now <= ONE_SHOT_WITHIN_MS; at += MINUTE) {
        if (!cronMatchesParts(cron, getZonedDateParts(at, timezone))) continue;
        if (at <= now && routine.lastBucket && routine.lastBucket === computeRoutineBucket(routine, at)) continue;
        return at;
    }
    return null;
}

function routineSleep({ sessionId, routines, now }: SessionSleepInput): SessionSleep | null {
    let first: SessionSleep | null = null;
    let count = 0;
    for (const routine of routines ?? []) {
        // An isolated routine wakes its own worker, not this chat.
        if (!routine.enabled || routine.sessionId !== sessionId || routine.executionMode === 'isolated_worker') continue;
        if (routine.maxRuns && (routine.runCount ?? 0) >= routine.maxRuns) continue;
        const wakeAt = nextRoutineRunWithinHour(routine, now);
        if (wakeAt === null) continue;
        const shortCycle = routine.scheduleKind === 'interval' && Math.max(5, routine.intervalMinutes ?? 60) <= SHORT_CYCLE_MINUTES;
        if (routine.maxRuns !== 1 && !shortCycle && wakeAt - now > IMMINENT_WITHIN_MS) continue;
        count += 1;
        if (first?.wakeAt && first.wakeAt <= wakeAt) continue;
        first = { source: 'routine', reason: 'routine', startedAt: routine.lastRunAt ?? null, wakeAt, label: routine.title.trim() || null, count: 1, missionId: null };
    }
    return first && { ...first, count };
}

export function resolveSessionSleep(input: SessionSleepInput): SessionSleep | null {
    // A running turn has a line of its own.
    if (input.thinking) return null;
    return nativeSleep(input) ?? missionSleep(input) ?? routineSleep(input);
}

export interface SleepUnits { day: string; hour: string; minute: string; second: string }

/** The two largest units, `5m 27s`: enough to tell the wait, and never wide enough to push the pill. */
export function formatSleepDuration(totalSeconds: number, units: SleepUnits): string {
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const [day, hour, minute] = [Math.floor(seconds / 86_400), Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60];
    if (day > 0) return `${day}${units.day} ${hour}${units.hour}`;
    if (hour > 0) return `${hour}${units.hour} ${minute}${units.minute}`;
    if (minute > 0) return `${minute}${units.minute} ${seconds % 60}${units.second}`;
    return `${seconds}${units.second}`;
}

/** Counting down it never shows zero early; counting up it never runs ahead. */
export function sleepSeconds(sleep: Pick<SessionSleep, 'startedAt' | 'wakeAt'>, now: number): number | null {
    if (sleep.wakeAt !== null) return Math.max(0, Math.ceil((sleep.wakeAt - now) / 1000));
    return sleep.startedAt !== null ? Math.max(0, Math.floor((now - sleep.startedAt) / 1000)) : null;
}

/** `14:32`, with the date in front once it is not today. */
export function formatWakeClock(at: number, now: number, locale: string): string {
    const date = new Date(at);
    const sameDay = date.toDateString() === new Date(now).toDateString();
    return date.toLocaleString(locale, { ...(sameDay ? {} : { month: 'numeric', day: 'numeric' }), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}
