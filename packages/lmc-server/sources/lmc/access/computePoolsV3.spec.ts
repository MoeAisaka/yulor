import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockedAccounts: Array<{ id: string; role: string; enabled?: boolean }> = [];
const mockedBindings: any[] = [];
const mockedDepartments: any[] = [];

vi.mock('@/storage/db', () => ({
    db: {
        account: {
            findUnique: vi.fn(async ({ where }: any) => mockedAccounts.find((a) => a.id === where.id) ?? null),
            findMany: vi.fn(async () => mockedAccounts.filter((a) => a.enabled !== false)),
        },
        lmcDingtalkBinding: {
            findMany: vi.fn(async ({ where }: any) => {
                const ids: string[] | undefined = where?.accountId?.in;
                return ids ? mockedBindings.filter((b) => ids.includes(b.accountId)) : mockedBindings;
            }),
        },
        lmcDingtalkDepartment: {
            findMany: vi.fn(async () => mockedDepartments),
        },
    },
}));

import { clusterStore, DEFAULT_CLUSTER_POOL_ID } from './clusterStore';
import { memberPolicyStore } from './memberPolicies';
import {
    isMachineInAccountPool,
    resolveAccountClusterPoolAccess,
    resolvePoolAccessFromDepartment,
} from './clusterPools';
import {
    hardFilterReason,
    selectMultiPoolClusterHost,
    type ClusterCandidate,
} from './clusterScheduler';
import { evaluateClusterSlotBindings, type ClusterNode } from './clusterRuntime';
import { buildClusterPoolOverviews, enrichClusterPoolOverviews } from './clusterRoutes';
import { resolveClusterMachineEngines } from './deviceRuns';
import { trafficEgressStore } from './trafficEgress';
import {
    buildTeamComputePoolUsage,
    type PoolSlotExecutionBucket,
    type TeamUserUsageRow,
} from '@/app/api/usageAnalytics';

function makeCandidate(
    machineId: string,
    clusterPoolId: string,
    sevenDayRemainingPct: number,
    overrides: Partial<ClusterCandidate> = {},
): ClusterCandidate {
    return {
        machineId,
        mode: 'cluster',
        active: true,
        cliAvailability: { claude: true, codex: true, agy: true },
        clusterPoolId,
        poolId: `sub-${machineId}`,
        quota: { sevenDayRemainingPct, fiveHourRemainingPct: sevenDayRemainingPct },
        memory: { totalBytes: 32 * 1024 ** 3, availableBytes: 24 * 1024 ** 3 },
        cpu: { cores: 8, usagePct: 20 },
        egress: { status: 'ok', latencyMs: 120 },
        ...overrides,
    };
}

