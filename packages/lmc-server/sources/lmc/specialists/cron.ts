/**
 * Standard 5-field cron parser and timezone-aware catch-up matcher for server-side
 * Digital Specialist schedules (`min hour dom month dow`).
 */

export interface ParsedSpecialistCron {
    minute: Set<number>;
    hour: Set<number>;
    dom: Set<number>;
    month: Set<number>;
    dow: Set<number>;
    domWildcard: boolean;
    dowWildcard: boolean;
}

export interface ZonedCronParts {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    dow: number;
}

const CRON_CATCHUP_MINUTES = 5;
const WEEKDAY_MAP: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
};
const tzFormatterCache = new Map<string, Intl.DateTimeFormat>();

function pad2(n: number): string {
    return String(n).padStart(2, '0');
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
    const parts = trimmed.split(',');
    for (const part of parts) {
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

export function parseSpecialistCron(expr?: string | null): ParsedSpecialistCron | null {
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

export function isValidSpecialistTimeZone(timeZone?: string | null): boolean {
    if (!timeZone || !timeZone.trim()) return true;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: timeZone.trim() });
        return true;
    } catch {
        return false;
    }
}

export function getZonedCronParts(ms: number, timeZone?: string | null): ZonedCronParts {
    const tz = timeZone?.trim() || 'Asia/Shanghai';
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
        if (tzFormatterCache.size >= 64) tzFormatterCache.clear();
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

function cronMatchesParts(parsed: ParsedSpecialistCron, parts: ZonedCronParts): boolean {
    if (!parsed.month.has(parts.month)) return false;
    if (!parsed.hour.has(parts.hour)) return false;
    if (!parsed.minute.has(parts.minute)) return false;
    const domMatch = parsed.dom.has(parts.day);
    const dowMatch = parsed.dow.has(parts.dow);
    if (!parsed.domWildcard && !parsed.dowWildcard) {
        return domMatch || dowMatch;
    }
    return domMatch && dowMatch;
}

/**
 * Evaluates whether a specialist's cron schedule is due within the 5-minute catch-up window
 * and has not yet fired for that minute slot.
 */
export function evaluateSpecialistCronDue(input: {
    cronExpression: string;
    timezone?: string | null;
    lastRunSlot?: string | null;
    lastRunAt?: number | null;
    createdAt?: number;
    scheduleUpdatedAt?: number | null;
    nowMs: number;
}): { slot: string; dueAtMs: number } | null {
    const parsed = parseSpecialistCron(input.cronExpression);
    if (!parsed) return null;
    const tz = input.timezone?.trim() || 'Asia/Shanghai';
    if (!isValidSpecialistTimeZone(tz)) return null;

    const nowMinMs = Math.floor(input.nowMs / 60_000) * 60_000;
    const createdFloor = typeof input.createdAt === 'number' && input.createdAt > 0
        ? Math.floor(input.createdAt / 60_000) * 60_000
        : 0;
    const updatedFloor = typeof input.scheduleUpdatedAt === 'number' && input.scheduleUpdatedAt > 0
        ? Math.ceil(input.scheduleUpdatedAt / 60_000) * 60_000
        : 0;
    const minEligibleMs = Math.max(createdFloor, updatedFloor);
    const lastRunAt = typeof input.lastRunAt === 'number' && Number.isFinite(input.lastRunAt) && input.lastRunAt > 0
        ? input.lastRunAt
        : 0;
    // Never re-fire on or before the UTC minute that already ran.
    const lastRunMinFloor = lastRunAt > 0 ? Math.floor(lastRunAt / 60_000) * 60_000 : 0;

    for (let offset = 0; offset <= CRON_CATCHUP_MINUTES; offset += 1) {
        const candidateMs = nowMinMs - offset * 60_000;
        if (minEligibleMs > 0 && candidateMs < minEligibleMs) continue;
        if (lastRunMinFloor > 0 && candidateMs <= lastRunMinFloor) continue;
        const parts = getZonedCronParts(candidateMs, tz);
        if (!cronMatchesParts(parsed, parts)) continue;
        // Include UTC epoch minute alongside local wall-clock timestamp so each matched minute
        // produces a distinct slot key inside the catch-up window.
        const slot = `cron:${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}@${tz}#${Math.floor(candidateMs / 60_000)}`;
        if (slot === input.lastRunSlot) return null;
        return { slot, dueAtMs: candidateMs };
    }
    return null;
}
