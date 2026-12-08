import { describe, expect, it } from 'vitest';
import type { Session } from '@/sync/storageTypes';
import {
    collectWorkingHubIds,
    findWorkingHubWorkers,
    isHubWorkerWorking,
    resolveHubTurnElapsed,
} from './hubWorkerActivity';

function makeSession(overrides: Partial<Session> & { id: string }): Session {
    return {
        seq: 1,
        createdAt: 1_000,
        updatedAt: 1_000,
        active: true,
        activeAt: 1_000,
        metadata: null,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        ...overrides,
    };
}

describe('hubWorkerActivity', () => {
    it('detects working hub when bound worker is thinking even though the hub itself paused', () => {
        const now = 1_700_000_000_000;
        const worker = makeSession({
            id: 'w-1',
            thinking: true,
            thinkingAt: now - 30_000,
            turnLifecycle: {
                seq: 1,
                thinking: true,
                timing: { startedAt: now - 60_000, endedAt: null, startSeq: 1, approximate: false, status: 'running' },
            },
        });
        const hub = makeSession({
            id: 'h-1',
            thinking: false,
            metadata: {
                path: '/work',
                host: 'mac',
                orchestration: {
                    role: 'hub',
                    workers: [{ sessionId: 'w-1', duty: '评审' }],
                    board: [{ id: 't1', counterpart: 'w-1', state: 'dispatched', updatedAt: now - 55_000 }],
                },
            } as any,
        });

        const workers = findWorkingHubWorkers(hub, [hub, worker], now);
        expect(workers).toHaveLength(1);
        expect(workers[0].sessionId).toBe('w-1');
        expect(workers[0].startedAt).toBe(now - 60_000);
        expect(collectWorkingHubIds([hub, worker], now)).toEqual(new Set(['h-1']));
    });

    it('keeps shared hubs in working state when a freshly dispatched task is active on an unshared worker', () => {
        const now = 1_700_000_000_000;
        const sharedHub = makeSession({
            id: 'h-shared',
            thinking: false,
            shared: { ownerAccountId: 'member-1', actions: ['read'] } as any,
            metadata: {
                path: '/work',
                host: 'mac',
                orchestration: {
                    role: 'hub',
                    workers: [{ sessionId: 'w-hidden', duty: '研发' }],
                    board: [{ id: 't1', counterpart: 'w-hidden', state: 'dispatched', updatedAt: now - 45_000 }],
                },
            } as any,
        });

        const workers = findWorkingHubWorkers(sharedHub, [sharedHub], now);
        expect(workers).toHaveLength(1);
        expect(workers[0]).toMatchObject({ sessionId: 'w-hidden', session: null, startedAt: now - 45_000 });
        expect(collectWorkingHubIds([sharedHub], now)).toEqual(new Set(['h-shared']));

        // Expired dispatch (>10m) clears cleanly
        expect(collectWorkingHubIds([sharedHub], now + 11 * 60_000).size).toBe(0);
    });

    it('promotes completed hub turnElapsed to running while a worker continues executing', () => {
        const now = 1_700_000_000_000;
        const hubLifecycle = {
            seq: 2,
            thinking: false,
            timing: {
                startedAt: now - 400_000,
                endedAt: now - 220_000,
                startSeq: 1,
                approximate: false,
                status: 'completed' as const,
            },
        };
        const baseCompleted = {
            startedAt: now - 400_000,
            endedAt: now - 220_000,
            approximate: false,
            status: 'completed' as const,
        };
        const workingWorker = {
            sessionId: 'w-1',
            session: makeSession({ id: 'w-1', thinking: true }),
            startedAt: now - 210_000, // dispatched 10s after hub finished dispatch turn
        };

        const resolved = resolveHubTurnElapsed(baseCompleted, hubLifecycle, [workingWorker]);
        expect(resolved).toEqual({
            startedAt: now - 400_000,
            endedAt: null,
            approximate: false,
            status: 'running',
        });

        // When worker is no longer running, falls back to base completed elapsed
        expect(resolveHubTurnElapsed(baseCompleted, hubLifecycle, [])).toBe(baseCompleted);

        // Idle non-dispatched worker does not trigger running
        expect(isHubWorkerWorking({ thinking: false, presence: 'online' }, { state: 'reported', updatedAt: now }, false, now)).toBe(false);
    });
});
