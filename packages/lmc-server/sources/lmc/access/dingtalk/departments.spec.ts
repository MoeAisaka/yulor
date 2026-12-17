import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/storage/db', () => ({ db: {} }));

import { memberPolicyStore } from '../memberPolicies';
import { createDingtalkClient, normalizeDingtalkDeptIdList, sanitizeDingtalkDeptName } from './client';
import type { DingtalkRuntime } from './config';
import {
    createDepartmentSyncCache,
    isKnownDepartment,
    listKnownDepartments,
    resolveAccountDepartment,
    resolveAccountDepartments,
    resolveDepartmentFromDeptIds,
    syncMemberDepartment,
} from './departments';
import { createDingtalkService } from './service';
import { createDingtalkSimulator, createMemoryDepartmentStore, createMemoryRepo, TEST_SECRETS } from './testkit';

const CORP = 'dingTESTCORP01';
const ORIGIN = 'https://yulor.example.test';

/** Company(1) > Engineering(100) > Platform(110) > Runtime(111); Company(1) > Design(200). */
function world() {
    const sim = createDingtalkSimulator(CORP);
    sim.departments.set('1', { name: 'Example Company', parentId: null });
    sim.departments.set('100', { name: 'Engineering', parentId: '1' });
    sim.departments.set('110', { name: 'Platform', parentId: '100' });
    sim.departments.set('111', { name: 'Runtime', parentId: '110' });
    sim.departments.set('200', { name: 'Design', parentId: '1' });
    const client = createDingtalkClient({ credentials: { appKey: 'dingTESTAPPKEY01', appSecret: TEST_SECRETS.appSecret, corpId: CORP }, fetch: sim.fetch, timeoutMs: 1000 });
    const mem = createMemoryDepartmentStore();
    const sync = (accountId: string, deptIds: readonly string[] | undefined, cache = createDepartmentSyncCache()) => {
        if (!mem.bindings.has(accountId)) mem.addBinding(accountId, CORP);
        return syncMemberDepartment({ client, store: mem.store, corpId: CORP, accountId, deptIds, cache, now: () => 1_700_000_000_000 });
    };
    return { sim, client, mem, sync };
}

let dataDir = '';
beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-dingtalk-dept-'));
    process.env.DATA_DIR = dataDir;
});
afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
});

describe('DingTalk client: departments', () => {
    it('reads dept_id_list as strings and answers department lookups tri-state', async () => {
        const { sim, client } = world();
        sim.members.set('user-a', { unionId: 'union-a', name: 'Alice', deptIds: [111, '200', 111, -5, 1.5, null as unknown as number] });
        sim.members.set('user-b', { unionId: 'union-b' });
        expect(await client.memberStatus('user-a', 'union-a')).toEqual({ kind: 'active', userId: 'user-a', unionId: 'union-a', name: 'Alice', deptIds: ['111', '200'] });
        // No list from DingTalk: the field is simply absent, never an empty guess.
        expect(await client.memberStatus('user-b', 'union-b')).toEqual({ kind: 'active', userId: 'user-b', unionId: 'union-b' });

        expect(await client.getDepartment('110')).toEqual({ kind: 'found', deptId: '110', name: 'Platform', parentId: '100' });
        expect(await client.getDepartment('1')).toEqual({ kind: 'found', deptId: '1', name: 'Example Company', parentId: null });
        expect(await client.getDepartment('999')).toEqual({ kind: 'not_found' });
        expect(await client.getDepartment('bad id')).toEqual({ kind: 'unknown' });
        expect(await client.listParentDepartments('111')).toEqual({ kind: 'found', parentIds: ['111', '110', '100', '1'] });
        expect(await client.listParentDepartments('999')).toEqual({ kind: 'not_found' });
        sim.deptMode = 'fail';
        expect(await client.getDepartment('110')).toEqual({ kind: 'unknown' });
        expect(await client.listParentDepartments('111')).toEqual({ kind: 'unknown' });
        sim.memberMode = 'timeout';
        expect(await client.getDepartment('110')).toEqual({ kind: 'unknown' });
    });

    it('sends every outbound call with redirect: error and the documented department paths', async () => {
        const { sim, client } = world();
        sim.members.set('user-a', { unionId: 'union-a', deptIds: [111] });
        await client.memberStatus('user-a');
        await client.getDepartment('111');
        await client.listParentDepartments('111');
        expect(sim.calls).toEqual(expect.arrayContaining([
            'POST oapi.dingtalk.com/topapi/v2/department/get',
            'POST oapi.dingtalk.com/topapi/v2/department/listparentbydept',
        ]));
        expect(sim.redirects.length).toBeGreaterThanOrEqual(4);
        expect(sim.redirects.every((value) => value === 'error')).toBe(true);
    });

    it('normalises ids and names defensively', () => {
        expect(normalizeDingtalkDeptIdList('nope')).toBeNull();
        expect(normalizeDingtalkDeptIdList([1, '2', 2, 0, 'x y', {}])).toEqual(['1', '2']);
        expect(normalizeDingtalkDeptIdList(Array.from({ length: 200 }, (_, i) => i + 1))).toHaveLength(64);
        expect(sanitizeDingtalkDeptName('  Platform\u202e\n Team ')).toBe('Platform Team');
        expect(sanitizeDingtalkDeptName('')).toBeNull();
        expect(Array.from(sanitizeDingtalkDeptName('x'.repeat(500))!)).toHaveLength(128);
    });
});

