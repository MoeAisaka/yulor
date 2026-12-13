import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@/storage/db', () => ({ db: {} }));

import { requireMachineExecution, resolveClusterMachineEngines } from './deviceRuns';
import { clusterStore } from './clusterStore';
import { memberPolicyStore } from './memberPolicies';

const accounts: Record<string, { enabled: boolean; role: string }> = {};
const machine = { id: 'node1', accountId: 'admin', dataEncryptionKey: new Uint8Array([1]) as unknown };
function tx(policy: unknown = null) {
    return {
        account: { findUnique: async ({ where }: any) => accounts[where.id] ?? null },
        machine: { findUnique: async ({ where }: any) => (where.id === machine.id ? machine : null) },
        lmcResourcePolicy: { findUnique: async () => policy },
    } as any;
}

let dataDir = '';
beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-cluster-auth-'));
    process.env.DATA_DIR = dataDir;
    process.env.LMC_MULTI_ACCOUNT_ENABLED = '1';
    accounts.admin = { enabled: true, role: 'admin' };
    accounts.member = { enabled: true, role: 'member' };
    accounts.coadmin = { enabled: true, role: 'co_admin' };
    machine.accountId = 'admin';
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe('cluster fallback authorization', () => {
    it('is fail-closed for pinned machines, missing clusterAccess, disabled owners and pending members', async () => {
        const member = { id: 'member', enabled: true, role: 'member' };
        expect(await resolveClusterMachineEngines(tx(), member, machine)).toBeNull();
        clusterStore.setMachineMode('node1', 'cluster', 'admin');
        expect(await resolveClusterMachineEngines(tx(), member, machine)).toBeNull();
        memberPolicyStore.set('member', { clusterAccess: { enabled: true, engines: ['claude', 'agy'] } }, 'admin');
        expect(await resolveClusterMachineEngines(tx(), member, machine)).toEqual(expect.arrayContaining(['claude', 'agy']));
        memberPolicyStore.setApprovalPending('member', true, 'system');
        expect(await resolveClusterMachineEngines(tx(), member, machine)).toBeNull();
        memberPolicyStore.setApprovalPending('member', false, 'system');
        accounts.admin.enabled = false;
        expect(await resolveClusterMachineEngines(tx(), member, machine)).toBeNull();
        accounts.admin = { enabled: true, role: 'co_admin' };
        expect(await resolveClusterMachineEngines(tx(), member, machine)).toBeNull();
        accounts.admin = { enabled: true, role: 'admin' };
        expect(await resolveClusterMachineEngines(tx(), { ...member, enabled: false }, machine)).toBeNull();
        expect(await resolveClusterMachineEngines(tx(), member, { ...machine, dataEncryptionKey: null })).toBeNull();
        expect(await resolveClusterMachineEngines(tx(), { id: 'admin', enabled: true, role: 'admin' }, machine)).toBeNull();
    });

    it('requireMachineExecution grants cluster access and enforces clusterAccess.engines', async () => {
        clusterStore.setMachineMode('node1', 'cluster', 'admin');
        await expect(requireMachineExecution(tx(), 'member', 'node1', 'claude')).rejects.toMatchObject({ status: 403, code: 'device_forbidden' });
        memberPolicyStore.set('member', { clusterAccess: { enabled: true, engines: ['claude'] } }, 'admin');
        await expect(requireMachineExecution(tx(), 'member', 'node1', 'claude')).resolves.toMatchObject({ accessSource: 'cluster', allowedEngines: ['claude'] });
        await expect(requireMachineExecution(tx(), 'member', 'node1', 'codex')).rejects.toMatchObject({ status: 403, code: 'engine_forbidden' });
        clusterStore.setMachineMode('node1', 'pinned', 'admin');
        await expect(requireMachineExecution(tx(), 'member', 'node1', 'claude')).rejects.toMatchObject({ code: 'device_forbidden' });
    });
});
