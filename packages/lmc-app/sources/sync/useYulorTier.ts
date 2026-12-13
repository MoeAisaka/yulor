/**
 * Shared, cached view of the signed-in account's capability tier.
 *
 * One request serves every surface (menu, account row, settings, dialogs): it is
 * deduplicated while in flight, reused for 60 seconds, dropped when the token
 * changes, never sent while signed out, and fails silently. Until the first
 * successful read `loaded` is false, so no surface claims a tier it cannot know.
 */
import * as React from 'react';
import { fetchPortableSshProfile } from './apiAccounts';
import { sync } from './sync';
import { resolveYulorTier, type YulorTierSummary } from '@/utils/lmc/yulorTier';

export interface YulorTierState {
    loaded: boolean;
    summary: YulorTierSummary;
}

const STALE_MS = 60_000;
const EMPTY_STATE: YulorTierState = { loaded: false, summary: resolveYulorTier(null) };

let state: YulorTierState = EMPTY_STATE;
let ownerToken: string | null = null;
let fetchedAt = 0;
let generation = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function currentToken(): string | null {
    return sync.getCredentials()?.token ?? null;
}

function emit() {
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** Another account's cached tier is never handed out, even before the next refresh. */
function getSnapshot(): YulorTierState {
    return ownerToken !== null && ownerToken === currentToken() ? state : EMPTY_STATE;
}

function adoptToken(token: string | null) {
    if (token === ownerToken) return;
    ownerToken = token;
    generation += 1;
    fetchedAt = 0;
    inFlight = null;
    state = EMPTY_STATE;
    emit();
}

export function refreshYulorTier(force = false): Promise<void> {
    const token = currentToken();
    adoptToken(token);
    if (!token) return Promise.resolve();
    if (!force) {
        if (inFlight) return inFlight;
        if (fetchedAt && Date.now() - fetchedAt < STALE_MS) return Promise.resolve();
    }

    // A forced refresh supersedes an older request, which may predate the change.
    generation += 1;
    const expected = generation;
    const task = (async () => {
        try {
            const res = await fetchPortableSshProfile();
            if (expected !== generation || currentToken() !== token) return;
            fetchedAt = Date.now();
            state = { loaded: true, summary: resolveYulorTier(res.profile?.devices) };
            emit();
        } catch {
            // Keep the last known tier; the next mount or forced refresh retries.
        }
    })().finally(() => {
        if (inFlight === task) inFlight = null;
    });
    inFlight = task;
    return task;
}

/** Call after bindings change. Keeps showing the last tier until the new one arrives. */
export function invalidateYulorTier(): void {
    fetchedAt = 0;
    generation += 1;
    inFlight = null;
    if (listeners.size > 0) void refreshYulorTier(true);
}

export function useYulorTier(options?: { enabled?: boolean }): YulorTierState {
    const enabled = options?.enabled ?? true;
    const snapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const token = currentToken();
    React.useEffect(() => {
        if (enabled) void refreshYulorTier();
    }, [enabled, token]);
    return snapshot;
}

export function __resetYulorTierForTest(): void {
    state = EMPTY_STATE;
    ownerToken = null;
    fetchedAt = 0;
    generation += 1;
    inFlight = null;
    listeners.clear();
}
