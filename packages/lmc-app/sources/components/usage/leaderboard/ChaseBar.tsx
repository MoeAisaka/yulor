import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { PROGRESS_FILL, progressFillStyle } from './progressMotion';
import { lmcColors, withAlpha } from '@/components/lmc/lmcColors';
import { t } from '@/text';
import {
    boardPoints,
    chaseGap,
    deriveArchetype,
    formatLeaderboardNumber,
    tierProgress,
    type LeaderboardAxesMap,
    type LeaderboardBoardKey,
    type LeaderboardEntryView,
    type LeaderboardResponse,
    type RankedLeaderboardEntry,
} from '@/sync/apiLeaderboard';
import { formatBoardDelta, formatBoardValue, leaderboardArchetypeLabel, leaderboardBoardColor, leaderboardBoardLabel, leaderboardTierColor } from './leaderboardTheme';

export function leaderboardTierName(key: string): string {
    if (key === 'practitioner') return t('lmc.leaderboard.tierPractitioner');
    if (key === 'builder') return t('lmc.leaderboard.tierBuilder');
    if (key === 'architect') return t('lmc.leaderboard.tierArchitect');
    if (key === 'evangelist') return t('lmc.leaderboard.tierEvangelist');
    return t('lmc.leaderboard.tierExplorer');
}

export function TierBadge({ entry, compact = false }: { entry: LeaderboardEntryView; compact?: boolean }) {
    const { theme } = useUnistyles();
    const color = leaderboardTierColor(theme, entry.tier.level);
    return (
        <View style={[styles.tierBadge, { backgroundColor: withAlpha(color, theme.dark ? 0.18 : 0.10) }]}>
            <Text numberOfLines={1} style={[styles.tierBadgeText, { color }]}>
                {compact ? `LV.${entry.tier.level}` : `LV.${entry.tier.level} ${leaderboardTierName(entry.tier.key)}`}
            </Text>
        </View>
    );
}

/** Initial in a circle, ringed in the tier colour. */
export function InitialAvatar({ name, level, size = 44 }: { name: string; level: number; size?: number }) {
    const { theme } = useUnistyles();
    const ring = leaderboardTierColor(theme, level);
    const initial = Array.from(name.trim())[0]?.toUpperCase() ?? '?';
    return (
        <View style={{ width: size, height: size, borderRadius: size / 2, borderWidth: 2, borderColor: ring, alignItems: 'center', justifyContent: 'center', backgroundColor: withAlpha(ring, theme.dark ? 0.16 : 0.08) }}>
            <Text style={{ color: ring, fontSize: Math.round(size * 0.42), lineHeight: Math.round(size * 0.52), ...Typography.default('semiBold') }}>{initial}</Text>
        </View>
    );
}

export function ArchetypePill({ axes }: { axes: LeaderboardAxesMap | null | undefined }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View testID="leaderboard-archetype" style={[styles.archetype, { borderColor: colors.brandBorder, backgroundColor: colors.brandSoft }]}>
            <Ionicons name="ribbon-outline" size={11} color={colors.brandInk} />
            <Text numberOfLines={1} style={[styles.archetypeText, { color: colors.brandInk }]}>{leaderboardArchetypeLabel(deriveArchetype(axes))}</Text>
        </View>
    );
}

function nudgeFor(board: LeaderboardBoardKey, axes: LeaderboardAxesMap | null | undefined, state: 'leading' | 'chasing' | 'solo' | 'absent'): string | null {
    const purity = axes?.purity;
    if (purity && purity.raw > 0 && purity.raw < 0.7) return t('lmc.leaderboard.nudgePurity');
    if (state === 'leading' || state === 'solo') return null;
    if (board === 'purity') return t('lmc.leaderboard.nudgePurity');
    if (board === 'crystals' || board === 'total') return t('lmc.leaderboard.nudgeCrystals');
    return t('lmc.leaderboard.nudgeGeneric');
}

/**
 * The viewer's hero header: avatar, name and title, rank and score, the gap to the member just
 * above and the lead over the one below on the chosen board, a nudge, and the tier progress bar.
 */
