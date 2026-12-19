import { describe, expect, it } from 'vitest';
import {
    CLUSTER_POOL_DEPARTMENT_LIMIT,
    clusterPoolLabel,
    countPoolMachines,
    departmentPoolOwner,
    normalizeClusterPools,
    readClusterPoolId,
    resolveClusterPoolLabel,
    sameDepartmentIds,
    toggleClusterPoolDepartment,
    validateClusterPoolName,
} from './clusterPools';
import { normalizeClusterOverview } from './clusterOverview';

const RAW = [
    { id: 'design', name: ' Design ', departmentIds: ['20', 21, '20', ''], machineIds: ['m1', 'm2'] },
    { id: 'default', name: '通用算力池', isDefault: true, departmentIds: ['99'] },
    { id: 'Bad Id', name: 'x' },
    { id: 'design', name: 'duplicate' },
    { id: 'eng', name: '', departmentIds: ['30'], machineCount: 3 },
    null,
];

describe('compute pools', () => {
    it('reads the pool list defensively with the default pool first', () => {
        const pools = normalizeClusterPools(RAW);
        expect(pools).toEqual([
            { id: 'default', name: '通用算力池', isDefault: true, departmentIds: [], machineCount: null },
            { id: 'design', name: 'Design', isDefault: false, departmentIds: ['20', '21'], machineCount: 2, machineIds: ['m1', 'm2'] },
            { id: 'eng', name: 'eng', isDefault: false, departmentIds: ['30'], machineCount: 3 },
        ]);
        expect(normalizeClusterPools(undefined)).toEqual([]);
        expect(normalizeClusterPools([])).toEqual([]);
        expect(normalizeClusterPools([{ id: 'eng', name: 'Eng' }])[0]).toMatchObject({ id: 'default', isDefault: true });
        expect(readClusterPoolId('a_b-1')).toBe('a_b-1');
        expect(readClusterPoolId('-a')).toBeNull();
        expect(readClusterPoolId('a'.repeat(49))).toBeNull();
    });

    it('keeps the live pool fields it understands, clamps bad figures and invents none for older servers', () => {
        const [, design, legacy] = normalizeClusterPools([
            { id: 'default', name: 'x' },
            {
                id: 'design', name: 'Design', departmentIds: ['20'], allowFallbackToDefault: true, onlineNodeCount: 1, activeRuns: 4,
                memberCount: 9, activeBreakerCount: 1, health: 'degraded',
                departmentNames: [{ deptId: '20', name: 'Design', path: 'Product / Design' }, { deptId: '21' }, null],
                engines: {
                    claude: { readyNodes: 1, distinctSubscriptionPools: 2, egressLabels: ['A', 'A', 3], avgFiveHourRemainingPct: 140, avgSevenDayRemainingPct: null, minFiveHourRemainingPct: -4, trippedNodes: 1 },
                    unknown: { readyNodes: 5 },
                },
                hardware: { avgMemoryAvailablePct: 40, avgCpuUsagePct: 'x', tightNodes: 1 },
            },
            { id: 'legacy', name: 'Legacy', health: 'weird', memberCount: 'many', engines: null },
        ]);
        expect(design).toMatchObject({ allowFallbackToDefault: true, onlineNodeCount: 1, activeRuns: 4, memberCount: 9, activeBreakerCount: 1, health: 'degraded' });
        expect(design.departmentNames).toEqual([{ deptId: '20', name: 'Design', path: 'Product / Design' }, { deptId: '21', name: '21', path: '21' }]);
        expect(design.engines).toEqual({
            claude: {
                readyNodes: 1, distinctSubscriptionPools: 2, egressLabels: ['A'], avgFiveHourRemainingPct: 100, avgSevenDayRemainingPct: null,
                minFiveHourRemainingPct: 0, minSevenDayRemainingPct: null, trippedNodes: 1,
            },
        });
        expect(design.hardware).toEqual({ avgMemoryAvailablePct: 40, avgCpuUsagePct: null, tightNodes: 1, busyNodes: 0 });
        expect(Object.keys(legacy).sort()).toEqual(['departmentIds', 'id', 'isDefault', 'machineCount', 'name']);
    });

    it('shows the default pool under a localized label and keeps unknown ids visible', () => {
        const pools = normalizeClusterPools(RAW);
        expect(clusterPoolLabel(pools[0], 'Default pool')).toBe('Default pool');
        expect(clusterPoolLabel(pools[1], 'Default pool')).toBe('Design');
        expect(resolveClusterPoolLabel(pools, null, 'Default pool')).toBe('Default pool');
        expect(resolveClusterPoolLabel(pools, 'eng', 'Default pool')).toBe('eng');
        expect(resolveClusterPoolLabel(pools, 'gone', 'Default pool')).toBe('gone');
    });

    it('validates names against the other custom pools', () => {
        const pools = normalizeClusterPools(RAW);
        expect(validateClusterPoolName('   ', pools)).toBe('empty');
        expect(validateClusterPoolName('x'.repeat(49), pools)).toBe('too_long');
        expect(validateClusterPoolName('design', pools)).toBe('duplicate');
        expect(validateClusterPoolName('Design', pools, 'design')).toBeNull();
        expect(validateClusterPoolName('Research', pools)).toBeNull();
    });

    it('lets a department bind to at most one custom pool', () => {
        const pools = normalizeClusterPools(RAW);
        expect(departmentPoolOwner(pools, '20')?.id).toBe('design');
        expect(departmentPoolOwner(pools, '20', 'design')).toBeNull();
        expect(departmentPoolOwner(pools, '99')).toBeNull();
        expect(toggleClusterPoolDepartment(['30'], '20', pools, 'eng')).toEqual(['30']);
        expect(toggleClusterPoolDepartment(['30'], '40', pools, 'eng')).toEqual(['30', '40']);
        expect(toggleClusterPoolDepartment(['30', '40'], '30', pools, 'eng')).toEqual(['40']);
        const full = Array.from({ length: CLUSTER_POOL_DEPARTMENT_LIMIT }, (_, i) => `d${i}`);
        expect(toggleClusterPoolDepartment(full, 'extra', pools, 'eng')).toHaveLength(CLUSTER_POOL_DEPARTMENT_LIMIT);
        expect(sameDepartmentIds(['1', '2'], ['2', '1'])).toBe(true);
        expect(sameDepartmentIds(['1'], ['1', '2'])).toBe(false);
    });

    it('reads pools, per-host pool ids and the member pool from the cluster overview', () => {
        const admin = normalizeClusterOverview({
            nodes: [
                { machineId: 'm1', clusterMode: 'cluster', poolId: 'design' },
                { machineId: 'm2', clusterMode: 'cluster' },
                { machineId: 'm3', clusterMode: 'cluster', poolId: 'NOT VALID' },
            ],
            pools: RAW,
        });
        expect(admin.nodes.map((node) => node.poolId)).toEqual(['design', 'default', 'default']);
        expect(admin.pools.map((pool) => pool.id)).toEqual(['default', 'design', 'eng']);
        expect(admin.memberPool).toBeNull();
        expect(countPoolMachines(admin.pools[0], admin.nodes)).toBe(2);
        expect(countPoolMachines(admin.pools[1], admin.nodes)).toBe(2);

        const member = normalizeClusterOverview({ role: 'member', pool: { id: 'design', name: 'Design' } });
        expect(member.memberPool).toEqual({ id: 'design', name: 'Design' });
        expect(member.pools).toEqual([]);
        expect(normalizeClusterOverview({ pool: { id: 'bad id' } }).memberPool).toBeNull();
    });
});
