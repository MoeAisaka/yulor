/**
 * Typed client for the dynamic compute-cluster API
 * (docs/specs/compute-cluster-rebalance.md, section 4.2).
 */
import {
    accountRequest,
    type MachineRevocationDrainSummary,
    type SharedMachinesClusterSummary,
} from './apiAccounts';
import type { SharedMachineEngine } from '@/utils/lmc/machineEngineGrants';

export type MachineClusterMode = 'pinned' | 'cluster';

export type ClusterSettings = {
    rebalanceIdleSessions: boolean;
    lowQuotaFloorPct: number;
    rebalancePeerMinQuotaPct: number;
    rebalanceScoreDelta: number;
};

/**
 * Admins and co-admins also get the cluster nodes, tripped breakers and settings;
 * members get the summary only.
 */
export type ClusterOverviewResponse = Partial<SharedMachinesClusterSummary> & {
    role?: 'admin' | 'member';
    nodes?: unknown;
    breakers?: unknown;
    settings?: Partial<ClusterSettings>;
};

export type ClusterRunRequest = {
    requestId: string;
    engine: SharedMachineEngine;
    title?: string;
    project?: string;
    modelMode?: string;
    effortLevel?: string;
    permissionMode?: string;
    fastMode?: boolean;
    hubSessionId?: string;
    preferredMachineId?: string;
};

export type ClusterRunResponse = {
    sessionId: string;
    state: string;
    machineId: string;
    machineName?: string;
    leaseEpoch: number;
};

export type ClusterRebalanceResponse = {
    type: 'success';
    sessionId: string;
    machineId: string;
    previousMachineId?: string;
    leaseEpoch: number;
    reason?: string | null;
};

export const fetchClusterOverview = () =>
    accountRequest<ClusterOverviewResponse>('/v1/lmc/cluster/overview');

export const updateMachineClusterMode = (machineId: string, mode: MachineClusterMode) =>
    accountRequest<{ machineId?: string; mode?: MachineClusterMode; drainSummary?: MachineRevocationDrainSummary }>(
        '/v1/lmc/machines/' + encodeURIComponent(machineId) + '/cluster-mode',
        { method: 'PUT', signal: AbortSignal.timeout(30_000), body: JSON.stringify({ mode }) },
    );

export const updateClusterSettings = (patch: Partial<ClusterSettings>) =>
    accountRequest<{ settings?: ClusterSettings }>('/v1/lmc/cluster/settings', {
        method: 'PATCH',
        body: JSON.stringify(patch),
    });

/** Omit `key` to clear every tripped breaker. */
export const resetClusterBreakers = (key?: string) =>
    accountRequest<unknown>('/v1/lmc/cluster/breakers/reset', {
        method: 'POST',
        body: JSON.stringify(key ? { key } : {}),
    });

/** The server may fail over across two further nodes before answering. */
export const createClusterSession = (payload: ClusterRunRequest) =>
    accountRequest<ClusterRunResponse>('/v1/lmc/cluster/runs', {
        method: 'POST',
        signal: AbortSignal.timeout(180_000),
        body: JSON.stringify(payload),
    });

export const rebalanceClusterSession = (sessionId: string, targetMachineId?: string) =>
    accountRequest<ClusterRebalanceResponse>('/v1/lmc/runtime/' + encodeURIComponent(sessionId) + '/rebalance', {
        method: 'POST',
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify(targetMachineId ? { targetMachineId } : {}),
    });
