import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type MockRun = {
    sessionId: string;
    accountId: string;
    machineId: string;
    hostOwnerId: string;
    engine: string;
    requestId: string;
    launchId: string;
    policyVersion: number;
    state: string;
    updatedAt: Date;
};

type MockSession = {
    id: string;
    accountId: string;
    active: boolean;
    seq: number;
    metadata: string;
    dataEncryptionKey: Uint8Array | null;
};

type MockMachine = {
    id: string;
    accountId: string;
    active: boolean;
    lastActiveAt: Date;
    metadata: string;
    daemonState: string | null;
    dataEncryptionKey: Uint8Array | null;
};

const mocks = vi.hoisted(() => ({
    accounts: new Map<string, { id: string; enabled: boolean; role: string }>(),
    machines: new Map<string, MockMachine>(),
    sessions: new Map<string, MockSession>(),
    runs: new Map<string, MockRun>(),
    allowedMachines: new Set<string>(),
    audits: [] as Array<{ action: string; after?: unknown }>,
    patchedMetadata: [] as Array<{ sessionId: string; patch: Record<string, unknown> }>,
    syncedSsh: [] as Array<{ accountId: string; machineId: string }>,
    updateManyCalls: [] as Array<{ where: unknown; data: unknown }>,
}));

vi.mock('@/storage/db', () => ({
    db: {
        $transaction: async (fn: any) => fn({
            session: {
                findUnique: async ({ where }: any) => mocks.sessions.get(where.id) ?? null,
                update: async ({ where, data }: any) => {
                    const s = mocks.sessions.get(where.id);
                    if (s) Object.assign(s, data);
                    return s;
                },
            },
            lmcDeviceRun: {
                findUnique: async ({ where }: any) => mocks.runs.get(where.sessionId) ?? null,
                update: async ({ where, data }: any) => {
                    const r = mocks.runs.get(where.sessionId);
                    if (r) Object.assign(r, data);
                    return r;
                },
            },
            lmcAccessAudit: {
                create: async ({ data }: any) => {
                    mocks.audits.push({ action: data.action, after: data.after });
                    return data;
                },
            },
        }),
        account: {
            findUnique: async ({ where }: any) => mocks.accounts.get(where.id) ?? null,
            findMany: async ({ where }: any) => {
                const ids: string[] | undefined = where?.id?.in;
                return Array.from(mocks.accounts.values()).filter((a) => !ids || ids.includes(a.id));
            },
        },
        machine: {
            findUnique: async ({ where }: any) => mocks.machines.get(where.id) ?? null,
            findMany: async ({ where }: any) => {
                const ids: string[] | undefined = where?.id?.in;
                return Array.from(mocks.machines.values()).filter((m) => {
                    if (ids && !ids.includes(m.id)) return false;
                    if (where?.accountId && m.accountId !== where.accountId) return false;
                    return true;
                });
            },
        },
        session: {
            findUnique: async ({ where }: any) => mocks.sessions.get(where.id) ?? null,
            findMany: async ({ where }: any) => {
                const ids: string[] | undefined = where?.id?.in;
                return Array.from(mocks.sessions.values()).filter((s) => {
                    if (ids && !ids.includes(s.id)) return false;
                    if (where?.active !== undefined && s.active !== where.active) return false;
                    return true;
                });
            },
            updateMany: async ({ where, data }: any) => {
                const s = mocks.sessions.get(where.id);
                if (s) Object.assign(s, data);
                return { count: s ? 1 : 0 };
            },
        },
        sessionMessage: {
            findMany: async () => [],
        },
        lmcResourcePolicy: {
            findMany: async () => [],
        },
        lmcDeviceRun: {
            findUnique: async ({ where }: any) => mocks.runs.get(where.sessionId) ?? null,
            findMany: async ({ where }: any) => {
                const machineIds: string[] | undefined = where?.machineId?.in;
                const states: string[] | undefined = where?.state?.in;
                return Array.from(mocks.runs.values()).filter((r) => {
                    if (machineIds && !machineIds.includes(r.machineId)) return false;
                    if (typeof where?.machineId === 'string' && r.machineId !== where.machineId) return false;
                    if (where?.accountId && r.accountId !== where.accountId) return false;
                    if (where?.engine && r.engine !== where.engine) return false;
                    if (states && !states.includes(r.state)) return false;
                    if (typeof where?.state === 'string' && r.state !== where.state) return false;
                    return true;
                });
            },
            updateMany: async ({ where, data }: any) => {
                mocks.updateManyCalls.push({ where, data });
                let count = 0;
                const ids: string[] | undefined = where?.sessionId?.in;
                const singleId: string | undefined = typeof where?.sessionId === 'string' ? where.sessionId : undefined;
                const ltDate: Date | undefined = where?.updatedAt?.lt;
                for (const r of mocks.runs.values()) {
                    if (ids && !ids.includes(r.sessionId)) continue;
                    if (singleId && r.sessionId !== singleId) continue;
                    if (where?.machineId && r.machineId !== where.machineId) continue;
                    if (ltDate && r.updatedAt.getTime() >= ltDate.getTime()) continue;
                    Object.assign(r, data);
                    count += 1;
                }
                return { count };
            },
        },
    },
}));

