import Fastify, { type FastifyInstance } from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { id: string; username: string; role: 'admin' | 'co_admin' | 'member'; enabled: boolean; accessVersion: number; createdAt: Date };
const state = vi.hoisted(() => ({
    accounts: new Map<string, any>(),
    audits: [] as any[],
    notified: [] as string[][],
    bindings: [] as Array<Record<string, unknown>>,
    departments: [] as Array<{ corpId: string; deptId: string; name: string; parentId: string | null }>,
    departmentsFail: false,
}));
vi.mock('@/storage/db', () => ({
    db: {
        account: {
            findUnique: async ({ where }: any) => state.accounts.get(where.id) ?? null,
            findMany: async () => [...state.accounts.values()],
        },
        machine: { findMany: async () => [] },
        lmcAccessAudit: { create: async ({ data }: any) => { state.audits.push(data); return data; } },
        lmcDingtalkBinding: {
            findMany: async ({ where }: any) => {
                if (state.departmentsFail) throw new Error('database unavailable');
                return state.bindings.filter((row) => !where?.accountId?.in || where.accountId.in.includes(row.accountId));
            },
        },
        lmcDingtalkDepartment: { findMany: async () => state.departments },
    },
}));
vi.mock('@/storage/files', () => ({ getPublicUrl: (path: string) => `https://files.invalid/${path}` }));
vi.mock('./sessionNotifications', () => ({ notifyAccountAccessChanged: (ids: string[]) => { state.notified.push(ids); } }));
vi.mock('./nmemProvision', () => ({ provisionMemberNmemSpaceBestEffort: vi.fn(async () => ({ provisioned: false })) }));

import { accountsService } from './accounts';
import { clusterStore } from './clusterStore';
import { installPersonalBotManager, type PersonalBotManager } from './dingtalk/personalBots';
import { memberPolicyStore } from './memberPolicies';
import { registerAccountRoutes } from './routes';

const ORIGIN = 'https://yulor.invalid';
const CORP = 'dingTESTCORP01';
const add = (row: Omit<Row, 'accessVersion' | 'createdAt' | 'enabled'>) =>
    state.accounts.set(row.id, { enabled: true, accessVersion: 1, createdAt: new Date(0), ...row });
const bind = (accountId: string, leaf: [string, string], top: [string, string] = leaf) => state.bindings.push({
    accountId, corpId: CORP, primaryDeptId: leaf[0], leafDeptId: leaf[0], leafDeptName: leaf[1], topDeptId: top[0], topDeptName: top[1],
    deptPath: leaf[0] === top[0] ? top[1] : `${top[1]} / ${leaf[1]}`, deptAncestorIds: leaf[0] === top[0] ? [top[0]] : [leaf[0], top[0]],
});

let dataDir = '';
const prev = { DATA_DIR: process.env.DATA_DIR, MULTI: process.env.LMC_MULTI_ACCOUNT_ENABLED };
const apps: FastifyInstance[] = [];
const bots = { stopped: [] as string[], reconciled: [] as string[] };

beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-governance-'));
    process.env.DATA_DIR = dataDir;
    process.env.LMC_MULTI_ACCOUNT_ENABLED = '1';
    state.accounts.clear();
    state.audits.length = 0;
    state.notified.length = 0;
    state.bindings.length = 0;
    state.departmentsFail = false;
    state.departments = [
        { corpId: CORP, deptId: '100', name: 'Engineering', parentId: '1' },
        { corpId: CORP, deptId: '110', name: 'Platform', parentId: '100' },
        { corpId: CORP, deptId: '200', name: 'Design', parentId: '1' },
    ];
    bots.stopped.length = 0;
    bots.reconciled.length = 0;
    installPersonalBotManager({
        stopAccount: (accountId: string) => { bots.stopped.push(accountId); },
        reconcileAccount: async (accountId: string) => { bots.reconciled.push(accountId); },
        startAll: async () => {},
        stopAll: () => {},
    } as unknown as PersonalBotManager);
    add({ id: 'admin', username: 'boss', role: 'admin' });
    add({ id: 'coadmin', username: 'helper', role: 'co_admin' });
    add({ id: 'member', username: 'worker', role: 'member' });
    add({ id: 'other', username: 'colleague', role: 'member' });
});
afterEach(async () => {
    installPersonalBotManager(null);
    while (apps.length) await apps.pop()!.close();
    rmSync(dataDir, { recursive: true, force: true });
    process.env.DATA_DIR = prev.DATA_DIR;
    process.env.LMC_MULTI_ACCOUNT_ENABLED = prev.MULTI;
});

