import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const h = vi.hoisted(() => ({
    accountFindUnique: vi.fn(),
    deviceRunFindUnique: vi.fn(),
    deviceRunFindMany: vi.fn(),
    deviceRunUpdate: vi.fn(),
    deviceRunUpdateMany: vi.fn(),
    sessionFindUnique: vi.fn(),
    sessionFindMany: vi.fn(),
    machineFindUnique: vi.fn(),
    machineFindMany: vi.fn(),
    auditCreate: vi.fn(),
    resolvedPoolId: vi.fn(),
    decryptMetadata: vi.fn(),
    advanceLease: vi.fn(),
    requireSessionAction: vi.fn(),
    getCachedTeamQuotaByMachine: vi.fn(),
}));

vi.mock('@/storage/db', () => ({
    db: {
        account: {
            findUnique: (...a: unknown[]) => h.accountFindUnique(...a),
            findMany: vi.fn().mockResolvedValue([{ id: 'admin-host', enabled: true, role: 'admin' }]),
        },
        lmcDeviceRun: {
            findUnique: (...a: unknown[]) => h.deviceRunFindUnique(...a),
            findMany: (...a: unknown[]) => h.deviceRunFindMany(...a),
            update: (...a: unknown[]) => h.deviceRunUpdate(...a),
            updateMany: (...a: unknown[]) => h.deviceRunUpdateMany(...a),
        },
        session: {
            findUnique: (...a: unknown[]) => h.sessionFindUnique(...a),
            findMany: (...a: unknown[]) => h.sessionFindMany(...a),
        },
        machine: {
            findUnique: (...a: unknown[]) => h.machineFindUnique(...a),
            findMany: (...a: unknown[]) => h.machineFindMany(...a),
        },
        lmcAccessAudit: { create: (...a: unknown[]) => h.auditCreate(...a) },
        $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({}),
    },
}));

vi.mock('./transaction', () => ({
    accessTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
        lmcDeviceRun: {
            findUnique: (...a: unknown[]) => h.deviceRunFindUnique(...a),
            update: (...a: unknown[]) => h.deviceRunUpdate(...a),
        },
        machine: { findUnique: (...a: unknown[]) => h.machineFindUnique(...a) },
        lmcAccessAudit: { create: (...a: unknown[]) => h.auditCreate(...a) },
    }),
}));

vi.mock('../auth', () => ({
    lmcAuth: {
        withResourceKey: async (_tx: unknown, _opts: unknown, fn: (key: Uint8Array) => unknown) => fn(new Uint8Array(32)),
    },
}));

vi.mock('@/app/api/quotaHistory', () => ({
    getCachedTeamQuotaByMachine: (...a: unknown[]) => h.getCachedTeamQuotaByMachine(...a),
}));

vi.mock('./resourceCrypto', () => ({
    decryptResourceJson: (_key: unknown, raw: unknown) => {
        if (typeof raw === 'string' && raw.startsWith('{')) return JSON.parse(raw);
        return h.decryptMetadata();
    },
}));

vi.mock('./execution', () => ({
    requireSessionAction: (...a: unknown[]) => h.requireSessionAction(...a),
}));

vi.mock('./clusterSessionSync', () => ({
    readVaultMeta: () => ({ leaseEpoch: 2 }),
    advanceClusterLease: (...a: unknown[]) => h.advanceLease(...a),
}));

vi.mock('./memberPolicies', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./memberPolicies')>();
    return {
        ...actual,
        memberPolicyStore: {
            ...actual.memberPolicyStore,
            isApprovalPending: () => false,
        },
        resolveEffectiveMemberPolicy: () => ({ clusterAccess: { enabled: true, engines: ['claude', 'codex', 'agy'] } }),
    };
});

vi.mock('./clusterPools', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./clusterPools')>();
    return {
        ...actual,
        resolveAccountClusterPoolId: (...a: unknown[]) => h.resolvedPoolId(...a),
        resolveAccountClusterPoolAccess: async (...a: unknown[]) => {
            const primaryPoolId = await h.resolvedPoolId(...a);
            if (primaryPoolId === null) {
                return {
                    unrestricted: true,
                    primaryPoolId: null,
                    extraPoolIds: [],
                    allowedPoolIds: null,
                    routingMode: 'primary_first',
                    routingModeSource: 'cluster_default',
                };
            }
            return {
                unrestricted: false,
                primaryPoolId,
                extraPoolIds: [],
                allowedPoolIds: [primaryPoolId],
                routingMode: 'primary_first',
                routingModeSource: 'cluster_default',
            };
        },
    };
});

