import * as React from 'react';
import { ActivityIndicator, ScrollView, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { Typography } from '@/constants/Typography';
import {
    downloadHubRevision,
    fetchHubResourceRevisions,
    loadHubPreview,
    loadHubRevisionPreview,
    recordHubView,
    restoreHubRevision,
    type HubResource,
    type HubResourceRevision,
    type HubResourceRevisionsResponse,
} from '@/sync/apiNativeHub';
import { getCurrentLanguage, getDateLocale, isChineseLanguage, t } from '@/text';
import { fileSize } from '@/utils/fileSize';
import { LoungeButton } from '../../briefings/loungeControls';
import { isWeb, serif, useLoungePalette, webData, webStyle } from '../../briefings/loungeTheme';
import { usePopoverPresence } from '../../PopoverPresence';
import { showToast } from '../../Toast';
import { FollowUpPanel, PanelRow, ReceiptsPanel, DockPanel, glass } from './HubDockPanels';
import { minimizeLoungeQuickAsk, quickAskExpanded } from '../../briefings/loungeQuickAskStore';
import { HubLayer } from './HubLayer';
import { HubPage } from './HubPage';
import { copyHubAddress, copyHubDirectLink, downloadOriginal, hubActionFailure, openHubLink, openHubRepo, toggleFavorite, toggleLike } from './hubActions';
import { HUB_PANEL_EXIT_MS, installHubStyle, morphFrom, useHubExit, type HubRect } from './hubMotion';
import { useReadingSlot } from './HubMiniature';
import { isHubApp, neighbours } from './hubModel';

type Panel = 'follow' | 'receipts' | 'versions' | 'more' | null;
const IDLE_MS = 4500;

/**
 * An entry over the whole window. The page is on top of nothing else; one pill floats above it and
 * steps aside as soon as reading starts. Escape closes what is open, one thing at a time.
 */
export const HubReader = React.memo(function HubReader({ resource, list, from, executive = false, start = null, initialRevision = null, asking, onAsk, onTurn, onDetails, onClose, children }: {
    resource: HubResource;
    /** What the arrows walk through. */
    list: readonly HubResource[];
    /** The picture it was opened from. */
    from?: HubRect | null;
    /** The Reading Room's three controls instead of the everyday ones. */
    executive?: boolean;
    /** Opens with this panel up. */
    start?: 'follow' | null;
    /** Optional historical revision to preview directly on open. */
    initialRevision?: HubResourceRevision | null;
    asking: boolean;
    /** Floats over the page: the answer to a question asked from here. */
    children?: React.ReactNode;
    onAsk: (revision?: string | null) => void;
    onTurn: (next: HubResource) => void;
    onDetails?: () => void;
    onClose: () => void;
}) {
    const c = useLoungePalette();
    const zh = isChineseLanguage(getCurrentLanguage());
    const insets = useSafeAreaInsets();
    const { width } = useWindowDimensions();
    const roomy = width >= 720;
    const wide = width >= 1040;
    const showShortExecLabels = width >= 440;
    const [panel, setPanel] = React.useState<Panel>(start);
    const [folded, setFolded] = React.useState(false);
    const [activeRev, setActiveRev] = React.useState<HubResourceRevision | null>(initialRevision);
    const [restoring, setRestoring] = React.useState(false);
    const [page, setPage] = React.useState<{ key: string; html: string } | 'failed' | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const sheet = React.useRef<View>(null);
    const { leaving, leave } = useHubExit(onClose);
    // A closed panel stays for its way out, unless the entry it was about is gone too.
    const { mounted: lingering } = usePopoverPresence(panel !== null, HUB_PANEL_EXIT_MS);
    const last = React.useRef<{ panel: Panel; id: string }>({ panel: null, id: '' });
    if (panel) last.current = { panel, id: resource.id };
    const drawn = panel ?? (lingering && last.current.id === resource.id ? last.current.panel : null);
    React.useEffect(() => {
        setActiveRev(initialRevision);
    }, [resource.id, resource.editRevision, initialRevision]);
    const activeRevisionKey = activeRev?.revision ?? resource.editRevision;
    const key = `${resource.id} ${activeRevisionKey}`;
    const { at, previous, next } = neighbours(list, resource.id);
    const hasHistory = (resource.revisionCount ?? 0) > 0;
    const versionBadge = activeRev
        ? (activeRev.versionLabel || (activeRev.versionNumber ? `V${activeRev.versionNumber}` : '旧版'))
        : (resource.versionLabel || `V${resource.versionNumber ?? 1}`);

    React.useLayoutEffect(() => { installHubStyle(); morphFrom(sheet.current, from); }, []);
    useReadingSlot(resource.hosted);
    React.useEffect(() => { void recordHubView(resource.id).catch(() => {}); }, [resource.id]);
    React.useEffect(() => {
        if (!resource.hosted) return;
        let live = true;
        setPage(null);
        const req = activeRev
            ? loadHubRevisionPreview(resource.id, activeRev.revision)
            : loadHubPreview(resource);
        req.then((html) => { if (live) setPage({ key, html }); }, () => { if (live) setPage('failed'); });
        return () => { live = false; };
    }, [key, attempt]);

    // Left alone, the pill steps aside by itself; a panel or the pointer on it keeps it.
    const held = React.useRef(false);
    const [stir, setStir] = React.useState(0);
    React.useEffect(() => {
        if (folded || panel || !resource.hosted) return;
        const timer = setTimeout(() => { if (!held.current) setFolded(true); else setStir((count) => count + 1); }, IDLE_MS);
        return () => clearTimeout(timer);
    }, [folded, panel, stir, resource.id, resource.hosted]);
    const hold = isWeb ? { onPointerEnter: () => { held.current = true; }, onPointerLeave: () => { held.current = false; } } : {};
    const back = () => { if (panel) setPanel(null); else leave(); };
    // Whoever scrolls the page is not on the pill. A half-written follow-up stays, as a phone's keyboard scrolls the page too.
    const scrolled = () => { if (panel === 'follow') return; held.current = false; setPanel(null); setFolded(true); };
    const toggle = (name: Exclude<Panel, null>) => setPanel((open) => (open === name ? null : name));
    const turn = (to: HubResource | null) => { if (to) { setPanel(null); setActiveRev(null); onTurn(to); } };
    const dockWidth = Math.min(width - 24, 960);

    const restoreActive = async () => {
        if (!activeRev || restoring) return;
        setRestoring(true);
        try {
            const restored = await restoreHubRevision(resource.id, activeRev.revision, resource.editRevision);
            setActiveRev(null);
            const verText = restored.versionLabel || (restored.versionNumber ? `V${restored.versionNumber}` : '');
            const msg = restored.reviewStatus === 'pending'
                ? (zh ? `已恢复为 ${verText || '新版'}（原受限快照），已转入待本人确认公开，暂仅自己可见` : `Restored ${verText || 'latest'} (previously restricted) — awaiting your confirmation before colleagues can view`)
                : (zh ? `已恢复为最新版 ${verText}`.trim() : `Restored as ${verText || 'latest'}`);
            showToast(msg, 'success');
        } catch (err) {
            showToast(hubActionFailure(err), 'error');
        } finally {
            setRestoring(false);
        }
    };

    return (
        <HubLayer onClose={back} leaving={leaving}>
            <View {...webData({ lmcHubFade: 'true' })} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: c.band, opacity: 0.6 }} />
            <View ref={sheet} {...webData({ lmcHubReader: 'true' })} testID="hub-reader" role="dialog" aria-label={resource.name} style={[{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, overflow: 'hidden', backgroundColor: c.canvas, paddingTop: isWeb ? 0 : insets.top }, webStyle({ willChange: 'transform' })]}>
                {!resource.hosted ? <LinkSheet resource={resource} />
                    : page === 'failed' ? (
                        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, padding: 24 }}>
                            <Text style={{ fontSize: 22, lineHeight: 32, color: c.ink, textAlign: 'center', ...serif }}>{t('lmc.hub.pageFailed')}</Text>
                            <LoungeButton testID="hub-reader-retry" kind="outline" label={t('common.retry')} onPress={() => setAttempt((count) => count + 1)} />
                        </View>
                    ) : page?.key === key ? <HubPage key={key} html={page.html} title={resource.name} onScroll={scrolled} onEscape={() => { if (quickAskExpanded()) minimizeLoungeQuickAsk(); else back(); }} />
                        : <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={c.sub} /></View>}
            </View>
            {activeRev ? (
                <View pointerEvents="box-none" style={{ position: 'absolute', top: Math.max(12, insets.top + 8), left: 12, right: 12, alignItems: 'center' }}>
                    <View testID="hub-reader-history-banner" style={[{ maxWidth: 680, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }, glass.plate]}>
                        <Ionicons name="time-outline" size={16} color={glass.ink} />
                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: glass.ink, ...Typography.default('semiBold') }}>
                            {zh ? `历史版本 ${versionBadge}` : `Version ${versionBadge}`}
                        </Text>
                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: glass.sub }}>
                            {new Date(activeRev.savedAt).toLocaleString(getDateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 'auto' }}>
                            <Pressable testID="hub-reader-back-latest" accessibilityRole="button" onPress={() => setActiveRev(null)} style={{ height: 28, borderRadius: 14, paddingHorizontal: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: glass.ink }}>
                                <Text style={{ fontSize: 12, color: 'rgba(24,24,27,1)', ...Typography.default('semiBold') }}>{zh ? '切回最新版' : 'Latest'}</Text>
                            </Pressable>
                            {resource.canEdit && activeRev.hasAsset ? (
                                <Pressable testID="hub-reader-restore-rev" accessibilityRole="button" disabled={restoring} onPress={() => void restoreActive()} style={{ height: 28, borderRadius: 14, paddingHorizontal: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: glass.strong }}>
                                    <BusySlot busy={restoring} color={glass.ink}><Text style={{ fontSize: 12, color: glass.ink }}>{zh ? '恢复为此版' : 'Restore'}</Text></BusySlot>
                                </Pressable>
                            ) : null}
                            {isWeb && resource.canDownload && activeRev.hasAsset ? (
                                <Pressable testID="hub-reader-download-rev" accessibilityRole="button" onPress={() => void downloadHubRevision(resource, activeRev).catch((e) => showToast(hubActionFailure(e), 'error'))} style={{ height: 28, borderRadius: 14, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: glass.soft }}>
                                    <Ionicons name="download-outline" size={14} color={glass.ink} />
                                </Pressable>
                            ) : null}
                        </View>
                    </View>
                </View>
            ) : null}
            <View pointerEvents="box-none" style={{ position: 'absolute', left: 12, right: 12, bottom: Math.max(16, insets.bottom + 8), alignItems: 'center', gap: 10 }}>
                {drawn ? <View key={drawn} pointerEvents="box-none" {...(panel ? {} : webData({ lmcHubLeaving: 'true' }))} style={{ width: '100%', alignItems: 'center' }}>
                {drawn === 'follow' ? <FollowUpPanel key={resource.id} resource={resource} onDone={() => setPanel(null)} /> : null}
                {drawn === 'receipts' ? <ReceiptsPanel key={resource.id} resource={resource} onLeave={leave} /> : null}
                {drawn === 'versions' ? (
                    <VersionsPanel
                        key={resource.id}
                        resource={resource}
                        activeRevision={activeRev?.revision ?? null}
                        onPick={(rev) => { setActiveRev(rev); setPanel(null); }}
                    />
                ) : null}
                {drawn === 'more' ? (
                    <DockPanel testID="hub-reader-more-panel" title={resource.name} width={300}>
                        <View style={{ gap: 2 }}>
                            {!roomy && resource.hosted && hasHistory ? (
                                <PanelRow
                                    testID="hub-reader-more-versions"
                                    icon="layers-outline"
                                    label={zh ? `切换版本 · ${versionBadge}` : `Versions · ${versionBadge}`}
                                    onPress={() => setPanel('versions')}
                                />
                            ) : null}
                            <PanelRow testID="hub-reader-like" icon={resource.likedByMe ? 'heart' : 'heart-outline'} label={resource.likedByMe ? t('lmc.hub.unlike') : t('lmc.hub.like')} onPress={() => void toggleLike(resource)} />
                            {isWeb && (resource.hosted || resource.kind === 'hosted_bundle') && resource.canDownload ? <PanelRow testID="hub-reader-download" icon="download-outline" label={t('lmc.hub.download')} onPress={() => void (activeRev ? downloadHubRevision(resource, activeRev) : downloadOriginal(resource))} /> : null}
                            <PanelRow testID="hub-reader-copy" icon="copy-outline" label={t('lmc.hub.copyLink')} onPress={() => void copyHubAddress(resource)} />
                            {resource.appDirectUrl ? <PanelRow testID="hub-reader-copy-direct" icon="link-outline" label={zh ? '复制应用直达链接' : 'Copy direct app link'} onPress={() => void copyHubDirectLink(resource)} /> : null}
                            {resource.repoUrl ? <PanelRow testID="hub-reader-repo" icon="git-branch-outline" label={zh ? '打开代码仓库' : 'Open repository'} onPress={() => void openHubRepo(resource)} /> : null}
                            {onDetails ? <PanelRow testID="hub-reader-details" icon="information-circle-outline" label={t('lmc.hub.details')} onPress={() => { setPanel(null); onDetails(); }} /> : null}
                        </View>
                    </DockPanel>
                ) : null}
                </View> : null}
                <View testID="hub-dock" {...hold} {...webData({ lmcHubDock: 'true', folded: String(folded) })} aria-hidden={folded} style={[{ maxWidth: dockWidth, borderRadius: 27, padding: 5, flexDirection: 'row', alignItems: 'center', gap: 2 }, glass.plate, !isWeb && folded ? { display: 'none' } : null]}>
                    {list.length > 1 && (roomy || !executive) ? (
                        <>
                            <DockButton testID="hub-reader-previous" icon="chevron-back" label={t('lmc.hub.previous')} disabled={!previous} hidden={folded} onPress={() => turn(previous)} />
                            {roomy && at >= 0 ? <Text testID="hub-reader-position" style={{ minWidth: 44, textAlign: 'center', fontSize: 12, lineHeight: 18, color: glass.sub, fontVariant: ['tabular-nums'] }}>{at + 1} / {list.length}</Text> : null}
                            <DockButton testID="hub-reader-next" icon="chevron-forward" label={t('lmc.hub.next')} disabled={!next} hidden={folded} onPress={() => turn(next)} />
                            <Rule />
                        </>
                    ) : null}
                    <DockButton
                        testID="hub-reader-ask"
                        icon="sparkles-outline"
                        text={wide ? t('lmc.hub.ask') : (roomy || (executive && showShortExecLabels && !(resource.hosted && hasHistory))) ? t('lmc.hub.askShort') : undefined}
                        label={t('lmc.hub.ask')}
                        busy={asking}
                        hidden={folded}
                        onPress={() => onAsk(activeRev?.revision ?? null)}
                    />
                    {resource.hosted && hasHistory && (roomy || executive) ? (
                        <DockButton
                            testID="hub-reader-versions"
                            icon="layers-outline"
                            text={wide ? versionBadge : undefined}
                            textMaxWidth={72}
                            label={zh ? `切换版本 (${versionBadge})` : `Versions (${versionBadge})`}
                            open={panel === 'versions'}
                            hidden={folded}
                            onPress={() => toggle('versions')}
                        />
                    ) : null}
                    {executive ? (
                        <>
                            <DockButton
                                testID="hub-reader-follow"
                                icon="paper-plane-outline"
                                text={wide ? t('lmc.hub.followUp') : (roomy || showShortExecLabels) ? t('lmc.hub.followShort') : undefined}
                                label={t('lmc.hub.followUp')}
                                open={panel === 'follow'}
                                hidden={folded}
                                onPress={() => toggle('follow')}
                            />
                            <DockButton
                                testID="hub-reader-receipts"
                                icon="checkmark-done-outline"
                                text={wide ? t('lmc.hub.receiptsAndControls') : (roomy || showShortExecLabels) ? t('lmc.hub.receiptsShort') : undefined}
                                label={t('lmc.hub.receiptsAndControls')}
                                open={panel === 'receipts'}
                                hidden={folded}
                                onPress={() => toggle('receipts')}
                            />
                        </>
                    ) : (
                        <>
                            <DockButton testID="hub-reader-favorite" icon={resource.favorite ? 'star' : 'star-outline'} label={resource.favorite ? t('lmc.hub.unfavorite') : t('lmc.hub.favorite')} pressed={resource.favorite} hidden={folded} onPress={() => void toggleFavorite(resource)} />
                            {resource.canEdit || resource.canExecutiveControl ? <DockButton testID="hub-reader-receipts" icon="checkmark-done-outline" label={t('lmc.hub.receipts')} open={panel === 'receipts'} hidden={folded} onPress={() => toggle('receipts')} /> : null}
                            <DockButton testID="hub-reader-more" icon="ellipsis-horizontal" label={t('lmc.hub.more')} open={panel === 'more'} hidden={folded} onPress={() => toggle('more')} />
                        </>
                    )}
                    <Rule />
                    {roomy && resource.hosted ? (
                        <>
                            <DockButton testID="hub-reader-fold" icon="chevron-down" label={t('lmc.hub.foldBar')} hidden={folded} onPress={() => { setPanel(null); held.current = false; setFolded(true); }} />
                            <Rule />
                        </>
                    ) : null}
                    <DockButton
                        testID="hub-reader-close"
                        icon="arrow-back-outline"
                        text={wide ? t('lmc.hub.backToHub') : roomy ? t('lmc.hub.backToHubShort') : undefined}
                        textMaxWidth={128}
                        label={t('lmc.hub.backToHub')}
                        hidden={folded}
                        onPress={leave}
                    />
                </View>
            </View>
            {isWeb || folded ? (
                <View pointerEvents={folded ? 'box-none' : 'none'} aria-hidden={!folded} {...webData({ lmcHubFold: 'true', folded: String(folded) })} style={{ position: 'absolute', left: 0, right: 0, bottom: Math.max(16, insets.bottom + 8), alignItems: 'center' }}>
                    <View style={[{ borderRadius: 20 }, glass.plate]}>
                        <Pressable testID="hub-reader-unfold" accessibilityRole="button" accessibilityLabel={t('lmc.hub.unfoldBar')} disabled={!folded} tabIndex={folded ? 0 : -1} onPress={() => setFolded(false)} {...(isWeb ? { onHoverIn: () => { if (folded) setFolded(false); } } : {})}
                            style={{ width: 64, height: 32, borderRadius: 19, alignItems: 'center', justifyContent: 'center' }}>
                            <Ionicons name="chevron-up" size={17} color={glass.ink} />
                        </Pressable>
                    </View>
                </View>
            ) : null}
            {children}
        </HubLayer>
    );
});

