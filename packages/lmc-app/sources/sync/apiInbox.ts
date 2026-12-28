import * as React from 'react';
import { accountRequest } from './apiAccounts';
import { sync } from './sync';

export type InboxNotificationKind =
    | 'feedback_status'
    | 'feedback_reply'
    | 'community_reply'
    | 'community_featured'
    | 'marketplace_review'
    | 'marketplace_comment'
    | 'workshop_review'
    | 'workshop_royalty'
    | 'special_medal'
    | 'liaison_request'
    | 'liaison_reply'
    | 'liaison_auto_reply'
    | 'resource_hub_conflict'
    | 'resource_hub_followup'
    | 'resource_hub_topic'
    | 'resource_hub_review'
    | 'specialist_approval'
    | 'specialist_completed'
    | 'specialist_failed';

export type InboxTargetType = 'feedback' | 'plaza' | 'marketplace' | 'workshop' | 'honors' | 'liaison' | 'session' | 'specialist' | 'resource_hub';

export interface InboxNotificationTarget {
    type: InboxTargetType;
    id?: string | null;
}

export interface InboxNotificationItem {
    id: string;
    accountId: string;
    kind: InboxNotificationKind;
    title: string;
    body: string;
    statusBadge: string | null;
    target: InboxNotificationTarget | null;
    createdAt: number;
    readAt: number | null;
}

export interface InboxListResponse {
    items: InboxNotificationItem[];
    unreadCount: number;
    total: number;
}

export interface InboxStoreState {
    items: InboxNotificationItem[];
    unreadCount: number;
    total: number;
    loaded: boolean;
    loading: boolean;
    error: string | null;
}

const INBOX_BASE = '/v1/lmc/notifications/inbox';

export const fetchNotificationInbox = (options?: { filter?: 'all' | 'unread'; limit?: number }, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (options?.filter === 'unread') params.set('filter', 'unread');
    if (options?.limit && Number.isFinite(options.limit)) {
        params.set('limit', String(Math.max(1, Math.min(100, Math.floor(options.limit)))));
    }
    const qs = params.toString();
    return accountRequest<InboxListResponse>(qs ? `${INBOX_BASE}?${qs}` : INBOX_BASE, signal ? { signal } : undefined);
};

export const markInboxNotificationRead = (id: string) =>
    accountRequest<{ ok: true; unreadCount: number }>(`${INBOX_BASE}/${encodeURIComponent(id)}/read`, {
        method: 'POST',
        body: JSON.stringify({}),
    });

export const markAllInboxNotificationsRead = () =>
    accountRequest<{ ok: true; updatedCount: number; unreadCount: number }>(`${INBOX_BASE}/read-all`, {
        method: 'POST',
        body: JSON.stringify({}),
    });

export const deleteInboxNotification = (id: string) =>
    accountRequest<{ ok: true; unreadCount: number }>(`${INBOX_BASE}/${encodeURIComponent(id)}`, {
        method: 'DELETE',
    });

const INITIAL_STATE: InboxStoreState = {
    items: [],
    unreadCount: 0,
    total: 0,
    loaded: false,
    loading: false,
    error: null,
};

let state: InboxStoreState = INITIAL_STATE;
let inflight: Promise<InboxStoreState> | null = null;
let inflightToken: string | null = null;
let pendingRealtimeRefresh = false;
let pendingPostMutationRefresh = false;
let pendingPostMutationAnnounce = false;
let mutationSeq = 0;
const inFlightMutationIds = new Set<symbol>();
let watchers = 0;
let lastFetchedAt = 0;
let lastAccountToken: string | null = null;
const knownIds = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
    for (const listener of Array.from(listeners)) listener();
}

function setState(patch: Partial<InboxStoreState>): void {
    state = { ...state, ...patch };
    emit();
}

function schedulePostMutationResync(requestToken: string | null): void {
    if (inFlightMutationIds.size !== 0 || !pendingPostMutationRefresh) return;
    const announceNew = pendingPostMutationAnnounce;
    pendingPostMutationRefresh = false;
    pendingPostMutationAnnounce = false;
    if (requestToken && (lastAccountToken !== requestToken || sync.getCredentials()?.token !== requestToken)) {
        return;
    }
    void refreshInbox({ force: true, announceNew });
}

export function resetInboxStoreForTests(): void {
    state = INITIAL_STATE;
    inflight = null;
    inflightToken = null;
    pendingRealtimeRefresh = false;
    pendingPostMutationRefresh = false;
    pendingPostMutationAnnounce = false;
    mutationSeq = 0;
    inFlightMutationIds.clear();
    watchers = 0;
    lastFetchedAt = 0;
    lastAccountToken = null;
    knownIds.clear();
    listeners.clear();
}

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};
const getSnapshot = () => state;

