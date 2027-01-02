import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HorizontalScrollRail } from '@/components/lmc/HorizontalScrollRail';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { StableTabLabel } from './StableTabLabel';
import { useTactilePop } from '@/hooks/useTactilePop';
import { t } from '@/text';
import {
    chaseGap,
    formatLeaderboardNumber,
    normalizeDailyHeat,
    normalizeRankDelta,
    splitCountdown,
    streakFlameDays,
    tierProgress,
    type LeaderboardBoardKey,
    type LeaderboardEntryView,
    type LeaderboardRankDelta,
    type LeaderboardResponse,
    type RankedLeaderboardEntry,
} from '@/sync/apiLeaderboard';
import { leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';
import { leaderboardTierName } from './ChaseBar';
import { TierCrest } from './TierCrest';
import { formatBoardDelta, LEADERBOARD_AXIS_ICONS, leaderboardBoardColor, leaderboardBoardGuide, leaderboardBoardLabel } from './leaderboardTheme';
import { PROGRESS_FILL, progressFillStyle } from './progressMotion';

const pad2 = (value: number) => String(value).padStart(2, '0');

/** Text for a countdown: "2d 03:14" over a day, "03:14:09" under it. */
export function formatCountdown(targetMs: number, nowMs: number): string {
    const { days, hours, minutes, seconds } = splitCountdown(targetMs, nowMs);
    if (days === 0 && hours === 0 && minutes === 0 && seconds === 0) return t('lmc.leaderboard.settleSoon');
    if (days > 0) return t('lmc.leaderboard.settleDays', { n: days, time: `${pad2(hours)}:${pad2(minutes)}` });
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`;
}

/** Live weekly settlement countdown: ticks every minute, every second in the final hour. One timer, always cleared. */
export const SettlementCountdown = React.memo(function SettlementCountdown({ targetMs, nowSource = Date.now }: {
    targetMs: number;
    nowSource?: () => number;
}) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const [now, setNow] = React.useState(() => nowSource());
    const remaining = targetMs - now;
    const interval = remaining <= 3_600_000 ? 1_000 : 60_000;
    React.useEffect(() => {
        const timer = setInterval(() => setNow(nowSource()), interval);
        return () => clearInterval(timer);
    }, [interval, nowSource]);
    const text = formatCountdown(targetMs, now);
    return (
        <View
            testID="leaderboard-countdown"
            accessibilityRole="timer"
            accessibilityLabel={`${t('lmc.leaderboard.settleIn', { time: text })} · ${t('lmc.leaderboard.settleHint')}`}
            {...(Platform.OS === 'web' ? ({ title: t('lmc.leaderboard.settleHint') } as object) : {})}
            style={[styles.countdown, { backgroundColor: palette.champagneSoft, borderColor: palette.champagneBorder }]}
        >
            <View style={[styles.countdownDot, { backgroundColor: palette.champagne }]} />
            <Text numberOfLines={1} style={[styles.countdownText, { color: palette.champagneInk }]}>
                {t('lmc.leaderboard.settleIn', { time: text })}
            </Text>
        </View>
    );
});

export interface BoardTabInfo { board: LeaderboardBoardKey; leader: string | null; value: string | null; count: number }

/** The tab's 10px padding plus the underline's own 2px margin. */
const TAB_UNDERLINE_INSET = 12;

/** Underlined board rail: overall + six axes, icon + label + 2px active underline + a compact leader hint; descriptions stay inside hover tooltips and a zero-shift tap popover for touch devices. */
export const BoardTabRail = React.memo(function BoardTabRail({ tabs, value, onChange, showHints }: {
    tabs: BoardTabInfo[];
    value: LeaderboardBoardKey;
    onChange: (board: LeaderboardBoardKey) => void;
    showHints: boolean;
    narrow?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const underline = useSlidingThumb(value, tabs.map((tab) => tab.board).join('|'));
    const [guideOpen, setGuideOpen] = React.useState(false);
    const activeGuide = leaderboardBoardGuide(value);
    const activeAccent = leaderboardBoardColor(theme, value, colors.brandInk);

    React.useEffect(() => {
        setGuideOpen(false);
    }, [value]);

    React.useEffect(() => {
        if (!guideOpen || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setGuideOpen(false); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [guideOpen]);

    return (
        <View style={styles.railWrap}>
            <View style={[styles.railRow, { borderBottomColor: theme.colors.divider }]}>
                <HorizontalScrollRail
                    testID="leaderboard-board"
                    accessibilityRole="tablist"
                    containerStyle={styles.railBox}
                    fadeColor={theme.colors.surface}
                    activeTestID={`leaderboard-board-${value}`}
                    style={styles.railScroll}
                    contentContainerStyle={styles.rail}
                >
                    <SlidingThumb
                        testID="leaderboard-board-underline"
                        state={underline}
                        inset={TAB_UNDERLINE_INSET}
                        style={[styles.railUnderline, { backgroundColor: activeAccent }]}
                    />
                    {tabs.map((tab) => {
                        const active = tab.board === value;
                        const accent = leaderboardBoardColor(theme, tab.board, colors.brandInk);
                        const tabGuide = leaderboardBoardGuide(tab.board);
                        return (
                            <Pressable
                                key={tab.board}
                                {...underline.segmentProps(tab.board)}
                                testID={`leaderboard-board-${tab.board}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active }}
                                accessibilityLabel={`${leaderboardBoardLabel(tab.board)}${tab.leader ? ` · ${tab.leader}` : ''} · ${t('lmc.leaderboard.axisCount', { count: tab.count })} · ${tabGuide.summary}`}
                                tooltip={tabGuide.tooltip}
                                onPress={() => onChange(tab.board)}
                                style={({ pressed }) => [styles.tab, { backgroundColor: 'transparent', opacity: pressed ? 0.7 : 1 }]}
                            >
                                <View style={styles.tabHead}>
                                    <Ionicons name={LEADERBOARD_AXIS_ICONS[tab.board]} size={14} color={active ? accent : theme.colors.textSecondary} />
                                    <StableTabLabel label={leaderboardBoardLabel(tab.board)} active={active} color={active ? theme.colors.text : theme.colors.textSecondary} style={styles.tabLabel} />
                                    {showHints && tab.leader ? (
                                        <Text numberOfLines={1} style={[styles.tabHint, { color: theme.colors.textSecondary }]}>{tab.leader}</Text>
                                    ) : null}
                                </View>
                                <View style={[styles.tabUnderline, { backgroundColor: active && !underline.box ? accent : 'transparent' }]} />
                            </Pressable>
                        );
                    })}
                </HorizontalScrollRail>
                <Pressable
                    testID="leaderboard-board-guide-trigger"
                    accessibilityRole="button"
                    accessibilityState={{ expanded: guideOpen }}
                    accessibilityLabel={`${leaderboardBoardLabel(value)} · ${activeGuide.summary}`}
                    tooltip={activeGuide.tooltip}
                    onPress={() => setGuideOpen((prev) => !prev)}
                    hitSlop={6}
                    style={({ pressed }) => [
                        styles.guideBtn,
                        {
                            backgroundColor: guideOpen ? colors.subtle : 'transparent',
                            opacity: pressed ? 0.7 : 1,
                        },
                    ]}
                >
                    <Ionicons
                        name={guideOpen ? 'information-circle' : 'information-circle-outline'}
                        size={16}
                        color={guideOpen ? activeAccent : theme.colors.textSecondary}
                    />
                </Pressable>
            </View>
            {guideOpen ? (
                <View
                    testID="leaderboard-board-guide-popover"
                    accessibilityRole="summary"
                    style={[
                        styles.guidePopover,
                        {
                            backgroundColor: theme.colors.surface,
                            borderColor: theme.colors.divider,
                        },
                    ]}
                >
                    <View style={styles.guidePopoverHead}>
                        <Text style={[styles.guidePopoverTitle, { color: activeAccent }]}>
                            {leaderboardBoardLabel(value)}
                        </Text>
                        <Pressable
                            testID="leaderboard-board-guide-close"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.dialogs.closeDialog', { title: leaderboardBoardLabel(value) })}
                            onPress={() => setGuideOpen(false)}
                            hitSlop={6}
                            style={styles.guidePopoverClose}
                        >
                            <Ionicons name="close" size={14} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>
                    <Text style={[styles.guidePopoverSummary, { color: theme.colors.text }]}>
                        {activeGuide.summary}
                    </Text>
                    <Text style={[styles.guidePopoverTip, { color: theme.colors.textSecondary }]}>
                        {activeGuide.tip}
                    </Text>
                </View>
            ) : null}
        </View>
    );
});

