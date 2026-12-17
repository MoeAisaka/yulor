import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mocks = vi.hoisted(() => ({
    tokens: new Map<string, { userId: string; kind: string; extras?: unknown }>(),
    accounts: new Map<string, { id: string; enabled: boolean; role: string }>(),
    machines: new Map<string, { id: string; accountId: string; account?: { role: string; enabled: boolean } }>(),
    sessions: new Map<string, { accountId: string }>(),
    runs: new Map<string, { sessionId: string; machineId: string; hostOwnerId: string; accountId: string; engine?: string; requestId?: string; state?: string }>(),
    createRun: vi.fn(),
    migrateSession: vi.fn(),
    nodes: [] as unknown[],
}));

vi.mock('@/storage/db', () => ({
    db: {
        account: {
            findUnique: async ({ where }: any) => mocks.accounts.get(where.id) ?? null,
            findMany: async () => Array.from(mocks.accounts.values()),
        },
        machine: { findUnique: async ({ where }: any) => mocks.machines.get(where.id) ?? null },
        session: { findUnique: async ({ where }: any) => mocks.sessions.get(where.id) ?? null },
        lmcDeviceRun: {
            findUnique: async ({ where }: any) => mocks.runs.get(where.sessionId) ?? null,
            findFirst: async ({ where }: any) => {
                const ids: string[] = where?.requestId?.in ?? [];
                for (const r of mocks.runs.values()) {
                    if (r.accountId === where?.accountId && r.requestId && ids.includes(r.requestId)) return r;
                }
                return null;
            },
        },
        lmcAccessAudit: { create: async () => ({}) },
    },
}));
vi.mock('../auth', () => ({
    lmcAuth: { verifyToken: async (token: string) => mocks.tokens.get(token) ?? null },
}));
vi.mock('./deviceRuns', () => ({
    createAndDispatchSharedWorkerRun: mocks.createRun,
    dispatchSharedDeviceRun: vi.fn(),
    ensurePortableSshProfileOnHost: vi.fn(async () => {}),
    patchSharedSessionRefreshMetadata: vi.fn(),
}));
vi.mock('./execution', () => ({ requireSessionAction: vi.fn() }));
vi.mock('./transaction', () => ({ accessTransaction: async (fn: any) => fn({}) }));
vi.mock('./sessionNotifications', () => ({ notifyAccountAccessChanged: vi.fn() }));
vi.mock('./sessionDrain', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./sessionDrain')>();
    return {
        ...actual,
        migrateSharedDeviceSession: mocks.migrateSession,
    };
});
vi.mock('./clusterRuntime', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./clusterRuntime')>();
    return {
        ...actual,
        loadClusterNodes: async () => mocks.nodes,
        buildClusterCandidates: async (nodes: any[], engine: string) => nodes.map((n) => ({
            machineId: n.machineId, mode: 'cluster', active: true, cliAvailability: { claude: true, codex: true, agy: true },
            poolId: n.pools?.[engine]?.poolId ?? null,
            egress: n.egress?.engines?.[engine] ?? null,
        })),
        rebalanceClusterRun: vi.fn(async () => null),
    };
});

import { registerClusterRoutes } from './clusterRoutes';
import { memberPolicyStore } from './memberPolicies';
import { clusterBreakers } from './clusterScheduler';

const ORIGIN = 'https://yulor.example';
function app() {
    const a = Fastify();
    registerClusterRoutes(a, { enabled: () => true, origin: ORIGIN });
    return a;
}
const auth = (t: string) => ({ authorization: `Bearer ${t}` });

