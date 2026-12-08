import { getServerUrl } from './serverConfig';
import { sync } from './sync';
import { ScheduledRoutineSchema, type ScheduledRoutine } from './settings';
import { z } from 'zod';

export const ROUTINES_KV_KEY = 'lmc:routines:v1';

const RoutinesKvEnvelopeSchema = z.object({
    version: z.literal(1),
    updatedAt: z.number().optional(),
    routines: z.array(ScheduledRoutineSchema).max(50),
});

function encodeUtf8Base64(text: string): string {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

function decodeUtf8Base64(b64: string): string {
    try {
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return new TextDecoder().decode(bytes);
    } catch {
        return b64;
    }
}

function parseRoutinesValue(raw: string | null): ScheduledRoutine[] {
    if (!raw) return [];
    const candidates = [decodeUtf8Base64(raw), raw];
    for (const text of candidates) {
        try {
            const parsed = JSON.parse(text);
            const env = RoutinesKvEnvelopeSchema.safeParse(parsed);
            if (env.success) return env.data.routines;
            const arr = z.array(ScheduledRoutineSchema).max(50).safeParse(parsed);
            if (arr.success) return arr.data;
        } catch {
            // Try next candidate
        }
    }
    return [];
}

function authHeaders(): Record<string, string> | null {
    const creds = sync.getCredentials();
    if (!creds?.token) return null;
    return {
        Authorization: `Bearer ${creds.token}`,
        'Content-Type': 'application/json',
    };
}

export interface AdminAccountRoutinesGroup {
    accountId: string;
    username: string | null;
    adminNote: string | null;
    role: string;
    enabled: boolean;
    isSelf: boolean;
    totalCount: number;
    enabledCount: number;
    updatedAt: number;
    routines: ScheduledRoutine[];
}

export interface AdminRoutinesSummary {
    totalAccounts: number;
    totalRoutines: number;
    totalEnabled: number;
    accounts: AdminAccountRoutinesGroup[];
}

export async function fetchAdminRoutinesSummary(): Promise<AdminRoutinesSummary | null> {
    const headers = authHeaders();
    if (!headers) return null;
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/routines`, {
        method: 'GET',
        headers,
        cache: 'no-store',
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || !Array.isArray(data.accounts)) return null;
    return data as AdminRoutinesSummary;
}

export async function adminToggleRoutine(accountId: string, routineId: string, enabled: boolean): Promise<boolean> {
    const headers = authHeaders();
    if (!headers) return false;
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/routines/${encodeURIComponent(accountId)}/${encodeURIComponent(routineId)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ enabled }),
    });
    return res.ok;
}

export async function adminDeleteRoutine(accountId: string, routineId: string): Promise<boolean> {
    const headers = authHeaders();
    if (!headers) return false;
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/lmc/admin/routines/${encodeURIComponent(accountId)}/${encodeURIComponent(routineId)}`, {
        method: 'DELETE',
        headers,
    });
    return res.ok;
}

export async function readRoutinesFromServerKv(): Promise<{ exists: boolean; version: number; routines: ScheduledRoutine[] } | null> {
    const headers = authHeaders();
    if (!headers) return null;
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/kv/${encodeURIComponent(ROUTINES_KV_KEY)}`, {
        method: 'GET',
        headers,
        cache: 'no-store',
    });
    if (res.status === 404) {
        return { exists: false, version: -1, routines: [] };
    }
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || typeof data.value !== 'string') {
        return { exists: false, version: -1, routines: [] };
    }
    return {
        exists: true,
        version: typeof data.version === 'number' ? data.version : 0,
        routines: parseRoutinesValue(data.value),
    };
}

export async function mutateRoutinesInServerKv<T>(
    mutator: (current: ScheduledRoutine[]) => { next: ScheduledRoutine[]; result: T; changed?: boolean },
    maxAttempts = 6,
): Promise<{ routines: ScheduledRoutine[]; version: number; result: T } | null> {
    const headers = authHeaders();
    if (!headers) return null;
    const base = getServerUrl().replace(/\/$/, '');
    let loaded: { exists: boolean; version: number; routines: ScheduledRoutine[] } | null = await readRoutinesFromServerKv();
    if (!loaded) return null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const { next, result, changed = true } = mutator(loaded.routines);
        if (!changed) {
            return { routines: loaded.routines, version: loaded.version, result };
        }
        const payload = encodeUtf8Base64(JSON.stringify({
            version: 1,
            updatedAt: Date.now(),
            routines: next.slice(0, 50),
        }));
        const res: Response = await fetch(`${base}/v1/kv`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                mutations: [{ key: ROUTINES_KV_KEY, value: payload, version: loaded.version }],
            }),
        });
        if (res.ok) {
            const body: any = await res.json().catch(() => ({}));
            const nextVer: number = body?.results?.[0]?.version ?? loaded.version + 1;
            return { routines: next.slice(0, 50), version: nextVer, result };
        }
        if (res.status === 409) {
            const body: any = await res.json().catch(() => ({}));
            const first: any = body?.errors?.[0];
            loaded = {
                exists: typeof first?.value === 'string',
                version: typeof first?.version === 'number' ? first.version : loaded.version,
                routines: parseRoutinesValue(typeof first?.value === 'string' ? first.value : null),
            };
            continue;
        }
        return null;
    }
    return null;
}

export async function writeRoutinesToServerKv(routines: ScheduledRoutine[]): Promise<void> {
    await mutateRoutinesInServerKv(() => ({ next: routines, result: null })).catch(() => {});
}