describe('syncMemberDepartment', () => {
    it('stores the full path, leaf to top without the root, for the first non-root department', async () => {
        const { mem, sync } = world();
        expect(await sync('acct-a', ['1', '111', '200'])).toBe('synced');
        expect(mem.bindings.get('acct-a')).toMatchObject({
            deptIds: ['1', '111', '200'],
            primaryDeptId: '111',
            leafDeptId: '111',
            leafDeptName: 'Runtime',
            topDeptId: '100',
            topDeptName: 'Engineering',
            deptPath: 'Engineering / Platform / Runtime',
            deptAncestorIds: ['111', '110', '100'],
            deptSyncedAt: new Date(1_700_000_000_000),
        });
        expect([...mem.departments.values()]).toEqual([
            { corpId: CORP, deptId: '111', name: 'Runtime', parentId: '110' },
            { corpId: CORP, deptId: '110', name: 'Platform', parentId: '100' },
            { corpId: CORP, deptId: '100', name: 'Engineering', parentId: '1' },
        ]);
    });

    it('copes with a parent list returned top first', async () => {
        const { sim, mem, sync } = world();
        sim.deptOrder = 'top-first';
        expect(await sync('acct-a', ['111'])).toBe('synced');
        expect(mem.bindings.get('acct-a')).toMatchObject({ deptPath: 'Engineering / Platform / Runtime', deptAncestorIds: ['111', '110', '100'], topDeptId: '100', leafDeptId: '111' });
    });

    it('keeps a member who only sits in the root at the root, with no ancestors', async () => {
        const { mem, sync } = world();
        expect(await sync('acct-root', ['1'])).toBe('synced');
        expect(mem.bindings.get('acct-root')).toMatchObject({ primaryDeptId: '1', topDeptId: '1', leafDeptId: '1', deptPath: 'Example Company', deptAncestorIds: [] });
    });

    it('asks for each department and parent list once per sync run', async () => {
        const { sim, sync } = world();
        const cache = createDepartmentSyncCache();
        for (const accountId of ['acct-a', 'acct-b', 'acct-c']) expect(await sync(accountId, ['111'], cache)).toBe('synced');
        expect(await sync('acct-d', ['110'], cache)).toBe('synced');
        expect(sim.deptCalls.filter((call) => call === 'listparentbydept:111')).toHaveLength(1);
        expect(sim.deptCalls.filter((call) => call === 'get:111')).toHaveLength(1);
        // 110 and 100 were already fetched for the first member: the second chain only adds its own parent list.
        expect(sim.deptCalls.sort()).toEqual(['get:100', 'get:110', 'get:111', 'listparentbydept:110', 'listparentbydept:111']);
    });

    it('writes nothing on an ambiguous answer, an unknown department or an empty list', async () => {
        const { sim, mem, sync } = world();
        expect(await sync('acct-a', ['111'])).toBe('synced');
        const before = { ...mem.bindings.get('acct-a') };
        const writes = { ...mem.writes };
        sim.deptMode = 'fail';
        expect(await sync('acct-a', ['200'])).toBe('unknown');
        sim.deptMode = 'ok';
        expect(await sync('acct-a', ['999'])).toBe('unknown');
        expect(await sync('acct-a', [])).toBe('skipped');
        expect(await sync('acct-a', undefined)).toBe('skipped');
        expect(await sync('acct-a', ['bad id'])).toBe('skipped');
        expect(mem.bindings.get('acct-a')).toEqual(before);
        expect(mem.writes).toEqual(writes);
    });
});

