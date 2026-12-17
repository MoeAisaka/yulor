import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    key: new Uint8Array(32).fill(7),
    session: {} as Record<string, any>,
    run: null as Record<string, any> | null,
    machine: {} as Record<string, any>,
    accounts: {} as Record<string, { id: string; enabled: boolean; role: string }>,
    audits: [] as Array<Record<string, any>>,
    sent: [] as Array<{ ownerId: string; machineId: string; method: string; params: string }>,
    reply: null as ((method: string) => string | Promise<string>) | null,
    actionError: null as Error | null,
    actions: [] as string[][],
    rebalance: vi.fn(),
}));

vi.mock('@/storage/db', () => {
    const client = {
        $queryRaw: async () => [{ id: 1 }],
        account: { findUnique: async ({ where }: any) => h.accounts[where.id] ?? null },
        session: { findUnique: async () => h.session },
        machine: { findUnique: async ({ where }: any) => (h.machine.id === where.id ? h.machine : null), findUniqueOrThrow: async () => h.machine },
        lmcResourcePolicy: { findUnique: async () => null },
        lmcDeviceRun: {
            findUnique: async () => h.run,
            findUniqueOrThrow: async () => h.run,
            update: async ({ data }: any) => Object.assign(h.run!, data),
            updateMany: async ({ data }: any) => { Object.assign(h.run!, data); return { count: 1 }; },
        },
        lmcAccessAudit: { create: async ({ data }: any) => { h.audits.push(data); return data; } },
    };
    return { db: { ...client, $transaction: async (fn: any) => fn(client) } };
});
vi.mock('../auth', () => ({ lmcAuth: { withResourceKey: async (_tx: unknown, _resource: unknown, work: (key: Uint8Array) => unknown) => work(h.key) } }));
vi.mock('./features', () => ({ multiAccountEnabled: () => true }));
vi.mock('./execution', () => ({
    requireSessionAction: async (_tx: unknown, actorId: string, sessionId: string, action: string) => {
        h.actions.push([actorId, sessionId, action]);
        if (h.actionError) throw h.actionError;
        return { session: h.session };
    },
    sharedActionTarget: async () => null,
    sharedMachineTarget: async (ownerId: string, machineId: string) => ({
        timeout: () => ({
            emitWithAck: async (_event: string, data: { method: string; params: string }) => {
                h.sent.push({ ownerId, machineId, ...data });
                return h.reply!(data.method);
            },
        }),
    }),
}));
vi.mock('./clusterRuntime', async (importOriginal) => ({ ...(await importOriginal<object>()), rebalanceClusterRun: (input: unknown) => h.rebalance(input) }));

import { resumeSessionForActor } from './deviceRuns';
import { AccessError } from './policy';
import { decryptResourceJson, encryptResourceJson } from './resourceCrypto';

const input = { actorId: 'acct-1', sessionId: 'sess-1' };
const answer = (value: unknown) => { h.reply = () => encryptResourceJson(h.key, value); };

