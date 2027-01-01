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
    loadCalls: [] as Array<{ poolId?: string | null }>,
    audits: [] as Array<Record<string, any>>,
    bindings: [] as Array<Record<string, unknown>>,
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
                const ids: string[] | undefined = where?.requestId?.in;
                if (Array.isArray(ids)) {
                    for (const r of mocks.runs.values()) {
                        if (r.accountId === where?.accountId && r.requestId && ids.includes(r.requestId)) return r;
                    }
                    return null;
                }
                const states: string[] | undefined = where?.state?.in;
                const machineIds: string[] | undefined = where?.machineId?.in;
                const matches = Array.from(mocks.runs.values()).filter((r) => (
                    (!where?.accountId || r.accountId === where.accountId)
                    && (!Array.isArray(states) || (r.state && states.includes(r.state)))
                    && (!Array.isArray(machineIds) || machineIds.includes(r.machineId))
                ));
                return matches.length > 0 ? matches[matches.length - 1] : null;
            },
        },
        lmcAccessAudit: { create: async ({ data }: any) => { mocks.audits.push(data); return {}; } },
        lmcDingtalkBinding: { findMany: async ({ where }: any) => mocks.bindings.filter((row) => !where?.accountId?.in || where.accountId.in.includes(row.accountId)) },
        lmcDingtalkDepartment: { findMany: async () => [] },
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
        // Same contract as production: `poolIds` or `poolId` keeps only matching pool machines.
        loadClusterNodes: async (opts: { poolId?: string | null; poolIds?: readonly string[] | null } = {}) => {
            mocks.loadCalls.push(opts);
            const set = Array.isArray(opts.poolIds) ? new Set(opts.poolIds) : typeof opts.poolId === 'string' ? new Set([opts.poolId]) : null;
            return (mocks.nodes as any[]).filter((n) => !set || set.has(n.clusterPoolId ?? 'default'));
        },
        buildClusterCandidates: async (nodes: any[], engine: string) => nodes.map((n) => ({
            machineId: n.machineId, mode: 'cluster', active: n.active !== false, cliAvailability: n.cliAvailability ?? { claude: true, codex: true, agy: true },
            poolId: n.pools?.[engine]?.poolId ?? null,
            egress: n.egress?.engines?.[engine] ?? null,
            clusterPoolId: n.clusterPoolId ?? 'default',
            bindingDriftBlocked: Boolean(n.slotBinding?.blockedEngines?.includes(engine)),
        })),
        rebalanceClusterRun: vi.fn(async () => null),
    };
});

import { clusterAlertName, createClusterHealthAlerts } from './clusterHealthAlerts';
import { registerClusterRoutes } from './clusterRoutes';
import { memberPolicyStore } from './memberPolicies';
import { breakerKeyForSignal, clusterBreakers, createClusterBreakerRegistry, type ClusterHealthSignal } from './clusterScheduler';
import { clusterStore } from './clusterStore';
import { trafficEgressStore } from './trafficEgress';

const ORIGIN = 'https://yulor.example';
function app() {
    const a = Fastify();
    registerClusterRoutes(a, { enabled: () => true, origin: ORIGIN });
    return a;
}
const auth = (t: string) => ({ authorization: `Bearer ${t}` });

function alertFixture(send: (id: string, text: string) => Promise<boolean>) {
    const breakers = createClusterBreakerRegistry(() => Date.now());
    const health = createClusterHealthAlerts(async () => ['admin', 'muted'], send, undefined, breakers, 1000);
    const signal = (event: ClusterHealthSignal) => {
        const entry = breakers.record(event);
        health({
            machineId: event.machineId, nodeName: event.machineId, engine: event.engine,
            key: breakerKeyForSignal(event)!.key, recovered: event.kind === 'recovered', until: entry?.until,
        });
    };
    return { breakers, signal };
}

