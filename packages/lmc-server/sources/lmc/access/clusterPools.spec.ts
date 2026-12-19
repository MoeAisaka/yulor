import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@/storage/db', () => ({ db: {} }));

import { requireMachineExecution, resolveClusterMachineEngines } from './deviceRuns';
import { clusterStore, clusterStorePath, DEFAULT_CLUSTER_POOL_ID } from './clusterStore';
import { isMachineInAccountPool, resolveAccountClusterPoolId, resolveAccountClusterPoolIds } from './clusterPools';
import {
    MemberGovernancePolicyPatchSchema,
    memberPolicyStore,
    resolveDingtalkBotAccess,
    resolveEffectiveMemberPolicy,
} from './memberPolicies';
import type { BindingDepartmentRow, DepartmentRow, DepartmentStore } from './dingtalk/departments';

const CORP = 'dingTESTCORP01';

/** Department rows: Engineering(100) > Platform(110) > Runtime(111); Design(200). */
const departments: DepartmentRow[] = [
    { corpId: CORP, deptId: '100', name: 'Engineering', parentId: '1' },
    { corpId: CORP, deptId: '110', name: 'Platform', parentId: '100' },
    { corpId: CORP, deptId: '111', name: 'Runtime', parentId: '110' },
    { corpId: CORP, deptId: '200', name: 'Design', parentId: '1' },
];
const bindings = new Map<string, BindingDepartmentRow>();
const bind = (accountId: string, chain: string[]) => {
    const rows = chain.map((id) => departments.find((d) => d.deptId === id)!);
    bindings.set(accountId, {
        accountId,
        corpId: CORP,
        primaryDeptId: chain[0],
        leafDeptId: chain[0],
        leafDeptName: rows[0].name,
        topDeptId: chain[chain.length - 1],
        topDeptName: rows[rows.length - 1].name,
        deptPath: [...rows].reverse().map((r) => r.name).join(' / '),
        deptAncestorIds: chain,
    });
};
let storeReads = 0;
let storeFails = false;
const store: DepartmentStore = {
    upsertDepartments: async () => {},
    saveBindingDepartment: async () => {},
    listBindingDepartments: async (ids) => {
        storeReads += 1;
        if (storeFails) throw new Error('database unavailable');
        return [...bindings.values()].filter((row) => !ids || ids.includes(row.accountId));
    },
    listDepartments: async () => departments,
};

const accounts: Record<string, { enabled: boolean; role: string }> = {};
const machines: Record<string, { id: string; accountId: string; dataEncryptionKey: unknown }> = {};
/** A transaction client that answers department lookups from the same fixtures as `store`. */
function tx() {
    return {
        account: { findUnique: async ({ where }: any) => accounts[where.id] ?? null },
        machine: { findUnique: async ({ where }: any) => machines[where.id] ?? null },
        lmcResourcePolicy: { findUnique: async () => null },
        lmcDingtalkBinding: { findMany: async ({ where }: any) => store.listBindingDepartments(where?.accountId?.in) },
        lmcDingtalkDepartment: { findMany: async () => departments },
    } as any;
}

let dataDir = '';
beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-cluster-pools-'));
    process.env.DATA_DIR = dataDir;
    process.env.LMC_MULTI_ACCOUNT_ENABLED = '1';
    bindings.clear();
    storeReads = 0;
    storeFails = false;
    accounts.admin = { enabled: true, role: 'admin' };
    for (const id of ['alice', 'bob', 'carol', 'coadmin']) accounts[id] = { enabled: true, role: id === 'coadmin' ? 'co_admin' : 'member' };
    for (const id of ['node-default', 'node-eng', 'node-design']) {
        machines[id] = { id, accountId: 'admin', dataEncryptionKey: new Uint8Array([1]) };
        clusterStore.setMachineMode(id, 'cluster', 'admin');
    }
});
afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
});

