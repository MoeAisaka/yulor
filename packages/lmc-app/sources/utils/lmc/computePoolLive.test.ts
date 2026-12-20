import { describe, expect, it } from 'vitest';
import type { TeamComputePoolUsageRow, TeamUserUsageRow } from '@/sync/apiUsage';
import { normalizeClusterOverview } from './clusterOverview';
import {
    buildMachinePoolMap,
    groupByPool,
    isNodeEngineReady,
    loadTone,
    localizePools,
    nodeBreakers,
    poolBreakers,
    poolNodes,
    quotaRemainingTone,
    resolvePoolHealth,
    shortFingerprint,
    slotDriftIssues,
    summarizePoolFleet,
} from './computePoolLive';
import { buildPoolMemberCsv, buildPoolSummaryCsv, departmentNameIndex, poolCsvFilename, resolvePoolRows } from './poolUsage';

const view = normalizeClusterOverview({
    nodes: [
        { machineId: 'a', name: 'A', clusterMode: 'cluster', poolId: 'design', active: true, activeRuns: 2, cliAvailability: { claude: true, codex: true }, pools: { claude: { poolId: 'sub1' } }, concurrencyLimits: { machineTotalLimit: 6 }, cpu: { usagePct: 91 }, memory: { totalBytes: 100, availableBytes: 25 }, platform: 'linux', poolName: 'Design' },
        { machineId: 'b', name: 'B', clusterMode: 'cluster', active: true, activeRuns: 1, cliAvailability: { claude: true }, pools: { claude: { poolId: 'sub1' } } },
        { machineId: 'c', name: 'C', clusterMode: 'cluster', poolId: 'design', active: false, cliAvailability: { claude: true } },
    ],
    breakers: [{ key: 'pool:claude:sub1', reason: 'quota_exhausted' }, { key: 'machine:c' }, { key: 'engine:a:codex' }],
    pools: [
        { id: 'default', name: 'server name', machineIds: ['b'] },
        { id: 'design', name: 'Design', machineIds: ['a', 'c', 'pinned'] },
        { id: 'idle', name: 'Idle', machineIds: [] },
    ],
});

describe('compute pool live rules', () => {
    it('reads host figures from the overview', () => {
        expect(view.nodes[0]).toMatchObject({ platform: 'linux', poolName: 'Design', sessionCap: 6, cpuUsagePct: 91, memoryUsedPct: 75, subscriptions: { claude: 'sub1' } });
        expect(view.nodes[1]).not.toHaveProperty('cpuUsagePct');
    });

    it('colours quota at 45 and 20 percent, and load the other way round', () => {
        expect([100, 45, 44.9, 20, 19.9, 0, null].map(quotaRemainingTone)).toEqual(['success', 'success', 'warning', 'warning', 'danger', 'danger', 'neutral']);
        expect([10, 75, 88, undefined].map(loadTone)).toEqual(['success', 'warning', 'danger', 'neutral']);
    });

    it('attributes shared-subscription breakers to every host using it but counts each once', () => {
        expect(nodeBreakers(view.nodes[1], view.breakers).map((b) => b.key)).toEqual(['pool:claude:sub1']);
        const design = poolNodes(view.nodes, 'design');
        expect(poolBreakers(design, view.breakers).map((b) => b.key)).toEqual(['pool:claude:sub1', 'machine:c', 'engine:a:codex']);
        expect(isNodeEngineReady(view.nodes[0], 'claude', view.breakers)).toBe(false);
        expect(isNodeEngineReady(view.nodes[0], 'claude', [])).toBe(true);
        expect(isNodeEngineReady(view.nodes[2], 'claude', [])).toBe(false);
    });

    it('names every drift of a locked slot and keeps blocked engines out of the ready ones', () => {
        const [node] = normalizeClusterOverview({
            nodes: [{
                machineId: 'a', clusterMode: 'cluster', active: true, cliAvailability: { claude: true, codex: true },
                slotBinding: {
                    locked: true, enforceDriftGuard: true, currentEgressId: 'eg2', lockedEgressId: 'eg1', lockedEgressName: 'Egress A', egressDrift: 'mismatch', driftStatus: 'blocked', blockedEngines: ['claude'],
                    engineDrifts: {
                        claude: { expectedPoolId: 'abcdef0123456789', actualPoolId: 's2', status: 'mismatch', crossEgressCollision: true, collisionHosts: ['B'] },
                        codex: { expectedPoolId: 's3', status: 'missing' },
                    },
                },
            }],
        }).nodes;
        expect(slotDriftIssues(node.slotBinding!)).toEqual(expect.arrayContaining([
            { kind: 'egress_mismatch', expected: 'Egress A', actual: 'eg2' },
            { kind: 'account_mismatch', engine: 'claude', expected: 'abcdef…6789', actual: 's2' },
            { kind: 'collision', engine: 'claude', hosts: ['B'] },
            { kind: 'account_missing', engine: 'codex', expected: 's3' },
        ]));
        expect(slotDriftIssues(node.slotBinding!)).toHaveLength(4);
        expect(slotDriftIssues({ ...node.slotBinding!, egressDrift: 'unbound', engineDrifts: {} })).toEqual([{ kind: 'egress_unbound', expected: 'Egress A' }]);
        expect(slotDriftIssues({ ...node.slotBinding!, egressDrift: 'ok', engineDrifts: {} })).toEqual([]);
        expect([isNodeEngineReady(node, 'claude', []), isNodeEngineReady(node, 'codex', [])]).toEqual([false, true]);
        expect(shortFingerprint('main-1')).toBe('main-1');
    });

    it('derives health only when the server sent none', () => {
        const [, design] = view.pools;
        const nodes = poolNodes(view.nodes, 'design');
        expect(resolvePoolHealth(design, nodes, [])).toBe('degraded');
        expect(resolvePoolHealth(design, [nodes[0]], [])).toBe('healthy');
        expect(resolvePoolHealth(design, [nodes[1]], [])).toBe('offline');
        expect(resolvePoolHealth(design, [], [])).toBe('empty');
        expect(resolvePoolHealth({ ...design, health: 'healthy' }, [], [])).toBe('healthy');
    });

    it('counts a subscription shared by two pools as one slot in the fleet totals', () => {
        // sub1 (claude, hosts a and b) and host a's own codex login.
        expect(summarizePoolFleet(view)).toEqual({ pools: 3, online: 2, total: 3, slots: 2, activeRuns: 3, breakers: 3 });
    });

    it('lets the live overview override stale pool ids cached with usage records', () => {
        const map = buildMachinePoolMap(view, { b: { poolId: 'design', poolName: 'Design' }, gone: { poolId: 'design', poolName: 'Design' } });
        expect(map.b.poolId).toBe('default');
        expect(map.gone.poolId).toBe('default');
        expect(map.pinned).toEqual({ poolId: 'design', poolName: 'Design' });
        expect(buildMachinePoolMap(null, { b: { poolId: 'x', poolName: 'X' } })).toEqual({ b: { poolId: 'x', poolName: 'X' } });
    });

    it('groups rows in pool order and keeps unknown pools visible', () => {
        const pools = localizePools(view.pools, 'Default pool');
        expect(pools[0].name).toBe('Default pool');
        const groups = groupByPool(['a:design', 'b:', 'c:ghost'], pools, (row) => row.split(':')[1] || undefined);
        expect(groups.map((g) => [g.pool.name, g.rows])).toEqual([['Default pool', ['b:']], ['Design', ['a:design']], ['ghost', ['c:ghost']]]);
    });
});

