/**
 * Who is working with one chat: digital specialists it dispatched and colleagues' AIs it talks to.
 * One answer per session, shared by everything that shows it. A failure leaves the header as it was.
 */
import * as React from 'react';
import { accountRequest } from './apiAccounts';
import { onLiaisonRealtime } from './apiLiaison';
import { onSpecialistsRealtime, type SpecialistRunStatus } from './apiSpecialists';
import { sync } from './sync';

/** An execution worker a lead specialist started. Its title stays encrypted, so the server only sends where it is. */
export interface SessionCollaborationChildWorker {
    sessionId: string;
    slot: number;
    active: boolean;
    updatedAt: number;
    canOpenSession: boolean;
}

export interface SessionCollaborationSpecialistItem {
    specialistId: string;
    name: string;
    role: string;
    icon: string;
    avatarUrl: string | null;
    serviceAccountId: string | null;
    status: SpecialistRunStatus;
    activeCount: number;
    totalRuns: number;
    latestRunId: string;
    latestTitle: string;
    progressNote: string | null;
    summary: string | null;
    error: string | null;
    specialistSessionId: string | null;
    canOpenSession: boolean;
    canApprove: boolean;
    pendingApproval: { id: string; reason: string; proposedAction: string; requestedAt: number } | null;
    /** Always an array once normalized; an older server does not send it. */
    childWorkers?: SessionCollaborationChildWorker[];
    updatedAt: number;
}

export type SessionCollaborationColleagueStatus = 'needs_approval' | 'active' | 'answered' | 'declined' | 'expired';

export interface SessionCollaborationColleagueItem {
    accountId: string;
    displayName: string;
    department: string | null;
    avatarUrl: string | null;
    direction: 'outbound' | 'inbound' | 'both';
    status: SessionCollaborationColleagueStatus;
    activeCount: number;
    requestCount: number;
    latestRequestId: string;
    latestSubject: string;
    latestKind: 'readonly_query' | 'coordinate';
    updatedAt: number;
}

export interface SessionCollaborationResponse {
    sessionId: string;
    summary: { totalParticipants: number; activeCount: number; needsAttentionCount: number; specialistCount: number; colleagueCount: number };
    specialists: SessionCollaborationSpecialistItem[];
    colleagues: SessionCollaborationColleagueItem[];
    updatedAt: number;
}

export const SESSION_COLLABORATION_POLL_MS = 10_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** A turn ending, a socket event and a tab coming back often arrive together; they are one question. */
const MIN_GAP_MS = 1_500;

const figure = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);

/** In the server's order (latest run first, then by slot), each session once. Anything the server does not state plainly counts as closed. */
function normalizeChildWorkers(value: unknown): SessionCollaborationChildWorker[] {
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const workers: SessionCollaborationChildWorker[] = [];
    for (const item of value as Array<Partial<SessionCollaborationChildWorker> | null>) {
        if (!item || typeof item.sessionId !== 'string' || !item.sessionId || seen.has(item.sessionId)) continue;
        seen.add(item.sessionId);
        workers.push({ sessionId: item.sessionId, slot: figure(item.slot), active: item.active === true, updatedAt: figure(item.updatedAt), canOpenSession: item.canOpenSession === true });
    }
    return workers;
}

/** Only what the header can draw is kept; an answer in another shape is no answer. */
export function normalizeSessionCollaboration(body: unknown, sessionId: string): SessionCollaborationResponse | null {
    const raw = body as Partial<SessionCollaborationResponse> | null;
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.specialists) || !Array.isArray(raw.colleagues)) return null;
    const specialists = raw.specialists.filter((item) => item && typeof item.specialistId === 'string' && typeof item.name === 'string')
        .map((item) => ({ ...item, childWorkers: normalizeChildWorkers(item.childWorkers) }));
    const colleagues = raw.colleagues.filter((item) => item && typeof item.accountId === 'string' && typeof item.displayName === 'string');
    const summary = (raw.summary ?? {}) as Partial<SessionCollaborationResponse['summary']>;
    return {
        sessionId,
        summary: {
            totalParticipants: specialists.length + colleagues.length,
            activeCount: figure(summary.activeCount),
            needsAttentionCount: figure(summary.needsAttentionCount),
            specialistCount: specialists.length,
            colleagueCount: colleagues.length,
        },
        specialists,
        colleagues,
        updatedAt: figure(raw.updatedAt),
    };
}

export async function fetchSessionCollaboration(sessionId: string, signal?: AbortSignal): Promise<SessionCollaborationResponse | null> {
    const body = await accountRequest<unknown>(`/v1/lmc/sessions/${encodeURIComponent(sessionId)}/collaboration`, signal ? { signal } : undefined);
    return normalizeSessionCollaboration(body, sessionId);
}

interface Entry {
    data: SessionCollaborationResponse | null;
    token: string | null;
    watchers: number;
    listeners: Set<() => void>;
    inflight: { task: Promise<void>; controller: AbortController } | null;
    askedAt: number;
}
const entries = new Map<string, Entry>();
const tokenNow = () => sync.getCredentials()?.token ?? null;
const entryOf = (sessionId: string): Entry => {
    let entry = entries.get(sessionId);
    if (!entry) {
        entry = { data: null, token: null, watchers: 0, listeners: new Set(), inflight: null, askedAt: 0 };
        entries.set(sessionId, entry);
    }
    return entry;
};
const put = (entry: Entry, data: SessionCollaborationResponse | null) => {
    if (entry.data === data) return;
    entry.data = data;
    entry.listeners.forEach((listener) => listener());
};