function VersionsPanel({
    resource,
    activeRevision,
    onPick,
}: {
    resource: HubResource;
    activeRevision: string | null;
    onPick: (rev: HubResourceRevision | null) => void;
}) {
    const zh = isChineseLanguage(getCurrentLanguage());
    const [data, setData] = React.useState<HubResourceRevisionsResponse | null>(null);
    const [failed, setFailed] = React.useState(false);
    React.useEffect(() => {
        let live = true;
        setFailed(false);
        fetchHubResourceRevisions(resource.id).then(
            (res) => { if (live) setData(res); },
            () => { if (live) setFailed(true); },
        );
        return () => { live = false; };
    }, [resource.id, resource.editRevision]);

    const fmt = (ts: number) => new Date(ts).toLocaleString(getDateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    return (
        <DockPanel testID="hub-versions-panel" title={zh ? '切换版本' : 'Versions'} width={340}>
            {!data ? (
                <Text style={{ fontSize: 13, lineHeight: 20, color: glass.sub }}>{failed ? t('lmc.hub.revLoadFailed') : t('common.loading')}</Text>
            ) : (
                <ScrollView style={{ maxHeight: 240 }} contentContainerStyle={{ gap: 4 }}>
                    {[{ rev: data.current, isCurrent: true }, ...data.revisions.map((rev) => ({ rev, isCurrent: false }))].map(({ rev, isCurrent }, idx) => {
                        const selected = isCurrent ? activeRevision === null : activeRevision === rev.revision;
                        const playable = isCurrent || rev.hasAsset === true;
                        const tag = rev.versionLabel || `V${rev.versionNumber ?? Math.max(1, data.revisions.length + 1 - idx)}`;
                        return (
                            <Pressable
                                key={`${rev.revision}-${idx}`}
                                testID={`hub-reader-ver-${idx}`}
                                accessibilityRole="button"
                                disabled={!playable}
                                onPress={() => onPick(isCurrent ? null : rev)}
                                style={{
                                    borderRadius: 12,
                                    paddingHorizontal: 10,
                                    paddingVertical: 8,
                                    gap: 2,
                                    backgroundColor: selected ? glass.strong : 'transparent',
                                    opacity: playable ? 1 : 0.45,
                                }}
                            >
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                                    <Text style={{ fontSize: 13, lineHeight: 18, color: glass.ink, ...Typography.default('semiBold') }}>
                                        {tag}{isCurrent ? (zh ? ' · 最新' : ' · Latest') : ''}
                                    </Text>
                                    <Text style={{ fontSize: 11, lineHeight: 16, color: glass.sub, fontVariant: ['tabular-nums'] }}>
                                        {[fmt(rev.savedAt), rev.size ? fileSize(rev.size) : null].filter(Boolean).join(' · ')}
                                    </Text>
                                    {selected ? <Ionicons name="checkmark" size={15} color={glass.ink} style={{ marginLeft: 'auto' }} /> : null}
                                </View>
                                {rev.changeNote ? (
                                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 17, color: glass.sub }}>{rev.changeNote}</Text>
                                ) : !playable ? (
                                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: glass.sub }}>{zh ? '早期快照未归档正文' : 'Metadata only'}</Text>
                                ) : null}
                            </Pressable>
                        );
                    })}
                </ScrollView>
            )}
        </DockPanel>
    );
}