export const ChaseBar = React.memo(function ChaseBar({ data, me, myAxes, board, ranked, onFormula }: {
    data: LeaderboardResponse;
    me: LeaderboardEntryView | null;
    myAxes: LeaderboardAxesMap | null;
    board: LeaderboardBoardKey;
    ranked: readonly RankedLeaderboardEntry[];
    onFormula: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const accent = leaderboardBoardColor(theme, board, colors.brandInk);
    const progress = me ? tierProgress(me) : null;
    const nextTier = me ? data.tiers.find((tier) => tier.level === me.tier.level + 1) : undefined;
    const myRow = me ? ranked.find((row) => row.entry.accountId === me.accountId) : undefined;
    const gap = me ? chaseGap(ranked, me.accountId, board) : { state: 'absent' as const };
    const rankText = board === 'total' || !myRow
        ? (me ? t('lmc.leaderboard.myRank', { index: me.rank, total: data.totalMembers }) : t('lmc.leaderboard.notRanked'))
        : t('lmc.leaderboard.myRank', { index: myRow.rank, total: ranked.length });
    const score = board === 'total'
        ? formatLeaderboardNumber(me?.totalPoints ?? 0)
        : formatBoardValue(board, myRow ? myRow.points : (me ? boardPoints(me, board) : 0));

    let chaseText: string;
    if (gap.state === 'chasing' && gap.ahead) chaseText = t('lmc.leaderboard.chaseAhead', { name: gap.ahead.displayName, delta: formatBoardDelta(board, gap.ahead.delta) });
    else if (gap.state === 'leading') chaseText = gap.behind ? t('lmc.leaderboard.chaseLeading', { delta: formatBoardDelta(board, gap.behind.delta) }) : t('lmc.leaderboard.chaseLeadingAlone');
    else if (gap.state === 'solo') chaseText = t('lmc.leaderboard.chaseSolo');
    else chaseText = t('lmc.leaderboard.chaseAbsent');
    const behindText = gap.state === 'chasing' && gap.behind
        ? t('lmc.leaderboard.chaseBehind', { name: gap.behind.displayName, delta: formatBoardDelta(board, gap.behind.delta) })
        : null;

    return (
        <View testID="leaderboard-my-summary" style={[styles.summary, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
            <View style={styles.top}>
                {me ? <InitialAvatar name={me.displayName} level={me.tier.level} /> : null}
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <View style={styles.nameRow}>
                        {me ? <Text numberOfLines={1} style={[styles.name, { color: theme.colors.text }]}>{me.displayName}</Text> : null}
                        {me ? <ArchetypePill axes={myAxes} /> : null}
                    </View>
                    <Text numberOfLines={1} style={[styles.eyebrow, { color: theme.colors.textSecondary }]}>{rankText}</Text>
                    <View style={styles.pointsRow}>
                        <Text style={[styles.points, { color: theme.colors.text }]}>{score}</Text>
                        <Text style={[styles.unit, { color: theme.colors.textSecondary }]}>
                            {board === 'total' ? t('lmc.leaderboard.totalPoints') : leaderboardBoardLabel(board)}
                        </Text>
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
            {me ? (
                <View testID="leaderboard-chase" style={[styles.chase, { borderColor: withAlpha(accent, 0.35), backgroundColor: withAlpha(accent, theme.dark ? 0.12 : 0.06) }]}>
                    <Ionicons name={gap.state === 'leading' ? 'flag-outline' : 'trending-up-outline'} size={15} color={accent} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={[styles.chaseText, { color: theme.colors.text }]}>{behindText ? `${chaseText} · ${behindText}` : chaseText}</Text>
                        {(() => {
                            const nudge = nudgeFor(board, myAxes, gap.state);
                            return nudge ? <Text style={[styles.hint, { color: theme.colors.textSecondary }]}>{nudge}</Text> : null;
                        })()}
                    </View>
                </View>
            ) : null}
            {me && progress ? (
                <View style={{ gap: 6 }}>
                    <View
                        accessibilityRole="progressbar"
                        accessibilityValue={{ min: 0, max: 100, now: Math.round(progress.ratio * 100) }}
                        style={[styles.progressTrack, { backgroundColor: colors.subtle }]}
                    >
                        <View {...PROGRESS_FILL} style={{ ...progressFillStyle(progress.ratio), height: '100%', backgroundColor: leaderboardTierColor(theme, me.tier.level), borderRadius: 2 }} />
                    </View>
                    <Text style={[styles.hint, { color: theme.colors.textSecondary }]}>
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
});

const styles = StyleSheet.create(() => ({
    summary: { borderWidth: 1, borderRadius: 14, padding: 16, gap: 12 },
    top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
    nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    name: { fontSize: 16, lineHeight: 21, flexShrink: 1, ...Typography.default('semiBold') },
    eyebrow: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    pointsRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
    points: { fontSize: 32, lineHeight: 38, letterSpacing: -0.6, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    unit: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    hint: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    chase: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, borderWidth: 1, borderRadius: 10, paddingVertical: 8, paddingHorizontal: 10 },
    chaseText: { fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    progressTrack: { height: 4, borderRadius: 2, flexDirection: 'row', overflow: 'hidden' },
    formulaButton: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, paddingHorizontal: 10, borderRadius: 16, borderWidth: 1, flexShrink: 0 },
    formulaButtonText: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    tierBadge: { paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 5, flexShrink: 0 },
    tierBadgeText: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    archetype: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 7, minHeight: 20, borderRadius: 10, borderWidth: 1, flexShrink: 0 },
    archetypeText: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
}));
