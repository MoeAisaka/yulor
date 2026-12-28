import * as React from 'react';
import { fetchBriefingsUsageSummary, type UsageSummaryResponse } from '@/sync/apiBriefings';
import { usageQuery, type UsageFilter } from './usageSummaryModel';

const RETRY_MS = 10_000;

/**
 * The summary for one filter. The previous answer stays on screen while the next one is on its way,
 * a slow answer to an older filter is dropped, and a failed request is tried again by itself.
 */
export function useUsageSummary(filter: UsageFilter): { data: UsageSummaryResponse | null; loading: boolean; error: 'network' | 'denied' | null; retry: () => void } {
    const [state, setState] = React.useState<{ data: UsageSummaryResponse | null; loading: boolean; error: 'network' | 'denied' | null }>({ data: null, loading: true, error: null });
    const [attempt, setAttempt] = React.useState(0);
    const { accountId, deptId, roleCategory, days } = filter;
    React.useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout> | null = null;
        setState((known) => ({ ...known, loading: true }));
        fetchBriefingsUsageSummary(usageQuery({ accountId, deptId, roleCategory, days }), controller.signal).then(
            (data) => { if (!controller.signal.aborted) setState({ data, loading: false, error: null }); },
            (error: unknown) => {
                if (controller.signal.aborted) return;
                const status = (error as { status?: number } | null)?.status;
                const denied = status === 401 || status === 403;
                // What was on screen belongs to another filter, so it does not stay behind an error.
                setState({ data: null, loading: false, error: denied ? 'denied' : 'network' });
                if (!denied) timer = setTimeout(() => setAttempt((count) => count + 1), RETRY_MS);
            },
        );
        return () => { controller.abort(); if (timer) clearTimeout(timer); };
    }, [accountId, deptId, roleCategory, days, attempt]);
    const retry = React.useCallback(() => setAttempt((count) => count + 1), []);
    return { ...state, retry };
}