vi.mock('../auth', () => ({
    lmcAuth: {
        withResourceKey: async (_tx: any, _opts: any, fn: (key: Uint8Array) => any) => fn(new Uint8Array(32)),
        revokeSessionRuntimeTokens: async () => {},
    },
}));
vi.mock('./resourceCrypto', () => ({
    decryptResourceJson: (_key: Uint8Array, raw: string) => JSON.parse(raw),
    encryptResourceJson: (_key: Uint8Array, value: unknown) => JSON.stringify(value),
}));
vi.mock('./transaction', () => ({
    accessTransaction: async (fn: any) => fn({
        session: {
            findUnique: async ({ where }: any) => mocks.sessions.get(where.id) ?? null,
            update: async ({ where, data }: any) => {
                const s = mocks.sessions.get(where.id);
                if (s) Object.assign(s, data);
                return s;
            },
        },
        lmcDeviceRun: {
            findUnique: async ({ where }: any) => mocks.runs.get(where.sessionId) ?? null,
            update: async ({ where, data }: any) => {
                const r = mocks.runs.get(where.sessionId);
                if (r) Object.assign(r, data);
                return r;
            },
        },
        lmcAccessAudit: {
            create: async ({ data }: any) => {
                mocks.audits.push({ action: data.action, after: data.after });
                return data;
            },
        },
    }),
}));
vi.mock('./execution', () => ({
    requireSessionAction: vi.fn(async () => ({})),
    sharedActionTarget: vi.fn(async () => null),
}));
vi.mock('./deviceRuns', async (importOriginal) => {
    const { AccessError } = await import('./policy');
    return {
        ensurePortableSshProfileOnHost: vi.fn(async (accountId: string, machineId: string) => {
            mocks.syncedSsh.push({ accountId, machineId });
        }),
        sanitizeInteractiveSessionPolicyFields: vi.fn((meta: Record<string, unknown>) => ({
            changed: false,
            nextMeta: meta,
            patch: {},
        })),
        patchSharedSessionRefreshMetadata: vi.fn(async (sessionId: string, _accountId: string, patch: Record<string, unknown>) => {
            mocks.patchedMetadata.push({ sessionId, patch });
            const s = mocks.sessions.get(sessionId);
            if (s) {
                const cur = JSON.parse(s.metadata);
                s.metadata = JSON.stringify({ ...cur, ...patch });
            }
        }),
        requireMachineExecution: vi.fn(async (_tx: any, accountId: string, machineId: string, engine: string) => {
            const key = `${accountId}:${machineId}:${engine}`;
            if (!mocks.allowedMachines.has(key)) {
                throw new AccessError(403, 'device_forbidden', '无权在该设备上执行');
            }
            const machine = mocks.machines.get(machineId);
            if (!machine) throw new AccessError(403, 'device_forbidden', '无权在该设备上执行');
            return { machine, version: 1 };
        }),
    };
});
vi.mock('./sessionNotifications', () => ({ notifyAccountAccessChanged: vi.fn() }));
vi.mock('@/app/presence/sessionCache', () => ({
    activityCache: { clearSessionUpdates: vi.fn(), resumeSessionUpdates: vi.fn() },
}));
vi.mock('@/app/events/eventRouter', () => ({
    eventRouter: { emitEphemeral: vi.fn() },
    buildSessionActivityEphemeral: vi.fn(() => ({})),
}));
vi.mock('@/app/api/quotaHistory', () => ({
    getCachedTeamQuotaByMachine: () => new Map(),
}));