describe('compute pool usage exports', () => {
    const totals = (totalTokens: number) => ({ input: totalTokens, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens, requests: 1, sessions: 1 });
    const user = (accountId: string, tokens: number, pool: string) => ({
        accountId, username: accountId, role: 'member', enabled: true, totals: totals(tokens), engines: {}, models: [],
        traffic: { totalBytes: 10 }, computePool: { id: pool, name: pool, isDefault: pool === 'default', source: 'department' },
        department: { topDeptId: '1', topDeptName: 'Product', leafDeptId: '20', leafDeptName: 'Design', deptPath: 'Product / Design', ancestorIds: ['20', '1'], primaryDeptId: '20' },
    }) as unknown as TeamUserUsageRow;
    const users = [user('u1', 10, 'default'), user('u2', 60, 'design'), user('u3', 30, 'design')];
    const row = (poolId: string, name: string, tokens: number, accountIds: string[]): TeamComputePoolUsageRow => ({
        poolId, poolName: name, isDefault: poolId === 'default', allowFallbackToDefault: false, departmentIds: poolId === 'default' ? [] : ['20', '99'],
        machineCount: 2, memberCount: accountIds.length, activeMemberCount: accountIds.length, totals: totals(tokens), engines: { claude: { tokens, requests: 1 } },
        models: [], aiTrafficBytes: 10, sharePct: tokens, accountIds,
    });
    const rows = resolvePoolRows([row('design', '=cmd()', 90, ['u2', 'u3']), row('default', 'server name', 10, ['u1'])], 'Default pool');
    const labels = new Proxy({}, { get: (_, key) => String(key) }) as any;
    const lines = (csv: string) => csv.replace('\uFEFF', '').trim().split('\r\n').map((line) => line.split(','));

    it('summarizes pools with a total line, named departments and no executable cells', () => {
        const names = departmentNameIndex(users, { '99': 'Labs' });
        const out = lines(buildPoolSummaryCsv(rows, labels, names));
        expect(out[1].slice(0, 5)).toEqual(["'=cmd()", 'Product / Design | Labs', '2', '2', '2']);
        expect(out[2][0]).toBe('Default pool');
        expect(out[3].slice(0, 6)).toEqual(['total', '', '4', '3', '3', '100']);
        expect(out[3].at(-2)).toBe('100.0');
    });

    it('fills gaps in borrowed and slot figures without inventing them for older servers', () => {
        const base = row('design', 'Design', 90, ['u2']);
        const [full, old] = resolvePoolRows([
            { ...base, extraMemberCount: 1, extraAccountIds: ['u1'], borrowed: { totals: { totalTokens: 9 }, sharePct: 10 } as any, slots: [{ machineId: 'm', machineName: 'M', totals: { totalTokens: 5 } } as any] },
            base,
        ], 'Default pool');
        expect(full.borrowed).toMatchObject({ totals: { totalTokens: 9, requests: 0 }, sharePct: 10, byDepartment: [] });
        expect(full.slots?.[0]).toMatchObject({ totals: { totalTokens: 5, sessions: 0 }, engines: {} });
        for (const key of ['borrowed', 'slots', 'extraAccountIds', 'extraMemberCount']) expect(old).not.toHaveProperty(key);
    });

    it('lists every member once under their pool, heaviest first', () => {
        const out = lines(buildPoolMemberCsv(rows, users, labels, { defaultLabel: 'Default pool', displayName: (u) => u.username, roleLabel: (r) => r }));
        expect(out.slice(1).map((line) => [line[0], line[2]])).toEqual([["'=cmd()", 'u2'], ["'=cmd()", 'u3'], ['Default pool', 'u1']]);
        expect(poolCsvFilename('summary', { start: new Date(2026, 11, 1).getTime(), end: new Date(2026, 11, 18).getTime() })).toBe('yulor-pool-summary-20261201-20261217.csv');
    });
});
