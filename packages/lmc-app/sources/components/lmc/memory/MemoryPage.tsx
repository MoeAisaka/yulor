import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { uiSpace, uiStableGutter } from '@/components/ui/tokens';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import {
    getMemoryConfig,
    getWorkingMemory,
    isMemoryAborted,
    isMemoryAccessLost,
    listMemorySpaces,
    MemoryApiError,
    updateMemoryConfig,
    type MemoryBackend,
    type MemoryConfig,
    type MemoryConfigInput,
    type MemorySnapshot,
    type MemorySpace,
} from '@/sync/apiMemory';
import { t } from '@/text';
import { knownParam } from '@/utils/lmc/standalonePages';
import { useDesktopPane } from '../desktopShell';
import { SegmentedTabs } from '../SegmentedTabs';
import { StandalonePage } from '../StandalonePage';
import { MemoryAdminPanel } from './MemoryAdminPanel';
import { MemoryExplorer } from './MemoryExplorer';
import { MemoryMcpTokensPanel } from './MemoryMcpTokensPanel';
import { MEMORY_TABS, type MemoryTab } from './memoryModel';
import { ErrorNotice, MemoryAccessContext, MemoryButton, Notice, useMemoryTheme } from './memoryUi';

/** The page itself is never wider than this (`StandalonePage`). */
const PAGE_WIDTH = 1280;
const NO_SPACES: MemorySpace[] = [];

export type MemorySettings = Omit<ReturnType<typeof useMemoryConfig>, 'refresh'>;

type Load =
    | { state: 'loading' }
    | { state: 'ready'; spaces: MemorySpace[] }
    /** Another backend is in charge, so the server keeps its own memories closed. */
    | { state: 'external' }
    | { state: 'disabled' }
    | { state: 'failed'; error: unknown };

/** What may be opened now. The newest request wins, and a list handed in from elsewhere outdates whatever is on its way. */
function useMemorySpaces(reloadKey: string) {
    const [load, setLoad] = React.useState<Load>({ state: 'loading' });
    const [attempt, setAttempt] = React.useState(0);
    const current = React.useRef<AbortController | null>(null);
    React.useEffect(() => {
        const controller = new AbortController();
        current.current = controller;
        listMemorySpaces(controller.signal).then(
            (spaces) => { if (!controller.signal.aborted) setLoad({ state: 'ready', spaces }); },
            (error) => {
                if (controller.signal.aborted || isMemoryAborted(error)) return;
                const code = error instanceof MemoryApiError ? error.code : '';
                if (code === 'native_memory_disabled') setLoad({ state: 'external' });
                else if (code === 'memory_disabled') setLoad({ state: 'disabled' });
                // A failed refresh keeps what is already on screen.
                else setLoad((before) => (before.state === 'ready' && !isMemoryAccessLost(error) ? before : { state: 'failed', error }));
            },
        );
        return () => controller.abort();
    }, [reloadKey, attempt]);
    const reload = React.useCallback(() => setAttempt((count) => count + 1), []);
    const setSpaces = React.useCallback((spaces: MemorySpace[]) => { current.current?.abort(); setLoad({ state: 'ready', spaces }); }, []);
    return { load, reload, setSpaces };
}

/**
 * The newest summaries by space. They only ever decorate the page, so a failure leaves them out. Every request and
 * every save takes a number; an answer that was asked for before a space's last save or newer answer is not applied to it.
 */
function useSnapshots(enabled: boolean) {
    const [snapshots, setSnapshots] = React.useState<ReadonlyMap<string, MemorySnapshot>>(new Map());
    const controllers = React.useRef(new Map<string, AbortController>());
    const clock = React.useRef(0);
    const applied = React.useRef(new Map<string, number>());
    const refresh = React.useCallback((spaceId: string | null) => {
        const slot = spaceId ?? '';
        controllers.current.get(slot)?.abort();
        const controller = new AbortController();
        controllers.current.set(slot, controller);
        const asked = ++clock.current;
        getWorkingMemory(spaceId ?? undefined, controller.signal).then((list) => {
            if (controller.signal.aborted) return;
            const due = new Set([...(spaceId ? [spaceId] : []), ...list.map((snapshot) => snapshot.spaceId)].filter((id) => asked > (applied.current.get(id) ?? 0)));
            for (const id of due) applied.current.set(id, asked);
            setSnapshots((current) => {
                const next = new Map(current);
                if (spaceId && due.has(spaceId)) next.delete(spaceId);
                for (const snapshot of list) if (due.has(snapshot.spaceId)) next.set(snapshot.spaceId, snapshot);
                return next;
            });
        }, () => {});
    }, []);
    const put = React.useCallback((snapshot: MemorySnapshot) => {
        applied.current.set(snapshot.spaceId, ++clock.current);
        setSnapshots((current) => new Map(current).set(snapshot.spaceId, snapshot));
    }, []);
    React.useEffect(() => { if (enabled) refresh(null); else setSnapshots(new Map()); }, [enabled, refresh]);
    React.useEffect(() => {
        const open = controllers.current;
        return () => { for (const controller of open.values()) controller.abort(); };
    }, []);
    return { snapshots, refresh, put };
}

