import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

type AccountFilter = {
    id?: { in?: string[] };
    role?: { not?: string };
    OR?: Array<{ NOT?: { username?: { startsWith: string } } }>;
    AND?: AccountFilter[];
};

const mocks = vi.hoisted(() => ({
    accounts: new Map<string, { id: string; username: string | null; role: 'admin' | 'co_admin' | 'member'; enabled: boolean; accessVersion: number; createdAt: Date }>(),
    machines: new Map<string, { id: string; accountId: string; dataEncryptionKey: Buffer | null; active: boolean; updatedAt: Date }>(),
    policies: new Map<string, { id: string; kind: string; resourceId: string; ownerAccountId: string; version: number; adminManaged: boolean; grants: Array<{ accountId: string; actions: string[] }> }>(),
    audits: [] as Array<Record<string, unknown>>,
    drainRevokedMachineSessions: vi.fn(async () => ({ drained: 0, deferredBusy: 0, stranded: 0, stoppedRunners: 0, targetMachineIds: [] as string[] })),
    notifyAccountAccessChanged: vi.fn(),
    provisionMemberNmemSpaceBestEffort: vi.fn(async () => undefined),
    applyOnboardingExtensions: vi.fn(async () => undefined),
    listAvailableOnboardingExtensions: vi.fn(() => [{ id: 'yulor-desktop', title: 'Desktop' }]),
    isKnownDepartment: vi.fn(async () => true),
}));

vi.mock('@/storage/db', () => {
    const dbMock = {
        account: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => mocks.accounts.get(where.id) ?? null),
            findFirst: vi.fn(async ({ where }: { where?: { id?: { in?: string[] }; role?: string; enabled?: boolean } } = {}) => {
                let rows = [...mocks.accounts.values()];
                if (where?.id?.in) {
                    const set = new Set(where.id.in);
                    rows = rows.filter((r) => set.has(r.id));
                }
                if (where?.role !== undefined) rows = rows.filter((r) => r.role === where.role);
                if (where?.enabled !== undefined) rows = rows.filter((r) => r.enabled === where.enabled);
                rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
                return rows[0] ?? null;
            }),
            findMany: vi.fn(async ({ where }: { where?: AccountFilter } = {}) => {
                // withHumanAccountWhere wraps the requested IDs and service exclusion in AND.
                let rows = [...mocks.accounts.values()];
                for (const filter of [where, ...(where?.AND ?? [])]) {
                    const ids = filter?.id?.in;
                    const excludedRole = filter?.role?.not;
                    if (ids) rows = rows.filter(r => ids.includes(r.id));
                    if (excludedRole) rows = rows.filter(r => r.role !== excludedRole);
                    const excludedPrefix = filter?.OR?.find(clause => clause.NOT)?.NOT?.username?.startsWith;
                    if (excludedPrefix) rows = rows.filter(r => !r.username?.startsWith(excludedPrefix));
                }
                return rows;
            }),
        },
        machine: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => mocks.machines.get(where.id) ?? null),
            findMany: vi.fn(async ({ where }: { where?: { id?: { in?: string[] } } } = {}) => {
                let rows = [...mocks.machines.values()].filter((m) => m.dataEncryptionKey !== null);
                if (where?.id?.in) {
                    const set = new Set(where.id.in);
                    rows = rows.filter((m) => set.has(m.id));
                }
                return rows;
            }),
        },
        lmcResourcePolicy: {
            findMany: vi.fn(async ({ where }: { where?: { resourceId?: { in?: string[] }; grants?: { some?: { accountId?: string } } } } = {}) => {
                let rows = [...mocks.policies.values()];
                if (where?.resourceId?.in) {
                    const set = new Set(where.resourceId.in);
                    rows = rows.filter((p) => set.has(p.resourceId));
                }
                if (where?.grants?.some?.accountId) {
                    const aid = where.grants.some.accountId;
                    rows = rows.filter((p) => p.grants.some((g) => g.accountId === aid));
                }
                return rows;
            }),
            findUnique: vi.fn(async ({ where }: { where: { kind_resourceId?: { kind: string; resourceId: string } } }) => {
                const rid = where.kind_resourceId?.resourceId;
                return rid ? (mocks.policies.get(rid) ?? null) : null;
            }),
            upsert: vi.fn(async ({ where, create }: { where: { kind_resourceId: { kind: string; resourceId: string } }; create: { kind: string; resourceId: string; ownerAccountId: string; version: number; adminManaged: boolean } }) => {
                const rid = where.kind_resourceId.resourceId;
                const existing = mocks.policies.get(rid);
                if (existing) {
                    existing.version += 1;
                    return existing;
                }
                const created = { id: `pol_${rid}`, ...create, grants: [] };
                mocks.policies.set(rid, created);
                return created;
            }),
        },
        lmcResourceGrant: {
            update: vi.fn(async ({ where, data }: { where: { policyId_accountId: { policyId: string; accountId: string } }; data: { actions: string[] } }) => {
                for (const p of mocks.policies.values()) {
                    if (p.id !== where.policyId_accountId.policyId) continue;
                    const g = p.grants.find((item) => item.accountId === where.policyId_accountId.accountId);
                    if (g) g.actions = data.actions;
                }
            }),
            create: vi.fn(async ({ data }: { data: { policyId: string; accountId: string; actions: string[] } }) => {
                for (const p of mocks.policies.values()) {
                    if (p.id !== data.policyId) continue;
                    p.grants.push({ accountId: data.accountId, actions: data.actions });
                }
            }),
            delete: vi.fn(async ({ where }: { where: { policyId_accountId: { policyId: string; accountId: string } } }) => {
                for (const p of mocks.policies.values()) {
                    if (p.id !== where.policyId_accountId.policyId) continue;
                    p.grants = p.grants.filter((g) => g.accountId !== where.policyId_accountId.accountId);
                }
            }),
        },
        lmcDeviceRun: {
            updateMany: vi.fn(async () => ({ count: 0 })),
        },
        lmcAccessAudit: {
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                mocks.audits.push(data);
                return { id: `aud_${mocks.audits.length}`, ...data };
            }),
        },
    };
    return { db: dbMock };
});

