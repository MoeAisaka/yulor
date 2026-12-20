import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const h = vi.hoisted(() => ({
    accountFindUnique: vi.fn(),
    deviceRunFindFirst: vi.fn(),
    deviceRunFindUnique: vi.fn(),
    deviceRunUpdate: vi.fn(),
    deviceRunUpdateMany: vi.fn(),
    sessionFindUnique: vi.fn(),
    machineFindUnique: vi.fn(),
    auditCreate: vi.fn(),
    loadNodes: vi.fn(),
    buildCandidates: vi.fn(),
    allowedEngines: vi.fn(),
    preferredTags: vi.fn(),
    resolvedPoolId: vi.fn(),
    dispatchCreateRun: vi.fn(),
    decryptMetadata: vi.fn(),
    advanceLease: vi.fn(),
    requireSessionAction: vi.fn(),
}));

vi.mock('@/storage/db', () => ({
    db: {
        account: { findUnique: (...a: unknown[]) => h.accountFindUnique(...a) },
        lmcDeviceRun: {
            findFirst: (...a: unknown[]) => h.deviceRunFindFirst(...a),
            findUnique: (...a: unknown[]) => h.deviceRunFindUnique(...a),
            update: (...a: unknown[]) => h.deviceRunUpdate(...a),
            updateMany: (...a: unknown[]) => h.deviceRunUpdateMany(...a),
        },
        session: { findUnique: (...a: unknown[]) => h.sessionFindUnique(...a) },
        machine: { findUnique: (...a: unknown[]) => h.machineFindUnique(...a) },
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

vi.mock('./resourceCrypto', () => ({
    decryptResourceJson: () => h.decryptMetadata(),
}));

vi.mock('./execution', () => ({
    requireSessionAction: (...a: unknown[]) => h.requireSessionAction(...a),
}));

vi.mock('./clusterSessionSync', () => ({
    readVaultMeta: () => ({ leaseEpoch: 1 }),
    advanceClusterLease: (...a: unknown[]) => h.advanceLease(...a),
}));

vi.mock('./deviceRuns', () => ({
    createAndDispatchSharedWorkerRun: (...a: unknown[]) => h.dispatchCreateRun(...a),
}));

vi.mock('./memberPolicies', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./memberPolicies')>();
    return {
        ...actual,
        assertModelSelectionAllowed: vi.fn(),
        resolveEffectiveMemberPolicy: vi.fn(() => ({ clusterAccess: { enabled: true, engines: ['claude', 'codex', 'agy'] } })),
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

vi.mock('./clusterRuntime', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./clusterRuntime')>();
    return {
        ...actual,
        loadClusterNodes: (...a: unknown[]) => h.loadNodes(...a),
        buildClusterCandidates: (...a: unknown[]) => h.buildCandidates(...a),
        resolveClusterAllowedEngines: (...a: unknown[]) => h.allowedEngines(...a),
        resolveAccountPreferredClusterTags: (...a: unknown[]) => h.preferredTags(...a),
    };
});

import { clusterStore, DEFAULT_CLUSTER_POOL_ID } from './clusterStore';
import { createClusterRun } from './clusterDispatch';
import { clusterBreakers } from './clusterScheduler';
import type { ClusterNode } from './clusterRuntime';

function makeNode(machineId: string, clusterPoolId: string, active: boolean, sevenDayPct = 80): ClusterNode {
    return {
        machineId,
        ownerId: 'admin-host',
        name: `Host ${machineId}`,
        host: `${machineId}.local`,
        platform: 'linux',
        active,
        lastActiveAt: active ? Date.now() : Date.now() - 600_000,
        cliAvailability: { claude: true, codex: true, agy: true },
        modelCatalogs: {},
        pools: { agy: { poolId: `sub-${machineId}`, sevenDayRemainingPct: sevenDayPct, fiveHourRemainingPct: sevenDayPct } },
        egress: { overall: 'ok', engines: { agy: { status: 'ok' } } },
        activeRuns: 0,
        clusterPoolId,
    };
}

describe('Compute pool emergency overflow & dispatch priority (v2.10.72)', () => {
    let dir: string;
    const prevDataDir = process.env.DATA_DIR;
    let allNodes: ClusterNode[];

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'yulor-pools-fb-'));
        process.env.DATA_DIR = dir;
        clusterBreakers.reset();
        vi.clearAllMocks();

        allNodes = [
            makeNode('m-default', DEFAULT_CLUSTER_POOL_ID, true, 95),
            makeNode('m-dept-a', 'dept-a', false, 60),
            makeNode('m-dept-b', 'dept-b', true, 70),
        ];

        h.allowedEngines.mockResolvedValue(['claude', 'codex', 'agy']);
        h.preferredTags.mockReturnValue([]);
        h.deviceRunFindFirst.mockResolvedValue(null);
        h.loadNodes.mockImplementation(async (opts?: { poolId?: string | null }) => {
            if (!opts?.poolId) return allNodes;
            return allNodes.filter((n) => (n.clusterPoolId ?? DEFAULT_CLUSTER_POOL_ID) === opts.poolId);
        });
        h.buildCandidates.mockImplementation(async (nodes: ClusterNode[]) =>
            nodes.map((n) => ({
                machineId: n.machineId,
                mode: 'cluster' as const,
                active: n.active,
                cliAvailability: n.cliAvailability,
                poolId: n.pools.agy?.poolId ?? null,
                quota: {
                    sevenDayRemainingPct: n.pools.agy?.sevenDayRemainingPct ?? null,
                    fiveHourRemainingPct: n.pools.agy?.fiveHourRemainingPct ?? null,
                },
                poolActiveSessions: 0,
                poolBusyRequests: 0,
                machineActiveSessions: n.activeRuns,
                activeMachineTotal: n.activeRuns,
                maxMachineTotal: 20,
                activeAccountOnMachine: 0,
                maxSharedAccount: 5,
                memory: null,
                cpu: null,
                egress: n.egress?.engines.agy ?? null,
                modelCatalog: null,
                tags: [],
            })),
        );
        h.dispatchCreateRun.mockImplementation(async (opts: { machineId: string }) => ({
            sessionId: `sess-${opts.machineId}`,
        }));

        clusterStore.setMachineMode('m-default', 'cluster', 'admin-host');
        clusterStore.setMachineMode('m-dept-a', 'cluster', 'admin-host');
        clusterStore.setMachineMode('m-dept-b', 'cluster', 'admin-host');
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(dir, { recursive: true, force: true });
    });

    it('enforces strict pool isolation by default when all primary pool nodes are offline (allowFallbackToDefault=false)', async () => {
        clusterStore.createPool({ id: 'dept-a', name: 'Dept A', departmentIds: ['100'] }, 'admin-host');
        clusterStore.setMachinePool('m-dept-a', 'dept-a', 'admin-host');
        h.resolvedPoolId.mockResolvedValue('dept-a');

        await expect(createClusterRun({
            actor: { userId: 'u-alice', role: 'member' },
            sessionRole: 'interactive',
            request: { requestId: '11111111-1111-4111-8111-111111111111', engine: 'agy' },
        })).rejects.toMatchObject({ status: 503, code: 'no_cluster_node' });
        expect(h.dispatchCreateRun).not.toHaveBeenCalled();
    });

    it('overflows to default pool when allowFallbackToDefault=true and all primary pool nodes are offline', async () => {
        clusterStore.createPool({ id: 'dept-a', name: 'Dept A', departmentIds: ['100'], allowFallbackToDefault: true }, 'admin-host');
        clusterStore.setMachinePool('m-dept-a', 'dept-a', 'admin-host');
        h.resolvedPoolId.mockResolvedValue('dept-a');

        const result = await createClusterRun({
            actor: { userId: 'u-alice', role: 'member' },
            sessionRole: 'interactive',
            request: { requestId: '22222222-2222-4222-8222-222222222222', engine: 'agy' },
        });
        expect(result.machineId).toBe('m-default');
        expect(result.fallbackUsed).toBe(true);
        expect(result.resolvedPoolId).toBe('dept-a');
        expect(result.actualPoolId).toBe(DEFAULT_CLUSTER_POOL_ID);
    });

    it('always prioritizes primary pool over higher-quota default pool even when allowFallbackToDefault=true', async () => {
        clusterStore.createPool({ id: 'dept-a', name: 'Dept A', departmentIds: ['100'], allowFallbackToDefault: true }, 'admin-host');
        clusterStore.setMachinePool('m-dept-a', 'dept-a', 'admin-host');
        // Bring m-dept-a online with 60% quota while m-default has 95% quota
        allNodes[1].active = true;
        h.resolvedPoolId.mockResolvedValue('dept-a');

        const result = await createClusterRun({
            actor: { userId: 'u-alice', role: 'member' },
            sessionRole: 'interactive',
            request: { requestId: '33333333-3333-4333-8333-333333333333', engine: 'agy' },
        });
        expect(result.machineId).toBe('m-dept-a');
        expect(result.fallbackUsed).toBeUndefined();
        expect(result.resolvedPoolId).toBe('dept-a');
        expect(result.actualPoolId).toBe('dept-a');
    });

    it('falls back to default pool mid-dispatch when the only primary node fails launch and allowFallbackToDefault=true', async () => {
        clusterStore.createPool({ id: 'dept-a', name: 'Dept A', departmentIds: ['100'], allowFallbackToDefault: true }, 'admin-host');
        clusterStore.setMachinePool('m-dept-a', 'dept-a', 'admin-host');
        allNodes[1].active = true;
        h.resolvedPoolId.mockResolvedValue('dept-a');

        h.dispatchCreateRun.mockImplementationOnce(async () => {
            throw new Error('transient daemon start timeout');
        }).mockImplementationOnce(async (opts: { machineId: string }) => ({
            sessionId: `sess-${opts.machineId}`,
        }));

        const result = await createClusterRun({
            actor: { userId: 'u-alice', role: 'member' },
            sessionRole: 'interactive',
            request: { requestId: '44444444-4444-4444-8444-444444444444', engine: 'agy' },
        });
        expect(result.machineId).toBe('m-default');
        expect(result.fallbackUsed).toBe(true);
        expect(result.actualPoolId).toBe(DEFAULT_CLUSTER_POOL_ID);
    });
});