let dataDir = '';
beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-cluster-routes-'));
    process.env.DATA_DIR = dataDir;
    mocks.tokens.clear(); mocks.accounts.clear(); mocks.machines.clear(); mocks.sessions.clear(); mocks.runs.clear();
    mocks.createRun.mockReset();
    mocks.migrateSession.mockReset();
    mocks.loadCalls.length = 0; mocks.audits.length = 0; mocks.bindings.length = 0;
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
    it('forwards the operator label and the affected engine only for authorized signals', async () => {
        const a = Fastify();
        const onHealth = vi.fn();
        registerClusterRoutes(a, { enabled: () => true, origin: ORIGIN, onHealth });
        clusterStore.setMachineSlotBinding('node1', { label: '计算节点 1' }, 'admin');
        const payload = { machineId: 'node1', kind: 'egress_unreachable', engine: 'agy' };
        for (const token of ['other-device', 'member-session', 'admin-device']) {
            await a.inject({ method: 'POST', url: '/v1/lmc/cluster/health-signal', headers: auth(token), payload });
        }
        expect(onHealth).toHaveBeenCalledExactlyOnceWith({
            machineId: 'node1', nodeName: '计算节点 1', key: 'engine:node1:agy', engine: 'agy', recovered: false,
            until: clusterBreakers.list()[0].until,
        });
        for (const unsafe of ['192.0.2.1', '/home/node', 'secret-value', 'sk-example', 'host.local', 'token=abc']) {
            expect(clusterAlertName(unsafe)).toBeUndefined();
        }
        await a.close();
    });

    it('uses the display name once per incident and hides unsafe or unavailable names', async () => {
        vi.useFakeTimers();
        try {
            const send = vi.fn().mockResolvedValue(true);
            const name = vi.fn().mockResolvedValueOnce('East 2').mockResolvedValueOnce('198.51.100.1').mockRejectedValueOnce(new Error());
            const breakers = createClusterBreakerRegistry(() => Date.now());
            const health = createClusterHealthAlerts(async () => ['admin'], send, name, breakers);
            for (const machineId of ['first', 'second', 'third']) {
                breakers.record({ machineId, engine: 'agy', kind: 'egress_unreachable' });
                health({ machineId, key: machineId, recovered: false });
                await vi.advanceTimersByTimeAsync(45_000);
                breakers.record({ machineId, engine: 'agy', kind: 'recovered' });
                health({ machineId, key: machineId, recovered: true });
                await vi.advanceTimersByTimeAsync(0);
            }
            expect(name).toHaveBeenCalledTimes(3);
            expect(send).toHaveBeenCalledTimes(6);
            expect(send.mock.calls[0][1]).toContain('East 2');
            expect(send.mock.calls[1][1]).toContain('East 2');
            for (const [, text] of send.mock.calls.slice(2)) expect(text).toMatch(/^节点 [a-f0-9]{8}（整机）/);
        } finally { vi.useRealTimers(); }
    });

    it('coalesces engines per machine and pairs full recovery only with delivered warnings', async () => {
        vi.useFakeTimers();
        try {
            const send = vi.fn(async (id: string, _text: string) => id === 'admin');
            const fixture = alertFixture(send);
            const signal = (machineId: string, engine: 'agy' | 'claude' | 'codex', recovered = false) =>
                fixture.signal({ machineId, engine, kind: recovered ? 'recovered' : 'egress_unreachable' });
            signal('A', 'agy', true);
            signal('A', 'agy');
            signal('A', 'codex');
            signal('A', 'claude');
            signal('B', 'agy');
            await vi.advanceTimersByTimeAsync(1100);
            expect(send.mock.calls.filter(([id]) => id === 'admin')).toEqual([
                ['admin', 'A（agy、claude、codex）运行异常，请查看集群健康状态。'],
                ['admin', 'B（agy）运行异常，请查看集群健康状态。'],
            ]);
            signal('A', 'agy', true);
            signal('A', 'codex', true);
            signal('A', 'claude');
            await vi.advanceTimersByTimeAsync(2000);
            expect(send).toHaveBeenCalledTimes(4);
            signal('A', 'claude', true);
            signal('A', 'claude', true);
            signal('A', 'agy');
            signal('A', 'agy', true);
            await vi.advanceTimersByTimeAsync(2000);
            expect(send).toHaveBeenCalledTimes(5);
            expect(send).toHaveBeenLastCalledWith('admin', 'A（agy、claude、codex）已恢复。');
            await vi.advanceTimersByTimeAsync(30 * 60_000);
            expect(send).toHaveBeenLastCalledWith('admin', 'B（agy）已恢复。');
            signal('A', 'agy');
            await vi.advanceTimersByTimeAsync(1000);
            signal('A', 'agy', true);
            await vi.advanceTimersByTimeAsync(0);
            expect(send).toHaveBeenCalledTimes(9);
            expect(send).toHaveBeenLastCalledWith('admin', 'A（agy）已恢复。');
        } finally { vi.useRealTimers(); }
    });

    it('rechecks an extended pool expiry without a paired recovery and ignores other machines', async () => {
        vi.useFakeTimers();
        try {
            const send = vi.fn(async (id: string, _text: string) => id === 'admin');
            const { signal, breakers } = alertFixture(send);
            const pool = { machineId: 'A', kind: 'rate_limited', engine: 'claude', poolId: 'p1' } as const;
            signal(pool);
            signal({ machineId: 'A', kind: 'egress_unreachable', engine: 'codex' });
            await vi.advanceTimersByTimeAsync(10_000);
            signal({ machineId: 'A', kind: 'recovered', engine: 'codex' });
            breakers.record(pool);
            breakers.record({ ...pool, machineId: 'B', poolId: 'p2', kind: 'quota_exhausted' });
            await vi.advanceTimersByTimeAsync(89_999);
            expect(send).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(1);
            expect(send).toHaveBeenCalledTimes(3);
            expect(send).toHaveBeenLastCalledWith('admin', 'A（claude、codex）已恢复。');
            expect(vi.getTimerCount()).toBe(0);
        } finally { vi.useRealTimers(); }
    });

    it.each(['start_failed', 'cli_unavailable'] as const)('honors live %s on an unmatched recovery after silent pool reset', async kind => {
        vi.useFakeTimers();
        try {
            const send = vi.fn(async (id: string, _text: string) => id === 'admin');
            const { signal, breakers } = alertFixture(send);
            signal({ machineId: 'A', kind: 'quota_exhausted', engine: 'agy', poolId: 'p1' });
            await vi.advanceTimersByTimeAsync(1000);
            const other = breakers.record({ machineId: 'A', kind, engine: 'codex' })!;
            breakers.reset('pool:agy:p1');
            const unmatched = { machineId: 'A', kind: 'recovered', engine: 'claude' } as const;
            signal(unmatched);
            await vi.advanceTimersByTimeAsync(1000);
            expect(send).toHaveBeenCalledTimes(2);
            breakers.reset(other.key);
            signal(unmatched);
            signal(unmatched);
            await vi.advanceTimersByTimeAsync(0);
            expect(send).toHaveBeenCalledTimes(3);
            expect(send).toHaveBeenLastCalledWith('admin', 'A（agy）已恢复。');
        } finally { vi.useRealTimers(); }
    });

    it('reconciles targeted and full admin resets while a validated member pool can only delay recovery', async () => {
        const a = Fastify();
        mocks.tokens.set('member-device', { userId: 'member', kind: 'device' });
        const send = vi.fn().mockResolvedValue(true);
        registerClusterRoutes(a, { enabled: () => true, origin: ORIGIN, onHealth: createClusterHealthAlerts(async () => ['admin'], send, undefined, clusterBreakers, 1000) });
        await a.ready();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        try {
            const post = async (path: string, token: string, payload: Record<string, string>) => {
                const res = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/' + path, headers: auth(token), payload });
                expect(res.statusCode).toBe(200);
            };
            await post('health-signal', 'member-session', { machineId: 'node1', engine: 'claude', poolId: 'p1', kind: 'auth_failed' });
            await vi.advanceTimersByTimeAsync(1000);
            expect(send).not.toHaveBeenCalled();
            await post('health-signal', 'admin-device', { machineId: 'node1', engine: 'codex', kind: 'egress_unreachable' });
            await post('health-signal', 'member-device', { machineId: 'member-box', engine: 'agy', poolId: 'p2', kind: 'rate_limited' });
            await vi.advanceTimersByTimeAsync(1000);
            expect(send).toHaveBeenCalledTimes(2);
            await post('breakers/reset', 'admin-web', { key: 'engine:node1:codex' });
            await vi.advanceTimersByTimeAsync(0);
            expect(send).toHaveBeenCalledTimes(2);
            await post('breakers/reset', 'admin-web', { key: 'pool:agy:p2' });
            await vi.advanceTimersByTimeAsync(0);
            expect(send).toHaveBeenCalledTimes(3);
            expect(send).toHaveBeenLastCalledWith('admin', expect.stringContaining('（agy）已恢复。'));
            await post('breakers/reset', 'admin-web', {});
            await post('breakers/reset', 'admin-web', {});
            await vi.advanceTimersByTimeAsync(0);
            expect(send).toHaveBeenCalledTimes(4);
            expect(send).toHaveBeenLastCalledWith('admin', expect.stringContaining('（codex）已恢复。'));
        } finally {
            await a.close();
            vi.useRealTimers();
        }
    });

    it('rechecks a fault returning during warning delivery before sending recovery', async () => {
        vi.useFakeTimers();
        try {
            let finish!: (ok: boolean) => void;
            const pending = new Promise<boolean>(resolve => { finish = resolve; });
            const send = vi.fn(async (id: string, _text: string) => id === 'admin' && await pending);
            const { signal } = alertFixture(send);
            signal({ machineId: 'A', kind: 'rate_limited', engine: 'agy', poolId: 'p1' });
            await vi.advanceTimersByTimeAsync(1000);
            signal({ machineId: 'A', kind: 'recovered', engine: 'agy', poolId: 'p1' });
            signal({ machineId: 'A', kind: 'egress_unreachable', engine: 'codex' });
            finish(true);
            await vi.advanceTimersByTimeAsync(0);
            expect(send).toHaveBeenCalledTimes(2);
            signal({ machineId: 'A', kind: 'recovered', engine: 'codex' });
            await vi.advanceTimersByTimeAsync(0);
            expect(send).toHaveBeenCalledTimes(3);
            expect(send).toHaveBeenLastCalledWith('admin', 'A（agy、codex）已恢复。');
        } finally { vi.useRealTimers(); }
    });

    it('unrefs aggregation and expiry timers and cancels both on server close', async () => {
        const a = Fastify();
        const send = vi.fn().mockResolvedValue(true);
        const onHealth = createClusterHealthAlerts(async () => ['admin'], send);
        registerClusterRoutes(a, { enabled: () => true, origin: ORIGIN, onHealth });
        await a.ready();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const timers = vi.spyOn(globalThis, 'setTimeout');
        try {
            const event = { machineId: 'A', key: 'pool:agy:p1', recovered: false, until: Date.now() + 90_000 };
            onHealth(event);
            expect(timers.mock.calls.map(([, ms]) => ms).sort((a, b) => Number(a) - Number(b))).toEqual([45_000, 90_000]);
            for (const timer of timers.mock.results) expect(timer.type === 'return' && !timer.value.hasRef()).toBe(true);
            await a.close();
            onHealth(event);
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(100_000);
            expect(send).not.toHaveBeenCalled();
        } finally {
            timers.mockRestore();
            vi.useRealTimers();
        }
    });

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
        // Unauthenticated malformed JSON must be rejected with 401 in onRequest BEFORE body parsing
        const unauthPush = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/sync/s1/push',
            headers: { 'content-type': 'application/json' },
            payload: '{"broken":',
        });
        expect(unauthPush.statusCode).toBe(401);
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