/**
 * The server's settings live with the page, not with the card that changes them: a switch that finishes after the
 * person went to another tab still counts here, and an older read never covers a newer write.
 */
function useMemoryConfig(enabled: boolean, onWritten: () => void) {
    const [config, setConfig] = React.useState<MemoryConfig | null>(null);
    const [error, setError] = React.useState<unknown>(null);
    const [switching, setSwitching] = React.useState<MemoryBackend | null>(null);
    const [overridden, setOverridden] = React.useState(false);
    const clock = React.useRef(0);
    const live = React.useRef(true);
    React.useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
    const refresh = React.useCallback(() => {
        if (!enabled) return;
        const asked = ++clock.current;
        setError(null);
        getMemoryConfig().then(
            (next) => { if (live.current && asked === clock.current) setConfig(next); },
            (failure) => { if (live.current && asked === clock.current && !isMemoryAborted(failure)) setError(failure); },
        );
    }, [enabled]);
    const update = React.useCallback(async (input: MemoryConfigInput): Promise<MemoryConfig> => {
        if (input.memoryBackend) { setSwitching(input.memoryBackend); setOverridden(false); }
        clock.current += 1;
        try {
            const next = await updateMemoryConfig(input);
            if (live.current) {
                clock.current += 1;
                setConfig(next);
                setError(null);
                // An environment variable on the server wins over what is saved here.
                if (input.memoryBackend) setOverridden(next.memoryBackend !== input.memoryBackend);
            }
            return next;
        } catch (failure) {
            // Without an answer the switch may have happened all the same.
            if (live.current) refresh();
            throw failure;
        } finally {
            if (live.current) {
                if (input.memoryBackend) setSwitching(null);
                onWritten();
            }
        }
    }, [refresh, onWritten]);
    return { config, error, refresh, update, switching, overridden };
}

