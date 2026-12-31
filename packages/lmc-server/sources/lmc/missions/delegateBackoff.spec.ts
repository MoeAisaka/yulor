import { describe, expect, it } from 'vitest';
import { MissionPacingDecisionSchema } from 'lmc-wire';
import { hasDispatchedWorker, withDelegateBackoff } from './pacingScheduler';

const pacing = { decision: 'delay', delayMs: 45_000, nextEligibleAt: 46_000, reason: 'normal', effectiveReserveFloorPct: 15 } as const;
const mission = { accountId: 'alice', sessionId: 'hub', workspaceMode: 'current_session', pendingApproval: null } as const;
const session = { sessionId: 'hub' };
const run = { sourceSessionId: 'hub', triggeredByAccountId: 'alice', status: 'running' };
const worker = { ...session, hasDispatchedWorker: true };

describe('in-chat delegation pacing', () => {
    it('detects dispatched hub work on the board and beyond its retention limit', () => {
        const row = { state: 'dispatched' };
        expect(hasDispatchedWorker({ orchestration: { role: 'hub', board: [row] } })).toBe(true);
        expect(hasDispatchedWorker({ orchestration: { role: 'hub', board: [] }, delegationLedger: { task: row } })).toBe(true);
        expect(hasDispatchedWorker({ orchestration: { role: 'worker', board: [row] } })).toBe(false);
        expect(hasDispatchedWorker({ orchestration: { role: 'hub', board: [null, { state: 'reported' }] } })).toBe(false);
        expect(hasDispatchedWorker(null)).toBe(false);
    });
    it('returns a ten-minute fallback for either active delegate and normal pacing on completion', () => {
        for (const decision of [
            withDelegateBackoff(pacing, mission, worker, [], 1000),
            withDelegateBackoff(pacing, mission, session, [run], 1000),
        ]) {
            expect(MissionPacingDecisionSchema.parse(decision)).toMatchObject({
                decision: 'delay', awaitingDelegates: true, delayMs: 600_000, nextEligibleAt: 601_000,
            });
        }
        expect(withDelegateBackoff(pacing, mission, session, [{ ...run, status: 'completed' }], 1000)).toBe(pacing);
    });
    it('isolates users and sessions and respects other pacing gates', () => {
        expect(withDelegateBackoff(pacing, mission, session, [
            { ...run, triggeredByAccountId: 'bob' }, { ...run, sourceSessionId: 'other' },
        ], 1000)).toBe(pacing);
        expect(withDelegateBackoff(pacing, mission, { ...worker, sessionId: 'other' }, [run], 1000)).toBe(pacing);
        expect(withDelegateBackoff(pacing, mission, null, [run], 1000)).toBe(pacing);
        expect(withDelegateBackoff(pacing, { ...mission, workspaceMode: 'isolated_worktree' }, worker, [run], 1000)).toBe(pacing);
        for (const decision of ['cooldown', 'yield', 'defer'] as const) {
            const gate = { ...pacing, decision };
            expect(withDelegateBackoff(gate, mission, worker, [run], 1000)).toBe(gate);
        }
    });
});
