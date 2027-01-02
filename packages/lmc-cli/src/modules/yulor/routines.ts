import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AgentPersonaIconSchema, sanitizeAgentPersonaText } from 'lmc-wire';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import { readPersistedSessions } from '@/persistence';
import { configuration } from '@/configuration';

export const ROUTINES_KV_KEY = 'lmc:routines:v1';
export const QUOTA_KV_KEY = 'lmc:quota-snapshot:v1';
export const MACHINE_CAPABILITIES_KV_KEY = 'lmc:machine-capabilities:v1';

export const ScheduledRoutineSchema = z.object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
    sessionId: z.string().min(1).max(128),
    prompt: z.string().min(1).max(8000),
    scheduleKind: z.enum(['interval', 'daily', 'weekdays', 'cron']),
    intervalMinutes: z.number().int().min(5).max(1440).optional(),
    timeOfDay: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    cronExpression: z.string().max(120).optional(),
    timezone: z.string().max(64).optional(),
    maxRuns: z.number().int().min(1).max(10000).nullable().optional(),
    runCount: z.number().int().min(0).optional(),
    createdAt: z.number().optional(),
    enabled: z.boolean(),
    lastRunAt: z.number().nullable().optional(),
    lastBucket: z.string().nullable().optional(),
    lastStatus: z.enum(['ok', 'error']).nullable().optional(),
    lastError: z.string().max(300).nullable().optional(),
    executionMode: z.enum(['direct', 'isolated_worker']).optional(),
    reportToHub: z.enum(['always', 'on_change_or_error', 'never']).optional(),
    workerSessionId: z.string().max(128).nullable().optional(),
    lastSummary: z.string().max(300).nullable().optional(),
    pendingRunAt: z.number().nullable().optional(),
    agentName: z.string().max(32).nullable().optional().catch(undefined),
    agentRole: z.string().max(24).nullable().optional().catch(undefined),
    agentIcon: AgentPersonaIconSchema.nullable().optional().catch(undefined),
});

export type ScheduledRoutine = z.infer<typeof ScheduledRoutineSchema>;

export const RoutinesKvEnvelopeSchema = z.object({
    version: z.literal(1),
    updatedAt: z.number().optional(),
    routines: z.array(ScheduledRoutineSchema).max(50),
});

export type RoutinesKvEnvelope = z.infer<typeof RoutinesKvEnvelopeSchema>;

const CATCHUP_WINDOW_MINUTES = 120;
const CRON_CATCHUP_MINUTES = 5;

function pad2(n: number): string {
    return String(n).padStart(2, '0');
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

/** Parse a standard 5-field cron expression (`min hour dom month dow`). */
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
const WEEKDAY_MAP: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
};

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

export function cronMatchesParts(parsed: ParsedCronExpression, parts: ZonedDateParts): boolean {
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

function cronDayMatches(parsed: ParsedCronExpression, parts: ZonedDateParts): boolean {
    if (!parsed.month.has(parts.month)) return false;
    const domMatch = parsed.dom.has(parts.day);
    const dowMatch = parsed.dow.has(parts.dow);
    if (!parsed.domWildcard && !parsed.dowWildcard) {
        return domMatch || dowMatch;
    }
    return domMatch && dowMatch;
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

export interface RoutineDueWindow {
    bucket: string;
    dueAtMs: number;
}

export function computeRoutineDue(routine: ScheduledRoutine, nowMs: number): RoutineDueWindow | null {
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
                return {
                    bucket: `cron:${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}@${tz ?? 'local'}`,
                    dueAtMs: candidateMs,
                };
            }
        }
        return null;
    }
    if (routine.scheduleKind === 'interval') {
        const intervalMs = Math.max(5, routine.intervalMinutes ?? 60) * 60_000;
        const bucketIdx = Math.floor(nowMs / intervalMs);
        const bucketStartMs = bucketIdx * intervalMs;
        const anchor = routine.lastRunAt ?? 0;
        const dueAtMs = anchor > 0
            ? Math.max(anchor + intervalMs, bucketStartMs)
            : (typeof routine.createdAt === 'number' && routine.createdAt > 0
                ? Math.max(routine.createdAt, bucketStartMs)
                : bucketStartMs);
        return {
            bucket: `interval:${bucketIdx}`,
            dueAtMs,
        };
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
    return {
        bucket: `${routine.scheduleKind}:${dateStamp}@${pad2(hour)}:${pad2(minute)}${tzSuffix}`,
        dueAtMs,
    };
}

