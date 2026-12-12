import { describe, expect, it } from 'vitest';
import { clearMigrationInFlight, isMigrationInFlight, markMigrationInFlight, MIGRATION_IN_FLIGHT_TTL_MS } from './migrationInFlight';
import { resolveSessionSendIntent } from './sessionState';

describe('sends while a session moves between machines', () => {
    const idle = { id: 'moving', thinking: false, agentState: { runtime: { phase: 'idle' } }, metadata: { sessionCapabilities: { turnQueue: true } } } as any;

    it('marks a plain send as queued only while the session is in flight', () => {
        expect(resolveSessionSendIntent(idle, 'chat')).toBeUndefined();
        markMigrationInFlight('moving');
        expect(resolveSessionSendIntent(idle, 'chat')).toBe('queue');
        expect(resolveSessionSendIntent(idle, 'option')).toBe('queue');
        // Another session, and sends that are not prompts, are untouched.
        expect(resolveSessionSendIntent({ ...idle, id: 'other' }, 'chat')).toBeUndefined();
        expect(resolveSessionSendIntent(idle, 'native-answer')).toBeUndefined();
        expect(resolveSessionSendIntent(idle, 'chat', 'interrupt')).toBe('interrupt');
        // A runner that cannot queue would never release the mark.
        expect(resolveSessionSendIntent({ ...idle, metadata: {} }, 'chat')).toBeUndefined();
        clearMigrationInFlight('moving');
        expect(resolveSessionSendIntent(idle, 'chat')).toBeUndefined();
    });

    it('lets a mark expire so a failed handover cannot queue sends for good', () => {
        markMigrationInFlight('stuck', 1_000);
        expect(isMigrationInFlight('stuck', 1_000 + MIGRATION_IN_FLIGHT_TTL_MS - 1)).toBe(true);
        expect(isMigrationInFlight('stuck', 1_000 + MIGRATION_IN_FLIGHT_TTL_MS)).toBe(false);
        expect(isMigrationInFlight('stuck', 1_001)).toBe(false);
        expect(isMigrationInFlight(undefined)).toBe(false);
    });
});
