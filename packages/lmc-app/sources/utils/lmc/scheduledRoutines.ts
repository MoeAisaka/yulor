import type { ScheduledRoutine } from '@/sync/settings';
import type { Session } from '@/sync/storageTypes';
import type { Message } from '@/sync/typesMessage';
import { isHiddenSpecialistSession } from './specialistSessionVisibility';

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
const CRON_CATCHUP_MINUTES = 5;

function pad2(n: number): string {
    return String(n).padStart(2, '0');
}

function localDateStamp(d: Date): string {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export interface ParsedCronExpression {
    minute: Set<number>;
    hour: Set<number>;
    dom: Set<number>;
    month: Set<number>;
    dow: Set<number>;
    domWildcard: boolean;
    dowWildcard: boolean;
}

function parseCronField(
    rawField: string,
    min: number,
    max: number,
    normalizeDow = false,
): { values: Set<number>; wildcard: boolean } | null {
    const trimmed = rawField.trim();
    if (!trimmed) return null;
    const wildcard = trimmed === '*';
    const values = new Set<number>();
    for (const part of trimmed.split(',')) {
        const token = part.trim();
        if (!token) return null;
        const slashParts = token.split('/');
        if (slashParts.length > 2) return null;
        const rangeStr = slashParts[0];
        let step = 1;
        if (slashParts.length === 2) {
            if (!/^\d+$/.test(slashParts[1])) return null;
            step = Number(slashParts[1]);
            if (!Number.isInteger(step) || step < 1) return null;
        }
        let start: number;
        let end: number;
        if (rangeStr === '*') {
            start = min;
            end = max;
        } else if (rangeStr.includes('-')) {
            const bounds = rangeStr.split('-');
            if (bounds.length !== 2 || !/^\d+$/.test(bounds[0]) || !/^\d+$/.test(bounds[1])) return null;
            start = Number(bounds[0]);
            end = Number(bounds[1]);
            if (start < min || end > max || start > end) return null;
        } else {
            if (!/^\d+$/.test(rangeStr)) return null;
            start = Number(rangeStr);
            if (start < min || start > max) return null;
            end = slashParts.length === 2 ? max : start;
        }
        for (let v = start; v <= end; v += step) {
            values.add(normalizeDow && v === 7 ? 0 : v);
        }
    }
    if (values.size === 0) return null;
    return { values, wildcard };
}

export function parseCronExpression(expr?: string | null): ParsedCronExpression | null {
    if (typeof expr !== 'string') return null;
    const fields = expr.trim().split(/\s+/);
    if (fields.length !== 5) return null;
    const minute = parseCronField(fields[0], 0, 59);
    const hour = parseCronField(fields[1], 0, 23);
    const dom = parseCronField(fields[2], 1, 31);
    const month = parseCronField(fields[3], 1, 12);
    const dow = parseCronField(fields[4], 0, 7, true);
    if (!minute || !hour || !dom || !month || !dow) return null;
    return {
        minute: minute.values,
        hour: hour.values,
        dom: dom.values,
        month: month.values,
        dow: dow.values,
        domWildcard: dom.wildcard,
        dowWildcard: dow.wildcard,
    };
}

const tzFormatterCache = new Map<string, Intl.DateTimeFormat>();
const WEEKDAY_MAP: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function isValidTimeZone(timeZone?: string | null): boolean {
    if (!timeZone || !timeZone.trim()) return true;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: timeZone.trim() });
        return true;
    } catch {
        return false;
    }
}

export interface ZonedDateParts {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    dow: number;
}

