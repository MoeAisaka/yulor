import * as React from 'react';
import { useRouter } from 'expo-router';
import { ActivityIndicator, Image, ScrollView, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { BriefingIssue } from '@/sync/apiBriefings';
import { t } from '@/text';
import { composeBriefingAsk, formatIssueNumber, neighbourIssue, readerImageWidth, segmentOffset, turnDirection, zoomSettleScale, type ReaderZoom } from '@/utils/lmc/briefingsViewModel';
import { markRead } from './briefingsStore';
import { canDownloadBriefing, downloadBriefing } from './downloadBriefing';
import { EvidenceDrawer, EvidenceReader, useEvidence } from './BriefingEvidence';
import { IssueCover } from './IssueCover';
import { AskCapsule, LoungeButton } from './loungeControls';
import { KpiGrid } from './LoungeSections';
import { Appear, ProgressLine, installLoungeStyle, play, useScrollProgress, type LoungeMotion } from './loungeMotion';
import { LOUNGE_MASTHEAD_HEIGHT, isWeb, isZh, serif, useBriefingImage, useLoungePalette, useLoungeSerifFont, webData, webStyle } from './loungeTheme';
import { useDesktopPane } from '../desktopShell';
import { LoungeQuickAskOverlay } from './LoungeQuickAskOverlay';
import { WeeklyTopicsStrip } from './WeeklyTopicsStrip';
import { topicAsk, weeklyTopicsOf } from './weeklyTopics';
import { quickAskExpanded } from './loungeQuickAskStore';
import { useExecutiveAsk } from './useExecutiveAsk';
import { hubEntryUrl, openHubPathInNewTab } from '../resourceHub/native/hubNewTab';

const BAR = LOUNGE_MASTHEAD_HEIGHT;
const ZOOM_GAP = 2;

/**
 * One issue, full screen. Left and right turn to the neighbouring issues. Escape puts away what lies
 * on top, one thing at a time: the answer card, a document, the list of documents, the question, the issue.
 */
export const BriefingReaderModal = React.memo(function BriefingReaderModal({ issue, issues, active, sharedKnowledge = false, onTurn, onClose }: {
    issue: BriefingIssue;
    /** Shelf order, newest first. */
    issues: BriefingIssue[];
    /** False while another screen covers this one, so it stops listening to the keyboard. */
    active: boolean;
    /** The team has shared knowledge a question may draw on. */
    sharedKnowledge?: boolean;
    onTurn: (issue: BriefingIssue) => void;
    onClose: () => void;
}) {
    const c = useLoungePalette();
    useLoungeSerifFont();
    const zh = isZh();
    const router = useRouter();
    const { height } = useWindowDimensions();
    const { width } = useDesktopPane();
    const insets = useSafeAreaInsets();
    const roomy = width >= 900;
    const [zoom, setZoom] = React.useState<ReaderZoom>('fit');
    const [asking, setAsking] = React.useState(false);
    const { ask, pending } = useExecutiveAsk();
    const evidence = useEvidence(issue.linkedResources);
    const [listing, setListing] = React.useState(false);
    const [documentId, setDocumentId] = React.useState<string | null>(null);
    // Another screen on top must not find a document still covering the window.
    const openDocument = active ? evidence.find((item) => item.id === documentId) ?? null : null;
    const covered = openDocument !== null;
    const closeList = React.useCallback(() => setListing(false), []);
    const image = useBriefingImage(issue.fullImageUrl ?? issue.coverImageUrl);
    const newer = neighbourIssue(issues, issue.id, -1);
    const older = neighbourIssue(issues, issue.id, 1);
    const number = formatIssueNumber(issue.issueNumber);
    const stageRef = React.useRef<View | null>(null);
    const rootRef = React.useRef<View>(null);
    const pageRef = React.useRef<View>(null);
    const progress = useScrollProgress();
    const attachStage = React.useCallback((node: View | null) => { stageRef.current = node; progress.attach(node); }, [progress.attach]);

    React.useEffect(() => { if (active) void markRead(issue); }, [issue.id, active]);
    React.useEffect(() => {
        setAsking(false);
        setListing(false);
        setDocumentId(null);
        const stage = stageRef.current as unknown as HTMLElement | null;
        if (isWeb && stage) stage.scrollTop = 0;
    }, [issue.id]);

    React.useEffect(() => {
        // A document covers the window and answers for itself.
        if (!isWeb || !active || covered) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
            const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName));
            if (event.key === 'Escape') {
                // The Quick Ask card lies on top and answers first.
                if (quickAskExpanded()) return;
                event.preventDefault();
                event.stopPropagation();
                if (listing) setListing(false); else if (asking) setAsking(false); else onClose();
            } else if (!typing && !listing && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
                const next = event.key === 'ArrowLeft' ? newer : older;
                if (!next) return;
                event.preventDefault();
                onTurn(next);
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [active, asking, covered, listing, newer, older, onClose, onTurn]);

    const gutter = roomy ? 88 : 12;
    const imageWidth = readerImageWidth(zoom, width - gutter * 2, image.width);

    React.useLayoutEffect(() => {
        installLoungeStyle();
        return play(rootRef.current, 'fade');
    }, []);
    // Opening rises; after that each issue comes in from the side it stands on. A picture that is still
    // on its way makes the same entrance when it arrives.
    const shownId = React.useRef<string | null>(null);
    const entrance = React.useRef<LoungeMotion>('open');
    const loading = image.state === 'loading';
    React.useLayoutEffect(() => {
        if (shownId.current && shownId.current !== issue.id) entrance.current = turnDirection(issues, shownId.current, issue.id) ?? 'open';
        shownId.current = issue.id;
        play(pageRef.current, entrance.current);
        progress.refresh();
    }, [issue.id, loading]);
    const settled = React.useRef({ zoom, width: imageWidth });
    React.useLayoutEffect(() => {
        const before = settled.current;
        settled.current = { zoom, width: imageWidth };
        if (before.zoom === zoom) return;
        play(pageRef.current, 'zoom', { from: zoomSettleScale(before.width, imageWidth) });
        progress.refresh();
    }, [zoom, imageWidth]);

    const zooms: Array<{ value: ReaderZoom; label: string }> = [{ value: 'fit', label: zh ? '适配宽度' : 'Fit width' }, { value: '100', label: '100%' }, { value: '130', label: '130%' }];
    // Equal segments, so the thumb only ever slides.
    const zoomWidth = roomy ? 84 : 66;
    const page = image.state === 'ready' && image.src ? (
        <Image source={{ uri: image.src }} accessibilityLabel={`${number} ${issue.title}`} testID="reader-image"
            style={[{ width: imageWidth, height: Math.round((imageWidth * image.height) / image.width) }, webStyle({ boxShadow: c.dark ? '0 24px 60px rgba(0,0,0,.5)' : '0 1px 3px rgba(24,24,27,.12), 0 24px 60px rgba(24,24,27,.14)' })]} />
    ) : image.state === 'loading' ? (
        <View style={{ height: height * 0.6, width: width - gutter * 2, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={c.sub} /></View>
    ) : <TypeEdition issue={issue} width={Math.min(760, width - gutter * 2)} failed={image.state === 'failed'} />;
    // Below the page, at a width that reads well whatever the picture is zoomed to.
    const topicsWidth = Math.min(1120, width - gutter * 2);
    const topics = weeklyTopicsOf(issue.weeklyTopics).length > 0 ? (
        <View testID="reader-topics" style={{ width: topicsWidth, alignSelf: 'center', marginTop: 44 }}>
            <WeeklyTopicsStrip key={issue.id} topics={issue.weeklyTopics} width={topicsWidth} paneWidth={width} pending={pending}
                onAsk={(topic) => {
                    const { question, about } = topicAsk(topic, zh);
                    void ask(composeBriefingAsk(question, issue, zh, about, sharedKnowledge), `topic-${topic.id}`, { displayQuestion: question, issueId: issue.id, focusKind: 'issue' });
                }}
                onOpenResource={(id) => {
                    if (evidence.some((item) => item.id === id)) setDocumentId(id);
                    else if (!openHubPathInNewTab(hubEntryUrl(id))) router.push({ pathname: '/resources/[id]', params: { id } });
                }} />
        </View>
    ) : null;
    const zoomControl = image.state === 'ready' ? (
        <View testID="reader-zoom" style={{ flexDirection: 'row', gap: ZOOM_GAP, padding: 3, borderRadius: 19, backgroundColor: c.soft }}>
            <View testID="reader-zoom-thumb" pointerEvents="none" {...webData({ lmcLoungeSlide: 'true' })}
                style={{ position: 'absolute', left: 3, top: 3, width: zoomWidth, height: 32, borderRadius: 16, backgroundColor: c.dark ? 'rgba(255,255,255,0.16)' : c.paper, transform: [{ translateX: segmentOffset(zooms.findIndex((item) => item.value === zoom), zoomWidth, ZOOM_GAP) }] }} />
            {zooms.map((item) => {
                const selected = zoom === item.value;
                return (
                    <Pressable key={item.value} testID={`reader-zoom-${item.value}`} accessibilityRole="button" accessibilityState={{ selected }} onPress={() => setZoom(item.value)}
                        style={{ width: zoomWidth, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }}>
                        <Text style={{ fontSize: 13, lineHeight: 18, color: selected ? c.ink : c.sub, ...Typography.default(selected ? 'semiBold' : 'regular') }}>{item.label}</Text>
                    </Pressable>
                );
            })}
        </View>
    ) : null;

    return (
        <View ref={rootRef} testID="briefing-reader" role="dialog" aria-label={`${number} ${issue.title}`} style={{ flex: 1, backgroundColor: c.dark ? c.band : c.canvas, paddingTop: insets.top }}>
            <View testID="reader-masthead" style={{ height: BAR, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: roomy ? 32 : 14, borderBottomWidth: 1, borderBottomColor: c.line, backgroundColor: c.canvas, zIndex: 1 }}>
                <ProgressLine ref={progress.bar} testID="reader-progress" color={c.ink} />
                <RoundButton testID="reader-close" icon="close" label={zh ? '关闭' : 'Close'} onPress={onClose} />
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={roomy ? 1 : 2} style={{ fontSize: roomy ? 16 : 14, lineHeight: roomy ? 22 : 18, color: c.ink, ...serif }}>{issue.title}</Text>
                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: c.mute }}>{number} · {issue.periodLabel}</Text>
                </View>
                {roomy ? zoomControl : null}
                {roomy && evidence.length > 0 ? <LoungeButton testID="reader-evidence" kind="outline" size={38} icon="documents-outline" label={t('lmc.lounge.originalsCount', { count: evidence.length })} onPress={() => setListing((value) => !value)} /> : null}
                {roomy && canDownloadBriefing(issue) ? <LoungeButton testID="reader-download" icon="download-outline" label={zh ? '下载原图' : 'Download'} onPress={() => void downloadBriefing(issue)} /> : null}
                <LoungeButton testID="reader-ask" kind="primary" size={38} label={zh ? (roomy ? '就本期追问' : '追问') : 'Ask'} onPress={() => setAsking((value) => !value)} />
            </View>
            {roomy ? null : (
                <View style={{ height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2, borderBottomWidth: 1, borderBottomColor: c.line }}>
                    {newer ? <TurnButton issue={newer} newer onTurn={onTurn} /> : null}
                    {zoomControl}
                    {canDownloadBriefing(issue) ? <RoundButton testID="reader-download" icon="download-outline" label={zh ? '下载原图' : 'Download'} onPress={() => void downloadBriefing(issue)} /> : null}
                    {older ? <TurnButton issue={older} onTurn={onTurn} /> : null}
                </View>
            )}
            {roomy || evidence.length === 0 ? null : (
                <Pressable testID="reader-evidence" accessibilityRole="button" accessibilityState={{ expanded: listing }} onPress={() => setListing((value) => !value)}
                    style={{ height: 46, borderRadius: 0, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 9, borderBottomWidth: 1, borderBottomColor: c.line }}>
                    <Ionicons name="documents-outline" size={16} color={c.sub} />
                    <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, color: c.ink }}>{t('lmc.lounge.originalsCount', { count: evidence.length })}</Text>
                    <Ionicons name="chevron-forward" size={15} color={c.mute} />
                </Pressable>
            )}
            <View style={{ flex: 1, minHeight: 0 }}>
                {isWeb ? (
                    <View ref={attachStage} testID="reader-stage" style={[{ flex: 1 }, webStyle({ overflow: 'auto' })]}>
                        <View style={[{ alignSelf: 'flex-start', minWidth: '100%', flexShrink: 0, alignItems: 'center', paddingHorizontal: gutter, paddingTop: 28, paddingBottom: 120 }, webStyle({ width: 'max-content' })]}><View ref={pageRef} testID="reader-page">{page}</View>{topics}</View>
                    </View>
                ) : <ScrollView contentContainerStyle={{ paddingVertical: 24 }}><ScrollView horizontal contentContainerStyle={{ minWidth: width, justifyContent: 'center' }}>{page}</ScrollView>{topics}</ScrollView>}
                {roomy && newer ? <View style={{ position: 'absolute', left: 22, top: '46%' }}><TurnButton raised issue={newer} newer onTurn={onTurn} /></View> : null}
                {roomy && older ? <View style={{ position: 'absolute', right: 22, top: '46%' }}><TurnButton raised issue={older} onTurn={onTurn} /></View> : null}
                {asking ? (
                    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, bottom: Math.max(24, insets.bottom + 12), alignItems: 'center', paddingHorizontal: 16 }}>
                        <Appear motion="dock" style={{ width: '100%', maxWidth: 680 }}>
                            <AskCapsule testID="reader-ask-input" autoFocus busy={pending !== null} placeholder={zh ? `关于 ${number}，想了解什么？` : `What about ${number}?`} onAsk={async (question) => {
                                const started = await ask(composeBriefingAsk(question, issue, zh, undefined, sharedKnowledge), 'reader', { displayQuestion: question, issueId: issue.id, focusKind: 'issue' });
                                if (started) setAsking(false);
                                return started;
                            }} />
                        </Appear>
                    </View>
                ) : null}
            </View>
            <EvidenceDrawer open={listing && evidence.length > 0} items={evidence} roomy={roomy} onRead={(item) => setDocumentId(item.id)} onClose={closeList} />
            {/* One card at a time: over a document it floats with the document. */}
            {openDocument ? <EvidenceReader item={openDocument} items={evidence} issueId={issue.id} ask={ask} onTurn={(next) => setDocumentId(next.id)} onClose={() => setDocumentId(null)} /> : <LoungeQuickAskOverlay lift={asking && !roomy ? 76 : 0} />}
        </View>
    );
});

