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
import { UtilityDialog } from '@/components/lmc/UtilityDialog';
import {
    entryMedals,
    fetchLeaderboard,
    formatLeaderboardNumber,
    LEADERBOARD_PERIODS,
    rankLeaderboardEntries,
    resolveAxes,
    scoreBarSegments,
    UNASSIGNED_TOP_DEPT_ID,
    type LeaderboardAxesMap,
    type LeaderboardBoardKey,
    type LeaderboardEntryView,
    type LeaderboardPeriod,
    type LeaderboardResponse,
    type RankedLeaderboardEntry,
} from '@/sync/apiLeaderboard';
import { AxisMedal } from './leaderboard/AxisMedal';
import { ChaseBar, leaderboardTierName, TierBadge } from './leaderboard/ChaseBar';
import { DimensionCards, dimensionCardInfo } from './leaderboard/DimensionCards';
import { Podium } from './leaderboard/Podium';
import { ProfileCard, type ProfileMode } from './leaderboard/ProfileCard';
import { formatBoardValue, leaderboardAxisColors, leaderboardBoardColor } from './leaderboard/leaderboardTheme';

export { leaderboardTierName };

const RETRY_DELAYS_MS = [2_000, 5_000, 12_000];
/** At or above this panel width the profile sits in its own column next to the list. */
const SPLIT_WIDTH = 860;
const NARROW_WIDTH = 560;
/** Seven equal board cards need at least this much list width; below it they scroll sideways. */
const CARDS_GRID_WIDTH = 840;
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
    const [state, setState] = React.useState<{ data: LeaderboardResponse | null; loading: boolean; failed: boolean }>({
        data: null, loading: true, failed: false,
    });
    const [nonce, setNonce] = React.useState(0);
    React.useEffect(() => {
        let alive = true;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const load = (attempt: number) => {
            setState((prev) => ({ ...prev, loading: true, failed: false }));
            fetchLeaderboard({ period, topDeptId })
                .then((data) => { if (alive) setState({ data, loading: false, failed: false }); })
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
    }, [period, topDeptId, nonce]);
    const retry = React.useCallback(() => setNonce((n) => n + 1), []);
    return { ...state, retry };
}

