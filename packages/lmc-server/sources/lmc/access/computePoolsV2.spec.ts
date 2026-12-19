import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@/storage/db', () => ({
    db: {
        account: { findUnique: vi.fn(), findMany: vi.fn() },
        lmcDeviceRun: { findFirst: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
        session: { findUnique: vi.fn(), findMany: vi.fn() },
        machine: { findUnique: vi.fn(), findMany: vi.fn() },
        lmcDingtalkBinding: { findMany: vi.fn() },
        lmcDingtalkDepartment: { findMany: vi.fn() },
    },
}));

import { clusterStore, DEFAULT_CLUSTER_POOL_ID } from './clusterStore';
import {
    isMachineInAccountPool,
    poolAllowsFallbackToDefault,
    resolvePoolAttributionFromDepartment,
} from './clusterPools';
import { enrichClusterPoolOverviews, buildClusterPoolOverviews } from './clusterRoutes';
import { createDingtalkClient } from './dingtalk/client';
import { syncAllDingtalkDepartments, type DepartmentRow, type DepartmentStore } from './dingtalk/departments';
import { buildTeamComputePoolUsage, type TeamUserUsageRow } from '@/app/api/usageAnalytics';
import type { ClusterNode } from './clusterRuntime';

describe('Multi-department compute pools v2.10.72', () => {
    let dir: string;
    const prevDataDir = process.env.DATA_DIR;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'yulor-pools-v2-'));
        process.env.DATA_DIR = dir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(dir, { recursive: true, force: true });
    });

    it('stores per-pool allowFallbackToDefault (default false) and enforces strict vs fallback authorization', () => {
        const strictPool = clusterStore.createPool({ id: 'dept-a', name: 'Dept A Pool', departmentIds: ['100'] }, 'admin-1');
        expect(strictPool.allowFallbackToDefault).toBe(false);
        expect(poolAllowsFallbackToDefault('dept-a')).toBe(false);
        expect(poolAllowsFallbackToDefault(DEFAULT_CLUSTER_POOL_ID)).toBe(false);
        expect(poolAllowsFallbackToDefault(null)).toBe(false);

        clusterStore.setMachineMode('m-default', 'cluster', 'admin-1');
        clusterStore.setMachineMode('m-a', 'cluster', 'admin-1');
        clusterStore.setMachinePool('m-a', 'dept-a', 'admin-1');
        clusterStore.setMachineMode('m-b', 'cluster', 'admin-1');
        const poolB = clusterStore.createPool({ id: 'dept-b', name: 'Dept B Pool', departmentIds: ['200'], allowFallbackToDefault: true }, 'admin-1');
        expect(poolB.allowFallbackToDefault).toBe(true);
        clusterStore.setMachinePool('m-b', 'dept-b', 'admin-1');

        // Strict pool never falls back to default, even with allowFallback: true.
        expect(isMachineInAccountPool('m-a', 'dept-a')).toBe(true);
        expect(isMachineInAccountPool('m-default', 'dept-a')).toBe(false);
        expect(isMachineInAccountPool('m-default', 'dept-a', { allowFallback: true })).toBe(false);
        expect(isMachineInAccountPool('m-b', 'dept-a', { allowFallback: true })).toBe(false);

        // Pool B allows fallback ONLY to `default` when allowFallback: true, NEVER to another custom pool.
        expect(isMachineInAccountPool('m-b', 'dept-b')).toBe(true);
        expect(isMachineInAccountPool('m-default', 'dept-b')).toBe(false);
        expect(isMachineInAccountPool('m-default', 'dept-b', { allowFallback: true })).toBe(true);
        expect(isMachineInAccountPool('m-a', 'dept-b', { allowFallback: true })).toBe(false);

        // Toggling allowFallbackToDefault via updatePool updates immediately.
        const updated = clusterStore.updatePool('dept-a', { allowFallbackToDefault: true }, 'admin-1');
        expect(updated.allowFallbackToDefault).toBe(true);
        expect(isMachineInAccountPool('m-default', 'dept-a', { allowFallback: true })).toBe(true);

        const reverted = clusterStore.updatePool('dept-a', { allowFallbackToDefault: false }, 'admin-1');
        expect(reverted.allowFallbackToDefault).toBe(false);
        expect(isMachineInAccountPool('m-default', 'dept-a', { allowFallback: true })).toBe(false);
    });

    it('resolves pool attribution source accurately across admin, override, department, and default', () => {
        clusterStore.createPool({ id: 'dept-eng', name: 'Engineering Pool', departmentIds: ['100'] }, 'admin-1');
        const deptIndex = clusterStore.departmentPoolIndex();
        const engDept = {
            primaryDeptId: '110',
            topDeptId: '100',
            topDeptName: 'Engineering',
            leafDeptId: '110',
            leafDeptName: 'Platform',
            deptPath: 'Engineering / Platform',
            ancestorIds: ['110', '100'],
        };

        expect(resolvePoolAttributionFromDepartment('u-eng', 'member', engDept, deptIndex)).toEqual({
            poolId: 'dept-eng',
            source: 'department',
        });
        expect(resolvePoolAttributionFromDepartment('u-other', 'member', null, deptIndex)).toEqual({
            poolId: DEFAULT_CLUSTER_POOL_ID,
            source: 'default',
        });
        expect(resolvePoolAttributionFromDepartment('u-admin', 'admin', null, deptIndex)).toEqual({
            poolId: DEFAULT_CLUSTER_POOL_ID,
            source: 'admin',
        });
        expect(resolvePoolAttributionFromDepartment('u-admin-dept', 'admin', engDept, deptIndex)).toEqual({
            poolId: 'dept-eng',
            source: 'department',
        });
    });

    it('enriches compute-pool overviews with deduplicated subscription slots, quota, hardware, breakers and health', async () => {
        clusterStore.createPool({ id: 'dept-a', name: 'Dept A Pool', departmentIds: ['100'] }, 'admin-1');
        clusterStore.createPool({ id: 'dept-empty', name: 'Empty Pool', departmentIds: [] }, 'admin-1');
        clusterStore.setMachineMode('m-1', 'cluster', 'admin-1');
        clusterStore.setMachineMode('m-2', 'cluster', 'admin-1');
        clusterStore.setMachineMode('m-3', 'cluster', 'admin-1');
        clusterStore.setMachinePool('m-1', 'dept-a', 'admin-1');
        clusterStore.setMachinePool('m-2', 'dept-a', 'admin-1');
        clusterStore.setMachinePool('m-3', 'dept-a', 'admin-1');

        const nodes: ClusterNode[] = [
            {
                machineId: 'm-1',
                ownerId: 'admin-1',
                name: 'Node 1',
                platform: 'linux',
                active: true,
                lastActiveAt: Date.now(),
                cliAvailability: { claude: true, codex: true, agy: true },
                modelCatalogs: {},
                memory: { totalBytes: 32 * 1024 ** 3, availableBytes: 24 * 1024 ** 3 },
                cpu: { cores: 12, usagePct: 20 },
                pools: {
                    agy: { poolId: 'sub-card-1', fiveHourRemainingPct: 80, sevenDayRemainingPct: 70 },
                    claude: { poolId: 'claude-1', fiveHourRemainingPct: 60, sevenDayRemainingPct: 50 },
                },
                egress: { overall: 'ok', label: 'Card-1', engines: { agy: { status: 'ok', label: 'Card-1' } } },
                activeRuns: 3,
                clusterPoolId: 'dept-a',
            },
            {
                machineId: 'm-2',
                ownerId: 'admin-1',
                name: 'Node 2',
                platform: 'linux',
                active: true,
                lastActiveAt: Date.now(),
                cliAvailability: { claude: true, codex: false, agy: true },
                modelCatalogs: {},
                memory: { totalBytes: 32 * 1024 ** 3, availableBytes: 16 * 1024 ** 3 },
                cpu: { cores: 12, usagePct: 40 },
                pools: {
                    // Distinct subscription card for agy; shared card for claude!
                    agy: { poolId: 'sub-card-2', fiveHourRemainingPct: 40, sevenDayRemainingPct: 90 },
                    claude: { poolId: 'claude-1', fiveHourRemainingPct: 60, sevenDayRemainingPct: 50 },
                },
                egress: { overall: 'ok', label: 'Card-2', engines: { agy: { status: 'ok', label: 'Card-2' } } },
                activeRuns: 2,
                clusterPoolId: 'dept-a',
            },
            {
                machineId: 'm-3',
                ownerId: 'admin-1',
                name: 'Node 3',
                platform: 'linux',
                active: false,
                lastActiveAt: Date.now() - 600_000,
                cliAvailability: { claude: true, agy: true },
                modelCatalogs: {},
                pools: {},
                activeRuns: 0,
                clusterPoolId: 'dept-a',
            },
        ];

        const enriched = await enrichClusterPoolOverviews(buildClusterPoolOverviews(), nodes, new Set(['engine:m-2:agy']));
        const deptA = enriched.find((p) => p.id === 'dept-a')!;
        expect(deptA.onlineNodeCount).toBe(2);
        expect(deptA.clusterMachineCount).toBe(3);
        expect(deptA.activeRuns).toBe(5);
        expect(deptA.activeBreakerCount).toBe(1);
        expect(deptA.health).toBe('degraded');
        // Agy has 2 distinct subscription cards (80% & 40% -> avg 60%, min 40%); m-2 tripped -> readyNodes 1
        expect(deptA.engines?.agy?.distinctSubscriptionPools).toBe(2);
        expect(deptA.engines?.agy?.readyNodes).toBe(1);
        expect(deptA.engines?.agy?.trippedNodes).toBe(1);
        expect(deptA.engines?.agy?.avgFiveHourRemainingPct).toBe(60);
        expect(deptA.engines?.agy?.minFiveHourRemainingPct).toBe(40);
        expect(deptA.engines?.agy?.avgSevenDayRemainingPct).toBe(80);
        expect(deptA.engines?.agy?.egressLabels).toEqual(['Card-1', 'Card-2']);
        // Claude shares 1 subscription card across 2 nodes -> distinctSubscriptionPools = 1
        expect(deptA.engines?.claude?.distinctSubscriptionPools).toBe(1);
        expect(deptA.engines?.claude?.readyNodes).toBe(2);
        expect(deptA.hardware?.avgMemoryAvailablePct).toBe(62.5);
        expect(deptA.hardware?.avgCpuUsagePct).toBe(30);

        const emptyPool = enriched.find((p) => p.id === 'dept-empty')!;
        expect(emptyPool.health).toBe('empty');
    });

    it('walks DingTalk department tree via listSubDepartments safely without wiping on partial failures', async () => {
        const upserted: DepartmentRow[] = [];
        const store: DepartmentStore = {
            async upsertDepartments(rows) { upserted.push(...rows); },
            async saveBindingDepartment() {},
            async listBindingDepartments() { return []; },
            async listDepartments() { return upserted; },
        };

        const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
            if (url.includes('/v1.0/oauth2/accessToken')) {
                return { status: 200, ok: true, json: async () => ({ accessToken: 'tok-1', expireIn: 7200 }) };
            }
            if (url.includes('/topapi/v2/department/listsub')) {
                const body = JSON.parse(init?.body ?? '{}');
                if (body.dept_id === 1) {
                    return {
                        status: 200,
                        ok: true,
                        json: async () => ({
                            errcode: 0,
                            result: [
                                { dept_id: 100, name: 'Product', parent_id: 1 },
                                { dept_id: 200, name: 'Design', parent_id: 1 },
                            ],
                        }),
                    };
                }
                if (body.dept_id === 100) {
                    return {
                        status: 200,
                        ok: true,
                        json: async () => ({
                            errcode: 0,
                            result: [
                                { dept_id: 110, name: 'AI Platform', parent_id: 100 },
                                // Cycle attempt back to 100 must be ignored safely
                                { dept_id: 100, name: 'Product', parent_id: 1 },
                            ],
                        }),
                    };
                }
                if (body.dept_id === 200) {
                    // Simulate transient error on one branch
                    return { status: 500, ok: false, json: async () => ({}) };
                }
                return { status: 200, ok: true, json: async () => ({ errcode: 0, result: [] }) };
            }
            return { status: 404, ok: false, json: async () => ({}) };
        });

        const client = createDingtalkClient({
            credentials: { appKey: 'k', appSecret: 's', corpId: 'corp-1' },
            fetch: fetchMock as any,
        });

        const res = await syncAllDingtalkDepartments({ client, store, corpId: 'corp-1' });
        expect(res.syncedCount).toBe(3);
        expect(res.complete).toBe(false);
        expect(res.truncated).toBe(false);
        expect(upserted.map((r) => `${r.deptId}:${r.name}:${r.parentId}`)).toEqual([
            '100:Product:1',
            '200:Design:1',
            '110:AI Platform:100',
        ]);
    });

    it('aggregates team usage accurately by compute pool while preserving 0-usage pools', () => {
        const pools = [
            { id: DEFAULT_CLUSTER_POOL_ID, name: '通用算力池', isDefault: true, departmentIds: [], allowFallbackToDefault: false, updatedAt: null },
            { id: 'pool-a', name: 'Dept A Pool', isDefault: false, departmentIds: ['100'], allowFallbackToDefault: true, updatedAt: '2026-12-19T00:00:00Z' },
            { id: 'pool-idle', name: 'Idle Pool', isDefault: false, departmentIds: ['300'], allowFallbackToDefault: false, updatedAt: '2026-12-19T00:00:00Z' },
        ];
        const makeUser = (id: string, poolId: string, poolName: string, tokens: number): TeamUserUsageRow => ({
            accountId: id,
            username: id,
            computePool: { id: poolId, name: poolName, isDefault: poolId === DEFAULT_CLUSTER_POOL_ID, source: 'department' },
            role: 'member',
            enabled: true,
            totals: { input: tokens * 0.6, output: tokens * 0.4, cacheRead: 0, cacheWrite: 0, totalTokens: tokens, requests: tokens > 0 ? 10 : 0, sessions: tokens > 0 ? 2 : 0 },
            engines: tokens > 0 ? { agy: { tokens, requests: 10 } } : {},
            channels: {
                yulor_web: { tokens, requests: tokens > 0 ? 10 : 0 },
                dingtalk_dm: { tokens: 0, requests: 0 },
                dingtalk_group: { tokens: 0, requests: 0 },
            },
            models: tokens > 0 ? [{ model: 'gemini-4-neon', engine: 'agy', tokens, requests: 10 }] : [],
            hourlyActivity: [],
            frequency: { requestsPerHour: 1, peakRequestsPerHour: 2, requestsLastHour: 0 },
            memory: { activeSessions: 0, liveMemoryBytes: 0, peakMemoryBytes: 0 },
            traffic: {
                aiUpBytes: 1000, aiDownBytes: 2000, aiTotalBytes: 3000, aiByProvider: {},
                estimatedAiUpBytes: 0, estimatedAiDownBytes: 0, estimatedAiBytes: 0,
                effectiveAiUpBytes: 1000, effectiveAiDownBytes: 2000, effectiveAiBytes: 3000,
                aiSource: 'measured', syncRxBytes: 0, syncTxBytes: 0, attachmentBytes: 0,
                rxBytes: 1000, txBytes: 2000, totalBytes: 3000,
            },
        });

        const rows = buildTeamComputePoolUsage(
            [
                makeUser('u1', 'pool-a', 'Dept A Pool', 750),
                makeUser('u2', 'pool-a', 'Dept A Pool', 0),
                makeUser('u3', DEFAULT_CLUSTER_POOL_ID, '通用算力池', 250),
            ],
            undefined,
            pools,
            { 'm-1': 'pool-a', 'm-2': 'pool-a', 'm-3': DEFAULT_CLUSTER_POOL_ID },
        );

        expect(rows).toHaveLength(3);
        expect(rows[0].poolId).toBe('pool-a');
        expect(rows[0].memberCount).toBe(2);
        expect(rows[0].activeMemberCount).toBe(1);
        expect(rows[0].machineCount).toBe(2);
        expect(rows[0].totals.totalTokens).toBe(750);
        expect(rows[0].sharePct).toBe(75);
        expect(rows[0].allowFallbackToDefault).toBe(true);

        expect(rows[1].poolId).toBe(DEFAULT_CLUSTER_POOL_ID);
        expect(rows[1].totals.totalTokens).toBe(250);
        expect(rows[1].sharePct).toBe(25);

        expect(rows[2].poolId).toBe('pool-idle');
        expect(rows[2].memberCount).toBe(0);
        expect(rows[2].totals.totalTokens).toBe(0);
        expect(rows[2].sharePct).toBe(0);

        expect(rows.reduce((s, r) => s + r.sharePct, 0)).toBe(100);
    });
});
