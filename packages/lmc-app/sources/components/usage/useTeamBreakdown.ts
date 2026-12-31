import * as React from 'react';
import { fetchTeamUsageBreakdown, type TeamComputePoolUsageRow, type TeamDepartmentUsageRow, type TeamUserUsageRow } from '@/sync/apiUsage';
import { t } from '@/text';
import { isKnownIdentity, type IdentityFilter, type IdentityKind } from '@/utils/lmc/accountIdentity';
import { breakdownOfRows, readIdentityBreakdown, type IdentityBreakdown } from '@/utils/lmc/identityBreakdown';

export interface TeamBreakdownState {
    /** Null only on a cold load: nothing has ever been fetched for any range. */
    users: TeamUserUsageRow[] | null;
    /** The server's department rollup for the same rows; null when it sent none (older servers). */
    departments: TeamDepartmentUsageRow[] | null;
    /** The server's compute pool rollup for the same rows; null on servers without pools. */
    computePools: TeamComputePoolUsageRow[] | null;
    /** People and digital staff apart; null while the server does not tell them apart. */
    identityBreakdown: IdentityBreakdown | null;
    /** Whose account it is, for every account the server has named, whatever the filter shows. */
    identityByAccount: ReadonlyMap<string, IdentityKind>;
    /** Cold load: no rows yet, show a skeleton. */
    loading: boolean;
    /** Rows are on screen and a newer copy is being fetched in the background. */
    refreshing: boolean;
    error: string;
}

/** The records of one side. An account nobody has named yet counts for neither, rather than as a person. */
export function recordsOfIdentity<T extends { sessionId: string }>(records: readonly T[], filter: IdentityFilter, accountBySession: Readonly<Record<string, string>> | undefined, identityByAccount: ReadonlyMap<string, IdentityKind>): T[] {
    if (filter === 'all') return records as T[];
    return records.filter((record) => identityByAccount.get(accountBySession?.[record.sessionId] ?? '') === filter);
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
    identityFilter: IdentityFilter = 'all',
): TeamBreakdownState {
    const cache = React.useRef(new Map<string, TeamUserUsageRow[]>());
    const lastRows = React.useRef<TeamUserUsageRow[] | null>(null);
    // Keyed by the rows array itself, so the rollup always belongs to the rows on screen.
    const departmentsByRows = React.useRef(new WeakMap<TeamUserUsageRow[], TeamDepartmentUsageRow[]>());
    const poolsByRows = React.useRef(new WeakMap<TeamUserUsageRow[], TeamComputePoolUsageRow[]>());
    const breakdownByRange = React.useRef(new Map<string, IdentityBreakdown>());
    const identities = React.useRef<ReadonlyMap<string, IdentityKind>>(new Map());
    const lastScope = React.useRef(accountScope);
    if (lastScope.current !== accountScope) {
        lastScope.current = accountScope;
        cache.current.clear();
        lastRows.current = null;
        breakdownByRange.current.clear();
        identities.current = new Map();
    }
    const rangeKey = `${range.start}:${range.end}`;
    const key = identityFilter === 'all' ? rangeKey : `${rangeKey}:${identityFilter}`;
    const [version, setVersion] = React.useState(0);
    const [fetching, setFetching] = React.useState(enabled);
    const [error, setError] = React.useState('');

    React.useEffect(() => {
        if (!enabled) return;
        let alive = true;
        setFetching(true);
        // Everyone in the range is always asked for: only that answer says who is who in it.
        void Promise.all([
            fetchTeamUsageBreakdown(range.start, range.end),
            identityFilter === 'all' ? null : fetchTeamUsageBreakdown(range.start, range.end, identityFilter).catch(() => null),
        ])
            .then(([everyone, narrowed]) => {
                if (!alive) return;
                const res = narrowed ?? everyone;
                if (cache.current.has(key)) cache.current.delete(key);
                cache.current.set(key, res.users);
                if (Array.isArray(res.departments)) departmentsByRows.current.set(res.users, res.departments);
                if (Array.isArray(res.computePools)) poolsByRows.current.set(res.users, res.computePools);
                const breakdown = readIdentityBreakdown(everyone.identityBreakdown) ?? breakdownOfRows(everyone.users);
                breakdownByRange.current.delete(rangeKey);
                if (breakdown) breakdownByRange.current.set(rangeKey, breakdown);
                if (breakdownByRange.current.size > MAX_TEAM_CACHE_ENTRIES) breakdownByRange.current.delete(breakdownByRange.current.keys().next().value!);
                const named = new Map<string, IdentityKind>();
                for (const user of everyone.users) if (user.identityKind) named.set(user.accountId, user.identityKind);
                identities.current = named;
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
    const cached = cache.current.get(key);
    const source = cached ?? cache.current.get(rangeKey) ?? lastRows.current;
    // Until the filtered rows arrive, and on a server that ignores the filter, it is applied here.
    const users = React.useMemo(
        () => (source && identityFilter !== 'all' && source.some((user) => !isKnownIdentity(user, identityFilter)) ? source.filter((user) => isKnownIdentity(user, identityFilter)) : source),
        [source, identityFilter],
    );
    // A rollup of everyone does not describe a filtered list; without one it is derived from the rows.
    const rollup = users !== null && users === source ? source : null;
    return {
        users,
        departments: rollup ? departmentsByRows.current.get(rollup) ?? null : null,
        computePools: rollup ? poolsByRows.current.get(rollup) ?? null : null,
        identityBreakdown: breakdownByRange.current.get(rangeKey) ?? null,
        identityByAccount: identities.current,
        loading: users === null && (fetching || enabled) && !error,
        refreshing: users !== null && fetching,
        error,
    };
}