vi.mock('../marketplace/store', () => ({
    marketplaceStore: { getView: () => ({ items: [] }) },
}));

vi.mock('./trafficEgress', () => ({
    trafficEgressStore: { getAllBindings: () => ({}), listEgresses: () => [] },
}));

import { clusterStore, DEFAULT_CLUSTER_POOL_ID } from './clusterStore';
import { rebalanceClusterRun } from './clusterRuntime';
import { clusterBreakers } from './clusterScheduler';

function dbMachine(id: string, active: boolean) {
    return {
        id,
        accountId: 'admin-host',
        active,
        lastActiveAt: active ? new Date() : new Date(Date.now() - 600_000),
        dataEncryptionKey: Buffer.from('k'),
        metadata: JSON.stringify({
            host: `${id}.local`,
            displayName: `Node ${id}`,
            platform: 'linux',
            cliAvailability: { claude: true, codex: true, agy: true },
        }),
        account: { enabled: true, role: 'admin' },
    };
}

describe('Compute pool seamless historical session auto-migration (rebalanceClusterRun v2.10.72)', () => {
    let dir: string;
    const prevDataDir = process.env.DATA_DIR;
    let machines: ReturnType<typeof dbMachine>[];

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'yulor-pools-reb-'));
        process.env.DATA_DIR = dir;
        clusterBreakers.reset();
        vi.clearAllMocks();

        machines = [
            dbMachine('m-default', true),
            dbMachine('m-pool-a', true),
            dbMachine('m-pool-b', true),
        ];

        h.accountFindUnique.mockResolvedValue({ enabled: true, role: 'member' });
        h.sessionFindUnique.mockResolvedValue({
            active: false,
            metadata: JSON.stringify({ clusterManaged: true, clusterLeaseEpoch: 2 }),
            dataEncryptionKey: Buffer.from('s'),
            accountId: 'u-alice',
        });
        h.sessionFindMany.mockResolvedValue([]);
        h.deviceRunFindMany.mockResolvedValue([]);
        h.machineFindMany.mockImplementation(async (args?: { where?: { id?: { in?: string[] } } }) => {
            const ids = args?.where?.id?.in;
            return ids ? machines.filter((m) => ids.includes(m.id)) : machines;
        });
        h.machineFindUnique.mockImplementation(async (args?: { where?: { id?: string } }) =>
            machines.find((m) => m.id === args?.where?.id) ?? null,
        );
        h.getCachedTeamQuotaByMachine.mockReturnValue(new Map());
        h.advanceLease.mockImplementation((_sid: string, _mid: string, nextEpoch: number) => nextEpoch);
        h.requireSessionAction.mockResolvedValue(undefined);
        h.deviceRunUpdate.mockResolvedValue({});
        h.auditCreate.mockResolvedValue({});

        clusterStore.createPool({ id: 'pool-a', name: 'Pool A', departmentIds: ['100'] }, 'admin-host');
        clusterStore.createPool({ id: 'pool-b', name: 'Pool B', departmentIds: ['200'], allowFallbackToDefault: true }, 'admin-host');
        clusterStore.setMachineMode('m-default', 'cluster', 'admin-host');
        clusterStore.setMachineMode('m-pool-a', 'cluster', 'admin-host');
        clusterStore.setMachineMode('m-pool-b', 'cluster', 'admin-host');
        clusterStore.setMachinePool('m-pool-a', 'pool-a', 'admin-host');
        clusterStore.setMachinePool('m-pool-b', 'pool-b', 'admin-host');
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(dir, { recursive: true, force: true });
    });

    it('automatically migrates a historical idle session to the member new pool with reason pool_reassigned', async () => {
        // Alice used to be in pool-a (session sits on m-pool-a), now resolved to pool-b.
        h.deviceRunFindUnique.mockResolvedValue({
            sessionId: 'sess-1',
            accountId: 'u-alice',
            machineId: 'm-pool-a',
            hostOwnerId: 'admin-host',
            engine: 'agy',
            state: 'inactive',
        });
        h.resolvedPoolId.mockResolvedValue('pool-b');
        const dispatch = vi.fn().mockResolvedValue(undefined);
        const patchMetadata = vi.fn().mockResolvedValue(undefined);

        const res = await rebalanceClusterRun({
            actorId: 'u-alice',
            sessionId: 'sess-1',
            dispatch,
            patchMetadata,
        });

        expect(res).toMatchObject({
            sessionId: 'sess-1',
            machineId: 'm-pool-b',
            previousMachineId: 'm-pool-a',
            leaseEpoch: 3,
            reason: 'pool_reassigned',
        });
        expect(dispatch).toHaveBeenCalledWith('sess-1');
    });

    it('pulls back an overflowed session from default into primary pool once primary recovers', async () => {
        // Session previously overflowed onto m-default while pool-b was down; now m-pool-b is healthy.
        h.deviceRunFindUnique.mockResolvedValue({
            sessionId: 'sess-2',
            accountId: 'u-alice',
            machineId: 'm-default',
            hostOwnerId: 'admin-host',
            engine: 'agy',
            state: 'inactive',
        });
        h.resolvedPoolId.mockResolvedValue('pool-b');
        const dispatch = vi.fn().mockResolvedValue(undefined);
        const patchMetadata = vi.fn().mockResolvedValue(undefined);

        const res = await rebalanceClusterRun({
            actorId: 'u-alice',
            sessionId: 'sess-2',
            dispatch,
            patchMetadata,
        });

        expect(res).toMatchObject({
            sessionId: 'sess-2',
            machineId: 'm-pool-b',
            previousMachineId: 'm-default',
            reason: 'pool_reassigned',
        });
    });

    it('overflows to default pool when primary node goes offline and allowFallbackToDefault=true', async () => {
        machines[2].active = false; // m-pool-b offline
        machines[2].lastActiveAt = new Date(Date.now() - 600_000);
        h.deviceRunFindUnique.mockResolvedValue({
            sessionId: 'sess-3',
            accountId: 'u-alice',
            machineId: 'm-pool-b',
            hostOwnerId: 'admin-host',
            engine: 'agy',
            state: 'inactive',
        });
        h.resolvedPoolId.mockResolvedValue('pool-b');
        const dispatch = vi.fn().mockResolvedValue(undefined);
        const patchMetadata = vi.fn().mockResolvedValue(undefined);

        const res = await rebalanceClusterRun({
            actorId: 'u-alice',
            sessionId: 'sess-3',
            dispatch,
            patchMetadata,
        });

        expect(res).toMatchObject({
            sessionId: 'sess-3',
            machineId: 'm-default',
            previousMachineId: 'm-pool-b',
            reason: 'current_unhealthy',
        });
    });

    it('rejects manual targetMachineId to default pool while primary pool has healthy nodes, even with allowFallbackToDefault=true', async () => {
        // pool-b has allowFallbackToDefault=true AND m-pool-b is healthy; manual switch to m-default MUST be rejected.
        h.deviceRunFindUnique.mockResolvedValue({
            sessionId: 'sess-4',
            accountId: 'u-alice',
            machineId: 'm-pool-b',
            hostOwnerId: 'admin-host',
            engine: 'agy',
            state: 'inactive',
        });
        h.resolvedPoolId.mockResolvedValue('pool-b');
        const dispatch = vi.fn().mockResolvedValue(undefined);
        const patchMetadata = vi.fn().mockResolvedValue(undefined);

        await expect(rebalanceClusterRun({
            actorId: 'u-alice',
            sessionId: 'sess-4',
            targetMachineId: 'm-default',
            dispatch,
            patchMetadata,
        })).rejects.toMatchObject({ status: 403, code: 'cluster_pool_forbidden' });
        expect(dispatch).not.toHaveBeenCalled();
    });

    it('allows manual targetMachineId to default pool when allowFallbackToDefault=true AND primary pool has 0 healthy nodes', async () => {
        machines[2].active = false; // m-pool-b offline -> 0 healthy primary nodes
        machines[2].lastActiveAt = new Date(Date.now() - 600_000);
        h.deviceRunFindUnique.mockResolvedValue({
            sessionId: 'sess-5',
            accountId: 'u-alice',
            machineId: 'm-pool-b',
            hostOwnerId: 'admin-host',
            engine: 'agy',
            state: 'inactive',
        });
        h.resolvedPoolId.mockResolvedValue('pool-b');
        const dispatch = vi.fn().mockResolvedValue(undefined);
        const patchMetadata = vi.fn().mockResolvedValue(undefined);

        const res = await rebalanceClusterRun({
            actorId: 'u-alice',
            sessionId: 'sess-5',
            targetMachineId: 'm-default',
            dispatch,
            patchMetadata,
        });
        expect(res).toMatchObject({
            sessionId: 'sess-5',
            machineId: 'm-default',
            previousMachineId: 'm-pool-b',
            reason: 'manual',
        });
    });
});
