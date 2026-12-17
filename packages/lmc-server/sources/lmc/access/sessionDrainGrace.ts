import { isSessionCurrentlyThinking, onSessionIdle } from './userTelemetry';

export const DEFAULT_GRACE_DRAIN_TTL_MS = 5 * 60_000;
const MAX_PENDING_DRAINS = 512;

export interface PendingSessionDrain {
    sessionId: string;
    accountId: string;
    sourceMachineId: string;
    engine: string;
    actorId: string;
    excludedMachineIds: string[];
    enqueuedAt: number;
    expiresAt: number;
    stopOnTurnEnd?: boolean;
}

export type PendingDrainTrigger = 'idle' | 'cleared' | 'expired';

export type PendingDrainExecutor = (entry: PendingSessionDrain, trigger: PendingDrainTrigger) => Promise<void>;

export type RevokedResumeDrainResult = {
    sessionId: string;
    machineId: string;
    previousMachineId: string;
    drained: true;
    reason: 'machine_grant_revoked';
};

export type RevokedResumeDrainHandler = (input: {
    actorId: string;
    sessionId: string;
    dispatch: (sessionId: string, opts?: { refresh?: boolean; replaceZombie?: boolean }) => Promise<void>;
}) => Promise<RevokedResumeDrainResult | null>;

export type MessageRouteDrainHandler = (input: {
    actorId: string;
    sessionId: string;
}) => Promise<'drained' | 'draining' | 'none'>;

export type SwitchEngineTargetCandidate = {
    machineId: string;
    hostOwnerId: string;
    hostName: string;
    clusterManaged: boolean;
};

export type SwitchEngineTargetResolver = (input: {
    accountId: string;
    engine: string;
}) => Promise<SwitchEngineTargetCandidate | null>;

export type SwitchHandoffBriefingCompiler = (input: {
    sessionId: string;
    accountId: string;
    dataEncryptionKey: Uint8Array;
    fromEngine: string;
    sourceHostLabel?: string | null;
}) => Promise<string | null>;

const pendingDrains = new Map<string, PendingSessionDrain>();
const drainingInFlight = new Map<string, PendingSessionDrain>();
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();

let pendingDrainExecutor: PendingDrainExecutor | null = null;
let revokedResumeDrainHandler: RevokedResumeDrainHandler | null = null;
let messageRouteDrainHandler: MessageRouteDrainHandler | null = null;
let switchEngineTargetResolver: SwitchEngineTargetResolver | null = null;
let switchHandoffBriefingCompiler: SwitchHandoffBriefingCompiler | null = null;

function clearTimer(sessionId: string): void {
    const timer = pendingTimers.get(sessionId);
    if (timer) {
        clearTimeout(timer);
        pendingTimers.delete(sessionId);
    }
}

function sweepExpired(now: number): void {
    for (const [sid, entry] of pendingDrains) {
        if (now >= entry.expiresAt) {
            pendingDrains.delete(sid);
            clearTimer(sid);
            if (pendingDrainExecutor) {
                void pendingDrainExecutor(entry, 'expired').catch(() => {});
            }
        }
    }
}

export function setPendingDrainExecutor(fn: PendingDrainExecutor | null): void {
    pendingDrainExecutor = fn;
}

export function setRevokedResumeDrainHandler(fn: RevokedResumeDrainHandler | null): void {
    revokedResumeDrainHandler = fn;
}

export function getRevokedResumeDrainHandler(): RevokedResumeDrainHandler | null {
    return revokedResumeDrainHandler;
}

export function setMessageRouteDrainHandler(fn: MessageRouteDrainHandler | null): void {
    messageRouteDrainHandler = fn;
}

export function getMessageRouteDrainHandler(): MessageRouteDrainHandler | null {
    return messageRouteDrainHandler;
}

export function setSwitchEngineTargetResolver(fn: SwitchEngineTargetResolver | null): void {
    switchEngineTargetResolver = fn;
}

export function getSwitchEngineTargetResolver(): SwitchEngineTargetResolver | null {
    return switchEngineTargetResolver;
}

export function setSwitchHandoffBriefingCompiler(fn: SwitchHandoffBriefingCompiler | null): void {
    switchHandoffBriefingCompiler = fn;
}

export function getSwitchHandoffBriefingCompiler(): SwitchHandoffBriefingCompiler | null {
    return switchHandoffBriefingCompiler;
}