export async function refreshInbox(options?: { force?: boolean; announceNew?: boolean }): Promise<InboxStoreState> {
    const creds = sync.getCredentials();
    if (!creds) {
        knownIds.clear();
        lastAccountToken = null;
        lastFetchedAt = 0;
        pendingRealtimeRefresh = false;
        pendingPostMutationRefresh = false;
        pendingPostMutationAnnounce = false;
        inFlightMutationIds.clear();
        mutationSeq += 1;
        if (state.loaded || state.unreadCount !== 0 || state.items.length > 0 || state.error !== null) {
            state = INITIAL_STATE;
            emit();
        }
        return state;
    }
    const requestToken = creds.token;
    if (lastAccountToken !== requestToken) {
        knownIds.clear();
        lastAccountToken = requestToken;
        lastFetchedAt = 0;
        pendingRealtimeRefresh = false;
        pendingPostMutationRefresh = false;
        pendingPostMutationAnnounce = false;
        inFlightMutationIds.clear();
        mutationSeq += 1;
        state = INITIAL_STATE;
        emit();
    }
    const now = Date.now();
    if (!options?.force && state.loaded && now - lastFetchedAt < 10_000) {
        return state;
    }
    if (inflight && inflightToken === requestToken) {
        if (options?.announceNew) pendingRealtimeRefresh = true;
        return inflight;
    }

    const hadLoadedBefore = state.loaded;
    const startMutationSeq = mutationSeq;
    const startedDuringMutation = inFlightMutationIds.size > 0;
    setState({ loading: true, error: null });
    inflightToken = requestToken;
    const req = fetchNotificationInbox({ limit: 100 })
        .then((res) => {
            if (lastAccountToken !== requestToken || sync.getCredentials()?.token !== requestToken) return state;
            if (startedDuringMutation || inFlightMutationIds.size > 0 || mutationSeq !== startMutationSeq) {
                pendingPostMutationRefresh = true;
                pendingPostMutationAnnounce = pendingPostMutationAnnounce || Boolean(options?.announceNew);
                if (state.loading) setState({ loading: false });
                return state;
            }
            const items = Array.isArray(res?.items) ? res.items : [];
            const unreadCount = Number.isFinite(res?.unreadCount) ? Math.max(0, Math.floor(res.unreadCount)) : 0;
            const total = Number.isFinite(res?.total) ? Math.max(0, Math.floor(res.total)) : items.length;
            const newlyArrived = hadLoadedBefore && options?.announceNew
                ? items.find((entry) => entry.readAt === null && !knownIds.has(entry.id))
                : undefined;
            for (const entry of items) knownIds.add(entry.id);
            lastFetchedAt = Date.now();
            setState({ items, unreadCount, total, loaded: true, loading: false, error: null });
            if (newlyArrived) {
                const msg = newlyArrived.body
                    ? `${newlyArrived.title} · ${newlyArrived.body}`
                    : newlyArrived.title;
                void import('@/components/lmc/Toast')
                    .then((m) => m.showToast(msg.slice(0, 90), 'info'))
                    .catch(() => {});
            }
            return state;
        })
        .catch((err) => {
            if (lastAccountToken !== requestToken || sync.getCredentials()?.token !== requestToken) return state;
            const message = err instanceof Error && err.message ? err.message : 'Failed to load notifications';
            setState({ loading: false, error: message });
            return state;
        })
        .finally(() => {
            if (inflight === req) {
                inflight = null;
                inflightToken = null;
            }
            if (lastAccountToken !== requestToken || sync.getCredentials()?.token !== requestToken) {
                return;
            }
            if (pendingRealtimeRefresh) {
                pendingRealtimeRefresh = false;
                void refreshInbox({ force: true, announceNew: true });
                return;
            }
            schedulePostMutationResync(requestToken);
        });
    inflight = req;
    return req;
}

/** Called from the socket layer when the server emits `lmc-inbox-changed`. */
export function handleRealtimeInboxChanged(): void {
    if (!sync.getCredentials()) return;
    if (watchers > 0 || state.loaded) {
        void refreshInbox({ force: true, announceNew: true });
    }
}

/** Silent resync after socket reconnect so missed events while offline are reflected. */
export function refreshInboxIfWatched(): void {
    if (!sync.getCredentials()) return;
    if (watchers > 0 || state.loaded) {
        void refreshInbox({ force: true, announceNew: false });
    }
}

