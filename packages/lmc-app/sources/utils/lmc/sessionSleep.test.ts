import { describe, expect, it } from 'vitest';
import type { ScheduledRoutine } from '@/sync/settings';
import { computeRoutineBucket } from './scheduledRoutines';
import { formatSleepDuration, formatWakeClock, nextRoutineRunWithinHour, resolveSessionSleep, sleepSeconds, type SessionSleepInput } from './sessionSleep';

const NOW = new Date(2026, 11, 27, 14, 0, 30).getTime();
const MIN = 60_000;
const routine = (over: Partial<ScheduledRoutine> = {}): ScheduledRoutine => ({ id: 'r1', title: 'Nightly check', sessionId: 's1', prompt: 'Look', scheduleKind: 'daily', timeOfDay: '14:10', enabled: true, ...over });
const mission = (over: object = {}) => ({ id: 'm-1234', title: 'Ship it', status: 'waiting_schedule', schedule: { kind: 'none', webhookEnabled: false, nextRunAt: NOW + 5 * MIN }, updatedAt: NOW - MIN, ...over }) as any;
const timer = (over: object = {}) => ({ kind: 'timer', startedAt: NOW - MIN, wakeAt: NOW + 3 * MIN, label: 'Check the build', count: 1, ...over }) as any;
const sleep = (over: Partial<SessionSleepInput> = {}) => resolveSessionSleep({ sessionId: 's1', thinking: false, active: true, sleepState: null, mission: null, routines: [], now: NOW, ...over });

