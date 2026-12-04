import type { ScheduledRoutine } from '@/sync/settings';
import type { Session } from '@/sync/storageTypes';
import type { Message } from '@/sync/typesMessage';

function resolveSessionTitle(session: Session): string {
    const custom = session.customName?.trim();
    if (custom) return custom;
    const summary = session.metadata?.summary?.text?.trim();
    if (summary) return summary;
    const name = session.metadata?.name?.trim();
    if (name) return name;
    const pathTail = session.metadata?.path?.split(/[/\\]/).filter(Boolean).pop();
    return pathTail || session.id;
}

export interface DetectedSessionSchedule {
    id: string;
    sessionId: string;
    sessionTitle: string;
    expression: string;
    prompt: string;
    createdAt: number;
}

const CATCHUP_WINDOW_MINUTES = 120;

function pad2(n: number): string {
    return String(n).padStart(2, '0');
}

function localDateStamp(d: Date): string {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseTimeOfDay(timeOfDay?: string | null): { hour: number; minute: number } {
    const match = typeof timeOfDay === 'string' ? timeOfDay.match(/^(\d{2}):(\d{2})$/) : null;
    if (!match) return { hour: 9, minute: 0 };
    const hour = Math.max(0, Math.min(23, Number(match[1])));
    const minute = Math.max(0, Math.min(59, Number(match[2])));
    return { hour, minute };
}

export function formatTimeOfDay(hour: number, minute: number): string {
    const h = Math.max(0, Math.min(23, Math.floor(hour) || 0));
    const m = Math.max(0, Math.min(59, Math.floor(minute) || 0));
    return `${pad2(h)}:${pad2(m)}`;
}

export function computeRoutineBucket(routine: ScheduledRoutine, nowMs: number): string | null {
    if (routine.scheduleKind === 'interval') {
        const intervalMs = Math.max(5, routine.intervalMinutes ?? 60) * 60_000;
        return `interval:${Math.floor(nowMs / intervalMs)}`;
    }
    const d = new Date(nowMs);
    const day = d.getDay();
    if (routine.scheduleKind === 'weekdays' && (day === 0 || day === 6)) {
        return null;
    }
    const { hour, minute } = parseTimeOfDay(routine.timeOfDay);
    const nowMinutes = d.getHours() * 60 + d.getMinutes();
    const targetMinutes = hour * 60 + minute;
    if (nowMinutes < targetMinutes || nowMinutes > targetMinutes + CATCHUP_WINDOW_MINUTES) {
        return null;
    }
    return `${routine.scheduleKind}:${localDateStamp(d)}@${pad2(hour)}:${pad2(minute)}`;
}

/**
 * Returns the execution bucket if the routine is currently due and has not yet
 * fired for that bucket; otherwise returns null.
 */
export function evaluateRoutineDueBucket(routine: ScheduledRoutine, nowMs: number): string | null {
    if (!routine.enabled) return null;
    if (!routine.sessionId.trim() || !routine.prompt.trim()) return null;

    if (routine.scheduleKind === 'interval') {
        const intervalMs = Math.max(5, routine.intervalMinutes ?? 60) * 60_000;
        const anchor = routine.lastRunAt ?? 0;
        if (anchor > 0 && nowMs - anchor < intervalMs) return null;
        const bucket = computeRoutineBucket(routine, nowMs);
        if (!bucket || bucket === routine.lastBucket) return null;
        return bucket;
    }

    const bucket = computeRoutineBucket(routine, nowMs);
    if (!bucket || bucket === routine.lastBucket) return null;
    return bucket;
}

export function formatRoutineScheduleSummary(routine: ScheduledRoutine): string {
    if (routine.scheduleKind === 'interval') {
        return `每 ${Math.max(5, routine.intervalMinutes ?? 60)} 分钟`;
    }
    const { hour, minute } = parseTimeOfDay(routine.timeOfDay);
    const time = `${pad2(hour)}:${pad2(minute)}`;
    return routine.scheduleKind === 'weekdays' ? `工作日 ${time}` : `每天 ${time}`;
}

export function formatNextRunLabel(routine: ScheduledRoutine, nowMs: number): string {
    if (!routine.enabled) return '已暂停';
    if (routine.scheduleKind === 'interval') {
        const intervalMs = Math.max(5, routine.intervalMinutes ?? 60) * 60_000;
        const anchor = routine.lastRunAt ?? nowMs;
        const nextMs = Math.max(nowMs, anchor + intervalMs);
        const d = new Date(nextMs);
        return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }
    const { hour, minute } = parseTimeOfDay(routine.timeOfDay);
    const d = new Date(nowMs);
    const candidate = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hour, minute, 0, 0);
    if (candidate.getTime() <= nowMs || routine.lastBucket === computeRoutineBucket(routine, candidate.getTime())) {
        candidate.setDate(candidate.getDate() + 1);
    }
    if (routine.scheduleKind === 'weekdays') {
        while (candidate.getDay() === 0 || candidate.getDay() === 6) {
            candidate.setDate(candidate.getDate() + 1);
        }
    }
    const isToday = localDateStamp(candidate) === localDateStamp(d);
    const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    const isTomorrow = localDateStamp(candidate) === localDateStamp(tomorrow);
    const time = `${pad2(candidate.getHours())}:${pad2(candidate.getMinutes())}`;
    if (isToday) return `今天 ${time}`;
    if (isTomorrow) return `明天 ${time}`;
    return `${candidate.getMonth() + 1}/${candidate.getDate()} ${time}`;
}

