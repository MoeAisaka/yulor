import * as React from 'react';
import { Platform } from 'react-native';
import { DeviceMetricsSnapshotSchema, type DeviceMetricsSnapshot } from 'lmc-wire';
import { useAllMachines } from './storage';
import { apiSocket } from './apiSocket';

export interface MachineMetricsEntry {
    snapshot: DeviceMetricsSnapshot | null;
    loading: boolean;
    error: string | null;
}

const POLL_INTERVAL_MS = 15_000;

/**
 * On-demand host hardware telemetry hook (CPU, memory, disks, temperature).
 * Only polls active machines while `enabled === true` (i.e. when the Devices tab is visible),
 * avoiding any background RPC overhead during normal chat or analytics usage.
 */
export function useDeviceMetrics(enabled: boolean) {
    const machines = useAllMachines({ includeOffline: true });
    const activeIds = React.useMemo(
        () => machines.filter((m) => m.active).map((m) => m.id).sort(),
        [machines],
    );
    const activeKey = activeIds.join(',');
    const activeIdsRef = React.useRef(activeIds);
    activeIdsRef.current = activeIds;

    const [byMachine, setByMachine] = React.useState<Record<string, MachineMetricsEntry>>({});
    const [refreshing, setRefreshing] = React.useState(false);
    const refreshRef = React.useRef<(force?: boolean) => void>(() => {});

    React.useEffect(() => {
        if (!enabled) return;
        let disposed = false;
        let busy = false;

        const poll = async (force = false) => {
            const ids = activeIdsRef.current;
            if (!ids.length || busy || (Platform.OS === 'web' && typeof document !== 'undefined' && document.hidden)) {
                return;
            }
            busy = true;
            setRefreshing(true);
            setByMachine((prev) => {
                const next = { ...prev };
                for (const id of ids) {
                    if (!next[id]) next[id] = { snapshot: null, loading: true, error: null };
                }
                return next;
            });
            try {
                const settled = await Promise.allSettled(
                    ids.map(async (id) => {
                        const reply = await apiSocket.machineRPC<{ snapshot?: unknown }, { force?: boolean }>(
                            id,
                            'device-metrics',
                            force ? { force: true } : {},
                        );
                        return DeviceMetricsSnapshotSchema.parse(reply?.snapshot);
                    }),
                );
                if (disposed) return;
                setByMachine((prev) => {
                    const next = { ...prev };
                    settled.forEach((outcome, index) => {
                        const id = ids[index];
                        if (outcome.status === 'fulfilled') {
                            next[id] = { snapshot: outcome.value, loading: false, error: null };
                        } else {
                            const msg = outcome.reason instanceof Error ? outcome.reason.message : 'unavailable';
                            next[id] = {
                                snapshot: prev[id]?.snapshot ?? null,
                                loading: false,
                                error: msg,
                            };
                        }
                    });
                    return next;
                });
            } finally {
                busy = false;
                if (!disposed) setRefreshing(false);
            }
        };

        refreshRef.current = (force = true) => { void poll(force); };
        void poll(false);
        const timer = setInterval(() => { void poll(false); }, POLL_INTERVAL_MS);
        const onVis = () => { if (!document.hidden) void poll(false); };
        if (Platform.OS === 'web') document.addEventListener('visibilitychange', onVis);
        return () => {
            disposed = true;
            clearInterval(timer);
            if (Platform.OS === 'web') document.removeEventListener('visibilitychange', onVis);
        };
    }, [enabled, activeKey]);

    const refresh = React.useCallback(() => {
        refreshRef.current(true);
    }, []);

    return { machines, byMachine, refreshing, refresh };
}
