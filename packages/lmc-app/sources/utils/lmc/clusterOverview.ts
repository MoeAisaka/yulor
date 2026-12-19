/**
 * Reads the admin cluster overview into the small view model the Devices pane
 * and the New Session screen need. Unknown or missing fields degrade to empty
 * values instead of failing the screen.
 */
import type { ClusterOverviewResponse, ClusterSettings, MachineClusterMode } from '@/sync/apiCluster';
import { SHARED_MACHINE_ENGINES, type SharedMachineEngine } from './machineEngineGrants';
import type { ClusterBreakerCopyReason, V290Copy } from './v290Copy';
import { DEFAULT_CLUSTER_POOL_ID, normalizeClusterPools, readClusterPoolId, type ClusterPoolView } from './clusterPools';

export type ClusterEgressStatus = 'ok' | 'degraded' | 'unreachable' | 'region_restricted' | 'unknown';
export type ClusterEgressOverall = 'ok' | 'degraded' | 'unreachable' | 'unknown';

export type ClusterNodeEgressEngineView = {
    status: ClusterEgressStatus;
    latencyMs: number | null;
    error: string | null;
};

export type ClusterNodeEgressView = {
    overall: ClusterEgressOverall;
    checkedAt: number | null;
    label: string | null;
    engines: Partial<Record<SharedMachineEngine, ClusterNodeEgressEngineView>>;
};

export type ClusterNodeView = {
    machineId: string;
    name: string | null;
    mode: MachineClusterMode;
    active: boolean;
    activeSessions: number;
    busyRequests: number;
    engines: SharedMachineEngine[];
    egress: ClusterNodeEgressView | null;
    /** Network-affinity tags set by an admin; empty when none or unsupported. */
    tags: string[];
    /** Compute pool this host serves; `default` when unset or unsupported. */
    poolId: string;
    poolName?: string;
    platform?: string;
    /** Concurrent sessions the host accepts; 0 means unlimited. */
    sessionCap?: number;
    cpuUsagePct?: number;
    memoryUsedPct?: number;
    /** The subscription behind each engine on this host, as the breaker keys name it. */
    subscriptions?: Partial<Record<SharedMachineEngine, string>>;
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
    /** Every pool, for admins and co-admins; empty when the server has no pools. */
    pools: ClusterPoolView[];
    /** The one pool a member's sessions are scheduled in; null for admins and older servers. */
    memberPool: { id: string; name: string } | null;
};

type Raw = Record<string, unknown>;

const isRecord = (value: unknown): value is Raw => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const count = (...values: unknown[]): number => {
    const found = values.find((value) => typeof value === 'number' && Number.isFinite(value));
    return typeof found === 'number' ? Math.max(0, found) : 0;
};
export const MAX_CLUSTER_TAGS = 12;
const CLUSTER_TAG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** Trims and lowercases a user-typed tag; null when it is not a valid `[a-z0-9][a-z0-9_-]{0,31}` tag. */
export function normalizeClusterTag(input: string): string | null {
    const tag = input.trim().toLowerCase();
    return CLUSTER_TAG_PATTERN.test(tag) ? tag : null;
}

function readTags(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const out: string[] = [];
    for (const entry of value) {
        const tag = typeof entry === 'string' ? normalizeClusterTag(entry) : null;
        if (tag && !out.includes(tag)) out.push(tag);
        if (out.length >= MAX_CLUSTER_TAGS) break;
    }
    return out;
}

const isEngine = (value: unknown): value is SharedMachineEngine =>
    typeof value === 'string' && (SHARED_MACHINE_ENGINES as readonly string[]).includes(value);

const REASONS: readonly ClusterBreakerCopyReason[] = [
    'host_unreachable',
    'start_failed',
    'concurrency_limit',
    'cli_unavailable',
    'egress_unreachable',
    'region_restricted',
    'auth_failed',
    'quota_exhausted',
    'rate_limited',
];

const EGRESS_STATUSES: readonly ClusterEgressStatus[] = ['ok', 'degraded', 'unreachable', 'region_restricted', 'unknown'];
const EGRESS_OVERALLS: readonly ClusterEgressOverall[] = ['ok', 'degraded', 'unreachable', 'unknown'];

function readNodeEgress(raw: unknown): ClusterNodeEgressView | null {
    if (!isRecord(raw)) return null;
    const overall = EGRESS_OVERALLS.find((s) => s === raw.overall) ?? 'unknown';
    const rawEngines = isRecord(raw.engines) ? raw.engines : {};
    const engines: Partial<Record<SharedMachineEngine, ClusterNodeEgressEngineView>> = {};
    for (const eng of SHARED_MACHINE_ENGINES) {
        const entry = rawEngines[eng];
        if (!isRecord(entry)) continue;
        const status = EGRESS_STATUSES.find((s) => s === entry.status) ?? 'unknown';
        engines[eng] = {
            status,
            latencyMs: typeof entry.latencyMs === 'number' && Number.isFinite(entry.latencyMs) ? Math.max(0, Math.round(entry.latencyMs)) : null,
            error: text(entry.error),
        };
    }
    return {
        overall,
        checkedAt: typeof raw.checkedAt === 'number' && Number.isFinite(raw.checkedAt) ? raw.checkedAt : null,
        label: text(raw.label),
        engines,
    };
}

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