describe('compute pool store', () => {
    it('always lists the built-in default pool and keeps custom pools with their departments', () => {
        expect(clusterStore.listPools()).toEqual([{ id: 'default', name: '通用算力池', isDefault: true, departmentIds: [], allowFallbackToDefault: false, updatedAt: null }]);
        const eng = clusterStore.createPool({ id: 'eng', name: ' Engineering pool ', departmentIds: ['100', '100', ' 110 '] }, 'admin');
        expect(eng).toMatchObject({ id: 'eng', name: 'Engineering pool', isDefault: false, departmentIds: ['100', '110'] });
        const generated = clusterStore.createPool({ name: 'Design pool' }, 'admin');
        expect(generated.id).toMatch(/^pool-[a-f0-9]{10}$/);
        expect(clusterStore.listPools().map((p) => p.id)).toEqual(['default', generated.id, 'eng']);
        expect(clusterStore.hasCustomPools()).toBe(true);
        expect(statSync(clusterStorePath()).mode & 0o777).toBe(0o600);
    });

    it('protects the default pool and refuses invalid or duplicate ids', () => {
        expect(() => clusterStore.createPool({ id: 'default', name: 'Mine' }, 'admin')).toThrowError(expect.objectContaining({ status: 409, code: 'cluster_pool_reserved' }));
        expect(() => clusterStore.updatePool('default', { name: 'Renamed' }, 'admin')).toThrowError(expect.objectContaining({ status: 409, code: 'cluster_pool_reserved' }));
        expect(() => clusterStore.deletePool('default', 'admin')).toThrowError(expect.objectContaining({ status: 409, code: 'cluster_pool_reserved' }));
        expect(() => clusterStore.createPool({ id: 'Bad Id', name: 'x' }, 'admin')).toThrow();
        clusterStore.createPool({ id: 'eng', name: 'Engineering' }, 'admin');
        expect(() => clusterStore.createPool({ id: 'eng', name: 'Again' }, 'admin')).toThrowError(expect.objectContaining({ status: 409, code: 'cluster_pool_exists' }));
        expect(() => clusterStore.updatePool('missing', { name: 'x' }, 'admin')).toThrowError(expect.objectContaining({ status: 404, code: 'cluster_pool_not_found' }));
        expect(() => clusterStore.deletePool('missing', 'admin')).toThrowError(expect.objectContaining({ status: 404, code: 'cluster_pool_not_found' }));
    });

    it('binds a department to at most one custom pool (409 department_already_bound)', () => {
        clusterStore.createPool({ id: 'eng', name: 'Engineering', departmentIds: ['100'] }, 'admin');
        expect(() => clusterStore.createPool({ id: 'other', name: 'Other', departmentIds: ['200', '100'] }, 'admin'))
            .toThrowError(expect.objectContaining({ status: 409, code: 'department_already_bound', details: { deptId: '100', poolId: 'eng' } }));
        clusterStore.createPool({ id: 'design', name: 'Design', departmentIds: ['200'] }, 'admin');
        expect(() => clusterStore.updatePool('design', { departmentIds: ['200', '100'] }, 'admin'))
            .toThrowError(expect.objectContaining({ status: 409, code: 'department_already_bound' }));
        // Re-saving a pool's own departments is not a clash, and nothing was written by the refused calls.
        expect(clusterStore.updatePool('eng', { departmentIds: ['100', '110'] }, 'admin').departmentIds).toEqual(['100', '110']);
        expect(clusterStore.getPool('design')?.departmentIds).toEqual(['200']);
        expect(clusterStore.findPoolIdByDepartment('110')).toBe('eng');
        expect(clusterStore.findPoolIdByDepartment('999')).toBeNull();
    });

    it('assigns machines to pools and resets them to default when their pool is deleted', () => {
        clusterStore.createPool({ id: 'eng', name: 'Engineering' }, 'admin');
        expect(clusterStore.getMachinePoolId('node-eng')).toBe(DEFAULT_CLUSTER_POOL_ID);
        expect(() => clusterStore.setMachinePool('node-eng', 'missing', 'admin')).toThrowError(expect.objectContaining({ status: 404, code: 'cluster_pool_not_found' }));
        expect(clusterStore.setMachinePool('node-eng', 'eng', 'admin')).toEqual({ machineId: 'node-eng', poolId: 'eng' });
        clusterStore.setMachinePool('node-design', 'eng', 'admin');
        // Mode and tag edits keep the pool assignment.
        clusterStore.setMachineTags('node-eng', ['gpu'], 'admin');
        clusterStore.setMachineMode('node-eng', 'pinned', 'admin');
        clusterStore.setMachineMode('node-eng', 'cluster', 'admin');
        expect(clusterStore.getMachinePoolId('node-eng')).toBe('eng');
        expect(clusterStore.getMachineTags('node-eng')).toEqual(['gpu']);
        expect(clusterStore.listMachinePoolIds(['node-default', 'node-eng'])).toEqual({ 'node-default': 'default', 'node-eng': 'eng' });

        expect(clusterStore.deletePool('eng', 'admin')).toEqual({ reassignedMachineIds: ['node-design', 'node-eng'] });
        expect(clusterStore.getMachinePoolId('node-eng')).toBe('default');
        expect(clusterStore.getMachineMode('node-eng')).toBe('cluster');
        expect(clusterStore.getMachineTags('node-eng')).toEqual(['gpu']);
        expect(JSON.parse(readFileSync(clusterStorePath(), 'utf8')).machines['node-eng'].poolId).toBeUndefined();
        clusterStore.setMachinePool('node-eng', 'default', 'admin');
        expect(clusterStore.getMachinePoolId('node-eng')).toBe('default');
    });

    it('keeps loading schemaVersion 1 files written before pools existed', () => {
        writeFileSync(clusterStorePath(), JSON.stringify({
            schemaVersion: 1,
            machines: { 'old-node': { mode: 'cluster', tags: ['gpu'], updatedAt: '2026-01-01T00:00:00.000Z', updatedBy: 'admin' } },
            settings: { rebalanceIdleSessions: false, lowQuotaFloorPct: 10, rebalancePeerMinQuotaPct: 40, rebalanceScoreDelta: 20 },
        }), { mode: 0o600 });
        expect(clusterStore.getMachineMode('old-node')).toBe('cluster');
        expect(clusterStore.getMachinePoolId('old-node')).toBe('default');
        expect(clusterStore.getSettings().rebalanceIdleSessions).toBe(false);
        expect(clusterStore.listPools()).toHaveLength(1);
        // The first pool write keeps the version and everything that was there.
        clusterStore.createPool({ id: 'eng', name: 'Engineering' }, 'admin');
        const raw = JSON.parse(readFileSync(clusterStorePath(), 'utf8'));
        expect(raw.schemaVersion).toBe(1);
        expect(raw.machines['old-node']).toMatchObject({ mode: 'cluster', tags: ['gpu'] });
        expect(Object.keys(raw.pools)).toEqual(['eng']);
        // A machine pointing at a pool that no longer exists reads as default again.
        raw.machines['old-node'].poolId = 'gone';
        writeFileSync(clusterStorePath(), JSON.stringify(raw), { mode: 0o600 });
        expect(clusterStore.getMachinePoolId('old-node')).toBe('default');
    });
});