let dataDir = '';
beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-cluster-routes-'));
    process.env.DATA_DIR = dataDir;
    mocks.tokens.clear(); mocks.accounts.clear(); mocks.machines.clear(); mocks.sessions.clear(); mocks.runs.clear();
    mocks.createRun.mockReset();
    mocks.migrateSession.mockReset();
    mocks.nodes = [{ machineId: 'node1', ownerId: 'admin', name: 'Node 1', active: true, cliAvailability: { claude: true, codex: true, agy: true }, modelCatalogs: {}, pools: { claude: { poolId: 'p1' } }, activeRuns: 0, platform: 'linux', lastActiveAt: 0 }];
    clusterBreakers.reset();
    mocks.accounts.set('admin', { id: 'admin', enabled: true, role: 'admin' });
    mocks.accounts.set('member', { id: 'member', enabled: true, role: 'member' });
    mocks.accounts.set('pending', { id: 'pending', enabled: true, role: 'member' });
    mocks.accounts.set('other', { id: 'other', enabled: true, role: 'member' });
    mocks.tokens.set('admin-web', { userId: 'admin', kind: 'web' });
    mocks.tokens.set('admin-device', { userId: 'admin', kind: 'device' });
    mocks.tokens.set('member-web', { userId: 'member', kind: 'web' });
    mocks.tokens.set('pending-web', { userId: 'pending', kind: 'web' });
    mocks.tokens.set('other-device', { userId: 'other', kind: 'device' });
    mocks.tokens.set('member-session', { userId: 'member', kind: 'session', extras: { sessionId: 's1', machineId: 'node1' } });
    mocks.tokens.set('member-session-other', { userId: 'member', kind: 'session', extras: { sessionId: 's9', machineId: 'node1' } });
    mocks.machines.set('node1', { id: 'node1', accountId: 'admin', account: { role: 'admin', enabled: true } });
    mocks.machines.set('member-box', { id: 'member-box', accountId: 'member', account: { role: 'member', enabled: true } });
    mocks.sessions.set('s1', { accountId: 'member' });
    mocks.runs.set('s1', { sessionId: 's1', machineId: 'node1', hostOwnerId: 'admin', accountId: 'member' });
    memberPolicyStore.setApprovalPending('pending', true, 'system');
});
afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
});

const pushBody = {
    leaseEpoch: 1, engine: 'claude', nativeSessionId: 'n1', kind: 'full', byteOffset: 0, byteLength: 4,
    ivBase64: Buffer.alloc(12).toString('base64'), authTagBase64: Buffer.alloc(16).toString('base64'),
    sha256: 'b'.repeat(64), ciphertextBase64: Buffer.from('abcd').toString('base64'),
};