const pctOf = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : undefined;

/** Host figures for the pool dashboard; a field the server did not send stays absent. */
function readNodeLiveFields(raw: Raw): Partial<ClusterNodeView> {
    const out: Partial<ClusterNodeView> = {};
    const poolName = text(raw.poolName);
    if (poolName) out.poolName = poolName;
    const platform = text(raw.platform);
    if (platform) out.platform = platform;
    const cap = isRecord(raw.concurrencyLimits) ? raw.concurrencyLimits.machineTotalLimit : undefined;
    if (typeof cap === 'number' && Number.isFinite(cap)) out.sessionCap = Math.max(0, cap);
    const cpu = isRecord(raw.cpu) ? pctOf(raw.cpu.usagePct) : undefined;
    if (cpu !== undefined) out.cpuUsagePct = cpu;
    if (isRecord(raw.memory)) {
        const { totalBytes, availableBytes } = raw.memory;
        if (typeof totalBytes === 'number' && totalBytes > 0 && typeof availableBytes === 'number') {
            const used = pctOf((1 - availableBytes / totalBytes) * 100);
            if (used !== undefined) out.memoryUsedPct = used;
        }
    }
    if (isRecord(raw.pools)) {
        const subscriptions: Partial<Record<SharedMachineEngine, string>> = {};
        for (const engine of SHARED_MACHINE_ENGINES) {
            const entry = raw.pools[engine];
            const id = isRecord(entry) ? text(entry.poolId) : null;
            if (id) subscriptions[engine] = id;
        }
        if (Object.keys(subscriptions).length > 0) out.subscriptions = subscriptions;
    }
    return out;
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
        egress: readNodeEgress(raw.egress),
        tags: readTags(raw.tags),
        poolId: readClusterPoolId(raw.poolId) ?? DEFAULT_CLUSTER_POOL_ID,
        ...readNodeLiveFields(raw),
    };
}

function readMemberPool(raw: unknown): { id: string; name: string } | null {
    if (!isRecord(raw)) return null;
    const id = readClusterPoolId(raw.id);
    if (!id) return null;
    return { id, name: text(raw.name)?.trim().slice(0, 48) || id };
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
        pools: normalizeClusterPools(raw?.pools),
        memberPool: readMemberPool(raw?.pool),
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

export type ClusterNodeEgressPresentation = {
    tone: 'success' | 'warning' | 'danger' | 'neutral';
    badgeLabel: string;
    detail: string | null;
};

/** Compact, single-line egress connectivity status for one cluster node. */
export function presentClusterNodeEgress(
    egress: ClusterNodeEgressView | null | undefined,
    copy: V290Copy,
    engineLabel: (engine: SharedMachineEngine) => string,
): ClusterNodeEgressPresentation {
    if (!egress || egress.overall === 'unknown') {
        return { tone: 'neutral', badgeLabel: copy.overview.egressUnknown, detail: egress?.label ?? null };
    }
    const affected: string[] = [];
    let minLatency: number | null = null;
    for (const eng of SHARED_MACHINE_ENGINES) {
        const sample = egress.engines[eng];
        if (!sample) continue;
        if (sample.status === 'region_restricted') {
            affected.push(`${engineLabel(eng)} ${copy.overview.egressRegionRestricted}`);
        } else if (sample.status === 'unreachable') {
            affected.push(`${engineLabel(eng)} ${copy.overview.egressUnreachable}`);
        } else if (sample.status === 'degraded') {
            affected.push(`${engineLabel(eng)} ${copy.overview.egressDegraded}`);
        } else if (sample.status === 'ok' && sample.latencyMs !== null) {
            minLatency = minLatency === null ? sample.latencyMs : Math.min(minLatency, sample.latencyMs);
        }
    }
    if (egress.overall === 'unreachable') {
        const allRegion = SHARED_MACHINE_ENGINES
            .map((e) => egress.engines[e]?.status)
            .filter((s) => s && s !== 'unknown')
            .every((s) => s === 'region_restricted');
        return {
            tone: 'danger',
            badgeLabel: allRegion ? copy.overview.egressRegionRestricted : copy.overview.egressUnreachable,
            detail: [egress.label, ...affected].filter(Boolean).join(' · ') || null,
        };
    }
    if (egress.overall === 'degraded') {
        return {
            tone: 'warning',
            badgeLabel: copy.overview.egressDegraded,
            detail: [egress.label, ...affected].filter(Boolean).join(' · ') || null,
        };
    }
    return {
        tone: 'success',
        badgeLabel: minLatency !== null ? `${copy.overview.egressOk} · ${minLatency}ms` : copy.overview.egressOk,
        detail: egress.label,
    };
}
