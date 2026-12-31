import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { getDateLocale, t } from '@/text';
import { lmcColors } from '@/components/lmc/lmcColors';
import { uiStableGutter } from '@/components/ui/tokens';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { StableTabLabel } from './leaderboard/StableTabLabel';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { UtilityDialog } from '@/components/lmc/UtilityDialog';
import { HorizontalScrollRail } from '@/components/lmc/HorizontalScrollRail';
import { playListSwap } from '@/utils/lmc/sessionListMotion';
import {
    applyCheerResult,
    applyOptimisticCheer,
    deriveArchetype,
    entryMedals,
    fetchLeaderboard,
    formatLeaderboardNumber,
    getCachedLeaderboard,
    LEADERBOARD_PERIODS,
    rankLeaderboardEntries,
    resolveAxes,
    scoreBarSegments,
    resolveNextSettlementMs,
    toggleLeaderboardCheer,
    UNASSIGNED_TOP_DEPT_ID,
    updateCachedLeaderboard,
    type LeaderboardAxesMap,
    type LeaderboardBoardKey,
    type LeaderboardEntryView,
    type LeaderboardPeriod,
    type LeaderboardResponse,
    type ParallelWorkRules,
    type RankedLeaderboardEntry,
} from '@/sync/apiLeaderboard';
import { leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';
import { AxisMedal } from './leaderboard/AxisMedal';
import {
    ActivityHeatmap,
    BoardTabRail,
    CheerButton,
    leaderboardZoneOf,
    RankDeltaBadge,
    SelfAnchorBar,
    SettlementCountdown,
    StreakFlame,
    TierGallery,
    ZoneDivider,
} from './leaderboard/ArenaParts';
import { leaderboardTierName, TierBadge } from './leaderboard/ChaseBar';
import { dimensionCardInfo } from './leaderboard/DimensionCards';
import { FlexCardModal } from './leaderboard/FlexCardModal';
import { honorCopy, honorZh } from '@/components/lmc/honors/honorCopy';
import { useHonorDirectory } from '@/sync/useMemberHonors';
import { HonorMemberAvatar, HonorNameBadge } from '@/components/lmc/honors/LeaderboardHonors';
import { Podium } from './leaderboard/Podium';
import { ProfileCard, type ProfileMode } from './leaderboard/ProfileCard';
import { formatBoardValue, leaderboardArchetypeLabel, leaderboardAxisColors, leaderboardBoardColor } from './leaderboard/leaderboardTheme';
import { smoothScroll } from '@/hooks/usePaneMotion';

export { leaderboardTierName, TierBadge };

const RETRY_DELAYS_MS = [2_000, 5_000, 12_000];
/** At or above this panel width the profile sits in its own column next to the list. */
const SPLIT_WIDTH = 860;
const NARROW_WIDTH = 560;
/** The 14-day heat strip shows from this list width up. */
const HEATMAP_WIDTH = 720;
/** Board tabs show their leader hint from this list width up. */
const TAB_HINT_WIDTH = 760;
const PROFILE_WIDTH = 360;
const HIGHLIGHT_MS = 1_600;
/** Web only: keeps the embedded profile column in view while the page scrolls. */
const WEB_STICKY = { position: 'sticky', top: 0, alignSelf: 'flex-start' } as object;

function periodLabel(period: LeaderboardPeriod): string {
    if (period === 'week') return t('lmc.leaderboard.periodWeek');
    if (period === 'month') return t('lmc.leaderboard.periodMonth');
    return t('lmc.leaderboard.periodAll');
}

function useDimensionColors() {
    const { theme } = useUnistyles();
    const axis = leaderboardAxisColors(theme);
    return React.useMemo(() => ({ usage: axis.focus.fill, knowledge: axis.crystals.fill, ecosystem: axis.influence.fill }), [axis.focus.fill, axis.crystals.fill, axis.influence.fill]);
}

/**
 * Loads the board for one period and department. The last good answer stays on screen while
 * a new one loads, and a failed load is retried a few times before the quiet retry row shows.
 */
function useLeaderboard(period: LeaderboardPeriod, topDeptId: string | null) {
    const [state, setState] = React.useState<{ data: LeaderboardResponse | null; loading: boolean; failed: boolean }>(() => {
        const cached = getCachedLeaderboard({ period, topDeptId });
        return { data: cached, loading: !cached, failed: false };
    });
    const [nonce, setNonce] = React.useState(0);
    const scopeKey = `${period}|${topDeptId ?? ''}`;
    const mutationSeqByScopeRef = React.useRef(new Map<string, number>());
    React.useEffect(() => {
        let alive = true;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const cached = getCachedLeaderboard({ period, topDeptId });
        const load = (attempt: number) => {
            const startedMutationSeq = mutationSeqByScopeRef.current.get(scopeKey) ?? 0;
            setState((prev) => ({
                data: attempt === 0 && cached ? cached : prev.data,
                loading: true,
                failed: false,
            }));
            fetchLeaderboard({ period, topDeptId })
                .then((data) => {
                    if (!alive) return;
                    const mutatedSameScope = (mutationSeqByScopeRef.current.get(scopeKey) ?? 0) !== startedMutationSeq;
                    setState((prev) => {
                        // Only keep prev.data over a stale pre-cheer GET when prev.data already matches the active (period, topDeptId) scope.
                        const prevMatchesScope = prev.data !== null
                            && prev.data.period === period
                            && (prev.data.topDeptId ?? null) === topDeptId;
                        if (mutatedSameScope && prevMatchesScope) {
                            return { ...prev, loading: false, failed: false };
                        }
                        return { data, loading: false, failed: false };
                    });
                })
                .catch(() => {
                    if (!alive) return;
                    const delay = RETRY_DELAYS_MS[attempt];
                    if (delay === undefined) {
                        setState((prev) => ({ ...prev, loading: false, failed: true }));
                        return;
                    }
                    timer = setTimeout(() => load(attempt + 1), delay);
                });
        };
        load(0);
        return () => {
            alive = false;
            if (timer) clearTimeout(timer);
        };
    }, [period, topDeptId, scopeKey, nonce]);
    const retry = React.useCallback(() => setNonce((n) => n + 1), []);
    /** Local edits (optimistic cheers) on the last good answer, mirrored into the SWR cache. */
    const update = React.useCallback((fn: (data: LeaderboardResponse) => LeaderboardResponse) => {
        mutationSeqByScopeRef.current.set(scopeKey, (mutationSeqByScopeRef.current.get(scopeKey) ?? 0) + 1);
        updateCachedLeaderboard({ period, topDeptId }, fn);
        setState((prev) => {
            if (!prev.data || prev.data.period !== period || (prev.data.topDeptId ?? null) !== topDeptId) {
                return prev;
            }
            return { ...prev, data: fn(prev.data) };
        });
    }, [period, topDeptId, scopeKey]);
    return { ...state, retry, update };
}

function ScoreBar({ entry, maxTotal, height = 4 }: { entry: LeaderboardEntryView; maxTotal: number; height?: number }) {
    const { theme } = useUnistyles();
    const dims = useDimensionColors();
    const colors = lmcColors(theme);
    const seg = scoreBarSegments(entry, maxTotal);
    return (
        <View style={[styles.barTrack, { height, borderRadius: 2, backgroundColor: colors.subtle }]}>
            <View style={{ width: `${seg.usage * 100}%`, backgroundColor: dims.usage }} />
            <View style={{ width: `${seg.knowledge * 100}%`, backgroundColor: dims.knowledge, marginLeft: seg.knowledge > 0 && seg.usage > 0 ? 1 : 0 }} />
            <View style={{ width: `${seg.ecosystem * 100}%`, backgroundColor: dims.ecosystem, marginLeft: seg.ecosystem > 0 && (seg.usage > 0 || seg.knowledge > 0) ? 1 : 0 }} />
        </View>
    );
}

function Legend() {
    const { theme } = useUnistyles();
    const dims = useDimensionColors();
    const items: Array<[string, string]> = [
        [dims.usage, t('lmc.leaderboard.boardUsage')],
        [dims.knowledge, t('lmc.leaderboard.boardKnowledge')],
        [dims.ecosystem, t('lmc.leaderboard.boardEcosystem')],
    ];
    return (
        <View style={styles.legend}>
            {items.map(([color, label]) => (
                <View key={label} style={styles.legendItem}>
                    <View style={[styles.legendDot, { backgroundColor: color }]} />
                    <Text style={[styles.legendText, { color: theme.colors.textSecondary }]}>{label}</Text>
                </View>
            ))}
        </View>
    );
}

function FormulaDialog({ tiers, parallelWork, onClose }: { tiers: LeaderboardResponse['tiers']; parallelWork?: ParallelWorkRules; onClose?: () => void }) {
    const { theme } = useUnistyles();
    const dims = useDimensionColors();
    const axisColors = leaderboardAxisColors(theme);
    const sections: Array<[string, string, string, string?]> = [
        [
            dims.usage, t('lmc.leaderboard.boardUsage'), t('lmc.leaderboard.formulaUsage'),
            parallelWork ? t('lmc.leaderboard.formulaParallel', {
                minutes: parallelWork.windowMinutes, points: parallelWork.pointsPerSlot, daily: parallelWork.dailyCap, period: parallelWork.periodCap,
                max: parallelWork.periodCap * parallelWork.pointsPerSlot,
            }) : undefined,
        ],
        [dims.knowledge, t('lmc.leaderboard.boardKnowledge'), t('lmc.leaderboard.formulaKnowledge')],
        [axisColors.purity.fill, t('lmc.leaderboard.axisPurity'), t('lmc.leaderboard.formulaPurity')],
        [dims.ecosystem, t('lmc.leaderboard.boardEcosystem'), t('lmc.leaderboard.formulaEcosystem')],
    ];
    return (
        <UtilityDialog title={t('lmc.leaderboard.formulaTitle')} onClose={onClose} maxWidth={560} fitContent testID="leaderboard-formula-dialog">
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={styles.formulaBody}>
                <Text style={[styles.formulaText, { color: theme.colors.textSecondary }]}>{t('lmc.leaderboard.formulaIntro')}</Text>
                {sections.map(([color, title, body, more]) => (
                    <View key={title} style={{ gap: 4 }}>
                        <View style={styles.legendItem}>
                            <View style={[styles.legendDot, { backgroundColor: color }]} />
                            <Text style={[styles.formulaHeading, { color: theme.colors.text }]}>{title}</Text>
                        </View>
                        <Text style={[styles.formulaText, { color: theme.colors.text }]}>{body}</Text>
                        {more ? <Text testID="leaderboard-formula-parallel" style={[styles.formulaText, { color: theme.colors.text }]}>{more}</Text> : null}
                    </View>
                ))}
                <Text style={[styles.formulaText, { color: theme.colors.textSecondary }]}>{t('lmc.leaderboard.formulaGuard')}</Text>
                <View style={{ gap: 6 }}>
                    <Text style={[styles.formulaHeading, { color: theme.colors.text }]}>{t('lmc.leaderboard.formulaTiers')}</Text>
                    {tiers.map((tier) => (
                        <View key={tier.key} style={styles.formulaRow}>
                            <Text style={[styles.formulaRowLabel, { color: theme.colors.text }]}>{`LV.${tier.level} ${leaderboardTierName(tier.key)}`}</Text>
                            <Text style={[styles.formulaRowValue, { color: theme.colors.textSecondary }]}>
                                {`≥ ${formatLeaderboardNumber(tier.minPoints)} ${t('lmc.leaderboard.pointsUnit')}`}
                            </Text>
                        </View>
                    ))}
                </View>
            </ScrollView>
        </UtilityDialog>
    );
}

const MemberRow = React.memo(function MemberRow({ row, board, maxTotal, narrow, showHeat, archetype, selected, highlighted, cheerPending, drawerEnabled, drawer, onPress, onCheer, onOpenUsage, onLayoutRow }: {
    row: RankedLeaderboardEntry;
    board: LeaderboardBoardKey;
    maxTotal: number;
    narrow: boolean;
    showHeat: boolean;
    archetype: string | null;
    selected: boolean;
    highlighted: boolean;
    cheerPending: boolean;
    /** One-pane layout: the profile opens as a drawer under its row. */
    drawerEnabled: boolean;
    /** The open drawer's content, or null while it is closed. */
    drawer: React.ReactNode;
    onPress: (accountId: string) => void;
    onCheer: (accountId: string) => void;
    onOpenUsage?: (accountId: string) => void;
    onLayoutRow: (accountId: string, y: number) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const palette = leaderboardV3Palette(theme);
    const { entry, rank, points } = row;
    // Keeps the last profile on screen while its drawer folds shut.
    const lastDrawer = React.useRef<React.ReactNode>(null);
    if (drawer) lastDrawer.current = drawer;
    const medals = entryMedals(entry);
    const rankColor = rank === 1 ? palette.metals.gold.ink : rank === 2 ? palette.metals.silver.ink : rank === 3 ? palette.metals.bronze.ink : theme.colors.textSecondary;
    return (
        <View
            onLayout={(event) => onLayoutRow(entry.accountId, event.nativeEvent.layout.y)}
            style={[
                styles.row,
                {
                    borderColor: theme.colors.divider,
                    backgroundColor: entry.isMe ? palette.champagneSoft : highlighted || selected ? colors.subtle : 'transparent',
                },
            ]}
        >
            <Pressable
                testID={`leaderboard-row-${entry.accountId}`}
                interaction="none"
                accessibilityRole="button"
                accessibilityLabel={t('lmc.leaderboard.toggleDetails', { name: entry.displayName })}
                accessibilityState={{ selected, expanded: Boolean(drawer) }}
                onPress={() => onPress(entry.accountId)}
                style={({ pressed }) => [styles.rowHead, { borderRadius: 0, opacity: pressed ? 0.75 : 1 }]}
            >
                <View style={styles.rankCol}>
                    <Text style={[styles.rowRank, { color: rankColor }]}>{rank}</Text>
                    <RankDeltaBadge delta={entry.rankDelta} testID={`leaderboard-delta-${entry.accountId}`} />
                </View>
                <HonorMemberAvatar accountId={entry.accountId} name={entry.displayName} avatarUrl={entry.avatarUrl} level={entry.tier.level} size={38} testID={`leaderboard-avatar-${entry.accountId}`} />
                <View style={styles.nameCol}>
                    <View style={styles.rowTitle}>
                        <Text numberOfLines={1} style={[styles.rowName, { color: theme.colors.text }]}>{entry.displayName}</Text>
                        {!narrow ? <HonorNameBadge accountId={entry.accountId} /> : null}
                        {entry.isMe ? (
                            <View style={[styles.meTag, { borderColor: palette.champagneBorder }]}>
                                <Text style={[styles.meTagText, { color: palette.champagneInk }]}>{t('lmc.leaderboard.me')}</Text>
                            </View>
                        ) : null}
                        {medals.length > 0 ? (
                            <View style={styles.rowMedals}>
                                {medals.slice(0, narrow ? 2 : 4).map((medal) => <AxisMedal key={`${medal.axis}-${medal.place}`} medal={medal} />)}
                            </View>
                        ) : null}
                    </View>
                    <View style={styles.rowSub}>
                        <TierBadge entry={entry} compact />
                        <Text numberOfLines={1} style={[styles.rowDept, { color: theme.colors.textSecondary }]}>
                            {entry.department?.topDeptName ?? t('lmc.leaderboard.unassigned')}
                        </Text>
                        <StreakFlame entry={entry} testID={`leaderboard-streak-${entry.accountId}`} />
                        {!narrow && archetype ? (
                            <Text numberOfLines={1} style={[styles.rowArchetype, { color: palette.champagneInk, borderColor: palette.champagneBorder }]}>{archetype}</Text>
                        ) : null}
                    </View>
                </View>
                {showHeat ? <ActivityHeatmap heat={entry.dailyHeat} testID={`leaderboard-heat-${entry.accountId}`} /> : null}
                <View style={[styles.rowPointsBox, narrow && styles.rowPointsBoxNarrow]}>
                    <Text style={[styles.rowPoints, { color: row.qualified ? theme.colors.text : theme.colors.textSecondary }]}>{formatBoardValue(board, points)}</Text>
                    {board !== 'total' ? (
                        <Text style={[styles.rowPointsSub, { color: theme.colors.textSecondary }]}>
                            {formatLeaderboardNumber(entry.totalPoints)} {t('lmc.leaderboard.pointsUnit')}
                        </Text>
                    ) : null}
                    <ScoreBar entry={entry} maxTotal={maxTotal} />
                </View>
                <CheerButton entry={entry} pending={cheerPending} onToggle={onCheer} />
                {onOpenUsage ? (
                    <Pressable
                        testID={`leaderboard-usage-member-${entry.accountId}`}
                        accessibilityRole="link"
                        accessibilityLabel={honorZh() ? `查看 ${entry.displayName} 的 AI 使用汇总` : `View ${entry.displayName} AI usage summary`}
                        tooltip={honorZh() ? '查看 AI 使用汇总' : 'AI usage summary'}
                        onPress={(e: any) => {
                            e?.stopPropagation?.();
                            onOpenUsage(entry.accountId);
                        }}
                        style={({ pressed }) => ({
                            width: 28,
                            height: 28,
                            borderRadius: 14,
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderWidth: 1,
                            borderColor: theme.colors.divider,
                            opacity: pressed ? 0.65 : 0.9,
                        })}
                    >
                        <Ionicons name="stats-chart-outline" size={13} color={theme.colors.textSecondary} />
                    </Pressable>
                ) : null}
                {narrow ? <SmoothChevron expanded={Boolean(drawer)} mode="down-up" size={15} color={theme.colors.textSecondary} /> : null}
            </Pressable>
            {drawerEnabled ? (
                <SmoothCollapsible testID={`leaderboard-drawer-reveal-${entry.accountId}`} expanded={Boolean(drawer)} unmountWhenCollapsed>
                    {drawer ?? lastDrawer.current}
                </SmoothCollapsible>
            ) : null}
        </View>
    );
});

function Segmented<T extends string>({ testID, options, value, onChange, label }: {
    testID: string; options: readonly T[]; value: T; onChange: (next: T) => void; label: (option: T) => string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const thumb = useSlidingThumb(value, options.map(label).join('|'));
    return (
        <View testID={testID} accessibilityRole="tablist" style={[styles.segmented, { backgroundColor: colors.subtle }]}>
            <SlidingThumb testID={`${testID}-thumb`} state={thumb} style={[styles.segmentThumb, { backgroundColor: theme.colors.surface }]} />
            {options.map((option) => {
                const active = option === value;
                return (
                    <Pressable
                        key={option}
                        {...thumb.segmentProps(option)}
                        testID={`${testID}-${option}`}
                        accessibilityRole="tab"
                        accessibilityState={{ selected: active }}
                        accessibilityLabel={label(option)}
                        onPress={() => onChange(option)}
                        style={[styles.segment, { backgroundColor: active && !thumb.box ? theme.colors.surface : 'transparent' }]}
                    >
                        <StableTabLabel label={label(option)} active={active} color={active ? theme.colors.text : theme.colors.textSecondary} style={styles.segmentText} />
                    </Pressable>
                );
            })}
        </View>
    );
}

/**
 * Team contribution leaderboard v3. Top bar: period, the weekly settlement countdown and the
 * scoring rules. Then department filters, the arena (underlined board rail, sculpted podium and
 * the tier gallery), the ranked ledger in podium / sprint / steady zones with cheers, and the
 * viewer's sticky self-rank anchor. From 860px wide the collector's profile is its own column;
 * below that, tapping a row opens the profile as a drawer under it.
 */
export const LeaderboardPanel = React.memo(function LeaderboardPanel({ layout = 'embedded', onOpenCommunity, onOpenMemberUsage }: {
    layout?: 'dialog' | 'embedded';
    onOpenCommunity?: (tab: 'shop' | 'wardrobe') => void;
    onOpenMemberUsage?: (accountId: string) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [period, setPeriod] = React.useState<LeaderboardPeriod>('week');
    const [board, setBoard] = React.useState<LeaderboardBoardKey>('total');
    const [topDeptId, setTopDeptId] = React.useState<string | null>(null);
    const [selectedId, setSelectedId] = React.useState<string | null>(null);
    const [profileTab, setProfileTab] = React.useState<'mine' | 'leader' | null>(null);
    const [drawerId, setDrawerId] = React.useState<string | null>(null);
    const [highlightId, setHighlightId] = React.useState<string | null>(null);
    const [cheerPending, setCheerPending] = React.useState<ReadonlySet<string>>(() => new Set());
    const cheerPendingRef = React.useRef(new Set<string>());
    const { width: windowWidth } = useWindowDimensions();
    const [width, setWidth] = React.useState(() => (windowWidth > 0 ? Math.min(windowWidth, 1100) : 900));
    const { data, loading, failed, retry, update } = useLeaderboard(period, topDeptId);
    const honors = useHonorDirectory();
    const shopOpen = honors.communityConfig.pointsShopEnabled;
    const balance = honors.myHonors?.wallet.availablePoints;
    const split = width >= SPLIT_WIDTH;
    const narrow = width < NARROW_WIDTH;
    const listWidth = split ? width - PROFILE_WIDTH - 40 : width;
    const listScrollRef = React.useRef<ScrollView>(null);
    const listTopRef = React.useRef(0);
    const rowYRef = React.useRef(new Map<string, number>());
    const highlightTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const mountedRef = React.useRef(true);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (highlightTimer.current) clearTimeout(highlightTimer.current);
        };
    }, []);

    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = Math.round(event.nativeEvent.layout.width);
        if (next > 0) setWidth((prev) => (Math.abs(prev - next) > 1 ? next : prev));
    }, []);
    const entries = React.useMemo(() => data?.entries ?? [], [data]);
    const axesById = React.useMemo(() => resolveAxes(entries), [entries]);
    const rankedFor = React.useCallback((key: LeaderboardBoardKey) => rankLeaderboardEntries(entries, key), [entries]);
    const ranked = React.useMemo(() => rankedFor(board), [rankedFor, board]);
    const tabs = React.useMemo(() => (data ? dimensionCardInfo(data, rankedFor) : []), [data, rankedFor]);
    const maxTotal = React.useMemo(() => ranked.reduce((max, row) => Math.max(max, row.entry.totalPoints), 0), [ranked]);
    const archetypeOf = React.useCallback((accountId: string) => {
        const axes = axesById.get(accountId);
        return axes ? leaderboardArchetypeLabel(deriveArchetype(axes)) : null;
    }, [axesById]);
    const openFormula = React.useCallback(() => {
        Modal.show({ component: FormulaDialog, props: { tiers: data?.tiers ?? [], parallelWork: data?.rules?.parallelWork }, blurBackdrop: true, animateExit: true });
    }, [data]);

    const onCheer = React.useCallback((accountId: string) => {
        if (cheerPendingRef.current.has(accountId)) return;
        const target = entries.find((entry) => entry.accountId === accountId);
        if (!target || target.isMe) return;
        const before = { cheeredByMe: Boolean(target.cheeredByMe), cheerCount: target.cheerCount ?? 0 };
        cheerPendingRef.current.add(accountId);
        setCheerPending(new Set(cheerPendingRef.current));
        update((prev) => {
            const next = applyOptimisticCheer(prev.entries, prev.me, accountId);
            return { ...prev, entries: next.entries, me: next.me };
        });
        const cheerScope = { period, topDeptId };
        toggleLeaderboardCheer({ targetAccountId: accountId, period })
            .then((result) => {
                const applyConfirmed = (prev: LeaderboardResponse) =>
                    (prev.period === period ? { ...prev, entries: applyCheerResult(prev.entries, result) } : prev);
                if (!mountedRef.current) {
                    updateCachedLeaderboard(cheerScope, applyConfirmed);
                    return;
                }
                update(applyConfirmed);
            })
            .catch(() => {
                const applyRollback = (prev: LeaderboardResponse) =>
                    (prev.period === period ? { ...prev, entries: applyCheerResult(prev.entries, { targetAccountId: accountId, ...before }) } : prev);
                if (!mountedRef.current) {
                    updateCachedLeaderboard(cheerScope, applyRollback);
                    return;
                }
                update(applyRollback);
            })
            .finally(() => {
                cheerPendingRef.current.delete(accountId);
                if (mountedRef.current) setCheerPending(new Set(cheerPendingRef.current));
            });
    }, [entries, period, topDeptId, update]);

    const me = data?.me ?? null;
    const myInList = me ? entries.find((entry) => entry.accountId === me.accountId) ?? null : null;
    const myAxes: LeaderboardAxesMap | null = me ? (axesById.get(me.accountId) ?? me.axes ?? null) : null;
    const leader = ranked[0]?.entry ?? null;
    const selectedEntry = (selectedId ? entries.find((entry) => entry.accountId === selectedId) : null) ?? myInList ?? leader;
    const isBothMeAndLeader = Boolean(selectedEntry && myInList && leader && selectedEntry.accountId === myInList.accountId && selectedEntry.accountId === leader.accountId);
    const profileMode: ProfileMode = isBothMeAndLeader
        ? (profileTab === 'leader' ? 'leader' : 'mine')
        : selectedEntry && myInList && selectedEntry.accountId === myInList.accountId
            ? 'mine'
            : selectedEntry && leader && selectedEntry.accountId === leader.accountId ? 'leader' : 'member';

    const onRowLayout = React.useCallback((accountId: string, y: number) => { rowYRef.current.set(accountId, y); }, []);
    const onRowPress = React.useCallback((accountId: string) => {
        setProfileTab(null);
        setSelectedId(accountId);
        if (!split) setDrawerId((prev) => (prev === accountId ? null : accountId));
    }, [split]);
    const locate = React.useCallback((accountId: string) => {
        if (!entries.some((entry) => entry.accountId === accountId)) return;
        const y = rowYRef.current.get(accountId);
        if (y !== undefined && listScrollRef.current) {
            listScrollRef.current.scrollTo({ y: Math.max(0, listTopRef.current + y - 80), animated: smoothScroll() });
        }
        setHighlightId(accountId);
        if (highlightTimer.current) clearTimeout(highlightTimer.current);
        highlightTimer.current = setTimeout(() => setHighlightId(null), HIGHLIGHT_MS);
    }, [entries]);
    const onProfileMode = React.useCallback((mode: 'mine' | 'leader') => {
        setProfileTab(mode);
        setSelectedId(mode === 'mine' ? myInList?.accountId ?? null : leader?.accountId ?? null);
    }, [myInList, leader]);
    const openFlex = React.useCallback((entry: LeaderboardEntryView) => {
        Modal.show({
            component: FlexCardModal,
            props: { entry, axes: axesById.get(entry.accountId) ?? entry.axes ?? null, periodLabel: periodLabel(period) },
            blurBackdrop: true,
            animateExit: true,
        });
    }, [axesById, period]);

    const departments = data?.departments ?? [];
    const knowledgeDate = data?.knowledgeSnapshotAt
        ? new Date(data.knowledgeSnapshotAt).toLocaleDateString(getDateLocale(), { month: 'short', day: 'numeric' })
        : null;
    const podiumKey = `${board}:${period}:${topDeptId ?? 'all'}`;
    // A board switch re-ranks at once; a period or department switch swaps when its answer lands.
    const listRef = React.useRef<View>(null);
    const shownList = data ? `${board}:${data.period}:${data.topDeptId ?? 'all'}` : null;
    const shownListRef = React.useRef(shownList);
    React.useLayoutEffect(() => {
        const previous = shownListRef.current;
        shownListRef.current = shownList;
        if (Platform.OS !== 'web' || previous === null || shownList === null || previous === shownList) return;
        playListSwap(listRef.current as unknown as HTMLElement | null);
    }, [shownList]);
    const settlementAt = React.useMemo(() => resolveNextSettlementMs(data, Date.now()), [data]);
    const showHeat = listWidth >= HEATMAP_WIDTH;

    const spinner = loading ? <ActivityIndicator size="small" color={colors.tertiary} /> : null;
    const shopEntry = honors.supported && honors.communityConfig.honorsEnabled ? (
        <Pressable
            testID="leaderboard-shop-entry"
            accessibilityRole="button"
            onPress={() => {
                const target = shopOpen ? 'shop' : 'wardrobe';
                if (onOpenCommunity) onOpenCommunity(target);
                else void import('@/components/lmc/settings/LmcSettingsDialog').then((m) => m.openLmcSettings('community'));
            }}
            style={({ pressed }) => [styles.shopEntry, { borderColor: theme.colors.divider, backgroundColor: pressed ? colors.subtle : 'transparent' }]}
        >
            <Ionicons name={shopOpen ? 'bag-handle-outline' : 'ribbon-outline'} size={14} color={theme.colors.textSecondary} />
            <Text numberOfLines={1} style={[styles.shopEntryText, { color: theme.colors.text }]}>
                {!shopOpen ? honorCopy().honorsEntry
                    : balance === undefined ? honorCopy().pointsShopEntry
                        : `${honorCopy().pointsShopEntry} · ${balance.toLocaleString('en-US')}`}
            </Text>
        </Pressable>
    ) : null;
    const formulaEntry = (
        <Pressable
            testID="leaderboard-formula-button"
            accessibilityRole="button"
            accessibilityLabel={t('lmc.leaderboard.formulaShow')}
            onPress={openFormula}
            style={({ pressed }) => [styles.formulaButton, { borderColor: theme.colors.divider, backgroundColor: pressed ? colors.subtle : 'transparent' }]}
        >
            <Ionicons name="help" size={15} color={theme.colors.textSecondary} />
        </Pressable>
    );

    const listColumn = (
        <View style={styles.column}>
            <View testID="leaderboard-topbar" style={styles.topBar}>
                <Segmented testID="leaderboard-period" options={LEADERBOARD_PERIODS} value={period} onChange={setPeriod} label={periodLabel} />
                {/* On a phone the help button stays beside the periods, so the shop entry never strands it on a third line. */}
                {narrow && shopEntry ? (
                    <>
                        {/* No spacer: its extra gap would push the button off a row the English periods nearly fill. */}
                        <View style={{ marginLeft: 'auto' }}>{formulaEntry}</View>
                        <View style={styles.topBarRow}>
                            <SettlementCountdown targetMs={settlementAt} />
                            <View style={{ flex: 1 }} />
                            {spinner}
                            {shopEntry}
                        </View>
                    </>
                ) : (
                    <>
                        <SettlementCountdown targetMs={settlementAt} />
                        <View style={{ flex: 1 }} />
                        {spinner}
                        {shopEntry}
                        {formulaEntry}
                    </>
                )}
            </View>

            {data?.viewerExcludedAsAdmin ? (
                <View
                    testID="leaderboard-admin-excluded-note"
                    style={[styles.notice, { borderColor: theme.colors.divider, backgroundColor: colors.subtle, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 12 }]}
                >
                    <Ionicons name="shield-checkmark-outline" size={14} color={theme.colors.textSecondary} />
                    <Text style={[styles.noticeText, { color: theme.colors.textSecondary, flex: 1 }]}>
                        {honorZh()
                            ? '管理员账号默认不参与天梯排名与周冠结算（保留个人积分与荣誉装扮），可在设置 → 社区功能中调整。'
                            : 'Admin accounts are excluded from leaderboard rankings by default (personal points and cosmetics still work). Adjust in Settings → Community.'}
                    </Text>
                </View>
            ) : null}

            {departments.length > 1 ? (
                <HorizontalScrollRail testID="leaderboard-departments" containerStyle={styles.horizontalScroll} style={styles.horizontalScroll} contentContainerStyle={styles.chips} activeTestID={`leaderboard-department-${topDeptId ?? 'all'}`}>
                    {[{ topDeptId: null as string | null, label: t('lmc.leaderboard.allDepartments'), count: data?.totalMembers ?? 0 },
                        ...departments.map((dept) => ({
                            topDeptId: dept.topDeptId as string | null,
                            label: dept.topDeptId === UNASSIGNED_TOP_DEPT_ID || !dept.topDeptName ? t('lmc.leaderboard.unassigned') : dept.topDeptName,
                            count: dept.memberCount,
                        }))].map((chip) => {
                        const active = chip.topDeptId === topDeptId;
                        return (
                            <Pressable
                                key={chip.topDeptId ?? '__all__'}
                                testID={`leaderboard-department-${chip.topDeptId ?? 'all'}`}
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                accessibilityLabel={`${chip.label} · ${t('lmc.leaderboard.memberCount', { count: chip.count })}`}
                                onPress={() => { setTopDeptId(chip.topDeptId); setDrawerId(null); }}
                                style={[styles.chip, { backgroundColor: active ? colors.subtle : 'transparent' }]}
                            >
                                <StableTabLabel label={chip.label} active={active} color={active ? theme.colors.text : theme.colors.textSecondary} style={styles.chipText} />
                                <Text style={[styles.chipCount, { color: theme.colors.textSecondary }]}>{chip.count}</Text>
                            </Pressable>
                        );
                    })}
                </HorizontalScrollRail>
            ) : null}

            {failed && !data ? (
                <Pressable testID="leaderboard-retry" accessibilityRole="button" onPress={retry} style={[styles.notice, { borderColor: theme.colors.divider }]}>
                    <Text style={[styles.noticeText, { color: theme.colors.textSecondary }]}>{t('lmc.leaderboard.loadFailed')}</Text>
                </Pressable>
            ) : null}

            {data ? (
                <View testID="leaderboard-arena" style={[styles.arena, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
                    <BoardTabRail tabs={tabs} value={board} onChange={setBoard} showHints={listWidth >= TAB_HINT_WIDTH} narrow={narrow} />
                    {ranked.length > 0 ? (
                        <Podium key={podiumKey} top={ranked.slice(0, 3)} board={board} narrow={narrow} selectedId={selectedEntry?.accountId ?? null} onSelect={onRowPress} archetypeOf={archetypeOf} />
                    ) : (
                        <View style={styles.arenaEmpty}>
                            <Text style={[styles.noticeText, { color: theme.colors.textSecondary }]}>{t('lmc.leaderboard.empty')}</Text>
                        </View>
                    )}
                    <TierGallery tiers={data.tiers} currentLevel={me?.tier.level ?? null} narrow={narrow} />
                </View>
            ) : null}

            {ranked.length > 0 ? (
                <>
                    <View style={styles.listHead}>
                        <Legend />
                        {knowledgeDate ? (
                            <Text style={[styles.legendText, { color: theme.colors.textSecondary }]}>
                                {t('lmc.leaderboard.knowledgeAsOf', { date: knowledgeDate })}
                            </Text>
                        ) : null}
                    </View>
                    <View
                        ref={listRef}
                        testID="leaderboard-list"
                        onLayout={(event) => { listTopRef.current = event.nativeEvent.layout.y; }}
                        style={[styles.list, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}
                    >
                        {ranked.map((row, index) => {
                            const open = !split && drawerId === row.entry.accountId;
                            const zone = leaderboardZoneOf(row.rank, ranked.length);
                            const prevZone = index > 0 ? leaderboardZoneOf(ranked[index - 1].rank, ranked.length) : null;
                            const zoneLabel = zone === 'podium' ? t('lmc.leaderboard.zonePodium') : zone === 'sprint' ? t('lmc.leaderboard.zoneSprint') : t('lmc.leaderboard.zoneSteady');
                            return (
                                <React.Fragment key={row.entry.accountId}>
                                    {zone !== prevZone ? <ZoneDivider label={zoneLabel} testID={`leaderboard-zone-${zone}`} /> : null}
                                    <MemberRow
                                        row={row}
                                        board={board}
                                        maxTotal={maxTotal}
                                        narrow={narrow}
                                        showHeat={showHeat}
                                        archetype={narrow ? null : archetypeOf(row.entry.accountId)}
                                        selected={split && selectedEntry?.accountId === row.entry.accountId}
                                        highlighted={highlightId === row.entry.accountId}
                                        cheerPending={cheerPending.has(row.entry.accountId)}
                                        onPress={onRowPress}
                                        onCheer={onCheer}
                                        onOpenUsage={onOpenMemberUsage}
                                        onLayoutRow={onRowLayout}
                                        drawerEnabled={!split}
                                        drawer={open ? (
                                            <ProfileCard
                                                entry={row.entry}
                                                axes={axesById.get(row.entry.accountId) ?? null}
                                                myAxes={myAxes}
                                                period={period}
                                                mode={row.entry.isMe ? 'mine' : 'member'}
                                                variant="inline"
                                                hasMe={Boolean(myInList)}
                                                hasLeader={Boolean(leader)}
                                                onFlex={() => openFlex(row.entry)}
                                                onOpenCommunity={onOpenCommunity}
                                            />
                                        ) : null}
                                    />
                                </React.Fragment>
                            );
                        })}
                    </View>
                </>
            ) : null}

            {data && me ? (
                <View style={[styles.anchorWrap, Platform.OS === 'web' ? WEB_STICKY_BOTTOM : null]}>
                    <SelfAnchorBar me={myInList ?? me} ranked={ranked} board={board} onLocate={() => locate(me.accountId)} />
                </View>
            ) : null}
        </View>
    );

    const profile = split && selectedEntry ? (
        <ProfileCard
            entry={selectedEntry}
            axes={axesById.get(selectedEntry.accountId) ?? null}
            myAxes={myAxes}
            period={period}
            mode={profileMode}
            variant="side"
            hasMe={Boolean(myInList)}
            hasLeader={Boolean(leader)}
            onMode={onProfileMode}
            onBackToMe={myInList ? () => setSelectedId(myInList.accountId) : undefined}
            onLocate={() => locate(selectedEntry.accountId)}
            onFlex={() => openFlex(selectedEntry)}
            onOpenCommunity={onOpenCommunity}
        />
    ) : null;

    const gutter = Platform.OS === 'web' ? (uiStableGutter as object) : null;
    if (layout === 'dialog') {
        if (split) {
            return (
                <View testID="leaderboard-panel" onLayout={onLayout} style={styles.splitRoot}>
                    <ScrollView ref={listScrollRef} style={[styles.pane, gutter]} contentContainerStyle={styles.paneContent} showsVerticalScrollIndicator>
                        {listColumn}
                    </ScrollView>
                    {profile ? (
                        <ScrollView testID="leaderboard-profile-pane" style={[styles.profilePane, gutter]} contentContainerStyle={styles.paneContent} showsVerticalScrollIndicator>
                            {profile}
                        </ScrollView>
                    ) : null}
                </View>
            );
        }
        return (
            <View testID="leaderboard-panel" onLayout={onLayout} style={styles.fill}>
                <ScrollView ref={listScrollRef} style={[styles.pane, gutter]} contentContainerStyle={styles.paneContent} showsVerticalScrollIndicator>
                    {listColumn}
                </ScrollView>
            </View>
        );
    }
    return (
        <View testID="leaderboard-panel" onLayout={onLayout} style={[styles.root, split && styles.embeddedSplit]}>
            <View style={{ flex: 1, minWidth: 0 }}>{listColumn}</View>
            {profile ? (
                <View style={[{ width: PROFILE_WIDTH, flexShrink: 0 }, Platform.OS === 'web' ? WEB_STICKY : null]}>{profile}</View>
            ) : null}
        </View>
    );
});

/** Web only: keeps the self-rank anchor at the bottom of the scrolling pane. */
const WEB_STICKY_BOTTOM = { position: 'sticky', bottom: 0, zIndex: 5 } as object;

const styles = StyleSheet.create(() => ({
    root: { gap: 16, width: '100%', maxWidth: '100%' },
    embeddedSplit: { flexDirection: 'row', alignItems: 'flex-start', gap: 20 },
    fill: { flex: 1, minHeight: 0, width: '100%' },
    splitRoot: { flex: 1, minHeight: 0, flexDirection: 'row', width: '100%' },
    pane: { flex: 1, minHeight: 0, minWidth: 0 },
    paneContent: { padding: 20, paddingBottom: 28 },
    profilePane: { width: PROFILE_WIDTH + 40, flexGrow: 0, flexShrink: 0, minHeight: 0 },
    column: { gap: 16, width: '100%', maxWidth: '100%' },
    topBar: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    segmented: { flexDirection: 'row', borderRadius: 10, padding: 2, gap: 2, height: 32 },
    segmentThumb: { top: 2, height: 28, borderRadius: 8 },
    segment: { height: 28, paddingHorizontal: 12, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    segmentText: { fontSize: 13, lineHeight: 18, ...Typography.default() },
    topBarRow: { width: '100%', flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    shopEntry: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1 },
    shopEntryText: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    formulaButton: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    chips: { gap: 4 },
    horizontalScroll: { flexGrow: 0, flexShrink: 0, width: '100%' },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, paddingHorizontal: 10, borderRadius: 8 },
    chipText: { fontSize: 13, lineHeight: 18, maxWidth: 180, ...Typography.default() },
    chipCount: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default() },
    notice: { borderWidth: 1, borderRadius: 12, paddingVertical: 24, paddingHorizontal: 16, alignItems: 'center' },
    noticeText: { fontSize: 13, lineHeight: 18, textAlign: 'center', ...Typography.default() },
    arena: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16, gap: 16, overflow: 'hidden' },
    arenaEmpty: { paddingVertical: 32, alignItems: 'center' },
    listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
    legend: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    legendDot: { width: 8, height: 8, borderRadius: 2 },
    legendText: { fontSize: 11, lineHeight: 15, ...Typography.default() },
    list: { borderWidth: 1, borderRadius: 16, overflow: 'hidden' },
    row: { borderBottomWidth: StyleSheet.hairlineWidth, position: 'relative' },
    rowHead: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 12, paddingHorizontal: 16 },
    rankCol: { width: 48, alignItems: 'center', gap: 2, flexShrink: 0 },
    rowRank: { fontSize: 16, lineHeight: 20, textAlign: 'center', fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    nameCol: { flex: 1, minWidth: 0, gap: 4 },
    rowTitle: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
    rowSub: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
    rowName: { fontSize: 14, lineHeight: 20, flexShrink: 1, ...Typography.default('semiBold') },
    rowDept: { fontSize: 12, lineHeight: 16, flexShrink: 1, ...Typography.default() },
    rowArchetype: { fontSize: 11, lineHeight: 15, paddingHorizontal: 6, borderRadius: 8, borderWidth: 1, overflow: 'hidden', flexShrink: 0, ...Typography.default('semiBold') },
    rowMedals: { flexDirection: 'row', gap: 4, flexShrink: 0 },
    meTag: { paddingHorizontal: 6, borderRadius: 6, borderWidth: 1, flexShrink: 0 },
    meTagText: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    rowPointsBox: { alignItems: 'flex-end', width: 96, gap: 4, flexShrink: 0 },
    rowPointsBoxNarrow: { width: 64 },
    rowPoints: { fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    rowPointsSub: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default() },
    barTrack: { flexDirection: 'row', overflow: 'hidden', width: '100%' },
    anchorWrap: { paddingTop: 4 },
    formulaBody: { padding: 20, gap: 16 },
    formulaHeading: { fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    formulaText: { fontSize: 13, lineHeight: 20, ...Typography.default() },
    formulaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    formulaRowLabel: { flex: 1, fontSize: 12, lineHeight: 16, ...Typography.default() },
    formulaRowValue: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], ...Typography.default() },
}));