export function buildAgentSchedulePrompt(routine: ScheduledRoutine): string {
    const { hour, minute } = parseTimeOfDay(routine.timeOfDay);
    const cron = routine.scheduleKind === 'interval'
        ? `*/${Math.max(5, Math.min(59, routine.intervalMinutes ?? 60))} * * * *`
        : routine.scheduleKind === 'weekdays'
            ? `${minute} ${hour} * * 1-5`
            : `${minute} ${hour} * * *`;
    return [
        `请在本会话中创建一个持久定时巡检任务（名称：${routine.title}）：`,
        `- 周期：${formatRoutineScheduleSummary(routine)}（cron: \`${cron}\`）`,
        `- 每次触发执行的指令：${routine.prompt}`,
        '请使用当前环境支持的定时/schedule 工具配置该任务，并在创建完成后回报下次触发时间。',
    ].join('\n');
}

/**
 * Inspects loaded session messages for agent-created `schedule` / cron tool calls
 * so the Routines Hub can show active server/agent schedules alongside saved ones.
 */
export function detectSessionSchedules(
    sessions: Record<string, Session>,
    sessionMessages: Record<string, { messages?: Message[] } | undefined>,
    excludedSessionIds?: ReadonlySet<string>,
): DetectedSessionSchedule[] {
    const detected: DetectedSessionSchedule[] = [];
    for (const [sessionId, session] of Object.entries(sessions)) {
        if (excludedSessionIds?.has(sessionId)) continue;
        const msgs = sessionMessages[sessionId]?.messages ?? [];
        const sessionTitle = resolveSessionTitle(session);
        for (const msg of msgs) {
            if (msg.kind !== 'tool-call') continue;
            const name = (msg.tool?.name ?? '').toLowerCase();
            if (!name.includes('schedule') && !name.includes('cron')) continue;
            const input = (msg.tool?.input && typeof msg.tool.input === 'object')
                ? (msg.tool.input as Record<string, unknown>)
                : {};
            const cronExpr = typeof input.CronExpression === 'string'
                ? input.CronExpression
                : typeof input.cron === 'string'
                    ? input.cron
                    : typeof input.DurationSeconds === 'number'
                        ? `in ${input.DurationSeconds}s`
                        : msg.tool?.name ?? 'schedule';
            const prompt = typeof input.Prompt === 'string'
                ? input.Prompt
                : typeof input.prompt === 'string'
                    ? input.prompt
                    : msg.tool?.description ?? '';
            detected.push({
                id: `${sessionId}:${msg.id}`,
                sessionId,
                sessionTitle,
                expression: cronExpr,
                prompt: prompt.trim(),
                createdAt: msg.createdAt,
            });
        }
    }
    return detected.sort((a, b) => b.createdAt - a.createdAt).slice(0, 30);
}