import { loadClusterNodes, loadLiveDeviceRunCounts, PENDING_RUN_GRACE_MS } from './clusterRuntime';
import { clusterStore } from './clusterStore';
import { memberPolicyStore } from './memberPolicies';
import { drainClusterUnhealthyEgressSessions, migrateSharedDeviceSession, selectAuthorizedDrainTargets } from './sessionDrain';
import {
    clearSessionTelemetrySample,
    getSessionThinkingDurationMs,
    recordSessionActivitySample,
} from './userTelemetry';

let dataDir = '';
const KEY = new Uint8Array(32).fill(7);

function seedMachine(
    id: string,
    opts: {
        active?: boolean;
        egressStatus?: 'ok' | 'degraded' | 'unreachable' | 'region_restricted';
        cliAgy?: boolean;
        now?: number;
    } = {},
) {
    const now = opts.now ?? Date.now();
    mocks.machines.set(id, {
        id,
        accountId: 'admin-1',
        active: opts.active ?? true,
        lastActiveAt: new Date(opts.active === false ? now - 600_000 : now - 5_000),
        metadata: JSON.stringify({
            host: id,
            displayName: `Host ${id}`,
            platform: 'linux',
            cliAvailability: { agy: opts.cliAgy ?? true, claude: true, codex: true },
        }),
        daemonState: JSON.stringify({
            egressHealth: {
                checkedAt: now - 3_000,
                engines: {
                    agy: { status: opts.egressStatus ?? 'ok' },
                    claude: { status: opts.egressStatus ?? 'ok' },
                    codex: { status: opts.egressStatus ?? 'ok' },
                },
            },
        }),
        dataEncryptionKey: KEY,
    });
}

beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'lmc-migrate-shared-'));
    process.env.DATA_DIR = dataDir;
    mocks.accounts.clear();
    mocks.machines.clear();
    mocks.sessions.clear();
    mocks.runs.clear();
    mocks.allowedMachines.clear();
    mocks.audits.length = 0;
    mocks.patchedMetadata.length = 0;
    mocks.syncedSsh.length = 0;
    mocks.updateManyCalls.length = 0;

    mocks.accounts.set('admin-1', { id: 'admin-1', enabled: true, role: 'admin' });
    mocks.accounts.set('member-1', { id: 'member-1', enabled: true, role: 'member' });
    mocks.accounts.set('collab-1', { id: 'collab-1', enabled: true, role: 'member' });
    memberPolicyStore.set('member-1', { clusterAccess: { enabled: true, engines: ['agy', 'claude', 'codex'] } }, 'admin-1');
    clearSessionTelemetrySample('sess-1');
});

afterEach(() => {
    clearSessionTelemetrySample('sess-1');
    rmSync(dataDir, { recursive: true, force: true });
});

describe('loadLiveDeviceRunCounts & thinking duration telemetry', () => {
    it('counts only active sessions or fresh pending/claimed runs and lazily reconciles stale dead runs', async () => {
        const now = 1_700_000_000_000;
        mocks.sessions.set('s-live', { id: 's-live', accountId: 'member-1', active: true, seq: 1, metadata: '{}', dataEncryptionKey: KEY });
        mocks.sessions.set('s-dead', { id: 's-dead', accountId: 'member-1', active: false, seq: 1, metadata: '{}', dataEncryptionKey: KEY });
        mocks.sessions.set('s-launching', { id: 's-launching', accountId: 'member-1', active: false, seq: 0, metadata: '{}', dataEncryptionKey: KEY });

        mocks.runs.set('s-live', { sessionId: 's-live', accountId: 'member-1', machineId: 'm1', hostOwnerId: 'admin-1', engine: 'agy', requestId: 'r1', launchId: 'l1', policyVersion: 1, state: 'active', updatedAt: new Date(now - 600_000) });
        mocks.runs.set('s-dead', { sessionId: 's-dead', accountId: 'member-1', machineId: 'm1', hostOwnerId: 'admin-1', engine: 'agy', requestId: 'r2', launchId: 'l2', policyVersion: 1, state: 'active', updatedAt: new Date(now - PENDING_RUN_GRACE_MS - 10_000) });
        mocks.runs.set('s-launching', { sessionId: 's-launching', accountId: 'member-1', machineId: 'm1', hostOwnerId: 'admin-1', engine: 'claude', requestId: 'r3', launchId: 'l3', policyVersion: 1, state: 'pending', updatedAt: new Date(now - 15_000) });

        const counts = await loadLiveDeviceRunCounts({ machineIds: ['m1'], now });
        expect(counts.byMachine.get('m1')).toBe(2);
        expect(counts.byMachineEngine.get('m1:agy')).toBe(1);
        expect(counts.byMachineEngine.get('m1:claude')).toBe(1);
        expect(counts.reconciledCount).toBe(1);
        expect(mocks.runs.get('s-dead')?.state).toBe('inactive');
        expect(mocks.runs.get('s-launching')?.state).toBe('pending');
    });

    it('tracks continuous thinking duration and resets cleanly on idle', () => {
        const t0 = 1_700_000_000_000;
        recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: true, now: t0 });
        recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: true, now: t0 + 45_000 });
        expect(getSessionThinkingDurationMs('sess-1', t0 + 95_000)).toBe(95_000);
        recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: false, now: t0 + 96_000 });
        expect(getSessionThinkingDurationMs('sess-1', t0 + 97_000)).toBe(0);
    });
});

