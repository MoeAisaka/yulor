import { describe, it, expect, vi } from 'vitest';

vi.mock('./apiSocket', () => ({ apiSocket: { sessionRPC: vi.fn() } }));

import { apiSocket } from './apiSocket';
import { MIN_QUEUE_ORPHAN_WITHDRAW_AGENT_VERSION, ORPHAN_WITHDRAW_GRACE_MS, orphanWithdrawableAt, queueSteerState, sessionDequeue, sessionSupportsOrphanWithdraw, sessionSetQueueMode, sessionSteerQueued, sessionSupportsQueueEdit, sessionSupportsTurnQueue, steerFailureKey } from './turnQueue';

describe('queueSteerState', () => {
    it('preserves legacy Codex support while keeping older Claude runners disabled', () => {
        expect(queueSteerState({ flavor: 'codex' } as any)).toBe('enabled');
        expect(queueSteerState({ flavor: 'claude' } as any)).toBe('disabled');
        expect(queueSteerState(null)).toBe('disabled');
    });
    it('enables Claude only when the running native transport advertises steering', () => {
        expect(queueSteerState({ flavor: 'claude', claudeNativeActive: true, sessionCapabilities: { turnSteer: true } } as any)).toBe('enabled');
        expect(queueSteerState({ flavor: 'claude', claudeNativeActive: true } as any)).toBe('disabled');
        expect(queueSteerState({ flavor: 'claude', claudeNativeActive: false, sessionCapabilities: { turnSteer: true } } as any)).toBe('disabled');
        expect(queueSteerState({ flavor: 'codex', sessionCapabilities: { turnSteer: false } } as any)).toBe('disabled');
    });
});

describe('steerFailureKey', () => {
    it('separates cannot-at-all from not-this-time, and never claims a resend', () => {
        expect(steerFailureKey('unsupported')).toBe('lmc.queue.steerUnavailable');
        expect(steerFailureKey('gone')).toBe('lmc.queue.steerTooLate');
        expect(steerFailureKey('unconfirmed')).toBe('lmc.queue.steerUnconfirmed');
        expect(steerFailureKey('unresponsive')).toBe('lmc.queue.steerUnresponsive');
        expect(steerFailureKey('attachments')).toBe('lmc.queue.steerAttachments');
        expect(steerFailureKey('settings')).toBe('lmc.queue.steerSettings');
        expect(steerFailureKey('command')).toBe('lmc.queue.steerCommand');
        expect(steerFailureKey('idle')).toBe('lmc.queue.steerIdle');
        expect(steerFailureKey('interrupting')).toBe('lmc.queue.steerInterrupting');
        expect(steerFailureKey('refreshing')).toBe('lmc.queue.steerRefreshing');
        for (const reason of ['refused', undefined]) {
            expect(steerFailureKey(reason)).toBe('lmc.queue.steerNotNow');
        }
    });
});

describe('sessionSupportsTurnQueue', () => {
    it('reads the capability bit only', () => {
        expect(sessionSupportsTurnQueue({ sessionCapabilities: { turnQueue: true } } as any)).toBe(true);
        expect(sessionSupportsTurnQueue({ sessionCapabilities: { refresh: true } } as any)).toBe(false);
        expect(sessionSupportsTurnQueue(null)).toBe(false);
    });
});

describe('sessionSupportsQueueEdit', () => {
    it('flags pre-1.2.235 sessions immediately without waiting for RPC timeout', () => {
        expect(sessionSupportsQueueEdit({ version: '1.2.214' } as any)).toBe(false);
        expect(sessionSupportsQueueEdit({ version: '1.2.234' } as any)).toBe(false);
        expect(sessionSupportsQueueEdit({ version: '1.2.235' } as any)).toBe(true);
        expect(sessionSupportsQueueEdit({ version: '1.2.239' } as any)).toBe(true);
        expect(sessionSupportsQueueEdit({} as any)).toBe(true);
    });
});

describe('queue RPCs', () => {
    it('dequeue returns the CLI verdict', async () => {
        (apiSocket.sessionRPC as any).mockResolvedValueOnce({ removed: false });
        expect(await sessionDequeue('s', 'k')).toBe(false);
        expect(apiSocket.sessionRPC).toHaveBeenCalledWith('s', 'dequeue', { key: 'k' });
    });

    it('steer reports the runner verdict verbatim', async () => {
        (apiSocket.sessionRPC as any).mockResolvedValueOnce({ steered: false, reason: 'settings' });
        expect(await sessionSteerQueued('s', 'k')).toEqual({ steered: false, reason: 'settings' });
        expect(apiSocket.sessionRPC).toHaveBeenCalledWith('s', 'steer', { key: 'k' });
    });

    it('setQueueMode sends only queueMode and rejects a non-applied answer', async () => {
        (apiSocket.sessionRPC as any).mockResolvedValueOnce({ status: 'applied' });
        await sessionSetQueueMode('s', 'sequential');
        expect(apiSocket.sessionRPC).toHaveBeenCalledWith('s', 'configure-session', { queueMode: 'sequential' });
        (apiSocket.sessionRPC as any).mockResolvedValueOnce({ status: 'queued' });
        await expect(sessionSetQueueMode('s', 'batch')).rejects.toThrow();
    });
});

describe('withdrawing a prompt a previous runner left behind', () => {
    it('asks the runner by name only for an orphan', async () => {
        vi.mocked(apiSocket.sessionRPC).mockReset().mockResolvedValue({ removed: true } as any);
        expect(await sessionDequeue('s', 'k')).toBe(true);
        expect(apiSocket.sessionRPC).toHaveBeenLastCalledWith('s', 'dequeue', { key: 'k' });
        expect(await sessionDequeue('s', 'k', { orphan: true })).toBe(true);
        expect(apiSocket.sessionRPC).toHaveBeenLastCalledWith('s', 'dequeue', { key: 'k', orphan: true });
    });
    it('needs a runner that answers for unknown keys', () => {
        expect(sessionSupportsOrphanWithdraw({ version: MIN_QUEUE_ORPHAN_WITHDRAW_AGENT_VERSION } as any)).toBe(true);
        expect(sessionSupportsOrphanWithdraw({ version: '1.2.253' } as any)).toBe(false);
        expect(sessionSupportsOrphanWithdraw({} as any)).toBe(false);
        expect(sessionSupportsOrphanWithdraw(null)).toBe(false);
    });
    it('opens the withdraw control only after the grace period, and only for a waiting prompt', () => {
        const waiting = { key: 'k', preview: 'p', createdAt: 1_000, awaitingAgent: true };
        expect(orphanWithdrawableAt(waiting, true)).toBe(1_000 + ORPHAN_WITHDRAW_GRACE_MS);
        expect(orphanWithdrawableAt(waiting, false)).toBeNull();
        expect(orphanWithdrawableAt({ ...waiting, awaitingAgent: false }, true)).toBeNull();
    });
});
