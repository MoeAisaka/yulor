import * as React from 'react';
import { ActivityIndicator, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { getDateLocale, t } from '@/text';
import { lmcColors } from '@/components/lmc/lmcColors';
import { uiTones } from '@/components/ui/tokens';
import { UtilityDialog } from '@/components/lmc/UtilityDialog';
import {
    fetchLeaderboard,
    formatLeaderboardNumber,
    LEADERBOARD_BOARDS,
    LEADERBOARD_PERIODS,
    rankLeaderboardEntries,
    scoreBarSegments,
    tierProgress,
    UNASSIGNED_TOP_DEPT_ID,
    type LeaderboardBoardKey,
    type LeaderboardEntryView,
    type LeaderboardPeriod,
    type LeaderboardResponse,
    type RankedLeaderboardEntry,
} from '@/sync/apiLeaderboard';

const RETRY_DELAYS_MS = [2_000, 5_000, 12_000];

function periodLabel(period: LeaderboardPeriod): string {
    if (period === 'week') return t('lmc.leaderboard.periodWeek');
    if (period === 'month') return t('lmc.leaderboard.periodMonth');
    return t('lmc.leaderboard.periodAll');
}

function boardLabel(board: LeaderboardBoardKey): string {
    if (board === 'usage') return t('lmc.leaderboard.boardUsage');
    if (board === 'knowledge') return t('lmc.leaderboard.boardKnowledge');
    if (board === 'ecosystem') return t('lmc.leaderboard.boardEcosystem');
    return t('lmc.leaderboard.boardTotal');
}

export function leaderboardTierName(key: string): string {
    if (key === 'practitioner') return t('lmc.leaderboard.tierPractitioner');
    if (key === 'builder') return t('lmc.leaderboard.tierBuilder');
    if (key === 'architect') return t('lmc.leaderboard.tierArchitect');
    if (key === 'evangelist') return t('lmc.leaderboard.tierEvangelist');
    return t('lmc.leaderboard.tierExplorer');
}

function useDimensionColors() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const knowledge = tones.success.fg;
    const ecosystem = tones.warning.fg;
    return React.useMemo(() => ({ usage: colors.brandInk, knowledge, ecosystem }), [colors.brandInk, knowledge, ecosystem]);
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

function TierBadge({ entry, compact = false }: { entry: LeaderboardEntryView; compact?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View style={[styles.tierBadge, { backgroundColor: colors.brandSoft }]}>
            <Text numberOfLines={1} style={[styles.tierBadgeText, { color: colors.brandInk }]}>
                {compact ? `LV.${entry.tier.level}` : `LV.${entry.tier.level} ${leaderboardTierName(entry.tier.key)}`}
            </Text>
        </View>
    );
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

function percentText(ratio: number): string {
    return `${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
}

/** The raw numbers behind one member's points, grouped by dimension. */
function InputsGrid({ entry, narrow }: { entry: LeaderboardEntryView; narrow: boolean }) {
    const { theme } = useUnistyles();
    const dims = useDimensionColors();
    const inputs = entry.inputs;
    if (!inputs) return null;
    const groups: Array<{ key: string; title: string; color: string; points: number; rows: Array<[string, string, number]> }> = [
        {
            key: 'usage', title: t('lmc.leaderboard.boardUsage'), color: dims.usage, points: entry.usagePoints,
            rows: [
                [t('lmc.leaderboard.inActiveDays'), formatLeaderboardNumber(inputs.usage.activeDays), entry.parts.usage.activeDays],
                [t('lmc.leaderboard.inActiveHours'), formatLeaderboardNumber(inputs.usage.netActiveHours), entry.parts.usage.activeHours],
                [t('lmc.leaderboard.inRequests'), formatLeaderboardNumber(inputs.usage.requests), entry.parts.usage.requests],
                [t('lmc.leaderboard.inTokens'), formatLeaderboardNumber(inputs.usage.totalTokens), entry.parts.usage.tokens],
                [t('lmc.leaderboard.inChannels'), formatLeaderboardNumber(inputs.usage.activeChannels), entry.parts.usage.channels],
            ],
        },
        {
            key: 'knowledge', title: t('lmc.leaderboard.boardKnowledge'), color: dims.knowledge, points: entry.knowledgePoints,
            rows: [
                [t('lmc.leaderboard.inMemories'), formatLeaderboardNumber(inputs.knowledge.businessMemories), entry.parts.knowledge.businessMemories],
                [t('lmc.leaderboard.inPurity'), percentText(inputs.knowledge.purityRatio), entry.parts.knowledge.purityBonus],
                [t('lmc.leaderboard.inSharedAll'), formatLeaderboardNumber(inputs.knowledge.sharedAllContributions), entry.parts.knowledge.sharedAll],
            ],
        },
        {
            key: 'ecosystem', title: t('lmc.leaderboard.boardEcosystem'), color: dims.ecosystem, points: entry.ecosystemPoints,
            rows: [
                [t('lmc.leaderboard.inPublished'), formatLeaderboardNumber(inputs.ecosystem.publishedSharedCount), entry.parts.ecosystem.published],
                [t('lmc.leaderboard.inPromoted'), formatLeaderboardNumber(inputs.ecosystem.promotedCount), entry.parts.ecosystem.promoted],
                [t('lmc.leaderboard.inSubscribers'), formatLeaderboardNumber(inputs.ecosystem.uniqueSubscribers), entry.parts.ecosystem.subscribers],
                [t('lmc.leaderboard.inInvocations'), formatLeaderboardNumber(inputs.ecosystem.effectiveInvocations), entry.parts.ecosystem.invocations],
                [t('lmc.leaderboard.inLikes'), formatLeaderboardNumber(inputs.ecosystem.receivedLikes), entry.parts.ecosystem.likes],
            ],
        },
    ];
    return (
        <View testID={`leaderboard-inputs-${entry.accountId}`} style={[styles.inputsGrid, narrow && styles.inputsGridNarrow]}>
            {groups.map((group) => (
                <View key={group.key} style={[styles.inputsGroup, { borderColor: theme.colors.divider }]}>
                    <View style={styles.inputsGroupHead}>
                        <View style={[styles.legendDot, { backgroundColor: group.color }]} />
                        <Text numberOfLines={1} style={[styles.inputsGroupTitle, { color: theme.colors.text }]}>{group.title}</Text>
                        <Text style={[styles.inputsGroupPoints, { color: theme.colors.text }]}>
                            {formatLeaderboardNumber(group.points)} {t('lmc.leaderboard.pointsUnit')}
                        </Text>
                    </View>
                    {group.rows.map(([label, value, points]) => (
                        <View key={label} style={styles.inputsRow}>
                            <Text numberOfLines={1} style={[styles.inputsLabel, { color: theme.colors.textSecondary }]}>{label}</Text>
                            <Text style={[styles.inputsValue, { color: theme.colors.text }]}>{value}</Text>
                            <Text style={[styles.inputsPoints, { color: theme.colors.textSecondary }]}>+{formatLeaderboardNumber(points)}</Text>
                        </View>
                    ))}
                </View>
            ))}
        </View>
    );
}

function FormulaDialog({ tiers, onClose }: { tiers: LeaderboardResponse['tiers']; onClose?: () => void }) {
    const { theme } = useUnistyles();
    const dims = useDimensionColors();
    const sections: Array<[string, string, string]> = [
        [dims.usage, t('lmc.leaderboard.boardUsage'), t('lmc.leaderboard.formulaUsage')],
        [dims.knowledge, t('lmc.leaderboard.boardKnowledge'), t('lmc.leaderboard.formulaKnowledge')],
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
                        <View key={tier.key} style={styles.inputsRow}>
                            <Text style={[styles.inputsLabel, { color: theme.colors.text }]}>{`LV.${tier.level} ${leaderboardTierName(tier.key)}`}</Text>
                            <Text style={[styles.inputsValue, { color: theme.colors.textSecondary }]}>
                                {`≥ ${formatLeaderboardNumber(tier.minPoints)} ${t('lmc.leaderboard.pointsUnit')}`}
                            </Text>
                        </View>
                    ))}
                </View>
            </ScrollView>
        </UtilityDialog>
    );
}

function MySummary({ data, onFormula }: { data: LeaderboardResponse; onFormula: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const me = data.me;
    const progress = me ? tierProgress(me) : null;
    const nextTier = me ? data.tiers.find((tier) => tier.level === me.tier.level + 1) : undefined;
    return (
        <View testID="leaderboard-my-summary" style={[styles.summary, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
            <View style={styles.summaryTop}>
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text numberOfLines={1} style={[styles.summaryEyebrow, { color: theme.colors.textSecondary }]}>
                        {me ? t('lmc.leaderboard.myRank', { index: me.rank, total: data.totalMembers }) : t('lmc.leaderboard.notRanked')}
                    </Text>
                    <View style={styles.summaryPointsRow}>
                        <Text style={[styles.summaryPoints, { color: theme.colors.text }]}>
                            {formatLeaderboardNumber(me?.totalPoints ?? 0)}
                        </Text>
                        <Text style={[styles.summaryUnit, { color: theme.colors.textSecondary }]}>{t('lmc.leaderboard.totalPoints')}</Text>
                        {me ? <TierBadge entry={me} /> : null}
                    </View>
                </View>
                <Pressable
                    testID="leaderboard-formula-button"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.leaderboard.formulaShow')}
                    onPress={onFormula}
                    style={({ pressed }) => [styles.formulaButton, { borderColor: theme.colors.divider, opacity: pressed ? 0.7 : 1 }]}
                >
                    <Ionicons name="information-circle-outline" size={15} color={theme.colors.textSecondary} />
                    <Text numberOfLines={1} style={[styles.formulaButtonText, { color: theme.colors.textSecondary }]}>{t('lmc.leaderboard.formulaShow')}</Text>
                </Pressable>
            </View>
            {me && progress ? (
                <View style={{ gap: 6 }}>
                    <View
                        accessibilityRole="progressbar"
                        accessibilityValue={{ min: 0, max: 100, now: Math.round(progress.ratio * 100) }}
                        style={[styles.progressTrack, { backgroundColor: colors.subtle }]}
                    >
                        <View style={{ width: `${progress.ratio * 100}%`, backgroundColor: colors.brandInk, borderRadius: 3 }} />
                    </View>
                    <Text style={[styles.summaryHint, { color: theme.colors.textSecondary }]}>
                        {progress.pointsToNext === null || !nextTier
                            ? t('lmc.leaderboard.topTier')
                            : t('lmc.leaderboard.nextTier', {
                                points: formatLeaderboardNumber(progress.pointsToNext),
                                name: `LV.${nextTier.level} ${leaderboardTierName(nextTier.key)}`,
                            })}
                    </Text>
                </View>
            ) : null}
        </View>
    );
}

function Podium({ top, board, maxTotal, narrow }: { top: RankedLeaderboardEntry[]; board: LeaderboardBoardKey; maxTotal: number; narrow: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    if (top.length === 0) return null;
    return (
        <View testID="leaderboard-podium" style={[styles.podium, narrow && styles.podiumNarrow]}>
            {top.map(({ entry, rank, points }) => (
                <View
                    key={entry.accountId}
                    style={[
                        styles.podiumCard,
                        narrow && styles.podiumCardNarrow,
                        { backgroundColor: theme.colors.surface, borderColor: entry.isMe ? colors.brandBorder : theme.colors.divider },
                    ]}
                >
                    <View style={styles.podiumHead}>
                        <Text style={[styles.podiumRank, { color: rank === 1 ? colors.brandInk : theme.colors.textSecondary }]}>
                            {String(rank).padStart(2, '0')}
                        </Text>
                        <TierBadge entry={entry} compact />
                    </View>
                    <Text numberOfLines={1} style={[styles.podiumName, { color: theme.colors.text }]}>{entry.displayName}</Text>
                    <Text numberOfLines={1} style={[styles.podiumDept, { color: theme.colors.textSecondary }]}>
                        {entry.department?.topDeptName ?? t('lmc.leaderboard.unassigned')}
                    </Text>
                    <View style={styles.summaryPointsRow}>
                        <Text style={[styles.podiumPoints, { color: theme.colors.text }]}>{formatLeaderboardNumber(points)}</Text>
                        <Text style={[styles.summaryUnit, { color: theme.colors.textSecondary }]}>
                            {board === 'total' ? t('lmc.leaderboard.pointsUnit') : `${t('lmc.leaderboard.pointsUnit')} · ${boardLabel(board)}`}
                        </Text>
                    </View>
                    <ScoreBar entry={entry} maxTotal={maxTotal} />
                </View>
            ))}
        </View>
    );
}

const MemberRow = React.memo(function MemberRow({ row, board, maxTotal, narrow, expanded, onToggle }: {
    row: RankedLeaderboardEntry; board: LeaderboardBoardKey; maxTotal: number; narrow: boolean; expanded: boolean; onToggle: (accountId: string) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { entry, rank, points } = row;
    const canExpand = Boolean(entry.inputs);
    return (
        <View style={[styles.row, { borderColor: theme.colors.divider }, entry.isMe && { backgroundColor: colors.brandSoft }]}>
            <Pressable
                testID={`leaderboard-row-${entry.accountId}`}
                interaction="none"
                accessibilityRole="button"
                accessibilityLabel={t('lmc.leaderboard.toggleDetails', { name: entry.displayName })}
                accessibilityState={{ expanded }}
                disabled={!canExpand}
                onPress={() => onToggle(entry.accountId)}
                style={({ pressed }) => [styles.rowHead, { opacity: pressed ? 0.75 : 1 }]}
            >
                <Text style={[styles.rowRank, { color: rank <= 3 ? colors.brandInk : theme.colors.textSecondary }]}>{rank}</Text>
                <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
                    <View style={styles.rowTitle}>
                        <Text numberOfLines={1} style={[styles.rowName, { color: theme.colors.text }]}>{entry.displayName}</Text>
                        {entry.isMe ? (
                            <View style={[styles.meTag, { borderColor: colors.brandBorder }]}>
                                <Text style={[styles.meTagText, { color: colors.brandInk }]}>{t('lmc.leaderboard.me')}</Text>
                            </View>
                        ) : null}
                        <TierBadge entry={entry} compact={narrow} />
                        {!narrow ? (
                            <Text numberOfLines={1} style={[styles.rowDept, { color: theme.colors.textSecondary }]}>
                                {entry.department?.topDeptName ?? t('lmc.leaderboard.unassigned')}
                            </Text>
                        ) : null}
                    </View>
                    <ScoreBar entry={entry} maxTotal={maxTotal} />
                </View>
                <View style={styles.rowPointsBox}>
                    <Text style={[styles.rowPoints, { color: theme.colors.text }]}>{formatLeaderboardNumber(points)}</Text>
                    {board !== 'total' ? (
                        <Text style={[styles.rowPointsSub, { color: theme.colors.textSecondary }]}>
                            {formatLeaderboardNumber(entry.totalPoints)} {t('lmc.leaderboard.pointsUnit')}
                        </Text>
                    ) : null}
                </View>
                {canExpand ? <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color={theme.colors.textSecondary} /> : null}
            </Pressable>
            {expanded && canExpand ? <InputsGrid entry={entry} narrow={narrow} /> : null}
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
                        style={[styles.segment, active && { backgroundColor: theme.colors.surface }]}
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

/** Team contribution leaderboard: the viewer's own standing, a podium, and the full ranked list. */
export const LeaderboardPanel = React.memo(function LeaderboardPanel() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [period, setPeriod] = React.useState<LeaderboardPeriod>('week');
    const [board, setBoard] = React.useState<LeaderboardBoardKey>('total');
    const [topDeptId, setTopDeptId] = React.useState<string | null>(null);
    const [expandedId, setExpandedId] = React.useState<string | null>(null);
    const [width, setWidth] = React.useState(900);
    const { data, loading, failed, retry } = useLeaderboard(period, topDeptId);
    const narrow = width < 560;

    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = Math.round(event.nativeEvent.layout.width);
        if (next > 0) setWidth((prev) => (Math.abs(prev - next) > 1 ? next : prev));
    }, []);
    const ranked = React.useMemo(() => rankLeaderboardEntries(data?.entries ?? [], board), [data, board]);
    const maxTotal = React.useMemo(() => ranked.reduce((max, row) => Math.max(max, row.entry.totalPoints), 0), [ranked]);
    const toggle = React.useCallback((accountId: string) => setExpandedId((prev) => (prev === accountId ? null : accountId)), []);
    const openFormula = React.useCallback(() => {
        Modal.show({ component: FormulaDialog, props: { tiers: data?.tiers ?? [] }, blurBackdrop: true, animateExit: true });
    }, [data]);

    const departments = data?.departments ?? [];
    const knowledgeDate = data?.knowledgeSnapshotAt
        ? new Date(data.knowledgeSnapshotAt).toLocaleDateString(getDateLocale(), { month: 'short', day: 'numeric' })
        : null;

    return (
        <View testID="leaderboard-panel" onLayout={onLayout} style={styles.root}>
            <View style={[styles.controls, narrow && styles.controlsNarrow]}>
                <Segmented testID="leaderboard-period" options={LEADERBOARD_PERIODS} value={period} onChange={setPeriod} label={periodLabel} />
                {loading ? <ActivityIndicator size="small" color={colors.tertiary} /> : null}
            </View>

            {data ? <MySummary data={data} onFormula={openFormula} /> : null}

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.boardTabs}>
                <Segmented testID="leaderboard-board" options={LEADERBOARD_BOARDS} value={board} onChange={setBoard} label={boardLabel} />
            </ScrollView>

            {departments.length > 1 ? (
                <ScrollView testID="leaderboard-departments" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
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
                                onPress={() => { setTopDeptId(chip.topDeptId); setExpandedId(null); }}
                                style={[styles.chip, { borderColor: active ? colors.brandBorder : theme.colors.divider }, active && { backgroundColor: colors.brandSoft }]}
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
                    <Podium top={ranked.slice(0, 3)} board={board} maxTotal={maxTotal} narrow={narrow} />
                    <View style={styles.listHead}>
                        <Legend />
                        {knowledgeDate ? (
                            <Text style={[styles.legendText, { color: theme.colors.textSecondary }]}>
                                {t('lmc.leaderboard.knowledgeAsOf', { date: knowledgeDate })}
                            </Text>
                        ) : null}
                    </View>
                    <View testID="leaderboard-list" style={[styles.list, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
                        {ranked.map((row) => (
                            <MemberRow
                                key={row.entry.accountId}
                                row={row}
                                board={board}
                                maxTotal={maxTotal}
                                narrow={narrow}
                                expanded={expandedId === row.entry.accountId}
                                onToggle={toggle}
                            />
                        ))}
                    </View>
                </>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    root: { gap: 14, width: '100%', maxWidth: '100%' },
    controls: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
    controlsNarrow: { justifyContent: 'space-between' },
    boardTabs: { flexGrow: 1 },
    segmented: { flexDirection: 'row', borderRadius: 10, padding: 3, gap: 2 },
    segment: { minHeight: 32, paddingHorizontal: 12, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    segmentText: { fontSize: 13, lineHeight: 18, ...Typography.default() },
    segmentTextActive: { ...Typography.default('semiBold') },
    summary: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 14 },
    summaryTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
    summaryEyebrow: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    summaryPointsRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
    summaryPoints: { fontSize: 32, lineHeight: 38, letterSpacing: -0.6, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    summaryUnit: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    summaryHint: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    progressTrack: { height: 6, borderRadius: 3, flexDirection: 'row', overflow: 'hidden' },
    formulaButton: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, paddingHorizontal: 10, borderRadius: 16, borderWidth: 1, flexShrink: 0 },
    formulaButtonText: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    tierBadge: { paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 5, flexShrink: 0 },
    tierBadgeText: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    chips: { gap: 8, paddingRight: 4 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1 },
    chipText: { fontSize: 13, lineHeight: 18, maxWidth: 180, ...Typography.default() },
    chipCount: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default() },
    notice: { borderWidth: 1, borderRadius: 12, paddingVertical: 22, paddingHorizontal: 16, alignItems: 'center' },
    noticeText: { fontSize: 13, lineHeight: 18, textAlign: 'center', ...Typography.default() },
    podium: { flexDirection: 'row', gap: 12 },
    podiumNarrow: { flexDirection: 'column' },
    podiumCard: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: 14, padding: 14, gap: 6 },
    podiumCardNarrow: { flex: 0 },
    podiumHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    podiumRank: { fontSize: 22, lineHeight: 26, letterSpacing: -0.4, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    podiumName: { fontSize: 15, lineHeight: 20, ...Typography.default('semiBold') },
    podiumDept: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    podiumPoints: { fontSize: 20, lineHeight: 26, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    listHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
    legend: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    legendDot: { width: 8, height: 8, borderRadius: 2 },
    legendText: { fontSize: 11, lineHeight: 15, ...Typography.default() },
    list: { borderWidth: 1, borderRadius: 14, overflow: 'hidden' },
    row: { borderBottomWidth: StyleSheet.hairlineWidth },
    rowHead: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingVertical: 10, paddingHorizontal: 12 },
    rowRank: { width: 26, textAlign: 'center', fontSize: 14, lineHeight: 18, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    rowTitle: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
    rowName: { fontSize: 14, lineHeight: 19, flexShrink: 1, ...Typography.default('semiBold') },
    rowDept: { fontSize: 12, lineHeight: 16, flexShrink: 2, ...Typography.default() },
    meTag: { paddingHorizontal: 5, borderRadius: 5, borderWidth: 1, flexShrink: 0 },
    meTagText: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    rowPointsBox: { alignItems: 'flex-end', minWidth: 52, flexShrink: 0 },
    rowPoints: { fontSize: 15, lineHeight: 20, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    rowPointsSub: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default() },
    barTrack: { flexDirection: 'row', overflow: 'hidden', width: '100%' },
    inputsGrid: { flexDirection: 'row', gap: 10, paddingHorizontal: 12, paddingBottom: 12 },
    inputsGridNarrow: { flexDirection: 'column' },
    inputsGroup: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: 10, padding: 10, gap: 5 },
    inputsGroupHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 },
    inputsGroupTitle: { flex: 1, fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    inputsGroupPoints: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    inputsRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    inputsLabel: { flex: 1, fontSize: 12, lineHeight: 16, ...Typography.default() },
    inputsValue: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], ...Typography.default() },
    inputsPoints: { minWidth: 36, textAlign: 'right', fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default() },
    formulaBody: { padding: 20, gap: 14 },
    formulaHeading: { fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    formulaText: { fontSize: 13, lineHeight: 20, ...Typography.default() },
}));
