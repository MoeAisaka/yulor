import * as React from 'react';
import { AppState, Platform } from 'react-native';
import {
    AccountQuotaSnapshotSchema,
    mergeMachineQuotaSnapshots,
    type AccountQuotaSnapshot,
    type MachineQuotaSourceEntry,
} from 'lmc-wire';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { storage, useAllMachines, useAllSessions } from './storage';
import { overlaySessionUsage } from './accountQuotaOverlay';
import { apiSocket } from './apiSocket';
import { createAccountQuotaCache, type AccountQuotaCacheStorage } from './accountQuotaCache';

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
const cache = createAccountQuotaCache(async (id, force) => {
    const reply = await apiSocket.machineRPC<{ snapshot?: unknown }, { force?: boolean }>(id, 'account-quota', force ? { force: true } : {});
    return AccountQuotaSnapshotSchema.parse(reply?.snapshot);
}, Date.now, webQuotaSessionStorage);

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
    const sourceKey = sources.map(m => m.id).join(',');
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
        failed: boolean;
    }>(() => ({
        key: sourceKey,
        byMachine: readCachedMap(sources),
        failed: sources.length === 0,
    }));
    const [loading, setLoading] = React.useState(false);
    const [now, setNow] = React.useState(Date.now());
    const refreshRef = React.useRef<() => void>(() => {});

    React.useEffect(() => {
        let disposed = false, busy = false;
        let retry: ReturnType<typeof setTimeout> | undefined;
        const currentSources = sourceMetaRef.current;
        setState({ key: sourceKey, byMachine: readCachedMap(currentSources), failed: currentSources.length === 0 });
        setLoading(false);

        const refresh = async (force = false) => {
            const list = sourceMetaRef.current;
            if (list.length === 0 || busy || (Platform.OS === 'web' && typeof document !== 'undefined' && document.hidden)) return;
            busy = true;
            if (retry) clearTimeout(retry);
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
                    setState({ key: sourceKey, byMachine: nextMap, failed: !anyOk });
                    if (anyRefreshing) retry = setTimeout(() => { void refresh(); }, 2_000);
                }
            } finally {
                busy = false;
                if (!disposed) { setLoading(false); setNow(Date.now()); }
            }
        };

        refreshRef.current = () => { void refresh(true); };
        void refresh();
        const timer = setInterval(() => { setNow(Date.now()); void refresh(); }, 30_000);
        const subscription = AppState.addEventListener('change', next => { if (next === 'active') void refresh(); });
        const visible = () => { if (!document.hidden) void refresh(); };
        if (Platform.OS === 'web') document.addEventListener('visibilitychange', visible);
        return () => {
            disposed = true; clearInterval(timer); if (retry) clearTimeout(retry); subscription.remove();
            if (Platform.OS === 'web') document.removeEventListener('visibilitychange', visible);
        };
    }, [sourceKey, readCachedMap]);

    const byMachine = React.useMemo(
        () => (state.key === sourceKey ? state.byMachine : readCachedMap(sources)),
        [state, sourceKey, readCachedMap, sources],
    );

    const merged = React.useMemo(() => {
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
        return entries.length > 0 ? mergeMachineQuotaSnapshots(entries) : null;
    }, [sources, byMachine]);

    const fresh = React.useMemo(() => (enabled ? overlaySessionUsage(merged, sessions) : null), [enabled, merged, sessions]);
    return {
        snapshot: fresh,
        byMachine: enabled ? byMachine : {},
        failed: enabled ? state.failed : false,
        loading: enabled ? loading : false,
        available: enabled && sources.length > 0,
        now,
        refresh: () => { if (enabled) refreshRef.current(); },
    };
}
