/**
 * One in-memory mission list shared by the dashboard and the chats,
 * so an action taken in either is visible in both without a second request.
 * Never persisted; cleared when the signed-in account changes.
 */
import * as React from 'react';
import type { AutopilotMission } from 'lmc-wire';
import { isTerminalMission, selectSessionMission } from '@/components/lmc/missionsViewModel';
import { getSessionMission, listMissions } from './apiMissions';
import { sync } from './sync';

export interface MissionsSnapshot {
    missions: AutopilotMission[];
    loaded: boolean;
    failed: boolean;
}

const EMPTY: MissionsSnapshot = { missions: [], loaded: false, failed: false };
const STALE_MS = 15_000;
const BOUND_POLL_MS = 6_000;

let snapshot: MissionsSnapshot = EMPTY;
let owner: string | null = null;
let fetchedAt = 0;
let inFlight: Promise<void> | null = null;
const sessionInFlight = new Map<string, Promise<void>>();
/** Counts records applied from actions, so a response to an older request cannot drop them. */
let revision = 0;
const appliedAt = new Map<string, number>();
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
        sessionInFlight.clear();
        appliedAt.clear();
        publish(EMPTY);
    }
    return token;
}

const appliedSince = (id: string, started: number) => (appliedAt.get(id) ?? 0) > started;

/** A slow list response must not roll back or drop a newer record returned by an action. */
function newest(incoming: AutopilotMission[], started: number): AutopilotMission[] {
    const known = new Map(snapshot.missions.map((m) => [m.id, m]));
    const listed = new Set(incoming.map((m) => m.id));
    const added = snapshot.missions.filter((m) => !listed.has(m.id) && appliedSince(m.id, started));
    return [...added, ...incoming.map((mission) => {
        const current = known.get(mission.id);
        return current && current.updatedAt > mission.updatedAt ? current : mission;
    })];
}

export function refreshMissions(): Promise<void> {
    const token = ensureOwner();
    if (!token) return Promise.resolve();
    if (inFlight) return inFlight;
    const started = revision;
    const request = listMissions()
        .then((missions) => {
            if (currentOwner() !== token) return;
            fetchedAt = Date.now();
            publish({ missions: newest(missions, started), loaded: true, failed: false });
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

/**
 * Asks only about one chat's mission. "None" also clears what this store still shows for that chat,
 * for example a mission that was finished or dismissed on another device.
 */
export function refreshSessionMission(sessionId: string): Promise<void> {
    const token = ensureOwner();
    if (!token) return Promise.resolve();
    const running = sessionInFlight.get(sessionId);
    if (running) return running;
    const started = revision;
    const request = getSessionMission(sessionId)
        .then((mission) => {
            if (currentOwner() !== token) return;
            if (mission) {
                const current = snapshot.missions.find((m) => m.id === mission.id);
                if (current && current.updatedAt > mission.updatedAt) return;
                publish({ ...snapshot, missions: [mission, ...snapshot.missions.filter((m) => m.id !== mission.id)] });
                return;
            }
            const kept = snapshot.missions.filter((m) => m.sessionId !== sessionId || isTerminalMission(m) || appliedSince(m.id, started));
            if (kept.length !== snapshot.missions.length) publish({ ...snapshot, missions: kept });
        })
        // The next poll or turn asks again; the chat keeps showing what it had.
        .catch(() => {})
        .finally(() => {
            if (sessionInFlight.get(sessionId) === request) sessionInFlight.delete(sessionId);
        });
    sessionInFlight.set(sessionId, request);
    return request;
}

export function applyMission(mission: AutopilotMission): void {
    ensureOwner();
    appliedAt.set(mission.id, ++revision);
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
 * The open mission bound to a chat, drafts included. Asks once when the chat opens and only keeps
 * polling while there is one, so ordinary chats add no background traffic.
 */
export function useSessionMission(sessionId: string, enabled: boolean): AutopilotMission | null {
    const value = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const mission = React.useMemo(
        () => (enabled ? selectSessionMission(value.missions, sessionId) : null),
        [enabled, value.missions, sessionId],
    );
    React.useEffect(() => {
        if (enabled && Date.now() - fetchedAt > STALE_MS) void refreshSessionMission(sessionId);
    }, [enabled, sessionId]);
    const bound = mission !== null;
    React.useEffect(() => {
        if (!bound) return;
        const timer = setInterval(() => void refreshSessionMission(sessionId), BOUND_POLL_MS);
        return () => clearInterval(timer);
    }, [bound, sessionId]);
    return mission;
}

/**
 * The same mission for a part of the chat that only shows it. Never asks the server: the chat around it
 * already does, and a second poll would double the traffic.
 */
export function useKnownSessionMission(sessionId: string): AutopilotMission | null {
    const read = () => selectSessionMission(snapshot.missions, sessionId);
    return React.useSyncExternalStore(subscribe, read, read);
}

/** Asks again when a turn ends: the agent may just have proposed a mission in its reply. */
export function useRefreshMissionAfterTurn(sessionId: string, running: boolean): void {
    const previous = React.useRef({ sessionId, running });
    React.useEffect(() => {
        const ended = previous.current.sessionId === sessionId && previous.current.running && !running;
        previous.current = { sessionId, running };
        if (ended) void refreshSessionMission(sessionId);
    }, [sessionId, running]);
}
