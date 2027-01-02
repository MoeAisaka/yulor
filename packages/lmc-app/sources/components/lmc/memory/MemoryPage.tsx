import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { uiSpace, uiStableGutter } from '@/components/ui/tokens';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import {
    getMemoryConfig,
    getWorkingMemory,
    isMemoryAborted,
    listMemorySpaces,
    MemoryApiError,
    type MemoryConfig,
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
import { ErrorNotice, MemoryButton, Notice, useMemoryTheme } from './memoryUi';

/** The page itself is never wider than this (`StandalonePage`). */
const PAGE_WIDTH = 1280;

type Load =
    | { state: 'loading' }
    | { state: 'ready'; spaces: MemorySpace[] }
    /** Another backend is in charge, so the server keeps its own memories closed. */
    | { state: 'external' }
    | { state: 'disabled' }
    | { state: 'failed'; error: unknown };

function useMemorySpaces(reloadKey: string) {
    const [load, setLoad] = React.useState<Load>({ state: 'loading' });
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        const controller = new AbortController();
        listMemorySpaces(controller.signal).then(
            (spaces) => setLoad({ state: 'ready', spaces }),
            (error) => {
                if (isMemoryAborted(error)) return;
                const code = error instanceof MemoryApiError ? error.code : '';
                if (code === 'native_memory_disabled') setLoad({ state: 'external' });
                else if (code === 'memory_disabled') setLoad({ state: 'disabled' });
                // A failed refresh keeps what is already on screen.
                else setLoad((current) => (current.state === 'ready' && code === 'network' ? current : { state: 'failed', error }));
            },
        );
        return () => controller.abort();
    }, [reloadKey, attempt]);
    const reload = React.useCallback(() => setAttempt((count) => count + 1), []);
    const setSpaces = React.useCallback((spaces: MemorySpace[]) => setLoad({ state: 'ready', spaces }), []);
    return { load, reload, setSpaces };
}

