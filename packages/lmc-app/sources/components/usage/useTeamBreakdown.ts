import * as React from 'react';
import { fetchTeamUsageBreakdown, type TeamUserUsageRow } from '@/sync/apiUsage';
import { t } from '@/text';

export interface TeamBreakdownState {
    /** Null only on a cold load: nothing has ever been fetched for any range. */
    users: TeamUserUsageRow[] | null;
    /** Cold load: no rows yet, show a skeleton. */
    loading: boolean;
    /** Rows are on screen and a newer copy is being fetched in the background. */
    refreshing: boolean;
    error: string;
}

const MAX_TEAM_CACHE_ENTRIES = 8;

/**
 * Team usage rows cached by `${start}:${end}` (bounded LRU, cleared when `accountScope`
 * changes). Owned by a component that outlives the Members tab, so returning to it
 * renders the previous rows on the first frame while a background fetch refreshes silently.
 */
export function useTeamBreakdown(
    range: { start: number; end: number },
    refreshTick: number,
    enabled = true,
    accountScope = '',
): TeamBreakdownState {
    const cache = React.useRef(new Map<string, TeamUserUsageRow[]>());
    const lastRows = React.useRef<TeamUserUsageRow[] | null>(null);
    const lastScope = React.useRef(accountScope);
    if (lastScope.current !== accountScope) {
        lastScope.current = accountScope;
        cache.current.clear();
        lastRows.current = null;
    }
    const key = `${range.start}:${range.end}`;
    const [version, setVersion] = React.useState(0);
    const [fetching, setFetching] = React.useState(enabled);
    const [error, setError] = React.useState('');

    React.useEffect(() => {
        if (!enabled) return;
        let alive = true;
        setFetching(true);
        void fetchTeamUsageBreakdown(range.start, range.end)
            .then((res) => {
                if (!alive) return;
                if (cache.current.has(key)) cache.current.delete(key);
                cache.current.set(key, res.users);
                while (cache.current.size > MAX_TEAM_CACHE_ENTRIES) {
                    const oldest = cache.current.keys().next().value;
                    if (oldest !== undefined) cache.current.delete(oldest);
                    else break;
                }
                lastRows.current = res.users;
                setError('');
                setVersion((v) => v + 1);
            })
            .catch((e) => {
                if (!alive) return;
                setError(e instanceof Error ? e.message : t('lmc.usage.unavailableShort'));
            })
            .finally(() => {
                if (alive) setFetching(false);
            });
        return () => {
            alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [enabled, key, refreshTick, accountScope]);

    void version;
    // This range's cache first, then whatever was last shown: rows never collapse while a range switches.
    const users = cache.current.get(key) ?? lastRows.current;
    return {
        users,
        loading: users === null && (fetching || enabled) && !error,
        refreshing: users !== null && fetching,
        error,
    };
}