describe('drainClusterUnhealthyEgressSessions wedged-turn grace', () => {
    it('defers short thinking turns, force-drains wedged turns past grace when healthy peer exists, and never kills when no peer exists', async () => {
        const now = Date.now();
        seedMachine('host-a', { active: true, egressStatus: 'unreachable', now });
        seedMachine('host-b', { active: true, egressStatus: 'ok', now });
        clusterStore.setMachineMode('host-a', 'cluster', 'admin-1');
        clusterStore.setMachineMode('host-b', 'cluster', 'admin-1');
        mocks.allowedMachines.add('member-1:host-b:agy');

        mocks.sessions.set('sess-1', {
            id: 'sess-1',
            accountId: 'member-1',
            active: true,
            seq: 2,
            metadata: JSON.stringify({ host: 'host-a', machineId: 'host-a', agyConversationId: 'conv-1', clusterManaged: true }),
            dataEncryptionKey: KEY,
        });
        mocks.runs.set('sess-1', {
            sessionId: 'sess-1',
            accountId: 'member-1',
            machineId: 'host-a',
            hostOwnerId: 'admin-1',
            engine: 'agy',
            requestId: 'req-1',
            launchId: 'launch-1',
            policyVersion: 1,
            state: 'active',
            updatedAt: new Date(now - 10_000),
        });

        // Started thinking 30s ago -> below 90s grace -> deferred, not forced.
        recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: true, now: now - 30_000 });
        const deferred = await drainClusterUnhealthyEgressSessions({
            machineId: 'host-a',
            engine: 'agy',
            reason: 'egress_unreachable',
            unhealthyDurationMs: 120_000,
            wedgedThinkingGraceMs: 90_000,
            now,
        });
        expect(deferred.deferredBusy).toBe(1);
        expect(deferred.drained).toBe(0);

        // Wedged thinking 110s ago + unhealthy 120s -> force-drained to healthy host-b.
        clearSessionTelemetrySample('sess-1');
        recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: true, now: now - 110_000 });
        recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: true, now: now - 5_000 });
        const forced = await drainClusterUnhealthyEgressSessions({
            machineId: 'host-a',
            engine: 'agy',
            reason: 'egress_unreachable',
            unhealthyDurationMs: 120_000,
            wedgedThinkingGraceMs: 90_000,
            now,
        });
        expect(forced.drained).toBe(1);
        expect(forced.forcedWedged).toBe(1);
        expect(forced.targetMachineIds).toEqual(['host-b']);
        expect(mocks.runs.get('sess-1')?.machineId).toBe('host-b');
    });

    it('never force-drains a wedged session when zero healthy peer exists', async () => {
        const now = Date.now();
        seedMachine('host-a', { active: true, egressStatus: 'unreachable', now });
        seedMachine('host-b', { active: true, egressStatus: 'unreachable', now });
        clusterStore.setMachineMode('host-a', 'cluster', 'admin-1');
        clusterStore.setMachineMode('host-b', 'cluster', 'admin-1');
        mocks.sessions.set('sess-1', {
            id: 'sess-1',
            accountId: 'member-1',
            active: true,
            seq: 2,
            metadata: JSON.stringify({ host: 'host-a', machineId: 'host-a' }),
            dataEncryptionKey: KEY,
        });
        mocks.runs.set('sess-1', {
            sessionId: 'sess-1',
            accountId: 'member-1',
            machineId: 'host-a',
            hostOwnerId: 'admin-1',
            engine: 'agy',
            requestId: 'req-1',
            launchId: 'launch-1',
            policyVersion: 1,
            state: 'active',
            updatedAt: new Date(now - 10_000),
        });
        recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: true, now: now - 120_000 });
        recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: true, now: now - 5_000 });

        const skipped = await drainClusterUnhealthyEgressSessions({
            machineId: 'host-a',
            engine: 'agy',
            reason: 'egress_unreachable',
            unhealthyDurationMs: 120_000,
            wedgedThinkingGraceMs: 90_000,
            now,
        });
        expect(skipped.skippedNoHealthyPeer).toBe(1);
        expect(skipped.drained).toBe(0);
        expect(mocks.runs.get('sess-1')?.machineId).toBe('host-a');
    });
});