export function computeRoutineBucket(routine: ScheduledRoutine, nowMs: number): string | null {
    return computeRoutineDue(routine, nowMs)?.bucket ?? null;
}

export function evaluateRoutineDue(routine: ScheduledRoutine, nowMs: number): RoutineDueWindow | null {
    if (!routine.enabled) return null;
    if (!routine.sessionId.trim() || !routine.prompt.trim()) return null;
    if (typeof routine.maxRuns === 'number' && routine.maxRuns > 0 && (routine.runCount ?? 0) >= routine.maxRuns) {
        return null;
    }

    if (routine.scheduleKind === 'interval') {
        const intervalMs = Math.max(5, routine.intervalMinutes ?? 60) * 60_000;
        const anchor = routine.lastRunAt ?? 0;
        if (anchor > 0 && nowMs - anchor < intervalMs) return null;
        const due = computeRoutineDue(routine, nowMs);
        if (!due || due.bucket === routine.lastBucket) return null;
        return due;
    }

    const due = computeRoutineDue(routine, nowMs);
    if (!due || due.bucket === routine.lastBucket) return null;
    return due;
}

export function evaluateRoutineDueBucket(routine: ScheduledRoutine, nowMs: number): string | null {
    return evaluateRoutineDue(routine, nowMs)?.bucket ?? null;
}

const MANUAL_RUN_FRESHNESS_MS = 10 * 60_000;

/** Returns true when a user/tool requested an immediate isolated run via KV within the last 10 minutes. */
export function hasPendingManualRoutineRun(routine: ScheduledRoutine, nowMs: number): boolean {
    if (!routine.sessionId.trim() || !routine.prompt.trim()) return false;
    return typeof routine.pendingRunAt === 'number'
        && Number.isFinite(routine.pendingRunAt)
        && routine.pendingRunAt > 0
        && nowMs - routine.pendingRunAt < MANUAL_RUN_FRESHNESS_MS;
}