describe('department-isolated compute pools (v2.10.50)', () => {
    const node = (machineId: string, clusterPoolId?: string) => ({
        machineId, ownerId: 'admin', name: machineId, active: true, cliAvailability: { claude: true, codex: true, agy: true },
        modelCatalogs: { claude: [`model-on-${machineId}`] }, pools: {}, activeRuns: 0, platform: 'linux', lastActiveAt: 0,
        ...(clusterPoolId ? { clusterPoolId } : {}),
    });
    const runBody = (n: number) => ({ requestId: `0b7c3a64-6b0e-4d55-9d7f-2c3d2d1f0b${String(n).padStart(2, '0')}`, engine: 'claude' });
    beforeEach(() => {
        mocks.accounts.set('coadmin', { id: 'coadmin', enabled: true, role: 'co_admin' });
        mocks.tokens.set('coadmin-web', { userId: 'coadmin', kind: 'web' });
        mocks.tokens.set('other-web', { userId: 'other', kind: 'web' });
        for (const id of ['node1', 'node-eng', 'node-design']) {
            mocks.machines.set(id, { id, accountId: 'admin', account: { role: 'admin', enabled: true } });
            clusterStore.setMachineMode(id, 'cluster', 'admin');
        }
    });

    it('lets only full admins change pools, lets co-admins read them, and audits every change', async () => {
        const a = app();
        const post = (token: string, payload: unknown) => a.inject({ method: 'POST', url: '/v1/lmc/cluster/pools', headers: auth(token), payload: payload as any });
        for (const token of ['member-web', 'coadmin-web']) {
            expect((await post(token, { name: 'Nope' })).statusCode, token).toBe(403);
            expect((await a.inject({ method: 'PUT', url: '/v1/lmc/cluster/pools/eng', headers: auth(token), payload: { name: 'x' } })).statusCode).toBe(403);
            expect((await a.inject({ method: 'DELETE', url: '/v1/lmc/cluster/pools/eng', headers: auth(token) })).statusCode).toBe(403);
            expect((await a.inject({ method: 'PUT', url: '/v1/lmc/cluster/machines/node-eng/pool', headers: auth(token), payload: { poolId: 'default' } })).statusCode).toBe(403);
        }
        expect((await a.inject({ method: 'GET', url: '/v1/lmc/cluster/pools', headers: auth('member-web') })).statusCode).toBe(403);
        expect((await a.inject({ method: 'POST', url: '/v1/lmc/cluster/pools', headers: auth('admin-device'), payload: { name: 'Device token' } })).statusCode).toBe(401);
        expect(mocks.audits).toHaveLength(0);

        const created = await post('admin-web', { id: 'eng', name: 'Engineering', departmentIds: ['100'] });
        expect(created.statusCode).toBe(200);
        expect(created.json().pool).toMatchObject({ id: 'eng', name: 'Engineering', isDefault: false, departmentIds: ['100'], machineIds: [], clusterMachineCount: 0 });
        expect((await post('admin-web', { id: 'eng', name: 'Twice' })).json().code).toBe('cluster_pool_exists');
        expect((await post('admin-web', { id: 'default', name: 'Reserved' })).json()).toMatchObject({ code: 'cluster_pool_reserved' });
        expect((await post('admin-web', { name: 'Unknown field', machines: [] })).statusCode).toBe(400);
        const clash = await post('admin-web', { id: 'design', name: 'Design', departmentIds: ['100'] });
        expect(clash.statusCode).toBe(409);
        expect(clash.json()).toMatchObject({ code: 'department_already_bound', deptId: '100', poolId: 'eng' });
        expect((await post('admin-web', { id: 'design', name: 'Design', departmentIds: ['200'] })).statusCode).toBe(200);

        const assigned = await a.inject({ method: 'PUT', url: '/v1/lmc/cluster/machines/node-eng/pool', headers: auth('admin-web'), payload: { poolId: 'eng' } });
        expect(assigned.json()).toEqual({ machineId: 'node-eng', poolId: 'eng' });
        expect((await a.inject({ method: 'PUT', url: '/v1/lmc/cluster/machines/node-eng/pool', headers: auth('admin-web'), payload: { poolId: 'missing' } })).json().code).toBe('cluster_pool_not_found');
        expect((await a.inject({ method: 'PUT', url: '/v1/lmc/cluster/machines/ghost/pool', headers: auth('admin-web'), payload: { poolId: 'eng' } })).json().code).toBe('machine_not_found');

        const updated = await a.inject({ method: 'PUT', url: '/v1/lmc/cluster/pools/eng', headers: auth('admin-web'), payload: { name: 'Engineering 2', departmentIds: ['100', '110'] } });
        expect(updated.json().pool).toMatchObject({ name: 'Engineering 2', departmentIds: ['100', '110'], machineIds: ['node-eng'], clusterMachineCount: 1 });
        expect((await a.inject({ method: 'PUT', url: '/v1/lmc/cluster/pools/default', headers: auth('admin-web'), payload: { name: 'x' } })).json().code).toBe('cluster_pool_reserved');
        expect((await a.inject({ method: 'DELETE', url: '/v1/lmc/cluster/pools/default', headers: auth('admin-web') })).json().code).toBe('cluster_pool_reserved');

        const listed = await a.inject({ method: 'GET', url: '/v1/lmc/cluster/pools', headers: auth('coadmin-web') });
        expect(listed.statusCode).toBe(200);
        expect(listed.json().pools.map((p: any) => [p.id, p.isDefault, p.machineIds])).toEqual([
            ['default', true, ['node-design', 'node1']],
            ['design', false, []],
            ['eng', false, ['node-eng']],
        ]);

        const deleted = await a.inject({ method: 'DELETE', url: '/v1/lmc/cluster/pools/eng', headers: auth('admin-web') });
        expect(deleted.json()).toEqual({ deleted: true, reassignedMachineIds: ['node-eng'] });
        expect(clusterStore.getMachinePoolId('node-eng')).toBe('default');
        expect((await a.inject({ method: 'DELETE', url: '/v1/lmc/cluster/pools/eng', headers: auth('admin-web') })).statusCode).toBe(404);
        expect(mocks.audits.map((row) => row.action)).toEqual([
            'cluster.pool.create', 'cluster.pool.create', 'machine.cluster_pool.update', 'cluster.pool.update', 'cluster.pool.delete',
        ]);
        expect(mocks.audits[2]).toMatchObject({ actorId: 'admin', kind: 'machine', targetId: 'node-eng', before: { poolId: 'default' }, after: { poolId: 'eng' } });
        expect(mocks.audits[4].after).toEqual({ poolId: 'eng', reassignedMachineIds: ['node-eng'] });
    });

    it('scopes the member overview to the member\'s own pool and shows managers every pool', async () => {
        clusterStore.createPool({ id: 'eng', name: 'Engineering', departmentIds: ['100'] }, 'admin');
        clusterStore.setMachinePool('node-eng', 'eng', 'admin');
        mocks.nodes = [node('node1'), node('node-eng', 'eng')];
        memberPolicyStore.set('member', { clusterAccess: { enabled: true, engines: ['claude'] } }, 'admin');
        memberPolicyStore.set('other', { clusterAccess: { enabled: true, engines: ['claude'] } }, 'admin');
        // `member` belongs to department 100 (bound to the Engineering pool); `other` has no department.
        mocks.bindings.push({ accountId: 'member', corpId: 'dingTESTCORP01', primaryDeptId: '100', topDeptId: '100', topDeptName: 'Engineering', leafDeptId: '100', leafDeptName: 'Engineering', deptPath: 'Engineering', deptAncestorIds: ['100'] });
        const a = app();

        const mine = (await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth('member-web') })).json();
        expect(mocks.loadCalls.pop()).toEqual({ poolId: 'eng' });
        expect(mine).toMatchObject({ role: 'member', enabled: true, onlineNodeCount: 1, totalNodeCount: 1, pool: { id: 'eng', name: 'Engineering' } });
        expect(mine.modelCatalogs).toEqual({ claude: ['model-on-node-eng'] });
        expect(mine.nodes).toBeUndefined();

        const theirs = (await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth('other-web') })).json();
        expect(mocks.loadCalls.pop()).toEqual({ poolId: 'default' });
        expect(theirs).toMatchObject({ onlineNodeCount: 1, totalNodeCount: 1, pool: { id: 'default', name: '通用算力池' } });
        expect(theirs.modelCatalogs).toEqual({ claude: ['model-on-node1'] });

        for (const token of ['admin-web', 'coadmin-web']) {
            const all = (await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth(token) })).json();
            expect(mocks.loadCalls.pop()).toEqual({ poolId: null });
            expect(all.nodes.map((n: any) => [n.machineId, n.poolId])).toEqual([['node1', 'default'], ['node-eng', 'eng']]);
            expect(all.pools.map((p: any) => p.id)).toEqual(['default', 'eng']);
        }
    });

    it('dispatches a member only inside their pool and never spills into another one', async () => {
        clusterStore.createPool({ id: 'eng', name: 'Engineering' }, 'admin');
        clusterStore.createPool({ id: 'design', name: 'Design' }, 'admin');
        mocks.nodes = [node('node1'), node('node-eng', 'eng')];
        memberPolicyStore.set('member', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'eng' } }, 'admin');
        memberPolicyStore.set('other', { clusterAccess: { enabled: true, engines: ['claude'], poolId: 'design' } }, 'admin');
        const a = app();

        mocks.createRun.mockResolvedValue({ sessionId: 'new-eng' });
        const inPool = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('member-web'), payload: runBody(1) });
        expect(inPool.statusCode).toBe(200);
        expect(inPool.json()).toMatchObject({ machineId: 'node-eng' });
        expect(mocks.createRun).toHaveBeenCalledTimes(1);
        expect(mocks.createRun.mock.calls[0][0]).toMatchObject({ actorId: 'member', machineId: 'node-eng' });

        // The Design pool has no node: healthy machines of other pools are never used instead.
        mocks.createRun.mockClear();
        const emptyPool = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('other-web'), payload: runBody(2) });
        expect(emptyPool.statusCode).toBe(503);
        expect(emptyPool.json().code).toBe('no_cluster_node');
        expect(mocks.createRun).not.toHaveBeenCalled();

        // Clearing the override sends the member back to the default pool.
        memberPolicyStore.set('other', { clusterAccess: { enabled: true, engines: ['claude'], poolId: null } }, 'admin');
        mocks.createRun.mockResolvedValue({ sessionId: 'new-default' });
        const fallback = await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('other-web'), payload: runBody(3) });
        expect(fallback.json()).toMatchObject({ machineId: 'node1' });

        // An admin is scheduled across every pool.
        mocks.createRun.mockClear();
        mocks.createRun.mockResolvedValue({ sessionId: 'new-admin' });
        mocks.loadCalls.length = 0;
        expect((await a.inject({ method: 'POST', url: '/v1/lmc/cluster/runs', headers: auth('admin-web'), payload: runBody(4) })).statusCode).toBe(200);
        expect(mocks.loadCalls).toContainEqual({ poolId: null });
    });
});