/** All five crests with their thresholds along the arena floor; the viewer's tier is marked. */
export const TierGallery = React.memo(function TierGallery({ tiers, currentLevel, narrow }: {
    tiers: LeaderboardResponse['tiers'];
    currentLevel: number | null;
    narrow: boolean;
}) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const levels = [1, 2, 3, 4, 5].map((level) => tiers.find((tier) => tier.level === level) ?? { level, key: '', minPoints: null as number | null });
    return (
        <View testID="leaderboard-tier-gallery" style={[styles.gallery, { borderTopColor: theme.colors.divider }]}>
            {levels.map((tier) => {
                const current = currentLevel === tier.level;
                return (
                    <View key={tier.level} testID={`leaderboard-tier-gallery-${tier.level}`} style={styles.galleryItem} accessibilityLabel={current ? `${t('lmc.leaderboard.currentTier')} LV.${tier.level}` : `LV.${tier.level}`}>
                        <TierCrest level={tier.level} size={narrow ? 28 : 36} dimmed={currentLevel !== null && tier.level > currentLevel} testID={`leaderboard-gallery-crest-${tier.level}`} />
                        <Text numberOfLines={1} style={[styles.galleryName, { color: current ? palette.champagneInk : theme.colors.text }]}>
                            {narrow ? `LV.${tier.level}` : `LV.${tier.level} ${tier.key ? leaderboardTierName(tier.key) : ''}`.trim()}
                        </Text>
                        <Text numberOfLines={1} style={[styles.galleryPoints, { color: theme.colors.textSecondary }]}>
                            {tier.minPoints === null ? '—' : `≥ ${formatLeaderboardNumber(tier.minPoints)}`}
                        </Text>
                        <View style={[styles.galleryMark, { backgroundColor: current ? palette.champagne : 'transparent' }]} />
                        {current && !narrow ? (
                            <Text numberOfLines={1} style={[styles.galleryCurrent, { color: palette.champagneInk }]}>{t('lmc.leaderboard.currentTier')}</Text>
                        ) : null}
                    </View>
                );
            })}
        </View>
    );
});

