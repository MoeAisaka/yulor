/**
 * Reads the admin cluster overview into the small view model the Devices pane
 * and the New Session screen need. Unknown or missing fields degrade to empty
 * values instead of failing the screen.
 */
import type { ClusterOverviewResponse, ClusterSettings, MachineClusterMode } from '@/sync/apiCluster';
import { SHARED_MACHINE_ENGINES, type SharedMachineEngine } from './machineEngineGrants';
import type { ClusterBreakerCopyReason, V290Copy } from './v290Copy';

export type ClusterNodeView = {
    machineId: string;
    name: string | null;
    mode: MachineClusterMode;
    active: boolean;
    activeSessions: number;
    busyRequests: number;
    engines: SharedMachineEngine[];
};

export type ClusterBreakerView = {
    key: string;
    scope: 'machine' | 'engine' | 'pool';
    machineId: string | null;
    engine: SharedMachineEngine | null;
    poolId: string | null;
    reason: ClusterBreakerCopyReason | null;
    until: number | null;
};

export type ClusterOverviewView = {
    nodes: ClusterNodeView[];
    breakers: ClusterBreakerView[];
    settings: ClusterSettings | null;
};

type Raw = Record<string, unknown>;

const isRecord = (value: unknown): value is Raw => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const count = (...values: unknown[]): number => {
    const found = values.find((value) => typeof value === 'number' && Number.isFinite(value));
    return typeof found === 'number' ? Math.max(0, found) : 0;
};
const isEngine = (value: unknown): value is SharedMachineEngine =>
    typeof value === 'string' && (SHARED_MACHINE_ENGINES as readonly string[]).includes(value);

const REASONS: readonly ClusterBreakerCopyReason[] = [
    'host_unreachable',
    'start_failed',
    'concurrency_limit',
    'cli_unavailable',
    'auth_failed',
    'quota_exhausted',
    'rate_limited',
];

/** `machine:<id>`, `engine:<machineId>:<engine>` or `pool:<engine>:<poolId>`. */
export function parseClusterBreakerKey(key: string): Pick<ClusterBreakerView, 'scope' | 'machineId' | 'engine' | 'poolId'> | null {
    const [scope, ...rest] = key.split(':');
    if (scope === 'machine' && rest.length >= 1) {
        return { scope, machineId: rest.join(':'), engine: null, poolId: null };
    }
    if (scope === 'engine' && rest.length >= 2) {
        const engine = rest[rest.length - 1];
        return { scope, machineId: rest.slice(0, -1).join(':'), engine: isEngine(engine) ? engine : null, poolId: null };
    }
    if (scope === 'pool' && rest.length >= 2) {
        const engine = rest[0];
        return { scope, machineId: null, engine: isEngine(engine) ? engine : null, poolId: rest.slice(1).join(':') };
    }
    return null;
}

function readNode(raw: unknown): ClusterNodeView | null {
    if (!isRecord(raw)) return null;
    const machineId = text(raw.machineId) ?? text(raw.id);
    if (!machineId) return null;
    const pools = isRecord(raw.pools) ? Object.values(raw.pools).filter(isRecord) : [];
    const availability = isRecord(raw.cliAvailability) ? raw.cliAvailability : {};
    return {
        machineId,
        name: text(raw.name),
        mode: raw.clusterMode === 'cluster' ? 'cluster' : 'pinned',
        active: raw.active === true,
        activeSessions: count(raw.activeRuns),
        busyRequests: pools.reduce((sum, pool) => sum + count(pool.busyRequests), 0),
        engines: SHARED_MACHINE_ENGINES.filter((engine) => availability[engine] === true),
    };
}

function readBreaker(raw: unknown): ClusterBreakerView | null {
    const entry: Raw = isRecord(raw) ? raw : {};
    const key = text(entry.key);
    const parsed = key ? parseClusterBreakerKey(key) : null;
    if (!key || !parsed) return null;
    const reason = entry.reason;
    return {
        key,
        ...parsed,
        reason: REASONS.find((item) => item === reason) ?? null,
        until: typeof entry.until === 'number' ? entry.until : null,
    };
}

export function normalizeClusterOverview(raw: ClusterOverviewResponse | null | undefined): ClusterOverviewView {
    const nodes = raw?.nodes;
    const breakers = raw?.breakers;
    const settings = raw?.settings;
    return {
        nodes: (Array.isArray(nodes) ? nodes : []).map(readNode).filter((node): node is ClusterNodeView => node !== null),
        breakers: (Array.isArray(breakers) ? breakers : [])
            .map(readBreaker)
            .filter((item): item is ClusterBreakerView => item !== null),
        settings: settings && typeof settings.rebalanceIdleSessions === 'boolean'
            ? settings as ClusterSettings
            : null,
    };
}

export function summarizeClusterNodes(nodes: readonly ClusterNodeView[]) {
    const cluster = nodes.filter((node) => node.mode === 'cluster');
    return {
        total: cluster.length,
        online: cluster.filter((node) => node.active).length,
        activeSessions: cluster.reduce((sum, node) => sum + node.activeSessions, 0),
        busyRequests: cluster.reduce((sum, node) => sum + node.busyRequests, 0),
    };
}

/** One line per tripped breaker: what is blocked, why, and how long is left. */
export function describeClusterBreaker(
    breaker: ClusterBreakerView,
    copy: V290Copy,
    options: {
        machineName: (machineId: string) => string;
        engineLabel: (engine: SharedMachineEngine) => string;
        now: number;
    },
): string {
    const engine = breaker.engine ? options.engineLabel(breaker.engine) : '';
    const machine = breaker.machineId ? options.machineName(breaker.machineId) : '';
    const target = breaker.scope === 'machine'
        ? copy.overview.breakerMachine(machine)
        : breaker.scope === 'engine'
            ? copy.overview.breakerEngine(machine, engine)
            : copy.overview.breakerPool(engine, breaker.poolId ?? '');
    const seconds = breaker.until ? Math.ceil((breaker.until - options.now) / 1000) : 0;
    return [
        target,
        breaker.reason ? copy.overview.reasons[breaker.reason] : null,
        seconds > 0 ? copy.overview.breakerRemaining(seconds) : null,
    ].filter(Boolean).join(' · ');
}
