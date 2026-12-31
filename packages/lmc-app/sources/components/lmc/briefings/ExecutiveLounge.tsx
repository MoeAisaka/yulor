/**
 * The executive lounge in two screens. The first is this week: a question, the latest issue and what the
 * resource center has for an executive. The second looks everything up: one search, and the shelf, the
 * reports, the team's knowledge and its digital staff each under a tab.
 */
import * as React from 'react';
import { ActivityIndicator, ScrollView, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent, type TextInput } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { useSlidingThumb } from '@/components/ui/SlidingThumb';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import type { BriefingIssue, SharedKnowledgeItem } from '@/sync/apiBriefings';
import { t } from '@/text';
import { composeBriefingAsk, formatIssueNumber, highlightAsk, holdsSection, loungeGreeting, shelfIssues, staffAsk, staffOnDuty } from '@/utils/lmc/briefingsViewModel';
import { openSessionDrawer } from '../sessionDrawerStore';
import { BriefingPublisherDialog } from './BriefingPublisherDialog';
import { loadBriefings, useBriefings } from './briefingsStore';
import { ExecutiveDeck, ExecutiveSpotlight, deckHasReports } from '../resourceHub/native/ExecutiveDeck';
import { hubEntryUrl, openHubPathInNewTab } from '../resourceHub/native/hubNewTab';
import { useNativeHubStore } from '@/sync/apiNativeHub';
import { useSharedCluster } from '@/sync/storage';
import { ExecutiveIntelPanel } from './ExecutiveIntelPanel';
import { LoungeBackdrop } from './LoungeBackdrop';
import { canDownloadBriefing, downloadBriefing } from './downloadBriefing';
import { KnowledgeCrystalsSection } from './KnowledgeCrystalsSection';
import { AskCapsule, LoungeButton, SectionHeading } from './loungeControls';
import type { SpecialistDeliverable } from '@/sync/apiSpecialists';
import { AdoptionPulse, HighlightGrid, IssueShelf, IssueShowcase, KpiGrid, LiveSpecialistsLedger, ProductionBand, StaffWall } from './LoungeSections';
import { ProgressLine, Settled, installLoungeStyle, motionAllowed, play, useScrollProgress } from './loungeMotion';
import { LOUNGE_MASTHEAD_HEIGHT, isWeb, isZh, serif, useLoungePalette, useLoungeSerifFont, webData, webStyle } from './loungeTheme';
import { useDesktopPane } from '../desktopShell';
import { useLoungeExit } from './ExecutiveLoungeExit';
import { LoungeQuickAskOverlay } from './LoungeQuickAskOverlay';
import { resolveConfidentialClusterCandidate, useBriefingQuickAskWarm, useExecutiveAsk } from './useExecutiveAsk';
import { LibraryTabs, type LibraryTab } from './LibraryTabs';
import { smoothScroll, usePaneMotion } from '@/hooks/usePaneMotion';
import { ExecutiveInsightsBand, hasInfra } from './ExecutiveInsightsBand';
import { ExecutiveInsightsModal } from './ExecutiveInsightsModal';
import { mergeFocusKpis } from './focusKpis';
import { usageDepartmentOf } from './topologyModel';
import { MemberUsageSummaryPanel } from './MemberUsageSummaryPanel';
import { SpecialistMetricsCard, readSpecialistMetrics } from './SpecialistMetricsCard';
import { EVERYONE, usageLink, type UsageFilter } from './usageSummaryModel';
import { WeeklyTopicsStrip } from './WeeklyTopicsStrip';
import { topicAsk } from './weeklyTopics';
import {
    PROMPT_GAP,
    PROMPT_PILL_HEIGHT,
    getOptimizationShortcut,
    paginateExecutivePrompts,
    promptGridShape,
    resolveExecutivePromptBatches,
    selectExecutivePromptBatch,
} from './executiveHomePrompts';

/** The first two are places on one page; the usage summary is a page of its own under the same bar. */
type SectionKey = 'focus' | 'library' | 'usage';
const LIBRARY_ORDER: readonly LibraryTab[] = ['shelf', 'reports', 'knowledge', 'team'];
const MASTHEAD = LOUNGE_MASTHEAD_HEIGHT;
const TAB_PADDING = 14;
const COLUMN_GAP = 64;
/** Longer than the browser takes to scroll the page from one end to the other. */
const TRAVEL_MS = 900;

const openPublisher = () => Modal.show({ component: BriefingPublisherDialog, props: {}, blurBackdrop: true });

