import * as React from 'react';
import {
    fetchTrafficEgresses,
    type MachineTrafficEgressBinding,
    type TrafficEgressProfile,
} from './apiTrafficEgress';

export interface TrafficEgressSnapshot {
    egresses: TrafficEgressProfile[];
    bindings: Record<string, MachineTrafficEgressBinding>;
    loaded: boolean;
    loading: boolean;
}

let sharedState: TrafficEgressSnapshot = {
    egresses: [],
    bindings: {},
    loaded: false,
    loading: false,
};

let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
    for (const listener of listeners) {
        listener();
    }
}

export function getTrafficEgressSnapshot(): TrafficEgressSnapshot {
    return sharedState;
}

export function setTrafficEgressSnapshot(next: Partial<TrafficEgressSnapshot>): void {
    sharedState = { ...sharedState, ...next };
    emit();
}

export async function refreshTrafficEgresses(): Promise<void> {
    if (inflight) return inflight;
    sharedState = { ...sharedState, loading: true };
    emit();
    inflight = fetchTrafficEgresses()
        .then((res) => {
            sharedState = {
                egresses: Array.isArray(res.egresses) ? res.egresses : [],
                bindings: res.bindings && typeof res.bindings === 'object' ? res.bindings : {},
                loaded: true,
                loading: false,
            };
            emit();
        })
        .catch(() => {
            sharedState = { ...sharedState, loading: false };
            emit();
        })
        .finally(() => {
            inflight = null;
        });
    return inflight;
}

export function useTrafficEgresses(enabled = true) {
    const snapshot = React.useSyncExternalStore(
        (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        getTrafficEgressSnapshot,
        getTrafficEgressSnapshot,
    );

    React.useEffect(() => {
        if (!enabled) return;
        void refreshTrafficEgresses();
    }, [enabled]);

    const egressById = React.useMemo(() => {
        const map: Record<string, TrafficEgressProfile> = {};
        for (const eg of snapshot.egresses) {
            map[eg.id] = eg;
        }
        return map;
    }, [snapshot.egresses]);

    const egressByMachine = React.useMemo(() => {
        const map: Record<string, { id: string; name: string; mode: TrafficEgressProfile['mode']; binding: MachineTrafficEgressBinding }> = {};
        for (const [machineId, binding] of Object.entries(snapshot.bindings)) {
            const eg = egressById[binding.egressId];
            if (!eg) continue;
            map[machineId] = {
                id: eg.id,
                name: eg.name,
                mode: eg.mode,
                binding,
            };
        }
        return map;
    }, [snapshot.bindings, egressById]);

    return {
        ...snapshot,
        egressById,
        egressByMachine,
        refresh: refreshTrafficEgresses,
    };
}
