import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { uiFont, uiSpace, uiSettingsFont, uiSettingsCardRadius } from '@/components/ui/tokens';
import { t } from '@/text';
import { isStaleChunkLoadError, reloadForFreshBundle, staleChunkCopy } from '@/utils/lmc/chunkLoadRecovery';
import { usePaneInset } from './flatSettings';
import { SettingsButton } from './settingsPrimitives';

/** A bundle that did not arrive: offline, or replaced by a newer release. */
class PaneLoadError extends Error {}

type Loaded<P> = { default: React.ComponentType<P> };

interface PaneLoader<P> {
    load: () => Promise<Loaded<P>>;
    prefetch: () => void;
}

function paneLoader<P>(importPane: () => Promise<React.ComponentType<P>>): PaneLoader<P> {
    let pending: Promise<Loaded<P>> | null = null;
    let ready: Loaded<P> | null = null;
    const load = (): Promise<Loaded<P>> => {
        // React reads a synchronous thenable without suspending, so a prefetched
        // pane appears in the same frame instead of flashing the placeholder.
        if (ready) {
            const loaded = ready;
            return { then: (resolve: (value: Loaded<P>) => unknown) => resolve(loaded) } as unknown as Promise<Loaded<P>>;
        }
        pending ??= importPane().then(
            (component) => (ready = { default: component }),
            (error) => {
                pending = null;
                throw new PaneLoadError(error instanceof Error ? error.message : String(error));
            },
        );
        return pending;
    };
    return { load, prefetch: () => { if (!ready) load().catch(() => {}); } };
}

/** Holds the pane's place on the same background; content, not a spinner, is what should draw the eye. */
export function SettingsPaneFallback() {
    const { theme } = useUnistyles();
    const inset = usePaneInset();
    const block = theme.dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.035)';
    return (
        <View
            testID="settings-pane-fallback"
            accessibilityState={{ busy: true }}
            accessibilityLabel={t('common.loading')}
            {...(Platform.OS === 'web' ? ({ dataSet: { lmcSkeletonPulse: 'true' } } as object) : {})}
            style={{ flex: 1, paddingHorizontal: inset, paddingVertical: uiSpace.lg, gap: uiSpace.md }}
        >
            {[40, 96, 96].map((height, index) => (
                <View key={index} style={{ height, borderRadius: uiSettingsCardRadius, backgroundColor: block }} />
            ))}
        </View>
    );
}

class PaneErrorBoundary extends React.Component<{ onRetry: () => void; children: React.ReactNode }, { error: unknown }> {
    state = { error: null as unknown };

    static getDerivedStateFromError(error: unknown) {
        return { error };
    }

    render() {
        const { error } = this.state;
        if (error === null) return this.props.children;
        // Only a failed download is ours to explain; a crash inside the pane is a real bug.
        if (!(error instanceof PaneLoadError)) throw error;
        return <PaneLoadFailed stale={isStaleChunkLoadError(error)} onRetry={this.props.onRetry} />;
    }
}

function PaneLoadFailed({ stale, onRetry }: { stale: boolean; onRetry: () => void }) {
    const { theme } = useUnistyles();
    const copy = staleChunkCopy();
    return (
        <View testID="settings-pane-load-failed" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: uiSpace.md, padding: uiSpace.xl }}>
            <Text style={{ ...uiSettingsFont.body, color: theme.colors.textSecondary, textAlign: 'center' }}>
                {stale ? copy.body : t('lmc.menu.retryHint')}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                {stale ? <SettingsButton label={copy.reload} onPress={reloadForFreshBundle} testID="settings-pane-reload" /> : null}
                <SettingsButton label={t('common.retry')} onPress={onRetry} testID="settings-pane-retry" />
            </View>
        </View>
    );
}

