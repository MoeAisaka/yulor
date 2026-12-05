import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { decodeBase64, encodeBase64, encrypt } from '@/api/encryption';
import { readPersistedSessions } from '@/persistence';
import { configuration } from '@/configuration';

export const ROUTINES_KV_KEY = 'lmc:routines:v1';
export const QUOTA_KV_KEY = 'lmc:quota-snapshot:v1';
export const MACHINE_CAPABILITIES_KV_KEY = 'lmc:machine-capabilities:v1';

export const ScheduledRoutineSchema = z.object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
    sessionId: z.string().min(1).max(128),
    prompt: z.string().min(1).max(4000),
    scheduleKind: z.enum(['interval', 'daily', 'weekdays']),
    intervalMinutes: z.number().int().min(5).max(1440).optional(),
    timeOfDay: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    enabled: z.boolean(),
    lastRunAt: z.number().nullable().optional(),
    lastBucket: z.string().nullable().optional(),
    lastStatus: z.enum(['ok', 'error']).nullable().optional(),
    lastError: z.string().max(300).nullable().optional(),
});

export type ScheduledRoutine = z.infer<typeof ScheduledRoutineSchema>;

export const RoutinesKvEnvelopeSchema = z.object({
    version: z.literal(1),
    updatedAt: z.number().optional(),
    routines: z.array(ScheduledRoutineSchema).max(50),
});

export type RoutinesKvEnvelope = z.infer<typeof RoutinesKvEnvelopeSchema>;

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
                    { headers, timeout: 15_000 },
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
): Promise<{ delivered: true; channel: 'local-session' } | { delivered: false; reason: string }> {
    const persisted = readPersistedSessions()[sessionId];
    if (!persisted?.encryptionKey) {
        return { delivered: false, reason: 'Session encryption key is not held on this machine' };
    }
    const key = decodeBase64(persisted.encryptionKey);
    const localId = randomUUID();
    const record = {
        role: 'user',
        localKey: localId,
        content: { type: 'text', text: prompt },
        meta: {
            sentFrom: 'web',
            displayText: `[定时巡检 · ${routineTitle}] ${prompt}`,
        },
    };
    const encrypted = encodeBase64(encrypt(key, persisted.encryptionVariant, record));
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
