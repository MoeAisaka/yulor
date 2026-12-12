import { accountRequest } from './apiAccounts';

export type TrafficEgressMode = 'label' | 'proxy' | 'clash';
export type TrafficEgressApplyStatus = 'applied' | 'label_only' | 'pending_offline' | 'failed';

export interface TrafficEgressProfile {
    id: string;
    name: string;
    note?: string;
    mode: TrafficEgressMode;
    proxyUrl?: string;
    noProxy?: string;
    clashApiUrl?: string;
    clashGroup?: string;
    clashNode?: string;
    hasClashSecret: boolean;
    createdAt: string;
    updatedAt: string;
    updatedBy?: string;
}

export interface MachineTrafficEgressBinding {
    egressId: string;
    updatedAt: string;
    updatedBy?: string;
    lastAppliedAt?: string;
    lastApplyStatus?: TrafficEgressApplyStatus;
    lastApplyDetail?: string;
}

export interface TrafficEgressListResponse {
    egresses: TrafficEgressProfile[];
    bindings: Record<string, MachineTrafficEgressBinding>;
}

export interface TrafficEgressMutationInput {
    name: string;
    note?: string;
    mode: TrafficEgressMode;
    proxyUrl?: string;
    noProxy?: string;
    clashApiUrl?: string;
    clashGroup?: string;
    clashNode?: string;
    clashSecret?: string;
    clearClashSecret?: boolean;
}

export interface BindMachineTrafficEgressResponse {
    machineId: string;
    binding: MachineTrafficEgressBinding | null;
    egress?: TrafficEgressProfile;
    applyResult: {
        status: TrafficEgressApplyStatus;
        appliedAt?: string;
        detail: string;
    };
}

export function fetchTrafficEgresses(): Promise<TrafficEgressListResponse> {
    return accountRequest<TrafficEgressListResponse>('/v1/lmc/traffic-egresses');
}

export function createTrafficEgress(input: TrafficEgressMutationInput): Promise<{ egress: TrafficEgressProfile }> {
    return accountRequest<{ egress: TrafficEgressProfile }>('/v1/lmc/traffic-egresses', {
        method: 'POST',
        body: JSON.stringify(input),
    });
}

export function updateTrafficEgress(
    id: string,
    input: TrafficEgressMutationInput,
): Promise<{ egress: TrafficEgressProfile }> {
    return accountRequest<{ egress: TrafficEgressProfile }>(
        `/v1/lmc/traffic-egresses/${encodeURIComponent(id)}`,
        {
            method: 'PUT',
            body: JSON.stringify(input),
        },
    );
}

export function deleteTrafficEgress(
    id: string,
): Promise<{ deleted: boolean; id: string; unboundMachineIds: string[] }> {
    return accountRequest<{ deleted: boolean; id: string; unboundMachineIds: string[] }>(
        `/v1/lmc/traffic-egresses/${encodeURIComponent(id)}`,
        {
            method: 'DELETE',
        },
    );
}

export function bindMachineTrafficEgress(
    machineId: string,
    egressId: string | null,
    applyNow = true,
): Promise<BindMachineTrafficEgressResponse> {
    return accountRequest<BindMachineTrafficEgressResponse>(
        `/v1/lmc/machines/${encodeURIComponent(machineId)}/traffic-egress`,
        {
            method: 'PUT',
            body: JSON.stringify({ egressId, applyNow }),
        },
    );
}