describe('member governance policy: robot access, pool and department overrides', () => {
    it('opens the company robot to members and co-admins by default, keeps the personal one fail-closed, and is always open for admins', () => {
        expect(resolveEffectiveMemberPolicy('alice', 'member').dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });
        expect(resolveEffectiveMemberPolicy('coadmin', 'co_admin').dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });
        expect(resolveEffectiveMemberPolicy('admin', 'admin').dingtalkBotAccess).toEqual({ companyBot: true, personalBot: true });
        // Whatever is stored for an admin, the answer stays true.
        expect(resolveDingtalkBotAccess('admin', { companyBot: false, personalBot: false })).toEqual({ companyBot: true, personalBot: true });
        expect(resolveDingtalkBotAccess('co_admin', { companyBot: true })).toEqual({ companyBot: true, personalBot: false });
        // Nothing stored, or a record that never mentions the company robot, leaves it on.
        for (const raw of [undefined, null, {}, { personalBot: true }, { personalBot: false }]) {
            expect(resolveDingtalkBotAccess('member', raw).companyBot).toBe(true);
            expect(resolveDingtalkBotAccess('co_admin', raw).companyBot).toBe(true);
        }
        // Only an explicit `false` revokes the company robot; only a literal `true` grants the personal one.
        expect(resolveDingtalkBotAccess('member', { companyBot: false })).toEqual({ companyBot: false, personalBot: false });
        expect(resolveDingtalkBotAccess('co_admin', { companyBot: false, personalBot: true })).toEqual({ companyBot: false, personalBot: true });
        expect(resolveDingtalkBotAccess('member', { personalBot: 'yes' as unknown as boolean })).toEqual({ companyBot: true, personalBot: false });
    });

    it('merges robot permissions field by field and keeps unrelated policy untouched', () => {
        memberPolicyStore.set('alice', { promptReviewLevel: 'none', dingtalkBotAccess: { companyBot: true } }, 'admin');
        memberPolicyStore.set('alice', { dingtalkBotAccess: { personalBot: true } }, 'admin');
        expect(resolveEffectiveMemberPolicy('alice', 'member').dingtalkBotAccess).toEqual({ companyBot: true, personalBot: true });
        memberPolicyStore.set('alice', { dingtalkBotAccess: { personalBot: false } }, 'admin');
        const policy = resolveEffectiveMemberPolicy('alice', 'member');
        expect(policy.dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });
        expect(policy.promptReviewLevel).toBe('none');
        expect(memberPolicyStore.getDingtalkBotAccess('alice')).toEqual({ companyBot: true, personalBot: false });
    });

    it('validates and stores the pool override and the department override', () => {
        expect(MemberGovernancePolicyPatchSchema.safeParse({ dingtalkBotAccess: { companyBot: true, extra: true } }).success).toBe(false);
        expect(MemberGovernancePolicyPatchSchema.safeParse({ clusterAccess: { enabled: true, engines: ['claude'], poolId: 'Bad Pool' } }).success).toBe(false);
        expect(MemberGovernancePolicyPatchSchema.safeParse({ clusterAccess: { enabled: true, engines: ['claude'], poolId: null } }).success).toBe(true);
        expect(MemberGovernancePolicyPatchSchema.safeParse({ departmentOverrideId: 'has space' }).success).toBe(false);

        memberPolicyStore.set('alice', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'eng' } }, 'admin');
        expect(memberPolicyStore.getClusterAccess('alice')).toEqual({ enabled: true, engines: ['claude'], poolId: 'eng' });
        // The override survives switching cluster access off and is cleared by null.
        memberPolicyStore.set('alice', { clusterAccess: { enabled: false, engines: [], poolId: 'eng' } }, 'admin');
        expect(memberPolicyStore.getClusterAccess('alice')).toEqual({ enabled: false, engines: [], poolId: 'eng' });
        memberPolicyStore.set('alice', { clusterAccess: { enabled: true, engines: ['claude'], poolId: null } }, 'admin');
        expect(memberPolicyStore.getClusterAccess('alice')).toEqual({ enabled: true, engines: ['claude'] });

        expect(memberPolicyStore.getDepartmentOverrideId('alice')).toBeNull();
        memberPolicyStore.setDepartmentOverrideId('alice', '200', 'admin');
        expect(memberPolicyStore.getDepartmentOverrideId('alice')).toBe('200');
        expect(resolveEffectiveMemberPolicy('alice', 'member').departmentOverrideId).toBe('200');
        expect(memberPolicyStore.listDepartmentOverrideIds(['alice', 'bob'])).toEqual({ alice: '200' });
        memberPolicyStore.set('alice', { departmentOverrideId: null }, 'admin');
        expect(memberPolicyStore.getDepartmentOverrideId('alice')).toBeNull();
        expect(() => memberPolicyStore.setDepartmentOverrideId('alice', 'has space', 'admin')).toThrowError(expect.objectContaining({ status: 400, code: 'invalid_department' }));
    });
});