function cleanPromptLabelFragment(value: unknown, maxLen: number): string | undefined {
    const clean = sanitizeAgentPersonaText(value, maxLen);
    if (!clean) return undefined;
    const stripped = clean.replace(/["`【】\[\]]/g, '').replace(/\s+/g, ' ').trim();
    return stripped.length > 0 ? stripped : undefined;
}

export function formatRoutinePersonaLabel(
    routine: Pick<ScheduledRoutine, 'title' | 'agentName' | 'agentRole'>,
): string {
    const role = cleanPromptLabelFragment(routine.agentRole, 24);
    const name = cleanPromptLabelFragment(routine.agentName, 32);
    const safeTitle = cleanPromptLabelFragment(routine.title, 120) ?? routine.title.trim();
    if (role && name) return `【${role}】${name}`;
    if (role) return `【${role}】${safeTitle}`;
    if (name) return `${name} · ${safeTitle}`;
    return safeTitle;
}

export function formatRoutineWorkerTitle(
    routine: Pick<ScheduledRoutine, 'title' | 'agentName' | 'agentRole'>,
): string {
    const role = cleanPromptLabelFragment(routine.agentRole, 24) || '巡检';
    const name = cleanPromptLabelFragment(routine.agentName, 32) || cleanPromptLabelFragment(routine.title, 120) || routine.title.trim();
    return `【${role}】${name}`.slice(0, 80);
}

/**
 * Wraps a scheduled routine prompt for execution inside an isolated Hub-bound child worker,
 * instructing the child node to update `last_summary` and deliver a concise 1-line conclusion
 * back to its Hub session according to `reportToHub` (default: `'always'`).
 */
export function buildIsolatedRoutineWorkerPrompt(
    routine: Pick<ScheduledRoutine, 'id' | 'title' | 'sessionId' | 'prompt' | 'reportToHub' | 'agentName' | 'agentRole'>,
): string {
    const displayLabel = formatRoutinePersonaLabel(routine);
    const policy = routine.reportToHub ?? 'always';
    const reportDirective = policy === 'never'
        ? `- 本巡检为静默模式：不要向中枢会话发送消息；若可调用 \`manage_routines\`，仅执行 \`manage_routines(action="upsert", id="${routine.id}", last_summary="<不超过100字的一行结论>")\` 记录本次结果。`
        : policy === 'on_change_or_error'
            ? `- 完成后：若可调用 \`manage_routines\`，更新 \`manage_routines(action="upsert", id="${routine.id}", last_summary="<不超过100字的一行结论>")\`；仅当发现异常、失败或关键指标变化时，再通过 \`send_to_session(session_id="${routine.sessionId}", message="[巡检汇报 · ${displayLabel}] <异常/变化>：<不超过120字的一行结论>")\` 回传中枢统筹。`
            : `- 完成后（无论正常或异常，每次必报）：\n  1. 调用 \`send_to_session(session_id="${routine.sessionId}", message="[巡检汇报 · ${displayLabel}] <正常/异常>：<不超过120字的一行极简结论>")\` 将一行结论回传给中枢会话统筹，不要粘贴冗长过程日志；\n  2. 若可调用 \`manage_routines\`，同步执行 \`manage_routines(action="upsert", id="${routine.id}", last_summary="<不超过100字的一行结论>")\` 刷新悬浮卡片摘要。`;

    return [
        `[中枢定时巡检独立执行节点 · ${displayLabel}]`,
        `你当前作为中枢会话（${routine.sessionId}）的独立巡检子节点运行，所有工具调用与排障过程均在当前节点内完成，不打断中枢主对话。`,
        reportDirective,
        '',
        '--- 巡检任务正文 ---',
        routine.prompt.trim(),
    ].join('\n');
}

export interface KvClient {
    get(key: string): Promise<{ value: string; version: number } | null>;
    set(key: string, value: string | null, expectedVersion: number): Promise<{ ok: true; version: number } | { ok: false; conflict: true; currentVersion: number; currentValue: string | null }>;
}

export function encodeKvUtf8(value: string): string {
    return Buffer.from(value, 'utf8').toString('base64');
}

export function decodeKvUtf8(encoded: string): string {
    return Buffer.from(encoded, 'base64').toString('utf8');
}

export function createHttpKvClient(token: string, serverUrl = configuration.serverUrl): KvClient {
    const base = serverUrl.replace(/\/$/, '');
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    return {
        async get(key: string) {
            try {
                const res = await axios.get<{ key: string; value: string; version: number } | null>(
                    `${base}/v1/kv/${encodeURIComponent(key)}`,
                    { headers, timeout: 15_000, ...(key === ROUTINES_KV_KEY ? { params: { missing: 'empty' } } : {}) },
                );
                if (!res.data || typeof res.data.value !== 'string') return null;
                return { value: decodeKvUtf8(res.data.value), version: res.data.version };
            } catch (error) {
                if (axios.isAxiosError(error) && error.response?.status === 404) return null;
                throw error;
            }
        },
        async set(key: string, value: string | null, expectedVersion: number) {
            try {
                const encoded = value === null ? null : encodeKvUtf8(value);
                const res = await axios.post<{ success: true; results: Array<{ key: string; version: number }> }>(
                    `${base}/v1/kv`,
                    { mutations: [{ key, value: encoded, version: expectedVersion }] },
                    { headers, timeout: 15_000 },
                );
                const nextVersion = res.data?.results?.[0]?.version ?? expectedVersion + 1;
                return { ok: true as const, version: nextVersion };
            } catch (error) {
                if (axios.isAxiosError(error) && error.response?.status === 409) {
                    const first = error.response.data?.errors?.[0];
                    return {
                        ok: false as const,
                        conflict: true as const,
                        currentVersion: typeof first?.version === 'number' ? first.version : expectedVersion,
                        currentValue: typeof first?.value === 'string' ? decodeKvUtf8(first.value) : null,
                    };
                }
                throw error;
            }
        },
    };
}

export function parseRoutinesEnvelope(raw: string | null): ScheduledRoutine[] {
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        const envelope = RoutinesKvEnvelopeSchema.safeParse(parsed);
        if (envelope.success) return envelope.data.routines;
        const list = z.array(ScheduledRoutineSchema).max(50).safeParse(parsed);
        if (list.success) return list.data;
    } catch {
        // Ignore malformed KV data rather than crashing the runner.
    }
    return [];
}

export async function readRoutinesFromKv(kv: KvClient): Promise<{ routines: ScheduledRoutine[]; version: number }> {
    const entry = await kv.get(ROUTINES_KV_KEY);
    if (!entry) return { routines: [], version: -1 };
    return { routines: parseRoutinesEnvelope(entry.value), version: entry.version };
}

export async function mutateRoutinesWithCas<T>(
    kv: KvClient,
    mutator: (current: ScheduledRoutine[]) => { next: ScheduledRoutine[]; result: T; changed?: boolean },
    maxAttempts = 6,
): Promise<{ routines: ScheduledRoutine[]; version: number; result: T }> {
    let loaded = await readRoutinesFromKv(kv);
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const { next, result, changed = true } = mutator(loaded.routines);
        if (!changed) {
            return { routines: loaded.routines, version: loaded.version, result };
        }
        const validated = z.array(ScheduledRoutineSchema).max(50).parse(next);
        const payload = JSON.stringify({ version: 1, updatedAt: Date.now(), routines: validated });
        const write = await kv.set(ROUTINES_KV_KEY, payload, loaded.version);
        if (write.ok) {
            return { routines: validated, version: write.version, result };
        }
        loaded = {
            routines: parseRoutinesEnvelope(write.currentValue),
            version: write.currentVersion,
        };
    }
    throw new Error('Concurrent routine update conflict; please retry.');
}