export function getZonedDateParts(ms: number, timeZone?: string | null): ZonedDateParts {
    const tz = timeZone?.trim();
    if (!tz) {
        const d = new Date(ms);
        return {
            year: d.getFullYear(),
            month: d.getMonth() + 1,
            day: d.getDate(),
            hour: d.getHours(),
            minute: d.getMinutes(),
            dow: d.getDay(),
        };
    }
    let fmt = tzFormatterCache.get(tz);
    if (!fmt) {
        fmt = new Intl.DateTimeFormat('en-US', {
            timeZone: tz,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            weekday: 'short',
            hourCycle: 'h23',
        });
        tzFormatterCache.set(tz, fmt);
    }
    const parts = fmt.formatToParts(new Date(ms));
    let year = 1970;
    let month = 1;
    let day = 1;
    let hour = 0;
    let minute = 0;
    let dow = 0;
    for (const p of parts) {
        if (p.type === 'year') year = Number(p.value);
        else if (p.type === 'month') month = Number(p.value);
        else if (p.type === 'day') day = Number(p.value);
        else if (p.type === 'hour') {
            const parsedHour = Number(p.value);
            hour = parsedHour === 24 ? 0 : parsedHour;
        } else if (p.type === 'minute') minute = Number(p.value);
        else if (p.type === 'weekday') dow = WEEKDAY_MAP[p.value] ?? 0;
    }
    return { year, month, day, hour, minute, dow };
}

function cronDayMatches(parsed: ParsedCronExpression, parts: ZonedDateParts): boolean {
    if (!parsed.month.has(parts.month)) return false;
    const domMatch = parsed.dom.has(parts.day);
    const dowMatch = parsed.dow.has(parts.dow);
    if (!parsed.domWildcard && !parsed.dowWildcard) {
        return domMatch || dowMatch;
    }
    return domMatch && dowMatch;
}

export function cronMatchesParts(parsed: ParsedCronExpression, parts: ZonedDateParts): boolean {
    return cronDayMatches(parsed, parts) && parsed.hour.has(parts.hour) && parsed.minute.has(parts.minute);
}

