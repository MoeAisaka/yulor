/**
 * The "Compute Cluster · Auto" target of the New Session screen.
 *
 * The cluster is offered as one synthetic computer, so agent, model, effort and
 * permission pickers work on it exactly as on a real device. Only the send path
 * differs: the server picks the node.
 */
import type { SharedMachinesClusterSummary } from '@/sync/apiAccounts';
import type { Machine } from '@/sync/storageTypes';
import type { ClusterOverviewView } from './clusterOverview';
import { SHARED_MACHINE_ENGINES, type SharedMachineEngine } from './machineEngineGrants';

export const CLUSTER_AUTO_MACHINE_ID = '__cluster_auto__';
/** Oldest agent that can host a cluster session; used when no node reports a version. */
export const CLUSTER_MIN_AGENT_VERSION = '1.2.264';

/** Picker order, matching the agent list of the New Session screen. */
const AGENT_ORDER: readonly SharedMachineEngine[] = ['claude', 'codex', 'agy'];

export function clusterEngines(summary: SharedMachinesClusterSummary | null | undefined): SharedMachineEngine[] {
    if (!summary) return [];
    return AGENT_ORDER.filter(
        (engine) => summary.availableEngines.includes(engine) && summary.allowedEngines.includes(engine),
    );
}

function compareVersions(a: string, b: string): number {
    const left = a.split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
    const right = b.split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const diff = (left[i] ?? 0) - (right[i] ?? 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

/** The oldest node decides which options are safe to offer. */
export function resolveClusterAgentVersion(versions: ReadonlyArray<string | null | undefined>): string {
    const known = versions.filter((value): value is string => Boolean(value)).sort(compareVersions);
    return known[0] ?? CLUSTER_MIN_AGENT_VERSION;
}

type CatalogLike = { capturedAt?: number; models?: unknown[] };

function newestCatalogs(machines: readonly Machine[]): Partial<Record<SharedMachineEngine, unknown>> {
    const out: Partial<Record<SharedMachineEngine, unknown>> = {};
    for (const engine of SHARED_MACHINE_ENGINES) {
        const best = machines
            .map((machine) => (machine.metadata?.modelCatalogs as Partial<Record<SharedMachineEngine, CatalogLike>> | undefined)?.[engine])
            .filter((catalog): catalog is CatalogLike => Boolean(catalog?.models?.length))
            .sort((a, b) => (b.capturedAt ?? 0) - (a.capturedAt ?? 0))[0];
        if (best) out[engine] = best;
    }
    return out;
}

/**
 * The cluster this account may start sessions on, or null when it has none.
 *
 * Members get it from the shared-machines feed. An admin's own machines are not
 * "shared" with them, so their cluster is derived from the overview's cluster
 * nodes joined with the machines they own.
 */
export function resolveClusterSummary({
    isAdmin,
    sharedCluster,
    overview,
    ownMachines,
}: {
    isAdmin: boolean;
    sharedCluster: SharedMachinesClusterSummary | null | undefined;
    overview: ClusterOverviewView | null | undefined;
    ownMachines: readonly Machine[];
}): SharedMachinesClusterSummary | null {
    const nodes = isAdmin ? (overview?.nodes ?? []).filter((node) => node.mode === 'cluster') : [];
    if (nodes.length === 0) {
        if (!sharedCluster?.enabled) return null;
        // The server enables administrators even with an empty cluster; only offer one that has a node.
        if (isAdmin && (overview || sharedCluster.totalNodeCount === 0)) return null;
        return sharedCluster;
    }

    const own = new Map(ownMachines.map((machine) => [machine.id, machine]));
    const engines = new Set<SharedMachineEngine>();
    const clusterMachines: Machine[] = [];
    let online = 0;
    for (const node of nodes) {
        const machine = own.get(node.machineId);
        if (machine) clusterMachines.push(machine);
        if (!(machine ? machine.active : node.active)) continue;
        online += 1;
        const availability = machine?.metadata?.cliAvailability;
        for (const engine of SHARED_MACHINE_ENGINES) {
            if (availability ? availability[engine] === true : node.engines.includes(engine)) engines.add(engine);
        }
    }
    return {
        enabled: true,
        allowedEngines: [...SHARED_MACHINE_ENGINES],
        onlineNodeCount: online,
        totalNodeCount: nodes.length,
        availableEngines: SHARED_MACHINE_ENGINES.filter((engine) => engines.has(engine)),
        modelCatalogs: { ...sharedCluster?.modelCatalogs, ...newestCatalogs(clusterMachines) },
    };
}

export function buildClusterMachine(
    summary: SharedMachinesClusterSummary,
    agentVersion: string,
    name: string,
): Machine {
    const engines = clusterEngines(summary);
    const catalogs = summary.modelCatalogs;
    return {
        id: CLUSTER_AUTO_MACHINE_ID,
        seq: 0,
        createdAt: 0,
        updatedAt: 0,
        active: summary.onlineNodeCount > 0,
        activeAt: 0,
        metadata: {
            host: name,
            displayName: name,
            platform: 'cluster',
            happyCliVersion: agentVersion,
            homeDir: '',
            happyHomeDir: '',
            cliAvailability: {
                agy: engines.includes('agy'),
                codex: engines.includes('codex'),
                claude: engines.includes('claude'),
                gemini: false,
                openclaw: false,
                detectedAt: 0,
            },
            ...(catalogs ? { modelDiscovery: true, modelCatalogs: catalogs as any } : {}),
        },
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 0,
    };
}

/**
 * What the New Session screen should do with its stored machine selection.
 *
 * - `cluster`: select Auto (a cluster member without own machines and no valid choice).
 * - `fallback`: Auto is stored but no longer offered; pick a real machine.
 * - `keep`: leave it to the regular machine-selection rules.
 */
export function resolveClusterSelection({
    selectedMachineId,
    selectionIsValid,
    clusterOffered,
    clusterResolved,
    isAdmin,
    ownMachineCount,
}: {
    selectedMachineId: string | null;
    /** The stored id names a machine that is in the picker. */
    selectionIsValid: boolean;
    clusterOffered: boolean;
    /** False while the account or cluster feed is still loading. */
    clusterResolved: boolean;
    isAdmin: boolean;
    ownMachineCount: number;
}): 'cluster' | 'fallback' | 'keep' {
    if (selectedMachineId === CLUSTER_AUTO_MACHINE_ID) {
        return clusterOffered || !clusterResolved ? 'keep' : 'fallback';
    }
    if (clusterOffered && !isAdmin && ownMachineCount === 0 && !selectionIsValid) return 'cluster';
    return 'keep';
}

const RECENT_REBALANCE_MS = 24 * 60 * 60 * 1000;

/** What the session screen says about the node a cluster session runs on. */
export function resolveClusterSessionStatus(
    metadata: {
        clusterManaged?: boolean;
        host?: string;
        clusterRebalancedAt?: number | string;
        clusterRebalancedFrom?: string;
    } | null | undefined,
    names: { current: string | null; previous: (machineId: string) => string | null },
    now: number,
): { node: string; rebalanced: boolean; from: string | null } | null {
    if (!metadata?.clusterManaged) return null;
    const node = names.current || metadata.host;
    if (!node) return null;
    const raw = metadata.clusterRebalancedAt;
    const at = typeof raw === 'string' ? Date.parse(raw) : raw;
    const rebalanced = typeof at === 'number' && Number.isFinite(at) && now - at < RECENT_REBALANCE_MS;
    const from = rebalanced && metadata.clusterRebalancedFrom
        ? names.previous(metadata.clusterRebalancedFrom)
        : null;
    return { node, rebalanced, from };
}