function ScoreBar({ entry, maxTotal, height = 6 }: { entry: LeaderboardEntryView; maxTotal: number; height?: number }) {
    const { theme } = useUnistyles();
    const dims = useDimensionColors();
    const colors = lmcColors(theme);
    const seg = scoreBarSegments(entry, maxTotal);
    return (
        <View style={[styles.barTrack, { height, borderRadius: height / 2, backgroundColor: colors.subtle }]}>
            <View style={{ width: `${seg.usage * 100}%`, backgroundColor: dims.usage }} />
            <View style={{ width: `${seg.knowledge * 100}%`, backgroundColor: dims.knowledge }} />
            <View style={{ width: `${seg.ecosystem * 100}%`, backgroundColor: dims.ecosystem }} />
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

function FormulaDialog({ tiers, onClose }: { tiers: LeaderboardResponse['tiers']; onClose?: () => void }) {
    const { theme } = useUnistyles();
    const dims = useDimensionColors();
    const axisColors = leaderboardAxisColors(theme);
    const sections: Array<[string, string, string]> = [
        [dims.usage, t('lmc.leaderboard.boardUsage'), t('lmc.leaderboard.formulaUsage')],
        [dims.knowledge, t('lmc.leaderboard.boardKnowledge'), t('lmc.leaderboard.formulaKnowledge')],
        [axisColors.purity.fill, t('lmc.leaderboard.axisPurity'), t('lmc.leaderboard.formulaPurity')],
        [dims.ecosystem, t('lmc.leaderboard.boardEcosystem'), t('lmc.leaderboard.formulaEcosystem')],
    ];
    return (
        <UtilityDialog title={t('lmc.leaderboard.formulaTitle')} onClose={onClose} maxWidth={560} fitContent testID="leaderboard-formula-dialog">
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={styles.formulaBody}>
                <Text style={[styles.formulaText, { color: theme.colors.textSecondary }]}>{t('lmc.leaderboard.formulaIntro')}</Text>
                {sections.map(([color, title, body]) => (
                    <View key={title} style={{ gap: 4 }}>
                        <View style={styles.legendItem}>
                            <View style={[styles.legendDot, { backgroundColor: color }]} />
                            <Text style={[styles.formulaHeading, { color: theme.colors.text }]}>{title}</Text>
                        </View>
                        <Text style={[styles.formulaText, { color: theme.colors.text }]}>{body}</Text>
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

const MemberRow = React.memo(function MemberRow({ row, board, maxTotal, narrow, selected, highlighted, drawer, onPress, onLayoutRow }: {
    row: RankedLeaderboardEntry;
    board: LeaderboardBoardKey;
    maxTotal: number;
    narrow: boolean;
    selected: boolean;
    highlighted: boolean;
    /** Narrow screens: the profile drawer shown under this row. */
    drawer: React.ReactNode;
    onPress: (accountId: string) => void;
    onLayoutRow: (accountId: string, y: number) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { entry, rank, points } = row;
    const accent = leaderboardBoardColor(theme, board, colors.brandInk);
    const medals = entryMedals(entry);
    return (
        <View
            onLayout={(event) => onLayoutRow(entry.accountId, event.nativeEvent.layout.y)}
            style={[
                styles.row,
                {
                    borderColor: theme.colors.divider,
                    backgroundColor: entry.isMe ? colors.brandSoft : selected ? colors.subtle : 'transparent',
                },
            ]}
        >
            <View style={[styles.rowAccent, { backgroundColor: highlighted || selected ? accent : 'transparent' }]} />
            <Pressable
                testID={`leaderboard-row-${entry.accountId}`}
                interaction="none"
                accessibilityRole="button"
                accessibilityLabel={t('lmc.leaderboard.toggleDetails', { name: entry.displayName })}
                accessibilityState={{ selected, expanded: Boolean(drawer) }}
                onPress={() => onPress(entry.accountId)}
                style={({ pressed }) => [styles.rowHead, { opacity: pressed ? 0.75 : 1 }]}
            >
                <Text style={[styles.rowRank, { color: rank <= 3 ? accent : theme.colors.textSecondary }]}>{rank}</Text>
                <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                    <View style={styles.rowTitle}>
                        <Text numberOfLines={1} style={[styles.rowName, { color: theme.colors.text }]}>{entry.displayName}</Text>
                        {entry.isMe ? (
                            <View style={[styles.meTag, { borderColor: colors.brandBorder }]}>
                                <Text style={[styles.meTagText, { color: colors.brandInk }]}>{t('lmc.leaderboard.me')}</Text>
                            </View>
                        ) : null}
                        <TierBadge entry={entry} compact={narrow} />
                        {medals.length > 0 ? (
                            <View style={styles.rowMedals}>
                                {medals.slice(0, narrow ? 2 : 4).map((medal) => <AxisMedal key={`${medal.axis}-${medal.place}`} medal={medal} />)}
                            </View>
                        ) : null}
                        {!narrow ? (
                            <Text numberOfLines={1} style={[styles.rowDept, { color: theme.colors.textSecondary }]}>
                                {entry.department?.topDeptName ?? t('lmc.leaderboard.unassigned')}
                            </Text>
                        ) : null}
                    </View>
                    <ScoreBar entry={entry} maxTotal={maxTotal} />
                </View>
                <View style={styles.rowPointsBox}>
                    <Text style={[styles.rowPoints, { color: row.qualified ? theme.colors.text : theme.colors.textSecondary }]}>{formatBoardValue(board, points)}</Text>
                    {board !== 'total' ? (
                        <Text style={[styles.rowPointsSub, { color: theme.colors.textSecondary }]}>
                            {formatLeaderboardNumber(entry.totalPoints)} {t('lmc.leaderboard.pointsUnit')}
                        </Text>
                    ) : null}
                </View>
                {narrow ? <Ionicons name={drawer ? 'chevron-up' : 'chevron-down'} size={15} color={theme.colors.textSecondary} /> : null}
            </Pressable>
            {drawer}
        </View>
    );
});

function Segmented<T extends string>({ testID, options, value, onChange, label }: {
    testID: string; options: readonly T[]; value: T; onChange: (next: T) => void; label: (option: T) => string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View testID={testID} accessibilityRole="tablist" style={[styles.segmented, { backgroundColor: colors.subtle }]}>
            {options.map((option) => {
                const active = option === value;
                return (
                    <Pressable
                        key={option}
                        testID={`${testID}-${option}`}
                        accessibilityRole="tab"
                        accessibilityState={{ selected: active }}
                        accessibilityLabel={label(option)}
                        onPress={() => onChange(option)}
                        style={[styles.segment, { backgroundColor: active ? theme.colors.surface : 'transparent' }]}
                    >
                        <Text numberOfLines={1} style={[styles.segmentText, { color: active ? theme.colors.text : theme.colors.textSecondary }, active && styles.segmentTextActive]}>
                            {label(option)}
                        </Text>
                    </Pressable>
                );
            })}
        </View>
    );
}

/**
 * Team contribution leaderboard: the viewer's standing and chase bar, seven board cards, a
 * podium, the ranked list and a six-axis profile. From 860px wide the profile is its own
 * column (an independently scrolling pane in the dialog, sticky on web when embedded); below
 * that, tapping a row opens the profile as a drawer under it.
 */
export const LeaderboardPanel = React.memo(function LeaderboardPanel({ layout = 'embedded' }: { layout?: 'dialog' | 'embedded' }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [period, setPeriod] = React.useState<LeaderboardPeriod>('week');
    const [board, setBoard] = React.useState<LeaderboardBoardKey>('total');
    const [topDeptId, setTopDeptId] = React.useState<string | null>(null);
    const [selectedId, setSelectedId] = React.useState<string | null>(null);
    const [profileTab, setProfileTab] = React.useState<'mine' | 'leader' | null>(null);
    const [drawerId, setDrawerId] = React.useState<string | null>(null);
    const [highlightId, setHighlightId] = React.useState<string | null>(null);
    const { width: windowWidth } = useWindowDimensions();
    const [width, setWidth] = React.useState(() => (windowWidth > 0 ? Math.min(windowWidth, 1100) : 900));
    const { data, loading, failed, retry } = useLeaderboard(period, topDeptId);
    const split = width >= SPLIT_WIDTH;
    const narrow = width < NARROW_WIDTH;
    const listWidth = split ? width - PROFILE_WIDTH - 40 : width;
    const listScrollRef = React.useRef<ScrollView>(null);
    const listTopRef = React.useRef(0);
    const rowYRef = React.useRef(new Map<string, number>());
    const highlightTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    React.useEffect(() => () => { if (highlightTimer.current) clearTimeout(highlightTimer.current); }, []);

    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = Math.round(event.nativeEvent.layout.width);
        if (next > 0) setWidth((prev) => (Math.abs(prev - next) > 1 ? next : prev));
    }, []);
    const entries = React.useMemo(() => data?.entries ?? [], [data]);
    const axesById = React.useMemo(() => resolveAxes(entries), [entries]);
    const rankedFor = React.useCallback((key: LeaderboardBoardKey) => rankLeaderboardEntries(entries, key), [entries]);
    const ranked = React.useMemo(() => rankedFor(board), [rankedFor, board]);
    const cards = React.useMemo(() => (data ? dimensionCardInfo(data, rankedFor) : []), [data, rankedFor]);
    const maxTotal = React.useMemo(() => ranked.reduce((max, row) => Math.max(max, row.entry.totalPoints), 0), [ranked]);
    const openFormula = React.useCallback(() => {
        Modal.show({ component: FormulaDialog, props: { tiers: data?.tiers ?? [] }, blurBackdrop: true, animateExit: true });
    }, [data]);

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
        const y = rowYRef.current.get(accountId);
        if (y !== undefined && listScrollRef.current) {
            listScrollRef.current.scrollTo({ y: Math.max(0, listTopRef.current + y - 80), animated: true });
        }
        setHighlightId(accountId);
        if (highlightTimer.current) clearTimeout(highlightTimer.current);
        highlightTimer.current = setTimeout(() => setHighlightId(null), HIGHLIGHT_MS);
    }, []);
    const onProfileMode = React.useCallback((mode: 'mine' | 'leader') => {
        setProfileTab(mode);
        setSelectedId(mode === 'mine' ? myInList?.accountId ?? null : leader?.accountId ?? null);
    }, [myInList, leader]);

    const departments = data?.departments ?? [];
    const knowledgeDate = data?.knowledgeSnapshotAt
        ? new Date(data.knowledgeSnapshotAt).toLocaleDateString(getDateLocale(), { month: 'short', day: 'numeric' })
        : null;
    const podiumKey = `${board}:${period}:${topDeptId ?? 'all'}`;

    const listColumn = (
        <View style={styles.column}>
            <View style={[styles.controls, narrow && styles.controlsNarrow]}>
                <Segmented testID="leaderboard-period" options={LEADERBOARD_PERIODS} value={period} onChange={setPeriod} label={periodLabel} />
                {loading ? <ActivityIndicator size="small" color={colors.tertiary} /> : null}
            </View>

            {data ? <ChaseBar data={data} me={me} myAxes={myAxes} board={board} ranked={ranked} onFormula={openFormula} /> : null}

            {data ? (
                <DimensionCards
                    cards={cards}
                    value={board}
                    onChange={setBoard}
                    layoutMode={listWidth >= CARDS_GRID_WIDTH ? 'row' : listWidth >= 480 ? 'wrap' : 'scroll'}
                />
            ) : null}

            {departments.length > 1 ? (
                <ScrollView testID="leaderboard-departments" horizontal showsHorizontalScrollIndicator={false} style={styles.horizontalScroll} contentContainerStyle={styles.chips}>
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
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                accessibilityLabel={`${chip.label} · ${t('lmc.leaderboard.memberCount', { count: chip.count })}`}
                                onPress={() => { setTopDeptId(chip.topDeptId); setDrawerId(null); }}
                                style={[styles.chip, { borderColor: active ? colors.brandBorder : theme.colors.divider, backgroundColor: active ? colors.brandSoft : 'transparent' }]}
                            >
                                <Text numberOfLines={1} style={[styles.chipText, { color: active ? colors.brandInk : theme.colors.text }]}>{chip.label}</Text>
                                <Text style={[styles.chipCount, { color: active ? colors.brandInk : theme.colors.textSecondary }]}>{chip.count}</Text>
                            </Pressable>
                        );
                    })}
                </ScrollView>
            ) : null}

            {failed && !data ? (
                <Pressable testID="leaderboard-retry" accessibilityRole="button" onPress={retry} style={[styles.notice, { borderColor: theme.colors.divider }]}>
                    <Text style={[styles.noticeText, { color: theme.colors.textSecondary }]}>{t('lmc.leaderboard.loadFailed')}</Text>
                </Pressable>
            ) : null}

            {data && ranked.length === 0 ? (
                <View style={[styles.notice, { borderColor: theme.colors.divider }]}>
                    <Text style={[styles.noticeText, { color: theme.colors.textSecondary }]}>{t('lmc.leaderboard.empty')}</Text>
                </View>
            ) : null}

            {ranked.length > 0 ? (
                <>
                    <Podium key={podiumKey} top={ranked.slice(0, 3)} board={board} narrow={narrow} selectedId={selectedEntry?.accountId ?? null} onSelect={onRowPress} />
                    <View style={styles.listHead}>
                        <Legend />
                        {knowledgeDate ? (
                            <Text style={[styles.legendText, { color: theme.colors.textSecondary }]}>
                                {t('lmc.leaderboard.knowledgeAsOf', { date: knowledgeDate })}
                            </Text>
                        ) : null}
                    </View>
                    <View
                        testID="leaderboard-list"
                        onLayout={(event) => { listTopRef.current = event.nativeEvent.layout.y; }}
                        style={[styles.list, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}
                    >
                        {ranked.map((row) => {
                            const open = !split && drawerId === row.entry.accountId;
                            return (
                                <MemberRow
                                    key={row.entry.accountId}
                                    row={row}
                                    board={board}
                                    maxTotal={maxTotal}
                                    narrow={narrow}
                                    selected={split && selectedEntry?.accountId === row.entry.accountId}
                                    highlighted={highlightId === row.entry.accountId}
                                    onPress={onRowPress}
                                    onLayoutRow={onRowLayout}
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
                                        />
                                    ) : null}
                                />
                            );
                        })}
                    </View>
                </>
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
                        <ScrollView testID="leaderboard-profile-pane" style={[styles.profilePane, { borderColor: theme.colors.divider }, gutter]} contentContainerStyle={styles.paneContent} showsVerticalScrollIndicator>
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

const styles = StyleSheet.create(() => ({
    root: { gap: 14, width: '100%', maxWidth: '100%' },
    embeddedSplit: { flexDirection: 'row', alignItems: 'flex-start', gap: 16 },
    fill: { flex: 1, minHeight: 0, width: '100%' },
    splitRoot: { flex: 1, minHeight: 0, flexDirection: 'row', width: '100%' },
    pane: { flex: 1, minHeight: 0, minWidth: 0 },
    paneContent: { padding: 20, paddingBottom: 28 },
    profilePane: { width: PROFILE_WIDTH + 40, flexGrow: 0, flexShrink: 0, minHeight: 0, borderLeftWidth: StyleSheet.hairlineWidth },
    column: { gap: 14, width: '100%', maxWidth: '100%' },
    controls: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
    controlsNarrow: { justifyContent: 'space-between' },
    segmented: { flexDirection: 'row', borderRadius: 10, padding: 3, gap: 2 },
    segment: { minHeight: 32, paddingHorizontal: 12, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    segmentText: { fontSize: 13, lineHeight: 18, ...Typography.default() },
    segmentTextActive: { ...Typography.default('semiBold') },
    chips: { gap: 8, paddingRight: 4 },
    horizontalScroll: { flexGrow: 0, flexShrink: 0, width: '100%' },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1 },
    chipText: { fontSize: 13, lineHeight: 18, maxWidth: 180, ...Typography.default() },
    chipCount: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default() },
    notice: { borderWidth: 1, borderRadius: 12, paddingVertical: 22, paddingHorizontal: 16, alignItems: 'center' },
    noticeText: { fontSize: 13, lineHeight: 18, textAlign: 'center', ...Typography.default() },
    listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
    legend: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    legendDot: { width: 8, height: 8, borderRadius: 2 },
    legendText: { fontSize: 11, lineHeight: 15, ...Typography.default() },
    list: { borderWidth: 1, borderRadius: 14, overflow: 'hidden' },
    row: { borderBottomWidth: StyleSheet.hairlineWidth, position: 'relative' },
    rowAccent: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, zIndex: 1 },
    rowHead: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 10, paddingHorizontal: 12 },
    rowRank: { width: 26, textAlign: 'center', fontSize: 14, lineHeight: 18, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    rowTitle: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
    rowName: { fontSize: 14, lineHeight: 19, flexShrink: 1, ...Typography.default('semiBold') },
    rowDept: { fontSize: 12, lineHeight: 16, flexShrink: 2, ...Typography.default() },
    rowMedals: { flexDirection: 'row', gap: 3, flexShrink: 0 },
    meTag: { paddingHorizontal: 5, borderRadius: 5, borderWidth: 1, flexShrink: 0 },
    meTagText: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    rowPointsBox: { alignItems: 'flex-end', minWidth: 52, flexShrink: 0 },
    rowPoints: { fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    rowPointsSub: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default() },
    barTrack: { flexDirection: 'row', overflow: 'hidden', width: '100%' },
    formulaBody: { padding: 20, gap: 14 },
    formulaHeading: { fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    formulaText: { fontSize: 13, lineHeight: 20, ...Typography.default() },
    formulaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    formulaRowLabel: { flex: 1, fontSize: 12, lineHeight: 16, ...Typography.default() },
    formulaRowValue: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], ...Typography.default() },
}));