describe('cluster routes fail-closed', () => {
    it('blocks pending accounts on every cluster route', async () => {
        const a = app();
        for (const [method, url, payload] of [
            ['GET', '/v1/lmc/cluster/overview', undefined],
            ['POST', '/v1/lmc/cluster/runs', { requestId: '0b7c3a64-6b0e-4d55-9d7f-2c3d2d1f0a11', engine: 'claude' }],
            ['POST', '/v1/lmc/runtime/s1/rebalance', {}],
        ] as const) {
            const res = await a.inject({ method, url, headers: auth('pending-web'), ...(payload ? { payload } : {}) });
            expect(res.statusCode, url).toBe(403);
            expect(res.json().code).toBe('pending_approval');
        }
    });

    it('rejects bad origin, missing identity and wrong token kinds', async () => {
        const a = app();
        expect((await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: { ...auth('admin-web'), origin: 'https://evil.example' } })).statusCode).toBe(403);
        expect((await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview' })).statusCode).toBe(401);
        expect((await a.inject({ method: 'PATCH', url: '/v1/lmc/cluster/settings', headers: auth('admin-device'), payload: {} })).statusCode).toBe(401);
    });

    it('restricts settings, breaker reset and cluster-mode to admins / machine owners', async () => {
        const a = app();
        expect((await a.inject({ method: 'PATCH', url: '/v1/lmc/cluster/settings', headers: auth('member-web'), payload: { lowQuotaFloorPct: 5 } })).statusCode).toBe(403);
        expect((await a.inject({ method: 'POST', url: '/v1/lmc/cluster/breakers/reset', headers: auth('member-web'), payload: {} })).statusCode).toBe(403);
        expect((await a.inject({ method: 'PUT', url: '/v1/lmc/machines/node1/cluster-mode', headers: auth('member-web'), payload: { mode: 'cluster' } })).statusCode).toBe(403);
        expect((await a.inject({ method: 'PATCH', url: '/v1/lmc/cluster/settings', headers: auth('admin-web'), payload: { bogus: 1 } })).statusCode).toBe(400);
        const ok = await a.inject({ method: 'PATCH', url: '/v1/lmc/cluster/settings', headers: auth('admin-web'), payload: { lowQuotaFloorPct: 5 } });
        expect(ok.statusCode).toBe(200);
        expect(ok.json().settings.lowQuotaFloorPct).toBe(5);
        const mode = await a.inject({ method: 'PUT', url: '/v1/lmc/machines/node1/cluster-mode', headers: auth('admin-web'), payload: { mode: 'cluster' } });
        expect(mode.json()).toMatchObject({ machineId: 'node1', mode: 'cluster' });
        const nonAdminOwned = await a.inject({ method: 'PUT', url: '/v1/lmc/machines/member-box/cluster-mode', headers: auth('admin-web'), payload: { mode: 'cluster' } });
        expect(nonAdminOwned.statusCode).toBe(403);
        expect(nonAdminOwned.json().code).toBe('cluster_admin_owner_required');
        const ownerCannotEnable = await a.inject({ method: 'PUT', url: '/v1/lmc/machines/member-box/cluster-mode', headers: auth('member-web'), payload: { mode: 'cluster' } });
        expect(ownerCannotEnable.statusCode).toBe(403);
        // Non-admin must get 403 (never 404 existence leak) even on a nonexistent machine ID.
        const missingAsMember = await a.inject({ method: 'PUT', url: '/v1/lmc/machines/nonexistent-id/cluster-mode', headers: auth('member-web'), payload: { mode: 'cluster' } });
        expect(missingAsMember.statusCode).toBe(403);
    });

    it('refuses cluster runs without clusterAccess or for a non-granted engine', async () => {
        const a = app();
        const payload = { requestId: '0b7c3a64-6b0e-4d55-9d7f-2c3d2d1f0a11', engine: 'codex' };
        const denied = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('member-web'), payload });
        expect(denied.statusCode).toBe(403);
        expect(denied.json().code).toBe('cluster_forbidden');
        memberPolicyStore.set('member', { clusterAccess: { enabled: true, engines: ['claude'] } }, 'admin');
        const wrongEngine = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('member-web'), payload });
        expect(wrongEngine.json().code).toBe('engine_forbidden');
        expect(mocks.createRun).not.toHaveBeenCalled();
        mocks.createRun.mockResolvedValueOnce({ sessionId: 'new-1' });
        const ok = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('member-web'), payload: { ...payload, engine: 'claude' } });
        expect(ok.statusCode).toBe(200);
        expect(ok.json()).toMatchObject({ sessionId: 'new-1', machineId: 'node1', leaseEpoch: 1 });
        expect(mocks.createRun).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'node1', cluster: { leaseEpoch: 1 }, sessionRole: 'interactive' }));

        // Worker-only engine blocks browser web tokens (both direct and with spoofed hubSessionId) while allowing Hub session tokens.
        mocks.createRun.mockReset();
        memberPolicyStore.set('member', {
            clusterAccess: { enabled: true, engines: ['claude', 'codex'] },
            modelPolicy: { workerOnlyEngines: ['codex'] },
        }, 'admin');
        const webDirectWorkerOnly = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/runs',
            headers: auth('member-web'),
            payload: { requestId: '0b7c3a64-6b0e-4d55-9d7f-2c3d2d1f0a12', engine: 'codex' },
        });
        expect(webDirectWorkerOnly.statusCode).toBe(403);
        expect(webDirectWorkerOnly.json().code).toBe('engine_worker_only');
        expect(mocks.createRun).not.toHaveBeenCalled();

        const webSpoofedHub = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/runs',
            headers: auth('member-web'),
            payload: { requestId: '0b7c3a64-6b0e-4d55-9d7f-2c3d2d1f0a14', engine: 'claude', hubSessionId: 's1' },
        });
        expect(webSpoofedHub.statusCode).toBe(403);
        expect(webSpoofedHub.json().code).toBe('hub_scope_mismatch');
        expect(mocks.createRun).not.toHaveBeenCalled();

        mocks.createRun.mockResolvedValueOnce({ sessionId: 'worker-codex-1' });
        const hubSessionWorker = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/runs',
            headers: auth('member-session'),
            payload: { requestId: '0b7c3a64-6b0e-4d55-9d7f-2c3d2d1f0a13', engine: 'codex', hubSessionId: 's1', modelMode: 'gpt-6-luna' },
        });
        expect(hubSessionWorker.statusCode).toBe(200);
        expect(mocks.createRun).toHaveBeenCalledWith(expect.objectContaining({ engine: 'codex', hubSessionId: 's1', sessionRole: 'worker' }));
    });

    it('fails over to the next node and trips the start_failed breaker', async () => {
        const a = app();
        mocks.nodes = [...mocks.nodes, { ...(mocks.nodes[0] as object), machineId: 'node2' }];
        mocks.createRun.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ sessionId: 'new-2' });
        const res = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('admin-web'), payload: { requestId: '0b7c3a64-6b0e-4d55-9d7f-2c3d2d1f0a11', engine: 'claude' } });
        expect(res.statusCode).toBe(200);
        expect(mocks.createRun).toHaveBeenCalledTimes(2);
        expect(clusterBreakers.list().some((b) => b.reason === 'start_failed')).toBe(true);
    });

    it('handles idempotent /cluster/runs retries without tripping breakers or duplicating sessions', async () => {
        const a = app();
        const reqId = '11111111-2222-4333-8444-555555555555';
        mocks.runs.set('existing-1', { sessionId: 'existing-1', machineId: 'node1', hostOwnerId: 'admin', accountId: 'admin', engine: 'claude', requestId: reqId, state: 'active' });
        const retry = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('admin-web'), payload: { requestId: reqId, engine: 'claude' } });
        expect(retry.statusCode).toBe(200);
        expect(retry.json()).toMatchObject({ sessionId: 'existing-1', machineId: 'node1' });
        expect(mocks.createRun).not.toHaveBeenCalled();
        expect(clusterBreakers.list()).toHaveLength(0);
        // Same requestId with different engine returns 409 request_conflict and never trips breakers.
        const conflict = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('admin-web'), payload: { requestId: reqId, engine: 'codex' } });
        expect(conflict.statusCode).toBe(409);
        expect(conflict.json().code).toBe('request_conflict');
        expect(clusterBreakers.list()).toHaveLength(0);
    });

    it('rejects member-triggered host and pool cooldowns while device signals remain authoritative', async () => {
        const a = app();
        expect((await a.inject({ method: 'POST', url: '/v1/lmc/cluster/health-signal', headers: auth('other-device'), payload: { kind: 'host_unreachable', machineId: 'node1' } })).statusCode).toBe(403);
        expect((await a.inject({ method: 'POST', url: '/v1/lmc/cluster/health-signal', headers: auth('member-session'), payload: { kind: 'host_unreachable', machineId: 'node2' } })).statusCode).toBe(403);
        expect((await a.inject({ method: 'POST', url: '/v1/lmc/cluster/health-signal', headers: auth('member-web'), payload: { kind: 'host_unreachable', machineId: 'node1' } })).statusCode).toBe(401);
        // Session token cannot clear any breaker (machine, engine, or pool) or report an unowned poolId.
        const badRecover = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/health-signal', headers: auth('member-session'), payload: { kind: 'recovered', machineId: 'node1', scope: 'machine' } });
        expect(badRecover.statusCode).toBe(403);
        expect(badRecover.json().code).toBe('device_token_required');
        const badEngineRecover = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/health-signal', headers: auth('member-session'), payload: { kind: 'recovered', machineId: 'node1', engine: 'claude', scope: 'engine' } });
        expect(badEngineRecover.statusCode).toBe(403);
        expect(badEngineRecover.json().code).toBe('device_token_required');
        const badPoolRecover = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/health-signal', headers: auth('member-session'), payload: { kind: 'recovered', machineId: 'node1', engine: 'claude', poolId: 'p1', scope: 'pool' } });
        expect(badPoolRecover.statusCode).toBe(403);
        expect(badPoolRecover.json().code).toBe('device_token_required');
        const badPool = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/health-signal', headers: auth('member-session'), payload: { kind: 'quota_exhausted', machineId: 'node1', engine: 'claude', poolId: 'other-pool' } });
        expect(badPool.statusCode).toBe(403);
        expect(badPool.json().code).toBe('pool_scope_mismatch');
        const repeated = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/health-signal', headers: auth('member-session'), payload: { kind: 'quota_exhausted', machineId: 'node1', engine: 'claude', poolId: 'p1' } });
        expect(repeated.statusCode).toBe(200);
        expect(clusterBreakers.list().find((b) => b.key === 'pool:claude:p1')?.until).toBeLessThanOrEqual(Date.now() + 30_000);
        const deviceReport = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/health-signal', headers: auth('admin-device'), payload: { kind: 'quota_exhausted', machineId: 'node1', engine: 'claude', poolId: 'p1' } });
        expect(deviceReport.statusCode).toBe(200);
        expect(clusterBreakers.list().map((b) => b.key)).toContain('pool:claude:p1');
        // Member 503 no_cluster_node must not leak excluded machine IDs.
        memberPolicyStore.set('member', { clusterAccess: { enabled: true, engines: ['claude'] } }, 'admin');
        const noNode = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('member-web'), payload: { requestId: '22222222-2222-4333-8444-555555555555', engine: 'claude' } });
        expect(noNode.statusCode).toBe(503);
        expect(noNode.json().excluded).toBeUndefined();
        const overview = await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth('member-web') });
        expect(overview.json()).toMatchObject({ role: 'member', enabled: true, allowedEngines: ['claude'] });
        expect(overview.json().nodes).toBeUndefined();
        const adminView = await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth('admin-web') });
        expect(adminView.json().nodes).toHaveLength(1);
    });

    it('scopes sync vault push/pull to the session runner or run host owner', async () => {
        const a = app();
        const push = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/sync/s1/push', headers: auth('member-session'), payload: pushBody });
        expect(push.statusCode).toBe(200);
        expect(push.json()).toMatchObject({ seq: 1, leaseEpoch: 1 });
        expect((await a.inject({ method: 'POST', url: '/v1/lmc/cluster/sync/s1/push', headers: auth('member-session-other'), payload: pushBody })).statusCode).toBe(403);
        expect((await a.inject({ method: 'GET', url: '/v1/lmc/cluster/sync/s1/pull', headers: auth('other-device') })).statusCode).toBe(403);
        expect((await a.inject({ method: 'GET', url: '/v1/lmc/cluster/sync/s1/pull', headers: auth('member-web') })).statusCode).toBe(401);
        const pull = await a.inject({ method: 'GET', url: '/v1/lmc/cluster/sync/s1/pull?sinceSeq=0', headers: auth('admin-device') });
        expect(pull.json()).toMatchObject({ hasVault: true, meta: { headSeq: 1 } });
        expect((await a.inject({ method: 'GET', url: '/v1/lmc/cluster/sync/s1/pull?sinceSeq=-1', headers: auth('admin-device') })).statusCode).toBe(400);
        // Run moved to node2: the old runner is fenced.
        mocks.runs.set('s1', { sessionId: 's1', machineId: 'node2', hostOwnerId: 'admin', accountId: 'member' });
        const fenced = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/sync/s1/push', headers: auth('member-session'), payload: { ...pushBody, kind: 'append', byteOffset: 4 } });
        expect(fenced.statusCode).toBe(409);
        expect(fenced.json().code).toBe('stale_lease');
    });

    it('exposes node egress in overview, hides egress-blocked engines, and returns 503 cluster_egress_unavailable', async () => {
        const a = app();
        mocks.nodes = [{
            machineId: 'node1',
            ownerId: 'admin',
            name: 'Node-1',
            platform: 'linux',
            active: true,
            lastActiveAt: Date.now(),
            cliAvailability: { claude: true, codex: true, agy: true },
            modelCatalogs: {},
            pools: { claude: { poolId: 'p1' } },
            egress: {
                overall: 'degraded',
                checkedAt: Date.now(),
                label: 'UK-2',
                engines: {
                    claude: { status: 'ok', latencyMs: 320, label: 'UK-2' },
                    codex: { status: 'unreachable', error: 'proxy_refused', label: 'UK-2' },
                    agy: { status: 'region_restricted', error: 'quota_region_restricted', label: 'UK-2' },
                },
            },
            activeRuns: 0,
        }];
        const overview = await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth('admin-web') });
        expect(overview.statusCode).toBe(200);
        expect(overview.json().availableEngines).toEqual(['claude']);
        expect(overview.json().nodes[0].egress).toMatchObject({ overall: 'degraded', label: 'UK-2' });

        // Creating a codex run fails closed with explicit cluster_egress_unavailable
        const blocked = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/runs',
            headers: auth('admin-web'),
            payload: { requestId: '33333333-2222-4333-8444-555555555555', engine: 'codex' },
        });
        expect(blocked.statusCode).toBe(503);
        expect(blocked.json().code).toBe('cluster_egress_unavailable');

        // Session token cannot open a machine-wide egress breaker by omitting engine
        const badSessionEgress = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/health-signal',
            headers: auth('member-session'),
            payload: { kind: 'egress_unreachable', machineId: 'node1' },
        });
        expect(badSessionEgress.statusCode).toBe(403);
        expect(badSessionEgress.json().code).toBe('device_token_required');

        // Device token can report egress_unreachable and recover engine scope cleanly
        const trip = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/health-signal',
            headers: auth('admin-device'),
            payload: { kind: 'egress_unreachable', machineId: 'node1', engine: 'claude' },
        });
        expect(trip.statusCode).toBe(200);
        expect(clusterBreakers.list().map((b) => b.key)).toContain('engine:node1:claude');

        const rec = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/health-signal',
            headers: auth('admin-device'),
            payload: { kind: 'recovered', machineId: 'node1', engine: 'claude', scope: 'engine' },
        });
        expect(rec.statusCode).toBe(200);
        expect(clusterBreakers.list()).toHaveLength(0);
    });

    it('allows owning members to rebalance auto or explicit authorized targets and forwards actorRole cleanly', async () => {
        const a = app();
        mocks.migrateSession.mockResolvedValueOnce({
            sessionId: 's1',
            machineId: 'node2',
            machineName: 'Node 2',
            previousMachineId: 'node1',
            leaseEpoch: 2,
            reason: 'manual',
            nativeResumed: true,
        });
        const explicit = await a.inject({
            method: 'POST',
            url: '/v1/lmc/runtime/s1/rebalance',
            headers: auth('member-web'),
            payload: { targetMachineId: 'node2' },
        });
        expect(explicit.statusCode).toBe(200);
        expect(explicit.json()).toMatchObject({
            type: 'success',
            sessionId: 's1',
            machineId: 'node2',
            machineName: 'Node 2',
            previousMachineId: 'node1',
            leaseEpoch: 2,
            reason: 'manual',
            nativeResumed: true,
        });
        expect(mocks.migrateSession).toHaveBeenCalledWith(expect.objectContaining({
            actorId: 'member',
            actorRole: 'member',
            sessionId: 's1',
            targetMachineId: 'node2',
        }));

        mocks.migrateSession.mockResolvedValueOnce({
            sessionId: 's1',
            machineId: 'node2',
            machineName: 'Node 2',
            previousMachineId: 'node1',
            leaseEpoch: 3,
            reason: 'auto',
            nativeResumed: false,
        });
        const autoRes = await a.inject({
            method: 'POST',
            url: '/v1/lmc/runtime/s1/rebalance',
            headers: auth('member-web'),
            payload: {},
        });
        expect(autoRes.statusCode).toBe(200);
        expect(autoRes.json()).toMatchObject({ type: 'success', reason: 'auto', machineId: 'node2' });
    });
});