describe('cluster overview member fleet masking (v2.10.56)', () => {
    it('never reveals exact node counts to a member while admin and co_admin keep exact counts', async () => {
        const a = app();
        mocks.accounts.set('co', { id: 'co', enabled: true, role: 'co_admin' });
        mocks.tokens.set('co-web', { userId: 'co', kind: 'web' });
        const base = mocks.nodes[0] as Record<string, unknown>;
        mocks.nodes = [
            base,
            { ...base, machineId: 'node2' },
            { ...base, machineId: 'node3' },
            { ...base, machineId: 'node4', active: false },
        ];
        memberPolicyStore.set('member', { clusterAccess: { enabled: true, engines: ['claude'] } }, 'admin');

        const member = (await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth('member-web') })).json();
        expect(member).toMatchObject({ role: 'member', enabled: true, allowedEngines: ['claude'], onlineNodeCount: 1, totalNodeCount: 1, availableEngines: ['claude'] });
        expect(member.pool).toBeDefined();
        expect(member.modelCatalogs).toBeDefined();
        expect(member.nodes).toBeUndefined();

        for (const token of ['admin-web', 'co-web']) {
            const view = (await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth(token) })).json();
            expect(view, token).toMatchObject({ role: 'admin', onlineNodeCount: 3, totalNodeCount: 4 });
            expect(view.nodes, token).toHaveLength(4);
        }

        // All nodes offline: the member learns "exists but offline" (0 / 1) only.
        mocks.nodes = (mocks.nodes as Array<Record<string, unknown>>).map((n) => ({ ...n, active: false }));
        const offline = (await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth('member-web') })).json();
        expect(offline).toMatchObject({ onlineNodeCount: 0, totalNodeCount: 1, availableEngines: [] });

        // Without cluster engines nothing is revealed at all.
        memberPolicyStore.set('member', { clusterAccess: { enabled: false, engines: [] } }, 'admin');
        const none = (await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth('member-web') })).json();
        expect(none).toMatchObject({ enabled: false, onlineNodeCount: 0, totalNodeCount: 0 });
    });

    it('rejects DingTalk group-bot session tokens on cluster routes regardless of Bearer scheme casing', async () => {
        const a = app();
        memberPolicyStore.set('member', { clusterAccess: { enabled: true, engines: ['claude'] } }, 'admin');
        mocks.tokens.set('group-session', {
            userId: 'member',
            kind: 'session',
            extras: { sessionId: 's-group', machineId: 'node1', botMode: 'group' },
        });
        for (const authorization of ['Bearer group-session', 'bearer group-session', 'BEARER\tgroup-session']) {
            const res = await a.inject({
                method: 'POST',
                url: '/v1/lmc/cluster/runs',
                headers: { authorization },
                payload: { engine: 'claude', hubSessionId: 's-group', requestId: 'req-grp-1' },
            });
            expect(res.statusCode, authorization).toBe(403);
            expect(res.json().code).toBe('session_scope_forbidden');
        }
        // Malformed / non-Bearer headers are rejected with 401
        const bad = await a.inject({
            method: 'GET',
            url: '/v1/lmc/cluster/overview',
            headers: { authorization: 'Basic admin-web' },
        });
        expect(bad.statusCode).toBe(401);
    });
});