describe('effective department', () => {
    it('resolves override first, then the synced binding, then null', async () => {
        const { mem, sync } = world();
        await sync('acct-a', ['111']);
        await sync('acct-b', ['200']);
        mem.addBinding('acct-unsynced', CORP);
        expect(await resolveAccountDepartment('acct-a', mem.store)).toEqual({
            primaryDeptId: '111', topDeptId: '100', topDeptName: 'Engineering', leafDeptId: '111', leafDeptName: 'Runtime',
            deptPath: 'Engineering / Platform / Runtime', ancestorIds: ['111', '110', '100'],
        });
        expect(await resolveAccountDepartment('acct-unsynced', mem.store)).toBeNull();
        expect(await resolveAccountDepartment('acct-none', mem.store)).toBeNull();

        // The override replaces the synced department and is flagged; an unbound account can be assigned too.
        memberPolicyStore.setDepartmentOverrideId('acct-a', '200', 'admin');
        memberPolicyStore.setDepartmentOverrideId('acct-none', '110', 'admin');
        expect(await resolveAccountDepartment('acct-a', mem.store)).toEqual({
            primaryDeptId: '200', topDeptId: '200', topDeptName: 'Design', leafDeptId: '200', leafDeptName: 'Design',
            deptPath: 'Design', ancestorIds: ['200'], overridden: true,
        });
        expect(await resolveAccountDepartment('acct-none', mem.store)).toMatchObject({ topDeptId: '100', leafDeptId: '110', deptPath: 'Engineering / Platform', ancestorIds: ['110', '100'], overridden: true });
        // An override naming a department this server has never seen falls back to the synced one.
        memberPolicyStore.setDepartmentOverrideId('acct-a', '999', 'admin');
        expect(await resolveAccountDepartment('acct-a', mem.store)).toMatchObject({ leafDeptId: '111' });
        expect((await resolveAccountDepartment('acct-a', mem.store))?.overridden).toBeUndefined();

        const many = await resolveAccountDepartments(['acct-a', 'acct-b', 'acct-none', 'acct-missing'], mem.store);
        expect([...many.keys()]).toEqual(['acct-a', 'acct-b', 'acct-none', 'acct-missing']);
        expect(many.get('acct-b')?.topDeptName).toBe('Design');
        expect(many.get('acct-missing')).toBeNull();
    });

    it('lists known departments with paths, top-level department and subtree member counts', async () => {
        const { mem, sync } = world();
        await sync('acct-a', ['111']);
        await sync('acct-b', ['110']);
        await sync('acct-c', ['200']);
        memberPolicyStore.setDepartmentOverrideId('acct-unbound', '200', 'admin');
        const list = await listKnownDepartments(mem.store);
        expect(list).toEqual([
            { deptId: '200', name: 'Design', parentId: '1', path: 'Design', topDeptId: '200', topDeptName: 'Design', memberCount: 2 },
            { deptId: '100', name: 'Engineering', parentId: '1', path: 'Engineering', topDeptId: '100', topDeptName: 'Engineering', memberCount: 2 },
            { deptId: '110', name: 'Platform', parentId: '100', path: 'Engineering / Platform', topDeptId: '100', topDeptName: 'Engineering', memberCount: 2 },
            { deptId: '111', name: 'Runtime', parentId: '110', path: 'Engineering / Platform / Runtime', topDeptId: '100', topDeptName: 'Engineering', memberCount: 1 },
        ]);
        expect(await isKnownDepartment('110', mem.store)).toBe(true);
        expect(await isKnownDepartment('999', mem.store)).toBe(false);
    });
});