export const ExecutiveLounge = React.memo(function ExecutiveLounge() {
    const c = useLoungePalette();
    useLoungeSerifFont();
    const zh = isZh();
    const router = useRouter();
    const insets = useSafeAreaInsets();
    const params = useLocalSearchParams<{ tab?: string; member?: string; dept?: string }>();
    const { height: windowHeight } = useWindowDimensions();
    // The page beside the rail or the open sidebar, which on a phone is the whole window.
    const { width: windowWidth, desktop } = useDesktopPane();
    const account = useCurrentLmcAccount();
    const { overview, error } = useBriefings(account.canViewBriefings, { liveRefresh: true });
    const { ask, pending } = useExecutiveAsk();
    useBriefingQuickAskWarm(overview !== null);
    const exit = useLoungeExit();
    const [aboutIssue, setAboutIssue] = React.useState(false);
    const [promptBatchIndex, setPromptBatchIndex] = React.useState(0);
    const [showSecurityNote, setShowSecurityNote] = React.useState(false);
    const [section, setSection] = React.useState<SectionKey>(() => (usageLink(params).usage ? 'usage' : 'focus'));
    const [usageFilter, setUsageFilter] = React.useState<UsageFilter>(() => { const { accountId, deptId } = usageLink(params); return { ...EVERYONE, accountId, deptId }; });
    const [chosen, setChosen] = React.useState<LibraryTab | null>(null);
    const scrollRef = React.useRef<ScrollView | null>(null);
    const askRef = React.useRef<TextInput>(null);
    const anchors = React.useRef<Partial<Record<SectionKey, { node: View | null; y: number }>>>({});
    /** Where to go once the page it stands on is back. */
    const heading = React.useRef<SectionKey | null>(null);
    const travelling = React.useRef<{ y: number; until: number } | null>(null);
    const pageRef = React.useRef<View>(null);
    const progress = useScrollProgress();
    const attachScroll = React.useCallback((node: ScrollView | null) => { scrollRef.current = node; progress.attach(node); }, [progress.attach]);
    const ready = overview !== null;
    React.useLayoutEffect(() => {
        installLoungeStyle();
        return ready ? play(pageRef.current, 'enter') : undefined;
    }, [ready]);
    const inUsage = section === 'usage';
    // An address opened while the page is already here says where to go as well.
    React.useEffect(() => {
        const link = usageLink(params);
        if (!link.usage) return;
        setSection('usage');
        setUsageFilter((known) => (known.accountId === link.accountId && known.deptId === link.deptId ? known : { ...known, accountId: link.accountId, deptId: link.deptId, roleCategory: null }));
    }, [params.tab, params.member, params.dept]);

    const issues = React.useMemo(() => shelfIssues(overview?.issues ?? []), [overview]);
    const latest = issues[0] ?? null;
    const live = overview?.liveSpecialists ?? [];
    // Off, or an older server: no tab, no band and no request.
    const knowledge = overview?.sharedKnowledge?.enabled === true ? overview.sharedKnowledge : null;
    const printedStaff = latest && latest.digitalStaff.length > 0 ? latest.digitalStaff : null;
    const wide = windowWidth >= 1000;
    const width = Math.min(1200, windowWidth - (windowWidth >= 700 ? 96 : 40));
    const gap = windowWidth >= 700 ? 72 : 52;
    const liveDeck = useNativeHubStore((state) => state.deck);
    const sharedCluster = useSharedCluster();
    const deck = overview?.resourceDeck?.enabled ? (liveDeck ?? overview.resourceDeck) : null;
    const promptBatches = React.useMemo(() => paginateExecutivePrompts(resolveExecutivePromptBatches(overview?.executiveHome, zh)), [overview?.executiveHome, zh]);
    const dailyPrompts = React.useMemo(() => selectExecutivePromptBatch(promptBatches, promptBatchIndex), [promptBatches, promptBatchIndex]);
    const optimizeShortcut = React.useMemo(() => getOptimizationShortcut(zh), [zh]);
    const hasConfidentialCluster = React.useMemo(
        () => resolveConfidentialClusterCandidate({ sharedCluster, account, mode: 'floating' }) !== null,
        [account, sharedCluster],
    );

    const sections = [
        { key: 'focus' as const, label: t('lmc.lounge.focus') },
        { key: 'library' as const, label: t('lmc.lounge.library') },
        { key: 'usage' as const, label: zh ? '使用汇总' : 'Usage' },
    ];
    // A tab stands only where there is something behind it.
    const library = [
        { value: 'shelf' as const, label: t('lmc.lounge.tabShelf'), shown: issues.length > 0 },
        { value: 'reports' as const, label: t('lmc.lounge.tabReports'), shown: deck !== null && deckHasReports(deck) },
        { value: 'knowledge' as const, label: t('lmc.lounge.tabKnowledge'), shown: knowledge !== null },
        { value: 'team' as const, label: t('lmc.lounge.tabTeam'), shown: live.length > 0 || printedStaff !== null || Boolean(latest && (latest.highlights.length > 0 || latest.adoption || latest.productionLine)) },
    ].filter((item) => item.shown);
    const pane = library.find((item) => item.value === chosen)?.value ?? library[0]?.value ?? null;
    const paneMotion = usePaneMotion<LibraryTab | 'none'>(pane ?? 'none', LIBRARY_ORDER);
    const tabs = useSlidingThumb(wide ? section : null, sections.map((item) => item.label).join(' '));
    /** Read when needed: a band above that grows moves this one without a layout event of its own. */
    const sectionTop = (key: SectionKey): number | undefined => {
        const held = anchors.current[key];
        const node = held?.node as unknown as { offsetTop?: number } | null | undefined;
        return isWeb && typeof node?.offsetTop === 'number' ? node.offsetTop : held?.y;
    };
    const travel = (key: SectionKey, animated: boolean) => {
        const y = key === 'library' ? Math.max(0, (sectionTop(key) ?? 0) - 32) : 0;
        travelling.current = { y, until: Date.now() + TRAVEL_MS };
        scrollRef.current?.scrollTo({ y, animated });
    };
    const goTo = (key: SectionKey) => {
        setSection(key);
        if (key === 'usage' || inUsage) {
            if (key === section) return;
            heading.current = key;
            // The address follows, so a reload or a shared link opens the same page.
            router.setParams(key === 'usage' ? { tab: 'usage', member: usageFilter.accountId ?? undefined, dept: usageFilter.deptId ?? undefined } : { tab: undefined, member: undefined, dept: undefined });
            return;
        }
        travel(key, !isWeb || motionAllowed());
    };
    const latestTravel = React.useRef(travel);
    latestTravel.current = travel;
    React.useEffect(() => {
        const key = heading.current;
        if (key === null) return;
        heading.current = null;
        const frame = requestAnimationFrame(() => latestTravel.current(key, false));
        return () => cancelAnimationFrame(frame);
    }, [inUsage]);
    const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        // The usage summary has no parts to follow.
        if (inUsage) return;
        const { contentOffset, layoutMeasurement, contentSize } = event.nativeEvent;
        if (holdsSection(travelling.current, contentOffset.y, contentSize.height - layoutMeasurement.height, Date.now())) return;
        travelling.current = null;
        const atEnd = contentOffset.y + layoutMeasurement.height >= contentSize.height - 8;
        const line = contentOffset.y + layoutMeasurement.height * 0.35;
        const parts = sections.filter((item) => item.key !== 'usage');
        const reached = parts.filter((item) => item.key === 'focus' || (sectionTop(item.key) ?? Infinity) <= line);
        const next = (atEnd && contentOffset.y > 0 ? parts.at(-1) : reached.at(-1))?.key ?? 'focus';
        setSection((current) => (current === next ? current : next));
    };
    const anchor = (key: SectionKey) => {
        const held = anchors.current[key] ??= { node: null, y: Infinity };
        return {
            ref: (node: View | null) => { held.node = node; },
            onLayout: (event: { nativeEvent: { layout: { y: number } } }) => { held.y = event.nativeEvent.layout.y; },
        };
    };

    const read = React.useCallback((issue: BriefingIssue) => router.push({ pathname: '/briefings/[id]', params: { id: issue.id } }), [router]);
    const openResource = React.useCallback((id: string) => {
        if (!openHubPathInNewTab(hubEntryUrl(id))) {
            router.push({ pathname: '/resources/[id]', params: { id } });
        }
    }, [router]);
    const openLeaderboardPage = React.useCallback(() => router.push('/leaderboard'), [router]);
    const openDepartmentUsage = (groupId: string) => {
        const deptId = usageDepartmentOf(groupId);
        setUsageFilter((known) => ({ ...known, accountId: null, deptId, roleCategory: null }));
        heading.current = 'usage';
        setSection('usage');
        router.setParams({ tab: 'usage', member: undefined, dept: deptId ?? undefined });
    };
    const openSpecialists = () => { void import('../ScheduledRoutinesDialog').then((m) => m.openSpecialistsHub()).catch(() => {}); };
    const openSpecialistDeliverable = (item: SpecialistDeliverable) => {
        void import('../specialists/openDeliverable').then((m) => m.openDeliverable(item, (id) => router.push({ pathname: '/session/[id]', params: { id } }))).catch(() => {});
    };
    // The reader stays open while computers come and go: it asks with whatever is there by then.
    const latestAsk = React.useRef(ask);
    latestAsk.current = ask;
    const openCrystal = React.useCallback((item: SharedKnowledgeItem) => {
        void import('./KnowledgeCrystalModal').then((m) => m.openKnowledgeCrystal(item, (...args) => latestAsk.current(...args))).catch(() => {});
    }, []);
    const reload = React.useCallback(() => void loadBriefings(true), []);
    const askAboutIssue = () => {
        setAboutIssue(true);
        scrollRef.current?.scrollTo({ y: 0, animated: smoothScroll() });
        askRef.current?.focus();
    };

    if (account.loaded && !account.canViewBriefings || error === 'forbidden') {
        return <Notice title={zh ? '还没有开通 Yulor 决策台' : 'Yulor Executive Desk is not open to you yet'} body={zh ? '需要的话，请联系管理员在成员权限里开启。' : 'An administrator can switch it on in your member permissions.'} action={zh ? '去新建对话' : 'Start a chat'} onPress={() => router.replace('/new')} />;
    }
    if (!overview) {
        return error === 'network'
            ? <Notice title={zh ? '暂时连不上决策台' : 'Executive Desk is unreachable right now'} body={zh ? '正在自动重试。' : 'Trying again automatically.'} action={zh ? '立即重试' : 'Try now'} onPress={() => void loadBriefings(true)} />
            : <View testID="lounge-loading" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.canvas }}><ActivityIndicator color={c.sub} /></View>;
    }

    const name = account.displayName?.trim() || account.username || '';
    const onDuty = latest ? staffOnDuty(latest.digitalStaff) : 0;
    const status = onDuty > 0 ? (zh ? `${onDuty} 位数字员工值守中` : `${onDuty} digital staff on duty`) : null;
    const number = latest ? formatIssueNumber(latest.issueNumber) : null;
    // Side by side only where there are two of them.
    const split = wide && deck !== null;
    const column = split ? Math.floor((width - COLUMN_GAP) / 2) : width;
    const asked = (question: string, about?: string, issue: BriefingIssue | null = latest) => composeBriefingAsk(question, issue, zh, about, knowledge !== null);
    const home = overview.executiveHome;
    // Wherever this server puts them; none of the three means it does not know digital staff.
    const staffMetrics = account.isAdmin || account.isExecutive
        ? readSpecialistMetrics(overview.specialistMetrics) ?? readSpecialistMetrics(home?.specialistMetrics) ?? readSpecialistMetrics(home?.infraLedger?.topologySummary?.specialistMetrics)
        : null;
    const insights = home && (home.efficiencySummary || home.leverageSummary) ? home : null;
    const focusKpis = mergeFocusKpis(latest?.kpis ?? [], home?.efficiencySummary, home?.leverageSummary, zh);
    const openInsights = insights ? () => { Modal.show({ component: ExecutiveInsightsModal, props: { config: insights }, blurBackdrop: true }); } : null;
    const grid = promptGridShape(windowWidth, dailyPrompts.length);
    const impactWidth = wide && latest?.highlights.length && latest.adoption ? Math.floor((width - 64) * 0.66) : width;

    const team = (
        <>
            {live.length > 0 ? <LiveSpecialistsLedger specialists={live} width={width} onOpenHub={openSpecialists} onOpenDeliverable={openSpecialistDeliverable} /> : null}
            {printedStaff ? <StaffWall staff={printedStaff} width={width} pending={pending} onAsk={(member) => {
                const { question, about } = staffAsk(member, zh);
                void ask(asked(question, about), `staff-${member.id}`, { displayQuestion: question, issueId: latest?.id, focusKind: 'staff' });
            }} /> : null}
            {latest?.productionLine ? <ProductionBand line={latest.productionLine} width={width} /> : null}
            {latest && (latest.highlights.length > 0 || latest.adoption) ? (
                <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 64 : gap }}>
                    {latest.highlights.length > 0 ? (
                        <HighlightGrid highlights={latest.highlights} width={impactWidth} pending={pending} onAsk={(item) => {
                            const { question, about } = highlightAsk(item, zh);
                            void ask(asked(question, about), `highlight-${item.id}`, { displayQuestion: question, issueId: latest.id, focusKind: 'issue' });
                        }} />
                    ) : null}
                    {latest.adoption ? <AdoptionPulse adoption={latest.adoption} width={impactWidth < width ? width - 64 - impactWidth : width} /> : null}
                </View>
            ) : null}
        </>
    );

    return (
        <View ref={pageRef} testID="executive-lounge" style={{ flex: 1, backgroundColor: c.canvas, paddingTop: insets.top }}>
            {/* First in the page, so everything else lies on it, the masthead included. */}
            {overview.backdrop ? <LoungeBackdrop backdrop={overview.backdrop} width={Math.round(windowWidth * (windowWidth >= 700 ? 0.64 : 0.88))} height={insets.top + (windowWidth >= 700 ? 480 : 330)} shown={section === 'focus'} /> : null}
            <View testID="lounge-masthead" style={{ height: MASTHEAD, borderBottomWidth: 1, borderBottomColor: c.line, alignItems: 'center', zIndex: 1 }}>
                {isWeb ? <View pointerEvents="none" {...webData({ lmcLoungeEdge: 'true' })} style={[{ position: 'absolute', left: 0, right: 0, top: MASTHEAD, height: 16 }, webStyle({ backgroundImage: `linear-gradient(180deg, ${c.dark ? 'rgba(0,0,0,.34)' : 'rgba(24,24,27,.07)'}, rgba(0,0,0,0))` })]} /> : null}
                <ProgressLine ref={progress.bar} testID="lounge-progress" color={c.ink} />
                <View style={{ width: windowWidth - (windowWidth >= 700 ? 64 : 28), height: MASTHEAD, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                        {/* The same corner opens the sidebar in a chat and in the resource center; on a desktop the rail does. */}
                        {desktop ? null : (
                            <Pressable testID="lounge-history" accessibilityRole="button" accessibilityLabel={t('lmc.hub.menu')} onPress={openSessionDrawer} style={{ width: 40, height: 40, marginLeft: -8, borderRadius: 20, alignItems: 'center', justifyContent: 'center' }}>
                                <Ionicons name="menu-outline" size={22} color={c.ink} />
                            </Pressable>
                        )}
                        <View style={{ flexShrink: 1, minWidth: 0 }}>
                            <Text accessibilityRole="header" numberOfLines={1} style={{ fontSize: 19, lineHeight: 26, color: c.ink, ...serif }}>{zh ? 'Yulor 决策台' : 'Yulor Executive Desk'}</Text>
                            {latest ? <Text numberOfLines={1} testID="lounge-folio" style={{ fontSize: 12, lineHeight: 16, color: c.mute }}>{number} · {latest.periodLabel}</Text> : null}
                        </View>
                    </View>
                    {wide ? (
                        <View accessibilityRole="tablist" style={{ flexDirection: 'row', gap: 4 }}>
                            {sections.map((item) => {
                                const active = section === item.key;
                                return (
                                    <Pressable key={item.key} {...tabs.segmentProps(item.key)} testID={`lounge-tab-${item.key}`} accessibilityRole="tab" accessibilityState={{ selected: active }} onPress={() => goTo(item.key)}
                                        style={{ height: MASTHEAD, borderRadius: 4, paddingHorizontal: TAB_PADDING, justifyContent: 'center' }}>
                                        <Text style={{ fontSize: 14, lineHeight: 20, color: active ? c.ink : c.sub, ...Typography.default(active ? 'semiBold' : 'regular') }}>{item.label}</Text>
                                        {/* Until the tab is measured it draws its own underline. */}
                                        {active && !tabs.box ? <View style={{ position: 'absolute', left: TAB_PADDING, right: TAB_PADDING, bottom: 0, height: 2, backgroundColor: c.ink }} /> : null}
                                    </Pressable>
                                );
                            })}
                            {tabs.box ? <TabInk x={tabs.box.x + TAB_PADDING} width={tabs.box.width - TAB_PADDING * 2} armed={tabs.armed} color={c.ink} /> : null}
                        </View>
                    ) : null}
                    <View style={{ flex: wide ? 1 : undefined, flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 6 }}>
                        {overview.canManage && wide ? <LoungeButton testID="lounge-manage" size={38} label={zh ? '发布与管理' : 'Publish'} onPress={openPublisher} /> : null}
                        <LoungeButton testID="lounge-exit" kind="outline" size={38} label={zh ? (windowWidth >= 700 ? '退出决策台' : '退出') : (windowWidth >= 700 ? 'Exit desk' : 'Exit')} onPress={exit} style={{ paddingHorizontal: wide ? 18 : 13 }} />
                    </View>
                </View>
            </View>
            {/* A phone has no room for the tabs in the bar, so they stand under it. */}
            {wide ? null : (
                <View testID="lounge-narrow-tabs" accessibilityRole="tablist" style={{ height: 44, flexDirection: 'row', justifyContent: 'center', borderBottomWidth: 1, borderBottomColor: c.line }}>
                    {sections.map((item) => {
                        const active = section === item.key;
                        return (
                            <Pressable key={item.key} testID={`lounge-narrow-tab-${item.key}`} accessibilityRole="tab" accessibilityState={{ selected: active }} onPress={() => goTo(item.key)} style={{ height: 44, flexShrink: 1, minWidth: 0, borderRadius: 4, paddingHorizontal: 12, justifyContent: 'center' }}>
                                <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: active ? c.ink : c.sub }}>{item.label}</Text>
                                {active ? <View style={{ position: 'absolute', left: 12, right: 12, bottom: 0, height: 2, backgroundColor: c.ink }} /> : null}
                            </Pressable>
                        );
                    })}
                </View>
            )}
            <ScrollView ref={attachScroll} testID="lounge-scroll" onScroll={onScroll} scrollEventThrottle={64} keyboardShouldPersistTaps="handled" style={{ flex: 1 }}
                contentContainerStyle={{ width, alignSelf: 'center', paddingTop: wide ? 36 : 26, paddingBottom: insets.bottom + 96, gap }}>
                {inUsage ? <MemberUsageSummaryPanel width={width} filter={usageFilter} onFilter={setUsageFilter} onOpenLeaderboard={openLeaderboardPage} onOpenResource={openResource} /> : (<>
                <View style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'flex-start' : 'stretch', gap: wide ? 56 : 20 }}>
                    <View {...webData({ lmcLoungeEnter: '0' })} style={{ width: wide ? Math.round(width * 0.35) : undefined, gap: 8 }}>
                        <Text testID="lounge-greeting" style={{ fontSize: 13, lineHeight: 20, color: c.mute }}>
                            {loungeGreeting(new Date().getHours(), zh)}{name ? (zh ? `，${name}` : `, ${name}`) : ''}{status ? ` · ${status}` : ''}
                        </Text>
                        <Text testID="lounge-headline" style={{ fontSize: wide ? 30 : 25, lineHeight: wide ? 42 : 35, color: c.ink, ...serif }}>
                            {zh ? '想了解团队和业务，直接问就行' : 'Ask directly about team & business'}
                        </Text>
                        <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>
                            {zh ? '已连通全员 AI 会话上下文、已产出报告、业务数据与公司内网节点。' : 'Connected to team member AI contexts, published reports, business metrics, and intranet nodes.'}
                        </Text>
                        <View
                            testID="lounge-hero-confidential-pill"
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 7,
                                alignSelf: 'flex-start',
                                maxWidth: '100%',
                                paddingHorizontal: 11,
                                paddingVertical: 6,
                                borderRadius: 999,
                                backgroundColor: c.soft,
                                borderWidth: 1,
                                borderColor: c.line,
                                marginTop: 2,
                            }}
                        >
                            <Ionicons name="shield-checkmark" size={14} color={c.live} />
                            <Text style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, fontWeight: '600', color: c.ink }}>
                                {zh ? '高管专属机密隔离保护 · 任何员工都无权限获取' : 'Executive confidential isolation · No employee can access'}
                            </Text>
                        </View>
                    </View>
                    <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 12 }}>
                        <View {...webData({ lmcLoungeEnter: '1' })}><AskCapsule ref={askRef} testID="lounge-ask" busy={pending === 'hero'} scope={aboutIssue && number ? number : null} onClearScope={() => setAboutIssue(false)}
                            placeholder={wide ? (zh ? '问团队进展、业务数据、经营风险，或直接提操作台优化想法…' : 'Ask about team progress, business data, risks, or request console tweaks…') : (zh ? '问团队进展、业务数据或提优化想法…' : 'Ask about team, business, or improvements…')}
                            onAsk={(question) => ask(asked(question, undefined, aboutIssue ? latest : null), 'hero', { displayQuestion: question, ...(aboutIssue && latest ? { issueId: latest.id, focusKind: 'issue' } : { focusKind: 'general' }) })} /></View>
                        {hasConfidentialCluster ? (
                            <Pressable testID="lounge-confidential-badge" accessibilityRole="button" onPress={() => setShowSecurityNote((v) => !v)}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', maxWidth: '100%', borderRadius: 10, paddingHorizontal: 4 }}>
                                <Ionicons name="lock-closed-outline" size={13} color={c.live} />
                                <Text style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.mute }}>
                                    {zh ? '专属会话采用特殊加密与权限隔离，对话内容任何员工均不可见' : 'Confidential session encrypted & strictly isolated — invisible to all employees'}
                                </Text>
                            </Pressable>
                        ) : null}
                        {hasConfidentialCluster && showSecurityNote ? (
                            <View testID="lounge-confidential-details" style={{ paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, backgroundColor: c.soft, borderWidth: 1, borderColor: c.line, gap: 4 }}>
                                <Text style={{ fontSize: 12, lineHeight: 19, color: c.sub }}>
                                    {zh
                                        ? '• 独立会话密钥（AES-256-GCM）加密落盘，数据库直接查询仅见密文，不向管理员或宿主机自动授信。\n• 服务端硬拦截跨账号/管理员读取、共享、转移与检索，同时排除出团队复盘、共享记忆与知识蒸馏。\n• 宿主机运行退场后自动清理本地临时转录文件，日志严禁记录明文内容。'
                                        : '• Encrypted at rest with a per-session AES-256-GCM DEK sealed exclusively to your account (no admin/host grants).\n• Server-enforced block against sharing, cross-account reads, team recaps, and shared-knowledge distillation.\n• Local provider transcripts on compute hosts are scrubbed on exit and omitted from logs.'}
                                </Text>
                            </View>
                        ) : null}
                        {/* The height comes from the number of places alone, so another set of questions moves nothing. */}
                        <View testID="lounge-prompts" style={{ height: grid.height, gap: PROMPT_GAP }}>
                            {Array.from({ length: grid.rows }, (_, row) => (
                                <View key={row} style={{ flexDirection: 'row', gap: PROMPT_GAP }}>
                                    {Array.from({ length: grid.columns }, (_unused, column) => {
                                        const index = row * grid.columns + column;
                                        const promptText = dailyPrompts[index];
                                        if (!promptText) return <View key={index} style={{ flex: 1, height: PROMPT_PILL_HEIGHT }} />;
                                        return (
                                            <Pressable key={index} testID={`lounge-prompt-${index}`} {...webData({ lmcLoungeChip: 'true', lmcLoungeEnter: String(2 + index) })} accessibilityRole="button" accessibilityLabel={promptText} disabled={pending !== null}
                                                onPress={() => void ask(asked(promptText), `prompt-${index}`, { displayQuestion: promptText, issueId: latest?.id, focusKind: 'general' })}
                                                style={({ pressed }) => ({ flex: 1, minWidth: 0, height: PROMPT_PILL_HEIGHT, borderRadius: 18, paddingHorizontal: 14, justifyContent: 'center', borderWidth: 1, borderColor: c.line, opacity: pressed || (pending !== null && pending !== `prompt-${index}`) ? 0.6 : 1 })}>
                                                <BusySlot busy={pending === `prompt-${index}`} color={c.ink} style={{ flexShrink: 1, minWidth: 0 }}>
                                                    <Text numberOfLines={1} ellipsizeMode="tail" style={{ flexShrink: 1, minWidth: 0, fontSize: 13, lineHeight: 20, color: c.ink }}>{promptText}</Text>
                                                </BusySlot>
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            ))}
                        </View>
                        <View testID="lounge-prompt-actions" style={{ height: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <Pressable testID="lounge-prompt-optimize" {...webData({ lmcLoungeChip: 'true' })} accessibilityRole="button" disabled={pending !== null}
                                onPress={() => void ask(optimizeShortcut.promptText, 'prompt-optimize', { displayQuestion: optimizeShortcut.displayQuestion, focusKind: 'optimize' })}
                                style={({ pressed }) => ({ flexShrink: 1, minWidth: 0, height: 34, borderRadius: 17, paddingHorizontal: 14, justifyContent: 'center', opacity: pressed || (pending !== null && pending !== 'prompt-optimize') ? 0.6 : 1 })}>
                                <BusySlot busy={pending === 'prompt-optimize'} color={c.accent} gap={6} style={{ flexShrink: 1, minWidth: 0 }}>
                                    <Ionicons name="sparkles-outline" size={14} color={c.accent} />
                                    <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 13, lineHeight: 20, color: c.ink }}>
                                        {optimizeShortcut.label}<Text style={{ fontSize: 13, lineHeight: 20, color: c.sub }}> · {optimizeShortcut.etaBadge}</Text>
                                    </Text>
                                </BusySlot>
                            </Pressable>
                            {promptBatches.length > 1 ? (
                                <Pressable testID="lounge-prompts-rotate" accessibilityRole="button" onPress={() => setPromptBatchIndex((i) => (i + 1) % promptBatches.length)}
                                    style={({ pressed }) => ({ flexShrink: 0, height: 34, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, borderRadius: 17, opacity: pressed ? 0.65 : 1 })}>
                                    <Ionicons name="refresh-outline" size={14} color={c.sub} />
                                    <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub }}>{zh ? '换一批' : 'More ideas'}</Text>
                                </Pressable>
                            ) : null}
                        </View>
                    </View>
                </View>

                <View testID="lounge-focus" style={{ flexDirection: split ? 'row' : 'column', alignItems: split ? 'flex-start' : 'stretch', gap: split ? COLUMN_GAP : 44, marginTop: wide ? -20 : -12 }}>
                    <View style={{ width: column, gap: 22 }}>
                        <SectionHeading small title={t('lmc.lounge.focus')} />
                        {latest ? (
                            <IssueShowcase compact={split || !wide} issue={latest} kpis={focusKpis} width={column} onDetails={openInsights} onRead={() => read(latest)} onAsk={askAboutIssue} onDownload={canDownloadBriefing(latest) ? () => void downloadBriefing(latest) : null} />
                        ) : (
                            <View testID="lounge-empty" style={{ paddingVertical: 40, gap: 10, alignItems: 'center' }}>
                                <Text style={{ fontSize: 26, lineHeight: 36, color: c.ink, ...serif }}>{zh ? '第一期正在筹备' : 'The first issue is on its way'}</Text>
                                <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub, textAlign: 'center' }}>{zh ? '发布后，封面和关键数据会出现在这里。' : 'Its cover and key figures will appear here.'}</Text>
                                {overview.canManage ? <LoungeButton kind="outline" label={zh ? '发布第一期' : 'Publish the first issue'} onPress={openPublisher} style={{ marginTop: 8 }} /> : null}
                                {focusKpis.length > 0 ? <View style={{ alignSelf: 'stretch', marginTop: 16 }}><KpiGrid kpis={focusKpis} columns={column >= 460 ? 3 : 2} size={28} /></View> : null}
                                {openInsights ? <LoungeButton testID="lounge-details" icon="stats-chart-outline" label={zh ? '提效与成本明细' : 'Impact and cost'} onPress={openInsights} /> : null}
                            </View>
                        )}
                    </View>
                    {deck ? <View style={{ width: column }}><ExecutiveSpotlight deck={deck} width={column} ask={ask} /></View> : null}
                </View>

                {latest?.weeklyTopics?.length ? (
                    <WeeklyTopicsStrip key={latest.id} topics={latest.weeklyTopics} width={width} paneWidth={windowWidth} pending={pending} onOpenResource={openResource}
                        onAsk={(topic) => {
                            const { question, about } = topicAsk(topic, zh);
                            void ask(asked(question, about), `topic-${topic.id}`, { displayQuestion: question, issueId: latest.id, focusKind: 'issue' });
                        }} />
                ) : null}

                {staffMetrics ? <SpecialistMetricsCard metrics={staffMetrics} width={width} /> : null}

                {home && hasInfra(home) ? (
                    <ExecutiveInsightsBand
                        config={home}
                        specialists={live}
                        width={width}
                        onAsk={(question, key) => void ask(asked(question), key, { displayQuestion: question, focusKind: 'general' })}
                        onSelectDepartment={openDepartmentUsage}
                        onOpenSpecialists={openSpecialists}
                    />
                ) : null}

                <View {...anchor('library')} testID="lounge-library" style={{ gap: 36 }}>
                    <ExecutiveIntelPanel width={width} ask={ask} pending={pending} />
                    {pane ? (
                        <View style={{ gap: 32 }}>
                            <LibraryTabs items={library} selected={pane} onSelect={setChosen} />
                            {/* Tall enough that a short pane does not pull the tabs away from the pointer. */}
                            <Settled.Provider value={chosen !== null}>
                                <View key={pane} nativeID={`lounge-pane-${pane}`} testID={`lounge-pane-${pane}`} role="tabpanel" aria-labelledby={`lounge-library-${pane}`} {...(chosen ? paneMotion : {})} style={{ gap, minHeight: Math.round(windowHeight * 0.55) }}>
                                    {pane === 'shelf' ? <IssueShelf issues={issues} width={width} onOpen={read} /> : null}
                                    {pane === 'reports' && deck ? <ExecutiveDeck deck={deck} width={width} ask={ask} /> : null}
                                    {pane === 'knowledge' && knowledge ? <KnowledgeCrystalsSection knowledge={knowledge} width={width} canManage={overview.canManage} onOpen={openCrystal} onGone={reload} /> : null}
                                    {pane === 'team' ? team : null}
                                </View>
                            </Settled.Provider>
                        </View>
                    ) : null}
                </View>
                {overview.canManage && !wide && latest ? <LoungeButton testID="lounge-manage" kind="outline" label={zh ? '发布与管理' : 'Publish and manage'} onPress={openPublisher} style={{ alignSelf: 'center' }} /> : null}
                </>)}
            </ScrollView>
            <LoungeQuickAskOverlay />
        </View>
    );
});

/** One line under the tabs. A pixel wide, so sliding and stretching it are both a transform. */
function TabInk({ x, width, armed, color }: { x: number; width: number; armed: boolean; color: string }) {
    return <View testID="lounge-tab-ink" pointerEvents="none" {...webData({ lmcLoungeSlide: armed ? 'true' : 'placing' })}
        style={[{ position: 'absolute', left: 0, bottom: 0, height: 2, backgroundColor: color }, isWeb ? { width: 1, transform: [{ translateX: x }, { scaleX: width }] } : { left: x, width }]} />;
}

export function Notice({ title, body, action, onPress }: { title: string; body: string; action: string; onPress: () => void }) {
    const c = useLoungePalette();
    return (
        <View testID="lounge-notice" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, padding: 32, backgroundColor: c.canvas }}>
            <Text style={{ fontSize: 26, lineHeight: 36, color: c.ink, textAlign: 'center', ...serif }}>{title}</Text>
            <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub, textAlign: 'center' }}>{body}</Text>
            <LoungeButton kind="outline" label={action} onPress={onPress} style={{ marginTop: 10 }} />
        </View>
    );
}