describe('Compute Pools v3: subscription slot lock, multi-pool grants, routing modes & actual-slot usage (v2.10.80)', () => {
    let dir = '';
    const prevDataDir = process.env.DATA_DIR;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'yulor-pools-v3-'));
        process.env.DATA_DIR = dir;
        mockedAccounts.length = 0;
        mockedBindings.length = 0;
        mockedDepartments.length = 0;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(dir, { recursive: true, force: true });
    });

    it('enforces admin transcendent vs co_admin/member multi-pool isolation and preserves grants across disable', async () => {
        clusterStore.createPool({ id: 'eng', name: 'Engineering', departmentIds: ['100'] }, 'admin');
        clusterStore.createPool({ id: 'design', name: 'Design', departmentIds: ['200'] }, 'admin');
        clusterStore.createPool({ id: 'ops', name: 'Ops', departmentIds: ['300'] }, 'admin');

        clusterStore.setMachineMode('m-eng', 'cluster', 'admin');
        clusterStore.setMachinePool('m-eng', 'eng', 'admin');
        clusterStore.setMachineMode('m-design', 'cluster', 'admin');
        clusterStore.setMachinePool('m-design', 'design', 'admin');
        clusterStore.setMachineMode('m-ops', 'cluster', 'admin');
        clusterStore.setMachinePool('m-ops', 'ops', 'admin');
        clusterStore.setMachineMode('m-def', 'cluster', 'admin');

        mockedAccounts.push(
            { id: 'admin', role: 'admin', enabled: true },
            { id: 'coadmin', role: 'co_admin', enabled: true },
            { id: 'alice', role: 'member', enabled: true },
        );
        mockedDepartments.push(
            { corpId: 'c1', deptId: '100', name: 'Engineering', parentId: '1' },
            { corpId: 'c1', deptId: '200', name: 'Design', parentId: '1' },
        );
        mockedBindings.push(
            { accountId: 'alice', corpId: 'c1', primaryDeptId: '100', leafDeptId: '100', leafDeptName: 'Engineering', topDeptId: '100', topDeptName: 'Engineering', deptPath: 'Engineering', deptAncestorIds: ['100'] },
            { accountId: 'coadmin', corpId: 'c1', primaryDeptId: '200', leafDeptId: '200', leafDeptName: 'Design', topDeptId: '200', topDeptName: 'Design', deptPath: 'Design', deptAncestorIds: ['200'] },
        );

        // Grant Alice extraPoolIds: ['design', 'eng', 'design'] (duplicate + primary must dedupe cleanly).
        memberPolicyStore.set('alice', {
            clusterAccess: { enabled: true, engines: ['claude', 'codex'], extraPoolIds: ['design', 'eng', 'design'], multiPoolMode: 'best_fit' },
        }, 'admin');
        // Co-admin is fundamentally a member: bounded by Design department + optional admin-granted extraPoolIds.
        memberPolicyStore.set('coadmin', {
            clusterAccess: { enabled: true, engines: ['claude'], extraPoolIds: ['eng'] },
        }, 'admin');

        const adminAccess = await resolveAccountClusterPoolAccess('admin', 'admin');
        expect(adminAccess.unrestricted).toBe(true);
        expect(adminAccess.allowedPoolIds).toBeNull();
        expect(isMachineInAccountPool('m-ops', adminAccess)).toBe(true);

        const aliceAccess = await resolveAccountClusterPoolAccess('alice', 'member');
        expect(aliceAccess).toMatchObject({
            unrestricted: false,
            primaryPoolId: 'eng',
            extraPoolIds: ['design'],
            allowedPoolIds: ['eng', 'design'],
            routingMode: 'best_fit',
            routingModeSource: 'member',
        });
        expect(isMachineInAccountPool('m-eng', aliceAccess)).toBe(true);
        expect(isMachineInAccountPool('m-design', aliceAccess)).toBe(true);
        expect(isMachineInAccountPool('m-ops', aliceAccess)).toBe(false);
        expect(isMachineInAccountPool('m-def', aliceAccess)).toBe(false);

        const coadminAccess = await resolveAccountClusterPoolAccess('coadmin', 'co_admin');
        expect(coadminAccess).toMatchObject({
            unrestricted: false,
            primaryPoolId: 'design',
            extraPoolIds: ['eng'],
            allowedPoolIds: ['design', 'eng'],
            routingMode: 'primary_first',
            routingModeSource: 'cluster_default',
        });
        expect(isMachineInAccountPool('m-design', coadminAccess)).toBe(true);
        expect(isMachineInAccountPool('m-eng', coadminAccess)).toBe(true);
        expect(isMachineInAccountPool('m-ops', coadminAccess)).toBe(false);

        // Device authorization honors multi-pool grants for both member and co_admin, while blocking ops/default.
        const tx = {
            account: { findUnique: async ({ where }: any) => mockedAccounts.find((a) => a.id === where.id) ?? null },
            lmcDingtalkBinding: {
                findMany: async ({ where }: any) => mockedBindings.filter((b) => where?.accountId?.in?.includes(b.accountId)),
            },
            lmcDingtalkDepartment: { findMany: async () => mockedDepartments },
        } as any;
        const m = (id: string) => ({ id, accountId: 'admin', dataEncryptionKey: new Uint8Array([1]) });
        expect(await resolveClusterMachineEngines(tx, { id: 'coadmin', enabled: true, role: 'co_admin' }, m('m-eng'))).toEqual(['claude']);
        expect(await resolveClusterMachineEngines(tx, { id: 'coadmin', enabled: true, role: 'co_admin' }, m('m-ops'))).toBeNull();
        expect(await resolveClusterMachineEngines(tx, { id: 'alice', enabled: true, role: 'member' }, m('m-design'))).toEqual(['codex', 'claude']);
        expect(await resolveClusterMachineEngines(tx, { id: 'alice', enabled: true, role: 'member' }, m('m-ops'))).toBeNull();

        // Deleting an extra pool strips it cleanly at resolution time without breaking primary pool.
        clusterStore.deletePool('design', 'admin');
        const afterDelete = await resolveAccountClusterPoolAccess('alice', 'member');
        expect(afterDelete.extraPoolIds).toEqual([]);
        expect(afterDelete.allowedPoolIds).toEqual(['eng']);

        // Disabling cluster access retains stored extraPoolIds and multiPoolMode for later re-enable.
        memberPolicyStore.set('alice', { clusterAccess: { enabled: false, engines: [], extraPoolIds: ['ops'], multiPoolMode: 'best_fit' } }, 'admin');
        expect(memberPolicyStore.getClusterAccess('alice')).toEqual({
            enabled: false,
            engines: [],
            extraPoolIds: ['ops'],
            multiPoolMode: 'best_fit',
        });
    });

    it('routes multi-pool members according to primary_first vs best_fit modes', () => {
        const settings = clusterStore.getSettings();
        expect(settings.multiPoolRoutingMode).toBe('primary_first');

        // Primary healthy (60%), extra higher quota (95%):
        // - primary_first keeps traffic on primary to protect the borrowed department pool.
        // - best_fit selects the higher-scoring extra pool node.
        const candidates = [
            makeCandidate('m-eng', 'eng', 60),
            makeCandidate('m-design', 'design', 95),
        ];

        const pfHealthy = selectMultiPoolClusterHost({
            engine: 'claude',
            candidates,
            activeBreakers: new Set(),
            settings,
            primaryPoolId: 'eng',
            extraPoolIds: ['design'],
            routingMode: 'primary_first',
        });
        expect(pfHealthy.selection.best?.machineId).toBe('m-eng');
        expect(pfHealthy.usedExtraPool).toBe(false);

        const bfHealthy = selectMultiPoolClusterHost({
            engine: 'claude',
            candidates,
            activeBreakers: new Set(),
            settings,
            primaryPoolId: 'eng',
            extraPoolIds: ['design'],
            routingMode: 'best_fit',
        });
        expect(bfHealthy.selection.best?.machineId).toBe('m-design');
        expect(bfHealthy.usedExtraPool).toBe(true);

        // Under primary_first, when primary is quota-pressured (10% < 20% floor) and extra has >= 45%, spill to extra.
        const pressuredCandidates = [
            makeCandidate('m-eng', 'eng', 10),
            makeCandidate('m-design', 'design', 70),
        ];
        const pfSpill = selectMultiPoolClusterHost({
            engine: 'claude',
            candidates: pressuredCandidates,
            activeBreakers: new Set(),
            settings,
            primaryPoolId: 'eng',
            extraPoolIds: ['design'],
            routingMode: 'primary_first',
        });
        expect(pfSpill.selection.best?.machineId).toBe('m-design');
        expect(pfSpill.usedExtraPool).toBe(true);
        expect(pfSpill.primaryPressured).toBe(true);

        // Under primary_first, when primary is low (10%) and extra is also below peer min (35% < 45%), stay on primary.
        const pfBothLow = selectMultiPoolClusterHost({
            engine: 'claude',
            candidates: [
                makeCandidate('m-eng', 'eng', 10),
                makeCandidate('m-design', 'design', 35),
            ],
            activeBreakers: new Set(),
            settings,
            primaryPoolId: 'eng',
            extraPoolIds: ['design'],
            routingMode: 'primary_first',
        });
        expect(pfBothLow.selection.best?.machineId).toBe('m-eng');
        expect(pfBothLow.usedExtraPool).toBe(false);

        // Global cluster setting switches default mode cleanly.
        const updated = clusterStore.updateSettings({ multiPoolRoutingMode: 'best_fit' });
        expect(updated.multiPoolRoutingMode).toBe('best_fit');
        const resolved = resolvePoolAccessFromDepartment('u-any', 'member', null, new Map());
        expect(resolved.routingMode).toBe('best_fit');
        expect(resolved.routingModeSource).toBe('cluster_default');
    });

    it('detects egress/account drift, cross-egress subscription collisions, and hard-blocks when enforceDriftGuard is enabled', () => {
        const uk1 = trafficEgressStore.createEgress({ name: 'UK-Card-1', mode: 'label' }, 'admin');
        const uk2 = trafficEgressStore.createEgress({ name: 'UK-Card-2', mode: 'label' }, 'admin');
        trafficEgressStore.setBinding('m-1', uk1.id, { updatedBy: 'admin' });
        trafficEgressStore.setBinding('m-2', uk2.id, { updatedBy: 'admin' });

        // Lock m-1 to UK-Card-1 + claude-card-1, advisory first then enforceDriftGuard=true.
        const savedLock = clusterStore.setMachineSlotBinding('m-1', {
            label: 'Eng Card #1',
            lockedEgressId: uk1.id,
            expectedAccounts: { claude: 'claude-card-1', codex: 'codex-card-1' },
            enforceDriftGuard: true,
        }, 'admin');
        expect(savedLock?.lockedEgressId).toBe(uk1.id);

        // Keep lock intact across pool/mode/tag edits.
        clusterStore.setMachineMode('m-1', 'cluster', 'admin');
        clusterStore.setMachineTags('m-1', ['gpu'], 'admin');
        expect(clusterStore.getMachineSlotBinding('m-1')?.label).toBe('Eng Card #1');

        const baseNodes: ClusterNode[] = [
            {
                machineId: 'm-1',
                ownerId: 'admin',
                name: 'Work-1',
                platform: 'linux',
                active: true,
                lastActiveAt: Date.now(),
                cliAvailability: { claude: true, codex: true, agy: false },
                modelCatalogs: {},
                pools: {
                    claude: { poolId: 'claude-card-WRONG', fiveHourRemainingPct: 80, sevenDayRemainingPct: 80 },
                    codex: { poolId: 'codex-card-1', fiveHourRemainingPct: 90, sevenDayRemainingPct: 90 },
                },
                egress: { overall: 'ok', label: 'UK-Card-1', engines: { claude: { status: 'ok', label: 'UK-Card-1' } } },
                activeRuns: 0,
                clusterPoolId: DEFAULT_CLUSTER_POOL_ID,
            },
            {
                machineId: 'm-2',
                ownerId: 'admin',
                name: 'Work-2',
                platform: 'linux',
                active: true,
                lastActiveAt: Date.now(),
                cliAvailability: { claude: true, codex: true, agy: false },
                modelCatalogs: {},
                pools: {
                    // Same codex-card-1 active on a DIFFERENT egress (UK-Card-2 vs UK-Card-1) -> collision!
                    codex: { poolId: 'codex-card-1', fiveHourRemainingPct: 90, sevenDayRemainingPct: 90 },
                },
                egress: { overall: 'ok', label: 'UK-Card-2', engines: { codex: { status: 'ok', label: 'UK-Card-2' } } },
                activeRuns: 0,
                clusterPoolId: DEFAULT_CLUSTER_POOL_ID,
            },
        ];

        const evals = evaluateClusterSlotBindings(
            baseNodes,
            clusterStore.listMachineSlotBindings(['m-1', 'm-2']),
            trafficEgressStore.getAllBindings(),
            new Map(trafficEgressStore.listEgresses().map((p) => [p.id, p])),
        );

        const m1Eval = evals.get('m-1')!;
        expect(m1Eval.egressDrift).toBe('ok');
        expect(m1Eval.engineDrifts.claude?.status).toBe('mismatch');
        expect(m1Eval.engineDrifts.codex?.status).toBe('ok');
        expect(m1Eval.engineDrifts.codex?.crossEgressCollision).toBe(true);
        expect(m1Eval.crossEgressCollisions).toHaveLength(1);
        expect(m1Eval.driftStatus).toBe('blocked');
        // Account mismatch on claude blocks ONLY claude (codex stays unblocked!).
        expect(m1Eval.blockedEngines).toEqual(['claude']);

        // Scheduler hard-filters the drift-blocked engine with explicit code.
        expect(hardFilterReason(makeCandidate('m-1', 'default', 80, { bindingDriftBlocked: true }), 'claude', new Set())).toBe('binding_drift_blocked');
        expect(hardFilterReason(makeCandidate('m-1', 'default', 80, { bindingDriftBlocked: false }), 'codex', new Set())).toBeNull();

        // Now change m-1's egress binding to UK-Card-2: triggers egress_mismatch blocking ALL engines on m-1,
        // and clears cross-egress collision because both hosts now share UK-Card-2.
        trafficEgressStore.setBinding('m-1', uk2.id, { updatedBy: 'admin' });
        const evalsAfterEgressSwap = evaluateClusterSlotBindings(
            baseNodes,
            clusterStore.listMachineSlotBindings(['m-1', 'm-2']),
            trafficEgressStore.getAllBindings(),
            new Map(trafficEgressStore.listEgresses().map((p) => [p.id, p])),
        );
        expect(evalsAfterEgressSwap.get('m-1')!.egressDrift).toBe('mismatch');
        expect(evalsAfterEgressSwap.get('m-1')!.blockedEngines).toEqual(['agy', 'codex', 'claude']);
        expect(evalsAfterEgressSwap.get('m-1')!.crossEgressCollisions).toHaveLength(0);
    });

    it('counts primary members once, reports extraMemberCount separately, and attributes usage to actual slots + borrowed departments', async () => {
        clusterStore.createPool({ id: 'eng', name: 'Engineering Pool', departmentIds: ['100'] }, 'admin');
        clusterStore.createPool({ id: 'design', name: 'Design Pool', departmentIds: ['200'] }, 'admin');
        clusterStore.setMachineMode('m-eng', 'cluster', 'admin');
        clusterStore.setMachinePool('m-eng', 'eng', 'admin');
        clusterStore.setMachineMode('m-design', 'cluster', 'admin');
        clusterStore.setMachinePool('m-design', 'design', 'admin');

        mockedAccounts.push(
            { id: 'alice', role: 'member', enabled: true },
            { id: 'bob', role: 'member', enabled: true },
        );
        mockedDepartments.push(
            { corpId: 'c1', deptId: '100', name: 'Engineering', parentId: '1' },
            { corpId: 'c1', deptId: '200', name: 'Design', parentId: '1' },
        );
        mockedBindings.push(
            { accountId: 'alice', corpId: 'c1', primaryDeptId: '100', leafDeptId: '100', leafDeptName: 'Engineering', topDeptId: '100', topDeptName: 'Engineering', deptPath: 'Engineering', deptAncestorIds: ['100'] },
            { accountId: 'bob', corpId: 'c1', primaryDeptId: '200', leafDeptId: '200', leafDeptName: 'Design', topDeptId: '200', topDeptName: 'Design', deptPath: 'Design', deptAncestorIds: ['200'] },
        );
        memberPolicyStore.set('alice', { clusterAccess: { enabled: true, engines: ['claude'], extraPoolIds: ['design'] } }, 'admin');

        // 1. Live overview enrichment separates primary memberCount from extraMemberCount.
        const enriched = await enrichClusterPoolOverviews(buildClusterPoolOverviews(), [], new Set());
        const engOv = enriched.find((p) => p.id === 'eng')!;
        const designOv = enriched.find((p) => p.id === 'design')!;
        expect(engOv.memberCount).toBe(1);
        expect(engOv.extraMemberCount).toBe(0);
        expect(designOv.memberCount).toBe(1);
        expect(designOv.extraMemberCount).toBe(1);

        // 2. Actual-slot usage rollup: Alice runs 100k on eng slot + 40k borrowed on design slot; Bob runs 60k on design slot.
        const mkUser = (id: string, poolId: string, poolName: string, extraPoolIds: string[] | undefined, tokens: number, aiBytes: number): TeamUserUsageRow => ({
            accountId: id,
            username: id,
            role: 'member',
            enabled: true,
            computePool: { id: poolId, name: poolName, isDefault: false, source: 'department', ...(extraPoolIds ? { extraPoolIds } : {}) },
            totals: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: tokens, requests: 10, sessions: 2 },
            engines: { claude: { tokens, requests: 10 } },
            channels: { yulor_web: { tokens, requests: 10 }, dingtalk_dm: { tokens: 0, requests: 0 }, dingtalk_group: { tokens: 0, requests: 0 } },
            models: [],
            hourlyActivity: [],
            frequency: { requestsPerHour: 1, peakRequestsPerHour: 1, requestsLastHour: 1 },
            memory: { activeSessions: 0, liveMemoryBytes: 0, peakMemoryBytes: 0 },
            traffic: { aiUpBytes: aiBytes, aiDownBytes: 0, aiTotalBytes: aiBytes, aiByProvider: {}, estimatedAiUpBytes: 0, estimatedAiDownBytes: 0, estimatedAiBytes: 0, effectiveAiUpBytes: aiBytes, effectiveAiDownBytes: 0, effectiveAiBytes: aiBytes, aiSource: 'measured', syncRxBytes: 0, syncTxBytes: 0, attachmentBytes: 0, rxBytes: aiBytes, txBytes: 0, totalBytes: aiBytes },
        });

        const users = [
            mkUser('alice', 'eng', 'Engineering Pool', ['design'], 140_000, 14_000),
            mkUser('bob', 'design', 'Design Pool', undefined, 60_000, 6_000),
        ];

        const execByPool = new Map<string, PoolSlotExecutionBucket>([
            ['eng', {
                totals: { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 100_000, requests: 7, sessions: 1 },
                sessionIds: new Set(['s-1']),
                engines: { claude: { tokens: 100_000, requests: 7 } },
                channels: { yulor_web: { tokens: 100_000, requests: 7 }, dingtalk_dm: { tokens: 0, requests: 0 }, dingtalk_group: { tokens: 0, requests: 0 } },
                models: new Map(),
                accountTokens: new Map([['alice', 100_000]]),
                borrowedTotals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, requests: 0, sessions: 0 },
                borrowedSessionIds: new Set(),
                borrowedByDept: new Map(),
                slots: new Map([['m-eng', {
                    machineId: 'm-eng',
                    machineName: 'Work-1',
                    slotLabel: 'Eng Card #1',
                    egressLabel: 'UK-Card-1',
                    totals: { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 100_000, requests: 7, sessions: 1 },
                    sessionIds: new Set(['s-1']),
                    engines: { claude: { tokens: 100_000, requests: 7 } },
                }]]),
            }],
            ['design', {
                totals: { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 100_000, requests: 13, sessions: 3 },
                sessionIds: new Set(['s-2', 's-3', 's-4']),
                engines: { claude: { tokens: 100_000, requests: 13 } },
                channels: { yulor_web: { tokens: 100_000, requests: 13 }, dingtalk_dm: { tokens: 0, requests: 0 }, dingtalk_group: { tokens: 0, requests: 0 } },
                models: new Map(),
                accountTokens: new Map([['bob', 60_000], ['alice', 40_000]]),
                borrowedTotals: { input: 40_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 40_000, requests: 3, sessions: 1 },
                borrowedSessionIds: new Set(['s-4']),
                borrowedByDept: new Map([['100\u0000100', {
                    deptId: '100',
                    deptName: 'Engineering',
                    topDeptId: '100',
                    topDeptName: 'Engineering',
                    tokens: 40_000,
                    requests: 3,
                    sessionIds: new Set(['s-4']),
                    accountIds: new Set(['alice']),
                }]]),
                slots: new Map([['m-design', {
                    machineId: 'm-design',
                    machineName: 'Work-2',
                    slotLabel: 'Design Card #2',
                    egressLabel: 'UK-Card-2',
                    totals: { input: 100_000, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 100_000, requests: 13, sessions: 3 },
                    sessionIds: new Set(['s-2', 's-3', 's-4']),
                    engines: { claude: { tokens: 100_000, requests: 13 } },
                }]]),
            }],
        ]);

        const rows = buildTeamComputePoolUsage(
            users,
            undefined,
            clusterStore.listPools(),
            clusterStore.listMachinePoolIds(),
            execByPool,
        );
        const engRow = rows.find((r) => r.poolId === 'eng')!;
        const designRow = rows.find((r) => r.poolId === 'design')!;

        // Zero double counting of members across pools.
        expect(rows.reduce((sum, r) => sum + r.memberCount, 0)).toBe(2);
        expect(engRow.memberCount).toBe(1);
        expect(engRow.extraMemberCount).toBe(0);
        expect(designRow.memberCount).toBe(1);
        expect(designRow.extraMemberCount).toBe(1);
        expect(designRow.extraAccountIds).toEqual(['alice']);

        // Exact slot execution token attribution (100k each = 50% each).
        expect(engRow.totals.totalTokens).toBe(100_000);
        expect(designRow.totals.totalTokens).toBe(100_000);
        expect(engRow.sharePct).toBe(50);
        expect(designRow.sharePct).toBe(50);

        // Proportional AI traffic split reconciles 100% (10k + 10k = 20k).
        expect(engRow.aiTrafficBytes).toBe(10_000);
        expect(designRow.aiTrafficBytes).toBe(10_000);

        // Borrowed breakdown on Design pool shows Engineering borrowed 40k (40%).
        expect(designRow.borrowed?.totals.totalTokens).toBe(40_000);
        expect(designRow.borrowed?.sharePct).toBe(40);
        expect(designRow.borrowed?.byDepartment).toEqual([
            {
                deptId: '100',
                deptName: 'Engineering',
                topDeptId: '100',
                topDeptName: 'Engineering',
                tokens: 40_000,
                requests: 3,
                sessions: 1,
                accountCount: 1,
            },
        ]);
        expect(designRow.slots?.[0]).toMatchObject({
            machineId: 'm-design',
            slotLabel: 'Design Card #2',
            egressLabel: 'UK-Card-2',
            totals: { totalTokens: 100_000, requests: 13, sessions: 3 },
        });
    });
});