function lazyPane<P extends object>(loader: PaneLoader<P>): React.ComponentType<P> {
    return function LazyPane(props: P) {
        const [attempt, setAttempt] = React.useState(0);
        // A rejected React.lazy stays rejected, so each attempt needs its own.
        const Pane = React.useMemo(() => React.lazy(loader.load) as unknown as React.ComponentType<P>, [attempt]);
        return (
            <PaneErrorBoundary key={attempt} onRetry={() => setAttempt((n) => n + 1)}>
                <React.Suspense fallback={<SettingsPaneFallback />}>
                    <Pane {...props} />
                </React.Suspense>
            </PaneErrorBoundary>
        );
    };
}

const loaders = {
    access: paneLoader<{ onClose?: () => void }>(() => import('./MultiAccessPane').then((m) => m.MultiAccessPane)),
    marketplace: paneLoader<React.ComponentProps<typeof import('./MarketplacePane').MarketplacePane>>(() => import('./MarketplacePane').then((m) => m.MarketplacePane)),
    members: paneLoader<{ onClose?: () => void }>(() => import('../MembersDialog').then((m) => m.MembersDialog)),
    devices: paneLoader<{ onNavigate?: () => void }>(() => import('./DevicesUpgradePane').then((m) => m.DevicesUpgradePane)),
    lanSsh: paneLoader<{ onClose?: () => void }>(() => import('../LanSshGuideDialog').then((m) => m.LanSshGuideDialog)),
    sharing: paneLoader<React.ComponentProps<typeof import('../ResourceSharingDialog').ResourceSharingDialog>>(() => import('../ResourceSharingDialog').then((m) => m.ResourceSharingDialog)),
    sharingList: paneLoader<{ ownerId?: string; onClose?: () => void }>(() => import('../ResourceSharingDialog').then((m) => m.ResourceSharingList)),
    holidayFrames: paneLoader<{ embedded?: boolean }>(() => import('./HolidayFrameMenu').then((m) => m.HolidayFrameMenu)),
    community: paneLoader<object>(() => import('./CommunityFeaturesPane').then((m) => m.CommunityFeaturesPane)),
    notifications: paneLoader<object>(() => import('./NotificationsPane').then((m) => m.NotificationsPane)),
    changelog: paneLoader<{ onClose?: () => void }>(() => import('../ChangelogDialog').then((m) => m.ChangelogDialog)),
    machine: paneLoader<{ machineId: string; onClose?: () => void }>(() => import('../MachineDialog').then((m) => m.MachineDialog)),
};

export const LazyMultiAccessPane = lazyPane(loaders.access);
export const LazyMarketplacePane = lazyPane(loaders.marketplace);
export const LazyMembersDialog = lazyPane(loaders.members);
export const LazyDevicesUpgradePane = lazyPane(loaders.devices);
export const LazyLanSshGuideDialog = lazyPane(loaders.lanSsh);
export const LazyResourceSharingDialog = lazyPane(loaders.sharing);
export const LazyResourceSharingList = lazyPane(loaders.sharingList);
export const LazyHolidayFrameMenu = lazyPane(loaders.holidayFrames);
export const LazyCommunityFeaturesPane = lazyPane(loaders.community);
export const LazyNotificationsPane = lazyPane(loaders.notifications);
export const LazyChangelogDialog = lazyPane(loaders.changelog);
export const LazyMachineDialog = lazyPane(loaders.machine);

/** A section and the pages one press further in, so the next step is ready too. */
const SECTION_PANES: Record<string, Array<keyof typeof loaders>> = {
    access: ['access'],
    notifications: ['notifications'],
    marketplace: ['marketplace'],
    community: ['community'],
    members: ['members', 'sharingList'],
    devices: ['devices', 'lanSsh', 'machine'],
    account: ['sharingList', 'sharing', 'holidayFrames'],
    appearance: ['holidayFrames'],
    about: ['changelog'],
};

/** Call when a section is hovered, focused, pressed or opened. Cheap to repeat. */
export function prefetchSettingsSection(section: string) {
    for (const key of SECTION_PANES[section] ?? []) loaders[key].prefetch();
}

/** Resolves once every pane is in memory. Used where a placeholder must not show at all. */
export function preloadSettingsPanes(): Promise<unknown> {
    return Promise.all(Object.values(loaders).map((loader) => loader.load()));
}