vi.mock('./transaction', () => ({
    accessTransaction: async <T>(fn: (tx: unknown) => Promise<T>) => {
        const { db } = await import('@/storage/db');
        return fn(db);
    },
}));

vi.mock('./sessionDrain', () => ({
    drainRevokedMachineSessions: (...args: unknown[]) => mocks.drainRevokedMachineSessions(...(args as [])),
    hasNonEmptyDrainSummary: (s: { drained?: number; deferredBusy?: number; stranded?: number; stoppedRunners?: number } | null | undefined) =>
        Boolean(s && ((s.drained ?? 0) + (s.deferredBusy ?? 0) + (s.stranded ?? 0) + (s.stoppedRunners ?? 0) > 0)),
}));

vi.mock('./sessionNotifications', () => ({
    notifyAccountAccessChanged: (...args: unknown[]) => mocks.notifyAccountAccessChanged(...args),
}));

vi.mock('./nmemProvision', () => ({
    provisionMemberNmemSpaceBestEffort: () => mocks.provisionMemberNmemSpaceBestEffort(),
}));

vi.mock('./dingtalk/departments', () => ({
    isKnownDepartment: () => mocks.isKnownDepartment(),
    resolveAccountDepartment: vi.fn(async () => null),
    resolveAccountDepartments: vi.fn(async () => new Map()),
}));

vi.mock('./dingtalk/personalBots', () => ({
    personalBotManager: {
        stopAccount: vi.fn(),
        reconcileAccount: vi.fn(async () => undefined),
    },
}));

