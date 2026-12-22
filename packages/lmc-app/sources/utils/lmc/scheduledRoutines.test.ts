import { describe, expect, it } from 'vitest';
import type { ScheduledRoutine } from '@/sync/settings';
import {
    buildAgentSchedulePrompt,
    computeRoutineBucket,
    detectSessionSchedules,
    evaluateRoutineDueBucket,
    findNextCronRunMs,
    formatNextRunLabel,
    formatRoutineScheduleSummary,
    isRoutinePendingInQueue,
    parseCronExpression,
    routineCoalesceKey,
    routineTitleCoalesceKey,
} from './scheduledRoutines';

function makeRoutine(overrides: Partial<ScheduledRoutine> = {}): ScheduledRoutine {
    return {
        id: 'r1',
        title: 'Daily health check',
        sessionId: 'sess-1',
        prompt: 'Check CI status',
        scheduleKind: 'daily',
        intervalMinutes: 60,
        timeOfDay: '09:30',
        enabled: true,
        lastRunAt: null,
        lastBucket: null,
        ...overrides,
    };
}

describe('scheduledRoutines', () => {
    it('fires daily routine once inside the catch-up window and stays idempotent per bucket', () => {
        const routine = makeRoutine();
        const before = new Date(2026, 10, 26, 9, 29, 0).getTime();
        const atTime = new Date(2026, 10, 26, 9, 35, 0).getTime();
        const late = new Date(2026, 10, 26, 12, 0, 0).getTime();

        expect(evaluateRoutineDueBucket(routine, before)).toBeNull();
        const bucket = evaluateRoutineDueBucket(routine, atTime);
        expect(bucket).toBe('daily:2026-11-26@09:30');
        expect(evaluateRoutineDueBucket({ ...routine, lastBucket: bucket }, atTime)).toBeNull();
        expect(evaluateRoutineDueBucket(routine, late)).toBeNull();
    });

    it('skips weekends for weekdays routines', () => {
        const routine = makeRoutine({ scheduleKind: 'weekdays', timeOfDay: '10:00' });
        // 2026-11-28 is Saturday, 2026-11-30 is Monday
        const saturday = new Date(2026, 10, 28, 10, 5, 0).getTime();
        const monday = new Date(2026, 10, 30, 10, 5, 0).getTime();
        expect(computeRoutineBucket(routine, saturday)).toBeNull();
        expect(evaluateRoutineDueBucket(routine, monday)).toBe('weekdays:2026-11-30@10:00');
    });

    it('respects interval spacing from lastRunAt', () => {
        const start = 1_700_000_000_000;
        const routine = makeRoutine({ scheduleKind: 'interval', intervalMinutes: 30, lastRunAt: start });
        expect(evaluateRoutineDueBucket(routine, start + 10 * 60_000)).toBeNull();
        const due = evaluateRoutineDueBucket(routine, start + 31 * 60_000);
        expect(due).toMatch(/^interval:/);
        expect(evaluateRoutineDueBucket({ ...routine, lastRunAt: start + 31 * 60_000, lastBucket: due }, start + 32 * 60_000)).toBeNull();
    });

    it('detects agent schedule tool calls from session messages and builds agent push prompt', () => {
        const detected = detectSessionSchedules(
            {
                s1: { id: 's1', metadata: { summary: { text: 'Ops Bot', updatedAt: 1 } } } as any,
            },
            {
                s1: {
                    messages: [
                        {
                            kind: 'tool-call',
                            id: 'm1',
                            localId: null,
                            createdAt: 100,
                            children: [],
                            tool: {
                                name: 'schedule',
                                state: 'completed',
                                input: { CronExpression: '0 9 * * *', Prompt: 'Inspect error logs' },
                                createdAt: 100,
                                startedAt: 100,
                                completedAt: 101,
                                description: null,
                            },
                        },
                    ],
                },
            },
        );
        expect(detected).toHaveLength(1);
        expect(detected[0]).toMatchObject({
            sessionId: 's1',
            expression: '0 9 * * *',
            prompt: 'Inspect error logs',
        });

        const prompt = buildAgentSchedulePrompt(makeRoutine({ scheduleKind: 'weekdays', timeOfDay: '09:00' }));
        expect(prompt).toContain('0 9 * * 1-5');
        expect(prompt).toContain('manage_routines');
    });

    it('parses 5-field cron expressions, evaluates zoned buckets, finds next run, and honors maxRuns', () => {
        expect(parseCronExpression('0 8 * * 1-5')).not.toBeNull();
        expect(parseCronExpression('0 22 * * 0-4')).not.toBeNull();
        expect(parseCronExpression('bad cron')).toBeNull();

        const routine = makeRoutine({
            scheduleKind: 'cron',
            cronExpression: '30 13 * * 1-5',
            timezone: 'UTC',
            maxRuns: 1,
            runCount: 0,
            createdAt: Date.UTC(2026, 11, 8, 13, 0, 0),
        });
        // 2026-12-08 is Tuesday
        const due = evaluateRoutineDueBucket(routine, Date.UTC(2026, 11, 8, 13, 32, 0));
        expect(due).toBe('cron:2026-12-08T13:30@UTC');
        // Once maxRuns is reached, never due again
        expect(evaluateRoutineDueBucket({ ...routine, runCount: 1 }, Date.UTC(2026, 11, 9, 13, 30, 0))).toBeNull();
        // Next run from Friday 14:00 UTC skips weekend to Monday 13:30 UTC
        const nextMs = findNextCronRunMs('30 13 * * 1-5', Date.UTC(2026, 11, 11, 14, 0, 0), 'UTC');
        expect(nextMs).toBe(Date.UTC(2026, 11, 14, 13, 30, 0));
        expect(formatRoutineScheduleSummary(routine)).toContain('Cron 30 13 * * 1-5 (UTC)');
        expect(formatRoutineScheduleSummary(routine)).toContain('一次性');
    });

    it('honors timezone for daily and weekdays routines in bucket evaluation, summary, and next-run label', () => {
        const dailyBjt = makeRoutine({
            scheduleKind: 'daily',
            timeOfDay: '03:30',
            timezone: 'Asia/Shanghai',
        });
        // 03:30 UTC is 11:30 Asia/Shanghai -> not due
        expect(evaluateRoutineDueBucket(dailyBjt, Date.UTC(2026, 11, 19, 3, 30, 0))).toBeNull();
        // 19:35 UTC on Dec 18 is 03:35 Asia/Shanghai on Dec 19 -> due on Shanghai date
        expect(evaluateRoutineDueBucket(dailyBjt, Date.UTC(2026, 11, 18, 19, 35, 0))).toBe('daily:2026-12-19@03:30@Asia/Shanghai');
        expect(formatRoutineScheduleSummary(dailyBjt)).toBe('每天 03:30 (Asia/Shanghai)');
        expect(formatNextRunLabel(dailyBjt, Date.UTC(2026, 11, 18, 18, 0, 0))).not.toBe('时区无效');

        // Weekdays check across UTC/Shanghai weekend boundary:
        const weekdaysBjt = makeRoutine({
            scheduleKind: 'weekdays',
            timeOfDay: '03:30',
            timezone: 'Asia/Shanghai',
        });
        // Friday 19:35 UTC == Saturday 03:35 Shanghai -> skipped
        expect(computeRoutineBucket(weekdaysBjt, Date.UTC(2026, 11, 18, 19, 35, 0))).toBeNull();
        // Sunday 19:35 UTC == Monday 03:35 Shanghai -> fires
        expect(computeRoutineBucket(weekdaysBjt, Date.UTC(2026, 11, 20, 19, 35, 0))).toBe('weekdays:2026-12-21@03:30@Asia/Shanghai');
        expect(formatRoutineScheduleSummary(weekdaysBjt)).toBe('工作日 03:30 (Asia/Shanghai)');

        // Invalid timezone fails closed
        const badTz = makeRoutine({ scheduleKind: 'daily', timeOfDay: '09:00', timezone: 'Mars/Olympus' });
        expect(computeRoutineBucket(badTz, Date.UTC(2026, 11, 19, 9, 0, 0))).toBeNull();
        expect(formatNextRunLabel(badTz, Date.UTC(2026, 11, 19, 9, 0, 0))).toBe('时区无效');
    });

    it('detects whether the same routine is already pending in a session queue snapshot', () => {
        const routine = makeRoutine({
            id: 'rt_sync_check_001',
            title: 'Backup sync patrol',
            prompt: 'Inspect incremental backup sync status and lock release state',
        });

        expect(isRoutinePendingInQueue([], routine)).toBe(false);
        expect(isRoutinePendingInQueue([{ key: 'k1', preview: '手动发送的普通提问' }], routine)).toBe(false);

        // Structured coalesceKey matches by routine ID or title
        expect(isRoutinePendingInQueue([
            { key: 'k1', preview: '任意截断预览', coalesceKey: routineCoalesceKey(routine.id) },
        ], routine)).toBe(true);
        expect(isRoutinePendingInQueue([
            { key: 'k1', preview: '任意截断预览', coalesceKey: routineTitleCoalesceKey(routine.title) },
        ], routine)).toBe(true);
        expect(isRoutinePendingInQueue([
            { key: 'k1', preview: routine.prompt, coalesceKey: routineCoalesceKey('rt_other') },
        ], routine)).toBe(false);

        // Legacy fallback when older Agent omits coalesceKey
        expect(isRoutinePendingInQueue([
            { key: 'k1', preview: routine.prompt },
        ], routine)).toBe(true);
        expect(isRoutinePendingInQueue([
            { key: 'k1', preview: `[定时巡检 · ${routine.title}] ${routine.prompt}` },
        ], routine)).toBe(true);
        expect(isRoutinePendingInQueue([
            { key: 'k1', preview: `[scheduled routine · ${routine.title}]` },
        ], routine)).toBe(true);

        // Short generic prompt does not match accidentally when coalesceKey is absent
        const shortRoutine = makeRoutine({ id: 'rt_short', title: '检查', prompt: 'status' });
        expect(isRoutinePendingInQueue([
            { key: 'k1', preview: 'status' },
        ], shortRoutine)).toBe(false);
    });
});