const ROUTINE_DISPLAY_HEADER_RE = /^\[(?:定时巡检|Scheduled Routine)\s*·\s*([^\]]+)\]/;
const ROUTINE_MAIL_HEADER_RE = /^\[scheduled routine\s*·\s*([^\]]+)\]/;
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
 * Derives a coalesce key for scheduled routine deliveries so repeated ticks
 * while a session is busy replace the single waiting entry instead of stacking.
 * Never returns a key for ordinary human prompts.
 */
export function deriveRoutineCoalesceKey(
    meta?: { routineId?: string | null; displayText?: string | null } | null,
    text?: string | null,
): string | undefined {
    const id = typeof meta?.routineId === 'string' ? meta.routineId.trim() : '';
    if (id) return routineCoalesceKey(id);
    if (typeof meta?.displayText === 'string') {
        const match = meta.displayText.trimStart().match(ROUTINE_DISPLAY_HEADER_RE);
        const title = match?.[1]?.trim();
        if (title) return routineTitleCoalesceKey(title);
    }
    if (typeof text === 'string') {
        const match = text.trimStart().match(ROUTINE_MAIL_HEADER_RE);
        const title = match?.[1]?.trim();
        if (title) return routineTitleCoalesceKey(title);
    }
    return undefined;
}

/**
 * Checks whether a routine already has a waiting copy in a session's queue snapshot.
 * Supports both structured `coalesceKey` (v1.2.325+) and legacy preview fallback.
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
            if (p.startsWith(`[scheduled routine · ${routine.title}]`) || p.startsWith(`[定时巡检 · ${routine.title}]`)) {
                return true;
            }
        }
        return false;
    });
}

/**
 * Fetches and decrypts a locally persisted session's authoritative metadata from
 * the center server using its stored encryption key. Returns null on any error
 * or when the key is not held locally.
 */
export async function fetchSessionMetadataFromServer(
    token: string,
    sessionId: string,
    serverUrl = configuration.serverUrl,
): Promise<Record<string, unknown> | null> {
    const persisted = readPersistedSessions()[sessionId];
    if (!persisted?.encryptionKey) return null;
    const base = serverUrl.replace(/\/$/, '');
    try {
        const res = await axios.get<{ session?: { metadata?: string | null } }>(
            `${base}/v1/sessions/${encodeURIComponent(sessionId)}`,
            {
                headers: { Authorization: `Bearer ${token}` },
                timeout: 8_000,
            },
        );
        const encryptedMetadata = res.data?.session?.metadata;
        if (typeof encryptedMetadata !== 'string' || !encryptedMetadata) return null;
        const key = decodeBase64(persisted.encryptionKey);
        const decrypted = decrypt(key, persisted.encryptionVariant, decodeBase64(encryptedMetadata));
        return decrypted && typeof decrypted === 'object' ? (decrypted as Record<string, unknown>) : null;
    } catch {
        return null;
    }
}