/** Fast forward scan (skipping unmatched days/hours) to locate the next cron trigger timestamp. */
export function findNextCronRunMs(expr: string | undefined, fromMs: number, timeZone?: string | null): number | null {
    const parsed = parseCronExpression(expr);
    if (!parsed) return null;
    const tz = timeZone?.trim() || undefined;
    if (tz && !isValidTimeZone(tz)) return null;
    let cursor = (Math.floor(fromMs / 60_000) + 1) * 60_000;
    const limitMs = cursor + 366 * 24 * 60 * 60_000;
    while (cursor <= limitMs) {
        const parts = getZonedDateParts(cursor, tz);
        if (!cronDayMatches(parsed, parts)) {
            const minsLeftToday = (23 - parts.hour) * 60 + (60 - parts.minute);
            cursor += Math.max(1, minsLeftToday) * 60_000;
            continue;
        }
        if (!parsed.hour.has(parts.hour)) {
            cursor += Math.max(1, 60 - parts.minute) * 60_000;
            continue;
        }
        if (parsed.minute.has(parts.minute)) {
            return cursor;
        }
        cursor += 60_000;
    }
    return null;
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
    if (routine.scheduleKind === 'cron') {
        const parsed = parseCronExpression(routine.cronExpression);
        if (!parsed) return null;
        const tz = routine.timezone?.trim() || undefined;
        if (tz && !isValidTimeZone(tz)) return null;
        const nowMinMs = Math.floor(nowMs / 60_000) * 60_000;
        const createdMinFloor = typeof routine.createdAt === 'number' && routine.createdAt > 0
            ? Math.floor(routine.createdAt / 60_000) * 60_000
            : 0;
        for (let offset = 0; offset <= CRON_CATCHUP_MINUTES; offset++) {
            const candidateMs = nowMinMs - offset * 60_000;
            if (createdMinFloor > 0 && candidateMs < createdMinFloor) continue;
            const parts = getZonedDateParts(candidateMs, tz);
            if (cronMatchesParts(parsed, parts)) {
                return `cron:${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}@${tz ?? 'local'}`;
            }
        }
        return null;
    }
    if (routine.scheduleKind === 'interval') {
        const intervalMs = Math.max(5, routine.intervalMinutes ?? 60) * 60_000;
        return `interval:${Math.floor(nowMs / intervalMs)}`;
    }
    const tz = routine.timezone?.trim() || undefined;
    if (tz && !isValidTimeZone(tz)) return null;
    const { hour, minute } = parseTimeOfDay(routine.timeOfDay);
    const nowMinMs = Math.floor(nowMs / 60_000) * 60_000;
    const createdMinFloor = typeof routine.createdAt === 'number' && routine.createdAt > 0
        ? Math.floor(routine.createdAt / 60_000) * 60_000
        : 0;
    const nowParts = getZonedDateParts(nowMinMs, tz);
    const nowMinutes = nowParts.hour * 60 + nowParts.minute;
    const targetMinutes = hour * 60 + minute;

    let diffMinutes = nowMinutes - targetMinutes;
    if (diffMinutes < 0) {
        const acrossMidnight = diffMinutes + 1440;
        if (acrossMidnight <= CATCHUP_WINDOW_MINUTES) {
            diffMinutes = acrossMidnight;
        } else {
            return null;
        }
    } else if (diffMinutes > CATCHUP_WINDOW_MINUTES) {
        return null;
    }

    let dueAtMs = nowMinMs - diffMinutes * 60_000;
    let dueParts = getZonedDateParts(dueAtMs, tz);
    const actualMinutes = dueParts.hour * 60 + dueParts.minute;
    if (actualMinutes !== targetMinutes) {
        let adjust = targetMinutes - actualMinutes;
        if (adjust > 720) adjust -= 1440;
        else if (adjust < -720) adjust += 1440;
        dueAtMs += adjust * 60_000;
        dueParts = getZonedDateParts(dueAtMs, tz);
    }
    if (dueParts.hour !== hour || dueParts.minute !== minute) {
        return null;
    }
    const elapsedMs = nowMs - dueAtMs;
    if (elapsedMs < 0 || elapsedMs >= (CATCHUP_WINDOW_MINUTES + 1) * 60_000) {
        return null;
    }
    if (createdMinFloor > 0 && dueAtMs < createdMinFloor) {
        return null;
    }
    if (routine.scheduleKind === 'weekdays' && (dueParts.dow === 0 || dueParts.dow === 6)) {
        return null;
    }
    const dateStamp = `${dueParts.year}-${pad2(dueParts.month)}-${pad2(dueParts.day)}`;
    const tzSuffix = tz ? `@${tz}` : '';
    return `${routine.scheduleKind}:${dateStamp}@${pad2(hour)}:${pad2(minute)}${tzSuffix}`;
}

/**
 * Returns the execution bucket if the routine is currently due and has not yet
 * fired for that bucket; otherwise returns null.
 */
export function evaluateRoutineDueBucket(routine: ScheduledRoutine, nowMs: number): string | null {
    if (!routine.enabled) return null;
    if (!routine.sessionId.trim() || !routine.prompt.trim()) return null;
    if (typeof routine.maxRuns === 'number' && routine.maxRuns > 0 && (routine.runCount ?? 0) >= routine.maxRuns) {
        return null;
    }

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
    const suffix = typeof routine.maxRuns === 'number' && routine.maxRuns > 0
        ? (routine.maxRuns === 1 ? ' · 一次性' : ` · ${routine.runCount ?? 0}/${routine.maxRuns}次`)
        : '';
    if (routine.scheduleKind === 'cron') {
        const tzPart = routine.timezone?.trim() ? ` (${routine.timezone.trim()})` : '';
        return `Cron ${routine.cronExpression ?? ''}${tzPart}${suffix}`;
    }
    if (routine.scheduleKind === 'interval') {
        return `每 ${Math.max(5, routine.intervalMinutes ?? 60)} 分钟${suffix}`;
    }
    const { hour, minute } = parseTimeOfDay(routine.timeOfDay);
    const time = `${pad2(hour)}:${pad2(minute)}`;
    const tzPart = routine.timezone?.trim() ? ` (${routine.timezone.trim()})` : '';
    return `${routine.scheduleKind === 'weekdays' ? `工作日 ${time}` : `每天 ${time}`}${tzPart}${suffix}`;
}