const Rule = () => <View style={{ width: 1, height: 20, marginHorizontal: 4, backgroundColor: glass.line }} />;

function DockButton({ icon, label, text, textMaxWidth = 148, onPress, disabled = false, busy = false, open, pressed, hidden, testID }: {
    icon: keyof typeof Ionicons.glyphMap; label: string; text?: string; textMaxWidth?: number; onPress: () => void; disabled?: boolean; busy?: boolean; open?: boolean; pressed?: boolean; hidden: boolean; testID: string;
}) {
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} tooltip={text ? undefined : label} tabIndex={hidden ? -1 : 0} disabled={disabled || busy}
            accessibilityState={{ disabled: disabled || busy, busy, ...(open === undefined ? {} : { expanded: open }) }} {...(pressed === undefined ? {} : { 'aria-pressed': pressed })} onPress={onPress}
            style={{ height: 42, minWidth: 42, borderRadius: 21, paddingHorizontal: text ? 13 : 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, backgroundColor: open ? glass.strong : 'transparent', opacity: disabled ? 0.32 : 1 }}>
            <BusySlot busy={busy} color={glass.ink} gap={7}>
                <Ionicons name={icon} size={17} color={glass.ink} />
                {text ? <Text numberOfLines={1} style={{ maxWidth: textMaxWidth, fontSize: 13, lineHeight: 18, color: glass.ink, ...Typography.default() }}>{text}</Text> : null}
            </BusySlot>
        </Pressable>
    );
}

