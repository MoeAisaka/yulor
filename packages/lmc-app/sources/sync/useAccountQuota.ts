import * as React from 'react';
import { AppState, Platform } from 'react-native';
import {
    AccountQuotaExternalHostConcurrencyListSchema,
    AccountQuotaMachineConcurrencyListSchema,
    AccountQuotaSnapshotSchema,
    HostConcurrencyKeySchema,
    mergeMachineQuotaSnapshots,
    type AccountQuotaSnapshot,
    type MachineConcurrencySource,
    type MachineQuotaSourceEntry,
} from 'lmc-wire';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { storage, useAllMachines, useAllSessions } from './storage';
import { overlaySessionUsage } from './accountQuotaOverlay';
import { apiSocket } from './apiSocket';
import { createAccountQuotaCache, type AccountQuotaCacheStorage } from './accountQuotaCache';
import { createMachineCountsStore, type MachineQuotaRpcReply } from './machineConcurrencyCounts';

const QUOTA_SESSION_PREFIX = 'yulor.accountQuota.v1:';
const QUOTA_SESSION_TTL_MS = 15 * 60 * 1000;

function readQuotaAccountScope(): string | null {
    const profileId = storage.getState().profile?.id;
    return typeof profileId === 'string' && profileId.length > 0 ? profileId : null;
}

const webQuotaSessionStorage: AccountQuotaCacheStorage | undefined = Platform.OS === 'web'
    ? {
        load(machineId: string): AccountQuotaSnapshot | null {
            if (typeof sessionStorage === 'undefined') return null;
            const scope = readQuotaAccountScope();
            if (!scope) return null;
            try {
                const raw = sessionStorage.getItem(`${QUOTA_SESSION_PREFIX}${machineId}`);
                if (!raw) return null;
                const parsed = JSON.parse(raw) as { scope?: unknown; savedAt?: unknown; snapshot?: unknown };
                if (
                    parsed.scope !== scope
                    || typeof parsed.savedAt !== 'number'
                    || Date.now() - parsed.savedAt > QUOTA_SESSION_TTL_MS
                ) {
                    return null;
                }
                const validated = AccountQuotaSnapshotSchema.safeParse(parsed.snapshot);
                return validated.success ? validated.data : null;
            } catch {
                return null;
            }
        },
        save(machineId: string, snapshot: AccountQuotaSnapshot): void {
            if (typeof sessionStorage === 'undefined') return;
            const scope = readQuotaAccountScope();
            if (!scope) return;
            try {
                sessionStorage.setItem(
                    `${QUOTA_SESSION_PREFIX}${machineId}`,
                    JSON.stringify({ scope, savedAt: Date.now(), snapshot }),
                );
            } catch {
                // Ignore storage quota/privacy restrictions.
            }
        },
    }
    : undefined;

// Keyed per encrypted source device; distinct pools stay separate and are never summed.
// On web, hydrated from short-lived sessionStorage so page reloads render quota rings on Frame 1
// without flashing the fallback subtitle while live machine RPC refreshes in the background.
// Sessions per engine travel beside the reading; a machine without a reading still counts.
const machineCounts = createMachineCountsStore();
const cache = createAccountQuotaCache(async (id, force) => {
    const reply = await apiSocket.machineRPC<MachineQuotaRpcReply, { force?: boolean }>(id, 'account-quota', force ? { force: true } : {});
    return machineCounts.accept(id, reply);
}, Date.now, webQuotaSessionStorage);

const TEAM_QUOTA_REFRESH_MS = 30_000;
type TeamQuotaResult = { entries: MachineQuotaSourceEntry[]; counts: MachineConcurrencySource[] };
let cachedTeamQuotaEntries: { scope: string; entries: MachineQuotaSourceEntry[]; counts: MachineConcurrencySource[] } | null = null;

