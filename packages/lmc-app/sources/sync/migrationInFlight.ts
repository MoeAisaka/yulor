import { MIGRATION_TRANSFER_ACK_TIMEOUT_MS } from 'lmc-wire';

/**
 * Sessions that are between two machines right now.
 *
 * From the moment the old runner is released until the new one is reading
 * live messages, nobody is listening. A prompt sent in that gap is marked as
 * queued, exactly like one sent while an engine is busy, so the new runner
 * finds it by its missing release receipt and runs it. Kept free of sync/app
 * imports so the send path can ask without pulling in the migration code.
 */
const inFlight = new Map<string, number>();

/**
 * Outlasts a worst-case export + adopt transfer (2 x ack budget) plus post-adopt
 * settlement window; always cleared explicitly on completion or failure.
 */
export const MIGRATION_IN_FLIGHT_TTL_MS = MIGRATION_TRANSFER_ACK_TIMEOUT_MS * 2 + 120_000;

export function markMigrationInFlight(sessionId: string, now: number = Date.now()): void {
    inFlight.set(sessionId, now + MIGRATION_IN_FLIGHT_TTL_MS);
}

export function clearMigrationInFlight(sessionId: string): void {
    inFlight.delete(sessionId);
}

export function isMigrationInFlight(sessionId: string | undefined | null, now: number = Date.now()): boolean {
    if (!sessionId) return false;
    const until = inFlight.get(sessionId);
    if (until === undefined) return false;
    if (until > now) return true;
    inFlight.delete(sessionId);
    return false;
}