/** ▲ +N / ▼ -N / NEW / N-week champion; nothing for "same" or a malformed delta. */
export function RankDeltaBadge({ delta, testID }: { delta: LeaderboardRankDelta | null | undefined; testID?: string }) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const clean = normalizeRankDelta(delta);
    if (!clean || clean.kind === 'same') return null;
    let text: string;
    let color: string;
    let label: string;
    if (clean.kind === 'up') { text = `▲ +${clean.value}`; color = palette.rankUp; label = t('lmc.leaderboard.deltaUpA11y', { n: clean.value }); }
    else if (clean.kind === 'down') { text = `▼ -${clean.value}`; color = palette.rankDown; label = t('lmc.leaderboard.deltaDownA11y', { n: clean.value }); }
    else if (clean.kind === 'new') { text = t('lmc.leaderboard.deltaNew'); color = palette.champagneInk; label = text; }
    else { text = t('lmc.leaderboard.deltaStreak', { n: clean.value }); color = palette.champagneInk; label = text; }
    return (
        <Text testID={testID} accessibilityLabel={label} numberOfLines={1} style={[styles.delta, { color }]}>{text}</Text>
    );
}

export function StreakFlame({ entry, testID }: { entry: Pick<LeaderboardEntryView, 'streakDays'>; testID?: string }) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const days = streakFlameDays(entry);
    if (days === null) return null;
    return (
        <Text testID={testID} accessibilityLabel={t('lmc.leaderboard.streakA11y', { n: days })} numberOfLines={1} style={[styles.flame, { color: palette.flame }]}>
            {t('lmc.leaderboard.streakDays', { n: days })}
        </Text>
    );
}

/** 14 × 6px rounded micro-bars, height and shade by activity level (0..4). */
export function ActivityHeatmap({ heat, testID }: { heat: readonly number[] | null | undefined; testID?: string }) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const cells = normalizeDailyHeat(heat);
    return (
        <View testID={testID} accessibilityRole="image" accessibilityLabel={t('lmc.leaderboard.heatmapA11y')} style={styles.heat}>
            {cells.map((level, index) => (
                <View key={index} style={[styles.heatCell, { height: 6 + level * 3, backgroundColor: palette.heat[level] }]} />
            ))}
        </View>
    );
}

