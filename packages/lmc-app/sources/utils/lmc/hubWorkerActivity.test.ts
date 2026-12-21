import { describe, expect, it } from 'vitest';
import type { Session } from '@/sync/storageTypes';
import {
    collectWorkingHubIds,
    findWorkingHubWorkers,
    hasWorkerTurnEndedAfterDispatch,
    isHubWorkerWorking,
    resolveHubTurnElapsed,
    resolveInlineWorkerExecutionState,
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

    describe('start time of a reused worker', () => {
        const now = 1_700_000_000_000;
        const TEN_HOURS = 10 * 3_600_000;
        const startOf = (worker: Partial<Session>, dispatchedAt: number | null) => {
            const session = makeSession({ id: 'w-1', ...worker });
            const hub = makeSession({
                id: 'h-1',
                metadata: {
                    path: '/work',
                    host: 'mac',
                    orchestration: {
                        role: 'hub',
                        workers: [{ sessionId: 'w-1', duty: '研发' }],
                        board: [
                            { id: 't0', counterpart: 'w-1', state: 'accepted', updatedAt: now - TEN_HOURS + 60_000 },
                            ...(dispatchedAt === null ? [] : [{ id: 't1', counterpart: 'w-1', state: 'dispatched', updatedAt: dispatchedAt }]),
                        ],
                    },
                } as any,
            });
            const workers = findWorkingHubWorkers(hub, [hub, session], now);
            expect(workers).toHaveLength(1);
            return workers[0].startedAt;
        };
        const lifecycle = (startedAt: number, endedAt: number | null, status: 'running' | 'completed', thinking = false) => ({
            turnLifecycle: { seq: 1, thinking, timing: { startedAt, endedAt, startSeq: 1, approximate: false, status } },
        });

        it('counts from the new dispatch, not from a turn that completed 10 hours ago', () => {
            const stale = lifecycle(now - TEN_HOURS, now - TEN_HOURS + 60_000, 'completed');
            expect(startOf(stale, now - 45_000)).toBe(now - 45_000);
            // The same holds once the worker is thinking but its new lifecycle has not arrived.
            expect(startOf({ ...stale, thinking: true, thinkingAt: now - 40_000 }, now - 45_000)).toBe(now - 45_000);
        });

        it('counts from the new dispatch when a stale lifecycle still says running', () => {
            const stale = lifecycle(now - TEN_HOURS, null, 'running', true);
            expect(startOf({ ...stale, thinking: true, thinkingAt: now - 40_000 }, now - 45_000)).toBe(now - 45_000);
        });

        it('trusts a running turn up to 10 seconds older than the dispatch, and no further', () => {
            const dispatched = now - 45_000;
            expect(startOf({ ...lifecycle(dispatched - 10_000, null, 'running', true), thinking: true }, dispatched)).toBe(dispatched - 10_000);
            expect(startOf({ ...lifecycle(dispatched - 10_001, null, 'running', true), thinking: true }, dispatched)).toBe(dispatched);
            expect(startOf({ ...lifecycle(dispatched + 5_000, null, 'running', true), thinking: true }, dispatched)).toBe(dispatched + 5_000);
        });

        it('falls back to thinkingAt, then to unknown, when nothing is dispatched', () => {
            const stale = lifecycle(now - TEN_HOURS, now - TEN_HOURS + 60_000, 'completed');
            expect(startOf({ ...stale, thinking: true, thinkingAt: now - 20_000 }, null)).toBe(now - 20_000);
            expect(startOf({ ...stale, thinking: true, thinkingAt: 0 }, null)).toBeNull();
            // With no dispatch to compare against, a running turn is the worker's own and may be long.
            expect(startOf({ ...lifecycle(now - TEN_HOURS, null, 'running', true), thinking: true }, null)).toBe(now - TEN_HOURS);
        });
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

    it('immediately clears working state once an aborted worker ends its turn even while the board stays dispatched', () => {
        const now = 1_700_000_000_000;
        const dispatchAt = now - 5 * 60_000;
        const endedAt = now - 60_000;
        const abortedWorker = makeSession({
            id: 'w-aborted',
            thinking: false,
            presence: 'online',
            turnLifecycle: {
                seq: 3,
                thinking: false,
                timing: { startedAt: dispatchAt + 1_000, endedAt, startSeq: 1, approximate: false, status: 'completed' },
            },
        });

        expect(hasWorkerTurnEndedAfterDispatch(abortedWorker, dispatchAt)).toBe(true);
        expect(isHubWorkerWorking(abortedWorker, { state: 'dispatched', updatedAt: dispatchAt }, false, now)).toBe(false);

        expect(resolveInlineWorkerExecutionState({
            workerSession: abortedWorker,
            isArchived: false,
            isSettledAttempt: false,
            effectiveBoardState: 'dispatched',
            effectiveDispatchAt: dispatchAt,
            firstActivityAt: dispatchAt + 2_000,
            lastActivityAt: endedAt - 500,
            now,
        })).toEqual({
            isWorking: false,
            isStopped: true,
            endedAt,
        });

        // Fallback for older CLIs without turnLifecycle: quiet after activity clears working state cleanly.
        const legacyStopped = makeSession({ id: 'w-legacy', thinking: false, presence: 'online' });
        expect(resolveInlineWorkerExecutionState({
            workerSession: legacyStopped,
            isArchived: false,
            isSettledAttempt: false,
            effectiveBoardState: 'dispatched',
            effectiveDispatchAt: dispatchAt,
            firstActivityAt: dispatchAt + 2_000,
            lastActivityAt: now - 20_000,
            now,
        })).toEqual({
            isWorking: false,
            isStopped: true,
            endedAt: now - 20_000,
        });

        // Pre-start handoff grace still keeps a freshly dispatched worker working while warming up.
        expect(resolveInlineWorkerExecutionState({
            workerSession: legacyStopped,
            isArchived: false,
            isSettledAttempt: false,
            effectiveBoardState: 'dispatched',
            effectiveDispatchAt: now - 5_000,
            firstActivityAt: null,
            lastActivityAt: null,
            now,
        })).toEqual({
            isWorking: true,
            isStopped: false,
            endedAt: null,
        });
    });
});