export function registerPendingDrain(input: {
    sessionId: string;
    accountId: string;
    sourceMachineId: string;
    engine: string;
    actorId: string;
    excludedMachineIds: readonly string[];
    ttlMs?: number;
    now?: number;
    stopOnTurnEnd?: boolean;
}): PendingSessionDrain {
    const now = input.now ?? Date.now();
    sweepExpired(now);

    const existing = pendingDrains.get(input.sessionId);
    const mergedExcluded = Array.from(new Set([
        input.sourceMachineId,
        ...(existing?.excludedMachineIds ?? []),
        ...input.excludedMachineIds,
    ]));
    const ttlMs = Math.max(1_000, Math.min(DEFAULT_GRACE_DRAIN_TTL_MS, input.ttlMs ?? DEFAULT_GRACE_DRAIN_TTL_MS));
    const expiresAt = existing ? Math.min(existing.expiresAt, now + ttlMs) : now + ttlMs;
    const remainingMs = Math.max(1, expiresAt - now);
    const entry: PendingSessionDrain = {
        sessionId: input.sessionId,
        accountId: input.accountId,
        sourceMachineId: input.sourceMachineId,
        engine: input.engine,
        actorId: input.actorId,
        excludedMachineIds: mergedExcluded,
        enqueuedAt: existing?.enqueuedAt ?? now,
        expiresAt,
        ...(input.stopOnTurnEnd || existing?.stopOnTurnEnd ? { stopOnTurnEnd: true } : {}),
    };

    if (!pendingDrains.has(input.sessionId) && pendingDrains.size >= MAX_PENDING_DRAINS) {
        const oldestKey = pendingDrains.keys().next().value;
        if (oldestKey !== undefined) {
            const evicted = pendingDrains.get(oldestKey);
            pendingDrains.delete(oldestKey);
            clearTimer(oldestKey);
            if (evicted && pendingDrainExecutor) void pendingDrainExecutor(evicted, 'expired').catch(() => {});
        }
    }

    pendingDrains.delete(input.sessionId);
    pendingDrains.set(input.sessionId, entry);
    clearTimer(input.sessionId);

    const armExpiryTimer = (delayMs: number) => {
        const timer = setTimeout(() => {
            const current = pendingDrains.get(input.sessionId);
            if (!current) {
                pendingTimers.delete(input.sessionId);
                return;
            }
            const nowMs = Date.now();
            if (current.expiresAt > nowMs) {
                armExpiryTimer(Math.max(1, current.expiresAt - nowMs));
                return;
            }
            pendingDrains.delete(input.sessionId);
            pendingTimers.delete(input.sessionId);
            if (pendingDrainExecutor) {
                void pendingDrainExecutor(current, 'expired').catch(() => {});
            }
        }, Math.max(1, delayMs));
        timer.unref?.();
        pendingTimers.set(input.sessionId, timer);
    };
    armExpiryTimer(remainingMs);

    return entry;
}

export function getPendingDrain(sessionId: string, now = Date.now()): PendingSessionDrain | null {
    const entry = pendingDrains.get(sessionId);
    if (!entry) return null;
    if (now >= entry.expiresAt) {
        pendingDrains.delete(sessionId);
        clearTimer(sessionId);
        if (pendingDrainExecutor) {
            void pendingDrainExecutor(entry, 'expired').catch(() => {});
        }
        return null;
    }
    return entry;
}

export function markDrainInFlight(entry: PendingSessionDrain): boolean {
    if (drainingInFlight.has(entry.sessionId)) return false;
    drainingInFlight.set(entry.sessionId, entry);
    return true;
}

export function clearDrainInFlight(sessionId: string): void {
    drainingInFlight.delete(sessionId);
}

export function isDrainInFlight(sessionId: string): boolean {
    return drainingInFlight.has(sessionId);
}

export function hasPendingDrainMatch(
    sessionId: string,
    match: { accountId: string; machineId: string; engine: string },
    now = Date.now(),
): boolean {
    const entry = getPendingDrain(sessionId, now) ?? drainingInFlight.get(sessionId) ?? null;
    if (!entry) return false;
    return (
        entry.accountId === match.accountId
        && entry.sourceMachineId === match.machineId
        && entry.engine === match.engine
    );
}

/**
 * Returns true strictly while a revoked session has an active grace-drain entry
 * AND is still mid-turn (`thinking === true`). Used exclusively to let an in-flight
 * turn finish before draining; never permits starting new turns on the revoked host.
 */
export function isActiveGraceDrain(
    sessionId: string,
    match: { accountId: string; machineId: string; engine: string },
    now = Date.now(),
): boolean {
    const entry = getPendingDrain(sessionId, now);
    if (!entry) return false;
    if (
        entry.accountId !== match.accountId
        || entry.sourceMachineId !== match.machineId
        || entry.engine !== match.engine
    ) {
        return false;
    }
    return isSessionCurrentlyThinking(sessionId, now);
}

export function consumePendingDrain(sessionId: string): PendingSessionDrain | null {
    const entry = pendingDrains.get(sessionId) ?? null;
    pendingDrains.delete(sessionId);
    clearTimer(sessionId);
    return entry;
}

export function clearPendingDrain(sessionId: string): boolean {
    clearTimer(sessionId);
    return pendingDrains.delete(sessionId);
}

export function listPendingDrains(now = Date.now()): PendingSessionDrain[] {
    sweepExpired(now);
    return Array.from(pendingDrains.values());
}

export function resetPendingDrainsForTest(): void {
    for (const sid of Array.from(pendingTimers.keys())) {
        clearTimer(sid);
    }
    pendingDrains.clear();
    drainingInFlight.clear();
}

onSessionIdle((event) => {
    const entry = pendingDrains.get(event.sessionId);
    if (!entry) return;
    pendingDrains.delete(event.sessionId);
    clearTimer(event.sessionId);
    if (pendingDrainExecutor) {
        void pendingDrainExecutor(entry, event.reason).catch(() => {});
    }
});