describe('sync triggers in the DingTalk service', () => {
    function service(opts: { syncThrows?: boolean } = {}) {
        const w = world();
        const repo = createMemoryRepo();
        const runtime = {
            active: true, enabled: true, allowPasswordLogin: true,
            credentials: { appKey: 'dingTESTAPPKEY01', appSecret: TEST_SECRETS.appSecret, corpId: CORP },
            syncIntervalMinutes: 30, autoProvisionPending: false,
        } as DingtalkRuntime;
        const synced: string[] = [];
        const svc = createDingtalkService({
            repo: repo.repo,
            runtime: () => runtime,
            clientFor: () => w.client,
            origin: ORIGIN,
            botAccess: (accountId, role) => ({ companyBot: role === 'admin' || accountId === 'acct-m', personalBot: role === 'admin' }),
            syncDepartment: async (input) => {
                synced.push(input.accountId);
                if (opts.syncThrows) throw new Error('directory unavailable');
                if (!w.mem.bindings.has(input.accountId)) w.mem.addBinding(input.accountId, CORP);
                return syncMemberDepartment({ ...input, store: w.mem.store });
            },
        });
        const admin = repo.addAccount('acct-admin', 'admin');
        const signIn = async (unionId: string) => {
            const started = await svc.startAuthorization({ purpose: 'login' }, '/');
            const state = new URL(started.authorizeUrl).searchParams.get('state')!;
            return svc.handleCallback({ state, authCode: w.sim.issueCode(unionId), error: undefined, nonce: started.nonce });
        };
        return { ...w, repo, svc, synced, admin, signIn };
    }

    it('syncs on admin bind, on sign-in (members and admins) and during the membership sync', async () => {
        const h = service();
        h.sim.members.set('user-m', { unionId: 'union-m', deptIds: [111] });
        h.sim.members.set('user-admin', { unionId: 'union-admin', deptIds: [200] });
        const member = h.repo.addAccount('acct-m');

        expect(await h.svc.adminBind(h.admin, member, 'user-m')).toEqual({ accountId: member, bound: true });
        expect(h.mem.bindings.get(member)).toMatchObject({ deptPath: 'Engineering / Platform / Runtime' });

        // The member moves department; the next sign-in picks it up in the background.
        h.sim.members.get('user-m')!.deptIds = [200];
        expect((await h.signIn('union-m')).kind).toBe('login');
        await h.svc.whenDepartmentSyncIdle();
        expect(h.mem.bindings.get(member)).toMatchObject({ deptPath: 'Design', topDeptId: '200' });

        // Admins skip the membership check at sign-in but their department is still read.
        h.repo.bind(h.admin, 'union-admin', 'user-admin', CORP);
        expect((await h.signIn('union-admin')).kind).toBe('login');
        await h.svc.whenDepartmentSyncIdle();
        expect(h.mem.bindings.get(h.admin)).toMatchObject({ deptPath: 'Design' });

        // Scheduled / manual membership sync refreshes everyone with one shared cache.
        h.sim.members.get('user-m')!.deptIds = [110];
        h.sim.members.get('user-admin')!.deptIds = [110];
        h.sim.deptCalls.length = 0;
        const report = await h.svc.runMembershipSync();
        expect(report).toMatchObject({ checked: 1, active: 1, gone: 0, suspended: 0 });
        expect(h.mem.bindings.get(member)).toMatchObject({ deptPath: 'Engineering / Platform' });
        expect(h.mem.bindings.get(h.admin)).toMatchObject({ deptPath: 'Engineering / Platform' });
        expect(h.sim.deptCalls.filter((call) => call === 'listparentbydept:110')).toHaveLength(1);

        expect(await h.svc.me(member)).toMatchObject({ bound: true, botAccess: { companyBot: true, personalBot: false } });
        expect(await h.svc.me(h.admin)).toMatchObject({ botAccess: { companyBot: true, personalBot: true } });
    });

    it('never fails a bind, a sign-in or a sync run when the department sync breaks', async () => {
        for (const mode of ['throws', 'dingtalk-fails'] as const) {
            const h = service({ syncThrows: mode === 'throws' });
            if (mode === 'dingtalk-fails') h.sim.deptMode = 'fail';
            h.sim.members.set('user-m', { unionId: 'union-m', deptIds: [111] });
            const member = h.repo.addAccount('acct-m');
            expect(await h.svc.adminBind(h.admin, member, 'user-m'), mode).toEqual({ accountId: member, bound: true });
            expect((await h.signIn('union-m')).kind, mode).toBe('login');
            await h.svc.whenDepartmentSyncIdle();
            expect(await h.svc.runMembershipSync(), mode).toMatchObject({ checked: 1, active: 1, suspended: 0, aborted: false });
            expect(h.synced.length, mode).toBeGreaterThanOrEqual(3);
            // Nothing half-written: the binding has no department at all.
            expect(h.mem.bindings.get(member)?.deptPath ?? null, mode).toBeNull();
        }
    });

    it('syncs the department on self-service binding', async () => {
        const h = service();
        h.sim.members.set('user-m', { unionId: 'union-m', deptIds: [1, 200] });
        const member = h.repo.addAccount('acct-m');
        const token = h.repo.login(member);
        const started = await h.svc.startAuthorization({ purpose: 'bind', accountId: member, bearerToken: token }, '/settings');
        const state = new URL(started.authorizeUrl).searchParams.get('state')!;
        const result = await h.svc.handleCallback({ state, authCode: h.sim.issueCode('union-m'), error: undefined, nonce: started.nonce });
        expect(result).toEqual({ kind: 'bound', returnPath: '/settings' });
        expect(h.mem.bindings.get(member)).toMatchObject({ primaryDeptId: '200', deptPath: 'Design', deptAncestorIds: ['200'] });
    });
});

