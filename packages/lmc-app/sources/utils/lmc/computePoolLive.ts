/**
 * Pure rules behind the compute-pool dashboard: which hosts and breakers belong to a
 * pool, fleet totals, quota colour thresholds, and which pool every host serves.
 */
import type { UsagePoolRef, UsageQueryResult } from '@/sync/apiUsage';
import type { ClusterPoolHealthStatus } from '@/sync/apiCluster';
import type { ClusterBreakerView, ClusterNodeView, ClusterOverviewView } from './clusterOverview';
import { DEFAULT_CLUSTER_POOL_ID, clusterPoolLabel, type ClusterPoolView } from './clusterPools';
import { SHARED_MACHINE_ENGINES, type SharedMachineEngine } from './machineEngineGrants';

export type PoolMeterTone = 'success' | 'warning' | 'danger' | 'neutral';

/** Remaining quota: 45 % and up is comfortable, 20-44 % needs watching, below 20 % is short. */
export function quotaRemainingTone(remainingPct: number | null | undefined): PoolMeterTone {
    if (remainingPct == null || !Number.isFinite(remainingPct)) return 'neutral';
    return remainingPct >= 45 ? 'success' : remainingPct >= 20 ? 'warning' : 'danger';
}

/** Used CPU or memory: the mirror image, where a high figure is the problem. */
export function loadTone(usedPct: number | null | undefined): PoolMeterTone {
    if (usedPct == null || !Number.isFinite(usedPct)) return 'neutral';
    return usedPct >= 88 ? 'danger' : usedPct >= 75 ? 'warning' : 'success';
}

export const poolNodes = (nodes: readonly ClusterNodeView[], poolId: string): ClusterNodeView[] =>
    nodes.filter((node) => node.mode === 'cluster' && node.poolId === poolId);

/** Breakers that block this host: its own, its engines', and the subscriptions it uses. */
export function nodeBreakers(node: ClusterNodeView, breakers: readonly ClusterBreakerView[]): ClusterBreakerView[] {
    return breakers.filter((breaker) => breaker.scope === 'pool'
        ? breaker.engine !== null && breaker.poolId !== null && node.subscriptions?.[breaker.engine] === breaker.poolId
        : breaker.machineId === node.machineId);
}

/** Breakers of a pool's hosts, each once even when several hosts share the subscription. */
export function poolBreakers(nodes: readonly ClusterNodeView[], breakers: readonly ClusterBreakerView[]): ClusterBreakerView[] {
    const keys = new Set(nodes.flatMap((node) => nodeBreakers(node, breakers)).map((breaker) => breaker.key));
    return breakers.filter((breaker) => keys.has(breaker.key));
}

/** The server's verdict, or the same rules applied to the host list when it sent none. */
export function resolvePoolHealth(
    pool: ClusterPoolView,
    nodes: readonly ClusterNodeView[],
    breakers: readonly ClusterBreakerView[],
): ClusterPoolHealthStatus {
    if (pool.health) return pool.health;
    if (nodes.length === 0) return 'empty';
    const online = nodes.filter((node) => node.active).length;
    if (online === 0) return 'offline';
    return breakers.length > 0 || online < nodes.length ? 'degraded' : 'healthy';
}

/** True when an installed engine can take a session on this host right now. */
export function isNodeEngineReady(node: ClusterNodeView, engine: SharedMachineEngine, breakers: readonly ClusterBreakerView[]): boolean {
    if (!node.active || !node.engines.includes(engine)) return false;
    const egress = node.egress?.engines[engine]?.status;
    if (egress === 'unreachable' || egress === 'region_restricted') return false;
    return !nodeBreakers(node, breakers).some((breaker) => breaker.scope === 'machine' || breaker.engine === engine);
}

/** Fleet totals. One subscription serving hosts in two pools is one slot. */
export function summarizePoolFleet(view: ClusterOverviewView) {
    const nodes = view.nodes.filter((node) => node.mode === 'cluster');
    const slots = new Set<string>();
    for (const node of nodes) {
        if (!node.active) continue;
        for (const engine of SHARED_MACHINE_ENGINES) {
            if (node.engines.includes(engine)) slots.add(`${engine}:${node.subscriptions?.[engine] ?? `host:${node.machineId}`}`);
        }
    }
    return {
        pools: view.pools.length,
        online: nodes.filter((node) => node.active).length,
        total: nodes.length,
        slots: slots.size,
        activeRuns: nodes.reduce((sum, node) => sum + node.activeSessions, 0),
        breakers: view.breakers.length,
    };
}

/** Distinct subscriptions of one pool over all engines; null when the server reports no engine figures. */
export function poolSubscriptionSlots(pool: ClusterPoolView): number | null {
    if (!pool.engines) return null;
    return Object.values(pool.engines).reduce((sum, metrics) => sum + (metrics?.distinctSubscriptionPools ?? 0), 0);
}

export type MachinePoolMap = Record<string, { poolId: string; poolName: string }>;

/**
 * Which pool every known host serves. The live cluster overview wins over the pool ids
 * cached with usage records, which go stale once a host moves.
 */
export function buildMachinePoolMap(
    view: Pick<ClusterOverviewView, 'nodes' | 'pools'> | null | undefined,
    queried: UsageQueryResult['machinePools'],
): MachinePoolMap {
    const out: MachinePoolMap = { ...(queried ?? {}) };
    if (!view || view.pools.length === 0) return out;
    const names = new Map(view.pools.map((pool) => [pool.id, pool.name]));
    const put = (machineId: string, poolId: string) => { out[machineId] = { poolId, poolName: names.get(poolId) ?? poolId }; };
    const custom = view.pools.filter((pool) => !pool.isDefault);
    // A custom pool lists every host assigned to it, so a host none of them lists is in the default pool.
    if (custom.every((pool) => pool.machineIds)) {
        for (const machineId of Object.keys(out)) put(machineId, DEFAULT_CLUSTER_POOL_ID);
    }
    for (const pool of view.pools) for (const machineId of pool.machineIds ?? []) put(machineId, pool.id);
    for (const node of view.nodes) put(node.machineId, node.poolId);
    return out;
}

/** The pools to offer as filters, under the reader's name for the default one. */
export function localizePools(pools: readonly Pick<UsagePoolRef, 'id' | 'name' | 'isDefault'>[] | null | undefined, defaultLabel: string): UsagePoolRef[] {
    return (pools ?? []).map((pool) => ({ id: pool.id, isDefault: pool.isDefault, name: clusterPoolLabel(pool, defaultLabel) }));
}

/** Rows ordered by pool (the list's own order), keeping their order inside each pool. */
export function groupByPool<T>(
    rows: readonly T[],
    pools: readonly UsagePoolRef[],
    poolIdOf: (row: T) => string | undefined,
): Array<{ pool: UsagePoolRef; rows: T[] }> {
    const groups = new Map<string, { pool: UsagePoolRef; rows: T[] }>(pools.map((pool) => [pool.id, { pool, rows: [] }]));
    for (const row of rows) {
        const id = poolIdOf(row) ?? DEFAULT_CLUSTER_POOL_ID;
        const group = groups.get(id) ?? { pool: { id, name: id, isDefault: id === DEFAULT_CLUSTER_POOL_ID }, rows: [] };
        group.rows.push(row);
        groups.set(id, group);
    }
    return [...groups.values()].filter((group) => group.rows.length > 0);
}