async function http() {
    const app = Fastify();
    apps.push(app);
    registerAccountRoutes(app, {
        enabled: () => true,
        origin: ORIGIN,
        accounts: accountsService,
        verifyToken: async (token) => (state.accounts.has(token) ? { userId: token, kind: 'web' } : null),
    });
    await app.ready();
    return async (method: 'GET' | 'PUT' | 'PATCH', url: string, who: string, body?: unknown) => {
        const res = await app.inject({
            method, url,
            headers: { origin: ORIGIN, authorization: `Bearer ${who}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
            ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
        });
        return { status: res.statusCode, json: res.json() as Record<string, any> };
    };
}

describe('member list: department and effective compute pool', () => {
    it('adds each member\'s department and pool, leaving the pool out for admins', async () => {
        clusterStore.createPool({ id: 'eng', name: 'Engineering', departmentIds: ['100'] }, 'admin');
        clusterStore.createPool({ id: 'vip', name: 'VIP' }, 'admin');
        bind('member', ['110', 'Platform'], ['100', 'Engineering']);
        bind('admin', ['200', 'Design']);
        memberPolicyStore.set('other', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'vip' } }, 'admin');
        memberPolicyStore.setDepartmentOverrideId('coadmin', '200', 'admin');
        const rows = Object.fromEntries((await accountsService.list('admin')).map((row: any) => [row.id, row]));
        expect(rows.member.department).toMatchObject({ topDeptName: 'Engineering', leafDeptName: 'Platform', deptPath: 'Engineering / Platform', ancestorIds: ['110', '100'] });
        expect(rows.member.effectiveClusterPoolId).toBe('eng');
        expect(rows.other.department).toBeNull();
        expect(rows.other.effectiveClusterPoolId).toBe('vip');
        expect(rows.coadmin.department).toMatchObject({ topDeptId: '200', overridden: true });
        expect(rows.coadmin.effectiveClusterPoolId).toBe('default');
        expect(rows.admin.department).toMatchObject({ topDeptName: 'Design' });
        expect('effectiveClusterPoolId' in rows.admin).toBe(false);
        // Nothing stored: the company robot is on, a personal robot still needs a grant.
        expect(rows.member.effectivePolicy.dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });
        expect(rows.admin.effectivePolicy.dingtalkBotAccess).toEqual({ companyBot: true, personalBot: true });
    });

    it('still lists members when the organisation structure cannot be read', async () => {
        state.departmentsFail = true;
        clusterStore.createPool({ id: 'eng', name: 'Engineering', departmentIds: ['100'] }, 'admin');
        const rows = await accountsService.list('admin');
        expect(rows).toHaveLength(4);
        expect(rows.every((row: any) => !('department' in row) && !('effectiveClusterPoolId' in row))).toBe(true);
    });
});

describe('member policy: robot access, pool override and personal robot shutdown', () => {
    it('stops the personal robot as soon as the permission is taken away, and starts it on a grant', async () => {
        await accountsService.setMemberPolicy('admin', 'member', { dingtalkBotAccess: { companyBot: true, personalBot: true } });
        expect(bots.reconciled).toEqual(['member']);
        expect(bots.stopped).toEqual([]);
        const revoked = await accountsService.setMemberPolicy('admin', 'member', { dingtalkBotAccess: { personalBot: false } });
        expect(bots.stopped).toEqual(['member']);
        expect(revoked.policy.dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });
        // Still off after an unrelated robot change, and untouched by patches that do not mention robots.
        await accountsService.setMemberPolicy('admin', 'member', { dingtalkBotAccess: { companyBot: false } });
        expect(bots.stopped).toEqual(['member', 'member']);
        await accountsService.setMemberPolicy('admin', 'member', { promptReviewLevel: 'none' });
        expect(bots.stopped).toHaveLength(2);
        expect(bots.reconciled).toEqual(['member']);
        // An admin's robot is never stopped by a stored `false`.
        await accountsService.setMemberPolicy('admin', 'admin', { dingtalkBotAccess: { personalBot: false } });
        expect(bots.stopped).toHaveLength(2);
        const audit = state.audits.find((row) => row.action === 'account.policy.update' && row.after.dingtalkBotAccess.personalBot === false);
        expect(audit).toMatchObject({ actorId: 'admin', targetId: 'member', before: { dingtalkBotAccess: { companyBot: true, personalBot: true } } });
    });

    it('accepts only existing pools as a member override and lets only admins save', async () => {
        await expect(accountsService.setMemberPolicy('admin', 'member', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'ghost' } }))
            .rejects.toMatchObject({ status: 404, code: 'cluster_pool_not_found' });
        expect(memberPolicyStore.get('member')).toBeNull();
        clusterStore.createPool({ id: 'eng', name: 'Engineering' }, 'admin');
        const saved = await accountsService.setMemberPolicy('admin', 'member', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'eng' } });
        expect(saved.policy.clusterAccess).toEqual({ enabled: true, engines: ['claude'], poolId: 'eng' });
        expect((await accountsService.setMemberPolicy('admin', 'member', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'default' } })).policy.clusterAccess.poolId).toBe('default');
        await expect(accountsService.setMemberPolicy('admin', 'member', { departmentOverrideId: '999' })).rejects.toMatchObject({ status: 404, code: 'department_not_found' });
        for (const actor of ['coadmin', 'member']) {
            await expect(accountsService.setMemberPolicy(actor, 'other', { dingtalkBotAccess: { companyBot: true } })).rejects.toMatchObject({ status: 403, code: 'admin_required' });
            await expect(accountsService.setMemberDepartment(actor, 'other', '100')).rejects.toMatchObject({ status: 403, code: 'admin_required' });
        }
        expect(memberPolicyStore.getDingtalkBotAccess('other')).toBeNull();
    });
});

describe('PUT /v1/lmc/access/members/:accountId/department', () => {
    it('sets and clears the override, audits it and returns the effective department', async () => {
        bind('member', ['110', 'Platform'], ['100', 'Engineering']);
        const call = await http();
        const url = '/v1/lmc/access/members/member/department';
        const set = await call('PUT', url, 'admin', { deptId: '200' });
        expect(set.status).toBe(200);
        expect(set.json).toEqual({ department: { primaryDeptId: '200', topDeptId: '200', topDeptName: 'Design', leafDeptId: '200', leafDeptName: 'Design', deptPath: 'Design', ancestorIds: ['200'], overridden: true } });
        expect(state.audits).toEqual([expect.objectContaining({ actorId: 'admin', targetId: 'member', kind: 'account', action: 'member.department.update', before: { departmentOverrideId: null }, after: { departmentOverrideId: '200' } })]);
        expect(state.notified).toEqual([['admin', 'member']]);
        // Same value again: stored, but nothing new to audit.
        await call('PUT', url, 'admin', { deptId: '200' });
        expect(state.audits).toHaveLength(1);

        const cleared = await call('PUT', '/v1/lmc/accounts/member/department', 'admin', { deptId: null });
        expect(cleared.json.department).toMatchObject({ deptPath: 'Engineering / Platform', leafDeptId: '110' });
        expect(cleared.json.department.overridden).toBeUndefined();
        expect(state.audits[1]).toMatchObject({ action: 'member.department.update', before: { departmentOverrideId: '200' }, after: { departmentOverrideId: null } });
        // An account with neither a binding nor an override has no department.
        expect((await call('PUT', '/v1/lmc/access/members/other/department', 'admin', { deptId: null })).json).toEqual({ department: null });
    });

    it('is admin-only and validates the body, the account and the department', async () => {
        const call = await http();
        const url = '/v1/lmc/access/members/member/department';
        for (const who of ['coadmin', 'member']) {
            const res = await call('PUT', url, who, { deptId: '200' });
            expect([res.status, res.json.code], who).toEqual([403, 'admin_required']);
        }
        expect((await call('PUT', url, 'admin', { deptId: '999' })).json.code).toBe('department_not_found');
        expect((await call('PUT', '/v1/lmc/access/members/ghost/department', 'admin', { deptId: '200' })).status).toBe(404);
        for (const body of [{}, { deptId: 'has space' }, { deptId: 200 }, { deptId: '200', extra: true }]) {
            expect((await call('PUT', url, 'admin', body)).json.code, JSON.stringify(body)).toBe('invalid_input');
        }
        expect(memberPolicyStore.getDepartmentOverrideId('member')).toBeNull();
        expect(state.audits).toHaveLength(0);
    });
});

describe('member governance paths under /v1/lmc/access/members', () => {
    it('serves the same list and policy patch as the account routes', async () => {
        const call = await http();
        const members = await call('GET', '/v1/lmc/access/members', 'admin');
        const accounts = await call('GET', '/v1/lmc/accounts', 'admin');
        expect(members.status).toBe(200);
        expect(members.json.members).toEqual(accounts.json.accounts);
        expect((await call('GET', '/v1/lmc/access/members', 'member')).status).toBe(403);

        const patched = await call('PATCH', '/v1/lmc/access/members/member/policy', 'admin', { dingtalkBotAccess: { companyBot: true } });
        expect(patched.status).toBe(200);
        expect(patched.json.policy.dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });
        expect((await call('PUT', '/v1/lmc/accounts/member/policy', 'admin', { dingtalkBotAccess: { personalBot: true } })).json.policy.dingtalkBotAccess).toEqual({ companyBot: true, personalBot: true });
        expect((await call('PATCH', '/v1/lmc/access/members/member/policy', 'admin', { dingtalkBotAccess: { companyBot: 'yes' } })).json.code).toBe('invalid_input');
        expect((await call('PATCH', '/v1/lmc/access/members/member/policy', 'coadmin', { dingtalkBotAccess: { companyBot: false } })).status).toBe(403);
    });
});