export function formatNextRunLabel(routine: ScheduledRoutine, nowMs: number): string {
    if (!routine.enabled) return '已暂停';
    if (typeof routine.maxRuns === 'number' && routine.maxRuns > 0 && (routine.runCount ?? 0) >= routine.maxRuns) {
        return '已完成';
    }
    if (routine.scheduleKind === 'cron') {
        const nextMs = findNextCronRunMs(routine.cronExpression, nowMs, routine.timezone);
        if (!nextMs) return '表达式无效';
        const d = new Date(nowMs);
        const candidate = new Date(nextMs);
        const time = `${pad2(candidate.getHours())}:${pad2(candidate.getMinutes())}`;
        if (localDateStamp(candidate) === localDateStamp(d)) return `今天 ${time}`;
        const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
        if (localDateStamp(candidate) === localDateStamp(tomorrow)) return `明天 ${time}`;
        return `${candidate.getMonth() + 1}/${candidate.getDate()} ${time}`;
    }
    if (routine.scheduleKind === 'interval') {
        const intervalMs = Math.max(5, routine.intervalMinutes ?? 60) * 60_000;
        const anchor = routine.lastRunAt ?? nowMs;
        const nextMs = Math.max(nowMs, anchor + intervalMs);
        const d = new Date(nextMs);
        return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }
    const { hour, minute } = parseTimeOfDay(routine.timeOfDay);
    const tz = routine.timezone?.trim() || undefined;
    if (tz) {
        if (!isValidTimeZone(tz)) return '时区无效';
        const equivCron = `${minute} ${hour} * * ${routine.scheduleKind === 'weekdays' ? '1-5' : '*'}`;
        let nextMs = findNextCronRunMs(equivCron, nowMs, tz);
        if (nextMs && routine.lastBucket && routine.lastBucket === computeRoutineBucket(routine, nextMs)) {
            nextMs = findNextCronRunMs(equivCron, nextMs, tz);
        }
        if (!nextMs) return '表达式无效';
        const d = new Date(nowMs);
        const candidate = new Date(nextMs);
        const time = `${pad2(candidate.getHours())}:${pad2(candidate.getMinutes())}`;
        if (localDateStamp(candidate) === localDateStamp(d)) return `今天 ${time}`;
        const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
        if (localDateStamp(candidate) === localDateStamp(tomorrow)) return `明天 ${time}`;
        return `${candidate.getMonth() + 1}/${candidate.getDate()} ${time}`;
    }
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
    const cron = routine.scheduleKind === 'cron'
        ? (routine.cronExpression?.trim() || '0 9 * * *')
        : routine.scheduleKind === 'interval'
            ? `*/${Math.max(5, Math.min(59, routine.intervalMinutes ?? 60))} * * * *`
            : routine.scheduleKind === 'weekdays'
                ? `${minute} ${hour} * * 1-5`
                : `${minute} ${hour} * * *`;
    return [
        `请使用持久化工具 \`manage_routines\` 在本会话维护该定时巡检任务（名称：${routine.title}，支持跨重启自动恢复）：`,
        `- 周期：${formatRoutineScheduleSummary(routine)}（cron: \`${cron}\`${routine.timezone ? `, timezone: ${routine.timezone}` : ''}${routine.maxRuns ? `, max_runs: ${routine.maxRuns}` : ''}）`,
        `- 每次触发执行的指令：${routine.prompt}`,
        '确认写入服务端 KV 后回报下次触发时间。',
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
        if (session.shared || excludedSessionIds?.has(sessionId) || isHiddenSpecialistSession(session)) continue;
        const msgs = sessionMessages[sessionId]?.messages ?? [];
        const sessionTitle = resolveSessionTitle(session);
        for (const msg of msgs) {
            if (msg.kind !== 'tool-call') continue;
            const name = (msg.tool?.name ?? '').toLowerCase();
            if (!name.includes('schedule') && !name.includes('cron')) continue;
            const input = (msg.tool?.input && typeof msg.tool.input === 'object')
                ? (msg.tool.input as Record<string, unknown>)
                : {};
            const cleanStr = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/^"(.*)"$/, '$1') : '');
            const cronExpr = cleanStr(input.CronExpression)
                || cleanStr(input.cron)
                || (typeof input.DurationSeconds === 'number'
                    ? `in ${input.DurationSeconds}s`
                    : msg.tool?.name ?? 'schedule');
            const prompt = cleanStr(input.Prompt)
                || cleanStr(input.prompt)
                || (msg.tool?.description ?? '');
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

const ROUTINE_QUEUE_PREVIEW_LENGTH = 120;
const ROUTINE_QUEUE_PREVIEW_MIN_MATCH_LEN = 16;

function previewOfRoutineText(text: string): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > ROUTINE_QUEUE_PREVIEW_LENGTH
        ? flat.slice(0, ROUTINE_QUEUE_PREVIEW_LENGTH - 1) + '…'
        : flat;
}

