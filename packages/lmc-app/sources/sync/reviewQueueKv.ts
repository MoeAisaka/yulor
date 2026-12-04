import { create } from 'zustand';
import { z } from 'zod';
import { getServerUrl } from './serverConfig';
import { sync } from './sync';

export const REVIEW_QUEUE_KV_KEY = 'lmc:review-queue:v1';

export const ReviewQueueItemSchema = z.object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(160),
    summary: z.string().min(1).max(2000),
    kind: z.enum(['plan', 'diff', 'routine', 'alert', 'approval']),
    priority: z.enum(['low', 'normal', 'high']).default('normal'),
    status: z.enum(['open', 'approved', 'dismissed']).default('open'),
    scope: z.string().min(1).max(32).default('default'),
    sessionId: z.string().max(128).optional(),
    sessionTitle: z.string().max(160).optional(),
    machineId: z.string().max(128).optional(),
    actionHint: z.string().max(240).optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    resolvedAt: z.number().optional(),
    resolutionNote: z.string().max(1000).optional(),
});

export type ReviewQueueItem = z.infer<typeof ReviewQueueItemSchema>;

const ReviewQueueEnvelopeSchema = z.object({
    version: z.literal(1),
    updatedAt: z.number().optional(),
    items: z.array(ReviewQueueItemSchema).max(100),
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

export function parseReviewQueueValue(raw: string | null): ReviewQueueItem[] {
    if (!raw) return [];
    const candidates = [decodeUtf8Base64(raw), raw];
    for (const text of candidates) {
        try {
            const parsed = JSON.parse(text);
            const env = ReviewQueueEnvelopeSchema.safeParse(parsed);
            if (env.success) return env.data.items;
            const arr = z.array(ReviewQueueItemSchema).max(100).safeParse(parsed);
            if (arr.success) return arr.data;
        } catch {}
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

export async function readReviewQueueFromServerKv(): Promise<{ exists: boolean; version: number; items: ReviewQueueItem[] } | null> {
    const headers = authHeaders();
    if (!headers) return null;
    const base = getServerUrl().replace(/\/$/, '');
    const res = await fetch(`${base}/v1/kv/${encodeURIComponent(REVIEW_QUEUE_KV_KEY)}`, {
        method: 'GET',
        headers,
        cache: 'no-store',
    });
    if (res.status === 404) {
        return { exists: false, version: -1, items: [] };
    }
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || typeof data.value !== 'string') {
        return { exists: false, version: -1, items: [] };
    }
    return {
        exists: true,
        version: typeof data.version === 'number' ? data.version : 0,
        items: parseReviewQueueValue(data.value),
    };
}

export async function mutateReviewQueueInServerKv<T>(
    mutator: (current: ReviewQueueItem[]) => { next: ReviewQueueItem[]; result: T; changed?: boolean },
    maxAttempts = 6,
): Promise<{ items: ReviewQueueItem[]; version: number; result: T } | null> {
    const headers = authHeaders();
    if (!headers) return null;
    const base = getServerUrl().replace(/\/$/, '');
    let loaded = await readReviewQueueFromServerKv();
    if (!loaded) return null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const { next, result, changed = true } = mutator(loaded.items);
        if (!changed) {
            return { items: loaded.items, version: loaded.version, result };
        }
        const bounded = next.slice(0, 80);
        const payload = encodeUtf8Base64(JSON.stringify({
            version: 1,
            updatedAt: Date.now(),
            items: bounded,
        }));
        const res: Response = await fetch(`${base}/v1/kv`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                mutations: [{ key: REVIEW_QUEUE_KV_KEY, value: payload, version: loaded.version }],
            }),
        });
        if (res.ok) {
            const body: any = await res.json().catch(() => ({}));
            const nextVer: number = body?.results?.[0]?.version ?? loaded.version + 1;
            useReviewQueueStore.getState().setItems(bounded);
            return { items: bounded, version: nextVer, result };
        }
        if (res.status === 409) {
            const body: any = await res.json().catch(() => ({}));
            const first: any = body?.errors?.[0];
            loaded = {
                exists: typeof first?.value === 'string',
                version: typeof first?.version === 'number' ? first.version : loaded.version,
                items: parseReviewQueueValue(typeof first?.value === 'string' ? first.value : null),
            };
            continue;
        }
        return null;
    }
    return null;
}

interface ReviewQueueStoreState {
    items: ReviewQueueItem[];
    loading: boolean;
    lastFetchedAt: number;
    setItems: (items: ReviewQueueItem[]) => void;
    refresh: () => Promise<ReviewQueueItem[]>;
    resolveItem: (id: string, status: 'approved' | 'dismissed', note?: string) => Promise<boolean>;
    addItem: (draft: {
        title: string;
        summary: string;
        kind?: ReviewQueueItem['kind'];
        priority?: ReviewQueueItem['priority'];
        sessionId?: string;
        sessionTitle?: string;
        actionHint?: string;
    }) => Promise<boolean>;
}

export const useReviewQueueStore = create<ReviewQueueStoreState>((set) => ({
    items: [],
    loading: false,
    lastFetchedAt: 0,
    setItems: (items) => set({ items, lastFetchedAt: Date.now() }),
    refresh: async () => {
        set({ loading: true });
        try {
            const kv = await readReviewQueueFromServerKv();
            if (kv) {
                set({ items: kv.items, lastFetchedAt: Date.now() });
                return kv.items;
            }
            return [];
        } catch {
            return [];
        } finally {
            set({ loading: false });
        }
    },
    resolveItem: async (id, status, note) => {
        const res = await mutateReviewQueueInServerKv((current) => {
            const idx = current.findIndex((i) => i.id === id);
            if (idx < 0) return { next: current, result: false, changed: false };
            const now = Date.now();
            const next = [...current];
            next[idx] = {
                ...next[idx],
                status,
                updatedAt: now,
                resolvedAt: now,
                ...(note?.trim() ? { resolutionNote: note.trim().slice(0, 1000) } : {}),
            };
            return { next, result: true };
        });
        return Boolean(res?.result);
    },
    addItem: async (draft) => {
        const title = draft.title.trim().slice(0, 160);
        const summary = draft.summary.trim().slice(0, 2000);
        if (!title || !summary) return false;
        const now = Date.now();
        const item: ReviewQueueItem = {
            id: `rq-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
            title,
            summary,
            kind: draft.kind ?? 'approval',
            priority: draft.priority ?? 'normal',
            status: 'open',
            scope: 'default',
            ...(draft.sessionId ? { sessionId: draft.sessionId } : {}),
            ...(draft.sessionTitle ? { sessionTitle: draft.sessionTitle } : {}),
            ...(draft.actionHint?.trim() ? { actionHint: draft.actionHint.trim().slice(0, 240) } : {}),
            createdAt: now,
            updatedAt: now,
        };
        const res = await mutateReviewQueueInServerKv((current) => ({
            next: [item, ...current],
            result: true,
        }));
        return Boolean(res?.result);
    },
}));
