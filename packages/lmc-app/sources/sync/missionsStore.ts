/**
 * One in-memory mission list shared by the dashboard and the composer goal bar,
 * so an action taken in either is visible in both without a second request.
 * Never persisted; cleared when the signed-in account changes.
 */
import * as React from 'react';
import type { AutopilotMission } from 'lmc-wire';
import { selectSessionMission } from '@/components/lmc/missionsViewModel';
import { listMissions } from './apiMissions';
import { sync } from './sync';

export interface MissionsSnapshot {
    missions: AutopilotMission[];
    loaded: boolean;
    failed: boolean;
}

const EMPTY: MissionsSnapshot = { missions: [], loaded: false, failed: false };
const STALE_MS = 15_000;

let snapshot: MissionsSnapshot = EMPTY;
let owner: string | null = null;
let fetchedAt = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: MissionsSnapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
}

const currentOwner = () => sync.getCredentials()?.token ?? null;

function ensureOwner(): string | null {
    const token = currentOwner();
    if (token !== owner) {
        owner = token;
        fetchedAt = 0;
        inFlight = null;
        publish(EMPTY);
    }
    return token;
}

/** A slow list response must not roll back a newer record returned by an action. */
function newest(incoming: AutopilotMission[]): AutopilotMission[] {
    const known = new Map(snapshot.missions.map((m) => [m.id, m]));
    return incoming.map((mission) => {
        const current = known.get(mission.id);
        return current && current.updatedAt > mission.updatedAt ? current : mission;
    });
}

export function refreshMissions(): Promise<void> {
    const token = ensureOwner();
    if (!token) return Promise.resolve();
    if (inFlight) return inFlight;
    const request = listMissions()
        .then((missions) => {
            if (currentOwner() !== token) return;
            fetchedAt = Date.now();
            publish({ missions: newest(missions), loaded: true, failed: false });
        })
        .catch(() => {
            if (currentOwner() !== token) return;
            publish({ ...snapshot, failed: true });
        })
        .finally(() => {
            if (inFlight === request) inFlight = null;
        });
    inFlight = request;
    return request;
}

export function applyMission(mission: AutopilotMission): void {
    ensureOwner();
    const others = snapshot.missions.filter((m) => m.id !== mission.id);
    publish({ ...snapshot, missions: [mission, ...others] });
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

const getSnapshot = () => snapshot;

/** Live list for an open dashboard: loads now, then keeps polling while mounted. */
export function useMissions(pollMs = 10_000): MissionsSnapshot {
    const value = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    React.useEffect(() => {
        void refreshMissions();
        const timer = setInterval(() => void refreshMissions(), pollMs);
        return () => clearInterval(timer);
    }, [pollMs]);
    return value;
}

/**
 * The open mission bound to a session. Checks once when the chat opens and only
 * keeps polling while there is one, so ordinary chats add no background traffic.
 */
export function useSessionMission(sessionId: string, enabled: boolean): AutopilotMission | null {
    const value = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const mission = React.useMemo(
        () => (enabled ? selectSessionMission(value.missions, sessionId) : null),
        [enabled, value.missions, sessionId],
    );
    React.useEffect(() => {
        if (enabled && Date.now() - fetchedAt > STALE_MS) void refreshMissions();
    }, [enabled, sessionId]);
    const bound = mission !== null;
    React.useEffect(() => {
        if (!bound) return;
        const timer = setInterval(() => void refreshMissions(), STALE_MS);
        return () => clearInterval(timer);
    }, [bound]);
    return mission;
}