/** Asks once however many ask together. Never rejects: the header must not break over this. */
export function refreshSessionCollaboration(sessionId: string, options?: { force?: boolean }): Promise<void> {
    const entry = entries.get(sessionId);
    const token = tokenNow();
    if (!entry) return Promise.resolve();
    if (!token) {
        if (entry.inflight) {
            entry.inflight.controller.abort();
            entry.inflight = null;
        }
        entry.token = null;
        entry.askedAt = 0;
        put(entry, null);
        return Promise.resolve();
    }
    // Another sign-in never sees the previous one's collaborators, even while a request is in flight or throttled.
    const tokenChanged = entry.token !== token;
    if (tokenChanged) {
        if (entry.inflight) {
            entry.inflight.controller.abort();
            entry.inflight = null;
        }
        entry.token = token;
        entry.askedAt = 0;
        put(entry, null);
    }
    if (entry.watchers === 0) return Promise.resolve();
    if (entry.inflight) return entry.inflight.task;
    if (!tokenChanged && !options?.force && Date.now() - entry.askedAt < MIN_GAP_MS) return Promise.resolve();
    entry.askedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const mine: NonNullable<Entry['inflight']> = {
        controller,
        task: fetchSessionCollaboration(sessionId, controller.signal).then(
            (data) => { if (entry.inflight === mine && tokenNow() === token) put(entry, data); },
            (error: { status?: number } | null) => {
                // Gone or not allowed means there is nobody to show; a lost connection keeps the last answer.
                const status = error?.status;
                if (entry.inflight === mine && typeof status === 'number' && status >= 400 && status < 500) put(entry, null);
            },
        ).finally(() => {
            clearTimeout(timer);
            if (entry.inflight === mine) entry.inflight = null;
        }),
    };
    entry.inflight = mine;
    return mine.task;
}

function watch(sessionId: string): () => void {
    const entry = entryOf(sessionId);
    entry.watchers += 1;
    return () => {
        entry.watchers -= 1;
        if (entry.watchers > 0) return;
        // Nobody is left to read the answer.
        entry.inflight?.controller.abort();
        entry.inflight = null;
        if (entries.get(sessionId) === entry && entry.listeners.size === 0) entries.delete(sessionId);
    };
}

const hidden = () => typeof document !== 'undefined' && document.hidden === true;

/**
 * The collaborators of one chat, or null while there is nothing to show.
 * Asks on mount and when the chat changes, again when a specialist or liaison event arrives, and every
 * ten seconds only while someone is at work or the roster is open. A hidden tab asks nothing.
 */
export function useSessionCollaboration(sessionId: string, enabled: boolean, options?: { open?: boolean }): SessionCollaborationResponse | null {
    const subscribe = React.useCallback((listener: () => void) => {
        const entry = entryOf(sessionId);
        entry.listeners.add(listener);
        return () => {
            entry.listeners.delete(listener);
            if (entry.watchers === 0 && entry.listeners.size === 0 && entries.get(sessionId) === entry) entries.delete(sessionId);
        };
    }, [sessionId]);
    const read = React.useCallback(() => {
        const entry = entries.get(sessionId);
        const token = tokenNow();
        if (!entry || !token || entry.token !== token) return null;
        return entry.data;
    }, [sessionId]);
    const data = React.useSyncExternalStore(subscribe, read, read);
    const open = options?.open === true;

    React.useEffect(() => {
        if (!enabled || !sessionId) return;
        const release = watch(sessionId);
        void refreshSessionCollaboration(sessionId, { force: true });
        const offSpecialists = onSpecialistsRealtime(() => { if (!hidden()) void refreshSessionCollaboration(sessionId); });
        const offLiaison = onLiaisonRealtime(() => { if (!hidden()) void refreshSessionCollaboration(sessionId); });
        const onVisible = () => { if (!hidden()) void refreshSessionCollaboration(sessionId); };
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
        return () => {
            offSpecialists();
            offLiaison();
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
            release();
        };
    }, [sessionId, enabled]);

    React.useEffect(() => { if (enabled && open) void refreshSessionCollaboration(sessionId); }, [sessionId, enabled, open]);

    const busy = (data?.summary.activeCount ?? 0) > 0 || (data?.summary.needsAttentionCount ?? 0) > 0;
    React.useEffect(() => {
        if (!enabled || !(busy || open)) return;
        const timer = setInterval(() => { if (!hidden()) void refreshSessionCollaboration(sessionId, { force: true }); }, SESSION_COLLABORATION_POLL_MS);
        return () => clearInterval(timer);
    }, [sessionId, enabled, busy, open]);

    return enabled ? data : null;
}

export function resetSessionCollaborationForTests(): void {
    entries.forEach((entry) => entry.inflight?.controller.abort());
    entries.clear();
}