/** A link or an app leads elsewhere, so there is no page to show: what is known about it, and the way there. */
export function LinkSheet({ resource }: { resource: HubResource }) {
    const c = useLoungePalette();
    const zh = isChineseLanguage(getCurrentLanguage());
    const app = isHubApp(resource);
    const [opening, setOpening] = React.useState(false);
    const open = async () => { setOpening(true); try { await openHubLink(resource); } finally { setOpening(false); } };
    const address = app ? resource.appDirectUrl : resource.url;
    return (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 }}>
            <View style={{ width: '100%', maxWidth: 620, gap: 18 }}>
                <Text style={{ fontSize: 13, lineHeight: 20, color: c.mute }}>{resource.project} · {resource.type}</Text>
                <Text accessibilityRole="header" style={{ fontSize: 34, lineHeight: 46, color: c.ink, ...serif }}>{resource.name}</Text>
                {resource.conclusion || resource.description ? <Text style={{ fontSize: 16, lineHeight: 27, color: c.sub }}>{resource.conclusion || resource.description}</Text> : null}
                {address ? <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 20, color: c.mute }}>{address}</Text> : null}
                {app && !address ? <Text testID="hub-app-unavailable" style={{ fontSize: 13, lineHeight: 20, color: c.mute }}>{zh ? '站点尚未配置独立应用域名，配置后即可打开。' : 'This server has no separate address for apps yet. It opens once an administrator sets one.'}</Text> : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 6 }}>
                    <LoungeButton testID="hub-open-link" kind="primary" size={44} icon="open-outline" busy={opening} disabled={app && !address} label={app ? (zh ? '打开应用' : 'Open app') : t('lmc.hub.openLink')} onPress={() => void open()} />
                    {app && address ? <LoungeButton testID="hub-copy-direct" kind="outline" size={44} icon="copy-outline" label={zh ? '复制直达链接' : 'Copy direct link'} onPress={() => void copyHubDirectLink(resource)} /> : null}
                    {resource.repoUrl ? <LoungeButton testID="hub-open-repo" kind="outline" size={44} icon="git-branch-outline" label={zh ? '代码仓库' : 'Repository'} onPress={() => void openHubRepo(resource)} /> : null}
                </View>
            </View>
        </View>
    );
}