describe('migrateSharedDeviceSession', () => {
    function seedOwnedSession(active = true) {
        const now = Date.now();
        seedMachine('host-a', { active: true, egressStatus: 'ok', now });
        seedMachine('host-b', { active: true, egressStatus: 'ok', now });
        clusterStore.setMachineMode('host-a', 'cluster', 'admin-1');
        clusterStore.setMachineMode('host-b', 'cluster', 'admin-1');
        mocks.allowedMachines.add('member-1:host-b:agy');
        mocks.sessions.set('sess-1', {
            id: 'sess-1',
            accountId: 'member-1',
            active,
            seq: 2,
            metadata: JSON.stringify({ host: 'host-a', machineId: 'host-a', agyConversationId: 'conv-1', sharedDevice: true, clusterManaged: true }),
            dataEncryptionKey: KEY,
        });
        mocks.runs.set('sess-1', {
            sessionId: 'sess-1',
            accountId: 'member-1',
            machineId: 'host-a',
            hostOwnerId: 'admin-1',
            engine: 'agy',
            requestId: 'req-1',
            launchId: 'launch-1',
            policyVersion: 1,
            state: active ? 'active' : 'inactive',
            updatedAt: new Date(now - 5_000),
        });
    }

    it('migrates an online-idle member session to an authorized explicit peer and dispatches immediately', async () => {
        seedOwnedSession(true);
        const dispatch = vi.fn(async () => {});
        const res = await migrateSharedDeviceSession({
            actorId: 'member-1',
            actorRole: 'member',
            sessionId: 'sess-1',
            targetMachineId: 'host-b',
            dispatch,
        });
        expect(res).toMatchObject({
            sessionId: 'sess-1',
            machineId: 'host-b',
            machineName: 'Host host-b',
            previousMachineId: 'host-a',
            reason: 'manual',
        });
        expect(dispatch).toHaveBeenCalledWith('sess-1', { replaceZombie: true });
        expect(mocks.runs.get('sess-1')?.machineId).toBe('host-b');
        expect(mocks.syncedSsh).toContainEqual({ accountId: 'member-1', machineId: 'host-b' });
    });

    it('rejects non-owner collaborators with 403 session_owner_required and unauthorized targets with 403 device_forbidden', async () => {
        seedOwnedSession(true);
        await expect(migrateSharedDeviceSession({
            actorId: 'collab-1',
            actorRole: 'member',
            sessionId: 'sess-1',
            targetMachineId: 'host-b',
            dispatch: vi.fn(),
        })).rejects.toMatchObject({ status: 403, code: 'session_owner_required' });

        await expect(migrateSharedDeviceSession({
            actorId: 'member-1',
            actorRole: 'member',
            sessionId: 'sess-1',
            targetMachineId: 'host-ungranted',
            dispatch: vi.fn(),
        })).rejects.toMatchObject({ status: 403, code: 'device_forbidden' });
    });

    it('blocks mid-turn thinking sessions on healthy hosts with 409 session_busy but allows escape when source host egress is unreachable', async () => {
        seedOwnedSession(true);
        recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: true });

        await expect(migrateSharedDeviceSession({
            actorId: 'member-1',
            actorRole: 'member',
            sessionId: 'sess-1',
            targetMachineId: 'host-b',
            dispatch: vi.fn(),
        })).rejects.toMatchObject({ status: 409, code: 'session_busy' });

        // Source host egress breaks -> member can immediately escape to host-b.
        seedMachine('host-a', { active: true, egressStatus: 'unreachable' });
        const dispatch = vi.fn(async () => {});
        const escaped = await migrateSharedDeviceSession({
            actorId: 'member-1',
            actorRole: 'member',
            sessionId: 'sess-1',
            targetMachineId: 'host-b',
            dispatch,
        });
        expect(escaped.machineId).toBe('host-b');
        expect(dispatch).toHaveBeenCalledTimes(1);
    });

    it('rolls back DB binding and metadata cleanly when dispatch fails on target host', async () => {
        seedOwnedSession(false);
        const dispatch = vi.fn(async () => { throw new Error('spawn_timeout'); });
        await expect(migrateSharedDeviceSession({
            actorId: 'member-1',
            actorRole: 'member',
            sessionId: 'sess-1',
            targetMachineId: 'host-b',
            dispatch,
        })).rejects.toThrow('spawn_timeout');
        expect(mocks.runs.get('sess-1')?.machineId).toBe('host-a');
        expect(mocks.runs.get('sess-1')?.state).toBe('inactive');
        expect(JSON.parse(mocks.sessions.get('sess-1')!.metadata).machineId).toBe('host-a');
        expect(JSON.parse(mocks.sessions.get('sess-1')!.metadata).agyConversationId).toBe('conv-1');
    });

    it('rejects with 409 session_busy when a healthy turn starts between initial check and runner stop (TOCTOU guard)', async () => {
        seedOwnedSession(true);
        const { requireMachineExecution } = await import('./deviceRuns');
        const origImpl = vi.mocked(requireMachineExecution).getMockImplementation();
        vi.mocked(requireMachineExecution).mockImplementationOnce(async (tx: any, accountId: string, machineId: string, engine: any) => {
            // Simulate a healthy turn starting concurrently while target authorization resolves.
            recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: true });
            return origImpl!(tx, accountId, machineId, engine);
        });
        const dispatch = vi.fn(async () => {});
        await expect(migrateSharedDeviceSession({
            actorId: 'member-1',
            actorRole: 'member',
            sessionId: 'sess-1',
            targetMachineId: 'host-b',
            dispatch,
        })).rejects.toMatchObject({ status: 409, code: 'session_busy' });
        expect(dispatch).not.toHaveBeenCalled();
        expect(mocks.runs.get('sess-1')?.machineId).toBe('host-a');
        expect(mocks.runs.get('sess-1')?.state).toBe('active');
    });

    it('rejects with 409 session_busy even when DB session.active lags behind a live thinking signal', async () => {
        seedOwnedSession(false);
        const { requireMachineExecution } = await import('./deviceRuns');
        const origImpl = vi.mocked(requireMachineExecution).getMockImplementation();
        vi.mocked(requireMachineExecution).mockImplementationOnce(async (tx: any, accountId: string, machineId: string, engine: any) => {
            // DB snapshot still says active=false, while live telemetry reports thinking=true.
            recordSessionActivitySample({ sessionId: 'sess-1', accountId: 'member-1', thinking: true });
            return origImpl!(tx, accountId, machineId, engine);
        });
        const dispatch = vi.fn(async () => {});
        await expect(migrateSharedDeviceSession({
            actorId: 'member-1',
            actorRole: 'member',
            sessionId: 'sess-1',
            targetMachineId: 'host-b',
            dispatch,
        })).rejects.toMatchObject({ status: 409, code: 'session_busy' });
        expect(dispatch).not.toHaveBeenCalled();
        expect(mocks.runs.get('sess-1')?.machineId).toBe('host-a');
    });
});