vi.mock('./onboarding', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./onboarding')>();
    return {
        ...actual,
        listAvailableOnboardingExtensions: (...args: unknown[]) => mocks.listAvailableOnboardingExtensions(...(args as [])),
        applyOnboardingExtensions: (...args: unknown[]) => mocks.applyOnboardingExtensions(...(args as [])),
    };
});

import { resolveRoleProfileForDepartment, roleProfileStore } from './roleProfiles';
import { memberPolicyStore, resolveEffectiveMemberPolicy } from './memberPolicies';
import { clusterStore } from './clusterStore';
import { accountsService } from './accounts';
import { registerAccountRoutes } from './routes';

const ORIGIN = 'https://yulor.example.test';

describe('Role Profiles (store, service & REST routes)', () => {
    let dir: string;
    let prevDataDir: string | undefined;

    beforeEach(() => {
        prevDataDir = process.env.DATA_DIR;
        dir = mkdtempSync(join(tmpdir(), 'lmc-role-profiles-'));
        process.env.DATA_DIR = dir;
        mocks.accounts.clear();
        mocks.machines.clear();
        mocks.policies.clear();
        mocks.audits.length = 0;
        mocks.drainRevokedMachineSessions.mockReset().mockResolvedValue({
            drained: 0, deferredBusy: 0, stranded: 0, stoppedRunners: 0, targetMachineIds: [],
        });
        mocks.notifyAccountAccessChanged.mockReset();
        mocks.applyOnboardingExtensions.mockReset();

        const now = new Date('2026-12-22T00:00:00Z');
        mocks.accounts.set('admin-1', { id: 'admin-1', username: 'owner', role: 'admin', enabled: true, accessVersion: 0, createdAt: now });
        mocks.accounts.set('coadmin-1', { id: 'coadmin-1', username: 'lead', role: 'co_admin', enabled: true, accessVersion: 0, createdAt: now });
        mocks.accounts.set('member-a', { id: 'member-a', username: 'algo1', role: 'member', enabled: true, accessVersion: 0, createdAt: now });
        mocks.accounts.set('member-b', { id: 'member-b', username: 'dev1', role: 'member', enabled: true, accessVersion: 0, createdAt: now });
        mocks.accounts.set('member-pending', { id: 'member-pending', username: 'newbie', role: 'member', enabled: true, accessVersion: 0, createdAt: now });

        mocks.machines.set('m-work1', { id: 'm-work1', accountId: 'admin-1', dataEncryptionKey: Buffer.from('k'), active: true, updatedAt: now });
        mocks.machines.set('m-work2', { id: 'm-work2', accountId: 'admin-1', dataEncryptionKey: Buffer.from('k'), active: true, updatedAt: now });
        mocks.policies.set('m-work1', {
            id: 'pol_m-work1',
            kind: 'machine',
            resourceId: 'm-work1',
            ownerAccountId: 'admin-1',
            version: 1,
            adminManaged: true,
            grants: [{ accountId: 'member-a', actions: ['read', 'execute', 'execute:agy', 'execute:claude'] }],
        });
        mocks.policies.set('m-work2', {
            id: 'pol_m-work2',
            kind: 'machine',
            resourceId: 'm-work2',
            ownerAccountId: 'admin-1',
            version: 1,
            adminManaged: true,
            grants: [{ accountId: 'member-a', actions: ['read', 'execute', 'execute:agy', 'execute:claude'] }],
        });
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(dir, { recursive: true, force: true });
    });

    it('supports CRUD, duplicate-name guard, corrupt-store fail-closed, pool pruning and auto model family upgrades', () => {
        clusterStore.createPool({ id: 'algo-pool', name: 'Algo Pool' }, 'admin-1');
        const created = roleProfileStore.create({
            name: '算法策略 · 无 Claude',
            description: '仅开放 Gemini，屏蔽 Claude',
            tone: 'warning',
            policy: {
                promptReviewLevel: 'strict',
                clusterAccess: { enabled: true, engines: ['agy'], poolId: 'algo-pool' },
                modelPolicy: {
                    allowedModels: { agy: ['gemini-4-neon'] },
                    allowedEffortLevels: ['low', 'medium', 'high'],
                },
                dingtalkBotAccess: { companyBot: true, personalBot: false },
            },
            machines: [{ machineId: 'm-work1', actions: ['read', 'execute', 'execute:agy'] }],
            syncMachines: true,
        }, 'admin-1');
        expect(created.id).toMatch(/^rp_/);
        expect(created.syncMachines).toBe(true);

        // Duplicate name (case-insensitive) is rejected with 409
        expect(() => roleProfileStore.create({ name: '  算法策略 · 无 claude ', policy: {} }, 'admin-1'))
            .toThrowError(expect.objectContaining({ status: 409, code: 'duplicate_role_profile_name' }));

        // Auto model family upgrade migrates saved role profiles too
        const up = roleProfileStore.applyModelFamilyUpgrades('agy', ['gemini-4-neon', 'gemini-5-neon']);
        expect(up.updatedProfiles).toBe(1);
        expect(roleProfileStore.get(created.id)?.policy.modelPolicy?.allowedModels?.agy).toEqual(['gemini-5-neon']);

        // Pool deletion prunes references cleanly from role profiles
        const pruned = roleProfileStore.pruneDeletedClusterPool('algo-pool', 'admin-1');
        expect(pruned).toBe(1);
        expect(roleProfileStore.get(created.id)?.policy.clusterAccess?.poolId).toBeUndefined();

        // Corrupt JSON fails closed on mutation instead of overwriting
        writeFileSync(join(dir, 'lmc-role-profiles.json'), '{broken', 'utf8');
        expect(() => roleProfileStore.create({ name: 'Another', policy: {} }, 'admin-1'))
            .toThrowError(expect.objectContaining({ status: 500, code: 'role_profile_store_corrupt' }));

        // A single corrupted profile entry also fails closed on mutation instead of being silently dropped
        writeFileSync(join(dir, 'lmc-role-profiles.json'), JSON.stringify({
            schemaVersion: 1,
            profiles: { [created.id]: created, rp_corrupt: { id: 'rp_corrupt', broken: true } },
        }), 'utf8');
        expect(() => roleProfileStore.create({ name: 'Another2', policy: {} }, 'admin-1'))
            .toThrowError(expect.objectContaining({ status: 500, code: 'role_profile_store_corrupt' }));
    });

    it('preserves existing model restrictions when a role profile omits modelPolicy and refuses wiping grants when all synced machines are retired', async () => {
        memberPolicyStore.set('member-a', {
            modelPolicy: { allowedModels: { agy: ['gemini-4-neon'] } },
            clusterAccess: { enabled: true, engines: ['agy'] },
        }, 'admin-1');

        const { profile: noModelPolicyProfile } = await accountsService.createRoleProfile('admin-1', {
            name: '仅算力开关角色',
            policy: {
                promptReviewLevel: 'strict',
                clusterAccess: { enabled: true, engines: ['agy'] },
            },
        });
        await accountsService.applyRoleProfile('admin-1', noModelPolicyProfile.id, { accountIds: ['member-a'] });
        expect(resolveEffectiveMemberPolicy('member-a', 'member').modelPolicy.allowedModels.agy).toEqual(['gemini-4-neon']);

        const { profile: retiredMachineProfile } = await accountsService.createRoleProfile('admin-1', {
            name: '旧设备同步角色',
            policy: { clusterAccess: { enabled: true, engines: ['agy'] } },
            machines: [{ machineId: 'm-work1', actions: ['read', 'execute', 'execute:agy'] }],
            syncMachines: true,
        });
        // Retire m-work1 after saving the profile
        mocks.machines.delete('m-work1');
        await expect(accountsService.applyRoleProfile('admin-1', retiredMachineProfile.id, { accountIds: ['member-a'] }))
            .rejects.toMatchObject({ status: 409, code: 'role_profile_machines_retired' });
        // Unrelated grants on m-work2 stay intact
        expect(mocks.policies.get('m-work2')?.grants.find((g) => g.accountId === 'member-a')?.actions).toEqual(['read', 'execute', 'execute:agy', 'execute:claude']);
    });

    it('applies role profiles to members, preserves department overrides, syncs edits, snapshots from member, and blocks admins/non-admins', async () => {
        // Pre-set a department override and old Claude access on member-a
        memberPolicyStore.set('member-a', {
            departmentOverrideId: 'dept-algo',
            clusterAccess: { enabled: true, engines: ['claude', 'agy'] },
            modelPolicy: {
                allowedModels: { claude: ['claude-opus-5-6'], agy: ['gemini-4-neon', 'claude-opus-5-5'] },
                workerOnlyModels: { agy: ['claude-opus-5-5'] },
            },
        }, 'admin-1');

        // 1. Create a no-Claude role profile with syncMachines=true
        const { profile } = await accountsService.createRoleProfile('admin-1', {
            name: '算法策略无Claude',
            tone: 'warning',
            policy: {
                promptReviewLevel: 'strict',
                clusterAccess: { enabled: true, engines: ['agy'] },
                modelPolicy: { allowedModels: { agy: ['gemini-4-neon', 'gemini-4-hydrogen'] } },
                dingtalkBotAccess: { companyBot: true, personalBot: false },
            },
            machines: [
                { machineId: 'm-work1', actions: ['read', 'execute', 'execute:agy'] },
                { machineId: 'm-work2', actions: ['read', 'execute', 'execute:agy'] },
            ],
            syncMachines: true,
        });

        // 2. Refuses single apply to admin
        await expect(accountsService.applyRoleProfile('admin-1', profile.id, { accountIds: ['admin-1'] }))
            .rejects.toMatchObject({ status: 400, code: 'cannot_apply_role_profile_to_admin' });

        // 3. Batch apply skips admin, updates member-a & member-b, clears old Claude grants & preserves departmentOverrideId
        const applyRes = await accountsService.applyRoleProfile('admin-1', profile.id, {
            accountIds: ['admin-1', 'member-a', 'member-b', 'ghost-id'],
        });
        expect(applyRes.appliedAccountIds).toEqual(['member-a', 'member-b']);
        expect(applyRes.skippedAdminIds).toEqual(['admin-1']);
        expect(applyRes.missingAccountIds).toEqual(['ghost-id']);

        const effA = resolveEffectiveMemberPolicy('member-a', 'member');
        expect(effA.roleProfileId).toBe(profile.id);
        expect(effA.departmentOverrideId).toBe('dept-algo');
        expect(effA.clusterAccess.engines).toEqual(['agy']);
        expect(effA.modelPolicy.allowedModels.claude).toBeUndefined();
        expect(effA.modelPolicy.allowedModels.agy).toEqual(['gemini-4-neon', 'gemini-4-hydrogen']);
        expect(effA.modelPolicy.workerOnlyModels.agy).toBeUndefined();
        expect(mocks.policies.get('m-work1')?.grants.find((g) => g.accountId === 'member-a')?.actions).toEqual(['read', 'execute', 'execute:agy']);

        // 4. Updating profile with syncAssignedMembers propagates immediately to all bound members
        const upd = await accountsService.updateRoleProfile('admin-1', profile.id, {
            name: '算法策略无Claude',
            policy: {
                promptReviewLevel: 'strict',
                clusterAccess: { enabled: true, engines: ['agy'] },
                modelPolicy: { allowedModels: { agy: ['gemini-4-neon'] } },
            },
            machines: [{ machineId: 'm-work1', actions: ['read', 'execute', 'execute:agy'] }],
            syncMachines: true,
            syncAssignedMembers: true,
        });
        expect(upd.syncResult?.appliedAccountIds.sort()).toEqual(['member-a', 'member-b']);
        expect(resolveEffectiveMemberPolicy('member-b', 'member').modelPolicy.allowedModels.agy).toEqual(['gemini-4-neon']);

        // 5. Snapshot a new role profile from an existing member
        const fromRes = await accountsService.createRoleProfileFromMember('admin-1', 'member-a', {
            name: '复制自算法1',
            bindSourceMember: true,
        });
        expect(fromRes.boundSourceMember).toBe(true);
        expect(fromRes.profile.policy.clusterAccess?.engines).toEqual(['agy']);
        expect(fromRes.profile.machines).toEqual([{ machineId: 'm-work1', actions: ['read', 'execute', 'execute:agy'] }]);
        expect(resolveEffectiveMemberPolicy('member-a', 'member').roleProfileId).toBe(fromRes.profile.id);

        // 6. Approve pending member with a roleProfileId
        memberPolicyStore.setApprovalPending('member-pending', true, 'system');
        const approved = await accountsService.approveMember('admin-1', 'member-pending', {
            roleProfileId: profile.id,
        });
        expect(approved.approvalPending).toBe(false);
        expect(resolveEffectiveMemberPolicy('member-pending', 'member').roleProfileId).toBe(profile.id);
        expect(resolveEffectiveMemberPolicy('member-pending', 'member').clusterAccess.engines).toEqual(['agy']);

        // 7. Deleting profile unlinks bound members without stripping their permissions
        const del = await accountsService.deleteRoleProfile('admin-1', profile.id);
        expect(del.deleted).toBe(true);
        expect(del.unboundMembers).toBe(2); // member-b + member-pending
        expect(resolveEffectiveMemberPolicy('member-b', 'member').roleProfileId).toBeNull();
        expect(resolveEffectiveMemberPolicy('member-b', 'member').clusterAccess.engines).toEqual(['agy']);

        // 8. Non-admin callers (co_admin / member) are strictly refused
        await expect(accountsService.listRoleProfiles('coadmin-1')).rejects.toMatchObject({ status: 403, code: 'admin_required' });
        await expect(accountsService.createRoleProfile('member-a', { name: 'Hack', policy: {} })).rejects.toMatchObject({ status: 403, code: 'admin_required' });
    });

    it('enforces web-token and admin-only RBAC on role-profile REST routes', async () => {
        const app = Fastify();
        registerAccountRoutes(app, {
            enabled: () => true,
            origin: ORIGIN,
            accounts: accountsService,
            verifyToken: async (token) => {
                if (token === 'admin-web') return { userId: 'admin-1', kind: 'web' };
                if (token === 'admin-device') return { userId: 'admin-1', kind: 'device' };
                if (token === 'coadmin-web') return { userId: 'coadmin-1', kind: 'web' };
                return null;
            },
        });

        const deviceRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/access/role-profiles',
            headers: { authorization: 'Bearer admin-device' },
        });
        expect(deviceRes.statusCode).toBe(401);

        const coadminRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/access/role-profiles',
            headers: { authorization: 'Bearer coadmin-web' },
        });
        expect(coadminRes.statusCode).toBe(403);

        const createRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/access/role-profiles',
            headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            payload: {
                name: '研发标准角色',
                policy: {
                    clusterAccess: { enabled: true, engines: ['agy', 'claude'] },
                    modelPolicy: { workerOnlyEngines: ['claude'] },
                },
            },
        });
        expect(createRes.statusCode).toBe(200);
        const createdId = createRes.json().profile.id as string;

        const listRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/access/role-profiles',
            headers: { authorization: 'Bearer admin-web' },
        });
        expect(listRes.statusCode).toBe(200);
        expect(listRes.json().profiles).toHaveLength(1);
        expect(listRes.json().profiles[0].id).toBe(createdId);

        const applyRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/access/role-profiles/${createdId}/apply`,
            headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
            payload: { accountIds: ['member-b'] },
        });
        expect(applyRes.statusCode).toBe(200);
        expect(applyRes.json().appliedAccountIds).toEqual(['member-b']);

        const syncRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/access/role-profiles/${createdId}/sync`,
            headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
        });
        expect(syncRes.statusCode).toBe(200);
        expect(syncRes.json().appliedAccountIds).toEqual(['member-b']);

        await app.close();
    });

    it('binds DingTalk departments uniquely, resolves leaf-beats-parent, and auto-approves pending members fail-closed', async () => {
        const execRole = roleProfileStore.create({
            name: '管理层角色',
            policy: {
                promptReviewLevel: 'none',
                clusterAccess: { enabled: true, engines: ['claude', 'agy'] },
            },
            machines: [{ machineId: 'm-work1', actions: ['read', 'execute', 'execute:agy', 'execute:claude'] }],
            syncMachines: true,
            departmentIds: [' 111101128 ', '111101128'],
        }, 'admin-1');
        expect(execRole.departmentIds).toEqual(['111101128']);

        const staffRole = roleProfileStore.create({
            name: '职能基础角色',
            policy: {
                promptReviewLevel: 'strict',
                clusterAccess: { enabled: true, engines: ['agy'] },
                modelPolicy: { allowedModels: { agy: ['gemini-helium'] } },
            },
            machines: [{ machineId: 'm-work1', actions: ['read', 'execute', 'execute:agy'] }],
            syncMachines: true,
            departmentIds: ['1041671203', '1041998187'],
        }, 'admin-1');

        // Cross-profile duplicate department is rejected with 409
        expect(() => roleProfileStore.create({
            name: '冲突角色',
            policy: {},
            departmentIds: ['1041671203'],
        }, 'admin-1')).toThrowError(expect.objectContaining({ status: 409, code: 'role_profile_department_conflict' }));

        // Updating self without changing departmentIds preserves existing bindings
        const updatedExec = roleProfileStore.update(execRole.id, {
            name: '管理层角色',
            description: '仅限直接归属总经办',
        }, 'admin-1');
        expect(updatedExec.departmentIds).toEqual(['111101128']);

        // Updating another role to steal a bound department fails with 409
        expect(() => roleProfileStore.update(staffRole.id, {
            name: '职能基础角色',
            departmentIds: ['1041671203', '111101128'],
        }, 'admin-1')).toThrowError(expect.objectContaining({ status: 409, code: 'role_profile_department_conflict' }));

        // Leaf child department overrides parent department
        expect(resolveRoleProfileForDepartment({
            primaryDeptId: '1041671203',
            ancestorIds: ['1041671203', '111101128'],
        })).toMatchObject({ profile: { id: staffRole.id }, matchedDeptId: '1041671203' });

        // Unmapped child department inherits mapped parent department
        expect(resolveRoleProfileForDepartment({
            primaryDeptId: '999999',
            ancestorIds: ['999999', '111101128'],
        })).toMatchObject({ profile: { id: execRole.id }, matchedDeptId: '111101128' });

        // Completely unmapped or null department fails closed
        expect(resolveRoleProfileForDepartment({ primaryDeptId: '888888', ancestorIds: ['888888'] })).toBeNull();
        expect(resolveRoleProfileForDepartment(null)).toBeNull();

        // Auto-approve pending member by department fails closed when dept unknown or unmapped
        memberPolicyStore.setApprovalPending('member-pending', true, 'system');
        expect(await accountsService.autoApprovePendingMemberByDepartment({
            accountId: 'member-pending',
            deptInfo: null,
        })).toEqual({ approved: false, reason: 'department_unknown' });
        expect(memberPolicyStore.isApprovalPending('member-pending')).toBe(true);

        expect(await accountsService.autoApprovePendingMemberByDepartment({
            accountId: 'member-pending',
            deptInfo: {
                primaryDeptId: '777777',
                topDeptId: '777777',
                topDeptName: '未知部门',
                leafDeptId: '777777',
                leafDeptName: '未知部门',
                deptPath: '未知部门',
                ancestorIds: ['777777'],
            },
        })).toEqual({ approved: false, reason: 'no_matching_role' });
        expect(memberPolicyStore.isApprovalPending('member-pending')).toBe(true);

        // Multi-department member whose departments resolve to DIFFERENT role profiles fails closed
        expect(await accountsService.autoApprovePendingMemberByDepartment({
            accountId: 'member-pending',
            deptInfo: {
                primaryDeptId: '111101128',
                topDeptId: '111101128',
                topDeptName: '总经办',
                leafDeptId: '111101128',
                leafDeptName: '总经办',
                deptPath: '总经办',
                ancestorIds: ['111101128'],
            },
            allDeptInfos: [
                {
                    primaryDeptId: '111101128',
                    topDeptId: '111101128',
                    topDeptName: '总经办',
                    leafDeptId: '111101128',
                    leafDeptName: '总经办',
                    deptPath: '总经办',
                    ancestorIds: ['111101128'],
                },
                {
                    primaryDeptId: '1041671203',
                    topDeptId: '111101128',
                    topDeptName: '总经办',
                    leafDeptId: '1041671203',
                    leafDeptName: '人事行政',
                    deptPath: '总经办 / 人事行政',
                    ancestorIds: ['1041671203', '111101128'],
                },
            ],
        })).toEqual({ approved: false, reason: 'ambiguous_departments' });
        expect(memberPolicyStore.isApprovalPending('member-pending')).toBe(true);

        // Matched leaf department auto-approves with staffRole (NEVER execRole!)
        const approved = await accountsService.autoApprovePendingMemberByDepartment({
            accountId: 'member-pending',
            deptInfo: {
                primaryDeptId: '1041671203',
                topDeptId: '111101128',
                topDeptName: '总经办',
                leafDeptId: '1041671203',
                leafDeptName: '人事行政',
                deptPath: '总经办 / 人事行政',
                ancestorIds: ['1041671203', '111101128'],
            },
            displayName: '人事新同学',
        });
        expect(approved).toEqual({
            approved: true,
            roleProfileId: staffRole.id,
            roleProfileName: '职能基础角色',
            matchedDeptId: '1041671203',
        });
        expect(memberPolicyStore.isApprovalPending('member-pending')).toBe(false);
        const effPending = resolveEffectiveMemberPolicy('member-pending', 'member');
        expect(effPending.roleProfileId).toBe(staffRole.id);
        expect(effPending.clusterAccess.engines).toEqual(['agy']);
        expect(effPending.modelPolicy.allowedModels.agy).toEqual(['gemini-helium']);
        expect(mocks.policies.get('m-work1')?.grants.find((g) => g.accountId === 'member-pending')?.actions).toEqual(['read', 'execute', 'execute:agy']);

        // Calling again after approval fails closed (already not pending)
        expect(await accountsService.autoApprovePendingMemberByDepartment({
            accountId: 'member-pending',
            deptInfo: {
                primaryDeptId: '111101128',
                topDeptId: '111101128',
                topDeptName: '总经办',
                leafDeptId: '111101128',
                leafDeptName: '总经办',
                deptPath: '总经办',
                ancestorIds: ['111101128'],
            },
        })).toEqual({ approved: false, reason: 'not_pending_member' });

        // Legacy stored profile without departmentIds loads cleanly with []
        writeFileSync(join(dir, 'lmc-role-profiles.json'), JSON.stringify({
            schemaVersion: 1,
            profiles: {
                rp_legacy01: {
                    id: 'rp_legacy01',
                    name: '旧版角色',
                    policy: {},
                    machines: [],
                    syncMachines: false,
                    extensions: [],
                    createdAt: 1,
                    updatedAt: 1,
                    createdBy: 'admin-1',
                    updatedBy: 'admin-1',
                },
            },
        }), 'utf8');
        expect(roleProfileStore.get('rp_legacy01')?.departmentIds).toEqual([]);
    });
});