/** 👏 N: one tap to cheer or take it back. Disabled on yourself. */
export const CheerButton = React.memo(function CheerButton({ entry, pending, onToggle }: {
    entry: LeaderboardEntryView;
    pending: boolean;
    onToggle: (accountId: string) => void;
}) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const active = Boolean(entry.cheeredByMe);
    const disabled = entry.isMe || pending;
    const [beat, pop] = useTactilePop();
    const count = typeof entry.cheerCount === 'number' && Number.isFinite(entry.cheerCount) ? Math.max(0, Math.round(entry.cheerCount)) : 0;
    return (
        <Pressable
            testID={`leaderboard-cheer-${entry.accountId}`}
            accessibilityRole="button"
            accessibilityLabel={entry.isMe ? t('lmc.leaderboard.cheerSelf') : t('lmc.leaderboard.cheerA11y', { name: entry.displayName })}
            accessibilityState={{ selected: active, disabled, busy: pending }}
            disabled={disabled}
            onPress={(event) => {
                event?.stopPropagation?.();
                // Taking a cheer back stays quiet; only giving one is celebrated.
                if (!active) pop();
                onToggle(entry.accountId);
            }}
            {...(Platform.OS === 'web' ? ({ dataSet: { ...(active ? { leaderboardCheer: 'on' } : {}), ...(active && beat ? { yulorCheerPop: beat } : {}) } } as object) : {})}
            style={({ pressed }) => [
                styles.cheer,
                {
                    backgroundColor: active ? palette.champagneSoft : 'transparent',
                    borderColor: active ? palette.champagneBorder : theme.colors.divider,
                    opacity: entry.isMe ? 0.45 : pressed ? 0.7 : 1,
                },
            ]}
        >
            <Text style={styles.cheerEmoji}>👏</Text>
            <Text style={[styles.cheerCount, { color: active ? palette.champagneInk : theme.colors.textSecondary }]}>{count}</Text>
        </Pressable>
    );
});

/** Hairline divider with a small diamond ornament and a zone name. */
export function ZoneDivider({ label, testID }: { label: string; testID?: string }) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    return (
        <View testID={testID} style={styles.zone}>
            <View style={[styles.zoneLine, { backgroundColor: theme.colors.divider }]} />
            <View style={[styles.zoneDiamond, { borderColor: palette.champagne }]} />
            <Text numberOfLines={1} style={[styles.zoneText, { color: theme.colors.textSecondary }]}>{label}</Text>
            <View style={[styles.zoneDiamond, { borderColor: palette.champagne }]} />
            <View style={[styles.zoneLine, { backgroundColor: theme.colors.divider }]} />
        </View>
    );
}

/** Zone of a ranked row: top three, the next chunk, then the rest. */
export function leaderboardZoneOf(rank: number, total: number): 'podium' | 'sprint' | 'steady' {
    if (rank <= 3) return 'podium';
    const sprintEnd = Math.max(6, Math.ceil(total * 0.3));
    return rank <= sprintEnd ? 'sprint' : 'steady';
}