/**
 * Queries the target session's encrypted `agentState` on the center and checks
 * whether the same routine is already waiting in its queue. Fail-open on any
 * network/decryption error so a transient blip never blocks due routines.
 */
export async function isRoutineAlreadyQueuedOnLocalSession(
    token: string,
    sessionId: string,
    routine: Pick<ScheduledRoutine, 'id' | 'title' | 'prompt'>,
    serverUrl = configuration.serverUrl,
): Promise<boolean> {
    const persisted = readPersistedSessions()[sessionId];
    if (!persisted?.encryptionKey) return false;
    const base = serverUrl.replace(/\/$/, '');
    try {
        const res = await axios.get<{ session?: { active?: boolean; agentState?: string | null } }>(
            `${base}/v1/sessions/${encodeURIComponent(sessionId)}`,
            {
                headers: { Authorization: `Bearer ${token}` },
                timeout: 8_000,
            },
        );
        // Ignore stale queue snapshots left on inactive/stopped sessions.
        if (res.data?.session?.active !== true) return false;
        const encryptedState = res.data?.session?.agentState;
        if (typeof encryptedState !== 'string' || !encryptedState) return false;
        const key = decodeBase64(persisted.encryptionKey);
        const decrypted = decrypt(key, persisted.encryptionVariant, decodeBase64(encryptedState));
        if (!decrypted || typeof decrypted !== 'object') return false;
        return isRoutinePendingInQueue((decrypted as { queue?: Array<{ preview?: string; coalesceKey?: string }> }).queue, routine);
    } catch {
        return false;
    }
}

/**
 * Delivers a routine prompt to a target session held on this machine by writing
 * an encrypted user message directly into `/v3/sessions/:sessionId/messages`.
 * Returns `{ delivered: true, channel: 'local-session' }` when this machine holds
 * the session key, or `{ delivered: false, reason }` otherwise.
 */
export async function dispatchPromptToLocalSession(
    token: string,
    sessionId: string,
    prompt: string,
    routineTitle: string,
    serverUrl = configuration.serverUrl,
    options?: {
        missionDispatch?: boolean;
        routineId?: string;
        displayPrefix?: string;
        encryptionKeyBase64?: string;
        encryptionVariant?: 'dataKey' | 'legacy';
    },
): Promise<{ delivered: true; channel: 'local-session' } | { delivered: false; reason: string }> {
    const persisted = options?.encryptionKeyBase64 ? null : readPersistedSessions()[sessionId];
    const keyBase64 = options?.encryptionKeyBase64 || persisted?.encryptionKey;
    const variant: 'dataKey' | 'legacy' = options?.encryptionVariant ?? persisted?.encryptionVariant ?? 'dataKey';
    if (!keyBase64) {
        return { delivered: false, reason: 'Session encryption key is not held on this machine' };
    }
    const key = decodeBase64(keyBase64);
    const localId = randomUUID();
    const prefix = options?.displayPrefix?.trim();
    const record = {
        role: 'user',
        localKey: localId,
        content: { type: 'text', text: prompt },
        meta: {
            sentFrom: 'web',
            displayText: options?.missionDispatch
                ? `[Autopilot · ${routineTitle}]`
                : prefix
                    ? `[${prefix} · ${routineTitle}]`
                    : `[定时巡检 · ${routineTitle}] ${prompt}`,
            ...(options?.missionDispatch ? { missionDispatch: true } : {}),
            ...(!options?.missionDispatch && !prefix && options?.routineId ? { routineId: options.routineId } : {}),
        },
    };
    const encrypted = encodeBase64(encrypt(key, variant, record));
    const base = serverUrl.replace(/\/$/, '');
    await axios.post(
        `${base}/v3/sessions/${encodeURIComponent(sessionId)}/messages`,
        { messages: [{ localId, content: encrypted }] },
        {
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            timeout: 30_000,
        },
    );
    return { delivered: true, channel: 'local-session' };
}