describe('department of an employee without a Yulor account', () => {
    it('resolves the path from dept_id_list, stores the departments best effort and writes no binding', async () => {
        const { client, mem, sim } = world();
        const info = await resolveDepartmentFromDeptIds({ client, corpId: CORP, deptIds: ['1', '111'], store: mem.store });
        expect(info).toEqual({
            primaryDeptId: '111', topDeptId: '100', topDeptName: 'Engineering', leafDeptId: '111', leafDeptName: 'Runtime',
            deptPath: 'Engineering / Platform / Runtime', ancestorIds: ['111', '110', '100'],
        });
        expect([...mem.departments.keys()]).toEqual([`${CORP}:111`, `${CORP}:110`, `${CORP}:100`]);
        expect(mem.writes.bindings).toBe(0);
        expect(mem.bindings.size).toBe(0);
        // Without a store nothing is written; a failing store never loses the answer.
        const calm = await resolveDepartmentFromDeptIds({ client, corpId: CORP, deptIds: ['200'] });
        expect(calm?.deptPath).toBe('Design');
        const failing = { ...mem.store, upsertDepartments: async () => { throw new Error('database unavailable'); } };
        expect((await resolveDepartmentFromDeptIds({ client, corpId: CORP, deptIds: ['200'], store: failing }))?.topDeptId).toBe('200');
        // No list, an unknown department or an ambiguous directory: no department, never a guess.
        expect(await resolveDepartmentFromDeptIds({ client, corpId: CORP, deptIds: undefined })).toBeNull();
        expect(await resolveDepartmentFromDeptIds({ client, corpId: CORP, deptIds: [] })).toBeNull();
        expect(await resolveDepartmentFromDeptIds({ client, corpId: CORP, deptIds: ['999'] })).toBeNull();
        sim.deptMode = 'fail';
        expect(await resolveDepartmentFromDeptIds({ client, corpId: CORP, deptIds: ['111'] })).toBeNull();
    });
});
