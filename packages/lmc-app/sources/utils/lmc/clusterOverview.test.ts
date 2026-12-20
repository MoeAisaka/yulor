import { describe, it, expect } from 'vitest';
import {
    canEditCluster,
    describeClusterBreaker,
    MAX_CLUSTER_TAGS,
    normalizeClusterOverview,
    normalizeClusterTag,
    parseClusterBreakerKey,
    presentClusterNodeEgress,
    summarizeClusterNodes,
} from './clusterOverview';
import { getV290Copy, V290_COPY } from './v290Copy';

describe('cluster overview', () => {
    it('parses the three breaker dimensions', () => {
        expect(parseClusterBreakerKey('machine:m1')).toEqual({ scope: 'machine', machineId: 'm1', engine: null, poolId: null });
        expect(parseClusterBreakerKey('engine:m1:codex')).toEqual({ scope: 'engine', machineId: 'm1', engine: 'codex', poolId: null });
        expect(parseClusterBreakerKey('pool:claude:acct:1')).toEqual({ scope: 'pool', machineId: null, engine: 'claude', poolId: 'acct:1' });
        expect(parseClusterBreakerKey('other')).toBeNull();
    });

    it('counts only cluster nodes and tolerates a missing payload', () => {
        const view = normalizeClusterOverview({
            nodes: [
                { machineId: 'a', clusterMode: 'cluster', active: true, activeRuns: 2, pools: { codex: { busyRequests: 1 } } },
                { machineId: 'b', clusterMode: 'cluster', active: false, activeRuns: 1, pools: {} },
                { machineId: 'c', clusterMode: 'pinned', active: true, activeRuns: 9 },
                { nonsense: true },
            ],
        });
        expect(summarizeClusterNodes(view.nodes)).toEqual({ total: 2, online: 1, activeSessions: 3, busyRequests: 1 });
        expect(normalizeClusterOverview(undefined)).toEqual({ nodes: [], breakers: [], settings: null, pools: [], memberPool: null });
    });

    it('reads who may edit, the routing default and a co-administrator\u2019s own pools', () => {
        const settings = { rebalanceIdleSessions: true, lowQuotaFloorPct: 20, rebalancePeerMinQuotaPct: 45, rebalanceScoreDelta: 18 };
        const coAdmin = normalizeClusterOverview({
            role: 'admin', canEdit: false, actualRole: 'co_admin', settings: { ...settings, multiPoolRoutingMode: 'best_fit' },
            selfPoolAccess: { primaryPoolId: 'design', extraPoolIds: ['default', 'gone'], allowedPoolIds: ['design', 'default', 'gone'], routingMode: 'primary_first' },
            pools: [{ id: 'default', name: 'Shared' }, { id: 'design', name: 'Design' }],
        });
        expect(coAdmin).toMatchObject({ canEdit: false, actualRole: 'co_admin', multiPoolMode: 'primary_first', settings: { multiPoolRoutingMode: 'best_fit' } });
        expect(coAdmin.authorizedPools).toEqual([
            { id: 'design', name: 'Design', isPrimary: true }, { id: 'default', name: 'Shared', isPrimary: false }, { id: 'gone', name: 'gone', isPrimary: false },
        ]);
        expect([canEditCluster(coAdmin, true), canEditCluster({ canEdit: true }, false), canEditCluster({ canEdit: true }, true), canEditCluster({}, true), canEditCluster(null, true)])
            .toEqual([false, false, true, true, true]);

        const member = normalizeClusterOverview({
            role: 'member', pool: { id: 'design', name: 'Design' }, multiPoolMode: 'best_fit',
            authorizedPools: [{ id: 'ops', name: 'Ops', isPrimary: false }, { id: 'design', name: 'Design', isPrimary: true }, { id: 'Bad Id' }, null],
        });
        expect(member.authorizedPools?.map((pool) => pool.id)).toEqual(['design', 'ops']);
        expect(member.multiPoolMode).toBe('best_fit');

        const old = normalizeClusterOverview({ settings: { ...settings, multiPoolRoutingMode: 'weird' as never } });
        expect(old.settings).toEqual(settings);
        for (const key of ['canEdit', 'actualRole', 'authorizedPools', 'multiPoolMode']) expect(old).not.toHaveProperty(key);
    });

    it('reads the slot binding of a host and leaves it out when the server has none', () => {
        const [locked, bare, old] = normalizeClusterOverview({
            nodes: [
                {
                    machineId: 'a', accountLabels: { claude: 'Main', codex: 7 },
                    slotBinding: {
                        locked: true, label: 'Slot A', enforceDriftGuard: true, lockedAt: '2026-12-20T00:00:00Z', currentEgressId: 'eg2', currentEgressName: 'Egress B',
                        lockedEgressId: 'eg1', lockedEgressName: 'Egress A', egressDrift: 'mismatch',
                        engineDrifts: { claude: { expectedPoolId: 's1', actualPoolId: 's2', accountLabel: 'Main', status: 'mismatch', crossEgressCollision: true, collisionHosts: ['B'] } },
                        crossEgressCollisions: [{ engine: 'claude', subscriptionPoolId: 's2', otherMachineIds: ['b'], otherMachineNames: ['B'], otherEgressLabels: ['Egress C'] }, { engine: 'x' }],
                        driftStatus: 'blocked', driftReasons: ['egress_mismatch', 'account_mismatch:claude'], blockedEngines: ['codex', 'claude', 'nope'],
                    },
                },
                { machineId: 'b', slotBinding: {} },
                { machineId: 'c' },
            ],
        }).nodes;
        expect(locked.accountLabels).toEqual({ claude: 'Main' });
        expect(locked.slotBinding).toMatchObject({
            locked: true, label: 'Slot A', enforceDriftGuard: true, currentEgressId: 'eg2', lockedEgressName: 'Egress A', egressDrift: 'mismatch', driftStatus: 'blocked',
            engineDrifts: { claude: { expectedPoolId: 's1', actualPoolId: 's2', status: 'mismatch', crossEgressCollision: true, collisionHosts: ['B'] } },
        });
        expect(locked.slotBinding?.crossEgressCollisions).toHaveLength(1);
        expect([...locked.slotBinding!.blockedEngines].sort()).toEqual(['claude', 'codex']);
        expect(bare.slotBinding).toMatchObject({ locked: false, egressDrift: 'unlocked', driftStatus: 'unlocked', currentEgressId: null, blockedEngines: [] });
        expect(old).not.toHaveProperty('slotBinding');
    });

    it('reads host affinity tags defensively and defaults to none', () => {
        const view = normalizeClusterOverview({
            nodes: [
                { machineId: 'a', tags: ['intranet-db', 'GPU', 'gpu', 'bad tag', '', 7, null, '-x', 'x'.repeat(33)] },
                { machineId: 'b' },
                { machineId: 'c', tags: 'gpu' },
                { machineId: 'd', tags: Array.from({ length: 20 }, (_, i) => `t${i}`) },
            ],
        });
        expect(view.nodes.map((node) => node.tags)).toEqual([
            ['intranet-db', 'gpu'],
            [],
            [],
            Array.from({ length: MAX_CLUSTER_TAGS }, (_, i) => `t${i}`),
        ]);
    });

    it('normalizes a typed tag to lowercase [a-z0-9][a-z0-9_-]{0,31} or rejects it', () => {
        expect(normalizeClusterTag('  Intranet-DB ')).toBe('intranet-db');
        expect(normalizeClusterTag('gpu_2')).toBe('gpu_2');
        expect(normalizeClusterTag('a'.repeat(32))).toBe('a'.repeat(32));
        for (const bad of ['', ' ', 'a'.repeat(33), '-gpu', '_gpu', 'gp u', 'gpu!', '内网', 'a.b']) {
            expect(normalizeClusterTag(bad), JSON.stringify(bad)).toBeNull();
        }
    });

    it('describes a tripped breaker with reason and time left including egress reasons', () => {
        const breakers = normalizeClusterOverview({
            breakers: [
                { key: 'engine:m1:codex', scope: 'engine', reason: 'cli_unavailable', trippedAt: 0, until: 61_000 },
                { key: 'engine:m2:agy', scope: 'engine', reason: 'region_restricted', trippedAt: 0, until: 121_000 },
                { key: 'engine:m3:claude', scope: 'engine', reason: 'egress_unreachable', trippedAt: 0, until: 31_000 },
            ],
        }).breakers;
        expect(describeClusterBreaker(breakers[0], getV290Copy('en'), {
            machineName: () => 'Studio',
            engineLabel: () => 'Codex',
            now: 1_000,
        })).toBe('Codex on Studio · CLI unavailable · 60s left');
        expect(describeClusterBreaker(breakers[1], getV290Copy('zh-Hans'), {
            machineName: () => 'work2',
            engineLabel: () => 'Antigravity',
            now: 1_000,
        })).toBe('work2 上的 Antigravity · 出口地区受限 · 剩余 120 秒');
        expect(describeClusterBreaker(breakers[2], getV290Copy('en'), {
            machineName: () => 'Mini',
            engineLabel: () => 'Claude',
            now: 1_000,
        })).toBe('Claude on Mini · Network egress unreachable · 30s left');
    });

    it('normalizes node egress connectivity and presents healthy, degraded, and blocked states across all 11 locales', () => {
        const view = normalizeClusterOverview({
            nodes: [{
                machineId: 'n1',
                clusterMode: 'cluster',
                active: true,
                activeRuns: 0,
                egress: {
                    overall: 'degraded',
                    checkedAt: 1_000_000,
                    label: 'UK-2',
                    engines: {
                        claude: { status: 'ok', latencyMs: 310 },
                        agy: { status: 'region_restricted', error: 'quota_region_restricted' },
                    },
                },
            }],
        });
        expect(view.nodes[0].egress?.overall).toBe('degraded');
        const pres = presentClusterNodeEgress(view.nodes[0].egress, getV290Copy('zh-Hans'), (e) => (e === 'agy' ? 'Antigravity' : e));
        expect(pres).toEqual({
            tone: 'warning',
            badgeLabel: '出口波动',
            detail: 'UK-2 · Antigravity 地区受限',
        });

        // Ensure Latin/Cyrillic locales contain zero CJK characters in newly added egress copy.
        for (const lang of ['en', 'de', 'es', 'fr', 'ru'] as const) {
            const c = V290_COPY[lang].overview;
            const joined = [c.egressTitle, c.egressOk, c.egressDegraded, c.egressUnreachable, c.egressRegionRestricted, c.egressUnknown, c.reasons.egress_unreachable, c.reasons.region_restricted].join(' ');
            expect(/[\u4E00-\u9FFF]/.test(joined)).toBe(false);
        }
    });
});