describe('resumeSessionForActor: one resume path for the web route and the chat robot', () => {
    beforeEach(() => {
        h.session = { id: 'sess-1', accountId: 'acct-1', active: false, metadata: encryptResourceJson(h.key, { machineId: 'mac-1', flavor: 'claude' }), dataEncryptionKey: new Uint8Array([1]) };
        h.machine = { id: 'mac-1', accountId: 'acct-1', dataEncryptionKey: new Uint8Array([1]) };
        h.accounts = { 'acct-1': { id: 'acct-1', enabled: true, role: 'admin' } };
        h.run = null;
        h.audits.length = 0;
        h.sent.length = 0;
        h.actions.length = 0;
        h.actionError = null;
        h.rebalance.mockReset().mockResolvedValue(null);
        answer({ type: 'success', sessionId: 'sess-1' });
    });

    it('asks the owner\'s own machine to resume a directly owned session', async () => {
        expect(await resumeSessionForActor(input)).toEqual({ type: 'success', sessionId: 'sess-1' });
        expect(h.actions).toEqual([['acct-1', 'sess-1', 'send']]);
        expect(h.sent).toHaveLength(1);
        expect(h.sent[0]).toMatchObject({ ownerId: 'acct-1', machineId: 'mac-1', method: 'mac-1:resume-happy-session' });
        expect(decryptResourceJson(h.key, h.sent[0].params)).toEqual({ sessionId: 'sess-1' });
        expect(h.audits).toEqual([{ actorId: 'acct-1', kind: 'session', targetId: 'sess-1', action: 'session.resume' }]);
        expect(h.rebalance).not.toHaveBeenCalled();
    });

    it('refuses without permission, on a foreign machine, and when the machine cannot resume', async () => {
        answer({ type: 'error', errorMessage: 'no native thread' });
        await expect(resumeSessionForActor(input)).rejects.toMatchObject({ status: 409, code: 'resume_failed', message: 'no native thread' });
        h.reply = () => { throw new Error('timeout'); };
        await expect(resumeSessionForActor(input)).rejects.toMatchObject({ status: 504, code: 'resume_unconfirmed' });
        h.sent.length = 0;
        h.machine.accountId = 'acct-2';
        await expect(resumeSessionForActor(input)).rejects.toMatchObject({ status: 403, code: 'host_mismatch' });
        h.actionError = new AccessError(403, 'action_forbidden', 'no');
        await expect(resumeSessionForActor(input)).rejects.toMatchObject({ code: 'action_forbidden' });
        expect(h.sent).toEqual([]);
    });

    it('re-authorizes and dispatches a run on its machine, replacing a dead runner', async () => {
        h.run = { sessionId: 'sess-1', accountId: 'acct-1', machineId: 'mac-1', hostOwnerId: 'acct-1', engine: 'claude', launchId: 'old', state: 'inactive', policyVersion: 0, updatedAt: new Date(0) };
        expect(await resumeSessionForActor(input)).toEqual({ type: 'success', sessionId: 'sess-1' });
        expect(h.rebalance).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'acct-1', sessionId: 'sess-1' }));
        expect(h.sent[0].method).toBe('mac-1:shared-runtime');
        expect(decryptResourceJson(h.key, h.sent[0].params)).toEqual({ sessionId: 'sess-1', launchId: h.run.launchId, replaceZombie: true });
        expect(h.run.launchId).not.toBe('old');
        expect(h.run.state).toBe('active');
        expect(h.audits.map((entry) => entry.action)).toEqual(['device.session.resume']);

        Object.assign(h.run, { state: 'claimed', updatedAt: new Date() });
        await expect(resumeSessionForActor(input)).rejects.toMatchObject({ code: 'start_in_progress' });
    });

    it('keeps a session on its own machine when asked to, or fails', async () => {
        h.run = { sessionId: 'sess-1', accountId: 'acct-1', machineId: 'mac-1', hostOwnerId: 'acct-1', engine: 'claude', launchId: 'old', state: 'inactive', policyVersion: 0, updatedAt: new Date(0) };
        h.rebalance.mockResolvedValue({ sessionId: 'sess-1', machineId: 'node-2', previousMachineId: 'mac-1', leaseEpoch: 2, reason: 'score_delta' });
        expect(await resumeSessionForActor({ ...input, keepHost: true })).toEqual({ type: 'success', sessionId: 'sess-1' });
        expect(h.rebalance).not.toHaveBeenCalled();
        expect(h.sent.map((entry) => entry.method)).toEqual(['mac-1:shared-runtime']);
    });

    it('reports where a cluster session moved, and dispatches nothing itself', async () => {
        h.run = { sessionId: 'sess-1', accountId: 'acct-1', machineId: 'node-1', hostOwnerId: 'acct-9', engine: 'claude', launchId: 'old', state: 'inactive', policyVersion: 0, updatedAt: new Date(0) };
        h.rebalance.mockResolvedValue({ sessionId: 'sess-1', machineId: 'node-2', previousMachineId: 'node-1', leaseEpoch: 2, reason: 'host_offline' });
        expect(await resumeSessionForActor(input)).toEqual({ type: 'success', sessionId: 'sess-1', machineId: 'node-2', previousMachineId: 'node-1', leaseEpoch: 2, reason: 'host_offline' });
        h.rebalance.mockRejectedValue(new AccessError(403, 'cluster_pool_forbidden', 'no'));
        await expect(resumeSessionForActor(input)).rejects.toMatchObject({ code: 'cluster_pool_forbidden' });
        expect(h.sent).toEqual([]);
    });
});