const MemoryWorkspace = React.memo(function MemoryWorkspace() {
    const { theme } = useMemoryTheme();
    const router = useRouter();
    const account = useCurrentLmcAccount();
    const pane = useDesktopPane();
    const { desktop } = pane;
    const width = Math.min(PAGE_WIDTH, pane.width) - (desktop ? uiSpace.xl * 2 : 0);
    const params = useLocalSearchParams<{ tab?: string }>();
    // The server opens governance to full administrators, service tokens to co-administrators as well.
    const isAdmin = account.isAdmin;
    const tabs = MEMORY_TABS.filter((tab) => tab !== 'admin' || isAdmin);
    const tab = knownParam<MemoryTab>(params.tab, tabs) ?? 'explorer';
    const setTab = React.useCallback((next: MemoryTab) => router.setParams({ tab: next === 'explorer' ? undefined : next }), [router]);

    const { load, reload, setSpaces } = useMemorySpaces(tab);
    const ready = load.state === 'ready';
    const external = load.state === 'external';
    const { snapshots, refresh, put } = useSnapshots(ready);
    const { refresh: refreshConfig, ...settings } = useMemoryConfig(isAdmin, reload);
    const { config } = settings;
    // Another administrator may have switched meanwhile, so every look at governance and every closed door asks again.
    const governing = tab === 'admin';
    React.useEffect(() => { refreshConfig(); }, [refreshConfig, governing, external]);
    const onAccessLost = React.useCallback(() => { reload(); refreshConfig(); }, [reload, refreshConfig]);
    const spaces = ready ? load.spaces : NO_SPACES;
    const [dataVersion, setDataVersion] = React.useState(0);
    const live = React.useRef(true);
    React.useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
    /** After an import or a restore, even one that ends once the person has gone to another tab. */
    const onBulkWrite = React.useCallback(() => {
        if (!live.current) return;
        reload();
        refresh(null);
        setDataVersion((version) => version + 1);
    }, [reload, refresh]);
    // Once open, the explorer stays mounted behind the other tabs and while memory is closed: typed text and a save on its way live there.
    const [known, setKnown] = React.useState<MemorySpace[] | null>(null);
    React.useEffect(() => { if (load.state === 'ready') setKnown(load.spaces); }, [load]);
    const explorerSpaces = ready ? load.spaces : known;
    // Right after a switch the two answers can be a moment apart; the one about what can be opened decides.
    const dual = ready && config?.memoryBackend === 'dual-shadow';

    const banner = external ? (
        <Notice testID="memory-external" tone="warning" icon="swap-horizontal-outline" title={t('lmc.memory.externalTitle')} body={t(isAdmin ? 'lmc.memory.externalAdminBody' : 'lmc.memory.externalBody')}>
            {isAdmin && tab !== 'admin' ? <View style={{ flexDirection: 'row' }}><MemoryButton testID="memory-external-admin" icon="options-outline" label={t('lmc.memory.externalOpenAdmin')} onPress={() => setTab('admin')} /></View> : null}
        </Notice>
    ) : load.state === 'disabled' ? <Notice testID="memory-disabled" icon="pause-circle-outline" title={t('lmc.memory.disabledTitle')} body={t('lmc.memory.error_memory_disabled')} />
        : load.state === 'failed' ? <ErrorNotice testID="memory-failed" error={load.error} onRetry={reload} />
        : dual ? <Notice testID="memory-dual" icon="git-compare-outline" body={t('lmc.memory.dualBanner')} /> : null;

    const tabBar = tabs.length > 1 ? (
        <View style={desktop ? { width: tabs.length * 124 } : { paddingHorizontal: uiSpace.md, paddingBottom: uiSpace.sm }}>
            <SegmentedTabs compact testID="memory-tabs" idPrefix="memory" selected={tab} onSelect={setTab} items={tabs.map((value) => ({ value, label: t(`lmc.memory.tab_${value}` as const) }))} />
        </View>
    ) : null;
    const inset = desktop ? uiSpace.xl : uiSpace.md;
    return (
        <MemoryAccessContext.Provider value={onAccessLost}>
        <StandalonePage title={t('lmc.memory.title')} testID="memory-page" headerRight={desktop ? tabBar : null}>
            {desktop ? null : tabBar}
            <View nativeID="memory-panel-explorer" style={tab === 'explorer' ? { flex: 1, minHeight: 0 } : { display: 'none' }}>
                {banner && tab === 'explorer' ? <View style={{ paddingHorizontal: inset, paddingBottom: uiSpace.sm }}>{banner}</View> : null}
                {explorerSpaces ? (
                    <MemoryExplorer spaces={explorerSpaces} snapshots={snapshots} width={width} desktop={desktop} readable={ready} active={tab === 'explorer'} dataVersion={dataVersion} onSpaces={setSpaces} onSnapshot={put} onRefreshSnapshots={refresh} onOpenTokens={() => setTab('tokens')} />
                ) : load.state === 'loading' ? <View style={{ padding: uiSpace.xl }}><ActivityIndicator color={theme.colors.textSecondary} /></View> : null}
            </View>
            {tab === 'explorer' ? null : (
                <ScrollView nativeID={`memory-panel-${tab}`} style={[{ flex: 1, minHeight: 0 }, uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: uiSpace.lg, paddingHorizontal: inset, paddingBottom: 40, ...(tab === 'tokens' ? { width: '100%', maxWidth: 880, alignSelf: 'center' } : {}) }}>
                    {banner}
                    {tab === 'tokens' ? (
                        // Listing and revoking work even while memory is closed to this account.
                        load.state === 'loading' ? <ActivityIndicator color={theme.colors.textSecondary} />
                            : <MemoryMcpTokensPanel spaces={spaces} paused={ready ? null : load.state === 'failed' ? 'unavailable' : load.state} admin={isAdmin} canManageServices={isAdmin || account.isCoAdmin} />
                    ) : <MemoryAdminPanel settings={settings} spaces={spaces} width={width} onRetry={refreshConfig} onBulkWrite={onBulkWrite} />}
                </ScrollView>
            )}
        </StandalonePage>
        </MemoryAccessContext.Provider>
    );
});

/** Yulor's own memory at `/memory`. Another account starts from nothing, so no text or token outlives a sign-in. */
export const MemoryPage = React.memo(function MemoryPage() {
    const { theme } = useMemoryTheme();
    const { loaded, accountId } = useCurrentLmcAccount();
    if (!loaded) return <StandalonePage title={t('lmc.memory.title')} testID="memory-page"><View style={{ padding: uiSpace.xl }}><ActivityIndicator color={theme.colors.textSecondary} /></View></StandalonePage>;
    return <MemoryWorkspace key={accountId ?? 'owner'} />;
});