describe('compute pools v3 HTTP routes: slot binding, multi-pool overview & co_admin boundaries (v2.10.80)', () => {
    it('supports admin-only slot binding lock/capture/clear, validates egress, and blocks co_admin/member mutations', async () => {
        const a = app();
        mocks.accounts.set('co', { id: 'co', enabled: true, role: 'co_admin' });
        mocks.tokens.set('co-web', { userId: 'co', kind: 'web' });
        const egress = trafficEgressStore.createEgress({ name: 'UK-Card-1', mode: 'label' }, 'admin');
        trafficEgressStore.setBinding('node1', egress.id, { updatedBy: 'admin' });

        // co_admin and member cannot mutate slot bindings or cluster settings.
        for (const token of ['co-web', 'member-web']) {
            expect((await a.inject({
                method: 'PUT',
                url: '/v1/lmc/cluster/machines/node1/binding',
                headers: auth(token),
                payload: { captureCurrent: true },
            })).statusCode).toBe(403);
            expect((await a.inject({
                method: 'DELETE',
                url: '/v1/lmc/cluster/machines/node1/binding',
                headers: auth(token),
            })).statusCode).toBe(403);
            expect((await a.inject({
                method: 'PATCH',
                url: '/v1/lmc/cluster/settings',
                headers: auth(token),
                payload: { multiPoolRoutingMode: 'best_fit' },
            })).statusCode).toBe(403);
        }

        // Unknown egress returns 404.
        expect((await a.inject({
            method: 'PUT',
            url: '/v1/lmc/cluster/machines/node1/binding',
            headers: auth('admin-web'),
            payload: { lockedEgressId: 'nonexistent-egress' },
        })).statusCode).toBe(404);

        // captureCurrent snapshots live traffic egress + live CLI account fingerprints.
        const captured = await a.inject({
            method: 'PUT',
            url: '/v1/lmc/cluster/machines/node1/binding',
            headers: auth('admin-web'),
            payload: { captureCurrent: true, label: 'Main Card #1', enforceDriftGuard: true },
        });
        expect(captured.statusCode).toBe(200);
        expect(captured.json().slotBinding).toMatchObject({
            label: 'Main Card #1',
            lockedEgressId: egress.id,
            expectedAccounts: { claude: 'p1' },
            enforceDriftGuard: true,
        });

        // Recapturing after egress unbind replaces stale lockedEgressId cleanly instead of clinging to old lock.
        trafficEgressStore.deleteBinding('node1');
        const recaptured = await a.inject({
            method: 'PUT',
            url: '/v1/lmc/cluster/machines/node1/binding',
            headers: auth('admin-web'),
            payload: { captureCurrent: true },
        });
        expect(recaptured.statusCode).toBe(200);
        expect(recaptured.json().slotBinding.lockedEgressId).toBeUndefined();
        expect(recaptured.json().slotBinding.expectedAccounts).toEqual({ claude: 'p1' });

        // Deleting a custom pool prunes stale member poolId/extraPoolIds references automatically.
        clusterStore.createPool({ id: 'temp-pool', name: 'Temp' }, 'admin');
        memberPolicyStore.set('member', { clusterAccess: { enabled: true, engines: ['claude'], extraPoolIds: ['temp-pool'] } }, 'admin');
        expect((await a.inject({ method: 'DELETE', url: '/v1/lmc/cluster/pools/temp-pool', headers: auth('admin-web') })).statusCode).toBe(200);
        expect(memberPolicyStore.getClusterAccess('member').extraPoolIds).toBeUndefined();

        // Capturing an offline host fails closed with 409 slot_capture_unavailable without wiping existing lock.
        (mocks.nodes[0] as any).active = false;
        const offlineCap = await a.inject({
            method: 'PUT',
            url: '/v1/lmc/cluster/machines/node1/binding',
            headers: auth('admin-web'),
            payload: { captureCurrent: true },
        });
        expect(offlineCap.statusCode).toBe(409);
        expect(offlineCap.json().code).toBe('slot_capture_unavailable');
        expect(clusterStore.getMachineSlotBinding('node1')?.expectedAccounts).toEqual({ claude: 'p1' });
        (mocks.nodes[0] as any).active = true;

        // Clear removes binding cleanly.
        const cleared = await a.inject({
            method: 'DELETE',
            url: '/v1/lmc/cluster/machines/node1/binding',
            headers: auth('admin-web'),
        });
        expect(cleared.statusCode).toBe(200);
        expect(cleared.json()).toEqual({ machineId: 'node1', cleared: true });
        expect(clusterStore.getMachineSlotBinding('node1')).toBeNull();

        // Admin updates global multiPoolRoutingMode cleanly.
        const patched = await a.inject({
            method: 'PATCH',
            url: '/v1/lmc/cluster/settings',
            headers: auth('admin-web'),
            payload: { multiPoolRoutingMode: 'best_fit' },
        });
        expect(patched.statusCode).toBe(200);
        expect(patched.json().settings.multiPoolRoutingMode).toBe('best_fit');
    });

    it('exposes multi-pool overview for members, scopes co_admin availableEngines to own pools, and blocks drifted slots with 503', async () => {
        const a = app();
        clusterStore.createPool({ id: 'eng', name: 'Engineering' }, 'admin');
        clusterStore.createPool({ id: 'design', name: 'Design' }, 'admin');
        clusterStore.setMachineMode('node1', 'cluster', 'admin');
        clusterStore.setMachinePool('node1', 'eng', 'admin');
        clusterStore.setMachineMode('node2', 'cluster', 'admin');
        clusterStore.setMachinePool('node2', 'design', 'admin');

        mocks.accounts.set('co', { id: 'co', enabled: true, role: 'co_admin' });
        mocks.tokens.set('co-web', { userId: 'co', kind: 'web' });
        memberPolicyStore.set('co', { clusterAccess: { enabled: true, engines: ['claude', 'codex'], poolId: 'eng' } }, 'admin');
        memberPolicyStore.set('member', {
            clusterAccess: { enabled: true, engines: ['claude', 'codex'], poolId: 'eng', extraPoolIds: ['design'], multiPoolMode: 'best_fit' },
        }, 'admin');

        mocks.nodes = [
            {
                machineId: 'node1',
                ownerId: 'admin',
                name: 'Eng Node',
                platform: 'linux',
                active: true,
                lastActiveAt: Date.now(),
                cliAvailability: { claude: true, codex: false, agy: false },
                modelCatalogs: {},
                pools: { claude: { poolId: 'c1' } },
                activeRuns: 0,
                clusterPoolId: 'eng',
            },
            {
                machineId: 'node2',
                ownerId: 'admin',
                name: 'Design Node',
                platform: 'linux',
                active: true,
                lastActiveAt: Date.now(),
                cliAvailability: { claude: false, codex: true, agy: false },
                modelCatalogs: {},
                pools: { codex: { poolId: 'x2' } },
                activeRuns: 0,
                clusterPoolId: 'design',
            },
        ];

        // co_admin sees full fleet read-only (`canEdit: false`), but execution `availableEngines` only reflects `eng` (`claude`), NOT `design` (`codex`)!
        const coOv = (await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth('co-web') })).json();
        expect(coOv).toMatchObject({
            role: 'admin',
            canEdit: false,
            actualRole: 'co_admin',
            availableEngines: ['claude'],
            selfPoolAccess: { primaryPoolId: 'eng', extraPoolIds: [], allowedPoolIds: ['eng'] },
        });
        expect(coOv.nodes).toHaveLength(2);

        // Multi-pool member sees engines across both authorized pools (`claude` + `codex`) while fleet count stays masked (1/1).
        const memOv = (await a.inject({ method: 'GET', url: '/v1/lmc/cluster/overview', headers: auth('member-web') })).json();
        expect(memOv).toMatchObject({
            role: 'member',
            onlineNodeCount: 1,
            totalNodeCount: 1,
            multiPoolMode: 'best_fit',
            pool: { id: 'eng', name: 'Engineering' },
        });
        expect(memOv.availableEngines.sort()).toEqual(['claude', 'codex']);
        expect(memOv.authorizedPools).toEqual([
            { id: 'eng', name: 'Engineering', isPrimary: true },
            { id: 'design', name: 'Design', isPrimary: false },
        ]);

        // Drift-blocked slot fails closed with 503 cluster_binding_drift_blocked.
        (mocks.nodes[0] as any).slotBinding = { blockedEngines: ['claude'], driftStatus: 'blocked' };
        const blocked = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/runs',
            headers: auth('co-web'),
            payload: { requestId: '99999999-2222-4333-8444-555555555555', engine: 'claude' },
        });
        expect(blocked.statusCode).toBe(503);
        expect(blocked.json().code).toBe('cluster_binding_drift_blocked');
    });

    it('applies soft sticky node affinity to keep member sessions on their last used healthy node while still failing over if degraded', async () => {
        const a = app();
        memberPolicyStore.set('member', { clusterAccess: { enabled: true, engines: ['claude'] } }, 'admin');
        mocks.nodes = [
            {
                machineId: 'node1',
                ownerId: 'admin',
                name: 'Node 1',
                platform: 'linux',
                active: true,
                lastActiveAt: Date.now(),
                cliAvailability: { claude: true, codex: true, agy: true },
                modelCatalogs: {},
                pools: { claude: { poolId: 'p1', remaining5hPct: 80, remaining7dPct: 80 } },
                activeRuns: 0,
                clusterPoolId: 'default',
            },
            {
                machineId: 'node2',
                ownerId: 'admin',
                name: 'Node 2',
                platform: 'win32',
                active: true,
                lastActiveAt: Date.now(),
                cliAvailability: { claude: true, codex: true, agy: true },
                modelCatalogs: {},
                pools: { claude: { poolId: 'p1', remaining5hPct: 80, remaining7dPct: 80 } },
                activeRuns: 0,
                clusterPoolId: 'default',
            },
        ];
        // Member previously ran on node2 (now inactive) -> next session should softly stick to node2!
        mocks.runs.set('prev_s', {
            sessionId: 'prev_s',
            machineId: 'node2',
            hostOwnerId: 'admin',
            accountId: 'member',
            engine: 'claude',
            state: 'inactive',
        });
        mocks.createRun.mockResolvedValueOnce({ sessionId: 'new_sticky_1' });
        const first = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/runs',
            headers: auth('member-web'),
            payload: { requestId: 'aaaaaaaa-1111-4111-8111-111111111111', engine: 'claude' },
        });
        expect(first.statusCode).toBe(200);
        expect(first.json().machineId).toBe('node2');

        // If node2 goes offline, member transparently fails over to node1.
        (mocks.nodes[1] as any).active = false;
        mocks.createRun.mockResolvedValueOnce({ sessionId: 'new_failover_2' });
        const second = await a.inject({
            method: 'POST',
            url: '/v1/lmc/cluster/runs',
            headers: auth('member-web'),
            payload: { requestId: 'bbbbbbbb-1111-4111-8111-111111111111', engine: 'claude' },
        });
        expect(second.statusCode).toBe(200);
        expect(second.json().machineId).toBe('node1');
    });
});

