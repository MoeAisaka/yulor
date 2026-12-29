import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useNavigation, useRouter } from 'expo-router';
import { fetchHubResource, fetchHubResourceRevisions, findHubResource, loadHubLibrary, useNativeHubStore, type HubResourceRevision } from '@/sync/apiNativeHub';
import type { ResourceHubError } from '@/sync/apiResourceHub';
import { t } from '@/text';
import { Notice } from '../../briefings/ExecutiveLounge';
import { isWeb, useLoungePalette, useLoungeSerifFont } from '../../briefings/loungeTheme';
import { LoungeQuickAskOverlay } from '../../briefings/LoungeQuickAskOverlay';
import { installLoungeStyle } from '../../briefings/loungeMotion';
import { useExecutiveAsk } from '../../briefings/useExecutiveAsk';
import { useHubAsk } from './hubActions';
import { EVERYTHING, filterHubResources, hubDays } from './hubModel';
import { openHubEditor } from './hubDialogs';
import { HubDetailsSheet } from './HubInspector';
import { HubReader } from './HubReader';

function readInitialRevisionParam(): string | null {
    if (!isWeb || typeof window === 'undefined' || !window.location?.search) return null;
    const rev = new URLSearchParams(window.location.search).get('rev')?.trim();
    return rev || null;
}

export const HubEntryPage = React.memo(function HubEntryPage({ id }: { id: string }) {
    const c = useLoungePalette();
    useLoungeSerifFont();
    const router = useRouter();
    const navigation = useNavigation();
    const focused = useIsFocused();
    const state = useNativeHubStore();
    const [fetched, setFetched] = React.useState<{ id: string; failed: 'gone' | 'network' | null } | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const [details, setDetails] = React.useState(false);
    const [initialRevision, setInitialRevision] = React.useState<HubResourceRevision | null>(null);
    const { ask } = useExecutiveAsk({ mode: 'floating' });
    const { busy, askAbout } = useHubAsk(ask);
    React.useLayoutEffect(installLoungeStyle, []);
    React.useEffect(() => {
        let live = true;
        setFetched(null);
        setInitialRevision(null);
        const requestedRev = readInitialRevisionParam();
        // The list first: an entry is put into it, and the arrows walk through it.
        void loadHubLibrary().then(() => fetchHubResource(id)).then(
            async () => {
                if (requestedRev && typeof fetchHubResourceRevisions === 'function') {
                    try {
                        const res = await fetchHubResourceRevisions(id);
                        const matched = res.revisions.find((r) => r.revision === requestedRev) ?? null;
                        if (live) setInitialRevision(matched);
                    } catch { /* fallback to latest revision */ }
                }
                if (live) setFetched({ id, failed: null });
            },
            (error: ResourceHubError) => { if (live) setFetched({ id, failed: error?.status === 0 || error?.status >= 500 ? 'network' : 'gone' }); },
        );
        return () => { live = false; };
    }, [id, attempt]);
    const resource = findHubResource(state, id);
    const list = React.useMemo(() => hubDays(filterHubResources(state.library?.resources ?? [], EVERYTHING, null)).flatMap((day) => day.items), [state.library]);
    const close = () => {
        // A link opened directly has the landing page beneath it, and that only leads on to a new chat.
        const history = navigation.getState();
        const beneath = history?.routes[history.index - 1]?.name;
        if (router.canGoBack() && beneath !== 'index') router.back(); else router.replace('/resources');
    };

    if (!resource && fetched?.id === id && fetched.failed === 'gone') return <Notice title={t('lmc.hub.goneTitle')} body={t('lmc.hub.gone')} action={t('lmc.hub.title')} onPress={() => router.replace('/resources')} />;
    if (!resource && fetched?.id === id && fetched.failed === 'network') return <Notice title={t('lmc.hub.unreachable')} body={t('lmc.hub.unreachableBody')} action={t('common.retry')} onPress={() => setAttempt((count) => count + 1)} />;
    return (
        <View testID="hub-entry" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.canvas }}>
            {/* Another screen on top must not find the reader still covering the window. */}
            {resource && focused
                ? <HubReader resource={resource} list={list} initialRevision={initialRevision} asking={busy === resource.id} onAsk={(rev) => void askAbout(resource, rev)} onTurn={(next) => { setInitialRevision(null); router.setParams({ id: next.id }); }} onDetails={() => setDetails(true)} onClose={close}><LoungeQuickAskOverlay lift={60} /></HubReader>
                : <ActivityIndicator color={c.sub} />}
            {resource && focused && details ? <HubDetailsSheet resource={resource} list={list} asking={busy === resource.id} onAsk={() => void askAbout(resource).then((started) => { if (started) setDetails(false); })} onTurn={(next) => { setInitialRevision(null); router.setParams({ id: next.id }); }} onRead={(_from, rev) => { setInitialRevision(rev ?? null); setDetails(false); }} onEdit={isWeb && resource.canEdit ? () => openHubEditor(resource) : null} onClose={() => setDetails(false)} /> : null}
        </View>
    );
});