describe('resolveAccountClusterPoolId', () => {
    beforeEach(() => {
        clusterStore.createPool({ id: 'eng', name: 'Engineering', departmentIds: ['100'] }, 'admin');
        clusterStore.createPool({ id: 'platform', name: 'Platform', departmentIds: ['110'] }, 'admin');
        clusterStore.createPool({ id: 'design', name: 'Design', departmentIds: ['200'] }, 'admin');
    });

    it('never restricts an admin and reads no department for them', async () => {
        expect(await resolveAccountClusterPoolId('admin', 'admin', store)).toBeNull();
        expect(storeReads).toBe(0);
    });

    it('walks the department path from leaf to top and lets the nearest bound department win', async () => {
        bind('alice', ['111', '110', '100']); // Runtime > Platform > Engineering
        bind('bob', ['100']);
        bind('carol', ['200']);
        expect(await resolveAccountClusterPoolId('alice', 'member', store)).toBe('platform');
        expect(await resolveAccountClusterPoolId('bob', 'member', store)).toBe('eng');
        expect(await resolveAccountClusterPoolId('carol', 'co_admin', store)).toBe('design');
        // Unbinding the nearer department falls through to the next one up, then to default.
        clusterStore.updatePool('platform', { departmentIds: [] }, 'admin');
        expect(await resolveAccountClusterPoolId('alice', 'member', store)).toBe('eng');
        clusterStore.updatePool('eng', { departmentIds: [] }, 'admin');
        expect(await resolveAccountClusterPoolId('alice', 'member', store)).toBe('default');
    });

    it('falls back to default without a department and prefers an existing member-level override', async () => {
        expect(await resolveAccountClusterPoolId('alice', 'member', store)).toBe('default');
        bind('alice', ['100']);
        memberPolicyStore.set('alice', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'design' } }, 'admin');
        expect(await resolveAccountClusterPoolId('alice', 'member', store)).toBe('design');
        memberPolicyStore.set('alice', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'default' } }, 'admin');
        expect(await resolveAccountClusterPoolId('alice', 'member', store)).toBe('default');
        // An override naming a pool that was deleted is ignored: the department decides again.
        memberPolicyStore.set('alice', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'design' } }, 'admin');
        clusterStore.deletePool('design', 'admin');
        expect(await resolveAccountClusterPoolId('alice', 'member', store)).toBe('eng');
    });

    it('honours the admin department override before the synced department', async () => {
        bind('alice', ['100']);
        memberPolicyStore.setDepartmentOverrideId('alice', '200', 'admin');
        expect(await resolveAccountClusterPoolId('alice', 'member', store)).toBe('design');
        memberPolicyStore.setDepartmentOverrideId('alice', null, 'admin');
        expect(await resolveAccountClusterPoolId('alice', 'member', store)).toBe('eng');
    });

    it('throws instead of answering default when the department cannot be read', async () => {
        bind('alice', ['100']);
        storeFails = true;
        await expect(resolveAccountClusterPoolId('alice', 'member', store)).rejects.toThrow('database unavailable');
    });

    it('skips the database while no department is bound to any pool', async () => {
        for (const id of ['eng', 'platform', 'design']) clusterStore.updatePool(id, { departmentIds: [] }, 'admin');
        bind('alice', ['100']);
        expect(await resolveAccountClusterPoolId('alice', 'member', store)).toBe('default');
        expect(storeReads).toBe(0);
    });

    it('resolves a whole list with the same rules', async () => {
        bind('alice', ['111', '110', '100']);
        const { resolveAccountDepartments } = await import('./dingtalk/departments');
        const departmentsByAccount = await resolveAccountDepartments(['alice', 'bob', 'admin'], store);
        const pools = await resolveAccountClusterPoolIds(
            [{ id: 'alice', role: 'member' }, { id: 'bob', role: 'member' }, { id: 'admin', role: 'admin' }],
            departmentsByAccount,
        );
        expect(Object.fromEntries(pools)).toEqual({ alice: 'platform', bob: 'default', admin: null });
    });
});