export function routineCoalesceKey(routineId: string): string {
    return `routine:${routineId.trim()}`;
}

export function routineTitleCoalesceKey(title: string): string {
    return `routine-title:${title.replace(/\s+/g, ' ').trim().slice(0, 120)}`;
}

/**
 * Checks whether the same routine already has a waiting entry in a session's
 * queue snapshot (supports structured `coalesceKey` and legacy preview match).
 */
export function isRoutinePendingInQueue(
    queue: ReadonlyArray<{ key?: string; preview?: string; coalesceKey?: string }> | null | undefined,
    routine: Pick<ScheduledRoutine, 'id' | 'title' | 'prompt'>,
): boolean {
    if (!Array.isArray(queue) || queue.length === 0) return false;
    const idKey = routineCoalesceKey(routine.id);
    const titleKey = routineTitleCoalesceKey(routine.title);
    const promptPreview = previewOfRoutineText(routine.prompt);
    const legacyPreviews = new Set<string>();
    if (promptPreview.length >= ROUTINE_QUEUE_PREVIEW_MIN_MATCH_LEN) {
        legacyPreviews.add(promptPreview);
    }
    const zhPrefixed = previewOfRoutineText(`[定时巡检 · ${routine.title}] ${routine.prompt}`);
    if (zhPrefixed.length >= ROUTINE_QUEUE_PREVIEW_MIN_MATCH_LEN) legacyPreviews.add(zhPrefixed);
    const enPrefixed = previewOfRoutineText(`[Scheduled Routine · ${routine.title}] ${routine.prompt}`);
    if (enPrefixed.length >= ROUTINE_QUEUE_PREVIEW_MIN_MATCH_LEN) legacyPreviews.add(enPrefixed);
    const mailPrefixed = previewOfRoutineText(`[scheduled routine · ${routine.title}]`);
    if (mailPrefixed.length >= ROUTINE_QUEUE_PREVIEW_MIN_MATCH_LEN) legacyPreviews.add(mailPrefixed);

    return queue.some((item) => {
        if (!item || typeof item !== 'object') return false;
        if (typeof item.coalesceKey === 'string' && (item.coalesceKey === idKey || item.coalesceKey === titleKey)) {
            return true;
        }
        if (typeof item.preview === 'string' && !item.coalesceKey) {
            const p = item.preview.trim();
            if (legacyPreviews.has(p)) return true;
            if (
                p.startsWith(`[scheduled routine · ${routine.title}]`)
                || p.startsWith(`[定时巡检 · ${routine.title}]`)
                || p.startsWith(`[Scheduled Routine · ${routine.title}]`)
            ) {
                return true;
            }
        }
        return false;
    });
}