export async function markInboxItemReadOptimistic(id: string): Promise<void> {
    const requestToken = sync.getCredentials()?.token ?? null;
    if (!requestToken) return;
    const target = state.items.find((entry) => entry.id === id);
    if (!target || target.readAt !== null) return;
    const mySeq = ++mutationSeq;
    const mutId = Symbol('markRead');
    inFlightMutationIds.add(mutId);
    const now = Date.now();
    setState({
        items: state.items.map((entry) => (entry.id === id ? { ...entry, readAt: now } : entry)),
        unreadCount: Math.max(0, state.unreadCount - 1),
    });
    try {
        const res = await markInboxNotificationRead(id);
        if (lastAccountToken !== requestToken || sync.getCredentials()?.token !== requestToken) return;
        if (mutationSeq === mySeq && Number.isFinite(res?.unreadCount)) {
            setState({ unreadCount: Math.max(0, Math.floor(res.unreadCount)) });
        }
    } catch {
        if (lastAccountToken !== requestToken || sync.getCredentials()?.token !== requestToken) return;
        if (mutationSeq === mySeq) {
            setState({
                items: state.items.map((entry) => (entry.id === id ? { ...entry, readAt: null } : entry)),
                unreadCount: state.unreadCount + 1,
            });
        } else {
            pendingPostMutationRefresh = true;
        }
    } finally {
        inFlightMutationIds.delete(mutId);
        schedulePostMutationResync(requestToken);
    }
}

export async function markAllInboxReadOptimistic(): Promise<boolean> {
    const requestToken = sync.getCredentials()?.token ?? null;
    if (!requestToken) return false;
    if (state.unreadCount === 0) return true;
    const mySeq = ++mutationSeq;
    const mutId = Symbol('markAllRead');
    inFlightMutationIds.add(mutId);
    const unreadIds = new Set(state.items.filter((entry) => entry.readAt === null).map((entry) => entry.id));
    const prevUnreadCount = state.unreadCount;
    const now = Date.now();
    setState({
        items: state.items.map((entry) => (entry.readAt === null ? { ...entry, readAt: now } : entry)),
        unreadCount: 0,
    });
    try {
        const res = await markAllInboxNotificationsRead();
        if (lastAccountToken !== requestToken || sync.getCredentials()?.token !== requestToken) return false;
        if (mutationSeq === mySeq && Number.isFinite(res?.unreadCount)) {
            setState({ unreadCount: Math.max(0, Math.floor(res.unreadCount)) });
        }
        return true;
    } catch {
        if (lastAccountToken !== requestToken || sync.getCredentials()?.token !== requestToken) return false;
        if (mutationSeq === mySeq) {
            setState({
                items: state.items.map((entry) => (unreadIds.has(entry.id) ? { ...entry, readAt: null } : entry)),
                unreadCount: prevUnreadCount,
            });
        } else {
            pendingPostMutationRefresh = true;
        }
        return false;
    } finally {
        inFlightMutationIds.delete(mutId);
        schedulePostMutationResync(requestToken);
    }
}

export async function deleteInboxItemOptimistic(id: string): Promise<boolean> {
    const requestToken = sync.getCredentials()?.token ?? null;
    if (!requestToken) return false;
    const idx = state.items.findIndex((entry) => entry.id === id);
    if (idx === -1) return false;
    const target = state.items[idx];
    const mySeq = ++mutationSeq;
    const mutId = Symbol('deleteItem');
    inFlightMutationIds.add(mutId);
    setState({
        items: state.items.filter((entry) => entry.id !== id),
        unreadCount: target.readAt === null ? Math.max(0, state.unreadCount - 1) : state.unreadCount,
        total: Math.max(0, state.total - 1),
    });
    try {
        const res = await deleteInboxNotification(id);
        if (lastAccountToken !== requestToken || sync.getCredentials()?.token !== requestToken) return false;
        if (mutationSeq === mySeq && Number.isFinite(res?.unreadCount)) {
            setState({ unreadCount: Math.max(0, Math.floor(res.unreadCount)) });
        }
        return true;
    } catch {
        if (lastAccountToken !== requestToken || sync.getCredentials()?.token !== requestToken) return false;
        if (mutationSeq === mySeq) {
            const restored = state.items.some((entry) => entry.id === id)
                ? state.items
                : [...state.items.slice(0, Math.min(idx, state.items.length)), target, ...state.items.slice(Math.min(idx, state.items.length))];
            setState({
                items: restored,
                unreadCount: target.readAt === null ? state.unreadCount + 1 : state.unreadCount,
                total: state.total + 1,
            });
        } else {
            pendingPostMutationRefresh = true;
        }
        return false;
    } finally {
        inFlightMutationIds.delete(mutId);
        schedulePostMutationResync(requestToken);
    }
}

export function useInboxStore(autoLoad = true): InboxStoreState {
    const snap = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    React.useEffect(() => {
        if (!autoLoad) return;
        watchers += 1;
        if (sync.getCredentials()) void refreshInbox();
        return () => { watchers = Math.max(0, watchers - 1); };
    }, [autoLoad]);
    return snap;
}

export function useUnreadInboxCount(enabled = true): number {
    const snap = useInboxStore(enabled);
    return enabled ? snap.unreadCount : 0;
}

export function formatInboxBadgeCount(count: number): string {
    return count > 99 ? '99+' : String(Math.max(0, Math.floor(count)));
}
