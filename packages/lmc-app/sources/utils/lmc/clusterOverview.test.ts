import { describe, it, expect } from 'vitest';
import { describeClusterBreaker, normalizeClusterOverview, parseClusterBreakerKey, summarizeClusterNodes } from './clusterOverview';
import { getV290Copy } from './v290Copy';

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
        expect(normalizeClusterOverview(undefined)).toEqual({ nodes: [], breakers: [], settings: null });
    });

    it('describes a tripped breaker with reason and time left', () => {
        const [breaker] = normalizeClusterOverview({
            breakers: [{ key: 'engine:m1:codex', scope: 'engine', reason: 'cli_unavailable', trippedAt: 0, until: 61_000 }],
        }).breakers;
        expect(describeClusterBreaker(breaker, getV290Copy('en'), {
            machineName: () => 'Studio',
            engineLabel: () => 'Codex',
            now: 1_000,
        })).toBe('Codex on Studio · CLI unavailable · 60s left');
    });
});
