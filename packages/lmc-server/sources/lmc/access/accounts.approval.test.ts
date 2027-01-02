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
    machines: [] as Array<{ id: string }>,
}));
vi.mock('@/storage/db', () => ({
    db: {
        account: {
            findUnique: async ({ where }: any) => state.accounts.get(where.id) ?? null,
            findUniqueOrThrow: async ({ where }: any) => {
                const row = state.accounts.get(where.id);
                if (!row) throw new Error('not found');
                return row;
            },
            findMany: async () => [...state.accounts.values()],
        },
        machine: { findMany: async () => state.machines },
        lmcAccessAudit: { create: async ({ data }: any) => { state.audits.push(data); return data; } },
        $transaction: async (work: any) => work({
            $queryRaw: async () => [{ id: 1 }],
            account: {
                findUnique: async ({ where }: any) => state.accounts.get(where.id) ?? null,
                count: async () => [...state.accounts.values()].filter((a) => a.role === 'admin' && a.enabled).length,
                update: async ({ where, data }: any) => {
                    const row = state.accounts.get(where.id);
                    Object.assign(row, { role: data.role, enabled: data.enabled, accessVersion: row.accessVersion + 1 });
                    return row;
                },
            },
            lmcLogin: { deleteMany: async () => ({ count: 0 }) },
            terminalAuthRequest: { updateMany: async () => ({ count: 0 }) },
            lmcAccessAudit: { create: async ({ data }: any) => { state.audits.push(data); return data; } },
        }),
    },
}));
vi.mock('@/storage/files', () => ({ getPublicUrl: (path: string) => `https://files.invalid/${path}` }));
vi.mock('./sessionNotifications', () => ({ notifyAccountAccessChanged: (ids: string[]) => { state.notified.push(ids); } }));
vi.mock('./nmemProvision', () => ({ provisionMemberNmemSpaceBestEffort: vi.fn(async () => ({ provisioned: false })) }));

import { provisionMemberNmemSpaceBestEffort } from './nmemProvision';
import { accountsService } from './accounts';
import { memberPolicyStore } from './memberPolicies';
import { onboardingStore } from './onboarding';
import { registerAccountRoutes } from './routes';

const ORIGIN = 'https://yulor.invalid';
const add = (row: Omit<Row, 'accessVersion' | 'createdAt' | 'enabled'> & { enabled?: boolean }) =>
    state.accounts.set(row.id, { enabled: true, accessVersion: 1, createdAt: new Date(0), ...row });

let dataDir = '';
const prev = { DATA_DIR: process.env.DATA_DIR, MULTI: process.env.LMC_MULTI_ACCOUNT_ENABLED };
const apps: FastifyInstance[] = [];

beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-approve-'));
    process.env.DATA_DIR = dataDir;
    process.env.LMC_MULTI_ACCOUNT_ENABLED = '1';
    state.accounts.clear();
    state.audits.length = 0;
    state.notified.length = 0;
    state.machines = [];
    add({ id: 'admin', username: 'boss', role: 'admin' });
    add({ id: 'member', username: 'worker', role: 'member' });
    add({ id: 'pending', username: 'dt_new', role: 'member' });
    memberPolicyStore.setApprovalPending('pending', true, 'system', { adminNote: '新同事', requestedAt: 123 });
});
afterEach(async () => {
    while (apps.length) await apps.pop()!.close();
    vi.restoreAllMocks();
    for (const [key, value] of [['DATA_DIR', prev.DATA_DIR], ['LMC_MULTI_ACCOUNT_ENABLED', prev.MULTI]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    rmSync(dataDir, { recursive: true, force: true });
});

async function app() {
    const instance = Fastify();
    apps.push(instance);
    registerAccountRoutes(instance, {
        enabled: () => true,
        origin: ORIGIN,
        accounts: accountsService,
        verifyToken: async (token) => (state.accounts.has(token) ? { userId: token, kind: 'web' } : null),
    });
    await instance.ready();
    return (url: string, token: string | null, body?: unknown) => instance.inject({
        method: 'POST',
        url,
        headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
        payload: body === undefined ? '' : JSON.stringify(body),
    });
}

describe('POST /v1/lmc/accounts/:id/approve', () => {
    it.each(['native', 'external-nmem', 'dual-shadow'])('provisions the external space only for compatible %s modes', async mode => {
        vi.stubEnv('LMC_NMEM_API_URL', 'https://upstream');
        vi.stubEnv('LMC_MEMORY_BACKEND', mode);
        vi.mocked(provisionMemberNmemSpaceBestEffort).mockClear();
        try {
            const post = await app();
            const response = await post('/v1/lmc/accounts/pending/approve', 'admin', {});
            expect(response.statusCode, response.body).toBe(200);
            expect(provisionMemberNmemSpaceBestEffort).toHaveBeenCalledTimes(mode === 'native' ? 0 : 1);
        } finally {
            vi.unstubAllEnvs();
        }
    });
    it('refuses anonymous (401), non-admins (403) and unknown fields (400) without lifting the gate', async () => {
        const post = await app();
        expect((await post('/v1/lmc/accounts/pending/approve', null, {})).statusCode).toBe(401);
        const member = await post('/v1/lmc/accounts/pending/approve', 'member', {});
        expect(member.statusCode).toBe(403);
        expect(member.json().code).toBe('admin_required');
        const strict = await post('/v1/lmc/accounts/pending/approve', 'admin', { role: 'admin' });
        expect(strict.statusCode).toBe(400);
        expect((await post('/v1/lmc/accounts/pending/approve', 'admin', { grants: [{ machineId: 'm1', actions: ['execute'] }] })).statusCode).toBe(400);
        expect(memberPolicyStore.isApprovalPending('pending')).toBe(true);
    });

    it('approves with the default preset, keeps or replaces the note, audits and notifies', async () => {
        onboardingStore.setDefaultPreset({ machines: [], extensions: [], policy: { promptReviewLevel: 'none' } });
        const post = await app();
        const res = await post('/v1/lmc/accounts/pending/approve', 'admin', { useDefaultPreset: true, adminNote: '前端 · 王五' });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ accountId: 'pending', approvalPending: false, machines: 0, extensions: 0, policyApplied: true });
        expect(memberPolicyStore.isApprovalPending('pending')).toBe(false);
        expect(memberPolicyStore.getAdminNote('pending')).toBe('前端 · 王五');
        expect(memberPolicyStore.get('pending')?.promptReviewLevel).toBe('none');
        expect(state.audits.some((a) => a.action === 'account.approval.grant' && a.targetId === 'pending' && a.actorId === 'admin')).toBe(true);
        expect(state.notified).toContainEqual(['admin', 'pending']);
        // Second call: already approved.
        const again = await post('/v1/lmc/accounts/pending/approve', 'admin', {});
        expect(again.statusCode).toBe(409);
        expect(again.json().code).toBe('not_pending');
    });

    it('applies explicit machine grants through the shared grant path', async () => {
        state.machines = [{ id: 'm1' }];
        const grantSpy = vi.spyOn(accountsService, 'setMemberMachineGrants').mockResolvedValue({ accountId: 'pending', grants: [] });
        const post = await app();
        // validateOnboardingPreset needs machine lookups: stub db.machine.findUnique via module state.
        const { db } = await import('@/storage/db');
        (db.machine as any).findUnique = async ({ where }: any) => ({ id: where.id, accountId: 'admin', dataEncryptionKey: new Uint8Array([1]) });
        const res = await post('/v1/lmc/accounts/pending/approve', 'admin', { grants: [{ machineId: 'm1', actions: ['read', 'execute'] }] });
        expect(res.statusCode).toBe(200);
        expect(grantSpy).toHaveBeenCalledWith('admin', 'pending', [{ machineId: 'm1', actions: ['read', 'execute'] }]);
        expect(memberPolicyStore.isApprovalPending('pending')).toBe(false);
    });

    it('keeps the account pending when a grant step fails', async () => {
        vi.spyOn(accountsService, 'setMemberMachineGrants').mockRejectedValue(new Error('db down'));
        const { db } = await import('@/storage/db');
        (db.machine as any).findUnique = async ({ where }: any) => ({ id: where.id, accountId: 'admin', dataEncryptionKey: new Uint8Array([1]) });
        const post = await app();
        const res = await post('/v1/lmc/accounts/pending/approve', 'admin', { grants: [{ machineId: 'm1', actions: ['read'] }] });
        expect(res.statusCode).toBe(500);
        expect(memberPolicyStore.isApprovalPending('pending')).toBe(true);
    });

    it('refuses disabled, non-pending and missing targets', async () => {
        const post = await app();
        add({ id: 'off', username: 'off', role: 'member', enabled: false });
        memberPolicyStore.setApprovalPending('off', true, 'system');
        expect((await post('/v1/lmc/accounts/off/approve', 'admin', {})).json().code).toBe('account_disabled');
        expect((await post('/v1/lmc/accounts/member/approve', 'admin', {})).json().code).toBe('not_pending');
        expect((await post('/v1/lmc/accounts/ghost/approve', 'admin', {})).statusCode).toBe(404);
    });
});

describe('admins are never left pending', () => {
    it('promoting a pending member to admin clears the gate after commit', async () => {
        await accountsService.update('admin', 'pending', { role: 'admin', enabled: true, version: 1 });
        expect(memberPolicyStore.isApprovalPending('pending')).toBe(false);
        expect(state.audits.some((a) => a.action === 'account.approval.clear_admin')).toBe(true);
    });

    it('other role or status changes keep a member pending', async () => {
        await accountsService.update('admin', 'pending', { role: 'co_admin', enabled: true, version: 1 });
        expect(memberPolicyStore.isApprovalPending('pending')).toBe(true);
        await accountsService.update('admin', 'pending', { role: 'co_admin', enabled: false, version: 2 });
        expect(memberPolicyStore.isApprovalPending('pending')).toBe(true);
    });
});

describe('approval state on account views', () => {
    it('exposes pending on me/list, only to admins in the directory, and never for admins', async () => {
        memberPolicyStore.setApprovalPending('admin', true, 'system'); // tampered JSON
        expect(await accountsService.me('pending')).toMatchObject({ approvalPending: true, approvalRequestedAt: 123 });
        expect(await accountsService.me('admin')).toMatchObject({ approvalPending: false, approvalRequestedAt: null });
        expect(await accountsService.me('member')).toMatchObject({ approvalPending: false, approvalRequestedAt: null });
        const list = await accountsService.list('admin');
        expect(list.find((r) => r.id === 'pending')).toMatchObject({ approvalPending: true, approvalRequestedAt: 123, adminNote: '新同事' });
        expect(list.find((r) => r.id === 'admin')).toMatchObject({ approvalPending: false });
        const adminDir = await accountsService.directory('admin');
        expect(adminDir.find((r) => r.id === 'pending')).toMatchObject({ approvalPending: true });
        expect(adminDir.find((r) => r.id === 'admin')).not.toHaveProperty('approvalPending');
        const memberDir = await accountsService.directory('member');
        expect(memberDir.find((r) => r.id === 'pending')).not.toHaveProperty('approvalPending');
    });
});