it('silently forgets faults that clear before the default 45s confirmation window', async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue(true);
    const breakers = createClusterBreakerRegistry(() => Date.now());
    const health = createClusterHealthAlerts(async () => ['admin'], send, undefined, breakers);
    try {
        const event = { machineId: 'A', key: 'engine:A:agy', recovered: false };
        const trip = () => breakers.record({ machineId: 'A', engine: 'agy', kind: 'egress_unreachable' });
        trip();
        health(event);
        await vi.advanceTimersByTimeAsync(44_999);
        breakers.record({ machineId: 'A', engine: 'agy', kind: 'recovered' });
        health({ ...event, recovered: true });
        await vi.advanceTimersByTimeAsync(50_000);
        expect(send).not.toHaveBeenCalled();
        trip();
        health(event);
        await vi.advanceTimersByTimeAsync(45_000);
        expect(send).toHaveBeenCalledTimes(1);
    } finally { health.close(); vi.useRealTimers(); }
});

it('rechecks a breaker cleared by a newer snapshot without a recovery signal or reconcile', async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue(true);
    const breakers = createClusterBreakerRegistry(() => Date.now());
    const health = createClusterHealthAlerts(async () => ['admin'], send, undefined, breakers);
    try {
        const key = 'engine:A:agy';
        breakers.record({ machineId: 'A', engine: 'agy', kind: 'egress_unreachable' });
        health({ machineId: 'A', key, recovered: false });
        await vi.advanceTimersByTimeAsync(44_999);
        expect(breakers.clearIfOlderThan(key, Date.now(), ['egress_unreachable'])).toBe(true);
        await vi.advanceTimersByTimeAsync(1);
        health.reconcile();
        await vi.advanceTimersByTimeAsync(1000);
        expect(send).not.toHaveBeenCalled();
    } finally { health.close(); vi.useRealTimers(); }
});