async function fetchTeamQuotaSnapshot(force: boolean): Promise<TeamQuotaResult> {
    const res = await apiSocket.request(`/v2/usage/quota/team-snapshot${force ? '?force=1' : ''}`, {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`team-snapshot ${res.status}`);
    const body = await res.json().catch(() => ({})) as {
        machines?: Array<{
            id?: unknown;
            name?: unknown;
            snapshot?: unknown;
            hostKey?: unknown;
            machineConcurrency?: unknown;
            externalHostConcurrency?: unknown;
        }>;
    };
    const entries: MachineQuotaSourceEntry[] = [];
    const counts: MachineConcurrencySource[] = [];
    for (const item of Array.isArray(body.machines) ? body.machines : []) {
        if (typeof item?.id !== 'string' || !item.id) continue;
        const parsed = AccountQuotaSnapshotSchema.safeParse(item.snapshot);
        if (!parsed.success) continue;
        entries.push({
            machineId: item.id,
            machineName: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : item.id.slice(0, 8),
            snapshot: parsed.data,
        });
        const parsedCounts = AccountQuotaMachineConcurrencyListSchema.safeParse(item.machineConcurrency);
        if (parsedCounts.success) {
            const parsedHostKey = HostConcurrencyKeySchema.safeParse(item.hostKey);
            const parsedExternal = AccountQuotaExternalHostConcurrencyListSchema.safeParse(item.externalHostConcurrency);
            counts.push({
                machineId: item.id,
                ...(parsedHostKey.success ? { hostKey: parsedHostKey.data } : {}),
                counts: parsedCounts.data,
                ...(parsedExternal.success && parsedExternal.data.length > 0
                    ? { externalHosts: parsedExternal.data }
                    : {}),
            });
        }
    }
    return { entries, counts };
}

export function useAccountQuota(options?: { enabled?: boolean }) {
    const enabled = options?.enabled !== false;
    const machines = useAllMachines({ includeOffline: true });
    const sessions = useAllSessions();
    const sources = React.useMemo(
        () => (enabled
            ? machines
                .filter(m => m.metadata?.accountQuota === true && m.active)
                .sort((a, b) => a.id.localeCompare(b.id))
            : []),
        [enabled, machines],
    );
    const useTeamFallback = enabled && sources.length === 0;
    const sourceKey = useTeamFallback ? '__team__' : sources.map(m => m.id).join(',');
    const sourceMetaRef = React.useRef(sources);
    sourceMetaRef.current = sources;

    const readCachedMap = React.useCallback((list: typeof sources) => {
        const map: Record<string, AccountQuotaSnapshot | null> = {};
        for (const m of list) {
            map[m.id] = cache.peek(m.id);
        }
        return map;
    }, []);

    const [state, setState] = React.useState<{
        key: string;
        byMachine: Record<string, AccountQuotaSnapshot | null>;
        teamEntries: MachineQuotaSourceEntry[];
        teamCounts: MachineConcurrencySource[];
        failed: boolean;
    }>(() => {
        const scope = readQuotaAccountScope();
        const cachedTeam = useTeamFallback && scope && cachedTeamQuotaEntries?.scope === scope
            ? cachedTeamQuotaEntries
            : null;
        return {
            key: sourceKey,
            byMachine: readCachedMap(sources),
            teamEntries: cachedTeam?.entries ?? [],
            teamCounts: cachedTeam?.counts ?? [],
            failed: !useTeamFallback && sources.length === 0,
        };
    });
    const [loading, setLoading] = React.useState(false);
    const [now, setNow] = React.useState(Date.now());
    const refreshRef = React.useRef<() => void>(() => {});

    React.useEffect(() => {
        let disposed = false, busy = false;
        let retry: ReturnType<typeof setTimeout> | undefined;
        const currentSources = sourceMetaRef.current;
        const scope = readQuotaAccountScope();
        const cachedTeam = useTeamFallback && scope && cachedTeamQuotaEntries?.scope === scope
            ? cachedTeamQuotaEntries
            : null;
        setState({
            key: sourceKey,
            byMachine: readCachedMap(currentSources),
            teamEntries: cachedTeam?.entries ?? [],
            teamCounts: cachedTeam?.counts ?? [],
            failed: !useTeamFallback && currentSources.length === 0,
        });
        setLoading(false);

        const refresh = async (force = false) => {
            const list = sourceMetaRef.current;
            if ((!useTeamFallback && list.length === 0) || busy || (Platform.OS === 'web' && typeof document !== 'undefined' && document.hidden)) return;
            busy = true;
            if (retry) clearTimeout(retry);
            if (useTeamFallback) {
                setLoading(force || !cachedTeamQuotaEntries || cachedTeamQuotaEntries.scope !== readQuotaAccountScope());
                try {
                    const { entries, counts } = await fetchTeamQuotaSnapshot(force);
                    if (!disposed) {
                        const curScope = readQuotaAccountScope();
                        if (curScope) cachedTeamQuotaEntries = { scope: curScope, entries, counts };
                        const byMachineMap: Record<string, AccountQuotaSnapshot | null> = {};
                        let anyRefreshing = false;
                        for (const entry of entries) {
                            byMachineMap[entry.machineId] = entry.snapshot;
                            if (entry.snapshot.refreshing) anyRefreshing = true;
                        }
                        setState({ key: sourceKey, byMachine: byMachineMap, teamEntries: entries, teamCounts: counts, failed: entries.length === 0 });
                        if (anyRefreshing) retry = setTimeout(() => { void refresh(); }, 2_000);
                    }
                } catch {
                    if (!disposed) {
                        setState((prev) => ({
                            ...prev,
                            key: sourceKey,
                            failed: prev.teamEntries.length === 0,
                        }));
                    }
                } finally {
                    busy = false;
                    if (!disposed) { setLoading(false); setNow(Date.now()); }
                }
                return;
            }
            setLoading(force || list.some(m => !cache.peek(m.id)));
            try {
                const settled = await Promise.allSettled(list.map(m => cache.read(m.id, force)));
                if (!disposed) {
                    const nextMap: Record<string, AccountQuotaSnapshot | null> = {};
                    let anyOk = false;
                    let anyRefreshing = false;
                    settled.forEach((outcome, index) => {
                        const machineId = list[index].id;
                        if (outcome.status === 'fulfilled') {
                            nextMap[machineId] = outcome.value;
                            anyOk = true;
                            if (outcome.value.refreshing) anyRefreshing = true;
                        } else {
                            nextMap[machineId] = cache.peek(machineId);
                        }
                    });
                    setState({ key: sourceKey, byMachine: nextMap, teamEntries: [], teamCounts: [], failed: !anyOk });
                    if (anyRefreshing) retry = setTimeout(() => { void refresh(); }, 2_000);
                }
            } finally {
                busy = false;
                if (!disposed) { setLoading(false); setNow(Date.now()); }
            }
        };

        refreshRef.current = () => { void refresh(true); };
        void refresh();
        const timer = setInterval(() => { setNow(Date.now()); void refresh(); }, TEAM_QUOTA_REFRESH_MS);
        const subscription = AppState.addEventListener('change', next => { if (next === 'active') void refresh(); });
        const visible = () => { if (!document.hidden) void refresh(); };
        if (Platform.OS === 'web') document.addEventListener('visibilitychange', visible);
        return () => {
            disposed = true; clearInterval(timer); if (retry) clearTimeout(retry); subscription.remove();
            if (Platform.OS === 'web') document.removeEventListener('visibilitychange', visible);
        };
    }, [sourceKey, readCachedMap, useTeamFallback]);

    const byMachine = React.useMemo(
        () => (state.key === sourceKey ? state.byMachine : readCachedMap(sources)),
        [state, sourceKey, readCachedMap, sources],
    );

    const merged = React.useMemo(() => {
        if (useTeamFallback) {
            const entries = state.key === sourceKey ? state.teamEntries : [];
            const teamCounts = state.key === sourceKey ? state.teamCounts : [];
            return entries.length > 0 ? mergeMachineQuotaSnapshots(entries, teamCounts) : null;
        }
        const entries: MachineQuotaSourceEntry[] = [];
        for (const machine of sources) {
            const snap = byMachine[machine.id];
            if (!snap) continue;
            entries.push({
                machineId: machine.id,
                machineName: machineDisplayName(machine, machine.id.slice(0, 8)),
                snapshot: snap,
            });
        }
        // Counts come from every polled machine, including those whose reading failed.
        return entries.length > 0 ? mergeMachineQuotaSnapshots(entries, machineCounts.sources(sources.map(m => m.id))) : null;
    }, [sources, byMachine, useTeamFallback, state, sourceKey]);

    const fresh = React.useMemo(() => (enabled ? overlaySessionUsage(merged, sessions) : null), [enabled, merged, sessions]);
    return {
        snapshot: fresh,
        byMachine: enabled ? byMachine : {},
        failed: enabled ? state.failed : false,
        loading: enabled ? loading : false,
        available: enabled && (sources.length > 0 || (useTeamFallback && (state.key === sourceKey ? state.teamEntries.length > 0 : false))),
        now,
        refresh: () => { if (enabled) refreshRef.current(); },
    };
}