/** Sticky self-rank anchor: #rank, the dimension-aware gap to the member above, tier progress and a Locate button. */
export const SelfAnchorBar = React.memo(function SelfAnchorBar({ me, ranked, board, onLocate }: {
    me: LeaderboardEntryView;
    ranked: readonly RankedLeaderboardEntry[];
    board: LeaderboardBoardKey;
    onLocate: () => void;
}) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const colors = lmcColors(theme);
    const row = ranked.find((item) => item.entry.accountId === me.accountId);
    const rank = row?.rank ?? me.rank;
    const gap = chaseGap(ranked, me.accountId, board);
    const aheadRow = gap.state === 'chasing' ? ranked.slice(0, ranked.findIndex((item) => item.entry.accountId === me.accountId)).reverse().find((item) => item.rank < rank) : undefined;
    const hint = gap.state === 'chasing' && gap.ahead && aheadRow
        ? t('lmc.leaderboard.anchorChase', { index: aheadRow.rank, name: gap.ahead.displayName, delta: formatBoardDelta(board, gap.ahead.delta) })
        : gap.state === 'leading' ? t('lmc.leaderboard.anchorLead') : t('lmc.leaderboard.chaseAbsent');
    const progress = tierProgress(me);
    return (
        <View testID="leaderboard-self-anchor" style={[styles.anchor, { backgroundColor: theme.colors.surface, borderColor: palette.champagneBorder }]}>
            <Text style={[styles.anchorRank, { color: palette.champagneInk }]}>{t('lmc.leaderboard.anchorRank', { index: rank })}</Text>
            <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                <Text numberOfLines={1} style={[styles.anchorHint, { color: theme.colors.text }]}>{hint}</Text>
                <View
                    accessibilityRole="progressbar"
                    accessibilityValue={{ min: 0, max: 100, now: Math.round(progress.ratio * 100) }}
                    style={[styles.anchorTrack, { backgroundColor: colors.subtle }]}
                >
                    <View {...PROGRESS_FILL} style={{ ...progressFillStyle(progress.ratio), height: '100%', backgroundColor: palette.champagne, borderRadius: 2 }} />
                </View>
            </View>
            <Pressable
                testID="leaderboard-self-locate"
                accessibilityRole="button"
                accessibilityLabel={t('lmc.leaderboard.anchorLocate')}
                onPress={onLocate}
                style={({ pressed }) => [styles.anchorButton, { borderColor: palette.champagneBorder, backgroundColor: pressed ? palette.champagneSoft : 'transparent' }]}
            >
                <Ionicons name="locate-outline" size={14} color={palette.champagneInk} />
                <Text style={[styles.anchorButtonText, { color: palette.champagneInk }]}>{t('lmc.leaderboard.anchorLocate')}</Text>
            </Pressable>
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    countdown: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 28, paddingHorizontal: 10, borderRadius: 14, borderWidth: 1, flexShrink: 1, minWidth: 0 },
    countdownDot: { width: 6, height: 6, borderRadius: 3 },
    countdownText: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    railWrap: { position: 'relative', width: '100%', zIndex: 20 },
    railRow: { flexDirection: 'row', alignItems: 'center', width: '100%', borderBottomWidth: StyleSheet.hairlineWidth, gap: 4 },
    railBox: { flex: 1, minWidth: 0 },
    railScroll: { flexGrow: 0, flexShrink: 0, width: '100%' },
    rail: { gap: 2 },
    guideBtn: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    guidePopover: {
        position: 'absolute',
        top: 40,
        right: 0,
        maxWidth: 320,
        minWidth: 220,
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 4,
        zIndex: 40,
        elevation: 6,
    },
    guidePopoverHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    guidePopoverTitle: { fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    guidePopoverClose: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
    guidePopoverSummary: { fontSize: 12, lineHeight: 18, ...Typography.default('semiBold') },
    guidePopoverTip: { fontSize: 12, lineHeight: 17, ...Typography.default() },
    tab: { height: 36, paddingHorizontal: 7, borderRadius: 6, justifyContent: 'flex-end' },
    tabHead: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
    tabLabel: { fontSize: 13, lineHeight: 18, ...Typography.default() },
    tabHint: { fontSize: 11, lineHeight: 15, maxWidth: 88, ...Typography.default() },
    railUnderline: { bottom: 0, height: 2, borderRadius: 1 },
    tabUnderline: { height: 2, borderRadius: 1, marginHorizontal: 2 },
    gallery: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, marginTop: 4 },
    galleryItem: { flex: 1, minWidth: 0, alignItems: 'center', gap: 4 },
    galleryName: { fontSize: 11, lineHeight: 15, textAlign: 'center', ...Typography.default('semiBold') },
    galleryPoints: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default() },
    galleryMark: { width: 16, height: 2, borderRadius: 1 },
    galleryCurrent: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    delta: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    flame: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    heat: { flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 18, flexShrink: 0 },
    heatCell: { width: 6, borderRadius: 2 },
    cheer: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 30, minWidth: 52, paddingHorizontal: 10, borderRadius: 15, borderWidth: 1, justifyContent: 'center', flexShrink: 0 },
    cheerEmoji: { fontSize: 13, lineHeight: 18 },
    cheerCount: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    zone: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
    zoneLine: { flex: 1, height: StyleSheet.hairlineWidth },
    zoneDiamond: { width: 6, height: 6, borderWidth: 1, transform: [{ rotate: '45deg' }] },
    zoneText: { fontSize: 11, lineHeight: 15, letterSpacing: 1, ...Typography.default('semiBold') },
    anchor: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 16 },
    anchorRank: { minWidth: 48, fontSize: 20, lineHeight: 24, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    anchorHint: { fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    anchorTrack: { height: 4, borderRadius: 2, flexDirection: 'row', overflow: 'hidden' },
    anchorButton: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, paddingHorizontal: 12, borderRadius: 16, borderWidth: 1, flexShrink: 0 },
    anchorButtonText: { fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
}));