/** The newest summaries by space. They only ever decorate the page, so a failure leaves them out. */
function useSnapshots(enabled: boolean) {
    const [snapshots, setSnapshots] = React.useState<ReadonlyMap<string, MemorySnapshot>>(new Map());
    const controllers = React.useRef(new Map<string, AbortController>());
    const refresh = React.useCallback((spaceId: string | null) => {
        const slot = spaceId ?? '';
        controllers.current.get(slot)?.abort();
        const controller = new AbortController();
        controllers.current.set(slot, controller);
        getWorkingMemory(spaceId ?? undefined, controller.signal).then((list) => setSnapshots((current) => {
            const next = new Map(current);
            if (spaceId) next.delete(spaceId);
            for (const snapshot of list) next.set(snapshot.spaceId, snapshot);
            return next;
        }), () => {});
    }, []);
    const put = React.useCallback((snapshot: MemorySnapshot) => setSnapshots((current) => new Map(current).set(snapshot.spaceId, snapshot)), []);
    React.useEffect(() => { if (enabled) refresh(null); }, [enabled, refresh]);
    React.useEffect(() => {
        const open = controllers.current;
        return () => { for (const controller of open.values()) controller.abort(); };
    }, []);
    return { snapshots, refresh, put };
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
    const { snapshots, refresh, put } = useSnapshots(load.state === 'ready');
    const [config, setConfig] = React.useState<MemoryConfig | null>(null);
    const [configError, setConfigError] = React.useState<unknown>(null);
    const [configAttempt, setConfigAttempt] = React.useState(0);
    React.useEffect(() => {
        if (!isAdmin) return;
        const controller = new AbortController();
        setConfigError(null);
        getMemoryConfig(controller.signal).then(setConfig, (error) => { if (!isMemoryAborted(error)) setConfigError(error); });
        return () => controller.abort();
    }, [isAdmin, configAttempt]);
    const onConfig = React.useCallback((next: MemoryConfig) => { setConfig(next); reload(); }, [reload]);
    const spaces = load.state === 'ready' ? load.spaces : [];
    const external = load.state === 'external';

    const banner = external ? (
        <Notice testID="memory-external" tone="warning" icon="swap-horizontal-outline" title={t('lmc.memory.externalTitle')} body={t(isAdmin ? 'lmc.memory.externalAdminBody' : 'lmc.memory.externalBody')}>
            {isAdmin && tab !== 'admin' ? <View style={{ flexDirection: 'row' }}><MemoryButton testID="memory-external-admin" icon="options-outline" label={t('lmc.memory.externalOpenAdmin')} onPress={() => setTab('admin')} /></View> : null}
        </Notice>
    ) : load.state === 'disabled' ? <Notice testID="memory-disabled" icon="pause-circle-outline" title={t('lmc.memory.disabledTitle')} body={t('lmc.memory.error_memory_disabled')} />
        : config?.memoryBackend === 'dual-shadow' ? <Notice testID="memory-dual" icon="git-compare-outline" body={t('lmc.memory.dualBanner')} />
        : load.state === 'failed' ? <ErrorNotice testID="memory-failed" error={load.error} onRetry={reload} /> : null;

    const tabBar = tabs.length > 1 ? (
        <View style={desktop ? { width: tabs.length * 124 } : { paddingHorizontal: uiSpace.md, paddingBottom: uiSpace.sm }}>
            <SegmentedTabs compact testID="memory-tabs" idPrefix="memory" selected={tab} onSelect={setTab} items={tabs.map((value) => ({ value, label: t(`lmc.memory.tab_${value}` as const) }))} />
        </View>
    ) : null;
    const inset = desktop ? uiSpace.xl : uiSpace.md;
    return (
        <StandalonePage title={t('lmc.memory.title')} testID="memory-page" headerRight={desktop ? tabBar : null}>
            {desktop ? null : tabBar}
            {tab === 'explorer' ? (
                <View nativeID="memory-panel-explorer" style={{ flex: 1, minHeight: 0 }}>
                    {banner ? <View style={{ paddingHorizontal: inset, paddingBottom: uiSpace.sm }}>{banner}</View> : null}
                    {load.state === 'ready' ? (
                        <MemoryExplorer spaces={spaces} snapshots={snapshots} width={width} desktop={desktop} onSpaces={setSpaces} onSnapshot={put} onRefreshSnapshots={refresh} onOpenTokens={() => setTab('tokens')} />
                    ) : load.state === 'loading' ? <View style={{ padding: uiSpace.xl }}><ActivityIndicator color={theme.colors.textSecondary} /></View> : null}
                </View>
            ) : (
                <ScrollView nativeID={`memory-panel-${tab}`} style={[{ flex: 1, minHeight: 0 }, uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: uiSpace.lg, paddingHorizontal: inset, paddingBottom: 40, ...(tab === 'tokens' ? { width: '100%', maxWidth: 880, alignSelf: 'center' } : {}) }}>
                    {banner}
                    {tab === 'tokens' ? (
                        // Without memory there is nothing of one's own to list either; revoking works while another backend is active.
                        load.state === 'ready' || external ? <MemoryMcpTokensPanel spaces={spaces} canIssue={!external} canManageServices={isAdmin || account.isCoAdmin} /> : load.state === 'loading' ? <ActivityIndicator color={theme.colors.textSecondary} /> : null
                    ) : <MemoryAdminPanel config={config} error={configError} spaces={spaces} width={width} onConfig={onConfig} onRetry={() => setConfigAttempt((count) => count + 1)} onImported={() => { reload(); refresh(null); }} />}
                </ScrollView>
            )}
        </StandalonePage>
    );
});

/** Yulor's own memory at `/memory`. Another account starts from nothing, so no text or token outlives a sign-in. */
export const MemoryPage = React.memo(function MemoryPage() {
    const { theme } = useMemoryTheme();
    const { loaded, accountId } = useCurrentLmcAccount();
    if (!loaded) return <StandalonePage title={t('lmc.memory.title')} testID="memory-page"><View style={{ padding: uiSpace.xl }}><ActivityIndicator color={theme.colors.textSecondary} /></View></StandalonePage>;
    return <MemoryWorkspace key={accountId ?? 'owner'} />;
});