function TurnButton({ issue, newer = false, raised, onTurn }: { issue: BriefingIssue; newer?: boolean; raised?: boolean; onTurn: (issue: BriefingIssue) => void }) {
    const number = formatIssueNumber(issue.issueNumber);
    const label = isZh() ? `${newer ? '上一本' : '下一本'} ${number}` : `${newer ? 'Newer' : 'Older'}, ${number}`;
    return <RoundButton raised={raised} nudge={newer ? 'left' : 'right'} testID={newer ? 'reader-newer' : 'reader-older'} icon={newer ? 'chevron-back' : 'chevron-forward'} label={label} onPress={() => onTurn(issue)} />;
}

function RoundButton({ icon, label, onPress, testID, raised, nudge }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; testID: string; raised?: boolean; nudge?: 'left' | 'right' }) {
    const c = useLoungePalette();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} tooltip={label} onPress={onPress} {...webData({ lmcLoungePress: 'true' })}
            style={({ pressed }) => [{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 },
                raised ? { backgroundColor: c.paper, borderWidth: 1, borderColor: c.line, ...webStyle({ boxShadow: '0 6px 18px rgba(0,0,0,.14)' }) } : null]}>
            <View {...webData(nudge ? { lmcLoungeNudge: nudge } : {})}><Ionicons name={icon} size={21} color={c.ink} /></View>
        </Pressable>
    );
}