describe('department-isolated compute pools: node loading, drain targets and migration (v2.10.50)', () => {
    /** host-a: default pool (the session starts here); host-eng-1/2: Engineering pool; host-design: Design pool. */
    function seedPools() {
        const now = Date.now();
        for (const id of ['host-a', 'host-eng-1', 'host-eng-2', 'host-design']) {
            seedMachine(id, { active: true, egressStatus: 'ok', now });
            clusterStore.setMachineMode(id, 'cluster', 'admin-1');
        }
        clusterStore.createPool({ id: 'eng', name: 'Engineering' }, 'admin-1');
        clusterStore.createPool({ id: 'design', name: 'Design' }, 'admin-1');
        clusterStore.setMachinePool('host-eng-1', 'eng', 'admin-1');
        clusterStore.setMachinePool('host-eng-2', 'eng', 'admin-1');
        clusterStore.setMachinePool('host-design', 'design', 'admin-1');
        mocks.sessions.set('sess-1', {
            id: 'sess-1', accountId: 'member-1', active: false, seq: 2,
            metadata: JSON.stringify({ host: 'host-a', machineId: 'host-a', sharedDevice: true, clusterManaged: true }),
            dataEncryptionKey: KEY,
        });
        mocks.runs.set('sess-1', {
            sessionId: 'sess-1', accountId: 'member-1', machineId: 'host-a', hostOwnerId: 'admin-1', engine: 'agy',
            requestId: 'req-1', launchId: 'launch-1', policyVersion: 1, state: 'inactive', updatedAt: new Date(now - 5_000),
        });
    }
    const usePool = (poolId: string | null) =>
        memberPolicyStore.set('member-1', { clusterAccess: { enabled: true, engines: ['agy', 'claude', 'codex'], poolId } }, 'admin-1');

    it('loadClusterNodes keeps only the machines of the asked pool', async () => {
        seedPools();
        const ids = async (opts?: { poolId?: string | null }) => (await loadClusterNodes(opts)).map((n) => n.machineId);
        expect(await ids()).toEqual(['host-a', 'host-design', 'host-eng-1', 'host-eng-2']);
        expect(await ids({ poolId: null })).toEqual(['host-a', 'host-design', 'host-eng-1', 'host-eng-2']);
        expect(await ids({ poolId: 'eng' })).toEqual(['host-eng-1', 'host-eng-2']);
        expect(await ids({ poolId: 'design' })).toEqual(['host-design']);
        expect(await ids({ poolId: 'default' })).toEqual(['host-a']);
        expect(await ids({ poolId: 'missing' })).toEqual([]);
        expect((await loadClusterNodes()).map((n) => n.clusterPoolId)).toEqual(['default', 'design', 'eng', 'eng']);
        // A machine that leaves cluster mode leaves every pool view; deleting a pool returns its machines to default.
        clusterStore.setMachineMode('host-eng-2', 'pinned', 'admin-1');
        expect(await ids({ poolId: 'eng' })).toEqual(['host-eng-1']);
        clusterStore.deletePool('design', 'admin-1');
        expect(await ids({ poolId: 'default' })).toEqual(['host-a', 'host-design']);
    });

    it('offers a member only drain targets inside their own pool, and an admin every pool', async () => {
        seedPools();
        const targets = async (accountId: string, excluded: string[] = []) =>
            (await selectAuthorizedDrainTargets({ accountId, engine: 'agy', excludedMachineIds: excluded, allowOfflineFallback: false }))
                .filter((t) => t.clusterManaged).map((t) => t.machineId).sort();
        usePool('eng');
        expect(await targets('member-1')).toEqual(['host-eng-1', 'host-eng-2']);
        expect(await targets('member-1', ['host-eng-1'])).toEqual(['host-eng-2']);
        usePool('design');
        expect(await targets('member-1')).toEqual(['host-design']);
        expect(await targets('member-1', ['host-design'])).toEqual([]); // never falls back to another pool
        usePool(null);
        expect(await targets('member-1')).toEqual(['host-a']);
        expect(await targets('admin-1')).toEqual(['host-a', 'host-design', 'host-eng-1', 'host-eng-2']);
    });

    it('moves an idle session left outside the member\'s pool into that pool on auto-migration', async () => {
        seedPools();
        usePool('eng');
        // The gate (mocked here) already refuses every machine outside the pool, the source included.
        mocks.allowedMachines.add('member-1:host-eng-1:agy');
        mocks.allowedMachines.add('member-1:host-eng-2:agy');
        const dispatch = vi.fn(async () => {});
        const res = await migrateSharedDeviceSession({ actorId: 'member-1', actorRole: 'member', sessionId: 'sess-1', dispatch });
        expect(['host-eng-1', 'host-eng-2']).toContain(res.machineId);
        expect(res.previousMachineId).toBe('host-a');
        expect(mocks.runs.get('sess-1')?.machineId).toBe(res.machineId);
        expect(dispatch).toHaveBeenCalledTimes(1);
    });

    it('refuses auto-migration when the member\'s pool has no other node, whatever other pools offer', async () => {
        seedPools();
        usePool('design');
        mocks.runs.get('sess-1')!.machineId = 'host-design';
        const dispatch = vi.fn(async () => {});
        await expect(migrateSharedDeviceSession({ actorId: 'member-1', actorRole: 'member', sessionId: 'sess-1', dispatch }))
            .rejects.toMatchObject({ status: 409, code: 'no_migration_target' });
        expect(dispatch).not.toHaveBeenCalled();
        expect(mocks.runs.get('sess-1')?.machineId).toBe('host-design');
    });

    it('drains an egress-dead node only onto peers of the same pool, and strands nothing across pools', async () => {
        seedPools();
        usePool('eng');
        const now = Date.now();
        seedMachine('host-eng-1', { active: true, egressStatus: 'unreachable', now });
        mocks.sessions.get('sess-1')!.active = true;
        Object.assign(mocks.runs.get('sess-1')!, { machineId: 'host-eng-1', state: 'active' });
        for (const id of ['host-a', 'host-design', 'host-eng-2']) mocks.allowedMachines.add(`member-1:${id}:agy`);
        const drain = () => drainClusterUnhealthyEgressSessions({ machineId: 'host-eng-1', engine: 'agy', reason: 'egress_unreachable', unhealthyDurationMs: 120_000 });

        // The only same-pool peer is unhealthy too: healthy nodes of other pools are not an option.
        seedMachine('host-eng-2', { active: true, egressStatus: 'unreachable', now });
        expect(await drain()).toMatchObject({ drained: 0, skippedNoHealthyPeer: 1, targetMachineIds: [] });
        expect(mocks.runs.get('sess-1')?.machineId).toBe('host-eng-1');

        seedMachine('host-eng-2', { active: true, egressStatus: 'ok', now });
        expect(await drain()).toMatchObject({ drained: 1, targetMachineIds: ['host-eng-2'] });
        expect(mocks.runs.get('sess-1')?.machineId).toBe('host-eng-2');
    });

    it('rejects a manual switch to a node outside the owner\'s pool with 403 cluster_pool_forbidden', async () => {
        seedPools();
        usePool('eng');
        mocks.allowedMachines.add('member-1:host-eng-1:agy');
        const dispatch = vi.fn(async () => {});
        for (const targetMachineId of ['host-design', 'host-a']) {
            mocks.runs.get('sess-1')!.machineId = 'host-eng-2';
            await expect(migrateSharedDeviceSession({ actorId: 'member-1', actorRole: 'member', sessionId: 'sess-1', targetMachineId, dispatch }))
                .rejects.toMatchObject({ status: 403, code: 'cluster_pool_forbidden' });
            // An admin moving the member's session is bound by the member's pool as well.
            await expect(migrateSharedDeviceSession({ actorId: 'admin-1', actorRole: 'admin', sessionId: 'sess-1', targetMachineId, dispatch }))
                .rejects.toMatchObject({ status: 403, code: 'cluster_pool_forbidden' });
        }
        expect(dispatch).not.toHaveBeenCalled();
        expect(mocks.runs.get('sess-1')?.machineId).toBe('host-eng-2');
        expect(mocks.audits).toHaveLength(0);

        // Inside the pool the same request goes through; a non-cluster machine keeps the generic answer.
        const ok = await migrateSharedDeviceSession({ actorId: 'member-1', actorRole: 'member', sessionId: 'sess-1', targetMachineId: 'host-eng-1', dispatch });
        expect(ok).toMatchObject({ machineId: 'host-eng-1', previousMachineId: 'host-eng-2', reason: 'manual' });
        seedMachine('host-pinned', { active: true });
        await expect(migrateSharedDeviceSession({ actorId: 'member-1', actorRole: 'member', sessionId: 'sess-1', targetMachineId: 'host-pinned', dispatch }))
            .rejects.toMatchObject({ status: 403, code: 'device_forbidden' });
    });
});