describe('resolveSessionSleep', () => {
    it('says nothing in an ordinary chat, nor while a turn runs', () => {
        expect(sleep()).toBeNull();
        expect(sleep({ thinking: true, sleepState: timer(), mission: mission(), routines: [routine()] })).toBeNull();
    });
    it('asks the engine first, then the mission, then the routines', () => {
        const all = { sleepState: timer(), mission: mission(), routines: [routine()] };
        expect(sleep(all)).toMatchObject({ source: 'native', reason: 'timer', wakeAt: NOW + 3 * MIN, label: 'Check the build' });
        expect(sleep({ ...all, sleepState: null })).toMatchObject({ source: 'mission', reason: 'schedule', missionId: 'm-1234' });
        expect(sleep({ ...all, sleepState: null, mission: null })).toMatchObject({ source: 'routine', label: 'Nightly check' });
    });
    it('drops an engine timer ten seconds after it was due, and with the engine itself', () => {
        expect(sleep({ sleepState: timer({ wakeAt: NOW - 10_000 }) })).not.toBeNull();
        expect(sleep({ sleepState: timer({ wakeAt: NOW - 10_001 }) })).toBeNull();
        expect(sleep({ sleepState: timer(), active: false })).toBeNull();
        expect(sleep({ sleepState: timer({ kind: 'cron', wakeAt: null, count: undefined }) })).toMatchObject({ reason: 'cron', wakeAt: null, startedAt: NOW - MIN, count: 1 });
    });
    it('follows only a mission that is waiting', () => {
        for (const status of ['draft', 'running', 'paused', 'awaiting_approval', 'blocked', 'completed']) expect(sleep({ mission: mission({ status }) })).toBeNull();
        expect(sleep({ mission: mission({ status: 'waiting_quota', schedule: { nextRunAt: NOW - MIN } }) })).toMatchObject({ reason: 'quota', wakeAt: null, startedAt: NOW - MIN });
    });
    it('keeps a daily routine out of the chat until a quarter of an hour before', () => {
        expect(sleep({ routines: [routine({ timeOfDay: '14:15' })] })?.wakeAt).toBe(new Date(2026, 11, 27, 14, 15).getTime());
        expect(sleep({ routines: [routine({ timeOfDay: '14:16' })] })).toBeNull();
        expect(sleep({ routines: [routine({ timeOfDay: '09:00' })] })).toBeNull();
        expect(sleep({ routines: [routine({ scheduleKind: 'weekdays', timeOfDay: '14:10' })] })).toBeNull(); // a Sunday
    });
    it('shows a one-off an hour ahead and a short cycle between its runs', () => {
        expect(sleep({ routines: [routine({ timeOfDay: '15:00', maxRuns: 1 })] })).not.toBeNull();
        expect(sleep({ routines: [routine({ timeOfDay: '15:01', maxRuns: 1 })] })).toBeNull();
        expect(sleep({ routines: [routine({ timeOfDay: '14:10', maxRuns: 1, runCount: 1 })] })).toBeNull();
        const every = (intervalMinutes: number, lastRunAt: number | null) => sleep({ routines: [routine({ scheduleKind: 'interval', intervalMinutes, lastRunAt })] });
        expect(every(30, NOW - MIN)?.wakeAt).toBe(NOW + 29 * MIN);
        expect(every(45, NOW - MIN)).toBeNull();
        expect(every(45, NOW - 31 * MIN)?.wakeAt).toBe(NOW + 14 * MIN);
        expect(every(30, null)).toBeNull();
    });
    it('ignores routines that are off, elsewhere, or run in a worker of their own', () => {
        for (const over of [{ enabled: false }, { sessionId: 's2' }, { executionMode: 'isolated_worker' as const }]) expect(sleep({ routines: [routine(over)] })).toBeNull();
    });
    it('counts down to the first of several', () => {
        expect(sleep({ routines: [routine({ timeOfDay: '14:12' }), routine({ id: 'r2', title: 'Sooner', timeOfDay: '14:05' }), routine({ id: 'r3', timeOfDay: '20:00' })] })).toMatchObject({ label: 'Sooner', count: 2 });
    });
    it('reads a cron in its own time zone and moves on once it has fired', () => {
        const at = Date.UTC(2026, 11, 27, 6, 10);
        const cron = routine({ scheduleKind: 'cron', cronExpression: '10 14 * * *', timezone: 'Asia/Shanghai' });
        expect(nextRoutineRunWithinHour(cron, at - 5 * MIN)).toBe(at);
        expect(nextRoutineRunWithinHour(cron, at + 4_000)).toBe(at);
        expect(nextRoutineRunWithinHour({ ...cron, lastBucket: computeRoutineBucket(cron, at) }, at + 4_000)).toBeNull();
        for (const over of [{ cronExpression: 'nope' }, { timezone: 'Not/AZone' }]) expect(nextRoutineRunWithinHour({ ...cron, ...over }, at - MIN)).toBeNull();
    });
});

describe('sleep wording', () => {
    const zh = { day: '天', hour: '小时', minute: '分钟', second: '秒' };
    const en = { day: 'd', hour: 'h', minute: 'm', second: 's' };
    it('names the two largest units', () => {
        expect(formatSleepDuration(327, zh)).toBe('5分钟 27秒');
        expect([327, 9, 60, 3_900, 90_000, 0, -4].map((value) => formatSleepDuration(value, en))).toEqual(['5m 27s', '9s', '1m 0s', '1h 5m', '1d 1h', '0s', '0s']);
    });
    it('counts down to the wakeup, or up from the start', () => {
        expect(sleepSeconds({ startedAt: NOW - 9_000, wakeAt: NOW + 1_200 }, NOW)).toBe(2);
        expect(sleepSeconds({ startedAt: NOW - 9_900, wakeAt: null }, NOW)).toBe(9);
        expect(sleepSeconds({ startedAt: null, wakeAt: NOW - 1 }, NOW)).toBe(0);
        expect(sleepSeconds({ startedAt: null, wakeAt: null }, NOW)).toBeNull();
    });
    it('adds the date only when it is another day', () => {
        expect(formatWakeClock(new Date(2026, 11, 27, 0, 5).getTime(), NOW, 'en-US')).toBe('00:05');
        expect(formatWakeClock(new Date(2026, 11, 28, 9, 5).getTime(), NOW, 'en-US')).toContain('12/28');
    });
});