describe('zero cross-pool spillover in machine authorization', () => {
    const member = (id: string) => ({ id, enabled: true, role: 'member' });
    beforeEach(() => {
        clusterStore.createPool({ id: 'eng', name: 'Engineering', departmentIds: ['100'] }, 'admin');
        clusterStore.createPool({ id: 'design', name: 'Design', departmentIds: ['200'] }, 'admin');
        clusterStore.setMachinePool('node-eng', 'eng', 'admin');
        clusterStore.setMachinePool('node-design', 'design', 'admin');
        for (const id of ['alice', 'bob', 'carol']) memberPolicyStore.set(id, { clusterAccess: { enabled: true, engines: ['claude'] } }, 'admin');
        bind('alice', ['110', '100']); // Engineering
        bind('bob', ['200']); // Design
        // carol has no department: default pool only
    });

    it('lets a member run only on machines of their own pool', async () => {
        const expectAccess = async (id: string, allowed: string) => {
            for (const machineId of ['node-default', 'node-eng', 'node-design']) {
                const engines = await resolveClusterMachineEngines(tx(), member(id), machines[machineId]);
                expect(engines, `${id} on ${machineId}`).toEqual(machineId === allowed ? ['claude'] : null);
            }
        };
        await expectAccess('alice', 'node-eng');
        await expectAccess('bob', 'node-design');
        await expectAccess('carol', 'node-default');
        // An admin runs everywhere.
        for (const machineId of ['node-default', 'node-eng', 'node-design']) {
            machines[machineId].accountId = 'owner';
            accounts.owner = { enabled: true, role: 'admin' };
            expect(await resolveClusterMachineEngines(tx(), { id: 'admin', enabled: true, role: 'admin' }, machines[machineId])).toHaveLength(3);
        }
    });

    it('answers 403 through requireMachineExecution for a machine of another pool', async () => {
        await expect(requireMachineExecution(tx(), 'alice', 'node-eng', 'claude')).resolves.toMatchObject({ accessSource: 'cluster', allowedEngines: ['claude'] });
        await expect(requireMachineExecution(tx(), 'alice', 'node-default', 'claude')).rejects.toMatchObject({ status: 403, code: 'device_forbidden' });
        await expect(requireMachineExecution(tx(), 'alice', 'node-design', 'claude')).rejects.toMatchObject({ status: 403, code: 'device_forbidden' });
        await expect(requireMachineExecution(tx(), 'carol', 'node-eng', 'claude')).rejects.toMatchObject({ status: 403, code: 'device_forbidden' });
    });

    it('follows pool changes immediately: machine reassignment, member override and pool deletion', async () => {
        clusterStore.setMachinePool('node-eng', 'design', 'admin');
        expect(await resolveClusterMachineEngines(tx(), member('alice'), machines['node-eng'])).toBeNull();
        expect(await resolveClusterMachineEngines(tx(), member('bob'), machines['node-eng'])).toEqual(['claude']);
        memberPolicyStore.set('alice', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'design' } }, 'admin');
        expect(await resolveClusterMachineEngines(tx(), member('alice'), machines['node-eng'])).toEqual(['claude']);
        // Deleting the pool sends its machines back to default; its former members no longer match them.
        clusterStore.deletePool('design', 'admin');
        expect(clusterStore.getMachinePoolId('node-eng')).toBe('default');
        expect(await resolveClusterMachineEngines(tx(), member('carol'), machines['node-eng'])).toEqual(['claude']);
        expect(await resolveClusterMachineEngines(tx(), member('alice'), machines['node-eng'])).toBeNull(); // alice: Engineering pool
        expect(await resolveClusterMachineEngines(tx(), member('bob'), machines['node-eng'])).toEqual(['claude']); // bob: no pool left -> default
    });

    it('fails closed when the department lookup fails, and uses a pool the caller already resolved', async () => {
        storeFails = true;
        await expect(resolveClusterMachineEngines(tx(), member('alice'), machines['node-eng'])).rejects.toThrow();
        await expect(requireMachineExecution(tx(), 'alice', 'node-eng', 'claude')).rejects.toThrow();
        storeFails = false;
        storeReads = 0;
        expect(await resolveClusterMachineEngines(tx(), member('alice'), machines['node-eng'], { poolId: 'eng' })).toEqual(['claude']);
        expect(await resolveClusterMachineEngines(tx(), member('alice'), machines['node-eng'], { poolId: 'default' })).toBeNull();
        expect(storeReads).toBe(0);
        expect(isMachineInAccountPool('node-eng', null)).toBe(true);
        expect(isMachineInAccountPool('node-eng', 'design')).toBe(false);
    });

    it('keeps ordinary requireMachineExecution strict even when allowFallbackToDefault is enabled, granting default only via explicit internal allowDefaultOverflow', async () => {
        clusterStore.updatePool('eng', { allowFallbackToDefault: true }, 'admin');
        // Ordinary authorization MUST still reject default-pool nodes while allowDefaultOverflow is absent/false.
        expect(await resolveClusterMachineEngines(tx(), member('alice'), machines['node-default'])).toBeNull();
        await expect(requireMachineExecution(tx(), 'alice', 'node-default', 'claude')).rejects.toMatchObject({ status: 403, code: 'device_forbidden' });
        // Explicit internal overflow flag authorizes `default` ONLY (never another custom pool like `design`).
        expect(await resolveClusterMachineEngines(tx(), member('alice'), machines['node-default'], { allowDefaultOverflow: true })).toEqual(['claude']);
        await expect(requireMachineExecution(tx(), 'alice', 'node-default', 'claude', { allowDefaultOverflow: true })).resolves.toMatchObject({ accessSource: 'cluster', allowedEngines: ['claude'] });
        expect(await resolveClusterMachineEngines(tx(), member('alice'), machines['node-design'], { allowDefaultOverflow: true })).toBeNull();
        await expect(requireMachineExecution(tx(), 'alice', 'node-design', 'claude', { allowDefaultOverflow: true })).rejects.toMatchObject({ status: 403, code: 'device_forbidden' });
    });
});
