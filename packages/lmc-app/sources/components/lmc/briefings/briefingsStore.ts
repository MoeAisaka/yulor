import * as React from 'react';
import { create } from 'zustand';
import { fetchBriefingsOverview, fetchPublicBriefingIssues, markBriefingIssueRead, type BriefingIssue, type BriefingsOverviewResponse } from '@/sync/apiBriefings';
import { sync } from '@/sync/sync';

const STALE_MS = 60_000;
const LIVE_REFRESH_MS = 30_000;

interface BriefingsState {
    /** Whose issues these are; another sign-in never sees them. */
    token: string | null;
    overview: BriefingsOverviewResponse | null;
    error: 'forbidden' | 'network' | null;
    fetchedAt: number;
}

export const useBriefingsStore = create<BriefingsState>(() => ({ token: null, overview: null, error: null, fetchedAt: 0 }));

let inFlight: Promise<void> | null = null;
let generation = 0;

export function loadBriefings(force = false, opts?: { background?: boolean }): Promise<void> {
    const token = sync.getCredentials()?.token ?? null;
    if (useBriefingsStore.getState().token !== token) {
        generation += 1;
        inFlight = null;
        useBriefingsStore.setState({ token, overview: null, error: null, fetchedAt: 0 });
    }
    if (!token) return Promise.resolve();
    // Background/polled refreshes reuse any already in-flight request for the same token
    // so slow networks never cancel or drop valid responses on overlapping ticks.
    if (inFlight && (!force || opts?.background)) return inFlight;
    if (!force && Date.now() - useBriefingsStore.getState().fetchedAt < STALE_MS) return Promise.resolve();
    const mine = ++generation;
    const task = fetchBriefingsOverview().then(
        (overview) => { if (mine === generation) useBriefingsStore.setState({ overview, error: null, fetchedAt: Date.now() }); },
        (error: { status?: number }) => {
            if (mine !== generation) return;
            if (error?.status === 403) {
                useBriefingsStore.setState({ error: 'forbidden' });
            } else if (!useBriefingsStore.getState().overview) {
                useBriefingsStore.setState({ error: 'network' });
            }
        },
    ).finally(() => { if (inFlight === task) inFlight = null; });
    inFlight = task;
    return task;
}

let networkRetryRefs = 0;
let networkRetryTimer: ReturnType<typeof setInterval> | null = null;
let liveRefreshRefs = 0;
let liveRefreshTimer: ReturnType<typeof setInterval> | null = null;

function isPageVisible(): boolean {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function syncBriefingsPollers(): void {
    if (networkRetryRefs > 0 && !networkRetryTimer) {
        networkRetryTimer = setInterval(() => {
            if (!isPageVisible()) return;
            if (useBriefingsStore.getState().error !== 'network') return;
            void loadBriefings(true, { background: true });
        }, 10_000);
    } else if (networkRetryRefs === 0 && networkRetryTimer) {
        clearInterval(networkRetryTimer);
        networkRetryTimer = null;
    }

    if (liveRefreshRefs > 0 && !liveRefreshTimer) {
        liveRefreshTimer = setInterval(() => {
            if (!isPageVisible()) return;
            if (useBriefingsStore.getState().error === 'forbidden') return;
            void loadBriefings(true, { background: true });
        }, LIVE_REFRESH_MS);
    } else if (liveRefreshRefs === 0 && liveRefreshTimer) {
        clearInterval(liveRefreshTimer);
        liveRefreshTimer = null;
    }
}

export function resetBriefingsPollersForTests(): void {
    networkRetryRefs = 0;
    liveRefreshRefs = 0;
    if (networkRetryTimer) { clearInterval(networkRetryTimer); networkRetryTimer = null; }
    if (liveRefreshTimer) { clearInterval(liveRefreshTimer); liveRefreshTimer = null; }
    inFlight = null;
}

export function useBriefings(enabled = true, options?: { liveRefresh?: boolean }) {
    const { overview, error } = useBriefingsStore();
    const liveRefresh = options?.liveRefresh === true;
    React.useEffect(() => { if (enabled) void loadBriefings(); }, [enabled]);
    // Quietly tries again while the page is open, via a single shared poller.
    React.useEffect(() => {
        if (!enabled || error !== 'network') return;
        networkRetryRefs += 1;
        syncBriefingsPollers();
        return () => {
            networkRetryRefs = Math.max(0, networkRetryRefs - 1);
            syncBriefingsPollers();
        };
    }, [enabled, error]);
    // Gentle shared 30s live refresh ONLY for explicit Reading Room subscribers while visible.
    React.useEffect(() => {
        if (!enabled || !liveRefresh || error === 'forbidden') return;
        liveRefreshRefs += 1;
        syncBriefingsPollers();
        return () => {
            liveRefreshRefs = Math.max(0, liveRefreshRefs - 1);
            syncBriefingsPollers();
        };
    }, [enabled, liveRefresh, error]);
    return { overview, error };
}

/** Issues for everyone, which every member finds in the resource center. */
export const usePublicBriefingsStore = create<{ token: string | null; issues: BriefingIssue[]; fetchedAt: number }>(() => ({ token: null, issues: [], fetchedAt: 0 }));
let publicAsk = 0;

export async function loadPublicBriefings(force = false): Promise<void> {
    const token = sync.getCredentials()?.token ?? null;
    if (usePublicBriefingsStore.getState().token !== token) usePublicBriefingsStore.setState({ token, issues: [], fetchedAt: 0 });
    if (!token || (!force && Date.now() - usePublicBriefingsStore.getState().fetchedAt < STALE_MS)) return;
    const mine = ++publicAsk;
    try {
        const { issues } = await fetchPublicBriefingIssues();
        if (mine === publicAsk && usePublicBriefingsStore.getState().token === token) usePublicBriefingsStore.setState({ issues, fetchedAt: Date.now() });
    } catch {
        // An older server, or no connection: the shelf stays as it was and the next visit asks again.
    }
}

/** Clears the unread mark at once; the server keeps the count of who opened what. */
export async function markRead(issue: BriefingIssue): Promise<void> {
    const apply = (patch: (overview: BriefingsOverviewResponse) => BriefingsOverviewResponse) => useBriefingsStore.setState((state) => (state.overview ? { overview: patch(state.overview) } : {}));
    const wasUnread = issue.status === 'published' && !issue.isRead;
    if (wasUnread) {
        const readAt = Date.now();
        const read = (item: BriefingIssue) => (item.id === issue.id ? { ...item, isRead: true, readAt } : item);
        usePublicBriefingsStore.setState((state) => ({ issues: state.issues.map(read) }));
        apply((overview) => ({
            ...overview,
            unreadCount: Math.max(0, overview.unreadCount - 1),
            issues: overview.issues.map(read),
            latestIssue: overview.latestIssue ? read(overview.latestIssue) : null,
        }));
    }
    const token = useBriefingsStore.getState().token;
    await markBriefingIssueRead(issue.id).then(
        ({ unreadCount }) => { if (useBriefingsStore.getState().token === token) apply((overview) => ({ ...overview, unreadCount })); },
        // Not recorded: the next visit shows it as unread again.
        () => { useBriefingsStore.setState({ fetchedAt: 0 }); usePublicBriefingsStore.setState({ fetchedAt: 0 }); },
    );
}
