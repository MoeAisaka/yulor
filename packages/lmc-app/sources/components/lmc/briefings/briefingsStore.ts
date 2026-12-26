import * as React from 'react';
import { create } from 'zustand';
import { fetchBriefingsOverview, fetchPublicBriefingIssues, markBriefingIssueRead, type BriefingIssue, type BriefingsOverviewResponse } from '@/sync/apiBriefings';
import { sync } from '@/sync/sync';

const STALE_MS = 60_000;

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

export function loadBriefings(force = false): Promise<void> {
    const token = sync.getCredentials()?.token ?? null;
    if (useBriefingsStore.getState().token !== token) {
        generation += 1;
        inFlight = null;
        useBriefingsStore.setState({ token, overview: null, error: null, fetchedAt: 0 });
    }
    if (!token) return Promise.resolve();
    if (!force && (inFlight || Date.now() - useBriefingsStore.getState().fetchedAt < STALE_MS)) return inFlight ?? Promise.resolve();
    const mine = ++generation;
    const task = fetchBriefingsOverview().then(
        (overview) => { if (mine === generation) useBriefingsStore.setState({ overview, error: null, fetchedAt: Date.now() }); },
        (error: { status?: number }) => { if (mine === generation) useBriefingsStore.setState({ error: error?.status === 403 ? 'forbidden' : 'network' }); },
    ).finally(() => { if (inFlight === task) inFlight = null; });
    inFlight = task;
    return task;
}

export function useBriefings(enabled = true) {
    const { overview, error } = useBriefingsStore();
    React.useEffect(() => { if (enabled) void loadBriefings(); }, [enabled]);
    // Quietly tries again while the page is open, rather than leaving someone on an error.
    React.useEffect(() => {
        if (!enabled || error !== 'network') return;
        const timer = setInterval(() => void loadBriefings(true), 10_000);
        return () => clearInterval(timer);
    }, [enabled, error]);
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