/** The issue in type, when it has no picture or the picture cannot be loaded. */
function TypeEdition({ issue, width, failed }: { issue: BriefingIssue; width: number; failed: boolean }) {
    const c = useLoungePalette();
    const side = width >= 640;
    return (
        <View testID="reader-type-edition" style={{ width, gap: 28 }}>
            {failed ? <Text style={{ fontSize: 13, lineHeight: 20, color: c.mute }}>{isZh() ? '原图暂时打不开，先看文字版。' : 'The page image is unavailable. Here is the text edition.'}</Text> : null}
            <View style={{ flexDirection: side ? 'row' : 'column', alignItems: 'center', gap: 36 }}>
                <IssueCover issue={issue} width={side ? 240 : 200} raised />
                <View style={{ flex: side ? 1 : undefined, minWidth: 0, gap: 10 }}>
                    <Text style={{ fontSize: 34, lineHeight: 46, color: c.ink, ...serif }}>{issue.title}</Text>
                    {issue.subtitle ? <Text style={{ fontSize: 16, lineHeight: 26, color: c.sub }}>{issue.subtitle}</Text> : null}
                </View>
            </View>
            {issue.kpis.length > 0 ? <KpiGrid kpis={issue.kpis} columns={2} /> : null}
            {issue.highlights.map((item) => (
                <View key={item.id} style={{ gap: 4 }}>
                    <Text style={{ fontSize: 17, lineHeight: 26, color: c.ink, ...Typography.default('semiBold') }}>{item.title}</Text>
                    <Text style={{ fontSize: 14, lineHeight: 23, color: c.sub }}>{item.summary}</Text>
                </View>
            ))}
        </View>
    );
}
