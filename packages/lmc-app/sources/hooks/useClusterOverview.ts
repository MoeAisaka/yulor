import * as React from 'react';
import { fetchClusterOverview } from '@/sync/apiCluster';
import { normalizeClusterOverview, type ClusterOverviewView } from '@/utils/lmc/clusterOverview';

export type ClusterOverviewState = {
    view: ClusterOverviewView | null;
    /** True once the first request has answered (or none is needed). */
    settled: boolean;
    failed: boolean;
    /** The server has no cluster API at all. */
    unavailable: boolean;
    refresh: () => Promise<void>;
};

/**
 * Loads the cluster overview for administrators. A failed refresh keeps the last
 * good view. `pollMs` keeps breaker countdowns and load figures current while the
 * Devices pane is open.
 */
export function useClusterOverview(enabled: boolean, pollMs?: number): ClusterOverviewState {
    const [state, setState] = React.useState<Omit<ClusterOverviewState, 'refresh'>>({
        view: null,
        settled: false,
        failed: false,
        unavailable: false,
    });
    const alive = React.useRef(true);

    const refresh = React.useCallback(async () => {
        try {
            const view = normalizeClusterOverview(await fetchClusterOverview());
            if (alive.current) setState({ view, settled: true, failed: false, unavailable: false });
        } catch (error) {
            const unavailable = (error as { status?: number })?.status === 404;
            if (alive.current) setState((current) => ({ ...current, settled: true, failed: !unavailable, unavailable }));
        }
    }, []);

    React.useEffect(() => {
        alive.current = true;
        if (!enabled) return;
        void refresh();
        const timer = pollMs ? setInterval(() => void refresh(), pollMs) : null;
        return () => {
            alive.current = false;
            if (timer) clearInterval(timer);
        };
    }, [enabled, pollMs, refresh]);

    return { ...state, settled: !enabled || state.settled, refresh };
}
